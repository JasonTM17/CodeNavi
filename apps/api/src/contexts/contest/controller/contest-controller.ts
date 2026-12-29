import { createHash } from 'node:crypto';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    CONTEST_CREATE_BODY_BYTES,
    CONTEST_MUTATION_BODY_BYTES,
    contestListQueryDto,
    emptyRequestDto,
    paginateContestList,
    paginateScoreboard,
    scoreboardQueryDto,
    type ContestPaginationQueryDto,
} from '../dto/contest-dto.ts';

const CONTEST = /^\/contests\/([^/]+)$/;
const CONTEST_REGISTER = /^\/contests\/([^/]+)\/register$/;
const CONTEST_SCOREBOARD = /^\/contests\/([^/]+)\/scoreboard$/;
const CONTEST_SCOREBOARD_EXPORT = /^\/contests\/([^/]+)\/scoreboard\/export$/;
const CONTEST_CLARIFICATIONS = /^\/contests\/([^/]+)\/clarifications$/;
const CONTEST_ANSWER = /^\/contests\/([^/]+)\/clarifications\/([^/]+)\/answer$/;
const CONTEST_ARCHIVE = /^\/contests\/([^/]+)\/archive$/;

function weakTag(tag: string): string {
    return tag.startsWith('W/') ? tag.slice(2) : tag;
}

function ifNoneMatchMatches(header: unknown, etag: string): boolean {
    if (typeof header !== 'string' && !Array.isArray(header)) return false;
    const raw = Array.isArray(header) ? header.join(',') : header;
    const target = weakTag(etag.trim());
    return raw.split(',').some((part) => {
        const candidate = part.trim();
        return candidate === '*' || weakTag(candidate) === target;
    });
}

/**
 * Strong ETag derived from freezeVersion, the deterministic standings content
 * and the pagination slice. generatedAt is deliberately excluded so a repeated
 * read with unchanged state can answer If-None-Match with 304.
 */
function scoreboardEtag(payload: any, pagination: ContestPaginationQueryDto | null): string {
    const rows = Array.isArray(payload?.rows) ? payload.rows : [];
    const content = {
        freezeVersion: payload?.freezeVersion ?? null,
        contestId: payload?.contestId ?? null,
        scoring: payload?.scoring ?? null,
        frozen: payload?.frozen ?? null,
        cutoffAt: payload?.cutoffAt ?? null,
        participantCount: payload?.participantCount ?? rows.length,
        total: payload?.total ?? rows.length,
        page: payload?.page ?? null,
        limit: payload?.limit ?? null,
        hasMore: payload?.hasMore ?? null,
        pagination: pagination ?? null,
        rows,
    };
    const digest = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    return `"${digest}"`;
}

function sendScoreboard(
    ctx: ApiContext,
    payload: any,
    includeFrozenOut: boolean,
    pagination: ContestPaginationQueryDto | null,
    contentDisposition?: string,
): void {
    const etag = scoreboardEtag(payload, pagination);
    const headers: Record<string, string> = {
        'Cache-Control': includeFrozenOut ? 'private, no-store' : 'private, no-cache',
        Vary: 'Cookie, Authorization',
        ETag: etag,
    };
    const ifNoneMatch = ctx.req?.headers?.['if-none-match'];
    if (ifNoneMatchMatches(ifNoneMatch, etag)) {
        ctx.sendJson(304, null, headers);
        return;
    }
    if (contentDisposition) {
        headers['Content-Disposition'] = contentDisposition;
    }
    ctx.sendJson(200, payload, headers);
}

/**
 * Contest context HTTP surface: listing, registration, the replayed scoreboard
 * projection and the clarification channel. Request/query mapping lives in the
 * DTO module; use cases stay behind the service facade.
 */
export const handleContestHttpApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/contests') {
        const pagination = contestListQueryDto(ctx.url.searchParams);
        const result = await ctx.service.listContests(ctx.domainId, ctx.user);
        ctx.sendJson(200, pagination ? paginateContestList(result, pagination) : result);
        return true;
    }

    if (method === 'POST' && path === '/contests') {
        ctx.requirePerm(ctx.user.permissions.publish && ctx.user.permissions.readProblemData);
        await ctx.rateLimiter.check(`contest-create:${ctx.user.id}`, 60, 5);
        const body = await ctx.readJsonBody(CONTEST_CREATE_BODY_BYTES);
        ctx.sendJson(201, await ctx.service.createContest(ctx.domainId, ctx.user.id, body));
        return true;
    }

    if (method === 'GET' && (match = CONTEST_SCOREBOARD.exec(path))) {
        const contest = await ctx.service.contestById(ctx.domainId, match[1]);
        const { includeFrozenOut, pagination } = scoreboardQueryDto(ctx.url.searchParams);
        if (includeFrozenOut) {
            ctx.requirePerm(ctx.user.permissions.rejudge || contest.createdBy === ctx.user.id);
        }
        const board = await ctx.service.contestScoreboard(ctx.domainId, match[1], includeFrozenOut);
        sendScoreboard(
            ctx,
            pagination ? paginateScoreboard(board, pagination) : board,
            includeFrozenOut,
            pagination,
        );
        return true;
    }

    if (method === 'GET' && (match = CONTEST_SCOREBOARD_EXPORT.exec(path))) {
        const contest = await ctx.service.contestById(ctx.domainId, match[1]);
        const { includeFrozenOut, pagination } = scoreboardQueryDto(ctx.url.searchParams);
        if (includeFrozenOut) {
            ctx.requirePerm(ctx.user.permissions.rejudge || contest.createdBy === ctx.user.id);
        }
        const board = await ctx.service.contestScoreboard(ctx.domainId, match[1], includeFrozenOut);
        const safeContestId = String(contest._id || match[1]).replace(/[^a-zA-Z0-9._-]/g, '');
        const disposition = `attachment; filename="codenavi-contest-${safeContestId}-${includeFrozenOut ? 'staff' : 'public'}.json"`;
        sendScoreboard(
            ctx,
            pagination ? paginateScoreboard(board, pagination) : board,
            includeFrozenOut,
            pagination,
            disposition,
        );
        return true;
    }

    if (method === 'POST' && (match = CONTEST_REGISTER.exec(path))) {
        await ctx.rateLimiter.check(`contest-register:${ctx.user.id}`, 60, 20);
        const body = await ctx.readJsonBody(CONTEST_MUTATION_BODY_BYTES);
        emptyRequestDto(body);
        ctx.sendJson(200, await ctx.service.registerContest(ctx.domainId, match[1], ctx.user));
        return true;
    }

    if (method === 'GET' && (match = CONTEST_CLARIFICATIONS.exec(path))) {
        ctx.sendJson(200, await ctx.service.listClarifications(ctx.domainId, match[1], ctx.user));
        return true;
    }

    if (method === 'POST' && (match = CONTEST_CLARIFICATIONS.exec(path))) {
        await ctx.rateLimiter.check(`contest-clarify:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(CONTEST_MUTATION_BODY_BYTES);
        ctx.sendJson(201, await ctx.service.createClarification(ctx.domainId, match[1], ctx.user, body));
        return true;
    }

    if (method === 'POST' && (match = CONTEST_ANSWER.exec(path))) {
        await ctx.rateLimiter.check(`contest-answer:${ctx.user.id}`, 60, 20);
        const body = await ctx.readJsonBody(CONTEST_MUTATION_BODY_BYTES);
        ctx.sendJson(
            200,
            await ctx.service.answerClarification(ctx.domainId, match[1], match[2], ctx.user, body),
        );
        return true;
    }

    if (method === 'POST' && (match = CONTEST_ARCHIVE.exec(path))) {
        ctx.requirePerm(ctx.user.permissions.publish || ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`contest-archive:${ctx.user.id}`, 60, 20);
        const body = await ctx.readJsonBody(CONTEST_MUTATION_BODY_BYTES);
        emptyRequestDto(body);
        ctx.sendJson(
            200,
            await ctx.service.archiveContest(ctx.domainId, match[1], ctx.user.id, ctx.user.permissions.rejudge),
        );
        return true;
    }

    if (method === 'GET' && (match = CONTEST.exec(path))) {
        ctx.sendJson(200, await ctx.service.contestDetail(ctx.domainId, match[1], ctx.user));
        return true;
    }

    return false;
};

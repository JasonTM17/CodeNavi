import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    CONTEST_CREATE_BODY_BYTES,
    CONTEST_MUTATION_BODY_BYTES,
    emptyRequestDto,
    scoreboardQueryDto,
} from '../dto/contest-dto.ts';

const CONTEST = /^\/contests\/([^/]+)$/;
const CONTEST_REGISTER = /^\/contests\/([^/]+)\/register$/;
const CONTEST_SCOREBOARD = /^\/contests\/([^/]+)\/scoreboard$/;
const CONTEST_CLARIFICATIONS = /^\/contests\/([^/]+)\/clarifications$/;
const CONTEST_ANSWER = /^\/contests\/([^/]+)\/clarifications\/([^/]+)\/answer$/;
const CONTEST_ARCHIVE = /^\/contests\/([^/]+)\/archive$/;

/**
 * Contest context HTTP surface: listing, registration, the replayed scoreboard
 * projection and the clarification channel. Request/query mapping lives in the
 * DTO module; use cases stay behind the service facade.
 */
export const handleContestHttpApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/contests') {
        ctx.sendJson(200, await ctx.service.listContests(ctx.domainId, ctx.user));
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
        const { includeFrozenOut } = scoreboardQueryDto(ctx.url.searchParams);
        if (includeFrozenOut) {
            ctx.requirePerm(ctx.user.permissions.rejudge || contest.createdBy === ctx.user.id);
        }
        ctx.sendJson(200, await ctx.service.contestScoreboard(ctx.domainId, match[1], includeFrozenOut));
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
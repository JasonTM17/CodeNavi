import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { positiveInt } from '../../../platform/http/request.ts';
import {
    createDraftBodyDto,
    createProblemBodyDto,
    exportQueryDto,
    importBodyDto,
    publicRevisionDto,
    queryReasonDto,
    reviewerRevisionDto,
    revisionActionBodyDto,
    revisionDetailDto,
    revisionExportDto,
    revisionListDto,
    revisionQueryDto,
} from '../dto/authoring-dto.ts';
import type { AuthoringContext } from '../service/authoring-context.ts';

import domain from '../../../domain/bridge.ts';

const REVISIONS = /^\/authoring\/problems\/([^/]+)\/revisions$/;
const REVISION = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)$/;
const REVISION_PREVIEW = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/preview$/;
const REVISION_VALIDATE = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/validate$/;
const REVISION_PUBLISH = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/publish$/;
const REVISION_ARCHIVE = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/archive$/;
const REVISION_RESTORE = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/restore$/;
const REVISION_EXPORT = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/export$/;
const PROBLEM_IMPORT = /^\/authoring\/problems\/([^/]+)\/import$/;

/**
 * The composition root wraps the context in thin 4-arg delegates; request
 * metadata (requestId/reason/expectedVersion) is passed straight to the
 * context seam owned by this slice.
 */
function authoringOf(ctx: ApiContext): AuthoringContext {
    const authoring = (ctx.service as unknown as { authoringContext?: AuthoringContext }).authoringContext;
    if (!authoring) domain.fail('INTERNAL_ERROR', 500);
    return authoring;
}

function isReviewer(ctx: ApiContext): boolean {
    return ctx.user.role === 'reviewer';
}

/**
 * Reviewer read gate: the signed-in reviewer may inspect any problem it can
 * view (including hidden draft problems), but never inherits author ownership
 * or staff (`rejudge`/`readProblemData`) privileges.
 */
async function authorizeReviewerReadProblem(ctx: ApiContext, pidRaw: string) {
    ctx.requireSignedIn();
    if (!isReviewer(ctx)) domain.fail('PERMISSION_DENIED', 403);
    const pid = positiveInt(pidRaw, 'PROBLEM_ID');
    return ctx.authorizeProblem(pid);
}

/**
 * Authoring context HTTP surface. Every hidden-data route asks for
 * `readProblemData` through the shared guard, and each private read or full
 * export leaves an audit entry because the statement data is judge-side only.
 * Body/import/query/response mapping lives in dto/authoring-dto.ts; use cases
 * stay behind the service facade.
 */
export const handleAuthoringApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    const authoring = authoringOf(ctx);
    const requestId = ctx.requestId;
    let match: RegExpExecArray | null;

    if (method === 'POST' && path === '/authoring/problems') {
        ctx.requirePerm(ctx.user.permissions.author && ctx.user.permissions.readProblemData);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        const manifest = createProblemBodyDto(body);
        const pid = await ctx.service.createProblemDoc(ctx.domainId, ctx.user.id, manifest, { hidden: true });
        const result = await authoring.createDraft(ctx.domainId, pid, ctx.user.id, manifest, { requestId });
        ctx.sendJson(201, { problemId: pid, ...result });
        return true;
    }

    if (method === 'GET' && (match = REVISIONS.exec(path))) {
        const pdoc = isReviewer(ctx)
            ? await authorizeReviewerReadProblem(ctx, match[1])
            : await ctx.authorizeAuthorProblem(match[1]);
        const page = await ctx.service.listRevisions(ctx.domainId, pdoc.docId, revisionQueryDto(ctx.url.searchParams));
        const version = await authoring.publicationVersion(ctx.domainId, pdoc.docId);
        ctx.sendJson(200, revisionListDto(page, version));
        return true;
    }

    if (method === 'POST' && (match = REVISIONS.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        ctx.sendJson(
            201,
            await authoring.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, createDraftBodyDto(body), { requestId }),
        );
        return true;
    }

    if (method === 'POST' && (match = PROBLEM_IMPORT.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(12 * 1024 * 1024);
        ctx.sendJson(
            201,
            await authoring.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, importBodyDto(body), { requestId }),
        );
        return true;
    }

    if (method === 'POST' && (match = REVISION_VALIDATE.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = revisionActionBodyDto(await ctx.readJsonBody(64 * 1024));
        ctx.sendJson(
            200,
            await authoring.validateDraft(ctx.domainId, pdoc.docId, match[2], ctx.user.id, { ...body, requestId }),
        );
        return true;
    }

    if (method === 'POST' && (match = REVISION_PUBLISH.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        ctx.requirePerm(ctx.user.permissions.publish);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = revisionActionBodyDto(await ctx.readJsonBody(64 * 1024), { allowExpectedVersion: true });
        ctx.sendJson(
            200,
            await authoring.publish(ctx.domainId, pdoc.docId, match[2], ctx.user.id, { ...body, requestId }),
        );
        return true;
    }

    if (method === 'POST' && (match = REVISION_ARCHIVE.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        ctx.requirePerm(ctx.user.permissions.publish);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = revisionActionBodyDto(await ctx.readJsonBody(64 * 1024), { allowExpectedVersion: true });
        ctx.sendJson(
            200,
            await authoring.archive(ctx.domainId, pdoc.docId, match[2], ctx.user.id, { ...body, requestId }),
        );
        return true;
    }

    if (method === 'POST' && (match = REVISION_RESTORE.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        ctx.requirePerm(ctx.user.permissions.publish);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = revisionActionBodyDto(await ctx.readJsonBody(64 * 1024), { allowExpectedVersion: true });
        ctx.sendJson(
            200,
            await authoring.restore(ctx.domainId, pdoc.docId, match[2], ctx.user.id, { ...body, requestId }),
        );
        return true;
    }

    if (method === 'GET' && (match = REVISION_EXPORT.exec(path))) {
        const pdoc = isReviewer(ctx)
            ? await authorizeReviewerReadProblem(ctx, match[1])
            : await ctx.authorizeAuthorProblem(match[1]);
        const revision = await authoring.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        const full = exportQueryDto(ctx.url.searchParams);
        if (full) {
            ctx.requirePerm(ctx.user.permissions.readProblemData);
            await authoring.log(ctx.domainId, ctx.user.id, 'revision.full-export', revision._id, {
                reason: queryReasonDto(ctx.url.searchParams),
                requestId,
            });
        }
        const exported = revisionExportDto(revision, pdoc, full);
        ctx.sendJson(200, exported.body, { 'Content-Disposition': exported.contentDisposition });
        return true;
    }

    if (method === 'GET' && (match = REVISION_PREVIEW.exec(path))) {
        const pdoc = isReviewer(ctx)
            ? await authorizeReviewerReadProblem(ctx, match[1])
            : await ctx.authorizeAuthorProblem(match[1]);
        const revision = await authoring.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        ctx.sendJson(200, publicRevisionDto(revision, pdoc));
        return true;
    }

    if (method === 'GET' && (match = REVISION.exec(path))) {
        const reviewer = isReviewer(ctx);
        const pdoc = reviewer
            ? await authorizeReviewerReadProblem(ctx, match[1])
            : await ctx.authorizePrivateProblem(match[1]);
        const revision = await authoring.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        await authoring.log(ctx.domainId, ctx.user.id, 'revision.private-read', revision._id, {
            reason: queryReasonDto(ctx.url.searchParams),
            requestId,
        });
        const version = await authoring.publicationVersion(ctx.domainId, pdoc.docId);
        ctx.sendJson(
            200,
            reviewer ? reviewerRevisionDto(revision, pdoc, version) : revisionDetailDto(revision, version),
        );
        return true;
    }

    return false;
};

import { createRequire } from 'node:module';
import { positiveInt } from '../../platform/http.ts';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const PROBLEM = /^\/problems\/([^/]+)$/;
const PROBLEM_BOOKMARK = /^\/problems\/([^/]+)\/bookmark$/;

/**
 * Catalog context HTTP surface: the problem bank listing, one problem's active
 * revision and the per-user bookmark. Cross-context reads (progress, best star)
 * arrive through the facade's delegating methods, never by importing a context.
 */
export const handleCatalogApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/problems') {
        const queryObj = Object.fromEntries(ctx.url.searchParams.entries());
        ctx.sendJson(200, await ctx.service.catalog(ctx.domainId, ctx.user, queryObj));
        return true;
    }

    if (method === 'GET' && (match = PROBLEM.exec(path))) {
        const problemId = positiveInt(match[1], 'PROBLEM_ID');
        const pdoc = await ctx.authorizeProblem(problemId);
        const revision = await ctx.service.activeRevision(ctx.domainId, problemId);
        if (!revision) domain.fail('PROBLEM_NOT_PUBLISHED', 404);
        const [bookmarked, progress, bestStars] = await Promise.all([
            ctx.service.getBookmark(ctx.domainId, problemId, ctx.user.id),
            ctx.service.progress(ctx.domainId, ctx.user.id, problemId),
            revision.manifest.mode === 'system_design'
                ? ctx.service.bestStars(ctx.domainId, ctx.user.id, problemId)
                : Promise.resolve(0),
        ]);
        ctx.sendJson(200, domain.publicProblem(revision, pdoc, { progress, bookmarked, bestStars }));
        return true;
    }

    if (method === 'POST' && (match = PROBLEM_BOOKMARK.exec(path))) {
        const problemId = positiveInt(match[1], 'PROBLEM_ID');
        await ctx.authorizeProblem(problemId);
        const body = await ctx.readJsonBody(16 * 1024);
        if (typeof body.bookmarked !== 'boolean' || Object.keys(body).length !== 1) {
            domain.fail('INVALID_BOOKMARK', 400);
        }
        await ctx.service.setBookmark(ctx.domainId, problemId, ctx.user.id, body.bookmarked);
        ctx.sendJson(200, { problemId, bookmarked: body.bookmarked });
        return true;
    }

    return false;
};

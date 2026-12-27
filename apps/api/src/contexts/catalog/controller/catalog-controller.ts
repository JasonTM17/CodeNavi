import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    bookmarkRequestDto,
    bookmarkResponseDto,
    catalogQueryDto,
    problemIdDto,
} from '../dto/catalog-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

const PROBLEM = /^\/problems\/([^/]+)$/;
const CATALOG_PROBLEM = /^\/catalog\/problems\/([^/]+)$/;
const PROBLEM_BOOKMARK = /^\/problems\/([^/]+)\/bookmark$/;
const CATALOG_PROBLEM_BOOKMARK = /^\/catalog\/problems\/([^/]+)\/bookmark$/;

/** HTTP adapter for catalog routes; use cases remain behind the facade port. */
export const handleCatalogApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && (path === '/problems' || path === '/catalog/problems')) {
        ctx.sendJson(200, await ctx.service.catalog(ctx.domainId, ctx.user, catalogQueryDto(ctx.url.searchParams)));
        return true;
    }

    if (method === 'GET' && ((match = PROBLEM.exec(path)) || (match = CATALOG_PROBLEM.exec(path)))) {
        const problemId = problemIdDto(match[1]);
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

    if (method === 'POST' && ((match = PROBLEM_BOOKMARK.exec(path)) || (match = CATALOG_PROBLEM_BOOKMARK.exec(path)))) {
        const problemId = problemIdDto(match[1]);
        await ctx.authorizeProblem(problemId);
        const input = bookmarkRequestDto(await ctx.readJsonBody(16 * 1024));
        await ctx.service.setBookmark(ctx.domainId, problemId, ctx.user.id, input.bookmarked);
        ctx.sendJson(200, bookmarkResponseDto(problemId, input.bookmarked));
        return true;
    }

    return false;
};

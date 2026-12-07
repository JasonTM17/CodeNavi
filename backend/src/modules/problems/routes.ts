import { createRequire } from 'node:module';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/** Problem catalog and learner bookmark routes. */
export async function handleProblemApi(ctx: ApiRouteContext): Promise<boolean> {
    const { method, path, url, session, service, readJsonBody, sendJson, authorizeProblem, positiveInt } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/problems') {
        const queryObj = Object.fromEntries(url.searchParams.entries());
        sendJson(200, await service.catalog(session.domainId, session.user, queryObj));
        return true;
    }

    if (method === 'GET' && (match = /^\/problems\/([^/]+)$/.exec(path))) {
        const problemId = positiveInt(match[1], 'PROBLEM_ID');
        const pdoc = await authorizeProblem(problemId, session.user);
        const revision = await service.activeRevision(session.domainId, problemId);
        if (!revision) domain.fail('PROBLEM_NOT_PUBLISHED', 404);
        const [bookmarked, progress, bestStars] = await Promise.all([
            service.getBookmark(session.domainId, problemId, session.user.id),
            service.progress(session.domainId, session.user.id, problemId),
            revision.manifest.mode === 'system_design'
                ? service.bestStars(session.domainId, session.user.id, problemId)
                : Promise.resolve(0),
        ]);
        sendJson(200, domain.publicProblem(revision, pdoc, { progress, bookmarked, bestStars }));
        return true;
    }

    if (method === 'POST' && (match = /^\/problems\/([^/]+)\/bookmark$/.exec(path))) {
        const problemId = positiveInt(match[1], 'PROBLEM_ID');
        await authorizeProblem(problemId, session.user);
        const body = await readJsonBody(16 * 1024);
        if (typeof body.bookmarked !== 'boolean' || Object.keys(body).length !== 1) {
            domain.fail('INVALID_BOOKMARK', 400);
        }
        await service.setBookmark(session.domainId, problemId, session.user.id, body.bookmarked);
        sendJson(200, { problemId, bookmarked: body.bookmarked });
        return true;
    }

    return false;
}

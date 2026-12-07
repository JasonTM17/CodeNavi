import { createRequire } from 'node:module';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/** Mounted contest HTTP routes owned by the contest bounded context. */
export async function handleLiveContestApi(ctx: ApiRouteContext): Promise<boolean> {
    const {
        method,
        path,
        url,
        session,
        service,
        readJsonBody,
        sendJson,
        requirePerm,
        rateLimit,
    } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/contests') {
        sendJson(200, await service.listContests(session.domainId, session.user));
        return true;
    }

    if (method === 'POST' && path === '/contests') {
        requirePerm(session.user.permissions.manageContests || (session.user.permissions.publish && session.user.permissions.readProblemData));
        rateLimit(`contest-create:${session.user.id}`, 60, 5);
        const body = await readJsonBody(64 * 1024);
        sendJson(201, await service.createContest(session.domainId, session.user.id, body));
        return true;
    }

    if (method === 'GET' && (match = /^\/contests\/([^/]+)$/.exec(path))) {
        sendJson(200, await service.contestDetail(session.domainId, match[1], session.user));
        return true;
    }

    if (method === 'POST' && (match = /^\/contests\/([^/]+)\/register$/.exec(path))) {
        rateLimit(`contest-register:${session.user.id}`, 60, 20);
        const body = await readJsonBody(16 * 1024);
        if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
        sendJson(200, await service.registerContest(session.domainId, match[1], session.user));
        return true;
    }

    if (method === 'GET' && (match = /^\/contests\/([^/]+)\/scoreboard$/.exec(path))) {
        const contest = await service.contestById(session.domainId, match[1]);
        const includeFrozenOut = url.searchParams.get('full') === 'true';
        if (includeFrozenOut) {
            requirePerm(session.user.permissions.rejudge || contest.createdBy === session.user.id);
        }
        sendJson(200, await service.contestScoreboard(session.domainId, match[1], includeFrozenOut));
        return true;
    }

    if (method === 'GET' && (match = /^\/contests\/([^/]+)\/clarifications$/.exec(path))) {
        sendJson(200, await service.listClarifications(session.domainId, match[1], session.user));
        return true;
    }

    if (method === 'POST' && (match = /^\/contests\/([^/]+)\/clarifications$/.exec(path))) {
        rateLimit(`contest-clarify:${session.user.id}`, 60, 10);
        const body = await readJsonBody(16 * 1024);
        sendJson(201, await service.createClarification(session.domainId, match[1], session.user, body));
        return true;
    }

    if (method === 'POST' && (match = /^\/contests\/([^/]+)\/clarifications\/([^/]+)\/answer$/.exec(path))) {
        rateLimit(`contest-answer:${session.user.id}`, 60, 20);
        const body = await readJsonBody(16 * 1024);
        sendJson(200, await service.answerClarification(session.domainId, match[1], match[2], session.user, body));
        return true;
    }

    if (method === 'POST' && (match = /^\/contests\/([^/]+)\/archive$/.exec(path))) {
        requirePerm(session.user.permissions.manageContests || session.user.permissions.publish || session.user.permissions.rejudge);
        const body = await readJsonBody(16 * 1024);
        if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
        sendJson(
            200,
            await service.archiveContest(
                session.domainId,
                match[1],
                session.user.id,
                session.user.permissions.rejudge,
            ),
        );
        return true;
    }

    return false;
}

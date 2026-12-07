import { createRequire } from 'node:module';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/** Submission, cancellation, rejudge and operations routes. */
export async function handleSubmissionApi(ctx: ApiRouteContext): Promise<boolean> {
    const {
        method,
        path,
        url,
        session,
        service,
        readJsonBody,
        sendJson,
        requirePerm,
        requireSignedIn,
        authorizeProblem,
        rateLimit,
        positiveInt,
    } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/submissions') {
        requireSignedIn(session.user);
        const pidParam = url.searchParams.get('problemId');
        const pageParam = url.searchParams.get('page');
        const result = await service.history(
            session.domainId,
            session.user.id,
            pidParam ? positiveInt(pidParam, 'PROBLEM_ID') : undefined,
            pageParam ? positiveInt(pageParam, 'PAGE') : 1,
        );
        sendJson(200, result);
        return true;
    }

    if (method === 'POST' && (path === '/submissions' || path === '/runs')) {
        requirePerm(session.user.permissions.submit);
        rateLimit(`submit:${session.user.id}`, 60, 20);
        const body = await readJsonBody(512 * 1024);
        await authorizeProblem(positiveInt(body.problemId, 'PROBLEM_ID'), session.user);
        const purpose = path === '/runs' ? 'run' : 'submit';
        sendJson(202, await service.submit(session.domainId, session.user.id, purpose, body));
        return true;
    }

    if (method === 'GET' && (match = /^\/submissions\/([^/]+)$/.exec(path))) {
        requireSignedIn(session.user);
        const record = await service.getRecord(
            session.domainId,
            match[1],
            session.user.id,
            session.user.permissions.readRecordCode,
        );
        await authorizeProblem(record.pid, session.user);
        sendJson(200, domain.publicRecord(record, true));
        return true;
    }

    if (method === 'POST' && (match = /^\/submissions\/([^/]+)\/cancel$/.exec(path))) {
        rateLimit(`cancel:${session.user.id}`, 60, 30);
        const rid = match[1];
        const staff = session.user.permissions.rejudge;
        const record = await service.getRecord(session.domainId, rid, session.user.id, staff);
        await authorizeProblem(record.pid, session.user);
        sendJson(200, await service.cancel(session.domainId, rid, session.user.id, staff));
        return true;
    }

    if (method === 'POST' && (match = /^\/admin\/submissions\/([^/]+)\/rejudge$/.exec(path))) {
        requirePerm(session.user.permissions.rejudge);
        rateLimit(`rejudge:${session.user.id}`, 60, 10);
        const body = await readJsonBody(16 * 1024);
        if (Object.keys(body).some((k) => k !== 'revisionId')) domain.fail('UNEXPECTED_FIELD', 400);
        const rid = match[1];
        const record = await service.getRecord(session.domainId, rid, session.user.id, true);
        await authorizeProblem(record.pid, session.user);
        sendJson(200, await service.rejudge(session.domainId, rid, session.user.id, body.revisionId));
        return true;
    }

    if (method === 'GET' && path === '/admin/operations') {
        requirePerm(session.user.permissions.rejudge);
        const [queue, activeValidations] = await Promise.all([
            service.history(session.domainId, session.user.id, undefined, 1),
            service.activeValidationCount(session.domainId),
        ]);
        const capabilities = service.listCapabilities();
        sendJson(200, {
            capabilities,
            ownRecentSubmissions: queue,
            activeValidations,
            limitations: [
                ...(!capabilities.some((c) => c.customRunAvailable) ? ['CUSTOM_INPUT_NOT_CERTIFIED'] : []),
            ],
        });
        return true;
    }

    return false;
}

import { createRequire } from 'node:module';
import { positiveInt } from '../../platform/http.ts';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const RECORD = /^\/submissions\/([^/]+)$/;
const RECORD_CANCEL = /^\/submissions\/([^/]+)\/cancel$/;
const RECORD_REJUDGE = /^\/admin\/submissions\/([^/]+)\/rejudge$/;

/**
 * Submission context HTTP surface: the idempotent submit/run intake, the
 * learner-visible record reads, cancellation and the staff rejudge entry.
 */
export const handleSubmissionApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/submissions') {
        ctx.requireSignedIn();
        const pidParam = ctx.url.searchParams.get('problemId');
        const pageParam = ctx.url.searchParams.get('page');
        ctx.sendJson(
            200,
            await ctx.service.history(
                ctx.domainId,
                ctx.user.id,
                pidParam ? positiveInt(pidParam, 'PROBLEM_ID') : undefined,
                pageParam ? positiveInt(pageParam, 'PAGE') : 1,
            ),
        );
        return true;
    }

    if (method === 'POST' && (path === '/submissions' || path === '/runs')) {
        ctx.requirePerm(ctx.user.permissions.submit);
        await ctx.rateLimiter.check(`submit:${ctx.user.id}`, 60, 20);
        const body = await ctx.readJsonBody(512 * 1024);
        await ctx.authorizeProblem(positiveInt(body.problemId, 'PROBLEM_ID'));
        const purpose = path === '/runs' ? 'run' : 'submit';
        ctx.sendJson(202, await ctx.service.submit(ctx.domainId, ctx.user.id, purpose, body));
        return true;
    }

    if (method === 'POST' && (match = RECORD_REJUDGE.exec(path))) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`rejudge:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(16 * 1024);
        if (Object.keys(body).some((k) => k !== 'revisionId')) domain.fail('UNEXPECTED_FIELD', 400);
        const rid = match[1];
        const record = await ctx.service.getRecord(ctx.domainId, rid, ctx.user.id, true);
        await ctx.authorizeProblem(record.pid);
        ctx.sendJson(200, await ctx.service.rejudge(ctx.domainId, rid, ctx.user.id, body.revisionId));
        return true;
    }

    if (method === 'GET' && (match = RECORD.exec(path))) {
        ctx.requireSignedIn();
        const record = await ctx.service.getRecord(
            ctx.domainId,
            match[1],
            ctx.user.id,
            ctx.user.permissions.readRecordCode,
        );
        await ctx.authorizeProblem(record.pid);
        ctx.sendJson(200, domain.publicRecord(record, true));
        return true;
    }

    if (method === 'POST' && (match = RECORD_CANCEL.exec(path))) {
        await ctx.rateLimiter.check(`cancel:${ctx.user.id}`, 60, 30);
        const rid = match[1];
        const staff = ctx.user.permissions.rejudge;
        const record = await ctx.service.getRecord(ctx.domainId, rid, ctx.user.id, staff);
        await ctx.authorizeProblem(record.pid);
        ctx.sendJson(200, await ctx.service.cancel(ctx.domainId, rid, ctx.user.id, staff));
        return true;
    }

    return false;
};

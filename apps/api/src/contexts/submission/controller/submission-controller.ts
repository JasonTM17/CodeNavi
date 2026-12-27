import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    REJUDGE_BODY_BYTES,
    SUBMIT_BODY_BYTES,
    historyQueryDto,
    recordDetailDto,
    rejudgeRequestDto,
} from '../dto/submission-dto.ts';
import { positiveInt } from '../../../platform/http/request.ts';
import type { RejudgeActor } from '../service/submission-context.ts';

const RECORD = /^\/submissions\/([^/]+)$/;
const RECORD_CANCEL = /^\/submissions\/([^/]+)\/cancel$/;
const RECORD_REJUDGE = /^\/admin\/submissions\/([^/]+)\/rejudge$/;

/**
 * Submission context HTTP surface: the idempotent submit/run intake, the
 * learner-visible record reads, cancellation and the staff rejudge entry.
 * Request/query/response mapping lives in the DTO module; use cases stay
 * behind the service facade.
 */
export const handleSubmissionApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/submissions') {
        ctx.requireSignedIn();
        const query = historyQueryDto(ctx.url.searchParams);
        ctx.sendJson(200, await ctx.service.history(ctx.domainId, ctx.user.id, query.problemId, query.page));
        return true;
    }

    if (method === 'POST' && (path === '/submissions' || path === '/runs' || path === '/submissions/runs')) {
        ctx.requirePerm(ctx.user.permissions.submit);
        await ctx.rateLimiter.check(`submit:${ctx.user.id}`, 60, 20);
        const body = await ctx.readJsonBody(SUBMIT_BODY_BYTES);
        await ctx.authorizeProblem(positiveInt(body.problemId, 'PROBLEM_ID'));
        const purpose = path === '/runs' || path === '/submissions/runs' ? 'run' : 'submit';
        ctx.sendJson(202, await ctx.service.submit(ctx.domainId, ctx.user.id, purpose, body, { sessionSid: ctx.session.sid }));
        return true;
    }

    if (method === 'POST' && (match = RECORD_REJUDGE.exec(path))) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`rejudge:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(REJUDGE_BODY_BYTES);
        const request = rejudgeRequestDto(body);
        const rid = match[1];
        const record = await ctx.service.getRecord(ctx.domainId, rid, ctx.user.id, true);
        await ctx.authorizeProblem(record.pid);
        const actor: RejudgeActor = {
            id: ctx.user.id,
            permissions: { rejudge: ctx.user.permissions.rejudge },
        };
        // The facade forwards this capability to the submission use case, which
        // re-checks it so direct service calls cannot bypass authorization.
        ctx.sendJson(200, await ctx.service.rejudge(ctx.domainId, rid, actor, request.revisionId));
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
        ctx.sendJson(200, recordDetailDto(record));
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

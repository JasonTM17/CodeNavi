import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

/**
 * Judging context HTTP surface: the capability advertisement a worker pool
 * exposes and the operator view of queue pressure. The verdict path itself is
 * the durable queue, never an HTTP call.
 */
export const handleJudgingApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (ctx.method === 'GET' && ctx.path === '/capabilities') {
        ctx.sendJson(200, { contractVersion: 1, capabilities: await ctx.service.listSharedCapabilities() });
        return true;
    }

    if (ctx.method === 'GET' && ctx.path === '/admin/operations') {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        const [queue, activeValidations] = await Promise.all([
            ctx.service.history(ctx.domainId, ctx.user.id, undefined, 1),
            ctx.service.activeValidationCount(ctx.domainId),
        ]);
        const capabilities = await ctx.service.listSharedCapabilities();
        ctx.sendJson(200, {
            capabilities,
            ownRecentSubmissions: queue,
            activeValidations,
            limitations: [
                ...(!capabilities.some((c: any) => c.customRunAvailable) ? ['CUSTOM_INPUT_NOT_CERTIFIED'] : []),
            ],
        });
        return true;
    }

    return false;
};

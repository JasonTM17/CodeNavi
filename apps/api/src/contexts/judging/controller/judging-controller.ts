import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { capabilitiesResponseDto, operationsOverviewDto } from '../dto/judging-dto.ts';

/**
 * Judging context HTTP surface: the capability advertisement a worker pool
 * exposes and the operator view of queue pressure. The verdict path itself is
 * the durable queue, never an HTTP call. Request/query/response mapping lives
 * in the DTO module; use cases stay behind the service facade.
 */
export const handleJudgingApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (ctx.method === 'GET' && (ctx.path === '/capabilities' || ctx.path === '/judging/capabilities')) {
        ctx.sendJson(200, capabilitiesResponseDto(await ctx.service.listSharedCapabilities()));
        return true;
    }

    if (ctx.method === 'GET' && (ctx.path === '/admin/operations' || ctx.path === '/admin/judging/operations')) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        const [queue, activeValidations] = await Promise.all([
            ctx.service.history(ctx.domainId, ctx.user.id, undefined, 1),
            ctx.service.activeValidationCount(ctx.domainId),
        ]);
        const capabilities = await ctx.service.listSharedCapabilities();
        ctx.sendJson(200, operationsOverviewDto({ capabilities, ownRecentSubmissions: queue, activeValidations }));
        return true;
    }

    return false;
};

import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import { auditListQueryDto } from '../dto/audit-dto.ts';

/** Read-only operational audit HTTP adapter. */
export const handleAuditApi: ApiRouteHandler = async (ctx: ApiContext) => {
    if (ctx.method === 'GET' && (ctx.path === '/admin/audit' || ctx.path === '/admin/audit/logs')) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`admin-audit-list:${ctx.user.id}`, 60, 30);
        const query = auditListQueryDto(ctx.url.searchParams);
        ctx.sendJson(200, await ctx.service.listAudit(ctx.domainId, query));
        return true;
    }
    return false;
};

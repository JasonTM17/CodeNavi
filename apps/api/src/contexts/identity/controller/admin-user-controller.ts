import { createRequire } from 'node:module';
import type { ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    adminUserListQueryDto,
    adminUserStatusRequestDto,
    devRoleRequestDto,
    sessionPayloadDto,
} from '../dto/identity-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

const ADMIN_USER_STATUS = /^\/admin\/users\/(\d+)\/status$/;

/**
 * Identity sub-controller owning staff user administration and dev-local
 * token outbox / role switch endpoints.
 */
export const handleAdminUserApi: ApiRouteHandler = async (ctx) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/admin/users') {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`admin-user-list:${ctx.user.id}`, 60, 30);
        const { limit } = adminUserListQueryDto(ctx.url.searchParams);
        ctx.sendJson(200, await ctx.auth.listUsers(ctx.domainId, limit));
        return true;
    }

    if (method === 'POST' && (match = ADMIN_USER_STATUS.exec(path))) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`admin-user-status:${ctx.user.id}`, 60, 30);
        const body = await ctx.readJsonBody(4 * 1024);
        const { status, reason, requested } = adminUserStatusRequestDto(body);
        const target = Number(match[1]);
        let result: any;
        try {
            result = await ctx.auth.setUserStatus(ctx.domainId, target, status, ctx.user.id);
        } catch (error: any) {
            const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
            await ctx.service.log(ctx.domainId, ctx.user.id, 'admin.user.status.denied', `${target}:${requested}:${code}`);
            throw error;
        }
        const reasonSuffix = typeof reason === 'string' && reason ? `:${reason}` : '';
        await ctx.service.log(ctx.domainId, ctx.user.id, 'admin.user.status', `${target}:${requested}${reasonSuffix}`);
        ctx.sendJson(200, result);
        return true;
    }

    if (method === 'GET' && path === '/dev/outbox') {
        if (!ctx.devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
        ctx.sendJson(200, ctx.devOutbox());
        return true;
    }

    if (method === 'POST' && path === '/dev/role') {
        if (!ctx.devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
        const body = await ctx.readJsonBody(16 * 1024);
        ctx.session.user = devRoleRequestDto(body);
        await ctx.auth.updateSessionUser(ctx.domainId, ctx.session.sid, ctx.session.user, true);
        ctx.sendJson(200, sessionPayloadDto(ctx.session, true));
        return true;
    }

    return false;
};

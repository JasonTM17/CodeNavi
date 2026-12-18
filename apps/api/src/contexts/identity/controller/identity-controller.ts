import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    adminUserListQueryDto,
    adminUserStatusRequestDto,
    devRoleRequestDto,
    emailUpdateRequestDto,
    emailVerificationRequestDto,
    emailVerifyTokenRequestDto,
} from '../dto/identity-dto.ts';
import {
    loginRequestDto,
    oidcCallbackDto,
    oidcCallbackErrorCode,
    oidcProvidersDto,
    passwordChangeRequestDto,
} from '../dto/identity-dto.ts';
import {
    passwordForgotRequestDto,
    passwordResetRequestDto,
    registerRequestDto,
    reissuedSessionDto,
    sessionPayloadDto,
} from '../dto/identity-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

const OIDC_START = /^\/auth\/oidc\/([a-z0-9-]+)\/start$/;
const OIDC_CALLBACK = /^\/auth\/oidc\/([a-z0-9-]+)\/callback$/;
const ADMIN_USER_STATUS = /^\/admin\/users\/(\d+)\/status$/;

/** Adopt a freshly issued session and answer with its rotated cookie. */
async function reissueSession(ctx: ApiContext, status: number) {
    await ctx.auth.revokeSession(ctx.domainId, ctx.session.sid);
    const created = await ctx.auth.createSession(ctx.domainId, ctx.session.user);
    ctx.session.sid = created.sid;
    ctx.session.csrfToken = created.csrfToken;
    ctx.sendJson(
        status,
        reissuedSessionDto(ctx.session.user, created.csrfToken),
        { 'Set-Cookie': ctx.sessionCookie(created.sid) },
    );
}

/**
 * Identity context HTTP surface: session echo, credential lifecycle and the
 * dev-local role switch. Owns nothing but `AuthService` and the session object.
 */
export const handleIdentityApi: ApiRouteHandler = async (ctx) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'GET' && path === '/session') {
        ctx.sendJson(200, sessionPayloadDto(ctx.session, ctx.devLocal));
        return true;
    }

    if (method === 'GET' && path === '/admin/users') {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`admin-user-list:${ctx.user.id}`, 60, 30);
        const { limit } = adminUserListQueryDto(ctx.url.searchParams);
        ctx.sendJson(200, await ctx.auth.listUsers(ctx.domainId, limit));
        return true;
    }

    if (method === 'POST' && path === '/auth/register') {
        if (ctx.session.user.id !== 0 && !ctx.devLocal) domain.fail('ALREADY_AUTHENTICATED', 409);
        const body = await ctx.readJsonBody(16 * 1024);
        registerRequestDto(body);
        await ctx.rateLimiter.check(`auth-register:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 5);
        ctx.session.user = await ctx.auth.register(ctx.domainId, body);
        await reissueSession(ctx, 201);
        return true;
    }

    if (method === 'POST' && path === '/auth/login') {
        const body = await ctx.readJsonBody(16 * 1024);
        loginRequestDto(body);
        await ctx.rateLimiter.check(
            `auth-login:${ctx.req.socket.remoteAddress || 'unknown'}:${String(body.username || '').toLowerCase()}`,
            60,
            10,
        );
        ctx.session.user = await ctx.auth.authenticate(ctx.domainId, body);
        await reissueSession(ctx, 200);
        return true;
    }

    if (method === 'POST' && path === '/auth/logout') {
        await ctx.auth.revokeSession(ctx.domainId, ctx.session.sid);
        ctx.sendJson(200, { ok: true }, { 'Set-Cookie': ctx.sessionCookie('', 0) });
        return true;
    }

    if (method === 'POST' && path === '/auth/password/change') {
        ctx.requireSignedIn();
        const body = await ctx.readJsonBody(16 * 1024);
        passwordChangeRequestDto(body);
        await ctx.rateLimiter.check(`auth-password:${ctx.session.user.id}`, 60, 10);
        await ctx.auth.changePassword(ctx.domainId, ctx.session.user.id, body.currentPassword, body.newPassword);
        ctx.sendJson(200, { ok: true }, { 'Set-Cookie': ctx.sessionCookie('', 0) });
        return true;
    }

    if (method === 'POST' && path === '/auth/password/forgot') {
        const body = await ctx.readJsonBody(4 * 1024);
        passwordForgotRequestDto(body);
        await ctx.rateLimiter.check(`auth-forgot:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 5);
        await ctx.auth.requestPasswordReset(ctx.domainId, body);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'POST' && path === '/auth/password/reset') {
        const body = await ctx.readJsonBody(4 * 1024);
        passwordResetRequestDto(body);
        await ctx.rateLimiter.check(`auth-reset:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 10);
        await ctx.auth.resetPassword(ctx.domainId, body.token, body.password);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'GET' && path === '/auth/email/status') {
        ctx.requireSignedIn();
        ctx.sendJson(200, await ctx.auth.getEmailStatus(ctx.domainId, ctx.session.user.id));
        return true;
    }

    if (method === 'POST' && path === '/auth/email/update') {
        ctx.requireSignedIn();
        const body = await ctx.readJsonBody(4 * 1024);
        emailUpdateRequestDto(body);
        await ctx.rateLimiter.check(`auth-email-update:${ctx.session.user.id}`, 60, 10);
        await ctx.auth.updateEmail(ctx.domainId, ctx.session.user.id, body);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'POST' && path === '/auth/email/verify/request') {
        ctx.requireSignedIn();
        const body = await ctx.readJsonBody(1024);
        emailVerificationRequestDto(body);
        await ctx.rateLimiter.check(`auth-email-req:${ctx.session.user.id}`, 60, 5);
        const result = await ctx.auth.requestEmailVerification(ctx.domainId, ctx.session.user.id);
        ctx.sendJson(200, { ok: true, deliverable: result.deliverable });
        return true;
    }

    if (method === 'POST' && path === '/auth/email/verify') {
        const body = await ctx.readJsonBody(4 * 1024);
        emailVerifyTokenRequestDto(body);
        await ctx.rateLimiter.check(`auth-email-verify:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 10);
        await ctx.auth.verifyEmail(ctx.domainId, body.token);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'GET' && path === '/dev/outbox') {
        if (!ctx.devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
        ctx.sendJson(200, ctx.devOutbox());
        return true;
    }

    if (method === 'GET' && path === '/auth/oidc/providers') {
        ctx.sendJson(200, oidcProvidersDto(ctx.oidc));
        return true;
    }

    if (method === 'GET' && (match = OIDC_START.exec(path))) {
        await ctx.rateLimiter.check(`oidc-start:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 20);
        const target = await ctx.oidc.startAuth(
            ctx.domainId,
            match[1],
            ctx.oidcRedirectUri(match[1]),
            ctx.session.sid,
        );
        ctx.sendRedirect(302, target);
        return true;
    }

    if (method === 'GET' && (match = OIDC_CALLBACK.exec(path))) {
        await ctx.rateLimiter.check(`oidc-callback:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 20);
        const redirectUri = ctx.oidcRedirectUri(match[1]);
        try {
            const { identity, profile } = await ctx.oidc.validateCallback(
                ctx.domainId,
                match[1],
                oidcCallbackDto(ctx.url.searchParams),
                redirectUri,
                ctx.session.sid,
            );
            const user = await ctx.auth.resolveExternalIdentity(ctx.domainId, identity, profile);
            await ctx.auth.revokeSession(ctx.domainId, ctx.session.sid);
            const created = await ctx.auth.createSession(ctx.domainId, user);
            ctx.session.sid = created.sid;
            ctx.session.user = user;
            ctx.session.csrfToken = created.csrfToken;
            ctx.sendRedirect(302, '/codenavi/account', { 'Set-Cookie': ctx.sessionCookie(created.sid) });
        } catch (error: any) {
            ctx.sendRedirect(302, `/codenavi/account?authError=${oidcCallbackErrorCode(error)}`);
        }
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

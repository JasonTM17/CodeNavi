import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    emailUpdateRequestDto,
    emailVerificationRequestDto,
    emailVerifyTokenRequestDto,
    loginRequestDto,
    passwordChangeRequestDto,
    passwordForgotRequestDto,
    passwordResetRequestDto,
    registerRequestDto,
    reissuedSessionDto,
    sessionPayloadDto,
} from '../dto/identity-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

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
 * Identity sub-controller owning session inspection, local registration/login/logout,
 * password lifecycle, and email verification endpoints.
 */
export const handleAuthApi: ApiRouteHandler = async (ctx) => {
    const { method, path } = ctx;

    if (method === 'GET' && (path === '/auth/session' || path === '/session')) {
        ctx.sendJson(200, sessionPayloadDto(ctx.session, ctx.devLocal));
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

    return false;
};

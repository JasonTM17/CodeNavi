import { createRequire } from 'node:module';
import { buildUser, type RoleName } from '../../domain/constants.ts';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const OIDC_START = /^\/auth\/oidc\/([a-z0-9-]+)\/start$/;
const OIDC_CALLBACK = /^\/auth\/oidc\/([a-z0-9-]+)\/callback$/;
const ADMIN_USER_STATUS = /^\/admin\/users\/(\d+)\/status$/;

const ROLE_NAMES: Record<RoleName, string> = {
    guest: 'Guest',
    learner: 'Học viên CodeNavi',
    author: 'Biên soạn viên',
    admin: 'Dev Engineer',
};

function sessionPayload(ctx: ApiContext, withRole: boolean) {
    const user = ctx.session.user;
    const payload = {
        domainId: ctx.session.domainId,
        csrfToken: ctx.session.csrfToken,
        user: user.id ? { id: user.id, name: user.name } : null,
        permissions: {
            author: user.permissions.author,
            publish: user.permissions.publish,
            rejudge: user.permissions.rejudge,
        },
    };
    return withRole ? { ...payload, role: user.role, devLocal: true } : payload;
}

/** Adopt a freshly issued session and answer with its rotated cookie. */
async function reissueSession(ctx: ApiContext, status: number) {
    await ctx.auth.revokeSession(ctx.domainId, ctx.session.sid);
    const created = await ctx.auth.createSession(ctx.domainId, ctx.session.user);
    ctx.session.sid = created.sid;
    ctx.session.csrfToken = created.csrfToken;
    ctx.sendJson(
        status,
        { ok: true, user: { id: ctx.session.user.id, name: ctx.session.user.name }, csrfToken: created.csrfToken },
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
        ctx.sendJson(200, sessionPayload(ctx, ctx.devLocal));
        return true;
    }

    if (method === 'POST' && path === '/auth/register') {
        if (ctx.session.user.id !== 0 && !ctx.devLocal) domain.fail('ALREADY_AUTHENTICATED', 409);
        const body = await ctx.readJsonBody(16 * 1024);
        const registerKeys = Object.keys(body || {});
        if (
            !body ||
            !registerKeys.includes('username') ||
            !registerKeys.includes('password') ||
            registerKeys.some((key) => !['username', 'password', 'displayName', 'email'].includes(key))
        ) {
            domain.fail('INVALID_BODY', 400);
        }
        await ctx.rateLimiter.check(`auth-register:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 5);
        ctx.session.user = await ctx.auth.register(ctx.domainId, body);
        await reissueSession(ctx, 201);
        return true;
    }

    if (method === 'POST' && path === '/auth/login') {
        const body = await ctx.readJsonBody(16 * 1024);
        if (!body || Object.keys(body).sort().join(',') !== 'password,username') domain.fail('INVALID_BODY', 400);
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
        if (!body || Object.keys(body).sort().join(',') !== 'currentPassword,newPassword') {
            domain.fail('INVALID_BODY', 400);
        }
        await ctx.rateLimiter.check(`auth-password:${ctx.session.user.id}`, 60, 10);
        await ctx.auth.changePassword(ctx.domainId, ctx.session.user.id, body.currentPassword, body.newPassword);
        ctx.sendJson(200, { ok: true }, { 'Set-Cookie': ctx.sessionCookie('', 0) });
        return true;
    }

    if (method === 'POST' && path === '/auth/password/forgot') {
        const body = await ctx.readJsonBody(4 * 1024);
        if (!body || Object.keys(body).sort().join(',') !== 'username') domain.fail('INVALID_BODY', 400);
        await ctx.rateLimiter.check(`auth-forgot:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 5);
        await ctx.auth.requestPasswordReset(ctx.domainId, body);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'POST' && path === '/auth/password/reset') {
        const body = await ctx.readJsonBody(4 * 1024);
        if (!body || Object.keys(body).sort().join(',') !== 'password,token') domain.fail('INVALID_BODY', 400);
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
        if (!body || Object.keys(body).sort().join(',') !== 'email') domain.fail('INVALID_BODY', 400);
        await ctx.rateLimiter.check(`auth-email-update:${ctx.session.user.id}`, 60, 10);
        await ctx.auth.updateEmail(ctx.domainId, ctx.session.user.id, body);
        ctx.sendJson(200, { ok: true });
        return true;
    }

    if (method === 'POST' && path === '/auth/email/verify/request') {
        ctx.requireSignedIn();
        const body = await ctx.readJsonBody(1024);
        if (Object.keys(body || {}).length) domain.fail('INVALID_BODY', 400);
        await ctx.rateLimiter.check(`auth-email-req:${ctx.session.user.id}`, 60, 5);
        const result = await ctx.auth.requestEmailVerification(ctx.domainId, ctx.session.user.id);
        ctx.sendJson(200, { ok: true, deliverable: result.deliverable });
        return true;
    }

    if (method === 'POST' && path === '/auth/email/verify') {
        const body = await ctx.readJsonBody(4 * 1024);
        if (!body || Object.keys(body).sort().join(',') !== 'token') domain.fail('INVALID_BODY', 400);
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
        ctx.sendJson(200, {
            providers: ctx.oidc.providerKeys().map((key) => ({
                key,
                displayName: ctx.oidc.provider(key).displayName || key,
            })),
        });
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
                { code: ctx.url.searchParams.get('code'), state: ctx.url.searchParams.get('state') },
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
            const code =
                typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'OIDC_FAILED';
            ctx.sendRedirect(302, `/codenavi/account?authError=${code}`);
        }
        return true;
    }

    if (method === 'POST' && (match = ADMIN_USER_STATUS.exec(path))) {
        ctx.requirePerm(ctx.user.permissions.rejudge);
        await ctx.rateLimiter.check(`admin-user-status:${ctx.user.id}`, 60, 30);
        const body = await ctx.readJsonBody(4 * 1024);
        if (Object.keys(body).some((key) => key !== 'status' && key !== 'reason')) domain.fail('UNEXPECTED_FIELD', 400);
        if (
            'reason' in body &&
            (typeof body.reason !== 'string' ||
                !body.reason.length ||
                body.reason.length > 200 ||
                Array.from(body.reason).some((ch: string) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127))
        ) {
            domain.fail('INVALID_BODY', 400);
        }
        const target = Number(match[1]);
        // Control characters are stripped before the value reaches the audit log, so a
        // crafted status cannot forge a log line.
        const requested = Array.from(String(body.status))
            .filter((ch: string) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
            .join('')
            .slice(0, 50);
        let result: any;
        try {
            result = await ctx.auth.setUserStatus(ctx.domainId, target, body.status, ctx.user.id);
        } catch (error: any) {
            const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
            await ctx.service.log(ctx.domainId, ctx.user.id, 'admin.user.status.denied', `${target}:${requested}:${code}`);
            throw error;
        }
        const reason = typeof body.reason === 'string' && body.reason ? `:${body.reason}` : '';
        await ctx.service.log(ctx.domainId, ctx.user.id, 'admin.user.status', `${target}:${requested}${reason}`);
        ctx.sendJson(200, result);
        return true;
    }

    if (method === 'POST' && path === '/dev/role') {
        if (!ctx.devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
        const body = await ctx.readJsonBody(16 * 1024);
        const role = body.role as RoleName;
        if (!['guest', 'learner', 'author', 'admin'].includes(role)) domain.fail('INVALID_ROLE', 400);
        const uid =
            role === 'guest'
                ? 0
                : Number.isSafeInteger(body.id) && body.id >= 1
                  ? body.id
                  : role === 'learner'
                    ? 2
                    : 1;
        const name =
            typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : ROLE_NAMES[role];
        ctx.session.user = buildUser(uid, name, role);
        await ctx.auth.updateSessionUser(ctx.domainId, ctx.session.sid, ctx.session.user, true);
        ctx.sendJson(200, sessionPayload(ctx, true));
        return true;
    }

    return false;
};

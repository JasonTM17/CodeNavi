import { createRequire } from 'node:module';
import { buildUser, type RoleName } from '../../domain/constants.ts';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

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

    if (method === 'GET' && path === '/session') {
        ctx.sendJson(200, sessionPayload(ctx, ctx.devLocal));
        return true;
    }

    if (method === 'POST' && path === '/auth/register') {
        if (ctx.session.user.id !== 0 && !ctx.devLocal) domain.fail('ALREADY_AUTHENTICATED', 409);
        const body = await ctx.readJsonBody(16 * 1024);
        if (!body || !['password,username', 'displayName,password,username'].includes(Object.keys(body).sort().join(','))) {
            domain.fail('INVALID_BODY', 400);
        }
        ctx.rateLimiter.check(`auth-register:${ctx.req.socket.remoteAddress || 'unknown'}`, 60, 5);
        ctx.session.user = await ctx.auth.register(ctx.domainId, body);
        await reissueSession(ctx, 201);
        return true;
    }

    if (method === 'POST' && path === '/auth/login') {
        const body = await ctx.readJsonBody(16 * 1024);
        if (!body || Object.keys(body).sort().join(',') !== 'password,username') domain.fail('INVALID_BODY', 400);
        ctx.rateLimiter.check(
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
        ctx.rateLimiter.check(`auth-password:${ctx.session.user.id}`, 60, 10);
        await ctx.auth.changePassword(ctx.domainId, ctx.session.user.id, body.currentPassword, body.newPassword);
        ctx.sendJson(200, { ok: true }, { 'Set-Cookie': ctx.sessionCookie('', 0) });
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

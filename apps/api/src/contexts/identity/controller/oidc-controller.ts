import type { ApiRouteHandler } from '../../../transport/api-context.ts';
import { oidcCallbackDto, oidcCallbackErrorCode, oidcProvidersDto } from '../dto/identity-dto.ts';

const OIDC_START = /^\/auth\/oidc\/([a-z0-9-]+)\/start$/;
const OIDC_CALLBACK = /^\/auth\/oidc\/([a-z0-9-]+)\/callback$/;

/**
 * Identity sub-controller owning external OIDC provider discovery and
 * Authorization Code + PKCE start/callback endpoints.
 */
export const handleOidcApi: ApiRouteHandler = async (ctx) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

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

    return false;
};

import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { ApiMiddleware } from '../types.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Public POST endpoints that a guest session is allowed to call before sign-in.
 */
export const PUBLIC_POST_PATHS = new Set<string>([
    '/dev/role',
    '/auth/register',
    '/auth/login',
    // Logout must stay reachable with an expired or revoked sid: the handler only
    // revokes the caller's own session, and CSRF/origin checks still run first.
    '/auth/logout',
    '/auth/password/forgot',
    '/auth/password/reset',
    '/auth/email/verify',
]);

export function requirePerm(allowed: boolean) {
    if (!allowed) domain.fail('PERMISSION_DENIED', 403);
}

export function requireSignedIn(user: AuthUser) {
    if (!user.id || user.role === 'guest') domain.fail('AUTHENTICATION_REQUIRED', 401);
}

/**
 * Rejects any API call when the session lacks base `view` permission.
 */
export function createViewPermissionMiddleware(): ApiMiddleware {
    return async function viewPermissionMiddleware(ctx, next) {
        requirePerm(ctx.session.user.permissions.view);
        await next();
    };
}

/**
 * Enforces signed-in identity on all state-changing POST routes except the
 * explicit public auth allowlist.
 */
export function createPostAuthMiddleware(): ApiMiddleware {
    return async function postAuthMiddleware(ctx, next) {
        if (ctx.method === 'POST' && !PUBLIC_POST_PATHS.has(ctx.path)) {
            requireSignedIn(ctx.session.user);
        }
        await next();
    };
}

import { createRequire } from 'node:module';
import type { ApiMiddleware } from '../types.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/** Methods that cannot mutate state, so they need no origin/token check. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Enforces same-origin and X-CodeNavi-CSRF token validation on unsafe API calls.
 * Every method outside the safe set is checked, so a future PUT/PATCH/DELETE
 * route is covered by construction instead of relying on "we only wrote POSTs".
 */
export function createCsrfGuardMiddleware(): ApiMiddleware {
    return async function csrfGuardMiddleware(ctx, next) {
        if (!SAFE_METHODS.has(ctx.method)) {
            domain.assertSameOrigin(
                { headers: ctx.req.headers, host: ctx.req.headers.host },
                ctx.session.csrfToken,
                ctx.req.headers['x-codenavi-csrf'],
            );
        }
        await next();
    };
}

import { createRequire } from 'node:module';
import type { ApiMiddleware } from '../types.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Enforces same-origin and X-CodeNavi-CSRF token validation on POST API calls.
 */
export function createCsrfGuardMiddleware(): ApiMiddleware {
    return async function csrfGuardMiddleware(ctx, next) {
        if (ctx.method === 'POST') {
            domain.assertSameOrigin(
                { headers: ctx.req.headers, host: ctx.req.headers.host },
                ctx.session.csrfToken,
                ctx.req.headers['x-codenavi-csrf'],
            );
        }
        await next();
    };
}

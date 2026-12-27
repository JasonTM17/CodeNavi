import { staticSecurityHeaders } from '../../platform/http/response.ts';
import type { HttpMiddleware } from '../types.ts';

export interface SecurityHeadersOptions {
    hsts: boolean;
}

/**
 * Applies baseline OWASP security headers and echoes X-Request-Id on every HTTP response.
 */
export function createSecurityHeadersMiddleware(options: SecurityHeadersOptions): HttpMiddleware {
    const headers = Object.entries(staticSecurityHeaders({ hsts: options.hsts }));
    return async function securityHeadersMiddleware(state, next) {
        for (const [name, value] of headers) {
            state.res.setHeader(name, value);
        }
        state.res.setHeader('X-Request-Id', state.requestId);
        await next();
    };
}

import { sendJson } from '../../platform/http/response.ts';
import type { MetricsRegistry, StructuredLogger } from '../../platform/observability/index.ts';
import type { HttpMiddleware } from '../types.ts';

export interface HttpErrorHandlerDeps {
    metrics: MetricsRegistry;
    logger: StructuredLogger;
}

/**
 * Top-level HTTP error boundary that catches unexpected exceptions outside
 * the API router, records Prometheus error metrics + structured logs, and
 * returns a sanitized 500 JSON payload with requestId correlation.
 */
export function createHttpErrorHandlerMiddleware(deps: HttpErrorHandlerDeps): HttpMiddleware {
    return async function httpErrorHandlerMiddleware(state, next) {
        try {
            await next();
        } catch (error) {
            deps.metrics.incCounter('codenavi_http_errors_total', {
                route: state.routeTemplate,
                status: '500',
                code: 'INTERNAL_ERROR',
            });
            deps.logger.error('http.error', {
                requestId: state.requestId,
                method: state.method,
                route: state.routeTemplate,
                status: 500,
                code: 'INTERNAL_ERROR',
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            if (!state.res.headersSent) {
                sendJson(state.res, 500, { error: { code: 'INTERNAL_ERROR', requestId: state.requestId } });
            }
        }
    };
}

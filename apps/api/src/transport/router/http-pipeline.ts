import type { IncomingMessage, ServerResponse } from 'node:http';
import { normalizeRouteTemplate, resolveRequestId } from '../../platform/observability/index.ts';
import { composeMiddleware } from '../middleware/compose.ts';
import { API_BASE_PATH, type HttpEdgeController, type HttpMiddleware, type HttpRequestState } from '../types.ts';

export interface HttpPipelineDeps {
    middlewares: readonly HttpMiddleware[];
    systemController: HttpEdgeController;
    handleApiRequest: (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => Promise<void>;
    staticController: HttpEdgeController;
}

/**
 * Top-level HTTP edge request dispatcher. Runs the composed edge middlewares
 * (telemetry -> error boundary -> security headers), parses URL + normalized
 * route template, then dispatches to system controller, API router, or static
 * SPA controller before falling through to 404.
 */
export function createHttpPipeline(deps: HttpPipelineDeps) {
    const runEdge = composeMiddleware<HttpRequestState>(deps.middlewares, async (state) => {
        const url = new URL(state.req.url || '/', `http://${state.req.headers.host || '127.0.0.1'}`);
        state.url = url;
        state.pathname = url.pathname;
        state.routeTemplate = normalizeRouteTemplate(url.pathname);

        if (await deps.systemController(state)) return;

        if (url.pathname.startsWith(API_BASE_PATH)) {
            await deps.handleApiRequest(state.req, state.res, url, state.requestId);
            return;
        }

        if (await deps.staticController(state)) return;

        state.res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        state.res.end('Not found');
    });

    return async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const state: HttpRequestState = {
            req,
            res,
            method: (req.method || 'GET').toUpperCase(),
            requestId: resolveRequestId(req.headers['x-request-id']),
            startedNs: process.hrtime.bigint(),
            routeTemplate: '/__unmatched__',
        };
        await runEdge(state);
    };
}

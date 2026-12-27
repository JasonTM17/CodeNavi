import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthUser } from '../../domain/constants.ts';
import { positiveInt, readJsonBody as readBody } from '../../platform/http/request.ts';
import { sendError, sendJson as writeJson } from '../../platform/http/response.ts';
import { buildOpenApiDocument } from '../openapi.ts';
import { API_ROUTE_CATALOG } from '../routes/index.ts';
import {
    composeMiddleware,
    createCsrfGuardMiddleware,
    createPostAuthMiddleware,
    createViewPermissionMiddleware,
    requirePerm,
    requireSignedIn,
} from '../middleware/index.ts';
import {
    API_BASE_PATH,
    type ApiContext,
    type ApiMiddleware,
    type ApiRouteHandler,
    type ApiRouterDeps,
    type ApiSession,
} from '../types.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Composes the API middleware stack (view permission -> OpenAPI short-circuit ->
 * POST auth guard -> CSRF same-origin guard) ahead of the mounted bounded-context
 * route handlers.
 */
export function createApiRouter(deps: ApiRouterDeps, routes: ApiRouteHandler[]) {
    const authorizeProblem = async (problemId: number, user: AuthUser) => {
        const pdoc = await deps.service.getProblemDoc(deps.domainId, problemId);
        if (!pdoc || !deps.service.canViewProblem(pdoc, user)) domain.fail('PROBLEM_NOT_FOUND', 404);
        return pdoc;
    };

    const openApiDocument = buildOpenApiDocument();
    const routeCatalogPayload = {
        basePath: API_BASE_PATH,
        version: 'v1',
        groups: API_ROUTE_CATALOG,
    };
    const openApiMiddleware: ApiMiddleware = async (ctx, next) => {
        if (ctx.method === 'GET' && ctx.path === '/openapi.json') {
            ctx.sendJson(200, openApiDocument);
            return;
        }
        if (ctx.method === 'GET' && ctx.path === '/system/routes') {
            ctx.sendJson(200, routeCatalogPayload);
            return;
        }
        await next();
    };

    const runApiPipeline = composeMiddleware<ApiContext>(
        [
            createViewPermissionMiddleware(),
            openApiMiddleware,
            createPostAuthMiddleware(),
            createCsrfGuardMiddleware(),
        ],
        async (ctx) => {
            for (const route of routes) {
                if (await route(ctx)) return;
            }
            domain.fail('ROUTE_NOT_FOUND', 404);
        },
    );

    return async function handleApi(
        req: IncomingMessage,
        res: ServerResponse,
        url: URL,
        session: ApiSession,
        baseHeaders: Record<string, string> = {},
        meta: { requestId?: string } = {},
    ) {
        const path = url.pathname.slice(API_BASE_PATH.length) || '/';
        const method = (req.method || 'GET').toUpperCase();
        const requestId = meta.requestId;
        const ctx: ApiContext = {
            req,
            method,
            path,
            url,
            domainId: deps.domainId,
            devLocal: deps.devLocal,
            requestId,
            session,
            get user() {
                return session.user;
            },
            service: deps.service,
            auth: deps.auth,
            oidc: deps.oidc,
            rateLimiter: deps.rateLimiter,
            sessionCookie: deps.sessionCookie,
            oidcRedirectUri: (providerKey) => deps.oidcRedirectUri(providerKey, req.headers.host),
            devOutbox: deps.devOutbox,
            readJsonBody: (maxBytes) => readBody(req, maxBytes),
            sendJson: (status, body, extraHeaders) => writeJson(res, status, body, { ...baseHeaders, ...extraHeaders }),
            sendRedirect: (status, location, extraHeaders) => {
                res.writeHead(status, { ...baseHeaders, ...extraHeaders, Location: location });
                res.end();
            },
            requirePerm,
            requireSignedIn: () => requireSignedIn(session.user),
            authorizeProblem: (problemId) => authorizeProblem(problemId, session.user),
            authorizeAuthorProblem: async (pidRaw) => {
                requireSignedIn(session.user);
                const pid = positiveInt(pidRaw, 'PROBLEM_ID');
                const pdoc = await authorizeProblem(pid, session.user);
                const owns = pdoc.owner === session.user.id;
                // Object scope: an author may act only on problems it owns. Staff
                // (rejudge capability) is the explicit cross-owner grant; the role's
                // own `publish` flag alone never widens scope to another author.
                const staff = session.user.permissions.rejudge;
                if (!(owns && session.user.permissions.author) && !staff) {
                    domain.fail('PERMISSION_DENIED', 403);
                }
                return pdoc;
            },
            authorizePrivateProblem: async (pidRaw) => {
                const pdoc = await ctx.authorizeAuthorProblem(pidRaw);
                requirePerm(session.user.permissions.readProblemData);
                return pdoc;
            },
        };

        try {
            await runApiPipeline(ctx);
        } catch (error) {
            const sent = sendError(res, error, baseHeaders, { requestId });
            deps.onError?.({
                status: sent.status,
                code: sent.code,
                error,
                path,
                method,
                uid: session.user.id,
                requestId,
            });
        }
    };
}

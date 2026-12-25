import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthUser } from '../domain/constants.ts';
import type { CodeNaviService } from '../application/codenavi-service.ts';
import type { IdentityPort, OidcPort } from '../platform/contracts/ports.ts';
import type { RateLimiter } from '../platform/http/rate-limit.ts';
import { positiveInt, readJsonBody as readBody } from '../platform/http/request.ts';
import { sendError, sendJson as writeJson } from '../platform/http/response.ts';
import { buildOpenApiDocument } from './openapi.ts';

const require = createRequire(import.meta.url);
const domain = require('../domain/validation.cjs');

export const API_BASE_PATH = '/codenavi/api/v1';

export interface ApiSession {
    sid: string;
    domainId: string;
    csrfToken: string;
    user: AuthUser;
}

/**
 * Everything a context route module is allowed to see. Routes never reach for
 * the store, the session implementation or another context's internals; they
 * get one bound object per request. That is the seam a future service reuses
 * when its handlers move behind an HTTP edge of their own.
 */
export interface ApiContext {
    req: IncomingMessage;
    method: string;
    path: string;
    url: URL;
    domainId: string;
    devLocal: boolean;
    readonly requestId?: string;
    session: ApiSession;
    /** Live view of `session.user`; auth routes may replace it mid-request. */
    readonly user: AuthUser;
    service: CodeNaviService;
    auth: IdentityPort;
    /** External identity providers; the identity context never sees JWKS or nonces. */
    oidc: OidcPort;
    rateLimiter: RateLimiter;
    /** Injected so only the identity context owns the auth-cookie format. */
    sessionCookie(sid: string, maxAge?: number): string;
    /** Absolute callback URL for a provider; owned by the process config, never by the Host header in production. */
    oidcRedirectUri(providerKey: string): string;
    /** Dev-local delivery outbox; empty in production, where real mail hooks run. */
    devOutbox(): { passwordResets: unknown[]; emailVerifications: unknown[] };
    readJsonBody(maxBytes: number): Promise<any>;
    sendJson(status: number, body: unknown, extraHeaders?: Record<string, string>): void;
    sendRedirect(status: number, location: string, extraHeaders?: Record<string, string>): void;
    requirePerm(allowed: boolean): void;
    requireSignedIn(): void;
    authorizeProblem(problemId: number): Promise<any>;
    authorizeAuthorProblem(pidRaw: string): Promise<any>;
    authorizePrivateProblem(pidRaw: string): Promise<any>;
}

export interface ApiRouterDeps {
    service: CodeNaviService;
    auth: IdentityPort;
    oidc: OidcPort;
    rateLimiter: RateLimiter;
    domainId: string;
    devLocal: boolean;
    sessionCookie(sid: string, maxAge?: number): string;
    oidcRedirectUri(providerKey: string, host?: string): string;
    devOutbox(): { passwordResets: unknown[]; emailVerifications: unknown[] };
    onError?(info: {
        status: number;
        code: string;
        error: unknown;
        path: string;
        method: string;
        uid: number;
        requestId?: string;
    }): void;
}

/**
 * A context handler claims a request by returning true. Returning false means
 * "not my route", so the next context in the mount order gets the same chance.
 */
export type ApiRouteHandler = (ctx: ApiContext) => Promise<boolean>;

export function requirePerm(allowed: boolean) {
    if (!allowed) domain.fail('PERMISSION_DENIED', 403);
}

export function requireSignedIn(user: AuthUser) {
    if (!user.id || user.role === 'guest') domain.fail('AUTHENTICATION_REQUIRED', 401);
}

export function createApiRouter(deps: ApiRouterDeps, routes: ApiRouteHandler[]) {
    const authorizeProblem = (problemId: number, user: AuthUser) => {
        return (async () => {
            const pdoc = await deps.service.getProblemDoc(deps.domainId, problemId);
            if (!pdoc || !deps.service.canViewProblem(pdoc, user)) domain.fail('PROBLEM_NOT_FOUND', 404);
            return pdoc;
        })();
    };

    const openApiDocument = buildOpenApiDocument();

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
                if (!(owns && session.user.permissions.author) && !session.user.permissions.publish) {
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
            requirePerm(session.user.permissions.view);
            if (method === 'GET' && path === '/openapi.json') {
                writeJson(res, 200, openApiDocument, baseHeaders);
                return;
            }
            if (method === 'POST') {
                if (!['/dev/role', '/auth/register', '/auth/login', '/auth/password/forgot', '/auth/password/reset', '/auth/email/verify'].includes(path)) {
                    requireSignedIn(session.user);
                }
                domain.assertSameOrigin(
                    { headers: req.headers, host: req.headers.host },
                    session.csrfToken,
                    req.headers['x-codenavi-csrf'],
                );
            }
            for (const route of routes) {
                if (await route(ctx)) return;
            }
            domain.fail('ROUTE_NOT_FOUND', 404);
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

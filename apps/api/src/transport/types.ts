import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthUser } from '../domain/constants.ts';
import type { CodeNaviService } from '../application/codenavi-service.ts';
import type { IdentityPort, OidcPort } from '../platform/contracts/ports.ts';
import type { RateLimiter } from '../platform/http/rate-limit.ts';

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

export type NextFn = () => Promise<void>;

export type ApiMiddleware = (ctx: ApiContext, next: NextFn) => Promise<void>;

export interface HttpRequestState {
    req: IncomingMessage;
    res: ServerResponse;
    method: string;
    requestId: string;
    startedNs: bigint;
    routeTemplate: string;
    url?: URL;
    pathname?: string;
}

export type HttpMiddleware = (state: HttpRequestState, next: NextFn) => Promise<void>;

export type HttpEdgeController = (state: HttpRequestState) => Promise<boolean>;

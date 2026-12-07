import type { AuthUser } from '../domain/constants.ts';
import type { CodeNaviService } from '../modules/core/codenavi-service.ts';

export interface SessionState {
    sid: string;
    domainId: string;
    csrfToken: string;
    user: AuthUser;
}

/**
 * Narrow context passed to bounded-context HTTP route modules.
 *
 * Route modules own URL decoding and authorization policy for their bounded
 * context; the app shell owns transport, sessions, cookies, CSRF and errors.
 */
export interface ApiRouteContext {
    method: string;
    path: string;
    url: URL;
    session: SessionState;
    service: CodeNaviService;
    readJsonBody(maxBytes: number): Promise<any>;
    sendJson(status: number, body: unknown, extraHeaders?: Record<string, string>): void;
    requirePerm(allowed: boolean): void;
    requireSignedIn(user: AuthUser): void;
    authorizeProblem(problemId: number, user: AuthUser): Promise<any>;
    authorizeAuthorProblem(pidRaw: string, user: AuthUser): Promise<any>;
    authorizePrivateProblem(pidRaw: string, user: AuthUser): Promise<any>;
    rateLimit(key: string, windowSeconds: number, limit: number): void;
    positiveInt(value: unknown, name: string): number;
}

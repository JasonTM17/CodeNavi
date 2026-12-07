import type { AuthUser } from '../domain/constants.ts';
import type { CodeNaviService } from '../modules/core/codenavi-service.ts';

export interface SessionState {
    sid: string;
    domainId: string;
    csrfToken: string;
    user: AuthUser;
    expiresAt?: Date;
    persistent?: boolean;
}

/**
 * Narrow context passed to bounded-context HTTP route modules.
 *
 * Route modules own URL decoding and authorization policy for their bounded
 * context; the app shell owns transport, sessions, cookies, CSRF and errors.
 */
export interface AuthActionResult {
    status: number;
    body: unknown;
    headers?: Record<string, string>;
}

export interface AuthApi {
    register(body: any): Promise<AuthActionResult>;
    login(body: any): Promise<AuthActionResult>;
    logout(): Promise<AuthActionResult>;
    changePassword(body: any): Promise<AuthActionResult>;
    requestPasswordReset(body: any): Promise<AuthActionResult>;
    confirmPasswordReset(body: any): Promise<AuthActionResult>;
    setSuspended(uid: number, suspended: boolean): Promise<AuthActionResult>;
    setRole(uid: number, role: string): Promise<AuthActionResult>;
    listUsers(limit: number): Promise<AuthActionResult>;
}

export interface ApiRouteContext {
    method: string;
    path: string;
    url: URL;
    clientAddress: string;
    session: SessionState;
    service: CodeNaviService;
    auth: AuthApi;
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

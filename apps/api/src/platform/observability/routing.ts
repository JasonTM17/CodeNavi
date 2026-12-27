import { randomBytes } from 'node:crypto';

/** Request correlation and bounded telemetry route templates for the HTTP edge. */

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
export const SAFE_METRIC_CODE = /^[A-Z0-9_]{1,64}$/;

const EXACT_ROUTES = new Set([
    '/',
    '/healthz',
    '/readyz',
    '/metrics',
    '/system/health',
    '/system/ready',
    '/system/metrics',
    '/codenavi',
    '/codenavi/',
    '/codenavi/contests',
    '/codenavi/contests/',
    '/codenavi/leaderboard',
    '/codenavi/author',
    '/codenavi/history',
    '/codenavi/account',
    '/codenavi/game',
    '/codenavi/api/v1/openapi.json',
    '/codenavi/api/v1/system/routes',
    '/codenavi/api/v1/session',
    '/codenavi/api/v1/auth/session',
    '/codenavi/api/v1/capabilities',
    '/codenavi/api/v1/judging/capabilities',
    '/codenavi/api/v1/leaderboard',
    '/codenavi/api/v1/leaderboard/practice',
    '/codenavi/api/v1/problems',
    '/codenavi/api/v1/catalog/problems',
    '/codenavi/api/v1/submissions',
    '/codenavi/api/v1/runs',
    '/codenavi/api/v1/submissions/runs',
    '/codenavi/api/v1/contests',
    '/codenavi/api/v1/authoring/problems',
    '/codenavi/api/v1/admin/audit',
    '/codenavi/api/v1/admin/audit/logs',
    '/codenavi/api/v1/admin/users',
    '/codenavi/api/v1/admin/operations',
    '/codenavi/api/v1/admin/judging/operations',
    '/codenavi/api/v1/game/profile',
    '/codenavi/api/v1/game/map',
    '/codenavi/api/v1/game/weekly',
    '/codenavi/api/v1/game/runs',
    '/codenavi/api/v1/game/hints',
    '/codenavi/api/v1/auth/register',
    '/codenavi/api/v1/auth/login',
    '/codenavi/api/v1/auth/logout',
    '/codenavi/api/v1/auth/password/change',
    '/codenavi/api/v1/auth/password/forgot',
    '/codenavi/api/v1/auth/password/reset',
    '/codenavi/api/v1/auth/email/status',
    '/codenavi/api/v1/auth/email/update',
    '/codenavi/api/v1/auth/email/verify/request',
    '/codenavi/api/v1/auth/email/verify',
    '/codenavi/api/v1/auth/oidc/providers',
    '/codenavi/api/v1/dev/outbox',
    '/codenavi/api/v1/dev/role',
]);

const ROUTE_TEMPLATES: Array<[RegExp, string]> = [
    [/^\/codenavi\/api\/v1\/problems\/[^/]+\/bookmark$/, '/codenavi/api/v1/problems/:pid/bookmark'],
    [/^\/codenavi\/api\/v1\/problems\/[^/]+$/, '/codenavi/api/v1/problems/:pid'],
    [/^\/codenavi\/api\/v1\/catalog\/problems\/[^/]+\/bookmark$/, '/codenavi/api/v1/catalog/problems/:problemId/bookmark'],
    [/^\/codenavi\/api\/v1\/catalog\/problems\/[^/]+$/, '/codenavi/api/v1/catalog/problems/:problemId'],
    [/^\/codenavi\/api\/v1\/submissions\/[^/]+\/cancel$/, '/codenavi/api/v1/submissions/:rid/cancel'],
    [/^\/codenavi\/api\/v1\/submissions\/[^/]+$/, '/codenavi/api/v1/submissions/:rid'],
    [/^\/codenavi\/api\/v1\/admin\/submissions\/[^/]+\/rejudge$/, '/codenavi/api/v1/admin/submissions/:rid/rejudge'],
    [/^\/codenavi\/api\/v1\/admin\/users\/[^/]+\/status$/, '/codenavi/api/v1/admin/users/:uid/status'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/clarifications\/[^/]+\/answer$/, '/codenavi/api/v1/contests/:cid/clarifications/:clarId/answer'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/clarifications$/, '/codenavi/api/v1/contests/:cid/clarifications'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/register$/, '/codenavi/api/v1/contests/:cid/register'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/scoreboard$/, '/codenavi/api/v1/contests/:cid/scoreboard'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/archive$/, '/codenavi/api/v1/contests/:cid/archive'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+$/, '/codenavi/api/v1/contests/:cid'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/revisions\/[^/]+\/(validate|publish|archive|export|preview)$/, '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/$1'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/revisions\/[^/]+$/, '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/(revisions|import)$/, '/codenavi/api/v1/authoring/problems/:pid/$1'],
    [/^\/codenavi\/api\/v1\/auth\/oidc\/[^/]+\/(start|callback)$/, '/codenavi/api/v1/auth/oidc/:provider/$1'],
    [/^\/codenavi\/game\/level\/[^/]+$/, '/codenavi/game/level/:id'],
    [/^\/codenavi\/problems\/[^/]+$/, '/codenavi/problems/:pid'],
    [/^\/codenavi\/contests\/[^/]+$/, '/codenavi/contests/:cid'],
    [/^\/codenavi\/src\/.+$/, '/codenavi/src/*'],
    [/^\/codenavi\/assets\/.+$/, '/codenavi/assets/*'],
];

/**
 * Accept a safe upstream correlation id when provided, or generate a 16-hex id
 * matching the established `X-Request-Id` contract.
 */
export function resolveRequestId(header?: string | string[]): string {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw === 'string') {
        const candidate = raw.trim();
        if (REQUEST_ID_PATTERN.test(candidate)) return candidate;
    }
    return randomBytes(8).toString('hex');
}

/** Collapse dynamic IDs and unknown paths to bounded Prometheus/log templates. */
export function normalizeRouteTemplate(pathname: string): string {
    if (EXACT_ROUTES.has(pathname)) return pathname;
    for (const [pattern, template] of ROUTE_TEMPLATES) {
        if (pattern.test(pathname)) return pathname.replace(pattern, template);
    }
    return '/__unmatched__';
}

export function sanitizeMetricCode(code?: string): string {
    if (typeof code === 'string' && SAFE_METRIC_CODE.test(code)) return code;
    return 'OTHER';
}

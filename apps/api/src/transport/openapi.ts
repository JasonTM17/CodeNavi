/**
 * OpenAPI 3.1.0 contract document for the CodeNavi HTTP edge.
 * Kept strictly inside `transport/` with zero context or bootstrap imports
 * so ADR 0009 boundary checks remain intact.
 */

const JSON_CONTENT = (schema: Record<string, unknown>) => ({
    'application/json': { schema },
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const respRef = (name: string) => ({ $ref: `#/components/responses/${name}` });

const okJson = (description: string, schema: Record<string, unknown>) => ({
    description,
    content: JSON_CONTENT(schema),
});

const pathParam = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({
    name,
    in: 'path',
    required: true,
    description,
    schema,
});

const queryParam = (name: string, description: string, schema: Record<string, unknown>) => ({
    name,
    in: 'query',
    required: false,
    description,
    schema,
});

const mutationSecurity = [{ cookieAuth: [], csrfHeader: [] }];
const sessionSecurity = [{ cookieAuth: [] }];

export function buildOpenApiDocument() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'CodeNavi API',
            version: '1.0.0',
            description:
                'Standalone modular-monolith HTTP API for CodeNavi (algorithm, SQL, design-pattern, and system-design judging, authoring, contests, game campaign, and operational probes).',
        },
        servers: [{ url: '/', description: 'Current origin' }],
        tags: [
            { name: 'System', description: 'Liveness, readiness, metrics, and contract discovery.' },
            { name: 'Identity', description: 'Sessions, local credentials, email verification, OIDC, and user status.' },
            { name: 'Catalog', description: 'Published problem discovery and learner bookmarks.' },
            { name: 'Submissions', description: 'Idempotent run/submit admission, history, cancellation, and rejudge.' },
            { name: 'Judging', description: 'Shared executor capability advertisement and operations overview.' },
            { name: 'Authoring', description: 'Draft problem revisions, validation, publishing, import, and export.' },
            { name: 'Contests', description: 'Contest lifecycle, registration, scoreboard replay, and clarifications.' },
            { name: 'Leaderboard', description: 'Replay-derived practice leaderboard.' },
            { name: 'Game', description: 'Campaign progression map, profile, daily run budget, and hints.' },
            { name: 'Audit', description: 'Read-only staff operational audit trail.' },
        ],
        components: {
            securitySchemes: {
                cookieAuth: {
                    type: 'apiKey',
                    in: 'cookie',
                    name: 'codenavi_sid',
                    description: 'Server-side session cookie (HttpOnly, SameSite=Lax, Secure in production).',
                },
                csrfHeader: {
                    type: 'apiKey',
                    in: 'header',
                    name: 'X-CodeNavi-CSRF',
                    description: 'CSRF token bound to the current session, required for POST mutations.',
                },
                metricsBearer: {
                    type: 'http',
                    scheme: 'bearer',
                    description: 'Constant-time Bearer token matching CODENAVI_METRICS_TOKEN when scraping /metrics.',
                },
            },
            responses: {
                BadRequest: okJson('Validation or malformed input error.', ref('ErrorEnvelope')),
                Unauthorized: okJson('Authentication required or invalid credentials.', ref('ErrorEnvelope')),
                Forbidden: okJson('Permission or CSRF validation denied.', ref('ErrorEnvelope')),
                NotFound: okJson('Requested resource not found.', ref('ErrorEnvelope')),
                Conflict: okJson('Concurrency, state, or idempotency conflict.', ref('ErrorEnvelope')),
                TooManyRequests: okJson('Rate limit or queue quota exceeded.', ref('ErrorEnvelope')),
                ServiceUnavailable: okJson('Dependency, capability, or admission lock unavailable.', ref('ErrorEnvelope')),
            },
            schemas: {
                ErrorEnvelope: {
                    type: 'object',
                    required: ['error'],
                    properties: {
                        error: {
                            type: 'object',
                            required: ['code'],
                            properties: {
                                code: { type: 'string', example: 'ROUTE_NOT_FOUND' },
                                requestId: { type: 'string', example: '4f9c2e8a1b3d5f70' },
                            },
                        },
                    },
                },
                OkResponse: {
                    type: 'object',
                    required: ['ok'],
                    properties: { ok: { type: 'boolean', const: true } },
                },
                HealthResponse: {
                    type: 'object',
                    required: ['ok', 'store', 'capabilities', 'devLocal'],
                    properties: {
                        ok: { type: 'boolean', const: true },
                        store: { type: 'string', enum: ['memory', 'mongo'] },
                        capabilities: { type: 'integer', minimum: 0 },
                        devLocal: { type: 'boolean' },
                    },
                },
                ReadyResponse: {
                    type: 'object',
                    required: ['ok', 'store', 'draining', 'uptimeSec'],
                    properties: {
                        ok: { type: 'boolean' },
                        store: { type: 'string', enum: ['memory', 'mongo'] },
                        draining: { type: 'boolean' },
                        uptimeSec: { type: 'integer', minimum: 0 },
                        capabilities: { type: 'integer', minimum: 0 },
                        error: {
                            type: 'object',
                            properties: {
                                code: { type: 'string', enum: ['SHUTTING_DOWN', 'STORE_NOT_READY', 'CAPABILITIES_EMPTY'] },
                                requestId: { type: 'string' },
                            },
                        },
                    },
                },
                SubmissionRequest: {
                    type: 'object',
                    required: ['problemId', 'revisionId', 'runtimeId', 'source', 'idempotencyKey'],
                    properties: {
                        problemId: { type: 'integer', minimum: 1 },
                        revisionId: { type: 'string', minLength: 1 },
                        runtimeId: { type: 'string', minLength: 1 },
                        source: { type: 'string' },
                        idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
                        input: { description: 'Optional custom input, permitted only on POST /runs.' },
                    },
                },
                SubmissionRecord: {
                    type: 'object',
                    properties: {
                        recordId: { type: 'string' },
                        problemId: { type: 'integer' },
                        lifecycle: { type: 'string', enum: ['queued', 'running', 'finished', 'canceled', 'failed'] },
                        verdict: { type: 'string' },
                        purpose: { type: 'string', enum: ['run', 'submit'] },
                        mode: { type: 'string' },
                        runtimeId: { type: 'string' },
                    },
                },
                AuthRegisterRequest: {
                    type: 'object',
                    required: ['username', 'password'],
                    properties: {
                        username: { type: 'string', minLength: 3, maxLength: 32 },
                        password: { type: 'string', minLength: 8, maxLength: 128 },
                        displayName: { type: 'string', maxLength: 64 },
                        email: { type: 'string', format: 'email' },
                    },
                },
                AuthLoginRequest: {
                    type: 'object',
                    required: ['username', 'password'],
                    properties: {
                        username: { type: 'string' },
                        password: { type: 'string' },
                    },
                },
                AdminUserStatusRequest: {
                    type: 'object',
                    required: ['status'],
                    properties: {
                        status: { type: 'string', enum: ['active', 'suspended'] },
                        reason: { type: 'string', maxLength: 200 },
                    },
                },
                GameRunRequest: {
                    type: 'object',
                    required: ['levelId', 'revisionId', 'runtimeId', 'topology'],
                    properties: {
                        levelId: { type: 'integer', minimum: 1 },
                        revisionId: { type: 'string' },
                        runtimeId: { type: 'string' },
                        topology: { type: 'string' },
                        idempotencyKey: { type: 'string' },
                    },
                },
                GameHintRequest: {
                    type: 'object',
                    required: ['levelId', 'tier'],
                    properties: {
                        levelId: { type: 'integer', minimum: 1 },
                        tier: { type: 'string' },
                    },
                },
                ContestCreateRequest: {
                    type: 'object',
                    required: ['title', 'problemIds', 'startAt', 'endAt'],
                    properties: {
                        title: { type: 'string' },
                        problemIds: { type: 'array', items: { type: 'integer', minimum: 1 } },
                        startAt: { type: 'string', format: 'date-time' },
                        endAt: { type: 'string', format: 'date-time' },
                        freezeMinutes: { type: 'integer', minimum: 0 },
                    },
                },
                BookmarkRequest: {
                    type: 'object',
                    required: ['bookmarked'],
                    properties: { bookmarked: { type: 'boolean' } },
                },
                RejudgeRequest: {
                    type: 'object',
                    properties: { revisionId: { type: 'string' } },
                },
                GenericObject: { type: 'object', additionalProperties: true },
            },
        },
        paths: {
            '/healthz': {
                get: {
                    tags: ['System'],
                    summary: 'Process liveness probe',
                    responses: { '200': okJson('Process is alive.', ref('HealthResponse')) },
                },
            },
            '/readyz': {
                get: {
                    tags: ['System'],
                    summary: 'Dependency and draining readiness probe',
                    parameters: [
                        queryParam('strict', 'When 1, fail readiness if zero live executor capabilities exist.', {
                            type: 'string',
                            enum: ['1'],
                        }),
                    ],
                    responses: {
                        '200': okJson('Process is ready to accept traffic.', ref('ReadyResponse')),
                        '503': okJson('Draining, store unavailable, or capabilities empty in strict mode.', ref('ReadyResponse')),
                    },
                },
            },
            '/metrics': {
                get: {
                    tags: ['System'],
                    summary: 'Prometheus exposition v0.0.4 metrics',
                    security: [{ metricsBearer: [] }],
                    responses: {
                        '200': {
                            description: 'Prometheus text metrics.',
                            content: { 'text/plain; version=0.0.4; charset=utf-8': { schema: { type: 'string' } } },
                        },
                        '401': respRef('Unauthorized'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/openapi.json': {
                get: {
                    tags: ['System'],
                    summary: 'OpenAPI 3.1.0 contract document',
                    responses: { '200': okJson('OpenAPI specification JSON.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/session': {
                get: {
                    tags: ['Identity'],
                    summary: 'Inspect current session and CSRF token',
                    responses: { '200': okJson('Current session projection.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/admin/users': {
                get: {
                    tags: ['Identity'],
                    summary: 'List users (staff only)',
                    security: sessionSecurity,
                    parameters: [queryParam('limit', 'Maximum rows to return.', { type: 'integer', minimum: 1, maximum: 200 })],
                    responses: {
                        '200': okJson('User list.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/admin/users/{uid}/status': {
                post: {
                    tags: ['Identity'],
                    summary: 'Activate or suspend a user account (staff only)',
                    security: mutationSecurity,
                    parameters: [pathParam('uid', 'Numeric user id.', { type: 'integer', minimum: 1 })],
                    requestBody: { required: true, content: JSON_CONTENT(ref('AdminUserStatusRequest')) },
                    responses: {
                        '200': okJson('Updated user status.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '409': respRef('Conflict'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/register': {
                post: {
                    tags: ['Identity'],
                    summary: 'Register a local account',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('AuthRegisterRequest')) },
                    responses: {
                        '201': okJson('Registered session payload.', ref('GenericObject')),
                        '400': respRef('BadRequest'),
                        '409': respRef('Conflict'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/login': {
                post: {
                    tags: ['Identity'],
                    summary: 'Authenticate with username and password',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('AuthLoginRequest')) },
                    responses: {
                        '200': okJson('Authenticated session payload.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/logout': {
                post: {
                    tags: ['Identity'],
                    summary: 'Revoke current session',
                    security: mutationSecurity,
                    responses: { '200': okJson('Logged out.', ref('OkResponse')) },
                },
            },
            '/codenavi/api/v1/auth/password/change': {
                post: {
                    tags: ['Identity'],
                    summary: 'Change current user password',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Password changed and session cleared.', ref('OkResponse')),
                        '401': respRef('Unauthorized'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/password/forgot': {
                post: {
                    tags: ['Identity'],
                    summary: 'Request password reset token (uniform anti-enumeration response)',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Uniform acceptance.', ref('OkResponse')),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/password/reset': {
                post: {
                    tags: ['Identity'],
                    summary: 'Consume single-use password reset token',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Password reset completed.', ref('OkResponse')),
                        '400': respRef('BadRequest'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/email/status': {
                get: {
                    tags: ['Identity'],
                    summary: 'Get current user email verification status',
                    security: sessionSecurity,
                    responses: {
                        '200': okJson('Email status.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                    },
                },
            },
            '/codenavi/api/v1/auth/email/update': {
                post: {
                    tags: ['Identity'],
                    summary: 'Update email address and clear verification state',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Email updated.', ref('OkResponse')),
                        '400': respRef('BadRequest'),
                        '401': respRef('Unauthorized'),
                    },
                },
            },
            '/codenavi/api/v1/auth/email/verify/request': {
                post: {
                    tags: ['Identity'],
                    summary: 'Issue single-use email verification token',
                    security: mutationSecurity,
                    responses: {
                        '200': okJson('Verification issuance result.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/email/verify': {
                post: {
                    tags: ['Identity'],
                    summary: 'Consume email verification token',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Email verified.', ref('OkResponse')),
                        '400': respRef('BadRequest'),
                    },
                },
            },
            '/codenavi/api/v1/auth/oidc/providers': {
                get: {
                    tags: ['Identity'],
                    summary: 'List configured external OIDC providers',
                    responses: { '200': okJson('OIDC provider list.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/auth/oidc/{provider}/start': {
                get: {
                    tags: ['Identity'],
                    summary: 'Start OIDC Authorization Code + PKCE flow',
                    parameters: [pathParam('provider', 'Configured OIDC provider key.')],
                    responses: {
                        '302': { description: 'Redirect to provider authorization endpoint.' },
                        '404': respRef('NotFound'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/auth/oidc/{provider}/callback': {
                get: {
                    tags: ['Identity'],
                    summary: 'Handle OIDC authorization callback',
                    parameters: [pathParam('provider', 'Configured OIDC provider key.')],
                    responses: { '302': { description: 'Redirect back to /codenavi/account.' } },
                },
            },
            '/codenavi/api/v1/dev/outbox': {
                get: {
                    tags: ['Identity'],
                    summary: 'Dev-local token outbox (404 outside devLocal)',
                    responses: {
                        '200': okJson('In-memory dev outbox.', ref('GenericObject')),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/dev/role': {
                post: {
                    tags: ['Identity'],
                    summary: 'Dev-local role switcher (404 outside devLocal)',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Updated dev session.', ref('GenericObject')),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/admin/audit': {
                get: {
                    tags: ['Audit'],
                    summary: 'Query append-only audit trail (staff only)',
                    security: sessionSecurity,
                    parameters: [
                        queryParam('action', 'Filter by audit action key.', { type: 'string' }),
                        queryParam('uid', 'Filter by actor uid.', { type: 'integer', minimum: 0 }),
                        queryParam('limit', 'Maximum audit rows.', { type: 'integer', minimum: 1, maximum: 200 }),
                    ],
                    responses: {
                        '200': okJson('Audit entries.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/capabilities': {
                get: {
                    tags: ['Judging'],
                    summary: 'List live verified capabilities in the shared registry',
                    responses: { '200': okJson('Capability list.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/admin/operations': {
                get: {
                    tags: ['Judging'],
                    summary: 'Operations overview for staff',
                    security: sessionSecurity,
                    responses: {
                        '200': okJson('Operational inventory and capabilities.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/leaderboard': {
                get: {
                    tags: ['Leaderboard'],
                    summary: 'Practice leaderboard derived from finished submissions',
                    parameters: [queryParam('limit', 'Maximum rows.', { type: 'integer', minimum: 1, maximum: 100 })],
                    responses: { '200': okJson('Leaderboard rows.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/problems': {
                get: {
                    tags: ['Catalog'],
                    summary: 'Browse published problems with filter/search/pagination',
                    parameters: [
                        queryParam('q', 'Search text.', { type: 'string' }),
                        queryParam('mode', 'Problem execution mode.', { type: 'string' }),
                        queryParam('difficulty', 'Difficulty filter.', { type: 'string' }),
                        queryParam('tag', 'Case-insensitive exact tag label.', { type: 'string' }),
                        queryParam('progress', 'Progress state filter.', { type: 'string' }),
                        queryParam('sort', 'Sort order.', { type: 'string' }),
                        queryParam('page', '1-based page number.', { type: 'integer', minimum: 1 }),
                        queryParam('pageSize', 'Page size.', { type: 'integer', minimum: 1, maximum: 100 }),
                    ],
                    responses: { '200': okJson('Paged catalog projection.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/problems/{pid}': {
                get: {
                    tags: ['Catalog'],
                    summary: 'Get public problem detail for the active published revision',
                    parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
                    responses: {
                        '200': okJson('Public problem detail.', ref('GenericObject')),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/problems/{pid}/bookmark': {
                post: {
                    tags: ['Catalog'],
                    summary: 'Set or clear problem bookmark for the current user',
                    security: mutationSecurity,
                    parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
                    requestBody: { required: true, content: JSON_CONTENT(ref('BookmarkRequest')) },
                    responses: {
                        '200': okJson('Updated bookmark state.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/submissions': {
                get: {
                    tags: ['Submissions'],
                    summary: 'List current user submission history',
                    security: sessionSecurity,
                    parameters: [
                        queryParam('problemId', 'Optional problem filter.', { type: 'integer', minimum: 1 }),
                        queryParam('page', '1-based page number.', { type: 'integer', minimum: 1 }),
                    ],
                    responses: {
                        '200': okJson('Paged submission history.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                    },
                },
                post: {
                    tags: ['Submissions'],
                    summary: 'Enqueue a graded submission with idempotency and two-tier admission control',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('SubmissionRequest')) },
                    responses: {
                        '202': okJson('Accepted submission record.', ref('SubmissionRecord')),
                        '400': respRef('BadRequest'),
                        '409': respRef('Conflict'),
                        '429': respRef('TooManyRequests'),
                        '503': respRef('ServiceUnavailable'),
                    },
                },
            },
            '/codenavi/api/v1/runs': {
                post: {
                    tags: ['Submissions'],
                    summary: 'Enqueue an ungraded run against samples or certified custom input',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('SubmissionRequest')) },
                    responses: {
                        '202': okJson('Accepted run record.', ref('SubmissionRecord')),
                        '400': respRef('BadRequest'),
                        '409': respRef('Conflict'),
                        '429': respRef('TooManyRequests'),
                        '503': respRef('ServiceUnavailable'),
                    },
                },
            },
            '/codenavi/api/v1/submissions/{rid}': {
                get: {
                    tags: ['Submissions'],
                    summary: 'Read submission record detail (owner or staff)',
                    security: sessionSecurity,
                    parameters: [pathParam('rid', 'Submission record ObjectId.')],
                    responses: {
                        '200': okJson('Submission record detail.', ref('SubmissionRecord')),
                        '401': respRef('Unauthorized'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/submissions/{rid}/cancel': {
                post: {
                    tags: ['Submissions'],
                    summary: 'Cancel a queued or running submission',
                    security: mutationSecurity,
                    parameters: [pathParam('rid', 'Submission record ObjectId.')],
                    responses: {
                        '200': okJson('Updated submission record.', ref('SubmissionRecord')),
                        '404': respRef('NotFound'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/admin/submissions/{rid}/rejudge': {
                post: {
                    tags: ['Submissions'],
                    summary: 'Rejudge a terminal submission (staff only)',
                    security: mutationSecurity,
                    parameters: [pathParam('rid', 'Submission record ObjectId.')],
                    requestBody: { required: false, content: JSON_CONTENT(ref('RejudgeRequest')) },
                    responses: {
                        '200': okJson('Requeued submission record.', ref('SubmissionRecord')),
                        '403': respRef('Forbidden'),
                        '409': respRef('Conflict'),
                    },
                },
            },
            '/codenavi/api/v1/contests': {
                get: {
                    tags: ['Contests'],
                    summary: 'List visible contests',
                    responses: { '200': okJson('Contest list.', ref('GenericObject')) },
                },
                post: {
                    tags: ['Contests'],
                    summary: 'Create a contest (staff only)',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('ContestCreateRequest')) },
                    responses: {
                        '201': okJson('Created contest.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}': {
                get: {
                    tags: ['Contests'],
                    summary: 'Get contest detail',
                    parameters: [pathParam('cid', 'Contest UUID.')],
                    responses: {
                        '200': okJson('Contest detail.', ref('GenericObject')),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}/register': {
                post: {
                    tags: ['Contests'],
                    summary: 'Idempotently register current user for a contest',
                    security: mutationSecurity,
                    parameters: [pathParam('cid', 'Contest UUID.')],
                    responses: {
                        '200': okJson('Registration state.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}/scoreboard': {
                get: {
                    tags: ['Contests'],
                    summary: 'Replay-derived contest scoreboard',
                    parameters: [
                        pathParam('cid', 'Contest UUID.'),
                        queryParam('includeFrozenOut', 'Include post-freeze rows (staff or creator only).', {
                            type: 'boolean',
                        }),
                    ],
                    responses: {
                        '200': okJson('Scoreboard projection.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}/clarifications': {
                get: {
                    tags: ['Contests'],
                    summary: 'List contest clarifications',
                    parameters: [pathParam('cid', 'Contest UUID.')],
                    responses: { '200': okJson('Clarifications list.', ref('GenericObject')) },
                },
                post: {
                    tags: ['Contests'],
                    summary: 'Post a contest clarification question',
                    security: mutationSecurity,
                    parameters: [pathParam('cid', 'Contest UUID.')],
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '201': okJson('Created clarification.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}/clarifications/{clarId}/answer': {
                post: {
                    tags: ['Contests'],
                    summary: 'Answer a contest clarification (staff only)',
                    security: mutationSecurity,
                    parameters: [
                        pathParam('cid', 'Contest UUID.'),
                        pathParam('clarId', 'Clarification id.'),
                    ],
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '200': okJson('Answered clarification.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/contests/{cid}/archive': {
                post: {
                    tags: ['Contests'],
                    summary: 'Archive a contest (staff only)',
                    security: mutationSecurity,
                    parameters: [pathParam('cid', 'Contest UUID.')],
                    responses: {
                        '200': okJson('Archived contest.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems': {
                post: {
                    tags: ['Authoring'],
                    summary: 'Create a hidden problem and initial draft revision',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '201': okJson('Created problem and draft revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions': {
                get: {
                    tags: ['Authoring'],
                    summary: 'List problem revisions with keyset pagination',
                    security: sessionSecurity,
                    parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
                    responses: {
                        '200': okJson('Revision metadata page.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
                post: {
                    tags: ['Authoring'],
                    summary: 'Create an immutable draft revision',
                    security: mutationSecurity,
                    parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '201': okJson('Created revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/import': {
                post: {
                    tags: ['Authoring'],
                    summary: 'Import bounded single-file JSON manifest as draft',
                    security: mutationSecurity,
                    parameters: [pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 })],
                    requestBody: { required: true, content: JSON_CONTENT(ref('GenericObject')) },
                    responses: {
                        '201': okJson('Imported draft revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}': {
                get: {
                    tags: ['Authoring'],
                    summary: 'Read private full revision (audit logged)',
                    security: sessionSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                    ],
                    responses: {
                        '200': okJson('Full private revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/preview': {
                get: {
                    tags: ['Authoring'],
                    summary: 'Read public preview projection of a revision',
                    security: sessionSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                    ],
                    responses: {
                        '200': okJson('Public preview projection.', ref('GenericObject')),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/validate': {
                post: {
                    tags: ['Authoring'],
                    summary: 'Validate draft revision using reference and mutant checks',
                    security: mutationSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                    ],
                    responses: {
                        '200': okJson('Validation result.', ref('GenericObject')),
                        '409': respRef('Conflict'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/publish': {
                post: {
                    tags: ['Authoring'],
                    summary: 'Publish validated revision',
                    security: mutationSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                    ],
                    responses: {
                        '200': okJson('Published revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '409': respRef('Conflict'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/archive': {
                post: {
                    tags: ['Authoring'],
                    summary: 'Archive revision',
                    security: mutationSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                    ],
                    responses: {
                        '200': okJson('Archived revision.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                    },
                },
            },
            '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/export': {
                get: {
                    tags: ['Authoring'],
                    summary: 'Export revision JSON (public or audited full export)',
                    security: sessionSecurity,
                    parameters: [
                        pathParam('pid', 'Numeric problem id.', { type: 'integer', minimum: 1 }),
                        pathParam('rid', 'Revision id.'),
                        queryParam('full', 'Export private judge data when permitted (audit logged).', { type: 'boolean' }),
                    ],
                    responses: {
                        '200': okJson('Exported revision manifest.', ref('GenericObject')),
                        '403': respRef('Forbidden'),
                        '404': respRef('NotFound'),
                    },
                },
            },
            '/codenavi/api/v1/game/profile': {
                get: {
                    tags: ['Game'],
                    summary: 'Read campaign profile and daily run budget',
                    security: sessionSecurity,
                    responses: {
                        '200': okJson('Game profile.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                    },
                },
            },
            '/codenavi/api/v1/game/map': {
                get: {
                    tags: ['Game'],
                    summary: 'Read campaign map and level progression',
                    responses: { '200': okJson('Campaign map.', ref('GenericObject')) },
                },
            },
            '/codenavi/api/v1/game/runs': {
                post: {
                    tags: ['Game'],
                    summary: 'Reserve daily budget and submit a campaign level run',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GameRunRequest')) },
                    responses: {
                        '202': okJson('Accepted campaign run.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '403': respRef('Forbidden'),
                        '429': respRef('TooManyRequests'),
                    },
                },
            },
            '/codenavi/api/v1/game/hints': {
                post: {
                    tags: ['Game'],
                    summary: 'Unlock a campaign level hint tier',
                    security: mutationSecurity,
                    requestBody: { required: true, content: JSON_CONTENT(ref('GameHintRequest')) },
                    responses: {
                        '200': okJson('Unlocked hint.', ref('GenericObject')),
                        '401': respRef('Unauthorized'),
                        '403': respRef('Forbidden'),
                    },
                },
            },
        },
    };
}

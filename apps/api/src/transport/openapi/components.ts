import { ref, okJson } from './helpers.ts';

/** Security schemes, shared responses and DTO schemas for the v1 contract. */
export const components = {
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
                description: 'Process liveness only: never inspects the store or capability registry.',
                required: ['ok', 'store', 'devLocal'],
                properties: {
                    ok: { type: 'boolean', const: true },
                    store: { type: 'string', enum: ['memory', 'mongo'] },
                    devLocal: { type: 'boolean' },
                },
            },
            ReadyResponse: {
                type: 'object',
                description: 'Dependency and draining readiness; 503 variants carry an error code.',
                required: ['ok', 'store', 'draining', 'uptimeSec'],
                properties: {
                    ok: { type: 'boolean' },
                    store: { type: 'string', enum: ['memory', 'mongo'] },
                    draining: { type: 'boolean' },
                    uptimeSec: { type: 'integer', minimum: 0 },
                    capabilities: { type: 'integer', minimum: 0 },
                    error: {
                        type: 'object',
                        required: ['code'],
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
                required: ['levelId', 'revisionId', 'runtimeId', 'topology', 'idempotencyKey'],
                properties: {
                    levelId: { type: 'integer', minimum: 1 },
                    revisionId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' },
                    runtimeId: {
                        type: 'string',
                        enum: ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim'],
                    },
                    topology: { type: 'string', minLength: 1, maxLength: 262144 },
                    idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' },
                },
            },
            GameHintRequest: {
                type: 'object',
                required: ['levelId', 'tier'],
                properties: {
                    levelId: { type: 'integer', minimum: 1 },
                    tier: { type: 'string', enum: ['nudge', 'diagram', 'solution'] },
                },
            },
            ContestCreateRequest: {
                type: 'object',
                required: ['title', 'problemIds', 'startAt', 'endAt'],
                properties: {
                    title: { type: 'string' },
                    description: { type: 'string' },
                    problemIds: { type: 'array', items: { type: 'integer', minimum: 1 } },
                    startAt: { type: 'string', format: 'date-time' },
                    endAt: { type: 'string', format: 'date-time' },
                    freezeAt: { type: 'string', format: 'date-time' },
                    penaltyMinutes: { type: 'integer', minimum: 0, maximum: 120 },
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
};

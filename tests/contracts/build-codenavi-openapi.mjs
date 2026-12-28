#!/usr/bin/env node
/**
 * Phase 09 — Deterministic OpenAPI 3.1.0 lock builder for codenavi-v1.yaml.
 *
 * Pure function of committed inputs only:
 *   - packages/contracts/openapi/route-catalog-v1.json (72 route entries)
 *   - packages/contracts/schema/protocol-v1.schema.json (enums)
 *   - apps/api/src/transport/openapi.ts (pure buildOpenApiDocument, unmodified source)
 *   - packages/contracts/fixtures/mobile-v1/route-samples.json (filtered real Node samples)
 *
 * No clock, no randomness, no `git rev-parse` at build time: SAMPLED_SOURCE_SHA is pinned so
 * `--check` passes identically before and after commit, on LF or CRLF worktrees.
 *
 * Usage:
 *   node tests/contracts/build-codenavi-openapi.mjs           # writes YAML + meta JSON (LF)
 *   node tests/contracts/build-codenavi-openapi.mjs --check   # asserts on-disk == regeneration (LF-normalized)
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
export const CATALOG_PATH = join(REPO_ROOT, 'packages/contracts/openapi/route-catalog-v1.json');
export const PROTOCOL_SCHEMA_PATH = join(REPO_ROOT, 'packages/contracts/schema/protocol-v1.schema.json');
export const ROUTE_SAMPLES_PATH = join(REPO_ROOT, 'packages/contracts/fixtures/mobile-v1/route-samples.json');
export const YAML_PATH = join(REPO_ROOT, 'packages/contracts/openapi/codenavi-v1.yaml');
export const META_PATH = join(REPO_ROOT, 'packages/contracts/openapi/codenavi-v1.meta.json');

/** Commit SHA at which routes/catalog were locked and real Node samples verified. */
export const SAMPLED_SOURCE_SHA = '38503312131b9ee4ba583fd0113be9a55545c72a';
export const API_BASE_PATH = '/codenavi/api/v1';

export const THIRTEEN_TARGET_MODULES = Object.freeze([
    'identity', 'catalog', 'authoring', 'submission', 'judging', 'game', 'contest',
    'leaderboard', 'audit', 'learning', 'support', 'platform', 'app',
]);

const CATALOG_DISPOSITION_TO_OPENAPI = Object.freeze({
    keep: 'keep',
    adapter: 'adapter',
    'sunset-with-deadline': 'retire-with-date',
    'dev-excluded': 'keep', // dev routes stay for devLocal; excluded from prod projection via x-prod-excluded
});

export function readJsonNormalized(path) {
    return JSON.parse(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'));
}

export function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeysDeep(value[k])]));
    }
    return value;
}

// ---------------------------------------------------------------------------
// Deterministic YAML 1.2 emitter (block maps/sequences; all keys and strings double-quoted)
// Quoting every key and string avoids YAML 1.1 implicit scalar traps (yes/no/on/off, ints as keys).
// ---------------------------------------------------------------------------

function quoteYamlString(str) {
    let out = '"';
    for (let i = 0; i < str.length; i += 1) {
        const ch = str[i];
        const code = str.charCodeAt(i);
        if (ch === '"') out += '\\"';
        else if (ch === '\\') out += '\\\\';
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
        else out += ch;
    }
    return `${out}"`;
}

function emitYamlScalar(value) {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error(`Non-finite number cannot be emitted in YAML: ${value}`);
        if (Object.is(value, -0)) return '-0.0';
        return String(value);
    }
    if (typeof value === 'string') return quoteYamlString(value);
    return null; // non-scalar
}

function emitYamlNode(value, indent) {
    const pad = ' '.repeat(indent);
    const scalar = emitYamlScalar(value);
    if (scalar !== null) return [`${pad}${scalar}`];
    if (Array.isArray(value)) {
        if (value.length === 0) return [`${pad}[]`];
        const lines = [];
        for (const item of value) {
            const itemScalar = emitYamlScalar(item);
            if (itemScalar !== null) {
                lines.push(`${pad}- ${itemScalar}`);
            } else {
                const sub = emitYamlNode(item, indent + 2);
                const first = sub[0].slice(indent + 2);
                lines.push(`${pad}- ${first}`, ...sub.slice(1));
            }
        }
        return lines;
    }
    const keys = Object.keys(value).sort();
    if (keys.length === 0) return [`${pad}{}`];
    const lines = [];
    for (const key of keys) {
        const v = value[key];
        const vScalar = emitYamlScalar(v);
        const keyText = quoteYamlString(key);
        if (vScalar !== null) {
            lines.push(`${pad}${keyText}: ${vScalar}`);
        } else if (Array.isArray(v) && v.length === 0) {
            lines.push(`${pad}${keyText}: []`);
        } else if (!Array.isArray(v) && typeof v === 'object' && Object.keys(v).length === 0) {
            lines.push(`${pad}${keyText}: {}`);
        } else {
            lines.push(`${pad}${keyText}:`);
            lines.push(...emitYamlNode(v, indent + 2));
        }
    }
    return lines;
}

export function renderDeterministicYaml(doc) {
    return `${emitYamlNode(doc, 0).join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

const MODE_VALUES = ['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern'];
const RUNTIME_VALUES = ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim'];
const VERDICT_VALUES = ['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'];
const LIFECYCLE_VALUES = ['queued', 'preparing', 'compiling', 'running', 'checking', 'finished', 'canceled'];
const RECORD_ID_PATTERN = '^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$';
const REVISION_ID_UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const refSchema = (name) => ({ $ref: `#/components/schemas/${name}` });

function jsonResponse(description, schemaName, extra = {}) {
    return {
        description,
        content: {
            'application/json': {
                schema: refSchema(schemaName),
                ...(extra.examples ? { examples: extra.examples } : {}),
                ...(extra.example !== undefined ? { example: extra.example } : {}),
            },
        },
        headers: commonJsonHeaders(extra.retryAfter === true),
        ...(extra.extensions || {}),
    };
}

function commonJsonHeaders(includeRetryAfter = false) {
    const h = {
        'Cache-Control': { schema: { type: 'string', const: 'no-store' }, description: 'sendJson always sets Cache-Control: no-store.' },
        'X-Content-Type-Options': { schema: { type: 'string', const: 'nosniff' } },
        'X-Request-Id': { schema: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }, description: 'Request id; equals error.requestId on error envelopes.' },
    };
    if (includeRetryAfter) {
        h['Retry-After'] = {
            schema: { type: 'integer', minimum: 0 },
            description: 'Advisory retry delay (seconds) to be emitted on 429/503 backoff-eligible responses. Clients MUST handle absence (current Node does not emit it).',
            'x-currently-emitted-on-node': false,
        };
    }
    return h;
}

function schemaFromSampleValue(value) {
    if (value === null) return { type: ['object', 'null'], additionalProperties: true };
    if (Array.isArray(value)) {
        return { type: 'array', items: value.length ? schemaFromSampleValue(value[0]) : {} };
    }
    switch (typeof value) {
        case 'boolean': return { type: 'boolean' };
        case 'number': return Number.isInteger(value) ? { type: 'integer' } : { type: 'number' };
        case 'string': {
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return { type: 'string', format: 'date-time' };
            return { type: 'string' };
        }
        case 'object': {
            const properties = {};
            for (const [k, v] of Object.entries(value)) properties[k] = schemaFromSampleValue(v);
            return { type: 'object', properties, additionalProperties: true };
        }
        default: return {};
    }
}

function buildSchemasFromContract(liveDoc, samples) {
    const sampleById = new Map(samples.map((s) => [s.id, s]));
    const schemas = structuredClone(liveDoc.components.schemas);

    // 1. ErrorEnvelope: tighten error.required to ['code','requestId'] per policy §2.4 and ADR 0015 §Open decisions 3.
    schemas.ErrorEnvelope = {
        type: 'object',
        required: ['error'],
        additionalProperties: true,
        description: 'Real Node sendError envelope. Current runtime emits only error.code and error.requestId (no message field; stack traces never exposed). retryable/recovery are optional additive fields reserved for approved P3 expiry errors and documented in api-compatibility-policy §3.5; clients classify retryability locally by (status, code, method, idempotencyKey).',
        'x-source-verified': 'apps/api/src/platform/http/response.ts sendError + packages/contracts/fixtures/compat/wire-codecs.json',
        properties: {
            error: {
                type: 'object',
                required: ['code', 'requestId'],
                additionalProperties: true,
                properties: {
                    code: { type: 'string', pattern: '^[A-Z0-9_]{1,64}$', example: 'ROUTE_NOT_FOUND' },
                    requestId: { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$', example: 'p09sample-000123' },
                },
            },
            retryable: {
                type: 'boolean',
                description: 'Optional additive server hint (absent on live Node today; P3 proposal examples carry retryable:false).',
                'x-currently-emitted-on-node': false,
            },
            recovery: {
                type: 'object',
                required: ['action'],
                additionalProperties: true,
                properties: { action: { type: 'string', minLength: 1, example: 'RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM' } },
                'x-currently-emitted-on-node': false,
            },
        },
    };

    // 2. Refine request DTOs to real validators.
    schemas.SubmissionRequest = {
        type: 'object',
        required: ['problemId', 'revisionId', 'runtimeId', 'source', 'idempotencyKey'],
        additionalProperties: false,
        description: 'Exact parseSubmissionRequest contract (packages/contracts/index.cjs): unknown keys rejected with UNEXPECTED_FIELD; string() enforces minLength in JS UTF-16 code units and maxBytes in UTF-8 bytes.',
        'x-real-validator': 'parseSubmissionRequest (packages/contracts/index.cjs)',
        'x-static-openapi-drift-fixed': ['idempotencyKey.minLength was 1 in static OpenAPI; real validator enforces minLength 8 and pattern ^[a-zA-Z0-9_-]+$.', 'source has minLength 1 and maxLength 262144 UTF-8 bytes.', 'runtimeId must be in the 7 RUNTIMES values.'],
        properties: {
            problemId: { type: 'integer', minimum: 1, description: 'JSON integer >= 1 (never string "1"; clients do not coerce).' },
            revisionId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$', 'x-min-length-unit': 'utf16-code-units', 'x-max-length-unit': 'utf8-bytes' },
            runtimeId: { type: 'string', enum: RUNTIME_VALUES, 'x-enum-mode': 'security-fail-closed' },
            source: { type: 'string', minLength: 1, maxLength: 262144, 'x-max-length-unit': 'utf8-bytes' },
            idempotencyKey: {
                type: 'string', minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$',
                'x-min-length-unit': 'utf16-code-units', 'x-max-length-unit': 'utf8-bytes',
                description: 'Client idempotency key in request BODY (not Idempotency-Key header). 8..128 chars, UTF-8 max 128 bytes; stable across retries of same intent.',
            },
            input: { description: 'Optional custom input permitted ONLY on Run (POST /runs, POST /submissions/runs); canonical JSON <= 65536 bytes (INPUT_TOO_LARGE); INPUT_ONLY_FOR_RUN 400 on graded submit.', 'x-run-only': true },
        },
    };
    schemas.RunRequest = { ...structuredClone(schemas.SubmissionRequest), description: 'Run body schema identical to SubmissionRequest with purpose run (input allowed).' };
    schemas.GameRunRequest = {
        type: 'object',
        required: ['levelId', 'revisionId', 'runtimeId', 'topology', 'idempotencyKey'],
        additionalProperties: false,
        description: 'Game run request. levelId on HTTP DTO is integer >= 1 (game-dto.ts assertLevelId) — NOTE /game/map emits levels[].levelId as string. Validation order: assertFields UNEXPECTED_FIELD -> topology length -> assertLevelId -> format checks -> requireVerifiedEmail (403 EMAIL_VERIFICATION_REQUIRED on non-devLocal) -> required revisionId/runtimeId/idempotencyKey via parseSubmissionRequest (INVALID_STRING 400) -> rate limit -> authorizeProblem -> reserve budget -> submit(purpose=submit) -> 202.',
        'x-real-validator': 'gameRunRequestDto + gameSubmissionBody (apps/api/src/contexts/game/dto/game-dto.ts)',
        'x-game-level-id-drift': 'GET /game/map returns levels[].levelId as string "41" while POST /game/hints and /game/runs require integer levelId; sending "41" verbatim to hints returns 400 INVALID_PROBLEM_ID (verified live).',
        properties: {
            levelId: { type: 'integer', minimum: 1, description: 'HTTP integer >=1. Known Node drift: /game/map levels[].levelId is a string; adapter/Phase 10-15 must reconcile mapping without breaking clients.' },
            topology: { type: 'string', minLength: 1, maxLength: 262144, 'x-max-length-unit': 'utf16-code-units-and-utf8-bytes', description: 'Checked by game-dto.ts .length <= 256*1024 (UTF-16 code units) AND re-validated as source max 262144 UTF-8 bytes by parseSubmissionRequest.' },
            revisionId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' },
            runtimeId: { type: 'string', enum: RUNTIME_VALUES, 'x-enum-mode': 'security-fail-closed' },
            idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$', 'x-max-length-unit': 'utf8-bytes' },
        },
    };
    schemas.GameHintRequest = {
        type: 'object',
        required: ['levelId', 'tier'],
        additionalProperties: false,
        description: 'Game hint request DTO (game-dto.ts): extra keys -> UNEXPECTED_FIELD 400; non-integer levelId -> INVALID_PROBLEM_ID 400; unknown tier -> INVALID_HINT_TIER 400 (after rate-limit/email precedence).',
        properties: {
            levelId: { type: 'integer', minimum: 1 },
            tier: { type: 'string', enum: ['nudge', 'diagram', 'solution'] },
        },
    };
    schemas.BookmarkRequest = {
        type: 'object', required: ['bookmarked'], additionalProperties: false,
        description: 'bookmarkRequestDto rejects non-boolean bookmarked or any extra key with 400 INVALID_BOOKMARK.',
        properties: { bookmarked: { type: 'boolean' } },
    };
    schemas.AuthLoginRequest = {
        type: 'object', required: ['username', 'password'], additionalProperties: false,
        description: 'loginRequestDto requires exactly keys {username,password} (sorted join password,username); extra/missing keys -> 400 INVALID_BODY. Missing CSRF -> 403 CSRF before controller.',
        properties: { username: { type: 'string', minLength: 1 }, password: { type: 'string', minLength: 1 } },
    };
    schemas.AuthRegisterRequest = { ...schemas.AuthRegisterRequest, additionalProperties: false, description: 'registerRequestDto allows only username,password (required), displayName,email; extra/missing keys -> 400 INVALID_BODY. Returns 201 ReissuedSessionDto on success.' };
    schemas.PasswordChangeRequest = {
        type: 'object', required: ['currentPassword', 'newPassword'], additionalProperties: false,
        properties: { currentPassword: { type: 'string', minLength: 1 }, newPassword: { type: 'string', minLength: 8, maxLength: 128 } },
    };
    schemas.DevRoleRequest = {
        type: 'object', required: ['role'], additionalProperties: false,
        properties: { role: { type: 'string', enum: ['guest', 'learner', 'author', 'admin'] } },
    };
    schemas.EmptyObjectRequest = {
        type: 'object', additionalProperties: false, maxProperties: 0, properties: {},
        description: 'emptyRequestDto: JSON object {} (or omitted body normalized to {} by readJsonBody); unexpected keys -> UNEXPECTED_FIELD. Content-Type: application/json and X-CodeNavi-CSRF still required on POST.',
    };
    schemas.Int64Decimal = {
        type: 'string',
        pattern: '^-?(?:0|[1-9][0-9]*)$',
        description: 'HTTP v1 int64 decimal string (docs/api-compatibility-policy.md §3.2): [-9223372036854775808, 9223372036854775807], no "-0", no leading zero, no "+", never bare JSON number (bare number -> client INT64_STRING_REQUIRED, malformed string -> INVALID_INT64_ENCODING, overflow -> INT64_OUT_OF_RANGE).',
        'x-codec-int64': true,
        'x-min-int64': '-9223372036854775808',
        'x-max-int64': '9223372036854775807',
        example: '9007199254740993',
    };
    schemas.PrometheusText = { type: 'string', description: 'Prometheus text exposition v0.0.4 (text/plain; version=0.0.4; charset=utf-8).' };

    // 3. Rich client-decoded response DTOs (also used by Kotlin generated client decoder).
    schemas.ProblemSummary = {
        type: 'object',
        additionalProperties: true,
        required: ['problemId', 'title', 'mode', 'difficulty', 'revisionId', 'bestStars', 'bookmarked'],
        description: 'TC-22 ProblemSummary contract slice (api-compatibility-policy.md §4): additive-tolerant on response decode, required keys checked before value checks, mode display enum falls back to unknown+modeRaw+enumDegraded, bestStars required-nullable, reviewNote optional non-nullable.',
        properties: {
            problemId: { type: 'integer', minimum: 1 },
            title: { type: 'string', minLength: 1 },
            mode: { type: 'string', enum: MODE_VALUES, 'x-enum-mode': 'display-fallback' },
            difficulty: { type: 'string', minLength: 1 },
            revisionId: { type: 'string', minLength: 1 },
            bestStars: { type: ['integer', 'null'], minimum: 0 },
            bookmarked: { type: 'boolean' },
            reviewNote: { type: 'string', description: 'Optional non-nullable: absent is valid and omitted from decoded output; explicit null rejects INVALID_FIELD_TYPE.' },
            runtimeId: { type: 'string', enum: RUNTIME_VALUES, 'x-enum-mode': 'security-fail-closed', 'x-validated-only': true, description: 'Optional security enum on ProblemSummary wire items: validated fail-closed (UNKNOWN_ENUM_VALUE) but not part of typed ProblemSummary output (matches compat-decoders).' },
        },
    };
    schemas.SessionUser = {
        type: 'object', required: ['id', 'name'], additionalProperties: true,
        properties: { id: { type: 'integer', minimum: 1 }, name: { type: 'string', minLength: 1 } },
    };
    schemas.SessionPayload = {
        type: 'object', additionalProperties: true,
        required: ['domainId', 'csrfToken', 'user', 'permissions'],
        description: 'sessionPayloadDto (HEAD apps/api/src/contexts/identity/dto/identity-dto.ts): user key MUST be present (null = guest). role/devLocal only on devLocal role switch response. Client decoders reject absent user with MISSING_REQUIRED_FIELD and accept user:null.',
        properties: {
            domainId: { type: 'string', minLength: 1 },
            csrfToken: { type: 'string', minLength: 1 },
            user: {
                type: ['object', 'null'], required: ['id', 'name'], additionalProperties: true,
                properties: { id: { type: 'integer', minimum: 1 }, name: { type: 'string', minLength: 1 } },
            },
            permissions: {
                type: 'object', required: ['author', 'publish', 'rejudge'], additionalProperties: true,
                properties: { author: { type: 'boolean' }, publish: { type: 'boolean' }, rejudge: { type: 'boolean' } },
            },
            role: { type: 'string' },
            devLocal: { type: 'boolean' },
        },
    };
    schemas.ReissuedSessionDto = {
        type: 'object', required: ['ok', 'user', 'csrfToken'], additionalProperties: true,
        description: 'reissuedSessionDto returned by login (200) and register (201): session rotation payload with csrfToken and user; domainId is NOT part of this DTO.',
        properties: {
            ok: { type: 'boolean', const: true },
            user: { type: 'object', required: ['id', 'name'], additionalProperties: true, properties: { id: { type: 'integer', minimum: 1 }, name: { type: 'string' } } },
            csrfToken: { type: 'string', minLength: 1 },
        },
    };
    schemas.BookmarkResponse = {
        type: 'object', required: ['problemId', 'bookmarked'], additionalProperties: true,
        properties: { problemId: { type: 'integer', minimum: 1 }, bookmarked: { type: 'boolean' } },
    };
    schemas.RevisionPageItem = {
        type: 'object', required: ['revisionId', 'status', 'digest', 'createdAt', 'createdBy'], additionalProperties: true,
        description: 'listRevisions item (authoring-context.ts): publishedAt/archivedAt are omit-only when undefined (never null).',
        properties: {
            revisionId: { type: 'string', pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' },
            status: { type: 'string', minLength: 1 },
            digest: { type: 'string', minLength: 1 },
            createdAt: { type: 'string', format: 'date-time' },
            createdBy: { type: 'integer' },
            publishedAt: { type: 'string', format: 'date-time', description: 'Omit-only when unpublished: absent allowed, explicit null rejects INVALID_FIELD_TYPE per policy §3.3.' },
            archivedAt: { type: 'string', format: 'date-time' },
        },
    };
    schemas.CursorPage = {
        type: 'object', required: ['items', 'pageSize', 'hasMore', 'nextCursor'], additionalProperties: true,
        'x-cursor-page-invariants': true,
        description: 'Keyset page envelope: nextCursor always present, null iff hasMore=false (listRevisions line 77). Sort order (createdAt DESC, revisionId DESC), collation simple, tuple predicate (created_at, id) < (?, ?).',
        'x-tie-break': ['createdAt DESC', 'revisionId DESC'],
        'x-collation': 'simple',
        properties: {
            items: { type: 'array', items: refSchema('RevisionPageItem') },
            pageSize: { type: 'integer', minimum: 1, maximum: 100 },
            hasMore: { type: 'boolean' },
            nextCursor: { type: ['string', 'null'], minLength: 1 },
        },
    };
    schemas.BoundaryCodec = {
        type: 'object', additionalProperties: true,
        required: ['value', 'sampleValue', 'label', 'locale', 'createdAt', 'verdict'],
        description: 'Mobile wire-codec boundary probe component for Phase 09 cross-language (JS + generated Kotlin) decoder verification. Not a new HTTP route; exercises int64 decimal string, -0.0 float sign, UTF-8 byte maxLength, vi/en locale fallback, ISO offset instant and closed nullable verdict enum in one DTO.',
        'x-not-an-http-route': true,
        properties: {
            value: refSchema('Int64Decimal'),
            sampleValue: { type: 'number', 'x-negzero-probe': true },
            label: { type: 'string', minLength: 1, maxLength: 64, 'x-length-unit': 'utf8-bytes' },
            locale: { type: 'string', 'x-locale-fallback': true, 'x-supported-locales': ['vi', 'en'] },
            createdAt: { type: 'string', format: 'date-time', 'x-emit-epoch-ms': true },
            verdict: { type: ['string', 'null'], enum: [...VERDICT_VALUES, null], 'x-enum-mode': 'closed-fail-closed' },
        },
    };
    // Inline $ref flattening for BoundaryCodec.value so data class generation & validators see string + x-codec-int64 directly.
    schemas.BoundaryCodec.properties.value = { type: 'string', pattern: '^-?(?:0|[1-9][0-9]*)$', 'x-codec-int64': true, description: schemas.Int64Decimal.description };

    const recordProperties = {
        recordId: { type: 'string', minLength: 24, maxLength: 36, pattern: RECORD_ID_PATTERN, description: 'Submission id: 24-hex ObjectId string on Node v1 today; UUIDv7 string allowed by target/job-v1 pattern. Changing 24-hex semantics requires Phase 22 process and TC-22 mapping check.' },
        problemId: { type: 'integer', minimum: 1 },
        revisionId: { type: 'string', minLength: 1 },
        runtimeId: { type: 'string', enum: RUNTIME_VALUES, 'x-enum-mode': 'security-fail-closed' },
        mode: { type: 'string', enum: MODE_VALUES, 'x-enum-mode': 'display-fallback' },
        purpose: { type: 'string', enum: ['run', 'submit'], 'x-enum-mode': 'closed-fail-closed' },
        lifecycle: { type: 'string', enum: LIFECYCLE_VALUES, 'x-enum-mode': 'display-fallback', description: 'Domain lifecycle values from primitives.cjs ACTIVE+TERMINAL. Static Node OpenAPI wrongly listed failed (failed is executionStatus, not lifecycle).' },
        generation: { type: 'integer', minimum: 0 },
        sequence: { type: 'integer', minimum: 0 },
        verdict: { type: ['string', 'null'], enum: [...VERDICT_VALUES, null], 'x-enum-mode': 'closed-fail-closed', description: 'Closed 8-value verdict set AC,WA,CE,RE,TLE,MLE,OLE,SE (same as job-v1 VERDICTS) or null while not finished / completed custom Run. Never AC on 202 admission. Unknown verdict string on response decode rejects UNKNOWN_ENUM_VALUE (fail-closed on verdicts).' },
        reasonCode: { type: ['string', 'null'] },
        timeMs: { type: 'integer', minimum: 0 },
        memoryKiB: { type: 'integer', minimum: 0 },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
        cleanupPending: { type: 'boolean' },
        source: { type: ['string', 'null'], description: 'Present on owner read/admission result; null after S5 source erasure (record_payloads.source_code=NULL).' },
        runKind: { type: 'string', enum: ['samples', 'custom'], 'x-enum-mode': 'closed-fail-closed' },
        idempotencyReplay: { type: 'string', enum: ['receipt-after-key-expiry'], description: 'Optional additive P3 marker when replaying via receiptToken after key row expiry.', 'x-p3-proposal': true },
    };
    schemas.SubmissionRecord = {
        type: 'object',
        required: ['recordId', 'problemId', 'revisionId', 'runtimeId', 'mode', 'purpose', 'lifecycle', 'generation', 'sequence', 'verdict', 'reasonCode', 'timeMs', 'memoryKiB', 'createdAt', 'updatedAt', 'cleanupPending'],
        additionalProperties: true,
        description: 'publicRecord projection (apps/api/src/domain/validation/projection.cjs). lifecycle has 7 domain values (not failed); verdict is closed 8-enum or null.',
        'x-static-openapi-drift-fixed': ['Static OpenAPI lifecycle enum contained "failed" and omitted preparing/compiling/checking; corrected from primitives.cjs ACTIVE/TERMINAL and submission-record-store.ts.', 'verdict enum constrained to VERDICTS + null from protocol-v1.schema.json.'],
        properties: recordProperties,
    };
    schemas.SubmissionAccepted = {
        type: 'object',
        required: [...schemas.SubmissionRecord.required],
        additionalProperties: true,
        description: '202 Run/Submit admission record (publicRecord). lifecycle is queued and verdict is null on initial acceptance: 202 is NEVER AC. Idempotent in-window replay also returns HTTP 202 with the same recordId (verified live).',
        'x-acceptance-means-verdict-ac': false,
        properties: { ...structuredClone(recordProperties), verdict: { type: ['string', 'null'], description: '202 admission response never asserts an AC verdict: initial 202 admission has lifecycle queued and verdict null; 202 is NEVER evidence of verdict AC (poll GET /submissions/{rid} or stream status). Idempotent replays return the stored record view.' }, receiptToken: { type: 'string', minLength: 10, description: 'Optional HMAC receipt token returned in initial 202 under P3 policy; format <recordId>.<HMAC-SHA256 hex>. Client stores it durably alongside idempotencyKey.', 'x-p3-proposal': true } },
    };
    schemas.GameRunAccepted = {
        type: 'object',
        required: [...schemas.SubmissionRecord.required, 'quota'],
        additionalProperties: true,
        description: 'gameRunResponseDto = publicRecord of internal purpose="submit" run + quota {counted,runsUsed,limit} (daily game budget default 100 Vietnam-day runs; HTTP rate limit separate 20/60s). 202 verdict is null, never AC.',
        'x-acceptance-means-verdict-ac': false,
        properties: {
            ...structuredClone(recordProperties),
            verdict: { type: ['string', 'null'], description: '202 game run admission response never asserts AC: initial 202 has lifecycle queued and verdict null (202 is not a verdict). Poll record endpoint for terminal verdict.' },
            quota: {
                type: 'object', required: ['runsUsed', 'limit'], additionalProperties: true,
                properties: { counted: { type: 'boolean' }, runsUsed: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1 } },
            },
        },
    };
    schemas.CatalogPage = {
        type: 'object', required: ['items', 'total', 'page', 'pageSize'], additionalProperties: true,
        description: 'Page-number catalog response. Server clamps page to 1..100000 and pageSize to 1..100 (page=0&pageSize=101 returns 200 clamped to page 1, pageSize 100). Default pageSize 20.',
        properties: {
            items: { type: 'array', items: refSchema('ProblemSummary') },
            total: { type: 'integer', minimum: 0 },
            page: { type: 'integer', minimum: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100 },
        },
    };
    schemas.HistoryPage = {
        type: 'object', required: ['items', 'total', 'page', 'pageSize'], additionalProperties: true,
        properties: { items: { type: 'array', items: refSchema('SubmissionRecord') }, total: { type: 'integer', minimum: 0 }, page: { type: 'integer', minimum: 1 }, pageSize: { type: 'integer', minimum: 1 } },
    };

    // Sample-derived named schemas for remaining important responses.
    const sampleSchemaDefs = [
        ['PublicProblem', 'catalog.problem.detail', 'publicProblem projection (sample-derived property types; additionalProperties true for additive v1 fields).'],
        ['GameMapResponse', 'game.map.200', 'gameMap response: NOTE levels[].levelId is string on wire (client input to hints/runs expects integer).'],
        ['GameProfileResponse', 'game.profile.200', 'gameProfile response with rank, position, worlds, runsUsed/runLimit and weekKey (Asia/Ho_Chi_Minh week).'],
        ['GameWeeklyResponse', 'game.weekly.200', 'gameWeekly response with window start/end ISO UTC (17:00Z Sunday = 00:00 Monday Asia/Ho_Chi_Minh), entries, totalPlayers.'],
        ['GameHintResponse', 'game.hints.intLevel', 'gameOpenHint response: levelId echoed as string ("41"), tiers opened list, capped/stars/totalStars.'],
        ['PublicContest', 'contests.detail.200', 'publicContest projection exposing serverNow for clock anchoring, state, scoring and permission flags.'],
        ['ScoreboardResponse', 'contests.scoreboard.200', 'computeScoreboard projection: generatedAt (no serverNow key on scoreboard — anchor clock via contest detail serverNow), frozen, cutoffAt, rows with rank/solved/penaltyMinutes/problems.'],
        ['PracticeLeaderboardResponse', 'leaderboard.practice.200', 'Practice leaderboard projection {generatedAt,total,items,projection}; limit-only query.'],
    ];
    for (const [name, sampleId, description] of sampleSchemaDefs) {
        const s = sampleById.get(sampleId);
        if (!s) continue;
        const derived = schemaFromSampleValue(s.body);
        derived.description = description;
        derived['x-derived-from-sample'] = sampleId;
        derived.additionalProperties = true;
        // Preserve catalog-declared required fields for responses where catalog lists them.
        schemas[name] = derived;
    }

    return schemas;
}

// Marker applied to all schemas validated by the Phase 09 cross-language decoders.
function applyValidationOrderAnnotations(schemas) {
    for (const name of ['ProblemSummary', 'BoundaryCodec', 'SessionPayload', 'ErrorEnvelope']) {
        if (schemas[name]) {
            schemas[name]['x-validation-order'] = {
                pass1: 'required-key-presence-in-schema-required-order-before-any-value-check',
                pass2: 'field-value-checks-in-sorted-property-name-order',
            };
        }
    }
    return schemas;
}

// ---------------------------------------------------------------------------
// Operation construction
// ---------------------------------------------------------------------------

function operationIdFor(entry, usedIds) {
    const path = entry.path.replace(/^\/+/, '').replace(/\/+$/g, '');
    const segs = path.split('/').filter(Boolean).map((seg) => {
        const clean = seg.replace(/[{}]/g, '').replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '');
        return clean ? clean[0].toUpperCase() + clean.slice(1) : 'Root';
    });
    // Trim the standard /codenavi/api/v1 prefix for readability.
    const isApiBase = path.startsWith('codenavi/api/v1');
    const core = isApiBase ? segs.slice(3) : segs;
    let id = `${entry.method.toLowerCase()}${core.join('')}`;
    if (usedIds.has(id)) {
        let i = 2;
        while (usedIds.has(`${id}${i}`)) i += 1;
        id = `${id}${i}`;
    }
    usedIds.add(id);
    return id;
}

function tagFor(entry) {
    if (entry.surface === 'edge') return 'System';
    const seg = entry.path.startsWith(`${API_BASE_PATH}/`) ? entry.path.slice(API_BASE_PATH.length + 1).split('/')[0] : '';
    const map = {
        auth: 'Identity', session: 'Identity', dev: 'DevOnly', admin: 'Identity',
        catalog: 'Catalog', problems: 'Catalog', submissions: 'Submissions', runs: 'Submissions',
        authoring: 'Authoring', judging: 'Judging', capabilities: 'Judging',
        contests: 'Contests', leaderboard: 'Leaderboard', game: 'Game', audit: 'Audit',
        system: 'System', 'openapi.json': 'System', capabilitiesAdmin: 'System',
    };
    if (entry.path.includes('/admin/') || entry.path.endsWith('/admin')) return 'Admin';
    return map[seg] || entry.catalogDomain || 'System';
}

function buildRequestBody(entry, schemas) {
    const rb = entry.requestBody;
    if (!rb) return undefined;
    let schemaName = rb.schemaRef;
    if (!schemaName || schemaName === 'GenericObject') {
        if (entry.path.endsWith('/auth/password/change')) schemaName = 'PasswordChangeRequest';
        else if (entry.path.endsWith('/dev/role')) schemaName = 'DevRoleRequest';
        else if (!rb.properties || rb.properties.length === 0) {
            if (schemaName === 'GenericObject') schemaName = 'GenericObject';
            else schemaName = 'EmptyObjectRequest';
        }
        if (rb.properties && rb.properties.length > 0) {
            const props = {};
            const required = [];
            for (const p of rb.properties) {
                const ps = { type: p.type === 'any' ? undefined : (p.type || 'string') };
                if (ps.type === undefined) delete ps.type;
                if (p.minimum !== undefined) ps.minimum = p.minimum;
                if (p.maximum !== undefined) ps.maximum = p.maximum;
                if (p.minLength !== undefined) ps.minLength = p.minLength;
                if (p.maxLength !== undefined) ps.maxLength = p.maxLength;
                if (p.pattern !== undefined) ps.pattern = p.pattern;
                if (p.note) ps.description = p.note;
                props[p.name] = ps;
                if (p.required || rb.requiredFields?.includes(p.name)) required.push(p.name);
            }
            const customName = `${rb.schemaRef || 'Generic'}_${entry.method}${entry.path.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => c ? c.toUpperCase() : '')}Request`;
            schemaName = customName;
            schemas[customName] = {
                type: 'object', properties: props, required: [...new Set(required)].sort(), additionalProperties: true,
                description: `${rb.summary} Properties extracted from real route parser in route-catalog-v1.json.`,
                'x-real-dto': rb.dto,
            };
        }
    }
    if (entry.path.endsWith('/submissions/runs') || entry.path === `${API_BASE_PATH}/runs` || entry.path.endsWith('/submissions')) {
        if (entry.path.endsWith('/submissions/runs') || entry.path === `${API_BASE_PATH}/runs`) schemaName = 'RunRequest';
        else schemaName = 'SubmissionRequest';
    }
    if (!schemas[schemaName]) schemas[schemaName] = { type: 'object', additionalProperties: true, description: rb.summary };
    const maxBytes = rb.maxBytes || undefined;
    return {
        required: rb.required === true,
        description: rb.summary,
        content: {
            'application/json': {
                schema: refSchema(schemaName),
                ...(rb.example ? { example: rb.example } : {}),
            },
        },
        ...(maxBytes ? { 'x-max-body-bytes': maxBytes } : {}),
        'x-real-dto': rb.dto,
        ...(rb.openApiDocumented === false ? { 'x-static-openapi-omitted': true } : {}),
    };
}

function responseSchemaForRoute(entry) {
    if (entry.legacyAlias) {
        return entry.canonicalPath && !entry.path.startsWith(`${API_BASE_PATH}/`) ? null : 'ALIAS_CANONICAL';
    }
    if (entry.path === '/system/health') return 'HealthResponse';
    if (entry.path === '/system/ready') return 'ReadyResponse';
    if (entry.path === '/system/metrics') return 'PrometheusText';
    if (entry.path === `${API_BASE_PATH}/openapi.json`) return 'GenericObject';
    if (entry.path === `${API_BASE_PATH}/system/routes`) return 'GenericObject';
    const map = {
        [`GET ${API_BASE_PATH}/auth/session`]: 'SessionPayload',
        [`POST ${API_BASE_PATH}/dev/role`]: 'SessionPayload',
        [`POST ${API_BASE_PATH}/auth/login`]: 'ReissuedSessionDto',
        [`POST ${API_BASE_PATH}/auth/register`]: 'ReissuedSessionDto',
        [`GET ${API_BASE_PATH}/catalog/problems`]: 'CatalogPage',
        [`GET ${API_BASE_PATH}/catalog/problems/{problemId}`]: 'PublicProblem',
        [`POST ${API_BASE_PATH}/catalog/problems/{problemId}/bookmark`]: 'BookmarkResponse',
        [`POST ${API_BASE_PATH}/submissions`]: 'SubmissionAccepted',
        [`POST ${API_BASE_PATH}/submissions/runs`]: 'SubmissionAccepted',
        [`POST ${API_BASE_PATH}/game/runs`]: 'GameRunAccepted',
        [`GET ${API_BASE_PATH}/submissions`]: 'HistoryPage',
        [`GET ${API_BASE_PATH}/submissions/{rid}`]: 'SubmissionRecord',
        [`POST ${API_BASE_PATH}/submissions/{rid}/cancel`]: 'SubmissionRecord',
        [`POST ${API_BASE_PATH}/admin/submissions/{rid}/rejudge`]: 'SubmissionRecord',
        [`GET ${API_BASE_PATH}/game/map`]: 'GameMapResponse',
        [`GET ${API_BASE_PATH}/game/profile`]: 'GameProfileResponse',
        [`GET ${API_BASE_PATH}/game/weekly`]: 'GameWeeklyResponse',
        [`POST ${API_BASE_PATH}/game/hints`]: 'GameHintResponse',
        [`GET ${API_BASE_PATH}/contests/{cid}`]: 'PublicContest',
        [`GET ${API_BASE_PATH}/contests/{cid}/scoreboard`]: 'ScoreboardResponse',
        [`GET ${API_BASE_PATH}/leaderboard/practice`]: 'PracticeLeaderboardResponse',
        [`GET ${API_BASE_PATH}/authoring/problems/{pid}/revisions`]: 'CursorPage',
    };
    const key = `${entry.method} ${entry.path}`;
    if (map[key]) return map[key];
    if (entry.successDto?.schemaRef && entry.successDto.schemaRef !== 'GenericObject' && entry.successDto.schemaRef !== 'SubmissionRecord') {
        return entry.successDto.schemaRef;
    }
    if (entry.successDto?.schemaRef === 'SubmissionRecord') return 'SubmissionRecord';
    if (entry.successDto?.schemaRef === 'HealthResponse' || entry.successDto?.schemaRef === 'ReadyResponse') return entry.successDto.schemaRef;
    return 'GenericObject';
}

// P3 error codes & samples attached to submission admission endpoints (marked non-live until sign-off).
const P3_DECISION_ERRORS = [
    { status: 410, code: 'IDEMPOTENCY_RECEIPT_EXPIRED', body: { error: { code: 'IDEMPOTENCY_RECEIPT_EXPIRED', requestId: 'p09-p3-sample-001' }, retryable: false }, meaning: 'receiptToken valid but records row hard-deleted (account erasure / long retention).' },
    { status: 410, code: 'IDEMPOTENCY_OPERATION_ABANDONED', body: { error: { code: 'IDEMPOTENCY_OPERATION_ABANDONED', requestId: 'p09-p3-sample-002' }, retryable: false }, meaning: 'operation reservation abandoned after 24h unmaterialized sweep; never auto-resubmit without user confirm.' },
    { status: 409, code: 'IDEMPOTENCY_KEY_EXPIRED', body: { error: { code: 'IDEMPOTENCY_KEY_EXPIRED', requestId: 'p09-p3-sample-003' }, retryable: false, recovery: { action: 'RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM' } }, meaning: 'receipt row expired and bare key retry carried Idempotency-Retry: 1 without valid receiptToken.' },
];

const CONTRACT_DECISIONS = [
    {
        id: 'submission-operations-retention',
        title: 'submission.operations retention / partitioning and expired-key replay contract',
        status: 'locked-default-pending-owner-signoff',
        ownerSignOff: 'pending',
        activeDefaultUntilSigned: {
            envVar: 'CODENAVI_OPERATIONS_RETENTION_DAYS', retentionDays: 0, mongoTtlEnabled: false,
            summary: 'Keep current contract: no TTL index on codenavi.operations, no automatic deletion of idempotency receipts, no silent admission on expired-key retry.',
        },
        conditionalP3Target: {
            program: 'P3-hybrid',
            sourceCodeStoredInOperations: false,
            pendingSweep: { cadenceSeconds: 300, maxBatchRows: 500, olderThanHours: 24, markState: 'abandonedBeforeClearingStaging', postgresAction: 'clear staging code/payload columns in transaction; never delete whole receipt row via TTL', mongoActionIfEverRunOnNode: '$unset pendingRecord after state=abandoned (never Mongo TTL subfield deletion)' },
            receiptRetentionDays: 30,
            receiptExpiryColumn: 'expires_at (ready_at/closed_at + 30d)',
            postgresMechanism: 'WHERE (expires_at IS NULL OR expires_at > now()) + monthly RANGE partition DETACH PARTITION CONCURRENTLY / DROP TABLE (or bounded sweeper on expires_at), never Mongo TTL',
            mongoMechanismIfAny: 'No TTL that deletes whole rows on non-expired/unset receipts; bounded sweeper $unset pendingRecord only',
            replayContract: {
                clientHeaderOnRedispatch: 'Idempotency-Retry: 1',
                receiptTokenOptionalField: 'receiptToken (returned in initial 202, format <recordId>.<HMAC-SHA256(receiptSecret, domainId|uid|keyHash|recordId)>, secret separate from session secret and K_erasure)',
                receiptAliveSameFingerprint: 'in-window replay returns existing record outcome (HTTP 202 for Run/Submit admission controller path, same recordId, 0 new rows/quota; fingerprint mismatch 409 IDEMPOTENCY_CONFLICT)',
                receiptAliveAbandoned: { httpStatus: 410, code: 'IDEMPOTENCY_OPERATION_ABANDONED', retryable: false },
                receiptMissValidTokenRecordExists: { httpStatus: 200, bodyNote: 'publicRecord(record, true) (source null after S5) plus idempotencyReplay="receipt-after-key-expiry"', newRowsCreated: 0, quotaCharged: 0 },
                receiptMissValidTokenRecordHardDeleted: { httpStatus: 410, code: 'IDEMPOTENCY_RECEIPT_EXPIRED', retryable: false },
                receiptMissNoTokenWithRetryHeader: { httpStatus: 409, code: 'IDEMPOTENCY_KEY_EXPIRED', retryable: false, recoveryAction: 'RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM' },
                receiptMissFirstDispatchNoRetryHeader: 'normal admission (no Idempotency-Retry: 1)',
            },
            reversibleTrigger: 'canary 409 IDEMPOTENCY_KEY_EXPIRED rate > 0.1% of retries (or 410 expiry spike): extend expires_at on surviving rows / pause monthly DETACH-DROP and set retention back to 0 (no surviving receipts lost).',
            errorCodes: [
                { httpStatus: 410, code: 'IDEMPOTENCY_RECEIPT_EXPIRED', retryable: false },
                { httpStatus: 409, code: 'IDEMPOTENCY_KEY_EXPIRED', retryable: false, recoveryAction: 'RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM' },
                { httpStatus: 410, code: 'IDEMPOTENCY_OPERATION_ABANDONED', retryable: false },
            ],
        },
        references: ['docs/api-compatibility-policy.md', 'docs/data-ownership-erasure.md', 'docs/adr/0015-spring-pure-postgresql-modular-monolith.md'],
    },
    {
        id: 'android-soft-sketch-skin-scope',
        title: 'Soft/Sketch skin axis scope on Android',
        status: 'locked-default-pending-owner-signoff',
        ownerSignOff: 'pending',
        decision: { androidSkinAxis: 'none-v1', webScope: 'Web keeps Theme(light/dark) x Skin(soft/sketch); Android v1 uses light/dark semantic color tokens only (CompositionLocal), plus vi/en locale (4 combos tested on Android vs 8 on Web).' },
        coreDtoAddsSkinField: false,
        optionalPort: {
            optional: true, activeByDefault: false, program: 'ANDROID-SKIN-SOFT-SKETCH', milestone: '11',
            estimatedDaysMin: 4, estimatedDaysMax: 7, countedInPhase05: false, duplicatedInPhase13: false,
            targetDecisionMilestones: ['27', '76'],
        },
        references: ['docs/adr/0017-android-native-auth-room-skin-scope.md', 'docs/adr/README.md'],
    },
];

const PK_RULING = {
    rulingId: 'pk-identity-uuidv7-vs-bigint-identity',
    status: 'locked-default-pending-owner-signoff',
    ownerSignOff: 'pending',
    reconciliation: 'plan.md:2393 names UUIDv7 and BIGINT GENERATED ALWAYS AS IDENTITY together; group 19A and DDL use UUIDv7 + CHAR(64) + BIGINT IDENTITY. Ruled by role of key (ADR 0015 Open decisions #1).',
    aggregateAndPublicPks: { sqlType: 'UUID', generation: 'application-side UUIDv7 via com.github.f4b6a3:uuid-creator 6.1.1 (UuidCreator.getTimeOrderedEpoch())', wireType: 'string (canonical 36-char UUID)', rationale: 'PG 17.12 has no built-in uuidv7() (arrives PG 18) and stock postgres:17 lacks pg_uuidv7; PG17 has uuid_extract_version/uuid_extract_timestamp. JDK 25 java.util.UUID has no v7 factory.' },
    hashedSessionAndOidcStatePks: { sqlType: 'CHAR(64)', wireType: 'never exposed (HMAC/SHA-256 hex hash lookup key with expires_at > now() + sweeper)' },
    internalSequenceAndPartitionKeys: { sqlType: 'BIGINT GENERATED ALWAYS AS IDENTITY', examples: ['submission.record_histories internal sequence id', 'internal platform sequence rows'], wireFormatIfExposed: 'int64 decimal string (TC-22), never bare JSON number' },
    compositeNaturalKeys: 'State/projection tables keep composite natural PKs per DDL (game.runs, leaderboard.user_profiles, etc.)',
    legacyObjectId24HexRemovedAsTargetDbPk: true,
    legacyRecordIdHttpMapping: {
        wireSchema: 'string matching ^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$ (aligned with job-v1.schema.json recordId)',
        rule: 'HTTP v1 boundary keeps recordId as a non-coerced string. During cutover, legacy 24-hex recordIds are preserved through a persistent cutover mapping table legacy_record_ids(legacy_hex CHAR(24) UNIQUE, record_uuid UUID UNIQUE) in submission schema so old URLs/queries continue to resolve 1:1 without regex change, and new PG-native records emit canonical UUIDv7 strings. If legacy clients regex-validate 24-hex on a specific surface, serializer maps that surface via legacy_record_ids lookup until Phase 22 sunset gates pass; never silently reformat ObjectId._id content in place.',
        sourceIdempotencyReceiptFormat: 'receiptToken embeds <recordId> string so both 24-hex and UUID forms round-trip.',
    },
    crossSchemaForeignKeysForbidden: true,
    foreignKeyRule: 'FOREIGN KEY only inside the same PostgreSQL schema; cross-module references use ID + outbox/events + reconciliation (Phase 23 / ADR 0009 / ADR 0015).',
};

const C17_LOCK = {
    decision: 'defer-c17',
    status: 'locked-default-pending-owner-signoff',
    ownerSignOff: 'pending',
    c17Enabled: false,
    addedToRuntimeEnum: false,
    runtimes: RUNTIME_VALUES,
    algorithmPairsWithoutC17: 128,
    algorithmPairsIfEnabledWithManifests01To04: 132,
    c17BudgetDays: { min: 4, max: 6, countedAtMostOnce: true, program: 'C17', itemId: 'J3-C17-pilot-optional-once', milestone: '04', neverCountedInPhase16: true },
    latestDecisionDeadline: 'before J3 (milestone 04)',
    budgetRollup: {
        withC17MinDays: 420, withC17MaxDays: 673, withoutC17MinDays: 416, withoutC17MaxDays: 667,
        minDelta: 4, maxDelta: 6,
        basis: 'plan.md:252,279-280 whole-plan remaining scenario = 166-264 (01-08) + 208-332 (09-18) + 46-77 (AI tutor) = 420-673 with C17; without optional C17 4-6d = 416-667. Overlapping plan rollup, never added to ADR effortItems. AI deferred separately gives 370-590 without C17 and AI (ADR 0018).',
    },
};

const MIN_SDK_TARGET_SDK_LOCK = {
    targetSdk: '36', targetSdkStatus: 'locked-play-policy', targetSdkPolicyUrl: 'https://support.google.com/googleplay/android-developer/answer/11926878?hl=en', targetSdkPolicyEffective: '2026-08-31 (API 36+ required for new apps and updates; extension to 2026-11-01 already past at lock date)',
    compileSdk: '37', minSdk: '26', minSdkStatus: 'provisional-proposal', minSdkSurveyStatus: 'NOT_RUN', minSdkOwnerSignOff: 'pending',
    minSdkNote: 'minSdk 26 is the verified technical proposal (java.time native, TLS 1.2+, Compose OK) pending classroom ro.build.version.sdk survey and owner sign-off before raising to 28/29. targetSdk 36 locked by Google Play policy at 2026-12-27.',
};

export function buildCodenaviOpenApiDocument() {
    const catalog = readJsonNormalized(CATALOG_PATH);
    const protocolSchema = readJsonNormalized(PROTOCOL_SCHEMA_PATH);
    // Sanity: protocol enums match builder constants (single source of truth cross-check).
    if (JSON.stringify(protocolSchema.$defs.runtime.enum) !== JSON.stringify(RUNTIME_VALUES)) throw new Error('protocol runtime enum mismatch');
    if (JSON.stringify(protocolSchema.$defs.verdict.enum) !== JSON.stringify(VERDICT_VALUES)) throw new Error('protocol verdict enum mismatch');

    const samplesFile = readJsonNormalized(ROUTE_SAMPLES_PATH);
    const samples = samplesFile.samples;
    const sampleByLabel = new Map(samples.map((s) => [s.id, s]));
    const liveDoc = buildOpenApiDocument();

    const schemas = applyValidationOrderAnnotations(buildSchemasFromContract(liveDoc, samples));
    const entries = catalog.routes;
    const canonicalByKey = new Map(entries.filter((e) => !e.legacyAlias).map((e) => [`${e.method} ${e.normalizedPath}`, e]));

    // Explicit mapping of canonical routes -> harvested sample IDs for response examples.
    const routeExampleMap = {
        [`GET ${API_BASE_PATH}/auth/session`]: ['auth.session.guest', 'auth.session.signedIn'],
        [`POST ${API_BASE_PATH}/auth/login`]: ['auth.login.ok'],
        [`POST ${API_BASE_PATH}/auth/logout`]: ['auth.logout.ok'],
        [`GET ${API_BASE_PATH}/catalog/problems`]: ['catalog.problems.page1'],
        [`GET ${API_BASE_PATH}/catalog/problems/{problemId}`]: ['catalog.problem.detail'],
        [`POST ${API_BASE_PATH}/catalog/problems/{problemId}/bookmark`]: ['bookmark.learner.200'],
        [`POST ${API_BASE_PATH}/submissions/runs`]: ['submissions.runs.202'],
        [`POST ${API_BASE_PATH}/submissions`]: ['submissions.submit.202'],
        [`GET ${API_BASE_PATH}/submissions`]: ['submissions.history.200'],
        [`GET ${API_BASE_PATH}/submissions/{rid}`]: ['submissions.detail.200'],
        [`POST ${API_BASE_PATH}/submissions/{rid}/cancel`]: ['submissions.cancel.200'],
        [`POST ${API_BASE_PATH}/game/runs`]: ['game.runs.probe'],
        [`GET ${API_BASE_PATH}/game/map`]: ['game.map.200'],
        [`GET ${API_BASE_PATH}/game/profile`]: ['game.profile.200'],
        [`GET ${API_BASE_PATH}/game/weekly`]: ['game.weekly.200'],
        [`POST ${API_BASE_PATH}/game/hints`]: ['game.hints.intLevel'],
        [`GET ${API_BASE_PATH}/contests/{cid}`]: ['contests.detail.200'],
        [`GET ${API_BASE_PATH}/contests/{cid}/scoreboard`]: ['contests.scoreboard.200'],
        [`GET ${API_BASE_PATH}/leaderboard/practice`]: ['leaderboard.practice.200'],
        [`GET /system/health`]: ['system.health.canonical'],
        [`GET /healthz`]: ['alias.healthz'],
    };

    const usedIds = new Set();
    const operationIdsByKey = new Map();
    // First pass reserve operationIds in sorted order for determinism.
    const sortedEntries = [...entries].sort((a, b) => a.routeKey.localeCompare(b.routeKey));
    for (const entry of sortedEntries) {
        operationIdsByKey.set(`${entry.method} ${entry.path}`, operationIdFor(entry, usedIds));
    }

    const paths = {};
    for (const entry of entries) {
        const key = `${entry.method} ${entry.path}`;
        const opId = operationIdsByKey.get(key);
        const liveOp = liveDoc.paths[entry.path]?.[entry.method.toLowerCase()] || {};
        const isAlias = entry.legacyAlias === true;
        const canonicalKey = isAlias ? `${entry.method} ${normalizeCatalogParam(entry.canonicalPath)}` : key;
        const canonicalEntry = isAlias
            ? entries.find((r) => !r.legacyAlias && r.method === entry.method && normalizeCatalogParam(r.path) === normalizeCatalogParam(entry.canonicalPath))
            : entry;
        const canonicalOpId = canonicalEntry ? operationIdsByKey.get(`${canonicalEntry.method} ${canonicalEntry.path}`) : null;

        // Security & headers
        const isGetLike = entry.method === 'GET' || entry.method === 'HEAD';
        const isMetrics = entry.path === '/system/metrics' || entry.path === '/metrics';
        const security = isMetrics
            ? [{ metricsBearer: [] }]
            : (entry.publicStatus === 'public' || isAlias && entry.path === '/codenavi/api/v1/session' ? [] : [{ cookieAuth: [] }]);
        // Match real sessionSecurity: public GET routes still accept cookie session (view permissions depend on session),
        // so represent optional cookie session via security alternatives [{cookieAuth: []}, {}] on public routes (metrics uses bearer).
        const effectiveSecurity = isMetrics
            ? [{ metricsBearer: [] }, { cookieAuth: [] }]
            : (entry.publicStatus === 'public' ? [{ cookieAuth: [] }, {}] : [{ cookieAuth: [] }]);

        const parameters = [];
        // Path params from path template (guarantee all {param} declared).
        const templateParamNames = [...entry.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
        const catalogPathParamMap = new Map((entry.pathParams || []).map((p) => [p.name, p]));
        for (const pname of templateParamNames) {
            const cp = catalogPathParamMap.get(pname) || liveDoc.paths[entry.path]?.[entry.method.toLowerCase()]?.parameters?.find((x) => x.name === pname);
            parameters.push({
                name: pname, in: 'path', required: true,
                description: cp?.description || `Path parameter ${pname} (bound positionally when arriving via alias).`,
                schema: { type: 'string', minLength: 1 },
            });
        }
        // Query params from catalog (includes inOpenApi:false consumed params like cursor/full/code/state).
        for (const q of entry.queryParams || []) {
            const qs = { type: q.type === 'any' ? 'string' : (q.type || 'string') };
            if (q.minimum !== undefined) qs.minimum = q.minimum;
            if (q.maximum !== undefined) qs.maximum = q.maximum;
            if (q.default !== undefined) qs.default = q.default;
            if (q.name === 'mode') qs.enum = MODE_VALUES;
            if (q.name === 'difficulty') qs.enum = ['easy', 'medium', 'hard'];
            parameters.push({
                name: q.name, in: 'query', required: q.required === true,
                description: q.note || (q.consumedByParser ? `Consumed by real route parser.` : 'Present in static OpenAPI but NOT consumed by current parser (x-consumed-by-parser=false).'),
                schema: qs,
                'x-consumed-by-parser': q.consumedByParser === true,
                'x-in-static-openapi': q.inOpenApi === true,
            });
        }
        // Real parser params missing from catalog queryParams? Also merge any live OpenAPI query params not in catalog list (avoid duplicates).
        for (const lp of (liveOp.parameters || []).filter((p) => p.in === 'query')) {
            if (!parameters.some((p) => p.in === 'query' && p.name === lp.name)) {
                // e.g. includeFrozenOut on scoreboard is documented but real parser reads full.
                parameters.push({ ...lp, 'x-consumed-by-parser': false, 'x-in-static-openapi': true, description: `${lp.description || lp.name} (static OpenAPI parameter; live parser may use a different name — see x-openapi-drift).` });
            }
        }

        const headerParam = (name, schema, description, extra = {}) => ({ name, in: 'header', required: false, description, schema, ...extra });
        parameters.push(headerParam('X-Request-Id', { type: 'string', pattern: '^[A-Za-z0-9._-]{8,64}$' }, 'Optional client correlation id; echoed in X-Request-Id response header and error.requestId (server generates 16 hex chars when absent/invalid).'));
        if (!isGetLike) {
            // CSRF guard runs assertSameOrigin on EVERY non-safe method (including public login/register and /dev/*).
            parameters.push({
                name: 'X-CodeNavi-CSRF', in: 'header', required: true,
                description: 'Session-bound CSRF token from GET /auth/session (or login/register response). Required on every unsafe API method by createCsrfGuardMiddleware. Missing/invalid -> 403 CSRF.',
                schema: { type: 'string', minLength: 1 },
            });
            parameters.push({
                name: 'Origin', in: 'header', required: true,
                description: 'Origin header validated by assertSameOrigin against request host. Missing -> 403 ORIGIN_REQUIRED; mismatch -> 403 ORIGIN_MISMATCH.',
                schema: { type: 'string', format: 'uri' },
            });
            parameters.push(headerParam('Content-Type', { type: 'string', enum: ['application/json'] }, 'POST bodies with JSON (or empty body normalized to {}) require application/json else 415 JSON_REQUIRED; PAYLOAD_TOO_LARGE 413 over route maxBytes.'));
        }
        if (['POST /codenavi/api/v1/submissions', 'POST /codenavi/api/v1/submissions/runs', `POST ${API_BASE_PATH}/runs`, 'POST /codenavi/api/v1/game/runs'].includes(key)) {
            parameters.push(headerParam('Idempotency-Retry', { type: 'string', enum: ['1'] }, 'P3 PROPOSAL (pending owner sign-off, NOT live on Node today): clients MUST send Idempotency-Retry: 1 on any re-dispatch of an already-dispatched submit/run so server distinguishes a retry from a genuine first request after key expiry.', { 'x-p3-proposal': true, 'x-currently-emitted-by-clients': false }));
        }

        // Responses
        const responses = {};
        const successStatuses = [...new Set([entry.successStatus, ...(entry.successStatusCodes || [])])].sort((a, b) => a - b);
        let responseSchemaName = responseSchemaForRoute(entry);
        if (isAlias) {
            const canonicalRsr = responseSchemaForRoute(canonicalEntry || entry);
            responseSchemaName = canonicalRsr;
        }
        // Specific sample example(s) for this route (alias reuses canonical sample or own probe).
        const sampleLabels = routeExampleMap[`${entry.method} ${isAlias ? entry.canonicalPath : entry.path}`] || (isAlias ? [] : []);
        const exampleSamples = sampleLabels.map((id) => sampleByLabel.get(id)).filter(Boolean);

        for (const st of successStatuses) {
            if (st === 302) {
                responses[String(st)] = {
                    description: 'Redirect (OIDC authorization flow start/callback or Location response).',
                    headers: { Location: { schema: { type: 'string' }, description: 'Redirect Location (OIDC provider authorization URL or /codenavi/account with authError on failure).' } },
                    'x-response-kind': 'redirect-no-json-body',
                };
                continue;
            }
            if (st === 204) {
                responses[String(st)] = { description: 'No Content (empty body).', headers: commonJsonHeaders(false), 'x-response-kind': 'empty-body' };
                continue;
            }
            if (responseSchemaName === 'PrometheusText') {
                responses[String(st)] = {
                    description: 'Prometheus text exposition response.',
                    content: { 'text/plain': { schema: refSchema('PrometheusText') } },
                    headers: commonJsonHeaders(false),
                };
                continue;
            }
            const examples = {};
            exampleSamples.forEach((s, idx) => {
                if (s.status === st || idx === 0) {
                    const exKey = s.id.replace(/[^A-Za-z0-9_-]/g, '_');
                    examples[exKey] = { summary: s.id, value: s.body, 'x-http-status-observed': s.status, 'x-sample-notes': s.notes };
                }
            });
            const respObj = jsonResponse(st === 202 ? 'Accepted for asynchronous processing (queued admission; 202 is NOT verdict AC).' : `Success response (${st}) per route-catalog-v1.json.`, responseSchemaName || 'GenericObject', {
                ...(Object.keys(examples).length ? { examples } : {}),
            });
            if (st === 202) respObj['x-verdict-ac-allowed-at-admission'] = false;
            responses[String(st)] = respObj;
        }

        // Error statuses from catalog (already verified to cover documentedErrorStatusCodes + enforcedUndocumentedErrorStatusCodes).
        const codesByStatus = new Map();
        for (const ec of entry.errorCodes || []) {
            if (!codesByStatus.has(ec.status)) codesByStatus.set(ec.status, []);
            codesByStatus.get(ec.status).push(ec.code);
        }
        // Attach observed live error codes from our samples on this exact method+path if present.
        const observedForRoute = samples.filter((s) => s.method === entry.method && s.path === entry.path && s.status >= 400);
        for (const s of observedForRoute) {
            const code = s.body?.error?.code;
            if (code) {
                if (!codesByStatus.has(s.status)) codesByStatus.set(s.status, []);
                if (!codesByStatus.get(s.status).includes(code)) codesByStatus.get(s.status).push(code);
            }
        }
        // Include P3 conditional errors on Run/Submit endpoints (documented in components.responses too).
        const isSubmitAdmission = entry.method === 'POST' && [`${API_BASE_PATH}/submissions`, `${API_BASE_PATH}/submissions/runs`, `${API_BASE_PATH}/runs`, `${API_BASE_PATH}/game/runs`].includes(entry.path);
        if (isSubmitAdmission) {
            for (const p3 of P3_DECISION_ERRORS) {
                if (!codesByStatus.has(p3.status)) codesByStatus.set(p3.status, []);
                if (!codesByStatus.get(p3.status).includes(p3.code)) codesByStatus.get(p3.status).push(p3.code);
            }
        }
        // Always ensure baseline auth/CSRF/internal codes where middleware enforces them (from catalog errorCodes union above).
        for (const [st, codes] of [...codesByStatus.entries()].sort((a, b) => a[0] - b[0])) {
            const uniqueCodes = [...new Set(codes)].sort();
            const examples = {};
            const matchedSamples = samples.filter((s) => s.status === st && (s.method === entry.method && s.path === entry.path || (!s.path.startsWith(API_BASE_PATH) && false))).slice(0, 2);
            for (const s of matchedSamples) {
                const code = s.body?.error?.code;
                if (code && uniqueCodes.includes(code)) {
                    examples[code] = { summary: `${s.id} (live Node HTTP ${st})`, value: s.body };
                }
            }
            if (st === 401 && !examples.AUTHENTICATION_REQUIRED) {
                const s = sampleByLabel.get('bookmark.guest.401');
                if (s && uniqueCodes.includes('AUTHENTICATION_REQUIRED')) examples.AUTHENTICATION_REQUIRED = { summary: 'Live 401 AUTHENTICATION_REQUIRED', value: s.body };
            }
            if (st === 403 && !Object.keys(examples).length) {
                const csrfSample = sampleByLabel.get('auth.login.missingCsrf403');
                if (csrfSample && uniqueCodes.includes('CSRF')) examples.CSRF = { summary: 'Live 403 CSRF', value: csrfSample.body };
            }
            if (st === 429) {
                const s429 = sampleByLabel.get('ratelimit.adminAudit.429');
                if (s429 && uniqueCodes.includes('RATE_LIMITED')) examples.RATE_LIMITED = { summary: 'Live 429 RATE_LIMITED (Retry-After header currently absent on Node)', value: s429.body };
            }
            if (isSubmitAdmission) {
                for (const p3 of P3_DECISION_ERRORS.filter((e) => e.status === st)) {
                    examples[p3.code] = { summary: `P3 proposal (pending owner sign-off; not live on Node today): ${p3.meaning}`, value: p3.body, 'x-p3-proposal': true, 'x-currently-returned-by-node': false };
                }
            }
            const descParts = [
                `${st} error using the v1 ErrorEnvelope ({ error: { code, requestId } }; header X-Request-Id matches error.requestId).`,
                `Stable codes observed/enforced on this route: ${uniqueCodes.join(', ')}. Unknown error.code matching ^[A-Z0-9_]{1,64}$ must be handled generically by clients with no blind retry.`,
            ];
            if (isSubmitAdmission && (st === 409 || st === 410)) {
                descParts.push('Includes P3 conditional expiry codes gated on product-owner sign-off (x-p3-proposal=true on examples; default retention=0 keeps current behavior until signed).');
            }
            responses[String(st)] = jsonResponse(descParts.join(' '), 'ErrorEnvelope', {
                ...(Object.keys(examples).length ? { examples } : {}),
                retryAfter: st === 429,
                extensions: {
                    'x-error-codes': uniqueCodes,
                    'x-retryable-policy-ref': 'docs/api-compatibility-policy.md#3.5-error-codes',
                    ...(isSubmitAdmission && (st === 409 || st === 410) ? { 'x-has-p3-conditional-codes': true } : {}),
                },
            });
        }
        // Guarantee 404 on dev routes (already in catalog) and 404 on parameterized paths (catalog has it).
        responses['500'] = responses['500'] || jsonResponse('Internal server error; code always INTERNAL_ERROR, no stack or exception class leaked.', 'ErrorEnvelope', { extensions: { 'x-error-codes': ['INTERNAL_ERROR'] } });

        const operation = {
            operationId: opId,
            tags: [tagFor(entry)],
            summary: entry.legacyAlias
                ? `Legacy alias: ${entry.method} ${entry.path} -> ${entry.canonicalPath}`
                : (liveOp.summary || `${entry.method} ${entry.path}`),
            description: [
                entry.behaviorNotes || entry.dispositionNote || '',
                entry.dispositionNote || '',
                ...(entry.openApiDriftNotes || []).map((n) => `Drift note: ${n}`),
            ].filter(Boolean).join(' | '),
            ...(effectiveSecurity.length ? { security: effectiveSecurity } : {}),
            parameters: parameters.sort((a, b) => (a.in === b.in ? a.name.localeCompare(b.name) : a.in.localeCompare(b.in))),
            ...(buildRequestBody(entry, schemas) ? { requestBody: buildRequestBody(entry, schemas) } : {}),
            responses,
            // Required Phase 09 extensions
            'x-handler': entry.handler,
            'x-handler-source': `${entry.handlerSource}:${entry.handlerLine}`,
            'x-disposition': CATALOG_DISPOSITION_TO_OPENAPI[entry.disposition],
            'x-catalog-disposition': entry.disposition,
            'x-disposition-note': entry.dispositionNote,
            'x-auth': isMetrics ? 'bearer-metrics-token (metricsBearer) or staff session per controller' : (entry.publicStatus === 'public' ? 'guest-allowed cookie session (optional cookieAuth)' : (entry.publicStatus === 'staff' ? 'cookie session + staff permission (signed-in + domain permission)' : 'cookie session (codenavi_sid) + X-CodeNavi-CSRF on unsafe methods')),
            'x-native-auth': entry.publicStatus === 'public' && entry.surface === 'edge' ? 'not-applicable-edge-probe' : 'planned-phase-10',
            'x-domain-scope': entry.domainPermission,
            'x-permissions': entry.permissions || [],
            'x-public-status': entry.publicStatus,
            'x-target-module': entry.targetModule,
            'x-owner': entry.owner,
            'x-owner-role': `domain-owner:${entry.owner}`,
            'x-existing-tests': entry.existingTests,
            'x-cache': {
                cacheControl: entry.cache,
                etagEmitted: Boolean(entry.cacheDetail?.etag),
                note: entry.cacheDetail?.etag
                    ? 'Audience-isolated scoreboard export emits deterministic ETag with Vary: Cookie, Authorization (Phase 40).'
                    : 'sendJson sets Cache-Control: no-store and never emits ETag on API responses (api-compatibility-policy §3.7).',
            },
            'x-pagination': entry.pagination,
            'x-rate-limit': entry.rateLimit,
            'x-behavior-notes': entry.behaviorNotes,
            'x-error-codes-all': [...new Set((entry.errorCodes || []).map((e) => e.code))].sort(),
            'x-enforced-undocumented-error-statuses-addressed': entry.enforcedUndocumentedErrorStatusCodes || [],
            'x-openapi-drift-notes': entry.openApiDriftNotes || [],
            'x-sampled-source-sha': SAMPLED_SOURCE_SHA,
        };
        if (isAlias) {
            operation['x-alias-of'] = canonicalOpId || operationIdsByKey.get(`${canonicalEntry?.method} ${canonicalEntry?.path}`) || '';
            operation['x-alias-target-path'] = entry.canonicalPath;
            operation['x-alias-parameter-binding'] = 'positional (k-th dynamic segment in alias binds to k-th dynamic segment in canonical template, e.g. {pid} -> {problemId})';
            operation['x-sunset-policy'] = entry.path.startsWith(API_BASE_PATH)
                ? 'Phase 22 policy §5.2: removal allowed ONLY after all 5 gates pass: (1) >=30 continuous clean days of cohort telemetry (bounded clientCohort from gateway User-Agent log or X-CodeNavi-Client header, gaps >60min excluded); (2) 7-day mean hits(alias)/(hits(alias)+hits(canonical)) <0.1% AND no 1h window >1% with >=100 req/h; (3) no supported Android release in >=99.5% active devices makes 2xx alias calls in 7d, EOL-only devices <0.5% DAU; (4) zero internal callers in web/workers/infra/tests/runbooks and clean staging probe; (5) Deprecation and Sunset headers emitted >=14 days before cutoff + rollback rehearsal + API owner & Android/web sign-off. No calendar removal date is invented at Phase 09 while telemetry cohort tracking is NOT_RUN.'
                : 'Edge probe alias (load-balancer / Prometheus scraper interface): EXCLUDED from automatic Phase 22 client-alias sunset per api-compatibility-policy.md §5.2. Only retired in lockstep with reviewed infra load-balancer healthcheck and Prometheus scrape config manifests plus owner sign-off. No calendar date set at Phase 09.';
            operation['x-retire-condition'] = 'docs/api-compatibility-policy.md §5.2 (5 mandatory gates; deprecation >=14d with Deprecation/Sunset headers; calendar Sunset date only chosen after measurement window passes)';
            operation['x-retirement-date-set'] = false;
            operation['x-sunset-gates'] = {
                minCleanObservationDays: 30, maxTelemetryGapMinutes: 60, trailing7dAliasShareLt: 0.001, hourlyPeakShareLt: 0.01,
                hourlyPeakMinRequests: 100, supportedAndroidDauCoverageMin: 0.995, eolAliasMaxDauShare: 0.005, deprecationNoticeMinDays: 14,
                cohortSourceStatusAtLock: 'NOT_RUN (cohort header/gateway offline attribution not yet measured on production)',
            };
        }
        if (entry.devOnly || entry.publicStatus === 'dev-only') {
            operation['x-dev-only'] = true;
            operation['x-prod-excluded'] = true;
            operation['x-excluded-from-prod-client-schema'] = true;
            operation['x-prod-runtime-behavior'] = 'Returns 404 with error.code ROUTE_NOT_FOUND on devLocal:false (proven live in Phase 22 and route-catalog-v1.test.mjs); CSRF middleware still runs before route matching on POST without token.';
        } else {
            operation['x-prod-excluded'] = false;
        }
        paths[entry.path] = paths[entry.path] || {};
        paths[entry.path][entry.method.toLowerCase()] = operation;
    }

    // P3 shared responses in components.responses (content schemas $ref components.schemas).
    const p3Responses = {
        IdempotencyKeyExpired: jsonResponse('410-style retry refusal: key expired (409 Conflict). Body error.code=IDEMPOTENCY_KEY_EXPIRED, retryable=false, recovery.action=RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM. Never silently create a new submission.', 'ErrorEnvelope', { extensions: { 'x-p3-proposal': true, 'x-currently-returned-by-node': false } }),
        IdempotencyReceiptExpired: jsonResponse('Receipt token was valid but target record was hard-deleted after retention/erasure: 410 Gone, error.code=IDEMPOTENCY_RECEIPT_EXPIRED, retryable=false.', 'ErrorEnvelope', { extensions: { 'x-p3-proposal': true, 'x-currently-returned-by-node': false } }),
        IdempotencyOperationAbandoned: jsonResponse('Operation marked abandoned after 24h unmaterialized sweep: 410 Gone, error.code=IDEMPOTENCY_OPERATION_ABANDONED, retryable=false.', 'ErrorEnvelope', { extensions: { 'x-p3-proposal': true, 'x-currently-returned-by-node': false } }),
        RateLimited: jsonResponse('429 rate limit / queue pressure. Retry-After honored when present; clients compute retryable locally from (status, code, method, idempotencyKey).', 'ErrorEnvelope', { retryAfter: true }),
        Conflict: jsonResponse('409 state/idempotency conflict (e.g. IDEMPOTENCY_CONFLICT, REVISION_CHANGED).', 'ErrorEnvelope'),
        Gone: jsonResponse('410 resource or idempotency operation/receipt no longer available.', 'ErrorEnvelope'),
        PayloadTooLarge: jsonResponse('413 request body exceeds route byte limit (PAYLOAD_TOO_LARGE or SOURCE_TOO_LARGE domain code).', 'ErrorEnvelope'),
        UnsupportedMediaType: jsonResponse('415 Content-Type application/json required (JSON_REQUIRED).', 'ErrorEnvelope'),
        InternalError: jsonResponse('500 INTERNAL_ERROR without stack trace or internal class names.', 'ErrorEnvelope'),
    };
    const components = {
        securitySchemes: structuredClone(liveDoc.components.securitySchemes),
        responses: {
            ...structuredClone(liveDoc.components.responses),
            ...p3Responses,
        },
        schemas: sortKeysDeep(schemas),
    };
    // Ensure components.responses existing ones also carry Cache-Control header (keep $ref schema intact).

    const tags = [...new Set(entries.map((e) => tagFor(e)))].sort().map((name) => ({ name, description: `Phase 09 route lock tag ${name}.` }));

    const doc = {
        openapi: '3.1.0',
        jsonSchemaDialect: 'https://spec.openapis.org/oas/3.1/dialect/base',
        info: {
            title: 'CodeNavi API v1 — Phase 09 Contract Lock',
            version: '1.0.0',
            description: 'Phase 09 main contract lock covering 100% of the 72 method+path entries in packages/contracts/openapi/route-catalog-v1.json (68 distinct path keys: 60 canonical operations including 2 dev-only routes, 12 legacyAlias operations of which 9 are API aliases and 3 are edge probe aliases /healthz /readyz /metrics). Paths keys are full mounted paths (servers url is "/", so no double-prefixing). Prod client projection filters x-prod-excluded=true (66 paths / 70 operations). Policy: additive-only on v1; unknown response fields tolerated; required presence checked before value checks; int64 as decimal strings; null distinct from absent; Cache-Control no-store and no ETag; CSRF guard X-CodeNavi-CSRF + Origin on all unsafe methods.',
            'x-sampled-source-sha': SAMPLED_SOURCE_SHA,
            'x-canonical-base-path': API_BASE_PATH,
            'x-route-catalog-file': 'packages/contracts/openapi/route-catalog-v1.json',
            'x-version-lock-file': 'packages/contracts/version-lock-v1.json',
            'x-compatibility-policy-file': 'docs/api-compatibility-policy.md',
            'x-contract-lock-doc': 'docs/api-contract-lock-v1.md',
            'x-disposition-mapping': {
                note: 'x-disposition is restricted to keep|adapter|retire-with-date; original route-catalog-v1 disposition is preserved verbatim in x-catalog-disposition.',
                mapping: CATALOG_DISPOSITION_TO_OPENAPI,
                resultCounts: { keep: 58, adapter: 5, 'retire-with-date': 9 },
            },
            'x-path-key-convention': 'paths keys equal exact mounted paths from route-catalog-v1.json (full paths such as /codenavi/api/v1/catalog/problems and non-v1 edge paths /system/health, /healthz). servers[0].url is "/" so base+path == mounted path unambiguously.',
            'x-servers-and-roots': [
                { environment: 'local-dev', url: '/', apiBasePath: '/codenavi/api/v1', includesDevRoutes: true },
                { environment: 'production-client-projection', url: '/', apiBasePath: '/codenavi/api/v1', includesDevRoutes: false, excludedExtension: 'x-prod-excluded=true', expectedPaths: 66, expectedOperations: 70 },
            ],
            'x-canonical-server-url-note': 'Clients configured with base URL https://<host>/codenavi/api/v1 must join relative subpaths (e.g. /catalog/problems); OpenAPI document itself uses server url "/" with full mounted path keys so all 12 aliases and 6 non-v1 system edge routes map 1:1 without path rewriting.',
            'x-contract-decisions': CONTRACT_DECISIONS,
            'x-pk-ruling': PK_RULING,
            'x-c17-lock': C17_LOCK,
            'x-android-sdk-lock': MIN_SDK_TARGET_SDK_LOCK,
            'x-worker-contract': {
                schemaFile: 'packages/contracts/judging/job-v1.schema.json',
                schemaVersion: 1,
                envelopeTypes: ['JobEnvelopeV1', 'ResultEnvelopeV1'],
                contractVersion: 'job-v1 (see packages/contracts/judging/job-v1.schema.json $id and protocol-v1.schema.json)',
                runtimes: RUNTIME_VALUES,
                verdicts: VERDICT_VALUES,
                verdictNullableOnHttpRecord: 'HTTP SubmissionRecord.verdict is null while lifecycle != finished and for custom Run completed (executionStatus=completed, runOutput present); worker ResultEnvelopeV1 verdict follows job-v1.schema.json (never AC assumed on 202).',
                runtimeEnumOpenClosedPolicy: 'Closed 7 runtimes in job-v1.schema.json and JUDGE_RUNTIMES; C17 (c) deferred and NOT added.',
                infraErrorsNeverVerdictCe: 'Infrastructure errors/timeouts never map to CE or WA (see job-v1 infraErrorCode / reasonCode and fixtures packages/contracts/fixtures/judging/invalid-infra-as-ce.json — behavior contract owned by Phase 04/16).',
            },
            'x-jackson-wire-rules': {
                defaultPropertyInclusionNonNullForbidden: true,
                rule: 'NEVER set spring.jackson.default-property-inclusion=non_null or global JsonInclude NON_NULL: it strips required-null fields (user:null, bestStars:null, nextCursor:null). Use property-level NON_NULL only on omit-only optional fields (publishedAt, archivedAt).',
                codecLibrary: 'Jackson 3 tools.jackson.core:jackson-databind 3.1.9 + tools.jackson.module:jackson-module-kotlin 3.1.9 (explicit dependency — not pulled by starter-jackson alone); annotations com.fasterxml.jackson.core:jackson-annotations 2.21.',
            },
            'x-compatibility-rules-summary': {
                additiveOnlyV1: true, requiredRenameOrDeleteForbiddenOnV1: true, unknownResponseFieldsTolerated: true,
                requiredCheckedBeforeValueChecks: true, errorEnvelopeRequiredFields: ['code', 'requestId'],
                unknownDisplayEnumFallback: 'value="unknown", <field>Raw=raw, enumDegraded=true',
                securityAndVerdictEnumPolicy: 'fail-closed UNKNOWN_ENUM_VALUE (runtimeId, verdict); non-string enum type always INVALID_FIELD_TYPE',
                int64WireFormat: 'decimal string only; bare JSON number -> INT64_STRING_REQUIRED; malformed ("-0", leading zero, "+", ".", whitespace) -> INVALID_INT64_ENCODING; out of range -> INT64_OUT_OF_RANGE',
                requestUnknownKeysNote: 'Response decoding is additive-tolerant; server request-body DTOs with exactKeys/assertFields (SubmissionRequest, GameRunRequest, BookmarkRequest, AuthLoginRequest, etc.) reject unexpected body keys with HTTP 400 UNEXPECTED_FIELD / INVALID_BODY.',
            },
        },
        externalDocs: { description: 'Human-readable Phase 09 contract lock document', url: './../../../docs/api-contract-lock-v1.md' },
        servers: [{ url: '/', description: 'Current origin; paths keys are full mounted paths (see info.x-path-key-convention). Canonical v1 sub-base is /codenavi/api/v1.' }],
        tags,
        components,
        paths: sortKeysDeep(paths),
        'x-excluded-non-contract-routes': catalog.excludedNonContract,
    };
    return doc;
}

function normalizeCatalogParam(p) {
    if (!p) return p;
    return p.replace(/\{[^}]+\}/g, ':param').replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, ':param');
}

/** Pure prod projection filter: removes x-prod-excluded operations and any paths left empty. */
export function filterProdOpenApiDocument(doc) {
    const out = structuredClone(doc);
    out.paths = {};
    for (const [p, item] of Object.entries(doc.paths || {}).sort(([a], [b]) => a.localeCompare(b))) {
        const kept = {};
        for (const [m, op] of Object.entries(item)) {
            if (op && op['x-prod-excluded'] === true) continue;
            kept[m] = op;
        }
        if (Object.keys(kept).length) out.paths[p] = kept;
    }
    out.info = { ...out.info, 'x-openapi-projection': 'production-client', 'x-prod-filter-rule': 'operations with x-prod-excluded=true removed (2 dev routes)', 'x-servers-and-roots': [{ environment: 'production-client-projection', url: '/', apiBasePath: API_BASE_PATH, includesDevRoutes: false }] };
    return out;
}

/** Pure parity oracle between codenavi-v1 document and route-catalog-v1 entries. */
export function findYamlCatalogParityIssues(doc, catalogDoc) {
    const issues = [];
    const routes = catalogDoc.routes || [];
    const docMethods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'];
    const opKeys = new Set();
    const opIds = new Set();
    for (const p of Object.keys(doc.paths || {})) {
        for (const m of docMethods) {
            const op = doc.paths[p]?.[m];
            if (!op) continue;
            const key = `${m.toUpperCase()} ${p}`;
            if (opKeys.has(key)) issues.push(`DUPLICATE_OPERATION: ${key}`);
            opKeys.add(key);
            if (!op.operationId) issues.push(`MISSING_OPERATION_ID: ${key}`);
            else if (opIds.has(op.operationId)) issues.push(`DUPLICATE_OPERATION_ID: ${op.operationId}`);
            opIds.add(op.operationId);
        }
    }
    const catKeys = new Set(routes.map((r) => `${r.method} ${r.path}`));
    for (const r of routes) {
        const key = `${r.method} ${r.path}`;
        if (!opKeys.has(key)) issues.push(`MISSING_YAML_OPERATION_FOR_CATALOG: ${key}`);
    }
    for (const k of opKeys) {
        if (!catKeys.has(k)) issues.push(`PHANTOM_YAML_OPERATION_NOT_IN_CATALOG: ${k}`);
    }
    if (Object.keys(doc.paths || {}).length !== new Set(routes.map((r) => r.path)).size) {
        issues.push('YAML_PATH_COUNT_MISMATCH');
    }
    return [...new Set(issues)].sort();
}

export function buildOpenApiYaml() {
    return renderDeterministicYaml(buildCodenaviOpenApiDocument());
}

export function buildMetaDocument() {
    const doc = buildCodenaviOpenApiDocument();
    const yaml = renderDeterministicYaml(doc);
    const catalog = readJsonNormalized(CATALOG_PATH);
    const entries = catalog.routes;
    const counts = { keep: 0, adapter: 0, 'retire-with-date': 0 };
    const catCounts = {};
    for (const e of entries) {
        catCounts[e.disposition] = (catCounts[e.disposition] || 0) + 1;
        counts[CATALOG_DISPOSITION_TO_OPENAPI[e.disposition]] += 1;
    }
    return {
        schemaVersion: 1,
        openapiVersion: doc.openapi,
        sourceCommitSha: SAMPLED_SOURCE_SHA,
        generatedBy: 'tests/contracts/build-codenavi-openapi.mjs (deterministic, no timestamps)',
        yamlFile: 'packages/contracts/openapi/codenavi-v1.yaml',
        yamlSha256: sha256Hex(Buffer.from(yaml, 'utf8')),
        pathCount: Object.keys(doc.paths).length,
        operationCount: Object.values(doc.paths).reduce((n, item) => n + Object.keys(item).length, 0),
        schemaCount: Object.keys(doc.components.schemas).length,
        prodProjection: { pathCount: 66, operationCount: 70, excludedDevRouteKeys: entries.filter((e) => e.excludedFromProdSchema).map((e) => e.routeKey).sort() },
        dispositions: { xDispositionCounts: counts, catalogDispositionCounts: sortKeysDeep(catCounts) },
        routeDispositions: entries.map((e) => ({
            routeKey: e.routeKey, method: e.method, path: e.path, canonicalPath: e.canonicalPath, legacyAlias: e.legacyAlias,
            publicStatus: e.publicStatus, targetModule: e.targetModule, catalogDisposition: e.disposition, xDisposition: CATALOG_DISPOSITION_TO_OPENAPI[e.disposition], owner: e.owner,
        })).sort((a, b) => a.routeKey.localeCompare(b.routeKey)),
        decisions: CONTRACT_DECISIONS.map((d) => ({ id: d.id, status: d.status, ownerSignOff: d.ownerSignOff })),
        pkRuling: { rulingId: PK_RULING.rulingId, status: PK_RULING.status, ownerSignOff: PK_RULING.ownerSignOff },
        c17Lock: { decision: C17_LOCK.decision, withoutC17: '416-667', withC17: '420-673' },
    };
}

import { createHash } from 'node:crypto';
function sha256Hex(buf) { return createHash('sha256').update(buf).digest('hex'); }

export function serializeMetaJson() {
    return `${JSON.stringify(sortKeysDeep(buildMetaDocument()), null, 2)}\n`;
}

function main(argv) {
    const check = argv.includes('--check');
    if (check) {
        let ok = true;
        for (const [label, filePath, expected] of [
            ['codenavi-v1.yaml', YAML_PATH, buildOpenApiYaml()],
            ['codenavi-v1.meta.json', META_PATH, serializeMetaJson()],
        ]) {
            if (!existsSync(filePath)) {
                console.error(`MISSING ${label} at ${filePath}`);
                ok = false;
                continue;
            }
            const actual = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
            if (actual !== expected) {
                ok = false;
                let i = 0;
                while (i < actual.length && i < expected.length && actual[i] === expected[i]) i += 1;
                console.error(`DRIFT ${label}: byte mismatch at char ${i} (actual len ${actual.length}, expected len ${expected.length})`);
                console.error(`actual context:   ${JSON.stringify(actual.slice(Math.max(0, i - 60), i + 80))}`);
                console.error(`expected context: ${JSON.stringify(expected.slice(Math.max(0, i - 60), i + 80))}`);
            } else {
                console.log(`OK ${label} byte-identical to deterministic regeneration (LF-normalized).`);
            }
        }
        process.exit(ok ? 0 : 1);
    } else {
        writeFileSync(YAML_PATH, buildOpenApiYaml(), 'utf8');
        writeFileSync(META_PATH, serializeMetaJson(), 'utf8');
        console.log(`Wrote ${YAML_PATH} and ${META_PATH}`);
    }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    main(process.argv.slice(2));
}

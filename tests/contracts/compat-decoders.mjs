/**
 * Independent consumer-side decoders for TC-22 (Phase 22).
 *
 * These simulate two client generations (`web-legacy` and `client-next` / Android)
 * decoding wire JSON. They intentionally do NOT import any server DTO, service,
 * validation or OpenAPI module: server serializers and client decoders must never
 * prove each other correct by sharing the same bug.
 *
 * Both clients implement ONE approved v1 compatibility policy so the 2x4 TC-22
 * matrix has unambiguous, identical outcome/error codes per case:
 * - Optional unknown keys are additive-tolerant (ignored in typed output).
 * - Required keys are checked via hasOwnProperty BEFORE acceptance; missing key
 *   rejects with MISSING_REQUIRED_FIELD and exact `field` (null != absent).
 * - Unknown display/status enum strings fall back to `'unknown'` and preserve the
 *   raw value in `<field>Raw` with `<field>...` degradation flag (`enumDegraded`).
 * - Non-string enum values (wrong JSON type) reject INVALID_FIELD_TYPE.
 * - Security/execution enum (`runtimeId`) is fail-closed: unknown string rejects
 *   UNKNOWN_ENUM_VALUE.
 * - Legacy aliases resolve through the client's alias table to the canonical
 *   template and bind path parameters positionally; an alias resolving to an
 *   unexpected canonical template rejects ALIAS_TARGET_MISMATCH.
 */

export const CLIENT_IDS = Object.freeze(['web-legacy', 'client-next']);

const MODE_VALUES = Object.freeze([
    'stdin_stdout',
    'function',
    'class_sequence',
    'sql_query',
    'system_design',
    'design_pattern',
]);

const RUNTIME_VALUES = Object.freeze([
    'cpp',
    'python',
    'java',
    'javascript',
    'postgresql',
    'mysql',
    'sysdesign_sim',
]);

const MIN_INT64 = -(1n << 63n);
const MAX_INT64 = (1n << 63n) - 1n;
const DECIMAL_INT64_RE = /^-?(?:0|[1-9][0-9]*)$/;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const ERROR_CODE_RE = /^[A-Z0-9_]{1,64}$/;

const RETRYABLE_CODES = new Set(['RATE_LIMITED', 'QUEUE_OVERLOADED', 'STORE_NOT_READY', 'CAPABILITIES_EMPTY']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export class ClientDecodeError extends Error {
    constructor(code, field = null) {
        super(field ? `${code} at ${field}` : code);
        this.name = 'ClientDecodeError';
        this.code = code;
        this.field = field;
    }
}

function isRecord(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// ---------------------------------------------------------------------------
// Client 1: web-legacy — imperative segment matching + explicit field checks
// ---------------------------------------------------------------------------

function splitSegments(path) {
    return path.split('/').filter((seg) => seg.length > 0);
}

function matchSegments(templateSegments, pathSegments) {
    if (templateSegments.length !== pathSegments.length) return null;
    const params = [];
    for (let i = 0; i < templateSegments.length; i += 1) {
        const t = templateSegments[i];
        const actual = pathSegments[i];
        if (t.startsWith('{') && t.endsWith('}')) {
            if (!actual) return null;
            params.push(actual);
        } else if (t !== actual) {
            return null;
        }
    }
    return params;
}

function substituteParams(template, paramValues) {
    const templateSegs = splitSegments(template);
    const segments = [];
    let cursor = 0;
    for (const seg of templateSegs) {
        if (seg.startsWith('{') && seg.endsWith('}')) {
            segments.push(paramValues[cursor]);
            cursor += 1;
        } else {
            segments.push(seg);
        }
    }
    if (cursor !== paramValues.length) throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
    return `/${segments.join('/')}`;
}

function resolveAliasWebLegacy(method, requestPath, aliasTable, expectedCanonicalTemplate) {
    const requestSegs = splitSegments(requestPath);
    for (const entry of aliasTable || []) {
        if (entry.method !== method) continue;
        const params = matchSegments(splitSegments(entry.aliasTemplate), requestSegs);
        if (!params) continue;
        let resolved;
        try {
            resolved = substituteParams(entry.canonicalTemplate, params);
        } catch {
            throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
        }
        if (expectedCanonicalTemplate) {
            const expectedSegments = splitSegments(expectedCanonicalTemplate);
            const resolvedSegments = splitSegments(resolved);
            if (expectedSegments.length !== resolvedSegments.length || !matchSegments(expectedSegments, resolvedSegments)) {
                throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
            }
        }
        return resolved;
    }
    if (expectedCanonicalTemplate) {
        const direct = matchSegments(splitSegments(expectedCanonicalTemplate), requestSegs);
        if (!direct) throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
    }
    return requestPath;
}

function decodeProblemSummaryWebLegacy(body, context = {}) {
    if (!isRecord(body)) throw new ClientDecodeError('INVALID_BODY_SHAPE');
    const method = context.method || 'GET';
    const resolvedCanonicalPath = resolveAliasWebLegacy(
        method,
        context.path || '/codenavi/api/v1/catalog/problems/1',
        context.aliasTable,
        context.expectedCanonicalTemplate,
    );

    if (!Object.prototype.hasOwnProperty.call(body, 'problemId')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'problemId');
    if (typeof body.problemId !== 'number' || !Number.isInteger(body.problemId) || body.problemId < 1 || !Number.isSafeInteger(body.problemId)) {
        throw new ClientDecodeError('INVALID_FIELD_TYPE', 'problemId');
    }
    if (!Object.prototype.hasOwnProperty.call(body, 'title')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'title');
    if (typeof body.title !== 'string' || body.title.length === 0) throw new ClientDecodeError('INVALID_FIELD_TYPE', 'title');
    if (!Object.prototype.hasOwnProperty.call(body, 'mode')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'mode');
    if (typeof body.mode !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'mode');
    if (!Object.prototype.hasOwnProperty.call(body, 'difficulty')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'difficulty');
    if (typeof body.difficulty !== 'string' || body.difficulty.length === 0) throw new ClientDecodeError('INVALID_FIELD_TYPE', 'difficulty');
    if (!Object.prototype.hasOwnProperty.call(body, 'revisionId')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'revisionId');
    if (typeof body.revisionId !== 'string' || body.revisionId.length === 0) throw new ClientDecodeError('INVALID_FIELD_TYPE', 'revisionId');
    if (!Object.prototype.hasOwnProperty.call(body, 'bestStars')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'bestStars');
    if (body.bestStars !== null && (typeof body.bestStars !== 'number' || !Number.isInteger(body.bestStars) || body.bestStars < 0)) {
        throw new ClientDecodeError('INVALID_FIELD_TYPE', 'bestStars');
    }
    if (!Object.prototype.hasOwnProperty.call(body, 'bookmarked')) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', 'bookmarked');
    if (typeof body.bookmarked !== 'boolean') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'bookmarked');

    if (Object.prototype.hasOwnProperty.call(body, 'runtimeId')) {
        if (typeof body.runtimeId !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'runtimeId');
        if (!RUNTIME_VALUES.includes(body.runtimeId)) throw new ClientDecodeError('UNKNOWN_ENUM_VALUE', 'runtimeId');
    }

    const out = {
        problemId: body.problemId,
        title: body.title,
        mode: body.mode,
        difficulty: body.difficulty,
        revisionId: body.revisionId,
        bestStars: body.bestStars,
        bookmarked: body.bookmarked,
    };
    if (!MODE_VALUES.includes(body.mode)) {
        out.mode = 'unknown';
        out.modeRaw = body.mode;
        out.enumDegraded = true;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'reviewNote')) {
        if (typeof body.reviewNote !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'reviewNote');
        out.reviewNote = body.reviewNote;
    }
    return { outcome: 'accept', errorCode: null, resolvedCanonicalPath, data: out };
}

// ---------------------------------------------------------------------------
// Client 2: client-next / Android-style — declarative schema walk + regex templates
// ---------------------------------------------------------------------------

const NEXT_PROBLEM_SCHEMA = Object.freeze([
    { name: 'problemId', kind: 'int' },
    { name: 'title', kind: 'nonEmptyString' },
    { name: 'mode', kind: 'displayEnum', enumValues: MODE_VALUES },
    { name: 'difficulty', kind: 'nonEmptyString' },
    { name: 'revisionId', kind: 'nonEmptyString' },
    { name: 'bestStars', kind: 'nullableNonNegativeInt' },
    { name: 'bookmarked', kind: 'boolean' },
]);

function compileTemplatePattern(template) {
    const names = [...template.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    const literalEscaped = template
        .split(/\{[^}]+\}/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('([^/]+)');
    return { regex: new RegExp(`^${literalEscaped}$`), names };
}

function resolveAliasClientNext(method, requestPath, aliasTable, expectedCanonicalTemplate) {
    for (const entry of aliasTable || []) {
        if (entry.method !== method) continue;
        const compiled = compileTemplatePattern(entry.aliasTemplate);
        const match = compiled.regex.exec(requestPath);
        if (!match) continue;
        const binding = new Map(compiled.names.map((name, i) => [name, match[i + 1]]));
        const targetParams = [...entry.canonicalTemplate.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
        if (binding.size !== targetParams.length) throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
        const resolved = entry.canonicalTemplate.replace(/\{([^}]+)\}/g, (_, name) => {
            // Positional binding also supports legacy {pid} -> canonical {problemId}.
            const positionalIndex = targetParams.indexOf(name);
            if (binding.has(name)) return binding.get(name);
            if (positionalIndex >= 0 && positionalIndex < match.length - 1) return match[positionalIndex + 1];
            throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
        });
        if (expectedCanonicalTemplate && !compileTemplatePattern(expectedCanonicalTemplate).regex.test(resolved)) {
            throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
        }
        return resolved;
    }
    if (expectedCanonicalTemplate && !compileTemplatePattern(expectedCanonicalTemplate).regex.test(requestPath)) {
        throw new ClientDecodeError('ALIAS_TARGET_MISMATCH');
    }
    return requestPath;
}

function decodeProblemSummaryNext(body, context = {}) {
    if (!isRecord(body)) throw new ClientDecodeError('INVALID_BODY_SHAPE');
    const resolvedCanonicalPath = resolveAliasClientNext(
        context.method || 'GET',
        context.path || '/codenavi/api/v1/catalog/problems/1',
        context.aliasTable,
        context.expectedCanonicalTemplate,
    );

    // Pass 1: required key presence across the whole schema before value checks.
    for (const field of NEXT_PROBLEM_SCHEMA) {
        if (!Object.hasOwn(body, field.name)) throw new ClientDecodeError('MISSING_REQUIRED_FIELD', field.name);
    }
    // Pass 2: value decoding against declared field kinds.
    const decoded = {};
    for (const field of NEXT_PROBLEM_SCHEMA) {
        const raw = body[field.name];
        switch (field.kind) {
            case 'int':
                if (!Number.isSafeInteger(raw) || raw < 1) throw new ClientDecodeError('INVALID_FIELD_TYPE', field.name);
                decoded[field.name] = raw;
                break;
            case 'nonEmptyString':
                if (typeof raw !== 'string' || raw.length === 0) throw new ClientDecodeError('INVALID_FIELD_TYPE', field.name);
                decoded[field.name] = raw;
                break;
            case 'displayEnum':
                if (typeof raw !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', field.name);
                if (field.enumValues.includes(raw)) {
                    decoded[field.name] = raw;
                } else {
                    decoded[field.name] = 'unknown';
                    decoded[`${field.name}Raw`] = raw;
                    decoded.enumDegraded = true;
                }
                break;
            case 'nullableNonNegativeInt':
                if (raw !== null && (!Number.isSafeInteger(raw) || raw < 0)) throw new ClientDecodeError('INVALID_FIELD_TYPE', field.name);
                decoded[field.name] = raw;
                break;
            case 'boolean':
                if (typeof raw !== 'boolean') throw new ClientDecodeError('INVALID_FIELD_TYPE', field.name);
                decoded[field.name] = raw;
                break;
            default:
                throw new ClientDecodeError('UNKNOWN_DECODER_FIELD_KIND', field.name);
        }
    }
    if (Object.hasOwn(body, 'runtimeId')) {
        if (typeof body.runtimeId !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'runtimeId');
        if (!RUNTIME_VALUES.includes(body.runtimeId)) throw new ClientDecodeError('UNKNOWN_ENUM_VALUE', 'runtimeId');
    }
    if (Object.hasOwn(body, 'reviewNote')) {
        if (typeof body.reviewNote !== 'string') throw new ClientDecodeError('INVALID_FIELD_TYPE', 'reviewNote');
        decoded.reviewNote = body.reviewNote;
    }
    return { outcome: 'accept', errorCode: null, resolvedCanonicalPath, data: decoded };
}

/** Dispatch to the selected mock client generation's own decoder. */
export function decodeProblemForClient(clientId, body, context = {}) {
    if (clientId === 'web-legacy') return decodeProblemSummaryWebLegacy(body, context);
    if (clientId === 'client-next') return decodeProblemSummaryNext(body, context);
    throw new Error(`Unknown mock client id: ${clientId}`);
}

/** Run a decoder and normalize thrown ClientDecodeError into a result object. */
export function runClientDecode(clientId, body, context = {}) {
    try {
        return decodeProblemForClient(clientId, body, context);
    } catch (error) {
        if (error instanceof ClientDecodeError) {
            const result = { outcome: 'reject', errorCode: error.code };
            if (error.field !== null) result.field = error.field;
            return result;
        }
        // An unexpected TypeError/ReferenceError here means the parser crashed instead of
        // failing closed with a stable client code: surface it loudly as a test failure.
        throw error;
    }
}

// ---------------------------------------------------------------------------
// int64 codecs (HTTP decimal-string rule + judge tagged $int64 rule)
// ---------------------------------------------------------------------------

function decodeInt64WebLegacy(value) {
    if (typeof value !== 'string') throw new ClientDecodeError('INT64_STRING_REQUIRED');
    if (!DECIMAL_INT64_RE.test(value) || value === '-0') throw new ClientDecodeError('INVALID_INT64_ENCODING');
    const n = BigInt(value);
    if (n < MIN_INT64 || n > MAX_INT64) throw new ClientDecodeError('INT64_OUT_OF_RANGE');
    return n;
}

function decodeInt64ClientNext(value) {
    if (typeof value === 'number') throw new ClientDecodeError('INT64_STRING_REQUIRED');
    if (typeof value !== 'string') throw new ClientDecodeError('INT64_STRING_REQUIRED');
    if (value.length === 0 || value.startsWith('+') || value.includes('.') || value.includes('e') || value.startsWith(' ')) {
        throw new ClientDecodeError('INVALID_INT64_ENCODING');
    }
    if (!/^-?(?:0|[1-9]\d*)$/.test(value) || value === '-0') throw new ClientDecodeError('INVALID_INT64_ENCODING');
    const n = BigInt(value);
    if (n < MIN_INT64 || n > MAX_INT64) throw new ClientDecodeError('INT64_OUT_OF_RANGE');
    return n;
}

export function decodeInt64ForClient(clientId, value) {
    if (clientId === 'web-legacy') return decodeInt64WebLegacy(value);
    if (clientId === 'client-next') return decodeInt64ClientNext(value);
    throw new Error(`Unknown mock client id: ${clientId}`);
}

export function runClientInt64Decode(clientId, value) {
    try {
        const n = decodeInt64ForClient(clientId, value);
        return { outcome: 'accept', bigintDecimal: n.toString(10) };
    } catch (error) {
        if (error instanceof ClientDecodeError) return { outcome: 'reject', errorCode: error.code };
        throw error;
    }
}

export function encodeInt64String(bigintValue) {
    if (typeof bigintValue !== 'bigint') throw new TypeError('encodeInt64String requires bigint');
    if (bigintValue < MIN_INT64 || bigintValue > MAX_INT64) throw new RangeError('int64 out of range');
    return bigintValue.toString(10);
}

/** Tagged int64 codec matching packages/judge-algorithm/src/codec.ts ({ $int64 }). */
export function decodeTaggedInt64(value) {
    if (!isRecord(value) || Object.keys(value).length !== 1) throw new ClientDecodeError('INVALID_INT64_ENCODING');
    const raw = value.$int64;
    if (typeof raw !== 'string' || raw.length > 20 || !DECIMAL_INT64_RE.test(raw) || raw === '-0') {
        throw new ClientDecodeError('INVALID_INT64_ENCODING');
    }
    const n = BigInt(raw);
    if (n < MIN_INT64 || n > MAX_INT64) throw new ClientDecodeError('INT64_OUT_OF_RANGE');
    return n;
}

export function encodeTaggedInt64(bigintValue) {
    return { $int64: encodeInt64String(bigintValue) };
}

// ---------------------------------------------------------------------------
// Error envelope + retryable classification (stable client-side table)
// ---------------------------------------------------------------------------

export function decodeErrorEnvelopeForClient(clientId, body, httpStatus, options = {}) {
    if (!isRecord(body) || !isRecord(body.error)) return { ok: false, errorCode: 'INVALID_ERROR_ENVELOPE' };
    const { code, requestId } = body.error;
    if (typeof code !== 'string' || !ERROR_CODE_RE.test(code)) return { ok: false, errorCode: 'INVALID_ERROR_ENVELOPE' };
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) return { ok: false, errorCode: 'INVALID_ERROR_ENVELOPE' };
    const method = (options.method || 'GET').toUpperCase();
    const hasIdempotency = typeof options.idempotencyKey === 'string' && options.idempotencyKey.length >= 8;
    const retryable = RETRYABLE_CODES.has(code) && (SAFE_METHODS.has(method) || hasIdempotency);
    return { ok: true, code, retryable };
}

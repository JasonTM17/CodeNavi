// Pure JS reference validator & wire codec for TC-46 (job-v1).
// NO test() calls; safe to import from node:test suites or standalone scripts.
// Schema truth: packages/contracts/judging/job-v1.schema.json ($defs interpreted
// directly; Draft 2020-12 integer semantics via Number.isInteger, so 2.0 counts
// as an integer while "2" and true do not — identical to Go/Python/Kotlin codecs).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

export const jobSchema = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/contracts/judging/job-v1.schema.json'), 'utf8'),
);

export const NOW_DEFAULT = '2027-01-01T00:00:00.000Z';
export const MAX_SAFE = 9007199254740991;

export const CODES = Object.freeze({
    OK: 'OK',
    ERR_UNSUPPORTED_VERSION: 'ERR_UNSUPPORTED_VERSION',
    ERR_DEADLINE_EXPIRED: 'ERR_DEADLINE_EXPIRED',
    ERR_INVALID_GENERATION: 'ERR_INVALID_GENERATION',
    ERR_MISSING_FIELD: 'ERR_MISSING_FIELD',
    ERR_UNKNOWN_MODE: 'ERR_UNKNOWN_MODE',
    ERR_INVALID_FIELD: 'ERR_INVALID_FIELD',
    ERR_PAYLOAD_TOO_LARGE: 'ERR_PAYLOAD_TOO_LARGE',
    ERR_INFRA_VERDICT_CONFLICT: 'ERR_INFRA_VERDICT_CONFLICT',
});

const MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern']);
const JOB_REQUIRED = Object.freeze(jobSchema.$defs.JobEnvelopeV1.required);
const RESULT_REQUIRED = Object.freeze(jobSchema.$defs.ResultEnvelopeV1.required);
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const RE_INT64_DEC = /^-?(?:0|[1-9][0-9]*)$/u;
const TIMING_PHASES = Object.freeze(['compile', 'run', 'check', 'cleanup']);

// ---------------------------------------------------------------------------
// Minimal fail-closed Draft 2020-12 subset interpreter for job-v1.schema.json
// (same keyword subset as tests/contracts/job-v1-contract.test.mjs, re-implemented
// here so this reference never imports a .test.mjs file).
// ---------------------------------------------------------------------------

const SUPPORTED = new Set([
    '$ref', 'type', 'required', 'properties', 'additionalProperties', 'enum',
    'const', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
    'minLength', 'maxLength', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else',
]);
const ANNOTATIONS = new Set([
    '$schema', '$id', '$defs', 'title', 'description', '$comment', 'default', 'examples',
]);

function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function matchesType(t, v) {
    switch (t) {
        case 'object': return isPlainObject(v);
        case 'array': return Array.isArray(v);
        case 'string': return typeof v === 'string';
        case 'number': return typeof v === 'number' && Number.isFinite(v);
        case 'integer': return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v);
        case 'boolean': return typeof v === 'boolean';
        case 'null': return v === null;
        default: throw new Error(`UNSUPPORTED_SCHEMA_TYPE: ${String(t)}`);
    }
}

function deepEqualJson(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') return a === b; // 1 == 1.0, -0 == 0 per JSON Schema
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => deepEqualJson(x, b[i]));
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.hasOwn(b, k) && deepEqualJson(a[k], b[k]));
}

function resolveLocalRef(ref, rootSchema) {
    if (typeof ref !== 'string' || !ref.startsWith('#/')) throw new Error(`UNRESOLVED_SCHEMA_REF: ${ref}`);
    let target = rootSchema;
    for (const token of ref.slice(2).split('/')) {
        const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
        if (target === null || typeof target !== 'object' || !Object.hasOwn(target, key)) {
            throw new Error(`UNRESOLVED_SCHEMA_REF: ${ref}`);
        }
        target = target[key];
    }
    return target;
}

function validateNode(schema, instance, rootSchema, depth) {
    if (depth > 128) throw new Error('SCHEMA_DEPTH_LIMIT');
    if (schema === true) return true;
    if (schema === false) return false;
    if (!isPlainObject(schema)) throw new Error('INVALID_SCHEMA_NODE');
    for (const k of Object.keys(schema)) {
        if (!SUPPORTED.has(k) && !ANNOTATIONS.has(k)) throw new Error(`UNSUPPORTED_SCHEMA_KEYWORD: ${k}`);
    }

    if (schema.$ref !== undefined && !validateNode(resolveLocalRef(schema.$ref, rootSchema), instance, rootSchema, depth + 1)) {
        return false;
    }
    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some((t) => matchesType(t, instance))) return false;
    }
    if (schema.required !== undefined && isPlainObject(instance)) {
        for (const k of schema.required) if (!Object.hasOwn(instance, k)) return false;
    }
    if (schema.properties !== undefined && isPlainObject(instance)) {
        for (const [k, sub] of Object.entries(schema.properties)) {
            if (Object.hasOwn(instance, k) && !validateNode(sub, instance[k], rootSchema, depth + 1)) return false;
        }
    }
    if (schema.additionalProperties !== undefined && isPlainObject(instance)) {
        const declared = new Set(Object.keys(schema.properties || {}));
        for (const k of Object.keys(instance)) {
            if (declared.has(k)) continue;
            if (schema.additionalProperties === false) return false;
            if (isPlainObject(schema.additionalProperties) && !validateNode(schema.additionalProperties, instance[k], rootSchema, depth + 1)) return false;
        }
    }
    if (schema.enum !== undefined && !schema.enum.some((allowed) => deepEqualJson(allowed, instance))) return false;
    if (schema.const !== undefined && !deepEqualJson(schema.const, instance)) return false;
    if (schema.pattern !== undefined && typeof instance === 'string' && !new RegExp(schema.pattern, 'u').test(instance)) return false;
    if (schema.minimum !== undefined && typeof instance === 'number' && instance < schema.minimum) return false;
    if (schema.maximum !== undefined && typeof instance === 'number' && instance > schema.maximum) return false;
    if (schema.exclusiveMinimum !== undefined && typeof instance === 'number' && instance <= schema.exclusiveMinimum) return false;
    if (schema.exclusiveMaximum !== undefined && typeof instance === 'number' && instance >= schema.exclusiveMaximum) return false;
    if (schema.minLength !== undefined && typeof instance === 'string' && [...instance].length < schema.minLength) return false;
    if (schema.maxLength !== undefined && typeof instance === 'string' && [...instance].length > schema.maxLength) return false;

    if (schema.allOf !== undefined && !schema.allOf.every((s) => validateNode(s, instance, rootSchema, depth + 1))) return false;
    if (schema.anyOf !== undefined && !schema.anyOf.some((s) => validateNode(s, instance, rootSchema, depth + 1))) return false;
    if (schema.oneOf !== undefined && schema.oneOf.filter((s) => validateNode(s, instance, rootSchema, depth + 1)).length !== 1) return false;
    if (schema.not !== undefined && validateNode(schema.not, instance, rootSchema, depth + 1)) return false;
    if (schema.if !== undefined) {
        const ok = validateNode(schema.if, instance, rootSchema, depth + 1);
        if (ok && schema.then !== undefined && !validateNode(schema.then, instance, rootSchema, depth + 1)) return false;
        if (!ok && schema.else !== undefined && !validateNode(schema.else, instance, rootSchema, depth + 1)) return false;
    }
    return true;
}

export function validateDraft202012(schema, data, rootSchema = jobSchema) {
    return validateNode(schema, data, rootSchema, 0);
}

export function validateJobEnvelope(value) {
    return validateDraft202012({ $ref: '#/$defs/JobEnvelopeV1' }, value, jobSchema);
}

export function validateResultEnvelope(value) {
    return validateDraft202012({ $ref: '#/$defs/ResultEnvelopeV1' }, value, jobSchema);
}

// Behavioral cross-field rule (mirrors checkPhaseTimingConsistency in the repo test).
export function checkPhaseTimingConsistency(timings) {
    if (!isPlainObject(timings)) return false;
    for (const p of TIMING_PHASES) {
        if (Object.hasOwn(timings, p) && timings[p] > timings.total) return false;
    }
    return true;
}

function isIntIn(v, lo, hi) {
    return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= lo && v <= hi;
}

// Strict calendar check matching Go time.Parse / Python strptime / Kotlin Instant.parse.
function parseStrictDeadlineMs(s) {
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return null;
    if (new Date(ms).toISOString() !== s) return null;
    return ms;
}

/**
 * Evaluate one case { caseId, raw (string|object), kind? ("job"|"result") }
 * returning { caseId, accepted, code } in the shared canonical code table.
 */
export function evaluateCase(item, options = {}) {
    const now = options.now ?? NOW_DEFAULT;
    const nowMs = typeof now === 'number' ? now : Date.parse(now);
    const maxBytes = options.maxBytes ?? 1048576;
    const rawText = typeof item.raw === 'string' ? item.raw : JSON.stringify(item.raw);
    const byteLen = Buffer.byteLength(rawText, 'utf8');
    if (maxBytes > 0 && byteLen > maxBytes) {
        return { caseId: item.caseId, accepted: false, code: CODES.ERR_PAYLOAD_TOO_LARGE };
    }
    let obj;
    try {
        obj = JSON.parse(rawText);
    } catch {
        return { caseId: item.caseId, accepted: false, code: CODES.ERR_INVALID_FIELD };
    }
    if (!isPlainObject(obj)) {
        return { caseId: item.caseId, accepted: false, code: CODES.ERR_INVALID_FIELD };
    }

    let code;
    if (item.kind === 'result') {
        if (validateResultEnvelope(obj)) {
            code = checkPhaseTimingConsistency(obj.phaseTimingsMs) ? CODES.OK : CODES.ERR_INVALID_FIELD;
        } else if (RESULT_REQUIRED.some((k) => !Object.hasOwn(obj, k))) {
            code = CODES.ERR_MISSING_FIELD;
        } else if (obj.schemaVersion !== 'job-v1') {
            code = CODES.ERR_UNSUPPORTED_VERSION;
        } else if (!isIntIn(obj.generation, 1, MAX_SAFE)) {
            code = CODES.ERR_INVALID_GENERATION;
        } else if (Object.hasOwn(obj, 'infraErrorCode') && obj.infraErrorCode !== null && obj.verdict !== 'SE') {
            code = CODES.ERR_INFRA_VERDICT_CONFLICT;
        } else {
            code = CODES.ERR_INVALID_FIELD;
        }
    } else {
        if (validateJobEnvelope(obj)) {
            code = CODES.OK;
            if (Object.hasOwn(obj, 'deadlineAt')) {
                const dlMs = parseStrictDeadlineMs(obj.deadlineAt);
                if (dlMs === null) code = CODES.ERR_INVALID_FIELD;
                else if (nowMs >= dlMs) code = CODES.ERR_DEADLINE_EXPIRED;
            }
        } else if (JOB_REQUIRED.some((k) => !Object.hasOwn(obj, k))) {
            code = CODES.ERR_MISSING_FIELD;
        } else if (obj.schemaVersion !== 'job-v1') {
            code = CODES.ERR_UNSUPPORTED_VERSION;
        } else if (!isIntIn(obj.generation, 1, MAX_SAFE)) {
            code = CODES.ERR_INVALID_GENERATION;
        } else if (typeof obj.mode !== 'string' || !MODES.has(obj.mode)) {
            code = CODES.ERR_UNKNOWN_MODE;
        } else {
            code = CODES.ERR_INVALID_FIELD;
        }
    }
    return { caseId: item.caseId, accepted: code === CODES.OK, code };
}

export function evaluateCases(cases, options = {}) {
    return cases.map((c) => evaluateCase(c, options));
}

// ---------------------------------------------------------------------------
// Wire-payload canonical serializer & --self-test parity (matches Go/Python/Kotlin).
// JS JSON.stringify turns -0 into "0"; canonical wire encoding emits "-0.0" just
// like packages/contracts/index.cjs canonicalJson (`Object.is(item, -0) ? '-0.0' : ...`).
// ---------------------------------------------------------------------------

export function canonicalWireSerialize(value) {
    if (value === null) return 'null';
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('non-finite number on wire');
        if (Object.is(value, -0)) return '-0.0';
        return JSON.stringify(value);
    }
    if (typeof value === 'bigint') return JSON.stringify(value.toString());
    if (Array.isArray(value)) return `[${value.map(canonicalWireSerialize).join(',')}]`;
    if (isPlainObject(value)) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalWireSerialize(value[k])}`).join(',')}}`;
    }
    throw new Error(`unsupported wire type: ${typeof value}`);
}

function parseInt64Tagged(text) {
    const obj = JSON.parse(text);
    if (!isPlainObject(obj) || Object.keys(obj).length !== 1 || !Object.hasOwn(obj, '$int64')) {
        throw new Error('invalid $int64 object');
    }
    const s = obj.$int64;
    if (typeof s !== 'string' || !RE_INT64_DEC.test(s)) throw new Error('invalid decimal int64 string');
    const n = BigInt(s);
    if (n < INT64_MIN || n > INT64_MAX) throw new Error('int64 overflow');
    return n;
}

function formatInt64Tagged(bigintVal) {
    return `{"$int64":"${bigintVal.toString()}"}`;
}

export function runWireSelfTest() {
    const maxStr = '9223372036854775807';
    const minStr = '-9223372036854775808';
    const maxVal = parseInt64Tagged(formatInt64Tagged(BigInt(maxStr)));
    const minVal = parseInt64Tagged(formatInt64Tagged(BigInt(minStr)));
    const maxRT = maxVal.toString();
    const minRT = minVal.toString();
    const rejected = (txt) => { try { parseInt64Tagged(txt); return false; } catch { return true; } };

    const int64Part = {
        max: maxStr,
        min: minStr,
        maxRoundTrip: maxRT,
        minRoundTrip: minRT,
        maxMatches: maxRT === maxStr,
        minMatches: minRT === minStr,
        overflowRejected: rejected('{"$int64":"9223372036854775808"}'),
        underflowRejected: rejected('{"$int64":"-9223372036854775809"}'),
        leadingZeroRejected: rejected('{"$int64":"01"}'),
        nonStringRejected: rejected('{"$int64":1}'),
    };

    const nzObj = JSON.parse('{"v": -0.0}');
    const nzVal = nzObj.v;
    const nzSer = canonicalWireSerialize(nzObj);
    const nzRtVal = JSON.parse(nzSer).v;
    const posVal = JSON.parse('{"v": 0.0}').v;
    const isNegZero = (x) => x === 0 && Object.is(x, -0);
    const negPart = {
        decodedIsNegativeZero: isNegZero(nzVal),
        roundTripIsNegativeZero: isNegZero(nzRtVal),
        positiveZeroIsNotNegative: !isNegZero(posVal),
        distinctFromPositiveZero: (1 / nzVal !== 1 / posVal),
        isNegativeZero: isNegZero(nzVal) && isNegZero(nzRtVal),
        reserializedHasMinusSign: nzSer.includes('-0.0'),
        reserialized: nzSer,
    };

    const sample = 'CodeNavi \u{1F600}\u{1F680}';
    const uSer = canonicalWireSerialize({ text: sample });
    const uRT = JSON.parse(uSer).text;
    let astralCP = 0;
    for (const ch of uRT) {
        const cp = ch.codePointAt(0);
        if (cp > 0xFFFF) { astralCP = cp; break; }
    }
    const uniPart = {
        input: sample,
        roundTrip: uRT,
        roundTripEquals: uRT === sample,
        codePointCount: [...uRT].length,
        utf16Length: uRT.length,
        astralFirstCodePoint: astralCP,
        utf8ByteLength: Buffer.byteLength(uRT, 'utf8'),
    };

    const limit = 32;
    const large = `{"probe":"${'x'.repeat(64)}"}`;
    const small = '{"probe":1}';
    const largeCode = Buffer.byteLength(large, 'utf8') > limit ? CODES.ERR_PAYLOAD_TOO_LARGE : CODES.OK;
    const mbPart = {
        limitBytes: limit,
        payloadBytes: Buffer.byteLength(large, 'utf8'),
        smallAccepted: Buffer.byteLength(small, 'utf8') <= limit,
        largeRejectedCode: largeCode,
        rejected: largeCode === CODES.ERR_PAYLOAD_TOO_LARGE,
    };

    return { int64: int64Part, negativeZero: negPart, unicode: uniPart, maxBytes: mbPart };
}

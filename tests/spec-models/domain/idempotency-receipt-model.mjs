/**
 * Pure client-side rules for idempotent submission receipts.
 *
 * Zero imports and zero DOM globals: the same functions run in the browser,
 * in Node tests, and inside the offline clean-HEAD audit. Production persists
 * SHA-256 fingerprints on the server; callers that need that exact digest can
 * pass a synchronous digest function to `fingerprintPayload`.
 */

export const RECEIPT_STATES = Object.freeze({
    NEW: 'new',
    REPLAY_SAME: 'replay_same',
    CONFLICT_CHANGED_PAYLOAD: 'conflict_changed_payload',
});

const MAX_DEPTH = 64;
const MAX_NODES = 100000;

function invalidJson(reason) {
    const error = new TypeError(reason);
    error.code = 'INVALID_IDEMPOTENCY_PAYLOAD';
    return error;
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/**
 * Deterministic canonical JSON: object keys sorted by UTF-16 code unit order
 * (matching the repository canonicalJson contract), arrays preserved, `-0`
 * preserved as `-0.0`, undefined/cycles/non-finite numbers rejected.
 */
export function canonicalJson(value) {
    const seen = new Set();
    let nodes = 0;

    function visit(item, depth) {
        nodes += 1;
        if (nodes > MAX_NODES) throw invalidJson('payload node limit exceeded');
        if (depth > MAX_DEPTH) throw invalidJson('payload depth limit exceeded');
        if (item === null || typeof item === 'string' || typeof item === 'boolean') {
            return JSON.stringify(item);
        }
        if (typeof item === 'number') {
            if (!Number.isFinite(item)) throw invalidJson('non-finite number');
            return Object.is(item, -0) ? '-0.0' : JSON.stringify(item);
        }
        if (typeof item !== 'object' || item === undefined) {
            throw invalidJson('unsupported JSON value');
        }
        if (seen.has(item)) throw invalidJson('cyclic payload');
        seen.add(item);
        try {
            if (Array.isArray(item)) {
                return `[${item.map((child) => visit(child, depth + 1)).join(',')}]`;
            }
            if (!isPlainObject(item)) throw invalidJson('payload objects must be plain');
            const keys = Object.keys(item).sort();
            return `{${keys.map((key) => `${JSON.stringify(key)}:${visit(item[key], depth + 1)}`).join(',')}}`;
        } finally {
            seen.delete(item);
        }
    }

    return visit(value, 0);
}

/** Immutable-by-convention normalized copy derived from the canonical text. */
export function normalizePayload(value) {
    return Object.freeze(JSON.parse(canonicalJson(value)));
}

/** Same normalization starting from raw request JSON text. */
export function normalizeSerializedPayload(serializedPayload) {
    if (typeof serializedPayload !== 'string') {
        throw new TypeError('serializedPayload must be a string');
    }
    let parsed;
    try {
        parsed = JSON.parse(serializedPayload);
    } catch {
        throw invalidJson('serialized payload is not valid JSON');
    }
    return canonicalJson(parsed);
}

function utf8Bytes(text) {
    const bytes = [];
    for (let index = 0; index < text.length; index += 1) {
        let code = text.codePointAt(index);
        if (code > 0xffff) index += 1;
        if (code <= 0x7f) {
            bytes.push(code);
        } else if (code <= 0x7ff) {
            bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code <= 0xffff) {
            bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        } else {
            bytes.push(
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 0x3f),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f),
            );
        }
    }
    return bytes;
}

/** Pure non-cryptographic fallback fingerprint (FNV-1a 64-bit, 16 hex chars). */
export function fnv1a64Hex(text) {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (const byte of utf8Bytes(String(text))) {
        hash ^= BigInt(byte);
        hash = (hash * prime) & mask;
    }
    return hash.toString(16).padStart(16, '0');
}

/**
 * Fingerprint canonical payload text. Pass a synchronous digest callback such
 * as SHA-256 hex to match server fingerprints; default is the pure FNV fallback.
 */
export function fingerprintPayload(value, digestFn = fnv1a64Hex) {
    if (typeof digestFn !== 'function') throw new TypeError('digestFn must be a function');
    const canonical = canonicalJson(value);
    const digest = digestFn(canonical);
    if (typeof digest !== 'string' || digest.length === 0) {
        throw new TypeError('digestFn must return a non-empty string');
    }
    return digest;
}

/** Fingerprint raw request JSON text after parsing and canonical normalization. */
export function fingerprintSerializedPayload(serializedPayload, digestFn = fnv1a64Hex) {
    const canonical = normalizeSerializedPayload(serializedPayload);
    const digest = digestFn(canonical);
    if (typeof digest !== 'string' || digest.length === 0) {
        throw new TypeError('digestFn must return a non-empty string');
    }
    return digest;
}

function existingFingerprintOf(existingOperation) {
    if (existingOperation === null || existingOperation === undefined) return null;
    if (typeof existingOperation === 'string') {
        if (!existingOperation) throw new TypeError('existing fingerprint must be non-empty');
        return existingOperation;
    }
    if (typeof existingOperation === 'object' && typeof existingOperation.fingerprint === 'string' && existingOperation.fingerprint) {
        return existingOperation.fingerprint;
    }
    throw new TypeError('existingOperation must be null, a fingerprint string, or { fingerprint }');
}

/**
 * Receipt state machine:
 *   no prior operation                         -> new
 *   prior fingerprint equals incoming           -> replay_same
 *   prior fingerprint differs from incoming     -> conflict_changed_payload
 */
export function classifyReceipt(existingOperation, incomingFingerprint) {
    if (typeof incomingFingerprint !== 'string' || !incomingFingerprint) {
        throw new TypeError('incomingFingerprint must be a non-empty string');
    }
    const existingFingerprint = existingFingerprintOf(existingOperation);
    if (existingFingerprint === null) return RECEIPT_STATES.NEW;
    return existingFingerprint === incomingFingerprint
        ? RECEIPT_STATES.REPLAY_SAME
        : RECEIPT_STATES.CONFLICT_CHANGED_PAYLOAD;
}

function attemptResult(canonicalPayload, fingerprint, state) {
    return Object.freeze({
        canonicalPayload,
        normalizedPayload: Object.freeze(JSON.parse(canonicalPayload)),
        fingerprint,
        state,
        shouldCreateRecord: state === RECEIPT_STATES.NEW,
        shouldReplayReceipt: state === RECEIPT_STATES.REPLAY_SAME,
        shouldRejectConflict: state === RECEIPT_STATES.CONFLICT_CHANGED_PAYLOAD,
    });
}

/** Normalize first, then compare with any previously persisted fingerprint. */
export function evaluateIdempotencyAttempt({ existingOperation = null, incomingPayload, digestFn = fnv1a64Hex } = {}) {
    if (incomingPayload === undefined) throw new TypeError('incomingPayload is required');
    const canonicalPayload = canonicalJson(incomingPayload);
    if (typeof digestFn !== 'function') throw new TypeError('digestFn must be a function');
    const fingerprint = digestFn(canonicalPayload);
    if (typeof fingerprint !== 'string' || !fingerprint) throw new TypeError('digestFn must return a non-empty string');
    const state = classifyReceipt(existingOperation, fingerprint);
    return attemptResult(canonicalPayload, fingerprint, state);
}

/** Normalize raw JSON request text first, then compare with any prior fingerprint. */
export function evaluateSerializedAttempt({ existingOperation = null, serializedPayload, digestFn = fnv1a64Hex } = {}) {
    const canonicalPayload = normalizeSerializedPayload(serializedPayload);
    if (typeof digestFn !== 'function') throw new TypeError('digestFn must be a function');
    const fingerprint = digestFn(canonicalPayload);
    if (typeof fingerprint !== 'string' || !fingerprint) throw new TypeError('digestFn must return a non-empty string');
    const state = classifyReceipt(existingOperation, fingerprint);
    return attemptResult(canonicalPayload, fingerprint, state);
}

function requireNonNegativeInteger(value, name) {
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new TypeError(`${name} must be a non-negative safe integer`);
    }
    return value;
}

/**
 * Conservation check for one admission window: only a genuinely new admission
 * may increase records, jobs, operations or quota usage by the same count.
 * Replays and conflicts must contribute zero deltas.
 */
export function checkQuotaConservation({
    recordsBefore,
    recordsAfter,
    jobsBefore,
    jobsAfter,
    operationsBefore,
    operationsAfter,
    quotaUsedBefore,
    quotaUsedAfter,
    expectedNewAdmissions,
} = {}) {
    const pairs = {
        records: [requireNonNegativeInteger(recordsBefore, 'recordsBefore'), requireNonNegativeInteger(recordsAfter, 'recordsAfter')],
        jobs: [requireNonNegativeInteger(jobsBefore, 'jobsBefore'), requireNonNegativeInteger(jobsAfter, 'jobsAfter')],
        operations: [
            requireNonNegativeInteger(operationsBefore, 'operationsBefore'),
            requireNonNegativeInteger(operationsAfter, 'operationsAfter'),
        ],
        quotaUsed: [
            requireNonNegativeInteger(quotaUsedBefore, 'quotaUsedBefore'),
            requireNonNegativeInteger(quotaUsedAfter, 'quotaUsedAfter'),
        ],
    };
    const expected = requireNonNegativeInteger(expectedNewAdmissions, 'expectedNewAdmissions');
    const deltas = {};
    const violations = [];
    for (const [name, [before, after]] of Object.entries(pairs)) {
        const delta = after - before;
        deltas[name] = delta;
        if (delta !== expected) {
            violations.push(`${name} delta ${delta} != expectedNewAdmissions ${expected}`);
        }
    }
    return Object.freeze({
        ok: violations.length === 0,
        expectedNewAdmissions: expected,
        deltas: Object.freeze(deltas),
        violations: Object.freeze(violations),
    });
}

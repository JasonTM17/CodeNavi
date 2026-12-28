'use strict';

const { createHash } = require('node:crypto');
const schema = require('./schema/protocol-v1.schema.json');
const CONTRACT_VERSION = schema.properties.contractVersion.const;
const EXECUTION_MODES = Object.freeze(schema.$defs.mode.enum);
const ALGORITHM_MODES = Object.freeze(['stdin_stdout', 'function', 'class_sequence']);
const RUNTIMES = Object.freeze(schema.$defs.runtime.enum);
const VERDICTS = Object.freeze(schema.$defs.verdict.enum);
const PURPOSES = Object.freeze(schema.$defs.purpose.enum);

class ContractError extends Error {
    constructor(code, field) {
        super(`Invalid ${field}`);
        this.name = 'ContractError';
        this.code = code;
        this.field = field;
    }
}

function object(value, field) {
    if (!value || Array.isArray(value) || typeof value !== 'object'
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new ContractError('INVALID_OBJECT', field);
    }
    return value;
}

function exactKeys(value, allowed, field) {
    object(value, field);
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) throw new ContractError('UNEXPECTED_FIELD', `${field}.${key}`);
    }
}

function string(value, field, maxBytes, pattern, minLength = 1) {
    if (typeof value !== 'string' || value.length < minLength
        || Buffer.byteLength(value, 'utf8') > maxBytes || (pattern && !pattern.test(value))) {
        throw new ContractError('INVALID_STRING', field);
    }
    return value;
}

function integer(value, field, minimum = 0) {
    if (!Number.isSafeInteger(value) || value < minimum) throw new ContractError('INVALID_INTEGER', field);
    return value;
}

function finiteNumber(value, field, min = -1e12, max = 1e12) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new ContractError('INVALID_NUMBER', field);
    }
    return value;
}

function boolean(value, field) {
    if (typeof value !== 'boolean') throw new ContractError('INVALID_BOOLEAN', field);
    return value;
}

// The single source of truth for which runtime may be scored in which mode.
// Every consumer (manifest validation, executor registration, attestation) reads
// this table instead of restating the pairs, so a runtime that a future contract
// version declares for stdin/stdout only can never register for function or
// class_sequence by accident.
const MODE_RUNTIMES = freezeModeRuntimeTable({
    stdin_stdout: ['cpp', 'python', 'java', 'javascript'],
    function: ['cpp', 'python', 'java', 'javascript'],
    class_sequence: ['cpp', 'python', 'java', 'javascript'],
    sql_query: ['postgresql', 'mysql'],
    system_design: ['sysdesign_sim'],
    design_pattern: ['cpp', 'python', 'java', 'javascript'],
});

function modeRuntimeIds(mode, table, field) {
    if (typeof mode !== 'string' || !EXECUTION_MODES.includes(mode)) throw new ContractError('UNKNOWN_MODE', 'mode');
    object(table, 'modeRuntimes');
    if (!Object.hasOwn(table, mode)) throw new ContractError('UNKNOWN_MODE', `${field}.mode`);
    const runtimes = table[mode];
    if (!Array.isArray(runtimes) || !runtimes.length || new Set(runtimes).size !== runtimes.length
        || runtimes.some((id) => typeof id !== 'string' || !id || id.length > 64)) {
        throw new ContractError('INVALID_MODE_RUNTIMES', `${field}.${mode}`);
    }
    return runtimes;
}

/**
 * Freeze a declared mode -> runtimes table. Canonical ids must already exist in
 * RUNTIMES so the table can never silently widen the published protocol; a
 * candidate table (contract-version negotiation) may name unreleased ids.
 */
function freezeModeRuntimeTable(entries, canonical = true) {
    const table = {};
    for (const mode of Object.keys(entries)) {
        const runtimes = modeRuntimeIds(mode, entries, 'modeRuntimes');
        if (canonical && runtimes.some((id) => !RUNTIMES.includes(id))) {
            throw new ContractError('UNKNOWN_RUNTIME', `modeRuntimes.${mode}`);
        }
        table[mode] = Object.freeze([...runtimes]);
    }
    if (canonical && EXECUTION_MODES.some((mode) => !Object.hasOwn(table, mode))) {
        throw new ContractError('INVALID_MODE_RUNTIMES', 'modeRuntimes');
    }
    return Object.freeze(table);
}

function runtimesForMode(mode, table = MODE_RUNTIMES) {
    const runtimes = modeRuntimeIds(mode, table, 'modeRuntimes');
    return table === MODE_RUNTIMES ? MODE_RUNTIMES[mode] : Object.freeze([...runtimes]);
}

function assertModeRuntimePair(mode, runtimeId, table = MODE_RUNTIMES) {
    if (!runtimesForMode(mode, table).includes(runtimeId)) {
        throw new ContractError('RUNTIME_MODE_MISMATCH', 'runtimeId');
    }
}

function algorithmModeRuntimePairs(table = MODE_RUNTIMES) {
    const pairs = [];
    for (const mode of ALGORITHM_MODES) {
        for (const runtime of runtimesForMode(mode, table)) pairs.push(Object.freeze({ mode, runtime }));
    }
    return Object.freeze(pairs);
}

function validateIdentity(value) {
    const fields = ['recordId', 'domainId', 'attemptId', 'generation', 'leaseToken', 'sequence'];
    exactKeys(value, fields, 'identity');
    string(value.recordId, 'recordId', 24, /^[a-f0-9]{24}$/);
    string(value.domainId, 'domainId', 160, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
    string(value.attemptId, 'attemptId', 128, /^[a-zA-Z0-9_-]+$/, 16);
    integer(value.generation, 'generation', 1);
    string(value.leaseToken, 'leaseToken', 256, /^[a-zA-Z0-9_-]+$/, 32);
    integer(value.sequence, 'sequence');
    return Object.freeze({ ...value });
}

function canonicalJson(value) {
    const seen = new Set();
    let nodes = 0;
    function visit(item, depth) {
        if (++nodes > 100000 || depth > 64) throw new ContractError('DATA_LIMIT', 'json');
        if (item === null || typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
        if (typeof item === 'number' && Number.isFinite(item)) return Object.is(item, -0) ? '-0.0' : JSON.stringify(item);
        if (typeof item !== 'object' || item === undefined) throw new ContractError('INVALID_JSON', 'json');
        if (seen.has(item)) throw new ContractError('CYCLIC_JSON', 'json');
        seen.add(item);
        let result;
        if (Array.isArray(item)) {
            result = `[${Array.from(item, (x) => visit(x, depth + 1)).join(',')}]`;
        } else {
            object(item, 'json');
            result = `{${Object.keys(item).sort().map((key) => `${JSON.stringify(key)}:${visit(item[key], depth + 1)}`).join(',')}}`;
        }
        seen.delete(item);
        return result;
    }
    return visit(value, 0);
}

function sha256(value) {
    return createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value)).digest('hex');
}

function parseSubmissionRequest(value) {
    exactKeys(value, ['problemId', 'revisionId', 'runtimeId', 'source', 'idempotencyKey', 'input'], 'submission');
    integer(value.problemId, 'problemId', 1);
    string(value.revisionId, 'revisionId', 128, /^[a-zA-Z0-9_-]+$/);
    if (!RUNTIMES.includes(value.runtimeId)) throw new ContractError('UNKNOWN_RUNTIME', 'runtimeId');
    string(value.source, 'source', 262144);
    string(value.idempotencyKey, 'idempotencyKey', 128, /^[a-zA-Z0-9_-]+$/, 8);
    const result = {
        problemId: value.problemId, revisionId: value.revisionId,
        runtimeId: value.runtimeId, source: value.source, idempotencyKey: value.idempotencyKey,
    };
    if (Object.hasOwn(value, 'input')) {
        const input = canonicalJson(value.input);
        if (Buffer.byteLength(input) > 65536) throw new ContractError('INPUT_TOO_LARGE', 'input');
        result.input = JSON.parse(input);
    }
    return Object.freeze(result);
}

function safePublicResult(value, purpose = 'submit') {
    object(value, 'result');
    if (!PURPOSES.includes(purpose)) throw new ContractError('UNKNOWN_PURPOSE', 'purpose');
    if (!VERDICTS.includes(value.verdict)) throw new ContractError('UNKNOWN_VERDICT', 'verdict');
    const result = { verdict: value.verdict };
    if (typeof value.reasonCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value.reasonCode)) result.reasonCode = value.reasonCode;
    for (const field of ['timeMs', 'memoryKiB', 'passed', 'total']) {
        if (Number.isFinite(value[field]) && value[field] >= 0) result[field] = value[field];
    }
    // Diagnostic payloads never enter the generic projection, even for Run.
    // A separate public-sample projector must verify visibility before adding previews.
    return Object.freeze(result);
}

const { createPreviewSanitizers } = require('./src/preview-filter.cjs');

const { sanitizeSystemDesignPreview, sanitizeDesignPatternPreview } = createPreviewSanitizers({
    ContractError,
    object,
    exactKeys,
    string,
    integer,
    finiteNumber,
    boolean,
    PURPOSE_LIST: PURPOSES,
    canonicalJson,
});

module.exports = {
    CONTRACT_VERSION, EXECUTION_MODES, ALGORITHM_MODES, RUNTIMES, VERDICTS, PURPOSES,
    MODE_RUNTIMES, runtimesForMode, assertModeRuntimePair, algorithmModeRuntimePairs,
    ContractError, validateIdentity, parseSubmissionRequest, canonicalJson, sha256, safePublicResult,
    sanitizeSystemDesignPreview, sanitizeDesignPatternPreview,
};

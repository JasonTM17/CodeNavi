import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Real live Node contract parser/validator (read-only, never modified).
// Exports verified at packages/contracts/index.cjs:446-450:
//   validateIdentity (line 126), assertModeRuntimePair (line 112), VERDICTS, EXECUTION_MODES, RUNTIMES, PURPOSES.
const contracts = require('../../packages/contracts/index.cjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const schemaPath = path.join(repoRoot, 'packages/contracts/judging/job-v1.schema.json');
const fixturesDir = path.join(repoRoot, 'packages/contracts/fixtures/judging');

const jobSchema = JSON.parse(readFileSync(schemaPath, 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(fixturesDir, 'manifest.json'), 'utf8'));

const IDENTITY_KEYS = Object.freeze([
    'recordId', 'domainId', 'attemptId', 'generation', 'leaseToken', 'sequence',
]);

const PILLAR_BY_MODE = Object.freeze({
    stdin_stdout: 'algorithm',
    function: 'algorithm',
    class_sequence: 'algorithm',
    sql_query: 'sql',
    system_design: 'system_design',
    design_pattern: 'design_pattern',
});

// ---------------------------------------------------------------------------
// Self-contained, fail-closed JSON Schema Draft 2020-12 subset validator.
// Ajv v8 is NOT installed in this repository and npm install is forbidden.
// Supports ONLY the keywords below; any other keyword (or external/unresolved
// $ref) throws UNSUPPORTED_SCHEMA_KEYWORD / UNRESOLVED_SCHEMA_REF so a typo in a
// schema can never silently turn a rejection into a pass.
// ---------------------------------------------------------------------------

export const SUPPORTED_KEYWORDS = Object.freeze([
    '$ref',
    'type',
    'required',
    'properties',
    'additionalProperties',
    'enum',
    'const',
    'pattern',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'minLength',
    'maxLength',
    'allOf',
    'anyOf',
    'oneOf',
    'not',
    'if',
    'then',
    'else',
]);

const ASSERTION_KEYWORDS = new Set(SUPPORTED_KEYWORDS);
const ANNOTATION_KEYWORDS = new Set([
    '$schema', '$id', '$defs', 'title', 'description', '$comment', 'default', 'examples',
]);
const regexCache = new Map();

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesType(typeName, value) {
    switch (typeName) {
        case 'object': return isPlainObject(value);
        case 'array': return Array.isArray(value);
        case 'string': return typeof value === 'string';
        case 'number': return typeof value === 'number' && Number.isFinite(value);
        case 'integer':
            return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
        case 'boolean': return typeof value === 'boolean';
        case 'null': return value === null;
        default:
            throw new Error(`UNSUPPORTED_SCHEMA_TYPE: ${String(typeName)}`);
    }
}

function deepEqualJson(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') return a === b; // 1 === 1.0, -0 === 0 per JSON Schema
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        return a.length === b.length && a.every((item, i) => deepEqualJson(item, b[i]));
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => Object.hasOwn(b, k) && deepEqualJson(a[k], b[k]));
}

function escapePointerToken(token) {
    return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

function resolveLocalRef(ref, rootSchema) {
    if (typeof ref !== 'string' || (ref !== '#' && !ref.startsWith('#/'))) {
        throw new Error(`UNRESOLVED_SCHEMA_REF: only local #/$defs/... refs allowed, got ${String(ref)}`);
    }
    if (ref === '#') return rootSchema;
    const tokens = ref.slice(2).split('/').map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'));
    let target = rootSchema;
    for (const token of tokens) {
        if (!isPlainObject(target) && !Array.isArray(target)) {
            throw new Error(`UNRESOLVED_SCHEMA_REF: ${ref}`);
        }
        if (!Object.hasOwn(target, token)) {
            throw new Error(`UNRESOLVED_SCHEMA_REF: ${ref}`);
        }
        target = target[token];
    }
    if (target === undefined) throw new Error(`UNRESOLVED_SCHEMA_REF: ${ref}`);
    return target;
}

function getRegExp(pattern) {
    let re = regexCache.get(pattern);
    if (!re) {
        re = new RegExp(pattern, 'u');
        regexCache.set(pattern, re);
    }
    return re;
}

function pushError(errors, instancePath, schemaPath, keyword, params, message) {
    errors.push({ instancePath, schemaPath, keyword, params, message });
}

function validateNode(schema, instance, rootSchema, instancePath, schemaPath, errors, depth) {
    if (depth > 128) throw new Error('SCHEMA_DEPTH_LIMIT');
    if (schema === true) return;
    if (schema === false) {
        pushError(errors, instancePath, schemaPath, 'falseSchema', {}, 'Boolean false schema');
        return;
    }
    if (!isPlainObject(schema)) throw new Error(`INVALID_SCHEMA_NODE at ${schemaPath}`);

    for (const key of Object.keys(schema)) {
        if (!ASSERTION_KEYWORDS.has(key) && !ANNOTATION_KEYWORDS.has(key)) {
            throw new Error(`UNSUPPORTED_SCHEMA_KEYWORD: ${key} at ${schemaPath}`);
        }
    }

    if (schema.$ref !== undefined) {
        const target = resolveLocalRef(schema.$ref, rootSchema);
        validateNode(target, instance, rootSchema, instancePath, schema.$ref, errors, depth + 1);
    }

    if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        if (!types.some((t) => matchesType(t, instance))) {
            pushError(errors, instancePath, `${schemaPath}/type`, 'type', { type: schema.type },
                `Expected type ${JSON.stringify(schema.type)}`);
        }
    }

    if (schema.required !== undefined && isPlainObject(instance)) {
        for (const key of schema.required) {
            if (!Object.hasOwn(instance, key)) {
                pushError(errors, instancePath, `${schemaPath}/required`, 'required',
                    { missingProperty: key }, `Missing required property ${key}`);
            }
        }
    }

    if (schema.properties !== undefined && isPlainObject(instance)) {
        for (const [key, propSchema] of Object.entries(schema.properties)) {
            if (Object.hasOwn(instance, key)) {
                validateNode(
                    propSchema,
                    instance[key],
                    rootSchema,
                    `${instancePath}/${escapePointerToken(key)}`,
                    `${schemaPath}/properties/${escapePointerToken(key)}`,
                    errors,
                    depth + 1,
                );
            }
        }
    }

    if (schema.additionalProperties !== undefined && isPlainObject(instance)) {
        const declared = new Set(Object.keys(schema.properties || {}));
        for (const key of Object.keys(instance)) {
            if (declared.has(key)) continue;
            if (schema.additionalProperties === false) {
                pushError(errors, instancePath, `${schemaPath}/additionalProperties`, 'additionalProperties',
                    { additionalProperty: key }, `Unexpected property ${key}`);
            } else if (isPlainObject(schema.additionalProperties)) {
                validateNode(schema.additionalProperties, instance[key], rootSchema,
                    `${instancePath}/${escapePointerToken(key)}`, `${schemaPath}/additionalProperties`,
                    errors, depth + 1);
            }
        }
    }

    if (schema.enum !== undefined && !schema.enum.some((allowed) => deepEqualJson(allowed, instance))) {
        pushError(errors, instancePath, `${schemaPath}/enum`, 'enum',
            { allowedValues: schema.enum }, 'Value not in enum');
    }

    if (schema.const !== undefined && !deepEqualJson(schema.const, instance)) {
        pushError(errors, instancePath, `${schemaPath}/const`, 'const',
            { allowedValue: schema.const }, 'Value does not match const');
    }

    if (schema.pattern !== undefined && typeof instance === 'string') {
        if (!getRegExp(schema.pattern).test(instance)) {
            pushError(errors, instancePath, `${schemaPath}/pattern`, 'pattern',
                { pattern: schema.pattern }, 'String does not match pattern');
        }
    }

    if (schema.minimum !== undefined && typeof instance === 'number' && instance < schema.minimum) {
        pushError(errors, instancePath, `${schemaPath}/minimum`, 'minimum',
            { minimum: schema.minimum }, `Value below minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && typeof instance === 'number' && instance > schema.maximum) {
        pushError(errors, instancePath, `${schemaPath}/maximum`, 'maximum',
            { maximum: schema.maximum }, `Value above maximum ${schema.maximum}`);
    }
    if (schema.exclusiveMinimum !== undefined && typeof instance === 'number' && instance <= schema.exclusiveMinimum) {
        pushError(errors, instancePath, `${schemaPath}/exclusiveMinimum`, 'exclusiveMinimum',
            { exclusiveMinimum: schema.exclusiveMinimum }, `Value must be > ${schema.exclusiveMinimum}`);
    }
    if (schema.exclusiveMaximum !== undefined && typeof instance === 'number' && instance >= schema.exclusiveMaximum) {
        pushError(errors, instancePath, `${schemaPath}/exclusiveMaximum`, 'exclusiveMaximum',
            { exclusiveMaximum: schema.exclusiveMaximum }, `Value must be < ${schema.exclusiveMaximum}`);
    }

    if (schema.minLength !== undefined && typeof instance === 'string') {
        if ([...instance].length < schema.minLength) {
            pushError(errors, instancePath, `${schemaPath}/minLength`, 'minLength',
                { minLength: schema.minLength }, `String shorter than minLength ${schema.minLength}`);
        }
    }
    if (schema.maxLength !== undefined && typeof instance === 'string') {
        if ([...instance].length > schema.maxLength) {
            pushError(errors, instancePath, `${schemaPath}/maxLength`, 'maxLength',
                { maxLength: schema.maxLength }, `String longer than maxLength ${schema.maxLength}`);
        }
    }

    if (schema.allOf !== undefined) {
        schema.allOf.forEach((sub, index) => {
            validateNode(sub, instance, rootSchema, instancePath,
                `${schemaPath}/allOf/${index}`, errors, depth + 1);
        });
    }

    if (schema.anyOf !== undefined) {
        const branchErrors = schema.anyOf.map((sub) => {
            const tmp = [];
            validateNode(sub, instance, rootSchema, instancePath, schemaPath, tmp, depth + 1);
            return tmp;
        });
        if (!branchErrors.some((list) => list.length === 0)) {
            pushError(errors, instancePath, `${schemaPath}/anyOf`, 'anyOf', {}, 'No anyOf branch matched');
        }
    }

    if (schema.oneOf !== undefined) {
        let matches = 0;
        for (const sub of schema.oneOf) {
            const tmp = [];
            validateNode(sub, instance, rootSchema, instancePath, schemaPath, tmp, depth + 1);
            if (tmp.length === 0) matches++;
        }
        if (matches !== 1) {
            pushError(errors, instancePath, `${schemaPath}/oneOf`, 'oneOf',
                { matchingBranches: matches }, `Expected exactly 1 matching branch, got ${matches}`);
        }
    }

    if (schema.not !== undefined) {
        const tmp = [];
        validateNode(schema.not, instance, rootSchema, instancePath, `${schemaPath}/not`, tmp, depth + 1);
        if (tmp.length === 0) {
            pushError(errors, instancePath, `${schemaPath}/not`, 'not', {}, 'Value matches forbidden schema');
        }
    }

    // Draft 2020-12 semantics: `if` errors are never reported; `then`/`else` only
    // run in the direction selected by `if` (and are ignored without `if`).
    if (schema.if !== undefined) {
        const tmp = [];
        validateNode(schema.if, instance, rootSchema, instancePath, `${schemaPath}/if`, tmp, depth + 1);
        if (tmp.length === 0 && schema.then !== undefined) {
            validateNode(schema.then, instance, rootSchema, instancePath, `${schemaPath}/then`, errors, depth + 1);
        } else if (tmp.length !== 0 && schema.else !== undefined) {
            validateNode(schema.else, instance, rootSchema, instancePath, `${schemaPath}/else`, errors, depth + 1);
        }
    }
}

export function validateDraft202012(schema, data, rootSchema = schema) {
    const errors = [];
    validateNode(schema, data, rootSchema, '', '#', errors, 0);
    return { valid: errors.length === 0, errors };
}

export function validateJobEnvelope(value) {
    return validateDraft202012({ $ref: '#/$defs/JobEnvelopeV1' }, value, jobSchema);
}

export function validateResultEnvelope(value) {
    return validateDraft202012({ $ref: '#/$defs/ResultEnvelopeV1' }, value, jobSchema);
}

export function validateEnvelope(value) {
    return validateDraft202012(jobSchema, value, jobSchema);
}

// Deterministic protocol rejection code table (TC-46 deliverable "bảng mã từ chối").
// Pure function of validation errors; priority order matters when allOf branches
// report more than one error (e.g. `not` + `enum` for infra-as-WA/CE).
export function rejectionCodeFor(errors) {
    if (!Array.isArray(errors) || errors.length === 0) return null;
    const has = (keyword, instancePath) =>
        errors.some((e) => e.keyword === keyword && e.instancePath === instancePath);
    const hasPathPrefix = (keyword, prefix) =>
        errors.some((e) => e.keyword === keyword && e.instancePath.startsWith(prefix));

    if (errors.some((e) => e.keyword === 'required' && e.params?.missingProperty === 'generation')
        || has('type', '/generation') || has('minimum', '/generation') || has('maximum', '/generation')) {
        return 'INVALID_GENERATION';
    }
    if (has('not', '/verdict')
        || errors.some((e) => e.keyword === 'enum' && e.instancePath === '/verdict' && e.schemaPath.includes('/then/'))) {
        return 'INFRA_ERROR_BLAMES_LEARNER';
    }
    if (has('const', '/schemaVersion')) return 'UNKNOWN_SCHEMA_VERSION';
    if (has('enum', '/verdict')) return 'UNKNOWN_VERDICT';
    if (has('enum', '/mode')) return 'UNKNOWN_MODE';
    if (has('const', '/pillar')) return 'PILLAR_MODE_MISMATCH';
    if (has('enum', '/priority') || has('type', '/priority')) return 'INVALID_PRIORITY';
    if (has('enum', '/runtimeId')) return 'UNKNOWN_RUNTIME';
    if (has('minLength', '/leaseToken') || has('pattern', '/leaseToken') || has('type', '/leaseToken')) {
        return 'INVALID_LEASE_TOKEN';
    }
    if (hasPathPrefix('minimum', '/phaseTimingsMs/') || has('type', '/phaseTimingsMs')) {
        return 'NEGATIVE_PHASE_TIMING';
    }
    if (errors.some((e) => e.instancePath.startsWith('/phaseTimingsMs'))) return 'INVALID_PHASE_TIMINGS';
    if (errors.some((e) => e.keyword === 'additionalProperties')) return 'UNEXPECTED_FIELD';
    if (errors.some((e) => e.keyword === 'required')) return 'MISSING_REQUIRED_FIELD';
    if (errors.some((e) => e.keyword === 'oneOf')) return 'INVALID_ENVELOPE';
    return 'INVALID_ENVELOPE';
}

// Cross-field numeric invariant (not expressible in pure JSON Schema Draft 2020-12
// without non-standard $data). Mathematically sound under interleaved/parallel
// phases: total brackets the attempt, so every measured phase must fit in total.
// total >= sum(phases) is intentionally NOT enforced (run/check interleave in
// executor.ts:171-189 and phases may overlap or be skipped).
export function checkPhaseTimingConsistency(timings) {
    if (!isPlainObject(timings)) return { ok: false, code: 'INVALID_PHASE_TIMINGS' };
    const phases = ['compile', 'run', 'check', 'cleanup'];
    for (const name of phases) {
        if (!Object.hasOwn(timings, name)) continue;
        if (timings[name] > timings.total) {
            return { ok: false, code: 'TIMING_TOTAL_LESS_THAN_PHASE', phase: name };
        }
    }
    return { ok: true, code: null };
}

// TC-46 offline pre-execution gate: schema validation + clock/expiry + generation
// fencing + lease revocation + real Node mode/runtime capability pairing.
export function evaluateJobForExecution(job, context = {}) {
    const schemaResult = validateJobEnvelope(job);
    if (!schemaResult.valid) {
        return { decision: 'reject', code: rejectionCodeFor(schemaResult.errors), errors: schemaResult.errors };
    }
    if (job.deadlineAt !== undefined && context.nowMs !== undefined) {
        if (context.nowMs >= Date.parse(job.deadlineAt)) {
            return { decision: 'reject', code: 'EXPIRED_DEADLINE', errors: [] };
        }
    }
    if (context.expectedGeneration !== undefined && job.generation !== context.expectedGeneration) {
        return { decision: 'reject', code: 'STALE_GENERATION', errors: [] };
    }
    if (context.revokedLeaseTokens && context.revokedLeaseTokens.has(job.leaseToken)) {
        return { decision: 'reject', code: 'STALE_LEASE', errors: [] };
    }
    try {
        contracts.assertModeRuntimePair(job.mode, job.runtimeId);
    } catch {
        return { decision: 'reject', code: 'RUNTIME_MODE_MISMATCH', errors: [] };
    }
    return { decision: 'accept', code: null, errors: [] };
}

// Result admission gate: schema + phase timing consistency + identity/lease
// correlation + strict sequence advance (protocol-adapter.ts:66, judging-context.ts:477)
// + expected mode context (TC-46 "ket qua khong dung mode").
export function evaluateResultForJob(job, result, context = {}) {
    const schemaResult = validateResultEnvelope(result);
    if (!schemaResult.valid) {
        return { decision: 'reject', code: rejectionCodeFor(schemaResult.errors), errors: schemaResult.errors };
    }
    const timingCheck = checkPhaseTimingConsistency(result.phaseTimingsMs);
    if (!timingCheck.ok) return { decision: 'reject', code: timingCheck.code, errors: [] };
    for (const key of ['jobId', 'recordId', 'attemptId', 'generation', 'leaseToken']) {
        if (result[key] !== job[key]) return { decision: 'reject', code: 'FENCING_MISMATCH', errors: [] };
    }
    if (result.sequence <= job.sequence) {
        return { decision: 'reject', code: 'SEQUENCE_NOT_ADVANCED', errors: [] };
    }
    if (context.expectedMode !== undefined && job.mode !== context.expectedMode) {
        return { decision: 'reject', code: 'RESULT_MODE_MISMATCH', errors: [] };
    }
    return { decision: 'accept', code: null, errors: [] };
}

function pickIdentityFields(obj) {
    return Object.fromEntries(IDENTITY_KEYS.map((k) => [k, obj[k]]));
}

function loadFixture(name) {
    return JSON.parse(readFileSync(path.join(fixturesDir, name), 'utf8'));
}

function matchesExpectedError(errors, match) {
    return errors.some((err) => {
        if (err.keyword !== match.keyword) return false;
        if (err.instancePath !== match.instancePath) return false;
        if (match.missingProperty !== undefined && err.params?.missingProperty !== match.missingProperty) return false;
        return true;
    });
}

// ---------------------------------------------------------------------------
// 1. Self-contained validator meta-tests (positive, negative, fail-closed).
// ---------------------------------------------------------------------------

test('self-contained validator: supported keyword subset and meta-fixtures pass/fail per Draft 2020-12', () => {
    const microCases = [
        // type
        { schema: { type: 'integer' }, ok: 2, bad: '2' },
        { schema: { type: 'integer' }, ok: 2, bad: 1.5 },
        { schema: { type: 'number' }, ok: 1.5, bad: NaN },
        { schema: { type: ['string', 'null'] }, ok: null, bad: 7 },
        { schema: { type: 'object' }, ok: {}, bad: [] },
        // required + null vs absent (Phase 22 section 3.3): null is present!
        {
            schema: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
            ok: { a: 'x' },
            bad: {},
        },
        // nullable required field accepts explicit null, rejects absent
        {
            schema: { type: 'object', required: ['a'], properties: { a: { type: ['string', 'null'] } } },
            ok: { a: null },
            bad: {},
        },
        // additionalProperties false
        {
            schema: { type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: false },
            ok: { a: 1 },
            bad: { a: 1, extra: true },
        },
        // enum and const
        { schema: { enum: ['AC', 'WA'] }, ok: 'AC', bad: 'IE' },
        { schema: { const: 1 }, ok: 1, bad: '1' },
        // pattern
        { schema: { type: 'string', pattern: '^[a-f0-9]{24}$' }, ok: 'a'.repeat(24), bad: 'A'.repeat(24) },
        // bounds
        { schema: { type: 'number', minimum: 0 }, ok: 0, bad: -0.01 },
        { schema: { type: 'number', maximum: 10 }, ok: 10, bad: 10.01 },
        { schema: { type: 'number', exclusiveMinimum: 0 }, ok: 0.5, bad: 0 },
        { schema: { type: 'number', exclusiveMaximum: 5 }, ok: 4, bad: 5 },
        // lengths use Unicode code points: U+1F600 is 1 code point (2 UTF-16 units)
        { schema: { type: 'string', minLength: 1, maxLength: 1 }, ok: '😀', bad: '😀😀' },
        { schema: { type: 'string', minLength: 3 }, ok: 'abc', bad: 'ab' },
        { schema: { type: 'string', maxLength: 3 }, ok: 'abc', bad: 'abcd' },
        // combinators
        { schema: { allOf: [{ type: 'number' }, { minimum: 5 }] }, ok: 6, bad: 4 },
        { schema: { anyOf: [{ const: 'a' }, { const: 'b' }] }, ok: 'b', bad: 'c' },
        { schema: { oneOf: [{ type: 'integer' }, { minimum: 5 }] }, ok: 2, bad: 10 }, // 10 matches both -> oneOf fails
        { schema: { not: { enum: ['WA', 'CE'] } }, ok: 'AC', bad: 'WA' },
        // if / then / else
        {
            schema: {
                type: 'object',
                if: { properties: { kind: { const: 'infra' } }, required: ['kind'] },
                then: { properties: { verdict: { enum: ['SE'] } }, required: ['verdict'] },
                else: { properties: { verdict: { enum: ['AC'] } }, required: ['verdict'] },
            },
            ok: { kind: 'infra', verdict: 'SE' },
            bad: { kind: 'infra', verdict: 'AC' },
        },
        // non-applicable keywords ignored on mismatched instance types
        { schema: { minimum: 5 }, ok: 'not-a-number', bad: 3 },
        // local $ref resolution
        {
            schema: { $ref: '#/$defs/thing', $defs: { thing: { type: 'integer', minimum: 1 } } },
            ok: 3,
            bad: 0,
        },
    ];
    for (const [index, c] of microCases.entries()) {
        assert.equal(validateDraft202012(c.schema, c.ok).valid, true, `meta case ${index} should PASS`);
        assert.equal(validateDraft202012(c.schema, c.bad).valid, false, `meta case ${index} should FAIL`);
    }

    // if errors are NOT leaked into output when `else` branch succeeds
    const ifelse = validateDraft202012({
        if: { type: 'string' },
        then: { minLength: 10 },
        else: { type: 'number', minimum: 0 },
    }, 42);
    assert.equal(ifelse.valid, true);
    assert.deepEqual(ifelse.errors, []);

    // `then` without `if` is ignored per spec
    assert.equal(validateDraft202012({ then: { const: 'nope' } }, 'anything').valid, true);

    // Fail-closed behavior: unknown/typo keywords and external/broken $ref throw rather than pass silently
    assert.throws(() => validateDraft202012({ minlenght: 5 }, ''), /UNSUPPORTED_SCHEMA_KEYWORD/);
    assert.throws(() => validateDraft202012({ contains: { type: 'string' } }, []), /UNSUPPORTED_SCHEMA_KEYWORD/);
    assert.throws(() => validateDraft202012({ $ref: 'https://example.com/schema.json' }, {}), /UNRESOLVED_SCHEMA_REF/);
    assert.throws(() => validateDraft202012({ $ref: '#/$defs/missing' }, {}, { $defs: {} }), /UNRESOLVED_SCHEMA_REF/);
});

test('job-v1 schema uses ONLY keywords supported by the self-contained validator (no silent schema drift)', () => {
    const used = new Set();
    function walk(node, isMapOfSchemas) {
        if (typeof node === 'boolean') return;
        assert.ok(isPlainObject(node), 'Schema positions must be objects or booleans');
        for (const [key, value] of Object.entries(node)) {
            if (isMapOfSchemas) continue; // keys of $defs / properties are names, not keywords
            used.add(key);
            if (key === 'properties' || key === '$defs') {
                for (const sub of Object.values(value)) walk(sub, false);
            } else if (key === 'allOf' || key === 'anyOf' || key === 'oneOf') {
                for (const sub of value) walk(sub, false);
            } else if (ASSERTION_KEYWORDS.has(key) || ANNOTATION_KEYWORDS.has(key)) {
                if (['items', 'not', 'if', 'then', 'else'].includes(key) && isPlainObject(value)) walk(value, false);
            }
        }
    }
    walk(jobSchema, false);
    for (const kw of used) {
        assert.ok(ASSERTION_KEYWORDS.has(kw) || ANNOTATION_KEYWORDS.has(kw), `Unexpected keyword in schema: ${kw}`);
    }
    // Also prove every $defs entry is itself free of unsupported keywords and internally well-formed.
    for (const name of Object.keys(jobSchema.$defs)) {
        validateDraft202012({ $ref: `#/$defs/${name}` }, undefined, jobSchema);
    }
});

// ---------------------------------------------------------------------------
// 2. Frozen fixture corpus + manifest verification.
// ---------------------------------------------------------------------------

test('manifest covers every JSON fixture in packages/contracts/fixtures/judging and valid cases pass root oneOf too', () => {
    const onDisk = readdirSync(fixturesDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort();
    const inManifest = manifest.cases.map((c) => c.file).sort();
    assert.deepEqual(inManifest, onDisk);
    assert.equal(new Set(inManifest).size, inManifest.length);

    for (const entry of manifest.cases) {
        const data = loadFixture(entry.file);
        const res = validateDraft202012({ $ref: `#/$defs/${entry.envelope}` }, data, jobSchema);
        assert.equal(res.valid, entry.expectValid, `${entry.file}: ${JSON.stringify(res.errors)}`);
        const rootRes = validateEnvelope(data);
        assert.equal(rootRes.valid, entry.expectValid, `${entry.file} root union mismatch`);

        if (entry.expectValid) {
            assert.equal(entry.envelope === 'JobEnvelopeV1' ? validateResultEnvelope(data).valid : validateJobEnvelope(data).valid, false);
            if (entry.envelope === 'ResultEnvelopeV1') {
                assert.deepEqual(checkPhaseTimingConsistency(data.phaseTimingsMs), { ok: true, code: null });
            }
        } else {
            assert.ok(entry.expectedErrorCode, `${entry.file} missing expectedErrorCode`);
            assert.ok(matchesExpectedError(res.errors, entry.expectedMatch),
                `${entry.file}: expected match ${JSON.stringify(entry.expectedMatch)} not found in ${JSON.stringify(res.errors)}`);
            assert.equal(rejectionCodeFor(res.errors), entry.expectedErrorCode,
                `${entry.file}: wrong rejectionCodeFor mapping for ${JSON.stringify(res.errors)}`);
        }
    }
});

// ---------------------------------------------------------------------------
// 3. Cross-check against REAL current Node contracts (packages/contracts/index.cjs).
// ---------------------------------------------------------------------------

test('schema enums match exact literals exported by packages/contracts/index.cjs and protocol-v1', () => {
    assert.deepEqual(jobSchema.$defs.verdict.enum, contracts.VERDICTS);
    assert.deepEqual(jobSchema.$defs.mode.enum, contracts.EXECUTION_MODES);
    assert.deepEqual(jobSchema.$defs.runtime.enum, contracts.RUNTIMES);
    // Source verdicts have 8 literals; `IE` is NOT a real CodeNavi verdict (`SE` is).
    assert.deepEqual(jobSchema.$defs.verdict.enum, ['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE']);
    assert.ok(!jobSchema.$defs.verdict.enum.includes('IE'));
    // Learner purpose subset: run/submit; `validate` is authoring-only in Node protocol-v1.
    assert.deepEqual(jobSchema.$defs.purpose.enum, ['run', 'submit']);
    assert.ok(contracts.PURPOSES.includes('validate'));
    assert.ok(!jobSchema.$defs.purpose.enum.includes('validate'));
});

test('current Node executor job payload maps into JobEnvelopeV1 via validateIdentity with zero identity drops', () => {
    // Modeled byte-for-byte on judging-context.ts:461-472 flat executor job object.
    const nodeJob = {
        contractVersion: 1,
        recordId: '0123456789abcdef01234567',
        domainId: 'demo',
        attemptId: '3f2504e0-4f89-4d3a-9a0c-0305e82c3301',
        generation: 1,
        leaseToken: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        revisionId: 'rev-synth-0001',
        sequence: 0,
        source: 'print(1)\n',
        mode: 'stdin_stdout',
        runtimeId: 'python',
        purpose: 'submit',
        execution: {
            limits: {
                cpuMs: 2000, wallMs: 5000, memoryMb: 256, pids: 64,
                outputBytes: 1048576, compileMs: 2000, maxSourceBytes: 262144,
            },
        },
    };
    // Real Node validator accepts identity (validated via same projection as protocol-adapter.ts:19-26).
    const nodeIdentity = contracts.validateIdentity(pickIdentityFields(nodeJob));
    assert.equal(Object.keys(nodeIdentity).length, 6);

    // tasks document (`judging-repository.ts:74-95`): `_id` = queueId(rid, generation), priority -20 or 0.
    const mongoTask = { _id: '9f8e7d6c5b4a39281706f5e4', priority: 0 };

    // Explicit bridge: legacy Mongo priority 0 (submit) -> target PostgreSQL priority 5 (practice/game).
    // Never copy legacy -20/0 raw onto envelope.priority.
    const mapped = mapNodeJobToJobV1(nodeJob, mongoTask, { targetPriority: 5 });
    assert.equal(validateJobEnvelope(mapped).valid, true, JSON.stringify(validateJobEnvelope(mapped).errors));
    assert.equal(validateEnvelope(mapped).valid, true);
    for (const key of IDENTITY_KEYS) {
        assert.equal(mapped[key], nodeIdentity[key], `identity field ${key} dropped or altered`);
    }
    // Explicitly non-envelope fields accounted for (not silently dropped): source/execution move to payload channel.
    assert.ok(!Object.hasOwn(mapped, 'source'));
    assert.ok(!Object.hasOwn(mapped, 'execution'));
    assert.ok(!Object.hasOwn(mapped, 'contractVersion'));

    // Every Node-generated identity subset of BOTH valid job fixtures passes real validateIdentity verbatim.
    for (const fixtureName of ['valid-submit-job.json', 'valid-run-job.json']) {
        const job = loadFixture(fixtureName);
        const frozen = contracts.validateIdentity(pickIdentityFields(job));
        assert.deepEqual(frozen, pickIdentityFields(job));
        // Schema standalone $defs/identity also accepts exact 6-key identity object.
        const idRes = validateDraft202012({ $ref: '#/$defs/identity' }, frozen, jobSchema);
        assert.equal(idRes.valid, true);
    }

    // Rejection parity between Node validateIdentity and job-v1 $defs/identity on all shared constraints.
    const baseId = pickIdentityFields(nodeJob);
    const invalidIdentityMutations = [
        ...IDENTITY_KEYS.map((field) => {
            const copy = { ...baseId };
            delete copy[field];
            return copy;
        }),
        { ...baseId, generation: 0 },
        { ...baseId, generation: 1.5 },
        { ...baseId, generation: Number.MAX_SAFE_INTEGER + 1 },
        { ...baseId, sequence: -1 },
        { ...baseId, sequence: Number.MAX_SAFE_INTEGER + 1 },
        { ...baseId, leaseToken: '' },
        { ...baseId, leaseToken: 'short' },
        { ...baseId, attemptId: 'short' },
        { ...baseId, domainId: '-bad-start' },
    ];
    for (const broken of invalidIdentityMutations) {
        assert.throws(() => contracts.validateIdentity(broken));
        assert.equal(validateDraft202012({ $ref: '#/$defs/identity' }, broken, jobSchema).valid, false,
            `schema $defs/identity disagreed with validateIdentity on ${JSON.stringify(broken)}`);
    }

    // Documented intentional target-only divergence: UUIDv7 recordId accepted by target job-v1,
    // rejected by legacy Node validateIdentity (24-hex ObjectId only) — plan.md:2393, policy section 3.2.
    const uuidRecordId = { ...baseId, recordId: '019b1234-5678-7abc-8def-0123456789ab' };
    assert.throws(() => contracts.validateIdentity(uuidRecordId));
    assert.equal(validateDraft202012({ $ref: '#/$defs/identity' }, uuidRecordId, jobSchema).valid, true);

    // Disposition table sanity: bridge rejects unknown legacy contractVersion and legacy priority passthrough.
    assert.throws(() => mapNodeJobToJobV1({ ...nodeJob, contractVersion: 2 }, mongoTask, { targetPriority: 5 }));
    assert.throws(() => mapNodeJobToJobV1(nodeJob, mongoTask, { targetPriority: -20 }));
    assert.throws(() => mapNodeJobToJobV1(nodeJob, mongoTask, { targetPriority: 0 }));
});

export function mapNodeJobToJobV1(nodeJob, taskDoc, { targetPriority } = {}) {
    if (nodeJob.contractVersion !== 1) throw new Error('UNSUPPORTED_CONTRACT_VERSION');
    const identity = contracts.validateIdentity(pickIdentityFields(nodeJob));
    if (![1, 5, 10, 50].includes(targetPriority)) throw new Error('INVALID_TARGET_PRIORITY');
    const nl = nodeJob.execution?.limits;
    const limits = nl
        ? {
            cpuQuotaMs: nl.cpuMs,
            wallMs: nl.wallMs,
            memoryLimitBytes: nl.memoryMb * 1048576,
            pidsLimit: nl.pids,
            fsizeBytes: nl.outputBytes,
            nofile: 64,
            network: 'none',
        }
        : undefined;
    return {
        schemaVersion: 'job-v1',
        jobId: String(taskDoc._id),
        ...pickIdentityFields(identity),
        mode: nodeJob.mode,
        pillar: PILLAR_BY_MODE[nodeJob.mode],
        purpose: nodeJob.purpose,
        runtimeId: nodeJob.runtimeId,
        revisionId: nodeJob.revisionId,
        priority: targetPriority,
        ...(limits ? { limits } : {}),
    };
}

// ---------------------------------------------------------------------------
// 4. Group 45-52 / TC-46 behavioral invariants (infra never becomes WA/CE).
// ---------------------------------------------------------------------------

test('TC-46 behavioral: all infraErrorCodes are rejected with WA/CE (and any non-SE verdict) and accepted with SE', () => {
    const baseJob = loadFixture('valid-submit-job.json');
    const baseResult = loadFixture('valid-infra-timeout-result.json');
    const infraCodes = jobSchema.$defs.infraErrorCode.enum.filter((v) => v !== null);
    assert.deepEqual(infraCodes, [
        'SANDBOX_TIMEOUT',
        'CLEANUP_FAILED',
        'IMAGE_MISSING',
        'GOJUDGE_UNAVAILABLE',
        'SQL_WORKER_UNAVAILABLE',
        'CAPABILITY_UNAVAILABLE',
    ]);

    for (const infraCode of infraCodes) {
        // Non-blaming SE accepted (schema + behavioral admission gate).
        const accepted = { ...baseResult, verdict: 'SE', reasonCode: infraCode, infraErrorCode: infraCode };
        assert.equal(validateResultEnvelope(accepted).valid, true, `${infraCode} + SE must be schema-valid`);
        assert.deepEqual(evaluateResultForJob(baseJob, accepted), { decision: 'accept', code: null, errors: [] });

        // EVERY other verdict literal (including WA, CE, and learner resource verdicts RE/TLE/MLE) is rejected.
        for (const verdict of contracts.VERDICTS.filter((v) => v !== 'SE')) {
            const candidate = { ...baseResult, verdict, reasonCode: infraCode, infraErrorCode: infraCode };
            const check = validateResultEnvelope(candidate);
            assert.equal(check.valid, false, `${infraCode} + ${verdict} must be rejected by schema`);
            assert.ok(check.errors.length > 0, 'rejection must carry at least one schema error');
            if (verdict === 'WA' || verdict === 'CE') {
                assert.ok(matchesExpectedError(check.errors, { keyword: 'not', instancePath: '/verdict' }),
                    `missing not/verdict failure for ${infraCode}+${verdict}: ${JSON.stringify(check.errors)}`);
            }
            const gate = evaluateResultForJob(baseJob, candidate);
            assert.equal(gate.decision, 'reject');
            assert.equal(gate.code, 'INFRA_ERROR_BLAMES_LEARNER');
        }

        // infraErrorCode must not be omitted or unknown (null vs absent per Phase 22).
        const omitted = { ...accepted };
        delete omitted.infraErrorCode;
        assert.equal(validateResultEnvelope(omitted).valid, false);
        assert.equal(rejectionCodeFor(validateResultEnvelope(omitted).errors), 'MISSING_REQUIRED_FIELD');

        const unknownInfra = { ...accepted, infraErrorCode: 'SOME_RANDOM_INFRA' };
        assert.equal(validateResultEnvelope(unknownInfra).valid, false);
    }

    // Null infraErrorCode: learner verdicts WA and CE remain valid, proving separation from infra faults.
    for (const verdict of contracts.VERDICTS) {
        const learner = {
            ...loadFixture('valid-ac-result.json'),
            verdict,
            reasonCode: verdict === 'WA' ? 'RESULT_MISMATCH' : verdict === 'CE' ? 'SANDBOX_CE' : 'WORKER_FAILURE',
            infraErrorCode: null,
        };
        assert.equal(validateResultEnvelope(learner).valid, true, `infraErrorCode:null + ${verdict} should be valid`);
        assert.equal(evaluateResultForJob(baseJob, learner).decision, 'accept');
    }
});

test('phaseTimingsMs consistency: non-negativity, optional phases, and mathematically sound total bracket rule', () => {
    // Overlapping/interleaved phases: sum (190) > total (100), but every phase <= total -> valid & consistent.
    const overlapped = { compile: 40, run: 70, check: 60, cleanup: 20, total: 100 };
    assert.ok(overlapped.compile + overlapped.run + overlapped.check + overlapped.cleanup > overlapped.total);
    assert.equal(validateResultEnvelope({ ...loadFixture('valid-ac-result.json'), phaseTimingsMs: overlapped }).valid, true);
    assert.deepEqual(checkPhaseTimingConsistency(overlapped), { ok: true, code: null });

    // total smaller than an individual phase: pure schema cannot compare fields, behavioral helper rejects it.
    const base = loadFixture('valid-ac-result.json');
    const badTotal = { ...base, phaseTimingsMs: { ...base.phaseTimingsMs, total: 10 } };
    assert.equal(validateResultEnvelope(badTotal).valid, true); // pure schema passes...
    const gate = evaluateResultForJob(loadFixture('valid-submit-job.json'), badTotal);
    assert.equal(gate.decision, 'reject'); // ...behavioral admission gate rejects
    assert.equal(gate.code, 'TIMING_TOTAL_LESS_THAN_PHASE');

    // Negative, non-finite (NaN/Infinity) or missing total rejected by pure schema.
    for (const badValue of [-1, -0.001, NaN, Infinity, '12']) {
        const broken = { ...base, phaseTimingsMs: { total: 100, run: badValue } };
        assert.equal(validateResultEnvelope(broken).valid, false, `timing ${String(badValue)} must fail`);
    }
    assert.equal(validateResultEnvelope({ ...base, phaseTimingsMs: { run: 10 } }).valid, false);
});

test('TC-46 5 invalid categories (version, deadline, generation, mode, missing field) rejected before execution; correlation/mode checked on result', () => {
    const validJob = loadFixture('valid-submit-job.json');
    const nowMs = Date.parse('2026-12-27T00:00:00.000Z');

    assert.equal(evaluateJobForExecution(validJob, { nowMs }).decision, 'accept');

    const fiveBad = [
        { ...validJob, schemaVersion: 'job-0' }, // version
        { ...validJob, deadlineAt: '2026-12-26T23:59:59.999Z' }, // expired deadline
        { ...validJob, generation: 0 }, // invalid generation value
        { ...validJob, mode: 'unknown_pillar' }, // unknown mode
        (() => { const c = { ...validJob }; delete c.attemptId; return c; })(), // missing required field
    ];
    for (const bad of fiveBad) {
        const out = evaluateJobForExecution(bad, { nowMs });
        assert.equal(out.decision, 'reject');
        assert.ok(typeof out.code === 'string' && out.code.length > 0);
    }

    // Behavioral-only checks beyond pure schema: stale generation fence, revoked lease, mode/runtime mismatch.
    assert.equal(evaluateJobForExecution(validJob, { nowMs, expectedGeneration: 2 }).code, 'STALE_GENERATION');
    assert.equal(evaluateJobForExecution(validJob, { nowMs, revokedLeaseTokens: new Set([validJob.leaseToken]) }).code, 'STALE_LEASE');
    assert.equal(evaluateJobForExecution({ ...validJob, runtimeId: 'mysql' }, { nowMs }).code, 'RUNTIME_MODE_MISMATCH');

    // Result correlation & mode-context checks (TC-46 "sai generation" / "kết quả không đúng mode").
    const validResult = loadFixture('valid-ac-result.json');
    assert.equal(evaluateResultForJob(validJob, validResult).decision, 'accept');
    assert.equal(evaluateResultForJob(validJob, { ...validResult, generation: 2 }).code, 'FENCING_MISMATCH');
    assert.equal(evaluateResultForJob(validJob, { ...validResult, leaseToken: 'x'.repeat(64) }).code, 'FENCING_MISMATCH');
    assert.equal(evaluateResultForJob(validJob, { ...validResult, sequence: 0 }).code, 'SEQUENCE_NOT_ADVANCED');
    assert.equal(evaluateResultForJob(validJob, validResult, { expectedMode: 'sql_query' }).code, 'RESULT_MODE_MISMATCH');

    // Pillar consistency: mismatched pillar for mode rejected by schema `const` under `if`/`then`.
    const mismatchedPillar = { ...validJob, pillar: 'sql' };
    const pillarCheck = validateJobEnvelope(mismatchedPillar);
    assert.equal(pillarCheck.valid, false);
    assert.equal(rejectionCodeFor(pillarCheck.errors), 'PILLAR_MODE_MISMATCH');

    // Limits: network must be "none" and required limits complete.
    assert.equal(validateJobEnvelope({ ...validJob, limits: { ...validJob.limits, network: 'bridge' } }).valid, false);
    const partialLimits = { ...validJob.limits };
    delete partialLimits.nofile;
    assert.equal(validateJobEnvelope({ ...validJob, limits: partialLimits }).valid, false);

    // W3C traceparent strictness.
    assert.equal(validateJobEnvelope({ ...validJob, traceparent: '00-short-ids-01' }).valid, false);
    assert.equal(validateJobEnvelope({ ...validJob, traceparent: '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01' }).valid, false);
});

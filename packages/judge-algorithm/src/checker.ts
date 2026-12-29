import { codecLimits, plain, validateAlgorithmSpec } from './contract.ts';
import { OutputError, parseBoundedJSON, validateTyped } from './codec.ts';
import type { AlgorithmSpec, CheckResult, StructuredResult, TypeSpec } from './types.ts';

export function validateInput(specValue: AlgorithmSpec, input: unknown): any {
    const spec = validateAlgorithmSpec(specValue); const limits = codecLimits(spec.limits);
    if (spec.mode === 'stdin_stdout') {
        if (typeof input !== 'string' || Buffer.byteLength(input) > limits.maxBytes) throw new OutputError('Invalid stdio input');
        return input;
    }
    const args = (value: unknown, parameters: { type: TypeSpec }[]) => {
        if (!Array.isArray(value) || value.length !== parameters.length) throw new OutputError('Argument arity mismatch');
        for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) throw new OutputError('Missing argument');
        return value.map((v, i) => validateTyped(v, parameters[i].type, spec.limits));
    };
    if (spec.mode === 'function') return args(input, spec.parameters!);
    plain(input);
    if (Object.keys(input).length !== 2 || !Array.isArray(input.operations) || !Array.isArray(input.arguments) || input.operations.length !== input.arguments.length || !input.operations.length || input.operations.length > limits.maxOperations || input.operations[0] !== spec.className) throw new OutputError('Invalid operation sequence');
    for (let i = 0; i < input.operations.length; i++) if (!Object.hasOwn(input.operations, i) || !Object.hasOwn(input.arguments, i)) throw new OutputError('Missing class operation');
    const methods = new Map(spec.methods!.map((m) => [m.name, m]));
    return {
        operations: [...input.operations],
        arguments: input.arguments.map((v, i) => {
            const parameters = i === 0 ? spec.constructorParameters! : methods.get(input.operations[i])?.parameters;
            if (!parameters) throw new OutputError('Method is not in contract');
            return args(v, parameters);
        }),
    };
}

function equivalent(a: any, b: any, spec: AlgorithmSpec): boolean {
    if (typeof a === 'number' && typeof b === 'number') {
        if (a === 0 && b === 0 && spec.comparison.signedZero === 'distinct') return Object.is(a, b);
        if (spec.comparison.kind === 'numeric') return Math.abs(a - b) <= Math.max(spec.comparison.absolute!, spec.comparison.relative! * Math.max(Math.abs(a), Math.abs(b)));
        return a === b;
    }
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equivalent(a[key], b[key], spec));
}

function normalizeResult(spec: AlgorithmSpec, input: any, value: unknown): unknown {
    if (spec.mode === 'function') return validateTyped(value, spec.returns!, spec.limits);
    if (!Array.isArray(value) || value.length !== input.operations.length) throw new OutputError('Class result count mismatch');
    return value.map((v, i) => validateTyped(v, i === 0 ? 'void' : spec.methods!.find((m) => m.name === input.operations[i])!.returns, spec.limits));
}

/** Validate the guest protocol and declared output types without comparing an answer. */
export function decodeStructuredResult(specValue: AlgorithmSpec, inputValue: unknown, actualBytes: string | Uint8Array): StructuredResult {
    const spec = validateAlgorithmSpec(specValue);
    if (spec.mode === 'stdin_stdout') throw new OutputError('Structured output requires a function or class contract');
    const input = validateInput(spec, inputValue);
    const actual = parseBoundedJSON(actualBytes, spec.limits); plain(actual);
    const mutation = spec.mutation?.kind || 'none';
    const allowed = mutation === 'none' ? ['protocol', 'value'] : mutation === 'both' ? ['protocol', 'value', 'arguments'] : ['protocol', 'arguments'];
    if (actual.protocol !== 1 || Object.keys(actual).length !== allowed.length || Object.keys(actual).some((key) => !allowed.includes(key))) throw new OutputError('Invalid result envelope');
    const normalized: StructuredResult = {};
    if (mutation !== 'arguments') normalized.value = normalizeResult(spec, input, actual.value);
    if (mutation !== 'none') {
        if (!Array.isArray(actual.arguments) || actual.arguments.length !== spec.mutation!.arguments.length) throw new OutputError('Mutation result count mismatch');
        normalized.arguments = actual.arguments.map((v, i) => validateTyped(v, spec.parameters![spec.mutation!.arguments[i]].type, spec.limits));
    }
    return normalized;
}

export function checkStructured(specValue: AlgorithmSpec, inputValue: unknown, actualBytes: string | Uint8Array, expectedValue: unknown): CheckResult {
    let spec: AlgorithmSpec; let input: any; let expected: any;
    try {
        spec = validateAlgorithmSpec(specValue); input = validateInput(spec, inputValue);
        if (spec.mode === 'stdin_stdout') return checkStdio(spec, actualBytes, expectedValue);
        const mutation = spec.mutation?.kind || 'none';
        if (mutation === 'none') expected = { value: normalizeResult(spec, input, expectedValue) };
        else {
            plain(expectedValue);
            if (!Array.isArray(expectedValue.arguments) || expectedValue.arguments.length !== spec.mutation!.arguments.length) throw new OutputError('Invalid expected mutation');
            expected = { arguments: expectedValue.arguments.map((v, i) => validateTyped(v, spec.parameters![spec.mutation!.arguments[i]].type, spec.limits)) };
            if (mutation === 'both') expected.value = normalizeResult(spec, input, expectedValue.value);
        }
    } catch { return { verdict: 'SE', reason: 'INVALID_TEST_OR_CONTRACT' }; }
    try {
        const mutation = spec.mutation?.kind || 'none';
        const normalized = decodeStructuredResult(spec, input, actualBytes);
        if (spec.comparison.kind === 'property') {
            if (spec.comparison.checkerId !== 'pair-indices-v1' || spec.mode !== 'function' || mutation !== 'none') return { verdict: 'SE', reason: 'CHECKER_CONTRACT_MISMATCH' };
            const output = normalized.value;
            const valid = Array.isArray(input[0]) && Number.isInteger(input[1]) && Array.isArray(output) && output.length === 2 && output.every((n) => Number.isInteger(n) && n >= 0 && n < input[0].length) && output[0] !== output[1] && input[0][output[0]] + input[0][output[1]] === input[1];
            return { verdict: valid ? 'AC' : 'WA', reason: valid ? 'MATCH' : 'PROPERTY_MISMATCH' };
        }
        const same = equivalent(normalized, expected, spec);
        return { verdict: same ? 'AC' : 'WA', reason: same ? 'MATCH' : 'VALUE_MISMATCH' };
    } catch { return { verdict: 'WA', reason: 'INVALID_OUTPUT' }; }
}

function hasUnpairedSurrogate(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = text.charCodeAt(++i);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true;
        }
    }
    return false;
}

export function checkStdio(spec: AlgorithmSpec, actualBytes: string | Uint8Array, expected: unknown): CheckResult {
    const limits = codecLimits(spec.limits);
    if (typeof expected !== 'string' || hasUnpairedSurrogate(expected)) return { verdict: 'SE', reason: 'INVALID_EXPECTED_STDOUT' };
    if (typeof actualBytes === 'string' && hasUnpairedSurrogate(actualBytes)) return { verdict: 'WA', reason: 'INVALID_OUTPUT' };
    const buffer = typeof actualBytes === 'string' ? Buffer.from(actualBytes) : actualBytes;
    if (buffer.byteLength > limits.maxBytes) return { verdict: 'WA', reason: 'INVALID_OUTPUT' };
    let actual: string;
    try { actual = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return { verdict: 'WA', reason: 'INVALID_OUTPUT' }; }
    if (spec.comparison.kind === 'exact') return { verdict: actual === expected ? 'AC' : 'WA', reason: actual === expected ? 'MATCH' : 'TEXT_MISMATCH' };
    const tokens = (text: string) => text.trim() ? text.trim().split(/\s+/) : [];
    const a = tokens(actual); const b = tokens(expected);
    if (a.length !== b.length) return { verdict: 'WA', reason: 'TOKEN_COUNT_MISMATCH' };
    const numeric = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
    if (spec.comparison.kind === 'numeric' && b.some((v) => !numeric.test(v) || !Number.isFinite(Number(v)))) return { verdict: 'SE', reason: 'INVALID_EXPECTED_NUMBER' };
    const same = a.every((v, i) => spec.comparison.kind === 'tokens' ? v === b[i] : numeric.test(v) && Number.isFinite(Number(v)) && equivalent(Number(v), Number(b[i]), spec));
    return { verdict: same ? 'AC' : 'WA', reason: same ? 'MATCH' : 'TOKEN_MISMATCH' };
}

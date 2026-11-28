import { DEFAULT_CODEC_LIMITS } from './types.ts';
import type { AlgorithmSpec, CodecLimits, Parameter, TypeSpec } from './types.ts';

export class ContractError extends Error { code = 'INVALID_ALGORITHM_CONTRACT'; }
const forbidden = new Set(('__proto__ prototype constructor eval arguments import export class def return delete new function static public private protected package void int long float double boolean null true false this super if else for while switch case break continue try catch finally throw throws extends implements interface enum await async yield var let const with using namespace template operator sizeof').split(' '));
const scalar = new Set(['boolean', 'int32', 'int64', 'float64', 'string', 'null', 'void']);
export function identifier(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value) || value.startsWith('__') || forbidden.has(value)) throw new ContractError('Invalid or reserved identifier');
}
export function plain(value: unknown): asserts value is Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new ContractError('Expected a plain object');
}
export function keys(value: Record<string, unknown>, allowed: string[]) {
    if (Object.keys(value).some((key) => !allowed.includes(key))) throw new ContractError('Unknown contract field');
}
export function codecLimits(overrides: Partial<CodecLimits> = {}): CodecLimits {
    plain(overrides);
    keys(overrides, Object.keys(DEFAULT_CODEC_LIMITS));
    const limits = { ...DEFAULT_CODEC_LIMITS, ...overrides };
    for (const key of Object.keys(limits) as (keyof CodecLimits)[]) {
        if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > DEFAULT_CODEC_LIMITS[key]) throw new ContractError(`Invalid codec limit ${key}`);
    }
    return limits;
}
export function validateType(type: unknown, depth = 0, allowVoid = false): asserts type is TypeSpec {
    if (depth > 16) throw new ContractError('Type nesting exceeds 16');
    if (typeof type === 'string') {
        if (!scalar.has(type) || (type === 'void' && !allowVoid)) throw new ContractError('Unsupported scalar type');
        return;
    }
    plain(type);
    if (type.kind === 'nullable') {
        keys(type, ['kind', 'value']);
        validateType(type.value, depth + 1);
    } else if (['array', 'linked_list', 'binary_tree'].includes(type.kind)) {
        keys(type, ['kind', 'items']);
        validateType(type.items, depth + 1);
        if (type.kind !== 'array' && (type.items === 'null' || (typeof type.items === 'object' && type.items.kind === 'nullable'))) throw new ContractError('Node values cannot be nullable');
    } else if (type.kind === 'record') {
        keys(type, ['kind', 'fields']);
        plain(type.fields);
        if (Object.keys(type.fields).length > 128) throw new ContractError('Too many record fields');
        for (const [name, child] of Object.entries(type.fields)) { identifier(name); validateType(child, depth + 1); }
    } else throw new ContractError('Unsupported compound type');
}
function parameters(value: unknown): asserts value is Parameter[] {
    if (!Array.isArray(value) || value.length > 64) throw new ContractError('Expected bounded parameters');
    const names = new Set<string>();
    for (const p of value) {
        plain(p); keys(p, ['name', 'type']); identifier(p.name); validateType(p.type);
        if (names.has(p.name)) throw new ContractError('Duplicate parameter');
        names.add(p.name);
    }
}
export function validateAlgorithmSpec(value: unknown): AlgorithmSpec {
    plain(value);
    keys(value, ['version', 'mode', 'invocation', 'parameters', 'returns', 'className', 'constructorParameters', 'methods', 'mutation', 'comparison', 'limits']);
    if (value.version !== 1 || !['stdin_stdout', 'function', 'class_sequence'].includes(value.mode)) throw new ContractError('Unsupported algorithm version or mode');
    codecLimits(value.limits);
    plain(value.comparison);
    keys(value.comparison, ['kind', 'absolute', 'relative', 'signedZero', 'checkerId']);
    if (!['exact', 'numeric', 'property', 'tokens'].includes(value.comparison.kind)) throw new ContractError('Unsupported comparator');
    if (value.comparison.kind === 'numeric') {
        for (const field of ['absolute', 'relative']) if (!Number.isFinite(value.comparison[field]) || value.comparison[field] < 0 || value.comparison[field] > 1) throw new ContractError('Invalid numeric tolerance');
        if (value.comparison.signedZero !== undefined && !['equal', 'distinct'].includes(value.comparison.signedZero)) throw new ContractError('Invalid signed zero policy');
    }
    if (value.comparison.kind === 'property' && value.comparison.checkerId !== 'pair-indices-v1') throw new ContractError('Unknown trusted property checker');
    if (value.mode === 'stdin_stdout') {
        if (!['exact', 'tokens', 'numeric'].includes(value.comparison.kind)) throw new ContractError('Unsupported stdio comparator');
        if (['invocation', 'parameters', 'returns', 'className', 'constructorParameters', 'methods', 'mutation'].some((key) => value[key] !== undefined)) throw new ContractError('Structured fields are not valid for stdio');
        return structuredClone(value) as AlgorithmSpec;
    }
    if (value.comparison.kind === 'tokens') throw new ContractError('Token comparison is only valid for stdio');
    if (value.mode === 'function') {
        if (value.className !== undefined || value.constructorParameters !== undefined || value.methods !== undefined) throw new ContractError('Class fields are invalid for function');
        parameters(value.parameters); validateType(value.returns, 0, true); plain(value.invocation);
        keys(value.invocation, ['kind', 'functionName', 'className', 'methodName', 'static']);
        if (value.invocation.kind === 'function') {
            identifier(value.invocation.functionName);
            if (value.invocation.className !== undefined || value.invocation.methodName !== undefined || value.invocation.static !== undefined) throw new ContractError('Invalid free function invocation');
        } else if (value.invocation.kind === 'method') {
            identifier(value.invocation.className); identifier(value.invocation.methodName);
            if (value.invocation.functionName !== undefined || (value.invocation.static !== undefined && typeof value.invocation.static !== 'boolean')) throw new ContractError('Invalid method invocation');
        } else throw new ContractError('Unsupported invocation');
        if (value.mutation) {
            plain(value.mutation); keys(value.mutation, ['kind', 'arguments']);
            if (!['none', 'arguments', 'both'].includes(value.mutation.kind) || !Array.isArray(value.mutation.arguments)) throw new ContractError('Invalid mutation policy');
            if (new Set(value.mutation.arguments).size !== value.mutation.arguments.length || [...value.mutation.arguments].some((i) => !Number.isInteger(i) || i < 0 || i >= value.parameters.length)) throw new ContractError('Invalid mutation indexes');
            if (value.mutation.kind === 'none' && value.mutation.arguments.length) throw new ContractError('No mutation cannot select arguments');
            if (value.mutation.kind !== 'none' && !value.mutation.arguments.length) throw new ContractError('Mutation must select arguments');
        }
    } else {
        if (value.invocation !== undefined || value.parameters !== undefined || value.returns !== undefined || value.mutation !== undefined) throw new ContractError('Function fields are invalid for class sequence');
        identifier(value.className); parameters(value.constructorParameters);
        if (!Array.isArray(value.methods) || !value.methods.length || value.methods.length > 64) throw new ContractError('Expected bounded method list');
        const names = new Set<string>();
        for (const method of value.methods) {
            plain(method); keys(method, ['name', 'parameters', 'returns']); identifier(method.name); parameters(method.parameters); validateType(method.returns, 0, true);
            if (names.has(method.name) || method.name === value.className) throw new ContractError('Duplicate method or constructor name');
            names.add(method.name);
        }
    }
    return structuredClone(value) as AlgorithmSpec;
}

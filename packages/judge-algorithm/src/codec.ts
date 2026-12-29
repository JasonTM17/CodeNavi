import { codecLimits, ContractError, plain, validateType } from './contract.ts';
import type { CodecLimits, TypeSpec } from './types.ts';

export class OutputError extends Error { code = 'INVALID_OUTPUT'; }
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
function validString(value: string, maxBytes: number) {
    if (Buffer.byteLength(value, 'utf8') > maxBytes) throw new OutputError('String limit exceeded');
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(++i);
            if (!(next >= 0xdc00 && next <= 0xdfff)) throw new OutputError('Unpaired Unicode surrogate');
        } else if (code >= 0xdc00 && code <= 0xdfff) throw new OutputError('Unpaired Unicode surrogate');
    }
}

/** Strict bounded parser. JSON.parse alone silently accepts duplicate object keys. */
export function parseBoundedJSON(bytes: string | Uint8Array, overrides: Partial<CodecLimits> = {}): unknown {
    const limits = codecLimits(overrides);
    const buffer = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes);
    if (buffer.byteLength > limits.maxBytes) throw new OutputError('Output byte limit exceeded');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { throw new OutputError('Invalid UTF-8'); }
    let offset = 0; let elements = 0;
    function space() { while (offset < text.length && /[\t\n\r ]/.test(text[offset])) offset++; }
    function string(): string {
        const start = offset++;
        while (offset < text.length) {
            const c = text[offset++];
            if (c === '\\') { offset++; continue; }
            if (c === '"') {
                let value;
                try { value = JSON.parse(text.slice(start, offset)); } catch { throw new OutputError('Invalid JSON string'); }
                validString(value, limits.maxStringBytes); return value;
            }
        }
        throw new OutputError('Unterminated JSON string');
    }
    function read(depth: number): unknown {
        if (++elements > limits.maxElements || depth > limits.maxDepth) throw new OutputError('JSON complexity limit exceeded');
        space(); const c = text[offset];
        if (c === '"') return string();
        if (c === '[') {
            offset++; space(); const result: unknown[] = [];
            if (text[offset] === ']') { offset++; return result; }
            while (true) {
                result.push(read(depth + 1)); space();
                const end = text[offset++];
                if (end === ']') return result;
                if (end !== ',') throw new OutputError('Invalid JSON array');
            }
        }
        if (c === '{') {
            offset++; space(); const result = Object.create(null);
            if (text[offset] === '}') { offset++; return result; }
            while (true) {
                space(); if (text[offset] !== '"') throw new OutputError('Invalid object key');
                const key = string();
                if (Object.hasOwn(result, key)) throw new OutputError('Duplicate JSON key');
                space(); if (text[offset++] !== ':') throw new OutputError('Missing JSON colon');
                result[key] = read(depth + 1); space();
                const end = text[offset++];
                if (end === '}') return result;
                if (end !== ',') throw new OutputError('Invalid JSON object');
            }
        }
        for (const [word, value] of [['true', true], ['false', false], ['null', null]] as const) {
            if (text.startsWith(word, offset)) { offset += word.length; return value; }
        }
        JSON_NUMBER.lastIndex = offset;
        const match = JSON_NUMBER.exec(text);
        if (!match) throw new OutputError('Invalid JSON value');
        offset = JSON_NUMBER.lastIndex;
        const number = Number(match[0]);
        if (!Number.isFinite(number)) throw new OutputError('Non-finite JSON number');
        return number;
    }
    const value = read(0); space();
    if (offset !== text.length) throw new OutputError('Extra data after JSON result');
    return value;
}

/** Validate and canonicalize a value according to its declared wire type. */
export function validateTyped(value: unknown, type: TypeSpec, overrides: Partial<CodecLimits> = {}): any {
    validateType(type, 0, true);
    const limits = codecLimits(overrides); let nodes = 0; let bytes = 0;
    const active = new WeakSet<object>();
    function check(v: any, t: TypeSpec, depth: number): any {
        if (++nodes > limits.maxElements || depth > limits.maxDepth) throw new OutputError('Typed value complexity limit exceeded');
        bytes += 4;
        if (bytes > limits.maxBytes) throw new OutputError('Typed value byte budget exceeded');
        if (typeof t === 'string') {
            if (t === 'null' || t === 'void') { if (v !== null) throw new OutputError('Expected null'); return null; }
            if (t === 'boolean') { if (typeof v !== 'boolean') throw new OutputError('Expected boolean'); return v; }
            if (t === 'string') { if (typeof v !== 'string') throw new OutputError('Expected string'); validString(v, limits.maxStringBytes); bytes += Buffer.byteLength(v); if (bytes > limits.maxBytes) throw new OutputError('Typed value byte budget exceeded'); return v; }
            if (t === 'int32') { if (!Number.isInteger(v) || v < -2147483648 || v > 2147483647) throw new OutputError('Expected int32'); return v === 0 ? 0 : v; }
            if (t === 'float64') { if (typeof v !== 'number' || !Number.isFinite(v)) throw new OutputError('Expected finite float'); return v; }
            if (t === 'int64') {
                try { plain(v); } catch { throw new OutputError('Expected tagged int64'); }
                if (Object.keys(v).length !== 1 || typeof v.$int64 !== 'string' || v.$int64.length > 20 || !/^-?(?:0|[1-9]\d*)$/.test(v.$int64) || v.$int64 === '-0') throw new OutputError('Invalid int64 encoding');
                const n = BigInt(v.$int64);
                if (n < INT64_MIN || n > INT64_MAX) throw new OutputError('int64 out of range');
                return { $int64: n.toString() };
            }
        }
        if (typeof t === 'string') throw new ContractError('Unknown type');
        if (t.kind === 'nullable') return v === null ? null : check(v, t.value, depth + 1);
        if (!v || typeof v !== 'object') throw new OutputError('Expected structured value');
        if (active.has(v)) throw new OutputError('Cyclic value');
        active.add(v);
        try {
            if (t.kind === 'record') {
                try { plain(v); } catch { throw new OutputError('Expected record'); }
                const fields = Object.keys(t.fields);
                if (Object.keys(v).length !== fields.length || fields.some((k) => !Object.hasOwn(v, k))) throw new OutputError('Record fields differ');
                const result: Record<string, unknown> = {};
                for (const name of fields) result[name] = check(v[name], t.fields[name], depth + 1);
                return result;
            }
            if (!Array.isArray(v) || v.length > limits.maxElements) throw new OutputError('Expected bounded array');
            for (let index = 0; index < v.length; index++) if (!Object.hasOwn(v, index)) throw new OutputError('Sparse array');
            if (t.kind === 'binary_tree') {
                if (!v.length) return [];
                if (v[0] === null) throw new OutputError('Empty tree must be an empty array');
                let available = 1;
                const result = v.map((item) => {
                    if (available-- <= 0) throw new OutputError('Orphan tree node');
                    if (item === null) return null;
                    available += 2; return check(item, t.items, depth + 1);
                });
                while (result.length && result[result.length - 1] === null) result.pop();
                return result;
            }
            return v.map((item, index) => { if (!Object.hasOwn(v, index)) throw new OutputError('Sparse array'); return check(item, t.items, depth + 1); });
        } finally { active.delete(v); }
    }
    return check(value, type, 0);
}

/** JSON wire encoder with explicit IEEE signed-zero preservation. */
export function stringifyWire(value: unknown, overrides: Partial<CodecLimits> = {}): string {
    const limits = codecLimits(overrides); let elements = 0;
    const active = new WeakSet<object>();
    function encode(v: any, depth: number): string {
        if (++elements > limits.maxElements || depth > limits.maxDepth) throw new OutputError('JSON complexity limit exceeded');
        if (v === null) return 'null';
        if (typeof v === 'number') { if (!Number.isFinite(v)) throw new OutputError('Non-finite number'); return Object.is(v, -0) ? '-0.0' : String(v); }
        if (typeof v === 'boolean') return String(v);
        if (typeof v === 'string') { validString(v, limits.maxStringBytes); return JSON.stringify(v); }
        if (typeof v !== 'object' || active.has(v)) throw new OutputError('Unsupported or cyclic wire value');
        active.add(v);
        try {
            let result: string;
            if (Array.isArray(v)) {
                const values: string[] = [];
                for (let i = 0; i < v.length; i++) { if (!Object.hasOwn(v, i)) throw new OutputError('Sparse array'); values.push(encode(v[i], depth + 1)); }
                result = `[${values.join(',')}]`;
            } else {
                plain(v);
                result = `{${Object.keys(v).map((key) => `${JSON.stringify(key)}:${encode(v[key], depth + 1)}`).join(',')}}`;
            }
            if (Buffer.byteLength(result) > limits.maxBytes) throw new OutputError('Wire byte limit exceeded');
            return result;
        } finally { active.delete(v); }
    }
    const encoded = encode(value, 0);
    if (Buffer.byteLength(encoded) > limits.maxBytes) throw new OutputError('Wire byte limit exceeded');
    return encoded;
}

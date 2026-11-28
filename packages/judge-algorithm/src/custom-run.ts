import { codecLimits, plain, validateAlgorithmSpec } from './contract.ts';
import { OutputError, stringifyWire } from './codec.ts';
import { decodeStructuredResult, validateInput } from './checker.ts';
import type { AlgorithmRunOutput, AlgorithmSpec, RunOutputText } from './types.ts';

export const CUSTOM_RUN_LIMITS = Object.freeze({ inputBytes: 65536, stdoutBytes: 16384, resultBytes: 32768, previewBytes: 65536 });
const MAX_CAPTURE_BYTES = 1048576;

export class CustomInputError extends Error {
    readonly code = 'INVALID_CUSTOM_INPUT';
    constructor() { super('Custom input does not satisfy the bounded problem contract'); }
}

/** Admission and dispatch use the same typed, bounded normalization. No code runs here. */
export function validateCustomInput(specValue: AlgorithmSpec, input: unknown): unknown {
    try {
        const spec = validateAlgorithmSpec(specValue);
        const limits = codecLimits(spec.limits);
        // Check the whole request value, including argument/operation framing and
        // JSON escaping, before normalization can remove redundant tree nulls.
        stringifyWire(input, { ...limits, maxBytes: Math.min(CUSTOM_RUN_LIMITS.inputBytes, limits.maxBytes) });
        return validateInput(spec, input);
    } catch { throw new CustomInputError(); }
}

function utf8(value: string | Uint8Array, maxBytes: number): string {
    if (typeof value === 'string') {
        if (!value.isWellFormed() || Buffer.byteLength(value) > maxBytes) throw new OutputError('Invalid or oversized UTF-8 output');
        return value;
    }
    if (!(value instanceof Uint8Array) || value.byteLength > maxBytes) throw new OutputError('Invalid output bytes');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(value); }
    catch { throw new OutputError('Invalid UTF-8 output'); }
}

function prefix(text: string, maxBytes: number): string {
    const bytes = Buffer.from(text, 'utf8');
    let end = Math.min(bytes.length, maxBytes);
    while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    return bytes.subarray(0, end).toString('utf8');
}

function preview(text: string, maximum: number): RunOutputText {
    const bytes = Buffer.byteLength(text);
    const displayed = prefix(text, maximum);
    return { text: displayed, bytes, truncated: Buffer.byteLength(displayed) < bytes };
}

function encodedBytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value)); }

/** Explicit custom-only display projector. A caller still has to bind it to a
 * persisted owner-authorized custom Run; this function grants no visibility. */
export function projectCustomRunOutput(specValue: AlgorithmSpec, inputValue: unknown, output: { stdout: string | Uint8Array; actual?: string | Uint8Array }): AlgorithmRunOutput {
    const spec = validateAlgorithmSpec(specValue);
    const input = validateCustomInput(spec, inputValue);
    const stdout = utf8(output.stdout, spec.mode === 'stdin_stdout' ? codecLimits(spec.limits).maxBytes : MAX_CAPTURE_BYTES);
    const result: AlgorithmRunOutput = { stdout: preview(stdout, CUSTOM_RUN_LIMITS.stdoutBytes) };
    if (spec.mode !== 'stdin_stdout') {
        if (output.actual === undefined) throw new OutputError('Missing structured result');
        const value = decodeStructuredResult(spec, input, output.actual);
        result.result = preview(stringifyWire(value, spec.limits), CUSTOM_RUN_LIMITS.resultBytes);
    }
    // A string of control characters can expand sixfold when embedded in JSON.
    // Enforce the escaped envelope budget too, preserving structured output in
    // preference to debug stdout when both need truncation.
    for (const field of ['stdout', 'result'] as const) {
        const item = result[field];
        if (!item || encodedBytes(result) <= CUSTOM_RUN_LIMITS.previewBytes) continue;
        const original = item.text;
        let low = 0; let high = Buffer.byteLength(original);
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            item.text = prefix(original, mid); item.truncated = Buffer.byteLength(item.text) < item.bytes;
            if (encodedBytes(result) <= CUSTOM_RUN_LIMITS.previewBytes) low = mid;
            else high = mid - 1;
        }
        item.text = prefix(original, low); item.truncated = Buffer.byteLength(item.text) < item.bytes;
    }
    return sanitizeCustomRunOutput(result);
}

/** Finalizers independently reconstruct a bounded public DTO; unknown fields,
 * false byte counts and inconsistent truncation flags fail closed. */
export function sanitizeCustomRunOutput(value: unknown): AlgorithmRunOutput {
    plain(value);
    if (!Object.hasOwn(value, 'stdout') || Object.keys(value).some(key => !['stdout', 'result'].includes(key))) throw new OutputError('Invalid custom output projection');
    const text = (raw: unknown, maximum: number): RunOutputText => {
        plain(raw);
        if (Object.keys(raw).length !== 3 || Object.keys(raw).some(key => !['text', 'bytes', 'truncated'].includes(key))
            || typeof raw.text !== 'string' || !raw.text.isWellFormed() || Buffer.byteLength(raw.text) > maximum
            || !Number.isSafeInteger(raw.bytes) || raw.bytes < 0 || raw.bytes > MAX_CAPTURE_BYTES || typeof raw.truncated !== 'boolean') throw new OutputError('Invalid custom text projection');
        const size = Buffer.byteLength(raw.text);
        if (raw.bytes < size || raw.truncated !== (raw.bytes > size)) throw new OutputError('Inconsistent custom output truncation');
        return { text: raw.text, bytes: raw.bytes, truncated: raw.truncated };
    };
    const result: AlgorithmRunOutput = { stdout: text(value.stdout, CUSTOM_RUN_LIMITS.stdoutBytes) };
    if (Object.hasOwn(value, 'result')) result.result = text(value.result, CUSTOM_RUN_LIMITS.resultBytes);
    if (encodedBytes(result) > CUSTOM_RUN_LIMITS.previewBytes) throw new OutputError('Custom output projection exceeds response budget');
    return result;
}

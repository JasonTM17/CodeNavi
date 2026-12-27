import type { IncomingMessage } from 'node:http';
import { fail } from '../contracts/errors.ts';

/** Inbound HTTP request primitives shared by every transport surface. */
export function parseCookies(header?: string): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!header) return cookies;
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        try {
            cookies[key] = decodeURIComponent(val);
        } catch {
            cookies[key] = val;
        }
    }
    return cookies;
}

export async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<any> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > maxBytes) fail('PAYLOAD_TOO_LARGE', 413);
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text.trim()) return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        fail('INVALID_JSON', 400);
    }
    // `null` parses successfully but is not an object body; treating it as one
    // would surface a TypeError as a 500 from every controller that reads a field.
    if (parsed === null) fail('INVALID_JSON', 400);
    return parsed;
}

export function positiveInt(value: unknown, name: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) fail(`INVALID_${name}`, 400);
    return n;
}

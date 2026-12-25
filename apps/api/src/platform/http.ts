import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { ContractError } from '@codenavi/contracts';
import { fail, isDomainError } from './errors.ts';

const require = createRequire(import.meta.url);
const domain = require('../domain/validation.cjs');

/**
 * Transport primitives shared by every context's HTTP surface. Nothing here
 * knows about a business context: a lifted service reuses these helpers and
 * swaps in its own route module.
 */

export const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
};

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
    try {
        return JSON.parse(text);
    } catch {
        fail('INVALID_JSON', 400);
    }
}

export function positiveInt(value: unknown, name: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) fail(`INVALID_${name}`, 400);
    return n;
}

export function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
    const encoded = domain.apiJson(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...extraHeaders,
    });
    res.end(encoded);
}

export function sendError(
    res: ServerResponse,
    error: any,
    extraHeaders: Record<string, string> = {},
    options: { requestId?: string } = {},
): { status: number; code: string } {
    const known = isDomainError(error) || error instanceof ContractError;
    const status = known
        ? (error as any).status || 400
        : Number.isSafeInteger(error?.status) && error.status >= 400 && error.status < 500
          ? error.status
          : [400, 401, 403, 404, 409, 413, 415, 422, 429].includes(Number(error?.code))
            ? Number(error.code)
            : 500;
    const code = known
        ? (error as any).code
        : status === 500
          ? 'INTERNAL_ERROR'
          : typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
            ? error.code
            : 'ACCESS_DENIED';
    const payload = options.requestId ? { error: { code, requestId: options.requestId } } : { error: { code } };
    sendJson(res, status, payload, extraHeaders);
    return { status, code };
}

export function staticSecurityHeaders(options: { hsts?: boolean } = {}) {
    return {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        ...(options.hsts ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    };
}

export async function serveStaticFile(
    res: ServerResponse,
    filePath: string,
    cacheControl: string,
    options: { hsts?: boolean } = {},
) {
    try {
        const content = await readFile(filePath);
        const ext = extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': cacheControl,
            ...staticSecurityHeaders(options),
        });
        res.end(content);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
    }
}

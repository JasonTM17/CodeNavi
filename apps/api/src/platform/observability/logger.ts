import { SAFE_METRIC_CODE } from './routing.ts';

/** Structured NDJSON logging with recursive secret redaction and circular-reference guards. */

const MAX_REDACT_DEPTH = 6;
const MAX_STRING_LEN = 1000;

const SENSITIVE_KEY_PATTERN =
    /^(?:password|passwd|passphrase|secret|token|authorization|cookie|set-cookie|csrf|x-codenavi-csrf|apikey|api_key|dsn|credential|credentials|privatekey|private_key|sessionsecret|session_secret|clientsecret|client_secret|smtpurl|smtp_url|mongourl|mongo_url|idtoken|id_token|accesstoken|access_token|refreshtoken|refresh_token|authorizationcode|oauthcode|authcode|metricstoken|metrics_token)$/i;

const SENSITIVE_VALUE_PATTERNS: Array<[RegExp, string]> = [
    [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
    [/\bmongodb(?:\+srv)?:\/\/[^/\s:@]+:[^@\s/]+@/gi, 'mongodb://[REDACTED]@'],
    [/\bsmtps?:\/\/[^/\s:@]+:[^@\s/]+@/gi, 'smtp://[REDACTED]@'],
    [/((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)([^\s&;,'"]+)/gi, '$1[REDACTED]'],
];

function redactString(value: string): string {
    let out = value.length > MAX_STRING_LEN ? `${value.slice(0, MAX_STRING_LEN)}...[TRUNCATED]` : value;
    for (const [pattern, replacement] of SENSITIVE_VALUE_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactString(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'object') return String(value);
    if (seen.has(value)) return '[CIRCULAR]';
    if (depth >= MAX_REDACT_DEPTH) return '[MAX_DEPTH]';
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) {
        seen.add(value);
        const err = value as Error & { code?: unknown; status?: unknown };
        const safe: Record<string, unknown> = { name: err.name || 'Error' };
        if (typeof err.code === 'string' && SAFE_METRIC_CODE.test(err.code)) safe.code = err.code;
        if (typeof err.status === 'number' && Number.isSafeInteger(err.status)) safe.status = err.status;
        if (typeof err.message === 'string') safe.message = redactString(err.message);
        return safe;
    }
    seen.add(value);
    if (Array.isArray(value)) {
        return value.slice(0, 50).map((item) => sanitizeValue(item, seen, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
            out[key] = '[REDACTED]';
        } else {
            out[key] = sanitizeValue(entry, seen, depth + 1);
        }
    }
    return out;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLoggerOptions {
    service?: string;
    role?: string;
    sink?: (line: string, level: LogLevel) => void;
    now?: () => Date;
}

let logStreamsGuarded = false;

/** Logging is fail-open: a closed stdout/stderr pipe must never crash the API process. */
function guardLogStreams() {
    if (logStreamsGuarded) return;
    logStreamsGuarded = true;
    process.stdout.on('error', () => {});
    process.stderr.on('error', () => {});
}

/** Single-line NDJSON logger with recursive secret redaction and circular-ref guards. */
export class StructuredLogger {
    private readonly service: string;
    private readonly role?: string;
    private readonly sink: (line: string, level: LogLevel) => void;
    private readonly now: () => Date;

    constructor(options: StructuredLoggerOptions = {}) {
        this.service = options.service || 'codenavi-api';
        this.role = options.role;
        this.now = options.now || (() => new Date());
        this.sink =
            options.sink ||
            ((line, level) => {
                guardLogStreams();
                const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout;
                try {
                    stream.write(`${line}\n`);
                } catch {
                    /* stdout/stderr closed: logging is best-effort and must not affect serving */
                }
            });
    }

    log(level: LogLevel, event: string, fields: Record<string, unknown> = {}) {
        const seen = new WeakSet<object>();
        const payload = sanitizeValue(fields, seen, 0) as Record<string, unknown>;
        const record: Record<string, unknown> = {
            ts: this.now().toISOString(),
            level,
            service: this.service,
            ...(this.role ? { role: this.role } : {}),
            event,
            ...payload,
        };
        this.sink(JSON.stringify(record), level);
    }

    debug(event: string, fields?: Record<string, unknown>) {
        this.log('debug', event, fields);
    }

    info(event: string, fields?: Record<string, unknown>) {
        this.log('info', event, fields);
    }

    warn(event: string, fields?: Record<string, unknown>) {
        this.log('warn', event, fields);
    }

    error(event: string, fields?: Record<string, unknown>) {
        this.log('error', event, fields);
    }
}

export function createNoopLogger(): StructuredLogger {
    return new StructuredLogger({ sink: () => undefined });
}

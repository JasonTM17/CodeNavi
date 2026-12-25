import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/**
 * Pure leaf observability primitives shared by the HTTP edge and worker tier.
 * Intentionally depends only on Node built-ins so ADR 0009 keeps `platform/`
 * free of context, transport, or composition-root imports.
 */

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
const SAFE_METRIC_CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_SERIES_PER_METRIC = 2000;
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

const EXACT_ROUTES = new Set([
    '/',
    '/healthz',
    '/readyz',
    '/metrics',
    '/codenavi',
    '/codenavi/',
    '/codenavi/contests',
    '/codenavi/contests/',
    '/codenavi/leaderboard',
    '/codenavi/author',
    '/codenavi/history',
    '/codenavi/account',
    '/codenavi/game',
    '/codenavi/api/v1/openapi.json',
    '/codenavi/api/v1/session',
    '/codenavi/api/v1/capabilities',
    '/codenavi/api/v1/leaderboard',
    '/codenavi/api/v1/problems',
    '/codenavi/api/v1/submissions',
    '/codenavi/api/v1/runs',
    '/codenavi/api/v1/contests',
    '/codenavi/api/v1/authoring/problems',
    '/codenavi/api/v1/admin/audit',
    '/codenavi/api/v1/admin/users',
    '/codenavi/api/v1/admin/operations',
    '/codenavi/api/v1/game/profile',
    '/codenavi/api/v1/game/map',
    '/codenavi/api/v1/game/runs',
    '/codenavi/api/v1/game/hints',
    '/codenavi/api/v1/auth/register',
    '/codenavi/api/v1/auth/login',
    '/codenavi/api/v1/auth/logout',
    '/codenavi/api/v1/auth/password/change',
    '/codenavi/api/v1/auth/password/forgot',
    '/codenavi/api/v1/auth/password/reset',
    '/codenavi/api/v1/auth/email/status',
    '/codenavi/api/v1/auth/email/update',
    '/codenavi/api/v1/auth/email/verify/request',
    '/codenavi/api/v1/auth/email/verify',
    '/codenavi/api/v1/auth/oidc/providers',
    '/codenavi/api/v1/dev/outbox',
    '/codenavi/api/v1/dev/role',
]);

const ROUTE_TEMPLATES: Array<[RegExp, string]> = [
    [/^\/codenavi\/api\/v1\/problems\/[^/]+\/bookmark$/, '/codenavi/api/v1/problems/:pid/bookmark'],
    [/^\/codenavi\/api\/v1\/problems\/[^/]+$/, '/codenavi/api/v1/problems/:pid'],
    [/^\/codenavi\/api\/v1\/submissions\/[^/]+\/cancel$/, '/codenavi/api/v1/submissions/:rid/cancel'],
    [/^\/codenavi\/api\/v1\/submissions\/[^/]+$/, '/codenavi/api/v1/submissions/:rid'],
    [/^\/codenavi\/api\/v1\/admin\/submissions\/[^/]+\/rejudge$/, '/codenavi/api/v1/admin/submissions/:rid/rejudge'],
    [/^\/codenavi\/api\/v1\/admin\/users\/[^/]+\/status$/, '/codenavi/api/v1/admin/users/:uid/status'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/clarifications\/[^/]+\/answer$/, '/codenavi/api/v1/contests/:cid/clarifications/:clarId/answer'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/clarifications$/, '/codenavi/api/v1/contests/:cid/clarifications'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/register$/, '/codenavi/api/v1/contests/:cid/register'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/scoreboard$/, '/codenavi/api/v1/contests/:cid/scoreboard'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+\/archive$/, '/codenavi/api/v1/contests/:cid/archive'],
    [/^\/codenavi\/api\/v1\/contests\/[^/]+$/, '/codenavi/api/v1/contests/:cid'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/revisions\/[^/]+\/(validate|publish|archive|export|preview)$/, '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/$1'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/revisions\/[^/]+$/, '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid'],
    [/^\/codenavi\/api\/v1\/authoring\/problems\/[^/]+\/(revisions|import)$/, '/codenavi/api/v1/authoring/problems/:pid/$1'],
    [/^\/codenavi\/api\/v1\/auth\/oidc\/[^/]+\/(start|callback)$/, '/codenavi/api/v1/auth/oidc/:provider/$1'],
    [/^\/codenavi\/game\/level\/[^/]+$/, '/codenavi/game/level/:id'],
    [/^\/codenavi\/problems\/[^/]+$/, '/codenavi/problems/:pid'],
    [/^\/codenavi\/contests\/[^/]+$/, '/codenavi/contests/:cid'],
    [/^\/codenavi\/src\/.+$/, '/codenavi/src/*'],
    [/^\/codenavi\/assets\/.+$/, '/codenavi/assets/*'],
];

/**
 * Accept a safe upstream correlation id when provided, or generate a 16-hex id
 * matching the established `X-Request-Id` contract.
 */
export function resolveRequestId(header?: string | string[]): string {
    const raw = Array.isArray(header) ? header[0] : header;
    if (typeof raw === 'string') {
        const candidate = raw.trim();
        if (REQUEST_ID_PATTERN.test(candidate)) return candidate;
    }
    return randomBytes(8).toString('hex');
}

/** Collapse dynamic IDs and unknown paths to bounded Prometheus/log templates. */
export function normalizeRouteTemplate(pathname: string): string {
    if (EXACT_ROUTES.has(pathname)) return pathname;
    for (const [pattern, template] of ROUTE_TEMPLATES) {
        if (pattern.test(pathname)) return pathname.replace(pattern, template);
    }
    return '/__unmatched__';
}

export function sanitizeMetricCode(code?: string): string {
    if (typeof code === 'string' && SAFE_METRIC_CODE.test(code)) return code;
    return 'OTHER';
}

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

function escapeLabelValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatLabels(labels: Record<string, string>): string {
    const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
    if (!entries.length) return '';
    return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',')}}`;
}

interface CounterSpec {
    help: string;
    series: Map<string, { labels: Record<string, string>; value: number }>;
}

interface GaugeSpec {
    help: string;
    series: Map<string, { labels: Record<string, string>; value: number }>;
}

interface HistogramBucketState {
    labels: Record<string, string>;
    counts: number[];
    sum: number;
    count: number;
}

interface HistogramSpec {
    help: string;
    buckets: readonly number[];
    series: Map<string, HistogramBucketState>;
}

const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;
const LOCK_WAIT_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15] as const;

/** Dependency-free Prometheus exposition v0.0.4 registry with bounded label cardinality. */
export class MetricsRegistry {
    private readonly counters = new Map<string, CounterSpec>();
    private readonly gauges = new Map<string, GaugeSpec>();
    private readonly histograms = new Map<string, HistogramSpec>();
    private readonly startedAtMs: number;

    constructor(startedAtMs = Date.now()) {
        this.startedAtMs = startedAtMs;
        this.defineCounter('codenavi_http_requests_total', 'Total HTTP requests handled.');
        this.defineHistogram(
            'codenavi_http_request_duration_seconds',
            'HTTP request duration in seconds.',
            HTTP_DURATION_BUCKETS,
        );
        this.defineCounter('codenavi_http_errors_total', 'Total HTTP error responses grouped by route, status, and code.');
        this.defineGauge('codenavi_http_inflight_requests', 'Currently active HTTP requests.');
        this.defineCounter(
            'codenavi_submission_admissions_total',
            'Submission admission outcomes grouped by outcome and purpose.',
        );
        this.defineHistogram(
            'codenavi_submission_admission_lock_wait_seconds',
            'Wait duration to acquire submission admission locks in seconds.',
            LOCK_WAIT_BUCKETS,
        );
        this.defineCounter(
            'codenavi_submission_verdicts_total',
            'Accepted finalization verdicts grouped by mode, purpose, and verdict.',
        );
        this.defineGauge('codenavi_ready_state', 'Service readiness state (1 ready, 0 not ready or draining).');
        this.defineGauge('codenavi_capabilities_live', 'Live verified executor capabilities advertised in the shared registry.');
        this.defineGauge('codenavi_process_uptime_seconds', 'Process uptime in seconds.');
        this.defineGauge('codenavi_process_resident_memory_bytes', 'Process resident set size in bytes.');
    }

    defineCounter(name: string, help: string) {
        if (!this.counters.has(name)) this.counters.set(name, { help, series: new Map() });
    }

    defineGauge(name: string, help: string) {
        if (!this.gauges.has(name)) this.gauges.set(name, { help, series: new Map() });
    }

    defineHistogram(name: string, help: string, buckets: readonly number[]) {
        if (!this.histograms.has(name)) {
            this.histograms.set(name, { help, buckets, series: new Map() });
        }
    }

    incCounter(name: string, labels: Record<string, string> = {}, delta = 1) {
        const spec = this.counters.get(name);
        if (!spec || !Number.isFinite(delta) || delta < 0) return;
        const key = formatLabels(labels);
        const current = spec.series.get(key);
        if (current) {
            current.value += delta;
            return;
        }
        if (spec.series.size >= MAX_SERIES_PER_METRIC) return;
        spec.series.set(key, { labels: { ...labels }, value: delta });
    }

    setGauge(name: string, value: number, labels: Record<string, string> = {}) {
        const spec = this.gauges.get(name);
        if (!spec || !Number.isFinite(value)) return;
        const key = formatLabels(labels);
        const current = spec.series.get(key);
        if (current) {
            current.value = value;
            return;
        }
        if (spec.series.size >= MAX_SERIES_PER_METRIC) return;
        spec.series.set(key, { labels: { ...labels }, value });
    }

    observeHistogram(name: string, value: number, labels: Record<string, string> = {}) {
        const spec = this.histograms.get(name);
        if (!spec || !Number.isFinite(value) || value < 0) return;
        const key = formatLabels(labels);
        let state = spec.series.get(key);
        if (!state) {
            if (spec.series.size >= MAX_SERIES_PER_METRIC) return;
            state = {
                labels: { ...labels },
                counts: Array(spec.buckets.length).fill(0),
                sum: 0,
                count: 0,
            };
            spec.series.set(key, state);
        }
        state.sum += value;
        state.count += 1;
        for (let i = 0; i < spec.buckets.length; i += 1) {
            if (value <= spec.buckets[i]) state.counts[i] += 1;
        }
    }

    renderPrometheus(): string {
        this.setGauge('codenavi_process_uptime_seconds', Math.max(0, (Date.now() - this.startedAtMs) / 1000));
        this.setGauge('codenavi_process_resident_memory_bytes', process.memoryUsage().rss);
        const lines: string[] = [];

        for (const [name, spec] of [...this.counters.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            lines.push(`# HELP ${name} ${spec.help}`);
            lines.push(`# TYPE ${name} counter`);
            for (const [key, entry] of [...spec.series.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                lines.push(`${name}${key} ${entry.value}`);
            }
        }

        for (const [name, spec] of [...this.gauges.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            lines.push(`# HELP ${name} ${spec.help}`);
            lines.push(`# TYPE ${name} gauge`);
            for (const [key, entry] of [...spec.series.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                lines.push(`${name}${key} ${entry.value}`);
            }
        }

        for (const [name, spec] of [...this.histograms.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            lines.push(`# HELP ${name} ${spec.help}`);
            lines.push(`# TYPE ${name} histogram`);
            for (const [, entry] of [...spec.series.entries()].sort(([a], [b]) => a.localeCompare(b))) {
                for (let i = 0; i < spec.buckets.length; i += 1) {
                    const labels = formatLabels({ ...entry.labels, le: String(spec.buckets[i]) });
                    lines.push(`${name}_bucket${labels} ${entry.counts[i]}`);
                }
                const infLabels = formatLabels({ ...entry.labels, le: '+Inf' });
                lines.push(`${name}_bucket${infLabels} ${entry.count}`);
                const baseLabels = formatLabels(entry.labels);
                lines.push(`${name}_sum${baseLabels} ${entry.sum}`);
                lines.push(`${name}_count${baseLabels} ${entry.count}`);
            }
        }

        return `${lines.join('\n')}\n`;
    }
}

export interface MetricsAuthResult {
    allowed: boolean;
    status: 200 | 401 | 404;
    code?: 'UNAUTHORIZED' | 'ROUTE_NOT_FOUND';
}

function sha256(value: string): Buffer {
    return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Fail-closed metrics guard:
 * - When `metricsToken` is configured, always require a constant-time Bearer token match.
 * - When unset, allow only in `devLocal`; return 404 outside `devLocal`.
 */
export function verifyMetricsAuth(
    req: IncomingMessage,
    options: { devLocal: boolean; metricsToken?: string },
): MetricsAuthResult {
    const token = options.metricsToken;
    if (!token) {
        if (options.devLocal) return { allowed: true, status: 200 };
        return { allowed: false, status: 404, code: 'ROUTE_NOT_FOUND' };
    }
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
        return { allowed: false, status: 401, code: 'UNAUTHORIZED' };
    }
    const presented = header.slice('Bearer '.length).trim();
    if (!presented) return { allowed: false, status: 401, code: 'UNAUTHORIZED' };
    const expectedDigest = sha256(token);
    const actualDigest = sha256(presented);
    if (!timingSafeEqual(expectedDigest, actualDigest)) {
        return { allowed: false, status: 401, code: 'UNAUTHORIZED' };
    }
    return { allowed: true, status: 200 };
}

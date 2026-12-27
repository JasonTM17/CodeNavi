import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** Dependency-free Prometheus registry and fail-closed metrics endpoint authentication. */

const MAX_SERIES_PER_METRIC = 2000;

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

function escapeLabelValue(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatLabels(labels: Record<string, string>): string {
    const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
    if (!entries.length) return '';
    return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',')}}`;
}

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
        // Judge/queue signal families are not registered here. The JudgeMetrics sink
        // has no production emitter yet (O2 wiring is still pending), and exposing
        // HELP/TYPE-only families would let a dashboard read "no data" as healthy.
        // When the worker supplies phase timings, construct JudgeMetrics at the
        // composition root; its constructor defines the families at that point.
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

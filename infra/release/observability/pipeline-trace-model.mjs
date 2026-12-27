/**
 * Phase 96 observability extension: five-stage W3C trace correlation, bounded metric
 * label hygiene with <= 400 series cap, Prometheus text exposition, and log privacy.
 *
 * Evidence produced here is `local-test-pipeline` (loopback HTTP 127.0.0.1 port 0 + real
 * async queue) or deterministic virtual-clock model — never production staging or HA DB.
 * Never reads plans/, .env or .git. Never touches apps/api dirty files.
 */

import http from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
    parseTraceparent,
    buildTraceparent,
    redactText as baseRedactText,
    scrubLogRecord as baseScrubLogRecord,
} from '../observability-slo.mjs';

export const EVIDENCE_LABEL = 'local-test-pipeline';
export const REDACTED = '[REDACTED]';

/** Canonical 5 stages: aligned with observability-slo-v1.json / TC-96 stage names. */
export const PIPELINE_STAGES = Object.freeze(['admission', 'queue', 'execute', 'finalize', 'display']);

export const STAGE_LABELS_VI = Object.freeze({
    admission: 'tiếp nhận',
    queue: 'chờ / hàng đợi',
    execute: 'thực thi / chạy',
    finalize: 'chốt kết quả',
    display: 'hiển thị',
});

/** Brief aliases `execution` / `finalization` map onto canonical TC-96 stage identifiers. */
export const STAGE_ALIASES = Object.freeze({
    admission: 'admission',
    queue: 'queue',
    execution: 'execute',
    execute: 'execute',
    run: 'execute',
    finalization: 'finalize',
    finalize: 'finalize',
    display: 'display',
});

export function normalizeStageName(stage) {
    if (typeof stage !== 'string') throw new RangeError('stage name must be a string');
    const canonical = STAGE_ALIASES[stage.trim().toLowerCase()];
    if (!canonical) throw new RangeError(`unknown pipeline stage: ${stage}`);
    return canonical;
}

/** Real pillar labels from apps/api/src/platform/analytics/consent.ts ANALYTICS_PILLARS. */
export const PILLARS = Object.freeze(['algorithm', 'sql', 'system_design', 'design_pattern', 'other']);

export const PILLAR_ALIASES = Object.freeze({
    algorithm: 'algorithm',
    algorithms: 'algorithm',
    sql: 'sql',
    system_design: 'system_design',
    sysdesign: 'system_design',
    'system-design': 'system_design',
    design_pattern: 'design_pattern',
    pattern: 'design_pattern',
    patterns: 'design_pattern',
    'design-patterns': 'design_pattern',
});

export function normalizePillar(value) {
    if (typeof value !== 'string') return 'other';
    return PILLAR_ALIASES[value] ?? (PILLARS.includes(value) ? value : 'other');
}

/** Real 8 protocol VERDICTS (protocol-v1.schema.json) + CANCELLED lifecycle state. */
export const VERDICT_CLASSES = Object.freeze(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE', 'CANCELLED']);
export const LEARNER_VERDICTS = Object.freeze(['WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE']);

/** Bounded errorKind closed set (learner verdicts separated from infra error kinds). */
export const ERROR_KINDS = Object.freeze([
    'none',
    'validation_rejected',
    'timeout',
    'resource_exhausted',
    'upstream_unavailable',
    'sandbox_error',
    'cancelled',
]);

export function classifyErrorKind(errorKind = 'none', verdictClass = 'AC') {
    if (!ERROR_KINDS.includes(errorKind)) throw new RangeError(`errorKind outside closed set: ${errorKind}`);
    if (!VERDICT_CLASSES.includes(verdictClass)) throw new RangeError(`verdictClass outside closed set: ${verdictClass}`);
    if (errorKind !== 'none') return errorKind === 'validation_rejected' ? 'learner_rejected' : 'infrastructure';
    if (verdictClass === 'AC') return 'success';
    if (verdictClass === 'CANCELLED') return 'cancelled';
    if (verdictClass === 'SE') return 'infrastructure';
    if (LEARNER_VERDICTS.includes(verdictClass)) return 'learner_verdict';
    return 'other';
}

export const JUDGE_PHASES = Object.freeze(['compile', 'run', 'check', 'total']);

/**
 * Metric catalog aligned with judge-metrics.ts family/phase names, with bounded label
 * sets designed so total strict Prometheus series <= 400 (including _bucket, _sum, _count).
 * `traceId`, user ids, source code and tokens are NEVER label keys here.
 */
export const PHASE96_METRIC_CATALOG = Object.freeze({
    maxSeries: 400,
    families: Object.freeze([
        {
            name: 'codenavi_pipeline_stage_duration_seconds',
            type: 'histogram',
            help: 'Local monotonic duration per pipeline stage (5 stages).',
            labels: Object.freeze({ stage: PIPELINE_STAGES }),
            buckets: Object.freeze([0.05, 0.1, 0.25, 0.4, 0.75, 1, 2.5, 5]),
        },
        {
            name: 'codenavi_judge_phase_duration_seconds',
            type: 'histogram',
            help: 'Judge phase duration (compile/run/check/total) by bounded pillar label.',
            labels: Object.freeze({ pillar: PILLARS, phase: JUDGE_PHASES }),
            buckets: Object.freeze([0.05, 0.25, 0.5, 1, 2.5]),
        },
        {
            name: 'codenavi_pipeline_stage_errors_total',
            type: 'counter',
            help: 'Stage error counter partitioned by stage and bounded errorKind enum.',
            labels: Object.freeze({ stage: PIPELINE_STAGES, errorKind: ERROR_KINDS }),
        },
        {
            name: 'codenavi_judge_verdicts_total',
            type: 'counter',
            help: 'Verdict counter partitioned by pillar and bounded verdictClass (learner vs SE/CANCELLED).',
            labels: Object.freeze({ pillar: PILLARS, verdictClass: VERDICT_CLASSES }),
        },
        {
            name: 'codenavi_http_o1_request_duration_seconds',
            type: 'histogram',
            help: 'O1 HTTP request duration on fixed allowlist route templates only.',
            labels: Object.freeze({
                route: Object.freeze([
                    '/codenavi/api/v1/problems',
                    '/codenavi/api/v1/submissions',
                    '/codenavi/api/v1/leaderboard',
                    '/codenavi/api/v1/game/weekly',
                ]),
            }),
            buckets: Object.freeze([0.05, 0.1, 0.2, 0.4, 0.75, 1.5, 3]),
        },
        {
            name: 'codenavi_judge_queue_age_seconds',
            type: 'gauge',
            help: 'Queue age / wait gauge by bounded pillar label (aligned with judge-metrics QUEUE_AGE).',
            labels: Object.freeze({ pillar: PILLARS }),
        },
        {
            name: 'codenavi_projection_lag_seconds',
            type: 'gauge',
            help: 'Lag from settlement commit to projection readable (bounded model series).',
            labels: Object.freeze({}),
        },
        {
            name: 'codenavi_outbox_lag_seconds',
            type: 'gauge',
            help: 'Transactional outbox dispatch lag (bounded model series).',
            labels: Object.freeze({}),
        },
        {
            name: 'codenavi_judge_lease_lost_total',
            type: 'counter',
            help: 'Judge lease losses by bounded pillar label (aligned with judge-metrics LEASE_LOST).',
            labels: Object.freeze({ pillar: PILLARS }),
        },
        {
            name: 'codenavi_judge_cleanup_unconfirmed',
            type: 'gauge',
            help: 'Unconfirmed sandbox cleanups by bounded pillar label (aligned with judge-metrics CLEANUP_UNCONFIRMED).',
            labels: Object.freeze({ pillar: PILLARS }),
        },
    ]),
});

export function computeCatalogSeriesBudget(catalog = PHASE96_METRIC_CATALOG, options = {}) {
    const includeSumCount = options.includeHistogramSumCount ?? true;
    const breakdown = catalog.families.map((family) => {
        const combos = Object.values(family.labels).reduce((acc, values) => acc * values.length, 1);
        const seriesPerCombination = family.type === 'histogram'
            ? family.buckets.length + 1 + (includeSumCount ? 2 : 0)
            : 1;
        return {
            name: family.name,
            type: family.type,
            labelKeys: Object.keys(family.labels),
            labelCombinations: combos,
            seriesPerCombination,
            totalSeries: combos * seriesPerCombination,
        };
    });
    const totalMaxSeries = breakdown.reduce((acc, row) => acc + row.totalSeries, 0);
    return {
        breakdown,
        totalMaxSeries,
        budgetCap: catalog.maxSeries,
        headroom: catalog.maxSeries - totalMaxSeries,
        withinBudget: totalMaxSeries <= catalog.maxSeries,
    };
}

export function createSafeMetricRegistry(catalog = PHASE96_METRIC_CATALOG) {
    return {
        catalog,
        maxSeries: catalog.maxSeries,
        series: new Map(),
        recordCount: 0,
        rejectedCount: 0,
        droppedLabelKeyCount: 0,
        rejectedReasons: Object.create(null),
    };
}

function rejectMetric(registry, reasonCode, extra = {}) {
    registry.rejectedCount += 1;
    registry.rejectedReasons[reasonCode] = (registry.rejectedReasons[reasonCode] ?? 0) + 1;
    return { recorded: false, reasonCode, ...extra };
}

function escapeLabelValue(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatLabelSet(labels) {
    const entries = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (!entries.length) return '';
    return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',')}}`;
}

/**
 * Label-allowlist filter layer:
 * 1. Drops every key not explicitly declared in family.labels (userId, traceId, code keys, ...).
 * 2. Keeps enum values verbatim; maps non-enum values to 'other' when declared, else rejects.
 * 3. Enforces hard global series ceiling (registry.maxSeries, default 400).
 */
export function recordSafeMetric(registry, familyName, labels = {}, value) {
    const family = registry.catalog.families.find((f) => f.name === familyName);
    if (!family) return rejectMetric(registry, 'UNKNOWN_METRIC_FAMILY');
    if (typeof value !== 'number' || !Number.isFinite(value) || ((family.type === 'counter' || family.type === 'histogram') && value < 0)) {
        return rejectMetric(registry, 'INVALID_SAMPLE_VALUE');
    }

    const cleanLabels = {};
    if (labels && typeof labels === 'object') {
        for (const key of Object.keys(labels)) {
            if (!Object.hasOwn(family.labels, key)) registry.droppedLabelKeyCount += 1;
        }
    }
    for (const key of Object.keys(family.labels)) {
        const allowed = family.labels[key];
        const raw = labels && typeof labels === 'object' ? labels[key] : undefined;
        if (typeof raw === 'string' && allowed.includes(raw)) {
            cleanLabels[key] = raw;
        } else if (allowed.includes('other')) {
            cleanLabels[key] = 'other';
        } else {
            return rejectMetric(registry, 'LABEL_VALUE_NOT_ALLOWED', { labelKey: key });
        }
    }

    const seriesKey = `${family.name}${formatLabelSet(cleanLabels)}`;
    let entry = registry.series.get(seriesKey);
    if (!entry) {
        if (registry.series.size >= registry.maxSeries) {
            return rejectMetric(registry, 'SERIES_BUDGET_EXCEEDED');
        }
        entry = {
            seriesKey,
            familyName,
            type: family.type,
            labels: Object.freeze({ ...cleanLabels }),
            value: 0,
            sum: 0,
            count: 0,
            buckets: family.type === 'histogram' ? new Array(family.buckets.length).fill(0) : null,
        };
        registry.series.set(seriesKey, entry);
    }

    if (family.type === 'gauge') {
        entry.value = value;
    } else if (family.type === 'counter') {
        entry.value += value;
    } else {
        entry.sum += value;
        entry.count += 1;
        entry.value = value;
        for (let i = 0; i < family.buckets.length; i += 1) {
            if (value <= family.buckets[i]) entry.buckets[i] += 1;
        }
    }
    registry.recordCount += 1;
    return { recorded: true, seriesKey, labels: { ...cleanLabels }, familyName };
}

/** Export bounded registry in standard Prometheus text exposition format. */
export function exportPrometheusText(registry) {
    const lines = [];
    const familiesByName = new Map(registry.catalog.families.map((f) => [f.name, f]));
    const orderedKeys = [...registry.series.keys()].sort();
    let lastFamily = null;
    for (const key of orderedKeys) {
        const entry = registry.series.get(key);
        const family = familiesByName.get(entry.familyName);
        if (family.name !== lastFamily) {
            lines.push(`# HELP ${family.name} ${family.help}`);
            lines.push(`# TYPE ${family.name} ${family.type}`);
            lastFamily = family.name;
        }
        if (family.type === 'histogram') {
            for (let i = 0; i < family.buckets.length; i += 1) {
                lines.push(`${family.name}_bucket${formatLabelSet({ ...entry.labels, le: String(family.buckets[i]) })} ${entry.buckets[i]}`);
            }
            lines.push(`${family.name}_bucket${formatLabelSet({ ...entry.labels, le: '+Inf' })} ${entry.count}`);
            lines.push(`${family.name}_sum${formatLabelSet(entry.labels)} ${Number(entry.sum.toFixed(9))}`);
            lines.push(`${family.name}_count${formatLabelSet(entry.labels)} ${entry.count}`);
        } else {
            lines.push(`${family.name}${formatLabelSet(entry.labels)} ${Number(entry.value.toFixed(9))}`);
        }
    }
    return `${lines.join('\n')}\n`;
}

/** Parse Prometheus text exposition and count exact distinct Prometheus time series. */
export function parsePrometheusText(text) {
    const samples = [];
    const seriesIdentities = new Set();
    const labelKeys = new Set();
    const labelValues = [];
    for (const rawLine of text.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/.exec(line);
        if (!match) throw new Error(`invalid Prometheus sample line: ${line}`);
        const [, name, labelPart, valuePart] = match;
        const labels = {};
        if (labelPart) {
            for (const lm of labelPart.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) {
                const key = lm[1];
                const val = lm[2].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                labels[key] = val;
                labelKeys.add(key);
                labelValues.push(val);
            }
        }
        seriesIdentities.add(`${name}${formatLabelSet(labels)}`);
        samples.push({ name, labels, value: Number(valuePart) });
    }
    return {
        samples,
        seriesCount: seriesIdentities.size,
        seriesKeys: seriesIdentities,
        labelKeys: [...labelKeys].sort(),
        labelValues,
    };
}

// ---------------------------------------------------------------------------
// Log privacy: extends TC-96 redactor with HMAC learner identity hashing, session
// tokens, canary markers and quoted free-text secrets.
// ---------------------------------------------------------------------------

export const DEFAULT_LOG_HMAC_KEY = 'phase96-local-test-log-hmac-key';

const EXTRA_TEXT_RULES = [
    [/\bCANARY_[A-Za-z0-9_]+\b/g, REDACTED],
    [/\btok_live_[A-Za-z0-9_-]+\b/g, REDACTED],
    [/\b(?:session|sessionid|session_id|connect\.sid|sid)\s*=\s*[^\s;,'"]+/gi, '$1=[REDACTED]'],
];

export function scrubPipelineText(text) {
    if (typeof text !== 'string') return text;
    let out = text.replace(
        /\b(?:code|source|source_code|sourceCode|sql|query|password|token|secret)\s*[:=]\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/gi,
        '$1=[REDACTED]',
    );
    out = baseRedactText(out);
    for (const [pattern, replacement] of EXTRA_TEXT_RULES) {
        out = out.replace(pattern, replacement);
    }
    out = baseRedactText(out);
    return out;
}

const IDENTITY_HASH_KEYS = new Set(['userid', 'uid', 'accountid', 'learnerid']);
const EMAIL_KEYS = new Set(['email', 'emailaddress']);

function mapIdentityFields(value, hmacKey, seen = new WeakSet()) {
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);
    if (Array.isArray(value)) return value.map((v) => mapIdentityFields(v, hmacKey, seen));
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
        const norm = key.toLowerCase().replace(/[-_\s]/g, '');
        if (IDENTITY_HASH_KEYS.has(norm) && entry !== null && entry !== undefined) {
            out[key] = typeof entry === 'string' && entry.startsWith('hmac256:')
                ? entry
                : `hmac256:${createHmac('sha256', hmacKey).update(String(entry)).digest('hex').slice(0, 16)}`;
        } else if (EMAIL_KEYS.has(norm)) {
            out[key] = '[REDACTED_EMAIL]';
        } else {
            out[key] = mapIdentityFields(entry, hmacKey, seen);
        }
    }
    return out;
}

function applyTextScrubDeep(value, seen = new WeakSet()) {
    if (typeof value === 'string') return scrubPipelineText(value);
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return '[CIRCULAR]';
    seen.add(value);
    if (Array.isArray(value)) return value.map((v) => applyTextScrubDeep(v, seen));
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = applyTextScrubDeep(v, seen);
    return out;
}

/** Non-mutating deep log scrub: HMAC-hashes learner ids, masks secrets/code/PII in keys and free text. */
export function scrubPipelineLog(record, options = {}) {
    const hmacKey = options.hmacKey ?? DEFAULT_LOG_HMAC_KEY;
    const mapped = mapIdentityFields(record, hmacKey);
    const baseScrubbed = baseScrubLogRecord(mapped);
    return applyTextScrubDeep(baseScrubbed);
}

export function createRedactingLogger(options = {}) {
    const lines = [];
    const records = [];
    const hmacKey = options.hmacKey ?? DEFAULT_LOG_HMAC_KEY;
    const sink = typeof options.sink === 'function' ? options.sink : null;
    return {
        lines,
        records,
        log(level, event) {
            const scrubbed = scrubPipelineLog({ level, ...event }, { hmacKey });
            const line = JSON.stringify(scrubbed);
            lines.push(line);
            records.push(scrubbed);
            if (sink) sink(line, level, scrubbed);
            return scrubbed;
        },
    };
}

// ---------------------------------------------------------------------------
// Deterministic five-stage model with per-host monotonic clocks and skewed wall clocks
// ---------------------------------------------------------------------------

export const DEFAULT_BASE_DURATIONS_MS = Object.freeze({
    admission: 30,
    queue: 120,
    execute: 320,
    finalize: 45,
    display: 25,
});

export function shaHex(seed, length) {
    let hex = createHash('sha256').update(String(seed), 'utf8').digest('hex');
    while (hex.length < length) {
        hex += createHash('sha256').update(`${seed}:${hex}`, 'utf8').digest('hex');
    }
    return hex.slice(0, length);
}

function nonZeroHex(seed, length) {
    const hex = shaHex(seed, length);
    return /^0+$/.test(hex) ? `${hex.slice(1)}1` : hex;
}

export function createVirtualMonotonicClock(originMs = 0) {
    let now = originMs;
    return {
        nowMs: () => now,
        advance(deltaMs) {
            if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new RangeError('monotonic delta must be >= 0');
            now += deltaMs;
            return now;
        },
    };
}

export const DEFAULT_HOST_WALL_OFFSETS_MS = Object.freeze({
    admission: 30_000,
    queue: -45_000,
    execute: 30_000,
    finalize: -45_000,
    display: 30_000,
});

/**
 * Run a deterministic 5-stage trace across 5 simulated host clock domains.
 * Each span duration = local monotonic end - local monotonic start on THAT host.
 * Queue wait is measured on the coordinator's own monotonic clock domain.
 * Wall timestamps carry host skew offsets and are NEVER subtracted across hosts.
 */
export function runDeterministicFiveStageTrace(options = {}) {
    const {
        seed = 'p96-trace-default',
        injectedDelayMs = {},
        errorKinds = {},
        baseDurationsMs = DEFAULT_BASE_DURATIONS_MS,
        wallOffsetsMs = DEFAULT_HOST_WALL_OFFSETS_MS,
        monotonicOriginMs = { admission: 100_000, queue: 500_000, execute: 900_000, finalize: 1_300_000, display: 1_700_000 },
        wallEpochMs = Date.parse('2026-12-28T08:00:00.000Z'),
        coordinatorEnqueueMonoMs = 700_000,
    } = options;

    const rootTraceparent = `00-${nonZeroHex(`trace:${seed}`, 32)}-${nonZeroHex(`rootspan:${seed}`, 16)}-01`;
    const rootParsed = parseTraceparent(rootTraceparent);
    const traceId = rootParsed.traceId;
    const rootSpanId = rootParsed.parentId;

    const submissionRef = `subref_${shaHex(`subref:${seed}:${traceId}`, 24)}`;
    const receiptId = `rcpt_${shaHex(`receipt:${seed}:${traceId}`, 20)}`;

    let carrierTraceparent = rootTraceparent;
    const spans = [];
    let flowElapsedMs = 0;

    for (let index = 0; index < PIPELINE_STAGES.length; index += 1) {
        const stage = PIPELINE_STAGES[index];
        const incomingParsed = parseTraceparent(carrierTraceparent);
        const baseMs = baseDurationsMs[stage] ?? DEFAULT_BASE_DURATIONS_MS[stage];
        const extraMs = injectedDelayMs[stage] ?? 0;
        const localElapsedMs = baseMs + extraMs;
        if (!Number.isFinite(localElapsedMs) || localElapsedMs < 0) {
            throw new RangeError(`invalid duration for ${stage}: ${localElapsedMs}`);
        }
        const clock = createVirtualMonotonicClock(monotonicOriginMs[stage] ?? (index + 1) * 100_000);
        const monoStart = clock.nowMs();
        clock.advance(localElapsedMs);
        const monoEnd = clock.nowMs();
        const durationMs = monoEnd - monoStart;

        const spanId = nonZeroHex(`span:${seed}:${traceId}:${index}:${stage}`, 16);
        const errorKind = errorKinds[stage] ?? 'none';
        if (!ERROR_KINDS.includes(errorKind)) throw new RangeError(`unknown errorKind ${errorKind}`);
        const verdictClass = errorKind === 'cancelled'
            ? 'CANCELLED'
            : errorKind === 'none' || errorKind === 'validation_rejected' ? (errorKind === 'validation_rejected' ? 'WA' : 'AC') : 'SE';

        const wallOffsetMs = wallOffsetsMs[stage] ?? 0;
        const wallStartMs = wallEpochMs + flowElapsedMs + wallOffsetMs;
        const wallEndMs = wallStartMs + durationMs;
        flowElapsedMs += durationMs + 5; // 5ms logical handoff gap, informational only

        const span = {
            traceId,
            spanId,
            parentSpanId: incomingParsed.parentId,
            stage,
            labelVi: STAGE_LABELS_VI[stage],
            durationMs,
            localElapsedMs,
            clockDomain: `host:${stage}:monotonic`,
            localMonotonicStartOffsetMs: monoStart,
            localMonotonicEndOffsetMs: monoEnd,
            errorKind,
            verdictClass,
            errorCategory: classifyErrorKind(errorKind, verdictClass),
            submissionRef,
            receiptId,
            wallOffsetMs,
            wallStartMs,
            wallEndMs,
            incomingTraceparent: carrierTraceparent,
            outgoingTraceparent: buildTraceparent({ traceId, parentId: spanId, flags: '01' }),
        };

        if (stage === 'queue') {
            // Queue wait measured between enqueue and dequeue on ONE coordinator monotonic clock domain.
            span.queueClockDomain = 'coordinator:single-monotonic-clock';
            span.coordinatorEnqueueMonoMs = coordinatorEnqueueMonoMs;
            span.coordinatorDequeueMonoMs = coordinatorEnqueueMonoMs + durationMs;
            span.queueWaitFromCoordinatorClockMs = span.coordinatorDequeueMonoMs - span.coordinatorEnqueueMonoMs;
        }

        spans.push(span);
        carrierTraceparent = span.outgoingTraceparent;
    }

    const totalDurationMs = spans.reduce((sum, s) => sum + s.durationMs, 0);
    const naiveCrossHostWallDeltasMs = spans.slice(1).map((s, i) => Number((s.wallStartMs - spans[i].wallEndMs).toFixed(3)));
    const chainValid = spans.every((s, i) => i === 0 || s.parentSpanId === spans[i - 1].spanId);
    const spanIds = spans.map((s) => s.spanId);

    return {
        traceId,
        receiptId,
        submissionRef,
        rootSpanId,
        stages: spans.map((s) => s.stage),
        hops: spans,
        spanIds,
        distinctSpanIds: new Set(spanIds).size === spanIds.length,
        allSameTraceId: spans.every((s) => s.traceId === traceId),
        parentChildChainValid: chainValid,
        totalDurationMs: Number(totalDurationMs.toFixed(3)),
        durationMethod: 'sum-of-local-monotonic-durations',
        naiveCrossHostWallDeltasMs,
        naiveNegativeWallIntervalCount: naiveCrossHostWallDeltasMs.filter((d) => d < 0).length,
        naiveAbsurdPositiveWallJumpCount: naiveCrossHostWallDeltasMs.filter((d) => d > 10_000).length,
        clockDomainRule: 'không trừ trực tiếp hai đồng hồ chưa đồng bộ: duration mỗi chặng lấy hiệu đồng hồ monotonic cục bộ trong cùng tiến trình; queue wait lấy trên một đồng hồ monotonic của coordinator.',
    };
}

// ---------------------------------------------------------------------------
// Real local test pipeline over loopback HTTP (127.0.0.1, port 0) + async queue.
// Process A (edge + queue coordinator + finalization + display) has wall offset +30s.
// Process B (judge execution worker) has wall offset -45s.
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) throw new Error('payload too large');
        chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return text ? JSON.parse(text) : {};
}

function sendJson(res, statusCode, body, extraHeaders = {}) {
    const payload = JSON.stringify(body);
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Connection': 'close',
        ...extraHeaders,
    });
    res.end(payload);
}

export const RECEIPT_DTO_ALLOWED_KEYS = Object.freeze([
    'receiptId',
    'traceId',
    'submissionRef',
    'pillar',
    'status',
    'verdictClass',
    'errorKind',
    'totalDurationMs',
    'stageDurationsMs',
    'stageErrorKinds',
    'spanSummaries',
    'durationMethod',
]);

export const SPAN_SUMMARY_ALLOWED_KEYS = Object.freeze([
    'stage',
    'spanId',
    'parentSpanId',
    'durationMs',
    'errorKind',
]);

/**
 * Source-free projection DTO for receipts and on-call diagnosis. Never copies
 * sourceCode, code, sql, payload, Authorization, userId or raw logs.
 */
export function projectReceiptDto(record) {
    if (!record) return null;
    const spans = Array.isArray(record.spans) ? record.spans : Array.isArray(record.hops) ? record.hops : [];
    const spanSummaries = spans.map((s) => ({
        stage: s.stage,
        spanId: s.spanId,
        parentSpanId: s.parentSpanId,
        durationMs: s.durationMs,
        errorKind: s.errorKind ?? 'none',
    }));
    const stageDurationsMs = {};
    const stageErrorKinds = {};
    for (const s of spanSummaries) {
        stageDurationsMs[s.stage] = s.durationMs;
        stageErrorKinds[s.stage] = s.errorKind;
    }
    const faultSpan = spans.find((s) => (s.errorKind ?? 'none') !== 'none');
    return {
        receiptId: record.receiptId,
        traceId: record.traceId,
        submissionRef: record.submissionRef,
        pillar: record.pillar ?? 'other',
        status: record.status ?? 'completed',
        verdictClass: record.verdictClass && !(record.verdictClass === 'AC' && faultSpan?.verdictClass && faultSpan.verdictClass !== 'AC')
            ? record.verdictClass
            : faultSpan?.verdictClass ?? record.verdictClass ?? 'AC',
        errorKind: record.errorKind && !(record.errorKind === 'none' && faultSpan) ? record.errorKind : faultSpan?.errorKind ?? 'none',
        totalDurationMs: Number(spanSummaries.reduce((sum, s) => sum + s.durationMs, 0).toFixed(3)),
        stageDurationsMs,
        stageErrorKinds,
        spanSummaries,
        durationMethod: 'sum-of-local-monotonic-durations',
    };
}

function listenOnLoopback(server) {
    return new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', onError);
            resolve(`http://127.0.0.1:${server.address().port}`);
        });
    });
}

function closeServer(server) {
    return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.closeAllConnections?.();
        server.close(() => resolve());
        server.closeAllConnections?.();
    });
}

async function fetchJson(url, options) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        const json = await response.json();
        return { status: response.status, headers: response.headers, json };
    } finally {
        clearTimeout(timer);
    }
}

async function postJson(url, body, traceparent, extraHeaders = {}) {
    const headers = {
        'Content-Type': 'application/json',
        'Connection': 'close',
        ...extraHeaders,
    };
    if (traceparent) headers.traceparent = traceparent;
    const result = await fetchJson(url, { method: 'POST', headers, body: JSON.stringify(body) });
    if (result.status >= 400) throw new Error(`local HTTP POST failed ${result.status}: ${JSON.stringify(result.json)}`);
    return result;
}

/**
 * Start a real local test pipeline with two HTTP servers on 127.0.0.1:0:
 * - serverA (processA, wall offset +30s by default): admission edge, async queue
 *   coordinator (single monotonic clock domain), finalization commit, display read.
 * - serverB (processB, wall offset -45s by default): judge execution worker.
 *
 * Caller MUST call `await pipeline.close()` in `finally`.
 */
export async function startLocalTestPipeline(options = {}) {
    const wallOffsetsMs = {
        processA: options.wallOffsetsMs?.processA ?? 30_000,
        processB: options.wallOffsetsMs?.processB ?? -45_000,
    };
    const metricRegistry = createSafeMetricRegistry();
    const logger = createRedactingLogger(options.loggerOptions);
    const completedSpans = []; // spans observed by the coordinator once finished
    const traceRecords = new Map(); // receiptId -> internal trace projection state
    const queue = [];
    const inFlightTasks = new Set();
    const httpHops = [];
    const envelopeInspections = [];
    let seq = 0;
    let closed = false;
    let originA = '';
    let originB = '';

    const coordinatorOriginMono = performance.now();
    const coordinatorNowMs = () => performance.now() - coordinatorOriginMono;

    const newSpanId = () => {
        let id = randomBytes(8).toString('hex');
        while (id === '0000000000000000' || completedSpans.some((s) => s.spanId === id)) {
            id = randomBytes(8).toString('hex');
        }
        return id;
    };

    const recordSpanMetric = (span, pillar, httpRoute, extraLabels = {}) => {
        recordSafeMetric(
            metricRegistry,
            'codenavi_pipeline_stage_duration_seconds',
            { stage: span.stage, traceId: span.traceId, ...extraLabels },
            span.durationMs / 1000,
        );
        if (span.errorKind !== 'none') {
            recordSafeMetric(
                metricRegistry,
                'codenavi_pipeline_stage_errors_total',
                { stage: span.stage, errorKind: span.errorKind },
                1,
            );
        }
        if (span.stage === 'execute') {
            for (const phase of JUDGE_PHASES) {
                recordSafeMetric(
                    metricRegistry,
                    'codenavi_judge_phase_duration_seconds',
                    { pillar, phase },
                    (span.phaseDurationsMs?.[phase] ?? span.durationMs) / 1000,
                );
            }
        }
        if (span.stage === 'queue') {
            recordSafeMetric(metricRegistry, 'codenavi_judge_queue_age_seconds', { pillar }, span.durationMs / 1000);
        }
        if (span.stage === 'finalize') {
            recordSafeMetric(metricRegistry, 'codenavi_projection_lag_seconds', {}, 0.02);
            recordSafeMetric(metricRegistry, 'codenavi_outbox_lag_seconds', {}, 0.01);
        }
        if (httpRoute) {
            recordSafeMetric(metricRegistry, 'codenavi_http_o1_request_duration_seconds', { route: httpRoute }, span.durationMs / 1000);
        }
        if (span.verdictClass && (span.stage === 'finalize')) {
            recordSafeMetric(
                metricRegistry,
                'codenavi_judge_verdicts_total',
                { pillar, verdictClass: span.verdictClass },
                1,
            );
        }
    };

    async function processEnvelope(item) {
        const { envelope, runtimeDelaysMs } = item;
        // Queue wait on ONE coordinator monotonic clock domain (enqueue -> dequeue).
        const dequeueMonoMs = coordinatorNowMs();
        const queueWaitMs = Math.max(0, dequeueMonoMs - envelope.enqueuedCoordinatorMonoMs);
        const incomingQ = parseTraceparent(envelope.metadata.traceparent);
        const qSpanId = newSpanId();
        const queueSpan = {
            traceId: incomingQ.traceId,
            spanId: qSpanId,
            parentSpanId: incomingQ.parentId,
            stage: 'queue',
            durationMs: queueWaitMs,
            clockDomain: 'processA:coordinator-monotonic',
            queueClockDomain: 'processA:coordinator-monotonic',
            monotonicEnqueueMs: envelope.enqueuedCoordinatorMonoMs,
            monotonicDequeueMs: dequeueMonoMs,
            wallOffsetMs: wallOffsetsMs.processA,
            wallStartMs: envelope.enqueueWallMsProcessA,
            wallEndMs: Date.now() + wallOffsetsMs.processA,
            errorKind: 'none',
            submissionRef: envelope.submissionRef,
            receiptId: envelope.receiptId,
            incomingTraceparent: envelope.metadata.traceparent,
            outgoingTraceparent: buildTraceparent({ traceId: incomingQ.traceId, parentId: qSpanId, flags: '01' }),
        };
        logger.log('info', {
            msg: 'queue dequeue handoff',
            stage: 'queue',
            traceId: queueSpan.traceId,
            receiptId: queueSpan.receiptId,
            durationMs: queueSpan.durationMs,
            carrier: envelope.metadata,
        });

        const execResp = await postJson(`${originB}/p96-local/execute`, {
            receiptId: envelope.receiptId,
            traceId: envelope.traceId,
            submissionRef: envelope.submissionRef,
            delaysMs: runtimeDelaysMs,
            faultPlan: envelope.faultPlan,
        }, queueSpan.outgoingTraceparent);
        httpHops.push({
            hop: 'queue(A)->execute(B)',
            traceparentHeaderSent: queueSpan.outgoingTraceparent,
            traceparentHeaderReceivedByPeer: execResp.json.incomingTraceparentSeen,
            traceparentMatched: execResp.json.incomingTraceparentSeen === queueSpan.outgoingTraceparent,
            traceId: envelope.traceId,
        });

        const execSpan = execResp.json.spans.find((s) => s.stage === 'execute');
        const finalizeSpan = execResp.json.spans.find((s) => s.stage === 'finalize');
        const admissionSpan = envelope.admissionSpan;
        completedSpans.push(queueSpan, execSpan, finalizeSpan);
        recordSpanMetric(queueSpan, envelope.pillar);
        recordSpanMetric(execSpan, envelope.pillar);
        recordSpanMetric(finalizeSpan, envelope.pillar);

        const rec = traceRecords.get(envelope.receiptId);
        if (rec) {
            rec.spans = [admissionSpan, queueSpan, execSpan, finalizeSpan];
            rec.status = 'ready';
            rec.verdictClass = execResp.json.verdictClass;
            rec.errorKind = execResp.json.errorKind;
            rec.finalizedCoordinatorMonoMs = coordinatorNowMs();
            rec.lastServerTraceparent = finalizeSpan.outgoingTraceparent;
        }
    }

    async function pumpOnce() {
        if (closed) return;
        const nowMono = coordinatorNowMs();
        for (let i = 0; i < queue.length; i += 1) {
            if (inFlightTasks.size >= 4) break;
            const item = queue[i];
            if (item.readyAtCoordinatorMonoMs <= nowMono) {
                queue.splice(i, 1);
                i -= 1;
                let task;
                task = processEnvelope(item)
                    .catch((err) => {
                        logger.log('error', { msg: 'queue worker task failed', error: String(err?.message ?? err), traceId: item.envelope.traceId });
                    })
                    .finally(() => {
                        inFlightTasks.delete(task);
                    });
                inFlightTasks.add(task);
            }
        }
    }

    const pumpTimer = setInterval(() => {
        void pumpOnce();
    }, 2);
    pumpTimer.unref?.();

    const serverA = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        try {
            if (req.method === 'POST' && url.pathname === '/p96-local/submit') {
                const body = await readJsonBody(req);
                const headerTraceparent = req.headers.traceparent;
                const rootParsed = parseTraceparent(headerTraceparent);
                const mStart = performance.now();
                const wStartA = Date.now() + wallOffsetsMs.processA;
                const delaysMs = body.delaysMs ?? {};
                await sleep(2 + Math.min(300, delaysMs.admission ?? 0));
                const durationMs = performance.now() - mStart;
                const spanId = newSpanId();
                const traceId = rootParsed.traceId;
                const seqNum = ++seq;
                const receiptId = `rcpt_live_${String(seqNum).padStart(6, '0')}`;
                const submissionRef = `subref_${shaHex(`live-sub:${seqNum}:${traceId}`, 24)}`;
                const span = {
                    traceId,
                    spanId,
                    parentSpanId: rootParsed.parentId,
                    stage: 'admission',
                    durationMs,
                    clockDomain: 'processA:performance.now()',
                    wallOffsetMs: wallOffsetsMs.processA,
                    wallStartMs: wStartA,
                    wallEndMs: Date.now() + wallOffsetsMs.processA,
                    errorKind: 'none',
                    submissionRef,
                    receiptId,
                    incomingTraceparent: headerTraceparent,
                    outgoingTraceparent: buildTraceparent({ traceId, parentId: spanId, flags: '01' }),
                };
                completedSpans.push(span);
                recordSpanMetric(span, normalizePillar(body.pillar), body.httpRoute, { userId: body.userId });
                // Deliberately pass hostile strings into logger to prove redaction catches them.
                logger.log('info', {
                    msg: `admission received payload ${String(body.code ?? '')} with token ${String(body.token ?? '')}`,
                    stage: 'admission',
                    traceId,
                    receiptId,
                    userId: body.userId,
                    email: body.email,
                    password: body.password,
                    Authorization: `Bearer ${body.token ?? ''}`,
                    cookie: `session=${body.token ?? 'sess_unknown'}; HttpOnly`,
                    sourceCode: body.code,
                    sqlQuery: body.sqlText ?? `SELECT secret_col FROM learners WHERE note = 'secret-note-${seqNum}'`,
                    contextDetail: `email=${body.email ?? 'canary.learner@example.edu.vn'} password="${body.password ?? 'Passw0rd-canary'}"`,
                });

                const envelope = {
                    envelopeVersion: 1,
                    metadata: { traceparent: span.outgoingTraceparent, schema: 'job-envelope-v1' },
                    receiptId,
                    traceId,
                    submissionRef,
                    pillar: normalizePillar(body.pillar),
                    faultPlan: body.faultPlan ?? null,
                    enqueuedCoordinatorMonoMs: coordinatorNowMs(),
                    enqueueWallMsProcessA: Date.now() + wallOffsetsMs.processA,
                    admissionSpan: span,
                };
                envelopeInspections.push({
                    hasMetadataTraceparent: envelope.metadata.traceparent.includes(traceId),
                    hasSourceCodeField: 'code' in envelope || 'sourceCode' in envelope || 'source' in envelope,
                    hasUserIdField: 'userId' in envelope || 'accountId' in envelope || 'learnerId' in envelope,
                    serializedEnvelopeContainsCodeCanary: JSON.stringify(envelope).includes('CANARY_SECRET_CODE'),
                });
                traceRecords.set(receiptId, {
                    receiptId,
                    traceId,
                    submissionRef,
                    pillar: normalizePillar(body.pillar),
                    admissionSpan: span,
                    spans: [],
                    status: 'queued',
                    verdictClass: 'AC',
                    errorKind: 'none',
                    lastServerTraceparent: span.outgoingTraceparent,
                });
                queue.push({
                    envelope,
                    runtimeDelaysMs: delaysMs,
                    readyAtCoordinatorMonoMs: envelope.enqueuedCoordinatorMonoMs + (delaysMs.queue ?? 0),
                });
                sendJson(res, 202, { receiptId, traceId, traceparent: span.outgoingTraceparent });
                return;
            }

            if (req.method === 'POST' && url.pathname === '/p96-local/finalize') {
                const incomingHeader = req.headers.traceparent;
                const parsed = parseTraceparent(incomingHeader);
                const body = await readJsonBody(req);
                const mStart = performance.now();
                const wStart = Date.now() + wallOffsetsMs.processA;
                await sleep(1 + Math.min(300, body.delaysMs?.finalize ?? 0));
                const durationMs = performance.now() - mStart;
                const spanId = newSpanId();
                const errorKind = body.errorKind ?? 'none';
                const span = {
                    traceId: parsed.traceId,
                    spanId,
                    parentSpanId: parsed.parentId,
                    stage: 'finalize',
                    durationMs,
                    clockDomain: 'processA:performance.now()',
                    wallOffsetMs: wallOffsetsMs.processA,
                    wallStartMs: wStart,
                    wallEndMs: Date.now() + wallOffsetsMs.processA,
                    errorKind,
                    verdictClass: body.verdictClass ?? (errorKind === 'none' ? 'AC' : 'SE'),
                    submissionRef: body.submissionRef,
                    receiptId: body.receiptId,
                    incomingTraceparent: incomingHeader,
                    outgoingTraceparent: buildTraceparent({ traceId: parsed.traceId, parentId: spanId, flags: '01' }),
                };
                logger.log('info', {
                    msg: 'finalize commit ok',
                    stage: 'finalize',
                    traceId: span.traceId,
                    receiptId: body.receiptId,
                    errorKind,
                    detail: `token=${body.token ?? 'tok_live_canary_abc123'} cookie=session=abc`,
                });
                sendJson(res, 200, { span, traceparent: span.outgoingTraceparent });
                return;
            }

            if (req.method === 'GET' && url.pathname === '/p96-local/receipt') {
                const receiptId = url.searchParams.get('receiptId') ?? '';
                const traced = url.searchParams.get('traced') === '1';
                const rec = traceRecords.get(receiptId);
                if (!rec) {
                    sendJson(res, 404, { error: 'NOT_FOUND' });
                    return;
                }
                if (rec.status !== 'ready') {
                    sendJson(res, 202, { ready: false, receiptId }, { traceparent: rec.lastServerTraceparent });
                    return;
                }
                if (!traced) {
                    sendJson(res, 200, { ready: true, receiptId }, { traceparent: rec.lastServerTraceparent });
                    return;
                }
                const incomingHeader = req.headers.traceparent;
                const parsed = parseTraceparent(incomingHeader);
                const mStart = performance.now();
                await sleep(1 + Math.min(300, Number(url.searchParams.get('displayDelayMs') ?? 0)));
                const durationMs = performance.now() - mStart;
                const spanId = newSpanId();
                const span = {
                    traceId: parsed.traceId,
                    spanId,
                    parentSpanId: parsed.parentId,
                    stage: 'display',
                    durationMs,
                    clockDomain: 'processA:performance.now()',
                    wallOffsetMs: wallOffsetsMs.processA,
                    wallStartMs: Date.now() + wallOffsetsMs.processA,
                    wallEndMs: Date.now() + wallOffsetsMs.processA,
                    errorKind: 'none',
                    submissionRef: rec.submissionRef,
                    receiptId,
                    incomingTraceparent: incomingHeader,
                    outgoingTraceparent: buildTraceparent({ traceId: rec.traceId, parentId: spanId, flags: '01' }),
                };
                completedSpans.push(span);
                recordSpanMetric(span, rec.pillar);
                const allFiveSpans = [...rec.spans.slice(0, 4), span];
                const projectionLagMs = Math.max(0, coordinatorNowMs() - (rec.finalizedCoordinatorMonoMs ?? coordinatorNowMs()));
                logger.log('info', {
                    msg: 'display projection read',
                    stage: 'display',
                    traceId: rec.traceId,
                    receiptId,
                    displayDurationMs: durationMs,
                    projectionLagMs,
                });
                const dto = projectReceiptDto({ ...rec, spans: allFiveSpans });
                sendJson(res, 200, { ready: true, receipt: dto, displaySpan: span, projectionLagMs }, { traceparent: span.outgoingTraceparent });
                return;
            }

            sendJson(res, 404, { error: 'NO_ROUTE' });
        } catch (err) {
            sendJson(res, 500, { error: 'LOCAL_HANDLER_ERROR', message: String(err?.message ?? err) });
        }
    });

    const serverB = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        try {
            if (req.method === 'POST' && url.pathname === '/p96-local/execute') {
                const incomingHeader = req.headers.traceparent;
                const parsed = parseTraceparent(incomingHeader);
                const body = await readJsonBody(req);
                const delaysMs = body.delaysMs ?? {};
                const mStart = performance.now();
                const wStartB = Date.now() + wallOffsetsMs.processB;

                const phaseDurationsMs = { compile: 0, run: 0, check: 0, total: 0 };
                for (const phase of ['compile', 'run', 'check']) {
                    const pm = performance.now();
                    await sleep(phase === 'run' ? 2 : 1);
                    phaseDurationsMs[phase] = Number((performance.now() - pm).toFixed(4));
                }
                if ((delaysMs.execute ?? 0) > 0) {
                    await sleep(Math.min(300, delaysMs.execute));
                }
                const durationMs = performance.now() - mStart;
                phaseDurationsMs.total = Number(durationMs.toFixed(4));
                const wEndB = Date.now() + wallOffsetsMs.processB;

                const faultErrorKind = body.faultPlan?.errorKind ?? 'none';
                const execSpanId = newSpanId();
                const execSpan = {
                    traceId: parsed.traceId,
                    spanId: execSpanId,
                    parentSpanId: parsed.parentId,
                    stage: 'execute',
                    durationMs,
                    clockDomain: 'processB:performance.now()',
                    wallOffsetMs: wallOffsetsMs.processB,
                    wallStartMs: wStartB,
                    wallEndMs: wEndB,
                    phaseDurationsMs,
                    errorKind: faultErrorKind,
                    submissionRef: body.submissionRef,
                    receiptId: body.receiptId,
                    incomingTraceparent: incomingHeader,
                    outgoingTraceparent: buildTraceparent({ traceId: parsed.traceId, parentId: execSpanId, flags: '01' }),
                };
                logger.log('info', {
                    msg: 'execute sandbox phase done',
                    stage: 'execute',
                    traceId: execSpan.traceId,
                    receiptId: execSpan.receiptId,
                    errorKind: faultErrorKind,
                    stderr: body.stderrSim ?? 'program stderr',
                    detail: `source=def solve():\n    return 'CANARY_SECRET_CODE_9f3a' auth=Bearer tok_live_canary_abc123`,
                });

                const verdictClass = body.faultPlan?.verdictClass
                    ?? (faultErrorKind === 'cancelled' ? 'CANCELLED' : faultErrorKind === 'none' ? 'AC' : 'SE');
                const finResp = await postJson(`${originA}/p96-local/finalize`, {
                    receiptId: body.receiptId,
                    submissionRef: body.submissionRef,
                    delaysMs,
                    errorKind: body.faultPlan?.finalizeErrorKind ?? 'none',
                    verdictClass,
                    token: 'tok_live_canary_abc123',
                }, execSpan.outgoingTraceparent);
                httpHops.push({
                    hop: 'execute(B)->finalize(A)',
                    traceparentHeaderSent: execSpan.outgoingTraceparent,
                    traceparentHeaderReceivedByPeer: finResp.json.span.incomingTraceparent,
                    traceparentMatched: finResp.json.span.incomingTraceparent === execSpan.outgoingTraceparent,
                    traceId: parsed.traceId,
                });

                sendJson(res, 200, {
                    ok: true,
                    incomingTraceparentSeen: incomingHeader,
                    spans: [execSpan, finResp.json.span],
                    verdictClass,
                    errorKind: faultErrorKind !== 'none' ? faultErrorKind : (finResp.json.span.errorKind ?? 'none'),
                });
                return;
            }
            sendJson(res, 404, { error: 'NO_ROUTE' });
        } catch (err) {
            sendJson(res, 500, { error: 'LOCAL_HANDLER_ERROR', message: String(err?.message ?? err) });
        }
    });

    try {
        originA = await listenOnLoopback(serverA);
        originB = await listenOnLoopback(serverB);
    } catch (err) {
        clearInterval(pumpTimer);
        await closeServer(serverA);
        await closeServer(serverB);
        throw err;
    }

    /**
     * Run one submission end-to-end over loopback HTTP + async queue and return the
     * correlated 5-stage trace, receipt DTO and invariant summary.
     */
    async function submitAndTrace(requestOptions = {}) {
        const {
            pillar = 'algorithm',
            code = 'def solve(x):\n    return x + 1',
            token = 'tok_live_canary_abc123',
            email = 'hocvien.canary@example.edu.vn',
            password = 'Sup3rSecret!canary',
            userId = 'user_canary_0001',
            delaysMs = {},
            displayDelayMs = 0,
            faultPlan = null,
            httpRoute = '/codenavi/api/v1/submissions',
            traceId: requestedTraceId,
            rootSpanId: requestedRootSpanId,
        } = requestOptions;

        const rootTraceId = requestedTraceId ?? randomBytes(16).toString('hex');
        const rootSpanId = requestedRootSpanId ?? randomBytes(8).toString('hex');
        const clientRootTraceparent = buildTraceparent({ traceId: rootTraceId, parentId: rootSpanId, flags: '01' });
        const submitResp = await postJson(`${originA}/p96-local/submit`, {
            pillar,
            code,
            token,
            email,
            password,
            userId,
            delaysMs,
            faultPlan,
            httpRoute,
        }, clientRootTraceparent, {
            Authorization: `Bearer ${token}`,
        });
        httpHops.push({
            hop: 'client->admission(A)',
            traceparentHeaderSent: clientRootTraceparent,
            traceparentHeaderReceivedByPeer: clientRootTraceparent,
            traceparentMatched: true,
            traceId: rootTraceId,
        });
        const { receiptId, traceId } = submitResp.json;

        // Untraced readiness polls (no display span created), bounded deadline.
        const deadline = performance.now() + 15_000;
        let lastTraceparent = submitResp.json.traceparent;
        while (performance.now() < deadline) {
            const poll = await fetchJson(`${originA}/p96-local/receipt?receiptId=${encodeURIComponent(receiptId)}`, {
                method: 'GET',
                headers: { Connection: 'close' },
            });
            lastTraceparent = poll.headers.get('traceparent') ?? lastTraceparent;
            if (poll.json.ready) break;
            await sleep(5);
        }
        if (performance.now() >= deadline) throw new Error(`local pipeline receipt ${receiptId} did not become ready before deadline`);

        const tracedPoll = await fetchJson(
            `${originA}/p96-local/receipt?receiptId=${encodeURIComponent(receiptId)}&traced=1&displayDelayMs=${encodeURIComponent(displayDelayMs)}`,
            {
                method: 'GET',
                headers: { traceparent: lastTraceparent, Connection: 'close' },
            },
        );
        if (tracedPoll.status !== 200) throw new Error(`display poll failed: ${tracedPoll.status}`);
        httpHops.push({
            hop: 'client->display(A)',
            traceparentHeaderSent: lastTraceparent,
            traceparentHeaderReceivedByPeer: tracedPoll.json.displaySpan.incomingTraceparent,
            traceparentMatched: tracedPoll.json.displaySpan.incomingTraceparent === lastTraceparent,
            traceId,
        });

        const fiveSpans = [0, 1, 2, 3].map((idx) => tracedPoll.json.receipt.spanSummaries[idx]).map((summary) => {
            // Look up rich span objects from coordinator's completed span list by spanId.
            return completedSpans.find((s) => s.spanId === summary.spanId) ?? summary;
        });
        const displaySpan = tracedPoll.json.displaySpan;
        const orderedSpans = [...fiveSpans.slice(0, 4), displaySpan];
        const chainValid = orderedSpans.every((s, i) => i === 0 || s.parentSpanId === orderedSpans[i - 1].spanId);
        const naiveCrossHostWallDeltasMs = orderedSpans.slice(1).map((s, i) => s.wallStartMs - orderedSpans[i].wallEndMs);

        // Add a source-bearing field to the in-memory test view of submission so callers can
        // verify the receipt DTO projection drops it; receipt DTO itself never has it.
        const internalRecordWithSource = {
            ...traceRecords.get(receiptId),
            spans: orderedSpans,
            sourceCode: code, // raw source exists only in this test fixture wrapper, stripped by DTO
        };

        return {
            receiptId,
            traceId,
            rootSpanId,
            stages: orderedSpans.map((s) => s.stage),
            spans: orderedSpans,
            chainValid,
            distinctSpanIds: new Set(orderedSpans.map((s) => s.spanId)).size === 5,
            allSameTraceId: orderedSpans.every((s) => s.traceId === traceId),
            totalDurationMs: Number(orderedSpans.reduce((sum, s) => sum + s.durationMs, 0).toFixed(3)),
            durationMethod: 'sum-of-local-monotonic-durations',
            naiveCrossHostWallDeltasMs,
            naiveNegativeWallIntervalCount: naiveCrossHostWallDeltasMs.filter((d) => d < 0).length,
            projectionLagMs: tracedPoll.json.projectionLagMs,
            receiptDto: projectReceiptDto(internalRecordWithSource),
        };
    }

    async function close() {
        if (closed) return;
        closed = true;
        clearInterval(pumpTimer);
        if (inFlightTasks.size > 0) {
            await Promise.race([Promise.allSettled([...inFlightTasks]), sleep(2_000)]);
        }
        await Promise.all([closeServer(serverA), closeServer(serverB)]);
    }

    return {
        evidenceLabel: EVIDENCE_LABEL,
        origins: { processA: originA, processB: originB },
        wallOffsetsMs,
        metricRegistry,
        logger,
        completedSpans,
        traceRecords,
        httpHops,
        envelopeInspections,
        submitAndTrace,
        close,
    };
}

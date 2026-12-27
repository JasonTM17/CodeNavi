/**
 * Phase 96 / TC-96 offline observability and SLO model.
 *
 * Purity contract:
 * - Importing this module executes no I/O, reads no wall clock and starts no process/network calls.
 * - Every trace hop measures duration ONLY on its own host-local monotonic clock. Wall-clock
 *   timestamps on hops are informational display fields and are never subtracted across hosts.
 * - All evidence produced from these functions is labelled `simulated-model`: this module does not
 *   run Prometheus, Grafana, Alertmanager, Patroni failover, Spring/HikariCP or learner code.
 */

import { createHash, randomBytes } from 'node:crypto';
import defaultCatalog from '../../packages/contracts/operations/observability-slo-v1.json' with { type: 'json' };

export const SLO_CATALOG = defaultCatalog;
export const STAGES = Object.freeze(SLO_CATALOG.stages.map((stage) => stage.name));
export const ERROR_CLASSES = Object.freeze([...SLO_CATALOG.errorClasses]);
export const REDACTED = '[REDACTED]';

const FIXED_WALL_EPOCH_MS = Date.parse('2026-12-28T00:00:00.000Z');
const HEX32_ZERO = '0'.repeat(32);
const HEX16_ZERO = '0'.repeat(16);

export class TraceparentError extends TypeError {
    constructor(message) {
        super(message);
        this.name = 'TraceparentError';
        this.code = 'INVALID_TRACEPARENT';
    }
}

function isLowerHex(value, length) {
    return typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value);
}

function assertTraceIds(traceId, parentId, flags) {
    if (!isLowerHex(traceId, 32) || traceId === HEX32_ZERO) {
        throw new TraceparentError('traceId must be 32 lowercase hex characters and not all-zero');
    }
    if (!isLowerHex(parentId, 16) || parentId === HEX16_ZERO) {
        throw new TraceparentError('parentId must be 16 lowercase hex characters and not all-zero');
    }
    if (!isLowerHex(flags, 2)) {
        throw new TraceparentError('flags must be 2 lowercase hex characters');
    }
}

/** Parse a W3C traceparent under policy v1 (version 00 only, ff forbidden, lowercase non-zero ids). */
export function parseTraceparent(value) {
    if (typeof value !== 'string' || value.trim() !== value) {
        throw new TraceparentError('traceparent must be a string without surrounding whitespace');
    }
    const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(value);
    if (!match) throw new TraceparentError('traceparent must match 00-<32hex>-<16hex>-<2hex> in lowercase');
    const [, version, traceId, parentId, flags] = match;
    if (version === 'ff' || version !== '00') {
        throw new TraceparentError('version ff is forbidden by W3C and policy v1 only allows version 00');
    }
    assertTraceIds(traceId, parentId, flags);
    return {
        version,
        traceId,
        parentId,
        flags,
        sampled: (Number.parseInt(flags, 16) & 1) === 1,
    };
}

export function buildTraceparent({ traceId, parentId, flags = '01' } = {}) {
    assertTraceIds(traceId, parentId, flags);
    return `00-${traceId}-${parentId}-${flags}`;
}

/** Deterministic 16-hex span id helper for reproducible offline scenarios (not cryptographic randomness). */
function deriveHex(seedText, hexLength) {
    return createHash('sha256').update(seedText, 'utf8').digest('hex').slice(0, hexLength);
}

export function createRootTraceparent({ traceId, parentId, flags = '01', seed = 'root' } = {}) {
    return buildTraceparent({
        traceId: traceId ?? deriveHex(`trace:${seed}`, 32),
        parentId: parentId ?? deriveHex(`parent:${seed}`, 16),
        flags,
    });
}

/** Create the downstream traceparent carrying a new child span-id in parent-id while keeping traceId. */
export function childTraceparent(traceparent, options = {}) {
    const parsed = typeof traceparent === 'string' ? parseTraceparent(traceparent) : traceparent;
    if (!parsed || !isLowerHex(parsed.traceId, 32) || parsed.traceId === HEX32_ZERO) {
        throw new TraceparentError('childTraceparent requires a valid parsed or serialized traceparent');
    }
    const childSpanId = options.spanId ?? randomBytes(8).toString('hex');
    return buildTraceparent({
        traceId: parsed.traceId,
        parentId: childSpanId,
        flags: options.flags ?? parsed.flags,
    });
}

/** Simple simulated host-local monotonic clock; can only advance forward. */
export function simulateHostMonotonicClock(startMs = 0) {
    let current = startMs;
    return {
        nowMs() {
            return current;
        },
        advance(deltaMs) {
            if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs < 0) {
                throw new RangeError('monotonic clock delta must be a finite non-negative number');
            }
            current += deltaMs;
            return current;
        },
    };
}

export const DEFAULT_BASE_DURATIONS_MS = Object.freeze({
    admission: 30,
    queue: 120,
    execute: 320,
    finalize: 45,
    display: 25,
});

/**
 * Simulate one submission traversing the 5 stages on 5 hosts.
 * Each host advances only its own monotonic clock by localElapsedMs; durationMs = local monotonic end - start.
 * wallOffsetsMs shifts ONLY the informational wallStartIso/wallEndIso strings of that host.
 */
export function runPipelineTrace(options = {}) {
    const {
        baseDurationsMs = DEFAULT_BASE_DURATIONS_MS,
        injectedDelayMs = {},
        wallOffsetsMs = {},
        monotonicStartsMs = {},
        monotonicClocks = null,
        errorClasses = {},
        flags = '01',
        seed = 'tc96-default-seed',
        wallEpochMs = FIXED_WALL_EPOCH_MS,
    } = options;

    const rootIncoming = createRootTraceparent({
        traceId: options.traceId,
        parentId: options.parentId,
        flags,
        seed: `${seed}:${options.traceId ?? ''}`,
    });
    const traceId = parseTraceparent(rootIncoming).traceId;
    const submissionRef = `subref_${deriveHex(`submission-ref:${seed}:${traceId}`, 24)}`;

    let incomingTraceparent = rootIncoming;
    const hops = [];

    for (let index = 0; index < STAGES.length; index += 1) {
        const stage = STAGES[index];
        const parsedIncoming = parseTraceparent(incomingTraceparent);
        const baseMs = baseDurationsMs[stage] ?? DEFAULT_BASE_DURATIONS_MS[stage];
        const extraMs = injectedDelayMs[stage] ?? 0;
        const localElapsedMs = baseMs + extraMs;
        if (!Number.isFinite(localElapsedMs) || localElapsedMs < 0) {
            throw new RangeError(`local elapsed duration for stage ${stage} must be finite and non-negative`);
        }
        const errorClass = errorClasses[stage] ?? 'none';
        if (!ERROR_CLASSES.includes(errorClass)) {
            throw new RangeError(`errorClass for stage ${stage} must be one of ${ERROR_CLASSES.join(', ')}`);
        }

        const clock = monotonicClocks?.[stage] ?? simulateHostMonotonicClock(monotonicStartsMs[stage] ?? (index + 1) * 100000);
        const monotonicStartMs = clock.nowMs();
        clock.advance(localElapsedMs);
        const monotonicEndMs = clock.nowMs();
        const durationMs = monotonicEndMs - monotonicStartMs;

        // Host-local wall clock is only rendered for reference; it is never subtracted from another host's wall clock.
        const wallOffsetMs = wallOffsetsMs[stage] ?? 0;
        const wallStartIso = new Date(wallEpochMs + index * 1000 + wallOffsetMs).toISOString();
        const wallEndIso = new Date(wallEpochMs + index * 1000 + wallOffsetMs + durationMs).toISOString();

        const spanId = deriveHex(`span:${traceId}:${seed}:${index}:${stage}`, 16);
        const spanIdOrRoot = spanId === HEX16_ZERO ? '0000000000000001' : spanId;
        const outgoingTraceparent = buildTraceparent({
            traceId,
            parentId: spanIdOrRoot,
            flags: parsedIncoming.flags,
        });

        hops.push({
            traceId,
            spanId: spanIdOrRoot,
            parentSpanId: parsedIncoming.parentId,
            stage,
            durationMs,
            localElapsedMs,
            errorClass,
            submissionRef,
            monotonicStartMs,
            monotonicEndMs,
            wallOffsetMs,
            wallStartIso,
            wallEndIso,
            incomingTraceparent,
            outgoingTraceparent,
        });

        incomingTraceparent = outgoingTraceparent;
    }

    return {
        traceId,
        submissionRef,
        rootTraceparent: rootIncoming,
        finalTraceparent: incomingTraceparent,
        totalDurationMs: hops.reduce((sum, hop) => sum + hop.durationMs, 0),
        hops,
    };
}

/** Diagnose a trace using the sum of host-local monotonic durations and the dominant stage share. */
export function diagnoseTrace(trace) {
    const hops = Array.isArray(trace) ? trace : trace?.hops;
    if (!Array.isArray(hops) || hops.length === 0) {
        throw new TypeError('diagnoseTrace requires a non-empty hop array');
    }
    const totalDurationMs = hops.reduce((sum, hop) => sum + hop.durationMs, 0);
    let dominant = hops[0];
    const stageDurationsMs = {};
    for (const hop of hops) {
        stageDurationsMs[hop.stage] = hop.durationMs;
        if (hop.durationMs > dominant.durationMs) dominant = hop;
    }
    return {
        traceId: hops[0].traceId,
        submissionRef: hops[0].submissionRef,
        totalDurationMs,
        dominantStage: dominant.stage,
        slowestStage: dominant.stage,
        dominantDurationMs: dominant.durationMs,
        dominantShare: totalDurationMs > 0 ? dominant.durationMs / totalDurationMs : 0,
        stageDurationsMs,
        durationMethod: 'sum-of-local-monotonic-durations',
    };
}

/** Nearest-rank percentile: sorted[ceil(p * n) - 1] on ascending finite numbers. Does not mutate input. */
export function percentileNearestRank(values, percentile) {
    if (typeof percentile !== 'number' || percentile <= 0 || percentile > 1) {
        throw new RangeError('percentile must be in (0, 1]');
    }
    const sorted = (Array.isArray(values) ? values : [])
        .filter((v) => typeof v === 'number' && Number.isFinite(v))
        .slice()
        .sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const rank = Math.min(sorted.length, Math.max(1, Math.ceil(percentile * sorted.length)));
    return sorted[rank - 1];
}

export function percentile95(values) {
    return percentileNearestRank(values, 0.95);
}

function normalizeWindowInput(rule, input, fallbackIndex = 0) {
    const rawItems = Array.isArray(input) ? input : (input?.samples ?? []);
    const validSamples = [];
    for (const item of rawItems) {
        const durationMs = typeof item === 'number' ? item : item?.durationMs;
        if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
            validSamples.push(typeof item === 'number' ? { durationMs } : item);
        }
    }
    const minSamples = rule.minSamplesPerWindow ?? SLO_CATALOG.alertEvaluation.minSamplesPerWindow;
    const windowMs = rule.windowMs ?? SLO_CATALOG.alertEvaluation.windowMs;
    const windowStartMs = input && typeof input === 'object' && !Array.isArray(input) && Number.isFinite(input.windowStartMs)
        ? input.windowStartMs
        : fallbackIndex * windowMs;
    const windowEndMs = input && typeof input === 'object' && !Array.isArray(input) && Number.isFinite(input.windowEndMs)
        ? input.windowEndMs
        : windowStartMs + windowMs;
    const totalArrivals = input && typeof input === 'object' && !Array.isArray(input) && Number.isFinite(input.totalArrivals)
        ? input.totalArrivals
        : validSamples.length;
    const sampleCount = validSamples.length;
    const p95Ms = sampleCount > 0 ? percentile95(validSamples.map((s) => s.durationMs)) : null;

    if (sampleCount < minSamples || totalArrivals < minSamples) {
        return {
            status: SLO_CATALOG.alertEvaluation.insufficientDataStatus,
            reasonCode: sampleCount < minSamples ? 'INSUFFICIENT_SAMPLES' : 'INSUFFICIENT_ARRIVALS',
            sampleCount,
            minSamples,
            totalArrivals,
            p95Ms,
            thresholdMs: rule.thresholdMs,
            windowStartMs,
            windowEndMs,
            samples: validSamples,
        };
    }

    const breached = p95Ms > rule.thresholdMs;
    return {
        status: breached ? 'BREACH' : 'OK',
        reasonCode: breached ? 'P95_ABOVE_THRESHOLD' : 'WITHIN_THRESHOLD',
        sampleCount,
        minSamples,
        totalArrivals,
        p95Ms,
        thresholdMs: rule.thresholdMs,
        windowStartMs,
        windowEndMs,
        samples: validSamples,
    };
}

/** Evaluate one alert rule's window object or an array of windows (single-window evaluation). */
export function evaluateStageWindow(rule, windowInput, fallbackIndex = 0) {
    const normalized = normalizeWindowInput(rule, windowInput, fallbackIndex);
    const { samples: _samples, ...publicResult } = normalized;
    return publicResult;
}

/**
 * Evaluate a rule over consecutive windows (default 2 x 5 minutes, >= 100 valid samples per window).
 * Never returns OK on insufficient samples; only fires when every required window breaches.
 */
export function evaluateStageAlert(rule, windows, options = {}) {
    const requiredWindows = rule.consecutiveWindows ?? SLO_CATALOG.alertEvaluation.consecutiveWindows;
    const inputList = Array.isArray(windows) ? windows.slice(0, requiredWindows) : [];
    if (inputList.length < requiredWindows) {
        return {
            alertId: rule.id,
            ruleId: rule.id,
            stage: rule.stage,
            ownerRole: rule.ownerRole,
            status: 'INSUFFICIENT_DATA',
            firing: false,
            reasonCode: 'MISSING_EVALUATION_WINDOWS',
            windowCount: inputList.length,
            requiredWindows,
        };
    }

    const normalizedWindows = inputList.map((w, idx) => normalizeWindowInput(rule, w, idx));
    const windowSummaries = normalizedWindows.map(({ samples: _s, ...summary }) => summary);
    const hasInsufficient = normalizedWindows.some((w) => w.status === 'INSUFFICIENT_DATA');
    const base = {
        alertId: rule.id,
        ruleId: rule.id,
        stage: rule.stage,
        ownerRole: rule.ownerRole,
        thresholdMs: rule.thresholdMs,
        thresholdStatus: rule.thresholdStatus,
        windowMs: rule.windowMs,
        windows: windowSummaries,
    };

    if (hasInsufficient) {
        return {
            ...base,
            status: 'INSUFFICIENT_DATA',
            firing: false,
            reasonCode: 'INSUFFICIENT_DATA_WINDOW',
            latencyNote: 'Model window evaluation only; insufficient windows never default to OK or FIRE.',
        };
    }

    const allBreach = normalizedWindows.every((w) => w.status === 'BREACH');
    if (!allBreach) {
        return {
            ...base,
            status: 'OK',
            firing: false,
            reasonCode: 'RECOVERY_OR_WITHIN_THRESHOLD',
            latencyNote: 'Model window evaluation only (not Alertmanager).',
        };
    }

    const firstWindowStartMs = normalizedWindows[0].windowStartMs;
    const lastWindow = normalizedWindows[normalizedWindows.length - 1];
    const alertRaisedAtWindowEnd = lastWindow.windowEndMs;
    // Representative sample: highest local stage duration in the final window, carrying traceId + submissionRef.
    const representative = lastWindow.samples.reduce((best, s) => (s.durationMs > best.durationMs ? s : best), lastWindow.samples[0]);
    let trace = representative.trace ?? null;
    if (!trace && typeof options.resolveTrace === 'function') {
        trace = options.resolveTrace(representative.submissionRef);
    }
    const diagnosis = trace ? diagnoseTrace(trace) : null;

    return {
        ...base,
        status: SLO_CATALOG.alertEvaluation.firingStatus,
        firing: true,
        reasonCode: 'CONSECUTIVE_WINDOWS_BREACHED',
        p95MsPerWindow: normalizedWindows.map((w) => w.p95Ms),
        windowStartMs: firstWindowStartMs,
        windowEndMs: lastWindow.windowEndMs,
        alertRaisedAtWindowEnd,
        alertLatencyMs: alertRaisedAtWindowEnd - firstWindowStartMs,
        windowEvaluationLagMs: lastWindow.windowEndMs - lastWindow.windowStartMs,
        latencyNote: SLO_CATALOG.alertEvaluation.latencyNote,
        traceId: representative.traceId,
        submissionRef: representative.submissionRef,
        representativeSample: {
            durationMs: representative.durationMs,
            traceId: representative.traceId,
            submissionRef: representative.submissionRef,
            errorClass: representative.errorClass ?? 'none',
        },
        diagnosis,
    };
}

/**
 * Simulate 2 consecutive 5-minute windows of submissions (default 120 samples/window), each flowing
 * through all 5 stages. Pumping one stage adds delay ONLY on that stage's local monotonic duration.
 */
export function simulateStageScenario(options = {}) {
    const catalog = options.catalog ?? SLO_CATALOG;
    const {
        pumpedStage = null,
        delayMs = 0,
        samplesPerWindow = 120,
        windowMs = catalog.alertEvaluation.windowMs,
        baseDurationsMs = DEFAULT_BASE_DURATIONS_MS,
        wallOffsetsMs = {},
        monotonicStartsMs = {},
        seedPrefix = 'tc96-scenario',
        startWallMs = FIXED_WALL_EPOCH_MS + 8 * 3600 * 1000,
    } = options;

    if (pumpedStage !== null && !STAGES.includes(pumpedStage)) {
        throw new RangeError(`pumpedStage must be one of ${STAGES.join(', ')} or null`);
    }

    const windows = [];
    const tracesBySubmissionRef = new Map();

    for (let w = 0; w < (catalog.alertEvaluation.consecutiveWindows ?? 2); w += 1) {
        const windowStartMs = startWallMs + w * windowMs;
        const windowEndMs = windowStartMs + windowMs;
        const perStageSamples = Object.fromEntries(STAGES.map((s) => [s, []]));

        for (let i = 0; i < samplesPerWindow; i += 1) {
            // Small deterministic jitter keeps distributions realistic without randomness.
            const jitterMs = (i % 7) - 3;
            const extra = pumpedStage ? { [pumpedStage]: Math.max(0, delayMs + (i % 5) * 5) } : {};
            const baseAdjusted = {};
            for (const s of STAGES) baseAdjusted[s] = Math.max(0, (baseDurationsMs[s] ?? DEFAULT_BASE_DURATIONS_MS[s]) + (s === pumpedStage ? 0 : jitterMs));
            const trace = runPipelineTrace({
                baseDurationsMs: baseAdjusted,
                injectedDelayMs: extra,
                wallOffsetsMs,
                monotonicStartsMs,
                seed: `${seedPrefix}:w${w}:i${i}`,
            });
            tracesBySubmissionRef.set(trace.submissionRef, trace);

            for (const hop of trace.hops) {
                perStageSamples[hop.stage].push({
                    durationMs: hop.durationMs,
                    traceId: hop.traceId,
                    submissionRef: trace.submissionRef,
                    errorClass: hop.errorClass,
                    trace,
                });
            }
        }

        const byStageWindow = {};
        for (const stage of STAGES) {
            byStageWindow[stage] = {
                windowStartMs,
                windowEndMs,
                totalArrivals: samplesPerWindow,
                samples: perStageSamples[stage],
            };
        }
        windows.push({ windowStartMs, windowEndMs, stageWindows: byStageWindow });
    }

    const stageWindowsByStage = {};
    for (const stage of STAGES) {
        stageWindowsByStage[stage] = windows.map((w) => w.stageWindows[stage]);
    }

    const alertEvaluation = evaluateAllStageAlerts(catalog, stageWindowsByStage);
    const pumpedTrace = pumpedStage
        ? windows[1].stageWindows[pumpedStage].samples[0].trace
        : windows[0].stageWindows[STAGES[0]].samples[0].trace;

    return {
        evidenceLabel: SLO_CATALOG.evidenceLabel,
        pumpedStage,
        delayMs,
        samplesPerWindow,
        windowMs,
        windows: windows.map((w) => ({ windowStartMs: w.windowStartMs, windowEndMs: w.windowEndMs, samplesPerStage: samplesPerWindow })),
        stageWindowsByStage,
        alertEvaluation,
        representativeTrace: pumpedTrace,
        tracesBySubmissionRef,
    };
}

export function evaluateAllStageAlerts(catalog, stageWindowsByStage, options = {}) {
    const results = (catalog.stageAlertRules ?? []).map((rule) =>
        evaluateStageAlert(rule, stageWindowsByStage?.[rule.stage] ?? [], options),
    );
    return {
        firingAlerts: results.filter((r) => r.firing),
        results,
    };
}

function familyLabelCombinations(family) {
    const labels = family.labels ?? {};
    return Object.values(labels).reduce((product, allowedValues) => product * (Array.isArray(allowedValues) ? allowedValues.length : 0), 1);
}

/**
 * Total Prometheus time series count for the catalog families.
 * - counter / gauge: product(label enum sizes)
 * - histogram: product(label enum sizes) * (buckets.length + 1) for _bucket (incl. le="+Inf"),
 *   plus 2 * product(labels) for _sum and _count when includeHistogramSumCount=true (default true, strictest).
 */
export function computeMetricSeriesCount(families, options = {}) {
    const list = Array.isArray(families) ? families : (families?.metricFamilies ?? []);
    const includeSumCount = options.includeHistogramSumCount ?? true;
    let total = 0;
    for (const family of list) {
        const combos = familyLabelCombinations(family);
        if (family.type === 'histogram') {
            const bucketCount = Array.isArray(family.buckets) ? family.buckets.length : 0;
            total += combos * (bucketCount + 1 + (includeSumCount ? 2 : 0));
        } else {
            total += combos;
        }
    }
    return total;
}

export function computeMetricSeriesBreakdown(families, options = {}) {
    const list = Array.isArray(families) ? families : (families?.metricFamilies ?? []);
    const includeSumCount = options.includeHistogramSumCount ?? true;
    return list.map((family) => {
        const combos = familyLabelCombinations(family);
        const seriesPerCombination = family.type === 'histogram'
            ? (family.buckets?.length ?? 0) + 1 + (includeSumCount ? 2 : 0)
            : 1;
        return {
            name: family.name,
            type: family.type,
            origin: family.origin,
            labelCombinations: combos,
            seriesPerCombination,
            totalSeries: combos * seriesPerCombination,
        };
    });
}

export function createMetricRegistry(catalog = SLO_CATALOG) {
    return {
        evidenceLabel: SLO_CATALOG.evidenceLabel,
        catalog,
        series: new Map(),
        recordCount: 0,
        rejectedCount: 0,
    };
}

function escapeLabelValue(value) {
    return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatSeriesLabels(labels) {
    const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
    if (!entries.length) return '';
    return `{${entries.map(([k, v]) => `${k}="${escapeLabelValue(v)}"`).join(',')}}`;
}

/**
 * Record a metric sample with strict cardinality bounding:
 * - familyName must exist in catalog;
 * - only allowlisted label keys of that family are kept (userId/submissionId/extra keys are dropped);
 * - label values outside the enum map to 'other' when the enum contains 'other', otherwise the sample is rejected.
 * No caller value can create an unbounded label key or non-enum label value in a series key.
 */
export function recordMetricSample(registry, familyName, labels = {}, value) {
    const family = registry.catalog.metricFamilies.find((f) => f.name === familyName);
    if (!family) {
        registry.rejectedCount += 1;
        return { recorded: false, reasonCode: 'UNKNOWN_METRIC_FAMILY' };
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || ((family.type === 'counter' || family.type === 'histogram') && value < 0)) {
        registry.rejectedCount += 1;
        return { recorded: false, reasonCode: 'INVALID_SAMPLE_VALUE' };
    }

    const cleanLabels = {};
    for (const key of Object.keys(family.labels)) {
        const allowed = family.labels[key];
        const raw = labels && typeof labels === 'object' ? labels[key] : undefined;
        if (typeof raw === 'string' && allowed.includes(raw)) {
            cleanLabels[key] = raw;
        } else if (allowed.includes('other')) {
            cleanLabels[key] = 'other';
        } else {
            registry.rejectedCount += 1;
            return { recorded: false, reasonCode: 'LABEL_VALUE_NOT_ALLOWED', label: key };
        }
    }

    const seriesKey = `${family.name}${formatSeriesLabels(cleanLabels)}`;
    let entry = registry.series.get(seriesKey);
    if (!entry) {
        entry = { familyName, type: family.type, labels: { ...cleanLabels }, value: 0, sum: 0, count: 0 };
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
    }
    registry.recordCount += 1;
    return { recorded: true, seriesKey, labels: { ...cleanLabels }, familyName };
}

const SENSITIVE_EXACT_KEYS = new Set([
    'password',
    'passwd',
    'passphrase',
    'token',
    'accesstoken',
    'refreshtoken',
    'idtoken',
    'authorization',
    'cookie',
    'setcookie',
    'secret',
    'apikey',
    'sessiontoken',
    'privatekey',
    'source',
    'sourcecode',
    'sqlquery',
    'codesnippet',
    'clientsecret',
    'sessionsecret',
    'credential',
    'credentials',
]);

function normalizeKeyForSensitiveCheck(key) {
    return key.toLowerCase().replace(/[-_\s]/g, '');
}

const TEXT_REDACTION_RULES = [
    // JWT (3 base64url segments starting with eyJ) anywhere in free text.
    [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED],
    // Bearer authorization values.
    [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
    // key=value / key: value secrets (quoted or bare) for password/token/secret/apiKey/privateKey.
    [/\b(password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s&;,'"]+)/gi, '$1=[REDACTED]'],
    // Email addresses (learner PII).
    [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
    // C/C++ include + main program block.
    [/#include\s*[<"][^>\n"]+[>"]/g, REDACTED],
    [/\bint\s+main\s*\([^)]*\)\s*\{[\s\S]*?\}/g, REDACTED],
    // Java public class block (up to first closing brace, or class-method closing braces).
    [/\bpublic\s+(?:final\s+|static\s+)?class\s+[A-Za-z_$][\w$]*[^{]*\{[\s\S]*?\}/g, REDACTED],
    // Python / async Python function signature plus indented body lines (or inline body).
    [/\b(?:async\s+)?def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*:\s*[^\n]*(?:\n[ \t]+[^\n]*)*/g, REDACTED],
    // JavaScript function / arrow assignment blocks with code body.
    [/\bfunction\s+[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{[\s\S]*?\}/g, REDACTED],
    [/\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{[\s\S]*?\}/g, REDACTED],
];

const SQL_CANDIDATE = /\bSELECT\s+[^;\n]{3,}\s+FROM\s+[^;\n]{2,}(?:\s+(?:WHERE|GROUP\s+BY|ORDER\s+BY|LIMIT)\b[^;\n]*)?/gi;

/** Redact JWT, Bearer, secrets, emails and learner code/SQL fragments from free text. */
export function redactText(text) {
    if (typeof text !== 'string') return text;
    let out = text;
    for (const [pattern, replacement] of TEXT_REDACTION_RULES) {
        out = out.replace(pattern, replacement);
    }
    out = out.replace(SQL_CANDIDATE, (match) => (match.trim().length > 40 ? REDACTED : match));
    return out;
}

function looksLikeSourceCode(value) {
    if (typeof value !== 'string') return value !== undefined && value !== null;
    if (value.length > 32 || value.includes('\n') || value.includes(';') || value.includes('{')) return true;
    return /^\s*(?:def\s|#include|public\s+class|SELECT\s|function\s|const\s|import\s|class\s)/i.test(value);
}

const MAX_SCRUB_DEPTH = 12;

/**
 * Deep-clone a log record and redact sensitive keys and free-text secrets without mutating input.
 * - `reasonCode`, `errorCode`, `verdict` are NEVER key-masked.
 * - Exact key `code` (case-insensitive) is masked when its value looks like source code / a long token;
 *   short bounded HTTP/business codes (e.g. `SQL_QUERY_TIMEOUT` under errorCode) are preserved.
 */
export function scrubLogRecord(record) {
    const seen = new WeakSet();

    const visit = (value, keyContext, depth) => {
        if (value === null || value === undefined) return value;
        const normalizedKey = typeof keyContext === 'string' ? normalizeKeyForSensitiveCheck(keyContext) : '';
        if (normalizedKey && SENSITIVE_EXACT_KEYS.has(normalizedKey)) {
            return REDACTED;
        }
        if (keyContext === 'code' || normalizedKey === 'code') {
            return looksLikeSourceCode(value) ? REDACTED : (typeof value === 'string' ? redactText(value) : value);
        }

        if (typeof value === 'string') return redactText(value);
        if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
        if (typeof value === 'boolean') return value;
        if (typeof value === 'bigint') return value.toString();
        if (typeof value !== 'object') return String(value);
        if (seen.has(value)) return '[CIRCULAR]';
        if (depth >= MAX_SCRUB_DEPTH) return '[MAX_DEPTH]';
        seen.add(value);

        if (Array.isArray(value)) {
            return value.map((item) => visit(item, keyContext, depth + 1));
        }

        const out = {};
        for (const [key, entry] of Object.entries(value)) {
            const childKey = key.toLowerCase() === 'code' ? 'code' : key;
            out[key] = visit(entry, childKey, depth + 1);
        }
        return out;
    };

    return visit(record, null, 0);
}

/** Evaluate age(datfrozenxid) wraparound rule: alert strictly > 500,000,000. */
export function evaluateFrozenXidAge(ageValue, threshold = 500000000) {
    if (typeof ageValue !== 'number' || !Number.isFinite(ageValue) || ageValue < 0) {
        throw new RangeError('age(datfrozenxid) value must be a finite non-negative number');
    }
    const firing = ageValue > threshold;
    const rule = SLO_CATALOG.infraAlertRules.find((r) => r.id === 'PG_FROZENXID_WRAPAROUND');
    return {
        ruleId: rule.id,
        status: firing ? 'FIRING' : 'OK',
        alert: firing,
        operator: '>',
        threshold,
        observedAge: ageValue,
        ownerRole: rule.ownerRole,
        runbookAction: rule.runbookAction,
    };
}

/**
 * Pure TC-72 simulation ledger: queue conservation, latency distributions, A/B tick tables,
 * seed/input locking and single-variable verification helpers. Browser-safe: engine runs
 * are injected via `options.simulateFn` in Node adapters/tests — this module never imports
 * Node built-ins or raw `crashReport` data.
 */

export const COST_UNIT_MONTHLY_CONFIG = 'USD/month (cấu hình chạy)';
export const QUEUE_CONSERVATION_FORMULA = 'queueEnd === queueStart + inflow - served - dropped';
export const TICK_SLA_VIOLATION_RULE = 'p95LatencyMs > sla.maxP95Ms || (sla.maxP99Ms != null && p99LatencyMs > sla.maxP99Ms) || errorRate > sla.maxErrorRate';

const round3 = (value) => {
    const r = Math.round(Number(value) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

function requireFinite(value, name) {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new RangeError(`${name} must be finite`);
    return n;
}

/** Exact queue balance check (default epsilon = 0; caller may pass explicit epsilon for floats). */
export function checkQueueConservationStep(input, epsilon) {
    const { queueStart, inflow, served, dropped, queueEnd } = input || {};
    const start = requireFinite(queueStart, 'queueStart');
    const inV = requireFinite(inflow, 'inflow');
    const servedV = requireFinite(served, 'served');
    const dropV = requireFinite(dropped, 'dropped');
    const end = requireFinite(queueEnd, 'queueEnd');
    const eps = epsilon !== undefined ? requireFinite(epsilon, 'epsilon') : (input?.epsilon !== undefined ? requireFinite(input.epsilon, 'epsilon') : 0);
    if (eps < 0) throw new RangeError('epsilon must be >= 0');
    const expectedQueueEnd = start + inV - servedV - dropV;
    const delta = end - expectedQueueEnd;
    return {
        conserved: Math.abs(delta) <= eps,
        queueStart: start,
        inflow: inV,
        served: servedV,
        dropped: dropV,
        queueEnd: end,
        expectedQueueEnd,
        delta,
        absDelta: Math.abs(delta),
        epsilon: eps,
        unit: input?.unit || 'same unit (requests when all terms converted to requests)',
        formula: QUEUE_CONSERVATION_FORMULA,
    };
}

/**
 * Reconcile a public simulator `timeline` with explicit flow rates for the async queue.
 *
 * Engine notes (verified against simulator.ts):
 * - `queueDepth` in public `timeline` is the per-tick `message_queue` write accumulator
 *   (`queueDepth += dynamicWriteRps`, overflow capped at `queueMaxDepth` first, then
 *   `worker_pool` drain). It resets to 0 at each wave boundary and adds RPS once per tick
 *   (no `tickDurationSec` constant exists in simulator.ts).
 * - HTTP `rps` is total incoming RPS, while `deliveredRps + droppedRps` sums to
 *   `expectedServiceRps = staticRps + legitDynamicRps` (bot RPS excluded). Therefore
 *   `rps - deliveredRps - droppedRps` is NOT zero when `botRatio > 0` — reported per tick.
 */
export function reconcileTimelineConservation(timeline, options = {}) {
    const rows = Array.isArray(timeline) ? timeline : [];
    const tickDurationSec = options.tickDurationSec !== undefined ? requireFinite(options.tickDurationSec, 'tickDurationSec') : 1;
    if (tickDurationSec <= 0) throw new RangeError('tickDurationSec must be > 0');
    const epsilon = options.epsilon !== undefined ? requireFinite(options.epsilon, 'epsilon') : 1e-6;
    const resolveFlow = (source, row, index, prev) => {
        if (typeof source === 'function') return requireFinite(source(row, index, prev), 'flowFn');
        if (source !== undefined && source !== null) return requireFinite(source, 'flow');
        return 0;
    };

    let prevObservedQueue = 0;
    let prevWaveId = undefined;
    let prevTick = null;
    let conservedTicks = 0;
    let evaluatedTicks = 0;
    let maxAbsQueueDelta = 0;
    const ticks = rows.map((row, index) => {
        const waveId = row?.waveId;
        const tick = Number(row?.tick);
        const contiguous = index > 0 && waveId === prevWaveId && tick === prevTick + 1;
        const queueStart = (index === 0 || waveId !== prevWaveId) ? 0 : prevObservedQueue;

        const inflowRps = resolveFlow(options.queueInflowRps, row, index, index > 0 ? rows[index - 1] : null);
        const servedRps = resolveFlow(options.servedQueueRps ?? options.servedRps, row, index, index > 0 ? rows[index - 1] : null);
        const inflow = inflowRps * tickDurationSec;
        const served = servedRps * tickDurationSec;
        const afterInflow = queueStart + inflow;
        let droppedQueue;
        if (options.queueDroppedRps !== undefined) {
            droppedQueue = resolveFlow(options.queueDroppedRps, row, index, rows[index - 1] || null) * tickDurationSec;
        } else if (Number.isFinite(options.maxQueueDepth)) {
            droppedQueue = Math.max(0, afterInflow - options.maxQueueDepth);
        } else {
            droppedQueue = 0;
        }

        const expectedQueueEnd = afterInflow - droppedQueue - served;
        const observedQueueEnd = Number(row?.queueDepth ?? 0);
        const check = checkQueueConservationStep(
            { queueStart, inflow, served, dropped: droppedQueue, queueEnd: observedQueueEnd },
            epsilon,
        );
        const evaluated = contiguous || index === 0 || waveId !== prevWaveId;
        if (evaluated) {
            evaluatedTicks += 1;
            if (check.conserved) conservedTicks += 1;
            maxAbsQueueDelta = Math.max(maxAbsQueueDelta, Math.abs(deltaSafe(check.delta)));
        }

        const httpDeltaRps = row?.rps !== undefined && row?.deliveredRps !== undefined && row?.droppedRps !== undefined
            ? round3(Number(row.rps) - Number(row.deliveredRps) - Number(row.droppedRps))
            : null;

        prevObservedQueue = observedQueueEnd;
        prevWaveId = waveId;
        prevTick = tick;

        return {
            tick: row?.tick,
            waveId: waveId ?? null,
            contiguousFromPrevious: evaluated,
            queueStart,
            inflow,
            served,
            droppedQueue,
            expectedQueueEnd,
            observedQueueEnd,
            delta: check.delta,
            conserved: evaluated ? check.conserved : null,
            httpInflowRps: row?.rps ?? null,
            httpDeliveredRps: row?.deliveredRps ?? null,
            httpDroppedRps: row?.droppedRps ?? null,
            httpDeltaRps,
        };
    });

    return {
        tickDurationSec,
        tickDurationAssumedByCaller: options.tickDurationSec === undefined,
        epsilon,
        unit: 'requests (khi tickDurationSec=1 trùng đơn vị số học tích lũy queueDepth của engine)',
        conversionFormula: 'inflowReq = inflowRps × tickDurationSec; engine cộng RPS mỗi tick nên khớp tuyệt đối khi tickDurationSec = 1',
        engineQueueOrder: 'inflow (dynamicWriteRps) → overflow cap tại queueMaxDepth → worker_pool drain',
        httpDeltaNoteVi: 'httpDeltaRps = rps − deliveredRps − droppedRps khác 0 khi có botRps (expectedServiceRps = staticRps + legitDynamicRps không tính bot) hoặc rơi rớt khác; nó là cân bằng HTTP, không phải tồn hàng đợi async.',
        allEvaluatedConserved: evaluatedTicks > 0 && conservedTicks === evaluatedTicks,
        conservedTicks,
        evaluatedTicks,
        maxAbsQueueDelta: round3(maxAbsQueueDelta),
        ticks,
    };
}

function deltaSafe(d) {
    return Number.isFinite(d) ? d : 0;
}

/** Nearest-rank percentile: sorted[ceil(p * N) - 1]. */
export function percentileNearestRank(values, p) {
    if (!Array.isArray(values) || values.length === 0) return null;
    if (!(p > 0 && p <= 1)) throw new RangeError('p must be in (0, 1]');
    const sorted = [...values].map((v) => requireFinite(v, 'sample')).sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil(p * sorted.length));
    return sorted[rank - 1];
}

/**
 * Separate success latency samples from error samples; `successP95Ms` is computed ONLY on
 * successful observations via nearest-rank ceil(0.95*N).
 */
export function summarizeLatencyDistribution(samples, options = {}) {
    const list = Array.isArray(samples) ? samples : [];
    const successSamples = [];
    const errorSamples = [];
    for (const item of list) {
        if (typeof item === 'number') {
            if (options.defaultIsError === true) errorSamples.push(requireFinite(item, 'latencyMs'));
            else successSamples.push(requireFinite(item, 'latencyMs'));
        } else if (item && typeof item === 'object') {
            const lat = requireFinite(item.latencyMs, 'latencyMs');
            if (item.isError === true || (item.isError === undefined && item.ok === false)) errorSamples.push(lat);
            else successSamples.push(lat);
        }
    }
    const successMean = successSamples.length
        ? round3(successSamples.reduce((a, b) => a + b, 0) / successSamples.length)
        : null;
    return {
        successCount: successSamples.length,
        errorCount: errorSamples.length,
        overallSampleCount: successSamples.length + errorSamples.length,
        successP95Ms: percentileNearestRank(successSamples, 0.95),
        successP50Ms: percentileNearestRank(successSamples, 0.5),
        errorP95Ms: percentileNearestRank(errorSamples, 0.95),
        overallP95MsMixingErrorsForContrast: percentileNearestRank([...successSamples, ...errorSamples], 0.95),
        successMeanMsForContrast: successMean,
        errorSamplesExcludedFromSuccess: true,
        percentileMethod: 'nearest-rank: sorted[Math.ceil(0.95 * N) - 1]',
        unit: 'ms',
    };
}

/**
 * Combine wave-level percentiles WITHOUT averaging p95s. Recomputes from raw `samplesMs`
 * when available; otherwise returns `null` with `'unavailable_from_percentiles'`.
 */
export function combineWavePercentiles(waves, options = {}) {
    const list = Array.isArray(waves) ? waves : [];
    const waveP95Ms = list
        .map((w) => Number(w?.p95LatencyMs))
        .filter((v) => Number.isFinite(v));
    const meanOfWaveP95Ms = waveP95Ms.length
        ? round3(waveP95Ms.reduce((a, b) => a + b, 0) / waveP95Ms.length)
        : null;

    let pooledSamples = Array.isArray(options.samplesMs) ? [...options.samplesMs] : null;
    if (!pooledSamples && list.length > 0 && list.every((w) => Array.isArray(w?.samplesMs))) {
        pooledSamples = list.flatMap((w) => w.samplesMs);
    }

    if (pooledSamples && pooledSamples.length > 0) {
        return {
            status: 'computed_from_raw_samples',
            combinedP95Ms: percentileNearestRank(pooledSamples, 0.95),
            meanOfP95sForbidden: true,
            usedMeanOfP95s: false,
            sampleCount: pooledSamples.length,
            waveP95Ms,
            meanOfWaveP95MsForContrastOnly: meanOfWaveP95Ms,
            unit: 'ms',
        };
    }
    return {
        status: 'unavailable_from_percentiles',
        reason: 'unavailable_from_percentiles',
        combinedP95Ms: null,
        p95LatencyMs: null,
        meanOfP95sForbidden: true,
        usedMeanOfP95s: false,
        waveP95Ms,
        meanOfWaveP95MsForContrastOnly: meanOfWaveP95Ms,
        unit: 'ms',
        messageVi: 'Chỉ có p95 của từng wave nên không thể suy ra p95 hợp nhất: trung bình cộng các p95 bị cấm. Cần mẫu độ trễ thô để tính lại.',
    };
}

/** Percentage change; baseline === 0 returns null value/percent with ZERO_BASELINE and display text. */
export function percentChange(baseline, current) {
    const base = Number(baseline);
    const cur = Number(current);
    if (base === 0) {
        return { percent: null, value: null, reason: 'ZERO_BASELINE', display: 'N/A (mốc 0)', displayText: 'N/A (mốc 0)', unit: 'percent' };
    }
    if (!Number.isFinite(base) || !Number.isFinite(cur)) {
        return { percent: null, value: null, reason: 'INVALID_INPUT', display: 'chưa có mốc', displayText: 'chưa có mốc', unit: 'percent' };
    }
    const pct = ((cur - base) / Math.abs(base)) * 100;
    const rounded = round3(pct);
    return {
        percent: rounded,
        value: rounded,
        reason: null,
        display: `${rounded >= 0 ? '+' : ''}${rounded}%`,
        displayText: `${rounded >= 0 ? '+' : ''}${rounded}%`,
        unit: 'percent',
    };
}

function isTickViolating(tick, sla) {
    if (!tick || !sla) return false;
    if (sla.maxP95Ms !== undefined && Number(tick.p95LatencyMs) > Number(sla.maxP95Ms)) return true;
    if (sla.maxP99Ms !== undefined && sla.maxP99Ms !== null && Number(tick.p99LatencyMs) > Number(sla.maxP99Ms)) return true;
    if (sla.maxErrorRate !== undefined && Number(tick.errorRate) > Number(sla.maxErrorRate)) return true;
    return false;
}

function firstViolatingTickOf(timeline, sla) {
    for (const t of Array.isArray(timeline) ? timeline : []) {
        if (isTickViolating(t, sla)) return Number(t.tick);
    }
    return null;
}

const TICK_COLUMN_UNITS = Object.freeze({
    tick: 'tick (engine step index, không phải giây)',
    inflowRps: 'RPS',
    deliveredRps: 'RPS',
    throughputRps: 'RPS',
    queueDepth: 'engine queue units (RPS-per-tick tích lũy, xem reconcileTimelineConservation)',
    errorRate: 'ratio [0,1]',
    p95LatencyMs: 'ms',
    monthlyCostUsd: COST_UNIT_MONTHLY_CONFIG,
});

function tickFieldsOf(t, monthlyCostUsd) {
    if (!t) return null;
    return {
        inflowRps: Number(t.rps ?? 0),
        deliveredRps: Number(t.deliveredRps ?? 0),
        queueDepth: Number(t.queueDepth ?? 0),
        errorRate: Number(t.errorRate ?? 0),
        p95LatencyMs: Number(t.p95LatencyMs ?? 0),
        monthlyCostUsd: Number(monthlyCostUsd ?? 0),
    };
}

/** Build per-tick rows for one run/preview. Never includes `peakUtilization`. */
export function buildTickTable(runOrPreview, options = {}) {
    const preview = runOrPreview?.systemDesignPreview && typeof runOrPreview.systemDesignPreview === 'object'
        ? runOrPreview.systemDesignPreview
        : runOrPreview;
    const timeline = Array.isArray(preview?.timeline) ? preview.timeline : [];
    const monthlyCostUsd = options.monthlyCostUsd ?? runOrPreview?.monthlyCostUsd ?? preview?.monthlyCostUsd ?? 0;
    const rows = timeline.map((t) => ({
        tick: Number(t.tick),
        ...tickFieldsOf(t, monthlyCostUsd),
        throughputRps: Number(t.deliveredRps ?? 0),
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        columnUnits: TICK_COLUMN_UNITS,
    }));
    return {
        chartVisible: rows.length > 0,
        rows,
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        costNoteVi: 'monthlyCostUsd là chi phí mức chạy tính theo USD/tháng cho cấu hình topology, KHÔNG phải chi phí riêng của một tick.',
        columnUnits: TICK_COLUMN_UNITS,
    };
}

/** Safe public chart guard: CE or missing/empty timeline hides chart instead of fabricating ticks. */
export function safeBuildTickView(result, options = {}) {
    if (!result || result.verdict === 'CE') {
        return {
            chartVisible: false,
            reason: result?.verdict === 'CE' ? 'SIMULATOR_VERDICT_CE' : 'NO_SIMULATION_RESULT',
            rows: [],
            syntheticDataCreated: false,
            costUnit: COST_UNIT_MONTHLY_CONFIG,
        };
    }
    const preview = result.systemDesignPreview;
    if (!preview || !Array.isArray(preview.timeline) || preview.timeline.length === 0) {
        return {
            chartVisible: false,
            reason: 'NO_PUBLIC_TIMELINE',
            rows: [],
            syntheticDataCreated: false,
            costUnit: COST_UNIT_MONTHLY_CONFIG,
        };
    }
    const table = buildTickTable(result, options);
    return {
        chartVisible: table.chartVisible,
        reason: table.chartVisible ? null : 'NO_PUBLIC_TIMELINE',
        rows: table.rows,
        syntheticDataCreated: false,
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        columnUnits: TICK_COLUMN_UNITS,
    };
}

function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function previewOf(run) {
    if (run?.systemDesignPreview && typeof run.systemDesignPreview === 'object') return run.systemDesignPreview;
    return run && Array.isArray(run.timeline) ? run : {};
}

function inputFingerprintOf(meta) {
    if (meta?.inputFingerprint !== undefined && meta?.inputFingerprint !== null) return String(meta.inputFingerprint);
    if (meta?.publicWaves) return stableStringify(meta.publicWaves);
    return null;
}

/**
 * Compare A vs B per tick ONLY when revisionId, executorVersion, seed and input wave
 * fingerprint all match. Mismatches lock comparison (`locked: true`, `comparable: false`).
 */
export function compareSimulationAB(runA, runB, { metaA = {}, metaB = {}, sla = {} } = {}) {
    const previewA = previewOf(runA);
    const previewB = previewOf(runB);
    const costA = Number(runA?.monthlyCostUsd ?? previewA.monthlyCostUsd ?? 0);
    const costB = Number(runB?.monthlyCostUsd ?? previewB.monthlyCostUsd ?? 0);
    const lockBase = {
        comparable: false,
        locked: true,
        rows: [],
        chartVisible: false,
        firstViolatingTickA: null,
        firstViolatingTickB: null,
        costDeltaUsd: null,
    };

    if (metaA.revisionId !== metaB.revisionId) return { ...lockBase, reason: 'REVISION_MISMATCH' };
    if (metaA.executorVersion !== metaB.executorVersion) return { ...lockBase, reason: 'EXECUTOR_VERSION_MISMATCH' };
    const fpA = inputFingerprintOf(metaA);
    const fpB = inputFingerprintOf(metaB);
    if (metaA.seed !== metaB.seed || fpA !== fpB) {
        return { ...lockBase, reason: 'SEED_OR_INPUT_CHANGED' };
    }

    const timelineA = Array.isArray(previewA.timeline) ? previewA.timeline : [];
    const timelineB = Array.isArray(previewB.timeline) ? previewB.timeline : [];
    const byTickA = new Map(timelineA.map((t) => [Number(t.tick), t]));
    const byTickB = new Map(timelineB.map((t) => [Number(t.tick), t]));
    const allTicks = [...new Set([...byTickA.keys(), ...byTickB.keys()])].sort((a, b) => a - b);

    const rows = allTicks.map((tick) => {
        const a = tickFieldsOf(byTickA.get(tick), costA);
        const b = tickFieldsOf(byTickB.get(tick), costB);
        const base = a || b;
        return {
            tick,
            inflowRps: base.inflowRps,
            deliveredRps: base.deliveredRps,
            queueDepth: base.queueDepth,
            errorRate: base.errorRate,
            p95LatencyMs: base.p95LatencyMs,
            monthlyCostUsd: base.monthlyCostUsd,
            a: a ? { ...a, violatedSla: isTickViolating(byTickA.get(tick), sla) } : null,
            b: b ? { ...b, violatedSla: isTickViolating(byTickB.get(tick), sla) } : null,
            costUnit: COST_UNIT_MONTHLY_CONFIG,
            columnUnits: TICK_COLUMN_UNITS,
        };
    });

    const firstViolatingTickA = firstViolatingTickOf(timelineA, sla);
    const firstViolatingTickB = firstViolatingTickOf(timelineB, sla);

    return {
        comparable: true,
        locked: false,
        reason: null,
        rows,
        chartVisible: rows.length > 0,
        firstViolatingTickA,
        firstViolatingTickB,
        slaThresholdsUsed: { maxP95Ms: sla.maxP95Ms ?? null, maxP99Ms: sla.maxP99Ms ?? null, maxErrorRate: sla.maxErrorRate ?? null },
        violationRule: TICK_SLA_VIOLATION_RULE,
        monthlyCostUsdA: costA,
        monthlyCostUsdB: costB,
        costDeltaUsd: round3(costA - costB),
        costDeltaMeaning: 'costDeltaUsd = monthlyCostUsdA - monthlyCostUsdB (A so với B, đơn vị USD/tháng cấu hình)',
        extraCostBMinusAUsd: round3(costB - costA),
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        columnUnits: TICK_COLUMN_UNITS,
        topLevelRowSideNote: 'Các key phẳng inflowRps/deliveredRps/... trên mỗi row lấy từ phía A (nếu tick chỉ có ở B thì lấy từ B); số liệu hai bên đầy đủ nằm ở row.a và row.b. Không có peakUtilization trong row.',
    };
}

/** Recursive leaf-path diff of two topology structures (deterministic sorted keys). */
export function diffTopologyFieldPaths(topologyA, topologyB) {
    const changes = [];
    const walk = (a, b, path) => {
        if (isPlainObj(a) && isPlainObj(b)) {
            const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
            for (const key of keys) {
                const nextPath = path ? `${path}.${key}` : key;
                if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key)) {
                    changes.push({ path: nextPath, before: a[key] ?? null, after: b[key] ?? null });
                } else {
                    walk(a[key], b[key], nextPath);
                }
            }
            return;
        }
        if (Array.isArray(a) && Array.isArray(b)) {
            const maxLen = Math.max(a.length, b.length);
            for (let i = 0; i < maxLen; i++) {
                if (i >= a.length || i >= b.length) {
                    changes.push({ path: `${path}[${i}]`, before: a[i] ?? null, after: b[i] ?? null });
                } else {
                    walk(a[i], b[i], `${path}[${i}]`);
                }
            }
            return;
        }
        if (!sameLeaf(a, b)) changes.push({ path, before: a ?? null, after: b ?? null });
    };
    walk(topologyA, topologyB, '');
    return {
        changedFieldCount: changes.length,
        changedPaths: changes.map((c) => c.path),
        changes,
    };
}

function isPlainObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sameLeaf(a, b) {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
    return false;
}

function summarizeRunForFix(run, sla) {
    const preview = run?.systemDesignPreview || {};
    return {
        verdict: run?.verdict ?? null,
        reasonCode: run?.reasonCode ?? null,
        sloMet: Boolean(run?.sloMet ?? preview.sloMet),
        stars: run?.stars ?? preview.stars ?? 0,
        monthlyCostUsd: Number(run?.monthlyCostUsd ?? preview.monthlyCostUsd ?? 0),
        p95LatencyMs: preview.summary?.p95LatencyMs ?? null,
        errorRate: preview.summary?.errorRate ?? null,
        availability: preview.summary?.availability ?? null,
        firstViolatingTick: sla ? firstViolatingTickOf(preview.timeline, sla) : null,
    };
}

/**
 * Verify a single-field topology mutation and (when `options.simulateFn` + `options.spec`
 * are injected) run the simulator before/after to measure real improvement. Never returns
 * raw `crashReport` objects.
 */
export function verifySingleVariableFix(topologyB, mutatedSingleFieldTopology, options = {}) {
    const diff = diffTopologyFieldPaths(topologyB, mutatedSingleFieldTopology);
    const out = {
        changedFieldCount: diff.changedFieldCount,
        changedPaths: diff.changedPaths,
        singleVariable: diff.changedFieldCount === 1,
        verifiedSingleVariable: diff.changedFieldCount === 1,
        ranSimulator: false,
        before: null,
        after: null,
        improved: null,
    };
    if (typeof options.simulateFn === 'function' && options.spec) {
        const purpose = options.purpose || 'run';
        const runBefore = options.simulateFn(options.spec, topologyB, { purpose });
        const runAfter = options.simulateFn(options.spec, mutatedSingleFieldTopology, { purpose });
        const before = summarizeRunForFix(runBefore, options.sla);
        const after = summarizeRunForFix(runAfter, options.sla);
        const improved = (!before.sloMet && after.sloMet)
            || ((before.errorRate ?? 0) - (after.errorRate ?? 0) > 1e-9)
            || ((before.p95LatencyMs ?? 0) - (after.p95LatencyMs ?? 0) > 1e-6);
        return { ...out, ranSimulator: true, before, after, improved };
    }
    return out;
}

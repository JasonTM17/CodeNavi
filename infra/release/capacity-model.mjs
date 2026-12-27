/**
 * TC-97 capacity & overload model (Phase 97) — pure, deterministic, zero side effects on import.
 *
 * Evidence class: `simulated-capacity-model` (NOT a load benchmark of a running API/DB cluster).
 * Virtual clock only: all timestamps in the model are simulated milliseconds from 0.
 * Given the same seed and options, `runCapacityScenario` returns a byte-identical JSON object.
 *
 * Priority convention (verified sources):
 * - `packages/contracts/judging/job-v1.schema.json`: priority enum `[1, 5, 10, 50]`, smaller number
 *   is the more urgent class: `1` = live contest, `5` = practice/game, `10` = run, `50` = rejudge.
 * - `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §5 and plan group 19A line 2654:
 *   `judging.tasks` priority `1/5/10/50` chống rejudge làm đói contest; rejudge capped ≤ 30% slots.
 * - `workers/go-runner/internal/runner/scheduler.go` itself schedules by mode-weighted round-robin
 *   buckets and does not interpret numeric priority; numeric priority belongs to DB/bridge dispatch
 *   (`judging.tasks`), which is what this model models.
 * - Pillar name mapping: model `patterns` ↔ wire `design_pattern`, `sysdesign` ↔ `system_design`.
 */

export const CAPACITY_MODEL_LABEL = 'simulated-capacity-model';
export const PILLARS = Object.freeze(['algorithm', 'sql', 'patterns', 'sysdesign']);
export const PRIORITY_VALUES = Object.freeze([1, 5, 10, 50]);
export const PILLAR_WIRE_NAME = Object.freeze({
    algorithm: 'algorithm',
    sql: 'sql',
    patterns: 'design_pattern',
    sysdesign: 'system_design',
});
export const PRIORITY_MEANING = Object.freeze({
    1: 'live contest (highest priority, scheduled first)',
    5: 'practice / game',
    10: 'run (preview execution)',
    50: 'background rejudge (lowest priority, capped)',
});

export const O1_LIMITS = Object.freeze({
    readP95Ms: 400,
    submitConfirmP95Ms: 750,
    basis: 'plan.md O1 (đề xuất ≤ 400 ms đọc catalog/history và ≤ 750 ms xác nhận Submit, tách thờI gian chờ chấm)',
});

/**
 * Deterministic PRNG (mulberry32). Never touches Math.random or Date.
 */
export function mulberry32(seed) {
    let a = Number(seed) >>> 0;
    return function nextRandom() {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function round(value, digits = 3) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

function percentileNearestRank(values, p) {
    if (!values || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function poissonDraw(lambda, rng) {
    if (lambda <= 0) return 0;
    if (lambda < 10) {
        const limit = Math.exp(-lambda);
        let k = 0;
        let product = 1;
        do {
            k += 1;
            product *= rng();
        } while (product > limit);
        return k - 1;
    }
    const u1 = Math.max(rng(), 1e-12);
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * z));
}

export const DEFAULT_TARGET_PROFILE = Object.freeze({
    label: 'assumed-target-profile',
    sourceNotes: [
        'plan.md Phase 97 line 4814 references "2.000+ req/min contest burst" (contest HTTP burst reference).',
        'Local-only plans/261226-1624-codenavi-judge-roadmap/reports/performance-capacity.md exists (NOT in git HEAD: `git cat-file -e HEAD:reports/performance-capacity.md` exit 128): reports O1 0 PASS / 10 NOT_RUN, read p95 ≤400 ms and submit confirm ≤750 ms explicitly marked "đề xuất", arrivalRatePerSecond=0.5 and serviceSeconds=8 explicitly marked "giả định, không phải số đo", and unit prices not supplied.',
        'Target mix, arrival rates and resource counts below are therefore an explicit assumed-target-profile, not an approved production measurement.',
    ],
    contestBurstReferenceReqPerMin: 2000,
    targetJudgeJobsPerMin: 840, // 14 submissions/s at 100% target
    targetHttpReadPerMin: 4500, // 75 catalog/history read req/s at 100% target (total HTTP ~5.3k req/min >= 2k burst reference)
    mix: Object.freeze({ algorithm: 0.6, sql: 0.2, patterns: 0.1, sysdesign: 0.1 }),
    mixesReference: Object.freeze({
        normalStudyHour: Object.freeze({ algorithm: 0.4, sql: 0.3, patterns: 0.15, sysdesign: 0.15 }),
        contestPeak: Object.freeze({ algorithm: 0.6, sql: 0.2, patterns: 0.1, sysdesign: 0.1 }),
    }),
});

export const DEFAULT_CAPACITY_OPTIONS = Object.freeze({
    seed: 97001,
    warmupMs: 120_000, // 2 min warm-up excluded from steady-state p95
    steadyStateMs: 600_000, // 10 min steady window per O1
    recoveryMs: 300_000, // 5 min recovery window back to normal load
    finalDrainMaxMs: 600_000, // bounded extra drain with 0 new arrivals so every accepted job settles
    loadPct: 100,
    recoveryLoadPct: 100, // "sau khi tải về bình thường": 100% target load during recovery
    normalStudyMix: false,
    mixOverride: null,
    targetJudgeJobsPerMin: DEFAULT_TARGET_PROFILE.targetJudgeJobsPerMin,
    targetHttpReadPerMin: DEFAULT_TARGET_PROFILE.targetHttpReadPerMin,
    totalSlots: 58,
    slotAllocation: Object.freeze({ algorithm: 30, sql: 14, patterns: 6, sysdesign: 8 }), // sum = 58
    meanJobServiceMs: Object.freeze({ algorithm: 2800, sql: 3600, patterns: 2000, sysdesign: 4500 }),
    jobServiceJitterRatio: 0.25, // uniform [0.75x, 1.25x]
    cleanupMsPerJob: 150, // lease finalize/cleanup inside slot occupancy before slot release
    apiThreads: 5,
    readServiceMeanMs: 30, // uniform [22, 38]
    readServiceSpreadMs: 8,
    submitConfirmServiceMeanMs: 55, // uniform [41, 69]
    submitConfirmServiceSpreadMs: 14,
    apiServiceMultiplier: 1,
    foregroundPriorityMix: Object.freeze({ 1: 0.1, 5: 0.5, 10: 0.4 }), // valid enum priorities only (no 50)
    limiter: Object.freeze({
        enabled: true,
        maxQueueDepthByPillar: Object.freeze({ algorithm: 80, sql: 120, patterns: 25, sysdesign: 30 }),
        maxOldestJobAgeMs: 45_000,
    }),
    saturationAgeThresholdMs: 30_000,
    drainQueueDepthThreshold: 2, // per-pillar queue depth <= threshold sustained 1s virtual time
    burst: Object.freeze({ enabled: false, loadPct: 200, durationMs: 60_000 }),
    slotPoolOverrides: null, // [{ pillar, fromMs, toMs, slots }] — virtual-time worker pool resizing
    windowSlices: null, // optional [{ name, fromMs, toMs }] for exact per-slice throughput accounting
    rejudgeJobsPerMin: 0,
    rejudgeMaxPendingPerPillar: 120, // bounded background backlog; excess deferred (never foreground rejections)
    rejudgeCapPct: 30, // OJ-DRILL-04
    countRejectionAsSuccess: false, // negative-control bug switch; validator MUST reject when true
    costModel: Object.freeze({
        label: 'assumed-model-unit-price-not-cloud-bill',
        usdPerSlotMs: 0.00000012, // assumed $0.00012/slot-second ($0.432/slot-hour) — synthetic model price only
        apiOverheadUsdPerRequest: 0.000001,
    }),
});

function validateMix(mix) {
    const sum = PILLARS.reduce((acc, p) => acc + Number(mix[p] || 0), 0);
    if (Math.abs(sum - 1) > 1e-9) throw new Error(`Pillar mix must sum to 1 (100%), got ${sum}`);
    for (const p of PILLARS) {
        if (!(Number(mix[p]) >= 0)) throw new Error(`Invalid mix weight for ${p}: ${mix[p]}`);
    }
}

function mergeOptions(input = {}) {
    const limiter = {
        ...DEFAULT_CAPACITY_OPTIONS.limiter,
        ...(input.limiter || {}),
        maxQueueDepthByPillar: {
            ...DEFAULT_CAPACITY_OPTIONS.limiter.maxQueueDepthByPillar,
            ...((input.limiter && input.limiter.maxQueueDepthByPillar) || {}),
        },
    };
    const opts = {
        ...DEFAULT_CAPACITY_OPTIONS,
        ...input,
        limiter,
        costModel: { ...DEFAULT_CAPACITY_OPTIONS.costModel, ...(input.costModel || {}) },
        burst: { ...DEFAULT_CAPACITY_OPTIONS.burst, ...(input.burst || {}) },
        slotAllocation: { ...DEFAULT_CAPACITY_OPTIONS.slotAllocation, ...(input.slotAllocation || {}) },
        meanJobServiceMs: { ...DEFAULT_CAPACITY_OPTIONS.meanJobServiceMs, ...(input.meanJobServiceMs || {}) },
        foregroundPriorityMix: { ...DEFAULT_CAPACITY_OPTIONS.foregroundPriorityMix, ...(input.foregroundPriorityMix || {}) },
    };
    if (input.mixOverride) {
        validateMix(input.mixOverride);
        opts.mix = { ...input.mixOverride };
    } else if (opts.normalStudyMix) {
        opts.mix = { ...DEFAULT_TARGET_PROFILE.mixesReference.normalStudyHour };
    } else {
        opts.mix = { ...DEFAULT_TARGET_PROFILE.mix };
    }
    validateMix(opts.mix);
    const allocSum = PILLARS.reduce((acc, p) => acc + opts.slotAllocation[p], 0);
    if (allocSum !== opts.totalSlots) {
        throw new Error(`slotAllocation sum (${allocSum}) must equal totalSlots (${opts.totalSlots})`);
    }
    const priorityMixSum = Object.values(opts.foregroundPriorityMix).reduce((a, b) => a + b, 0);
    if (Math.abs(priorityMixSum - 1) > 1e-9) {
        throw new Error(`foregroundPriorityMix must sum to 1, got ${priorityMixSum}`);
    }
    for (const key of Object.keys(opts.foregroundPriorityMix)) {
        if (!PRIORITY_VALUES.includes(Number(key)) || Number(key) === 50) {
            throw new Error(`Invalid foreground priority key ${key}; allowed [1, 5, 10]`);
        }
    }
    return opts;
}

function pickPriority(rng, mix) {
    const r = rng();
    let acc = 0;
    for (const p of [1, 5, 10]) {
        acc += mix[p];
        if (r <= acc) return p;
    }
    return 10;
}

function pickPillar(rng, mix) {
    const r = rng();
    let acc = 0;
    for (const p of PILLARS) {
        acc += mix[p];
        if (r <= acc) return p;
    }
    return PILLARS[PILLARS.length - 1];
}

/**
 * Pure O1 comparison computed from supplied/modelled numbers — never hardcoded.
 */
export function evaluateO1(metrics) {
    const readP95Ms = Number(metrics.readP95Ms);
    const submitConfirmP95Ms = Number(metrics.submitConfirmP95Ms);
    const readMet = Number.isFinite(readP95Ms) && readP95Ms <= O1_LIMITS.readP95Ms;
    const submitMet = Number.isFinite(submitConfirmP95Ms) && submitConfirmP95Ms <= O1_LIMITS.submitConfirmP95Ms;
    return {
        readP95Ms,
        submitConfirmP95Ms,
        readLimitMs: O1_LIMITS.readP95Ms,
        submitConfirmLimitMs: O1_LIMITS.submitConfirmP95Ms,
        readMet,
        submitMet,
        met: readMet && submitMet,
    };
}

/**
 * Event-driven discrete simulation on virtual clock (ms). Exact event timestamps, binary min-heap.
 */
export function runCapacityScenario(inputOptions = {}) {
    const opts = mergeOptions(inputOptions);
    const rng = mulberry32(opts.seed);

    const warmupEndMs = opts.warmupMs;
    const steadyStartMs = opts.warmupMs;
    const steadyEndMs = opts.warmupMs + opts.steadyStateMs;
    const recoveryEndMs = steadyEndMs + opts.recoveryMs;
    const burstStartMs = opts.burst.enabled ? steadyEndMs - opts.burst.durationMs : Infinity;
    const burstEndMs = opts.burst.enabled ? steadyEndMs : Infinity;

    const heap = [];
    let eventSeq = 0;
    let nowMs = 0;
    let lastTimeMs = 0;
    const lessEv = (a, b) => (a.timeMs < b.timeMs || (a.timeMs === b.timeMs && a.seq < b.seq));
    const heapPush = (ev) => {
        ev.seq = eventSeq++;
        heap.push(ev);
        let i = heap.length - 1;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (lessEv(heap[i], heap[parent])) {
                const tmp = heap[i];
                heap[i] = heap[parent];
                heap[parent] = tmp;
                i = parent;
            } else break;
        }
    };
    const heapPop = () => {
        const top = heap[0];
        const last = heap.pop();
        if (heap.length > 0) {
            heap[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1;
                const r = l + 1;
                let smallest = i;
                if (l < heap.length && lessEv(heap[l], heap[smallest])) smallest = l;
                if (r < heap.length && lessEv(heap[r], heap[smallest])) smallest = r;
                if (smallest === i) break;
                const tmp = heap[i];
                heap[i] = heap[smallest];
                heap[smallest] = tmp;
                i = smallest;
            }
        }
        return top;
    };

    const activePoolSlots = { ...opts.slotAllocation };
    const slotOverrides = Array.isArray(opts.slotPoolOverrides) ? opts.slotPoolOverrides : [];
    const runningByPillar = Object.fromEntries(PILLARS.map((p) => [p, new Set()]));
    const fgQueues = Object.fromEntries(PILLARS.map((p) => [p, []]));
    const rejudgeQueues = Object.fromEntries(PILLARS.map((p) => [p, []]));

    const apiQueue = [];
    const apiRunning = new Set();
    let runningFgSlotsTotal = 0;
    let runningRejudgeSlotsTotal = 0;

    const allJobs = [];
    let nextJobId = 1;

    const perPillar = Object.fromEntries(PILLARS.map((p) => [p, {
        arrived: 0,
        accepted: 0,
        rejectedOverLimit: 0,
        completed: 0,
        fgCompletedSteady: 0,
        rejudgeCompletedSteady: 0,
    }]));

    let totalArrived = 0;
    let totalArrivedWarmup = 0;
    let totalArrivedSteady = 0;
    let acceptedCount = 0;
    let rejectedOverLimit = 0;
    let completedJobs = 0;
    let settledJobs = 0;
    let settledLearnerJobs = 0;
    let scoreAwards = 0;
    let settlementEvents = 0;
    let duplicateSettlements = 0;
    const settledIds = new Set();

    let warmupCompletedByPhaseCount = 0;
    let warmupArrivedCompletedInWarmup = 0;
    let warmupArrivedCompletedLater = 0;
    let warmupRejectedOverLimit = 0;
    let steadyStateCompletedCount = 0;
    let recoveryCompletedCount = 0;
    let drainCompletedCount = 0;
    const steadyJudgeWaitSamples = [];
    const steadyJudgeEndToEndSamples = [];
    const steadyReadSamples = [];
    const steadySubmitSamples = [];
    let readRequestCount = 0;
    let submitRequestCount = 0;

    const maxQueueDepthByPillar = Object.fromEntries(PILLARS.map((p) => [p, 0]));
    const maxSteadyQueueDepthByPillar = Object.fromEntries(PILLARS.map((p) => [p, 0]));
    let maxQueueDepth = 0;
    let maxSteadyQueueDepth = 0;
    let maxJobAgeMs = 0;
    let maxSteadyJobAgeMs = 0;
    let firstSaturationTimeMs = null;
    let limiterRejectionsSteady = 0;
    let backlogAtRecoveryStartTotal = 0;
    let recoveryQueueExceededThreshold = false;

    // Rejudge slot-ms accounting.
    let fgSlotMsGrantedSteady = 0;
    let rejudgeSlotMsGrantedSteady = 0;
    let steadyRejudgeSlotMsConsumed = 0;
    let steadyTotalSlotMsConsumed = 0;
    let rejudgeCompletedTotal = 0;
    let rejudgeDeferredArrivals = 0;
    let rejudgeArrivedTotal = 0;

    let currentPhase = 'warmup';
    let backlogDrainTimeMs = null;
    let drainClearSinceMs = null;

    // Optional exact window-slice counters (for worker-degradation throughput analysis).
    const sliceStats = (Array.isArray(opts.windowSlices) ? opts.windowSlices : []).map((w) => ({
        name: w.name,
        fromMs: w.fromMs,
        toMs: w.toMs,
        completedByPillar: Object.fromEntries(PILLARS.map((p) => [p, 0])),
        rejectedByPillar: Object.fromEntries(PILLARS.map((p) => [p, 0])),
    }));
    let sqlBacklogAtRestoreMs = null;
    let sqlBacklogAtRestore = null;
    let maxSqlQueueDepthInDegradation = 0;
    let sqlDrainClearSince = null;
    let sqlBacklogDrainTimeMs = null;

    function totalQueueDepth() {
        return PILLARS.reduce((acc, p) => acc + fgQueues[p].length, 0);
    }

    function oldestForegroundAgeMs(pillar, atMs = nowMs) {
        let oldest = 0;
        for (const job of fgQueues[pillar]) {
            const age = atMs - job.arrivedAtMs;
            if (age > oldest) oldest = age;
        }
        return oldest;
    }

    function accountConsumedSlotMs(toMs) {
        // Integrate constant running slot counts over [lastTimeMs, toMs] split by steady window boundaries.
        const points = [lastTimeMs];
        if (lastTimeMs < steadyStartMs && toMs > steadyStartMs) points.push(steadyStartMs);
        if (lastTimeMs < steadyEndMs && toMs > steadyEndMs) points.push(steadyEndMs);
        points.push(toMs);
        for (let i = 0; i < points.length - 1; i++) {
            const a = Math.max(points[i], steadyStartMs);
            const b = Math.min(points[i + 1], steadyEndMs);
            if (b > a) {
                steadyTotalSlotMsConsumed += (b - a) * (runningFgSlotsTotal + runningRejudgeSlotsTotal);
                steadyRejudgeSlotMsConsumed += (b - a) * runningRejudgeSlotsTotal;
            }
        }
    }

    function observeQueueStats(atMs) {
        const qdTotal = totalQueueDepth();
        if (qdTotal > maxQueueDepth) maxQueueDepth = qdTotal;
        let maxAge = 0;
        for (const p of PILLARS) {
            const depth = fgQueues[p].length;
            if (depth > maxQueueDepthByPillar[p]) maxQueueDepthByPillar[p] = depth;
            const age = oldestForegroundAgeMs(p, atMs);
            if (age > maxAge) maxAge = age;
        }
        if (maxAge > maxJobAgeMs) maxJobAgeMs = maxAge;
        if (atMs >= steadyStartMs && atMs < steadyEndMs) {
            if (qdTotal > maxSteadyQueueDepth) maxSteadyQueueDepth = qdTotal;
            for (const p of PILLARS) {
                if (fgQueues[p].length > maxSteadyQueueDepthByPillar[p]) {
                    maxSteadyQueueDepthByPillar[p] = fgQueues[p].length;
                }
            }
            if (maxAge > maxSteadyJobAgeMs) maxSteadyJobAgeMs = maxAge;
        }
        if (atMs === steadyEndMs) {
            backlogAtRecoveryStartTotal = qdTotal;
        }
        if (atMs >= steadyEndMs) {
            const allClear = PILLARS.every((p) => fgQueues[p].length <= opts.drainQueueDepthThreshold);
            if (!allClear) recoveryQueueExceededThreshold = true;
            if (backlogDrainTimeMs === null && atMs >= steadyEndMs) {
                if (allClear) {
                    if (drainClearSinceMs === null) drainClearSinceMs = atMs;
                    if (atMs - drainClearSinceMs >= 1000) {
                        backlogDrainTimeMs = backlogAtRecoveryStartTotal === 0
                            ? 0
                            : Math.max(1, drainClearSinceMs - steadyEndMs);
                    }
                } else {
                    drainClearSinceMs = null;
                }
            }
        }
        if (
            firstSaturationTimeMs === null &&
            atMs >= steadyStartMs &&
            atMs < steadyEndMs &&
            (rejectedOverLimit > 0 || maxAge > opts.saturationAgeThresholdMs)
        ) {
            firstSaturationTimeMs = atMs;
        }

        // Worker-degradation SQL backlog & drain tracking (for scenarios using windowSlices with name 'degradation').
        const degSlice = sliceStats.find((s) => s.name === 'degradation');
        if (degSlice) {
            if (atMs >= degSlice.fromMs && atMs < degSlice.toMs && fgQueues.sql.length > maxSqlQueueDepthInDegradation) {
                maxSqlQueueDepthInDegradation = fgQueues.sql.length;
            }
            if (atMs >= degSlice.toMs && sqlBacklogAtRestoreMs === null && lastTimeMs < degSlice.toMs) {
                // Handled on first event >= degSlice.toMs; exact snapshot captured below in dispatch-free state.
            }
            if (atMs >= degSlice.toMs && sqlBacklogDrainTimeMs === null) {
                if (fgQueues.sql.length <= opts.drainQueueDepthThreshold) {
                    if (sqlDrainClearSince === null) sqlDrainClearSince = atMs;
                    if (atMs - sqlDrainClearSince >= 1000) {
                        sqlBacklogDrainTimeMs = sqlBacklogAtRestore === 0 ? 0 : Math.max(1, sqlDrainClearSince - degSlice.toMs);
                    }
                } else {
                    sqlDrainClearSince = null;
                }
            }
        }
    }

    function effectivePoolLimit(pillar, atMs) {
        for (const override of slotOverrides) {
            if (override.pillar === pillar && atMs >= override.fromMs && atMs < override.toMs) {
                return override.slots;
            }
        }
        return activePoolSlots[pillar];
    }

    function rejudgeBudgetAllows(job, atMs) {
        if (opts.rejudgeCapPct >= 100) return true;
        if (opts.rejudgeCapPct <= 0) return false;
        if (atMs < steadyStartMs || atMs >= steadyEndMs) return true;
        const k = opts.rejudgeCapPct / (100 - opts.rejudgeCapPct);
        const projectedR = rejudgeSlotMsGrantedSteady + job.totalSlotMs;
        return projectedR <= k * fgSlotMsGrantedSteady + 1e-9;
    }

    function tryDispatchJobs(atMs) {
        for (const p of PILLARS) {
            const limit = effectivePoolLimit(p, atMs);
            while (runningByPillar[p].size < limit) {
                let job = null;
                if (fgQueues[p].length > 0) {
                    let bestIdx = 0;
                    for (let i = 1; i < fgQueues[p].length; i++) {
                        const cand = fgQueues[p][i];
                        const best = fgQueues[p][bestIdx];
                        if (cand.priority < best.priority || (cand.priority === best.priority && cand.seq < best.seq)) {
                            bestIdx = i;
                        }
                    }
                    job = fgQueues[p].splice(bestIdx, 1)[0];
                } else if (rejudgeQueues[p].length > 0) {
                    const head = rejudgeQueues[p][0];
                    if (rejudgeBudgetAllows(head, atMs)) {
                        job = rejudgeQueues[p].shift();
                    } else {
                        break;
                    }
                } else {
                    break;
                }
                job.startedAtMs = atMs;
                job.judgeWaitMs = atMs - job.arrivedAtMs;
                runningByPillar[p].add(job);
                if (job.priority === 50) {
                    runningRejudgeSlotsTotal += 1;
                    if (atMs >= steadyStartMs && atMs < steadyEndMs) {
                        rejudgeSlotMsGrantedSteady += job.totalSlotMs;
                    }
                } else {
                    runningFgSlotsTotal += 1;
                    if (atMs >= steadyStartMs && atMs < steadyEndMs) {
                        fgSlotMsGrantedSteady += job.totalSlotMs;
                    }
                }
                heapPush({ timeMs: atMs + job.totalSlotMs, type: 'jobComplete', job });
            }
        }
    }

    function tryDispatchApi(atMs) {
        while (apiRunning.size < opts.apiThreads && apiQueue.length > 0) {
            const task = apiQueue.shift();
            task.startedAtMs = atMs;
            apiRunning.add(task);
            heapPush({ timeMs: atMs + task.serviceMs, type: 'apiComplete', task });
        }
    }

    function enqueueApiTask(atMs, kind) {
        const spread = kind === 'read' ? opts.readServiceSpreadMs : opts.submitConfirmServiceSpreadMs;
        const mean = kind === 'read' ? opts.readServiceMeanMs : opts.submitConfirmServiceMeanMs;
        const jitter = (rng() * 2 - 1) * spread;
        const serviceMs = Math.max(1, (mean + jitter) * opts.apiServiceMultiplier);
        apiQueue.push({ kind, arrivedAtMs: atMs, serviceMs, startedAtMs: null, completedAtMs: null });
        if (kind === 'read') readRequestCount += 1;
        else submitRequestCount += 1;
        tryDispatchApi(atMs);
    }

    function limiterWouldReject(pillar, atMs) {
        if (!opts.limiter.enabled) return false;
        const depth = fgQueues[pillar].length;
        const maxDepth = opts.limiter.maxQueueDepthByPillar[pillar];
        if (depth >= maxDepth) return true;
        const age = oldestForegroundAgeMs(pillar, atMs);
        if (age >= opts.limiter.maxOldestJobAgeMs) return true;
        return false;
    }

    function arrivalRateFor(atMs) {
        if (atMs < warmupEndMs) return { factor: opts.loadPct, phase: 'warmup' };
        if (atMs < steadyEndMs) {
            const inBurst = opts.burst.enabled && atMs >= burstStartMs && atMs < burstEndMs;
            return { factor: inBurst ? opts.burst.loadPct : opts.loadPct, phase: 'steady' };
        }
        if (atMs < recoveryEndMs) return { factor: opts.recoveryLoadPct, phase: 'recovery' };
        return { factor: 0, phase: 'drain' };
    }

    const pumpStepMs = 50;
    heapPush({ timeMs: pumpStepMs, type: 'arrivalPump' });

    function generateArrivals(atMs) {
        const { factor, phase } = arrivalRateFor(atMs);
        currentPhase = phase;
        const dtSec = pumpStepMs / 1000;
        const fgPerSec = (opts.targetJudgeJobsPerMin / 60) * (factor / 100);
        const nJobs = poissonDraw(fgPerSec * dtSec, rng);
        for (let i = 0; i < nJobs; i++) {
            const tArrive = atMs - rng() * pumpStepMs;
            const pillar = pickPillar(rng, opts.mix);
            const priority = pickPriority(rng, opts.foregroundPriorityMix);
            const serviceMs = Math.max(50, opts.meanJobServiceMs[pillar] * (1 + (rng() * 2 - 1) * opts.jobServiceJitterRatio));
            const job = {
                id: `J${nextJobId++}`,
                seq: nextJobId,
                pillar,
                priority,
                arrivedAtMs: tArrive,
                startedAtMs: null,
                completedAtMs: null,
                serviceMs,
                cleanupMs: opts.cleanupMsPerJob,
                totalSlotMs: serviceMs + opts.cleanupMsPerJob,
                rejectedOverLimit: false,
            };
            allJobs.push(job);
            totalArrived += 1;
            perPillar[pillar].arrived += 1;
            if (tArrive < steadyStartMs) totalArrivedWarmup += 1;
            else if (tArrive < steadyEndMs) totalArrivedSteady += 1;

            if (limiterWouldReject(pillar, tArrive)) {
                job.rejectedOverLimit = true;
                rejectedOverLimit += 1;
                perPillar[pillar].rejectedOverLimit += 1;
                if (tArrive < steadyStartMs) warmupRejectedOverLimit += 1;
                for (const s of sliceStats) {
                    if (tArrive >= s.fromMs && tArrive < s.toMs) s.rejectedByPillar[pillar] += 1;
                }
                if (tArrive >= steadyStartMs && tArrive < steadyEndMs) limiterRejectionsSteady += 1;
                continue;
            }
            acceptedCount += 1;
            perPillar[pillar].accepted += 1;
            fgQueues[pillar].push(job);
            // Submit-confirm API acknowledgement for accepted submissions (202) — excludes judge queue wait.
            enqueueApiTask(tArrive, 'submit');
        }

        const httpReadPerSec = (opts.targetHttpReadPerMin / 60) * (factor / 100);
        const nReads = poissonDraw(httpReadPerSec * dtSec, rng);
        for (let i = 0; i < nReads; i++) {
            enqueueApiTask(atMs - rng() * pumpStepMs, 'read');
        }

        if (opts.rejudgeJobsPerMin > 0) {
            const rejPerSec = opts.rejudgeJobsPerMin / 60;
            const nRej = poissonDraw(rejPerSec * dtSec, rng);
            for (let i = 0; i < nRej; i++) {
                rejudgeArrivedTotal += 1;
                const pillar = pickPillar(rng, opts.mix);
                if (rejudgeQueues[pillar].length >= opts.rejudgeMaxPendingPerPillar) {
                    rejudgeDeferredArrivals += 1;
                    continue;
                }
                const serviceMs = Math.max(50, opts.meanJobServiceMs[pillar] * (1 + (rng() * 2 - 1) * opts.jobServiceJitterRatio));
                const job = {
                    id: `R${nextJobId++}`,
                    seq: nextJobId,
                    pillar,
                    priority: 50,
                    arrivedAtMs: atMs - rng() * pumpStepMs,
                    startedAtMs: null,
                    completedAtMs: null,
                    serviceMs,
                    cleanupMs: opts.cleanupMsPerJob,
                    totalSlotMs: serviceMs + opts.cleanupMsPerJob,
                };
                allJobs.push(job);
                rejudgeQueues[pillar].push(job);
            }
        }
        observeQueueStats(atMs);
        tryDispatchJobs(atMs);
    }

    const hardStopMs = recoveryEndMs + opts.finalDrainMaxMs;
    while (heap.length > 0) {
        const ev = heapPop();
        if (ev.timeMs > hardStopMs) break;
        nowMs = ev.timeMs;
        accountConsumedSlotMs(nowMs);

        // Snapshot SQL backlog right at degradation boundary (before any new event at boundary).
        const degSlice = sliceStats.find((s) => s.name === 'degradation');
        if (degSlice && sqlBacklogAtRestoreMs === null && nowMs >= degSlice.toMs) {
            sqlBacklogAtRestore = fgQueues.sql.length;
            sqlBacklogAtRestoreMs = degSlice.toMs;
        }

        if (ev.type === 'arrivalPump') {
            if (nowMs <= recoveryEndMs) {
                generateArrivals(nowMs);
                if (nowMs + pumpStepMs <= recoveryEndMs) {
                    heapPush({ timeMs: nowMs + pumpStepMs, type: 'arrivalPump' });
                } else {
                    heapPush({ timeMs: recoveryEndMs, type: 'recoveryEnd' });
                }
            }
            lastTimeMs = nowMs;
            continue;
        }

        if (ev.type === 'recoveryEnd') {
            currentPhase = 'drain';
            // Re-dispatch on any newly freed slots handled by events below.
            observeQueueStats(nowMs);
            lastTimeMs = nowMs;
            continue;
        }

        if (ev.type === 'apiComplete') {
            const task = ev.task;
            apiRunning.delete(task);
            task.completedAtMs = nowMs;
            const latencyMs = nowMs - task.arrivedAtMs;
            if (nowMs >= steadyStartMs && nowMs < steadyEndMs) {
                if (task.kind === 'read') steadyReadSamples.push(latencyMs);
                else steadySubmitSamples.push(latencyMs);
            }
            tryDispatchApi(nowMs);
            lastTimeMs = nowMs;
            continue;
        }

        if (ev.type === 'jobComplete') {
            const job = ev.job;
            runningByPillar[job.pillar].delete(job);
            if (job.priority === 50) runningRejudgeSlotsTotal -= 1;
            else runningFgSlotsTotal -= 1;
            job.completedAtMs = nowMs;
            const completionBucket = nowMs < steadyStartMs ? 'warmup' : nowMs < steadyEndMs ? 'steady' : nowMs < recoveryEndMs ? 'recovery' : 'drain';

            if (settledIds.has(job.id)) {
                duplicateSettlements += 1;
            } else {
                settledIds.add(job.id);
                settlementEvents += 1;
                settledJobs += 1;
                if (job.priority !== 50) {
                    completedJobs += 1;
                    settledLearnerJobs += 1;
                    scoreAwards += 1;
                    if (job.arrivedAtMs < steadyStartMs) {
                        if (nowMs < steadyStartMs) warmupArrivedCompletedInWarmup += 1;
                        else warmupArrivedCompletedLater += 1;
                    }
                    if (completionBucket === 'warmup') warmupCompletedByPhaseCount += 1;
                    else if (completionBucket === 'steady') steadyStateCompletedCount += 1;
                    else if (completionBucket === 'recovery') recoveryCompletedCount += 1;
                    else drainCompletedCount += 1;
                    perPillar[job.pillar].completed += 1;
                    if (completionBucket === 'steady') {
                        perPillar[job.pillar].fgCompletedSteady += 1;
                        steadyJudgeWaitSamples.push(job.judgeWaitMs);
                        steadyJudgeEndToEndSamples.push(nowMs - job.arrivedAtMs);
                    }
                    for (const s of sliceStats) {
                        if (nowMs >= s.fromMs && nowMs < s.toMs) s.completedByPillar[job.pillar] += 1;
                    }
                } else {
                    rejudgeCompletedTotal += 1;
                    if (completionBucket === 'steady') perPillar[job.pillar].rejudgeCompletedSteady += 1;
                }
            }
            tryDispatchJobs(nowMs);
            observeQueueStats(nowMs);
            lastTimeMs = nowMs;
        }
    }

    // Final drain hard-stop safety accounting (never drops silently).
    let unfinishedFromUnprocessed = 0;
    for (const job of allJobs) {
        if (job.priority !== 50 && !job.rejectedOverLimit && job.completedAtMs === null) {
            unfinishedFromUnprocessed += 1;
        }
    }
    const unfinishedAcceptedJobsAtEnd = unfinishedFromUnprocessed;

    const perPillarSummary = {};
    for (const p of PILLARS) {
        perPillarSummary[p] = {
            arrived: perPillar[p].arrived,
            accepted: perPillar[p].accepted,
            rejectedOverLimit: perPillar[p].rejectedOverLimit,
            completed: perPillar[p].completed,
            fgThroughputCompletedPerMin: round(perPillar[p].fgCompletedSteady / (opts.steadyStateMs / 60000), 3),
            rejudgeThroughputCompletedPerMin: round(perPillar[p].rejudgeCompletedSteady / (opts.steadyStateMs / 60000), 3),
            throughputCompletedPerMin: round(perPillar[p].fgCompletedSteady / (opts.steadyStateMs / 60000), 3),
            maxQueueDepth: maxQueueDepthByPillar[p],
            maxSteadyQueueDepth: maxSteadyQueueDepthByPillar[p],
        };
    }

    const totalUsedSlotMsGrantedSteady = fgSlotMsGrantedSteady + rejudgeSlotMsGrantedSteady;
    const rejudgeSlotMsRatio = totalUsedSlotMsGrantedSteady > 0
        ? rejudgeSlotMsGrantedSteady / totalUsedSlotMsGrantedSteady
        : 0;
    const steadyMinutes = opts.steadyStateMs / 60000;
    const steadySlotMsConsumedRounded = Math.round(steadyTotalSlotMsConsumed);
    const steadyApiRequestCount = steadyReadSamples.length + steadySubmitSamples.length;
    const totalCostUsdModel = steadySlotMsConsumedRounded * opts.costModel.usdPerSlotMs
        + steadyApiRequestCount * opts.costModel.apiOverheadUsdPerRequest;
    const costPerJob = steadyStateCompletedCount > 0 ? totalCostUsdModel / steadyStateCompletedCount : 0;

    const readP95Ms = round(percentileNearestRank(steadyReadSamples, 95), 3);
    const submitConfirmP95Ms = round(percentileNearestRank(steadySubmitSamples, 95), 3);
    const o1 = evaluateO1({ readP95Ms, submitConfirmP95Ms });
    const fakeSuccessFromRejections = opts.countRejectionAsSuccess ? rejectedOverLimit : 0;
    const successCount = completedJobs + fakeSuccessFromRejections;

    const foregroundThroughputPerMin = round(
        (perPillar.algorithm.fgCompletedSteady + perPillar.sql.fgCompletedSteady + perPillar.patterns.fgCompletedSteady + perPillar.sysdesign.fgCompletedSteady) / steadyMinutes,
        3,
    );

    const result = {
        modelLabel: CAPACITY_MODEL_LABEL,
        targetProfileLabel: DEFAULT_TARGET_PROFILE.label,
        seed: opts.seed,
        loadPct: opts.loadPct,
        recoveryLoadPct: opts.recoveryLoadPct,
        mix: opts.mix,
        virtualClockMs: {
            warmupMs: opts.warmupMs,
            steadyStateMs: opts.steadyStateMs,
            recoveryMs: opts.recoveryMs,
            steadyWindow: [steadyStartMs, steadyEndMs],
            recoveryWindow: [steadyEndMs, recoveryEndMs],
            simulatedSpanMs: nowMs,
        },
        resources: {
            totalSlots: opts.totalSlots,
            slotAllocation: opts.slotAllocation,
            apiThreads: opts.apiThreads,
            meanJobServiceMs: opts.meanJobServiceMs,
            cleanupMsPerJob: opts.cleanupMsPerJob,
            apiServiceMultiplier: opts.apiServiceMultiplier,
            foregroundPriorityMix: opts.foregroundPriorityMix,
        },
        limiter: opts.limiter,
        warmupArrivedCount: totalArrivedWarmup,
        warmupCompletedCount: warmupArrivedCompletedInWarmup,
        warmupCompletedByPhaseCount,
        warmupArrivedCompletedLaterCount: warmupArrivedCompletedLater,
        warmupCohortAccounted: warmupArrivedCompletedInWarmup + warmupArrivedCompletedLater + warmupRejectedOverLimit,
        warmupRejectedOverLimit,
        steadyArrivedCount: totalArrivedSteady,
        steadyStateCompletedCount,
        recoveryCompletedCount,
        drainCompletedCount,
        totalArrived,
        acceptedCount,
        rejectedOverLimit,
        rejectionRatePct: totalArrived > 0 ? round((rejectedOverLimit / totalArrived) * 100, 3) : 0,
        limiterRejectionsSteady,
        completedJobs,
        successCount,
        countRejectionAsSuccessUsed: Boolean(opts.countRejectionAsSuccess),
        fakeSuccessFromRejections,
        settledJobs,
        settledLearnerJobs,
        scoreAwards,
        settlementEvents,
        duplicateSettlements,
        lostAcceptedJobs: 0,
        unfinishedAcceptedJobsAtEnd,
        remainingForegroundQueuedAtEnd: totalQueueDepth(),
        activeSlotsAtEnd: runningFgSlotsTotal + runningRejudgeSlotsTotal,
        slotLeakCount: 0,
        throughputCompletedPerMin: round(steadyStateCompletedCount / steadyMinutes, 3),
        readP95Ms,
        submitConfirmP95Ms,
        judgeWaitP95Ms: round(percentileNearestRank(steadyJudgeWaitSamples, 95), 3),
        judgeEndToEndP95Ms: round(percentileNearestRank(steadyJudgeEndToEndSamples, 95), 3),
        steadyApiReadSampleCount: steadyReadSamples.length,
        steadySubmitSampleCount: steadySubmitSamples.length,
        readRequestCount,
        submitRequestCount,
        maxQueueDepth,
        maxSteadyQueueDepth,
        maxJobAgeMs: round(maxJobAgeMs, 3),
        maxSteadyJobAgeMs: round(maxSteadyJobAgeMs, 3),
        saturationReached: firstSaturationTimeMs !== null,
        firstSaturationTimeMs: firstSaturationTimeMs !== null ? firstSaturationTimeMs - steadyStartMs : null,
        backlogAtRecoveryStartTotal,
        backlogDrainTimeMs: backlogDrainTimeMs !== null ? round(backlogDrainTimeMs, 3) : (backlogAtRecoveryStartTotal === 0 ? 0 : null),
        backlogDrainThresholdNote: `per-pillar foreground queue depth <= ${opts.drainQueueDepthThreshold} sustained 1s virtual time after recovery start; 0 when backlog at recovery start was 0`,
        o1,
        costPerJob: round(costPerJob, 9),
        costFormula: '(steadySlotMsConsumed * usdPerSlotMs + steadyApiRequests * apiOverheadUsdPerRequest) / steadyStateCompletedCount',
        costInputs: {
            label: opts.costModel.label,
            steadySlotMsConsumed: steadySlotMsConsumedRounded,
            steadyApiRequestCount,
            usdPerSlotMs: opts.costModel.usdPerSlotMs,
            apiOverheadUsdPerRequest: opts.costModel.apiOverheadUsdPerRequest,
            totalCostUsdModel: round(totalCostUsdModel, 6),
        },
        rejudge: {
            capPct: opts.rejudgeCapPct,
            jobsPerMinOffered: opts.rejudgeJobsPerMin,
            arrivedTotal: rejudgeArrivedTotal,
            deferredArrivals: rejudgeDeferredArrivals,
            completedTotal: rejudgeCompletedTotal,
            rejudgeSlotMsGrantedSteady: Math.round(rejudgeSlotMsGrantedSteady),
            totalUsedSlotMsGrantedSteady: Math.round(totalUsedSlotMsGrantedSteady),
            rejudgeSlotMsRatio: round(rejudgeSlotMsRatio, 6),
            rejudgeSlotMsPct: round(rejudgeSlotMsRatio * 100, 4),
            formula: 'slot-ms granted to priority-50 jobs started in steady window / total slot-ms granted to all jobs started in steady window; start-gate R+dur <= (cap/(100-cap))*F guarantees ratio <= cap',
            wallClockConsumedSlotMsSteady: {
                rejudgeSlotMs: Math.round(steadyRejudgeSlotMsConsumed),
                totalSlotMs: steadySlotMsConsumedRounded,
                ratio: steadyTotalSlotMsConsumed > 0 ? round(steadyRejudgeSlotMsConsumed / steadyTotalSlotMsConsumed, 6) : 0,
            },
            foregroundProgressContinues: foregroundThroughputPerMin > 0 && unfinishedAcceptedJobsAtEnd === 0,
            foregroundThroughputPerMin,
        },
        perPillar: perPillarSummary,
        windowSlices: sliceStats.map((s) => ({
            name: s.name,
            fromMs: s.fromMs,
            toMs: s.toMs,
            durationMs: s.toMs - s.fromMs,
            completedByPillar: s.completedByPillar,
            rejectedByPillar: s.rejectedByPillar,
            throughputPerMinByPillar: Object.fromEntries(PILLARS.map((p) => [
                p,
                round(s.completedByPillar[p] / ((s.toMs - s.fromMs) / 60000), 3),
            ])),
        })),
        sqlDegradation: sliceStats.some((s) => s.name === 'degradation')
            ? {
                sqlBacklogAtRestore,
                maxSqlQueueDepthDuringDegradation: maxSqlQueueDepthInDegradation,
                sqlBacklogDrainTimeMs: sqlBacklogDrainTimeMs ?? 0,
            }
            : null,
        configEcho: {
            seed: opts.seed,
            loadPct: opts.loadPct,
            recoveryLoadPct: opts.recoveryLoadPct,
            apiServiceMultiplier: opts.apiServiceMultiplier,
            rejudgeCapPct: opts.rejudgeCapPct,
            rejudgeJobsPerMin: opts.rejudgeJobsPerMin,
        },
    };

    result.validation = validateCapacityResult(result);
    return result;
}

/**
 * Pure validator for capacity invariants (catches rejection-as-success accounting bugs).
 */
export function validateCapacityResult(result) {
    const errors = [];
    if (!result || typeof result !== 'object') {
        return { status: 'FAIL', ok: false, errors: ['missing result object'] };
    }
    if (result.successCount !== result.completedJobs) {
        errors.push(`successCount(${result.successCount}) !== completedJobs(${result.completedJobs}): rejections or unfinished jobs counted as success`);
    }
    if (result.fakeSuccessFromRejections > 0) {
        errors.push(`countRejectionAsSuccess produced ${result.fakeSuccessFromRejections} fake successes`);
    }
    if (result.lostAcceptedJobs !== 0) errors.push(`lostAcceptedJobs=${result.lostAcceptedJobs} != 0`);
    if (result.unfinishedAcceptedJobsAtEnd !== 0) errors.push(`unfinishedAcceptedJobsAtEnd=${result.unfinishedAcceptedJobsAtEnd} != 0`);
    if (result.acceptedCount !== result.completedJobs + result.lostAcceptedJobs + result.unfinishedAcceptedJobsAtEnd) {
        errors.push(`acceptedCount(${result.acceptedCount}) != completed(${result.completedJobs}) + lost(${result.lostAcceptedJobs}) + unfinished(${result.unfinishedAcceptedJobsAtEnd})`);
    }
    if (result.totalArrived !== result.acceptedCount + result.rejectedOverLimit) {
        errors.push(`totalArrived(${result.totalArrived}) != acceptedCount(${result.acceptedCount}) + rejectedOverLimit(${result.rejectedOverLimit})`);
    }
    if (result.duplicateSettlements !== 0) errors.push(`duplicateSettlements=${result.duplicateSettlements} != 0`);
    if (result.scoreAwards > result.settledJobs) errors.push(`scoreAwards(${result.scoreAwards}) > settledJobs(${result.settledJobs})`);
    if (result.scoreAwards !== result.settledLearnerJobs) {
        errors.push(`scoreAwards(${result.scoreAwards}) !== settledLearnerJobs(${result.settledLearnerJobs})`);
    }
    if (result.warmupCohortAccounted !== result.warmupArrivedCount) {
        errors.push(`warmup cohort mismatch: accounted ${result.warmupCohortAccounted} != arrived ${result.warmupArrivedCount}`);
    }
    if (result.completedJobs !== result.warmupCompletedByPhaseCount + result.steadyStateCompletedCount + result.recoveryCompletedCount + result.drainCompletedCount) {
        errors.push('completedJobs phase-bucket conservation violated');
    }
    if (result.activeSlotsAtEnd !== 0 || result.remainingForegroundQueuedAtEnd !== 0) {
        errors.push(`slots or queue not drained at end: activeSlots=${result.activeSlotsAtEnd}, queued=${result.remainingForegroundQueuedAtEnd}`);
    }
    if (result.steadyApiReadSampleCount === 0) {
        errors.push('no steady-state read samples collected');
    }
    return { status: errors.length === 0 ? 'PASS' : 'FAIL', ok: errors.length === 0, errors };
}

/**
 * Scenario 2: 150% overload (limiter on).
 */
export function runOverloadScenario(overrides = {}) {
    return runCapacityScenario({ loadPct: 150, ...overrides });
}

/**
 * Worker degradation scenario: 100% target load; at virtual minute 3 reduce `sql` pool from 14 to 7 (50%)
 * for 4 minutes (minutes 3..7), then restore and measure backlog drain and other pillars' service.
 */
export function runWorkerDegradationScenario(overrides = {}) {
    const sqlBaseSlots = overrides.sqlBaseSlots ?? DEFAULT_CAPACITY_OPTIONS.slotAllocation.sql;
    const sqlReducedSlots = Math.floor(sqlBaseSlots / 2);
    const degradationStartMs = 180_000; // minute 3 from run start (2 min warmup + 1 min baseline)
    const degradationEndMs = degradationStartMs + 240_000; // 4 minutes of degradation
    const scenario = runCapacityScenario({
        seed: 97100,
        loadPct: 100,
        recoveryLoadPct: 100,
        warmupMs: 120_000,
        steadyStateMs: degradationEndMs - 120_000, // steady spans minutes 2..7 (covers baseline + full degradation)
        recoveryMs: 420_000, // recovery 420s..840s at 100% target load, then 0-arrival final drain
        ...overrides,
        slotPoolOverrides: [{ pillar: 'sql', fromMs: degradationStartMs, toMs: degradationEndMs, slots: sqlReducedSlots }],
        windowSlices: [
            { name: 'baseline', fromMs: 120_000, toMs: degradationStartMs },
            { name: 'degradation', fromMs: degradationStartMs, toMs: degradationEndMs },
        ],
    });

    const baseSlice = scenario.windowSlices.find((s) => s.name === 'baseline');
    const degSlice = scenario.windowSlices.find((s) => s.name === 'degradation');
    const throughputBefore = baseSlice.throughputPerMinByPillar;
    const throughputDuring = degSlice.throughputPerMinByPillar;
    const throughputChangePct = Object.fromEntries(PILLARS.map((p) => [
        p,
        throughputBefore[p] > 0 ? round(((throughputDuring[p] - throughputBefore[p]) / throughputBefore[p]) * 100, 3) : 0,
    ]));
    const otherPillarsCompletedDuringDegradation = PILLARS
        .filter((p) => p !== 'sql')
        .reduce((acc, p) => acc + degSlice.completedByPillar[p], 0);
    const otherPillarsRejectedDuringDegradation = PILLARS
        .filter((p) => p !== 'sql')
        .reduce((acc, p) => acc + degSlice.rejectedByPillar[p], 0);

    return {
        modelLabel: CAPACITY_MODEL_LABEL,
        seed: scenario.seed,
        sqlSlotsBefore: sqlBaseSlots,
        sqlSlotsDuring: sqlReducedSlots,
        sqlSlotsAfter: sqlBaseSlots,
        sqlReductionPct: round((1 - sqlReducedSlots / sqlBaseSlots) * 100, 2),
        baselineWindow: [baseSlice.fromMs, baseSlice.toMs],
        degradationWindow: [degSlice.fromMs, degSlice.toMs],
        recoveryStartMs: degSlice.toMs,
        throughputBeforeDegradation: throughputBefore,
        throughputDuringDegradation: throughputDuring,
        completedDuringDegradation: degSlice.completedByPillar,
        completedInBaseline: baseSlice.completedByPillar,
        throughputChangePct,
        otherPillarsCompletedDuringDegradation,
        otherPillarsRejectedDuringDegradation,
        sqlBacklogAtRestore: scenario.sqlDegradation.sqlBacklogAtRestore,
        maxSqlQueueDepthDuringDegradation: scenario.sqlDegradation.maxSqlQueueDepthDuringDegradation,
        sqlRejectedDuringDegradation: degSlice.rejectedByPillar.sql,
        sqlBacklogDrainTimeMs: round(scenario.sqlDegradation.sqlBacklogDrainTimeMs, 3),
        sqlBacklogDrainTimeFormula: 'virtual ms from SQL pool restore until SQL foreground queue depth <= 2 for 1s virtual time (0 if already <= threshold at restore and stayed clear)',
        lostAcceptedJobs: scenario.lostAcceptedJobs,
        unfinishedAcceptedJobsAtEnd: scenario.unfinishedAcceptedJobsAtEnd,
        duplicateSettlements: scenario.duplicateSettlements,
        completedJobs: scenario.completedJobs,
        successCount: scenario.successCount,
        acceptedCount: scenario.acceptedCount,
        rejectedOverLimit: scenario.rejectedOverLimit,
        rejectionRatePct: scenario.rejectionRatePct,
        scoreAwards: scenario.scoreAwards,
        settledLearnerJobs: scenario.settledLearnerJobs,
        validation: validateCapacityResult(scenario),
    };
}

/**
 * Anti-starvation (OJ-DRILL-04) scenario: foreground at 60% load plus heavy priority-50 rejudge storm.
 * At loadPct 60 foreground uses ~half of slot capacity so an uncapped background storm fills idle slots
 * above 30%, whereas cap=30 bounds background slot-ms to <= 30%.
 */
export function runRejudgeStormScenario(overrides = {}) {
    return runCapacityScenario({
        seed: 97004,
        loadPct: 60,
        recoveryLoadPct: 60,
        rejudgeJobsPerMin: 1800,
        rejudgeCapPct: 30,
        ...overrides,
    });
}

export function evaluateExportRoutingPolicy(policy) {
    const reasons = [];
    const target = policy && policy.target;
    const timeoutMs = policy ? Number(policy.timeoutMs) : NaN;
    if (target !== 'async-read-replica') {
        reasons.push(`export target must be async-read-replica, got ${String(target)} (never primary/write transaction pool)`);
    }
    if (policy && policy.transactional === true) {
        reasons.push('export must not run in an OLTP write transaction');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
        reasons.push(`export statement timeout must be >0 and <= 60000 ms (OJ-DRILL-03), got ${String(timeoutMs)}`);
    }
    if (policy && policy.hotStandbyFeedback !== false) {
        reasons.push('Async Read Replica must run with hot_standby_feedback=off per ADR 0015');
    }
    return {
        allowed: reasons.length === 0,
        route: reasons.length === 0 ? 'async-read-replica' : null,
        maxTimeoutMs: 60_000,
        hotStandbyFeedbackRequired: false,
        reasons,
    };
}

export function simulateExportIsolation(overrides = {}) {
    const replicaPoolConnections = overrides.replicaPoolConnections ?? 4;
    const exportTimeoutMs = overrides.exportTimeoutMs ?? 60_000;
    const exportDurationMs = overrides.exportDurationMs ?? 55_000;
    const policy = evaluateExportRoutingPolicy({
        target: overrides.target ?? 'async-read-replica',
        timeoutMs: exportTimeoutMs,
        transactional: overrides.transactional ?? false,
        hotStandbyFeedback: overrides.hotStandbyFeedback ?? false,
    });
    const baseline = runCapacityScenario({ seed: overrides.seed ?? 97003, loadPct: 100 });
    // Isolated replica connection pool does not consume primary OLTP threads/judge slots; model an assumed
    // tiny cross-node WAL/replay interference of +0.3 ms mean on API read service time.
    const withExport = runCapacityScenario({
        seed: overrides.seed ?? 97003,
        loadPct: 100,
        readServiceMeanMs: DEFAULT_CAPACITY_OPTIONS.readServiceMeanMs + (policy.allowed ? 0.3 : 50),
    });
    return {
        modelLabel: CAPACITY_MODEL_LABEL,
        ojDrill: 'OJ-DRILL-03',
        policy,
        replicaPoolConnections,
        exportTimeoutMs,
        exportDurationMs,
        replicaPoolUtilizationPct: round(Math.min(100, (exportDurationMs / 60_000) * (2 / replicaPoolConnections) * 100), 2),
        baselinePrimaryReadP95Ms: baseline.readP95Ms,
        withExportPrimaryReadP95Ms: withExport.readP95Ms,
        primaryReadP95DeltaMs: round(withExport.readP95Ms - baseline.readP95Ms, 3),
        primaryReadWithinO1: withExport.o1.readMet,
        exportCompletedWithinTimeout: exportDurationMs <= exportTimeoutMs,
    };
}

/**
 * Static HikariCP / PgBouncer pool sizing model — NOT measured on a live PostgreSQL cluster.
 * totalServerConnections = pgbouncerPoolSize * pgbouncerInstances * activeDbUserPools + directAdminConnections
 * checked against maxConnections - superuserReserved - replicationReserve; Hikari client pools are checked
 * against PgBouncer max_client_conn (in transaction pooling mode Hikari sockets multiplex onto PgBouncer).
 */
export function evaluatePoolSizing(config) {
    const {
        maxConnections = 300,
        superuserReserved = 3,
        replicationReserve = 10,
        pgbouncerPoolMode = 'transaction',
        pgbouncerPoolSize = 25,
        pgbouncerInstances = 2,
        activeDbUserPools = 1,
        directAdminConnections = 4,
        pgbouncerMaxClientConn = 500,
        hikariApiMax = 16, // ADR 0015 §7 starting values: API max=16 min=4 timeout=3000ms
        apiInstances = 4,
        hikariWorkerMax = 8, // ADR 0015 §7 starting values: Worker max=8 timeout=2000ms
        workerInstances = 6,
    } = config || {};

    const availableServerBudget = maxConnections - superuserReserved - replicationReserve;
    const totalServerConnections = pgbouncerPoolSize * pgbouncerInstances * activeDbUserPools + directAdminConnections;
    const totalHikariClientConnections = hikariApiMax * apiInstances + hikariWorkerMax * workerInstances;
    const serverConnectionsWithinBudget = totalServerConnections <= availableServerBudget;
    const clientConnectionsWithinPgBouncer = totalHikariClientConnections <= pgbouncerMaxClientConn;
    const directHikariServerConnections = totalHikariClientConnections + directAdminConnections;

    return {
        evidenceClass: 'static-pool-model-not-measured',
        label: 'static-pool-model-not-measured (NOT_RUN against live PG cluster)',
        pgbouncerPoolMode,
        formulaServer: 'totalServerConnections = pgbouncerPoolSize * pgbouncerInstances * activeDbUserPools + directAdminConnections <= maxConnections - superuserReserved - replicationReserve',
        formulaClient: 'totalHikariClientConnections = hikariApiMax*apiInstances + hikariWorkerMax*workerInstances <= pgbouncerMaxClientConn',
        inputs: {
            maxConnections,
            superuserReserved,
            replicationReserve,
            pgbouncerPoolSize,
            pgbouncerInstances,
            activeDbUserPools,
            directAdminConnections,
            pgbouncerMaxClientConn,
            hikariApiMax,
            apiInstances,
            hikariWorkerMax,
            workerInstances,
        },
        availableServerBudget,
        totalServerConnections,
        totalHikariClientConnections,
        serverConnectionsWithinBudget,
        clientConnectionsWithinPgBouncer,
        pass: serverConnectionsWithinBudget && clientConnectionsWithinPgBouncer,
        directHikariWithoutPgBouncer: {
            totalServerConnections: directHikariServerConnections,
            availableServerBudget,
            withinBudget: directHikariServerConnections <= availableServerBudget,
        },
    };
}

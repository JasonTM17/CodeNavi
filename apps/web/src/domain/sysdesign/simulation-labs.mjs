/**
 * Pure browser-safe domain helpers for Phase 72 (tick table, star tiers, conservation gate)
 * and Phase 73 (hypothesis-first fault scenarios, resilience levers, load/queue SVG chart
 * and redundancy-cost vs recovery-objective comparison).
 *
 * Browser-safe: zero node:* imports, zero DOM access, zero network calls, zero side effects
 * on import, deterministic (no Math.random / Date.now). All simulator outputs consumed here
 * come from `systemDesignPreview` on PUBLIC waves only; private crash reports or hidden wave
 * identifiers are rejected with `HIDDEN_DATA_FORBIDDEN`.
 */

import {
    checkQueueConservationStep,
    reconcileTimelineConservation,
    summarizeLatencyDistribution,
    combineWavePercentiles,
    percentChange,
    safeBuildTickView,
    COST_UNIT_MONTHLY_CONFIG,
} from './simulation-ledger.mjs';

export const SIMULATION_LABS_VERSION = 'simulation-labs-v1';
export const HIDDEN_DATA_FORBIDDEN = 'HIDDEN_DATA_FORBIDDEN';
export const CONSERVATION_FORMULA_TEXT = 'queueEnd = queueStart + in - served - dropped';

export const HYPOTHESIS_MIN_STATEMENT_CHARS = 20;
export const HYPOTHESIS_OUTCOME_OPTIONS = Object.freeze(['AC', 'WA']);
export const HYPOTHESIS_GATE_RULE = Object.freeze({
    minStatementChars: HYPOTHESIS_MIN_STATEMENT_CHARS,
    minLengthUnit: 'ký tự Unicode sau khi trim và gộp mọi chuỗi khoảng trắng liên tiếp thành 1 dấu cách',
    allowedOutcomes: HYPOTHESIS_OUTCOME_OPTIONS,
    ruleTextVi: `Giả thuyết phải có ít nhất ${HYPOTHESIS_MIN_STATEMENT_CHARS} ký tự (đã gộp khoảng trắng) và chọn rõ kết quả dự đoán AC hoặc WA trước khi simulator được gọi.`,
});

/** Five Phase 73 hypothesis-first scenario descriptors (public metadata only). */
export const HYPOTHESIS_SCENARIOS = Object.freeze([
    Object.freeze({
        id: 'cache_expiry',
        labelVi: 'Cache hết hạn / stampede',
        mechanism: 'cache_expiry_stampede',
        slug: '03-cache-stampede-midnight',
        faultKind: null,
        promptVi: 'Dự đoán điều gì xảy ra trên public wave Midnight TTL Expiry khi cache hết hạn/flush mà thiếu cơ chế chống dồn (singleflight).',
    }),
    Object.freeze({
        id: 'conn_pool',
        labelVi: 'Connection pool cạn',
        mechanism: 'connection_pool_exhaustion',
        slug: '05-connection-pool-apocalypse',
        faultKind: null,
        promptVi: 'Dự đoán verdict trên public wave Scaled Fleet Steady khi topology khởi đầu mở quá nhiều kết nối DB vượt maxConnections.',
    }),
    Object.freeze({
        id: 'retry_storm',
        labelVi: 'Retry dồn (retry storm)',
        mechanism: 'retry_storm_cascade',
        slug: '04-flash-sale-tsunami',
        faultKind: null,
        promptVi: 'Dự đoán verdict trên public wave Pre-Sale Queue khi app_server dùng retryPolicy = immediate và lỗi downstream bị khuếch đại.',
    }),
    Object.freeze({
        id: 'primary_failure',
        labelVi: 'Primary lỗi (node_unhealthy)',
        mechanism: 'node_unhealthy_primary',
        slug: '07-friday-primary-failover',
        faultKind: 'node_unhealthy',
        faultTargetType: 'primary_db',
        promptVi: 'Dự đoán verdict trên public wave Friday Afternoon Traffic (bản clone công khai gắn fault node_unhealthy vào primary_db tại tick 1–4) khi primary_db chỉ có 1 bản sao.',
    }),
    Object.freeze({
        id: 'deploy_rollout',
        labelVi: 'Triển khai cuốn chiếu (deploy_rollout)',
        mechanism: 'deploy_rollout_drain',
        slug: '17-rolling-deploy-zero-downtime',
        faultKind: 'deploy_rollout',
        faultTargetType: 'app_server',
        promptVi: 'Dự đoán verdict trên public wave Normal Day Traffic (bản clone công khai gắn fault deploy_rollout app_server tại tick 2–4) khi cụm app chỉ có 1 replica.',
    }),
]);

/** Exact Phase 73 lever → real engine config field mapping (validated + read by simulator). */
export const P73_2_LEVER_FIELD_MAP = Object.freeze([
    Object.freeze({
        id: 'queue',
        groupVi: 'queue (dung lượng hàng đợi)',
        configKey: 'queueMaxDepth',
        configPath: 'message_queue.config.queueMaxDepth',
        nodeType: 'message_queue',
        schemaContainer: 'NodeConfig',
        metricLabel: 'queueDepthPeak (đơn vị tồn đỉnh public)',
        metricUnit: 'requests (queue units)',
    }),
    Object.freeze({
        id: 'retry_policy',
        groupVi: 'giới hạn gọi lại — chính sách retry',
        configKey: 'retryPolicy',
        configPath: 'app_server.config.retryPolicy',
        nodeType: 'app_server',
        schemaContainer: 'NodeConfig',
        metricLabel: 'errorRate (tỉ lệ lỗi public summary)',
        metricUnit: 'ratio [0,1]',
    }),
    Object.freeze({
        id: 'rate_limit_rps',
        groupVi: 'giới hạn gọi lại — giới hạn tốc độ ở gateway',
        configKey: 'rateLimitRps',
        configPath: 'api_gateway.config.rateLimitRps',
        nodeType: 'api_gateway',
        schemaContainer: 'NodeConfig',
        metricLabel: 'errorRate (tỉ lệ lỗi public summary)',
        metricUnit: 'ratio [0,1]',
    }),
    Object.freeze({
        id: 'shard_key_quality',
        groupVi: 'phân vùng khách hàng — chất lượng khóa shard',
        configKey: 'shardKeyQuality',
        configPath: 'sharded_db.config.shardKeyQuality',
        nodeType: 'sharded_db',
        schemaContainer: 'NodeConfig',
        metricLabel: 'p95LatencyMs (p95 đỉnh public, ms)',
        metricUnit: 'ms',
    }),
    Object.freeze({
        id: 'shard_count',
        groupVi: 'phân vùng khách hàng — số phân mảnh',
        configKey: 'shardCount',
        configPath: 'sharded_db.config.shardCount',
        nodeType: 'sharded_db',
        schemaContainer: 'NodeConfig',
        metricLabel: 'p95LatencyMs (p95 đỉnh public, ms)',
        metricUnit: 'ms',
    }),
    Object.freeze({
        id: 'fallback_edge',
        groupVi: 'đường dự phòng — cạnh fallback',
        configKey: 'kind',
        configPath: 'edges[].kind (giá trị "fallback" thay cho "sync")',
        nodeType: null,
        schemaContainer: 'TopologyEdge.kind (EdgeKind)',
        metricLabel: 'verdict (verdict trên public wave)',
        metricUnit: 'AC | WA | CE',
    }),
]);

const COST_UNIT_SHORT = 'USD/tháng (cấu hình chạy)';

const round3 = (v) => {
    const r = Math.round(Number(v) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

const round2 = (v) => {
    const r = Math.round(Number(v) * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
};

export function escapeXml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

/**
 * Guard a simulator `systemDesignPreview` so only public waves/timeline and public-safe
 * fields are admitted. Throws an Error with `.code = 'HIDDEN_DATA_FORBIDDEN'` on any leak.
 */
export function assertPublicPreview(preview, extraForbiddenTokens = []) {
    if (!preview || typeof preview !== 'object' || Array.isArray(preview)) {
        throw Object.assign(new Error('Missing systemDesignPreview object'), { code: HIDDEN_DATA_FORBIDDEN });
    }
    const forbiddenKeys = ['crashReport', 'crashes', 'nodeStats', 'hiddenWaves', 'hiddenFaultSchedules', 'peakUtilizationWaveLeak'];
    for (const key of forbiddenKeys) {
        if (Object.hasOwn(preview, key)) {
            throw Object.assign(new Error(`Public preview contains forbidden field '${key}'`), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    for (const w of Array.isArray(preview.waves) ? preview.waves : []) {
        if (!w || w.visibility !== 'public') {
            throw Object.assign(new Error('Preview wave without visibility=public rejected'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    for (const t of Array.isArray(preview.timeline) ? preview.timeline : []) {
        if (!t || (t.visibility !== undefined && t.visibility !== 'public')) {
            throw Object.assign(new Error('Preview timeline entry with non-public visibility rejected'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    const serialized = JSON.stringify(preview);
    for (const token of extraForbiddenTokens || []) {
        if (token && String(token).length > 0 && serialized.includes(String(token))) {
            throw Object.assign(new Error('Preview contains a private wave identifier token'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    return true;
}

/**
 * Star-tier conditions 1★/2★/3★ directly from `spec.sla` using simulator.ts's exact rule:
 * verdict AC (sloMet true) and monthlyCostUsd <= hardBudgetUsd (1★ threshold), <= silverBudgetUsd
 * (2★ threshold), <= goldBudgetUsd (3★ threshold). Threshold pass vs exact achieved stars are
 * both reported so there is no ambiguity.
 */
export function computeStarTiers(spec, run) {
    const sla = spec?.sla || {};
    const hardBudgetUsd = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1e9;
    const silverBudgetUsd = sla.silverBudgetUsd ?? hardBudgetUsd * 0.85;
    const goldBudgetUsd = sla.goldBudgetUsd ?? hardBudgetUsd * 0.65;
    const preview = run?.systemDesignPreview || (run && Array.isArray(run.timeline) ? run : {});
    const monthlyCostUsd = Number(run?.monthlyCostUsd ?? preview.monthlyCostUsd ?? 0);
    const verdict = run?.verdict ?? (run?.sloMet ? 'AC' : 'WA');
    const sloMet = Boolean(run?.sloMet ?? preview.sloMet);
    const engineStars = Number(run?.stars ?? preview.stars ?? 0);
    const acMet = verdict === 'AC' && sloMet;

    const defs = [
        { star: 1, budgetField: 'hardBudgetUsd', thresholdCostUsd: hardBudgetUsd },
        { star: 2, budgetField: 'silverBudgetUsd', thresholdCostUsd: silverBudgetUsd },
        { star: 3, budgetField: 'goldBudgetUsd', thresholdCostUsd: goldBudgetUsd },
    ];
    const tiers = defs.map((d) => {
        const criteria = [
            {
                id: 'ac_slo_met',
                labelVi: 'Đạt verdict AC và sloMet = true (mọi wave công khai đạt SLA, không lỗi fatal)',
                currentValue: verdict,
                thresholdValue: 'AC',
                comparator: '===',
                unit: '',
                met: acMet,
            },
            {
                id: 'cost_within_budget',
                labelVi: `Chi phí cấu hình <= ${d.budgetField} (${d.thresholdCostUsd} USD/tháng)`,
                currentValue: monthlyCostUsd,
                thresholdValue: d.thresholdCostUsd,
                comparator: '<=',
                unit: 'USD/tháng',
                met: monthlyCostUsd <= d.thresholdCostUsd,
            },
        ];
        const thresholdMet = criteria.every((c) => c.met);
        return {
            star: d.star,
            label: `${d.star}★`,
            budgetField: d.budgetField,
            thresholdCostUsd: d.thresholdCostUsd,
            criteria,
            thresholdMet,
            achievedExactly: engineStars === d.star,
        };
    });

    const summary = preview.summary || {};
    const slaReference = [
        {
            id: 'maxP95Ms',
            labelVi: 'p95 tối đa của public tick <= sla.maxP95Ms',
            currentValue: summary.p95LatencyMs ?? null,
            thresholdValue: sla.maxP95Ms ?? null,
            unit: 'ms',
            met: summary.p95LatencyMs !== undefined && sla.maxP95Ms !== undefined ? Number(summary.p95LatencyMs) <= Number(sla.maxP95Ms) : null,
        },
        {
            id: 'maxErrorRate',
            labelVi: 'errorRate tối đa của public tick <= sla.maxErrorRate',
            currentValue: summary.errorRate ?? null,
            thresholdValue: sla.maxErrorRate ?? null,
            unit: 'ratio',
            met: summary.errorRate !== undefined && sla.maxErrorRate !== undefined ? Number(summary.errorRate) <= Number(sla.maxErrorRate) : null,
        },
    ];

    return {
        monthlyCostUsd,
        costUnit: COST_UNIT_SHORT,
        verdict,
        sloMet,
        engineStars,
        budgets: { hardBudgetUsd, silverBudgetUsd, goldBudgetUsd },
        slaReference,
        tiers,
        ruleSource: 'judge-sysdesign simulator star assignment + spec.sla budgets',
    };
}

/**
 * Per-tick table model (load, throughput, queueEnd, errorRate, droppedRps separated, cost,
 * p95 vs mean as distinct fields — mean is null with explicit unavailable status rather than
 * mislabelling p50 or p95). Also carries conservation steps and wave percentile policy.
 */
export function buildTickTableModel(run, spec, options = {}) {
    const tickDurationSec = options.tickDurationSec ?? 1;
    if (!Number.isFinite(tickDurationSec) || tickDurationSec <= 0) throw new RangeError('tickDurationSec must be > 0');

    const baseEmpty = {
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        costNoteVi: 'monthlyCostUsd là chi phí mức chạy theo USD/tháng của topology, không phải chi phí riêng từng tick.',
        rows: [],
        queueSteps: [],
        starTiers: null,
        syntheticDataCreated: false,
        peakUtilizationInTickRows: false,
        percentChangeZeroBaseline: percentChange(0, 100),
    };

    const safe = safeBuildTickView(run);
    if (!safe.chartVisible) {
        return { ...baseEmpty, chartVisible: false, reason: safe.reason, conservationSummary: null, wavePercentiles: null, latencyDistribution: null };
    }

    const preview = run.systemDesignPreview;
    assertPublicPreview(preview, options.forbiddenTokens || []);

    const monthlyCostUsd = Number(run.monthlyCostUsd ?? preview.monthlyCostUsd ?? 0);
    const rows = preview.timeline.map((t) => ({
        tick: Number(t.tick),
        inflowRps: Number(t.rps),
        deliveredRps: Number(t.deliveredRps),
        queueEnd: Number(t.queueDepth ?? 0),
        queueDepth: Number(t.queueDepth ?? 0),
        errorRate: Number(t.errorRate),
        droppedRps: Number(t.droppedRps ?? 0),
        monthlyCostUsd,
        p95LatencyMs: Number(t.p95LatencyMs),
        meanLatencyMs: null,
        meanLatencyStatus: 'unavailable_without_raw_samples',
        meanLatencyNoteVi: 'Engine preview không xuất mẫu trung bình từng tick; không lấy p50 hoặc p95 thay mean.',
        costUnit: COST_UNIT_MONTHLY_CONFIG,
        columnUnits: {
            inflowRps: 'RPS',
            deliveredRps: 'RPS',
            queueEnd: 'requests (engine queueDepth tích lũy)',
            errorRate: 'ratio [0,1]',
            droppedRps: 'RPS',
            monthlyCostUsd: 'USD/month',
            p95LatencyMs: 'ms',
            meanLatencyMs: 'ms',
        },
    }));

    let queueSteps = [];
    let conservationSummary = null;
    if (options.queueFlows) {
        const qf = options.queueFlows;
        const rec = reconcileTimelineConservation(preview.timeline, {
            tickDurationSec,
            queueInflowRps: qf.inflowRps,
            servedQueueRps: qf.servedRps,
            ...(qf.maxQueueDepth !== undefined ? { maxQueueDepth: qf.maxQueueDepth } : {}),
            epsilon: qf.epsilon ?? 1e-6,
        });
        queueSteps = rec.ticks.map((rt) => ({
            tick: rt.tick,
            waveId: rt.waveId,
            queueStart: rt.queueStart,
            inflow: rt.inflow,
            served: rt.served,
            dropped: rt.droppedQueue,
            expectedQueueEnd: rt.expectedQueueEnd,
            observedQueueEnd: rt.observedQueueEnd,
            delta: round3(rt.delta),
            conserved: rt.conserved,
            epsilon: rec.epsilon,
            unit: 'requests',
            conversionFormula: `requests = RPS × tickDurationSec (tickDurationSec = ${tickDurationSec} s/tick)`,
        }));
        conservationSummary = {
            allEvaluatedConserved: rec.allEvaluatedConserved,
            conservedTicks: rec.conservedTicks,
            evaluatedTicks: rec.evaluatedTicks,
            formula: CONSERVATION_FORMULA_TEXT,
            tickDurationSec,
            tickDurationAssumedByCaller: tickDurationSec === 1 && options.tickDurationAssumed !== false,
            unit: 'requests',
        };
    }

    const wavePercentiles = combineWavePercentiles(preview.waves || [], options.rawSuccessSamplesMs ? { samplesMs: options.rawSuccessSamplesMs } : {});
    const latencyDistribution = options.latencySamples ? summarizeLatencyDistribution(options.latencySamples) : null;
    const percentilePanel = latencyDistribution
        ? {
            successCount: latencyDistribution.successCount,
            errorCount: latencyDistribution.errorCount,
            overallSampleCount: latencyDistribution.overallSampleCount,
            successP95Ms: latencyDistribution.successP95Ms,
            successMeanMs: latencyDistribution.successMeanMsForContrast,
            errorP95Ms: latencyDistribution.errorP95Ms,
            errorSamplesExcludedFromSuccess: true,
            pooledWaveP95Ms: wavePercentiles.combinedP95Ms,
            pooledWaveP95Status: wavePercentiles.status,
            waveP95MsValues: wavePercentiles.waveP95Ms,
            engineSummaryP95Ms: preview.summary?.p95LatencyMs ?? null,
            engineSummaryP50Ms: preview.summary?.p50LatencyMs ?? null,
            p95Method: latencyDistribution.percentileMethod,
            meanOfP95sForbidden: true,
            unit: 'ms',
        }
        : null;

    const costPanel = {
        monthlyCostUsd,
        costUnit: 'USD/tháng',
        hardBudgetUsd: spec?.sla?.hardBudgetUsd ?? spec?.sla?.maxMonthlyCostUsd ?? null,
        silverBudgetUsd: starSilver(spec),
        goldBudgetUsd: starGold(spec),
        withinHardBudget: spec?.sla ? monthlyCostUsd <= (spec.sla.hardBudgetUsd ?? spec.sla.maxMonthlyCostUsd ?? 1e9) : null,
    };

    return {
        ...baseEmpty,
        chartVisible: true,
        reason: null,
        rows,
        queueSteps,
        conservationSummary,
        wavePercentiles,
        latencyDistribution,
        percentilePanel,
        costPanel,
        starTiers: computeStarTiers(spec, run),
    };
}

function starSilver(spec) {
    const hard = spec?.sla?.hardBudgetUsd ?? spec?.sla?.maxMonthlyCostUsd ?? 1e9;
    return spec?.sla?.silverBudgetUsd ?? hard * 0.85;
}

function starGold(spec) {
    const hard = spec?.sla?.hardBudgetUsd ?? spec?.sla?.maxMonthlyCostUsd ?? 1e9;
    return spec?.sla?.goldBudgetUsd ?? hard * 0.65;
}

/** Evaluate learner's conservation answer for one step in matching units (`requests`). */
export function evaluateConservationAnswer(step, rawAnswer) {
    const str = String(rawAnswer ?? '').trim();
    const val = str === '' ? Number.NaN : Number(str);
    const epsilon = step?.epsilon ?? 1e-6;
    if (!Number.isFinite(val)) {
        return {
            unlocked: false,
            correct: false,
            reason: 'NON_NUMERIC_OR_EMPTY',
            submittedRaw: str,
            submittedValue: null,
            delta: null,
            deltaText: 'N/A (không phải số hữu hạn)',
            unit: step?.unit || 'requests',
            feedbackVi: 'Chưa nhận giá trị số hợp lệ. Hãy nhập queueEnd bằng cùng đơn vị requests.',
        };
    }
    const check = checkQueueConservationStep(
        {
            queueStart: step.queueStart,
            inflow: step.inflow,
            served: step.served,
            dropped: step.dropped,
            queueEnd: val,
        },
        epsilon,
    );
    const deltaRounded = round3(check.delta);
    return {
        unlocked: check.conserved,
        correct: check.conserved,
        reason: check.conserved ? null : 'CONSERVATION_MISMATCH',
        submittedValue: val,
        delta: deltaRounded,
        deltaText: String(deltaRounded),
        absDelta: Math.abs(deltaRounded),
        epsilon,
        unit: step.unit || 'requests',
        feedbackVi: check.conserved
            ? 'Đúng: phương trình bảo toàn khớp trong cùng đơn vị requests. Đã mở khóa percentile và chi phí.'
            : `Sai bảo toàn: queueEnd nhập bị lệch so với phương trình bảo toàn (delta = ${deltaRounded} ${step.unit || 'requests'}). Kiểm tra lại in và dropped trước khi xem percentile/chi phí.`,
    };
}

/** Validate hypothesis-first gate input (pure; DOM calls this BEFORE running simulator). */
export function validateHypothesisSubmission(input = {}) {
    const raw = input.statement;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return {
            ok: false,
            code: 'HYPOTHESIS_EMPTY',
            statementLength: 0,
            minLength: HYPOTHESIS_MIN_STATEMENT_CHARS,
            feedbackVi: 'Giả thuyết không được để trống. Hãy viết giả thuyết cụ thể trước khi chạy simulator.',
        };
    }
    const normalized = raw.trim().replace(/\s+/g, ' ');
    if (normalized.length < HYPOTHESIS_MIN_STATEMENT_CHARS) {
        return {
            ok: false,
            code: 'HYPOTHESIS_TOO_SHORT',
            statementLength: normalized.length,
            minLength: HYPOTHESIS_MIN_STATEMENT_CHARS,
            feedbackVi: `Giả thuyết quá ngắn (${normalized.length} ký tự; yêu cầu tối thiểu ${HYPOTHESIS_MIN_STATEMENT_CHARS} ký tự). Nêu rõ cơ chế và hậu quả kỳ vọng.`,
        };
    }
    const predictedOutcome = input.predictedOutcome;
    if (!HYPOTHESIS_OUTCOME_OPTIONS.includes(predictedOutcome)) {
        return {
            ok: false,
            code: 'HYPOTHESIS_OUTCOME_REQUIRED',
            statementLength: normalized.length,
            normalizedStatement: normalized,
            feedbackVi: 'Phải chọn kết quả dự đoán rõ ràng: AC (đạt SLO) hoặc WA (vi phạm SLO/sụp đổ).',
        };
    }
    return {
        ok: true,
        code: null,
        normalizedStatement: normalized,
        statementLength: normalized.length,
        predictedOutcome,
    };
}

/** Extract public-only summary from a SimulationResult (never reads crashReport). */
export function summarizePublicRun(result) {
    const preview = result?.systemDesignPreview;
    assertPublicPreview(preview);
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        sloMet: Boolean(result.sloMet),
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        passed: result.passed,
        total: result.total,
        summary: { ...(preview.summary || {}) },
        publicWaveIds: (preview.waves || []).map((w) => w.waveId),
        publicWaveCount: (preview.waves || []).length,
        tickCount: (preview.timeline || []).length,
    };
}

/** Build side-by-side hypothesis vs observed comparison (re-validates hypothesis defensively). */
export function buildHypothesisComparison(hypothesisInput, result, scenarioMeta = {}) {
    const check = validateHypothesisSubmission(hypothesisInput);
    if (!check.ok) {
        throw Object.assign(new Error(check.feedbackVi), { code: check.code });
    }
    const observed = summarizePublicRun(result);
    return {
        scenarioId: hypothesisInput.scenarioId || scenarioMeta.id || null,
        scenarioLabelVi: scenarioMeta.labelVi || null,
        hypothesis: check.normalizedStatement,
        statementLength: check.statementLength,
        predictedOutcome: check.predictedOutcome,
        observedOutcome: observed.verdict,
        match: check.predictedOutcome === observed.verdict,
        observed,
        publicWaveOnly: true,
        purpose: 'run',
        hiddenDataIncluded: false,
    };
}

/**
 * Measure detection, peak backlog, recovery and drain/RTO from real engine public timeline
 * (`overloadedNodeIds`, `deliveredRps` vs `rps`, `queueDepth`) on a fault window [startTick, endTick].
 */
export function measureRecoveryOnPublicTimeline(timeline, options = {}) {
    const list = (Array.isArray(timeline) ? timeline : []).map((t) => ({
        tick: Number(t.tick),
        loadRps: Number(t.rps ?? 0),
        throughputRps: Number(t.deliveredRps ?? 0),
        backlog: Number(t.queueDepth ?? 0),
        errorRate: Number(t.errorRate ?? 0),
        overload: Array.isArray(t.overloadedNodeIds) && t.overloadedNodeIds.length > 0,
    })).sort((a, b) => a.tick - b.tick);
    if (list.length === 0) throw new RangeError('timeline must contain at least one public tick');

    const faultStartTick = Number(options.faultStartTick ?? 0);
    const faultEndTick = Number(options.faultEndTick ?? faultStartTick);
    const objectiveTicks = Number(options.recoveryObjectiveTicks ?? 2);
    const tickDurationSec = Number(options.tickDurationSec ?? 1);

    const isDegraded = (p) => p.overload || p.throughputRps < p.loadRps || p.backlog > 0;
    const detectionPoint = list.find((p) => p.tick >= faultStartTick && (p.overload || p.errorRate > (options.targetMaxErrorRate ?? 0))) || null;
    const detectionTick = detectionPoint ? detectionPoint.tick : null;
    const detectionDelayTicks = detectionTick !== null ? detectionTick - faultStartTick : null;

    let peakQueueDepth = -1;
    let peakQueueTick = list[0].tick;
    for (const p of list) {
        if (p.backlog > peakQueueDepth) {
            peakQueueDepth = p.backlog;
            peakQueueTick = p.tick;
        }
    }

    let firstDegradedIdx = list.findIndex((p) => p.tick >= faultStartTick && isDegraded(p));
    let degradationEndExclusiveTick = null;
    let degradationWindowTicks = 0;
    if (firstDegradedIdx >= 0) {
        let endIdx = firstDegradedIdx;
        while (endIdx + 1 < list.length && isDegraded(list[endIdx + 1])) endIdx += 1;
        const next = list[endIdx + 1];
        degradationEndExclusiveTick = next ? next.tick : list[endIdx].tick + tickDurationSec;
        degradationWindowTicks = round3(degradationEndExclusiveTick - list[firstDegradedIdx].tick);
    }

    const afterFault = list.filter((p) => p.tick > faultEndTick);
    const capacityRecoveryPoint = afterFault[0] || list.find((p) => p.tick >= faultEndTick) || list[list.length - 1];
    const capacityRecoveryTick = capacityRecoveryPoint.tick;
    const hadDegradation = peakQueueDepth > 0 || list.some((p) => p.tick >= faultStartTick && p.overload);
    let queueClearedPoint = hadDegradation ? list.find((p) => p.tick >= capacityRecoveryTick && p.backlog === 0) : null;
    let queueClearedTick = queueClearedPoint ? queueClearedPoint.tick : (hadDegradation ? null : capacityRecoveryTick);

    // Prefer first tick >= capacityRecoveryTick with backlog == 0 AND no overload for full steady recovery.
    const fullRecoveryPoint = hadDegradation
        ? list.find((p) => p.tick >= capacityRecoveryTick && p.backlog === 0 && !p.overload) || queueClearedPoint
        : null;
    if (fullRecoveryPoint) queueClearedTick = fullRecoveryPoint.tick;

    const drainTicksAfterFaultEnd = hadDegradation
        ? (queueClearedTick !== null ? round3(queueClearedTick - faultEndTick) : null)
        : 0;
    const drainTicksAfterCapacityRecovery = hadDegradation
        ? (queueClearedTick !== null ? round3(queueClearedTick - capacityRecoveryTick) : null)
        : 0;
    const rtoMet = drainTicksAfterFaultEnd !== null ? drainTicksAfterFaultEnd <= objectiveTicks : false;

    const detectionText = detectionTick !== null
        ? `phát hiện overload tại tick ${detectionTick} (trễ ${detectionDelayTicks} tick)`
        : 'không có mốc overload nào được phát hiện trong cửa sổ quan sát';
    const clearText = hadDegradation
        ? `tồn về 0 hoàn toàn tại tick ${queueClearedTick}`
        : 'không tích lũy tồn hàng đợi trong suốt kịch bản';
    const summaryVi = `Mốc sự cố tick ${faultStartTick}–${faultEndTick}: ${detectionText}; tồn hàng đợi đỉnh ${peakQueueDepth} đơn vị tại tick ${peakQueueTick}; mốc công suất phục hồi sau sự cố tick ${capacityRecoveryTick}; ${clearText}; khoảng rút tồn sau khi hết sự cố = ${drainTicksAfterFaultEnd} tick (mục tiêu <= ${objectiveTicks} tick → ${rtoMet ? 'ĐẠT' : 'CHƯA ĐẠT'}). Giả định quy đổi giây: 1 tick = ${tickDurationSec} s (engine không khai tickDurationSec).`;

    return {
        faultStartTick,
        faultEndTick,
        detectionTick,
        detectionDelayTicks,
        peakQueueDepth,
        peakQueueTick,
        capacityRecoveryTick,
        queueClearedTick,
        drainTicksAfterFaultEnd,
        drainTicksAfterCapacityRecovery,
        degradationWindowTicks,
        hadDegradation,
        rtoMeasuredTicks: drainTicksAfterFaultEnd,
        rtoObjectiveTicks: objectiveTicks,
        rtoMet,
        rtoUnit: 'tick',
        rtoSecondsIfTickDurationSec: drainTicksAfterFaultEnd === null ? null : round3(drainTicksAfterFaultEnd * tickDurationSec),
        tickDurationSecAssumed: tickDurationSec,
        tickDurationDeclaredByEngine: false,
        summaryVi,
    };
}

/** Build real inline SVG load-and-queue chart model (dual labelled axes, legend, title/desc). */
export function buildLoadQueueChartModel(runOrPreview, options = {}) {
    const result = runOrPreview?.systemDesignPreview ? runOrPreview : null;
    const preview = result ? result.systemDesignPreview : runOrPreview;
    const verdict = options.verdict ?? result?.verdict ?? (preview ? 'WA' : 'CE');
    if (verdict === 'CE' || !preview || !Array.isArray(preview.timeline) || preview.timeline.length === 0) {
        return {
            visible: false,
            reason: verdict === 'CE' ? 'SIMULATOR_VERDICT_CE' : 'NO_PUBLIC_TIMELINE',
            svg: null,
            loadPoints: [],
            queuePoints: [],
            syntheticDataCreated: false,
        };
    }
    assertPublicPreview(preview, options.forbiddenTokens || []);

    const ticks = preview.timeline;
    const width = 760;
    const height = 290;
    const padL = 58;
    const padR = 64;
    const padT = 26;
    const padB = 48;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const axisY = round2(padT + plotH);

    const loadValues = ticks.map((t) => Number(t.rps));
    const queueValues = ticks.map((t) => Number(t.queueDepth ?? 0));
    const peakLoadRps = Math.max(...loadValues);
    const peakQueueDepth = Math.max(...queueValues);
    const loadScaleMax = Math.max(peakLoadRps, 1);
    const queueScaleMax = Math.max(peakQueueDepth, 1);

    const loadPoints = ticks.map((t, i) => {
        const x = round2(padL + (ticks.length === 1 ? plotW / 2 : (i * plotW) / (ticks.length - 1)));
        const y = round2(axisY - (loadValues[i] / loadScaleMax) * plotH);
        return { tick: Number(t.tick), index: i, value: loadValues[i], x, y };
    });
    const queuePoints = ticks.map((t, i) => {
        const x = round2(padL + (ticks.length === 1 ? plotW / 2 : (i * plotW) / (ticks.length - 1)));
        const y = round2(axisY - (queueValues[i] / queueScaleMax) * plotH);
        return { tick: Number(t.tick), index: i, value: queueValues[i], x, y };
    });

    const peakLoadTick = ticks[loadValues.indexOf(peakLoadRps)].tick;
    const peakQueueTick = ticks[queueValues.indexOf(peakQueueDepth)].tick;
    const rec = options.recovery || null;
    const recoveryPhrase = rec
        ? `Tồn rút về 0 tại tick ${rec.queueClearedTick}, rút tồn sau khi hết sự cố mất ${rec.drainTicksAfterFaultEnd} tick (mục tiêu <= ${rec.rtoObjectiveTicks} tick).`
        : 'Không kèm phép đo phục hồi riêng.';
    const descText = `Đồ thị tải vào và hàng đợi trên ${ticks.length} tick công khai: đỉnh tải ${peakLoadRps} RPS tại tick ${peakLoadTick}, đỉnh hàng đợi ${peakQueueDepth} đơn vị tại tick ${peakQueueTick}. ${recoveryPhrase}`;

    const perTickParts = ticks.map((t, i) => `T${t.tick}: tải ${loadValues[i]} RPS, tồn ${queueValues[i]}`);
    const textSummary = `${descText} Số liệu từng tick: ${perTickParts.join('; ')}. Trục tung trái đo tải bằng RPS (thang 0–${loadScaleMax}), trục tung phải đo tồn hàng đợi theo đơn vị queue (thang 0–${queueScaleMax}), hai thang không trộn lẫn.`;

    const toPolyPoints = (pts) => pts.map((p) => `${p.x},${p.y}`).join(' ');
    const parts = [];
    parts.push(`<svg id="load-queue-chart" data-testid="load-queue-chart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="load-queue-chart-title load-queue-chart-desc" tabindex="0">`);
    parts.push(`<title id="load-queue-chart-title">Đồ thị tải (RPS) và tồn hàng đợi theo tick — public preview</title>`);
    parts.push(`<desc id="load-queue-chart-desc">${escapeXml(descText)}</desc>`);
    // Subtle horizontal grid lines at 0%, 50%, 100% of each axis scale.
    for (const frac of [0, 0.5, 1]) {
        const y = round2(axisY - frac * plotH);
        parts.push(`<line class="grid-line" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"/>`);
    }
    parts.push(`<line class="axis axis-x" x1="${padL}" y1="${axisY}" x2="${width - padR}" y2="${axisY}" stroke="#1e293b" stroke-width="1.5"/>`);
    parts.push(`<line class="axis axis-y axis-y-load" x1="${padL}" y1="${padT}" x2="${padL}" y2="${axisY}" stroke="#2563eb" stroke-width="1.5"/>`);
    parts.push(`<line class="axis axis-y axis-y-queue" x1="${width - padR}" y1="${padT}" x2="${width - padR}" y2="${axisY}" stroke="#d97706" stroke-width="1.5"/>`);
    // Axis numeric ticks.
    for (const frac of [0, 0.5, 1]) {
        const y = round2(axisY - frac * plotH);
        parts.push(`<text class="axis-tick-label load-tick-label" x="${padL - 8}" y="${round2(y + 4)}" text-anchor="end" font-size="10" fill="#1d4ed8">${round2(frac * loadScaleMax)}</text>`);
        parts.push(`<text class="axis-tick-label queue-tick-label" x="${width - padR + 8}" y="${round2(y + 4)}" text-anchor="start" font-size="10" fill="#b45309">${round2(frac * queueScaleMax)}</text>`);
    }
    for (const p of loadPoints) {
        parts.push(`<text class="x-tick-label" x="${p.x}" y="${axisY + 16}" text-anchor="middle" font-size="10" fill="#334155">${p.tick}</text>`);
    }
    parts.push(`<text class="axis-title" x="${round2(padL + plotW / 2)}" y="${height - 6}" text-anchor="middle" font-size="11" fill="#0f172a">Tick (trục hoành)</text>`);
    parts.push(`<text class="axis-title" x="${padL}" y="${padT - 10}" text-anchor="start" font-size="11" fill="#1d4ed8">Tải RPS (trái)</text>`);
    parts.push(`<text class="axis-title" x="${width - padR}" y="${padT - 10}" text-anchor="end" font-size="11" fill="#b45309">Tồn queue (phải)</text>`);
    // Series polylines.
    parts.push(`<polyline data-series="load" class="series series-load" fill="none" stroke="#2563eb" stroke-width="2.5" points="${toPolyPoints(loadPoints)}"/>`);
    parts.push(`<polyline data-series="queue" class="series series-queue" fill="none" stroke="#d97706" stroke-width="2.5" points="${toPolyPoints(queuePoints)}"/>`);
    for (const p of loadPoints) {
        parts.push(`<circle data-series="load" data-tick="${p.tick}" data-value="${p.value}" cx="${p.x}" cy="${p.y}" r="3.6" fill="#2563eb"/>`);
    }
    for (const p of queuePoints) {
        parts.push(`<circle data-series="queue" data-tick="${p.tick}" data-value="${p.value}" cx="${p.x}" cy="${p.y}" r="3.6" fill="#d97706"/>`);
    }
    // Legend.
    parts.push(`<g class="legend" transform="translate(${padL + 120}, 4)">`);
    parts.push(`<rect x="0" y="-9" width="14" height="4" fill="#2563eb"/>`);
    parts.push(`<text data-legend-series="load" x="20" y="-4" font-size="11" fill="#1e293b">Tải vào (RPS, trục trái)</text>`);
    parts.push(`<rect x="190" y="-9" width="14" height="4" fill="#d97706"/>`);
    parts.push(`<text data-legend-series="queue" x="210" y="-4" font-size="11" fill="#1e293b">Tồn hàng đợi (đơn vị queue, trục phải)</text>`);
    parts.push(`</g>`);
    parts.push(`</svg>`);

    return {
        visible: true,
        reason: null,
        svg: parts.join(''),
        width,
        height,
        loadPoints,
        queuePoints,
        peakLoadRps,
        peakLoadTick,
        peakQueueDepth,
        peakQueueTick,
        recoveryDrainTicksAfterFaultEnd: rec ? rec.drainTicksAfterFaultEnd : null,
        recoveryClearedTick: rec ? rec.queueClearedTick : null,
        descText,
        textSummary,
        seriesMeta: {
            load: { key: 'rps', unit: 'RPS', axis: 'left', scaleMax: loadScaleMax },
            queue: { key: 'queueDepth', unit: 'engine queue units', axis: 'right', scaleMax: queueScaleMax },
        },
        syntheticDataCreated: false,
    };
}

/** Build redundancy cost vs recovery-objective comparison model (baseline vs HA). */
export function buildRedundancyCostTableModel({ baselineRun, haRun, spec, baselineRecovery, haRecovery, recoveryObjectiveTicks }) {
    assertPublicPreview(baselineRun.systemDesignPreview);
    assertPublicPreview(haRun.systemDesignPreview);
    const objective = recoveryObjectiveTicks ?? baselineRecovery.rtoObjectiveTicks;
    const availabilityTarget = spec.sla.minAvailability ?? (1 - spec.sla.maxErrorRate);
    const costBase = Number(baselineRun.monthlyCostUsd);
    const costHa = Number(haRun.monthlyCostUsd);
    const extraCost = round3(costHa - costBase);
    const pct = percentChange(costBase, costHa);

    const makeRow = (id, labelVi, run, rec, deltaCost, pctVal, pctDisplay) => {
        const availability = Number(run.systemDesignPreview.summary.availability);
        const meetsAvailabilityTarget = availability >= availabilityTarget;
        const rtoMet = Boolean(rec.rtoMet);
        return {
            id,
            labelVi,
            monthlyCostUsd: Number(run.monthlyCostUsd),
            costDeltaUsd: deltaCost,
            costUnit: 'USD/tháng',
            costChangePercentVsBaseline: pctVal,
            costChangeDisplay: pctDisplay,
            availability,
            availabilityTarget,
            meetsAvailabilityTarget,
            verdict: run.verdict,
            reasonCode: run.reasonCode,
            stars: run.stars,
            peakQueueDepth: rec.peakQueueDepth,
            detectionTick: rec.detectionTick,
            queueClearedTick: rec.queueClearedTick,
            rtoMeasuredDrainTicks: rec.drainTicksAfterFaultEnd,
            rtoObjectiveDrainTicks: objective,
            rtoUnit: 'tick (rút hết tồn sau khi hết fault window)',
            rtoMet,
            status: meetsAvailabilityTarget && rtoMet ? 'pass' : 'gap',
        };
    };

    return {
        costUnit: 'USD/tháng',
        timeUnitNote: 'Mục tiêu RTO đo bằng số tick rút hết tồn sau khi kết thúc fault window (1 s/tick chỉ là giả định quy đổi, engine không khai tickDurationSec).',
        availabilityTarget,
        recoveryObjectiveDrainTicks: objective,
        extraMonthlyCostUsd: extraCost,
        costChangePercent: pct,
        rows: [
            makeRow('baseline', `Đối chứng tối thiểu (${baselineRun.stars}★ engine, không thêm replica)`, baselineRun, baselineRecovery, 0, 0, 'mốc đối chứng (0%)'),
            makeRow('ha_redundant', `Thêm dự phòng (HA replica tăng công suất, ${haRun.stars}★ engine)`, haRun, haRecovery, extraCost, pct.percent, pct.display),
        ],
        tradeoffNoteVi: `Thêm dự phòng tốn thêm ${extraCost} USD/tháng (từ ${costBase} lên ${costHa} USD/tháng, ${pct.display}) và đổi hạng sao engine từ ${baselineRun.stars}★ xuống ${haRun.stars}★ do ngưỡng goldBudgetUsd, nhưng rút tồn sau sự cố từ ${baselineRecovery.drainTicksAfterFaultEnd} tick xuống ${haRecovery.drainTicksAfterFaultEnd} tick (mục tiêu <= ${objective} tick). Cả hai đều không có bằng chứng mất dữ liệu đã xác nhận — đây là chênh lệch phục hồi/tồn hàng đợi, không phải mất dữ liệu.`,
    };
}

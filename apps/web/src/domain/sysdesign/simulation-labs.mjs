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
export const CONSERVATION_FORMULA_TEXT = 'queueEnd = queueStart + in - served - dropped';

import { HIDDEN_DATA_FORBIDDEN, HYPOTHESIS_MIN_STATEMENT_CHARS, HYPOTHESIS_OUTCOME_OPTIONS, assertPublicPreview, escapeXml, round2, round3 } from './simulation-labs-primitives.mjs';
export { HIDDEN_DATA_FORBIDDEN, HYPOTHESIS_MIN_STATEMENT_CHARS, HYPOTHESIS_OUTCOME_OPTIONS, assertPublicPreview, escapeXml } from './simulation-labs-primitives.mjs';
export { validateHypothesisSubmission, summarizePublicRun, buildHypothesisComparison } from './simulation-labs-charts.mjs';
export { measureRecoveryOnPublicTimeline, buildLoadQueueChartModel, buildRedundancyCostTableModel, resolveChartGeometry } from './simulation-labs-charts.mjs';

/**
 * P3 domain split: numeric/XML/privacy primitives → ./simulation-labs-primitives.mjs,
 * hypothesis + chart models → ./simulation-labs-charts.mjs (both re-exported above).
 */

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

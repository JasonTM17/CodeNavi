import { traverseReachableFromStarts } from '../../../../apps/web/src/domain/sysdesign/graph-traversal.mjs';

/**
 * Pure TC-70 load-goal extraction and origin-load math. Browser-safe: no I/O, no engine
 * imports, no DOM. Only public wave/spec fields are read; simulator comparisons accept
 * `systemDesignPreview` (or an object containing it) and never read `crashReport`.
 */

export const LOAD_ASSUMPTIONS_NO_RETRY_NO_EXTRA_CACHE = Object.freeze([
    'no_retry',
    'no_additional_cache_layer',
]);

const round3 = (value) => {
    const n = Math.round(Number(value) * 1000) / 1000;
    return Object.is(n, -0) ? 0 : n;
};

function assertFiniteNonNegative(value, name) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new RangeError(`${name} must be a finite non-negative number`);
    return n;
}

function assertRatio(value, name) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw new RangeError(`${name} must be a ratio in [0, 1]`);
    return n;
}

function formatPercent(ratio) {
    const pct = round3(ratio * 100);
    return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/\.?0+$/, '')}%`;
}

/**
 * Convert a `systemDesign` manifest (or full `problem.json` containing `.systemDesign`)
 * into unit-tagged load goals with explicit assumptions.
 *
 * `tickDurationSec` is NOT declared by current manifests and `simulator.ts` declares no
 * seconds-per-tick constant: by default `tickDurationSec` stays `null` and total request
 * counts stay `null` (8 ticks is never equated to 8 seconds). Passing an explicit
 * `options.tickDurationSec` computes request counts tagged as an explicit assumption.
 */
export function extractLoadGoals(specOrProblem, problem, options = {}) {
    let opts = options;
    let second = problem;
    if (second && typeof second === 'object' && (second.tickDurationSec !== undefined) && !second.systemDesign && !second.sla) {
        opts = second;
        second = undefined;
    }
    const spec = specOrProblem?.systemDesign && typeof specOrProblem.systemDesign === 'object'
        ? specOrProblem.systemDesign
        : (specOrProblem || {});
    const slug = second?.slug || specOrProblem?.slug || opts.slug || null;
    const sla = spec.sla || {};
    const manifestTickSec = Number(spec.tickDurationSec);
    const explicitTickSec = Number(opts.tickDurationSec);
    const tickDurationSec = Number.isFinite(manifestTickSec) && manifestTickSec > 0
        ? manifestTickSec
        : (Number.isFinite(explicitTickSec) && explicitTickSec > 0 ? explicitTickSec : null);
    const tickSource = Number.isFinite(manifestTickSec) && manifestTickSec > 0
        ? 'manifest'
        : (tickDurationSec !== null ? 'explicit_caller_assumption' : 'undeclared');

    const publicWaves = (Array.isArray(spec.publicWaves) ? spec.publicWaves : [])
        .filter((w) => w && typeof w === 'object')
        .map((w, index) => {
            const rps = assertFiniteNonNegative(w.rps ?? 0, 'wave.rps');
            const durationTicks = assertFiniteNonNegative(w.durationTicks ?? 10, 'wave.durationTicks');
            const staticRatio = assertRatio(w.staticRatio ?? 0, 'wave.staticRatio');
            const readRatio = assertRatio(w.readRatio ?? (w.writeRatio !== undefined ? 1 - Number(w.writeRatio) : 0.85), 'wave.readRatio');
            const staticRps = rps * staticRatio;
            const nonStaticRps = rps - staticRps;
            const readRps = rps * readRatio;
            const estimatedRequests = tickDurationSec !== null ? rps * durationTicks * tickDurationSec : null;
            return {
                waveId: String(w.id ?? w.waveId ?? `public-wave-${index + 1}`),
                visibility: 'public',
                durationTicks: { value: durationTicks, unit: 'tick' },
                rps: { value: rps, unit: 'RPS', meaningVi: 'yêu cầu mỗi giây (requests per second)' },
                staticRatio: { value: staticRatio, unit: 'ratio [0,1]', displayPercent: formatPercent(staticRatio) },
                readRatio: { value: readRatio, unit: 'ratio [0,1]', displayPercent: formatPercent(readRatio) },
                staticLoadRps: { value: round3(staticRps), unit: 'RPS', formula: 'rps × staticRatio' },
                nonStaticLoadRps: { value: round3(nonStaticRps), unit: 'RPS', formula: 'rps × (1 − staticRatio)' },
                readLoadRps: { value: round3(readRps), unit: 'RPS', formula: 'rps × readRatio' },
                readRatioAndStaticRatioDisjoint: false,
                estimatedRequests: estimatedRequests !== null
                    ? { value: round3(estimatedRequests), unit: 'requests', formula: 'rps × durationTicks × tickDurationSec', tickDurationSec, assumed: tickSource !== 'manifest' }
                    : null,
                estimatedRequestsStatus: tickDurationSec !== null ? 'estimated_with_explicit_tickDurationSec' : 'unavailable_without_tickDurationSec',
                unitNoteVi: `${durationTicks} tick KHÔNG đồng nhất ${durationTicks} giây khi chưa có tickDurationSec; RPS tính theo giây còn durationTicks tính theo tick.`,
            };
        });

    const budgetOf = (value, fallback) => {
        const v = Number(value ?? fallback);
        return { value: Number.isFinite(v) ? v : null, unit: 'USD/month', currency: 'USD' };
    };
    const hardBudget = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd);

    return {
        slug,
        world: spec.world ?? null,
        worldTitle: spec.worldTitle ?? null,
        scenarioBrief: spec.scenarioBrief ?? null,
        readRatioAndStaticRatioDisjoint: false,
        warnings: [
            {
                code: 'READ_AND_STATIC_NOT_DISJOINT',
                vi: 'Tỷ lệ đọc (readRatio) và tỷ lệ tĩnh (staticRatio) KHÔNG phải hai tập rờI nhau: tài nguyên tĩnh cũng có thể là truy vấn đọc, nên tuyệt đối không cộng rps*readRatio + rps*staticRatio như hai tập rờI nhau để ra tổng tải đọc.',
                en: 'readRatio and staticRatio are not disjoint sets; never sum rps*readRatio + rps*staticRatio as disjoint loads.',
            },
            {
                code: 'TICK_NOT_SECONDS',
                vi: 'durationTicks có đơn vị tick, rps có đơn vị RPS (yêu cầu/giây). Muốn đổi sang tổng lượt yêu cầu phải nhân qua tickDurationSec tường minh.',
                en: 'durationTicks is in ticks and rps is in RPS; converting to total requests requires an explicit tickDurationSec.',
            },
        ],
        sla: {
            maxP95Ms: { value: Number(sla.maxP95Ms), unit: 'ms' },
            maxP99Ms: { value: sla.maxP99Ms !== undefined ? Number(sla.maxP99Ms) : null, unit: 'ms' },
            maxErrorRate: { value: Number(sla.maxErrorRate), unit: 'ratio [0,1]', displayPercent: formatPercent(Number(sla.maxErrorRate)) },
            minAvailability: {
                value: sla.minAvailability !== undefined ? Number(sla.minAvailability) : (sla.maxErrorRate !== undefined ? 1 - Number(sla.maxErrorRate) : null),
                unit: 'ratio [0,1]',
                displayPercent: formatPercent(sla.minAvailability !== undefined ? Number(sla.minAvailability) : (sla.maxErrorRate !== undefined ? 1 - Number(sla.maxErrorRate) : 0)),
            },
            hardBudgetUsd: budgetOf(sla.hardBudgetUsd, sla.maxMonthlyCostUsd),
            silverBudgetUsd: budgetOf(sla.silverBudgetUsd, Number.isFinite(hardBudget) ? hardBudget * 0.85 : null),
            goldBudgetUsd: budgetOf(sla.goldBudgetUsd, Number.isFinite(hardBudget) ? hardBudget * 0.65 : null),
        },
        publicWaves,
        tickDurationSec: { value: tickDurationSec, unit: 's/tick', source: tickSource },
        allowedComponents: Array.isArray(spec.allowedComponents) ? spec.allowedComponents.slice() : [],
        assumptions: [
            'no_retry',
            'no_additional_cache_layer_unless_declared',
            'read_ratio_and_static_ratio_overlap',
            'rps_is_per_second_durationTicks_is_per_tick',
        ],
    };
}

/**
 * Origin load formula: static misses from CDN/cache plus dynamic requests that travel
 * through origin. `dynamicOriginRps` is already the dynamic RPS reaching origin (i.e.
 * after any edge/gateway filtering); `totalIngressRps` defaults to `staticRps + dynamicOriginRps`.
 */
export function computeOriginLoad({ staticRps, cacheHitRatio, dynamicOriginRps, totalIngressRps } = {}) {
    const sRps = assertFiniteNonNegative(staticRps, 'staticRps');
    const hit = assertRatio(cacheHitRatio, 'cacheHitRatio');
    const dynRps = assertFiniteNonNegative(dynamicOriginRps, 'dynamicOriginRps');
    const totalIn = totalIngressRps === undefined ? sRps + dynRps : assertFiniteNonNegative(totalIngressRps, 'totalIngressRps');
    const originStaticRps = sRps * (1 - hit);
    const cacheOffloadedStaticRps = sRps * hit;
    const originRps = originStaticRps + dynRps;

    return {
        staticRps: round3(sRps),
        cacheHitRatio: hit,
        dynamicOriginRps: round3(dynRps),
        originStaticMissRps: round3(originStaticRps),
        cacheOffloadedStaticRps: round3(cacheOffloadedStaticRps),
        originRps: round3(originRps),
        totalIngressRps: round3(totalIn),
        originVsTotalIngressRatio: totalIn > 0 ? round3(originRps / totalIn) : 0,
        notAllIngressThroughOriginOrApp: originRps < totalIn,
        allIngressGoesThroughApp: false,
        path: 'client → CDN/cache → origin',
        pathVi: 'Lượt tĩnh HIT phục vụ ngay tại CDN/cache và không đi vào origin/app; chỉ phần tĩnh MISS (staticRps × (1 − hit)) cộng tải động đi cùng tuyến mới tới origin/app.',
        units: { rps: 'RPS (yêu cầu/giây)', cacheHitRatio: 'tỉ lệ 0–1 (hit % khi nhân 100)', originRps: 'RPS' },
        assumptions: [...LOAD_ASSUMPTIONS_NO_RETRY_NO_EXTRA_CACHE],
        assumptionNotes: {
            no_retry: 'Giả định không retry: mỗi lượt yêu cầu chỉ tính 1 lần tới origin, không bị nhân hệ số retry.',
            no_additional_cache_layer: 'Giả định không có lớp cache khác (ngoài lớp CDN/cache đã tính hit ratio) hấp thụ thêm trước origin.',
        },
        formulaVi: 'originRps = staticRps × (1 − cacheHitRatio) + dynamicOriginRps',
    };
}

/** Predict origin load from a public wave using explicit CDN/static hit assumptions. */
export function computeWaveOriginPrediction(wave, { staticCacheHitRatio = 0.75, botRatio } = {}) {
    if (!wave || typeof wave !== 'object') throw new TypeError('wave must be a public wave object');
    const rps = assertFiniteNonNegative(wave.rps ?? 0, 'wave.rps');
    const staticRatio = assertRatio(wave.staticRatio ?? 0, 'wave.staticRatio');
    const staticRps = rps * staticRatio;
    const nonStaticRps = rps - staticRps;
    // If a bot ratio is explicitly passed, only non-bot non-static traffic is treated as dynamic origin load;
    // otherwise keep the full non-static share and document bot handling.
    const effectiveBotRatio = botRatio !== undefined ? assertRatio(botRatio, 'botRatio') : Number(wave.botRatio) || 0;
    const botFiltered = botRatio !== undefined;
    const dynamicRps = nonStaticRps * (botFiltered ? 1 - effectiveBotRatio : 1);
    const result = computeOriginLoad({ staticRps, cacheHitRatio: staticCacheHitRatio, dynamicOriginRps: dynamicRps });
    return {
        ...result,
        waveId: String(wave.id ?? wave.waveId ?? 'public-wave'),
        ingressRps: rps,
        durationTicks: Number(wave.durationTicks ?? 10),
        staticRatio,
        readRatio: wave.readRatio !== undefined ? Number(wave.readRatio) : null,
        botRatio: Number(effectiveBotRatio) || 0,
        dynamicFormulaVi: botFiltered ? 'dynamic = rps × (1 − staticRatio) × (1 − botRatio)' : 'dynamic = rps × (1 − staticRatio)',
    };
}

/**
 * Summarize a real simulator A/B comparison (before vs after adding `dns_cdn`) from
 * `systemDesignPreview` objects only. Never reads raw `crashReport` or hidden data.
 */
export function summarizeCdnEffect({ beforePreview, afterPreview } = {}) {
    const nodeOf = (preview, pred) => (Array.isArray(preview?.nodeLoad) ? preview.nodeLoad : []).find(pred) || null;
    const beforeApp = nodeOf(beforePreview, (n) => n.type === 'app_server');
    const afterApp = nodeOf(afterPreview, (n) => n.type === 'app_server');
    const afterCdn = nodeOf(afterPreview, (n) => n.type === 'dns_cdn');
    const appBefore = beforeApp ? Number(beforeApp.peakRps) : 0;
    const appAfter = afterApp ? Number(afterApp.peakRps) : 0;
    const appRpsDrop = round3(appBefore - appAfter);
    // Static traffic presented to / absorbed at the edge (CDN node peak RPS) vs actual reduction at app.
    const staticRpsAtEdge = afterCdn ? Number(afterCdn.peakRps) : 0;
    const costBefore = Number(beforePreview?.monthlyCostUsd ?? 0);
    const costAfter = Number(afterPreview?.monthlyCostUsd ?? 0);

    return {
        appPeakRpsBefore: appBefore,
        appPeakRpsAfter: appAfter,
        appRpsDrop,
        staticAtEdgeRps: staticRpsAtEdge,
        staticRpsDropAtEdge: staticRpsAtEdge,
        staticRpsDropAtEdgeDefinition: 'Lượng tĩnh tới CDN và được CDN tiếp nhận xử lý ở biên (dns_cdn nodeLoad.peakRps); chỉ phần MISS theo offload ratio mới rơi xuống origin/app (trừ khi object_storage nhận phần fetch).',
        staticRpsDiffersFromAppDrop: Math.abs(staticRpsAtEdge - appRpsDrop) > 1e-6,
        residualStaticMissToOriginAppRps: round3(Math.max(0, staticRpsAtEdge - appRpsDrop)),
        monthlyCostBeforeUsd: costBefore,
        monthlyCostAfterUsd: costAfter,
        monthlyCostDeltaUsd: round3(costAfter - costBefore),
        unit: { rps: 'RPS', cost: 'USD/month' },
        explanationVi: `CDN tiếp nhận ${staticRpsAtEdge} RPS tĩnh tại biên nhưng app chỉ giảm ${appRpsDrop} RPS: phần tĩnh MISS còn lại (${round3(staticRpsAtEdge - appRpsDrop)} RPS nếu không có object_storage tách dòng fetch) vẫn chạy theo tuyến client → CDN → origin/app; tải động đi qua app không bị CDN cache tĩnh loại bỏ. Chi phí hàng tháng đổi từ ${costBefore} lên ${costAfter} USD/tháng.`,
    };
}

export function unmeasuredMetric(reason = 'MISSING_DATA') {
    return {
        status: 'unmeasured',
        displayLabel: 'chưa đo',
        interpolated: false,
        value: null,
        reason,
    };
}

/**
 * Measure target-node RPS from a simulator preview ONLY when the directed path from the
 * cache/CDN (or `fromNodeId`) to the target exists. Missing path edges or missing nodeLoad
 * rows yield `unmeasured` with `value: null` — never averaged or fabricated as 0.
 */
export function measureOriginLoadFromPreview({
    topology,
    previewOrResult,
    fromNodeId,
    targetNodeId,
    metric = 'peakRps',
} = {}) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges : [];
    let originId = fromNodeId !== undefined && fromNodeId !== null ? String(fromNodeId) : null;
    if (!originId) {
        const cdn = nodes.find((n) => n?.type === 'dns_cdn');
        const ingress = nodes.find((n) => n?.type === 'client_ingress');
        originId = cdn ? String(cdn.id) : (ingress ? String(ingress.id) : null);
    }
    if (!originId) return unmeasuredMetric('MISSING_ORIGIN_START_NODE');

    const starts = [originId];
    const reachable = traverseReachableFromStarts(nodes, edges, starts);
    const nodeById = new Map(nodes.map((n) => [String(n?.id), n]));
    let targetNode = targetNodeId !== undefined && targetNodeId !== null ? nodeById.get(String(targetNodeId)) : null;
    if (!targetNode) {
        targetNode = nodes.find((n) => n?.type === 'app_server' && reachable.has(String(n.id)))
            || nodes.find((n) => n?.type === 'app_server')
            || null;
    }
    if (!targetNode) return unmeasuredMetric('MISSING_TARGET_APP_NODE');
    const targetId = String(targetNode.id);
    if (!reachable.has(targetId)) return unmeasuredMetric('MISSING_EDGE_PATH_TO_APP');

    const preview = previewOrResult?.systemDesignPreview && typeof previewOrResult.systemDesignPreview === 'object'
        ? previewOrResult.systemDesignPreview
        : previewOrResult;
    const rows = Array.isArray(preview?.nodeLoad) ? preview.nodeLoad : [];
    const row = rows.find((r) => String(r?.nodeId) === targetId);
    const rawValue = row ? row[metric] : undefined;
    if (!row || rawValue === undefined || rawValue === null || !Number.isFinite(Number(rawValue))) {
        return unmeasuredMetric('MISSING_SIMULATOR_MEASUREMENT');
    }
    return {
        status: 'measured',
        value: Number(rawValue),
        displayLabel: metric.toLowerCase().includes('rps') ? `${round3(Number(rawValue))} RPS` : String(rawValue),
        interpolated: false,
        unit: metric.toLowerCase().includes('rps') ? 'RPS' : 'engine_unit',
        nodeId: targetId,
        metric,
        fromNodeId: originId,
        reason: null,
    };
}

import { CATALOG_BY_TYPE } from '../../../../apps/web/src/domain/sysdesign/catalog.mjs';
import {
    RAG_DEFAULT_TOKENS_PER_REQ,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_SEMANTIC_CACHE_HIT_RATIO,
    RAG_TIERED_TOKEN_FACTOR,
    RAG_TIERED_USD_PER_1M_TOKENS,
    estimateRagReadiness,
} from '../../../../apps/web/src/domain/sysdesign/rag.mjs';

/**
 * Pure TC-74 RAG/AI load lab. Browser-safe and 100% offline simulation math:
 * never calls a real LLM provider, never imports provider adapters, never touches I/O.
 */

export const RAG_SIMULATOR_SCOPE_NOTICE =
    'Simulator chỉ đo tải/chi phí/độ trễ giả lập, KHÔNG đo chất lượng câu trả lờI hay grounding. Không dùng giá mô phỏng làm báo giá thật và không dùng để đánh giá Trợ giảng AI (Phases 82–94).';

export const RAG_SCOPE_META = Object.freeze({
    scope: 'simulator_only',
    isRealQuote: false,
    measuresAnswerQuality: false,
    measuresGrounding: false,
    excludedFromTutorEvaluationPhases: '82-94',
    providerRealCallCount: 0,
});

const round3 = (value) => {
    const r = Math.round(Number(value) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

function nonNeg(value, name) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new RangeError(`${name} must be a finite non-negative number`);
    return n;
}

/**
 * Token and model-call load with explicit cache position:
 * - `before_retrieval`: direct cache hit skips BOTH retrieval and model →
 *   retrievalCallsPerSecond = modelCallsPerSecond = requestRps × (1 − hit).
 * - `after_retrieval`: every request performs retrieval first →
 *   retrievalCallsPerSecond = requestRps; cache hit still skips model generation.
 *
 * `providerSpy` is accepted only so callers can verify zero real provider calls: it is never
 * invoked or mutated here, and `providerRealCallCount` is always 0.
 */
export function computeRagTokenLoad({
    requestRps,
    cacheDirectHitRatio,
    tokensPerMissedRequest,
    cachePosition = 'before_retrieval',
} = {}) {
    const rps = nonNeg(requestRps, 'requestRps');
    const hit = nonNeg(cacheDirectHitRatio, 'cacheDirectHitRatio');
    if (hit > 1) throw new RangeError('cacheDirectHitRatio must be in [0, 1]');
    const tokensPerMiss = nonNeg(tokensPerMissedRequest, 'tokensPerMissedRequest');
    if (cachePosition !== 'before_retrieval' && cachePosition !== 'after_retrieval') {
        throw new RangeError("cachePosition must be 'before_retrieval' or 'after_retrieval'");
    }

    const cacheHitsPerSecond = rps * hit;
    const modelCallsPerSecond = rps * (1 - hit);
    const retrievalCallsPerSecond = cachePosition === 'before_retrieval' ? modelCallsPerSecond : rps;
    const tokensPerSecond = modelCallsPerSecond * tokensPerMiss;

    return {
        requestRps: rps,
        cacheDirectHitRatio: hit,
        cachePosition,
        cacheHitsPerSecond: round3(cacheHitsPerSecond),
        retrievalCallsPerSecond: round3(retrievalCallsPerSecond),
        modelCallsPerSecond: round3(modelCallsPerSecond),
        tokensPerMissedRequest: tokensPerMiss,
        tokensPerSecond: round3(tokensPerSecond),
        providerRealCallCount: 0,
        providerCalled: false,
        retrievalCostSeparatedFromTokenCost: true,
        pathVi: cachePosition === 'before_retrieval'
            ? 'request → cache (hit: trả ngay, bỏ qua retrieval + model; miss: retrieval → model)'
            : 'request → retrieval (luôn chạy cho mọi request) → cache (hit: bỏ qua model; miss: model)',
        units: {
            requestRps: 'requests/s',
            modelCallsPerSecond: 'model calls/s',
            retrievalCallsPerSecond: 'retrieval calls/s',
            tokensPerSecond: 'tokens/s',
        },
        scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
        isRealQuote: false,
        scopeMeta: RAG_SCOPE_META,
    };
}

/**
 * Engine-aligned token-throughput model mirroring simulator.ts AI section given explicit
 * measured/derived inputs (`appPassingRps` after edge/app drops, `retryCarryFactor`, etc.).
 * Bridges web estimation to engine physics without modifying `rag.mjs` or `simulator.ts`.
 *
 * Key engine facts mirrored here:
 * - `aiRps = appPassingRps × aiRatio`; `ragRps = aiRps × (1 − 0.52 semanticHit)`.
 * - Throughput ceiling uses `effectiveTokensPerReq = avgTokensPerReq × (tiered ? 0.70 : 1)`
 *   and `llmDemand = ragRps × retryCarryFactor`; NEVER discounts by `maxTokensPerReq`.
 * - `tokenBound` only when `tokenRequestCap < llmRpsCap` (engine checks RPS cap first).
 * - `llmTokenCap` is scaled by `llmLiveFactor` (AZ / health / rollout faults reduce it).
 * - Inference cost uses `ragRps × requiredAvgTokens` (unscaled by tiered factor) × price/1M
 *   × MONTHLY_AI_PEAK_SECONDS (2000 s).
 */
export function computeEngineAlignedRagTokenLoad({
    appPassingRps,
    aiRatio,
    semanticCacheActive = false,
    retryCarryFactor = 1,
    avgTokensPerReq,
    tieredRoutingActive = false,
    llmTokenCapacityPerSec = 0,
    llmRpsCapacityPerSec = 0,
    llmLiveFactor = 1,
    maxTokensPerReq = null,
} = {}) {
    const passing = nonNeg(appPassingRps, 'appPassingRps');
    const aiR = nonNeg(aiRatio, 'aiRatio');
    if (aiR > 1) throw new RangeError('aiRatio must be in [0, 1]');
    const retryFactor = nonNeg(retryCarryFactor, 'retryCarryFactor');
    const tokensReq = avgTokensPerReq !== undefined && Number(avgTokensPerReq) > 0
        ? Number(avgTokensPerReq)
        : RAG_DEFAULT_TOKENS_PER_REQ;
    const liveFactor = nonNeg(llmLiveFactor, 'llmLiveFactor');
    const semHit = semanticCacheActive ? RAG_SEMANTIC_CACHE_HIT_RATIO : 0;

    const aiRps = passing * aiR;
    const ragRps = aiRps * (1 - semHit);
    const tieredFactor = tieredRoutingActive ? RAG_TIERED_TOKEN_FACTOR : 1;
    const effectiveTokensPerReq = tokensReq * tieredFactor;
    const llmDemand = ragRps * retryFactor;
    const tokenDemandPerSec = llmDemand * effectiveTokensPerReq;
    const tokenCapacityPerSec = nonNeg(llmTokenCapacityPerSec, 'llmTokenCapacityPerSec') * liveFactor;
    const llmRpsCap = nonNeg(llmRpsCapacityPerSec, 'llmRpsCapacityPerSec') * liveFactor;
    const tokenRequestCapRps = effectiveTokensPerReq > 0 ? tokenCapacityPerSec / effectiveTokensPerReq : Infinity;
    const tokenBound = tokenRequestCapRps < llmRpsCap;
    const tokenSaturated = tokenBound && llmDemand > tokenRequestCapRps;
    const contextBudgetTruncated = maxTokensPerReq !== null && maxTokensPerReq !== undefined && Number(maxTokensPerReq) < tokensReq;
    const usdPer1M = tieredRoutingActive ? RAG_TIERED_USD_PER_1M_TOKENS : RAG_FRONTIER_USD_PER_1M_TOKENS;
    const inferenceCostUsd = (ragRps * RAG_MONTHLY_AI_PEAK_SECONDS * tokensReq) / 1_000_000 * usdPer1M;

    return {
        aiRps: round3(aiRps),
        ragRps: round3(ragRps),
        llmDemandRps: round3(llmDemand),
        semanticHit: semHit,
        requiredAvgTokens: tokensReq,
        tieredFactor,
        effectiveTokensPerReq: round3(effectiveTokensPerReq),
        tokenDemandPerSec: round3(tokenDemandPerSec),
        tokenCapacityPerSec: round3(tokenCapacityPerSec),
        tokenRequestCapRps: Number.isFinite(tokenRequestCapRps) ? round3(tokenRequestCapRps) : null,
        llmRpsCapacityPerSec: round3(llmRpsCap),
        tokenBound,
        tokenSaturated,
        contextBudgetTruncated,
        inferenceCostUsd: round3(inferenceCostUsd),
        retrievalDemandRps: round3(ragRps),
        engineReasonCodeForSaturation: 'TOKEN_CAPACITY_SATURATED',
        units: { tokenDemandPerSec: 'tokens/s', tokenCapacityPerSec: 'tokens/s', llmDemandRps: 'requests/s', inferenceCostUsd: 'USD/month (giả lập)' },
        formulaNotes: [
            'tokenDemand = ragRps × retryCarryFactor × avgTokensPerReq × tieredFactor',
            'tokenRequestCapRps = tokenCapacityPerSec / effectiveTokensPerReq; chỉ bật tokenBound khi tokenRequestCapRps < llmRpsCap',
            'inferenceCost dùng requiredAvgTokens gốc (không nhân 0.70) và ragRps (không nhân retryCarryFactor)',
            'maxTokensPerReq chỉ là trần ngữ cảnh (CONTEXT_BUDGET_TRUNCATED), không giảm đơn giá hay demand',
        ],
        scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
        isRealQuote: false,
        scopeMeta: RAG_SCOPE_META,
    };
}

/**
 * Compare `estimateRagReadiness` (web projection) against measured engine token numbers.
 * Never modifies web constants; records exact values, tolerances and mismatch causes.
 */
export function compareWebRagWithEngine({
    topology,
    waves,
    allowedComponents,
    catalog = CATALOG_BY_TYPE,
    engineTokenDemandPerSec,
    engineTokenCapacityPerSec,
    engineTokenDemandSource = 'engine_measured',
    toleranceTokensPerSec = 1,
    knownDivergenceNotes = [],
} = {}) {
    const readiness = estimateRagReadiness({ topology, waves, allowedComponents, catalog });
    const webDemand = readiness.metrics?.tokenDemandPerSec ?? 0;
    const webCap = readiness.metrics?.tokenCapacityPerSec ?? 0;
    const hasEngineDemand = engineTokenDemandPerSec !== undefined && engineTokenDemandPerSec !== null;
    const hasEngineCap = engineTokenCapacityPerSec !== undefined && engineTokenCapacityPerSec !== null;
    const demandDiff = hasEngineDemand ? Math.abs(webDemand - Number(engineTokenDemandPerSec)) : null;
    const capDiff = hasEngineCap ? Math.abs(webCap - Number(engineTokenCapacityPerSec)) : null;
    const demandMatch = hasEngineDemand ? demandDiff <= toleranceTokensPerSec : false;
    const capMatch = hasEngineCap ? capDiff <= toleranceTokensPerSec : true;
    const match = demandMatch && capMatch;

    const mismatches = [];
    if (!demandMatch) mismatches.push('TOKEN_DEMAND_MISMATCH');
    if (!capMatch) mismatches.push('TOKEN_CAPACITY_MISMATCH');

    return {
        match,
        webVsEngineTokenDemandPerSec: { web: round3(webDemand), engine: hasEngineDemand ? round3(Number(engineTokenDemandPerSec)) : null, absDiff: demandDiff !== null ? round3(demandDiff) : null },
        webVsEngineTokenCapacityPerSec: { web: round3(webCap), engine: hasEngineCap ? round3(Number(engineTokenCapacityPerSec)) : null, absDiff: capDiff !== null ? round3(capDiff) : null },
        toleranceTokensPerSec,
        engineTokenDemandSource,
        mismatchCodes: mismatches,
        knownDivergenceConditions: [
            {
                code: 'APP_PASSING_RPS_VS_RAW_WAVE_RPS',
                noteVi: 'Web rag.mjs lấy aiRps = max(wave.rps × wave.aiRatio) từ tổng RPS wave, trong khi engine simulator.ts lấy appPassingRps (sau CDN static, WAF bot, gateway rate limit, app drop) × aiRatio.',
            },
            {
                code: 'LLM_LIVE_FACTOR_ON_FAULTS',
                noteVi: 'Engine nhân tokenCapacityPerSec với llmLiveFactor (azFactor × disruptionFactor khi az_outage/node_unhealthy/deploy_rollout); web tokenCapacityPerSec chỉ nhân tier tokenCap × replicas.',
            },
            {
                code: 'RETRY_CARRY_FACTOR',
                noteVi: 'Engine nhân llmDemand với retryCarryFactor (immediate 2.4× / backoff 1.08× sau lỗi); web không nhân retryCarryFactor.',
            },
            {
                code: 'CROSS_WAVE_MAX_PAIRING',
                noteVi: 'Web lấy max aiRps ở một wave và max avgTokensPerReq ở có thể wave khác; engine tính từng wave/tick với avgTokensPerReq của chính wave đó.',
            },
        ],
        extraNotes: knownDivergenceNotes,
        scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
        isRealQuote: false,
        scopeMeta: RAG_SCOPE_META,
    };
}

/** Classify generation-token bottleneck vs retrieval bottleneck vs none. */
export function classifyRagBottleneck({
    tokenDemandPerSec = 0,
    tokenCapacityPerSec = 0,
    retrievalDemandRps = 0,
    retrievalCapacityRps = Infinity,
    p95LatencyMs = null,
} = {}) {
    const tokenDemand = nonNeg(tokenDemandPerSec, 'tokenDemandPerSec');
    const tokenCap = nonNeg(tokenCapacityPerSec, 'tokenCapacityPerSec');
    const retrievalDemand = nonNeg(retrievalDemandRps, 'retrievalDemandRps');
    const hasFiniteRetrievalCap = retrievalCapacityRps !== null && retrievalCapacityRps !== Infinity && Number.isFinite(Number(retrievalCapacityRps));
    const retrievalCap = hasFiniteRetrievalCap ? Number(retrievalCapacityRps) : null;

    const tokenSaturated = tokenCap > 0 ? tokenDemand > tokenCap : tokenDemand > 0;
    const retrievalSaturated = retrievalCap !== null ? retrievalDemand > retrievalCap : false;

    if (tokenSaturated) {
        return {
            bottleneck: 'generation_token',
            kind: 'generation_token',
            engineReasonCode: 'TOKEN_CAPACITY_SATURATED',
            relatedEngineCode: 'TOKEN_CAPACITY_SATURATED',
            tokenDemandPerSec: tokenDemand,
            tokenCapacityPerSec: tokenCap,
            retrievalDemandRps: retrievalDemand,
            retrievalCapacityRps: retrievalCap,
            p95LatencyMs,
            scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
            isRealQuote: false,
        };
    }
    if (retrievalSaturated) {
        return {
            bottleneck: 'retrieval',
            kind: 'retrieval',
            engineReasonCode: null,
            relatedEngineCode: 'VECTOR_DB_OVERLOAD_DOWNSTREAM_DROP_OR_LATENCY',
            tokenDemandPerSec: tokenDemand,
            tokenCapacityPerSec: tokenCap,
            retrievalDemandRps: retrievalDemand,
            retrievalCapacityRps: retrievalCap,
            p95LatencyMs,
            scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
            isRealQuote: false,
        };
    }
    return {
        bottleneck: 'none',
        kind: 'none',
        engineReasonCode: null,
        relatedEngineCode: null,
        tokenDemandPerSec: tokenDemand,
        tokenCapacityPerSec: tokenCap,
        retrievalDemandRps: retrievalDemand,
        retrievalCapacityRps: retrievalCap,
        p95LatencyMs,
        scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
        isRealQuote: false,
    };
}

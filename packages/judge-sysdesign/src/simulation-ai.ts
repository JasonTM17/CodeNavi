import { getTierSpec } from './catalog.ts';
import {
    clamp,
    computeTickInferenceCostUsd,
    convexQueueLatencyMs,
    resolveEffectiveTokensPerReq,
    resolveLlmPriceUsdPer1M,
    resolveRequiredAvgTokens,
    round3,
} from './simulation-primitives.ts';
import { azFactorFor as computeAzFactorFor, disruptionFactorFor as computeDisruptionFactorFor } from './simulation-hazards.ts';
import type { HazardTickContext } from './simulation-hazards.ts';
import type { NodeRuntime } from './simulation-graph.ts';
import { addCrash as recordCrash, recordNodeMetric as recordMetric } from './simulation-state.ts';
import type { TickContext } from './simulation-state.ts';
import type { ComponentType, CrashDiagnostic } from './types.ts';

/**
 * Stage 9 of a simulation tick: RAG vector lookup, semantic cache combination,
 * LLM token throughput, context-budget enforcement and inference cost.
 */
export function runAiStages(tick: TickContext): void {
    const {
        graph,
        run,
        wave,
        waveId,
        globalTick,
        aiRatio,
        appPassingRps,
    } = tick;
    const { nodesOfType } = graph;

    let tickLatencySum = tick.latencySum;
    let tickMaxUtil = tick.maxUtil;
    let tickCacheHitRate = tick.cacheHitRate;
    let downstreamErrorRps = tick.downstreamErrorRps;
    let waveMaxInferenceCost = tick.waveState.waveMaxInferenceCost;
    let peakInferenceCostUsd = run.peakInferenceCostUsd;

    const addCrash = (crash: CrashDiagnostic) => recordCrash(run.crashes, crash);
    const recordNodeMetric = (
        r: NodeRuntime,
        rps: number,
        util: number,
        dropped: number,
        latencyMs: number,
    ) => recordMetric(run, r, rps, util, dropped, latencyMs);

    const hazardCtx: HazardTickContext = {
        tick: globalTick,
        waveId,
        crashes: run.crashes,
        fallbackTargetIds: run.fallbackTargetIds,
        azFaultActive: tick.azFaultActive,
        disruptionActive: tick.disruptionActive,
        disruptionFaults: tick.disruptionFaults,
    };
    const azFactorFor = (nodes: NodeRuntime[], isPrimaryDb = false): number =>
        computeAzFactorFor(hazardCtx, nodes, isPrimaryDb);
    const disruptionFactorFor = (nodes: NodeRuntime[], type: ComponentType): number =>
        computeDisruptionFactorFor(hazardCtx, nodes, type);

    // 9. World 4 AI / RAG (Vector DB & LLM Router)
    const caches = nodesOfType('redis_cache');
    const vectorDbs = nodesOfType('vector_db');
    const llmRouters = nodesOfType('llm_router');

    if (aiRatio > 0) {
        const aiRps = appPassingRps * aiRatio;
        const hasSemanticCache = caches.some((c) => c.node.config?.semanticCache === true);
        const semHit = hasSemanticCache ? 0.52 : 0;
        if (hasSemanticCache) {
            // Exact-key hits and semantic hits are independent misses; combine them
            // deterministically for the tick instead of averaging hit rates recursively.
            const effectiveExactHit = tickCacheHitRate;
            const semanticHit = clamp(semHit * aiRatio, 0, 1);
            tickCacheHitRate = clamp(1 - (1 - effectiveExactHit) * (1 - semanticHit), 0, 1);
        }
        const ragRps = aiRps * (1 - semHit);

        if (vectorDbs.length > 0) {
            const azFactorV = azFactorFor(vectorDbs, false);
            const vecCap = vectorDbs.reduce((acc, r) => acc + getTierSpec('vector_db', r.tier).capacityRps * r.replicas, 0)
                * azFactorV * disruptionFactorFor(vectorDbs, 'vector_db');
            const rhoVec = vecCap > 0 ? ragRps / vecCap : 10;
            const latVec = convexQueueLatencyMs(getTierSpec('vector_db', vectorDbs[0].tier).baseLatencyMs, rhoVec);
            tickLatencySum += latVec * aiRatio;
            tickMaxUtil = Math.max(tickMaxUtil, rhoVec);
            const vecDrop = Math.max(0, ragRps - vecCap);
            downstreamErrorRps += vecDrop;
            for (const r of vectorDbs) {
                recordNodeMetric(r, ragRps / vectorDbs.length, rhoVec, vecDrop / vectorDbs.length, latVec);
            }
        } else {
            // Missing vector_db forces expensive DB full scan
            tickLatencySum += 140 * aiRatio;
            addCrash({
                reasonCode: 'VECTOR_INDEX_MISSING',
                severity: 'degraded',
                tick: globalTick,
                waveId,
                nodeId: null,
                message: 'RAG workload executed without vector_db',
            });
        }

        if (llmRouters.length > 0) {
            const azFactorL = azFactorFor(llmRouters, false);
            const llmLiveFactor = azFactorL * disruptionFactorFor(llmRouters, 'llm_router');
            const llmRpsCap = llmRouters.reduce((acc, r) => acc + getTierSpec('llm_router', r.tier).capacityRps * r.replicas, 0) * llmLiveFactor;
            const llmTokenCap = llmRouters.reduce(
                (acc, r) => acc + (getTierSpec('llm_router', r.tier).tokenCapacityPerSec ?? Number.POSITIVE_INFINITY) * r.replicas,
                0,
            ) * llmLiveFactor;
            // Wave prompt length is the only token average used for throughput and cost;
            // maxTokensPerReq is strictly a context-window cap, never a cheaper average.
            const requiredAvgTokens = resolveRequiredAvgTokens(wave.avgTokensPerReq);
            for (const r of llmRouters) {
                const contextCap = r.node.config?.maxTokensPerReq;
                if (contextCap !== undefined && contextCap < requiredAvgTokens) {
                    addCrash({
                        reasonCode: 'CONTEXT_BUDGET_TRUNCATED',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: r.node.id,
                        message: `llm_router maxTokensPerReq (${contextCap}) truncates context below the wave's required average of ${requiredAvgTokens} tokens/request`,
                        metric: contextCap,
                        threshold: requiredAvgTokens,
                    });
                }
            }
            const tiered = llmRouters.some((r) => r.node.config?.tieredRouting === true);
            const effectiveTokensPerReq = resolveEffectiveTokensPerReq(requiredAvgTokens, tiered);
            const tokenRequestCap = Number.isFinite(llmTokenCap) && effectiveTokensPerReq > 0
                ? llmTokenCap / effectiveTokensPerReq
                : Number.POSITIVE_INFINITY;
            const tokenBound = Number.isFinite(tokenRequestCap) && tokenRequestCap < llmRpsCap;
            const effectiveLlmCap = Math.min(llmRpsCap, tokenRequestCap);
            const llmDemand = ragRps * tick.waveState.retryCarryFactor;
            const tokenDemand = llmDemand * effectiveTokensPerReq;
            const tokenSaturated = tokenBound && llmDemand > tokenRequestCap;
            // Keep request-utilization physics stable for workloads that never hit the token
            // ceiling; once token throughput binds, the node reports the tighter saturation.
            const rhoLlm = llmRpsCap > 0
                ? (tokenSaturated ? llmDemand / Math.max(1e-9, effectiveLlmCap) : llmDemand / llmRpsCap)
                : 10;
            const baseLlmLat = getTierSpec('llm_router', llmRouters[0].tier).baseLatencyMs * (tiered ? 0.68 : 1.0);
            const latencyPenalty = tick.slowdownActive ? 1.65 : 1.0;
            const latLlm = convexQueueLatencyMs(baseLlmLat * latencyPenalty, rhoLlm);
            tickLatencySum += latLlm * aiRatio;
            tickMaxUtil = Math.max(tickMaxUtil, rhoLlm);
            const llmDrop = Math.max(0, llmDemand - effectiveLlmCap);
            downstreamErrorRps += llmDrop;
            if (tokenSaturated) {
                // Token throughput exhaustion drops LLM work outright; treating it as a
                // fatal capacity crash keeps it decisive ahead of budget/SLA fallbacks.
                addCrash({
                    reasonCode: 'TOKEN_CAPACITY_SATURATED',
                    severity: 'fatal',
                    tick: globalTick,
                    waveId,
                    nodeId: llmRouters[0].node.id,
                    message: `Token demand (${round3(tokenDemand)} tok/s) exceeded llm_router token throughput (${round3(llmTokenCap)} tok/s)`,
                    metric: round3(tokenDemand),
                    threshold: round3(llmTokenCap),
                });
            }

            const usdPer1M = resolveLlmPriceUsdPer1M(tiered);
            const tickInferenceCost = computeTickInferenceCostUsd(ragRps, requiredAvgTokens, usdPer1M);
            waveMaxInferenceCost = Math.max(waveMaxInferenceCost, tickInferenceCost);
            peakInferenceCostUsd = Math.max(peakInferenceCostUsd, tickInferenceCost);

            for (const r of llmRouters) {
                recordNodeMetric(r, llmDemand / llmRouters.length, rhoLlm, llmDrop / llmRouters.length, latLlm);
            }
        } else {
            addCrash({
                reasonCode: 'LLM_ROUTER_MISSING',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: null,
                message: 'AI workload requires a reachable llm_router node',
            });
            downstreamErrorRps += ragRps;
        }
    }

    tick.latencySum = tickLatencySum;
    tick.maxUtil = tickMaxUtil;
    tick.cacheHitRate = tickCacheHitRate;
    tick.downstreamErrorRps = downstreamErrorRps;
    tick.waveState.waveMaxInferenceCost = waveMaxInferenceCost;
    run.peakInferenceCostUsd = peakInferenceCostUsd;
}

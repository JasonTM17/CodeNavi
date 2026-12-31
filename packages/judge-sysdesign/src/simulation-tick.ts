import { clamp, collectActiveFaults, round3 } from './simulation-primitives.ts';
import { addCrash } from './simulation-state.ts';
import type { SimulationRunState, TickContext, WaveRunState } from './simulation-state.ts';
import { runTrafficStages } from './simulation-traffic.ts';
import { runDataStages } from './simulation-data.ts';
import { runAiStages } from './simulation-ai.ts';

/**
 * Executes one simulated tick for a wave: derives active faults and traffic
 * groups, runs traffic/data/AI stages, applies retry/circuit-breaker state for
 * the next tick, and records timeline/public metrics.
 */
export function runSimulationTick(run: SimulationRunState, waveState: WaveRunState, localTick: number): void {
    const { wave, waveId, visibility, duration } = waveState;
    const globalTick = run.globalTick;
    const staticRatio = clamp(wave.staticRatio ?? 0, 0, 0.95);
    const readRatio = clamp(wave.readRatio ?? (wave.writeRatio !== undefined ? 1 - wave.writeRatio : 0.85), 0, 1);
    const writeRatio = 1 - readRatio;
    const baseAiRatio = clamp(wave.aiRatio ?? 0, 0, 1);

    const faults = collectActiveFaults(wave, waveId, localTick, run.globalFaults);
    const hasFault = (kind: (typeof faults)[number]['kind']) => faults.some((f) => f.kind === kind);

    const azFaultActive = hasFault('az_outage') || hasFault('primary_failover');
    const cacheFlushActive = hasFault('cache_flush') || (wave.cacheBustTick !== undefined && localTick === wave.cacheBustTick);
    const botFloodActive = hasFault('bot_flood');
    const hotSpikeActive = hasFault('hot_tenant_spike');
    const tokenFloodActive = hasFault('token_flood');
    const slowdownActive = hasFault('downstream_slowdown');
    const disruptionFaults = faults.filter((f) => f.kind === 'node_unhealthy' || f.kind === 'deploy_rollout');
    const disruptionActive = disruptionFaults.length > 0;

    const botRatio = clamp((wave.botRatio ?? 0) + (botFloodActive ? 0.45 : 0), 0, 0.85);
    const aiRatio = clamp(baseAiRatio + (tokenFloodActive ? 0.25 : 0), 0, 1);
    const hotKeySkew = clamp((wave.hotKeySkew ?? 0) + (hotSpikeActive ? 0.45 : 0), 0, 0.98);

    const incomingRps = Math.max(0, wave.rps);
    const staticRps = incomingRps * staticRatio;
    const dynamicTotalRps = incomingRps - staticRps;
    const botRps = dynamicTotalRps * botRatio;
    const legitDynamicRps = dynamicTotalRps - botRps;

    // Node ids that reached saturation during the current tick, cleared every tick, so the
    // client can paint exactly the overloaded nodes instead of re-deriving engine math.
    run.tickOverloadedIds.clear();

    const tick: TickContext = {
        graph: run.graph,
        run,
        wave,
        waveState,
        waveId,
        visibility,
        localTick,
        globalTick,
        duration,
        faults,
        azFaultActive,
        cacheFlushActive,
        botFloodActive,
        hotSpikeActive,
        tokenFloodActive,
        slowdownActive,
        disruptionFaults,
        disruptionActive,
        botRatio,
        aiRatio,
        hotKeySkew,
        staticRatio,
        readRatio,
        writeRatio,
        incomingRps,
        staticRps,
        dynamicTotalRps,
        botRps,
        legitDynamicRps,
        latencySum: 2, // client_ingress baseline
        dropped: 0,
        maxUtil: 0,
        cacheHitRate: 0,
        downstreamErrorRps: 0,
        hasImmediateRetry: false,
        hasCircuitBreaker: false,
        hasBackoff: false,
        appPassingRps: 0,
    };

    runTrafficStages(tick);
    runDataStages(tick);
    runAiStages(tick);

    // 10. Downstream drop accounting & Retry Storm Cascade update for next tick
    let tickDropped = tick.dropped;
    let tickCircuitOpen = false;
    const totalTickDownstreamDrop = Math.min(tick.appPassingRps, tick.downstreamErrorRps);
    tickDropped += totalTickDownstreamDrop;
    const downstreamErrRatio = tick.appPassingRps > 0 ? totalTickDownstreamDrop / tick.appPassingRps : 0;

    if (tick.hasCircuitBreaker && downstreamErrRatio > 0.35) {
        tickCircuitOpen = true;
        waveState.circuitOpenTicks++;
        waveState.retryCarryFactor = 1.0;
    } else if (tick.hasImmediateRetry && (downstreamErrRatio > 0.02 || tick.maxUtil > 0.96)) {
        waveState.retryCarryFactor = 2.4;
        addCrash(run.crashes, {
            reasonCode: 'RETRY_STORM_CASCADE',
            severity: 'fatal',
            tick: globalTick,
            waveId,
            nodeId: run.graph.nodesOfType('app_server')[0]?.node.id ?? null,
            message: 'retryPolicy === "immediate" amplified downstream drops by 2.4x causing a retry storm cascade',
            metric: waveState.retryCarryFactor,
            threshold: 1.2,
        });
    } else if (tick.hasBackoff && downstreamErrRatio > 0.02) {
        waveState.retryCarryFactor = 1.08;
    } else {
        waveState.retryCarryFactor = 1.0;
    }

    const expectedServiceRps = Math.max(0, tick.staticRps + tick.legitDynamicRps);
    let effectiveDrop = 0;
    let deliveredRps = 0;
    let tickErrorRate = 0;
    if (expectedServiceRps > 0) {
        effectiveDrop = Math.min(expectedServiceRps, tickDropped);
        deliveredRps = Math.max(0, expectedServiceRps - effectiveDrop);
        tickErrorRate = clamp(effectiveDrop / expectedServiceRps, 0, 1);
    }
    const tickP50 = round3(tick.latencySum * 0.85);
    const tickP95 = round3(tick.latencySum * 1.35);
    const tickP99 = round3(tick.latencySum * 1.85);

    waveState.waveMaxP95 = Math.max(waveState.waveMaxP95, tickP95);
    waveState.waveMaxP99 = Math.max(waveState.waveMaxP99, tickP99);
    waveState.waveTotalDemand += expectedServiceRps;
    waveState.waveTotalDelivered += deliveredRps;
    waveState.waveTotalDropped += effectiveDrop;

    run.overallMaxP95 = Math.max(run.overallMaxP95, tickP95);
    if (visibility === 'public') {
        run.publicMaxP50 = Math.max(run.publicMaxP50, tickP50);
        run.publicMaxP95 = Math.max(run.publicMaxP95, tickP95);
        run.publicMaxP99 = Math.max(run.publicMaxP99, tickP99);
        run.publicMaxErrorRate = Math.max(run.publicMaxErrorRate, tickErrorRate);
        run.publicMinAvailability = Math.min(run.publicMinAvailability, 1 - tickErrorRate);
        run.publicThroughputRps = Math.max(run.publicThroughputRps, deliveredRps);
        run.publicDroppedRps += effectiveDrop;
        if (run.graph.nodesOfType('redis_cache').length > 0 || run.graph.nodesOfType('dns_cdn').length > 0) {
            run.publicCacheHitRateSum += tick.cacheHitRate;
            run.publicCacheTicks++;
        }
    }

    if (visibility === 'public') {
        run.publicTicks.push({
            tick: globalTick,
            waveId,
            visibility: 'public',
            rps: round3(incomingRps),
            deliveredRps: round3(deliveredRps),
            droppedRps: round3(effectiveDrop),
            p95LatencyMs: tickP95,
            p99LatencyMs: tickP99,
            errorRate: round3(tickErrorRate),
            queueDepth: round3(waveState.queueDepth),
            cacheHitRate: round3(tick.cacheHitRate),
            cpuUtilization: round3(clamp(tick.maxUtil, 0, 10)),
            circuitOpen: tickCircuitOpen,
            overloadedNodeIds: [...run.tickOverloadedIds].sort().slice(0, 40),
        });
    }

    run.globalTick++;
}

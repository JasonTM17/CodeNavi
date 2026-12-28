import type {
    CrashDiagnostic,
    FaultInjection,
    SystemDesignTimelineTick,
    SystemDesignWavePreview,
    TrafficWave,
} from './types.ts';
import type { NodeRuntime, SimulationGraph } from './simulation-graph.ts';

export interface SimulationRunState {
    graph: SimulationGraph;
    fallbackTargetIds: ReadonlySet<string>;
    globalFaults: readonly FaultInjection[];
    crashes: CrashDiagnostic[];
    // Node ids that reached saturation during the current tick, cleared every tick, so the
    // client can paint exactly the overloaded nodes instead of re-deriving engine math.
    tickOverloadedIds: Set<string>;
    recordPublicMetrics: boolean;
    globalTick: number;
    peakInferenceCostUsd: number;
    overallMaxP95: number;
    publicMaxP50: number;
    publicMaxP95: number;
    publicMaxP99: number;
    publicMaxErrorRate: number;
    publicMinAvailability: number;
    publicThroughputRps: number;
    publicDroppedRps: number;
    publicCacheHitRateSum: number;
    publicCacheTicks: number;
    publicQueuePeak: number;
    passedWaveCount: number;
    publicTicks: SystemDesignTimelineTick[];
    wavePreviews: SystemDesignWavePreview[];
}

export interface WaveRunState {
    wave: TrafficWave;
    waveId: string;
    visibility: 'public' | 'hidden';
    duration: number;
    queueDepth: number;
    retryCarryFactor: number;
    circuitOpenTicks: number;
    waveMaxP95: number;
    waveMaxP99: number;
    waveTotalDemand: number;
    waveTotalDelivered: number;
    waveTotalDropped: number;
    waveMaxInferenceCost: number;
    crashesBefore: number;
}

export interface TickContext {
    graph: SimulationGraph;
    run: SimulationRunState;
    wave: TrafficWave;
    waveState: WaveRunState;
    waveId: string;
    visibility: 'public' | 'hidden';
    localTick: number;
    globalTick: number;
    duration: number;
    faults: FaultInjection[];
    azFaultActive: boolean;
    cacheFlushActive: boolean;
    botFloodActive: boolean;
    hotSpikeActive: boolean;
    tokenFloodActive: boolean;
    slowdownActive: boolean;
    disruptionFaults: FaultInjection[];
    disruptionActive: boolean;
    botRatio: number;
    aiRatio: number;
    hotKeySkew: number;
    staticRatio: number;
    readRatio: number;
    writeRatio: number;
    incomingRps: number;
    staticRps: number;
    dynamicTotalRps: number;
    botRps: number;
    legitDynamicRps: number;
    latencySum: number;
    dropped: number;
    maxUtil: number;
    cacheHitRate: number;
    downstreamErrorRps: number;
    hasImmediateRetry: boolean;
    hasCircuitBreaker: boolean;
    hasBackoff: boolean;
    appPassingRps: number;
}

export function addCrash(crashes: CrashDiagnostic[], crash: CrashDiagnostic): void {
    // Deduplicate identical reasonCode per wave+node while preserving earliest tick
    if (!crashes.some((c) => c.waveId === crash.waveId && c.reasonCode === crash.reasonCode && c.nodeId === crash.nodeId)) {
        crashes.push(crash);
    }
}

export function recordNodeMetric(
    run: Pick<SimulationRunState, 'tickOverloadedIds' | 'recordPublicMetrics'>,
    r: NodeRuntime,
    rps: number,
    util: number,
    dropped: number,
    latencyMs: number,
): void {
    if (util >= 1) run.tickOverloadedIds.add(r.node.id);
    r.peakRps = Math.max(r.peakRps, rps);
    r.peakUtilization = Math.max(r.peakUtilization, util);
    r.droppedRpsTotal += dropped;
    r.peakLatencyMs = Math.max(r.peakLatencyMs, latencyMs);
    if (run.recordPublicMetrics) {
        r.publicPeakRps = Math.max(r.publicPeakRps, rps);
        r.publicPeakUtilization = Math.max(r.publicPeakUtilization, util);
        r.publicDroppedRpsTotal += dropped;
        r.publicPeakLatencyMs = Math.max(r.publicPeakLatencyMs, latencyMs);
    }
}

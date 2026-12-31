import { createRequire } from 'node:module';
import { SysDesignValidationError, validateSystemDesignSpec, validateTopologySource } from './contract.ts';
import { resolveWaveId } from './simulation-primitives.ts';
import { buildSimulationGraph } from './simulation-graph.ts';
import { runSimulationTick } from './simulation-tick.ts';
import { buildSimulationResult, finalizeWave } from './simulation-report.ts';
import type { SimulationRunState, WaveRunState } from './simulation-state.ts';
import type {
    FaultInjection,
    Purpose,
    SimulationOptions,
    SimulationResult,
    SystemDesignPreview,
    SystemDesignSpec,
    Topology,
} from './types.ts';

export { convexQueueLatencyMs } from './simulation-primitives.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../contracts/index.cjs');

export function simulateArchitecture(
    rawSpec: SystemDesignSpec | unknown,
    topologyInput: string | Topology,
    options: SimulationOptions = {},
): SimulationResult {
    const purpose: Purpose = options.purpose ?? 'submit';
    const spec = validateSystemDesignSpec(rawSpec);

    let topology: Topology;
    try {
        topology = validateTopologySource(topologyInput, spec.allowedComponents, spec);
    } catch (err) {
        const code = err instanceof SysDesignValidationError ? err.code : 'INVALID_TOPOLOGY_JSON';
        const message = err instanceof Error ? err.message : 'Invalid topology';
        const totalWaves = purpose === 'run' ? spec.publicWaves.length : (spec.publicWaves.length + (spec.hiddenWaves?.length ?? 0));
        const emptyPreview: SystemDesignPreview = contracts.sanitizeSystemDesignPreview({
            stars: 0,
            monthlyCostUsd: 0,
            sloMet: false,
            bottleneckNodeId: null,
            summary: { p50LatencyMs: 0, p95LatencyMs: 0, p99LatencyMs: 0, errorRate: 1, availability: 0, throughputRps: 0, droppedRps: 0, cacheHitRate: 0, queueDepthPeak: 0 },
            waves: spec.publicWaves.map((w, i) => ({
                waveId: resolveWaveId(w, i),
                visibility: 'public',
                passed: false,
                reasonCode: code,
            })),
            timeline: [],
        }, purpose);
        return {
            verdict: 'CE',
            reasonCode: code,
            stars: 0,
            monthlyCostUsd: 0,
            inferenceCostUsd: 0,
            infrastructureCostUsd: 0,
            sloMet: false,
            passed: 0,
            total: totalWaves,
            timeMs: 1,
            memoryKiB: 1024,
            systemDesignPreview: emptyPreview,
            crashReport: {
                crashes: [{
                    reasonCode: code,
                    severity: 'fatal',
                    tick: 0,
                    waveId: resolveWaveId(spec.publicWaves[0], 0),
                    nodeId: null,
                    message,
                }],
                nodeStats: {},
                digest: contracts.sha256({ code, message }),
            },
        };
    }

    const graph = buildSimulationGraph(topology);

    // A reachable `fallback` edge is an explicit failover path only when its target is a
    // separately-paid standby node (a distinct reachable peer of the same component type).
    const fallbackTargetIds = new Set<string>();
    const reachableTypeCounts = new Map<string, number>();
    for (const node of topology.nodes) {
        if (graph.reachableIds.has(node.id)) {
            reachableTypeCounts.set(node.type, (reachableTypeCounts.get(node.type) ?? 0) + 1);
        }
    }
    for (const edge of topology.edges) {
        if (graph.reachableIds.has(edge.from) && graph.reachableIds.has(edge.to) && edge.kind === 'fallback') {
            const target = graph.nodeMap.get(edge.to);
            const runtime = graph.runtimeMap.get(edge.to);
            if (!target || !runtime || target.type === 'client_ingress' || runtime.monthlyCostUsd <= 0) continue;
            if ((reachableTypeCounts.get(target.type) ?? 0) < 2) continue;
            fallbackTargetIds.add(edge.to);
        }
    }

    const publicWaves = spec.publicWaves.map((w, i) => ({
        wave: w,
        waveId: resolveWaveId(w, i),
        visibility: 'public' as const,
    }));
    const hiddenWaves = purpose === 'run'
        ? []
        : (spec.hiddenWaves ?? []).map((w, i) => ({
            wave: w,
            waveId: resolveWaveId(w, publicWaves.length + i),
            visibility: 'hidden' as const,
        }));
    const activeWaves = [...publicWaves, ...hiddenWaves];

    const globalFaults: FaultInjection[] = [
        ...(spec.faultSchedules ?? []),
        ...(purpose === 'run' ? [] : (spec.hiddenFaultSchedules ?? [])),
    ];

    const sla = spec.sla;
    const hardBudgetUsd = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1e9;
    const silverBudgetUsd = sla.silverBudgetUsd ?? hardBudgetUsd * 0.85;
    const goldBudgetUsd = sla.goldBudgetUsd ?? hardBudgetUsd * 0.65;
    const maxP99Ms = sla.maxP99Ms ?? sla.maxP95Ms * 2.5;
    const minAvailability = sla.minAvailability ?? (1 - sla.maxErrorRate);

    const run: SimulationRunState = {
        graph,
        fallbackTargetIds,
        globalFaults,
        crashes: [],
        tickOverloadedIds: new Set<string>(),
        recordPublicMetrics: true,
        globalTick: 0,
        peakInferenceCostUsd: 0,
        overallMaxP95: 0,
        publicMaxP50: 0,
        publicMaxP95: 0,
        publicMaxP99: 0,
        publicMaxErrorRate: 0,
        publicMinAvailability: 1,
        publicThroughputRps: 0,
        publicDroppedRps: 0,
        publicCacheHitRateSum: 0,
        publicCacheTicks: 0,
        publicQueuePeak: 0,
        passedWaveCount: 0,
        publicTicks: [],
        wavePreviews: [],
    };

    for (const entry of activeWaves) {
        const { wave, waveId, visibility } = entry;
        run.recordPublicMetrics = visibility === 'public';
        const waveState: WaveRunState = {
            wave,
            waveId,
            visibility,
            duration: Math.max(1, Math.min(40, wave.durationTicks ?? 10)),
            queueDepth: 0,
            retryCarryFactor: 1.0,
            circuitOpenTicks: 0,
            waveMaxP95: 0,
            waveMaxP99: 0,
            waveTotalDemand: 0,
            waveTotalDelivered: 0,
            waveTotalDropped: 0,
            waveMaxInferenceCost: 0,
            crashesBefore: run.crashes.length,
        };
        for (let localTick = 0; localTick < waveState.duration; localTick++) {
            runSimulationTick(run, waveState, localTick);
        }
        finalizeWave(run, waveState, sla, maxP99Ms, minAvailability);
    }

    return buildSimulationResult(run, {
        purpose,
        totalWaves: activeWaves.length,
        lastWaveId: activeWaves[activeWaves.length - 1]?.waveId ?? 'wave-1',
        sla,
        hardBudgetUsd,
        silverBudgetUsd,
        goldBudgetUsd,
    });
}

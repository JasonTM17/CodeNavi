import { createRequire } from 'node:module';
import { getTierSpec } from './catalog.ts';
import { clamp, downsampleTimeline, round3 } from './simulation-primitives.ts';
import { addCrash } from './simulation-state.ts';
import type { SimulationRunState, WaveRunState } from './simulation-state.ts';
import type {
    NodeAggregateStats,
    Purpose,
    SimulationResult,
    SlaTargets,
    SystemDesignPreview,
} from './types.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../contracts/index.cjs');

export function finalizeWave(
    run: SimulationRunState,
    waveState: WaveRunState,
    sla: SlaTargets,
    maxP99Ms: number,
    minAvailability: number,
): void {
    const { wave, waveId, visibility, duration } = waveState;
    const waveErrorRate = waveState.waveTotalDemand > 0
        ? clamp(waveState.waveTotalDropped / waveState.waveTotalDemand, 0, 1)
        : 0;
    const waveAvailability = round3(1 - waveErrorRate);
    const waveThroughput = round3(waveState.waveTotalDelivered / duration);
    const waveNewCrashes = run.crashes.slice(waveState.crashesBefore);
    const waveFatal = waveNewCrashes.find((c) => c.severity === 'fatal');
    const waveMonthlyCost = round3(run.graph.infrastructureCostUsd + waveState.waveMaxInferenceCost);

    let waveReasonCode = 'SLO_MET';
    let wavePassed = true;
    if (waveFatal) {
        wavePassed = false;
        waveReasonCode = waveFatal.reasonCode;
    } else if (waveState.waveMaxP95 > sla.maxP95Ms || waveState.waveMaxP99 > maxP99Ms) {
        wavePassed = false;
        waveReasonCode = waveNewCrashes[0]?.reasonCode ?? 'SLA_LATENCY_EXCEEDED';
    } else if (waveErrorRate > sla.maxErrorRate || waveAvailability < minAvailability) {
        wavePassed = false;
        waveReasonCode = waveNewCrashes[0]?.reasonCode ?? 'SLA_ERROR_RATE_EXCEEDED';
    } else if (sla.minThroughputRps !== undefined && waveThroughput < sla.minThroughputRps) {
        wavePassed = false;
        waveReasonCode = 'SLA_THROUGHPUT_BELOW_TARGET';
    }

    if (wavePassed) run.passedWaveCount++;

    if (visibility === 'public') {
        run.wavePreviews.push({
            waveId,
            ...(wave.title ? { title: wave.title } : {}),
            visibility: 'public',
            passed: wavePassed,
            reasonCode: waveReasonCode,
            p95LatencyMs: round3(waveState.waveMaxP95),
            p99LatencyMs: round3(waveState.waveMaxP99),
            errorRate: round3(waveErrorRate),
            availability: waveAvailability,
            throughputRps: waveThroughput,
            monthlyCostUsd: waveMonthlyCost,
        });
    }
}

export interface SimulationResultOptions {
    purpose: Purpose;
    totalWaves: number;
    lastWaveId: string;
    sla: SlaTargets;
    hardBudgetUsd: number;
    silverBudgetUsd: number;
    goldBudgetUsd: number;
}

export function buildSimulationResult(run: SimulationRunState, options: SimulationResultOptions): SimulationResult {
    const { purpose, totalWaves, lastWaveId, sla, hardBudgetUsd, silverBudgetUsd, goldBudgetUsd } = options;
    const graph = run.graph;
    const crashes = run.crashes;
    const infrastructureCostUsd = graph.infrastructureCostUsd;
    const inferenceCostUsd = round3(run.peakInferenceCostUsd);
    const monthlyCostUsd = round3(infrastructureCostUsd + inferenceCostUsd);
    const budgetOk = monthlyCostUsd <= hardBudgetUsd;
    const fatalCrash = crashes.find((c) => c.severity === 'fatal');
    const allWavesPassed = run.passedWaveCount === totalWaves && !fatalCrash;
    const sloMet = allWavesPassed && budgetOk;

    let finalReasonCode = 'SLO_AND_BUDGET_MET';
    if (fatalCrash) {
        finalReasonCode = fatalCrash.reasonCode;
    } else if (!budgetOk) {
        finalReasonCode = inferenceCostUsd > infrastructureCostUsd * 0.45 ? 'TOKEN_BUDGET_BLOWOUT' : 'BUDGET_EXCEEDED';
        addCrash(crashes, {
            reasonCode: finalReasonCode,
            severity: 'fatal',
            tick: Math.max(0, run.globalTick - 1),
            waveId: lastWaveId,
            nodeId: inferenceCostUsd > infrastructureCostUsd * 0.45
                ? (graph.nodesOfType('llm_router')[0]?.node.id ?? null)
                : null,
            message: `Monthly cost $${monthlyCostUsd} exceeded hard budget $${hardBudgetUsd}`,
            metric: monthlyCostUsd,
            threshold: hardBudgetUsd,
        });
    } else if (!allWavesPassed) {
        finalReasonCode = crashes[0]?.reasonCode ?? (run.overallMaxP95 > sla.maxP95Ms ? 'SLA_LATENCY_EXCEEDED' : 'SLA_ERROR_RATE_EXCEEDED');
    }

    const verdict: 'AC' | 'WA' = sloMet ? 'AC' : 'WA';
    let stars: 0 | 1 | 2 | 3 = 0;
    if (verdict === 'AC') {
        if (monthlyCostUsd <= goldBudgetUsd) stars = 3;
        else if (monthlyCostUsd <= silverBudgetUsd) stars = 2;
        else stars = 1;
    }

    let bottleneckNodeId: string | null = null;
    let maxNodeUtil = -1;
    const nodeStats: Record<string, NodeAggregateStats> = {};
    for (const [id, r] of graph.runtimeMap.entries()) {
        nodeStats[id] = {
            nodeId: id,
            type: r.node.type,
            tier: r.tier,
            replicas: r.replicas,
            monthlyCostUsd: r.monthlyCostUsd,
            peakRps: round3(r.peakRps),
            peakUtilization: round3(r.peakUtilization),
            droppedRpsTotal: round3(r.droppedRpsTotal),
            peakLatencyMs: round3(r.peakLatencyMs),
        };
        if (r.node.type !== 'client_ingress' && r.publicPeakUtilization > maxNodeUtil) {
            maxNodeUtil = r.publicPeakUtilization;
            bottleneckNodeId = id;
        }
    }

    const avgCacheHitRate = run.publicCacheTicks > 0 ? round3(run.publicCacheHitRateSum / run.publicCacheTicks) : 0;
    const boundedTimeline = downsampleTimeline(run.publicTicks, 120);

    // Per-node load is what makes a numeric failure explanation possible on the client:
    // without peakRps against capacityRps the UI could only ever say "something crashed".
    // Sorted by node id and capped, so the same topology always yields the same preview.
    // Public waves only: hidden waves grade the verdict without leaking their peaks here.
    const nodeLoad = [...graph.runtimeMap.entries()]
        .map(([id, r]) => ({
            nodeId: id,
            type: r.node.type,
            tier: r.tier,
            peakRps: round3(r.publicPeakRps),
            capacityRps: round3(getTierSpec(r.node.type, r.tier).capacityRps * r.replicas),
            peakUtilization: round3(r.publicPeakUtilization),
            droppedRpsTotal: round3(r.publicDroppedRpsTotal),
            overloaded: r.publicPeakUtilization >= 1,
        }))
        .sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0))
        .slice(0, 40);

    const rawPreview: SystemDesignPreview = {
        stars,
        monthlyCostUsd,
        sloMet,
        bottleneckNodeId,
        nodeLoad,
        summary: {
            p50LatencyMs: round3(run.publicMaxP50),
            p95LatencyMs: round3(run.publicMaxP95),
            p99LatencyMs: round3(run.publicMaxP99),
            errorRate: round3(run.publicMaxErrorRate),
            availability: round3(run.publicMinAvailability),
            throughputRps: round3(run.publicThroughputRps),
            droppedRps: round3(run.publicDroppedRps),
            cacheHitRate: avgCacheHitRate,
            queueDepthPeak: round3(run.publicQueuePeak),
        },
        waves: run.wavePreviews,
        timeline: boundedTimeline,
    };

    const sanitizedPreview = contracts.sanitizeSystemDesignPreview(rawPreview, purpose) as SystemDesignPreview;
    const digest = contracts.sha256({
        verdict,
        reasonCode: finalReasonCode,
        stars,
        monthlyCostUsd,
        summary: rawPreview.summary,
        crashes,
        nodeStats,
    });

    return {
        verdict,
        reasonCode: finalReasonCode,
        stars,
        monthlyCostUsd,
        inferenceCostUsd,
        infrastructureCostUsd,
        sloMet,
        passed: run.passedWaveCount,
        total: totalWaves,
        timeMs: Math.max(1, Math.min(250, totalWaves * 4)),
        memoryKiB: 2048 + graph.topology.nodes.length * 64,
        systemDesignPreview: sanitizedPreview,
        crashReport: {
            crashes,
            nodeStats,
            digest,
        },
    };
}

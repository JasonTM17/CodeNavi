import { createRequire } from 'node:module';
import { COMPONENT_CATALOG, getTierSpec } from './catalog.ts';
import { SysDesignValidationError, validateSystemDesignSpec, validateTopologySource } from './contract.ts';
import type {
    ComponentType,
    CrashDiagnostic,
    FaultInjection,
    NodeAggregateStats,
    Purpose,
    SimulationOptions,
    SimulationResult,
    SystemDesignPreview,
    SystemDesignSpec,
    SystemDesignTimelineTick,
    SystemDesignWavePreview,
    TierId,
    Topology,
    TopologyNode,
    TrafficWave,
} from './types.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../contracts/index.cjs');

const MONTHLY_AI_PEAK_SECONDS = 2000;
const FRONTIER_USD_PER_1M_TOKENS = 3.0;
const TIERED_USD_PER_1M_TOKENS = 0.95;
// Tiered routing sends simple prompts to a compact model, so the routed token
// demand that hits the token-throughput ceiling is 70% of raw prompt tokens.
const TIERED_ROUTING_TOKEN_DEMAND_FACTOR = 0.7;
const DEFAULT_AVG_TOKENS_PER_REQ = 1500;

function round3(n: number): number {
    if (!Number.isFinite(n)) return 0;
    const r = Math.round(n * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
}

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

/**
 * Convex M/G/1-inspired queueing latency curve:
 * L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))
 */
export function convexQueueLatencyMs(baseLatencyMs: number, utilizationRho: number): number {
    const rho = Math.max(0, utilizationRho);
    const denom = 2 * (1 - Math.min(rho, 0.995));
    return baseLatencyMs * (1 + (rho * rho) / denom);
}

interface NodeRuntime {
    node: TopologyNode;
    tier: TierId;
    replicas: number;
    monthlyCostUsd: number;
    peakRps: number;
    peakUtilization: number;
    droppedRpsTotal: number;
    peakLatencyMs: number;
    // Public-wave-only peaks for player-facing previews, so hidden waves can grade the
    // submission without leaking their load into summary, nodeLoad, or bottleneckNodeId.
    publicPeakRps: number;
    publicPeakUtilization: number;
    publicDroppedRpsTotal: number;
    publicPeakLatencyMs: number;
}

function computeNodeMonthlyCost(node: TopologyNode): number {
    const tier: TierId = node.tier ?? 't1_starter';
    const replicas = node.replicas ?? 1;
    const spec = getTierSpec(node.type, tier);
    const cfg = node.config ?? {};

    let base = spec.monthlyCostUsd * replicas;
    if (node.type === 'sharded_db') {
        const shards = Math.max(1, cfg.shardCount ?? 4);
        base = spec.monthlyCostUsd * shards * replicas;
    }
    if (cfg.standbyMultiAz) {
        const mult = node.type === 'primary_db' || node.type === 'sharded_db' ? 0.9 : 0.65;
        base += spec.monthlyCostUsd * replicas * mult;
    }
    if (node.type === 'redis_cache' && cfg.semanticCache) {
        base += 45;
    }
    return round3(base);
}

function resolveWaveId(wave: TrafficWave, index: number): string {
    return String(wave.id ?? wave.waveId ?? `wave-${index + 1}`);
}

function collectActiveFaults(
    wave: TrafficWave,
    waveId: string,
    tick: number,
    globalFaults: readonly FaultInjection[],
): FaultInjection[] {
    const all: FaultInjection[] = [];
    if (wave.fault) all.push(wave.fault);
    if (Array.isArray(wave.faultSchedule)) all.push(...wave.faultSchedule);
    else if (wave.faultSchedule) all.push(wave.faultSchedule);
    for (const f of globalFaults) {
        if (!f.waveId || f.waveId === waveId) all.push(f);
    }
    return all.filter((f) => {
        const start = f.startTick ?? 0;
        const end = f.endTick ?? 1000000;
        return tick >= start && tick <= end;
    });
}

function downsampleTimeline(ticks: SystemDesignTimelineTick[], maxCount = 120): SystemDesignTimelineTick[] {
    if (ticks.length <= maxCount) return ticks;
    const out: SystemDesignTimelineTick[] = [];
    const stride = ticks.length / maxCount;
    for (let i = 0; i < maxCount; i++) {
        const idx = Math.min(ticks.length - 1, Math.floor(i * stride));
        out.push(ticks[idx]);
    }
    return out;
}

export function simulateArchitecture(
    rawSpec: SystemDesignSpec | unknown,
    topologyInput: string | Topology,
    options: SimulationOptions = {},
): SimulationResult {
    const purpose: Purpose = options.purpose ?? 'submit';
    const spec = validateSystemDesignSpec(rawSpec);

    let topology: Topology;
    try {
        topology = validateTopologySource(topologyInput, spec.allowedComponents);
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

    // Build reachability graph from client_ingress
    const nodeMap = new Map<string, TopologyNode>(topology.nodes.map((n) => [n.id, n]));
    const adj = new Map<string, string[]>();
    for (const n of topology.nodes) adj.set(n.id, []);
    for (const e of topology.edges) adj.get(e.from)!.push(e.to);

    const reachableIds = new Set<string>();
    const bfsQueue = topology.nodes.filter((n) => n.type === 'client_ingress').map((n) => n.id);
    for (const id of bfsQueue) reachableIds.add(id);
    while (bfsQueue.length > 0) {
        const cur = bfsQueue.shift()!;
        for (const nxt of adj.get(cur) ?? []) {
            if (!reachableIds.has(nxt)) {
                reachableIds.add(nxt);
                bfsQueue.push(nxt);
            }
        }
    }

    const runtimeMap = new Map<string, NodeRuntime>();
    let infrastructureCostUsd = 0;
    for (const n of topology.nodes) {
        const cost = computeNodeMonthlyCost(n);
        infrastructureCostUsd += cost;
        runtimeMap.set(n.id, {
            node: n,
            tier: n.tier ?? 't1_starter',
            replicas: n.replicas ?? 1,
            monthlyCostUsd: cost,
            peakRps: 0,
            peakUtilization: 0,
            droppedRpsTotal: 0,
            peakLatencyMs: 0,
            publicPeakRps: 0,
            publicPeakUtilization: 0,
            publicDroppedRpsTotal: 0,
            publicPeakLatencyMs: 0,
        });
    }
    infrastructureCostUsd = round3(infrastructureCostUsd);

    // A reachable `fallback` edge is an explicit failover path: its target is treated as a
    // standby endpoint during AZ/failover faults instead of being ignored as decorative wiring.
    const fallbackTargetIds = new Set<string>();
    for (const edge of topology.edges) {
        if (edge.kind === 'fallback' && reachableIds.has(edge.from) && reachableIds.has(edge.to)) {
            fallbackTargetIds.add(edge.to);
        }
    }

    const nodesOfType = (type: ComponentType): NodeRuntime[] =>
        topology.nodes
            .filter((n) => n.type === type && reachableIds.has(n.id))
            .map((n) => runtimeMap.get(n.id)!);

    const hasEdgeBetweenTypes = (fromType: ComponentType, toType: ComponentType): boolean =>
        topology.edges.some((e) => {
            if (!reachableIds.has(e.from) || !reachableIds.has(e.to)) return false;
            return nodeMap.get(e.from)?.type === fromType && nodeMap.get(e.to)?.type === toType;
        });

    const isReachableFromType = (sourceType: ComponentType, targetType: ComponentType): boolean => {
        const starts = topology.nodes.filter((n) => n.type === sourceType && reachableIds.has(n.id)).map((n) => n.id);
        const seen = new Set(starts);
        const q = [...starts];
        while (q.length > 0) {
            const id = q.shift()!;
            if (nodeMap.get(id)?.type === targetType) return true;
            for (const nxt of adj.get(id) ?? []) {
                if (!seen.has(nxt)) {
                    seen.add(nxt);
                    q.push(nxt);
                }
            }
        }
        return false;
    };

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

    const crashes: CrashDiagnostic[] = [];
    const wavePreviews: SystemDesignWavePreview[] = [];
    const publicTicks: SystemDesignTimelineTick[] = [];

    let globalTick = 0;
    let peakInferenceCostUsd = 0;
    let overallMaxP95 = 0;
    let publicMaxP50 = 0;
    let publicMaxP95 = 0;
    let publicMaxP99 = 0;
    let publicMaxErrorRate = 0;
    let publicMinAvailability = 1;
    let publicThroughputRps = 0;
    let publicDroppedRps = 0;
    let publicCacheHitRateSum = 0;
    let publicCacheTicks = 0;
    let publicQueuePeak = 0;
    let passedWaveCount = 0;
    let recordPublicMetrics = true;

    // Node ids that reached saturation during the current tick, cleared every tick, so the
    // client can paint exactly the overloaded nodes instead of re-deriving engine math.
    const tickOverloadedIds = new Set<string>();

    const recordNodeMetric = (
        r: NodeRuntime,
        rps: number,
        util: number,
        dropped: number,
        latencyMs: number,
    ) => {
        if (util >= 1) tickOverloadedIds.add(r.node.id);
        r.peakRps = Math.max(r.peakRps, rps);
        r.peakUtilization = Math.max(r.peakUtilization, util);
        r.droppedRpsTotal += dropped;
        r.peakLatencyMs = Math.max(r.peakLatencyMs, latencyMs);
        if (recordPublicMetrics) {
            r.publicPeakRps = Math.max(r.publicPeakRps, rps);
            r.publicPeakUtilization = Math.max(r.publicPeakUtilization, util);
            r.publicDroppedRpsTotal += dropped;
            r.publicPeakLatencyMs = Math.max(r.publicPeakLatencyMs, latencyMs);
        }
    };

    const addCrash = (crash: CrashDiagnostic) => {
        // Deduplicate identical reasonCode per wave+node while preserving earliest tick
        if (!crashes.some((c) => c.waveId === crash.waveId && c.reasonCode === crash.reasonCode && c.nodeId === crash.nodeId)) {
            crashes.push(crash);
        }
    };

    for (const entry of activeWaves) {
        const { wave, waveId, visibility } = entry;
        recordPublicMetrics = visibility === 'public';
        const duration = Math.max(1, Math.min(40, wave.durationTicks ?? 10));
        let queueDepth = 0;
        let retryCarryFactor = 1.0;
        let circuitOpenTicks = 0;
        let waveMaxP95 = 0;
        let waveMaxP99 = 0;
        let waveTotalDemand = 0;
        let waveTotalDelivered = 0;
        let waveTotalDropped = 0;
        let waveMaxInferenceCost = 0;
        const waveCrashesBefore = crashes.length;

        const staticRatio = clamp(wave.staticRatio ?? 0, 0, 0.95);
        const readRatio = clamp(wave.readRatio ?? (wave.writeRatio !== undefined ? 1 - wave.writeRatio : 0.85), 0, 1);
        const writeRatio = 1 - readRatio;
        const baseAiRatio = clamp(wave.aiRatio ?? 0, 0, 1);

        for (let localTick = 0; localTick < duration; localTick++) {
            const faults = collectActiveFaults(wave, waveId, localTick, globalFaults);
            const hasFault = (kind: FaultInjection['kind']) => faults.some((f) => f.kind === kind);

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

            let tickLatencySum = 2; // client_ingress baseline
            let tickDropped = 0;
            let tickMaxUtil = 0;
            let tickCircuitOpen = false;
            tickOverloadedIds.clear();

            const azFactorFor = (nodes: NodeRuntime[], isPrimaryDb = false): number => {
                if (!azFaultActive || nodes.length === 0) return 1.0;
                const hasFallbackTarget = nodes.some((n) => fallbackTargetIds.has(n.node.id));
                if (isPrimaryDb) {
                    const hasStandby = hasFallbackTarget || nodes.some((n) => n.node.config?.standbyMultiAz || n.replicas >= 2);
                    if (!hasStandby) {
                        addCrash({
                            reasonCode: 'SPOF_DURING_FAILOVER',
                            severity: 'fatal',
                            tick: globalTick,
                            waveId,
                            nodeId: nodes[0].node.id,
                            message: `${nodes[0].node.type} lacks standbyMultiAz or replicas >= 2 during failover`,
                        });
                        return 0;
                    }
                    return 0.88;
                }
                const totalReplicas = nodes.reduce((acc, n) => acc + n.replicas, 0);
                const hasStandby = hasFallbackTarget || nodes.some((n) => n.node.config?.standbyMultiAz);
                if (totalReplicas < 2 && !hasStandby) {
                    addCrash({
                        reasonCode: 'SPOF_DURING_FAILOVER',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: nodes[0].node.id,
                        message: `${nodes[0].node.type} has single replica without standbyMultiAz during AZ outage`,
                    });
                    return 0;
                }
                return hasStandby ? 0.85 : Math.max(0.5, (totalReplicas - 1) / totalReplicas);
            };

            // Hard health failure / planned rolling drain removes one replica of the targeted
            // component type for the tick. Redundant fleets degrade proportionally; single-replica
            // fleets fail with a distinct reason code so health-checks and rolling deploys are graded.
            const disruptionFactorFor = (nodes: NodeRuntime[], type: ComponentType): number => {
                if (!disruptionActive || nodes.length === 0) return 1.0;
                const matches = (fault: FaultInjection, kind: FaultInjection['kind']) =>
                    fault.kind === kind && (fault.targetType ?? 'app_server') === type;
                const unhealthy = disruptionFaults.some((fault) => matches(fault, 'node_unhealthy'));
                const rollout = disruptionFaults.some((fault) => matches(fault, 'deploy_rollout'));
                if (!unhealthy && !rollout) return 1.0;
                const totalReplicas = nodes.reduce((acc, n) => acc + n.replicas, 0);
                if (totalReplicas <= 1) {
                    const reasonCode = unhealthy ? 'NODE_UNHEALTHY_OUTAGE' : 'DEPLOY_ROLLOUT_DOWNTIME';
                    addCrash({
                        reasonCode,
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: nodes[0].node.id,
                        message: unhealthy
                            ? `${type} has one replica and went unhealthy without a surviving peer`
                            : `${type} has one replica, so a rolling deployment drains all capacity`,
                        metric: totalReplicas,
                        threshold: 2,
                    });
                    return 0;
                }
                return (totalReplicas - 1) / totalReplicas;
            };

            // 1. DNS / CDN & Object Storage static offload
            const cdns = nodesOfType('dns_cdn');
            const objectStores = nodesOfType('object_storage');
            let originStaticLeak = staticRps;
            let cdnDeliveredStatic = 0;

            if (cdns.length > 0) {
                const cdnCap = cdns.reduce((acc, r) => acc + getTierSpec('dns_cdn', r.tier).capacityRps * r.replicas, 0);
                const hasObj = objectStores.length > 0 && isReachableFromType('dns_cdn', 'object_storage');
                const offload = cdns[0].node.config?.staticOffloadRatio ?? (hasObj ? 0.93 : 0.75);
                const served = Math.min(staticRps, cdnCap);
                const droppedCdn = Math.max(0, staticRps - cdnCap);
                tickDropped += droppedCdn;
                const rhoCdn = cdnCap > 0 ? staticRps / cdnCap : 1;
                const latCdn = convexQueueLatencyMs(getTierSpec('dns_cdn', cdns[0].tier).baseLatencyMs, rhoCdn);
                tickMaxUtil = Math.max(tickMaxUtil, rhoCdn);
                for (const r of cdns) {
                    recordNodeMetric(r, staticRps / cdns.length, rhoCdn, droppedCdn / cdns.length, latCdn);
                }
                cdnDeliveredStatic = served * offload;
                const originFetch = served - cdnDeliveredStatic;
                if (hasObj) {
                    const objCap = objectStores.reduce((acc, r) => acc + getTierSpec('object_storage', r.tier).capacityRps * r.replicas, 0)
                        * disruptionFactorFor(objectStores, 'object_storage');
                    const objServed = Math.min(originFetch, objCap);
                    const objDropped = Math.max(0, originFetch - objCap);
                    tickDropped += objDropped;
                    cdnDeliveredStatic += objServed;
                    originStaticLeak = 0;
                    const rhoObj = objCap > 0 ? originFetch / objCap : 1;
                    for (const r of objectStores) {
                        recordNodeMetric(r, originFetch / objectStores.length, rhoObj, objDropped / objectStores.length, 15);
                    }
                } else {
                    originStaticLeak = originFetch;
                }
                if (staticRps > 0) tickLatencySum += latCdn * staticRatio;
            } else if (objectStores.length > 0 && isReachableFromType('client_ingress', 'object_storage')) {
                // Static hits object_storage via app_server if no CDN
                originStaticLeak = staticRps;
            }

            // 2. Guardrail WAF bot defense
            const wafs = nodesOfType('guardrail_waf');
            let passingBots = botRps;
            let blockedBots = 0;
            if (wafs.length > 0) {
                const wafCap = wafs.reduce((acc, r) => acc + getTierSpec('guardrail_waf', r.tier).capacityRps * r.replicas, 0)
                    * disruptionFactorFor(wafs, 'guardrail_waf');
                const wafDemand = dynamicTotalRps + originStaticLeak;
                const rhoWaf = wafCap > 0 ? wafDemand / wafCap : 1;
                const latWaf = convexQueueLatencyMs(getTierSpec('guardrail_waf', wafs[0].tier).baseLatencyMs, rhoWaf);
                tickLatencySum += latWaf;
                tickMaxUtil = Math.max(tickMaxUtil, rhoWaf);
                const wafDrop = Math.max(0, wafDemand - wafCap);
                tickDropped += wafDrop * (legitDynamicRps / Math.max(1, wafDemand));
                const blockRatio = wafs[0].node.config?.botBlockRatio ?? 0.94;
                blockedBots = botRps * blockRatio;
                passingBots = Math.max(0, botRps - blockedBots);
                for (const r of wafs) {
                    recordNodeMetric(r, wafDemand / wafs.length, rhoWaf, wafDrop / wafs.length, latWaf);
                }
            } else if (botRatio >= 0.25 && dynamicTotalRps > 150) {
                addCrash({
                    reasonCode: 'BOT_FLOOD_UNMITIGATED',
                    severity: 'degraded',
                    tick: globalTick,
                    waveId,
                    nodeId: null,
                    message: 'High bot/prompt-flood traffic reaching origin without guardrail_waf',
                    metric: botRps,
                    threshold: 0,
                });
            }

            // 3. API Gateway + Rate Limiter
            const gateways = nodesOfType('api_gateway');
            let postEdgeDynamicRps = legitDynamicRps + passingBots + originStaticLeak;
            if (gateways.length > 0) {
                const gwCap = gateways.reduce((acc, r) => acc + getTierSpec('api_gateway', r.tier).capacityRps * r.replicas, 0)
                    * disruptionFactorFor(gateways, 'api_gateway');
                const configuredLimit = gateways.reduce((acc, r) => acc + (r.node.config?.rateLimitRps ?? 0), 0);
                const effectiveCap = configuredLimit > 0 ? Math.min(gwCap, configuredLimit) : gwCap;
                const gwDemand = postEdgeDynamicRps;
                const rhoGw = gwCap > 0 ? Math.min(gwDemand, effectiveCap) / gwCap : 1;
                const latGw = convexQueueLatencyMs(getTierSpec('api_gateway', gateways[0].tier).baseLatencyMs, rhoGw);
                tickLatencySum += latGw;
                tickMaxUtil = Math.max(tickMaxUtil, rhoGw);
                const shed = Math.max(0, gwDemand - effectiveCap);
                if (shed > 0) {
                    // Shed hits bots proportionally first if rate limiter is active, or legit if overloaded
                    const legitShare = legitDynamicRps / Math.max(1, gwDemand);
                    tickDropped += shed * legitShare;
                    postEdgeDynamicRps = effectiveCap;
                }
                for (const r of gateways) {
                    recordNodeMetric(r, gwDemand / gateways.length, rhoGw, shed / gateways.length, latGw);
                }
            }

            // 4. Load Balancer
            const lbs = nodesOfType('load_balancer');
            if (lbs.length > 0) {
                const azFactor = azFactorFor(lbs, false);
                const lbCap = lbs.reduce((acc, r) => acc + getTierSpec('load_balancer', r.tier).capacityRps * r.replicas, 0)
                    * azFactor * disruptionFactorFor(lbs, 'load_balancer');
                const rhoLb = lbCap > 0 ? postEdgeDynamicRps / lbCap : 10;
                const latLb = convexQueueLatencyMs(getTierSpec('load_balancer', lbs[0].tier).baseLatencyMs, rhoLb);
                tickLatencySum += latLb;
                tickMaxUtil = Math.max(tickMaxUtil, rhoLb);
                const lbDrop = Math.max(0, postEdgeDynamicRps - lbCap);
                tickDropped += lbDrop;
                postEdgeDynamicRps = Math.max(0, postEdgeDynamicRps - lbDrop);
                for (const r of lbs) {
                    recordNodeMetric(r, postEdgeDynamicRps / lbs.length, rhoLb, lbDrop / lbs.length, latLb);
                }
            }

            // 5. App Server + Retry Storm Modeling
            const apps = nodesOfType('app_server');
            let appPassingRps = postEdgeDynamicRps;
            const hasImmediateRetry = apps.some((a) => a.node.config?.retryPolicy === 'immediate');
            const hasCircuitBreaker = apps.some((a) => a.node.config?.circuitBreaker === true);
            const hasBackoff = apps.some((a) => a.node.config?.retryPolicy === 'exponential_backoff');

            if (apps.length > 0) {
                const azFactor = azFactorFor(apps, false);
                const appCap = apps.reduce((acc, r) => acc + getTierSpec('app_server', r.tier).capacityRps * r.replicas, 0)
                    * azFactor * disruptionFactorFor(apps, 'app_server');
                const amplifiedDemand = postEdgeDynamicRps * retryCarryFactor;
                const rhoApp = appCap > 0 ? amplifiedDemand / appCap : 10;
                const latApp = convexQueueLatencyMs(getTierSpec('app_server', apps[0].tier).baseLatencyMs, rhoApp);
                tickLatencySum += latApp;
                tickMaxUtil = Math.max(tickMaxUtil, rhoApp);
                const appDrop = Math.max(0, amplifiedDemand - appCap);
                if (appDrop > 0) {
                    tickDropped += Math.min(postEdgeDynamicRps, appDrop);
                    appPassingRps = Math.max(0, postEdgeDynamicRps - Math.min(postEdgeDynamicRps, appDrop));
                }
                for (const r of apps) {
                    recordNodeMetric(r, amplifiedDemand / apps.length, rhoApp, appDrop / apps.length, latApp);
                }
            }

            // If static assets leaked onto app_server without object_storage, penalize bandwidth & primary_db
            const unoffloadedStatic = (cdns.length === 0 && staticRatio >= 0.4 && objectStores.length === 0)
                ? staticRps
                : 0;
            if (unoffloadedStatic > 0 && staticRatio >= 0.4) {
                tickLatencySum += 45 * (unoffloadedStatic / Math.max(1, incomingRps));
                if (cdns.length === 0) {
                    addCrash({
                        reasonCode: 'ORIGIN_BANDWIDTH_EXHAUSTED',
                        severity: 'degraded',
                        tick: globalTick,
                        waveId,
                        nodeId: apps[0]?.node.id ?? null,
                        message: 'Heavy static media traffic hitting origin without dns_cdn and object_storage',
                        metric: unoffloadedStatic,
                        threshold: 0,
                    });
                }
            }

            // 6. Cache (Redis) + Stampede Physics
            const caches = nodesOfType('redis_cache');
            const dynamicReadRps = appPassingRps * readRatio * (1 - aiRatio * 0.5);
            const dynamicWriteRps = appPassingRps * writeRatio;
            let dbReadRps = dynamicReadRps;
            let tickCacheHitRate = 0;

            if (caches.length > 0 && isReachableFromType('client_ingress', 'redis_cache')) {
                const azFactor = azFactorFor(caches, false);
                const cacheCap = caches.reduce((acc, r) => acc + getTierSpec('redis_cache', r.tier).capacityRps * r.replicas, 0)
                    * azFactor * disruptionFactorFor(caches, 'redis_cache');
                const cacheCfg = caches[0].node.config ?? {};
                const ttl = cacheCfg.ttlSeconds ?? 60;
                const baseHit = ttl <= 0 ? 0 : (cacheCfg.cacheHitRatio ?? getTierSpec('redis_cache', caches[0].tier).cacheHitBase ?? 0.88);
                let effectiveHit = baseHit;
                let stampedeMult = 1.0;

                const ttlExpiryStampede = ttl > 0 && ttl <= 30 && localTick > 0 && localTick % 5 === 0 && dynamicReadRps > 1200;
                if (cacheFlushActive || ttlExpiryStampede) {
                    if (cacheCfg.singleflightLock === true) {
                        effectiveHit = Math.max(0.72, baseHit * 0.88);
                        stampedeMult = 1.08;
                    } else {
                        effectiveHit = baseHit * 0.15;
                        stampedeMult = 3.5;
                    }
                }

                const rhoCache = cacheCap > 0 ? dynamicReadRps / cacheCap : 10;
                const latCache = convexQueueLatencyMs(getTierSpec('redis_cache', caches[0].tier).baseLatencyMs, rhoCache);
                tickLatencySum += latCache;
                tickMaxUtil = Math.max(tickMaxUtil, rhoCache);
                const cacheDrop = Math.max(0, dynamicReadRps - cacheCap);
                tickDropped += cacheDrop;

                tickCacheHitRate = effectiveHit;
                dbReadRps = Math.max(0, dynamicReadRps - cacheDrop) * (1 - effectiveHit) * stampedeMult;
                if (stampedeMult > 1.5) {
                    addCrash({
                        reasonCode: 'CACHE_STAMPEDE_OVERLOAD',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: caches[0].node.id,
                        message: 'Cache flush/TTL expiry triggered thundering herd without singleflightLock: true',
                        metric: dbReadRps,
                        threshold: dynamicReadRps * (1 - baseHit),
                    });
                }
                for (const r of caches) {
                    recordNodeMetric(r, dynamicReadRps / caches.length, rhoCache, cacheDrop / caches.length, latCache);
                }
            }

            // 7. Async Queue + Worker Pool Buffering
            const queues = nodesOfType('message_queue');
            const workers = nodesOfType('worker_pool');
            let dbWriteRps = dynamicWriteRps;
            const hasAsyncWritePath = queues.length > 0 && (
                hasEdgeBetweenTypes('app_server', 'message_queue')
                || isReachableFromType('app_server', 'message_queue')
            );

            if (hasAsyncWritePath && dynamicWriteRps > 0) {
                const azFactorQ = azFactorFor(queues, false);
                const qCap = queues.reduce((acc, r) => acc + getTierSpec('message_queue', r.tier).capacityRps * r.replicas, 0)
                    * azFactorQ * disruptionFactorFor(queues, 'message_queue');
                const maxDepth = queues.reduce((acc, r) => acc + (r.node.config?.queueMaxDepth ?? getTierSpec('message_queue', r.tier).memoryGb * 5000), 0);

                const rhoQ = qCap > 0 ? dynamicWriteRps / qCap : 10;
                const latQ = convexQueueLatencyMs(getTierSpec('message_queue', queues[0].tier).baseLatencyMs, rhoQ);
                tickLatencySum += latQ * writeRatio;
                tickMaxUtil = Math.max(tickMaxUtil, rhoQ);

                queueDepth += dynamicWriteRps;
                if (queueDepth > maxDepth) {
                    const overflow = queueDepth - maxDepth;
                    queueDepth = maxDepth;
                    tickDropped += overflow;
                    addCrash({
                        reasonCode: 'QUEUE_BACKLOG_OVERFLOW',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: queues[0].node.id,
                        message: 'Message queue backlog exceeded maxDepth due to missing or under-provisioned worker_pool',
                        metric: queueDepth + overflow,
                        threshold: maxDepth,
                    });
                }

                if (workers.length > 0 && isReachableFromType('message_queue', 'worker_pool')) {
                    const azFactorW = azFactorFor(workers, false);
                    const workerCap = workers.reduce((acc, r) => acc + getTierSpec('worker_pool', r.tier).capacityRps * r.replicas, 0)
                        * azFactorW * disruptionFactorFor(workers, 'worker_pool');
                    const drained = Math.min(queueDepth, workerCap);
                    queueDepth -= drained;
                    dbWriteRps = drained;
                    const rhoW = workerCap > 0 ? drained / workerCap : 1;
                    for (const r of workers) {
                        recordNodeMetric(r, drained / workers.length, rhoW, 0, getTierSpec('worker_pool', r.tier).baseLatencyMs);
                    }
                } else {
                    dbWriteRps = 0;
                    if (localTick === duration - 1 && queueDepth > 0) {
                        addCrash({
                            reasonCode: 'QUEUE_BACKLOG_OVERFLOW',
                            severity: 'fatal',
                            tick: globalTick,
                            waveId,
                            nodeId: queues[0].node.id,
                            message: 'message_queue has no downstream worker_pool draining queued writes',
                            metric: queueDepth,
                            threshold: 0,
                        });
                    }
                }
                if (visibility === 'public') publicQueuePeak = Math.max(publicQueuePeak, queueDepth);
                for (const r of queues) {
                    recordNodeMetric(r, dynamicWriteRps / queues.length, rhoQ, 0, latQ);
                }
            }

            // 8. Connection Pool Demand & PgBouncer
            const primaryDbs = nodesOfType('primary_db');
            const shardedDbs = nodesOfType('sharded_db');
            const readReplicas = nodesOfType('read_replica');
            const searchIndexes = nodesOfType('search_index');
            const pgbouncers = nodesOfType('pgbouncer_pooler');

            const outboundConns =
                apps.reduce((acc, a) => acc + a.replicas * (a.node.config?.dbPoolSize ?? 20), 0)
                + workers.reduce((acc, w) => acc + w.replicas * (w.node.config?.dbPoolSize ?? 10), 0);

            let dbIncomingConns = outboundConns;
            if (pgbouncers.length > 0 && (primaryDbs.length > 0 || shardedDbs.length > 0)) {
                const pgbMaxBackend = pgbouncers.reduce((acc, p) => acc + getTierSpec('pgbouncer_pooler', p.tier).maxConnections * p.replicas, 0);
                const pgbCap = pgbouncers.reduce((acc, p) => acc + getTierSpec('pgbouncer_pooler', p.tier).capacityRps * p.replicas, 0);
                dbIncomingConns = Math.min(outboundConns, pgbMaxBackend);
                const pgbDemand = dbReadRps + dbWriteRps;
                const rhoPgb = pgbCap > 0 ? pgbDemand / pgbCap : 1;
                const latPgb = convexQueueLatencyMs(getTierSpec('pgbouncer_pooler', pgbouncers[0].tier).baseLatencyMs, rhoPgb);
                tickLatencySum += latPgb;
                for (const r of pgbouncers) {
                    recordNodeMetric(r, pgbDemand / pgbouncers.length, rhoPgb, 0, latPgb);
                }
            }

            // Read Replica & Search Index offload
            let primaryReadRps = dbReadRps;
            if (readReplicas.length > 0 && dbReadRps > 0) {
                const rrCfg = readReplicas[0].node.config ?? {};
                const rrOffload = clamp(rrCfg.readReplicaRatio ?? 0.85, 0, 0.92);
                const replicaLagMs = clamp(rrCfg.replicaLagMs ?? 0, 0, 10000);
                // Replication lag makes replicas stale: up to 80% of offloaded reads fall back to
                // the primary for fresh data (write-heavy traffic feels the full lag window).
                const lagFallbackShare = replicaLagMs > 0
                    ? clamp(replicaLagMs / 1000, 0, 0.8) * (dynamicWriteRps > 0 ? 1 : 0.25)
                    : 0;
                const rrDemand = dbReadRps * rrOffload * (1 - lagFallbackShare);
                if (lagFallbackShare >= 0.2) {
                    addCrash({
                        reasonCode: 'REPLICA_LAG_STALE_READS',
                        severity: 'degraded',
                        tick: globalTick,
                        waveId,
                        nodeId: readReplicas[0].node.id,
                        message: `replicaLagMs=${replicaLagMs} routes ${Math.round(lagFallbackShare * 100)}% of replica reads back to primary`,
                        metric: replicaLagMs,
                        threshold: 200,
                    });
                }
                const rrDisruption = disruptionFactorFor(readReplicas, 'read_replica');
                const rrCap = readReplicas.reduce((acc, r) => acc + getTierSpec('read_replica', r.tier).capacityRps * r.replicas, 0) * rrDisruption;
                const rrIops = readReplicas.reduce((acc, r) => acc + getTierSpec('read_replica', r.tier).iopsRead * r.replicas, 0) * rrDisruption;
                const effCap = Math.min(rrCap, rrIops);
                const rhoRr = effCap > 0 ? rrDemand / effCap : 10;
                const latRr = convexQueueLatencyMs(getTierSpec('read_replica', readReplicas[0].tier).baseLatencyMs, rhoRr);
                tickLatencySum += latRr * readRatio;
                tickMaxUtil = Math.max(tickMaxUtil, rhoRr);
                const rrDrop = Math.max(0, rrDemand - effCap);
                tickDropped += rrDrop;
                primaryReadRps = dbReadRps - rrDemand;
                for (const r of readReplicas) {
                    recordNodeMetric(r, rrDemand / readReplicas.length, rhoRr, rrDrop / readReplicas.length, latRr);
                }
            }

            if (searchIndexes.length > 0 && primaryReadRps > 0) {
                const searchDemand = primaryReadRps * 0.45;
                const searchCap = searchIndexes.reduce((acc, r) => acc + getTierSpec('search_index', r.tier).capacityRps * r.replicas, 0)
                    * disruptionFactorFor(searchIndexes, 'search_index');
                const rhoSearch = searchCap > 0 ? searchDemand / searchCap : 10;
                const latSearch = convexQueueLatencyMs(getTierSpec('search_index', searchIndexes[0].tier).baseLatencyMs, rhoSearch);
                tickLatencySum += latSearch * 0.35;
                tickMaxUtil = Math.max(tickMaxUtil, rhoSearch);
                const searchDrop = Math.max(0, searchDemand - searchCap);
                tickDropped += searchDrop;
                primaryReadRps -= searchDemand;
                for (const r of searchIndexes) {
                    recordNodeMetric(r, searchDemand / searchIndexes.length, rhoSearch, searchDrop / searchIndexes.length, latSearch);
                }
            }

            // Evaluate Primary DB and/or Sharded DB
            let downstreamErrorRps = 0;
            const slowdownPenalty = slowdownActive ? 1.65 : 1.0;

            if (shardedDbs.length > 0) {
                const azFactor = azFactorFor(shardedDbs, true);
                const shards = Math.max(2, shardedDbs[0].node.config?.shardCount ?? 4);
                const sdbTier = getTierSpec('sharded_db', shardedDbs[0].tier);
                const replicas = shardedDbs.reduce((acc, r) => acc + r.replicas, 0);
                const sdbDisruption = disruptionFactorFor(shardedDbs, 'sharded_db');
                const maxConns = sdbTier.maxConnections * shards * replicas * sdbDisruption;
                if (dbIncomingConns > maxConns) {
                    addCrash({
                        reasonCode: 'CONN_POOL_EXHAUSTED',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: shardedDbs[0].node.id,
                        message: `Database connection demand (${dbIncomingConns}) exceeded sharded_db maxConnections (${maxConns})`,
                        metric: dbIncomingConns,
                        threshold: maxConns,
                    });
                    const dropFrac = clamp((dbIncomingConns - maxConns) / dbIncomingConns, 0.35, 0.95);
                    downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac;
                }
                const quality = shardedDbs[0].node.config?.shardKeyQuality ?? 'balanced';
                const totalSdbDemand = (primaryReadRps + dbWriteRps) * retryCarryFactor;
                const totalSdbCap = sdbTier.capacityRps * shards * replicas * azFactor * sdbDisruption;
                const singleShardCap = sdbTier.capacityRps * replicas * azFactor * sdbDisruption;
                let rhoSdb = totalSdbCap > 0 ? totalSdbDemand / totalSdbCap : 10;

                if (quality === 'poor_hot_key') {
                    const hotShare = Math.max(0.75, hotKeySkew);
                    const hotShardDemand = totalSdbDemand * hotShare;
                    const hotRho = singleShardCap > 0 ? hotShardDemand / singleShardCap : 10;
                    rhoSdb = Math.max(rhoSdb, hotRho);
                    if (hotShardDemand > singleShardCap) {
                        addCrash({
                            reasonCode: 'HOT_SHARD_SKEW',
                            severity: 'fatal',
                            tick: globalTick,
                            waveId,
                            nodeId: shardedDbs[0].node.id,
                            message: 'Hot shard saturated due to shardKeyQuality === "poor_hot_key"',
                            metric: hotShardDemand,
                            threshold: singleShardCap,
                        });
                        downstreamErrorRps += Math.max(0, hotShardDemand - singleShardCap);
                    }
                } else {
                    const dropSdb = Math.max(0, totalSdbDemand - totalSdbCap);
                    downstreamErrorRps += dropSdb;
                }

                const latSdb = convexQueueLatencyMs(sdbTier.baseLatencyMs * slowdownPenalty, rhoSdb)
                    + (azFaultActive && azFactor > 0 ? 15 : 0);
                tickLatencySum += latSdb;
                tickMaxUtil = Math.max(tickMaxUtil, rhoSdb);
                for (const r of shardedDbs) {
                    recordNodeMetric(r, totalSdbDemand / shardedDbs.length, rhoSdb, downstreamErrorRps / shardedDbs.length, latSdb);
                }
            }

            if (primaryDbs.length > 0) {
                const azFactor = azFactorFor(primaryDbs, true);
                const pdb = primaryDbs[0];
                const pdbTier = getTierSpec('primary_db', pdb.tier);
                const totalReplicas = primaryDbs.reduce((acc, r) => acc + r.replicas, 0);
                const pdbDisruption = disruptionFactorFor(primaryDbs, 'primary_db');
                const maxConns = pdbTier.maxConnections * totalReplicas * pdbDisruption;

                if (dbIncomingConns > maxConns) {
                    addCrash({
                        reasonCode: 'CONN_POOL_EXHAUSTED',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: pdb.node.id,
                        message: `Outbound DB connections (${dbIncomingConns}) exhausted primary_db.maxConnections (${maxConns}); add pgbouncer_pooler or tune dbPoolSize`,
                        metric: dbIncomingConns,
                        threshold: maxConns,
                    });
                    const dropFrac = clamp((dbIncomingConns - maxConns) / dbIncomingConns, 0.4, 0.95);
                    downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac;
                }

                // If sharded_db is also present, sharded_db absorbs 75% of writes/reads
                const primaryShare = shardedDbs.length > 0 ? 0.2 : 1.0;
                const effWriteDemand = dbWriteRps * primaryShare * retryCarryFactor;
                const effReadDemand = primaryReadRps * primaryShare * retryCarryFactor;
                const writeCap = pdbTier.iopsWrite * totalReplicas * azFactor * pdbDisruption;
                const readCap = pdbTier.iopsRead * totalReplicas * azFactor * pdbDisruption;
                const totalCap = pdbTier.capacityRps * totalReplicas * azFactor * pdbDisruption;

                const rhoWrite = writeCap > 0 ? effWriteDemand / writeCap : 10;
                const rhoRead = readCap > 0 ? effReadDemand / readCap : 10;
                const rhoTotal = totalCap > 0 ? (effWriteDemand + effReadDemand) / totalCap : 10;
                const rhoDb = Math.max(rhoWrite, rhoRead, rhoTotal);

                if (effWriteDemand > writeCap) {
                    addCrash({
                        reasonCode: 'DB_WRITE_IOPS_SATURATED',
                        severity: 'fatal',
                        tick: globalTick,
                        waveId,
                        nodeId: pdb.node.id,
                        message: `Write demand (${round3(effWriteDemand)} IOPS) saturated primary_db write IOPS (${round3(writeCap)})`,
                        metric: effWriteDemand,
                        threshold: writeCap,
                    });
                    downstreamErrorRps += Math.max(0, effWriteDemand - writeCap);
                } else if (effReadDemand > readCap || (effWriteDemand + effReadDemand) > totalCap) {
                    const overload = Math.max(effReadDemand - readCap, effWriteDemand + effReadDemand - totalCap);
                    downstreamErrorRps += Math.max(0, overload);
                }

                const latDb = convexQueueLatencyMs(pdbTier.baseLatencyMs * slowdownPenalty, rhoDb)
                    + (azFaultActive && azFactor > 0 ? 18 : 0);
                tickLatencySum += latDb;
                tickMaxUtil = Math.max(tickMaxUtil, rhoDb);
                for (const r of primaryDbs) {
                    recordNodeMetric(r, (effWriteDemand + effReadDemand) / primaryDbs.length, rhoDb, downstreamErrorRps / primaryDbs.length, latDb);
                }
            }

            // 9. World 4 AI / RAG (Vector DB & LLM Router)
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
                    const requiredAvgTokens = typeof wave.avgTokensPerReq === 'number' && wave.avgTokensPerReq > 0
                        ? wave.avgTokensPerReq
                        : DEFAULT_AVG_TOKENS_PER_REQ;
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
                    const tokenDemandFactor = tiered ? TIERED_ROUTING_TOKEN_DEMAND_FACTOR : 1.0;
                    const effectiveTokensPerReq = requiredAvgTokens * tokenDemandFactor;
                    const tokenRequestCap = Number.isFinite(llmTokenCap) && effectiveTokensPerReq > 0
                        ? llmTokenCap / effectiveTokensPerReq
                        : Number.POSITIVE_INFINITY;
                    const tokenBound = Number.isFinite(tokenRequestCap) && tokenRequestCap < llmRpsCap;
                    const effectiveLlmCap = Math.min(llmRpsCap, tokenRequestCap);
                    const llmDemand = ragRps * retryCarryFactor;
                    const tokenDemand = llmDemand * effectiveTokensPerReq;
                    const tokenSaturated = tokenBound && llmDemand > tokenRequestCap;
                    // Keep request-utilization physics stable for workloads that never hit the token
                    // ceiling; once token throughput binds, the node reports the tighter saturation.
                    const rhoLlm = llmRpsCap > 0
                        ? (tokenSaturated ? llmDemand / Math.max(1e-9, effectiveLlmCap) : llmDemand / llmRpsCap)
                        : 10;
                    const baseLlmLat = getTierSpec('llm_router', llmRouters[0].tier).baseLatencyMs * (tiered ? 0.68 : 1.0);
                    const latLlm = convexQueueLatencyMs(baseLlmLat * slowdownPenalty, rhoLlm);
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

                    const usdPer1M = tiered ? TIERED_USD_PER_1M_TOKENS : FRONTIER_USD_PER_1M_TOKENS;
                    const tickInferenceCost = (ragRps * MONTHLY_AI_PEAK_SECONDS * requiredAvgTokens / 1_000_000) * usdPer1M;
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

            // 10. Downstream drop accounting & Retry Storm Cascade update for next tick
            const totalTickDownstreamDrop = Math.min(appPassingRps, downstreamErrorRps);
            tickDropped += totalTickDownstreamDrop;
            const downstreamErrRatio = appPassingRps > 0 ? totalTickDownstreamDrop / appPassingRps : 0;

            if (hasCircuitBreaker && downstreamErrRatio > 0.35) {
                tickCircuitOpen = true;
                circuitOpenTicks++;
                retryCarryFactor = 1.0;
            } else if (hasImmediateRetry && (downstreamErrRatio > 0.02 || tickMaxUtil > 0.96)) {
                retryCarryFactor = 2.4;
                addCrash({
                    reasonCode: 'RETRY_STORM_CASCADE',
                    severity: 'fatal',
                    tick: globalTick,
                    waveId,
                    nodeId: apps[0]?.node.id ?? null,
                    message: 'retryPolicy === "immediate" amplified downstream drops by 2.4x causing a retry storm cascade',
                    metric: retryCarryFactor,
                    threshold: 1.2,
                });
            } else if (hasBackoff && downstreamErrRatio > 0.02) {
                retryCarryFactor = 1.08;
            } else {
                retryCarryFactor = 1.0;
            }

            const expectedServiceRps = Math.max(1, staticRps + legitDynamicRps);
            const effectiveDrop = Math.min(expectedServiceRps, tickDropped);
            const deliveredRps = Math.max(0, expectedServiceRps - effectiveDrop);
            const tickErrorRate = clamp(effectiveDrop / expectedServiceRps, 0, 1);
            const tickP50 = round3(tickLatencySum * 0.85);
            const tickP95 = round3(tickLatencySum * 1.35);
            const tickP99 = round3(tickLatencySum * 1.85);

            waveMaxP95 = Math.max(waveMaxP95, tickP95);
            waveMaxP99 = Math.max(waveMaxP99, tickP99);
            waveTotalDemand += expectedServiceRps;
            waveTotalDelivered += deliveredRps;
            waveTotalDropped += effectiveDrop;

            overallMaxP95 = Math.max(overallMaxP95, tickP95);
            if (visibility === 'public') {
                publicMaxP50 = Math.max(publicMaxP50, tickP50);
                publicMaxP95 = Math.max(publicMaxP95, tickP95);
                publicMaxP99 = Math.max(publicMaxP99, tickP99);
                publicMaxErrorRate = Math.max(publicMaxErrorRate, tickErrorRate);
                publicMinAvailability = Math.min(publicMinAvailability, 1 - tickErrorRate);
                publicThroughputRps = Math.max(publicThroughputRps, deliveredRps);
                publicDroppedRps += effectiveDrop;
                if (caches.length > 0 || cdns.length > 0) {
                    publicCacheHitRateSum += tickCacheHitRate;
                    publicCacheTicks++;
                }
            }

            if (visibility === 'public') {
                publicTicks.push({
                    tick: globalTick,
                    waveId,
                    visibility: 'public',
                    rps: round3(incomingRps),
                    deliveredRps: round3(deliveredRps),
                    droppedRps: round3(effectiveDrop),
                    p95LatencyMs: tickP95,
                    p99LatencyMs: tickP99,
                    errorRate: round3(tickErrorRate),
                    queueDepth: round3(queueDepth),
                    cacheHitRate: round3(tickCacheHitRate),
                    cpuUtilization: round3(clamp(tickMaxUtil, 0, 10)),
                    circuitOpen: tickCircuitOpen,
                    overloadedNodeIds: [...tickOverloadedIds].sort().slice(0, 40),
                });
            }

            globalTick++;
        }

        const waveErrorRate = waveTotalDemand > 0 ? clamp(waveTotalDropped / waveTotalDemand, 0, 1) : 0;
        const waveAvailability = round3(1 - waveErrorRate);
        const waveThroughput = round3(waveTotalDelivered / duration);
        const waveNewCrashes = crashes.slice(waveCrashesBefore);
        const waveFatal = waveNewCrashes.find((c) => c.severity === 'fatal');
        const waveMonthlyCost = round3(infrastructureCostUsd + waveMaxInferenceCost);

        let waveReasonCode = 'SLO_MET';
        let wavePassed = true;
        if (waveFatal) {
            wavePassed = false;
            waveReasonCode = waveFatal.reasonCode;
        } else if (waveMaxP95 > sla.maxP95Ms || waveMaxP99 > maxP99Ms) {
            wavePassed = false;
            waveReasonCode = waveNewCrashes[0]?.reasonCode ?? 'SLA_LATENCY_EXCEEDED';
        } else if (waveErrorRate > sla.maxErrorRate || waveAvailability < minAvailability) {
            wavePassed = false;
            waveReasonCode = waveNewCrashes[0]?.reasonCode ?? 'SLA_ERROR_RATE_EXCEEDED';
        } else if (sla.minThroughputRps !== undefined && waveThroughput < sla.minThroughputRps) {
            wavePassed = false;
            waveReasonCode = 'SLA_THROUGHPUT_BELOW_TARGET';
        }

        if (wavePassed) passedWaveCount++;

        if (visibility === 'public') {
            wavePreviews.push({
                waveId,
                ...(wave.title ? { title: wave.title } : {}),
                visibility: 'public',
                passed: wavePassed,
                reasonCode: waveReasonCode,
                p95LatencyMs: round3(waveMaxP95),
                p99LatencyMs: round3(waveMaxP99),
                errorRate: round3(waveErrorRate),
                availability: waveAvailability,
                throughputRps: waveThroughput,
                monthlyCostUsd: waveMonthlyCost,
            });
        }
        // Keep circuitOpenTicks referenced to ensure no unused variable lint warnings
        if (circuitOpenTicks < 0) break;
    }

    const inferenceCostUsd = round3(peakInferenceCostUsd);
    const monthlyCostUsd = round3(infrastructureCostUsd + inferenceCostUsd);
    const budgetOk = monthlyCostUsd <= hardBudgetUsd;
    const fatalCrash = crashes.find((c) => c.severity === 'fatal');
    const allWavesPassed = passedWaveCount === activeWaves.length && !fatalCrash;
    const sloMet = allWavesPassed && budgetOk;

    let finalReasonCode = 'SLO_AND_BUDGET_MET';
    if (fatalCrash) {
        finalReasonCode = fatalCrash.reasonCode;
    } else if (!budgetOk) {
        finalReasonCode = inferenceCostUsd > infrastructureCostUsd * 0.45 ? 'TOKEN_BUDGET_BLOWOUT' : 'BUDGET_EXCEEDED';
        addCrash({
            reasonCode: finalReasonCode,
            severity: 'fatal',
            tick: Math.max(0, globalTick - 1),
            waveId: activeWaves[activeWaves.length - 1]?.waveId ?? 'wave-1',
            nodeId: inferenceCostUsd > infrastructureCostUsd * 0.45
                ? (nodesOfType('llm_router')[0]?.node.id ?? null)
                : null,
            message: `Monthly cost $${monthlyCostUsd} exceeded hard budget $${hardBudgetUsd}`,
            metric: monthlyCostUsd,
            threshold: hardBudgetUsd,
        });
    } else if (!allWavesPassed) {
        finalReasonCode = crashes[0]?.reasonCode ?? (overallMaxP95 > sla.maxP95Ms ? 'SLA_LATENCY_EXCEEDED' : 'SLA_ERROR_RATE_EXCEEDED');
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
    for (const [id, r] of runtimeMap.entries()) {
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

    const avgCacheHitRate = publicCacheTicks > 0 ? round3(publicCacheHitRateSum / publicCacheTicks) : 0;
    const boundedTimeline = downsampleTimeline(publicTicks, 120);

    // Per-node load is what makes a numeric failure explanation possible on the client:
    // without peakRps against capacityRps the UI could only ever say "something crashed".
    // Sorted by node id and capped, so the same topology always yields the same preview.
    // Public waves only: hidden waves grade the verdict without leaking their peaks here.
    const nodeLoad = [...runtimeMap.entries()]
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
            p50LatencyMs: round3(publicMaxP50),
            p95LatencyMs: round3(publicMaxP95),
            p99LatencyMs: round3(publicMaxP99),
            errorRate: round3(publicMaxErrorRate),
            availability: round3(publicMinAvailability),
            throughputRps: round3(publicThroughputRps),
            droppedRps: round3(publicDroppedRps),
            cacheHitRate: avgCacheHitRate,
            queueDepthPeak: round3(publicQueuePeak),
        },
        waves: wavePreviews,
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

    // Ensure COMPONENT_CATALOG reference keeps dead-code tools happy
    void COMPONENT_CATALOG;

    return {
        verdict,
        reasonCode: finalReasonCode,
        stars,
        monthlyCostUsd,
        inferenceCostUsd,
        infrastructureCostUsd,
        sloMet,
        passed: passedWaveCount,
        total: activeWaves.length,
        timeMs: Math.max(1, Math.min(250, activeWaves.length * 4)),
        memoryKiB: 2048 + topology.nodes.length * 64,
        systemDesignPreview: sanitizedPreview,
        crashReport: {
            crashes,
            nodeStats,
            digest,
        },
    };
}

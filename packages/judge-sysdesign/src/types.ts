export type ComponentType =
    | 'client_ingress'
    | 'dns_cdn'
    | 'guardrail_waf'
    | 'api_gateway'
    | 'load_balancer'
    | 'app_server'
    | 'worker_pool'
    | 'pgbouncer_pooler'
    | 'redis_cache'
    | 'message_queue'
    | 'primary_db'
    | 'read_replica'
    | 'sharded_db'
    | 'search_index'
    | 'object_storage'
    | 'vector_db'
    | 'llm_router';

export type TierId = 't1_starter' | 't2_standard' | 't3_scale' | 't4_enterprise';

export type ComponentCategory = 'edge' | 'compute' | 'cache_queue' | 'database' | 'ai';

export type RetryPolicy = 'none' | 'exponential_backoff' | 'immediate';

export type ShardKeyQuality = 'balanced' | 'poor_hot_key';

export type EdgeKind = 'sync' | 'async' | 'read' | 'write' | 'static' | 'fallback';

export type Purpose = 'run' | 'submit' | 'validate';

export interface ComponentTierSpec {
    tier: TierId;
    label: string;
    monthlyCostUsd: number;
    capacityRps: number;
    baseLatencyMs: number;
    maxConnections: number;
    iopsRead: number;
    iopsWrite: number;
    memoryGb: number;
    cacheHitBase?: number;
    tokenCapacityPerSec?: number;
}

export interface NodeConfig {
    rateLimitRps?: number;
    botBlockRatio?: number;
    staticOffloadRatio?: number;
    ttlSeconds?: number;
    singleflightLock?: boolean;
    dbPoolSize?: number;
    retryPolicy?: RetryPolicy;
    circuitBreaker?: boolean;
    standbyMultiAz?: boolean;
    shardCount?: number;
    shardKeyQuality?: ShardKeyQuality;
    semanticCache?: boolean;
    tieredRouting?: boolean;
    maxTokensPerReq?: number;
    queueMaxDepth?: number;
    batchSize?: number;
    readReplicaRatio?: number;
    /** Async replication lag in milliseconds. Stale reads fall back to the primary. */
    replicaLagMs?: number;
    cacheHitRatio?: number;
}

export interface ComponentDefinition {
    type: ComponentType;
    category: ComponentCategory;
    title: string;
    description: string;
    isIngress?: boolean;
    isServiceCompute?: boolean;
    supportsMultiAz?: boolean;
    tiers: Record<TierId, ComponentTierSpec>;
    defaultConfig: NodeConfig;
}

export interface TopologyNode {
    id: string;
    type: ComponentType;
    tier?: TierId;
    replicas?: number;
    config?: NodeConfig;
}

export interface TopologyEdge {
    from: string;
    to: string;
    kind?: EdgeKind;
    weight?: number;
}

export interface Topology {
    nodes: TopologyNode[];
    edges: TopologyEdge[];
}

export type FaultKind =
    | 'az_outage'
    | 'primary_failover'
    | 'cache_flush'
    | 'bot_flood'
    | 'hot_tenant_spike'
    | 'token_flood'
    | 'downstream_slowdown'
    | 'node_unhealthy'
    | 'deploy_rollout';

export const FAULT_KINDS: readonly FaultKind[] = Object.freeze([
    'az_outage',
    'primary_failover',
    'cache_flush',
    'bot_flood',
    'hot_tenant_spike',
    'token_flood',
    'downstream_slowdown',
    'node_unhealthy',
    'deploy_rollout',
]);

export interface FaultInjection {
    kind: FaultKind;
    waveId?: string;
    startTick?: number;
    endTick?: number;
    targetType?: ComponentType;
    severity?: number;
    hidden?: boolean;
}

export interface TrafficWave {
    id?: string;
    waveId?: string;
    title?: string;
    visibility?: 'public' | 'hidden';
    durationTicks?: number;
    rps: number;
    readRatio?: number;
    writeRatio?: number;
    staticRatio?: number;
    botRatio?: number;
    aiRatio?: number;
    hotKeySkew?: number;
    avgTokensPerReq?: number;
    cacheBustTick?: number;
    fault?: FaultInjection;
    faultSchedule?: FaultInjection | FaultInjection[];
}

export interface SlaTargets {
    maxP95Ms: number;
    maxP99Ms?: number;
    maxErrorRate: number;
    minAvailability?: number;
    hardBudgetUsd?: number;
    silverBudgetUsd?: number;
    goldBudgetUsd?: number;
    maxMonthlyCostUsd?: number;
    minThroughputRps?: number;
}

export interface SystemDesignSpec {
    version: number;
    world: string;
    worldTitle: string;
    scenarioBrief: string;
    sla: SlaTargets;
    allowedComponents: Array<ComponentType | { type?: ComponentType; id?: string; kind?: ComponentType }>;
    publicWaves: TrafficWave[];
    hiddenWaves: TrafficWave[];
    starterTopology: Topology;
    faultSchedules?: FaultInjection[];
    hiddenFaultSchedules?: FaultInjection[];
}

export interface SimulationOptions {
    purpose?: Purpose;
}

export interface CrashDiagnostic {
    reasonCode: string;
    severity: 'fatal' | 'degraded';
    tick: number;
    waveId: string;
    nodeId: string | null;
    message: string;
    metric?: number;
    threshold?: number;
}

export interface NodeAggregateStats {
    nodeId: string;
    type: ComponentType;
    tier: TierId;
    replicas: number;
    monthlyCostUsd: number;
    peakRps: number;
    peakUtilization: number;
    droppedRpsTotal: number;
    peakLatencyMs: number;
}

export interface SystemDesignWavePreview {
    waveId: string;
    title?: string;
    visibility: 'public' | 'hidden';
    passed: boolean;
    reasonCode?: string;
    p95LatencyMs?: number;
    p99LatencyMs?: number;
    errorRate?: number;
    availability?: number;
    throughputRps?: number;
    monthlyCostUsd?: number;
}

export interface SystemDesignTimelineTick {
    tick: number;
    waveId?: string;
    visibility?: 'public' | 'hidden';
    rps?: number;
    deliveredRps?: number;
    droppedRps?: number;
    p95LatencyMs?: number;
    p99LatencyMs?: number;
    errorRate?: number;
    queueDepth?: number;
    cacheHitRate?: number;
    cpuUtilization?: number;
    circuitOpen?: boolean;
    overloadedNodeIds?: readonly string[];
}

/**
 * Aggregate load for one topology node across the whole run. This is the numeric basis a
 * player needs to see why a node failed ("received 600 req/s, capacity 500 req/s") rather
 * than being told only that something crashed.
 */
export interface SystemDesignNodeLoad {
    nodeId: string;
    type: ComponentType;
    tier: TierId;
    peakRps: number;
    capacityRps: number;
    peakUtilization: number;
    droppedRpsTotal: number;
    overloaded: boolean;
}

export interface SystemDesignPreview {
    stars?: number;
    monthlyCostUsd?: number;
    sloMet?: boolean;
    bottleneckNodeId?: string | null;
    summary?: {
        p50LatencyMs?: number;
        p95LatencyMs?: number;
        p99LatencyMs?: number;
        errorRate?: number;
        availability?: number;
        throughputRps?: number;
        droppedRps?: number;
        cacheHitRate?: number;
        queueDepthPeak?: number;
    };
    waves?: readonly SystemDesignWavePreview[];
    timeline?: readonly SystemDesignTimelineTick[];
    nodeLoad?: readonly SystemDesignNodeLoad[];
}

export interface SimulationResult {
    verdict: 'AC' | 'WA' | 'CE';
    reasonCode: string;
    stars: 0 | 1 | 2 | 3;
    monthlyCostUsd: number;
    inferenceCostUsd: number;
    infrastructureCostUsd: number;
    sloMet: boolean;
    passed: number;
    total: number;
    timeMs: number;
    memoryKiB: number;
    systemDesignPreview: SystemDesignPreview;
    crashReport: {
        crashes: CrashDiagnostic[];
        nodeStats: Record<string, NodeAggregateStats>;
        digest: string;
    };
}

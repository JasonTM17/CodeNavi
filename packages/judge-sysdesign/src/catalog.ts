import type { ComponentDefinition, ComponentTierSpec, ComponentType, TierId } from './types.ts';

export const TIERS: readonly TierId[] = Object.freeze([
    't1_starter',
    't2_standard',
    't3_scale',
    't4_enterprise',
]);

function tierSet(
    specs: Record<TierId, Omit<ComponentTierSpec, 'tier' | 'label'>>,
): Record<TierId, ComponentTierSpec> {
    return {
        t1_starter: { tier: 't1_starter', label: 'Starter', ...specs.t1_starter },
        t2_standard: { tier: 't2_standard', label: 'Standard', ...specs.t2_standard },
        t3_scale: { tier: 't3_scale', label: 'Scale', ...specs.t3_scale },
        t4_enterprise: { tier: 't4_enterprise', label: 'Enterprise', ...specs.t4_enterprise },
    };
}

export const COMPONENT_CATALOG: Record<ComponentType, ComponentDefinition> = {
    client_ingress: {
        type: 'client_ingress',
        category: 'edge',
        title: 'Client Ingress',
        description: 'External client traffic source entering the system topology.',
        isIngress: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 0, capacityRps: 250000, baseLatencyMs: 2, maxConnections: 1000000, iopsRead: 0, iopsWrite: 0, memoryGb: 0 },
            t2_standard: { monthlyCostUsd: 0, capacityRps: 500000, baseLatencyMs: 2, maxConnections: 1000000, iopsRead: 0, iopsWrite: 0, memoryGb: 0 },
            t3_scale: { monthlyCostUsd: 0, capacityRps: 1000000, baseLatencyMs: 2, maxConnections: 2000000, iopsRead: 0, iopsWrite: 0, memoryGb: 0 },
            t4_enterprise: { monthlyCostUsd: 0, capacityRps: 2500000, baseLatencyMs: 1, maxConnections: 5000000, iopsRead: 0, iopsWrite: 0, memoryGb: 0 },
        }),
        defaultConfig: {},
    },
    dns_cdn: {
        type: 'dns_cdn',
        category: 'edge',
        title: 'DNS & Edge CDN',
        description: 'Anycast DNS and edge CDN caching static media and cacheable reads near users.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 20, capacityRps: 25000, baseLatencyMs: 5, maxConnections: 100000, iopsRead: 50000, iopsWrite: 0, memoryGb: 32, cacheHitBase: 0.90 },
            t2_standard: { monthlyCostUsd: 55, capacityRps: 80000, baseLatencyMs: 4, maxConnections: 300000, iopsRead: 160000, iopsWrite: 0, memoryGb: 128, cacheHitBase: 0.93 },
            t3_scale: { monthlyCostUsd: 140, capacityRps: 250000, baseLatencyMs: 3, maxConnections: 1000000, iopsRead: 500000, iopsWrite: 0, memoryGb: 512, cacheHitBase: 0.95 },
            t4_enterprise: { monthlyCostUsd: 320, capacityRps: 750000, baseLatencyMs: 2, maxConnections: 3000000, iopsRead: 1500000, iopsWrite: 0, memoryGb: 2048, cacheHitBase: 0.97 },
        }),
        defaultConfig: { staticOffloadRatio: 0.92, ttlSeconds: 300 },
    },
    guardrail_waf: {
        type: 'guardrail_waf',
        category: 'edge',
        title: 'Guardrail WAF',
        description: 'Edge firewall and AI prompt guardrail filtering L7 bot floods and abusive prompt payloads.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 25, capacityRps: 8000, baseLatencyMs: 3, maxConnections: 50000, iopsRead: 0, iopsWrite: 0, memoryGb: 8 },
            t2_standard: { monthlyCostUsd: 70, capacityRps: 25000, baseLatencyMs: 2.5, maxConnections: 150000, iopsRead: 0, iopsWrite: 0, memoryGb: 24 },
            t3_scale: { monthlyCostUsd: 160, capacityRps: 80000, baseLatencyMs: 2, maxConnections: 500000, iopsRead: 0, iopsWrite: 0, memoryGb: 64 },
            t4_enterprise: { monthlyCostUsd: 380, capacityRps: 250000, baseLatencyMs: 1.5, maxConnections: 1500000, iopsRead: 0, iopsWrite: 0, memoryGb: 128 },
        }),
        defaultConfig: { botBlockRatio: 0.94 },
    },
    api_gateway: {
        type: 'api_gateway',
        category: 'edge',
        title: 'API Gateway',
        description: 'Request router, auth verifier, and token-bucket rate limiter protecting core services.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 25, capacityRps: 3000, baseLatencyMs: 4, maxConnections: 20000, iopsRead: 0, iopsWrite: 0, memoryGb: 4 },
            t2_standard: { monthlyCostUsd: 65, capacityRps: 10000, baseLatencyMs: 3, maxConnections: 60000, iopsRead: 0, iopsWrite: 0, memoryGb: 16 },
            t3_scale: { monthlyCostUsd: 160, capacityRps: 35000, baseLatencyMs: 2.5, maxConnections: 200000, iopsRead: 0, iopsWrite: 0, memoryGb: 32 },
            t4_enterprise: { monthlyCostUsd: 380, capacityRps: 100000, baseLatencyMs: 2, maxConnections: 600000, iopsRead: 0, iopsWrite: 0, memoryGb: 64 },
        }),
        defaultConfig: { rateLimitRps: 0 },
    },
    load_balancer: {
        type: 'load_balancer',
        category: 'edge',
        title: 'L7 Load Balancer',
        description: 'Health-checking load balancer distributing requests across stateless compute replicas.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 18, capacityRps: 6000, baseLatencyMs: 2, maxConnections: 50000, iopsRead: 0, iopsWrite: 0, memoryGb: 4 },
            t2_standard: { monthlyCostUsd: 45, capacityRps: 20000, baseLatencyMs: 1.5, maxConnections: 150000, iopsRead: 0, iopsWrite: 0, memoryGb: 8 },
            t3_scale: { monthlyCostUsd: 110, capacityRps: 60000, baseLatencyMs: 1.2, maxConnections: 500000, iopsRead: 0, iopsWrite: 0, memoryGb: 16 },
            t4_enterprise: { monthlyCostUsd: 260, capacityRps: 180000, baseLatencyMs: 1, maxConnections: 1500000, iopsRead: 0, iopsWrite: 0, memoryGb: 32 },
        }),
        defaultConfig: { standbyMultiAz: false },
    },
    app_server: {
        type: 'app_server',
        category: 'compute',
        title: 'Application Server',
        description: 'Stateless API/application compute cluster handling business logic and downstream calls.',
        isServiceCompute: true,
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 30, capacityRps: 650, baseLatencyMs: 12, maxConnections: 2000, iopsRead: 0, iopsWrite: 0, memoryGb: 4 },
            t2_standard: { monthlyCostUsd: 75, capacityRps: 2200, baseLatencyMs: 9, maxConnections: 8000, iopsRead: 0, iopsWrite: 0, memoryGb: 16 },
            t3_scale: { monthlyCostUsd: 180, capacityRps: 6500, baseLatencyMs: 7, maxConnections: 24000, iopsRead: 0, iopsWrite: 0, memoryGb: 32 },
            t4_enterprise: { monthlyCostUsd: 420, capacityRps: 18000, baseLatencyMs: 5, maxConnections: 64000, iopsRead: 0, iopsWrite: 0, memoryGb: 64 },
        }),
        defaultConfig: { dbPoolSize: 20, retryPolicy: 'none', circuitBreaker: false, standbyMultiAz: false },
    },
    worker_pool: {
        type: 'worker_pool',
        category: 'compute',
        title: 'Async Worker Pool',
        description: 'Background consumer fleet draining queues into databases, search, or LLM pipelines.',
        isServiceCompute: true,
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 25, capacityRps: 500, baseLatencyMs: 15, maxConnections: 500, iopsRead: 0, iopsWrite: 0, memoryGb: 4 },
            t2_standard: { monthlyCostUsd: 65, capacityRps: 2000, baseLatencyMs: 12, maxConnections: 1500, iopsRead: 0, iopsWrite: 0, memoryGb: 16 },
            t3_scale: { monthlyCostUsd: 150, capacityRps: 6500, baseLatencyMs: 10, maxConnections: 4000, iopsRead: 0, iopsWrite: 0, memoryGb: 32 },
            t4_enterprise: { monthlyCostUsd: 340, capacityRps: 18000, baseLatencyMs: 8, maxConnections: 10000, iopsRead: 0, iopsWrite: 0, memoryGb: 64 },
        }),
        defaultConfig: { dbPoolSize: 10, retryPolicy: 'exponential_backoff', batchSize: 16 },
    },
    pgbouncer_pooler: {
        type: 'pgbouncer_pooler',
        category: 'database',
        title: 'PgBouncer Pooler',
        description: 'Transaction connection multiplexer compressing thousands of app sockets into a tight DB pool.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 15, capacityRps: 6000, baseLatencyMs: 1.5, maxConnections: 60, iopsRead: 0, iopsWrite: 0, memoryGb: 2 },
            t2_standard: { monthlyCostUsd: 35, capacityRps: 18000, baseLatencyMs: 1.2, maxConnections: 110, iopsRead: 0, iopsWrite: 0, memoryGb: 4 },
            t3_scale: { monthlyCostUsd: 80, capacityRps: 50000, baseLatencyMs: 1, maxConnections: 220, iopsRead: 0, iopsWrite: 0, memoryGb: 8 },
            t4_enterprise: { monthlyCostUsd: 180, capacityRps: 140000, baseLatencyMs: 0.8, maxConnections: 450, iopsRead: 0, iopsWrite: 0, memoryGb: 16 },
        }),
        defaultConfig: { standbyMultiAz: false },
    },
    redis_cache: {
        type: 'redis_cache',
        category: 'cache_queue',
        title: 'Redis Cache',
        description: 'In-memory key-value, singleflight, sorted-set, and optional semantic embedding cache.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 25, capacityRps: 15000, baseLatencyMs: 1.5, maxConnections: 10000, iopsRead: 15000, iopsWrite: 8000, memoryGb: 4, cacheHitBase: 0.86 },
            t2_standard: { monthlyCostUsd: 70, capacityRps: 45000, baseLatencyMs: 1.2, maxConnections: 30000, iopsRead: 45000, iopsWrite: 24000, memoryGb: 16, cacheHitBase: 0.91 },
            t3_scale: { monthlyCostUsd: 170, capacityRps: 120000, baseLatencyMs: 1, maxConnections: 80000, iopsRead: 120000, iopsWrite: 65000, memoryGb: 64, cacheHitBase: 0.94 },
            t4_enterprise: { monthlyCostUsd: 390, capacityRps: 300000, baseLatencyMs: 0.8, maxConnections: 200000, iopsRead: 300000, iopsWrite: 150000, memoryGb: 256, cacheHitBase: 0.96 },
        }),
        defaultConfig: { ttlSeconds: 60, singleflightLock: false, semanticCache: false },
    },
    message_queue: {
        type: 'message_queue',
        category: 'cache_queue',
        title: 'Message Queue / Outbox',
        description: 'Durable partitioned log buffering write spikes and decoupling asynchronous workflows.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 25, capacityRps: 6000, baseLatencyMs: 3, maxConnections: 5000, iopsRead: 12000, iopsWrite: 12000, memoryGb: 8 },
            t2_standard: { monthlyCostUsd: 65, capacityRps: 20000, baseLatencyMs: 2.5, maxConnections: 15000, iopsRead: 40000, iopsWrite: 40000, memoryGb: 32 },
            t3_scale: { monthlyCostUsd: 150, capacityRps: 65000, baseLatencyMs: 2, maxConnections: 50000, iopsRead: 120000, iopsWrite: 120000, memoryGb: 128 },
            t4_enterprise: { monthlyCostUsd: 340, capacityRps: 180000, baseLatencyMs: 1.5, maxConnections: 150000, iopsRead: 320000, iopsWrite: 320000, memoryGb: 512 },
        }),
        defaultConfig: { queueMaxDepth: 50000 },
    },
    primary_db: {
        type: 'primary_db',
        category: 'database',
        title: 'Primary Relational DB',
        description: 'Authoritative transactional OLTP database with bounded connection slots and write IOPS.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 40, capacityRps: 700, baseLatencyMs: 10, maxConnections: 100, iopsRead: 800, iopsWrite: 350, memoryGb: 8 },
            t2_standard: { monthlyCostUsd: 110, capacityRps: 2200, baseLatencyMs: 8, maxConnections: 200, iopsRead: 2500, iopsWrite: 1100, memoryGb: 32 },
            t3_scale: { monthlyCostUsd: 260, capacityRps: 6000, baseLatencyMs: 6, maxConnections: 400, iopsRead: 7000, iopsWrite: 3200, memoryGb: 64 },
            t4_enterprise: { monthlyCostUsd: 620, capacityRps: 15000, baseLatencyMs: 5, maxConnections: 800, iopsRead: 18000, iopsWrite: 8000, memoryGb: 256 },
        }),
        defaultConfig: { standbyMultiAz: false },
    },
    read_replica: {
        type: 'read_replica',
        category: 'database',
        title: 'DB Read Replica',
        description: 'Asynchronous read-only database replica offloading SELECT queries from the primary DB.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 35, capacityRps: 1200, baseLatencyMs: 9, maxConnections: 150, iopsRead: 1600, iopsWrite: 0, memoryGb: 8 },
            t2_standard: { monthlyCostUsd: 90, capacityRps: 3800, baseLatencyMs: 7, maxConnections: 300, iopsRead: 4800, iopsWrite: 0, memoryGb: 32 },
            t3_scale: { monthlyCostUsd: 210, capacityRps: 10500, baseLatencyMs: 5.5, maxConnections: 600, iopsRead: 13000, iopsWrite: 0, memoryGb: 64 },
            t4_enterprise: { monthlyCostUsd: 480, capacityRps: 28000, baseLatencyMs: 4.5, maxConnections: 1200, iopsRead: 35000, iopsWrite: 0, memoryGb: 256 },
        }),
        defaultConfig: { readReplicaRatio: 0.85, replicaLagMs: 0 },
    },
    sharded_db: {
        type: 'sharded_db',
        category: 'database',
        title: 'Sharded Distributed DB',
        description: 'Horizontally partitioned database cluster scaling writes and reads by shard key.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 55, capacityRps: 1200, baseLatencyMs: 11, maxConnections: 150, iopsRead: 1500, iopsWrite: 800, memoryGb: 16 },
            t2_standard: { monthlyCostUsd: 130, capacityRps: 3200, baseLatencyMs: 9, maxConnections: 350, iopsRead: 4000, iopsWrite: 2200, memoryGb: 32 },
            t3_scale: { monthlyCostUsd: 290, capacityRps: 8500, baseLatencyMs: 7, maxConnections: 800, iopsRead: 10000, iopsWrite: 5500, memoryGb: 128 },
            t4_enterprise: { monthlyCostUsd: 650, capacityRps: 22000, baseLatencyMs: 6, maxConnections: 1800, iopsRead: 26000, iopsWrite: 14000, memoryGb: 512 },
        }),
        defaultConfig: { shardCount: 4, shardKeyQuality: 'balanced', standbyMultiAz: false },
    },
    search_index: {
        type: 'search_index',
        category: 'database',
        title: 'Search & Ranking Index',
        description: 'Inverted & sorted-rank index offloading full-text queries and heavy analytical lookups.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 35, capacityRps: 2500, baseLatencyMs: 8, maxConnections: 2000, iopsRead: 4000, iopsWrite: 1200, memoryGb: 8 },
            t2_standard: { monthlyCostUsd: 90, capacityRps: 8000, baseLatencyMs: 6, maxConnections: 6000, iopsRead: 12000, iopsWrite: 3600, memoryGb: 32 },
            t3_scale: { monthlyCostUsd: 210, capacityRps: 24000, baseLatencyMs: 5, maxConnections: 18000, iopsRead: 36000, iopsWrite: 10000, memoryGb: 128 },
            t4_enterprise: { monthlyCostUsd: 490, capacityRps: 70000, baseLatencyMs: 4, maxConnections: 50000, iopsRead: 100000, iopsWrite: 28000, memoryGb: 512 },
        }),
        defaultConfig: {},
    },
    object_storage: {
        type: 'object_storage',
        category: 'database',
        title: 'Object Storage',
        description: 'Durable blob storage for images, videos, and large static assets paired with CDN.',
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 12, capacityRps: 10000, baseLatencyMs: 18, maxConnections: 50000, iopsRead: 15000, iopsWrite: 4000, memoryGb: 1024 },
            t2_standard: { monthlyCostUsd: 30, capacityRps: 35000, baseLatencyMs: 15, maxConnections: 150000, iopsRead: 50000, iopsWrite: 12000, memoryGb: 4096 },
            t3_scale: { monthlyCostUsd: 75, capacityRps: 120000, baseLatencyMs: 12, maxConnections: 500000, iopsRead: 150000, iopsWrite: 35000, memoryGb: 16384 },
            t4_enterprise: { monthlyCostUsd: 180, capacityRps: 400000, baseLatencyMs: 10, maxConnections: 1500000, iopsRead: 500000, iopsWrite: 100000, memoryGb: 65536 },
        }),
        defaultConfig: {},
    },
    vector_db: {
        type: 'vector_db',
        category: 'ai',
        title: 'Vector Database',
        description: 'HNSW/IVF ANN vector store indexing document embeddings for low-latency RAG retrieval.',
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 45, capacityRps: 800, baseLatencyMs: 14, maxConnections: 1500, iopsRead: 2000, iopsWrite: 400, memoryGb: 16 },
            t2_standard: { monthlyCostUsd: 110, capacityRps: 2600, baseLatencyMs: 10, maxConnections: 5000, iopsRead: 7000, iopsWrite: 1200, memoryGb: 64 },
            t3_scale: { monthlyCostUsd: 260, capacityRps: 8000, baseLatencyMs: 8, maxConnections: 15000, iopsRead: 22000, iopsWrite: 3500, memoryGb: 256 },
            t4_enterprise: { monthlyCostUsd: 580, capacityRps: 24000, baseLatencyMs: 6, maxConnections: 45000, iopsRead: 65000, iopsWrite: 10000, memoryGb: 1024 },
        }),
        defaultConfig: {},
    },
    llm_router: {
        type: 'llm_router',
        category: 'ai',
        title: 'LLM Model Router',
        description: 'AI inference gateway supporting tiered small/frontier model routing, token budgets, and fallbacks.',
        isServiceCompute: true,
        supportsMultiAz: true,
        tiers: tierSet({
            t1_starter: { monthlyCostUsd: 40, capacityRps: 220, baseLatencyMs: 85, maxConnections: 1000, iopsRead: 0, iopsWrite: 0, memoryGb: 16, tokenCapacityPerSec: 250000 },
            t2_standard: { monthlyCostUsd: 95, capacityRps: 750, baseLatencyMs: 65, maxConnections: 3000, iopsRead: 0, iopsWrite: 0, memoryGb: 32, tokenCapacityPerSec: 900000 },
            t3_scale: { monthlyCostUsd: 220, capacityRps: 2200, baseLatencyMs: 50, maxConnections: 10000, iopsRead: 0, iopsWrite: 0, memoryGb: 64, tokenCapacityPerSec: 3000000 },
            t4_enterprise: { monthlyCostUsd: 480, capacityRps: 6500, baseLatencyMs: 40, maxConnections: 30000, iopsRead: 0, iopsWrite: 0, memoryGb: 128, tokenCapacityPerSec: 9000000 },
        }),
        defaultConfig: { tieredRouting: false, maxTokensPerReq: 1500, retryPolicy: 'exponential_backoff', circuitBreaker: true },
    },
};

export const COMPONENT_TYPES: readonly ComponentType[] = Object.freeze(
    Object.keys(COMPONENT_CATALOG) as ComponentType[],
);

export function getComponentDefinition(type: string): ComponentDefinition | undefined {
    return Object.hasOwn(COMPONENT_CATALOG, type)
        ? COMPONENT_CATALOG[type as ComponentType]
        : undefined;
}

export function getTierSpec(type: ComponentType, tier: TierId = 't1_starter'): ComponentTierSpec {
    const def = COMPONENT_CATALOG[type];
    return def.tiers[tier] ?? def.tiers.t1_starter;
}

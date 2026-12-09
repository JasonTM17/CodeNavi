/**
 * Phase 06 split: static SysDesign component catalog + crash diagnoses + i18n label maps.
 * Pure data module — no DOM access. Consumed by apps/web/src/components/sd-board.mjs and the game views.
 */

export const SYSDESIGN_CATALOG = Object.freeze([
    {
        type: 'client_ingress',
        category: 'edge',
        icon: '🌐',
        title: 'Client Ingress',
        viTitle: 'Lưu lượng người dùng',
        supportsMultiAz: false,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 0, capacityRps: 250000, baseLatencyMs: 2 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 0, capacityRps: 500000, baseLatencyMs: 2 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 0, capacityRps: 1000000, baseLatencyMs: 2 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 0, capacityRps: 2500000, baseLatencyMs: 1 },
        },
        defaultConfig: {},
    },
    {
        type: 'dns_cdn',
        category: 'edge',
        icon: '⚡',
        title: 'DNS & Edge CDN',
        viTitle: 'DNS & CDN biên',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 20, capacityRps: 25000, baseLatencyMs: 5 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 55, capacityRps: 80000, baseLatencyMs: 4 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 140, capacityRps: 250000, baseLatencyMs: 3 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 320, capacityRps: 750000, baseLatencyMs: 2 },
        },
        defaultConfig: { staticOffloadRatio: 0.92, ttlSeconds: 300 },
    },
    {
        type: 'guardrail_waf',
        category: 'edge',
        icon: '🛡',
        title: 'Guardrail WAF',
        viTitle: 'Tường lửa WAF & AI',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 25, capacityRps: 8000, baseLatencyMs: 3 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 70, capacityRps: 25000, baseLatencyMs: 2.5 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 160, capacityRps: 80000, baseLatencyMs: 2 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 380, capacityRps: 250000, baseLatencyMs: 1.5 },
        },
        defaultConfig: { botBlockRatio: 0.94 },
    },
    {
        type: 'api_gateway',
        category: 'edge',
        icon: '🚪',
        title: 'API Gateway',
        viTitle: 'Cổng API & Rate Limit',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 25, capacityRps: 3000, baseLatencyMs: 4 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 65, capacityRps: 10000, baseLatencyMs: 3 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 160, capacityRps: 35000, baseLatencyMs: 2.5 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 380, capacityRps: 100000, baseLatencyMs: 2 },
        },
        defaultConfig: { rateLimitRps: 0 },
    },
    {
        type: 'load_balancer',
        category: 'edge',
        icon: '⚖',
        title: 'L7 Load Balancer',
        viTitle: 'Cân bằng tải L7',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 18, capacityRps: 6000, baseLatencyMs: 2 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 45, capacityRps: 20000, baseLatencyMs: 1.5 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 110, capacityRps: 60000, baseLatencyMs: 1.2 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 260, capacityRps: 180000, baseLatencyMs: 1 },
        },
        defaultConfig: { standbyMultiAz: false },
    },
    {
        type: 'app_server',
        category: 'compute',
        icon: '⚙',
        title: 'Application Server',
        viTitle: 'Máy chủ ứng dụng',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 30, capacityRps: 650, baseLatencyMs: 12 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 75, capacityRps: 2200, baseLatencyMs: 9 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 180, capacityRps: 6500, baseLatencyMs: 7 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 420, capacityRps: 18000, baseLatencyMs: 5 },
        },
        defaultConfig: { dbPoolSize: 20, retryPolicy: 'none', circuitBreaker: false, standbyMultiAz: false },
    },
    {
        type: 'worker_pool',
        category: 'compute',
        icon: '🔧',
        title: 'Async Worker Pool',
        viTitle: 'Cụm Worker bất đồng bộ',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 25, capacityRps: 500, baseLatencyMs: 15 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 65, capacityRps: 2000, baseLatencyMs: 12 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 150, capacityRps: 6500, baseLatencyMs: 10 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 340, capacityRps: 18000, baseLatencyMs: 8 },
        },
        defaultConfig: { dbPoolSize: 10, retryPolicy: 'exponential_backoff', batchSize: 16 },
    },
    {
        type: 'redis_cache',
        category: 'cache_queue',
        icon: '🔥',
        title: 'Redis Cache',
        viTitle: 'Bộ nhớ đệm Redis',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 25, capacityRps: 15000, baseLatencyMs: 1.5 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 70, capacityRps: 45000, baseLatencyMs: 1.2 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 170, capacityRps: 120000, baseLatencyMs: 1 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 390, capacityRps: 300000, baseLatencyMs: 0.8 },
        },
        defaultConfig: { ttlSeconds: 60, singleflightLock: false, semanticCache: false },
    },
    {
        type: 'message_queue',
        category: 'cache_queue',
        icon: '📨',
        title: 'Message Queue / Outbox',
        viTitle: 'Hàng đợi thông điệp',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 25, capacityRps: 6000, baseLatencyMs: 3 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 65, capacityRps: 20000, baseLatencyMs: 2.5 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 150, capacityRps: 65000, baseLatencyMs: 2 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 340, capacityRps: 180000, baseLatencyMs: 1.5 },
        },
        defaultConfig: { queueMaxDepth: 50000 },
    },
    {
        type: 'pgbouncer_pooler',
        category: 'database',
        icon: '🔌',
        title: 'PgBouncer Pooler',
        viTitle: 'Bộ ghép kết nối PgBouncer',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 15, capacityRps: 6000, baseLatencyMs: 1.5 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 35, capacityRps: 18000, baseLatencyMs: 1.2 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 80, capacityRps: 50000, baseLatencyMs: 1 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 180, capacityRps: 140000, baseLatencyMs: 0.8 },
        },
        defaultConfig: { standbyMultiAz: false },
    },
    {
        type: 'primary_db',
        category: 'database',
        icon: '🗄',
        title: 'Primary Relational DB',
        viTitle: 'CSDL quan hệ chính',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 40, capacityRps: 700, baseLatencyMs: 10 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 110, capacityRps: 2200, baseLatencyMs: 8 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 260, capacityRps: 6000, baseLatencyMs: 6 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 620, capacityRps: 15000, baseLatencyMs: 5 },
        },
        defaultConfig: { standbyMultiAz: false },
    },
    {
        type: 'read_replica',
        category: 'database',
        icon: '📖',
        title: 'DB Read Replica',
        viTitle: 'Bản sao chỉ đọc DB',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 35, capacityRps: 1200, baseLatencyMs: 9 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 90, capacityRps: 3800, baseLatencyMs: 7 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 210, capacityRps: 10500, baseLatencyMs: 5.5 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 480, capacityRps: 28000, baseLatencyMs: 4.5 },
        },
        defaultConfig: { readReplicaRatio: 0.85 },
    },
    {
        type: 'sharded_db',
        category: 'database',
        icon: '🧩',
        title: 'Sharded Distributed DB',
        viTitle: 'CSDL phân mảnh (Sharding)',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 55, capacityRps: 1200, baseLatencyMs: 11 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 130, capacityRps: 3200, baseLatencyMs: 9 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 290, capacityRps: 8500, baseLatencyMs: 7 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 650, capacityRps: 22000, baseLatencyMs: 6 },
        },
        defaultConfig: { shardCount: 4, shardKeyQuality: 'balanced', standbyMultiAz: false },
    },
    {
        type: 'search_index',
        category: 'database',
        icon: '🔍',
        title: 'Search & Ranking Index',
        viTitle: 'Chỉ mục tìm kiếm & xếp hạng',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 35, capacityRps: 2500, baseLatencyMs: 8 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 90, capacityRps: 8000, baseLatencyMs: 6 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 210, capacityRps: 24000, baseLatencyMs: 5 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 490, capacityRps: 70000, baseLatencyMs: 4 },
        },
        defaultConfig: {},
    },
    {
        type: 'object_storage',
        category: 'database',
        icon: '📦',
        title: 'Object Storage',
        viTitle: 'Lưu trữ đối tượng (Blob)',
        supportsMultiAz: false,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 12, capacityRps: 10000, baseLatencyMs: 18 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 30, capacityRps: 35000, baseLatencyMs: 15 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 75, capacityRps: 120000, baseLatencyMs: 12 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 180, capacityRps: 400000, baseLatencyMs: 10 },
        },
        defaultConfig: {},
    },
    {
        type: 'vector_db',
        category: 'ai',
        icon: '🧠',
        title: 'Vector Database',
        viTitle: 'CSDL Vector (RAG)',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 45, capacityRps: 800, baseLatencyMs: 14 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 110, capacityRps: 2600, baseLatencyMs: 10 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 260, capacityRps: 8000, baseLatencyMs: 8 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 580, capacityRps: 24000, baseLatencyMs: 6 },
        },
        defaultConfig: {},
    },
    {
        type: 'llm_router',
        category: 'ai',
        icon: '🤖',
        title: 'LLM Model Router',
        viTitle: 'Bộ định tuyến mô hình LLM',
        supportsMultiAz: true,
        tiers: {
            t1_starter: { label: 'Starter', monthlyCostUsd: 40, capacityRps: 220, baseLatencyMs: 85 },
            t2_standard: { label: 'Standard', monthlyCostUsd: 95, capacityRps: 750, baseLatencyMs: 65 },
            t3_scale: { label: 'Scale', monthlyCostUsd: 220, capacityRps: 2200, baseLatencyMs: 50 },
            t4_enterprise: { label: 'Enterprise', monthlyCostUsd: 480, capacityRps: 6500, baseLatencyMs: 40 },
        },
        defaultConfig: {
            tieredRouting: false,
            maxTokensPerReq: 1500,
            retryPolicy: 'exponential_backoff',
            circuitBreaker: true,
        },
    },
]);

export const CATALOG_BY_TYPE = Object.fromEntries(SYSDESIGN_CATALOG.map((c) => [c.type, c]));

export const CATEGORY_META = Object.freeze([
    { id: 'edge', vi: 'Biên & Bảo mật', en: 'Edge & Security' },
    { id: 'compute', vi: 'Tính toán', en: 'Compute' },
    { id: 'cache_queue', vi: 'Cache & Hàng đợi', en: 'Cache & Queue' },
    { id: 'database', vi: 'CSDL & Lưu trữ', en: 'Database & Storage' },
    { id: 'ai', vi: 'AI & LLM', en: 'AI & LLM' },
]);

export const CRASH_DIAGNOSES = Object.freeze({
    SPOF_DURING_FAILOVER: {
        vi: 'Điểm lỗi đơn (SPOF) khi mất vùng AZ hoặc failover: nút chưa bật standbyMultiAz hoặc có ít hơn 2 replicas.',
        en: 'Single point of failure during AZ outage/failover: enable standbyMultiAz or scale replicas >= 2.',
    },
    BOT_FLOOD_UNMITIGATED: {
        vi: 'Lưu lượng bot tràn vào hệ thống lõi vì thiếu guardrail_waf hoặc api_gateway giới hạn tốc độ.',
        en: 'Bot flood reached core compute without guardrail_waf filtering or api_gateway rate limiting.',
    },
    ORIGIN_BANDWIDTH_EXHAUSTED: {
        vi: 'Lưu lượng tĩnh tràn qua origin quá mức do thiếu dns_cdn hoặc object_storage.',
        en: 'Static asset traffic overwhelmed the origin; add dns_cdn and object_storage.',
    },
    CACHE_STAMPEDE_OVERLOAD: {
        vi: 'Hiệu ứng đàn bò (Cache Stampede) làm sập DB sau cache flush; hãy bật singleflightLock trên redis_cache.',
        en: 'Cache stampede crushed the DB on cache expiry/flush; enable singleflightLock on redis_cache.',
    },
    QUEUE_BACKLOG_OVERFLOW: {
        vi: 'Hàng đợi tràn giới hạn queueMaxDepth; tăng worker_pool replicas hoặc tier xử lý.',
        en: 'Message queue backlog exceeded queueMaxDepth; scale worker_pool or increase queueMaxDepth.',
    },
    CONN_POOL_EXHAUSTED: {
        vi: 'Cạn kiệt kết nối tới DB; hãy thêm pgbouncer_pooler hoặc giảm dbPoolSize trên app_server.',
        en: 'Database connection slots exhausted; insert pgbouncer_pooler or tune app_server dbPoolSize.',
    },
    HOT_SHARD_SKEW: {
        vi: 'Lệch khóa phân mảnh (hot shard) làm quá tải một shard; chuyển shardKeyQuality sang balanced.',
        en: 'Hot tenant skew saturated a single shard; switch shardKeyQuality to balanced.',
    },
    DB_WRITE_IOPS_SATURATED: {
        vi: 'Bão hòa IOPS ghi trên primary_db; hãy đệm ghi qua message_queue + worker_pool hoặc dùng sharded_db.',
        en: 'Primary DB write IOPS saturated; buffer writes with message_queue + worker_pool or shard writes.',
    },
    VECTOR_INDEX_MISSING: {
        vi: 'Tác vụ RAG thiếu vector_db nên phải quét toàn bảng làm độ trễ vượt SLA.',
        en: 'RAG workload is missing a reachable vector_db, forcing expensive full scans.',
    },
    LLM_ROUTER_MISSING: {
        vi: 'Lưu lượng AI không tìm thấy nút llm_router kết nối từ app_server.',
        en: 'AI workload requires a reachable llm_router node.',
    },
    RETRY_STORM_CASCADE: {
        vi: 'Chính sách retryPolicy = immediate khuếch đại lỗi 2.4x; chuyển sang exponential_backoff và bật circuitBreaker.',
        en: 'Immediate retries amplified downstream errors by 2.4x; switch to exponential_backoff and enable circuitBreaker.',
    },
    TOKEN_BUDGET_BLOWOUT: {
        vi: 'Chi phí suy luận LLM vượt trần ngân sách; bật semanticCache trên Redis và tieredRouting trên llm_router.',
        en: 'LLM inference token cost blew the budget; enable Redis semanticCache and llm_router tieredRouting.',
    },
    BUDGET_EXCEEDED: {
        vi: 'Tổng chi phí hạ tầng + AI hàng tháng vượt quá ngân sách tối đa (hardBudgetUsd).',
        en: 'Total monthly cost exceeded the scenario hardBudgetUsd limit.',
    },
    SLA_LATENCY_EXCEEDED: {
        vi: 'Độ trễ p95/p99 vượt ngưỡng SLA cho phép; giảm tải nút nghẽn bằng cache, replica hoặc nâng tier.',
        en: 'p95/p99 latency exceeded the SLA target; offload the bottleneck node with caching, replicas, or a higher tier.',
    },
    SLA_ERROR_RATE_EXCEEDED: {
        vi: 'Tỉ lệ lỗi vượt ngưỡng SLA; kiểm tra nút quá tải hoặc đường truyền bị ngắt.',
        en: 'Error rate exceeded the SLA threshold; inspect overloaded nodes and edge wiring.',
    },
    SLA_THROUGHPUT_BELOW_TARGET: {
        vi: 'Thông lượng thực đạt thấp hơn mục tiêu SLA tối thiểu.',
        en: 'Delivered throughput fell below the minimum SLA target.',
    },
});

export function diagnoseSysDesignReason(reasonCode, locale = 'vi') {
    const entry = CRASH_DIAGNOSES[reasonCode];
    if (entry) return locale === 'en' ? entry.en : entry.vi;
    return locale === 'en'
        ? `Simulation failed with reason code ${reasonCode}.`
        : `Mô phỏng thất bại với mã nguyên nhân ${reasonCode}.`;
}

export const TIER_LABELS = Object.freeze({
    t1_starter: { vi: 'Khởi đầu', en: 'Starter' },
    t2_standard: { vi: 'Tiêu chuẩn', en: 'Standard' },
    t3_scale: { vi: 'Mở rộng', en: 'Scale' },
    t4_enterprise: { vi: 'Doanh nghiệp', en: 'Enterprise' },
});

/** Localized labels for the ~15 raw topology config keys rendered in the inspector. */
export const CONFIG_LABELS = Object.freeze({
    dbPoolSize: { vi: 'Kích thước pool kết nối (dbPoolSize)', en: 'Connection pool size (dbPoolSize)' },
    retryPolicy: { vi: 'Chính sách retry (retryPolicy)', en: 'Retry policy (retryPolicy)' },
    circuitBreaker: { vi: 'Circuit breaker — ngắt mạch khi lỗi (circuitBreaker)', en: 'Circuit breaker (circuitBreaker)' },
    singleflightLock: { vi: 'singleflightLock — chống stampede (singleflightLock)', en: 'singleflightLock — anti-stampede (singleflightLock)' },
    semanticCache: { vi: 'semanticCache — cache ngữ nghĩa +$45/tháng (semanticCache)', en: 'semanticCache — semantic cache +$45/mo (semanticCache)' },
    ttlSeconds: { vi: 'TTL bộ đệm, giây (ttlSeconds)', en: 'Cache TTL, seconds (ttlSeconds)' },
    shardCount: { vi: 'Số shard (shardCount)', en: 'Shard count (shardCount)' },
    shardKeyQuality: { vi: 'Chất lượng khóa phân mảnh (shardKeyQuality)', en: 'Shard key quality (shardKeyQuality)' },
    tieredRouting: { vi: 'tieredRouting — mô hình nhỏ + đầu bảng (tieredRouting)', en: 'tieredRouting — small + frontier models (tieredRouting)' },
    maxTokensPerReq: { vi: 'Token tối đa mỗi request (maxTokensPerReq)', en: 'Max tokens per request (maxTokensPerReq)' },
    staticOffloadRatio: { vi: 'Tỉ lệ offload tài nguyên tĩnh (staticOffloadRatio)', en: 'Static asset offload ratio (staticOffloadRatio)' },
    botBlockRatio: { vi: 'Tỉ lệ chặn bot (botBlockRatio)', en: 'Bot block ratio (botBlockRatio)' },
    rateLimitRps: { vi: 'Giới hạn tốc độ RPS, 0 = tắt (rateLimitRps)', en: 'Rate limit RPS, 0 = off (rateLimitRps)' },
    queueMaxDepth: { vi: 'Độ sâu hàng đợi tối đa (queueMaxDepth)', en: 'Max queue depth (queueMaxDepth)' },
    readReplicaRatio: { vi: 'Tỉ lệ đọc từ bản sao (readReplicaRatio)', en: 'Read replica ratio (readReplicaRatio)' },
    standbyMultiAz: { vi: 'standbyMultiAz — dự phòng đa vùng AZ (standbyMultiAz)', en: 'standbyMultiAz — multi-AZ standby (standbyMultiAz)' },
});

export const RETRY_OPTION_LABELS = Object.freeze({
    none: { vi: 'none — không retry', en: 'none — no retry' },
    exponential_backoff: { vi: 'exponential_backoff — lùi theo mũ', en: 'exponential_backoff' },
    immediate: { vi: 'immediate — nguy cơ bão lỗi (storm)', en: 'immediate — storm risk' },
});

export const SHARD_QUALITY_LABELS = Object.freeze({
    balanced: { vi: 'balanced — cân bằng', en: 'balanced' },
    poor_hot_key: { vi: 'poor_hot_key — khóa nóng (hot key)', en: 'poor_hot_key — hot key' },
});

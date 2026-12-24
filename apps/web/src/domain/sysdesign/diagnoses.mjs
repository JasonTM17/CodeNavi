/** Pure crash-reason catalogue and localization. No DOM or I/O. */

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
    TOKEN_CAPACITY_SATURATED: {
        vi: 'Lưu lượng token theo giây vượt tokenCapacityPerSec của llm_router; nâng tier/replica hoặc bật tieredRouting và semanticCache.',
        en: 'Token demand per second exceeded llm_router tokenCapacityPerSec; scale replicas/tier or enable tieredRouting and semanticCache.',
    },
    REPLICA_LAG_STALE_READS: {
        vi: 'Độ trễ đồng bộ read_replica (replicaLagMs) khiến đọc bị cũ và phải dội về primary_db; giảm lag hoặc hạ readReplicaRatio.',
        en: 'Read replica replication lag (replicaLagMs) made reads stale and forced fallback to primary_db; lower lag or readReplicaRatio.',
    },
    NODE_UNHEALTHY_OUTAGE: {
        vi: 'Nút đích bị đánh dấu unhealthy nhưng không còn replica khỏe nào; chạy tối thiểu 2 replica để health-check loại bỏ an toàn.',
        en: 'Target node failed health checks with no healthy peer left; run at least 2 replicas so health checks can drain it safely.',
    },
    DEPLOY_ROLLOUT_DOWNTIME: {
        vi: 'Rolling deploy rút hết capacity vì thành phần chỉ có 1 replica; chạy >= 2 replica để triển khai không downtime.',
        en: 'Rolling deployment drained all capacity because the component has a single replica; run >= 2 replicas for zero-downtime rollout.',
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

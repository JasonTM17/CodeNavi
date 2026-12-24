/** Pure System Design label maps. No DOM or I/O. */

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
    replicaLagMs: { vi: 'Độ trễ đồng bộ bản sao, ms (replicaLagMs)', en: 'Replica replication lag, ms (replicaLagMs)' },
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

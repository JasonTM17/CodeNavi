/** Pure System Design label maps. No DOM or I/O. */

export const TIER_LABELS = Object.freeze({
    t1_starter: { vi: 'Khởi đầu', en: 'Starter' },
    t2_standard: { vi: 'Tiêu chuẩn', en: 'Standard' },
    t3_scale: { vi: 'Mở rộng', en: 'Scale' },
    t4_enterprise: { vi: 'Doanh nghiệp', en: 'Enterprise' },
});

/** Clean, human-readable labels for the topology config keys rendered in the inspector. */
export const CONFIG_LABELS = Object.freeze({
    dbPoolSize: { vi: 'Kích thước pool kết nối', en: 'Connection pool size' },
    retryPolicy: { vi: 'Chính sách thử lại', en: 'Retry policy' },
    circuitBreaker: { vi: 'Circuit breaker — giảm khuếch đại retry', en: 'Circuit breaker — cap retry amplification' },
    singleflightLock: { vi: 'Chống dồn cache (singleflight)', en: 'Singleflight lock' },
    semanticCache: { vi: 'Bộ đệm ngữ nghĩa', en: 'Semantic cache' },
    ttlSeconds: { vi: 'Thời gian sống bộ đệm (giây)', en: 'Cache TTL (seconds)' },
    shardCount: { vi: 'Số phân mảnh', en: 'Shard count' },
    shardKeyQuality: { vi: 'Chất lượng khóa phân mảnh', en: 'Shard key quality' },
    tieredRouting: { vi: 'Định tuyến theo tầng mô hình', en: 'Tiered model routing' },
    maxTokensPerReq: { vi: 'Giới hạn token mỗi yêu cầu', en: 'Max tokens per request' },
    staticOffloadRatio: { vi: 'Tỉ lệ tải tĩnh qua CDN', en: 'Static offload ratio' },
    botBlockRatio: { vi: 'Tỉ lệ chặn bot', en: 'Bot block ratio' },
    rateLimitRps: { vi: 'Giới hạn tốc độ (RPS, 0 = tắt)', en: 'Rate limit RPS (0 = off)' },
    queueMaxDepth: { vi: 'Độ sâu hàng đợi tối đa', en: 'Max queue depth' },
    readReplicaRatio: { vi: 'Tỉ lệ đọc từ bản sao', en: 'Read replica ratio' },
    replicaLagMs: { vi: 'Độ trễ đồng bộ bản sao (ms)', en: 'Replica replication lag (ms)' },
    standbyMultiAz: { vi: 'Dự phòng đa vùng AZ', en: 'Multi-AZ standby' },
});

/**
 * One-line effect captions shown under inspector controls. The raw config key is
 * rendered separately as a help suffix, so it never clutters the visible label.
 */
export const CONFIG_HELP = Object.freeze({
    dbPoolSize: {
        vi: 'Số kết nối DB mở từ mỗi replica; quá cao dễ cạn pool DB, quá thấp dễ nghẽn kết nối.',
        en: 'DB connections opened per replica; too high exhausts the DB pool, too low starves requests.',
    },
    retryPolicy: {
        vi: 'none không thử lại; exponential_backoff an toàn khi lỗi; immediate khuếch đại lỗi 2.4x.',
        en: 'none disables retries; exponential_backoff recovers safely; immediate amplifies errors 2.4x.',
    },
    circuitBreaker: {
        vi: 'Khi lỗi downstream vượt 35%, reset hệ số khuếch đại retry về 1.0 để chặn bão retry (engine không mô phỏng trạng thái open/half-open đầy đủ).',
        en: 'When downstream errors exceed 35%, resets retry amplification to 1.0 to stop a retry storm (the engine does not model a full open/half-open state machine).',
    },
    singleflightLock: {
        vi: 'Gộp các yêu cầu trùng vào một lần tải để chống cache stampede khi hết TTL hoặc flush.',
        en: 'Coalesces duplicate misses so cache expiry/flush cannot stampede the DB.',
    },
    semanticCache: {
        vi: 'Cache ngữ nghĩa cho truy vấn AI trùng ý, giảm 52% lời gọi LLM; +$45/tháng mỗi nút Redis.',
        en: 'Caches semantically similar AI prompts, cutting LLM calls by 52%; +$45/mo per Redis node.',
    },
    ttlSeconds: {
        vi: 'Thời gian sống của mục cache; TTL quá ngắn dễ gây stampede dưới tải đọc lớn.',
        en: 'How long cache entries live; very short TTLs invite stampedes under heavy reads.',
    },
    tieredRouting: {
        vi: 'Trộn mô hình nhỏ cho câu hỏi đơn giản: giảm chi phí, độ trễ và áp lực token (hệ số 0.70, $0.95/1M token).',
        en: 'Blends a small model for simple prompts: lowers cost, latency and token pressure (0.70 demand factor, $0.95/1M tokens).',
    },
    maxTokensPerReq: {
        vi: 'Trần cửa sổ ngữ cảnh mỗi yêu cầu; đặt thấp hơn token RAG cần sẽ cắt ngữ cảnh và gây CONTEXT_BUDGET_TRUNCATED.',
        en: 'Context window cap per request; set below required RAG tokens it truncates context and triggers CONTEXT_BUDGET_TRUNCATED.',
    },
    staticOffloadRatio: {
        vi: 'Phần nội dung tĩnh được CDN phục vụ thay vì quay về origin.',
        en: 'Share of static media served by the CDN instead of hitting origin.',
    },
    botBlockRatio: {
        vi: 'Phần lưu lượng bot bị Guardrail WAF chặn trước khi tới lõi.',
        en: 'Share of bot traffic blocked by Guardrail WAF before reaching core services.',
    },
    rateLimitRps: {
        vi: 'Trần RPS tại API Gateway; 0 tắt giới hạn, giá trị thấp có thể làm rớt tải hợp lệ.',
        en: 'API Gateway RPS ceiling; 0 disables limiting, low values can shed legitimate traffic.',
    },
    queueMaxDepth: {
        vi: 'Số thao tác ghi tối đa xếp hàng trước khi tràn (QUEUE_BACKLOG_OVERFLOW).',
        en: 'Maximum queued writes before overflow (QUEUE_BACKLOG_OVERFLOW).',
    },
    readReplicaRatio: {
        vi: 'Phần đọc SELECT chuyển sang read_replica để giảm tải primary_db.',
        en: 'Share of SELECT reads offloaded to read_replica to relieve primary_db.',
    },
    replicaLagMs: {
        vi: 'Độ trễ sao chép; lag cao làm đọc cũ và dội về primary (REPLICA_LAG_STALE_READS).',
        en: 'Replication delay; high lag makes reads stale and falls back to primary (REPLICA_LAG_STALE_READS).',
    },
    standbyMultiAz: {
        vi: 'Chạy bản dự phòng ở AZ khác để sống sót khi mất một vùng (chi phí tăng thêm).',
        en: 'Keeps a standby in another AZ to survive a zone outage (adds cost).',
    },
    shardCount: {
        vi: 'Số mảnh ngang của sharded_db; nhiều shard tăng dung lượng nhưng tăng chi phí.',
        en: 'Number of horizontal shards; more shards scale capacity at higher cost.',
    },
    shardKeyQuality: {
        vi: 'balanced phân bổ đều; poor_hot_key dồn tải vào một shard (HOT_SHARD_SKEW).',
        en: 'balanced spreads load evenly; poor_hot_key rams traffic into one shard (HOT_SHARD_SKEW).',
    },
});

export const RETRY_OPTION_LABELS = Object.freeze({
    none: { vi: 'Không thử lại', en: 'No retry' },
    exponential_backoff: { vi: 'Lùi theo mũ (an toàn)', en: 'Exponential backoff (safe)' },
    immediate: { vi: 'Thử lại ngay (nguy cơ bão lỗi)', en: 'Immediate retry (storm risk)' },
});

export const SHARD_QUALITY_LABELS = Object.freeze({
    balanced: { vi: 'Cân bằng', en: 'Balanced' },
    poor_hot_key: { vi: 'Khóa nóng (hot key)', en: 'Hot key' },
});

/** Real edge kinds supported by packages/judge-sysdesign/src/contract.ts. */
export const EDGE_KINDS = Object.freeze(['sync', 'async', 'read', 'write', 'static', 'fallback']);

export const EDGE_KIND_META = Object.freeze({
    sync: Object.freeze({
        vi: 'Đồng bộ',
        en: 'Sync',
        shortVi: 'Sync',
        shortEn: 'Sync',
        descVi: 'Yêu cầu HTTP/RPC đồng bộ mặc định.',
        descEn: 'Default synchronous HTTP/RPC request path.',
    }),
    async: Object.freeze({
        vi: 'Bất đồng bộ',
        en: 'Async',
        shortVi: 'Async',
        shortEn: 'Async',
        descVi: 'Đẩy sự kiện/tác vụ bất đồng bộ qua hàng đợi & worker.',
        descEn: 'Asynchronous event/job path through queue & workers.',
    }),
    read: Object.freeze({
        vi: 'Luồng đọc',
        en: 'Read',
        shortVi: 'Read',
        shortEn: 'Read',
        descVi: 'Chuyển hướng truy vấn đọc sang Cache, Read Replica hoặc Search.',
        descEn: 'Read path offloading SELECT/queries to Cache, Read Replica, or Search.',
    }),
    write: Object.freeze({
        vi: 'Luồng ghi',
        en: 'Write',
        shortVi: 'Write',
        shortEn: 'Write',
        descVi: 'Luồng ghi dữ liệu xuống CSDL chính hoặc CSDL phân mảnh.',
        descEn: 'Write path persisting mutations to Primary or Sharded DB.',
    }),
    static: Object.freeze({
        vi: 'Tài nguyên tĩnh',
        en: 'Static',
        shortVi: 'Static',
        shortEn: 'Static',
        descVi: 'Phân phối ảnh, video và file tĩnh qua CDN / Object Storage.',
        descEn: 'Static asset offload via CDN / Object Storage.',
    }),
    fallback: Object.freeze({
        vi: 'Dự phòng (Failover)',
        en: 'Fallback',
        shortVi: 'Failover',
        shortEn: 'Failover',
        descVi: 'Đường dự phòng được engine tính làm standby khi mất vùng AZ / failover.',
        descEn: 'Explicit failover standby path recognized by the engine during AZ outages.',
    }),
});
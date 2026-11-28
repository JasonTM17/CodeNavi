import {
    autoLayoutTopology,
    computeTopologyCost,
    nextNonOverlappingPos,
    nodeMonthlyCost,
    normalizeTopology,
    starGlyphs,
    stringifyJson,
    validateLocalTopology,
} from '../../core/state.mjs';
import { el, svgEl } from '../../core/dom.mjs';

const CANVAS_W = 820;
const CANVAS_H = 420;
const NODE_W = 158;
const NODE_H = 74;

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

const CATALOG_BY_TYPE = Object.fromEntries(SYSDESIGN_CATALOG.map((c) => [c.type, c]));

const CATEGORY_META = Object.freeze([
    { id: 'edge', vi: 'Biên & Bảo mật', en: 'Edge & Security' },
    { id: 'compute', vi: 'Tính toán', en: 'Compute' },
    { id: 'cache_queue', vi: 'Cache & Hàng đợi', en: 'Cache & Queue' },
    { id: 'database', vi: 'CSDL & Lưu trữ', en: 'Database & Storage' },
    { id: 'ai', vi: 'AI & LLM', en: 'AI & LLM' },
]);

const CRASH_DIAGNOSES = Object.freeze({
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

export function createSysDesignWorkbench({ problem, getLocale, onChange, onRun, onSubmit, storageKey }) {
    const spec = problem.systemDesign || {};
    const sla = spec.sla || {};
    const hardBudget = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
    const silverBudget = Number(sla.silverBudgetUsd ?? Math.round(hardBudget * 0.85));
    const goldBudget = Number(sla.goldBudgetUsd ?? Math.round(hardBudget * 0.65));
    const maxP99 = Number(sla.maxP99Ms ?? Math.round((sla.maxP95Ms || 200) * 2.5));
    const minAvail = Number(sla.minAvailability ?? (1 - (sla.maxErrorRate ?? 0.01)));
    const allowedSet = new Set(
        Array.isArray(spec.allowedComponents) && spec.allowedComponents.length
            ? spec.allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean)
            : SYSDESIGN_CATALOG.map((c) => c.type),
    );

    const t = (vi, en) => (getLocale() === 'en' ? en : vi);

    let topology = normalizeTopology(spec.starterTopology || { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] });
    let positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
    let selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
    let wiringFromId = null;
    let jsonOpen = false;
    let lastPreview = null;
    let activeVerdict = null;
    let animFrame = null;

    const layoutStorageKey = storageKey ? `${storageKey}:layout` : null;
    try {
        const savedLayout = layoutStorageKey ? localStorage.getItem(layoutStorageKey) : null;
        if (savedLayout) {
            const parsedLayout = JSON.parse(savedLayout);
            if (parsedLayout && typeof parsedLayout === 'object') {
                positions = { ...positions, ...parsedLayout };
            }
        }
    } catch {}

    function persistLayout() {
        try {
            if (layoutStorageKey) localStorage.setItem(layoutStorageKey, JSON.stringify(positions));
        } catch {}
    }

    const budgetFill = el('div', { class: 'cn-sd-budget-fill' });
    const budgetText = el('span', { class: 'cn-sd-budget-text' });
    const budgetStarBadge = el('span', { class: 'cn-sd-star-badge' });
    const goldPct = Math.min(98, Math.max(5, (goldBudget / Math.max(1, hardBudget)) * 100));
    const silverPct = Math.min(99, Math.max(goldPct + 2, (silverBudget / Math.max(1, hardBudget)) * 100));

    const budgetBar = el('div', { class: 'cn-sd-budget-bar', role: 'region', 'aria-label': t('Ngân sách hàng tháng', 'Monthly budget') }, [
        el('div', { class: 'cn-sd-budget-head' }, [
            el('strong', { text: t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter') }),
            budgetText,
            budgetStarBadge,
        ]),
        el('div', { class: 'cn-sd-budget-track' }, [
            budgetFill,
            el('span', {
                class: 'cn-sd-marker gold',
                style: `left:${goldPct}%`,
                title: `Gold ★★★ ≤ $${goldBudget}`,
                text: `★★★ $${goldBudget}`,
            }),
            el('span', {
                class: 'cn-sd-marker silver',
                style: `left:${silverPct}%`,
                title: `Silver ★★☆ ≤ $${silverBudget}`,
                text: `★★☆ $${silverBudget}`,
            }),
        ]),
    ]);

    const slaStrip = el('div', { class: 'cn-sd-sla-pills' }, [
        el('span', { class: 'cn-sd-sla-pill', text: `p95 ≤ ${sla.maxP95Ms ?? '-'}ms` }),
        el('span', { class: 'cn-sd-sla-pill', text: `p99 ≤ ${maxP99}ms` }),
        el('span', { class: 'cn-sd-sla-pill', text: `Err ≤ ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%` }),
        el('span', { class: 'cn-sd-sla-pill', text: `Avail ≥ ${(minAvail * 100).toFixed(1)}%` }),
        el('span', { class: 'cn-sd-sla-pill', text: `Cap ≤ $${hardBudget}/mo` }),
    ]);

    const worldHeader = el('div', { class: 'cn-sd-header' }, [
        el('div', { class: 'cn-sd-world-row' }, [
            el('span', { class: 'cn-sd-world-pill', text: spec.worldTitle || spec.world || 'System Design' }),
            el('span', {
                class: 'cn-sd-best-stars',
                text: `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`,
            }),
        ]),
        slaStrip,
        budgetBar,
    ]);

    const paletteSection = el('div', { class: 'cn-sd-palette', 'aria-label': t('Bảng linh kiện', 'Component palette') });
    for (const cat of CATEGORY_META) {
        const items = SYSDESIGN_CATALOG.filter((c) => c.category === cat.id);
        const group = el('div', { class: 'cn-sd-palette-group' }, [
            el('span', { class: 'cn-sd-palette-label', text: t(cat.vi, cat.en) }),
            el('div', { class: 'cn-sd-palette-items' }, items.map((comp) => {
                const allowed = allowedSet.has(comp.type);
                const cost = comp.tiers.t1_starter.monthlyCostUsd;
                return el('button', {
                    type: 'button',
                    class: `cn-sd-comp-btn${allowed ? '' : ' disabled'}`,
                    disabled: !allowed,
                    title: allowed
                        ? `${comp.title} ($${cost}/mo)`
                        : t('Không dùng trong kịch bản này', 'Not enabled in this scenario'),
                    'data-component': comp.type,
                    onclick: () => addNode(comp.type),
                }, [
                    el('span', { text: comp.icon, 'aria-hidden': 'true' }),
                    el('span', { text: comp.title }),
                    el('small', { text: cost > 0 ? `$${cost}` : 'Free' }),
                ]);
            })),
        ]);
        paletteSection.append(group);
    }

    const wiringBanner = el('div', { class: 'cn-sd-wiring-hint', hidden: true });
    const stageSvg = svgEl('svg', {
        class: 'cn-sd-svg',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        preserveAspectRatio: 'none',
    });
    const nodesLayer = el('div', { class: 'cn-sd-nodes' });
    const stage = el('div', { class: 'cn-sd-stage' }, [stageSvg, nodesLayer]);

    const jsonEditor = el('textarea', {
        class: 'cn-sd-json-area',
        spellcheck: false,
        'aria-label': 'Topology JSON',
    });
    const jsonError = el('p', { class: 'cn-sd-json-err', hidden: true });
    const jsonWrap = el('div', { class: 'cn-sd-json-wrap', hidden: true }, [
        jsonEditor,
        el('div', { class: 'cn-sd-json-actions' }, [
            el('button', {
                type: 'button',
                class: 'cn-button small primary',
                text: t('Áp dụng JSON', 'Apply JSON'),
                onclick: () => applyRawJson(jsonEditor.value),
            }),
            jsonError,
        ]),
    ]);

    const canvasToolbar = el('div', { class: 'cn-sd-toolbar' }, [
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: t('Sắp xếp tự động', 'Auto layout'),
            onclick: () => {
                positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
                persistLayout();
                renderCanvas();
            },
        }),
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: t('Khôi phục mẫu đầu', 'Reset starter'),
            onclick: () => {
                topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
                positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
                wiringFromId = null;
                lastPreview = null;
                activeVerdict = null;
                persistLayout();
                emitChange();
                renderAll();
            },
        }),
        el('button', {
            type: 'button',
            class: 'cn-button small',
            'data-action': 'toggle-json',
            text: t('Xem Topology JSON', 'View Topology JSON'),
            onclick: () => {
                jsonOpen = !jsonOpen;
                jsonWrap.hidden = !jsonOpen;
                if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            },
        }),
    ]);

    const inspector = el('aside', {
        class: 'cn-sd-inspector',
        'aria-label': t('Cấu hình nút', 'Node inspector'),
    });

    const canvasAndInspector = el('div', { class: 'cn-sd-main-grid' }, [
        el('div', { class: 'cn-sd-canvas-col' }, [
            canvasToolbar,
            wiringBanner,
            stage,
            jsonWrap,
        ]),
        inspector,
    ]);

    const root = el('div', { class: 'cn-sd-workbench' }, [
        worldHeader,
        paletteSection,
        canvasAndInspector,
    ]);

    function emitChange() {
        updateBudget();
        if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
        onChange?.(stringifyJson(topology, 2));
    }

    function updateBudget(overrideTotalUsd) {
        const infraUsd = computeTopologyCost(topology);
        const totalUsd = Number.isFinite(overrideTotalUsd) ? overrideTotalUsd : infraUsd;
        const pct = Math.min(100, Math.round((totalUsd / Math.max(1, hardBudget)) * 100));
        budgetFill.style.width = `${pct}%`;
        budgetFill.className = 'cn-sd-budget-fill';
        let starLabel = '★★★ Gold';
        if (totalUsd > hardBudget) {
            budgetFill.classList.add('over');
            starLabel = t('Vượt ngân sách', 'Over budget');
        } else if (totalUsd > silverBudget) {
            budgetFill.classList.add('bronze');
            starLabel = '★☆☆ Hard';
        } else if (totalUsd > goldBudget) {
            budgetFill.classList.add('silver');
            starLabel = '★★☆ Silver';
        } else {
            budgetFill.classList.add('gold');
        }
        const aiExtra = Number.isFinite(overrideTotalUsd) && overrideTotalUsd > infraUsd + 0.01
            ? ` (Infra $${infraUsd} + AI $${Math.round((overrideTotalUsd - infraUsd) * 100) / 100})`
            : '';
        budgetText.textContent = `$${totalUsd} / $${hardBudget}${aiExtra}`;
        budgetStarBadge.textContent = starLabel;
    }

    function addNode(type) {
        if (!allowedSet.has(type)) return;
        const baseId = type.replace(/_(server|pooler|cache|queue|db|index|storage|router|balancer|gateway|waf|cdn|ingress)$/, '') || type;
        const existingIds = new Set(topology.nodes.map((n) => n.id));
        let idx = 1;
        let id = `${baseId}_${idx}`;
        while (existingIds.has(id)) {
            idx++;
            id = `${baseId}_${idx}`;
        }
        const def = CATALOG_BY_TYPE[type];
        const newNode = {
            id,
            type,
            tier: 't1_starter',
            replicas: 1,
            ...(Object.keys(def.defaultConfig || {}).length ? { config: { ...def.defaultConfig } } : {}),
        };
        topology.nodes.push(newNode);
        const preferredX = def.category === 'edge' ? 160 : def.category === 'compute' ? 360 : 580;
        positions[id] = nextNonOverlappingPos(positions, preferredX, 90, CANVAS_W, CANVAS_H);
        selectedNodeId = id;
        persistLayout();
        emitChange();
        renderAll();
    }

    function deleteNode(nodeId) {
        const node = topology.nodes.find((n) => n.id === nodeId);
        if (!node) return;
        const ingressCount = topology.nodes.filter((n) => n.type === 'client_ingress').length;
        if (node.type === 'client_ingress' && ingressCount <= 1) return;
        topology.nodes = topology.nodes.filter((n) => n.id !== nodeId);
        topology.edges = topology.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
        delete positions[nodeId];
        if (wiringFromId === nodeId) wiringFromId = null;
        if (selectedNodeId === nodeId) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        persistLayout();
        emitChange();
        renderAll();
    }

    function toggleEdge(fromId, toId) {
        if (!fromId || !toId || fromId === toId) return;
        const idx = topology.edges.findIndex((e) => e.from === fromId && e.to === toId);
        if (idx >= 0) topology.edges.splice(idx, 1);
        else topology.edges.push({ from: fromId, to: toId });
        wiringFromId = null;
        emitChange();
        renderAll();
    }

    function applyRawJson(raw) {
        try {
            const parsed = JSON.parse(raw);
            const normalized = normalizeTopology(parsed);
            const check = validateLocalTopology(normalized, spec.allowedComponents);
            if (!check.valid) {
                jsonError.hidden = false;
                jsonError.textContent = `${t('Lỗi cấu trúc:', 'Schema error:')} ${check.code}`;
                return false;
            }
            jsonError.hidden = true;
            topology = normalized;
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            emitChange();
            renderAll();
            return true;
        } catch {
            jsonError.hidden = false;
            jsonError.textContent = t('JSON không hợp lệ.', 'Malformed JSON.');
            return false;
        }
    }

    function stopParticles() {
        if (animFrame) {
            cancelAnimationFrame(animFrame);
            animFrame = null;
        }
    }

    function renderEdges() {
        stopParticles();
        stageSvg.replaceChildren();
        const defs = svgEl('defs');
        const marker = svgEl('marker', {
            id: 'cn-sd-arrow',
            viewBox: '0 0 10 10',
            refX: '9',
            refY: '5',
            markerWidth: '6',
            markerHeight: '6',
            orient: 'auto-start-reverse',
        });
        marker.append(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'currentColor' }));
        defs.append(marker);
        stageSvg.append(defs);

        const particlePaths = [];
        for (const edge of topology.edges) {
            const fromPos = positions[edge.from];
            const toPos = positions[edge.to];
            if (!fromPos || !toPos) continue;
            const x1 = fromPos.x + NODE_W;
            const y1 = fromPos.y + NODE_H / 2;
            const x2 = toPos.x;
            const y2 = toPos.y + NODE_H / 2;
            const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            const isBottleneckEdge = lastPreview?.bottleneckNodeId && (edge.from === lastPreview.bottleneckNodeId || edge.to === lastPreview.bottleneckNodeId);
            const path = svgEl('path', {
                d,
                class: `cn-sd-edge${isBottleneckEdge && activeVerdict && activeVerdict !== 'AC' ? ' hot' : ''}`,
                'marker-end': 'url(#cn-sd-arrow)',
                'data-edge': `${edge.from}->${edge.to}`,
            });
            path.addEventListener('click', () => {
                toggleEdge(edge.from, edge.to);
            });
            stageSvg.append(path);
            particlePaths.push({ path, hot: isBottleneckEdge && activeVerdict && activeVerdict !== 'AC' });
        }

        if (lastPreview && particlePaths.length > 0) {
            const particles = particlePaths.map(({ path, hot }, idx) => {
                const circle = svgEl('circle', {
                    r: hot ? 4.5 : 3.5,
                    class: `cn-sd-particle${hot ? ' hot' : ''}`,
                });
                stageSvg.append(circle);
                return { path, circle, phase: (idx * 0.23) % 1 };
            });
            let lastTs = performance.now();
            const step = (now) => {
                if (!root.isConnected) return;
                const dt = Math.min(0.05, (now - lastTs) / 1000);
                lastTs = now;
                for (const p of particles) {
                    p.phase = (p.phase + dt * 0.55) % 1;
                    try {
                        const len = p.path.getTotalLength();
                        const pt = p.path.getPointAtLength(p.phase * len);
                        p.circle.setAttribute('cx', pt.x.toFixed(1));
                        p.circle.setAttribute('cy', pt.y.toFixed(1));
                    } catch {}
                }
                animFrame = requestAnimationFrame(step);
            };
            animFrame = requestAnimationFrame(step);
        }
    }

    function renderCanvas() {
        wiringBanner.hidden = !wiringFromId;
        if (wiringFromId) {
            wiringBanner.textContent = t(
                `Đang nối từ "${wiringFromId}" — nhấp cổng Input (trái) của nút đích để nối/ngắt, hoặc nhấp lại cổng Output để hủy.`,
                `Wiring from "${wiringFromId}" — click a target node's Input port (left) to wire/unwire, or click Output again to cancel.`,
            );
        }

        const nodeCards = topology.nodes.map((node) => {
            const def = CATALOG_BY_TYPE[node.type] || { icon: '⚙', title: node.type, viTitle: node.type };
            const pos = positions[node.id] || { x: 40, y: 40 };
            const isSelected = node.id === selectedNodeId;
            const isBottleneck = lastPreview?.bottleneckNodeId === node.id;
            const isCrashed = isBottleneck && activeVerdict && activeVerdict !== 'AC';
            const cost = nodeMonthlyCost(node);
            const tierLabel = def.tiers?.[node.tier || 't1_starter']?.label || 'Starter';
            const replicas = node.replicas ?? 1;

            const inPort = el('button', {
                type: 'button',
                class: `cn-sd-port in${wiringFromId && wiringFromId !== node.id ? ' ready' : ''}`,
                'data-port': 'in',
                'data-node': node.id,
                title: t('Cổng nhận lưu lượng (Input)', 'Input port'),
                'aria-label': `Input port ${node.id}`,
                onclick: (ev) => {
                    ev.stopPropagation();
                    if (wiringFromId && wiringFromId !== node.id) {
                        toggleEdge(wiringFromId, node.id);
                    }
                },
            });

            const outPort = el('button', {
                type: 'button',
                class: `cn-sd-port out${wiringFromId === node.id ? ' active' : ''}`,
                'data-port': 'out',
                'data-node': node.id,
                title: t('Cổng xuất lưu lượng (Output)', 'Output port'),
                'aria-label': `Output port ${node.id}`,
                onclick: (ev) => {
                    ev.stopPropagation();
                    wiringFromId = wiringFromId === node.id ? null : node.id;
                    renderCanvas();
                },
            });

            const card = el('div', {
                class: `cn-sd-node${isSelected ? ' selected' : ''}${isCrashed ? ' bottleneck' : isBottleneck && activeVerdict === 'AC' ? ' healthy' : ''}`,
                style: `left:${(pos.x / CANVAS_W) * 100}%;top:${(pos.y / CANVAS_H) * 100}%;width:${(NODE_W / CANVAS_W) * 100}%;height:${(NODE_H / CANVAS_H) * 100}%`,
                'data-node-id': node.id,
                'data-node-type': node.type,
            }, [
                inPort,
                el('div', { class: 'cn-sd-node-head' }, [
                    el('span', { class: 'cn-sd-node-icon', text: def.icon, 'aria-hidden': 'true' }),
                    el('span', { class: 'cn-sd-node-title', text: node.id }),
                    isCrashed ? el('span', { class: 'cn-sd-crash-pill', text: 'CRASH' }) : null,
                ]),
                el('div', { class: 'cn-sd-node-meta' }, [
                    el('span', { text: `${tierLabel} ×${replicas}` }),
                    el('span', { text: cost > 0 ? `$${cost}` : 'Free' }),
                ]),
                outPort,
            ]);

            card.addEventListener('pointerdown', (ev) => {
                if (ev.target.closest('button')) return;
                selectedNodeId = node.id;
                const rect = stage.getBoundingClientRect();
                const startX = ev.clientX;
                const startY = ev.clientY;
                const origX = pos.x;
                const origY = pos.y;
                let moved = false;

                const onMove = (moveEv) => {
                    const dxPx = moveEv.clientX - startX;
                    const dyPx = moveEv.clientY - startY;
                    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) moved = true;
                    const scaleX = CANVAS_W / Math.max(1, rect.width);
                    const scaleY = CANVAS_H / Math.max(1, rect.height);
                    const nx = Math.max(8, Math.min(CANVAS_W - NODE_W - 8, Math.round(origX + dxPx * scaleX)));
                    const ny = Math.max(8, Math.min(CANVAS_H - NODE_H - 8, Math.round(origY + dyPx * scaleY)));
                    positions[node.id] = { x: nx, y: ny };
                    card.style.left = `${(nx / CANVAS_W) * 100}%`;
                    card.style.top = `${(ny / CANVAS_H) * 100}%`;
                    renderEdges();
                };

                const onUp = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                    if (moved) persistLayout();
                    renderAll();
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            });

            return card;
        });

        nodesLayer.replaceChildren(...nodeCards);
        renderEdges();
    }

    function renderInspector() {
        const node = topology.nodes.find((n) => n.id === selectedNodeId);
        if (!node) {
            inspector.replaceChildren(
                el('div', { class: 'cn-sd-inspector-empty' }, [
                    el('h3', { text: t('Thanh cấu hình nút', 'Node Inspector') }),
                    el('p', { text: t('Nhấp một nút trên sơ đồ để chỉnh tier, replicas và thông số.', 'Click a node on the canvas to configure its tier, replicas, and reliability settings.') }),
                ]),
            );
            return;
        }
        const def = CATALOG_BY_TYPE[node.type];
        const cfg = node.config || (node.config = {});
        const tier = node.tier || 't1_starter';
        const replicas = node.replicas ?? 1;
        const cost = nodeMonthlyCost(node);
        const capRps = (def?.tiers?.[tier]?.capacityRps || 0) * replicas;

        const mutate = () => {
            emitChange();
            renderCanvas();
            renderInspector();
        };

        const tierSelect = el('select', {
            class: 'cn-select',
            'aria-label': t('Cấu hình tier', 'Node tier'),
            onchange: (e) => {
                node.tier = e.target.value;
                mutate();
            },
        }, ['t1_starter', 't2_standard', 't3_scale', 't4_enterprise'].map((tid) => {
            const specTier = def.tiers[tid];
            return el('option', {
                value: tid,
                selected: tier === tid,
                text: `${specTier.label} ($${specTier.monthlyCostUsd}/mo · ${specTier.capacityRps.toLocaleString()} RPS)`,
            });
        }));

        const minusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Giảm replica', 'Decrease replicas'),
            text: '−',
            disabled: replicas <= 1 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.max(1, replicas - 1);
                mutate();
            },
        });
        const plusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Tăng replica', 'Increase replicas'),
            text: '+',
            disabled: replicas >= 32 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.min(32, replicas + 1);
                mutate();
            },
        });
        const replicaControl = el('div', { class: 'cn-sd-stepper' }, [
            minusBtn,
            el('span', { class: 'cn-sd-stepper-val', text: String(replicas), 'data-testid': 'replica-count' }),
            plusBtn,
        ]);

        const controls = [
            el('div', { class: 'cn-sd-insp-head' }, [
                el('div', {}, [
                    el('h3', { text: `${def.icon} ${node.id}` }),
                    el('span', { class: 'cn-result-meta', text: `${t(def.viTitle, def.title)} · $${cost}/mo · ${capRps.toLocaleString()} RPS` }),
                ]),
                el('button', {
                    type: 'button',
                    class: 'cn-button small danger',
                    text: t('Xóa nút', 'Delete'),
                    disabled: node.type === 'client_ingress' && topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1,
                    onclick: () => deleteNode(node.id),
                }),
            ]),
            el('label', { class: 'cn-sd-field' }, [
                el('span', { text: t('Cấp tài nguyên (Tier)', 'Instance Tier') }),
                tierSelect,
            ]),
            node.type !== 'client_ingress'
                ? el('div', { class: 'cn-sd-field' }, [
                      el('span', { text: t('Số bản sao (Replicas 1..32)', 'Replicas (1..32)') }),
                      replicaControl,
                  ])
                : null,
        ];

        const addToggle = (label, key, defaultVal = false) => {
            const checked = cfg[key] ?? defaultVal;
            const input = el('input', {
                type: 'checkbox',
                checked,
                'aria-label': label,
                onchange: () => {
                    cfg[key] = input.checked;
                    mutate();
                },
            });
            controls.push(
                el('label', { class: 'cn-sd-toggle' }, [input, el('span', { text: label })]),
            );
        };

        const addRange = (label, key, min, max, step, defaultVal, format = (v) => String(v)) => {
            const val = cfg[key] ?? defaultVal;
            const readout = el('strong', { text: format(val) });
            const input = el('input', {
                type: 'range',
                min: String(min),
                max: String(max),
                step: String(step),
                value: String(val),
                'aria-label': label,
                oninput: () => {
                    const num = Number(input.value);
                    cfg[key] = num;
                    readout.textContent = format(num);
                    emitChange();
                    renderCanvas();
                },
            });
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { class: 'cn-sd-range-head' }, [el('span', { text: label }), readout]),
                    input,
                ]),
            );
        };

        const addSelect = (label, key, options, defaultVal, parse = (v) => v) => {
            const val = String(cfg[key] ?? defaultVal);
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { text: label }),
                    el('select', {
                        class: 'cn-select',
                        'aria-label': label,
                        onchange: (e) => {
                            cfg[key] = parse(e.target.value);
                            mutate();
                        },
                    }, options.map(([k, txt]) => el('option', { value: String(k), text: txt, selected: String(k) === val }))),
                ]),
            );
        };

        if (node.type === 'app_server' || node.type === 'worker_pool') {
            addRange('dbPoolSize', 'dbPoolSize', 2, 160, 2, node.type === 'app_server' ? 20 : 10);
            addSelect(
                'retryPolicy',
                'retryPolicy',
                [
                    ['none', 'none (no retry)'],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', 'immediate (storm risk)'],
                ],
                node.type === 'app_server' ? 'none' : 'exponential_backoff',
            );
            addToggle('circuitBreaker', 'circuitBreaker', false);
        }
        if (node.type === 'redis_cache') {
            addToggle('singleflightLock (anti-stampede)', 'singleflightLock', false);
            addToggle('semanticCache (+$45/mo)', 'semanticCache', false);
            addRange('ttlSeconds', 'ttlSeconds', 10, 600, 10, 60, (v) => `${v}s`);
        }
        if (node.type === 'sharded_db') {
            addSelect(
                'shardCount',
                'shardCount',
                [
                    [2, '2 shards'],
                    [4, '4 shards'],
                    [8, '8 shards'],
                    [16, '16 shards'],
                ],
                4,
                Number,
            );
            addSelect(
                'shardKeyQuality',
                'shardKeyQuality',
                [
                    ['balanced', 'balanced'],
                    ['poor_hot_key', 'poor_hot_key'],
                ],
                'balanced',
            );
        }
        if (node.type === 'llm_router') {
            addToggle('tieredRouting (small + frontier)', 'tieredRouting', false);
            addRange('maxTokensPerReq', 'maxTokensPerReq', 300, 4000, 100, 1500);
            addSelect(
                'retryPolicy',
                'retryPolicy',
                [
                    ['none', 'none'],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', 'immediate'],
                ],
                'exponential_backoff',
            );
            addToggle('circuitBreaker', 'circuitBreaker', true);
        }
        if (node.type === 'dns_cdn') {
            addRange('staticOffloadRatio', 'staticOffloadRatio', 0.5, 0.98, 0.02, 0.92, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'guardrail_waf') {
            addRange('botBlockRatio', 'botBlockRatio', 0.5, 0.99, 0.01, 0.94, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'api_gateway') {
            addRange('rateLimitRps (0 = off)', 'rateLimitRps', 0, 50000, 250, 0);
        }
        if (node.type === 'message_queue') {
            addRange('queueMaxDepth', 'queueMaxDepth', 5000, 200000, 5000, 50000);
        }
        if (node.type === 'read_replica') {
            addRange('readReplicaRatio', 'readReplicaRatio', 0.2, 0.95, 0.05, 0.85, (v) => `${Math.round(v * 100)}%`);
        }
        if (def.supportsMultiAz) {
            addToggle('standbyMultiAz (HA failover)', 'standbyMultiAz', false);
        }

        const connected = topology.edges.filter((e) => e.from === node.id || e.to === node.id);
        controls.push(
            el('div', { class: 'cn-sd-edge-list' }, [
                el('span', { class: 'cn-sd-palette-label', text: t('Kết nối (Edges)', 'Connected Edges') }),
                connected.length
                    ? el('ul', {}, connected.map((e) =>
                          el('li', {}, [
                              el('span', { text: `${e.from} → ${e.to}` }),
                              el('button', {
                                  type: 'button',
                                  class: 'cn-button small',
                                  text: '×',
                                  'aria-label': `Unwire ${e.from} to ${e.to}`,
                                  onclick: () => toggleEdge(e.from, e.to),
                              }),
                          ]),
                      ))
                    : el('p', { class: 'cn-result-meta', text: t('Chưa nối cạnh nào.', 'No edges wired yet.') }),
            ]),
        );

        inspector.replaceChildren(...controls.filter(Boolean));
    }

    function renderAll() {
        updateBudget(lastPreview?.monthlyCostUsd);
        renderCanvas();
        renderInspector();
    }

    function kpiItem(label, value) {
        return el('div', { class: 'cn-sd-kpi' }, [
            el('span', { text: label }),
            el('strong', { text: value }),
        ]);
    }

    function renderSimulationResult(container, record) {
        const preview = record.systemDesignPreview;
        lastPreview = preview || null;
        activeVerdict = record.verdict || null;
        renderCanvas();
        renderInspector();
        updateBudget(preview?.monthlyCostUsd);

        if (!preview) {
            container.replaceChildren(
                el('div', { class: 'cn-result-title' }, [
                    el('span', { class: `cn-verdict ${record.verdict || ''}`, text: record.verdict || record.lifecycle }),
                    el('span', { class: 'cn-result-meta', text: record.reasonCode || '' }),
                ]),
            );
            return;
        }

        const nodes = [];
        const isSurvived = record.verdict === 'AC' || preview.sloMet === true;
        if (record.lifecycle === 'finished') {
            if (isSurvived) {
                const stars = preview.stars ?? record.stars ?? 1;
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner survived' }, [
                        el('div', { class: 'cn-sd-stamp survived', text: `SURVIVED · ${starGlyphs(stars)}` }),
                        el('div', {}, [
                            el('strong', {
                                text: stars === 3
                                    ? t('Đạt chuẩn Gold Budget!', 'Gold Budget Achieved!')
                                    : stars === 2
                                      ? t('Đạt chuẩn Silver Budget!', 'Silver Budget Achieved!')
                                      : t('Vượt qua mọi đợt tải!', 'All Traffic Waves Survived!'),
                            }),
                            el('p', {
                                class: 'cn-result-meta',
                                text: `$${preview.monthlyCostUsd ?? computeTopologyCost(topology)}/mo · ${record.purpose === 'run' ? 'Run (public wave)' : 'Submit (full suite)'}`,
                            }),
                        ]),
                    ]),
                );
            } else {
                const reason = record.reasonCode || preview.waves?.find((w) => !w.passed)?.reasonCode || 'SLA_LATENCY_EXCEEDED';
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner crashed' }, [
                        el('div', { class: 'cn-sd-stamp crashed', text: 'CRASHED' }),
                        el('div', {}, [
                            el('strong', { text: reason }),
                            el('p', { text: diagnoseSysDesignReason(reason, getLocale()) }),
                            preview.bottleneckNodeId
                                ? el('button', {
                                      type: 'button',
                                      class: 'cn-button small danger',
                                      text: `${t('Nút sập đầu tiên:', 'First-Failing Node:')} ${preview.bottleneckNodeId}`,
                                      onclick: () => {
                                          selectedNodeId = preview.bottleneckNodeId;
                                          renderCanvas();
                                          renderInspector();
                                      },
                                  })
                                : null,
                        ]),
                    ]),
                );
            }
        }

        const summary = preview.summary || {};
        nodes.push(
            el('div', { class: 'cn-sd-kpis' }, [
                kpiItem('p95', `${summary.p95LatencyMs ?? 0} ms`),
                kpiItem('p99', `${summary.p99LatencyMs ?? 0} ms`),
                kpiItem(t('Khả dụng', 'Avail'), `${((summary.availability ?? 1) * 100).toFixed(2)}%`),
                kpiItem('Throughput', `${Math.round(summary.throughputRps ?? 0)} RPS`),
                kpiItem('Cache Hit', `${Math.round((summary.cacheHitRate ?? 0) * 100)}%`),
                kpiItem(t('Chi phí', 'Cost'), `$${preview.monthlyCostUsd ?? computeTopologyCost(topology)}/mo`),
            ]),
        );

        const ticks = Array.isArray(preview.timeline) ? preview.timeline : [];
        if (ticks.length > 0) {
            let curIdx = ticks.length - 1;
            let playing = false;
            let playTimer = null;

            const tickReadout = el('div', { class: 'cn-sd-tick-readout' });
            const slider = el('input', {
                type: 'range',
                min: '0',
                max: String(ticks.length - 1),
                value: String(curIdx),
                class: 'cn-sd-scrubber',
                'aria-label': t('Thanh tua thời gian mô phỏng', 'Simulation timeline scrubber'),
            });
            const playBtn = el('button', {
                type: 'button',
                class: 'cn-button small',
                text: '▶ Play',
            });

            const sparkWrap = el('div', { class: 'cn-sd-sparklines' });
            const chartConfigs = [
                {
                    title: t('Lưu lượng (RPS)', 'Throughput (RPS)'),
                    color: '#3b82f6',
                    val: (tk) => tk.deliveredRps ?? tk.rps ?? 0,
                    max: Math.max(10, ...ticks.map((tk) => Math.max(tk.rps ?? 0, tk.deliveredRps ?? 0))),
                    unit: 'RPS',
                },
                {
                    title: 'p95 Latency (ms)',
                    color: '#f59e0b',
                    val: (tk) => tk.p95LatencyMs ?? 0,
                    max: Math.max(sla.maxP95Ms || 100, ...ticks.map((tk) => tk.p95LatencyMs ?? 0)),
                    threshold: sla.maxP95Ms,
                    unit: 'ms',
                },
                {
                    title: t('Khả dụng (%)', 'Availability (%)'),
                    color: '#10b981',
                    val: (tk) => (1 - (tk.errorRate ?? 0)) * 100,
                    max: 100,
                    threshold: minAvail * 100,
                    unit: '%',
                },
            ];

            const cursors = [];
            for (const cfg of chartConfigs) {
                const w = 220;
                const h = 62;
                const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'cn-sd-spark' });
                const pts = ticks.map((tk, i) => {
                    const x = ticks.length === 1 ? w / 2 : (i / (ticks.length - 1)) * (w - 8) + 4;
                    const norm = Math.max(0, Math.min(1, cfg.val(tk) / Math.max(1, cfg.max)));
                    const y = h - 6 - norm * (h - 14);
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                });
                if (Number.isFinite(cfg.threshold)) {
                    const ty = h - 6 - Math.max(0, Math.min(1, cfg.threshold / Math.max(1, cfg.max))) * (h - 14);
                    svg.append(svgEl('line', {
                        x1: 0,
                        y1: ty.toFixed(1),
                        x2: w,
                        y2: ty.toFixed(1),
                        stroke: '#ef4444',
                        'stroke-dasharray': '3,3',
                        'stroke-width': '1',
                    }));
                }
                svg.append(svgEl('polyline', {
                    fill: 'none',
                    stroke: cfg.color,
                    'stroke-width': '2',
                    points: pts.join(' '),
                }));
                const cursor = svgEl('line', { x1: 0, y1: 0, x2: 0, y2: h, stroke: 'currentColor', 'stroke-width': '1.5', opacity: '0.6' });
                svg.append(cursor);
                cursors.push(cursor);
                const latest = ticks[curIdx];
                const valText = el('small', { text: `${cfg.val(latest).toFixed(1)} ${cfg.unit}` });
                sparkWrap.append(
                    el('div', { class: 'cn-sd-spark-card' }, [
                        el('div', { class: 'cn-sd-spark-head' }, [el('span', { text: cfg.title }), valText]),
                        svg,
                    ]),
                );
                cfg.valText = valText;
            }

            const syncTick = (idx) => {
                curIdx = Math.max(0, Math.min(ticks.length - 1, idx));
                slider.value = String(curIdx);
                const tk = ticks[curIdx];
                const x = ticks.length === 1 ? 110 : (curIdx / (ticks.length - 1)) * 212 + 4;
                cursors.forEach((c) => {
                    c.setAttribute('x1', x.toFixed(1));
                    c.setAttribute('x2', x.toFixed(1));
                });
                chartConfigs.forEach((cfg) => {
                    cfg.valText.textContent = `${cfg.val(tk).toFixed(1)} ${cfg.unit}`;
                });
                tickReadout.textContent = `Tick ${tk.tick} (${tk.waveId || 'wave'}) · RPS ${Math.round(tk.deliveredRps ?? 0)}/${Math.round(tk.rps ?? 0)} · p95 ${tk.p95LatencyMs ?? 0}ms · Err ${((tk.errorRate ?? 0) * 100).toFixed(1)}%${tk.circuitOpen ? ' · CIRCUIT OPEN' : ''}`;
            };

            slider.addEventListener('input', () => syncTick(Number(slider.value)));
            playBtn.addEventListener('click', () => {
                playing = !playing;
                playBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
                clearInterval(playTimer);
                if (playing) {
                    if (curIdx >= ticks.length - 1) curIdx = -1;
                    playTimer = setInterval(() => {
                        if (!container.isConnected) {
                            clearInterval(playTimer);
                            return;
                        }
                        if (curIdx >= ticks.length - 1) {
                            playing = false;
                            playBtn.textContent = '▶ Play';
                            clearInterval(playTimer);
                            return;
                        }
                        syncTick(curIdx + 1);
                    }, 220);
                }
            });
            syncTick(curIdx);

            nodes.push(
                el('div', { class: 'cn-sd-player' }, [
                    el('div', { class: 'cn-sd-player-bar' }, [playBtn, slider]),
                    tickReadout,
                    sparkWrap,
                ]),
            );
        }

        const waves = Array.isArray(preview.waves) ? preview.waves : [];
        if (waves.length > 0) {
            nodes.push(
                el('div', { class: 'cn-sd-waves' }, [
                    el('h4', { text: t('Chi tiết từng đợt tải (Waves)', 'Traffic Wave Breakdown') }),
                    el('div', { class: 'cn-table-wrap' }, [
                        el('table', { class: 'cn-table' }, [
                            el('thead', {}, [
                                el('tr', {}, [
                                    el('th', { text: 'Wave' }),
                                    el('th', { text: t('Trạng thái', 'Status') }),
                                    el('th', { text: 'p95' }),
                                    el('th', { text: 'Avail' }),
                                    el('th', { text: t('Nguyên nhân', 'Reason') }),
                                ]),
                            ]),
                            el('tbody', {}, waves.map((w) =>
                                el('tr', {}, [
                                    el('td', { text: w.title || w.waveId }),
                                    el('td', {}, [
                                        el('span', {
                                            class: `cn-verdict ${w.passed ? 'AC' : 'WA'}`,
                                            text: w.passed ? 'PASS' : 'FAIL',
                                        }),
                                    ]),
                                    el('td', { text: w.p95LatencyMs !== undefined ? `${w.p95LatencyMs} ms` : '—' }),
                                    el('td', { text: w.availability !== undefined ? `${(w.availability * 100).toFixed(2)}%` : '—' }),
                                    el('td', { text: w.reasonCode || '—' }),
                                ]),
                            )),
                        ]),
                    ]),
                ]),
            );
        }

        container.replaceChildren(...nodes);
    }

    root.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target !== jsonEditor) {
            e.preventDefault();
            if (e.shiftKey) onSubmit?.();
            else onRun?.();
        }
    });

    renderAll();

    return {
        root,
        getValue: () => stringifyJson(topology, 2),
        setValue: (raw) => {
            try {
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                topology = normalizeTopology(parsed);
            } catch {
                topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
            }
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            lastPreview = null;
            activeVerdict = null;
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            renderAll();
        },
        layout: () => renderCanvas(),
        renderSimulationResult,
    };
}

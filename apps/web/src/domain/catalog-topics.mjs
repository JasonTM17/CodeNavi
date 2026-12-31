import { problemTrack } from '../core/state/state.mjs';

/**
 * Structured 28Tech-OJ-style curriculum topic taxonomy for the CodeNavi catalog.
 *
 * Pure ESM: no DOM globals, no `node:*` imports, no network/storage access.
 * Each problem deterministically maps to one primary topic so dropdown counts,
 * grouped sections, and filtered row totals stay strictly 1-to-1.
 */

export const TRACK_GROUP_LABELS = Object.freeze({
    algorithm: Object.freeze({ vi: 'Thuật toán', en: 'Algorithms' }),
    sql: Object.freeze({ vi: 'Cơ sở dữ liệu SQL', en: 'SQL Databases' }),
    system_design: Object.freeze({ vi: 'System Design', en: 'System Design' }),
    design_pattern: Object.freeze({ vi: 'Design Patterns', en: 'Design Patterns' }),
});

export const UNCATEGORIZED_TOPIC = Object.freeze({
    id: 'uncategorized',
    track: '',
    vi: 'Chưa phân loại',
    en: 'Uncategorized',
    tags: Object.freeze([]),
});

export const CATALOG_TOPICS = Object.freeze([
    // Algorithms (32 seeded problems -> 7 balanced topics)
    Object.freeze({
        id: 'algo-array-string',
        track: 'algorithm',
        vi: 'Mảng, Chuỗi & Hai con trỏ',
        en: 'Arrays, Strings & Two Pointers',
        tags: Object.freeze(['array', 'string', 'two-pointers', 'sliding-window', 'hash-map', 'prefix']),
    }),
    Object.freeze({
        id: 'algo-binary-search-sort',
        track: 'algorithm',
        vi: 'Tìm kiếm nhị phân & Sắp xếp',
        en: 'Binary Search & Sorting',
        tags: Object.freeze(['binary-search', 'intervals', 'sweep-line', 'sorting', 'patience-sorting']),
    }),
    Object.freeze({
        id: 'algo-stack-queue',
        track: 'algorithm',
        vi: 'Ngăn xếp, Hàng đợi & Danh sách liên kết',
        en: 'Stack, Queue & Linked List',
        tags: Object.freeze(['stack', 'monotonic-stack', 'queue', 'monotonic-queue', 'linked-list', 'pointers']),
    }),
    Object.freeze({
        id: 'algo-tree',
        track: 'algorithm',
        vi: 'Cây Nhị Phân & Duyệt Cây',
        en: 'Binary Trees & Tree Traversal',
        tags: Object.freeze(['tree']),
    }),
    Object.freeze({
        id: 'algo-graph',
        track: 'algorithm',
        vi: 'Đồ thị, Đường đi ngắn nhất & DSU',
        en: 'Graphs, Shortest Path & DSU',
        tags: Object.freeze(['graph', 'dijkstra', 'topological-sort', 'union-find', 'dsu']),
    }),
    Object.freeze({
        id: 'algo-dp',
        track: 'algorithm',
        vi: 'Quy hoạch động (Dynamic Programming)',
        en: 'Dynamic Programming',
        tags: Object.freeze(['dynamic-programming', 'knapsack', 'unbounded-knapsack']),
    }),
    Object.freeze({
        id: 'algo-class-design',
        track: 'algorithm',
        vi: 'Thiết kế lớp & Cấu trúc dữ liệu',
        en: 'Class & Data Structure Design',
        tags: Object.freeze(['class', 'cache', 'rate-limiter', 'time-window', 'systems']),
    }),

    // SQL (32 seeded problems -> 5 balanced topics)
    Object.freeze({
        id: 'sql-basic-agg',
        track: 'sql',
        vi: 'Truy vấn cơ bản & Tổng hợp (GROUP BY)',
        en: 'Filtering & Aggregation (GROUP BY)',
        tags: Object.freeze(['filter', 'projection', 'aggregate', 'count', 'group-by', 'having', 'distinct', 'ratio', 'pivot', 'conditional-aggregation', 'case-when', 'dates']),
    }),
    Object.freeze({
        id: 'sql-joins-subquery',
        track: 'sql',
        vi: 'JOIN, Subquery & Đối soát',
        en: 'JOINs, Subqueries & Reconciliation',
        tags: Object.freeze(['anti-join', 'not-exists', 'subquery', 'self-join', 'outer-join', 'division', 'reconciliation']),
    }),
    Object.freeze({
        id: 'sql-window',
        track: 'sql',
        vi: 'Hàm cửa sổ (Window Functions)',
        en: 'Window Functions',
        tags: Object.freeze(['window', 'dense-rank', 'row-number', 'lag', 'first-value', 'top-n', 'rows-frame', 'median']),
    }),
    Object.freeze({
        id: 'sql-timeseries',
        track: 'sql',
        vi: 'Chuỗi thời gian, Cohort & Phân tích',
        en: 'Time Series, Cohorts & Analytics',
        tags: Object.freeze(['gaps-and-islands', 'sessionization', 'rolling-window', 'cohort', 'retention', 'yoy', 'missing-month', 'sla']),
    }),
    Object.freeze({
        id: 'sql-recursive-set',
        track: 'sql',
        vi: 'CTE đệ quy & Tập hợp',
        en: 'Recursive CTEs & Set Operations',
        tags: Object.freeze(['recursive-cte', 'bounded-recursion', 'bom', 'union-all']),
    }),

    // System Design (20 seeded problems -> 4 worlds)
    Object.freeze({
        id: 'sd-world-1',
        track: 'system_design',
        vi: 'CDN, Cache & Tối ưu băng thông',
        en: 'CDN, Caching & Bandwidth',
        tags: Object.freeze(['world-1', 'cdn', 'cache-stampede', 'object-storage']),
    }),
    Object.freeze({
        id: 'sd-world-2',
        track: 'system_design',
        vi: 'Rate Limit, Queue & Bảo vệ DB',
        en: 'Rate Limiting, Queues & DB Protection',
        tags: Object.freeze(['world-2', 'rate-limit', 'rate-limiting', 'connection-pool', 'message-queue', 'outbox']),
    }),
    Object.freeze({
        id: 'sd-world-3',
        track: 'system_design',
        vi: 'Multi-AZ, Sharding & Độ sẵn sàng cao',
        en: 'Multi-AZ, Sharding & High Availability',
        tags: Object.freeze(['world-3', 'multi-az', 'multi-zone', 'sharding', 'failover', 'rolling-deploy']),
    }),
    Object.freeze({
        id: 'sd-world-4',
        track: 'system_design',
        vi: 'Hệ thống AI, RAG & Agent quy mô lớn',
        en: 'AI Systems, RAG & Agent Scale',
        tags: Object.freeze(['world-4', 'rag', 'vector-db', 'vector-search', 'llm-router', 'agent-harness', 'agent-loop-cost']),
    }),

    // Design Patterns (15 seeded problems -> 3 GoF + resilience families)
    Object.freeze({
        id: 'dp-creational',
        track: 'design_pattern',
        vi: 'Nhóm Khởi tạo (Creational)',
        en: 'Creational Patterns',
        tags: Object.freeze(['creational', 'factory-method', 'abstract-factory', 'builder', 'prototype']),
    }),
    Object.freeze({
        id: 'dp-structural',
        track: 'design_pattern',
        vi: 'Nhóm Cấu trúc (Structural)',
        en: 'Structural Patterns',
        tags: Object.freeze(['structural', 'adapter', 'decorator', 'proxy', 'composite', 'facade']),
    }),
    Object.freeze({
        id: 'dp-behavioral',
        track: 'design_pattern',
        vi: 'Nhóm Hành vi & Chịu lỗi (Behavioral)',
        en: 'Behavioral & Resilience Patterns',
        tags: Object.freeze(['behavioral', 'resilience', 'strategy', 'observer', 'command', 'state', 'chain-of-responsibility', 'circuit-breaker']),
    }),
]);

const TOPIC_BY_ID = new Map(CATALOG_TOPICS.map((topic) => [topic.id, topic]));
TOPIC_BY_ID.set(UNCATEGORIZED_TOPIC.id, UNCATEGORIZED_TOPIC);

// Specific-first match order inside each track so every problem gets its sharpest primary topic.
const PRIORITY_IDS_BY_TRACK = Object.freeze({
    algorithm: Object.freeze([
        'algo-tree',
        'algo-graph',
        'algo-class-design',
        'algo-dp',
        'algo-stack-queue',
        'algo-binary-search-sort',
        'algo-array-string',
    ]),
    sql: Object.freeze([
        'sql-recursive-set',
        'sql-timeseries',
        'sql-window',
        'sql-joins-subquery',
        'sql-basic-agg',
    ]),
    system_design: Object.freeze(['sd-world-1', 'sd-world-2', 'sd-world-3', 'sd-world-4']),
    design_pattern: Object.freeze(['dp-creational', 'dp-structural', 'dp-behavioral']),
});

function normalizedTags(problem) {
    const set = new Set();
    for (const raw of Array.isArray(problem?.tags) ? problem.tags : []) {
        const clean = String(raw || '').trim().toLowerCase();
        if (clean) set.add(clean);
    }
    return set;
}

export function getCatalogTopic(topicId) {
    return TOPIC_BY_ID.get(String(topicId || '').trim()) || null;
}

export function topicLabel(topic, locale = 'vi') {
    if (!topic) return '';
    return locale === 'en' ? topic.en : topic.vi;
}

export function classifyProblemTopicId(problem) {
    if (!problem || typeof problem !== 'object') return UNCATEGORIZED_TOPIC.id;
    const track = problemTrack(problem.mode);
    const tags = normalizedTags(problem);

    if (track === 'system_design') {
        const world = String(problem.world || '').trim().toLowerCase();
        if (world && TOPIC_BY_ID.has(`sd-${world}`)) return `sd-${world}`;
    }
    if (track === 'design_pattern') {
        const fam = String(problem.patternFamily || problem.designPattern?.family || '').trim().toLowerCase();
        if (fam === 'creational') return 'dp-creational';
        if (fam === 'structural') return 'dp-structural';
        if (fam === 'behavioral' || fam === 'resilience') return 'dp-behavioral';
    }

    const order = PRIORITY_IDS_BY_TRACK[track] || [];
    for (const id of order) {
        const topic = TOPIC_BY_ID.get(id);
        if (topic && topic.tags.some((tg) => tags.has(tg))) return id;
    }
    return UNCATEGORIZED_TOPIC.id;
}

export function matchesCatalogTopic(problem, topicId) {
    const clean = String(topicId || '').trim();
    if (!clean) return true;
    return classifyProblemTopicId(problem) === clean;
}

export function buildTopicSelectGroups(items, activeTrack = '', locale = 'vi') {
    const list = Array.isArray(items) ? items : [];
    const counts = new Map();
    for (const item of list) {
        if (activeTrack && problemTrack(item.mode) !== activeTrack) continue;
        const id = classifyProblemTopicId(item);
        counts.set(id, (counts.get(id) || 0) + 1);
    }

    const trackOrder = activeTrack ? [activeTrack] : ['algorithm', 'sql', 'system_design', 'design_pattern'];
    const groups = [];
    for (const tr of trackOrder) {
        const topics = CATALOG_TOPICS
            .filter((topic) => topic.track === tr)
            .map((topic) => ({
                id: topic.id,
                label: topicLabel(topic, locale),
                count: counts.get(topic.id) || 0,
            }))
            .filter((entry) => entry.count > 0);
        if (topics.length) {
            const groupMeta = TRACK_GROUP_LABELS[tr] || { vi: tr, en: tr };
            groups.push({
                track: tr,
                label: locale === 'en' ? groupMeta.en : groupMeta.vi,
                options: topics,
            });
        }
    }

    const uncategorizedCount = counts.get(UNCATEGORIZED_TOPIC.id) || 0;
    const totalCount = list.reduce(
        (acc, item) => acc + (!activeTrack || problemTrack(item.mode) === activeTrack ? 1 : 0),
        0,
    );
    return {
        totalCount,
        groups,
        uncategorized: uncategorizedCount > 0
            ? { id: UNCATEGORIZED_TOPIC.id, label: topicLabel(UNCATEGORIZED_TOPIC, locale), count: uncategorizedCount }
            : null,
    };
}

export function groupProblemsByTopic(items, activeTrack = '', locale = 'vi') {
    const list = Array.isArray(items) ? items : [];
    const byId = new Map();
    for (const item of list) {
        const id = classifyProblemTopicId(item);
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(item);
    }

    const ordered = [];
    for (const topic of CATALOG_TOPICS) {
        if (activeTrack && topic.track !== activeTrack) continue;
        const bucket = byId.get(topic.id);
        if (!bucket || !bucket.length) continue;
        const solvedCount = bucket.filter((p) => p.progress === 'solved').length;
        ordered.push({
            id: topic.id,
            track: topic.track,
            label: topicLabel(topic, locale),
            trackLabel: locale === 'en'
                ? (TRACK_GROUP_LABELS[topic.track]?.en || topic.track)
                : (TRACK_GROUP_LABELS[topic.track]?.vi || topic.track),
            items: bucket,
            solvedCount,
            totalCount: bucket.length,
        });
    }
    const uncat = byId.get(UNCATEGORIZED_TOPIC.id);
    if (uncat && uncat.length) {
        ordered.push({
            id: UNCATEGORIZED_TOPIC.id,
            track: '',
            label: topicLabel(UNCATEGORIZED_TOPIC, locale),
            trackLabel: '',
            items: uncat,
            solvedCount: uncat.filter((p) => p.progress === 'solved').length,
            totalCount: uncat.length,
        });
    }
    return ordered;
}

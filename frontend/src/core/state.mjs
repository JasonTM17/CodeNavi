// S1: single encapsulated client store. api.mjs re-exports this object as
// `clientState` for backward compatibility; prefer the helpers below.
const clientStore = {
    session: null,
    sessionInvalid: false,
    suppressDraftWrite: false,
    capabilities: [],
    editor: null,
    monacoInstance: null,
};

export function getClientState() {
    return clientStore;
}

export function setSession(session) {
    clientStore.session = session;
    return clientStore;
}

/** Atomic session invalidation (was inline in api.mjs freshSession). */
export function invalidateSession(session) {
    clientStore.sessionInvalid = true;
    clientStore.suppressDraftWrite = true;
    clientStore.capabilities = [];
    clientStore.session = session;
    try {
        clientStore.editor?.setValue('');
    } catch {}
    clientStore.editor = null;
    clientStore.monacoInstance = null;
    return clientStore;
}

export const TRACKS = Object.freeze([
    { id: '', vi: 'Tất cả', en: 'All', count: 67 },
    { id: 'algorithm', vi: 'Thuật toán', en: 'Algorithms', count: 20 },
    { id: 'sql', vi: 'SQL Lab', en: 'SQL Lab', count: 20 },
    { id: 'system_design', vi: 'System Design Crash Lab', en: 'System Design Crash Lab', count: 12 },
    { id: 'design_pattern', vi: 'Design Pattern Studio', en: 'Design Pattern Studio', count: 15 },
]);

export function problemTrack(mode) {
    if (mode === 'sql_query') return 'sql';
    if (mode === 'system_design') return 'system_design';
    if (mode === 'design_pattern') return 'design_pattern';
    return 'algorithm';
}

export function starGlyphs(stars) {
    const n = Number.isSafeInteger(stars) ? Math.max(0, Math.min(3, stars)) : 0;
    return '★'.repeat(n) + '☆'.repeat(3 - n);
}

export function filterCatalogItems(items, filters = {}) {
    const q = String(filters.q || '').trim().toLowerCase();
    const track = String(filters.track || '');
    const mode = String(filters.mode || '');
    const difficulty = String(filters.difficulty || '');
    const progress = String(filters.progress || '');
    const runtime = String(filters.runtime || '');
    const tag = String(filters.tag || '').trim().toLowerCase();

    return (Array.isArray(items) ? items : []).filter((p) => {
        if (track && problemTrack(p.mode) !== track) return false;
        if (mode && p.mode !== mode) return false;
        if (difficulty && p.difficulty !== difficulty) return false;
        if (progress && p.progress !== progress) return false;
        if (runtime && !(Array.isArray(p.runtimes) && p.runtimes.includes(runtime))) return false;
        if (q && !String(p.title || '').toLowerCase().includes(q)) return false;
        if (tag && !(Array.isArray(p.tags) && p.tags.some((t) => String(t).toLowerCase() === tag))) return false;
        return true;
    });
}

export const SYSDESIGN_COMPONENT_COSTS = Object.freeze({
    client_ingress: { t1_starter: 0, t2_standard: 0, t3_scale: 0, t4_enterprise: 0 },
    dns_cdn: { t1_starter: 20, t2_standard: 55, t3_scale: 140, t4_enterprise: 320 },
    guardrail_waf: { t1_starter: 25, t2_standard: 70, t3_scale: 160, t4_enterprise: 380 },
    api_gateway: { t1_starter: 25, t2_standard: 65, t3_scale: 160, t4_enterprise: 380 },
    load_balancer: { t1_starter: 18, t2_standard: 45, t3_scale: 110, t4_enterprise: 260 },
    app_server: { t1_starter: 30, t2_standard: 75, t3_scale: 180, t4_enterprise: 420 },
    worker_pool: { t1_starter: 25, t2_standard: 65, t3_scale: 150, t4_enterprise: 340 },
    pgbouncer_pooler: { t1_starter: 15, t2_standard: 35, t3_scale: 80, t4_enterprise: 180 },
    redis_cache: { t1_starter: 25, t2_standard: 70, t3_scale: 170, t4_enterprise: 390 },
    message_queue: { t1_starter: 25, t2_standard: 65, t3_scale: 150, t4_enterprise: 340 },
    primary_db: { t1_starter: 40, t2_standard: 110, t3_scale: 260, t4_enterprise: 620 },
    read_replica: { t1_starter: 35, t2_standard: 90, t3_scale: 210, t4_enterprise: 480 },
    sharded_db: { t1_starter: 55, t2_standard: 130, t3_scale: 290, t4_enterprise: 650 },
    search_index: { t1_starter: 35, t2_standard: 90, t3_scale: 210, t4_enterprise: 490 },
    object_storage: { t1_starter: 12, t2_standard: 30, t3_scale: 75, t4_enterprise: 180 },
    vector_db: { t1_starter: 45, t2_standard: 110, t3_scale: 260, t4_enterprise: 580 },
    llm_router: { t1_starter: 40, t2_standard: 95, t3_scale: 220, t4_enterprise: 480 },
});

export function nodeMonthlyCost(node) {
    if (!node || typeof node !== 'object') return 0;
    const tierMap = SYSDESIGN_COMPONENT_COSTS[node.type];
    if (!tierMap) return 0;
    const tier = tierMap[node.tier] !== undefined ? node.tier : 't1_starter';
    const unitCost = tierMap[tier];
    const replicas = Number.isFinite(node.replicas) && node.replicas >= 1 ? Math.floor(node.replicas) : 1;
    const cfg = node.config && typeof node.config === 'object' ? node.config : {};
    let base = unitCost * replicas;
    if (node.type === 'sharded_db') {
        const shards = Number.isFinite(cfg.shardCount) ? Math.max(1, Math.floor(cfg.shardCount)) : 4;
        base = unitCost * shards * replicas;
    }
    if (cfg.standbyMultiAz) {
        const mult = node.type === 'primary_db' || node.type === 'sharded_db' ? 0.9 : 0.65;
        base += unitCost * replicas * mult;
    }
    if (node.type === 'redis_cache' && cfg.semanticCache) {
        base += 45;
    }
    return Math.round(base * 1000) / 1000;
}

export function computeTopologyCost(topology) {
    if (!topology || !Array.isArray(topology.nodes)) return 0;
    const total = topology.nodes.reduce((sum, node) => sum + nodeMonthlyCost(node), 0);
    return Math.round(total * 1000) / 1000;
}

export function normalizeTopology(topology) {
    const nodes = (Array.isArray(topology?.nodes) ? topology.nodes : []).map((n) => {
        const out = { id: String(n.id), type: String(n.type) };
        if (n.tier) out.tier = String(n.tier);
        if (Number.isInteger(n.replicas) && n.replicas >= 1) out.replicas = n.replicas;
        if (n.config && typeof n.config === 'object' && Object.keys(n.config).length > 0) {
            const cleanConfig = {};
            for (const [k, v] of Object.entries(n.config)) {
                if (v !== undefined) cleanConfig[k] = v;
            }
            if (Object.keys(cleanConfig).length > 0) out.config = cleanConfig;
        }
        return out;
    });
    const edges = (Array.isArray(topology?.edges) ? topology.edges : []).map((e) => {
        const out = { from: String(e.from), to: String(e.to) };
        if (e.kind) out.kind = String(e.kind);
        if (Number.isFinite(e.weight)) out.weight = e.weight;
        return out;
    });
    return { nodes, edges };
}

export function autoLayoutTopology(topology, width = 820, height = 420) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges : [];
    const adj = new Map(nodes.map((n) => [n.id, []]));
    for (const e of edges) {
        if (adj.has(e.from) && adj.has(e.to)) adj.get(e.from).push(e.to);
    }
    const depth = new Map();
    const queue = [];
    for (const n of nodes) {
        if (n.type === 'client_ingress') {
            depth.set(n.id, 0);
            queue.push(n.id);
        }
    }
    while (queue.length) {
        const cur = queue.shift();
        const nextDepth = (depth.get(cur) ?? 0) + 1;
        for (const nxt of adj.get(cur) || []) {
            if (!depth.has(nxt) || nextDepth > depth.get(nxt)) {
                if (nextDepth <= nodes.length) {
                    depth.set(nxt, nextDepth);
                    queue.push(nxt);
                }
            }
        }
    }
    const defaultCol = {
        client_ingress: 0,
        dns_cdn: 1,
        guardrail_waf: 1,
        api_gateway: 2,
        load_balancer: 2,
        app_server: 3,
        worker_pool: 4,
        redis_cache: 4,
        message_queue: 4,
        pgbouncer_pooler: 4,
        vector_db: 5,
        llm_router: 5,
        primary_db: 5,
        read_replica: 5,
        sharded_db: 5,
        search_index: 5,
        object_storage: 5,
    };
    const cols = new Map();
    for (const n of nodes) {
        const col = depth.has(n.id) ? depth.get(n.id) : (defaultCol[n.type] ?? 3);
        if (!cols.has(col)) cols.set(col, []);
        cols.get(col).push(n.id);
    }
    const sortedCols = [...cols.keys()].sort((a, b) => a - b);
    const colCount = Math.max(1, sortedCols.length);
    const padX = 76;
    const usableW = Math.max(240, width - padX * 2 - 150);
    const positions = {};
    sortedCols.forEach((colKey, colIdx) => {
        const ids = cols.get(colKey);
        const x = colCount === 1 ? padX : Math.round(padX + (colIdx / (colCount - 1)) * usableW);
        const rowCount = ids.length;
        const padY = 56;
        const usableH = Math.max(120, height - padY * 2 - 72);
        ids.forEach((id, rowIdx) => {
            const y = rowCount === 1
                ? Math.round(height / 2 - 36)
                : Math.round(padY + (rowIdx / (rowCount - 1)) * usableH);
            positions[id] = { x, y };
        });
    });
    return positions;
}

export function nextNonOverlappingPos(positions, preferredX = 280, preferredY = 120, width = 820, height = 420) {
    const existing = Object.values(positions || {});
    const nodeW = 164;
    const nodeH = 82;
    const collides = (x, y) => existing.some((p) => Math.abs(p.x - x) < nodeW && Math.abs(p.y - y) < nodeH);
    const startX = Math.max(24, Math.min(width - nodeW - 20, preferredX));
    const startY = Math.max(24, Math.min(height - nodeH - 20, preferredY));
    if (!collides(startX, startY)) return { x: startX, y: startY };
    for (let ring = 0; ring < 24; ring++) {
        const candX = Math.max(24, Math.min(width - nodeW - 20, 60 + ((ring * 170) % Math.max(180, width - 200))));
        const candY = Math.max(24, Math.min(height - nodeH - 20, 40 + Math.floor((ring * 170) / Math.max(180, width - 200)) * 96));
        if (!collides(candX, candY)) return { x: candX, y: candY };
    }
    return { x: Math.max(24, Math.min(width - nodeW - 20, startX)), y: Math.max(24, Math.min(height - nodeH - 20, startY)) };
}

export function validateLocalTopology(topology, allowedComponents) {
    if (!topology || !Array.isArray(topology.nodes) || !Array.isArray(topology.edges)) {
        return { valid: false, code: 'INVALID_TOPOLOGY_SCHEMA' };
    }
    if (topology.nodes.length < 1 || topology.nodes.length > 40) {
        return { valid: false, code: 'NODE_LIMIT_EXCEEDED' };
    }
    if (topology.edges.length > 80) {
        return { valid: false, code: 'EDGE_LIMIT_EXCEEDED' };
    }
    const allowed = Array.isArray(allowedComponents) && allowedComponents.length
        ? new Set(allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean))
        : null;
    const ids = new Set();
    for (const n of topology.nodes) {
        if (!n || typeof n.id !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(n.id)) {
            return { valid: false, code: 'INVALID_NODE_ID' };
        }
        if (ids.has(n.id)) return { valid: false, code: 'DUPLICATE_NODE_ID' };
        ids.add(n.id);
        if (!Object.hasOwn(SYSDESIGN_COMPONENT_COSTS, n.type)) {
            return { valid: false, code: 'UNKNOWN_COMPONENT' };
        }
        if (allowed && !allowed.has(n.type)) {
            return { valid: false, code: 'DISALLOWED_COMPONENT' };
        }
    }
    for (const e of topology.edges) {
        if (!e || !ids.has(e.from) || !ids.has(e.to) || e.from === e.to) {
            return { valid: false, code: 'INVALID_EDGE' };
        }
    }
    return { valid: true, code: null };
}

export function draftKey(session, problem, runtime) {
    if (!session?.user?.id) return null;
    return [
        'codenavi',
        'draft',
        1,
        session.domainId,
        session.user.id,
        problem.problemId,
        problem.revisionId,
        runtime,
        problem.mode,
    ]
        .map(encodeURIComponent)
        .join(':');
}

export function newerRecord(current, incoming) {
    if (
        !incoming ||
        !Number.isSafeInteger(incoming.generation) ||
        !Number.isSafeInteger(incoming.sequence)
    ) {
        return current;
    }
    if (!current || current.recordId !== incoming.recordId) return incoming;
    if (incoming.generation < current.generation) return current;
    if (incoming.generation === current.generation && incoming.sequence < current.sequence) {
        return current;
    }
    if (
        incoming.generation === current.generation &&
        ['finished', 'canceled'].includes(current.lifecycle) &&
        !['finished', 'canceled'].includes(incoming.lifecycle)
    ) {
        return current;
    }
    return incoming;
}

export function operationFingerprint(body) {
    const hasInput = Object.hasOwn(body, 'input') && body.input !== undefined;
    return stringifyJson([
        body.problemId,
        body.revisionId,
        body.runtimeId,
        body.source,
        hasInput,
        hasInput ? body.input : null,
    ]);
}

export function customInputDraftKey(session, problem, runtime) {
    const sourceKey = draftKey(session, problem, runtime);
    return sourceKey ? `${sourceKey}:custom-input` : null;
}

const DRAFT_KEY_PREFIX = 'codenavi:draft:';

/**
 * P10: prune draft keys, keeping only the newest `keepPerProblem` keys per
 * (domain, user, problem) across revisions/runtimes/custom-input variants.
 * Key parts are encodeURIComponent'd, so ':' never appears inside a part.
 * Returns the number of removed keys. Pure: pass `storageLike` in tests.
 */
export function pruneDrafts(keepPerProblem = 2, storageLike) {
    const store = storageLike ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return 0;
    const keep = Math.max(1, Number.isSafeInteger(keepPerProblem) ? keepPerProblem : 2);
    const groups = new Map();
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
        const parts = key.split(':');
        const group = parts.slice(3, 6).join(':'); // domain:user:problem
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(key);
    }
    let removed = 0;
    for (const keys of groups.values()) {
        if (keys.length <= keep) continue;
        for (const key of keys.slice(0, keys.length - keep)) {
            try {
                store.removeItem(key);
                removed++;
            } catch {}
        }
    }
    return removed;
}

export function customRunInput(mode, text) {
    let input;
    if (mode === 'stdin_stdout') input = text;
    else if (mode === 'function' || mode === 'class_sequence') {
        try {
            input = JSON.parse(text);
        } catch {
            throw Object.assign(new Error('Invalid input JSON'), {
                code: 'INVALID_CUSTOM_INPUT_JSON',
            });
        }
    } else {
        throw Object.assign(new Error('Custom input is unavailable'), {
            code: 'CUSTOM_INPUT_UNSUPPORTED',
        });
    }
    if (new TextEncoder().encode(stringifyJson(input)).byteLength > 65536) {
        throw Object.assign(new Error('Custom input too large'), { code: 'INPUT_TOO_LARGE' });
    }
    return input;
}

export function cellText(cell) {
    if (cell === null || cell?.type === 'null' || cell?.kind === 'null') return 'NULL';
    if (cell && typeof cell === 'object') {
        return Object.hasOwn(cell, 'value')
            ? String(cell.value)
            : (cell.$int64 ?? JSON.stringify(cell));
    }
    return String(cell ?? '');
}

export function boundedDelay(attempt) {
    return Math.min(10000, 800 * 2 ** Math.min(4, attempt));
}

export function sameSession(before, after) {
    return before?.domainId === after?.domainId && before?.user?.id === after?.user?.id;
}

export function applyPolledRecord(current, expectedId, incoming) {
    if (current?.recordId !== expectedId || incoming?.recordId !== expectedId) return current;
    return newerRecord(current, incoming);
}

/** Browser JSON roundtrips preserve IEEE negative zero without sentinel strings. */
export function stringifyJson(value, space = 0) {
    const indent = typeof space === 'number' ? ' '.repeat(Math.min(10, Math.max(0, space))) : '';
    let nodes = 0;
    function encode(v, depth) {
        if (++nodes > 100000 || depth > 64) {
            throw Object.assign(new Error('JSON limit'), { code: 'JSON_LIMIT' });
        }
        if (v === null) return 'null';
        if (typeof v === 'number') {
            if (!Number.isFinite(v)) throw new Error('NONFINITE_JSON');
            return Object.is(v, -0) ? '-0.0' : String(v);
        }
        if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
        const array = Array.isArray(v);
        if (!array && (typeof v !== 'object' || !v)) throw new Error('INVALID_JSON_VALUE');
        const entries = array
            ? v.map((x) => encode(x, depth + 1))
            : Object.entries(v)
                  .filter(([, x]) => x !== undefined)
                  .map(
                      ([key, x]) =>
                          JSON.stringify(key) + ':' + (indent ? ' ' : '') + encode(x, depth + 1),
                  );
        const left = array ? '[' : '{';
        const right = array ? ']' : '}';
        if (!entries.length) return left + right;
        return indent
            ? left +
                  '\n' +
                  indent.repeat(depth + 1) +
                  entries.join(',\n' + indent.repeat(depth + 1)) +
                  '\n' +
                  indent.repeat(depth) +
                  right
            : left + entries.join(',') + right;
    }
    return encode(value, 0);
}

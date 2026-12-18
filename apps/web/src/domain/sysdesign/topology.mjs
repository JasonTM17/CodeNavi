import { SYSDESIGN_COMPONENT_COSTS } from './catalog.mjs';

/** Pure topology cost, normalization, layout and validation rules. No DOM or I/O. */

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

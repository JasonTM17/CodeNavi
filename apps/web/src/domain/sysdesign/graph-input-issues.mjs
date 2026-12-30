import { CATALOG_BY_TYPE } from './catalog.mjs';
import { EDGE_KINDS } from './labels.mjs';
import { edgeKeyOf } from './topology.mjs';
import { analyzeTopologyPreflight } from './preflight.mjs';

/**
 * Pure graph input pipeline (split out of ./graph-document.mjs, P3 domain split):
 * raw JSON/object normalization with explicit duplicate/invalid reports, flow-aware
 * route reachability, localized UI issue lists and issue → focus-target resolution.
 * Browser-safe: no DOM, no storage, no timers, no clock. `deepFreeze` stays owned by
 * ./graph-document.mjs (clean-core-hygiene single-owner rule).
 */

export const FLOW_ALLOWED_EDGE_KINDS = Object.freeze({
    sync: Object.freeze(['sync', 'read', 'write', 'static', 'fallback']),
    async: Object.freeze(['async', 'sync', 'fallback']),
    read: Object.freeze(['read', 'sync', 'fallback']),
    static: Object.freeze(['static', 'sync']),
});

const DEFAULT_TARGET_TYPES = Object.freeze(['app_server', 'worker_pool', 'llm_router']);

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}
/**
 * Flow-aware route reachability: BFS from `client_ingress` following only edges whose kind
 * belongs to `FLOW_ALLOWED_EDGE_KINDS[flow]`. An `async`-only edge chain cannot satisfy a
 * synchronous request route (`WRONG_EDGE_KIND_FOR_FLOW`).
 */
export function checkFlowRoute(topology, { flow = 'sync', targetTypes = DEFAULT_TARGET_TYPES, startIds } = {}) {
    const allowedKinds = new Set(FLOW_ALLOWED_EDGE_KINDS[flow] || FLOW_ALLOWED_EDGE_KINDS.sync);
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges : [];
    const ids = new Set(nodes.map((n) => String(n.id)));
    const starts = Array.isArray(startIds) && startIds.length
        ? startIds.map(String)
        : nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
    const adj = new Map([...ids].map((id) => [id, []]));
    for (const e of edges) {
        if (!e || e.from == null || e.to == null) continue;
        const from = String(e.from);
        const to = String(e.to);
        const kind = e.kind || 'sync';
        if (ids.has(from) && ids.has(to) && allowedKinds.has(kind)) adj.get(from).push(to);
    }
    const seen = new Set(starts.filter((s) => ids.has(s)));
    const queue = [...seen];
    let head = 0;
    while (head < queue.length) {
        const cur = queue[head++];
        for (const next of adj.get(cur) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    const targetSet = new Set(targetTypes || []);
    const reachedTargetIds = nodes
        .filter((n) => targetSet.has(n.type) && seen.has(String(n.id)))
        .map((n) => String(n.id));
    const ok = targetSet.size === 0 || reachedTargetIds.length > 0;
    let reason = 'ROUTE_OK';
    if (!ok) {
        const anyTargetConnectedIgnoringKind = edges.some((e) => {
            const targetNode = nodes.find((n) => String(n.id) === String(e?.to));
            return targetNode && targetSet.has(targetNode.type);
        });
        const hasIngress = starts.length > 0;
        reason = !hasIngress ? 'NO_INGRESS_START' : (anyTargetConnectedIgnoringKind ? 'WRONG_EDGE_KIND_FOR_FLOW' : 'NO_DIRECTED_PATH');
    }
    return { ok, flow, allowedEdgeKinds: [...allowedKinds], reason, reachableIds: [...seen], reachedTargetIds };
}

/**
 * Normalize raw topology JSON/object: consistent `String(id)` comparison, exact duplicate
 * edge removal (`edgeKeyOf`), explicit `duplicateNodeIds` and `invalidEdges` reports (no
 * TypeError on dangling endpoints), and flow-kind route check.
 */
export function normalizeGraphInput(raw, options = {}) {
    let parsed = raw;
    if (typeof raw === 'string') {
        try {
            parsed = JSON.parse(raw);
        } catch {
            return {
                ok: false,
                structuralOk: false,
                code: 'INVALID_JSON',
                topology: { nodes: [], edges: [] },
                duplicateNodeIds: [],
                invalidEdges: [],
                invalidNodes: [],
                dedupedEdgeCount: 0,
                routeCheck: { ok: false, reason: 'INVALID_JSON', reachedTargetIds: [] },
                errors: [{ code: 'INVALID_JSON', message: { vi: 'Chuỗi JSON không hợp lệ về cú pháp.', en: 'Malformed JSON syntax.' } }],
            };
        }
    }
    if (!isPlainObject(parsed) || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        return {
            ok: false,
            structuralOk: false,
            code: 'INVALID_TOPOLOGY_SCHEMA',
            topology: { nodes: [], edges: [] },
            duplicateNodeIds: [],
            invalidEdges: [],
            invalidNodes: [],
            dedupedEdgeCount: 0,
            routeCheck: { ok: false, reason: 'INVALID_SCHEMA', reachedTargetIds: [] },
            errors: [{ code: 'INVALID_TOPOLOGY_SCHEMA', message: { vi: 'Sơ đồ phải là object có mảng nodes và edges.', en: 'Topology must be an object with nodes and edges arrays.' } }],
        };
    }

    const errors = [];
    const invalidNodes = [];
    const seenIds = new Set();
    const duplicateSet = new Set();
    const validNodes = [];
    parsed.nodes.forEach((node, index) => {
        if (!isPlainObject(node) || node.id === undefined || node.id === null || node.type === undefined || node.type === null) {
            invalidNodes.push({ index, code: 'MISSING_NODE_ID_OR_TYPE' });
            errors.push({ code: 'MISSING_NODE_ID_OR_TYPE', index, message: { vi: `Nút tại vị trí ${index} thiếu id hoặc type.`, en: `Node at index ${index} is missing id or type.` } });
            return;
        }
        const id = String(node.id);
        if (seenIds.has(id)) duplicateSet.add(id);
        seenIds.add(id);
        if (CATALOG_BY_TYPE && !Object.hasOwn(CATALOG_BY_TYPE, String(node.type))) {
            invalidNodes.push({ index, nodeId: id, code: 'UNKNOWN_COMPONENT', type: String(node.type) });
        }
        validNodes.push(node);
    });
    const duplicateNodeIds = [...duplicateSet];
    for (const dup of duplicateNodeIds) {
        errors.push({ code: 'DUPLICATE_NODE_ID', nodeId: dup, message: { vi: `Trùng mã nút "${dup}" — sơ đồ bị từ chối, không tự gộp mất dữ liệu.`, en: `Duplicate node ID "${dup}" rejected without silent merging.` } });
    }
    for (const item of invalidNodes.filter((i) => i.code === 'UNKNOWN_COMPONENT')) {
        errors.push({ code: 'UNKNOWN_COMPONENT', nodeId: item.nodeId, message: { vi: `Loại thành phần lạ "${item.type}" tại nút ${item.nodeId}.`, en: `Unknown component type "${item.type}" at node ${item.nodeId}.` } });
    }

    const uniqueNodeIds = new Set(validNodes.map((n) => String(n.id)));
    const firstNodeByKey = new Map();
    for (const n of validNodes) {
        const key = String(n.id);
        if (!firstNodeByKey.has(key)) firstNodeByKey.set(key, n);
    }
    // Preview node list (unique IDs only) — `duplicateNodeIds` keeps `ok: false` so callers never submit merged data.
    const nodes = [];
    const emitted = new Set();
    for (const n of validNodes) {
        const id = String(n.id);
        if (emitted.has(id)) continue;
        emitted.add(id);
        const out = { id, type: String(n.type) };
        if (n.tier) out.tier = String(n.tier);
        if (Number.isInteger(n.replicas) && n.replicas >= 1) out.replicas = n.replicas;
        if (isPlainObject(n.config) && Object.keys(n.config).length > 0) out.config = cloneJson(n.config);
        nodes.push(out);
    }

    const invalidEdges = [];
    const deduped = [];
    const edgeKeys = new Set();
    let dedupedEdgeCount = 0;
    parsed.edges.forEach((edge, index) => {
        if (!isPlainObject(edge) || edge.from === undefined || edge.from === null || edge.to === undefined || edge.to === null) {
            invalidEdges.push({ index, from: edge?.from ?? null, to: edge?.to ?? null, code: 'INVALID_EDGE_ENDPOINT' });
            return;
        }
        const from = String(edge.from);
        const to = String(edge.to);
        const kind = edge.kind !== undefined && edge.kind !== null && edge.kind !== '' ? String(edge.kind) : 'sync';
        if (!uniqueNodeIds.has(from) || !uniqueNodeIds.has(to)) {
            invalidEdges.push({ index, from, to, kind, edgeKey: `${from}->${to}:${kind}`, code: 'INVALID_EDGE_ENDPOINT' });
            return;
        }
        if (from === to) {
            invalidEdges.push({ index, from, to, kind, edgeKey: `${from}->${to}:${kind}`, code: 'SELF_LOOP' });
            return;
        }
        if (!EDGE_KINDS.includes(kind)) {
            invalidEdges.push({ index, from, to, kind, edgeKey: `${from}->${to}:${kind}`, code: 'INVALID_EDGE_KIND' });
            return;
        }
        const candidate = { from, to, kind };
        if (Number.isFinite(edge.weight)) candidate.weight = edge.weight;
        const key = edgeKeyOf(candidate);
        if (edgeKeys.has(key)) {
            dedupedEdgeCount += 1;
            return;
        }
        edgeKeys.add(key);
        deduped.push(candidate);
    });
    for (const bad of invalidEdges) {
        errors.push({
            code: bad.code,
            nodeId: uniqueNodeIds.has(String(bad.from)) ? String(bad.from) : (uniqueNodeIds.has(String(bad.to)) ? String(bad.to) : null),
            edgeKey: bad.edgeKey || null,
            message: {
                vi: bad.code === 'INVALID_EDGE_ENDPOINT'
                    ? `Cạnh ${bad.from} → ${bad.to} có đầu mút không tồn tại trong sơ đồ.`
                    : `Cạnh ${bad.from} → ${bad.to} không hợp lệ (${bad.code}).`,
                en: `Edge ${bad.from} -> ${bad.to} is invalid (${bad.code}).`,
            },
        });
    }

    const topology = { nodes, edges: deduped };
    const structuralOk = invalidNodes.length === 0 && duplicateNodeIds.length === 0 && invalidEdges.length === 0;
    const checkRoute = options.checkRoute !== false;
    const routeCheck = checkRoute
        ? checkFlowRoute(topology, {
            flow: options.flow || 'sync',
            targetTypes: options.targetTypes || DEFAULT_TARGET_TYPES,
            startIds: options.startIds,
        })
        : { ok: true, skipped: true, reason: 'ROUTE_CHECK_DISABLED', reachedTargetIds: [] };
    const ok = structuralOk && routeCheck.ok;

    return {
        ok,
        structuralOk,
        code: ok ? null : (!structuralOk ? (duplicateNodeIds.length ? 'DUPLICATE_NODE_ID' : (invalidEdges.length ? 'INVALID_EDGE' : 'INVALID_NODE')) : 'NO_FLOW_ROUTE'),
        topology,
        duplicateNodeIds,
        invalidEdges,
        invalidNodes,
        dedupedEdgeCount,
        routeCheck,
        errors,
    };
}

/**
 * Localized, element-anchored UI messages for graph issues. Every issue carries a `nodeId`
 * (using a related node or `null` only when the graph has no nodes) and both `message.vi` /
 * `message.en` plus localized `text` for the requested locale.
 */
export function formatGraphIssuesForUi(doc, { locale = 'vi' } = {}) {
    const loc = locale === 'en' ? 'en' : 'vi';
    const semantic = doc?.semantic || doc || { nodes: [], edges: [] };
    const nodes = Array.isArray(semantic.nodes) ? semantic.nodes : [];
    const fallbackNodeId = nodes.length ? String(nodes[0].id) : null;
    const norm = normalizeGraphInput(semantic, { checkRoute: true });
    const out = [];

    const pushIssue = ({ code, id, severity = 'error', nodeId, edgeKey = null, message, fallbackNodeIdUsed = false }) => {
        out.push({
            id: id || code,
            code,
            severity,
            nodeId: nodeId !== undefined ? nodeId : fallbackNodeId,
            fallbackNodeIdUsed,
            edgeKey,
            text: message[loc],
            message: { vi: message.vi, en: message.en },
        });
    };

    for (const dup of norm.duplicateNodeIds) {
        pushIssue({
            code: 'DUPLICATE_NODE_ID',
            nodeId: dup,
            message: { vi: `Trùng mã nút "${dup}". Đổi mã một trong các nút trước khi gửi.`, en: `Duplicate node ID "${dup}". Rename one node before submitting.` },
        });
    }
    for (const bad of norm.invalidEdges) {
        const anchor = nodes.some((n) => String(n.id) === String(bad.from))
            ? String(bad.from)
            : (nodes.some((n) => String(n.id) === String(bad.to)) ? String(bad.to) : fallbackNodeId);
        pushIssue({
            code: bad.code,
            nodeId: anchor,
            edgeKey: bad.edgeKey || null,
            fallbackNodeIdUsed: !nodes.some((n) => String(n.id) === String(bad.from) || String(n.id) === String(bad.to)),
            message: { vi: `Cạnh lỗi (${bad.code}): ${bad.from} → ${bad.to}. Kiểm tra đầu mút và loại cạnh.`, en: `Invalid edge (${bad.code}): ${bad.from} -> ${bad.to}.` },
        });
    }
    for (const bad of norm.invalidNodes) {
        pushIssue({
            code: bad.code,
            nodeId: bad.nodeId || (nodes[bad.index] ? String(nodes[bad.index].id) : fallbackNodeId),
            message: { vi: `Nút tại vị trí ${bad.index} có lỗi cấu trúc hoặc loại thành phần (${bad.code}).`, en: `Node at index ${bad.index} has schema/type issue (${bad.code}).` },
        });
    }
    if (norm.structuralOk && !norm.routeCheck.ok) {
        pushIssue({
            code: 'NO_FLOW_ROUTE',
            nodeId: fallbackNodeId,
            message: {
                vi: norm.routeCheck.reason === 'WRONG_EDGE_KIND_FOR_FLOW'
                    ? 'Không có đường tới máy chủ theo loại luồng yêu cầu: đường nối chỉ là cạnh async/sai loại. Nối cạnh đồng bộ từ ingress tới app_server/worker_pool/llm_router.'
                    : 'Chưa có đường nối từ client_ingress tới nhóm máy chủ xử lý.',
                en: norm.routeCheck.reason === 'WRONG_EDGE_KIND_FOR_FLOW'
                    ? 'No route to service for this flow kind (async-only wiring). Wire a sync edge from ingress to a service node.'
                    : 'No directed path from client_ingress to a service node.',
            },
        });
    }

    // Include engine-aligned preflight hints (orphans, retry, budget, etc.) anchored to node IDs.
    const pre = analyzeTopologyPreflight(semantic);
    for (const issue of pre.issues) {
        if (out.some((item) => item.code === issue.id)) continue;
        const nodeId = issue.nodeId ? String(issue.nodeId) : (issue.suggestedComponent
            ? String(nodes.find((n) => n.type === issue.suggestedComponent)?.id || fallbackNodeId)
            : fallbackNodeId);
        pushIssue({
            code: issue.id,
            id: issue.id,
            severity: issue.severity || 'warn',
            nodeId,
            fallbackNodeIdUsed: !issue.nodeId,
            message: {
                vi: `${issue.title?.vi || issue.id} — ${issue.detail?.vi || ''}`.trim(),
                en: `${issue.title?.en || issue.id} — ${issue.detail?.en || ''}`.trim(),
            },
        });
    }
    return out;
}

/** Resolve keyboard (`Enter`) or touch (`tap`/click target) action to focus the offending node. */
export function locateIssueTarget(doc, issue, method = 'keyboard', eventOrOptions = undefined) {
    let methodName = method;
    let opts = {};
    if (method && typeof method === 'object') {
        opts = method;
        methodName = method.method || 'keyboard';
    } else if (typeof eventOrOptions === 'string') {
        opts = { key: eventOrOptions };
    } else if (eventOrOptions && typeof eventOrOptions === 'object') {
        opts = eventOrOptions;
    }

    const fallbackNodeId = doc?.semantic?.nodes?.[0]?.id ?? doc?.nodes?.[0]?.id ?? null;
    const rawFocus = issue?.nodeId ?? fallbackNodeId;
    const focusNodeId = rawFocus !== undefined && rawFocus !== null ? String(rawFocus) : null;
    const edges = Array.isArray(doc?.semantic?.edges) ? doc.semantic.edges : [];
    let highlightEdgeKey = issue?.edgeKey || undefined;
    if (!highlightEdgeKey && issue?.code && String(issue.code).includes('EDGE')) {
        const related = edges.find((e) => String(e.from) === focusNodeId || String(e.to) === focusNodeId);
        if (related) highlightEdgeKey = edgeKeyOf(related);
    }
    const loc = opts.locale === 'en' ? 'en' : 'vi';
    const message = issue?.message
        ? issue.message[loc] || issue.message.vi || issue.message.en
        : (issue?.text || '');

    if (methodName === 'keyboard') {
        const key = opts.key;
        if (key !== undefined && key !== 'Enter') {
            return { activated: false, method: 'keyboard', focusNodeId, ...(highlightEdgeKey ? { highlightEdgeKey } : {}), message, reason: 'KEY_NOT_ENTER' };
        }
        return { activated: true, method: 'keyboard', key: 'Enter', focusNodeId, ...(highlightEdgeKey ? { highlightEdgeKey } : {}), message };
    }
    if (methodName === 'touch') {
        return {
            activated: true,
            method: 'touch',
            targetNodeId: opts.targetNodeId !== undefined ? String(opts.targetNodeId) : focusNodeId,
            focusNodeId,
            ...(highlightEdgeKey ? { highlightEdgeKey } : {}),
            message,
        };
    }
    return { activated: false, method: methodName, focusNodeId, ...(highlightEdgeKey ? { highlightEdgeKey } : {}), message, reason: 'UNKNOWN_METHOD' };
}

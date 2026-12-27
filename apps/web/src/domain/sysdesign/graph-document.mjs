import { CATALOG_BY_TYPE } from './catalog.mjs';
import { EDGE_KINDS } from './labels.mjs';
import {
    edgeKeyOf,
    normalizeTopology,
    suggestEdgeKind,
    validateEdgeOperation,
    validateLocalTopology,
} from './topology.mjs';
import { analyzeTopologyPreflight } from './preflight.mjs';

/**
 * Pure TC-71 graph document reducer separating semantic topology from camera/selection/history.
 * Browser-safe: no DOM, no storage, no timers. Every action returns a new document and stores
 * deep-frozen semantic snapshots in `past` / `future`.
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

export function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    return Object.freeze(value);
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

function freezeSemanticSnapshot(semantic) {
    return deepFreeze(cloneJson({ nodes: semantic.nodes, edges: semantic.edges }));
}

function compareStrings(a, b) {
    const sa = String(a);
    const sb = String(b);
    return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

function stableJson(value) {
    if (value === null) return 'null';
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new RangeError('canonicalTopologyJson only supports finite numbers');
        return JSON.stringify(Object.is(value, -0) ? 0 : value);
    }
    if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (isPlainObject(value)) {
        const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(compareStrings);
        return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
    }
    throw new TypeError(`Unsupported value in canonicalTopologyJson: ${String(value)}`);
}

function canonicalSemanticObject(semanticTopology) {
    const norm = normalizeTopology(semanticTopology);
    const nodes = norm.nodes.map((n) => ({
        id: String(n.id),
        type: String(n.type),
        tier: n.tier || 't1_starter',
        replicas: Number.isInteger(n.replicas) && n.replicas >= 1 ? n.replicas : 1,
        ...(n.config && Object.keys(n.config).length > 0 ? { config: n.config } : {}),
    }));
    const edges = norm.edges.map((e) => ({
        from: String(e.from),
        to: String(e.to),
        kind: e.kind || 'sync',
        ...(e.weight !== undefined ? { weight: e.weight } : {}),
    }));
    nodes.sort((a, b) => compareStrings(a.id, b.id) || compareStrings(a.type, b.type));
    edges.sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to) || compareStrings(a.kind, b.kind));
    return { nodes, edges };
}

/**
 * Canonical JSON string of semantic topology only: engine defaults (`tier: 't1_starter'`,
 * `replicas: 1`, edge `kind: 'sync'`) normalized, nodes sorted by `id`, edges by
 * `(from, to, kind)`, all object keys sorted. Independent of camera, selection and history.
 */
export function canonicalTopologyJson(semanticTopology) {
    return stableJson(canonicalSemanticObject(semanticTopology));
}

export function serializeGraphDocument(doc) {
    return canonicalTopologyJson(doc?.semantic || doc);
}

export function parseGraphDocument(text) {
    const raw = typeof text === 'string' ? JSON.parse(text) : text;
    if (!isPlainObject(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
        throw new Error('INVALID_TOPOLOGY_SCHEMA: expected JSON with nodes and edges arrays');
    }
    return createGraphDocument(raw);
}

function defaultCamera() {
    return { zoom: 1, panX: 0, panY: 0, rotationDeg: 0 };
}

function makeDoc(semantic, view, past, future, lastResult = null) {
    return {
        semantic: cloneJson(semantic),
        view: {
            camera: { ...view.camera },
            selectedIds: [...view.selectedIds],
            connectDraft: view.connectDraft ? { ...view.connectDraft } : null,
            nodePositions: cloneJson(view.nodePositions || {}),
        },
        past: past ? [...past] : [],
        future: future ? [...future] : [],
        lastResult,
    };
}

export function createGraphDocument(initialTopology = { nodes: [], edges: [] }) {
    const norm = normalizeTopology(initialTopology || { nodes: [], edges: [] });
    return makeDoc(norm, { camera: defaultCamera(), selectedIds: [], connectDraft: null, nodePositions: {} }, [], []);
}

function pushSemantic(doc, nextSemantic, lastResult) {
    const snapshot = freezeSemanticSnapshot(doc.semantic);
    return makeDoc(nextSemantic, doc.view, [...doc.past, snapshot], [], lastResult);
}

export function addNode(doc, nodeOrType, extra = {}) {
    const spec = typeof nodeOrType === 'string' ? { ...extra, type: nodeOrType } : { ...(nodeOrType || {}) };
    if (spec.id === undefined || spec.id === null || !spec.type) {
        return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    }
    const id = String(spec.id);
    if (doc.semantic.nodes.some((n) => String(n.id) === id)) {
        return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'DUPLICATE_NODE_ID', nodeId: id });
    }
    const node = { id, type: String(spec.type) };
    if (spec.tier) node.tier = String(spec.tier);
    if (Number.isInteger(spec.replicas) && spec.replicas >= 1) node.replicas = spec.replicas;
    if (isPlainObject(spec.config) && Object.keys(spec.config).length > 0) node.config = cloneJson(spec.config);
    const next = { nodes: [...doc.semantic.nodes, node], edges: [...doc.semantic.edges] };
    return pushSemantic(doc, next, { ok: true, code: null, nodeId: id });
}

export function addEdge(doc, edgeOrFrom, toIdArg, kindArg) {
    const spec = typeof edgeOrFrom === 'object' && edgeOrFrom !== null
        ? edgeOrFrom
        : { from: edgeOrFrom, to: toIdArg, kind: kindArg };
    if (spec.from === undefined || spec.from === null || spec.to === undefined || spec.to === null) {
        return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    }
    const from = String(spec.from);
    const to = String(spec.to);
    const fromNode = doc.semantic.nodes.find((n) => String(n.id) === from);
    const toNode = doc.semantic.nodes.find((n) => String(n.id) === to);
    const kind = spec.kind === undefined || spec.kind === 'auto'
        ? (fromNode && toNode ? suggestEdgeKind(fromNode, toNode) : 'sync')
        : String(spec.kind);
    const check = validateEdgeOperation(doc.semantic, from, to, kind);
    if (!check.ok) {
        return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: check.code, edgeKey: `${from}->${to}:${kind}` });
    }
    const edge = { from, to, kind };
    if (Number.isFinite(spec.weight)) edge.weight = spec.weight;
    const next = { nodes: [...doc.semantic.nodes], edges: [...doc.semantic.edges, edge] };
    return pushSemantic(doc, next, { ok: true, code: null, edgeKey: `${from}->${to}:${kind}` });
}

/** Select an endpoint via click/keyboard; keeps up to two endpoints for one connect action. */
export function selectEndpoint(doc, nodeId, { replace = false } = {}) {
    const id = String(nodeId);
    if (!doc.semantic.nodes.some((n) => String(n.id) === id)) {
        return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    }
    const base = replace ? [] : doc.view.selectedIds.filter((item) => item !== id);
    const selectedIds = [...base, id].slice(-2);
    const connectDraft = selectedIds.length === 2
        ? { fromId: selectedIds[0], toId: selectedIds[1] }
        : (doc.view.connectDraft?.fromId === id || doc.view.connectDraft?.toId === id ? null : doc.view.connectDraft);
    return makeDoc(doc.semantic, { ...doc.view, selectedIds, connectDraft }, doc.past, doc.future, { ok: true, code: null });
}

export function setSelection(doc, ids) {
    const valid = new Set(doc.semantic.nodes.map((n) => String(n.id)));
    const selectedIds = [];
    for (const raw of Array.isArray(ids) ? ids : []) {
        const id = String(raw);
        if (valid.has(id) && !selectedIds.includes(id)) selectedIds.push(id);
    }
    return makeDoc(doc.semantic, { ...doc.view, selectedIds }, doc.past, doc.future, { ok: true, code: null });
}

/**
 * Connect two chosen endpoints (`fromId`, `toId` args, or the two endpoints picked via
 * `selectEndpoint`) with ONE edge — equivalent to a single drag wire, never two half-edges
 * or a duplicate reverse edge. Validated with `validateEdgeOperation` (duplicates, self-loop,
 * cycle, edge kind rules).
 */
export function connectSelected(doc, options = {}) {
    let opts = options;
    if (typeof options === 'string') opts = { kind: options };
    const draft = doc.view.connectDraft;
    const selected = doc.view.selectedIds;
    const fromRaw = opts.fromId ?? draft?.fromId ?? selected[0];
    const toRaw = opts.toId ?? draft?.toId ?? selected[selected.length - 1];
    const edgeDoc = addEdge(doc, { from: fromRaw, to: toRaw, kind: opts.kind });
    if (!edgeDoc.lastResult.ok) return edgeDoc;
    return makeDoc(edgeDoc.semantic, { ...edgeDoc.view, connectDraft: null, selectedIds: [] }, edgeDoc.past, edgeDoc.future, edgeDoc.lastResult);
}

export function deleteNode(doc, id) {
    const sid = String(id);
    const exists = doc.semantic.nodes.some((n) => String(n.id) === sid);
    if (!exists) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    const next = {
        nodes: doc.semantic.nodes.filter((n) => String(n.id) !== sid),
        edges: doc.semantic.edges.filter((e) => String(e.from) !== sid && String(e.to) !== sid),
    };
    const positions = { ...doc.view.nodePositions };
    delete positions[sid];
    const view = {
        ...doc.view,
        selectedIds: doc.view.selectedIds.filter((item) => item !== sid),
        connectDraft: doc.view.connectDraft && (doc.view.connectDraft.fromId === sid || doc.view.connectDraft.toId === sid)
            ? null
            : doc.view.connectDraft,
        nodePositions: positions,
    };
    const snapshot = freezeSemanticSnapshot(doc.semantic);
    return makeDoc(next, view, [...doc.past, snapshot], [], { ok: true, code: null, deletedNodeId: sid });
}

export function undo(doc) {
    if (!doc.past.length) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'NOTHING_TO_UNDO' });
    const previous = doc.past[doc.past.length - 1];
    const currentSnapshot = freezeSemanticSnapshot(doc.semantic);
    return makeDoc(cloneJson(previous), doc.view, doc.past.slice(0, -1), [currentSnapshot, ...doc.future], { ok: true, code: null });
}

export function redo(doc) {
    if (!doc.future.length) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'NOTHING_TO_REDO' });
    const next = doc.future[0];
    const currentSnapshot = freezeSemanticSnapshot(doc.semantic);
    return makeDoc(cloneJson(next), doc.view, [...doc.past, currentSnapshot], doc.future.slice(1), { ok: true, code: null });
}

function withViewOnly(doc, nextView, code = null) {
    return makeDoc(doc.semantic, nextView, doc.past, doc.future, { ok: true, code });
}

export function setZoom(doc, zoom) {
    const z = Number(zoom);
    if (!Number.isFinite(z) || z <= 0) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_ZOOM' });
    return withViewOnly(doc, { ...doc.view, camera: { ...doc.view.camera, zoom: Math.min(10, Math.max(0.1, z)) } });
}

export function panBy(doc, dx, dy) {
    const x = Number(dx);
    const y = Number(dy);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_PAN' });
    const cam = doc.view.camera;
    return withViewOnly(doc, { ...doc.view, camera: { ...cam, panX: cam.panX + x, panY: cam.panY + y } });
}

/** Rotate the canvas view by `deltaDeg` degrees (default 90°); semantic payload untouched. */
export function rotateTablet(doc, deltaDeg = 90) {
    const d = Number(deltaDeg);
    if (!Number.isFinite(d)) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_ROTATION' });
    const cam = doc.view.camera;
    const rotationDeg = ((cam.rotationDeg + d) % 360 + 360) % 360;
    return withViewOnly(doc, { ...doc.view, camera: { ...cam, rotationDeg } });
}

/** Move a node's canvas position: stored in `view.nodePositions`, never in `semantic`. */
export function moveNodeOnCanvas(doc, nodeId, x, y) {
    const id = String(nodeId);
    if (!doc.semantic.nodes.some((n) => String(n.id) === id)) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_POSITION' });
    return withViewOnly(doc, { ...doc.view, nodePositions: { ...doc.view.nodePositions, [id]: { x: Number(x), y: Number(y) } } });
}

export function buildSubmitPayload(doc) {
    return cloneJson(canonicalSemanticObject(doc?.semantic || doc));
}

export function buildSubmitPayloadJson(doc) {
    return canonicalTopologyJson(doc?.semantic || doc);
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

/**
 * Safe legacy diagram import: invalid JSON syntax or invalid topology schema preserves the
 * original draft verbatim (`preservedDraft` and `replacedDraft` both deep-equal the input
 * draft) — never overwrites with an empty `{nodes: [], edges: []}` graph.
 */
export function importLegacyTopology(existingDraft, rawJson, options = {}) {
    const draftDoc = existingDraft?.semantic ? existingDraft : createGraphDocument(existingDraft || { nodes: [], edges: [] });
    const fail = (code, messageVi, messageEn, extra = {}) => ({
        ok: false,
        code,
        preservedDraft: existingDraft,
        replacedDraft: existingDraft,
        draft: existingDraft,
        errors: [{ code, message: { vi: messageVi, en: messageEn }, ...extra }],
    });

    let raw = rawJson;
    if (typeof rawJson === 'string') {
        try {
            raw = JSON.parse(rawJson);
        } catch {
            return fail('INVALID_JSON', 'Chuỗi JSON sơ đồ cũ bị lỗi cú pháp; giữ nguyên bản nháp hiện tại.', 'Malformed legacy JSON; preserved the existing draft.');
        }
    }
    if (!isPlainObject(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
        return fail('INVALID_TOPOLOGY_SCHEMA', 'Schema sơ đồ không hợp lệ (cần mảng nodes và edges); giữ nguyên bản nháp.', 'Invalid schema: nodes and edges arrays required; draft preserved.');
    }
    for (let i = 0; i < raw.nodes.length; i++) {
        const n = raw.nodes[i];
        if (!isPlainObject(n) || n.id === undefined || n.id === null || n.id === '' || typeof n.type !== 'string' || !n.type) {
            return fail('INVALID_NODE_SCHEMA', `Nút thứ ${i} thiếu id hoặc type bắt buộc; giữ nguyên bản nháp.`, `Node ${i} is missing required id/type; draft preserved.`);
        }
    }

    const norm = normalizeGraphInput(raw, { checkRoute: false });
    if (!norm.structuralOk) {
        return fail(norm.code || 'INVALID_TOPOLOGY_SCHEMA', 'Sơ đồ có mã nút trùng, cạnh lỗi hoặc loại nút không hợp lệ; giữ nguyên bản nháp.', 'Imported topology has duplicate IDs, invalid edges or unknown node types; draft preserved.');
    }
    const localCheck = validateLocalTopology(norm.topology, options.allowedComponents);
    if (!localCheck.valid) {
        return fail(localCheck.code || 'INVALID_TOPOLOGY', `Sơ đồ vi phạm kiểm tra cục bộ (${localCheck.code}); giữ nguyên bản nháp.`, `Topology failed local validation (${localCheck.code}); draft preserved.`);
    }

    const next = createGraphDocument(norm.topology);
    next.view.camera = { ...draftDoc.view.camera };
    const nextCanonical = canonicalTopologyJson(next.semantic);
    const roundTripped = parseGraphDocument(serializeGraphDocument(next));
    if (canonicalTopologyJson(roundTripped.semantic) !== nextCanonical) {
        return fail('ROUNDTRIP_MISMATCH', 'Serialize → đọc lại không giữ nguyên cấu trúc; giữ nháp gốc.', 'Round-trip changed semantic structure; draft preserved.');
    }
    return {
        ok: true,
        code: null,
        preservedDraft: existingDraft,
        replacedDraft: next,
        draft: next,
        canonicalJson: nextCanonical,
        errors: [],
    };
}

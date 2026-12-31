import { deepFreeze } from '../primitives.mjs';
import { normalizeTopology, suggestEdgeKind, validateEdgeOperation, validateLocalTopology } from './topology.mjs';
import {
    FLOW_ALLOWED_EDGE_KINDS,
    checkFlowRoute,
    formatGraphIssuesForUi,
    locateIssueTarget,
    normalizeGraphInput,
} from './graph-input-issues.mjs';

export { deepFreeze };
export {
    FLOW_ALLOWED_EDGE_KINDS,
    checkFlowRoute,
    formatGraphIssuesForUi,
    locateIssueTarget,
    normalizeGraphInput,
};

// Graph document reducer: semantic topology, camera/selection/history. Input
// normalization, issue localization and route-check drill-down moved to
// ./graph-input-issues.mjs (P3 domain split) and are re-exported above.

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value));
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

/** Delete several nodes (and their edges) as one semantic undo step. */
export function deleteNodes(doc, ids) {
    const requested = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))];
    const existing = new Set(doc.semantic.nodes.map((n) => String(n.id)));
    const targets = requested.filter((id) => existing.has(id));
    if (!targets.length) return makeDoc(doc.semantic, doc.view, doc.past, doc.future, { ok: false, code: 'INVALID_NODE' });
    const targetSet = new Set(targets);
    const next = {
        nodes: doc.semantic.nodes.filter((n) => !targetSet.has(String(n.id))),
        edges: doc.semantic.edges.filter((e) => !targetSet.has(String(e.from)) && !targetSet.has(String(e.to))),
    };
    const positions = { ...doc.view.nodePositions };
    for (const id of targets) delete positions[id];
    const view = {
        ...doc.view,
        selectedIds: doc.view.selectedIds.filter((item) => !targetSet.has(String(item))),
        connectDraft:
            doc.view.connectDraft && (targetSet.has(String(doc.view.connectDraft.fromId)) || targetSet.has(String(doc.view.connectDraft.toId)))
                ? null
                : doc.view.connectDraft,
        nodePositions: positions,
    };
    const snapshot = freezeSemanticSnapshot(doc.semantic);
    return makeDoc(next, view, [...doc.past, snapshot], [], { ok: true, code: null, deletedNodeIds: targets });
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

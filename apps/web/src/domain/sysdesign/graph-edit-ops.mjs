import {
    addNode,
    addEdge,
    importLegacyTopology,
} from './graph-document.mjs';

/**
 * Pure TC-71 supplementary graph editing operations: structured copy/paste of selected
 * nodes (with internal edges only and collision-free ID remapping) and undoable legacy
 * topology import that preserves camera and draft on failure.
 *
 * Browser-safe and pure: no DOM, no storage, no timers, no network. Returned documents
 * follow the exact { semantic, view, past, future, lastResult } shape of graph-document.mjs
 * so undo(doc) and redo(doc) from graph-document.mjs work unchanged.
 */

export const GRAPH_CLIPBOARD_KIND = 'codenavi-graph-clipboard';

const DEFAULT_CAMERA = Object.freeze({ zoom: 1, panX: 0, panY: 0, rotationDeg: 0 });

function deepClone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFinitePoint(p) {
    return isPlainObject(p) && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y));
}

function existingIds(doc) {
    return (doc?.semantic?.nodes || []).map((n) => String(n.id));
}

/**
 * Commit one semantic topology change as a single undo step while keeping camera and
 * valid view-only node positions. Never mutates `doc`.
 */
export function commitSemanticChange(doc, nextSemantic, viewPatch = {}) {
    const nodes = Array.isArray(nextSemantic?.nodes) ? nextSemantic.nodes : [];
    const validIds = new Set(nodes.map((n) => String(n.id)));
    const mergedPositions = {};
    const rawPositions = {
        ...(doc?.view?.nodePositions || {}),
        ...(viewPatch.nodePositions || {}),
    };
    for (const [rawId, pos] of Object.entries(rawPositions)) {
        const id = String(rawId);
        if (validIds.has(id) && isFinitePoint(pos)) {
            mergedPositions[id] = { x: Number(pos.x), y: Number(pos.y) };
        }
    }
    const selectedIds = [];
    for (const rawId of (viewPatch.selectedIds ?? doc?.view?.selectedIds ?? [])) {
        const id = String(rawId);
        if (validIds.has(id) && !selectedIds.includes(id)) selectedIds.push(id);
    }
    return {
        semantic: deepClone(nextSemantic),
        view: {
            camera: { ...DEFAULT_CAMERA, ...(doc?.view?.camera || {}), ...(viewPatch.camera || {}) },
            selectedIds,
            connectDraft: null,
            nodePositions: mergedPositions,
        },
        past: [...(Array.isArray(doc?.past) ? doc.past : []), deepClone(doc.semantic)],
        future: [],
        lastResult: { ok: true, code: viewPatch.code ?? null },
    };
}

/**
 * Copy selected nodes (or all nodes when options.all = true) into an immutable plain
 * clipboard descriptor. Only edges whose BOTH endpoints are copied are included — pasting
 * never creates dangling references back to the source graph.
 */
export function copySelectedNodes(doc, { all = false } = {}) {
    const semanticNodes = doc?.semantic?.nodes || [];
    const wanted = all
        ? semanticNodes.map((n) => String(n.id))
        : [...new Set((doc?.view?.selectedIds || []).map(String))];
    const existing = new Set(semanticNodes.map((n) => String(n.id)));
    const ids = wanted.filter((id) => existing.has(id));
    if (ids.length === 0) return { ok: false, code: 'EMPTY_SELECTION', clipboard: null };
    const idSet = new Set(ids);
    const positions = doc?.view?.nodePositions || {};
    const nodes = semanticNodes
        .filter((n) => idSet.has(String(n.id)))
        .map((n) => {
            const out = { id: String(n.id), type: String(n.type) };
            if (n.tier !== undefined) out.tier = n.tier;
            if (n.replicas !== undefined) out.replicas = n.replicas;
            if (n.config !== undefined) out.config = deepClone(n.config);
            if (isFinitePoint(positions[String(n.id)])) out.position = { x: Number(positions[String(n.id)].x), y: Number(positions[String(n.id)].y) };
            return out;
        });
    const edges = (doc?.semantic?.edges || [])
        .filter((e) => idSet.has(String(e.from)) && idSet.has(String(e.to)))
        .map((e) => {
            const out = { from: String(e.from), to: String(e.to), kind: String(e.kind) };
            if (Number.isFinite(e.weight)) out.weight = Number(e.weight);
            return out;
        });
    return {
        ok: true,
        code: null,
        clipboard: deepClone({ schemaVersion: 1, kind: GRAPH_CLIPBOARD_KIND, nodes, edges }),
    };
}

function validateClipboardShape(clipboard) {
    if (!isPlainObject(clipboard) || clipboard.kind !== GRAPH_CLIPBOARD_KIND || !Array.isArray(clipboard.nodes) || clipboard.nodes.length === 0 || !Array.isArray(clipboard.edges)) {
        return false;
    }
    const seen = new Set();
    for (const n of clipboard.nodes) {
        if (!isPlainObject(n) || (typeof n.id !== 'string' && typeof n.id !== 'number') || String(n.id) === '' || typeof n.type !== 'string' || !n.type) {
            return false;
        }
        const id = String(n.id);
        if (seen.has(id)) return false;
        seen.add(id);
    }
    for (const e of clipboard.edges) {
        if (!isPlainObject(e)) return false;
        const from = e.from !== undefined && e.from !== null ? String(e.from) : '';
        const to = e.to !== undefined && e.to !== null ? String(e.to) : '';
        if (!seen.has(from) || !seen.has(to) || from === to) return false;
    }
    return true;
}

/**
 * Paste a clipboard descriptor into `doc` as ONE atomic undoable step. Fresh node IDs are
 * collision-free against existing nodes and within the pasted batch; edges are remapped via
 * oldId -> newId and preserve edge `kind`. Positions offset by (offsetX, offsetY) are view-only.
 */
export function pasteClipboardNodes(doc, clipboard, { offsetX = 48, offsetY = 48 } = {}) {
    if (!validateClipboardShape(clipboard)) {
        return { ok: false, code: 'INVALID_CLIPBOARD', doc, pastedIds: [] };
    }
    const used = new Set(existingIds(doc));
    const idMap = {};
    for (const n of clipboard.nodes) {
        const oldId = String(n.id);
        const base = `${oldId}-copy`;
        let candidate = base;
        let k = 2;
        while (used.has(candidate)) candidate = `${base}-${k++}`;
        used.add(candidate);
        idMap[oldId] = candidate;
    }

    let working = doc;
    for (const n of clipboard.nodes) {
        const spec = { id: idMap[String(n.id)], type: String(n.type) };
        if (n.tier !== undefined) spec.tier = n.tier;
        if (Number.isInteger(n.replicas) && n.replicas >= 1) spec.replicas = n.replicas;
        if (isPlainObject(n.config) && Object.keys(n.config).length > 0) spec.config = deepClone(n.config);
        working = addNode(working, spec);
        if (!working.lastResult?.ok) {
            return { ok: false, code: working.lastResult?.code || 'PASTE_ADD_NODE_FAILED', doc, pastedIds: [] };
        }
    }
    for (const e of clipboard.edges) {
        const spec = { from: idMap[String(e.from)], to: idMap[String(e.to)] };
        if (e.kind) spec.kind = String(e.kind);
        if (Number.isFinite(e.weight)) spec.weight = Number(e.weight);
        working = addEdge(working, spec);
        if (!working.lastResult?.ok) {
            return { ok: false, code: working.lastResult?.code || 'PASTE_ADD_EDGE_FAILED', doc, pastedIds: [] };
        }
    }

    const pastedIds = clipboard.nodes.map((n) => idMap[String(n.id)]);
    const srcPositions = doc?.view?.nodePositions || {};
    const nodePositions = {};
    clipboard.nodes.forEach((n, idx) => {
        const oldId = String(n.id);
        const basePos = isFinitePoint(n.position)
            ? { x: Number(n.position.x), y: Number(n.position.y) }
            : (isFinitePoint(srcPositions[oldId]) ? { x: Number(srcPositions[oldId].x), y: Number(srcPositions[oldId].y) } : { x: 120 + (idx % 4) * 60, y: 120 + Math.floor(idx / 4) * 40 });
        nodePositions[idMap[oldId]] = { x: basePos.x + Number(offsetX || 0), y: basePos.y + Number(offsetY || 0) };
    });

    const nextDoc = commitSemanticChange(doc, working.semantic, {
        selectedIds: pastedIds,
        nodePositions,
    });
    return { ok: true, code: null, doc: nextDoc, pastedIds };
}

/**
 * Safe legacy import bound to the existing draft's undo history and camera.
 * Invalid legacy input returns the EXACT same `doc` reference untouched.
 * Valid import commits once (single undo restores previous graph) and never alters camera.
 */
export function replaceTopologyPreservingHistory(doc, rawJson, { allowedComponents } = {}) {
    const res = importLegacyTopology(doc, rawJson, { allowedComponents });
    if (!res.ok) {
        return { ok: false, code: res.code, errors: res.errors || [], doc };
    }
    const nodePositions = {};
    res.replacedDraft.semantic.nodes.forEach((n, i) => {
        nodePositions[String(n.id)] = { x: 120 + (i % 4) * 200, y: 80 + Math.floor(i / 4) * 110 };
    });
    const nextDoc = commitSemanticChange(doc, res.replacedDraft.semantic, {
        selectedIds: [],
        nodePositions,
    });
    return { ok: true, code: null, doc: nextDoc, canonicalJson: res.canonicalJson, errors: [] };
}

/**
 * Pure keyboard-intent mapping for the graph editor. Events originating from text-entry
 * controls (textarea/input/select/contenteditable) NEVER trigger graph mutations.
 */
export function mapGraphKeyboardEvent(evt) {
    const target = evt?.target || {};
    const tag = String(target.tagName || evt?.targetTag || '').toUpperCase();
    const isTextEntry = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable || evt?.isContentEditable);
    if (isTextEntry) return { action: 'native-editing-bypass' };

    const key = String(evt?.key ?? '');
    const lower = key.toLowerCase();
    const mod = Boolean(evt?.ctrlKey || evt?.metaKey);
    const shift = Boolean(evt?.shiftKey);
    const nodeId = target.dataset?.nodeId !== undefined ? String(target.dataset.nodeId) : (evt?.targetNodeId != null ? String(evt.targetNodeId) : null);
    const issueRaw = target.dataset?.issueIndex !== undefined ? target.dataset.issueIndex : evt?.targetIssueIndex;
    const issueIndex = issueRaw !== undefined && issueRaw !== null && issueRaw !== '' ? Number(issueRaw) : null;

    if (mod && !shift && lower === 'c') return { action: 'copy' };
    if (mod && !shift && lower === 'v') return { action: 'paste' };
    if (mod && ((shift && lower === 'z') || lower === 'y')) return { action: 'redo' };
    if (mod && !shift && lower === 'z') return { action: 'undo' };
    if (mod || evt?.altKey) return { action: 'none' };

    switch (key) {
        case 'Delete':
        case 'Backspace':
            return { action: 'delete' };
        case 'ArrowUp':
        case 'ArrowDown':
        case 'ArrowLeft':
        case 'ArrowRight':
            return { action: nodeId ? 'nudge-node' : 'pan-canvas', direction: key, nodeId };
        case '+':
        case '=':
            return { action: 'zoom-in' };
        case '-':
            return { action: 'zoom-out' };
        case 'r':
        case 'R':
            return { action: 'rotate-tablet' };
        case 'Escape':
            return { action: 'clear-selection' };
        case 'Enter':
            if (nodeId) return { action: 'activate-node', nodeId };
            if (issueIndex !== null && Number.isInteger(issueIndex)) return { action: 'activate-issue', issueIndex };
            if (evt?.targetRole === 'canvas') return { action: 'connect' };
            return { action: 'none' };
        default:
            return { action: 'none' };
    }
}

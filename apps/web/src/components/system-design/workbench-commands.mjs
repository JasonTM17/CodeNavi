import {
    autoLayoutTopology,
    edgeKeyOf,
    nextNonOverlappingPos,
    normalizeTopology,
    suggestEdgeKind,
    validateEdgeOperation,
    validateLocalTopology,
} from '../../domain/sysdesign/topology.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { EDGE_KINDS } from '../../domain/sysdesign/labels.mjs';
import { CANVAS_W, CANVAS_H } from './view-helpers.mjs';

/**
 * Pure System Design workbench editing commands.
 * Never touches DOM, storage, or timers; invalid commands return `{ ok: false }`
 * without mutating the caller's last valid topology or positions.
 */

function cloneTopology(topology) {
    return {
        ...topology,
        nodes: Array.isArray(topology?.nodes) ? topology.nodes.map((n) => (n.config ? { ...n, config: JSON.parse(JSON.stringify(n.config)) } : { ...n })) : [],
        edges: Array.isArray(topology?.edges) ? topology.edges.map((e) => ({ ...e })) : [],
    };
}

/** Extract 1-based `{ line, column, offset }` from a JSON.parse SyntaxError when available. */
export function locateJsonParseError(raw, error) {
    const message = String(error?.message || '');
    const text = String(raw ?? '');
    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
    if (lineColMatch) {
        return { line: Number(lineColMatch[1]), column: Number(lineColMatch[2]), offset: null };
    }
    const posMatch = /position\s+(\d+)/i.exec(message);
    if (!posMatch) return null;
    const offset = Math.max(0, Math.min(text.length, Number(posMatch[1])));
    const before = text.slice(0, offset);
    const lines = before.split('\n');
    return { line: lines.length, column: lines[lines.length - 1].length + 1, offset };
}

/** Validate raw JSON topology text; returns `{ ok: false, errorKind, code, location }` without modifying prior state. */
export function parseAndValidateTopologyJson(raw, allowedComponents, { previousTopology, previousPositions, canvasW = CANVAS_W, canvasH = CANVAS_H } = {}) {
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        return {
            ok: false,
            errorKind: 'syntax',
            code: 'MALFORMED_JSON',
            location: locateJsonParseError(raw, error),
        };
    }
    const normalized = normalizeTopology(parsed);
    const check = validateLocalTopology(normalized, allowedComponents);
    if (!check.valid) {
        return { ok: false, errorKind: 'schema', code: check.code, location: null };
    }
    const prevIds = (previousTopology?.nodes || []).map((n) => n.id).join(',');
    const nextIds = normalized.nodes.map((n) => n.id).join(',');
    const auto = autoLayoutTopology(normalized, canvasW, canvasH);
    let positions;
    let layoutChanged = false;
    if (prevIds === nextIds && previousPositions) {
        positions = {};
        for (const n of normalized.nodes) {
            positions[n.id] = previousPositions[n.id] || auto[n.id] || { x: 80, y: 80 };
        }
    } else {
        positions = auto;
        layoutChanged = true;
    }
    return {
        ok: true,
        topology: normalized,
        positions,
        layoutChanged,
    };
}

export function addNodeCommand({
    topology,
    positions,
    type,
    allowedSet,
    options = {},
    catalogByType = CATALOG_BY_TYPE,
    canvasW = CANVAS_W,
    canvasH = CANVAS_H,
    reachableAppId = null,
}) {
    if (!allowedSet?.has(type)) return { ok: false, code: 'DISALLOWED_COMPONENT' };
    const nextTopology = cloneTopology(topology);
    const nextPositions = { ...positions };
    const baseId =
        type.replace(/_(server|pooler|cache|queue|db|index|storage|router|balancer|gateway|waf|cdn|ingress)$/, '') || type;
    const existingIds = new Set(nextTopology.nodes.map((n) => n.id));
    let idx = 1;
    let id = `${baseId}_${idx}`;
    while (existingIds.has(id)) {
        idx += 1;
        id = `${baseId}_${idx}`;
    }
    const def = catalogByType[type] || { defaultConfig: {}, category: '' };
    const configOverride =
        options && typeof options === 'object' && options.config && typeof options.config === 'object'
            ? options.config
            : null;
    const config = { ...(def.defaultConfig || {}), ...(configOverride || {}) };
    nextTopology.nodes.push({
        id,
        type,
        tier: 't1_starter',
        replicas: 1,
        ...(Object.keys(config).length ? { config } : {}),
    });
    if (options && typeof options === 'object' && options.wireFromApp && reachableAppId && reachableAppId !== id) {
        if (!nextTopology.edges.some((e) => String(e.from) === String(reachableAppId) && String(e.to) === String(id))) {
            nextTopology.edges.push({ from: reachableAppId, to: id });
        }
    }
    if (options && typeof options === 'object' && Number.isFinite(options.x) && Number.isFinite(options.y)) {
        nextPositions[id] = { x: options.x, y: options.y };
    } else {
        const preferredX = def.category === 'edge' ? 160 : def.category === 'compute' ? 360 : 580;
        nextPositions[id] = nextNonOverlappingPos(nextPositions, preferredX, 90, canvasW, canvasH);
    }
    return {
        ok: true,
        id,
        topology: nextTopology,
        positions: nextPositions,
        selectedNodeId: id,
        selectedEdgeKey: null,
    };
}

export function duplicateNodeCommand({
    topology,
    positions,
    nodeId,
    canvasW = CANVAS_W,
    canvasH = CANVAS_H,
}) {
    const src = topology?.nodes?.find((n) => n.id === nodeId);
    if (!src || src.type === 'client_ingress') return { ok: false, code: 'CANNOT_DUPLICATE' };
    const nextTopology = cloneTopology(topology);
    const nextPositions = { ...positions };
    const existingIds = new Set(nextTopology.nodes.map((n) => n.id));
    const base = src.id.replace(/_\d+$/, '') || src.id;
    let idx = 2;
    let id = `${base}_${idx}`;
    while (existingIds.has(id)) {
        idx += 1;
        id = `${base}_${idx}`;
    }
    nextTopology.nodes.push({
        id,
        type: src.type,
        tier: src.tier || 't1_starter',
        replicas: src.replicas ?? 1,
        ...(src.config ? { config: JSON.parse(JSON.stringify(src.config)) } : {}),
    });
    const srcPos = nextPositions[src.id] || { x: 260, y: 120 };
    nextPositions[id] = nextNonOverlappingPos(nextPositions, srcPos.x + 36, srcPos.y + 42, canvasW, canvasH);
    return {
        ok: true,
        id,
        topology: nextTopology,
        positions: nextPositions,
        selectedNodeId: id,
        selectedEdgeKey: null,
    };
}

export function deleteNodeCommand({
    topology,
    positions,
    nodeId,
    selectedNodeId,
    selectedEdgeKey,
    wiringFromId,
}) {
    const node = topology?.nodes?.find((n) => n.id === nodeId);
    if (!node) return { ok: false, code: 'NODE_NOT_FOUND' };
    const ingressCount = topology.nodes.filter((n) => n.type === 'client_ingress').length;
    if (node.type === 'client_ingress' && ingressCount <= 1) return { ok: false, code: 'LAST_INGRESS' };
    const nextTopology = cloneTopology(topology);
    const nextPositions = { ...positions };
    nextTopology.nodes = nextTopology.nodes.filter((n) => n.id !== nodeId);
    nextTopology.edges = nextTopology.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
    delete nextPositions[nodeId];
    return {
        ok: true,
        topology: nextTopology,
        positions: nextPositions,
        wiringFromId: wiringFromId === nodeId ? null : wiringFromId,
        selectedEdgeKey:
            selectedEdgeKey && !nextTopology.edges.some((e) => edgeKeyOf(e) === selectedEdgeKey)
                ? null
                : selectedEdgeKey,
        selectedNodeId:
            selectedNodeId === nodeId
                ? nextTopology.nodes.find((n) => n.type !== 'client_ingress')?.id || nextTopology.nodes[0]?.id || null
                : selectedNodeId,
    };
}

export function addEdgeCommand({
    topology,
    fromId,
    toId,
    explicitKind = null,
    activeWireKind = 'auto',
}) {
    const fromNode = topology.nodes.find((n) => n.id === fromId);
    const toNode = topology.nodes.find((n) => n.id === toId);
    const chosenKind =
        explicitKind && EDGE_KINDS.includes(explicitKind)
            ? explicitKind
            : activeWireKind !== 'auto' && EDGE_KINDS.includes(activeWireKind)
              ? activeWireKind
              : suggestEdgeKind(fromNode, toNode);
    const check = validateEdgeOperation(topology, fromId, toId, chosenKind);
    if (!check.ok) {
        return {
            ok: false,
            code: check.code,
            chosenKind,
            existingKey: `${fromId}->${toId}:${chosenKind}`,
        };
    }
    const nextTopology = cloneTopology(topology);
    const edge = { from: fromId, to: toId, ...(chosenKind !== 'sync' ? { kind: chosenKind } : {}) };
    nextTopology.edges.push(edge);
    return {
        ok: true,
        edge,
        topology: nextTopology,
        selectedEdgeKey: edgeKeyOf(edge),
        selectedNodeId: null,
    };
}

export function updateEdgeCommand({ topology, edgeKey, patch = {} }) {
    const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
    if (idx < 0) return { ok: false, code: 'EDGE_NOT_FOUND' };
    const current = topology.edges[idx];
    const nextKind = patch.kind && EDGE_KINDS.includes(patch.kind) ? patch.kind : current.kind || 'sync';
    if (nextKind !== (current.kind || 'sync')) {
        const check = validateEdgeOperation(topology, current.from, current.to, nextKind, { ignoreEdgeKey: edgeKey });
        if (!check.ok) return { ok: false, code: check.code };
    }
    const nextTopology = cloneTopology(topology);
    const next = { from: current.from, to: current.to };
    if (nextKind !== 'sync') next.kind = nextKind;
    const nextWeight = Object.hasOwn(patch, 'weight') ? patch.weight : current.weight;
    if (Number.isFinite(Number(nextWeight)) && Math.abs(Number(nextWeight) - 1) > 0.01) {
        next.weight = Math.round(Number(nextWeight) * 10) / 10;
    }
    nextTopology.edges[idx] = next;
    return {
        ok: true,
        topology: nextTopology,
        selectedEdgeKey: edgeKeyOf(next),
    };
}

export function reverseEdgeCommand({ topology, edgeKey }) {
    const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
    if (idx < 0) return { ok: false, code: 'EDGE_NOT_FOUND' };
    const current = topology.edges[idx];
    const kind = current.kind || 'sync';
    const check = validateEdgeOperation(topology, current.to, current.from, kind, { ignoreEdgeKey: edgeKey });
    if (!check.ok) return { ok: false, code: check.code };
    const nextTopology = cloneTopology(topology);
    const next = {
        from: current.to,
        to: current.from,
        ...(kind !== 'sync' ? { kind } : {}),
        ...(Number.isFinite(Number(current.weight)) ? { weight: current.weight } : {}),
    };
    nextTopology.edges[idx] = next;
    return {
        ok: true,
        topology: nextTopology,
        selectedEdgeKey: edgeKeyOf(next),
    };
}

export function deleteEdgeCommand({ topology, edgeKey, selectedEdgeKey }) {
    const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
    if (idx < 0) return { ok: false, code: 'EDGE_NOT_FOUND' };
    const nextTopology = cloneTopology(topology);
    nextTopology.edges.splice(idx, 1);
    return {
        ok: true,
        topology: nextTopology,
        selectedEdgeKey: selectedEdgeKey === edgeKey ? null : selectedEdgeKey,
    };
}

export function toggleEdgeCommand({ topology, fromId, toId, kind = null, selectedEdgeKey }) {
    if (!fromId || !toId || fromId === toId) return { ok: false, code: 'SELF_OR_EMPTY' };
    const idx = kind
        ? topology.edges.findIndex((e) => e.from === fromId && e.to === toId && (e.kind || 'sync') === kind)
        : topology.edges.findIndex((e) => e.from === fromId && e.to === toId);
    if (idx >= 0) {
        const nextTopology = cloneTopology(topology);
        const removedKey = edgeKeyOf(nextTopology.edges[idx]);
        nextTopology.edges.splice(idx, 1);
        return {
            ok: true,
            action: 'removed',
            topology: nextTopology,
            selectedEdgeKey: selectedEdgeKey === removedKey ? null : selectedEdgeKey,
        };
    }
    return { ok: true, action: 'add' };
}

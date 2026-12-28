import { EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { NODE_W, NODE_H } from './view-helpers.mjs';

/**
 * Pure geometry and load-badge helpers for the System Design canvas.
 * Zero DOM, pointer, focus, or animation dependencies.
 */

export function compactRps(val) {
    const n = Number(val) || 0;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
    return `${Math.round(n)}`;
}

export function buildNodeLoadMap(lastPreview) {
    const map = new Map();
    const list = Array.isArray(lastPreview?.nodeLoad) ? lastPreview.nodeLoad : [];
    for (const entry of list) {
        if (entry && entry.nodeId) map.set(String(entry.nodeId), entry);
    }
    return map;
}

export function nodeLoadMetrics(load, isCrashed) {
    if (!load) return null;
    const cap = Number(load.capacityRps) || 0;
    const peak = Number(load.peakRps) || 0;
    const rawUtil = Number(load.peakUtilization);
    const util = Number.isFinite(rawUtil) ? rawUtil : cap > 0 ? peak / cap : 0;
    const pct = Math.max(0, Math.round(util * 100));
    const state = isCrashed || load.overloaded === true || util >= 1 ? 'crash' : util >= 0.75 ? 'warn' : 'ok';
    return { cap, peak, util, pct, state };
}

export function wireBezier(x1, y1, x2, y2, curveOffset = 0) {
    if (x2 < x1 + 24) {
        const bow = Math.max(48, Math.min(110, Math.abs(x1 - x2) * 0.24));
        const midY = (y1 + y2) / 2 + (y2 <= y1 ? -bow : bow) + curveOffset;
        const c1x = x1 + Math.max(36, Math.abs(x1 - x2) * 0.16);
        const c2x = x2 - Math.max(36, Math.abs(x1 - x2) * 0.16);
        return `M ${x1} ${y1} C ${c1x} ${midY}, ${c2x} ${midY}, ${x2} ${y2}`;
    }
    const dx = Math.max(44, Math.abs(x2 - x1) * 0.45);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1 + curveOffset}, ${x2 - dx} ${y2 + curveOffset}, ${x2} ${y2}`;
}

export function computeEdgeOffsets(edges) {
    const pairCounts = new Map();
    const pairIndex = new Map();
    for (const e of edges) {
        const pair = `${e.from}->${e.to}`;
        pairCounts.set(pair, (pairCounts.get(pair) || 0) + 1);
    }
    return edges.map((e) => {
        const pair = `${e.from}->${e.to}`;
        const count = pairCounts.get(pair) || 1;
        const idx = pairIndex.get(pair) || 0;
        pairIndex.set(pair, idx + 1);
        if (count <= 1) return 0;
        return (idx - (count - 1) / 2) * 58;
    });
}

export function edgePathD(fromPos, toPos, curveOffset = 0, nodeW = NODE_W, nodeH = NODE_H) {
    const x1 = fromPos.x + nodeW;
    const y1 = fromPos.y + nodeH / 2;
    const x2 = toPos.x;
    const y2 = toPos.y + nodeH / 2;
    return wireBezier(x1, y1, x2, y2, curveOffset);
}

export function shortEdgeBadgeText(edge, tFn) {
    const kind = edge.kind || 'sync';
    const meta = EDGE_KIND_META[kind] || EDGE_KIND_META.sync;
    const label = tFn(meta.shortVi, meta.shortEn);
    const w = Number(edge.weight);
    if (Number.isFinite(w) && Math.abs(w - 1) > 0.01) {
        return `${label} ×${w.toFixed(1).replace(/\.0$/, '')}`;
    }
    return label;
}

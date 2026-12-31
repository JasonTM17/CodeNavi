/**
 * System Design canvas SVG edge renderer, node card builder, minimap renderer,
 * and graph-editor-controller wiring. Split from ./canvas.mjs (P10 / OVL-07).
 */
import { el, svgEl } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { EDGE_KINDS } from '../../domain/sysdesign/labels.mjs';
import { edgeKeyOf, nodeMonthlyCost } from '../../domain/sysdesign/topology.mjs';
import { componentIconSvg, componentShapeOf, nodeShapeBackdropSvg } from './node-shapes.mjs';
import { CANVAS_W, CANVAS_H, NODE_W, NODE_H, clamp } from './view-helpers.mjs';
import {
    compactRps,
    buildNodeLoadMap,
    nodeLoadMetrics,
    computeEdgeOffsets,
    edgePathD,
    shortEdgeBadgeText as shortEdgeBadgeTextHelper,
} from './canvas-geometry.mjs';
import { applyNodeOverlayPlacement } from './node-overlay-layout.mjs';
import {
    mountGraphEditor,
    GRAPH_EDITOR_PALETTE_TYPES,
    positionOfNode,
} from './graph-editor-controller.mjs';

export const CANVAS_GRAPH_EDITOR_CONTROLLER = Object.freeze({
    mountGraphEditor,
    GRAPH_EDITOR_PALETTE_TYPES,
    positionOfNode,
});

export const NODE_COMPACT_LABELS = Object.freeze({
    client_ingress: ['Khách hàng', 'Users'],
    dns_cdn: ['DNS & CDN', 'DNS & CDN'],
    guardrail_waf: ['Bảo vệ WAF', 'WAF'],
    api_gateway: ['API Gateway', 'API Gateway'],
    load_balancer: ['Load Balancer', 'Load Balancer'],
    app_server: ['Máy chủ', 'Server'],
    worker_pool: ['Worker Pool', 'Workers'],
    redis_cache: ['Redis Cache', 'Redis Cache'],
    message_queue: ['Hàng đợi', 'Queue'],
    pgbouncer_pooler: ['PgBouncer', 'PgBouncer'],
    primary_db: ['CSDL chính', 'Primary DB'],
    read_replica: ['Bản sao DB', 'Read DB'],
    sharded_db: ['Shard DB', 'Shard DB'],
    search_index: ['Search Index', 'Search'],
    object_storage: ['Lưu trữ Blob', 'Storage'],
    vector_db: ['Vector DB', 'Vector DB'],
    llm_router: ['LLM Router', 'LLM Router'],
});

export function positionEdgeLabel(rec) {
    if (!rec.labelGroup || !rec.path) return;
    try {
        const len = rec.path._cnLen || (rec.path._cnLen = rec.path.getTotalLength());
        const pt = rec.path.getPointAtLength(len * 0.5);
        rec.labelGroup.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
    } catch {}
}

export function buildArrowMarker(defs, id, className) {
    const marker = svgEl('marker', {
        id,
        viewBox: '0 0 10 10',
        refX: '9',
        refY: '5',
        markerWidth: '6',
        markerHeight: '6',
        orient: 'auto-start-reverse',
    });
    marker.append(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', class: `cn-sd-arrow ${className}` }));
    defs.append(marker);
}

export function drawCanvasMinimap({ minimapSvg, stage, topology, positions, view }) {
    minimapSvg.replaceChildren();
    for (const node of topology.nodes) {
        const p = positions[node.id];
        if (!p) continue;
        minimapSvg.append(svgEl('rect', {
            x: p.x,
            y: p.y,
            width: NODE_W,
            height: NODE_H,
            rx: 8,
            class: 'cn-sd-minimap-node',
        }));
    }
    const cw = stage.clientWidth || CANVAS_W;
    const ch = stage.clientHeight || CANVAS_H;
    const vx = clamp(0, CANVAS_W, (-view.x * (CANVAS_W / cw)) / view.scale);
    const vy = clamp(0, CANVAS_H, (-view.y * (CANVAS_H / ch)) / view.scale);
    const vw = clamp(0, CANVAS_W - vx, CANVAS_W / view.scale);
    const vh = clamp(0, CANVAS_H - vy, CANVAS_H / view.scale);
    minimapSvg.append(svgEl('rect', {
        x: vx.toFixed(1),
        y: vy.toFixed(1),
        width: vw.toFixed(1),
        height: vh.toFixed(1),
        rx: 4,
        class: 'cn-sd-minimap-viewport',
    }));
}

export function renderCanvasEdges({
    stageSvg,
    topology,
    positions,
    lastPreview,
    activeVerdict,
    selectedEdgeKey,
    t,
    reducedMotion,
    isDisposed,
    getRoot,
    setSelectedEdgeKey,
    renderAll,
    deleteEdgeByKey,
    stopParticles,
    startAnimFrame,
}) {
    const loadMap = buildNodeLoadMap(lastPreview);
    const offsets = computeEdgeOffsets(topology.edges);
    stopParticles();
    stageSvg.replaceChildren();
    const edgeRecords = [];

    const defs = svgEl('defs');
    for (const kind of EDGE_KINDS) {
        buildArrowMarker(defs, `cn-sd-arrow-${kind}`, `is-kind-${kind}`);
    }
    buildArrowMarker(defs, 'cn-sd-arrow-warn', 'is-warn');
    buildArrowMarker(defs, 'cn-sd-arrow-hot', 'is-hot');
    buildArrowMarker(defs, 'cn-sd-arrow-selected', 'is-selected');
    stageSvg.append(defs);

    const particlePaths = [];
    topology.edges.forEach((edge, i) => {
        const fromPos = positions[edge.from];
        const toPos = positions[edge.to];
        if (!fromPos || !toPos) return;
        const kind = EDGE_KINDS.includes(edge.kind) ? edge.kind : 'sync';
        const key = edgeKeyOf(edge);
        const curveOffset = offsets[i] || 0;
        const isSelected = key === selectedEdgeKey;
        const fromLoad = nodeLoadMetrics(loadMap.get(String(edge.from)), false);
        const toLoad = nodeLoadMetrics(loadMap.get(String(edge.to)), false);
        const isBottleneckEdge =
            lastPreview?.bottleneckNodeId &&
            (edge.from === lastPreview.bottleneckNodeId || edge.to === lastPreview.bottleneckNodeId);
        const hot = Boolean(
            (isBottleneckEdge && activeVerdict && activeVerdict !== 'AC') ||
            toLoad?.state === 'crash',
        );
        const warn = !hot && (toLoad?.state === 'warn' || fromLoad?.state === 'warn');
        const markerId = isSelected
            ? 'cn-sd-arrow-selected'
            : hot
              ? 'cn-sd-arrow-hot'
              : warn
                ? 'cn-sd-arrow-warn'
                : `cn-sd-arrow-${kind}`;

        const d = edgePathD(fromPos, toPos, curveOffset);
        const group = svgEl('g', {
            class: `cn-sd-edge-group${isSelected ? ' selected' : ''}`,
            'data-edge-key': key,
        });
        const hit = svgEl('path', { d, class: 'cn-sd-edge-hit' });
        const path = svgEl('path', {
            d,
            class: `cn-sd-edge is-kind-${kind}${isSelected ? ' selected' : ''}${hot ? ' hot' : warn ? ' warn' : ''}`,
            'marker-end': `url(#${markerId})`,
            'data-edge': `${edge.from}->${edge.to}`,
            'data-edge-kind': kind,
            'data-edge-key': key,
        });
        const onSelect = (ev) => {
            ev.stopPropagation();
            setSelectedEdgeKey(key);
            renderAll();
        };
        const onRemove = (ev) => {
            ev.stopPropagation();
            deleteEdgeByKey(key);
        };
        hit.addEventListener('click', onSelect);
        hit.addEventListener('dblclick', onRemove);
        path.addEventListener('click', onSelect);
        path.addEventListener('dblclick', onRemove);
        group.append(hit, path);

        const hasWeight = Number.isFinite(Number(edge.weight)) && Math.abs(Number(edge.weight) - 1) > 0.01;
        let labelGroup = null;
        if (kind !== 'sync' || hasWeight || isSelected) {
            const badgeText = shortEdgeBadgeTextHelper(edge, t);
            const pillW = Math.max(46, badgeText.length * 7.2 + 14);
            labelGroup = svgEl('g', {
                class: `cn-sd-edge-label is-kind-${kind}${isSelected ? ' selected' : ''}`,
            });
            labelGroup.append(
                svgEl('rect', {
                    x: (-pillW / 2).toFixed(1),
                    y: '-10',
                    width: pillW.toFixed(1),
                    height: '20',
                    rx: '4',
                    class: 'cn-sd-edge-label-bg',
                }),
                svgEl('text', {
                    x: '0',
                    y: '4',
                    'text-anchor': 'middle',
                    class: 'cn-sd-edge-label-text',
                    text: badgeText,
                }),
            );
            labelGroup.addEventListener('click', onSelect);
            labelGroup.addEventListener('dblclick', onRemove);
            group.append(labelGroup);
        }

        stageSvg.append(group);
        path._cnLen = path.getTotalLength();
        const rec = { edge, hit, path, labelGroup, curveOffset };
        positionEdgeLabel(rec);
        edgeRecords.push(rec);
        particlePaths.push({ path, kind, hot, warn });
    });

    const wirePreviewPath = svgEl('path', {
        class: 'cn-sd-wire-preview',
        d: 'M 0 0',
        visibility: 'hidden',
    });
    stageSvg.append(wirePreviewPath);

    let stopVisibility = null;
    if (particlePaths.length > 0 && !reducedMotion()) {
        const particles = [];
        const isAmbient = !lastPreview;
        const slots = isAmbient ? 1 : 3;
        particlePaths.forEach(({ path, kind, hot, warn }, idx) => {
            const stateClass = isAmbient ? ' is-ambient' : (hot ? ' hot' : warn ? ' warn' : ` is-kind-${kind}`);
            const speed = isAmbient ? 0.24 : (hot ? 0.78 : warn ? 0.65 : kind === 'async' ? 0.42 : 0.54);
            const radius = isAmbient ? 2.4 : (hot ? 4.2 : 3.2);
            for (let slot = 0; slot < slots; slot += 1) {
                const circle = svgEl('circle', { r: radius, class: `cn-sd-particle${stateClass}` });
                stageSvg.append(circle);
                particles.push({ path, circle, speed, phase: ((slot / slots) + idx * 0.23) % 1 });
            }
        });
        let rafPending = false;
        let lastTs = performance.now();
        const schedule = () => {
            if (rafPending || isDisposed() || !getRoot().isConnected || document.hidden || reducedMotion()) return;
            rafPending = true;
            startAnimFrame(requestAnimationFrame((now) => {
                rafPending = false;
                step(now);
            }));
        };
        const step = (now) => {
            if (isDisposed() || !getRoot().isConnected || document.hidden || reducedMotion()) {
                startAnimFrame(null);
                return;
            }
            const dt = Math.min(0.05, (now - lastTs) / 1000);
            lastTs = now;
            for (const p of particles) {
                p.phase = (p.phase + dt * p.speed) % 1;
                try {
                    const len = p.path._cnLen || (p.path._cnLen = p.path.getTotalLength());
                    const pt = p.path.getPointAtLength(p.phase * len);
                    p.circle.setAttribute('cx', pt.x.toFixed(1));
                    p.circle.setAttribute('cy', pt.y.toFixed(1));
                } catch {}
            }
            schedule();
        };
        const onVisibility = () => {
            if (!document.hidden) schedule();
        };
        document.addEventListener('visibilitychange', onVisibility);
        stopVisibility = () => document.removeEventListener('visibilitychange', onVisibility);
        schedule();
    }

    return { edgeRecords, wirePreviewPath, stopVisibility };
}

export function buildNodeCard({
    node,
    topology,
    pos,
    isSelected,
    isCrashed,
    isBottleneck,
    activeVerdict,
    isOrphan,
    metrics,
    wiringFromId,
    tierLabelOf,
    t,
    getWiringFromId,
    setWiringFromId,
    getToolMode,
    connectEdge,
    clearWireTargetHighlight,
    setWireTargetHighlight,
    updateWirePreviewFromCoords,
    screenToWorld,
    isDisposed,
    getRoot,
    duplicateSelected,
    deleteSelected,
    deleteNodeById = () => {},
    activeGestures = null,
    selectNodeInPlace,
    nudgeNode,
    getPositions,
    stage,
    view,
    refreshEdgeGeometry,
    drawMinimap,
    persistLayout,
    renderAll,
    renderCanvas,
}) {
    const def = CATALOG_BY_TYPE[node.type] || { icon: '⚙', title: node.type, viTitle: node.type };
    const cost = nodeMonthlyCost(node);
    const tierLabel = tierLabelOf(node.tier || 't1_starter');
    const tierCode = { t1_starter: 'S', t2_standard: 'M', t3_scale: 'L', t4_enterprise: 'XL' }[node.tier] || 'S';
    const replicas = node.replicas ?? 1;

    const inPort = el('button', {
        type: 'button',
        class: `cn-sd-port in${wiringFromId && wiringFromId !== node.id ? ' ready' : ''}`,
        'data-port': 'in',
        'data-node': node.id,
        title: t('Cổng nhận lưu lượng (Input)', 'Input port'),
        'aria-label': `${t('Cổng nhận lưu lượng (Input)', 'Input port')} ${node.id}`,
        onclick: (ev) => {
            ev.stopPropagation();
            const currentWiringFromId = getWiringFromId();
            if (currentWiringFromId && currentWiringFromId !== node.id) {
                clearWireTargetHighlight();
                connectEdge(currentWiringFromId, node.id);
            }
        },
    });

    const outPort = el('button', {
        type: 'button',
        class: `cn-sd-port out${wiringFromId === node.id ? ' active' : ''}`,
        'data-port': 'out',
        'data-node': node.id,
        title: t('Kéo sang nút khác hoặc nhấp để nối dây (Output)', 'Drag to another node or click to wire (Output)'),
        'aria-label': `${t('Cổng xuất lưu lượng (Output)', 'Output port')} ${node.id}`,
        onclick: (ev) => {
            ev.stopPropagation();
            if (outPort._cnDragged) {
                outPort._cnDragged = false;
                return;
            }
            setWiringFromId(getWiringFromId() === node.id ? null : node.id);
            renderCanvas();
        },
    });

    outPort.addEventListener('pointerdown', (ev) => {
        if (isDisposed() || !getRoot().isConnected) return;
        if (ev.button !== 0) return;
        ev.stopPropagation();
        outPort._cnDragged = false;
        const startX = ev.clientX;
        const startY = ev.clientY;
        let dragged = false;
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            clearWireTargetHighlight();
            activeGestures?.delete(cleanup);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) { cleanup(); return; }
            if (!dragged && Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY) > 6) {
                dragged = true;
                outPort._cnDragged = true;
                if (getWiringFromId() !== node.id) setWiringFromId(node.id);
            }
            if (!dragged) return;
            const targetId = document.elementFromPoint(moveEv.clientX, moveEv.clientY)?.closest?.('.cn-sd-node')?.getAttribute?.('data-node-id');
            const validTarget = targetId && targetId !== node.id ? targetId : null;
            setWireTargetHighlight(validTarget);
            const pt = screenToWorld(moveEv.clientX, moveEv.clientY);
            updateWirePreviewFromCoords(node.id, pt.x, pt.y, validTarget);
        };
        const onUp = (upEv) => {
            cleanup();
            if (!dragged) return;
            const targetId = document.elementFromPoint(upEv.clientX, upEv.clientY)?.closest?.('.cn-sd-node')?.getAttribute?.('data-node-id');
            if (targetId && targetId !== node.id) connectEdge(node.id, targetId);
            else { setWiringFromId(null); renderCanvas(); }
        };
        const onCancel = () => {
            cleanup();
            outPort._cnDragged = false;
            if (getWiringFromId() === node.id) { setWiringFromId(null); renderCanvas(); }
        };
        activeGestures?.add(cleanup);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
    });

    const meterBar = metrics
        ? el('div', {
              class: `cn-sd-node-load is-${metrics.state}`,
              'aria-label': `${t('Tải đỉnh', 'Peak load')} ${compactRps(metrics.peak)} RPS (${metrics.pct}%)`,
          }, [
              svgEl('svg', { class: 'cn-sd-node-meter', viewBox: '0 0 100 4', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, [
                  svgEl('rect', { x: '0', y: '0', width: '100', height: '4', rx: '2', class: 'cn-sd-node-meter-track' }),
                  svgEl('rect', { x: '0', y: '0', width: String(Math.min(100, metrics.pct)), height: '4', rx: '2', class: `cn-sd-node-meter-fill is-${metrics.state}` }),
              ]),
              el('span', { class: 'cn-sd-node-load-text', text: `${compactRps(metrics.peak)} RPS · ${metrics.pct}%` }),
          ])
        : null;

    const shape = componentShapeOf(node.type);
    const loadClass = metrics ? ` is-load-${metrics.state}` : '';
    const canDeleteNode = !(node.type === 'client_ingress' && topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1);
    const quickActions = isSelected
        ? el('div', { class: 'cn-sd-node-actions', role: 'toolbar', 'aria-label': t('Thao tác nhanh khối', 'Node quick actions') }, [
              el('button', { type: 'button', class: 'cn-sd-node-act', title: t('Nối dây từ khối này (W)', 'Wire from this node (W)'), 'aria-label': `${t('Nối dây từ', 'Wire from')} ${node.id}`, text: '⟿', onclick: (ev) => { ev.stopPropagation(); setWiringFromId(node.id); renderCanvas(); } }),
              node.type !== 'client_ingress'
                  ? el('button', { type: 'button', class: 'cn-sd-node-act', title: t('Nhân bản khối (D)', 'Clone node (D)'), 'aria-label': `${t('Nhân bản', 'Clone')} ${node.id}`, text: '⧉', onclick: (ev) => { ev.stopPropagation(); duplicateSelected(); } })
                  : null,
              canDeleteNode
                  ? el('button', { type: 'button', class: 'cn-sd-node-act is-danger', title: t('Xóa khối (Delete)', 'Delete node (Delete)'), 'aria-label': `${t('Xóa', 'Delete')} ${node.id}`, text: '✕', onclick: (ev) => { ev.stopPropagation(); deleteSelected(); } })
                  : null,
          ].filter(Boolean))
        : null;

    const card = el('div', {
        class: `cn-sd-node${isSelected ? ' selected' : ''}${isCrashed ? ' bottleneck' : isBottleneck && activeVerdict === 'AC' ? ' healthy' : ''}${isOrphan ? ' is-orphan' : ''}${loadClass}${wiringFromId === node.id ? ' is-wire-source' : ''}`,
        'data-node-id': node.id,
        'data-node-type': node.type,
        'data-node-category': def.category || 'unknown',
        'data-node-shape': shape,
        tabindex: '0',
        role: 'group',
        'aria-label': `${node.id} — ${t(def.viTitle, def.title)}`,
    }, [
        nodeShapeBackdropSvg(shape),
        quickActions,
        inPort,
        isCrashed ? el('span', { class: 'cn-sd-crash-pill', text: 'CRASHED' }) : null,
        el('div', { class: 'cn-sd-node-row' }, [
            el('span', { class: `cn-sd-node-badge is-${def.category || 'compute'}`, 'aria-hidden': 'true' }, [componentIconSvg(node.type, 14)]),
            el('div', { class: 'cn-sd-node-info' }, [
                el('div', { class: 'cn-sd-node-head' }, [
                    el('span', {
                        class: 'cn-sd-node-title',
                        text: NODE_COMPACT_LABELS[node.type] ? t(NODE_COMPACT_LABELS[node.type][0], NODE_COMPACT_LABELS[node.type][1]) : t(def.viTitle, def.title),
                        title: `${t(def.viTitle, def.title)} (${node.id} · ${tierLabel})`,
                    }),
                    replicas > 1 ? el('span', { class: 'cn-sd-node-rep', text: `×${replicas}` }) : null,
                    !isCrashed && isOrphan ? el('span', { class: 'cn-sd-orphan-pill', text: t('Chưa nối', 'Unwired') }) : null,
                ].filter(Boolean)),
                el('div', { class: 'cn-sd-node-meta' }, [
                    el('span', { class: 'cn-sd-node-tier', text: tierCode, title: tierLabel }),
                    el('span', { class: 'cn-sd-node-cost', text: cost > 0 ? `$${cost}${t('/tháng', '/mo')}` : t('Miễn phí', 'Free') }),
                ]),
            ]),
        ]),
        meterBar,
        outPort,
    ].filter(Boolean));
    card.style.left = `${(pos.x / CANVAS_W) * 100}%`;
    card.style.top = `${(pos.y / CANVAS_H) * 100}%`;
    card.style.width = `${(NODE_W / CANVAS_W) * 100}%`;
    card.style.height = `${(NODE_H / CANVAS_H) * 100}%`;
    applyNodeOverlayPlacement(card, { pos, nodeW: NODE_W, canvasW: CANVAS_W, isCrashed: Boolean(isCrashed), hasIngressHeads: node.type === 'client_ingress' });

    card.addEventListener('keydown', (ev) => {
        if (ev.target !== card) return;
        const step = ev.shiftKey ? 1 : 8;
        let handled = true;
        if (ev.key === 'Enter' || ev.key === ' ') {
            if (getToolMode() === 'wire') {
                const fromId = getWiringFromId();
                if (!fromId) { setWiringFromId(node.id); renderCanvas(); }
                else if (fromId !== node.id) connectEdge(fromId, node.id);
                else { setWiringFromId(null); renderCanvas(); }
            } else selectNodeInPlace(node.id);
        } else if (ev.key === 'ArrowLeft') nudgeNode(node.id, -step, 0);
        else if (ev.key === 'ArrowRight') nudgeNode(node.id, step, 0);
        else if (ev.key === 'ArrowUp') nudgeNode(node.id, 0, -step);
        else if (ev.key === 'ArrowDown') nudgeNode(node.id, 0, step);
        else if (ev.key === 'Delete' || ev.key === 'Backspace') {
            if (!canDeleteNode) handled = false;
            else {
                ev.stopPropagation();
                deleteNodeById(node.id);
            }
        } else handled = false;
        if (handled) ev.preventDefault();
    });

    card.addEventListener('pointerdown', (ev) => {
        if (isDisposed() || !getRoot().isConnected) return;
        if (ev.target.closest('button')) return;
        if (getToolMode() === 'wire') {
            ev.stopPropagation();
            const fromId = getWiringFromId();
            if (!fromId) { setWiringFromId(node.id); renderCanvas(); }
            else if (fromId !== node.id) { clearWireTargetHighlight(); connectEdge(fromId, node.id); }
            else { setWiringFromId(null); renderCanvas(); }
            return;
        }
        if (getWiringFromId() && getWiringFromId() !== node.id) {
            ev.stopPropagation();
            const fromId = getWiringFromId();
            clearWireTargetHighlight();
            connectEdge(fromId, node.id);
            return;
        }
        selectNodeInPlace(node.id);
        const rect = stage.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origX = pos.x;
        const origY = pos.y;
        let moved = false;
        const wpx = CANVAS_W / Math.max(1, rect.width) / view.scale;
        const wpy = CANVAS_H / Math.max(1, rect.height) / view.scale;
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            activeGestures?.delete(cleanup);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) { cleanup(); return; }
            const dxPx = moveEv.clientX - startX;
            const dyPx = moveEv.clientY - startY;
            if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) moved = true;
            const rawX = origX + dxPx * wpx;
            const rawY = origY + dyPx * wpy;
            const nx = clamp(8, CANVAS_W - NODE_W - 8, moveEv.shiftKey ? Math.round(rawX) : Math.round(rawX / 10) * 10);
            const ny = clamp(8, CANVAS_H - NODE_H - 8, moveEv.shiftKey ? Math.round(rawY) : Math.round(rawY / 10) * 10);
            getPositions()[node.id] = { x: nx, y: ny };
            card.style.left = `${(nx / CANVAS_W) * 100}%`;
            card.style.top = `${(ny / CANVAS_H) * 100}%`;
            applyNodeOverlayPlacement(card, { pos: { x: nx, y: ny }, nodeW: NODE_W, canvasW: CANVAS_W, isCrashed: Boolean(isCrashed), hasIngressHeads: node.type === 'client_ingress' });
            refreshEdgeGeometry();
            drawMinimap();
        };
        const onUp = () => { cleanup(); if (moved) persistLayout(); renderAll(); };
        const onCancel = () => { cleanup(); if (moved) persistLayout(); };
        activeGestures?.add(cleanup);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
    });

    return card;
}

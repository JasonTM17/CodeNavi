import { el, svgEl } from '../../core/ui/dom.mjs';
import { EDGE_KINDS, EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { suggestEdgeKind } from '../../domain/sysdesign/topology.mjs';
import { CANVAS_W, CANVAS_H, NODE_W, NODE_H, MIN_SCALE, MAX_SCALE, clamp } from './view-helpers.mjs';
import { buildNodeLoadMap, nodeLoadMetrics, wireBezier, edgePathD } from './canvas-geometry.mjs';
import { applyNodeOverlayPlacement } from './node-overlay-layout.mjs';
import {
    CANVAS_GRAPH_EDITOR_CONTROLLER,
    positionEdgeLabel,
    drawCanvasMinimap,
    renderCanvasEdges,
    buildNodeCard,
} from './sd-canvas-renderer.mjs';
import { attachCanvasInteractions } from './sd-canvas-interaction.mjs';

export { CANVAS_GRAPH_EDITOR_CONTROLLER };

const escapeSelector = (value) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(String(value))
        : String(value).replace(/["\\]/g, '\\$&');
const nodeSelector = (nodeId) => `[data-node-id="${escapeSelector(nodeId)}"]`;

/** Canvas rendering and view interactions; topology mutations stay in the workbench. */
export function createSysDesignCanvas({
    t,
    view,
    requireCtrlForWheelZoom = false,
    tierLabelOf,
    getTopology,
    getPositions,
    getSelectedNodeId,
    getSelectedEdgeKey = () => null,
    getWiringFromId,
    setWiringFromId,
    getToolMode = () => 'select',
    getActiveWireKind = () => 'auto',
    getLastPreview,
    getActiveVerdict,
    getOrphanIds = () => [],
    setSelectedNodeId,
    setSelectedEdgeKey = () => {},
    setToolMode = () => {},
    duplicateSelected = () => {},
    isDisposed,
    getRoot,
    persistLayout,
    persistView,
    addNodeAt = () => {},
    addEdge,
    toggleEdge,
    deleteEdgeByKey = () => {},
    deleteSelected = () => {},
    deleteNodeById = () => {},
    undo = () => {},
    redo = () => {},
    renderAll,
    renderInspector,
}) {
    const connectEdge = (fromId, toId) => (typeof addEdge === 'function' ? addEdge(fromId, toId) : toggleEdge(fromId, toId));
    const reducedMotion = () =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;

    const wiringBanner = el('div', { class: 'cn-sd-wiring-hint', hidden: true });
    const kbdHint = el('p', {
        class: 'cn-sd-kbd-hint',
        text: t(
            'Kéo linh kiện vào sơ đồ · Kéo chấm phải để nối dây · Nhấp dây để đổi loại · Ctrl+Z hoàn tác · Delete xoá',
            'Drag components onto board · Drag right port to wire · Click a wire to change type · Ctrl+Z undo · Delete removes',
        ),
    });
    const stageSvg = svgEl('svg', { class: 'cn-sd-svg', viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`, preserveAspectRatio: 'none' });
    const nodesLayer = el('div', { class: 'cn-sd-nodes' });

    const zoomLabel = el('button', {
        type: 'button',
        class: 'cn-sd-zoom-label',
        'aria-label': t('Mức thu phóng — nhấp để đặt lại 100%', 'Zoom level — click to reset to 100%'),
        title: t('Đặt lại 100%', 'Reset to 100%'),
        text: '100%',
        onclick: () => {
            view.scale = 1;
            view.x = 0;
            view.y = 0;
            applyView();
            persistView();
        },
    });
    const zoomAtCenter = (factor) => {
        const rect = stage.getBoundingClientRect();
        zoomAt(rect.width / 2, rect.height / 2, view.scale * factor);
    };
    const isPhoneViewport = () =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 740px)').matches;

    function fitView() {
        const rect = stage.getBoundingClientRect();
        const stageW = rect.width > 0 ? rect.width : CANVAS_W;
        const stageH = rect.height > 0 ? rect.height : CANVAS_H;
        const phone = isPhoneViewport();
        const insetTop = phone ? 76 : 0;
        const insetBottom = phone ? 60 : 0;
        const insetSide = phone ? 6 : 0;
        const availW = Math.max(1, stageW - insetSide * 2);
        const availH = Math.max(1, stageH - insetTop - insetBottom);
        const scale = clamp(phone ? 0.3 : MIN_SCALE, MAX_SCALE, Math.min(availW / CANVAS_W, availH / CANVAS_H));
        view.scale = scale;
        view.x = insetSide + (availW - CANVAS_W * scale) / 2;
        view.y = insetTop + (availH - CANVAS_H * scale) / 2;
        applyView();
        persistView();
    }

    const zoomOutBtn = el('button', { type: 'button', class: 'cn-button small', text: '−', 'aria-label': t('Thu nhỏ', 'Zoom out'), onclick: () => zoomAtCenter(1 / 1.25) });
    const zoomInBtn = el('button', { type: 'button', class: 'cn-button small', text: '+', 'aria-label': t('Phóng to', 'Zoom in'), onclick: () => zoomAtCenter(1.25) });
    const fitBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'fit-view',
        text: t('Vừa khung', 'Fit'),
        'aria-label': t('Đặt lại khung nhìn vừa toàn bộ canvas', 'Reset view to fit the whole canvas'),
        onclick: fitView,
    });
    const zoomOverlay = el('div', { class: 'cn-sd-zoom' }, [zoomOutBtn, zoomLabel, zoomInBtn, fitBtn]);
    const minimapSvg = svgEl('svg', {
        class: 'cn-sd-minimap',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        role: 'img',
        'aria-label': t('Bản đồ thu nhỏ sơ đồ — nhấp hoặc kéo để di chuyển khung nhìn', 'Topology minimap — click or drag to pan viewport'),
    });

    const hudDot = el('span', { class: 'cn-sd-live-hud-dot', 'aria-hidden': 'true' });
    const hudText = el('span', { class: 'cn-sd-live-hud-text' });
    const hudAlert = el('span', { class: 'cn-sd-live-hud-alert', hidden: true });
    let hudTogglePlay = null;
    const hudPlayBtn = el('button', {
        type: 'button',
        class: 'cn-sd-live-hud-btn',
        'aria-label': t('Phát hoặc tạm dừng mô phỏng', 'Play or pause simulation'),
        text: '▶',
        onclick: (ev) => { ev.stopPropagation(); hudTogglePlay?.(); },
    });
    const liveHud = el('div', { class: 'cn-sd-live-hud', role: 'status', 'aria-live': 'off', hidden: true }, [hudDot, hudText, hudAlert, hudPlayBtn]);
    const zoomHint = el('div', { class: 'cn-sd-zoom-hint', hidden: true, 'aria-hidden': 'true', text: t('Giữ Ctrl + cuộn để thu phóng', 'Hold Ctrl + scroll to zoom') });
    let zoomHintTimer = null;
    let lastZoomHintAt = 0;
    function flashZoomHint() {
        const now = Date.now();
        if (now - lastZoomHintAt < 4000) return;
        lastZoomHintAt = now;
        zoomHint.textContent = t('Giữ Ctrl + cuộn để thu phóng', 'Hold Ctrl + scroll to zoom');
        zoomHint.hidden = false;
        clearTimeout(zoomHintTimer);
        zoomHintTimer = setTimeout(() => { zoomHint.hidden = true; }, 1600);
    }

    const stage = el('div', { class: 'cn-sd-stage' }, [stageSvg, nodesLayer, liveHud, zoomHint, zoomOverlay, minimapSvg]);
    const stageViewport = el('div', { class: 'cn-sd-stage-scroll' }, [stage]);

    let activeTickState = null;
    let animFrame = null;
    let stopVisibilityCleanup = null;
    let edgeRecords = [];
    let wirePreviewPath = null;
    let pulseTimer = null;
    let hoveredTargetId = null;
    const activeGestures = new Set();

    function stopParticles() {
        if (animFrame) { cancelAnimationFrame(animFrame); animFrame = null; }
        stopVisibilityCleanup?.();
        stopVisibilityCleanup = null;
    }

    function applyTickHighlights() {
        const overloadedSet = new Set(Array.isArray(activeTickState?.tick?.overloadedNodeIds) ? activeTickState.tick.overloadedNodeIds.map(String) : []);
        for (const card of nodesLayer.children) card.classList.toggle('is-tick-overloaded', Boolean(overloadedSet.has(card.getAttribute('data-node-id'))));
        for (const rec of edgeRecords) rec.path.classList.toggle('is-tick-hot', overloadedSet.has(String(rec.edge.to)));
    }

    function setActiveTick(tick, meta = {}) {
        if (!tick) {
            activeTickState = null;
            hudTogglePlay = null;
            liveHud.hidden = true;
            applyTickHighlights();
            return;
        }
        activeTickState = { tick, meta };
        hudTogglePlay = typeof meta.onTogglePlay === 'function' ? meta.onTogglePlay : null;
        liveHud.hidden = false;
        const hasOverload = Array.isArray(tick.overloadedNodeIds) && tick.overloadedNodeIds.length > 0;
        liveHud.classList.toggle('is-hot', hasOverload || Number(tick.errorRate ?? 0) > 0.05 || Boolean(tick.circuitOpen));
        const totalLabel = Number.isFinite(meta.total) ? `/${meta.total}` : '';
        const tickNum = Number.isFinite(meta.index) ? meta.index + 1 : tick.tick;
        hudText.textContent = `Tick ${tickNum}${totalLabel} · ${meta.waveTitle || tick.waveId || t('Đợt', 'Wave')} · ${Math.round(Number(tick.deliveredRps ?? 0))}/${Math.round(Number(tick.rps ?? 0))} RPS · p95 ${Math.round(Number(tick.p95LatencyMs ?? 0))}ms · ${t('Lỗi', 'Err')} ${(Number(tick.errorRate ?? 0) * 100).toFixed(1)}%`;
        if (tick.circuitOpen) { hudAlert.hidden = false; hudAlert.textContent = t('⚡ MẠCH NGẮT', '⚡ CIRCUIT OPEN'); }
        else if (hasOverload) { hudAlert.hidden = false; hudAlert.textContent = t(`⚠ Quá tải: ${tick.overloadedNodeIds.slice(0, 2).join(', ')}`, `⚠ Overloaded: ${tick.overloadedNodeIds.slice(0, 2).join(', ')}`); }
        else hudAlert.hidden = true;
        hudPlayBtn.hidden = !hudTogglePlay;
        hudPlayBtn.textContent = meta.playing ? '⏸' : '▶';
        applyTickHighlights();
    }

    function screenToWorld(clientX, clientY) {
        const rect = stage.getBoundingClientRect();
        return {
            x: ((clientX - rect.left - view.x) / view.scale) * (CANVAS_W / Math.max(1, rect.width)),
            y: ((clientY - rect.top - view.y) / view.scale) * (CANVAS_H / Math.max(1, rect.height)),
        };
    }

    const drawMinimap = () => drawCanvasMinimap({ minimapSvg, stage, topology: getTopology(), positions: getPositions(), view });
    function applyView() {
        const tf = `translate(${view.x.toFixed(2)}px, ${view.y.toFixed(2)}px) scale(${view.scale})`;
        stageSvg.style.transform = tf;
        nodesLayer.style.transform = tf;
        zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
        drawMinimap();
    }
    function zoomAt(mx, my, nextScale) {
        const s2 = clamp(MIN_SCALE, MAX_SCALE, nextScale);
        if (s2 === view.scale) return;
        const k = s2 / view.scale;
        view.x = mx - (mx - view.x) * k;
        view.y = my - (my - view.y) * k;
        view.scale = s2;
        applyView();
        persistView();
    }

    function clearWireTargetHighlight() {
        if (!hoveredTargetId) return;
        for (const card of nodesLayer.children) card.classList.remove('is-wire-target');
        hoveredTargetId = null;
    }
    function setWireTargetHighlight(nodeId) {
        if (hoveredTargetId === nodeId) return;
        clearWireTargetHighlight();
        if (!nodeId) return;
        nodesLayer.querySelector(nodeSelector(nodeId))?.classList.add('is-wire-target');
        hoveredTargetId = nodeId;
    }
    function previewWireKind(fromId, targetNodeId = null) {
        const activeKind = getActiveWireKind();
        if (activeKind && activeKind !== 'auto' && EDGE_KINDS.includes(activeKind)) return activeKind;
        const topology = getTopology();
        return suggestEdgeKind(topology.nodes.find((n) => n.id === fromId), targetNodeId ? topology.nodes.find((n) => n.id === targetNodeId) : null);
    }
    function updateWirePreviewFromCoords(fromId, wx, wy, targetNodeId = null) {
        if (!fromId || !wirePreviewPath) { wirePreviewPath?.setAttribute('visibility', 'hidden'); return; }
        const fromPos = getPositions()[fromId];
        if (!fromPos) return;
        const targetPos = targetNodeId ? getPositions()[targetNodeId] : null;
        wirePreviewPath.setAttribute('class', `cn-sd-wire-preview is-kind-${previewWireKind(fromId, targetNodeId)}`);
        wirePreviewPath.setAttribute('d', wireBezier(fromPos.x + NODE_W, fromPos.y + NODE_H / 2, targetPos ? targetPos.x : wx, targetPos ? targetPos.y + NODE_H / 2 : wy));
        wirePreviewPath.setAttribute('visibility', 'visible');
    }
    function updateWirePreview(ev) {
        const fromId = getWiringFromId();
        if (!fromId) { wirePreviewPath?.setAttribute('visibility', 'hidden'); clearWireTargetHighlight(); return; }
        const targetId = ev.target?.closest?.('.cn-sd-node')?.getAttribute?.('data-node-id');
        const validTarget = targetId && targetId !== fromId ? targetId : null;
        setWireTargetHighlight(validTarget);
        const pt = screenToWorld(ev.clientX, ev.clientY);
        updateWirePreviewFromCoords(fromId, pt.x, pt.y, validTarget);
    }

    function refreshEdgeGeometry() {
        const positions = getPositions();
        for (const rec of edgeRecords) {
            const fromPos = positions[rec.edge.from];
            const toPos = positions[rec.edge.to];
            if (!fromPos || !toPos) continue;
            const d = edgePathD(fromPos, toPos, rec.curveOffset);
            rec.path.setAttribute('d', d);
            rec.hit.setAttribute('d', d);
            rec.path._cnLen = rec.path.getTotalLength();
            positionEdgeLabel(rec);
        }
    }

    function selectNodeInPlace(nodeId) {
        setSelectedEdgeKey(null);
        setSelectedNodeId(nodeId);
        for (const card of nodesLayer.children) card.classList.toggle('selected', card.getAttribute('data-node-id') === nodeId);
        for (const g of stageSvg.querySelectorAll('.cn-sd-edge-group')) g.classList.remove('selected');
        for (const p of stageSvg.querySelectorAll('.cn-sd-edge.selected')) p.classList.remove('selected');
        renderInspector();
    }

    function nudgeNode(nodeId, dx, dy) {
        const positions = getPositions();
        const pos = positions[nodeId];
        if (!pos) return;
        const nx = clamp(8, CANVAS_W - NODE_W - 8, Math.round(pos.x + dx));
        const ny = clamp(8, CANVAS_H - NODE_H - 8, Math.round(pos.y + dy));
        if (nx === pos.x && ny === pos.y) return;
        positions[nodeId] = { x: nx, y: ny };
        const card = nodesLayer.querySelector(nodeSelector(nodeId));
        if (card) {
            card.style.left = `${(nx / CANVAS_W) * 100}%`;
            card.style.top = `${(ny / CANVAS_H) * 100}%`;
            const node = getTopology().nodes.find((n) => n.id === nodeId);
            const isCrashed = getLastPreview()?.bottleneckNodeId === nodeId && getActiveVerdict() && getActiveVerdict() !== 'AC';
            applyNodeOverlayPlacement(card, { pos: { x: nx, y: ny }, nodeW: NODE_W, canvasW: CANVAS_W, isCrashed: Boolean(isCrashed), hasIngressHeads: node?.type === 'client_ingress' });
        }
        refreshEdgeGeometry();
        drawMinimap();
        persistLayout();
    }

    function renderCanvas() {
        const wiringFromId = getWiringFromId();
        const toolMode = getToolMode();
        const activeKind = getActiveWireKind();
        const topology = getTopology();
        const positions = getPositions();
        const selectedNodeId = getSelectedNodeId();
        const selectedEdgeKey = getSelectedEdgeKey();
        const lastPreview = getLastPreview();
        const activeVerdict = getActiveVerdict();
        const orphanSet = new Set(Array.isArray(getOrphanIds()) ? getOrphanIds().map(String) : []);
        const loadMap = buildNodeLoadMap(lastPreview);

        stage.classList.toggle('is-wire-tool', toolMode === 'wire');
        wiringBanner.hidden = !wiringFromId && toolMode !== 'wire';
        if (wiringFromId) {
            const kindLabel = activeKind === 'auto' ? t('Tự động', 'Auto') : t(EDGE_KIND_META[activeKind]?.vi || activeKind, EDGE_KIND_META[activeKind]?.en || activeKind);
            wiringBanner.textContent = t(`Đang nối dây (${kindLabel}) từ "${wiringFromId}" — thả hoặc nhấp vào nút đích để nối, nhấn Esc để hủy.`, `Wiring (${kindLabel}) from "${wiringFromId}" — drop on or click a target node to connect, press Esc to cancel.`);
        } else if (toolMode === 'wire') {
            wiringBanner.textContent = t('Chế độ nối dây: nhấp vào nút nguồn rồi nhấp nút đích để tạo kết nối (Esc để thoát).', 'Wire tool active: click a source node, then click a target node to connect (Esc to exit).');
        }

        const nodeCards = topology.nodes.map((node) => {
            const isBottleneck = lastPreview?.bottleneckNodeId === node.id;
            const isCrashed = isBottleneck && activeVerdict && activeVerdict !== 'AC';
            return buildNodeCard({
                node,
                topology,
                pos: positions[node.id] || { x: 40, y: 40 },
                isSelected: !selectedEdgeKey && node.id === selectedNodeId,
                isCrashed,
                isBottleneck,
                activeVerdict,
                isOrphan: node.type !== 'client_ingress' && orphanSet.has(String(node.id)),
                metrics: nodeLoadMetrics(loadMap.get(String(node.id)), isCrashed),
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
                deleteNodeById,
                activeGestures,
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
            });
        });

        nodesLayer.replaceChildren(...nodeCards);
        const edgeRes = renderCanvasEdges({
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
            startAnimFrame: (id) => { animFrame = id; },
        });
        edgeRecords = edgeRes.edgeRecords;
        wirePreviewPath = edgeRes.wirePreviewPath;
        stopVisibilityCleanup = edgeRes.stopVisibility || null;
        applyTickHighlights();
        drawMinimap();
    }

    function focusNode(nodeId) {
        if (!nodeId) return;
        setSelectedEdgeKey(null);
        setSelectedNodeId(nodeId);
        renderCanvas();
        renderInspector();
        const pos = getPositions()[nodeId];
        if (pos) {
            const rect = stage.getBoundingClientRect();
            const stageW = rect.width || CANVAS_W;
            const stageH = rect.height || CANVAS_H;
            const sx = (stageW / CANVAS_W) * view.scale;
            const sy = (stageH / CANVAS_H) * view.scale;
            const cx = pos.x + NODE_W / 2;
            const cy = pos.y + NODE_H / 2;
            const screenX = view.x + cx * sx;
            const screenY = view.y + cy * sy;
            if (screenX < 40 || screenX > stageW - 40 || screenY < 40 || screenY > stageH - 40) {
                view.x = stageW / 2 - cx * sx;
                view.y = stageH / 2 - cy * sy;
                applyView();
                persistView();
            }
        }
        const sRect = stage.getBoundingClientRect();
        if (sRect.top < 0 || sRect.bottom > window.innerHeight) stage.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
        const card = nodesLayer.querySelector(nodeSelector(nodeId));
        if (card) {
            card.classList.add('is-pulse');
            clearTimeout(pulseTimer);
            pulseTimer = setTimeout(() => card.classList.remove('is-pulse'), 1400);
        }
    }

    const detachInteractions = attachCanvasInteractions({
        stage,
        minimapSvg,
        view,
        requireCtrlForWheelZoom,
        zoomAt,
        fitView,
        flashZoomHint,
        screenToWorld,
        applyView,
        persistView,
        addNodeAt,
        getWiringFromId,
        setWiringFromId,
        getSelectedEdgeKey,
        setSelectedEdgeKey,
        getSelectedNodeId,
        setToolMode,
        duplicateSelected,
        deleteSelected,
        deleteNodeById,
        activeGestures,
        undo,
        redo,
        isDisposed,
        getRoot,
        clearWireTargetHighlight,
        updateWirePreview,
        renderAll,
        renderCanvas,
    });

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => drawMinimap());
        resizeObserver.observe(stage);
    }

    return {
        wiringBanner,
        kbdHint,
        stage,
        stageViewport,
        applyView,
        refreshLabels() {
            kbdHint.textContent = t('Kéo linh kiện vào sơ đồ · Kéo chấm phải để nối dây · Nhấp dây để đổi loại · Ctrl+Z hoàn tác · Delete xoá', 'Drag components onto board · Drag right port to wire · Click a wire to change type · Ctrl+Z undo · Delete removes');
            zoomLabel.setAttribute('aria-label', t('Mức thu phóng', 'Zoom level'));
            zoomOutBtn.setAttribute('aria-label', t('Thu nhỏ', 'Zoom out'));
            zoomInBtn.setAttribute('aria-label', t('Phóng to', 'Zoom in'));
            fitBtn.textContent = t('Vừa khung', 'Fit');
            fitBtn.setAttribute('aria-label', t('Đặt lại khung nhìn vừa toàn bộ canvas', 'Reset view to fit the whole canvas'));
        },
        renderCanvas,
        setActiveTick,
        focusNode,
        dispose() {
            stopParticles();
            clearTimeout(pulseTimer);
            clearTimeout(zoomHintTimer);
            detachInteractions();
            for (const cleanup of [...activeGestures]) cleanup();
            activeGestures.clear();
            resizeObserver?.disconnect();
        },
    };
}

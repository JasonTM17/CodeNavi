import { el, svgEl } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { EDGE_KINDS, EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { edgeKeyOf, nodeMonthlyCost, suggestEdgeKind } from '../../domain/sysdesign/topology.mjs';
import { componentIconSvg, componentShapeOf, nodeShapeBackdropSvg } from './node-shapes.mjs';
import {
    CANVAS_W,
    CANVAS_H,
    NODE_W,
    NODE_H,
    MIN_SCALE,
    MAX_SCALE,
    clamp,
} from './view-helpers.mjs';

const COMPONENT_MIME = 'application/x-codenavi-component';

const NODE_COMPACT_LABELS = Object.freeze({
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

function isEditableEl(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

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
    undo = () => {},
    redo = () => {},
    renderAll,
    renderInspector,
}) {
    const connectEdge = (fromId, toId) => {
        if (typeof addEdge === 'function') return addEdge(fromId, toId);
        return toggleEdge(fromId, toId);
    };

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
    const stageSvg = svgEl('svg', {
        class: 'cn-sd-svg',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        preserveAspectRatio: 'none',
    });
    const nodesLayer = el('div', { class: 'cn-sd-nodes' });

    // --- view transform controls: zoom% + Fit overlay, minimap corner ---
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
    function zoomAtCenter(factor) {
        const rect = stage.getBoundingClientRect();
        zoomAt(rect.width / 2, rect.height / 2, view.scale * factor);
    }

    function isPhoneViewport() {
        return (
            typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(max-width: 740px)').matches
        );
    }

    function fitView() {
        const rect = stage.getBoundingClientRect();
        const stageW = rect.width > 0 ? rect.width : CANVAS_W;
        const stageH = rect.height > 0 ? rect.height : CANVAS_H;
        // Phone studio floats the goal island above and the selection strip
        // below the canvas, so keep the fitted world clear of both overlays.
        const phone = isPhoneViewport();
        const insetTop = phone ? 76 : 0;
        const insetBottom = phone ? 60 : 0;
        const insetSide = phone ? 6 : 0;
        const availW = Math.max(1, stageW - insetSide * 2);
        const availH = Math.max(1, stageH - insetTop - insetBottom);
        const minScale = phone ? 0.3 : MIN_SCALE;
        const scale = clamp(minScale, MAX_SCALE, Math.min(availW / CANVAS_W, availH / CANVAS_H));
        view.scale = scale;
        view.x = insetSide + (availW - CANVAS_W * scale) / 2;
        view.y = insetTop + (availH - CANVAS_H * scale) / 2;
        applyView();
        persistView();
    }

    const zoomOutBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: '−',
        'aria-label': t('Thu nhỏ', 'Zoom out'),
        onclick: () => zoomAtCenter(1 / 1.25),
    });
    const zoomInBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: '+',
        'aria-label': t('Phóng to', 'Zoom in'),
        onclick: () => zoomAtCenter(1.25),
    });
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
        onclick: (ev) => {
            ev.stopPropagation();
            hudTogglePlay?.();
        },
    });
    const liveHud = el('div', {
        class: 'cn-sd-live-hud',
        role: 'status',
        'aria-live': 'off',
        hidden: true,
    }, [hudDot, hudText, hudAlert, hudPlayBtn]);

    const zoomHint = el('div', {
        class: 'cn-sd-zoom-hint',
        hidden: true,
        'aria-hidden': 'true',
        text: t('Giữ Ctrl + cuộn để thu phóng', 'Hold Ctrl + scroll to zoom'),
    });
    let zoomHintTimer = null;
    let lastZoomHintAt = 0;
    function flashZoomHint() {
        const now = Date.now();
        if (now - lastZoomHintAt < 4000) return;
        lastZoomHintAt = now;
        zoomHint.textContent = t('Giữ Ctrl + cuộn để thu phóng', 'Hold Ctrl + scroll to zoom');
        zoomHint.hidden = false;
        clearTimeout(zoomHintTimer);
        zoomHintTimer = setTimeout(() => {
            zoomHint.hidden = true;
        }, 1600);
    }

    const stage = el('div', { class: 'cn-sd-stage' }, [stageSvg, nodesLayer, liveHud, zoomHint, zoomOverlay, minimapSvg]);

    let activeTickState = null;

    function applyTickHighlights() {
        const overloadedSet = new Set(
            Array.isArray(activeTickState?.tick?.overloadedNodeIds)
                ? activeTickState.tick.overloadedNodeIds.map(String)
                : [],
        );
        for (const card of nodesLayer.children) {
            const nid = card.getAttribute('data-node-id');
            card.classList.toggle('is-tick-overloaded', Boolean(nid && overloadedSet.has(nid)));
        }
        for (const rec of edgeRecords) {
            const hot = overloadedSet.has(String(rec.edge.to));
            rec.path.classList.toggle('is-tick-hot', hot);
        }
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
        const isHot = hasOverload || Number(tick.errorRate ?? 0) > 0.05 || Boolean(tick.circuitOpen);
        liveHud.classList.toggle('is-hot', isHot);
        const totalLabel = Number.isFinite(meta.total) ? `/${meta.total}` : '';
        const tickNum = Number.isFinite(meta.index) ? meta.index + 1 : tick.tick;
        const waveLabel = meta.waveTitle || tick.waveId || t('Đợt', 'Wave');
        const rpsDel = Math.round(Number(tick.deliveredRps ?? 0));
        const rpsIn = Math.round(Number(tick.rps ?? 0));
        const p95 = Math.round(Number(tick.p95LatencyMs ?? 0));
        const err = (Number(tick.errorRate ?? 0) * 100).toFixed(1);
        hudText.textContent = `Tick ${tickNum}${totalLabel} · ${waveLabel} · ${rpsDel}/${rpsIn} RPS · p95 ${p95}ms · ${t('Lỗi', 'Err')} ${err}%`;
        if (tick.circuitOpen) {
            hudAlert.hidden = false;
            hudAlert.textContent = t('⚡ MẠCH NGẮT', '⚡ CIRCUIT OPEN');
        } else if (hasOverload) {
            hudAlert.hidden = false;
            hudAlert.textContent = t(
                `⚠ Quá tải: ${tick.overloadedNodeIds.slice(0, 2).join(', ')}`,
                `⚠ Overloaded: ${tick.overloadedNodeIds.slice(0, 2).join(', ')}`,
            );
        } else {
            hudAlert.hidden = true;
        }
        hudPlayBtn.hidden = !hudTogglePlay;
        hudPlayBtn.textContent = meta.playing ? '⏸' : '▶';
        applyTickHighlights();
    }

    function screenToWorld(clientX, clientY) {
        const rect = stage.getBoundingClientRect();
        const wx = ((clientX - rect.left - view.x) / view.scale) * (CANVAS_W / Math.max(1, rect.width));
        const wy = ((clientY - rect.top - view.y) / view.scale) * (CANVAS_H / Math.max(1, rect.height));
        return { x: wx, y: wy };
    }

    /** Refresh locale-dependent static copy without rebuilding the view transform. */
    function refreshLabels() {
        kbdHint.textContent = t(
            'Kéo linh kiện vào sơ đồ · Kéo chấm phải để nối dây · Nhấp dây để đổi loại · Ctrl+Z hoàn tác · Delete xoá',
            'Drag components onto board · Drag right port to wire · Click a wire to change type · Ctrl+Z undo · Delete removes',
        );
        zoomLabel.setAttribute('aria-label', t('Mức thu phóng', 'Zoom level'));
        zoomOutBtn.setAttribute('aria-label', t('Thu nhỏ', 'Zoom out'));
        zoomInBtn.setAttribute('aria-label', t('Phóng to', 'Zoom in'));
        fitBtn.textContent = t('Vừa khung', 'Fit');
        fitBtn.setAttribute('aria-label', t('Đặt lại khung nhìn vừa toàn bộ canvas', 'Reset view to fit the whole canvas'));
    }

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

    function drawMinimap() {
        const topology = getTopology();
        const positions = getPositions();
        minimapSvg.replaceChildren();
        for (const node of topology.nodes) {
            const p = positions[node.id];
            if (!p) continue;
            const r = svgEl('rect', {
                x: p.x,
                y: p.y,
                width: NODE_W,
                height: NODE_H,
                rx: 8,
                class: 'cn-sd-minimap-node',
            });
            minimapSvg.append(r);
        }
        const cw = stage.clientWidth || CANVAS_W;
        const ch = stage.clientHeight || CANVAS_H;
        const vx = clamp(0, CANVAS_W, (-view.x * (CANVAS_W / cw)) / view.scale);
        const vy = clamp(0, CANVAS_H, (-view.y * (CANVAS_H / ch)) / view.scale);
        const vw = clamp(0, CANVAS_W - vx, CANVAS_W / view.scale);
        const vh = clamp(0, CANVAS_H - vy, CANVAS_H / view.scale);
        const vp = svgEl('rect', {
            x: vx.toFixed(1),
            y: vy.toFixed(1),
            width: vw.toFixed(1),
            height: vh.toFixed(1),
            rx: 4,
            class: 'cn-sd-minimap-viewport',
        });
        minimapSvg.append(vp);
    }

    // --- Drag-and-drop components from toolbox onto exact canvas coordinates ---
    const onStageDragOver = (ev) => {
        const types = Array.from(ev.dataTransfer?.types || []);
        if (!types.includes(COMPONENT_MIME) && !types.includes('text/plain')) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
        stage.classList.add('is-drop-target');
    };
    const onStageDragLeave = (ev) => {
        if (!stage.contains(ev.relatedTarget)) {
            stage.classList.remove('is-drop-target');
        }
    };
    const onStageDrop = (ev) => {
        stage.classList.remove('is-drop-target');
        const type =
            ev.dataTransfer?.getData(COMPONENT_MIME) ||
            ev.dataTransfer?.getData('text/plain') ||
            '';
        if (!type || !Object.hasOwn(CATALOG_BY_TYPE, type)) return;
        ev.preventDefault();
        const pt = screenToWorld(ev.clientX, ev.clientY);
        const wx = clamp(8, CANVAS_W - NODE_W - 8, Math.round(pt.x - NODE_W / 2));
        const wy = clamp(8, CANVAS_H - NODE_H - 8, Math.round(pt.y - NODE_H / 2));
        addNodeAt(type, wx, wy);
    };
    stage.addEventListener('dragover', onStageDragOver);
    stage.addEventListener('dragleave', onStageDragLeave);
    stage.addEventListener('drop', onStageDrop);

    // Wheel zoom at cursor. In Game Studio mode, bare scroll scrolls the page naturally
    // (200Lab/Figma/Excalidraw UX) and only Ctrl/Cmd+Wheel (or trackpad pinch) zooms.
    stage.addEventListener(
        'wheel',
        (ev) => {
            if (requireCtrlForWheelZoom && !ev.ctrlKey && !ev.metaKey) {
                flashZoomHint();
                return;
            }
            ev.preventDefault();
            const rect = stage.getBoundingClientRect();
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;
            const damping = ev.ctrlKey || ev.metaKey ? 0.0045 : 0.0018;
            const factor = Math.exp(-ev.deltaY * damping);
            zoomAt(mx, my, view.scale * factor);
        },
        { passive: false },
    );

    // Double-click empty stage space to smoothly fit/reset view.
    stage.addEventListener('dblclick', (ev) => {
        if (
            ev.target.closest('.cn-sd-node') ||
            ev.target.closest('.cn-sd-edge-group') ||
            ev.target.closest('.cn-sd-zoom') ||
            ev.target.closest('.cn-sd-minimap') ||
            ev.target.closest('.cn-sd-live-hud')
        ) {
            return;
        }
        fitView();
    });

    // Drag empty stage space to pan the view; plain click clears edge selection.
    stage.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (
            ev.target.closest('.cn-sd-node') ||
            ev.target.closest('[data-edge]') ||
            ev.target.closest('.cn-sd-edge-group') ||
            ev.target.closest('.cn-sd-zoom') ||
            ev.target.closest('.cn-sd-minimap') ||
            ev.target.closest('.cn-sd-live-hud')
        ) {
            return;
        }
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origX = view.x;
        const origY = view.y;
        let moved = false;
        stage.classList.add('is-panning');
        const cleanup = () => {
            stage.classList.remove('is-panning');
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) {
                cleanup();
                return;
            }
            const dx = moveEv.clientX - startX;
            const dy = moveEv.clientY - startY;
            if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
            view.x = origX + dx;
            view.y = origY + dy;
            applyView();
        };
        const onUp = () => {
            cleanup();
            if (moved) {
                persistView();
            } else if (getWiringFromId()) {
                setWiringFromId(null);
                renderCanvas();
            } else if (getSelectedEdgeKey()) {
                setSelectedEdgeKey(null);
                renderAll();
            }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    });

    function panToMinimapEvent(ev) {
        const mRect = minimapSvg.getBoundingClientRect();
        if (mRect.width <= 0 || mRect.height <= 0) return;
        const wx = clamp(0, CANVAS_W, ((ev.clientX - mRect.left) / mRect.width) * CANVAS_W);
        const wy = clamp(0, CANVAS_H, ((ev.clientY - mRect.top) / mRect.height) * CANVAS_H);
        const sRect = stage.getBoundingClientRect();
        const stageW = sRect.width || CANVAS_W;
        const stageH = sRect.height || CANVAS_H;
        const sx = (stageW / CANVAS_W) * view.scale;
        const sy = (stageH / CANVAS_H) * view.scale;
        view.x = stageW / 2 - wx * sx;
        view.y = stageH / 2 - wy * sy;
        applyView();
    }

    const onMinimapPointerDown = (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        ev.preventDefault();
        panToMinimapEvent(ev);
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) {
                cleanup();
                return;
            }
            panToMinimapEvent(moveEv);
        };
        const onUp = () => {
            cleanup();
            persistView();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    };
    minimapSvg.addEventListener('pointerdown', onMinimapPointerDown);

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => drawMinimap());
        resizeObserver.observe(stage);
    }

    let animFrame = null;
    let edgeRecords = [];
    let wirePreviewPath = null;
    let pulseTimer = null;
    let hoveredTargetId = null;

    function compactRps(val) {
        const n = Number(val) || 0;
        if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
        return `${Math.round(n)}`;
    }

    function buildNodeLoadMap(lastPreview) {
        const map = new Map();
        const list = Array.isArray(lastPreview?.nodeLoad) ? lastPreview.nodeLoad : [];
        for (const entry of list) {
            if (entry && entry.nodeId) map.set(String(entry.nodeId), entry);
        }
        return map;
    }

    function nodeLoadMetrics(load, isCrashed) {
        if (!load) return null;
        const cap = Number(load.capacityRps) || 0;
        const peak = Number(load.peakRps) || 0;
        const rawUtil = Number(load.peakUtilization);
        const util = Number.isFinite(rawUtil) ? rawUtil : (cap > 0 ? peak / cap : 0);
        const pct = Math.max(0, Math.round(util * 100));
        const state = isCrashed || load.overloaded === true || util >= 1 ? 'crash' : util >= 0.75 ? 'warn' : 'ok';
        return { cap, peak, util, pct, state };
    }

    function wireBezier(x1, y1, x2, y2, curveOffset = 0) {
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

    function clearWireTargetHighlight() {
        if (hoveredTargetId) {
            for (const card of nodesLayer.children) {
                card.classList.remove('is-wire-target');
            }
            hoveredTargetId = null;
        }
    }

    function setWireTargetHighlight(nodeId) {
        if (hoveredTargetId === nodeId) return;
        clearWireTargetHighlight();
        if (nodeId) {
            const card = nodesLayer.querySelector(`[data-node-id="${nodeId}"]`);
            if (card) card.classList.add('is-wire-target');
            hoveredTargetId = nodeId;
        }
    }

    function previewWireKind(fromId, targetNodeId = null) {
        const activeKind = getActiveWireKind();
        if (activeKind && activeKind !== 'auto' && EDGE_KINDS.includes(activeKind)) return activeKind;
        const topology = getTopology();
        const fromNode = topology.nodes.find((n) => n.id === fromId);
        const toNode = targetNodeId ? topology.nodes.find((n) => n.id === targetNodeId) : null;
        return suggestEdgeKind(fromNode, toNode);
    }

    function updateWirePreviewFromCoords(fromId, wx, wy, targetNodeId = null) {
        if (!fromId || !wirePreviewPath) {
            if (wirePreviewPath) wirePreviewPath.setAttribute('visibility', 'hidden');
            return;
        }
        const fromPos = getPositions()[fromId];
        if (!fromPos) return;
        const x1 = fromPos.x + NODE_W;
        const y1 = fromPos.y + NODE_H / 2;
        const targetPos = targetNodeId ? getPositions()[targetNodeId] : null;
        const x2 = targetPos ? targetPos.x : wx;
        const y2 = targetPos ? targetPos.y + NODE_H / 2 : wy;
        const kind = previewWireKind(fromId, targetNodeId);
        wirePreviewPath.setAttribute('class', `cn-sd-wire-preview is-kind-${kind}`);
        wirePreviewPath.setAttribute('d', wireBezier(x1, y1, x2, y2));
        wirePreviewPath.setAttribute('visibility', 'visible');
    }

    function updateWirePreview(ev) {
        const fromId = getWiringFromId();
        if (!fromId) {
            if (wirePreviewPath) wirePreviewPath.setAttribute('visibility', 'hidden');
            clearWireTargetHighlight();
            return;
        }
        const targetCard = ev.target?.closest?.('.cn-sd-node');
        const targetId = targetCard?.getAttribute?.('data-node-id');
        const validTarget = targetId && targetId !== fromId ? targetId : null;
        setWireTargetHighlight(validTarget);
        const pt = screenToWorld(ev.clientX, ev.clientY);
        updateWirePreviewFromCoords(fromId, pt.x, pt.y, validTarget);
    }

    function onStagePointerMove(ev) {
        if (getWiringFromId()) updateWirePreview(ev);
    }

    function onWindowKeyDown(ev) {
        if (isDisposed() || !getRoot().isConnected) return;
        // A modal sheet/dialog owns the keyboard: never mutate the board behind it.
        if (typeof document !== 'undefined' && document.body?.classList?.contains('cn-modal-open')) return;
        const inEditable = isEditableEl(ev.target);
        if (ev.key === 'Escape') {
            if (getWiringFromId()) {
                setWiringFromId(null);
                clearWireTargetHighlight();
                renderCanvas();
            } else if (getSelectedEdgeKey()) {
                setSelectedEdgeKey(null);
                renderAll();
            }
            return;
        }
        if (inEditable) return;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
            ev.preventDefault();
            if (ev.shiftKey) redo();
            else undo();
            return;
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
            ev.preventDefault();
            redo();
            return;
        }
        if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && getRoot().contains(ev.target)) {
            const k = ev.key.toLowerCase();
            if (k === 'v') {
                setToolMode('select');
                return;
            }
            if (k === 'w') {
                setToolMode('wire');
                return;
            }
            if (k === 'f') {
                ev.preventDefault();
                fitView();
                return;
            }
            if (k === 'd' && getSelectedNodeId()) {
                ev.preventDefault();
                duplicateSelected();
                return;
            }
        }
        if ((ev.key === 'Delete' || ev.key === 'Backspace') && getRoot().contains(ev.target)) {
            if (getSelectedEdgeKey() || (getSelectedNodeId() && ev.target === getRoot())) {
                ev.preventDefault();
                deleteSelected();
            } else if (getSelectedEdgeKey()) {
                ev.preventDefault();
                deleteSelected();
            }
        }
    }

    stage.addEventListener('pointermove', onStagePointerMove);
    window.addEventListener('keydown', onWindowKeyDown);

    function stopParticles() {
        if (animFrame) {
            cancelAnimationFrame(animFrame);
            animFrame = null;
        }
    }

    function computeEdgeOffsets(edges) {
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

    function edgePathD(fromPos, toPos, curveOffset = 0) {
        const x1 = fromPos.x + NODE_W;
        const y1 = fromPos.y + NODE_H / 2;
        const x2 = toPos.x;
        const y2 = toPos.y + NODE_H / 2;
        return wireBezier(x1, y1, x2, y2, curveOffset);
    }

    function shortEdgeBadgeText(edge) {
        const kind = edge.kind || 'sync';
        const meta = EDGE_KIND_META[kind] || EDGE_KIND_META.sync;
        const label = t(meta.shortVi, meta.shortEn);
        const w = Number(edge.weight);
        if (Number.isFinite(w) && Math.abs(w - 1) > 0.01) {
            return `${label} ×${w.toFixed(1).replace(/\.0$/, '')}`;
        }
        return label;
    }

    function positionEdgeLabel(rec) {
        if (!rec.labelGroup || !rec.path) return;
        try {
            const len = rec.path._cnLen || (rec.path._cnLen = rec.path.getTotalLength());
            const pt = rec.path.getPointAtLength(len * 0.5);
            rec.labelGroup.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
        } catch {}
    }

    function buildArrowMarker(defs, id, className) {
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

    function renderEdges() {
        const topology = getTopology();
        const positions = getPositions();
        const lastPreview = getLastPreview();
        const activeVerdict = getActiveVerdict();
        const selectedEdgeKey = getSelectedEdgeKey();
        const loadMap = buildNodeLoadMap(lastPreview);
        const offsets = computeEdgeOffsets(topology.edges);
        stopParticles();
        stageSvg.replaceChildren();
        edgeRecords = [];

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

            // Show midpoint pill badge for non-default kinds, weighted edges, or selected edge.
            const hasWeight = Number.isFinite(Number(edge.weight)) && Math.abs(Number(edge.weight) - 1) > 0.01;
            let labelGroup = null;
            if (kind !== 'sync' || hasWeight || isSelected) {
                const badgeText = shortEdgeBadgeText(edge);
                const pillW = Math.max(40, badgeText.length * 6.4 + 12);
                labelGroup = svgEl('g', {
                    class: `cn-sd-edge-label is-kind-${kind}${isSelected ? ' selected' : ''}`,
                });
                labelGroup.append(
                    svgEl('rect', {
                        x: (-pillW / 2).toFixed(1),
                        y: '-9',
                        width: pillW.toFixed(1),
                        height: '18',
                        rx: '4',
                        class: 'cn-sd-edge-label-bg',
                    }),
                    svgEl('text', {
                        x: '0',
                        y: '3.5',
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

        // Live dashed cursor wiring preview line (on top of edges, below particles).
        wirePreviewPath = svgEl('path', {
            class: 'cn-sd-wire-preview',
            d: 'M 0 0',
            visibility: 'hidden',
        });
        stageSvg.append(wirePreviewPath);

        // Multi-packet traffic stream (3 staggered packets per edge, colored by severity or kind).
        if (lastPreview && particlePaths.length > 0 && !reducedMotion()) {
            const particles = [];
            particlePaths.forEach(({ path, kind, hot, warn }, idx) => {
                const stateClass = hot ? ' hot' : warn ? ' warn' : ` is-kind-${kind}`;
                const speed = hot ? 0.78 : warn ? 0.65 : kind === 'async' ? 0.42 : 0.54;
                const radius = hot ? 4.2 : 3.2;
                for (let slot = 0; slot < 3; slot += 1) {
                    const circle = svgEl('circle', {
                        r: radius,
                        class: `cn-sd-particle${stateClass}`,
                    });
                    stageSvg.append(circle);
                    particles.push({
                        path,
                        circle,
                        speed,
                        phase: ((slot / 3) + idx * 0.17) % 1,
                    });
                }
            });
            let lastTs = performance.now();
            const step = (now) => {
                if (isDisposed() || !getRoot().isConnected || document.hidden || reducedMotion()) {
                    animFrame = null;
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
                animFrame = requestAnimationFrame(step);
            };
            animFrame = requestAnimationFrame(step);
        }
    }

    // Update edge paths, hitboxes & midpoint labels in place during drags.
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
        for (const card of nodesLayer.children) {
            card.classList.toggle('selected', card.getAttribute('data-node-id') === nodeId);
        }
        for (const g of stageSvg.querySelectorAll('.cn-sd-edge-group')) {
            g.classList.remove('selected');
        }
        for (const p of stageSvg.querySelectorAll('.cn-sd-edge.selected')) {
            p.classList.remove('selected');
        }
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
        const card = nodesLayer.querySelector(`[data-node-id="${nodeId}"]`);
        if (card) {
            card.style.left = `${(nx / CANVAS_W) * 100}%`;
            card.style.top = `${(ny / CANVAS_H) * 100}%`;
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
            const kindLabel = activeKind === 'auto'
                ? t('Tự động', 'Auto')
                : t(EDGE_KIND_META[activeKind]?.vi || activeKind, EDGE_KIND_META[activeKind]?.en || activeKind);
            wiringBanner.textContent = t(
                `Đang nối dây (${kindLabel}) từ "${wiringFromId}" — thả hoặc nhấp vào nút đích để nối, nhấn Esc để hủy.`,
                `Wiring (${kindLabel}) from "${wiringFromId}" — drop on or click a target node to connect, press Esc to cancel.`,
            );
        } else if (toolMode === 'wire') {
            wiringBanner.textContent = t(
                'Chế độ nối dây: nhấp vào nút nguồn rồi nhấp nút đích để tạo kết nối (Esc để thoát).',
                'Wire tool active: click a source node, then click a target node to connect (Esc to exit).',
            );
        }

        const nodeCards = topology.nodes.map((node) => {
            const def = CATALOG_BY_TYPE[node.type] || { icon: '⚙', title: node.type, viTitle: node.type };
            const pos = positions[node.id] || { x: 40, y: 40 };
            const isSelected = !selectedEdgeKey && node.id === selectedNodeId;
            const isBottleneck = lastPreview?.bottleneckNodeId === node.id;
            const isCrashed = isBottleneck && activeVerdict && activeVerdict !== 'AC';
            const isOrphan = node.type !== 'client_ingress' && orphanSet.has(String(node.id));
            const metrics = nodeLoadMetrics(loadMap.get(String(node.id)), isCrashed);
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

            // Smooth Drag-to-Connect directly from Output port (with magnetic snap to target nodes).
            outPort.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0) return;
                ev.stopPropagation();
                outPort._cnDragged = false;
                const startX = ev.clientX;
                const startY = ev.clientY;
                let dragged = false;
                const cleanup = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                    clearWireTargetHighlight();
                };
                const onMove = (moveEv) => {
                    if (isDisposed() || !getRoot().isConnected) {
                        cleanup();
                        return;
                    }
                    const dist = Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY);
                    if (!dragged && dist > 6) {
                        dragged = true;
                        outPort._cnDragged = true;
                        if (getWiringFromId() !== node.id) {
                            setWiringFromId(node.id);
                        }
                    }
                    if (!dragged) return;
                    const hitEl = document.elementFromPoint(moveEv.clientX, moveEv.clientY);
                    const targetCard = hitEl?.closest?.('.cn-sd-node');
                    const targetId = targetCard?.getAttribute?.('data-node-id');
                    const validTarget = targetId && targetId !== node.id ? targetId : null;
                    setWireTargetHighlight(validTarget);
                    const pt = screenToWorld(moveEv.clientX, moveEv.clientY);
                    updateWirePreviewFromCoords(node.id, pt.x, pt.y, validTarget);
                };
                const onUp = (upEv) => {
                    cleanup();
                    if (!dragged) return;
                    const hitEl = document.elementFromPoint(upEv.clientX, upEv.clientY);
                    const targetCard = hitEl?.closest?.('.cn-sd-node');
                    const targetId = targetCard?.getAttribute?.('data-node-id');
                    if (targetId && targetId !== node.id) {
                        connectEdge(node.id, targetId);
                    } else {
                        setWiringFromId(null);
                        renderCanvas();
                    }
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            });

            const meterBar = metrics
                ? el('div', {
                      class: `cn-sd-node-load is-${metrics.state}`,
                      'aria-label': `${t('Tải đỉnh', 'Peak load')} ${compactRps(metrics.peak)} RPS (${metrics.pct}%)`,
                  }, [
                      svgEl('svg', {
                          class: 'cn-sd-node-meter',
                          viewBox: '0 0 100 4',
                          preserveAspectRatio: 'none',
                          'aria-hidden': 'true',
                      }, [
                          svgEl('rect', { x: '0', y: '0', width: '100', height: '4', rx: '2', class: 'cn-sd-node-meter-track' }),
                          svgEl('rect', {
                              x: '0',
                              y: '0',
                              width: String(Math.min(100, metrics.pct)),
                              height: '4',
                              rx: '2',
                              class: `cn-sd-node-meter-fill is-${metrics.state}`,
                          }),
                      ]),
                      el('span', {
                          class: 'cn-sd-node-load-text',
                          text: `${compactRps(metrics.peak)} RPS · ${metrics.pct}%`,
                      }),
                  ])
                : null;

            const shape = componentShapeOf(node.type);
            const shapeBackdrop = nodeShapeBackdropSvg(shape);
            const loadClass = metrics ? ` is-load-${metrics.state}` : '';
            const canDeleteNode = !(
                node.type === 'client_ingress' &&
                topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1
            );
            const quickActions = isSelected
                ? el('div', { class: 'cn-sd-node-actions', role: 'toolbar', 'aria-label': t('Thao tác nhanh khối', 'Node quick actions') }, [
                      el('button', {
                          type: 'button',
                          class: 'cn-sd-node-act',
                          title: t('Nối dây từ khối này (W)', 'Wire from this node (W)'),
                          'aria-label': `${t('Nối dây từ', 'Wire from')} ${node.id}`,
                          text: '⟿',
                          onclick: (ev) => {
                              ev.stopPropagation();
                              setWiringFromId(node.id);
                              renderCanvas();
                          },
                      }),
                      node.type !== 'client_ingress'
                          ? el('button', {
                                type: 'button',
                                class: 'cn-sd-node-act',
                                title: t('Nhân bản khối (D)', 'Clone node (D)'),
                                'aria-label': `${t('Nhân bản', 'Clone')} ${node.id}`,
                                text: '⧉',
                                onclick: (ev) => {
                                    ev.stopPropagation();
                                    duplicateSelected();
                                },
                            })
                          : null,
                      canDeleteNode
                          ? el('button', {
                                type: 'button',
                                class: 'cn-sd-node-act is-danger',
                                title: t('Xóa khối (Delete)', 'Delete node (Delete)'),
                                'aria-label': `${t('Xóa', 'Delete')} ${node.id}`,
                                text: '✕',
                                onclick: (ev) => {
                                    ev.stopPropagation();
                                    deleteSelected();
                                },
                            })
                          : null,
                  ].filter(Boolean))
                : null;
            const card = el('div', {
                class: `cn-sd-node${isSelected ? ' selected' : ''}${isCrashed ? ' bottleneck' : isBottleneck && activeVerdict === 'AC' ? ' healthy' : ''}${isOrphan ? ' is-orphan' : ''}${loadClass}${wiringFromId === node.id ? ' is-wire-source' : ''}`,
                style: `left:${(pos.x / CANVAS_W) * 100}%;top:${(pos.y / CANVAS_H) * 100}%;width:${(NODE_W / CANVAS_W) * 100}%;height:${(NODE_H / CANVAS_H) * 100}%`,
                'data-node-id': node.id,
                'data-node-type': node.type,
                'data-node-category': def.category || 'unknown',
                'data-node-shape': shape,
                tabindex: '0',
                role: 'group',
                'aria-label': `${node.id} — ${t(def.viTitle, def.title)}`,
            }, [
                shapeBackdrop,
                quickActions,
                inPort,
                isCrashed ? el('span', { class: 'cn-sd-crash-pill', text: 'CRASHED' }) : null,
                el('div', { class: 'cn-sd-node-row' }, [
                    el('span', { class: `cn-sd-node-badge is-${def.category || 'compute'}`, 'aria-hidden': 'true' }, [
                        componentIconSvg(node.type, 14),
                    ]),
                    el('div', { class: 'cn-sd-node-info' }, [
                        el('div', { class: 'cn-sd-node-head' }, [
                            el('span', {
                                class: 'cn-sd-node-title',
                                text: NODE_COMPACT_LABELS[node.type]
                                    ? t(NODE_COMPACT_LABELS[node.type][0], NODE_COMPACT_LABELS[node.type][1])
                                    : t(def.viTitle, def.title),
                                title: `${t(def.viTitle, def.title)} (${node.id} · ${tierLabel})`,
                            }),
                            replicas > 1
                                ? el('span', { class: 'cn-sd-node-rep', text: `×${replicas}` })
                                : null,
                            !isCrashed && isOrphan
                                ? el('span', { class: 'cn-sd-orphan-pill', text: t('Chưa nối', 'Unwired') })
                                : null,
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

            card.addEventListener('keydown', (ev) => {
                if (ev.target !== card) return;
                const step = ev.shiftKey ? 1 : 8;
                let handled = true;
                if (ev.key === 'Enter' || ev.key === ' ') {
                    if (getToolMode() === 'wire') {
                        const fromId = getWiringFromId();
                        if (!fromId) {
                            setWiringFromId(node.id);
                            renderCanvas();
                        } else if (fromId !== node.id) {
                            connectEdge(fromId, node.id);
                        } else {
                            setWiringFromId(null);
                            renderCanvas();
                        }
                    } else {
                        selectNodeInPlace(node.id);
                    }
                } else if (ev.key === 'ArrowLeft') nudgeNode(node.id, -step, 0);
                else if (ev.key === 'ArrowRight') nudgeNode(node.id, step, 0);
                else if (ev.key === 'ArrowUp') nudgeNode(node.id, 0, -step);
                else if (ev.key === 'ArrowDown') nudgeNode(node.id, 0, step);
                else handled = false;
                if (handled) ev.preventDefault();
            });

            card.addEventListener('pointerdown', (ev) => {
                if (ev.target.closest('button')) return;
                // In Wire Tool mode, clicking any node starts or completes a wire.
                if (getToolMode() === 'wire') {
                    ev.stopPropagation();
                    const fromId = getWiringFromId();
                    if (!fromId) {
                        setWiringFromId(node.id);
                        renderCanvas();
                    } else if (fromId !== node.id) {
                        clearWireTargetHighlight();
                        connectEdge(fromId, node.id);
                    } else {
                        setWiringFromId(null);
                        renderCanvas();
                    }
                    return;
                }
                // In Select mode, if a click-to-wire session is already active, clicking another node completes it!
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
                };

                const onMove = (moveEv) => {
                    if (isDisposed() || !getRoot().isConnected) {
                        cleanup();
                        return;
                    }
                    const dxPx = moveEv.clientX - startX;
                    const dyPx = moveEv.clientY - startY;
                    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) moved = true;
                    const rawX = origX + dxPx * wpx;
                    const rawY = origY + dyPx * wpy;
                    const snappedX = moveEv.shiftKey ? Math.round(rawX) : Math.round(rawX / 10) * 10;
                    const snappedY = moveEv.shiftKey ? Math.round(rawY) : Math.round(rawY / 10) * 10;
                    const nx = clamp(8, CANVAS_W - NODE_W - 8, snappedX);
                    const ny = clamp(8, CANVAS_H - NODE_H - 8, snappedY);
                    getPositions()[node.id] = { x: nx, y: ny };
                    card.style.left = `${(nx / CANVAS_W) * 100}%`;
                    card.style.top = `${(ny / CANVAS_H) * 100}%`;
                    refreshEdgeGeometry();
                    drawMinimap();
                };

                const onUp = () => {
                    cleanup();
                    if (moved) persistLayout();
                    renderAll();
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            });

            return card;
        });

        nodesLayer.replaceChildren(...nodeCards);
        renderEdges();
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
        if (sRect.top < 0 || sRect.bottom > window.innerHeight) {
            stage.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
        }
        const card = nodesLayer.querySelector(`[data-node-id="${nodeId}"]`);
        if (card) {
            card.classList.add('is-pulse');
            clearTimeout(pulseTimer);
            pulseTimer = setTimeout(() => card.classList.remove('is-pulse'), 1400);
        }
    }

    return {
        wiringBanner,
        kbdHint,
        stage,
        applyView,
        refreshLabels,
        renderCanvas,
        setActiveTick,
        focusNode,
        dispose() {
            stopParticles();
            clearTimeout(pulseTimer);
            clearTimeout(zoomHintTimer);
            minimapSvg.removeEventListener('pointerdown', onMinimapPointerDown);
            stage.removeEventListener('dragover', onStageDragOver);
            stage.removeEventListener('dragleave', onStageDragLeave);
            stage.removeEventListener('drop', onStageDrop);
            stage.removeEventListener('pointermove', onStagePointerMove);
            window.removeEventListener('keydown', onWindowKeyDown);
            resizeObserver?.disconnect();
        },
    };
}
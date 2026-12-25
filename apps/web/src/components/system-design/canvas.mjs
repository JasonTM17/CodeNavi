import { el, svgEl } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { nodeMonthlyCost } from '../../domain/sysdesign/topology.mjs';
import {
    CANVAS_W,
    CANVAS_H,
    NODE_W,
    NODE_H,
    MIN_SCALE,
    MAX_SCALE,
    clamp,
} from './view-helpers.mjs';

/** Canvas rendering and view interactions; topology mutations stay in the workbench. */
export function createSysDesignCanvas({
    t,
    view,
    tierLabelOf,
    getTopology,
    getPositions,
    getSelectedNodeId,
    getWiringFromId,
    setWiringFromId,
    getLastPreview,
    getActiveVerdict,
    setSelectedNodeId,
    isDisposed,
    getRoot,
    persistLayout,
    persistView,
    toggleEdge,
    renderAll,
    renderInspector,
}) {
    const reducedMotion = () =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;

    const wiringBanner = el('div', { class: 'cn-sd-wiring-hint', hidden: true });
    const kbdHint = el('p', {
        class: 'cn-sd-kbd-hint',
        text: t(
            'Bàn phím: Tab tới một nút, Enter/Space để chọn, các phím mũi tên để di chuyển nút (8px, Shift = 1px); hoặc sửa trực tiếp trong Topology JSON.',
            'Keyboard: Tab to a node, Enter/Space to select, arrow keys to nudge the node (8px, Shift = 1px); or edit the Topology JSON directly.',
        ),
    });
    const stageSvg = svgEl('svg', {
        class: 'cn-sd-svg',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        preserveAspectRatio: 'none',
    });
    const nodesLayer = el('div', { class: 'cn-sd-nodes' });

    // --- view transform controls: zoom% + Fit overlay, minimap corner ---
    const zoomLabel = el('span', {
        class: 'cn-sd-zoom-label',
        role: 'group',
        'aria-label': t('Mức thu phóng', 'Zoom level'),
        text: '100%',
    });
    function zoomAtCenter(factor) {
        const rect = stage.getBoundingClientRect();
        zoomAt(rect.width / 2, rect.height / 2, view.scale * factor);
    }

    function fitView() {
        const rect = stage.getBoundingClientRect();
        const stageW = rect.width > 0 ? rect.width : CANVAS_W;
        const stageH = rect.height > 0 ? rect.height : CANVAS_H;
        const scale = clamp(MIN_SCALE, MAX_SCALE, Math.min(stageW / CANVAS_W, stageH / CANVAS_H));
        view.scale = scale;
        view.x = (stageW - CANVAS_W * scale) / 2;
        view.y = (stageH - CANVAS_H * scale) / 2;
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
        'aria-hidden': 'true',
    });

    const stage = el('div', { class: 'cn-sd-stage' }, [stageSvg, nodesLayer, zoomOverlay, minimapSvg]);

    /** Refresh locale-dependent static copy without rebuilding the view transform. */
    function refreshLabels() {
        kbdHint.textContent = t(
            'Bàn phím: Tab tới một nút, Enter/Space để chọn, các phím mũi tên để di chuyển nút (8px, Shift = 1px); hoặc sửa trực tiếp trong Topology JSON.',
            'Keyboard: Tab to a node, Enter/Space to select, arrow keys to nudge the node (8px, Shift = 1px); or edit the Topology JSON directly.',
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

    // Wheel zoom at cursor. Decision (phase 06): plain wheel over the stage zooms at the
    // cursor (preventDefault, so the page does not scroll); Ctrl+wheel zooms faster.
    stage.addEventListener(
        'wheel',
        (ev) => {
            ev.preventDefault();
            const rect = stage.getBoundingClientRect();
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;
            const factor = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0022));
            zoomAt(mx, my, view.scale * factor);
        },
        { passive: false },
    );

    // Drag empty stage space to pan the view.
    stage.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (ev.target.closest('.cn-sd-node') || ev.target.closest('[data-edge]') || ev.target.closest('.cn-sd-zoom')) return;
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origX = view.x;
        const origY = view.y;
        let moved = false;
        const cleanup = () => {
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
            if (moved) persistView();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    });

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => drawMinimap());
        resizeObserver.observe(stage);
    }

    let animFrame = null;
    let edgeRecords = [];

    function stopParticles() {
        if (animFrame) {
            cancelAnimationFrame(animFrame);
            animFrame = null;
        }
    }

    function edgePathD(fromPos, toPos) {
        const x1 = fromPos.x + NODE_W;
        const y1 = fromPos.y + NODE_H / 2;
        const x2 = toPos.x;
        const y2 = toPos.y + NODE_H / 2;
        const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
        return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    }

    function renderEdges() {
        const topology = getTopology();
        const positions = getPositions();
        const lastPreview = getLastPreview();
        const activeVerdict = getActiveVerdict();
        stopParticles();
        stageSvg.replaceChildren();
        edgeRecords = [];
        const defs = svgEl('defs');
        const marker = svgEl('marker', {
            id: 'cn-sd-arrow',
            viewBox: '0 0 10 10',
            refX: '9',
            refY: '5',
            markerWidth: '6',
            markerHeight: '6',
            orient: 'auto-start-reverse',
        });
        marker.append(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'currentColor' }));
        defs.append(marker);
        stageSvg.append(defs);

        const particlePaths = [];
        for (const edge of topology.edges) {
            const fromPos = positions[edge.from];
            const toPos = positions[edge.to];
            if (!fromPos || !toPos) continue;
            const isBottleneckEdge = lastPreview?.bottleneckNodeId && (edge.from === lastPreview.bottleneckNodeId || edge.to === lastPreview.bottleneckNodeId);
            const hot = isBottleneckEdge && activeVerdict && activeVerdict !== 'AC';
            const path = svgEl('path', {
                d: edgePathD(fromPos, toPos),
                class: `cn-sd-edge${hot ? ' hot' : ''}`,
                'marker-end': 'url(#cn-sd-arrow)',
                'data-edge': `${edge.from}->${edge.to}`,
            });
            path.addEventListener('click', () => {
                toggleEdge(edge.from, edge.to);
            });
            stageSvg.append(path);
            // P2: getTotalLength cached per edge at build time, recomputed only when `d` changes.
            path._cnLen = path.getTotalLength();
            edgeRecords.push({ edge, path });
            particlePaths.push({ path, hot });
        }

        // A13: no particle animation under prefers-reduced-motion.
        if (lastPreview && particlePaths.length > 0 && !reducedMotion()) {
            const particles = particlePaths.map(({ path, hot }, idx) => {
                const circle = svgEl('circle', {
                    r: hot ? 4.5 : 3.5,
                    class: `cn-sd-particle${hot ? ' hot' : ''}`,
                });
                stageSvg.append(circle);
                return { path, circle, phase: (idx * 0.23) % 1 };
            });
            let lastTs = performance.now();
            const step = (now) => {
                // P2: stop the rAF loop when the view is disposed, disconnected, hidden, or reduced-motion.
                if (isDisposed() || !getRoot().isConnected || document.hidden || reducedMotion()) {
                    animFrame = null;
                    return;
                }
                const dt = Math.min(0.05, (now - lastTs) / 1000);
                lastTs = now;
                for (const p of particles) {
                    p.phase = (p.phase + dt * 0.55) % 1;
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

    // P1: during node drags only rewrite the existing edge paths' `d` in place.
    function refreshEdgeGeometry() {
        const positions = getPositions();
        for (const rec of edgeRecords) {
            const fromPos = positions[rec.edge.from];
            const toPos = positions[rec.edge.to];
            if (!fromPos || !toPos) continue;
            rec.path.setAttribute('d', edgePathD(fromPos, toPos));
            rec.path._cnLen = rec.path.getTotalLength();
        }
    }

    function selectNodeInPlace(nodeId) {
        setSelectedNodeId(nodeId);
        for (const card of nodesLayer.children) {
            card.classList.toggle('selected', card.getAttribute('data-node-id') === nodeId);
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
        const topology = getTopology();
        const positions = getPositions();
        const selectedNodeId = getSelectedNodeId();
        const lastPreview = getLastPreview();
        const activeVerdict = getActiveVerdict();
        wiringBanner.hidden = !wiringFromId;
        if (wiringFromId) {
            wiringBanner.textContent = t(
                `Đang nối từ "${wiringFromId}" — nhấp cổng Input (trái) của nút đích để nối/ngắt, hoặc nhấp lại cổng Output để hủy. Bàn phím: mở khung "Topology JSON" để nối trực tiếp.`,
                `Wiring from "${wiringFromId}" — click a target node's Input port (left) to wire/unwire, or click Output again to cancel. Keyboard: open the "Topology JSON" editor to wire directly.`,
            );
        }

        const nodeCards = topology.nodes.map((node) => {
            const def = CATALOG_BY_TYPE[node.type] || { icon: '⚙', title: node.type, viTitle: node.type };
            const pos = positions[node.id] || { x: 40, y: 40 };
            const isSelected = node.id === selectedNodeId;
            const isBottleneck = lastPreview?.bottleneckNodeId === node.id;
            const isCrashed = isBottleneck && activeVerdict && activeVerdict !== 'AC';
            const cost = nodeMonthlyCost(node);
            const tierLabel = tierLabelOf(node.tier || 't1_starter');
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
                        toggleEdge(currentWiringFromId, node.id);
                    }
                },
            });

            const outPort = el('button', {
                type: 'button',
                class: `cn-sd-port out${wiringFromId === node.id ? ' active' : ''}`,
                'data-port': 'out',
                'data-node': node.id,
                title: t('Cổng xuất lưu lượng (Output)', 'Output port'),
                'aria-label': `${t('Cổng xuất lưu lượng (Output)', 'Output port')} ${node.id}`,
                onclick: (ev) => {
                    ev.stopPropagation();
                    setWiringFromId(getWiringFromId() === node.id ? null : node.id);
                    renderCanvas();
                },
            });

            // A7: node cards are keyboard-operable (tabindex + Enter/Space/arrows).
            // role=group avoids nesting the port buttons inside an interactive
            // button role; keyboard selection/nudging stays on the card itself.
            const card = el('div', {
                class: `cn-sd-node${isSelected ? ' selected' : ''}${isCrashed ? ' bottleneck' : isBottleneck && activeVerdict === 'AC' ? ' healthy' : ''}`,
                style: `left:${(pos.x / CANVAS_W) * 100}%;top:${(pos.y / CANVAS_H) * 100}%;width:${(NODE_W / CANVAS_W) * 100}%;height:${(NODE_H / CANVAS_H) * 100}%`,
                'data-node-id': node.id,
                'data-node-type': node.type,
                'data-node-category': def.category || 'unknown',
                tabindex: '0',
                role: 'group',
                'aria-label': `${node.id} — ${t(def.viTitle, def.title)}`,
            }, [
                inPort,
                el('div', { class: 'cn-sd-node-head' }, [
                    el('span', { class: 'cn-sd-node-icon', text: def.icon, 'aria-hidden': 'true' }),
                    el('span', { class: 'cn-sd-node-title', text: node.id }),
                    isCrashed ? el('span', { class: 'cn-sd-crash-pill', text: t('SẬP', 'CRASH') }) : null,
                ]),
                el('div', { class: 'cn-sd-node-meta' }, [
                    el('span', { text: `${tierLabel} ×${replicas}` }),
                    el('span', { text: cost > 0 ? `$${cost}` : t('Miễn phí', 'Free') }),
                ]),
                outPort,
            ]);

            card.addEventListener('keydown', (ev) => {
                if (ev.target !== card) return;
                const step = ev.shiftKey ? 1 : 8;
                let handled = true;
                if (ev.key === 'Enter' || ev.key === ' ') {
                    selectNodeInPlace(node.id);
                } else if (ev.key === 'ArrowLeft') nudgeNode(node.id, -step, 0);
                else if (ev.key === 'ArrowRight') nudgeNode(node.id, step, 0);
                else if (ev.key === 'ArrowUp') nudgeNode(node.id, 0, -step);
                else if (ev.key === 'ArrowDown') nudgeNode(node.id, 0, step);
                else handled = false;
                if (handled) ev.preventDefault();
            });

            card.addEventListener('pointerdown', (ev) => {
                if (ev.target.closest('button')) return;
                selectNodeInPlace(node.id);
                const rect = stage.getBoundingClientRect();
                const startX = ev.clientX;
                const startY = ev.clientY;
                const origX = pos.x;
                const origY = pos.y;
                let moved = false;
                // view-aware pointer→world mapping (stage size ÷ canvas size ÷ view scale)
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
                    const nx = clamp(8, CANVAS_W - NODE_W - 8, Math.round(origX + dxPx * wpx));
                    const ny = clamp(8, CANVAS_H - NODE_H - 8, Math.round(origY + dyPx * wpy));
                    getPositions()[node.id] = { x: nx, y: ny };
                    card.style.left = `${(nx / CANVAS_W) * 100}%`;
                    card.style.top = `${(ny / CANVAS_H) * 100}%`;
                    // P1: update edge paths in place instead of rebuilding the SVG per move.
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
        drawMinimap();
    }

    return {
        wiringBanner,
        kbdHint,
        stage,
        applyView,
        refreshLabels,
        renderCanvas,
        dispose() {
            stopParticles();
            resizeObserver?.disconnect();
        },
    };
}

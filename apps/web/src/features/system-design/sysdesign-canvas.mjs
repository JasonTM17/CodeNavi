import {
    autoLayoutTopology,
    computeTopologyCost,
    nextNonOverlappingPos,
    nodeMonthlyCost,
    normalizeTopology,
    starGlyphs,
    stringifyJson,
    validateLocalTopology,
} from '../../core/state.mjs';
import { el, svgEl } from '../../core/dom.mjs';
import {
    SYSDESIGN_CATALOG,
    CATALOG_BY_TYPE,
    CATEGORY_META,
    CRASH_DIAGNOSES,
    diagnoseSysDesignReason,
    TIER_LABELS,
    CONFIG_LABELS,
    RETRY_OPTION_LABELS,
    SHARD_QUALITY_LABELS,
} from './sysdesign-catalog.mjs';
import { createSysDesignResults } from './sysdesign-results.mjs';

// Public API compat: workspace-view.mjs only imports createSysDesignWorkbench,
// but the catalog data used to live here — keep re-exporting it.
export { SYSDESIGN_CATALOG, CRASH_DIAGNOSES, diagnoseSysDesignReason };

const CANVAS_W = 820;
const CANVAS_H = 420;
const NODE_W = 158;
const NODE_H = 74;
const MIN_SCALE = 0.5;
const MAX_SCALE = 2.5;

const clamp = (min, max, v) => Math.max(min, Math.min(max, v));

export function createSysDesignWorkbench({ problem, getLocale, onChange, onRun, onSubmit, storageKey }) {
    const spec = problem.systemDesign || {};
    const sla = spec.sla || {};
    const hardBudget = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
    const silverBudget = Number(sla.silverBudgetUsd ?? Math.round(hardBudget * 0.85));
    const goldBudget = Number(sla.goldBudgetUsd ?? Math.round(hardBudget * 0.65));
    const maxP99 = Number(sla.maxP99Ms ?? Math.round((sla.maxP95Ms || 200) * 2.5));
    const minAvail = Number(sla.minAvailability ?? (1 - (sla.maxErrorRate ?? 0.01)));
    const allowedSet = new Set(
        Array.isArray(spec.allowedComponents) && spec.allowedComponents.length
            ? spec.allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean)
            : SYSDESIGN_CATALOG.map((c) => c.type),
    );

    const t = (vi, en) => (getLocale() === 'en' ? en : vi);
    const reducedMotion = () =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;
    const cfgLabel = (key) => {
        const pair = CONFIG_LABELS[key];
        return pair ? t(pair.vi, pair.en) : key;
    };
    const tierLabelOf = (tid) => {
        const pair = TIER_LABELS[tid];
        return pair ? t(pair.vi, pair.en) : tid;
    };

    let topology = normalizeTopology(spec.starterTopology || { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] });
    let positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
    let selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
    let wiringFromId = null;
    let jsonOpen = false;
    let lastPreview = null;
    let activeVerdict = null;
    let animFrame = null;
    let disposed = false;
    let edgeRecords = [];

    const layoutStorageKey = storageKey ? `${storageKey}:layout` : null;
    // Existing codenavi.layout.* mechanism: node positions stay at `<key>:layout` (unchanged
    // format), the canvas view transform gets the additive sibling `<key>:layout:view`.
    const viewStorageKey = storageKey ? `${storageKey}:layout:view` : null;
    try {
        const savedLayout = layoutStorageKey ? localStorage.getItem(layoutStorageKey) : null;
        if (savedLayout) {
            const parsedLayout = JSON.parse(savedLayout);
            if (parsedLayout && typeof parsedLayout === 'object') {
                positions = { ...positions, ...parsedLayout };
            }
        }
    } catch {}

    // view = { x, y, scale } — CSS transform applied to both stage layers (origin 0 0).
    const view = { x: 0, y: 0, scale: 1 };
    try {
        const savedView = viewStorageKey ? localStorage.getItem(viewStorageKey) : null;
        if (savedView) {
            const parsedView = JSON.parse(savedView);
            if (parsedView && Number.isFinite(parsedView.x) && Number.isFinite(parsedView.y) && Number.isFinite(parsedView.scale)) {
                view.x = parsedView.x;
                view.y = parsedView.y;
                view.scale = clamp(MIN_SCALE, MAX_SCALE, parsedView.scale);
            }
        }
    } catch {}

    function persistLayout() {
        try {
            if (layoutStorageKey) localStorage.setItem(layoutStorageKey, JSON.stringify(positions));
        } catch {}
    }

    function persistView() {
        try {
            if (viewStorageKey) localStorage.setItem(viewStorageKey, JSON.stringify(view));
        } catch {}
    }

    const budgetFill = el('div', { class: 'cn-sd-budget-fill' });
    const budgetText = el('span', { class: 'cn-sd-budget-text' });
    const budgetStarBadge = el('span', { class: 'cn-sd-star-badge' });
    const goldPct = Math.min(98, Math.max(5, (goldBudget / Math.max(1, hardBudget)) * 100));
    const silverPct = Math.min(99, Math.max(goldPct + 2, (silverBudget / Math.max(1, hardBudget)) * 100));

    const budgetBar = el('div', { class: 'cn-sd-budget-bar', role: 'region', 'aria-label': t('Ngân sách hàng tháng', 'Monthly budget') }, [
        el('div', { class: 'cn-sd-budget-head' }, [
            el('strong', { text: t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter') }),
            budgetText,
            budgetStarBadge,
        ]),
        el('div', { class: 'cn-sd-budget-track' }, [
            budgetFill,
            el('span', {
                class: 'cn-sd-marker gold',
                style: `left:${goldPct}%`,
                title: t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
                text: `★★★ $${goldBudget}`,
            }),
            el('span', {
                class: 'cn-sd-marker silver',
                style: `left:${silverPct}%`,
                title: t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`),
                text: `★★☆ $${silverBudget}`,
            }),
        ]),
    ]);

    const slaStrip = el('div', { class: 'cn-sd-sla-pills' }, [
        el('span', { class: 'cn-sd-sla-pill', text: `p95 ≤ ${sla.maxP95Ms ?? '-'}ms` }),
        el('span', { class: 'cn-sd-sla-pill', text: `p99 ≤ ${maxP99}ms` }),
        el('span', { class: 'cn-sd-sla-pill', text: `${t('Lỗi ≤', 'Err ≤')} ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%` }),
        el('span', { class: 'cn-sd-sla-pill', text: `${t('Khả dụng ≥', 'Avail ≥')} ${(minAvail * 100).toFixed(1)}%` }),
        el('span', { class: 'cn-sd-sla-pill', text: `${t('Trần ≤', 'Cap ≤')} $${hardBudget}/${t('tháng', 'mo')}` }),
    ]);

    const worldHeader = el('div', { class: 'cn-sd-header' }, [
        el('div', { class: 'cn-sd-world-row' }, [
            el('span', { class: 'cn-sd-world-pill', text: spec.worldTitle || spec.world || 'System Design' }),
            el('span', {
                class: 'cn-sd-best-stars',
                text: `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`,
            }),
        ]),
        slaStrip,
        budgetBar,
    ]);

    const paletteSection = el('div', { class: 'cn-sd-palette', 'aria-label': t('Bảng linh kiện', 'Component palette') });
    for (const cat of CATEGORY_META) {
        const items = SYSDESIGN_CATALOG.filter((c) => c.category === cat.id);
        const group = el('div', { class: 'cn-sd-palette-group' }, [
            el('span', { class: 'cn-sd-palette-label', text: t(cat.vi, cat.en) }),
            el('div', { class: 'cn-sd-palette-items' }, items.map((comp) => {
                const allowed = allowedSet.has(comp.type);
                const cost = comp.tiers.t1_starter.monthlyCostUsd;
                const name = t(comp.viTitle, comp.title);
                return el('button', {
                    type: 'button',
                    class: `cn-sd-comp-btn${allowed ? '' : ' disabled'}`,
                    disabled: !allowed,
                    title: allowed
                        ? `${name} ($${cost}/mo)`
                        : t('Không dùng trong kịch bản này', 'Not enabled in this scenario'),
                    'data-component': comp.type,
                    onclick: () => addNode(comp.type),
                }, [
                    el('span', { text: comp.icon, 'aria-hidden': 'true' }),
                    el('span', { text: name }),
                    el('small', { text: cost > 0 ? `$${cost}` : t('Miễn phí', 'Free') }),
                ]);
            })),
        ]);
        paletteSection.append(group);
    }

    const wiringBanner = el('div', { class: 'cn-sd-wiring-hint', hidden: true });
    const kbdHint = el('p', {
        class: 'cn-sd-kbd-hint',
        text: t(
            'Bàn phím: Tab tới một nút, Enter/Space để chọn, các phím mũi tên để di chuyển nút (8px, Shift = 1px); hoặc sửa trực tiếp trong Topology JSON.',
            'Keyboard: Tab to a node, Enter/Space to select, arrow keys to nudge the node (8px, Shift = 1px); or edit the Topology JSON directly.',
        ),
    });
    kbdHint.style.cssText = 'margin:0;font-size:var(--text-xs);color:var(--muted);';

    const stageSvg = svgEl('svg', {
        class: 'cn-sd-svg',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        preserveAspectRatio: 'none',
    });
    const nodesLayer = el('div', { class: 'cn-sd-nodes' });

    // --- view transform controls: zoom% + Fit overlay, minimap corner ---
    const zoomLabel = el('span', {
        class: 'cn-sd-zoom-label',
        'aria-label': t('Mức thu phóng', 'Zoom level'),
        text: '100%',
    });
    zoomLabel.style.cssText = 'min-width:38px;text-align:center;font-variant-numeric:tabular-nums;';

    function zoomAtCenter(factor) {
        const rect = stage.getBoundingClientRect();
        zoomAt(rect.width / 2, rect.height / 2, view.scale * factor);
    }

    function fitView() {
        view.x = 0;
        view.y = 0;
        view.scale = 1;
        applyView();
        persistView();
    }

    const zoomOverlay = el('div', { class: 'cn-sd-zoom' }, [
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: '−',
            'aria-label': t('Thu nhỏ', 'Zoom out'),
            onclick: () => zoomAtCenter(1 / 1.25),
        }),
        zoomLabel,
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: '+',
            'aria-label': t('Phóng to', 'Zoom in'),
            onclick: () => zoomAtCenter(1.25),
        }),
        el('button', {
            type: 'button',
            class: 'cn-button small',
            'data-action': 'fit-view',
            text: t('Vừa khung', 'Fit'),
            'aria-label': t('Đặt lại khung nhìn vừa toàn bộ canvas', 'Reset view to fit the whole canvas'),
            onclick: fitView,
        }),
    ]);
    zoomOverlay.style.cssText =
        'position:absolute;left:8px;bottom:8px;display:flex;align-items:center;gap:4px;' +
        'background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:2px 6px;' +
        'font-size:var(--text-xs);z-index:3;';

    const minimapSvg = svgEl('svg', {
        class: 'cn-sd-minimap',
        viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
        'aria-hidden': 'true',
    });
    minimapSvg.style.cssText =
        'position:absolute;right:8px;bottom:8px;width:132px;height:auto;' +
        'background:var(--panel);border:1px solid var(--line);border-radius:8px;' +
        'pointer-events:none;opacity:0.94;z-index:3;';

    const stage = el('div', { class: 'cn-sd-stage' }, [stageSvg, nodesLayer, zoomOverlay, minimapSvg]);

    function applyView() {
        const tf = `translate(${view.x.toFixed(2)}px, ${view.y.toFixed(2)}px) scale(${view.scale})`;
        stageSvg.style.transformOrigin = '0 0';
        stageSvg.style.transform = tf;
        nodesLayer.style.transformOrigin = '0 0';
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
        minimapSvg.replaceChildren();
        for (const node of topology.nodes) {
            const p = positions[node.id];
            if (!p) continue;
            const r = svgEl('rect', { x: p.x, y: p.y, width: NODE_W, height: NODE_H, rx: 8 });
            r.style.fill = 'var(--info)';
            r.style.opacity = '0.45';
            minimapSvg.append(r);
        }
        const cw = stage.clientWidth || CANVAS_W;
        const ch = stage.clientHeight || CANVAS_H;
        const vx = clamp(0, CANVAS_W, (-view.x * (CANVAS_W / cw)) / view.scale);
        const vy = clamp(0, CANVAS_H, (-view.y * (CANVAS_H / ch)) / view.scale);
        const vw = clamp(0, CANVAS_W - vx, CANVAS_W / view.scale);
        const vh = clamp(0, CANVAS_H - vy, CANVAS_H / view.scale);
        const vp = svgEl('rect', { x: vx.toFixed(1), y: vy.toFixed(1), width: vw.toFixed(1), height: vh.toFixed(1), rx: 4 });
        vp.style.fill = 'none';
        vp.style.stroke = 'var(--accent)';
        vp.style.strokeWidth = '10';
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
            if (disposed || !root.isConnected) {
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

    const jsonEditor = el('textarea', {
        class: 'cn-sd-json-area',
        spellcheck: false,
        'aria-label': 'Topology JSON',
        'aria-describedby': 'cn-sd-json-err',
    });
    // A11: JSON parse/schema errors are announced assertively and wired to the textarea.
    const jsonError = el('p', { class: 'cn-sd-json-err', hidden: true, role: 'alert', id: 'cn-sd-json-err' });
    const jsonWrap = el('div', { class: 'cn-sd-json-wrap', hidden: true }, [
        jsonEditor,
        el('div', { class: 'cn-sd-json-actions' }, [
            el('button', {
                type: 'button',
                class: 'cn-button small primary',
                text: t('Áp dụng JSON', 'Apply JSON'),
                onclick: () => applyRawJson(jsonEditor.value),
            }),
            jsonError,
        ]),
    ]);

    const canvasToolbar = el('div', { class: 'cn-sd-toolbar' }, [
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: t('Sắp xếp tự động', 'Auto layout'),
            onclick: () => {
                positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
                persistLayout();
                renderCanvas();
            },
        }),
        el('button', {
            type: 'button',
            class: 'cn-button small',
            text: t('Khôi phục mẫu đầu', 'Reset starter'),
            onclick: () => {
                topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
                positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
                wiringFromId = null;
                lastPreview = null;
                activeVerdict = null;
                persistLayout();
                emitChange();
                renderAll();
            },
        }),
        el('button', {
            type: 'button',
            class: 'cn-button small',
            'data-action': 'toggle-json',
            text: t('Xem Topology JSON', 'View Topology JSON'),
            title: t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard'),
            onclick: () => {
                jsonOpen = !jsonOpen;
                jsonWrap.hidden = !jsonOpen;
                if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            },
        }),
    ]);

    const inspector = el('aside', {
        class: 'cn-sd-inspector',
        'aria-label': t('Cấu hình nút', 'Node inspector'),
    });

    const canvasAndInspector = el('div', { class: 'cn-sd-main-grid' }, [
        el('div', { class: 'cn-sd-canvas-col' }, [
            canvasToolbar,
            wiringBanner,
            kbdHint,
            stage,
            jsonWrap,
        ]),
        inspector,
    ]);

    const root = el('div', { class: 'cn-sd-workbench' }, [
        worldHeader,
        paletteSection,
        canvasAndInspector,
    ]);

    function emitChange() {
        updateBudget();
        if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
        onChange?.(stringifyJson(topology, 2));
    }

    function updateBudget(overrideTotalUsd) {
        const infraUsd = computeTopologyCost(topology);
        const totalUsd = Number.isFinite(overrideTotalUsd) ? overrideTotalUsd : infraUsd;
        const pct = Math.min(100, Math.round((totalUsd / Math.max(1, hardBudget)) * 100));
        budgetFill.style.width = `${pct}%`;
        budgetFill.className = 'cn-sd-budget-fill';
        let starLabel = t('★★★ Vàng', '★★★ Gold');
        if (totalUsd > hardBudget) {
            budgetFill.classList.add('over');
            starLabel = t('Vượt ngân sách', 'Over budget');
        } else if (totalUsd > silverBudget) {
            budgetFill.classList.add('bronze');
            starLabel = t('★☆☆ Cứng', '★☆☆ Hard');
        } else if (totalUsd > goldBudget) {
            budgetFill.classList.add('silver');
            starLabel = t('★★☆ Bạc', '★★☆ Silver');
        } else {
            budgetFill.classList.add('gold');
        }
        const aiExtra = Number.isFinite(overrideTotalUsd) && overrideTotalUsd > infraUsd + 0.01
            ? ` (${t('hạ tầng', 'infra')} $${infraUsd} + AI $${Math.round((overrideTotalUsd - infraUsd) * 100) / 100})`
            : '';
        budgetText.textContent = `$${totalUsd} / $${hardBudget}${aiExtra}`;
        budgetStarBadge.textContent = starLabel;
    }

    function addNode(type) {
        if (!allowedSet.has(type)) return;
        const baseId = type.replace(/_(server|pooler|cache|queue|db|index|storage|router|balancer|gateway|waf|cdn|ingress)$/, '') || type;
        const existingIds = new Set(topology.nodes.map((n) => n.id));
        let idx = 1;
        let id = `${baseId}_${idx}`;
        while (existingIds.has(id)) {
            idx++;
            id = `${baseId}_${idx}`;
        }
        const def = CATALOG_BY_TYPE[type];
        const newNode = {
            id,
            type,
            tier: 't1_starter',
            replicas: 1,
            ...(Object.keys(def.defaultConfig || {}).length ? { config: { ...def.defaultConfig } } : {}),
        };
        topology.nodes.push(newNode);
        const preferredX = def.category === 'edge' ? 160 : def.category === 'compute' ? 360 : 580;
        positions[id] = nextNonOverlappingPos(positions, preferredX, 90, CANVAS_W, CANVAS_H);
        selectedNodeId = id;
        persistLayout();
        emitChange();
        renderAll();
    }

    function deleteNode(nodeId) {
        const node = topology.nodes.find((n) => n.id === nodeId);
        if (!node) return;
        const ingressCount = topology.nodes.filter((n) => n.type === 'client_ingress').length;
        if (node.type === 'client_ingress' && ingressCount <= 1) return;
        topology.nodes = topology.nodes.filter((n) => n.id !== nodeId);
        topology.edges = topology.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
        delete positions[nodeId];
        if (wiringFromId === nodeId) wiringFromId = null;
        if (selectedNodeId === nodeId) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        persistLayout();
        emitChange();
        renderAll();
    }

    function toggleEdge(fromId, toId) {
        if (!fromId || !toId || fromId === toId) return;
        const idx = topology.edges.findIndex((e) => e.from === fromId && e.to === toId);
        if (idx >= 0) topology.edges.splice(idx, 1);
        else topology.edges.push({ from: fromId, to: toId });
        wiringFromId = null;
        emitChange();
        renderAll();
    }

    function showJsonError(message) {
        jsonError.hidden = false;
        jsonError.textContent = message;
        jsonEditor.setAttribute('aria-invalid', 'true');
    }

    function clearJsonError() {
        jsonError.hidden = true;
        jsonEditor.removeAttribute('aria-invalid');
    }

    function applyRawJson(raw) {
        try {
            const parsed = JSON.parse(raw);
            const normalized = normalizeTopology(parsed);
            const check = validateLocalTopology(normalized, spec.allowedComponents);
            if (!check.valid) {
                showJsonError(`${t('Lỗi cấu trúc:', 'Schema error:')} ${check.code}`);
                return false;
            }
            clearJsonError();
            topology = normalized;
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            emitChange();
            renderAll();
            return true;
        } catch {
            showJsonError(t('JSON không hợp lệ.', 'Malformed JSON.'));
            return false;
        }
    }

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
                if (disposed || !root.isConnected || document.hidden || reducedMotion()) {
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
        for (const rec of edgeRecords) {
            const fromPos = positions[rec.edge.from];
            const toPos = positions[rec.edge.to];
            if (!fromPos || !toPos) continue;
            rec.path.setAttribute('d', edgePathD(fromPos, toPos));
            rec.path._cnLen = rec.path.getTotalLength();
        }
    }

    function selectNodeInPlace(nodeId) {
        selectedNodeId = nodeId;
        for (const card of nodesLayer.children) {
            card.classList.toggle('selected', card.getAttribute('data-node-id') === nodeId);
        }
        renderInspector();
    }

    function nudgeNode(nodeId, dx, dy) {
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
                    if (wiringFromId && wiringFromId !== node.id) {
                        toggleEdge(wiringFromId, node.id);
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
                    wiringFromId = wiringFromId === node.id ? null : node.id;
                    renderCanvas();
                },
            });

            // A7: node cards are keyboard-operable (tabindex + role=button + Enter/Space/arrows).
            const card = el('div', {
                class: `cn-sd-node${isSelected ? ' selected' : ''}${isCrashed ? ' bottleneck' : isBottleneck && activeVerdict === 'AC' ? ' healthy' : ''}`,
                style: `left:${(pos.x / CANVAS_W) * 100}%;top:${(pos.y / CANVAS_H) * 100}%;width:${(NODE_W / CANVAS_W) * 100}%;height:${(NODE_H / CANVAS_H) * 100}%`,
                'data-node-id': node.id,
                'data-node-type': node.type,
                tabindex: '0',
                role: 'button',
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
                    if (disposed || !root.isConnected) {
                        cleanup();
                        return;
                    }
                    const dxPx = moveEv.clientX - startX;
                    const dyPx = moveEv.clientY - startY;
                    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) moved = true;
                    const nx = clamp(8, CANVAS_W - NODE_W - 8, Math.round(origX + dxPx * wpx));
                    const ny = clamp(8, CANVAS_H - NODE_H - 8, Math.round(origY + dyPx * wpy));
                    positions[node.id] = { x: nx, y: ny };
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

    function renderInspector() {
        const node = topology.nodes.find((n) => n.id === selectedNodeId);
        if (!node) {
            inspector.replaceChildren(
                el('div', { class: 'cn-sd-inspector-empty' }, [
                    el('h3', { text: t('Thanh cấu hình nút', 'Node Inspector') }),
                    el('p', { text: t('Nhấp một nút trên sơ đồ để chỉnh tier, replicas và thông số.', 'Click a node on the canvas to configure its tier, replicas, and reliability settings.') }),
                ]),
            );
            return;
        }
        const def = CATALOG_BY_TYPE[node.type];
        const cfg = node.config || (node.config = {});
        const tier = node.tier || 't1_starter';
        const replicas = node.replicas ?? 1;
        const cost = nodeMonthlyCost(node);
        const capRps = (def?.tiers?.[tier]?.capacityRps || 0) * replicas;

        const mutate = () => {
            emitChange();
            renderCanvas();
            renderInspector();
        };

        const tierSelect = el('select', {
            class: 'cn-select',
            'aria-label': t('Cấu hình tier', 'Node tier'),
            onchange: (e) => {
                node.tier = e.target.value;
                mutate();
            },
        }, ['t1_starter', 't2_standard', 't3_scale', 't4_enterprise'].map((tid) => {
            const specTier = def.tiers[tid];
            return el('option', {
                value: tid,
                selected: tier === tid,
                text: `${tierLabelOf(tid)} ($${specTier.monthlyCostUsd}/mo · ${specTier.capacityRps.toLocaleString()} RPS)`,
            });
        }));

        const minusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Giảm replica', 'Decrease replicas'),
            text: '−',
            disabled: replicas <= 1 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.max(1, replicas - 1);
                mutate();
            },
        });
        const plusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Tăng replica', 'Increase replicas'),
            text: '+',
            disabled: replicas >= 32 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.min(32, replicas + 1);
                mutate();
            },
        });
        const replicaControl = el('div', { class: 'cn-sd-stepper' }, [
            minusBtn,
            el('span', { class: 'cn-sd-stepper-val', text: String(replicas), 'data-testid': 'replica-count' }),
            plusBtn,
        ]);

        const controls = [
            el('div', { class: 'cn-sd-insp-head' }, [
                el('div', {}, [
                    el('h3', { text: `${def.icon} ${node.id}` }),
                    el('span', { class: 'cn-result-meta', text: `${t(def.viTitle, def.title)} · $${cost}/mo · ${capRps.toLocaleString()} RPS` }),
                ]),
                el('button', {
                    type: 'button',
                    class: 'cn-button small danger',
                    text: t('Xóa nút', 'Delete'),
                    disabled: node.type === 'client_ingress' && topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1,
                    onclick: () => deleteNode(node.id),
                }),
            ]),
            el('label', { class: 'cn-sd-field' }, [
                el('span', { text: t('Cấp tài nguyên (Tier)', 'Instance Tier') }),
                tierSelect,
            ]),
            node.type !== 'client_ingress'
                ? el('div', { class: 'cn-sd-field' }, [
                      el('span', { text: t('Số bản sao (Replicas 1..32)', 'Replicas (1..32)') }),
                      replicaControl,
                  ])
                : null,
        ];

        const addToggle = (label, key, defaultVal = false) => {
            const checked = cfg[key] ?? defaultVal;
            const input = el('input', {
                type: 'checkbox',
                checked,
                'aria-label': label,
                onchange: () => {
                    cfg[key] = input.checked;
                    mutate();
                },
            });
            controls.push(
                el('label', { class: 'cn-sd-toggle' }, [input, el('span', { text: label })]),
            );
        };

        const addRange = (label, key, min, max, step, defaultVal, format = (v) => String(v)) => {
            const val = cfg[key] ?? defaultVal;
            const readout = el('strong', { text: format(val) });
            const input = el('input', {
                type: 'range',
                min: String(min),
                max: String(max),
                step: String(step),
                value: String(val),
                'aria-label': label,
            });
            // P3: oninput updates only the readout + budget/draft; the full re-render
            // happens on `change` (pointer release / keyboard commit).
            input.addEventListener('input', () => {
                const num = Number(input.value);
                cfg[key] = num;
                readout.textContent = format(num);
                emitChange();
            });
            input.addEventListener('change', () => {
                mutate();
            });
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { class: 'cn-sd-range-head' }, [el('span', { text: label }), readout]),
                    input,
                ]),
            );
        };

        const addSelect = (label, key, options, defaultVal, parse = (v) => v) => {
            const val = String(cfg[key] ?? defaultVal);
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { text: label }),
                    el('select', {
                        class: 'cn-select',
                        'aria-label': label,
                        onchange: (e) => {
                            cfg[key] = parse(e.target.value);
                            mutate();
                        },
                    }, options.map(([k, txt]) => el('option', { value: String(k), text: txt, selected: String(k) === val }))),
                ]),
            );
        };

        if (node.type === 'app_server' || node.type === 'worker_pool') {
            addRange(cfgLabel('dbPoolSize'), 'dbPoolSize', 2, 160, 2, node.type === 'app_server' ? 20 : 10);
            addSelect(
                cfgLabel('retryPolicy'),
                'retryPolicy',
                [
                    ['none', t(RETRY_OPTION_LABELS.none.vi, RETRY_OPTION_LABELS.none.en)],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', t(RETRY_OPTION_LABELS.immediate.vi, RETRY_OPTION_LABELS.immediate.en)],
                ],
                node.type === 'app_server' ? 'none' : 'exponential_backoff',
            );
            addToggle(cfgLabel('circuitBreaker'), 'circuitBreaker', false);
        }
        if (node.type === 'redis_cache') {
            addToggle(cfgLabel('singleflightLock'), 'singleflightLock', false);
            addToggle(cfgLabel('semanticCache'), 'semanticCache', false);
            addRange(cfgLabel('ttlSeconds'), 'ttlSeconds', 10, 600, 10, 60, (v) => `${v}s`);
        }
        if (node.type === 'sharded_db') {
            addSelect(
                cfgLabel('shardCount'),
                'shardCount',
                [2, 4, 8, 16].map((n) => [n, t(`${n} shard`, `${n} shards`)]),
                4,
                Number,
            );
            addSelect(
                cfgLabel('shardKeyQuality'),
                'shardKeyQuality',
                [
                    ['balanced', t(SHARD_QUALITY_LABELS.balanced.vi, SHARD_QUALITY_LABELS.balanced.en)],
                    ['poor_hot_key', t(SHARD_QUALITY_LABELS.poor_hot_key.vi, SHARD_QUALITY_LABELS.poor_hot_key.en)],
                ],
                'balanced',
            );
        }
        if (node.type === 'llm_router') {
            addToggle(cfgLabel('tieredRouting'), 'tieredRouting', false);
            addRange(cfgLabel('maxTokensPerReq'), 'maxTokensPerReq', 300, 4000, 100, 1500);
            addSelect(
                cfgLabel('retryPolicy'),
                'retryPolicy',
                [
                    ['none', t(RETRY_OPTION_LABELS.none.vi, RETRY_OPTION_LABELS.none.en)],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', t(RETRY_OPTION_LABELS.immediate.vi, RETRY_OPTION_LABELS.immediate.en)],
                ],
                'exponential_backoff',
            );
            addToggle(cfgLabel('circuitBreaker'), 'circuitBreaker', true);
        }
        if (node.type === 'dns_cdn') {
            addRange(cfgLabel('staticOffloadRatio'), 'staticOffloadRatio', 0.5, 0.98, 0.02, 0.92, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'guardrail_waf') {
            addRange(cfgLabel('botBlockRatio'), 'botBlockRatio', 0.5, 0.99, 0.01, 0.94, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'api_gateway') {
            addRange(cfgLabel('rateLimitRps'), 'rateLimitRps', 0, 50000, 250, 0);
        }
        if (node.type === 'message_queue') {
            addRange(cfgLabel('queueMaxDepth'), 'queueMaxDepth', 5000, 200000, 5000, 50000);
        }
        if (node.type === 'read_replica') {
            addRange(cfgLabel('readReplicaRatio'), 'readReplicaRatio', 0.2, 0.95, 0.05, 0.85, (v) => `${Math.round(v * 100)}%`);
        }
        if (def.supportsMultiAz) {
            addToggle(cfgLabel('standbyMultiAz'), 'standbyMultiAz', false);
        }

        const connected = topology.edges.filter((e) => e.from === node.id || e.to === node.id);
        controls.push(
            el('div', { class: 'cn-sd-edge-list' }, [
                el('span', { class: 'cn-sd-palette-label', text: t('Kết nối (Edges)', 'Connected Edges') }),
                connected.length
                    ? el('ul', {}, connected.map((e) =>
                          el('li', {}, [
                              el('span', { text: `${e.from} → ${e.to}` }),
                              el('button', {
                                  type: 'button',
                                  class: 'cn-button small',
                                  text: '×',
                                  'aria-label': `${t('Ngắt nối', 'Unwire')} ${e.from} → ${e.to}`,
                                  onclick: () => toggleEdge(e.from, e.to),
                              }),
                          ]),
                      ))
                    : el('p', { class: 'cn-result-meta', text: t('Chưa nối cạnh nào.', 'No edges wired yet.') }),
            ]),
        );

        inspector.replaceChildren(...controls.filter(Boolean));
    }

    function renderAll() {
        updateBudget(lastPreview?.monthlyCostUsd);
        renderCanvas();
        renderInspector();
    }

    const results = createSysDesignResults({
        t,
        getLocale,
        getTopology: () => topology,
        setPreview: (preview, verdict) => {
            lastPreview = preview;
            activeVerdict = verdict;
        },
        refresh: () => {
            renderCanvas();
            renderInspector();
        },
        updateBudget,
        selectNode: (nodeId) => {
            selectedNodeId = nodeId;
            renderCanvas();
            renderInspector();
        },
        sla: { maxP95Ms: sla.maxP95Ms, minAvail },
    });

    root.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target !== jsonEditor) {
            e.preventDefault();
            if (e.shiftKey) onSubmit?.();
            else onRun?.();
        }
    });

    applyView();
    renderAll();

    return {
        root,
        getValue: () => stringifyJson(topology, 2),
        setValue: (raw) => {
            try {
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                topology = normalizeTopology(parsed);
            } catch {
                topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
            }
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            lastPreview = null;
            activeVerdict = null;
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            renderAll();
        },
        layout: () => {
            applyView();
            renderCanvas();
        },
        renderSimulationResult: (container, record) => results.renderSimulationResult(container, record),
        dispose() {
            disposed = true;
            stopParticles();
            resizeObserver?.disconnect();
            results.dispose();
        },
    };
}

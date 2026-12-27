import { starGlyphs, stringifyJson } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';
import {
    autoLayoutTopology,
    computeTopologyCost,
    edgeKeyOf,
    nextNonOverlappingPos,
    nodeMonthlyCost,
    normalizeTopology,
    suggestEdgeKind,
    validateEdgeOperation,
    validateLocalTopology,
} from '../../domain/sysdesign/topology.mjs';
import { SYSDESIGN_CATALOG, CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { EDGE_KINDS, EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { analyzeTopologyPreflight, extractWaveFaults } from '../../domain/sysdesign/preflight.mjs';
import { estimateRagReadiness, requiredTokensPerReq } from '../../domain/sysdesign/rag.mjs';
import { createSysDesignResults } from './verdict.mjs';
import { createSysDesignCanvas } from './canvas.mjs';
import { createSysDesignInspector } from './inspector.mjs';
import { createSysDesignPalette } from './palette.mjs';
import { createPhoneSheet } from './phone-sheet.mjs';
import { icon } from '../../core/ui/icons.mjs';
import {
    CANVAS_W,
    CANVAS_H,
    MIN_SCALE,
    MAX_SCALE,
    clamp,
    createSysDesignViewHelpers,
} from './view-helpers.mjs';

const TOPOLOGY_CHECK_LABELS = Object.freeze({
    INVALID_TOPOLOGY_SCHEMA: ['Cấu trúc topology không hợp lệ.', 'The topology schema is invalid.'],
    NODE_LIMIT_EXCEEDED: ['Quá nhiều nút trong sơ đồ.', 'Too many nodes in the topology.'],
    EDGE_LIMIT_EXCEEDED: ['Quá nhiều kết nối trong sơ đồ.', 'Too many edges in the topology.'],
    INVALID_NODE_ID: ['Mã nút không hợp lệ.', 'A node ID is invalid.'],
    DUPLICATE_NODE_ID: ['Có nút trùng mã.', 'Two nodes share the same ID.'],
    UNKNOWN_COMPONENT: ['Có linh kiện không tồn tại.', 'The topology contains an unknown component.'],
    DISALLOWED_COMPONENT: [
        'Có linh kiện không được phép trong bài này.',
        'The topology uses a component that is not allowed in this problem.',
    ],
    INVALID_EDGE: ['Có kết nối không hợp lệ.', 'The topology contains an invalid edge.'],
});

export function createSysDesignWorkbench({
    problem,
    getLocale,
    layoutMode = 'workspace',
    hudSlot = null,
    briefSlot = null,
    briefSummaryStatusSlot = null,
    leftRailTopSlot = null,
    briefExtraSlot = null,
    resultSlot = null,
    initialTopology = null,
    onChange,
    onResetStarter,
    onRun,
    onSubmit,
    onPhonePanelChange = null,
    storageKey,
}) {
    const isGameLayout = layoutMode === 'game';
    const phoneQuery =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(max-width: 740px)')
            : null;
    const isPhoneLayout = () => Boolean(isGameLayout && phoneQuery && phoneQuery.matches);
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
    const publicWaves = Array.isArray(spec.publicWaves) ? spec.publicWaves : [];

    const t = (vi, en) => (getLocale() === 'en' ? en : vi);
    const { cfgLabel, tierLabelOf } = createSysDesignViewHelpers(t);

    let topology = normalizeTopology(
        initialTopology || spec.starterTopology || { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] },
    );
    let positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
    let currentPreflight = analyzeTopologyPreflight(topology, { sla, publicWaves, allowedComponents: [...allowedSet] });
    let selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
    let selectedEdgeKey = null;
    let wiringFromId = null;
    let toolMode = 'select';
    let activeWireKind = 'auto';
    let jsonOpen = false;
    let lastPreview = null;
    let activeVerdict = null;
    let disposed = false;
    const MAX_HISTORY = 40;
    const undoStack = [];
    const redoStack = [];
    let feedbackTimer = null;
    let phonePanel = null;
    let paletteSheet = null;
    let inspectorSheet = null;
    let phoneSheets = null;
    let phoneSelectedBtn = null;
    let phoneSelectedName = null;
    let phoneSelectedMeta = null;

    function snapshotState() {
        return {
            topology: JSON.parse(JSON.stringify(topology)),
            positions: JSON.parse(JSON.stringify(positions)),
        };
    }

    function pushHistory() {
        undoStack.push(snapshotState());
        if (undoStack.length > MAX_HISTORY) undoStack.shift();
        redoStack.length = 0;
        syncHistoryButtons();
    }

    function applySnapshot(snap) {
        topology = normalizeTopology(snap.topology);
        positions = JSON.parse(JSON.stringify(snap.positions || {}));
        if (selectedEdgeKey && !topology.edges.some((e) => edgeKeyOf(e) === selectedEdgeKey)) {
            selectedEdgeKey = null;
        }
        if (selectedNodeId && !topology.nodes.some((n) => n.id === selectedNodeId)) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        wiringFromId = null;
        persistLayout();
        emitChange();
        renderAll();
        syncHistoryButtons();
    }

    function undo() {
        if (!undoStack.length) return;
        redoStack.push(snapshotState());
        applySnapshot(undoStack.pop());
    }

    function redo() {
        if (!redoStack.length) return;
        undoStack.push(snapshotState());
        applySnapshot(redoStack.pop());
    }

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

    const budgetTitle = el('strong', { text: t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter') });
    const goldMarker = el('span', {
        class: 'cn-sd-marker gold',
        title: t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
        text: `★★★ $${goldBudget}`,
    });
    const silverMarker = el('span', {
        class: 'cn-sd-marker silver',
        title: t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`),
        text: `★★☆ $${silverBudget}`,
    });
    const budgetBar = el('div', { class: 'cn-sd-budget-bar', role: 'region', 'aria-label': t('Ngân sách hàng tháng', 'Monthly budget') }, [
        el('div', { class: 'cn-sd-budget-head' }, [budgetTitle, budgetText, budgetStarBadge]),
        el('div', { class: 'cn-sd-budget-track' }, [
            budgetFill,
            el('span', { class: 'cn-sd-budget-tick gold', style: `left:${goldPct}%`, 'aria-hidden': 'true' }),
            el('span', { class: 'cn-sd-budget-tick', style: `left:${silverPct}%`, 'aria-hidden': 'true' }),
        ]),
        el('div', { class: 'cn-sd-budget-legend' }, [goldMarker, silverMarker]),
    ]);

    const slaP95Pill = el('span', { class: 'cn-sd-sla-pill' });
    const slaP99Pill = el('span', { class: 'cn-sd-sla-pill' });
    const slaErrorPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaAvailPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaCapPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaStrip = el('div', { class: 'cn-sd-sla-pills' }, [
        slaP95Pill,
        slaP99Pill,
        slaErrorPill,
        slaAvailPill,
        slaCapPill,
    ]);

    function renderSlaStrip(preview = lastPreview) {
        const s = preview?.summary;
        const setPill = (node, label, ok = null) => {
            node.textContent = ok === true ? `✓ ${label}` : ok === false ? `✗ ${label}` : label;
            node.className = `cn-sd-sla-pill${ok === true ? ' is-pass' : ok === false ? ' is-fail' : ''}`;
        };
        if (!s || !preview) {
            setPill(slaP95Pill, `p95 ≤ ${sla.maxP95Ms ?? '-'}ms`);
            setPill(slaP99Pill, `p99 ≤ ${maxP99}ms`);
            setPill(slaErrorPill, `${t('Lỗi ≤', 'Err ≤')} ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`);
            setPill(slaAvailPill, `${t('Khả dụng ≥', 'Avail ≥')} ${(minAvail * 100).toFixed(1)}%`);
            setPill(slaCapPill, `${t('Trần ≤', 'Cap ≤')} $${hardBudget}/${t('tháng', 'mo')}`);
            return;
        }
        const p95 = Math.round(Number(s.p95LatencyMs ?? 0));
        const p99 = Math.round(Number(s.p99LatencyMs ?? 0));
        const errPct = ((Number(s.errorRate ?? 0)) * 100).toFixed(1);
        const availPct = ((Number(s.availability ?? 1)) * 100).toFixed(2);
        const cost = Number(preview.monthlyCostUsd ?? computeTopologyCost(topology));
        setPill(slaP95Pill, `p95 ${p95}/${sla.maxP95Ms ?? '-'}ms`, !Number.isFinite(sla.maxP95Ms) || p95 <= sla.maxP95Ms);
        setPill(slaP99Pill, `p99 ${p99}/${maxP99}ms`, !Number.isFinite(maxP99) || p99 <= maxP99);
        setPill(
            slaErrorPill,
            `${t('Lỗi', 'Err')} ${errPct}/${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`,
            Number(s.errorRate ?? 0) <= (sla.maxErrorRate ?? 0.01),
        );
        setPill(
            slaAvailPill,
            `${t('Khả dụng', 'Avail')} ${availPct}/${(minAvail * 100).toFixed(1)}%`,
            Number(s.availability ?? 1) >= minAvail,
        );
        setPill(
            slaCapPill,
            `$${cost}/$${hardBudget}`,
            cost <= hardBudget,
        );
    }

    const preflightStrip = el('div', {
        class: 'cn-sd-preflight',
        role: 'region',
        'aria-label': t('Kiểm tra nhanh kiến trúc', 'Architecture preflight check'),
    });

    function updateBriefSummaryStatus() {
        if (!briefSummaryStatusSlot) return;
        const p95Cap = Number.isFinite(sla.maxP95Ms) ? `p95 ≤ ${sla.maxP95Ms}ms` : '';
        const errCap = `${t('Lỗi', 'Err')} ≤ ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`;
        const summaryMetrics = [p95Cap, errCap, `${t('Trần', 'Cap')} $${hardBudget}`].filter(Boolean).join(' · ');
        const warnCount = (currentPreflight?.issues || []).filter((i) => i.severity === 'error' || i.severity === 'warn').length;
        const nodes = [
            el('span', { class: 'cn-game-brief-metrics', text: summaryMetrics }),
        ];
        if (warnCount > 0) {
            nodes.push(
                el('span', {
                    class: 'cn-game-brief-alert-chip is-warn',
                    text: t(`⚠ ${warnCount} lưu ý`, `⚠ ${warnCount} checks`),
                }),
            );
        } else {
            nodes.push(
                el('span', {
                    class: 'cn-game-brief-alert-chip is-ok',
                    text: t('✓ Sẵn sàng', '✓ Ready'),
                }),
            );
        }
        briefSummaryStatusSlot.replaceChildren(...nodes);
    }

    function renderPreflightStrip() {
        currentPreflight = analyzeTopologyPreflight(topology, {
            sla,
            publicWaves,
            allowedComponents: [...allowedSet],
        });
        preflightStrip.setAttribute('aria-label', t('Kiểm tra nhanh kiến trúc', 'Architecture preflight check'));
        updateBriefSummaryStatus();
        const issues = currentPreflight.issues.slice(0, 3);
        if (!issues.length) {
            const label = currentPreflight.underGold
                ? t('✓ Sẵn sàng chạy · trong ngưỡng ★★★ Vàng', '✓ Ready to run · within ★★★ Gold budget')
                : t('✓ Cấu trúc hợp lệ · sẵn sàng chạy', '✓ Valid structure · ready to run');
            preflightStrip.replaceChildren(
                el('span', { class: 'cn-sd-preflight-item is-ok', text: label }),
            );
            return;
        }
        preflightStrip.replaceChildren(
            ...issues.map((issue) => {
                const text = t(issue.title.vi, issue.title.en);
                const detail = t(issue.detail.vi, issue.detail.en);
                const cls = `cn-sd-preflight-item is-${issue.severity}`;
                if (issue.nodeId) {
                    return el('button', {
                        type: 'button',
                        class: `${cls} is-clickable`,
                        title: detail,
                        'data-preflight-id': issue.id,
                        text: `${issue.severity === 'error' ? '✕' : issue.severity === 'warn' ? '⚠' : 'i'} ${text}`,
                        onclick: () => canvasView.focusNode(issue.nodeId),
                    });
                }
                if (issue.suggestedComponent && allowedSet.has(issue.suggestedComponent)) {
                    return el('button', {
                        type: 'button',
                        class: `${cls} is-clickable`,
                        title: detail,
                        'data-preflight-id': issue.id,
                        text: `+ ${text}`,
                        onclick: () => addNode(issue.suggestedComponent),
                    });
                }
                return el('span', {
                    class: cls,
                    title: detail,
                    'data-preflight-id': issue.id,
                    text: `${issue.severity === 'error' ? '✕' : issue.severity === 'warn' ? '⚠' : 'i'} ${text}`,
                });
            }),
        );
    }

    const ragPanel = el('section', {
        class: 'cn-sd-rag-panel',
        role: 'region',
        'aria-label': t('Sẵn sàng AI / RAG', 'AI / RAG Readiness'),
        hidden: true,
    });

    const worldBest = el('span', {
        class: 'cn-sd-best-stars',
        text: `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`,
    });

    const peakWaveRps = publicWaves.length
        ? Math.max(...publicWaves.map((w) => Number(w?.rps ?? w?.peakRps ?? 0) || 0))
        : 0;
    const inlineTrafficText = el('span', {
        class: 'cn-sd-hud-traffic',
        title: t('Lưu lượng đỉnh từ đợt công khai', 'Peak traffic from public waves'),
        text: peakWaveRps > 0 ? `${Math.round(peakWaveRps).toLocaleString('en-US')} RPS` : '',
        hidden: peakWaveRps <= 0,
    });
    const inlineBudgetFill = el('span', { class: 'cn-sd-hud-budget-fill' });
    const inlineBudgetText = el('span', { class: 'cn-sd-hud-budget-text' });
    const inlineTrafficLabel = el('span', { class: 'cn-sd-hud-label', text: 'Traffic' });
    const inlineBudgetLabel = el('span', { class: 'cn-sd-hud-label', text: 'Cost' });
    const inlineGoldTick = el('span', {
        class: 'cn-sd-hud-tick is-gold',
        title: t(`Gold ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
    });
    const inlineSilverTick = el('span', {
        class: 'cn-sd-hud-tick is-silver',
        title: t(`Silver ★★ ≤ $${silverBudget}`, `Silver ★★ ≤ $${silverBudget}`),
    });
    const inlineHud = el('div', {
        class: 'cn-sd-hud-inline',
        role: 'group',
        'aria-label': t('Lưu lượng và ngân sách', 'Traffic and budget'),
    }, [
        el('div', { class: 'cn-sd-hud-traffic-group' }, [inlineTrafficLabel, inlineTrafficText]),
        el('div', { class: 'cn-sd-hud-budget' }, [
            el('div', { class: 'cn-sd-hud-budget-head' }, [inlineBudgetLabel, inlineBudgetText]),
            el('div', { class: 'cn-sd-hud-budget-track' }, [
                inlineBudgetFill,
                inlineGoldTick,
                inlineSilverTick,
            ]),
        ]),
    ]);

    if (isGameLayout && hudSlot) {
        hudSlot.replaceChildren(inlineHud);
    }
    if (isGameLayout && briefExtraSlot) {
        briefExtraSlot.replaceChildren(slaStrip, preflightStrip);
    }

    const worldHeader = isGameLayout
        ? el('div', { class: 'cn-sd-header is-game-compact', hidden: true }, [ragPanel])
        : el('div', { class: 'cn-sd-header' }, [
              el('div', { class: 'cn-sd-world-row' }, [
                  el('span', { class: 'cn-sd-world-pill', text: spec.worldTitle || spec.world || 'System Design' }),
                  slaStrip,
                  worldBest,
              ]),
              budgetBar,
              preflightStrip,
              ragPanel,
          ]);

    let paletteSection = createSysDesignPalette({ t, allowedSet, addNode, gameLayout: isGameLayout });

    const canvasFeedback = el('div', {
        class: 'cn-sd-feedback',
        role: 'status',
        'aria-live': 'polite',
        hidden: true,
    });

    function showFeedback(message, kind = 'warn') {
        clearTimeout(feedbackTimer);
        canvasFeedback.className = `cn-sd-feedback is-${kind}`;
        canvasFeedback.textContent = message;
        canvasFeedback.hidden = false;
        feedbackTimer = setTimeout(() => {
            if (!disposed) canvasFeedback.hidden = true;
        }, 3800);
    }

    const canvasView = createSysDesignCanvas({
        t,
        view,
        requireCtrlForWheelZoom: isGameLayout,
        tierLabelOf,
        getTopology: () => topology,
        getPositions: () => positions,
        getSelectedNodeId: () => selectedNodeId,
        getSelectedEdgeKey: () => selectedEdgeKey,
        getWiringFromId: () => wiringFromId,
        setWiringFromId: (nodeId) => { wiringFromId = nodeId; },
        getToolMode: () => toolMode,
        getActiveWireKind: () => activeWireKind,
        getLastPreview: () => lastPreview,
        getActiveVerdict: () => activeVerdict,
        getOrphanIds: () => currentPreflight.orphanNodeIds,
        setSelectedNodeId: (nodeId) => {
            selectedNodeId = nodeId;
            if (nodeId) selectedEdgeKey = null;
        },
        setSelectedEdgeKey: (edgeKey) => {
            selectedEdgeKey = edgeKey;
            if (edgeKey) selectedNodeId = null;
        },
        setToolMode: (mode) => setToolMode(mode),
        duplicateSelected: () => {
            if (selectedNodeId) duplicateNode(selectedNodeId);
        },
        isDisposed: () => disposed,
        getRoot: () => root,
        persistLayout,
        persistView,
        addNodeAt: (type, wx, wy) => addNode(type, { x: wx, y: wy }),
        addEdge,
        toggleEdge,
        deleteEdgeByKey,
        deleteSelected: () => {
            if (selectedEdgeKey) deleteEdgeByKey(selectedEdgeKey);
            else if (selectedNodeId) deleteNode(selectedNodeId);
        },
        undo,
        redo,
        renderAll,
        renderInspector,
    });
    const { wiringBanner, kbdHint, stage, applyView, refreshLabels: refreshCanvasLabels, renderCanvas } = canvasView;

    const jsonEditor = el('textarea', {
        class: 'cn-sd-json-area',
        spellcheck: false,
        'aria-label': t('Topology JSON', 'Topology JSON'),
        'aria-describedby': 'cn-sd-json-err',
    });
    // A11: JSON parse/schema errors are announced assertively and wired to the textarea.
    const jsonError = el('p', { class: 'cn-sd-json-err', hidden: true, role: 'alert', id: 'cn-sd-json-err' });
    const jsonApplyBtn = el('button', {
        type: 'button',
        class: 'cn-button small primary',
        text: t('Áp dụng JSON', 'Apply JSON'),
        onclick: () => applyRawJson(jsonEditor.value),
    });
    const jsonWrap = el('div', { class: 'cn-sd-json-wrap', hidden: true }, [
        jsonEditor,
        el('div', { class: 'cn-sd-json-actions' }, [jsonApplyBtn, jsonError]),
    ]);

    const selectToolBtn = el('button', {
        type: 'button',
        class: 'cn-sd-tool-btn active',
        'data-tool': 'select',
        'aria-pressed': 'true',
        text: t('↖ Chọn', '↖ Select'),
        onclick: () => setToolMode('select'),
    });
    const wireToolBtn = el('button', {
        type: 'button',
        class: 'cn-sd-tool-btn',
        'data-tool': 'wire',
        'aria-pressed': 'false',
        text: t('⟿ Nối dây', '⟿ Wire'),
        onclick: () => setToolMode('wire'),
    });
    const toolGroup = el('div', {
        class: 'cn-sd-tool-group',
        role: 'group',
        'aria-label': t('Công cụ vẽ sơ đồ', 'Canvas tool'),
    }, [selectToolBtn, wireToolBtn]);

    function setToolMode(next) {
        toolMode = next === 'wire' ? 'wire' : 'select';
        wiringFromId = null;
        selectToolBtn.classList.toggle('active', toolMode === 'select');
        selectToolBtn.setAttribute('aria-pressed', String(toolMode === 'select'));
        wireToolBtn.classList.toggle('active', toolMode === 'wire');
        wireToolBtn.setAttribute('aria-pressed', String(toolMode === 'wire'));
        renderCanvas();
    }

    const wireKindSelect = el('select', {
        class: 'cn-select cn-sd-wire-select',
        'data-action': 'wire-kind',
        'aria-label': t('Loại đường dây', 'Wire type'),
        onchange: (ev) => {
            activeWireKind = ev.target.value;
            renderCanvas();
        },
    });
    function populateWireKindOptions() {
        wireKindSelect.replaceChildren(
            el('option', { value: 'auto', text: t('Dây: Tự động', 'Wire: Auto'), selected: activeWireKind === 'auto' }),
            ...EDGE_KINDS.map((k) => {
                const m = EDGE_KIND_META[k];
                const label = t(m.vi, m.en);
                const text = label.toLowerCase().includes(m.shortEn.toLowerCase())
                    ? label
                    : `${label} (${m.shortEn})`;
                return el('option', {
                    value: k,
                    text,
                    selected: activeWireKind === k,
                });
            }),
        );
    }
    populateWireKindOptions();
    const wirePicker = el('div', { class: 'cn-sd-wire-picker' }, [wireKindSelect]);

    const undoBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'undo',
        text: '↶',
        disabled: true,
        title: t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'),
        'aria-label': t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'),
        onclick: () => undo(),
    });
    const redoBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'redo',
        text: '↷',
        disabled: true,
        title: t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'),
        'aria-label': t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'),
        onclick: () => redo(),
    });
    function syncHistoryButtons() {
        undoBtn.disabled = undoStack.length === 0;
        redoBtn.disabled = redoStack.length === 0;
    }

    const autoLayoutBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'aria-label': t('Sắp xếp tự động', 'Auto layout'),
        title: t('Sắp xếp tự động các khối trên sơ đồ', 'Auto-arrange blocks on the canvas'),
        text: isGameLayout ? t('Sắp xếp', 'Layout') : t('Sắp xếp tự động', 'Auto layout'),
        onclick: () => {
            pushHistory();
            positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            persistLayout();
            renderCanvas();
        },
    });
    const resetStarterBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'aria-label': t('Khôi phục mẫu đầu', 'Reset starter'),
        title: t('Khôi phục sơ đồ mẫu ban đầu', 'Reset to starter topology'),
        text: isGameLayout ? t('Mẫu đầu', 'Reset') : t('Khôi phục mẫu đầu', 'Reset starter'),
        onclick: () => {
            pushHistory();
            topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
            positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            selectedEdgeKey = null;
            wiringFromId = null;
            lastPreview = null;
            activeVerdict = null;
            canvasView.setActiveTick(null);
            persistLayout();
            onResetStarter?.();
            renderAll();
        },
    });
    const jsonToggleBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'toggle-json',
        text: isGameLayout ? 'JSON' : t('Xem Topology JSON', 'View Topology JSON'),
        'aria-label': t('Xem Topology JSON', 'View Topology JSON'),
        title: t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard'),
        onclick: () => {
            jsonOpen = !jsonOpen;
            jsonWrap.hidden = !jsonOpen;
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
        },
    });
    let guideOpen = false;
    const guidePopover = el('div', {
        class: 'cn-sd-guide-popover',
        role: 'region',
        'aria-label': t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'),
        hidden: true,
    });
    function renderGuidePopover() {
        guidePopover.setAttribute('aria-label', t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'));
        guidePopover.replaceChildren(
            el('div', { class: 'cn-sd-guide-head' }, [
                el('strong', { text: t('Cách chơi & Phím tắt', 'How to play & Shortcuts') }),
                el('button', {
                    type: 'button',
                    class: 'cn-sd-guide-close',
                    'aria-label': t('Đóng hướng dẫn', 'Close guide'),
                    text: '✕',
                    onclick: () => {
                        guideOpen = false;
                        guidePopover.hidden = true;
                        guideBtn.setAttribute('aria-expanded', 'false');
                    },
                }),
            ]),
            el('ol', { class: 'cn-sd-guide-steps' }, [
                el('li', { text: isGameLayout ? t('Kéo hoặc nhấp linh kiện trong bảng để đặt lên sơ đồ.', 'Drag or click a component in the Components panel to add it.') : t('Kéo hoặc nhấp linh kiện bên trái để đặt lên sơ đồ.', 'Drag or click components on the left to add them.') }),
                el('li', { text: t('Kéo từ chấm phải sang nút đích (hoặc bật Nối dây) để nối luồng.', 'Drag from the right port to a target node (or use Wire tool) to connect.') }),
                el('li', { text: t('Bấm Chạy để xem lưu lượng chạy và tìm nút sập đầu tiên.', 'Click Run to watch traffic flow and spot the first-failing node.') }),
                el('li', { text: t('Nâng tier, thêm cache/queue/replica trong ngân sách để đạt ★★★.', 'Scale tiers, add cache/queue/replicas within budget for ★★★.') }),
            ]),
            el('div', { class: 'cn-sd-guide-keys' }, [
                el('span', { text: `V · ${t('Chọn', 'Select')}` }),
                el('span', { text: `W · ${t('Nối dây', 'Wire')}` }),
                el('span', { text: `D · ${t('Nhân bản', 'Clone')}` }),
                el('span', { text: `F · ${t('Vừa khung', 'Fit')}` }),
                el('span', { text: `Ctrl + ${t('Cuộn', 'Scroll')} · Zoom` }),
                el('span', { text: `Ctrl+Z · ${t('Hoàn tác', 'Undo')}` }),
                el('span', { text: `Ctrl+Enter · ${t('Chạy', 'Run')}` }),
            ]),
        );
    }
    const guideBtn = el('button', {
        type: 'button',
        class: 'cn-button small cn-sd-guide-btn',
        'data-action': 'toggle-guide',
        'aria-expanded': 'false',
        'aria-label': t('Hướng dẫn & phím tắt', 'Guide & shortcuts'),
        title: t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'),
        text: '?',
        onclick: () => {
            guideOpen = !guideOpen;
            if (guideOpen) renderGuidePopover();
            guidePopover.hidden = !guideOpen;
            guideBtn.setAttribute('aria-expanded', String(guideOpen));
        },
    });
    const canvasToolbar = el('div', { class: 'cn-sd-toolbar' }, [
        toolGroup,
        wirePicker,
        el('div', { class: 'cn-sd-history-group' }, [undoBtn, redoBtn]),
        autoLayoutBtn,
        resetStarterBtn,
        jsonToggleBtn,
        isGameLayout ? guideBtn : null,
    ].filter(Boolean));

    const inspectorView = createSysDesignInspector({
        t,
        cfgLabel,
        tierLabelOf,
        getTopology: () => topology,
        getSelectedNodeId: () => selectedNodeId,
        getSelectedEdgeKey: () => selectedEdgeKey,
        getRequiredTokens: () => requiredTokensPerReq(publicWaves),
        emitChange,
        renderCanvas: () => renderCanvas(),
        deleteNode,
        duplicateNode,
        startWireFromNode: (nodeId) => {
            selectedEdgeKey = null;
            wiringFromId = nodeId;
            renderCanvas();
        },
        selectNodeById: (nodeId) => {
            canvasView.focusNode(nodeId);
        },
        selectEdgeByKey: (edgeKey) => {
            selectedEdgeKey = edgeKey;
            selectedNodeId = null;
            renderAll();
        },
        updateEdge,
        reverseEdge,
        deleteEdgeByKey,
        toggleEdge,
    });
    const inspector = inspectorView.element;

    function renderInspector() {
        inspectorView.render();
        syncPhoneSelected();
    }

    function syncPhoneTriggers() {
        if (phoneSelectedBtn) {
            phoneSelectedBtn.setAttribute('aria-expanded', String(phonePanel === 'inspector'));
        }
        onPhonePanelChange?.(phonePanel);
    }

    function syncPhoneSelected() {
        if (!isGameLayout || !phoneSelectedBtn) return;
        let name = '';
        let meta = '';
        if (selectedEdgeKey) {
            const edge = topology.edges.find((e) => edgeKeyOf(e) === selectedEdgeKey);
            if (edge) {
                name = `${edge.from} → ${edge.to}`;
                meta = t('Đường dây', 'Wire');
            }
        } else if (selectedNodeId) {
            const node = topology.nodes.find((n) => n.id === selectedNodeId);
            if (node) {
                const def = CATALOG_BY_TYPE[node.type];
                name = def ? t(def.viTitle, def.title) : node.id;
                const cost = nodeMonthlyCost(node);
                meta = cost > 0 ? `$${cost}/${t('tháng', 'mo')}` : t('Miễn phí', 'Free');
            }
        }
        if (!name) {
            phoneSelectedBtn.hidden = true;
            return;
        }
        phoneSelectedName.textContent = name;
        phoneSelectedMeta.textContent = meta;
        phoneSelectedBtn.setAttribute('aria-label', `${name} — ${meta}, ${t('mở cấu hình', 'open settings')}`);
        phoneSelectedBtn.hidden = false;
    }

    function openPhonePanel(panel, { opener = null } = {}) {
        if (!isGameLayout || !isPhoneLayout()) return false;
        if (panel !== 'palette' && panel !== 'inspector') return false;
        if (phonePanel === panel) return true;
        if (phonePanel === 'palette') paletteSheet.close({ restoreFocus: false });
        if (phonePanel === 'inspector') inspectorSheet.close({ restoreFocus: false });
        if (panel === 'palette') {
            phonePanel = 'palette';
            paletteSheet.body.replaceChildren(paletteSection);
            paletteSheet.body.scrollTop = 0;
            syncPhoneTriggers();
            paletteSheet.open({
                opener: opener || paletteSection.querySelector('.cn-sd-palette-search') || null,
                focus: paletteSection.querySelector('.cn-sd-palette-search'),
            });
        } else {
            phonePanel = 'inspector';
            inspectorSheet.body.replaceChildren(inspector);
            inspectorSheet.body.scrollTop = 0;
            syncPhoneTriggers();
            inspectorSheet.open({ opener: opener || phoneSelectedBtn, focus: inspectorSheet.dialog });
        }
        return true;
    }

    function closePhonePanel(options = {}) {
        if (!isGameLayout || !phonePanel) return false;
        if (phonePanel === 'palette') paletteSheet.close(options);
        else if (phonePanel === 'inspector') inspectorSheet.close(options);
        return true;
    }

    function onPhoneQueryChange() {
        if (!isGameLayout) return;
        if (!isPhoneLayout()) closePhonePanel({ restoreFocus: false });
        syncPhoneSelected();
        syncPhoneTriggers();
    }
    let unsubscribePhoneQuery = () => {};
    if (phoneQuery) {
        if (typeof phoneQuery.addEventListener === 'function') {
            phoneQuery.addEventListener('change', onPhoneQueryChange);
            unsubscribePhoneQuery = () => phoneQuery.removeEventListener('change', onPhoneQueryChange);
        } else if (typeof phoneQuery.addListener === 'function') {
            phoneQuery.addListener(onPhoneQueryChange);
            unsubscribePhoneQuery = () => phoneQuery.removeListener(onPhoneQueryChange);
        }
    }

    const waveStrip = el('div', {
        class: 'cn-sd-wave-strip',
        role: 'region',
        'aria-label': t('Các đợt lưu lượng mô phỏng', 'Simulated traffic waves'),
        hidden: publicWaves.length === 0,
    });

    function renderWaveStrip() {
        waveStrip.hidden = publicWaves.length === 0;
        if (!publicWaves.length) {
            waveStrip.replaceChildren();
            return;
        }
        waveStrip.setAttribute('aria-label', t('Các đợt lưu lượng mô phỏng', 'Simulated traffic waves'));
        const peakRps = Math.max(...publicWaves.map((w) => Number(w?.rps ?? w?.peakRps ?? 0) || 0));
        const chips = publicWaves.slice(0, 5).map((wave, idx) => {
            const rps = Math.round(Number(wave?.rps ?? wave?.peakRps ?? 0) || 0);
            const parts = [];
            if (Number(wave?.readRatio) > 0) parts.push(`${Math.round(Number(wave.readRatio) * 100)}% ${t('đọc', 'R')}`);
            if (Number(wave?.staticRatio) > 0) parts.push(`${Math.round(Number(wave.staticRatio) * 100)}% ${t('tĩnh', 'S')}`);
            if (Number(wave?.aiRatio) > 0) parts.push(`${Math.round(Number(wave.aiRatio) * 100)}% AI`);
            if (Number(wave?.botRatio) > 0) parts.push(`${Math.round(Number(wave.botRatio) * 100)}% bot`);
            const faults = extractWaveFaults(wave, getLocale());
            return el('div', { class: `cn-sd-wave-chip${faults.length ? ' has-fault' : ''}` }, [
                el('span', { class: 'cn-sd-wave-name', text: wave?.title || wave?.name || `W${idx + 1}` }),
                el('strong', { class: 'cn-sd-wave-rps', text: `${rps.toLocaleString('en-US')} RPS` }),
                parts.length ? el('span', { class: 'cn-sd-wave-meta', text: parts.join(' · ') }) : null,
                faults.length ? el('span', { class: 'cn-sd-wave-fault', text: faults.join(', ') }) : null,
            ]);
        });
        waveStrip.replaceChildren(
            el('div', { class: 'cn-sd-wave-head' }, [
                el('span', { class: 'cn-sd-wave-label', text: t('ĐỢT LƯU LƯỢNG SẮP TỚI', 'INCOMING TRAFFIC WAVES') }),
                el('span', {
                    class: 'cn-sd-wave-peak',
                    text: `${t('Đỉnh', 'Peak')}: ${peakRps.toLocaleString('en-US')} RPS`,
                }),
            ]),
            el('div', { class: 'cn-sd-wave-list' }, chips),
        );
    }

    const stageTopBar = el('div', { class: `cn-sd-stage-topbar${isGameLayout ? ' is-compact' : ''}` }, [
        isGameLayout ? null : waveStrip,
        canvasToolbar,
    ].filter(Boolean));

    const leftRail = isGameLayout
        ? el('div', { class: 'cn-sd-left-rail' }, [leftRailTopSlot].filter(Boolean))
        : paletteSection;
    const rightRail = isGameLayout
        ? el('div', { class: 'cn-sd-right-rail' }, [paletteSection, inspector])
        : null;

    if (isGameLayout) {
        paletteSheet = createPhoneSheet({
            id: 'cn-sd-phone-palette',
            title: t('Linh kiện', 'Components'),
            closeLabel: t('Đóng bảng', 'Close panel'),
            onClose: () => {
                if (paletteSection.parentElement === paletteSheet.body) paletteSheet.body.replaceChildren();
                if (rightRail && paletteSection.parentElement !== rightRail) {
                    rightRail.insertBefore(paletteSection, rightRail.firstChild);
                }
                if (phonePanel === 'palette') {
                    phonePanel = null;
                    syncPhoneTriggers();
                }
            },
        });
        inspectorSheet = createPhoneSheet({
            id: 'cn-sd-phone-inspector',
            title: t('Cấu hình', 'Inspector'),
            closeLabel: t('Đóng bảng', 'Close panel'),
            onClose: () => {
                if (inspector.parentElement === inspectorSheet.body) inspectorSheet.body.replaceChildren();
                if (rightRail && inspector.parentElement !== rightRail) rightRail.append(inspector);
                if (phonePanel === 'inspector') {
                    phonePanel = null;
                    syncPhoneTriggers();
                }
            },
        });
        phoneSheets = el('div', { class: 'cn-sd-phone-sheets' }, [paletteSheet.root, inspectorSheet.root]);
        phoneSelectedName = el('span', { class: 'cn-sd-phone-selected-name' });
        phoneSelectedMeta = el('span', { class: 'cn-sd-phone-selected-meta' });
        phoneSelectedBtn = el('button', {
            type: 'button',
            class: 'cn-sd-phone-selected',
            hidden: true,
            'aria-haspopup': 'dialog',
            'aria-controls': 'cn-sd-phone-inspector',
            'aria-expanded': 'false',
            onclick: () => openPhonePanel('inspector', { opener: phoneSelectedBtn }),
        }, [
            phoneSelectedName,
            phoneSelectedMeta,
            el('span', { class: 'cn-sd-phone-selected-chevron', 'aria-hidden': 'true' }, [
                icon('chevronRight', { size: 18 }),
            ]),
        ]);
    }

    const canvasAndInspector = el('div', { class: 'cn-sd-studio-grid' }, [
        leftRail,
        el('div', { class: 'cn-sd-canvas-col' }, [
            isGameLayout ? briefSlot : null,
            isGameLayout ? ragPanel : null,
            stageTopBar,
            isGameLayout ? guidePopover : null,
            wiringBanner,
            canvasFeedback,
            stage,
            isGameLayout ? resultSlot : null,
            jsonWrap,
            kbdHint,
            isGameLayout ? phoneSelectedBtn : null,
        ].filter(Boolean)),
        isGameLayout ? rightRail : inspector,
    ]);

    const root = el('div', { class: `cn-sd-workbench${isGameLayout ? ' is-game-layout' : ''}` }, [
        isGameLayout ? null : worldHeader,
        canvasAndInspector,
    ].filter(Boolean));

    function renderRagPanel() {
        const readiness = estimateRagReadiness({
            topology,
            waves: publicWaves,
            allowedComponents: [...allowedSet],
            catalog: CATALOG_BY_TYPE,
        });
        ragPanel.hidden = !readiness.isAiWorkload;
        ragPanel.setAttribute('aria-label', t('Sẵn sàng AI / RAG', 'AI / RAG Readiness'));
        if (!readiness.isAiWorkload) {
            ragPanel.replaceChildren();
            return;
        }
        const m = readiness.metrics;
        const fmtInt = (value) => Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');
        const fmtRps = (value) => (Math.round((Number.isFinite(value) ? value : 0) * 10) / 10).toLocaleString('en-US');
        const title = el('h3', { class: 'cn-sd-rag-title', text: t('Sẵn sàng AI / RAG', 'AI / RAG Readiness') });
        const metrics = el('div', { class: 'cn-sd-rag-metrics' }, [
            el('span', {
                class: 'cn-sd-rag-metric',
                text: t('Ước tính theo đợt công khai', 'Public-wave estimate'),
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('AI hiệu dụng', 'Effective AI')}: ${fmtRps(m.effectiveLlmRps)} RPS`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Token', 'Tokens')}: ${fmtInt(m.tokenDemandPerSec)} / ${fmtInt(m.tokenCapacityPerSec)} ${t('token/s', 'tok/s')}`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Cache ngữ nghĩa', 'Semantic cache')}: ${m.semanticHit > 0 ? t('BẬT (-52%)', 'ON (-52%)') : t('TẮT', 'OFF')}`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Định tuyến tầng', 'Tiered routing')}: ${m.tieredFactor < 1 ? t('BẬT (×0.70)', 'ON (×0.70)') : t('TẮT', 'OFF')}`,
            }),
        ]);

        const checks = el('ul', { class: 'cn-sd-rag-checks' }, readiness.checks.map((check) => {
            let quickAdd = null;
            if (!check.ok) {
                if (check.id === 'vector_db' || check.id === 'llm_router') {
                    const type = check.id;
                    const hasNode = topology.nodes.some((n) => n.type === type);
                    if (!hasNode) {
                        if (allowedSet.has(type)) {
                            const labelText = type === 'vector_db'
                                ? t('+ Thêm Vector DB', '+ Add Vector DB')
                                : t('+ Thêm LLM Router', '+ Add LLM Router');
                            quickAdd = el('button', {
                                type: 'button',
                                class: 'cn-button small',
                                'data-rag-add': type,
                                text: labelText,
                                onclick: () => addNode(type, { wireFromApp: true }),
                            });
                        }
                    } else if (findReachableAppServerId()) {
                        const labelText = type === 'vector_db'
                            ? t('+ Nối Vector DB', '+ Wire Vector DB')
                            : t('+ Nối LLM Router', '+ Wire LLM Router');
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': type,
                            text: labelText,
                            onclick: () => {
                                if (wireExistingTypeFromApp(type)) {
                                    emitChange();
                                    renderAll();
                                }
                            },
                        });
                    }
                } else if (check.id === 'semantic_cache' && allowedSet.has('redis_cache')) {
                    const hasRedis = topology.nodes.some((n) => n.type === 'redis_cache');
                    if (!hasRedis) {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'redis_cache',
                            text: t('+ Thêm Redis (semanticCache)', '+ Add Redis (semanticCache)'),
                            onclick: () =>
                                addNode('redis_cache', {
                                    config: { semanticCache: true, singleflightLock: true },
                                    wireFromApp: true,
                                }),
                        });
                    } else {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'redis_cache',
                            text: t('+ Bật semanticCache & nối Redis', '+ Enable semanticCache & wire Redis'),
                            onclick: () => {
                                if (repairRedisConfigAndWire({ semanticCache: true, singleflightLock: true })) {
                                    emitChange();
                                    renderAll();
                                }
                            },
                        });
                    }
                } else if (check.id === 'singleflight_lock' && allowedSet.has('redis_cache')) {
                    const semanticCheck = readiness.checks.find((entry) => entry.id === 'semantic_cache');
                    if (semanticCheck?.ok && topology.nodes.some((n) => n.type === 'redis_cache')) {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'singleflight_lock',
                            text: t('+ Bật singleflightLock', '+ Enable singleflightLock'),
                            onclick: () => {
                                if (repairRedisConfigAndWire({ singleflightLock: true })) {
                                    emitChange();
                                    renderAll();
                                }
                            },
                        });
                    }
                }
            }
            return el('li', { class: `cn-sd-rag-check ${check.ok ? 'ok' : 'warn'}`, 'data-check': check.id }, [
                el('span', { class: 'cn-sd-rag-icon', 'aria-hidden': 'true', text: check.ok ? '✓' : check.required ? '!' : 'i' }),
                el('div', { class: 'cn-sd-rag-check-body' }, [
                    el('div', { class: 'cn-sd-rag-check-row' }, [
                        el('span', { class: 'cn-sd-rag-check-label', text: t(check.label.vi, check.label.en) }),
                        quickAdd,
                    ].filter(Boolean)),
                    el('span', { class: 'cn-sd-rag-check-detail', text: t(check.detail.vi, check.detail.en) }),
                ]),
            ]);
        }));

        ragPanel.replaceChildren(title, metrics, checks);
    }

    function emitChange() {
        updateBudget();
        renderPreflightStrip();
        renderRagPanel();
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
        inlineBudgetText.textContent = `$${totalUsd}/$${hardBudget}`;
        inlineBudgetFill.style.width = `${pct}%`;
        inlineBudgetFill.className = `cn-sd-hud-budget-fill${
            totalUsd > hardBudget ? ' over' : totalUsd > silverBudget ? ' bronze' : totalUsd > goldBudget ? ' silver' : ' gold'
        }`;
    }

    function reachableNodeIds() {
        const ids = new Set(topology.nodes.map((n) => String(n.id)));
        const starts = topology.nodes
            .filter((n) => n.type === 'client_ingress')
            .map((n) => String(n.id));
        if (starts.length === 0) return ids;
        const adj = new Map(topology.nodes.map((n) => [String(n.id), []]));
        for (const edge of topology.edges) {
            const from = String(edge.from);
            const to = String(edge.to);
            if (adj.has(from) && adj.has(to)) adj.get(from).push(to);
        }
        const seen = new Set(starts);
        const queue = [...starts];
        while (queue.length > 0) {
            const cur = queue.shift();
            for (const next of adj.get(cur) || []) {
                if (!seen.has(next)) {
                    seen.add(next);
                    queue.push(next);
                }
            }
        }
        return seen;
    }

    function findReachableAppServerId() {
        const reachable = reachableNodeIds();
        const apps = topology.nodes.filter((n) => n.type === 'app_server' && reachable.has(String(n.id)));
        const preferred = apps.find((n) => String(n.id) === 'app');
        if (preferred) return String(preferred.id);
        return apps.length > 0 ? String(apps[0].id) : null;
    }

    function addWireEdge(fromId, toId) {
        if (!fromId || !toId || fromId === toId) return;
        if (topology.edges.some((e) => String(e.from) === String(fromId) && String(e.to) === String(toId))) return;
        topology.edges.push({ from: fromId, to: toId });
    }

    function wireExistingTypeFromApp(type) {
        const appId = findReachableAppServerId();
        if (!appId) return false;
        const reachable = reachableNodeIds();
        let changed = false;
        for (const node of topology.nodes) {
            if (node.type !== type) continue;
            const nodeId = String(node.id);
            if (reachable.has(nodeId)) continue;
            if (!topology.edges.some((e) => String(e.from) === appId && String(e.to) === nodeId)) {
                topology.edges.push({ from: appId, to: nodeId });
                changed = true;
            }
        }
        return changed;
    }

    function repairRedisConfigAndWire({ semanticCache = false, singleflightLock = false } = {}) {
        const appId = findReachableAppServerId();
        let changed = false;
        for (const node of topology.nodes) {
            if (node.type !== 'redis_cache') continue;
            const prevConfig = node.config && typeof node.config === 'object' ? node.config : {};
            const nextConfig = { ...prevConfig };
            let configChanged = false;
            if (semanticCache && nextConfig.semanticCache !== true) {
                nextConfig.semanticCache = true;
                configChanged = true;
            }
            if (singleflightLock && nextConfig.singleflightLock !== true) {
                nextConfig.singleflightLock = true;
                configChanged = true;
            }
            if (configChanged) {
                node.config = nextConfig;
                changed = true;
            }
            if (appId) {
                const nodeId = String(node.id);
                const reachable = reachableNodeIds();
                if (
                    !reachable.has(nodeId) &&
                    !topology.edges.some((e) => String(e.from) === appId && String(e.to) === nodeId)
                ) {
                    topology.edges.push({ from: appId, to: nodeId });
                    changed = true;
                }
            }
        }
        return changed;
    }

    function addNode(type, options = {}) {
        if (!allowedSet.has(type)) return;
        pushHistory();
        const baseId = type.replace(/_(server|pooler|cache|queue|db|index|storage|router|balancer|gateway|waf|cdn|ingress)$/, '') || type;
        const existingIds = new Set(topology.nodes.map((n) => n.id));
        let idx = 1;
        let id = `${baseId}_${idx}`;
        while (existingIds.has(id)) {
            idx++;
            id = `${baseId}_${idx}`;
        }
        const def = CATALOG_BY_TYPE[type] || { defaultConfig: {}, category: '' };
        const configOverride =
            options && typeof options === 'object' && options.config && typeof options.config === 'object'
                ? options.config
                : null;
        const config = { ...(def.defaultConfig || {}), ...(configOverride || {}) };
        const newNode = {
            id,
            type,
            tier: 't1_starter',
            replicas: 1,
            ...(Object.keys(config).length ? { config } : {}),
        };
        topology.nodes.push(newNode);
        if (options && typeof options === 'object' && options.wireFromApp) {
            const appId = findReachableAppServerId();
            if (appId) addWireEdge(appId, id);
        }
        const hasDropCoords =
            options &&
            typeof options === 'object' &&
            Number.isFinite(options.x) &&
            Number.isFinite(options.y);
        if (hasDropCoords) {
            positions[id] = { x: options.x, y: options.y };
        } else {
            const preferredX = def.category === 'edge' ? 160 : def.category === 'compute' ? 360 : 580;
            positions[id] = nextNonOverlappingPos(positions, preferredX, 90, CANVAS_W, CANVAS_H);
        }
        selectedEdgeKey = null;
        selectedNodeId = id;
        persistLayout();
        emitChange();
        renderAll();
        if (isPhoneLayout() && phonePanel === 'palette') {
            closePhonePanel();
        }
    }

    function duplicateNode(nodeId) {
        const src = topology.nodes.find((n) => n.id === nodeId);
        if (!src || src.type === 'client_ingress') return;
        pushHistory();
        const existingIds = new Set(topology.nodes.map((n) => n.id));
        const base = src.id.replace(/_\d+$/, '') || src.id;
        let idx = 2;
        let id = `${base}_${idx}`;
        while (existingIds.has(id)) {
            idx += 1;
            id = `${base}_${idx}`;
        }
        const clone = {
            id,
            type: src.type,
            tier: src.tier || 't1_starter',
            replicas: src.replicas ?? 1,
            ...(src.config ? { config: JSON.parse(JSON.stringify(src.config)) } : {}),
        };
        topology.nodes.push(clone);
        const srcPos = positions[src.id] || { x: 260, y: 120 };
        positions[id] = nextNonOverlappingPos(positions, srcPos.x + 36, srcPos.y + 42, CANVAS_W, CANVAS_H);
        selectedEdgeKey = null;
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
        pushHistory();
        topology.nodes = topology.nodes.filter((n) => n.id !== nodeId);
        topology.edges = topology.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
        delete positions[nodeId];
        if (wiringFromId === nodeId) wiringFromId = null;
        if (selectedEdgeKey && !topology.edges.some((e) => edgeKeyOf(e) === selectedEdgeKey)) {
            selectedEdgeKey = null;
        }
        if (selectedNodeId === nodeId) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        persistLayout();
        emitChange();
        renderAll();
    }

    function addEdge(fromId, toId, explicitKind = null) {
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
            wiringFromId = null;
            if (check.code === 'CYCLE_DETECTED') {
                showFeedback(
                    t(
                        'Không thể nối dây: tạo vòng lặp (sơ đồ kiến trúc phải là DAG).',
                        'Cannot connect wire: creates a cycle (topology must remain a DAG).',
                    ),
                    'warn',
                );
            } else if (check.code === 'DUPLICATE_EDGE') {
                const existingKey = `${fromId}->${toId}:${chosenKind}`;
                selectedEdgeKey = existingKey;
                selectedNodeId = null;
                showFeedback(
                    t(
                        'Kết nối loại này đã tồn tại — đã chọn dây để bạn chỉnh sửa hoặc xóa.',
                        'That wire already exists — selected it so you can edit or delete it.',
                    ),
                    'info',
                );
            }
            renderAll();
            return false;
        }
        pushHistory();
        const edge = { from: fromId, to: toId, ...(chosenKind !== 'sync' ? { kind: chosenKind } : {}) };
        topology.edges.push(edge);
        wiringFromId = null;
        selectedEdgeKey = edgeKeyOf(edge);
        selectedNodeId = null;
        canvasFeedback.hidden = true;
        emitChange();
        renderAll();
        return true;
    }

    function updateEdge(edgeKey, patch = {}) {
        const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
        if (idx < 0) return false;
        const current = topology.edges[idx];
        const nextKind = patch.kind && EDGE_KINDS.includes(patch.kind) ? patch.kind : (current.kind || 'sync');
        if (nextKind !== (current.kind || 'sync')) {
            const check = validateEdgeOperation(topology, current.from, current.to, nextKind, { ignoreEdgeKey: edgeKey });
            if (!check.ok) {
                showFeedback(
                    t('Đã có đường dây cùng loại giữa hai nút này.', 'A wire of that type already connects these nodes.'),
                    'warn',
                );
                return false;
            }
        }
        pushHistory();
        const next = { from: current.from, to: current.to };
        if (nextKind !== 'sync') next.kind = nextKind;
        const nextWeight = Object.hasOwn(patch, 'weight') ? patch.weight : current.weight;
        if (Number.isFinite(Number(nextWeight)) && Math.abs(Number(nextWeight) - 1) > 0.01) {
            next.weight = Math.round(Number(nextWeight) * 10) / 10;
        }
        topology.edges[idx] = next;
        selectedEdgeKey = edgeKeyOf(next);
        emitChange();
        renderAll();
        return true;
    }

    function reverseEdge(edgeKey) {
        const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
        if (idx < 0) return false;
        const current = topology.edges[idx];
        const kind = current.kind || 'sync';
        const check = validateEdgeOperation(topology, current.to, current.from, kind, { ignoreEdgeKey: edgeKey });
        if (!check.ok) {
            showFeedback(
                check.code === 'CYCLE_DETECTED'
                    ? t('Không thể đảo chiều vì sẽ tạo vòng lặp DAG.', 'Cannot reverse wire: it would introduce a cycle.')
                    : t('Đường dây ngược chiều loại này đã tồn tại.', 'A reverse wire of this type already exists.'),
                'warn',
            );
            return false;
        }
        pushHistory();
        const next = {
            from: current.to,
            to: current.from,
            ...(kind !== 'sync' ? { kind } : {}),
            ...(Number.isFinite(Number(current.weight)) ? { weight: current.weight } : {}),
        };
        topology.edges[idx] = next;
        selectedEdgeKey = edgeKeyOf(next);
        emitChange();
        renderAll();
        return true;
    }

    function deleteEdgeByKey(edgeKey) {
        const idx = topology.edges.findIndex((e) => edgeKeyOf(e) === edgeKey);
        if (idx < 0) return false;
        pushHistory();
        topology.edges.splice(idx, 1);
        if (selectedEdgeKey === edgeKey) selectedEdgeKey = null;
        emitChange();
        renderAll();
        return true;
    }

    function toggleEdge(fromId, toId, kind = null) {
        if (!fromId || !toId || fromId === toId) return;
        const idx = kind
            ? topology.edges.findIndex((e) => e.from === fromId && e.to === toId && (e.kind || 'sync') === kind)
            : topology.edges.findIndex((e) => e.from === fromId && e.to === toId);
        if (idx >= 0) {
            pushHistory();
            const removedKey = edgeKeyOf(topology.edges[idx]);
            topology.edges.splice(idx, 1);
            if (selectedEdgeKey === removedKey) selectedEdgeKey = null;
            wiringFromId = null;
            emitChange();
            renderAll();
        } else {
            addEdge(fromId, toId, kind);
        }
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
                const label = TOPOLOGY_CHECK_LABELS[check.code];
                showJsonError(
                    `${t('Lỗi cấu trúc:', 'Schema error:')} ${
                        label ? t(label[0], label[1]) : t('Sơ đồ chưa hợp lệ.', 'The topology is invalid.')
                    }`,
                );
                return false;
            }
            clearJsonError();
            const prevIds = topology.nodes.map((n) => n.id).join(',');
            const nextIds = normalized.nodes.map((n) => n.id).join(',');
            topology = normalized;
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            if (prevIds === nextIds) {
                const nextPos = {};
                for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
                positions = nextPos;
            } else {
                positions = auto;
                persistLayout();
            }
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

    function renderAll() {
        updateBudget(lastPreview?.monthlyCostUsd);
        renderSlaStrip(lastPreview);
        renderPreflightStrip();
        renderWaveStrip();
        renderRagPanel();
        renderCanvas();
        renderInspector();
    }

    /** Relabel localized chrome in place without resetting topology/layout/draft. */
    function refresh() {
        if (disposed) return;
        // Restore palette/inspector to the right rail before the palette node is
        // rebuilt, so an open phone sheet never holds detached/stale DOM.
        closePhonePanel({ restoreFocus: false });
        paletteSheet?.setTitle(t('Linh kiện', 'Components'));
        paletteSheet?.setCloseLabel(t('Đóng bảng', 'Close panel'));
        inspectorSheet?.setTitle(t('Cấu hình', 'Inspector'));
        inspectorSheet?.setCloseLabel(t('Đóng bảng', 'Close panel'));
        budgetTitle.textContent = t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter');
        budgetBar.setAttribute('aria-label', t('Ngân sách hàng tháng', 'Monthly budget'));
        goldMarker.title = t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`);
        silverMarker.title = t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`);
        renderSlaStrip(lastPreview);
        renderPreflightStrip();
        worldBest.textContent = `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`;
        inlineTrafficLabel.textContent = 'Traffic';
        inlineBudgetLabel.textContent = 'Cost';
        inlineHud.setAttribute('aria-label', t('Lưu lượng và ngân sách', 'Traffic and budget'));
        selectToolBtn.textContent = t('↖ Chọn', '↖ Select');
        wireToolBtn.textContent = t('⟿ Nối dây', '⟿ Wire');
        toolGroup.setAttribute('aria-label', t('Công cụ vẽ sơ đồ', 'Canvas tool'));
        wireKindSelect.setAttribute('aria-label', t('Loại đường dây', 'Wire type'));
        populateWireKindOptions();
        undoBtn.title = t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)');
        undoBtn.setAttribute('aria-label', t('Hoàn tác (Ctrl+Z)', 'Undo (Ctrl+Z)'));
        redoBtn.title = t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)');
        redoBtn.setAttribute('aria-label', t('Làm lại (Ctrl+Y)', 'Redo (Ctrl+Y)'));
        autoLayoutBtn.textContent = isGameLayout ? t('Sắp xếp', 'Layout') : t('Sắp xếp tự động', 'Auto layout');
        autoLayoutBtn.setAttribute('aria-label', t('Sắp xếp tự động', 'Auto layout'));
        resetStarterBtn.textContent = isGameLayout ? t('Mẫu đầu', 'Reset') : t('Khôi phục mẫu đầu', 'Reset starter');
        resetStarterBtn.setAttribute('aria-label', t('Khôi phục mẫu đầu', 'Reset starter'));
        jsonToggleBtn.textContent = isGameLayout ? 'JSON' : t('Xem Topology JSON', 'View Topology JSON');
        jsonToggleBtn.setAttribute('aria-label', t('Xem Topology JSON', 'View Topology JSON'));
        guideBtn.setAttribute('aria-label', t('Hướng dẫn & phím tắt', 'Guide & shortcuts'));
        guideBtn.title = t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts');
        if (guideOpen) renderGuidePopover();
        jsonToggleBtn.title = t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard');
        jsonEditor.setAttribute('aria-label', t('Topology JSON', 'Topology JSON'));
        jsonApplyBtn.textContent = t('Áp dụng JSON', 'Apply JSON');

        const active = document.activeElement;
        const activeComp =
            active && paletteSection.contains(active) ? active.getAttribute('data-component') : null;
        const nextPalette = createSysDesignPalette({ t, allowedSet, addNode, gameLayout: isGameLayout });
        paletteSection.replaceWith(nextPalette);
        paletteSection = nextPalette;
        if (isGameLayout) void worldHeader;
        if (activeComp) {
            const match = Array.from(nextPalette.querySelectorAll('[data-component]')).find(
                (btn) => btn.getAttribute('data-component') === activeComp && !btn.disabled,
            );
            match?.focus({ preventScroll: true });
        }

        refreshCanvasLabels();
        updateBudget(lastPreview?.monthlyCostUsd);
        renderWaveStrip();
        renderRagPanel();
        renderCanvas();
        renderInspector();
        syncPhoneTriggers();
    }

    const results = createSysDesignResults({
        t,
        getLocale,
        getTopology: () => topology,
        setPreview: (preview, verdict) => {
            lastPreview = preview;
            activeVerdict = verdict;
            renderSlaStrip(preview);
            if (!preview) canvasView.setActiveTick(null);
        },
        onTickChange: (tick, meta) => {
            canvasView.setActiveTick(tick, meta);
        },
        refresh: () => {
            renderCanvas();
            renderInspector();
        },
        updateBudget,
        selectNode: (nodeId) => {
            canvasView.focusNode(nodeId);
        },
        sla: {
            maxP95Ms: sla.maxP95Ms,
            minAvail,
            hardBudgetUsd: hardBudget,
            silverBudgetUsd: silverBudget,
            goldBudgetUsd: goldBudget,
        },
        getPublicWaves: () => publicWaves,
        getAllowedComponents: () => [...allowedSet],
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
        phoneSheets,
        openPhonePanel,
        closePhonePanel,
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
            canvasView.setActiveTick(null);
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            renderAll();
        },
        layout: () => {
            applyView();
            renderCanvas();
        },
        refresh,
        renderSimulationResult: (container, record, options) => results.renderSimulationResult(container, record, options),
        dispose() {
            disposed = true;
            clearTimeout(feedbackTimer);
            unsubscribePhoneQuery();
            unsubscribePhoneQuery = () => {};
            closePhonePanel({ restoreFocus: false });
            paletteSheet?.dispose();
            inspectorSheet?.dispose();
            canvasView.dispose();
            results.dispose();
        },
    };
}
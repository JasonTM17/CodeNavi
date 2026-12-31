import { stringifyJson } from '../../core/state/state.mjs';
import { readStorageValue, writeStorageValue } from '../../core/state/draft-store.mjs';
import { el } from '../../core/ui/dom.mjs';
import { autoLayoutTopology, edgeKeyOf, normalizeTopology } from '../../domain/sysdesign/topology.mjs';
import { SYSDESIGN_CATALOG, CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { traverseReachableFromStarts } from '../../domain/sysdesign/graph-traversal.mjs';
import { requiredTokensPerReq } from '../../domain/sysdesign/rag.mjs';
import { createSysDesignResults } from './verdict.mjs';
import { createSysDesignCanvas } from './canvas.mjs';
import { createSysDesignInspector } from './inspector.mjs';
import { createSysDesignPalette } from './palette.mjs';
import { createSysDesignHeaderControls } from './workbench-header.mjs';
import { CANVAS_W, CANVAS_H, MIN_SCALE, MAX_SCALE, clamp, createSysDesignViewHelpers } from './view-helpers.mjs';
import {
    addNodeCommand,
    duplicateNodeCommand,
    deleteNodeCommand,
    addEdgeCommand,
    updateEdgeCommand,
    reverseEdgeCommand,
    deleteEdgeCommand,
    toggleEdgeCommand,
    parseAndValidateTopologyJson,
} from './workbench-commands.mjs';
import { renderRagReadinessPanel, WORKBENCH_SIMULATION_LABS } from './sd-workbench-rag.mjs';
import { createWorkbenchToolbar, createWorkbenchPhoneSheets } from './sd-workbench-toolbar.mjs';

export { WORKBENCH_SIMULATION_LABS };

const TOPOLOGY_CHECK_LABELS = Object.freeze({
    INVALID_TOPOLOGY_SCHEMA: ['Cấu trúc topology không hợp lệ.', 'The topology schema is invalid.'],
    NODE_LIMIT_EXCEEDED: ['Quá nhiều nút trong sơ đồ.', 'Too many nodes in the topology.'],
    EDGE_LIMIT_EXCEEDED: ['Quá nhiều kết nối trong sơ đồ.', 'Too many edges in the topology.'],
    INVALID_NODE_ID: ['Mã nút không hợp lệ.', 'A node ID is invalid.'],
    DUPLICATE_NODE_ID: ['Có nút trùng mã.', 'Two nodes share the same ID.'],
    UNKNOWN_COMPONENT: ['Có linh kiện không tồn tại.', 'The topology contains an unknown component.'],
    DISALLOWED_COMPONENT: ['Có linh kiện không được phép trong bài này.', 'The topology uses a component that is not allowed in this problem.'],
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
    onSfx = null,
    onPhonePanelChange = null,
    storageKey,
}) {
    const isGameLayout = layoutMode === 'game';
    const phoneQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 740px)') : null;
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

    let topology = normalizeTopology(initialTopology || spec.starterTopology || { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] });
    let positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
    let selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
    let selectedEdgeKey = null;
    let wiringFromId = null;
    let toolMode = 'select';
    let activeWireKind = 'auto';
    let lastPreview = null;
    let activeVerdict = null;
    let disposed = false;
    const MAX_HISTORY = 40;
    const undoStack = [];
    const redoStack = [];
    let feedbackTimer = null;

    const layoutStorageKey = storageKey ? `${storageKey}:layout` : null;
    const viewStorageKey = storageKey ? `${storageKey}:layout:view` : null;
    try {
        const rawLayout = layoutStorageKey ? readStorageValue(layoutStorageKey) : null;
        const parsedLayout = rawLayout ? JSON.parse(rawLayout) : null;
        if (parsedLayout && typeof parsedLayout === 'object') positions = { ...positions, ...parsedLayout };
    } catch {}
    const view = { x: 0, y: 0, scale: 1 };
    try {
        const rawView = viewStorageKey ? readStorageValue(viewStorageKey) : null;
        const parsedView = rawView ? JSON.parse(rawView) : null;
        if (parsedView && Number.isFinite(parsedView.x) && Number.isFinite(parsedView.y) && Number.isFinite(parsedView.scale)) {
            view.x = parsedView.x;
            view.y = parsedView.y;
            view.scale = clamp(MIN_SCALE, MAX_SCALE, parsedView.scale);
        }
    } catch {}
    const persistLayout = () => { try { if (layoutStorageKey) writeStorageValue(layoutStorageKey, JSON.stringify(positions)); } catch {} };
    const persistView = () => { try { if (viewStorageKey) writeStorageValue(viewStorageKey, JSON.stringify(view)); } catch {} };

    const snapshotState = () => ({ topology: JSON.parse(JSON.stringify(topology)), positions: JSON.parse(JSON.stringify(positions)) });
    let toolbarCtrl = null;
    const syncHistoryButtons = () => toolbarCtrl?.syncHistoryButtons(undoStack.length, redoStack.length);
    function pushHistory() {
        undoStack.push(snapshotState());
        if (undoStack.length > MAX_HISTORY) undoStack.shift();
        redoStack.length = 0;
        syncHistoryButtons();
    }
    function applySnapshot(snap) {
        topology = normalizeTopology(snap.topology);
        positions = JSON.parse(JSON.stringify(snap.positions || {}));
        if (selectedEdgeKey && !topology.edges.some((e) => edgeKeyOf(e) === selectedEdgeKey)) selectedEdgeKey = null;
        if (selectedNodeId && !topology.nodes.some((n) => n.id === selectedNodeId)) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        wiringFromId = null;
        persistLayout();
        emitChange();
        renderAll();
        syncHistoryButtons();
    }
    const undo = () => { if (!undoStack.length) return; redoStack.push(snapshotState()); applySnapshot(undoStack.pop()); };
    const redo = () => { if (!redoStack.length) return; undoStack.push(snapshotState()); applySnapshot(redoStack.pop()); };

    let canvasView = null;
    const headerControls = createSysDesignHeaderControls({
        t,
        getLocale,
        isGameLayout,
        spec,
        sla,
        hardBudget,
        silverBudget,
        goldBudget,
        maxP99,
        minAvail,
        allowedSet,
        publicWaves,
        bestStars: problem.bestStars || 0,
        getTopology: () => topology,
        getLastPreview: () => lastPreview,
        briefSummaryStatusSlot,
        onFocusNode: (nodeId) => canvasView?.focusNode(nodeId),
        onAddNode: (type) => addNode(type),
    });
    const { slaStrip, preflightStrip, inlineHud, waveStrip, renderSlaStrip, renderPreflightStrip, updateBudget, renderWaveStrip } = headerControls;

    const ragPanel = el('section', { class: 'cn-sd-rag-panel', role: 'region', 'aria-label': t('Sẵn sàng AI / RAG', 'AI / RAG Readiness'), hidden: true });
    if (isGameLayout && hudSlot) hudSlot.replaceChildren(inlineHud);
    if (isGameLayout && briefExtraSlot) briefExtraSlot.replaceChildren(slaStrip, preflightStrip);
    const worldHeader = headerControls.createWorldHeader(ragPanel);

    let paletteSection = createSysDesignPalette({ t, allowedSet, addNode, gameLayout: isGameLayout, collapsible: !isGameLayout });
    const canvasFeedback = el('div', { class: 'cn-sd-feedback', role: 'status', 'aria-live': 'polite', hidden: true });
    function showFeedback(message, kind = 'warn') {
        clearTimeout(feedbackTimer);
        canvasFeedback.className = `cn-sd-feedback is-${kind}`;
        canvasFeedback.textContent = message;
        canvasFeedback.hidden = false;
        feedbackTimer = setTimeout(() => { if (!disposed) canvasFeedback.hidden = true; }, 3800);
    }

    canvasView = createSysDesignCanvas({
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
        getOrphanIds: () => headerControls.getOrphanIds(),
        setSelectedNodeId: (nodeId) => { selectedNodeId = nodeId; if (nodeId) selectedEdgeKey = null; },
        setSelectedEdgeKey: (edgeKey) => { selectedEdgeKey = edgeKey; if (edgeKey) selectedNodeId = null; },
        setToolMode: (mode) => setToolMode(mode),
        duplicateSelected: () => { if (selectedNodeId) duplicateNode(selectedNodeId); },
        isDisposed: () => disposed,
        getRoot: () => root,
        persistLayout,
        persistView,
        addNodeAt: (type, wx, wy) => addNode(type, { x: wx, y: wy }),
        addEdge,
        toggleEdge,
        deleteEdgeByKey,
        deleteSelected: () => { if (selectedEdgeKey) deleteEdgeByKey(selectedEdgeKey); else if (selectedNodeId) deleteNode(selectedNodeId); },
        deleteNodeById: (nodeId) => deleteNode(nodeId),
        undo,
        redo,
        renderAll,
        renderInspector,
    });
    const { wiringBanner, kbdHint, stage, stageViewport, applyView, refreshLabels: refreshCanvasLabels, renderCanvas } = canvasView;

    function setToolMode(next) {
        toolMode = next === 'wire' ? 'wire' : 'select';
        wiringFromId = null;
        toolbarCtrl?.setToolButtons(toolMode);
        renderCanvas();
    }

    toolbarCtrl = createWorkbenchToolbar({
        t,
        isGameLayout,
        getTopology: () => topology,
        getActiveWireKind: () => activeWireKind,
        setActiveWireKind: (kind) => { activeWireKind = kind; },
        onToolModeChange: setToolMode,
        onUndo: undo,
        onRedo: redo,
        onAutoLayout: () => {
            pushHistory();
            positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            persistLayout();
            renderCanvas();
        },
        onResetStarter: () => {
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
            emitChange();
            renderAll();
        },
        onApplyRawJson: applyRawJson,
        onRenderCanvas: renderCanvas,
    });

    const inspectorView = createSysDesignInspector({
        t,
        cfgLabel,
        tierLabelOf,
        getTopology: () => topology,
        getSelectedNodeId: () => selectedNodeId,
        getSelectedEdgeKey: () => selectedEdgeKey,
        getRequiredTokens: () => requiredTokensPerReq(publicWaves),
        pushHistory,
        emitChange,
        renderCanvas: () => renderCanvas(),
        deleteNode,
        duplicateNode,
        startWireFromNode: (nodeId) => { selectedEdgeKey = null; wiringFromId = nodeId; renderCanvas(); },
        selectNodeById: (nodeId) => canvasView.focusNode(nodeId),
        selectEdgeByKey: (edgeKey) => { selectedEdgeKey = edgeKey; selectedNodeId = null; renderAll(); },
        updateEdge,
        reverseEdge,
        deleteEdgeByKey,
        toggleEdge,
    });
    const inspector = inspectorView.element;
    const leftRail = isGameLayout ? el('div', { class: 'cn-sd-left-rail' }, [leftRailTopSlot].filter(Boolean)) : paletteSection;
    const rightRail = isGameLayout ? el('div', { class: 'cn-sd-right-rail' }, [paletteSection, inspector]) : null;

    const phoneCtrl = createWorkbenchPhoneSheets({
        isGameLayout,
        isPhoneLayout,
        phoneQuery,
        t,
        rightRail,
        getPaletteSection: () => paletteSection,
        inspector,
        getTopology: () => topology,
        getSelectedNodeId: () => selectedNodeId,
        getSelectedEdgeKey: () => selectedEdgeKey,
        onPhonePanelChange,
    });

    function renderInspector() {
        inspectorView.render();
        phoneCtrl.syncPhoneSelected();
    }

    const stageTopBar = el('div', { class: `cn-sd-stage-topbar${isGameLayout ? ' is-compact' : ''}` }, [isGameLayout ? null : waveStrip, toolbarCtrl.canvasToolbar].filter(Boolean));
    const canvasAndInspector = el('div', { class: 'cn-sd-studio-grid' }, [
        leftRail,
        el('div', { class: 'cn-sd-canvas-col' }, [
            isGameLayout ? briefSlot : null,
            isGameLayout ? ragPanel : null,
            stageTopBar,
            isGameLayout ? toolbarCtrl.guidePopover : null,
            wiringBanner,
            canvasFeedback,
            isGameLayout ? stage : stageViewport,
            isGameLayout ? resultSlot : null,
            toolbarCtrl.jsonWrap,
            kbdHint,
            isGameLayout ? phoneCtrl.phoneSelectedBtn : null,
        ].filter(Boolean)),
        isGameLayout ? rightRail : inspector,
    ]);
    const root = el('div', { class: `cn-sd-workbench${isGameLayout ? ' is-game-layout' : ''}` }, [isGameLayout ? null : worldHeader, canvasAndInspector].filter(Boolean));

    function reachableNodeIds() {
        const nodes = Array.isArray(topology.nodes) ? topology.nodes : [];
        const edges = Array.isArray(topology.edges) ? topology.edges : [];
        const allIds = nodes.map((n) => String(n.id));
        const ingressIds = nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
        const starts = ingressIds.length > 0 ? ingressIds : allIds;
        return traverseReachableFromStarts(nodes, edges, starts);
    }

    function findReachableAppServerId() {
        const reachable = reachableNodeIds();
        const apps = topology.nodes.filter((n) => n.type === 'app_server' && reachable.has(String(n.id)));
        return apps.find((n) => String(n.id) === 'app')?.id ?? (apps.length > 0 ? String(apps[0].id) : null);
    }

    const renderRagPanel = () => renderRagReadinessPanel({
        ragPanel,
        topology,
        publicWaves,
        allowedSet,
        t,
        findReachableAppServerId,
        reachableNodeIds,
        addNode,
        pushHistory,
        addEdge,
        emitChange,
        renderAll,
    });

    function emitChange() {
        updateBudget();
        renderPreflightStrip();
        renderRagPanel();
        toolbarCtrl.syncJsonValue();
        onChange?.(stringifyJson(topology, 2));
    }

    function addNode(type, options = {}) {
        if (!allowedSet.has(type)) return;
        const result = addNodeCommand({ topology, positions, type, allowedSet, options, catalogByType: CATALOG_BY_TYPE, canvasW: CANVAS_W, canvasH: CANVAS_H, reachableAppId: options?.wireFromApp ? findReachableAppServerId() : null });
        if (!result.ok) return;
        pushHistory();
        topology = result.topology;
        positions = result.positions;
        selectedEdgeKey = result.selectedEdgeKey;
        selectedNodeId = result.selectedNodeId;
        persistLayout();
        onSfx?.('place');
        emitChange();
        renderAll();
        if (isPhoneLayout() && phoneCtrl.getPhonePanel() === 'palette') phoneCtrl.closePhonePanel();
    }

    function duplicateNode(nodeId) {
        const result = duplicateNodeCommand({ topology, positions, nodeId, canvasW: CANVAS_W, canvasH: CANVAS_H });
        if (!result.ok) return;
        pushHistory();
        topology = result.topology;
        positions = result.positions;
        selectedEdgeKey = result.selectedEdgeKey;
        selectedNodeId = result.selectedNodeId;
        persistLayout();
        emitChange();
        renderAll();
    }

    function deleteNode(nodeId) {
        const result = deleteNodeCommand({ topology, positions, nodeId, selectedNodeId, selectedEdgeKey, wiringFromId });
        if (!result.ok) return;
        pushHistory();
        topology = result.topology;
        positions = result.positions;
        wiringFromId = result.wiringFromId;
        selectedEdgeKey = result.selectedEdgeKey;
        selectedNodeId = result.selectedNodeId;
        persistLayout();
        emitChange();
        renderAll();
    }

    function addEdge(fromId, toId, explicitKind = null, { recordHistory = true } = {}) {
        const result = addEdgeCommand({ topology, fromId, toId, explicitKind, activeWireKind });
        if (!result.ok) {
            wiringFromId = null;
            if (result.code === 'CYCLE_DETECTED') showFeedback(t('Không thể nối dây: tạo vòng lặp (sơ đồ kiến trúc phải là DAG).', 'Cannot connect wire: creates a cycle (topology must remain a DAG).'), 'warn');
            else if (result.code === 'DUPLICATE_EDGE') {
                selectedEdgeKey = result.existingKey;
                selectedNodeId = null;
                showFeedback(t('Kết nối loại này đã tồn tại — đã chọn dây để bạn chỉnh sửa hoặc xóa.', 'That wire already exists — selected it so you can edit or delete it.'), 'info');
            }
            renderAll();
            return false;
        }
        if (recordHistory) pushHistory();
        topology = result.topology;
        wiringFromId = null;
        selectedEdgeKey = result.selectedEdgeKey;
        selectedNodeId = result.selectedNodeId;
        canvasFeedback.hidden = true;
        onSfx?.('wire');
        emitChange();
        renderAll();
        return true;
    }

    function updateEdge(edgeKey, patch = {}) {
        const result = updateEdgeCommand({ topology, edgeKey, patch });
        if (!result.ok) {
            if (result.code === 'DUPLICATE_EDGE') showFeedback(t('Đã có đường dây cùng loại giữa hai nút này.', 'A wire of that type already connects these nodes.'), 'warn');
            return false;
        }
        pushHistory();
        topology = result.topology;
        selectedEdgeKey = result.selectedEdgeKey;
        emitChange();
        renderAll();
        return true;
    }

    function reverseEdge(edgeKey) {
        const result = reverseEdgeCommand({ topology, edgeKey });
        if (!result.ok) {
            if (result.code !== 'EDGE_NOT_FOUND') {
                showFeedback(result.code === 'CYCLE_DETECTED' ? t('Không thể đảo chiều vì sẽ tạo vòng lặp DAG.', 'Cannot reverse wire: it would introduce a cycle.') : t('Đường dây ngược chiều loại này đã tồn tại.', 'A reverse wire of this type already exists.'), 'warn');
            }
            return false;
        }
        pushHistory();
        topology = result.topology;
        selectedEdgeKey = result.selectedEdgeKey;
        emitChange();
        renderAll();
        return true;
    }

    function deleteEdgeByKey(edgeKey) {
        const result = deleteEdgeCommand({ topology, edgeKey, selectedEdgeKey });
        if (!result.ok) return false;
        pushHistory();
        topology = result.topology;
        selectedEdgeKey = result.selectedEdgeKey;
        emitChange();
        renderAll();
        return true;
    }

    function toggleEdge(fromId, toId, kind = null) {
        const result = toggleEdgeCommand({ topology, fromId, toId, kind, selectedEdgeKey });
        if (!result.ok) return;
        if (result.action === 'removed') {
            pushHistory();
            topology = result.topology;
            selectedEdgeKey = result.selectedEdgeKey;
            wiringFromId = null;
            emitChange();
            renderAll();
        } else addEdge(fromId, toId, kind);
    }

    function applyRawJson(raw) {
        const result = parseAndValidateTopologyJson(raw, spec.allowedComponents, { previousTopology: topology, previousPositions: positions, canvasW: CANVAS_W, canvasH: CANVAS_H });
        if (!result.ok) {
            if (result.errorKind === 'syntax') {
                const posSuffix = result.location ? t(` (dòng ${result.location.line}, cột ${result.location.column})`, ` (line ${result.location.line}, column ${result.location.column})`) : '';
                toolbarCtrl.showJsonError(`${t('JSON không hợp lệ', 'Malformed JSON')}${posSuffix}.`);
                return false;
            }
            const label = TOPOLOGY_CHECK_LABELS[result.code];
            toolbarCtrl.showJsonError(`${t('Lỗi cấu trúc:', 'Schema error:')} ${label ? t(label[0], label[1]) : t('Sơ đồ chưa hợp lệ.', 'The topology is invalid.')}`);
            return false;
        }
        toolbarCtrl.clearJsonError();
        pushHistory();
        topology = result.topology;
        positions = result.positions;
        if (result.layoutChanged) persistLayout();
        if (!topology.nodes.some((n) => n.id === selectedNodeId)) selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        emitChange();
        renderAll();
        return true;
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

    function refresh() {
        if (disposed) return;
        phoneCtrl.closePhonePanel({ restoreFocus: false });
        phoneCtrl.refreshLabels();
        headerControls.refreshLabels();
        toolbarCtrl.refreshLabels();
        const active = document.activeElement;
        const activeComp = active && paletteSection.contains(active) ? active.getAttribute('data-component') : null;
        const nextPalette = createSysDesignPalette({ t, allowedSet, addNode, gameLayout: isGameLayout, collapsible: !isGameLayout });
        paletteSection.replaceWith(nextPalette);
        paletteSection = nextPalette;
        if (isGameLayout) void worldHeader;
        if (activeComp) Array.from(nextPalette.querySelectorAll('[data-component]')).find((btn) => btn.getAttribute('data-component') === activeComp && !btn.disabled)?.focus({ preventScroll: true });
        refreshCanvasLabels();
        updateBudget(lastPreview?.monthlyCostUsd);
        renderWaveStrip();
        renderRagPanel();
        renderCanvas();
        renderInspector();
        phoneCtrl.syncPhoneTriggers();
    }

    const results = createSysDesignResults({
        t,
        getLocale,
        getTopology: () => topology,
        setPreview: (preview, verdict) => { lastPreview = preview; activeVerdict = verdict; renderSlaStrip(preview); if (!preview) canvasView.setActiveTick(null); },
        onTickChange: (tick, meta) => canvasView.setActiveTick(tick, meta),
        refresh: () => { renderCanvas(); renderInspector(); },
        updateBudget,
        selectNode: (nodeId) => canvasView.focusNode(nodeId),
        onAddNode: (type) => addNode(type),
        sla: { maxP95Ms: sla.maxP95Ms, minAvail, hardBudgetUsd: hardBudget, silverBudgetUsd: silverBudget, goldBudgetUsd: goldBudget },
        getPublicWaves: () => publicWaves,
        getAllowedComponents: () => [...allowedSet],
    });

    root.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target !== toolbarCtrl.jsonEditor) {
            e.preventDefault();
            if (e.shiftKey) onSubmit?.();
            else onRun?.();
        }
    });

    applyView();
    renderAll();

    return {
        root,
        phoneSheets: phoneCtrl.phoneSheets,
        openPhonePanel: phoneCtrl.openPhonePanel,
        closePhonePanel: phoneCtrl.closePhonePanel,
        getValue: () => stringifyJson(topology, 2),
        setValue: (raw) => {
            try { topology = normalizeTopology(typeof raw === 'string' ? JSON.parse(raw) : raw); }
            catch { topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] }); }
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            lastPreview = null;
            activeVerdict = null;
            canvasView.setActiveTick(null);
            toolbarCtrl.syncJsonValue();
            renderAll();
        },
        layout: () => { applyView(); renderCanvas(); },
        refresh,
        renderSimulationResult: (container, record, options) => results.renderSimulationResult(container, record, options),
        dispose() {
            disposed = true;
            clearTimeout(feedbackTimer);
            phoneCtrl.dispose();
            canvasView.dispose();
            results.dispose();
        },
    };
}

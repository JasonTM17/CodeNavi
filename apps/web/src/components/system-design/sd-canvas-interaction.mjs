/**
 * System Design canvas pointer, wheel-zoom, drag-and-drop, minimap pan,
 * and keyboard shortcut handlers. Split from ./canvas.mjs (P10 / OVL-07).
 */
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { CANVAS_W, CANVAS_H, NODE_W, NODE_H, clamp } from './view-helpers.mjs';

const COMPONENT_MIME = 'application/x-codenavi-component';

function isEditableEl(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function attachCanvasInteractions({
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
    deleteNodeById = () => {},
    activeGestures = null,
    undo,
    redo,
    isDisposed,
    getRoot,
    clearWireTargetHighlight,
    updateWirePreview,
    renderAll,
    renderCanvas,
}) {
    const onStageDragOver = (ev) => {
        const types = Array.from(ev.dataTransfer?.types || []);
        if (!types.includes(COMPONENT_MIME) && !types.includes('text/plain')) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
        stage.classList.add('is-drop-target');
    };
    const onStageDragLeave = (ev) => {
        if (!stage.contains(ev.relatedTarget)) stage.classList.remove('is-drop-target');
    };
    const onStageDrop = (ev) => {
        stage.classList.remove('is-drop-target');
        const type = ev.dataTransfer?.getData(COMPONENT_MIME) || ev.dataTransfer?.getData('text/plain') || '';
        if (!type || !Object.hasOwn(CATALOG_BY_TYPE, type)) return;
        ev.preventDefault();
        const pt = screenToWorld(ev.clientX, ev.clientY);
        const wx = clamp(8, CANVAS_W - NODE_W - 8, Math.round(pt.x - NODE_W / 2));
        const wy = clamp(8, CANVAS_H - NODE_H - 8, Math.round(pt.y - NODE_H / 2));
        addNodeAt(type, wx, wy);
    };

    const onStageWheel = (ev) => {
        if (requireCtrlForWheelZoom && !ev.ctrlKey && !ev.metaKey) {
            flashZoomHint();
            return;
        }
        ev.preventDefault();
        const rect = stage.getBoundingClientRect();
        const damping = ev.ctrlKey || ev.metaKey ? 0.0045 : 0.0018;
        zoomAt(ev.clientX - rect.left, ev.clientY - rect.top, view.scale * Math.exp(-ev.deltaY * damping));
    };

    const onStageDblClick = (ev) => {
        if (ev.target.closest('.cn-sd-node, .cn-sd-edge-group, .cn-sd-zoom, .cn-sd-minimap, .cn-sd-live-hud')) return;
        fitView();
    };

    const onStagePointerDown = (ev) => {
        if (isDisposed() || !getRoot().isConnected) return;
        if (ev.button !== 0) return;
        if (ev.target.closest('.cn-sd-node, [data-edge], .cn-sd-edge-group, .cn-sd-zoom, .cn-sd-minimap, .cn-sd-live-hud')) return;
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
            window.removeEventListener('pointercancel', onCancel);
            activeGestures?.delete(cleanup);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) { cleanup(); return; }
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
            else if (getWiringFromId()) { setWiringFromId(null); renderCanvas(); }
            else if (getSelectedEdgeKey()) { setSelectedEdgeKey(null); renderAll(); }
        };
        const onCancel = () => { cleanup(); };
        activeGestures?.add(cleanup);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
    };

    function panToMinimapEvent(ev) {
        const mRect = minimapSvg.getBoundingClientRect();
        if (mRect.width <= 0 || mRect.height <= 0) return;
        const wx = clamp(0, CANVAS_W, ((ev.clientX - mRect.left) / mRect.width) * CANVAS_W);
        const wy = clamp(0, CANVAS_H, ((ev.clientY - mRect.top) / mRect.height) * CANVAS_H);
        const sRect = stage.getBoundingClientRect();
        const stageW = sRect.width || CANVAS_W;
        const stageH = sRect.height || CANVAS_H;
        view.x = stageW / 2 - wx * (stageW / CANVAS_W) * view.scale;
        view.y = stageH / 2 - wy * (stageH / CANVAS_H) * view.scale;
        applyView();
    }

    const onMinimapPointerDown = (ev) => {
        if (isDisposed() || !getRoot().isConnected) return;
        if (ev.button !== 0) return;
        ev.stopPropagation();
        ev.preventDefault();
        panToMinimapEvent(ev);
        const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            activeGestures?.delete(cleanup);
        };
        const onMove = (moveEv) => {
            if (isDisposed() || !getRoot().isConnected) { cleanup(); return; }
            panToMinimapEvent(moveEv);
        };
        const onUp = () => { cleanup(); persistView(); };
        const onCancel = () => { cleanup(); };
        activeGestures?.add(cleanup);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
    };

    const onStagePointerMove = (ev) => {
        if (getWiringFromId()) updateWirePreview(ev);
    };

    const onWindowKeyDown = (ev) => {
        if (isDisposed() || !getRoot().isConnected) return;
        if (ev.defaultPrevented) return;
        if (typeof document !== 'undefined' && document.body?.classList?.contains('cn-modal-open')) return;
        if (ev.key === 'Escape') {
            if (getWiringFromId()) { setWiringFromId(null); clearWireTargetHighlight(); renderCanvas(); }
            else if (getSelectedEdgeKey()) { setSelectedEdgeKey(null); renderAll(); }
            return;
        }
        if (isEditableEl(ev.target)) return;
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
            if (k === 'v') { setToolMode('select'); return; }
            if (k === 'w') { setToolMode('wire'); return; }
            if (k === 'f') { ev.preventDefault(); fitView(); return; }
            if (k === 'd' && getSelectedNodeId()) { ev.preventDefault(); duplicateSelected(); return; }
        }
        if ((ev.key === 'Delete' || ev.key === 'Backspace') && getRoot().contains(ev.target)) {
            const focusedNode = ev.target?.closest?.('.cn-sd-node');
            if (focusedNode) {
                const nodeId = focusedNode.getAttribute('data-node-id');
                if (nodeId) {
                    ev.preventDefault();
                    deleteNodeById(nodeId);
                    return;
                }
            }
            if (getSelectedEdgeKey() || (getSelectedNodeId() && ev.target === getRoot())) {
                ev.preventDefault();
                deleteSelected();
            }
        }
    };

    stage.addEventListener('dragover', onStageDragOver);
    stage.addEventListener('dragleave', onStageDragLeave);
    stage.addEventListener('drop', onStageDrop);
    stage.addEventListener('wheel', onStageWheel, { passive: false });
    stage.addEventListener('dblclick', onStageDblClick);
    stage.addEventListener('pointerdown', onStagePointerDown);
    stage.addEventListener('pointermove', onStagePointerMove);
    minimapSvg.addEventListener('pointerdown', onMinimapPointerDown);
    window.addEventListener('keydown', onWindowKeyDown);

    return () => {
        for (const cleanup of [...(activeGestures || [])]) cleanup();
        minimapSvg.removeEventListener('pointerdown', onMinimapPointerDown);
        stage.removeEventListener('dragover', onStageDragOver);
        stage.removeEventListener('dragleave', onStageDragLeave);
        stage.removeEventListener('drop', onStageDrop);
        stage.removeEventListener('wheel', onStageWheel);
        stage.removeEventListener('dblclick', onStageDblClick);
        stage.removeEventListener('pointerdown', onStagePointerDown);
        stage.removeEventListener('pointermove', onStagePointerMove);
        window.removeEventListener('keydown', onWindowKeyDown);
    };
}

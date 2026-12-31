import {
    createGraphDocument,
    addNode,
    deleteNodes,
    connectSelected,
    undo,
    redo,
    setSelection,
    setZoom,
    panBy,
    rotateTablet,
    moveNodeOnCanvas,
    buildSubmitPayloadJson,
    canonicalTopologyJson,
    locateIssueTarget,
    formatGraphIssuesForUi,
} from '../../domain/sysdesign/graph-document.mjs';
import {
    copySelectedNodes,
    pasteClipboardNodes,
    replaceTopologyPreservingHistory,
    mapGraphKeyboardEvent,
} from '../../domain/sysdesign/graph-edit-ops.mjs';
import { renderGraphEditorView, positionOfNode } from './graph-editor-view.mjs';

export { GRAPH_EDITOR_PALETTE_TYPES, positionOfNode } from './graph-editor-view.mjs';

/**
 * Accessible DOM controller for Phase 71 topology editing verification.
 * Binds keyboard, pointer/touch and toolbar buttons to pure graph-document reducers.
 * Camera (zoom/pan/rotation) and nodePositions live only in doc.view and never enter
 * the semantic submit payload. Pure on module import; DOM touched only in mountGraphEditor.
 *
 * Rendering lives in `./graph-editor-view.mjs` and builds the tree with DOM/SVG
 * builders (no interpolated HTML string, PROF-06).
 */

const ARROW_DELTAS = Object.freeze({
    ArrowUp: { dx: 0, dy: -24 },
    ArrowDown: { dx: 0, dy: 24 },
    ArrowLeft: { dx: -24, dy: 0 },
    ArrowRight: { dx: 24, dy: 0 },
});

function snapshotFocus(rootEl) {
    const active = rootEl.ownerDocument.activeElement;
    if (!active || !rootEl.contains(active)) return null;
    if (active.dataset?.nodeId !== undefined) return { kind: 'node', id: active.dataset.nodeId };
    if (active.dataset?.action !== undefined) return { kind: 'action', action: active.dataset.action };
    if (active.dataset?.addType !== undefined) return { kind: 'add', type: active.dataset.addType };
    if (active.dataset?.issueIndex !== undefined) return { kind: 'issue', index: String(active.dataset.issueIndex) };
    if (active.dataset?.role === 'canvas') return { kind: 'canvas' };
    if (active.dataset?.role === 'import-input') return { kind: 'import-input' };
    return { kind: 'canvas' };
}

function findFocusTarget(rootEl, descriptor) {
    if (!descriptor) return null;
    if (descriptor.kind === 'canvas') return rootEl.querySelector('[data-role="canvas"]');
    if (descriptor.kind === 'import-input') return rootEl.querySelector('[data-role="import-input"]');
    if (descriptor.kind === 'node') {
        for (const el of rootEl.querySelectorAll('[data-node-id]')) {
            if (el.dataset.nodeId === descriptor.id) return el;
        }
        return rootEl.querySelector('[data-role="canvas"]');
    }
    if (descriptor.kind === 'action') {
        for (const el of rootEl.querySelectorAll('[data-action]')) {
            if (el.dataset.action === descriptor.action && !el.disabled) return el;
        }
        return rootEl.querySelector('[data-role="canvas"]');
    }
    if (descriptor.kind === 'add') {
        for (const el of rootEl.querySelectorAll('[data-add-type]')) {
            if (el.dataset.addType === descriptor.type) return el;
        }
        return rootEl.querySelector('[data-role="canvas"]');
    }
    if (descriptor.kind === 'issue') {
        for (const el of rootEl.querySelectorAll('[data-issue-index]')) {
            if (el.dataset.issueIndex === descriptor.index) return el;
        }
        return rootEl.querySelector('[data-role="canvas"]');
    }
    return null;
}

export function mountGraphEditor(rootEl, {
    initialTopology = null,
    allowedComponents,
    locale = 'vi',
    document: docOverride,
} = {}) {
    if (!rootEl || typeof rootEl.querySelector !== 'function') throw new TypeError('mountGraphEditor requires a DOM element');
    const docObj = docOverride || rootEl.ownerDocument;
    const win = docObj.defaultView;
    let doc = initialTopology ? createGraphDocument(initialTopology) : createGraphDocument({ nodes: [], edges: [] });
    let clipboard = null;
    let importText = '';
    let statusText = 'Sẵn sàng.';
    let lastCode = null;
    let errorText = '';
    let highlightedNodeId = null;
    let lastInteractionModality = 'keyboard';
    let lastPointerType = 'mouse';
    let disposed = false;
    let version = 0;
    let listenerCount = 0;
    let addCounter = 0;

    function activeListenerDelta(delta) {
        listenerCount += delta;
    }

    function computePayload() {
        return buildSubmitPayloadJson(doc);
    }

    function render(explicitFocus = undefined, preserveImportText = true) {
        if (disposed) return;
        const focusDesc = explicitFocus !== undefined ? explicitFocus : snapshotFocus(rootEl);
        const rendered = renderGraphEditorView({
            doc,
            issues: formatGraphIssuesForUi(doc, { locale }),
            payloadJson: computePayload(),
            statusText,
            errorText,
            highlightedNodeId,
            lastInteractionModality,
            version,
            hasClipboard: Boolean(clipboard),
        });
        rootEl.replaceChildren(rendered.root);
        rendered.importInput.value = preserveImportText ? importText : '';
        rendered.root.dataset.viewportOrientation =
            (win && win.innerWidth < win.innerHeight) ? 'portrait' : 'landscape';

        if (focusDesc !== null) {
            const target = findFocusTarget(rootEl, focusDesc);
            if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
        }
    }

    function applyDoc(nextDoc, message, { focus = undefined, code = null } = {}) {
        doc = nextDoc;
        version += 1;
        statusText = message;
        lastCode = code;
        errorText = '';
        render(focus);
    }

    function currentIssues() {
        return formatGraphIssuesForUi(doc, { locale });
    }

    function doCopy() {
        const res = copySelectedNodes(doc);
        if (!res.ok) {
            lastCode = res.code;
            statusText = `Không có nút nào được chọn để sao chép (${res.code}).`;
            errorText = '';
            render();
            return res;
        }
        clipboard = res.clipboard;
        lastCode = null;
        statusText = `Đã sao chép ${res.clipboard.nodes.length} nút và ${res.clipboard.edges.length} cạnh nội bộ.`;
        errorText = '';
        render();
        return res;
    }

    function doPaste() {
        if (!clipboard) {
            lastCode = 'CLIPBOARD_EMPTY';
            statusText = 'Bộ nhớ tạm sơ đồ đang trống.';
            errorText = '';
            render();
            return { ok: false, code: 'CLIPBOARD_EMPTY' };
        }
        const res = pasteClipboardNodes(doc, clipboard);
        if (!res.ok) {
            lastCode = res.code;
            statusText = `Dán thất bại (${res.code}); bản nháp giữ nguyên.`;
            errorText = statusText;
            render();
            return res;
        }
        applyDoc(res.doc, `Đã dán ${res.pastedIds.length} nút mới: ${res.pastedIds.join(', ')}.`, {
            focus: res.pastedIds.length ? { kind: 'node', id: res.pastedIds[0] } : { kind: 'canvas' },
        });
        return res;
    }

    function doDelete() {
        const selected = (doc.view.selectedIds || []).map(String);
        const active = rootEl.ownerDocument.activeElement;
        const focusedId = active && rootEl.contains(active) && active.dataset?.nodeId !== undefined
            ? String(active.dataset.nodeId)
            : null;
        const toDelete = selected.length ? selected : (focusedId ? [focusedId] : []);
        if (!toDelete.length) {
            lastCode = 'EMPTY_SELECTION';
            statusText = 'Chọn ít nhất một nút để xóa.';
            errorText = '';
            render();
            return { ok: false, code: 'EMPTY_SELECTION' };
        }
        const nodesBefore = doc.semantic.nodes.map((n) => String(n.id));
        const remaining = nodesBefore.filter((id) => !toDelete.includes(id));
        const firstIndex = nodesBefore.indexOf(toDelete[0]);
        const previousRemaining = nodesBefore
            .slice(0, Math.max(0, firstIndex))
            .reverse()
            .find((id) => remaining.includes(id));
        const fallbackId = remaining.length ? (previousRemaining || remaining[0]) : null;
        let next = deleteNodes(doc, toDelete);
        next = setSelection(next, fallbackId ? [fallbackId] : []);
        applyDoc(next, `Đã xóa ${toDelete.length} nút (${toDelete.join(', ')}).`, {
            focus: fallbackId ? { kind: 'node', id: fallbackId } : { kind: 'canvas' },
        });
        return { ok: true, code: null, deletedIds: toDelete };
    }

    function doUndo() {
        const next = undo(doc);
        if (!next.lastResult?.ok) {
            lastCode = next.lastResult?.code || 'NOTHING_TO_UNDO';
            statusText = 'Không còn thao tác để hoàn tác.';
            render();
            return next.lastResult;
        }
        applyDoc(next, 'Đã hoàn tác thay đổi sơ đồ.', { focus: { kind: 'canvas' } });
        return next.lastResult;
    }

    function doRedo() {
        const next = redo(doc);
        if (!next.lastResult?.ok) {
            lastCode = next.lastResult?.code || 'NOTHING_TO_REDO';
            statusText = 'Không còn thao tác để làm lại.';
            render();
            return next.lastResult;
        }
        applyDoc(next, 'Đã làm lại thay đổi sơ đồ.', { focus: { kind: 'canvas' } });
        return next.lastResult;
    }

    function doConnect() {
        const next = connectSelected(doc);
        if (!next.lastResult?.ok) {
            lastCode = next.lastResult?.code || 'CONNECT_FAILED';
            statusText = `Chưa thể nối (${lastCode}). Chọn 2 nút rồi nối.`;
            errorText = '';
            render();
            return next.lastResult;
        }
        applyDoc(next, 'Đã tạo cạnh nối giữa hai nút đã chọn.', { focus: { kind: 'canvas' } });
        return next.lastResult;
    }

    function doRotate(deltaDeg = 90) {
        const next = rotateTablet(doc, deltaDeg);
        applyDoc(next, `Đã xoay góc nhìn tablet sang ${next.view.camera.rotationDeg} độ (chỉ đổi camera, bản nộp giữ nguyên).`, { focus: { kind: 'action', action: 'rotate-tablet' } });
        return { ok: true, rotationDeg: next.view.camera.rotationDeg };
    }

    function doImport() {
        const textarea = rootEl.querySelector('[data-role="import-input"]');
        if (textarea) importText = textarea.value;
        const beforeJson = canonicalTopologyJson(doc.semantic);
        const res = replaceTopologyPreservingHistory(doc, importText, { allowedComponents });
        if (!res.ok) {
            lastCode = res.code;
            statusText = 'Nhập sơ đồ cũ thất bại; bản nháp hiện tại được giữ nguyên.';
            errorText = `${res.code}: không thể nhập sơ đồ cũ, giữ nguyên bản nháp.`;
            render();
            const afterJson = canonicalTopologyJson(doc.semantic);
            return { ok: false, code: res.code, draftPreserved: beforeJson === afterJson };
        }
        applyDoc(res.doc, `Đã nhập sơ đồ cũ (${res.doc.semantic.nodes.length} nút). Nhấn Hoàn tác để lấy lại bản trước.`, { focus: { kind: 'action', action: 'undo' } });
        return { ok: true, code: null };
    }

    function doNudge(nodeId, direction) {
        const pos = positionOfNode(doc, nodeId);
        const d = ARROW_DELTAS[direction] || { dx: 0, dy: 0 };
        const next = moveNodeOnCanvas(doc, nodeId, pos.x + d.dx, pos.y + d.dy);
        // View-only position update: semantic and undo history unchanged.
        version += 1;
        doc = next;
        lastCode = null;
        statusText = `Đã di chuyển vị trí hiển thị nút ${nodeId} (bản nộp không đổi).`;
        render({ kind: 'node', id: String(nodeId) });
    }

    function activateNode(nodeId, via = 'keyboard') {
        lastInteractionModality = via;
        const id = String(nodeId);
        // Toggle selection for multi-select with explicit connect action:
        const already = (doc.view.selectedIds || []).map(String).includes(id);
        const nextSelected = already
            ? (doc.view.selectedIds || []).filter((s) => String(s) !== id)
            : [...(doc.view.selectedIds || []).map(String), id].slice(-2);
        const selectedDoc = setSelection(doc, nextSelected);
        const next = {
            ...selectedDoc,
            view: {
                ...selectedDoc.view,
                selectedIds: nextSelected,
                connectDraft: nextSelected.length === 2 ? { fromId: nextSelected[0], toId: nextSelected[1] } : null,
            },
        };
        applyDoc(next, `Đã ${already ? 'bỏ chọn' : 'chọn'} nút ${id} (${nextSelected.length} nút đang chọn).`, { focus: { kind: 'node', id } });
        return { ok: true, selectedIds: nextSelected };
    }

    function activateIssue(index, via = 'keyboard') {
        lastInteractionModality = via;
        const issues = currentIssues();
        const issue = issues[index];
        if (!issue) return { activated: false, reason: 'ISSUE_NOT_FOUND' };
        const loc = locateIssueTarget(doc, issue, 'keyboard', { key: 'Enter' });
        highlightedNodeId = loc.focusNodeId || null;
        const text = `Định vị lỗi ${issue.code}: ${loc.message || issue.text}`;
        version += 1;
        statusText = text;
        lastCode = issue.code;
        render(loc.focusNodeId ? { kind: 'node', id: loc.focusNodeId } : { kind: 'canvas' });
        return loc;
    }

    function handleKeydown(evt) {
        if (disposed) return;
        lastInteractionModality = 'keyboard';
        const targetRole = evt.target?.dataset?.role;
        const intent = mapGraphKeyboardEvent({
            key: evt.key,
            ctrlKey: evt.ctrlKey,
            metaKey: evt.metaKey,
            shiftKey: evt.shiftKey,
            altKey: evt.altKey,
            target: evt.target,
            targetRole,
        });
        if (intent.action === 'none' || intent.action === 'native-editing-bypass') return;
        evt.preventDefault();

        switch (intent.action) {
            case 'copy': doCopy(); break;
            case 'paste': doPaste(); break;
            case 'undo': doUndo(); break;
            case 'redo': doRedo(); break;
            case 'delete': doDelete(); break;
            case 'connect': doConnect(); break;
            case 'zoom-in': {
                const next = setZoom(doc, doc.view.camera.zoom + 0.2);
                applyDoc(next, `Zoom = ${next.view.camera.zoom.toFixed(2)}`, { focus: { kind: 'canvas' } });
                break;
            }
            case 'zoom-out': {
                const next = setZoom(doc, doc.view.camera.zoom - 0.2);
                applyDoc(next, `Zoom = ${next.view.camera.zoom.toFixed(2)}`, { focus: { kind: 'canvas' } });
                break;
            }
            case 'rotate-tablet': doRotate(90); break;
            case 'clear-selection':
                highlightedNodeId = null;
                applyDoc(setSelection(doc, []), 'Đã bỏ chọn các nút.', { focus: { kind: 'canvas' } });
                break;
            case 'nudge-node': doNudge(intent.nodeId, intent.direction); break;
            case 'pan-canvas': {
                const d = ARROW_DELTAS[intent.direction] || { dx: 0, dy: 0 };
                applyDoc(panBy(doc, -d.dx, -d.dy), 'Đã di chuyển camera.', { focus: { kind: 'canvas' } });
                break;
            }
            case 'activate-node': activateNode(intent.nodeId, 'keyboard'); break;
            case 'activate-issue': activateIssue(intent.issueIndex, 'keyboard'); break;
            default: break;
        }
    }

    function handlePointerdown(evt) {
        if (disposed) return;
        if (evt.pointerType === 'touch' || evt.pointerType === 'pen') lastPointerType = 'touch';
        else lastPointerType = evt.pointerType || 'mouse';
    }

    function handleClick(evt) {
        if (disposed) return;
        const pointerType = evt.pointerType === 'touch' ? 'touch' : lastPointerType;
        lastPointerType = 'mouse';
        const target = evt.target?.closest ? evt.target : null;
        if (!target) return;
        const nodeBtn = target.closest('[data-node-id]');
        if (nodeBtn && rootEl.contains(nodeBtn)) {
            lastInteractionModality = pointerType === 'touch' ? 'touch' : 'mouse';
            activateNode(nodeBtn.dataset.nodeId, lastInteractionModality);
            return;
        }
        const issueBtn = target.closest('[data-issue-index]');
        if (issueBtn && rootEl.contains(issueBtn)) {
            lastInteractionModality = pointerType === 'touch' ? 'touch' : 'mouse';
            const isTouch = lastInteractionModality === 'touch';
            if (isTouch) {
                const idx = Number(issueBtn.dataset.issueIndex);
                const iss = currentIssues()[idx];
                if (iss) {
                    const loc = locateIssueTarget(doc, iss, 'touch', { targetNodeId: iss.nodeId });
                    highlightedNodeId = loc.focusNodeId || null;
                    statusText = `Chạm định vị lỗi ${iss.code} tại nút ${loc.focusNodeId}.`;
                    version += 1;
                    render(loc.focusNodeId ? { kind: 'node', id: loc.focusNodeId } : { kind: 'canvas' });
                    return;
                }
            }
            activateIssue(Number(issueBtn.dataset.issueIndex), lastInteractionModality);
            return;
        }
        const addBtn = target.closest('[data-add-type]');
        if (addBtn && rootEl.contains(addBtn)) {
            const type = String(addBtn.dataset.addType);
            addCounter += 1;
            let seq = addCounter;
            let candidate = `${type}_${seq}`;
            const existing = new Set(doc.semantic.nodes.map((n) => String(n.id)));
            while (existing.has(candidate)) {
                seq += 1;
                candidate = `${type}_${seq}`;
            }
            addCounter = seq;
            const next = addNode(doc, { id: candidate, type });
            applyDoc(next, `Đã thêm nút ${candidate} loại ${type}.`, { focus: { kind: 'node', id: candidate } });
            return;
        }
        const actionBtn = target.closest('[data-action]');
        if (!actionBtn || !rootEl.contains(actionBtn) || actionBtn.disabled) return;
        const action = actionBtn.dataset.action;
        switch (action) {
            case 'undo': doUndo(); break;
            case 'redo': doRedo(); break;
            case 'copy': doCopy(); break;
            case 'paste': doPaste(); break;
            case 'delete': doDelete(); break;
            case 'connect': doConnect(); break;
            case 'zoom-in': applyDoc(setZoom(doc, doc.view.camera.zoom + 0.2), 'Đã phóng to camera.', { focus: { kind: 'action', action: 'zoom-in' } }); break;
            case 'zoom-out': applyDoc(setZoom(doc, doc.view.camera.zoom - 0.2), 'Đã thu nhỏ camera.', { focus: { kind: 'action', action: 'zoom-out' } }); break;
            case 'pan-left': applyDoc(panBy(doc, -40, 0), 'Đã pan camera.', { focus: { kind: 'action', action: 'pan-left' } }); break;
            case 'rotate-tablet': doRotate(90); break;
            case 'clear-selection': applyDoc(setSelection(doc, []), 'Đã bỏ chọn.', { focus: { kind: 'action', action: 'clear-selection' } }); break;
            case 'submit':
                lastCode = 'PAYLOAD_READY';
                statusText = `Bản nộp gồm ${doc.semantic.nodes.length} nút và ${doc.semantic.edges.length} cạnh.`;
                render({ kind: 'action', action: 'submit' });
                break;
            case 'import': doImport(); break;
            default: break;
        }
    }

    function handleInput(evt) {
        if (disposed) return;
        if (evt.target?.dataset?.role === 'import-input') importText = evt.target.value;
    }

    function handleResize() {
        if (disposed) return;
        const el = rootEl.querySelector('[data-role="graph-editor-root"]');
        if (el && win) {
            el.dataset.viewportOrientation = win.innerWidth < win.innerHeight ? 'portrait' : 'landscape';
            el.dataset.viewportWidth = String(win.innerWidth);
            el.dataset.viewportHeight = String(win.innerHeight);
        }
    }

    function listen(target, type, fn) {
        target.addEventListener(type, fn);
        activeListenerDelta(1);
        ownedListeners.push([target, type, fn]);
    }
    const ownedListeners = [];

    listen(rootEl, 'keydown', handleKeydown);
    listen(rootEl, 'pointerdown', handlePointerdown);
    listen(rootEl, 'click', handleClick);
    listen(rootEl, 'input', handleInput);
    if (win) listen(win, 'resize', handleResize);

    render(null, true);

    return {
        getDoc: () => doc,
        getClipboard: () => clipboard,
        getSubmitPayloadJson: () => computePayload(),
        getCanonicalJson: () => canonicalTopologyJson(doc.semantic),
        getStatusText: () => statusText,
        getLastCode: () => lastCode,
        getVersion: () => version,
        getActiveListenerCount: () => listenerCount,
        isDisposed: () => disposed,
        actions: {
            copy: doCopy,
            paste: doPaste,
            undo: doUndo,
            redo: doRedo,
            delete: doDelete,
            connect: doConnect,
            rotateTablet: (d) => doRotate(d || 90),
            importJson: (text) => { importText = String(text); return doImport(); },
        },
        dispose() {
            if (disposed) return;
            for (const [target, type, fn] of ownedListeners.splice(0)) target.removeEventListener(type, fn);
            listenerCount = 0;
            disposed = true;
            rootEl.replaceChildren();
        },
    };
}

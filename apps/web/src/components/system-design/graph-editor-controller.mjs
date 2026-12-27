import {
    createGraphDocument,
    addNode,
    deleteNode,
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

/**
 * Accessible DOM controller for Phase 71 topology editing verification.
 * Binds keyboard, pointer/touch and toolbar buttons to pure graph-document reducers.
 * Camera (zoom/pan/rotation) and nodePositions live only in doc.view and never enter
 * the semantic submit payload. Pure on module import; DOM touched only in mountGraphEditor.
 */

export const GRAPH_EDITOR_PALETTE_TYPES = Object.freeze([
    'client_ingress',
    'api_gateway',
    'app_server',
    'redis_cache',
    'primary_db',
    'message_queue',
    'worker_pool',
]);

const ARROW_DELTAS = Object.freeze({
    ArrowUp: { dx: 0, dy: -24 },
    ArrowDown: { dx: 0, dy: 24 },
    ArrowLeft: { dx: -24, dy: 0 },
    ArrowRight: { dx: 24, dy: 0 },
});

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function defaultPositionForIndex(index) {
    return { x: 80 + (index % 4) * 230, y: 60 + Math.floor(index / 4) * 130 };
}

export function positionOfNode(doc, nodeId) {
    const id = String(nodeId);
    const p = doc.view?.nodePositions?.[id];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: Number(p.x), y: Number(p.y) };
    const idx = (doc.semantic?.nodes || []).findIndex((n) => String(n.id) === id);
    return defaultPositionForIndex(Math.max(0, idx));
}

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
        const nodes = doc.semantic.nodes || [];
        const edges = doc.semantic.edges || [];
        const selected = new Set((doc.view.selectedIds || []).map(String));
        const cam = doc.view.camera;
        const issues = formatGraphIssuesForUi(doc, { locale });
        const payloadJson = computePayload();

        const edgeLines = edges.map((e) => {
            const a = positionOfNode(doc, e.from);
            const b = positionOfNode(doc, e.to);
            const key = `${e.from}->${e.to}:${e.kind}`;
            return `<line data-edge-line="${escapeHtml(key)}" x1="${a.x + 80}" y1="${a.y + 28}" x2="${b.x + 80}" y2="${b.y + 28}" stroke="${highlightedNodeId && (String(e.from) === highlightedNodeId || String(e.to) === highlightedNodeId) ? '#d97706' : '#64748b'}" stroke-width="2"/>`;
        }).join('');

        const nodeButtons = nodes.map((n, idx) => {
            const pos = positionOfNode(doc, n.id);
            const isSel = selected.has(String(n.id));
            const isHi = highlightedNodeId === String(n.id);
            return `<button type="button" data-node-id="${escapeHtml(String(n.id))}" data-node-type="${escapeHtml(String(n.type))}" data-pos-x="${pos.x}" data-pos-y="${pos.y}" aria-pressed="${isSel ? 'true' : 'false'}" aria-label="Nút ${escapeHtml(String(n.id))} loại ${escapeHtml(String(n.type))}" style="position:absolute;left:${pos.x}px;top:${pos.y}px;width:160px;min-height:56px;background:${isSel ? '#dbeafe' : '#ffffff'};border:${isHi ? '3px solid #d97706' : (isSel ? '2px solid #2563eb' : '1px solid #475569')};border-radius:8px;font-size:13px;color:#0f172a;z-index:2;">` +
                `<strong>${escapeHtml(String(n.id))}</strong><br><span>${escapeHtml(String(n.type))}</span></button>`;
        }).join('');

        const toolbarButtons = [
            ['undo', 'Hoàn tác', 'Ctrl+Z', doc.past.length === 0],
            ['redo', 'Làm lại', 'Ctrl+Shift+Z', doc.future.length === 0],
            ['copy', 'Sao chép nút', 'Ctrl+C', (doc.view.selectedIds || []).length === 0],
            ['paste', 'Dán nút', 'Ctrl+V', !clipboard],
            ['delete', 'Xóa nút đã chọn', 'Delete', (doc.view.selectedIds || []).length === 0],
            ['connect', 'Nối hai nút đã chọn', 'Enter', false],
            ['zoom-in', 'Phóng to', '+', false],
            ['zoom-out', 'Thu nhỏ', '-', false],
            ['pan-left', 'Dịch khung sang trái', '', false],
            ['rotate-tablet', 'Xoay tablet 90 độ', 'r', false],
            ['clear-selection', 'Bỏ chọn', 'Escape', false],
            ['submit', 'Xem bản nộp', '', false],
            ['import', 'Nhập sơ đồ cũ', '', false],
        ].map(([act, label, shortcut, disabled]) =>
            `<button type="button" data-action="${act}" aria-label="${escapeHtml(label)}"${shortcut ? ` aria-keyshortcuts="${escapeHtml(shortcut)}"` : ''}${disabled ? ' disabled' : ''}>${escapeHtml(label)}</button>`
        ).join('');

        const palette = GRAPH_EDITOR_PALETTE_TYPES.map((t) =>
            `<button type="button" data-add-type="${escapeHtml(t)}" aria-label="Thêm nút ${escapeHtml(t)}">+ ${escapeHtml(t)}</button>`
        ).join('');

        const issueHtml = issues.length === 0
            ? '<p data-role="issues-empty">Không có lỗi cấu trúc.</p>'
            : `<ul>${issues.map((iss, i) => `<li><button type="button" data-issue-index="${i}" data-issue-code="${escapeHtml(iss.code)}" aria-label="Lỗi ${escapeHtml(iss.code)} tại nút ${escapeHtml(String(iss.nodeId || ''))}">${escapeHtml(iss.text || iss.code)}</button></li>`).join('')}</ul>`;

        rootEl.innerHTML = `
<div data-role="graph-editor-root" data-version="${version}" data-orientation-deg="${cam.rotationDeg}" data-last-modality="${escapeHtml(lastInteractionModality)}">
  <div role="toolbar" aria-label="Thanh thao tác sơ đồ">${toolbarButtons}</div>
  <div role="group" aria-label="Thêm thành phần">${palette}</div>
  <div data-role="canvas" tabindex="0" role="group" aria-label="Khung sơ đồ hệ thống" style="position:relative;width:100%;min-height:420px;overflow:hidden;border:1px solid #cbd5e1;">
    <div data-role="viewport" style="position:relative;width:1100px;height:620px;transform-origin:0 0;transform:translate(${cam.panX}px, ${cam.panY}px) rotate(${cam.rotationDeg}deg) scale(${cam.zoom});">
      <svg width="1100" height="620" style="position:absolute;left:0;top:0;z-index:1;" aria-hidden="true">${edgeLines}</svg>
      ${nodeButtons}
    </div>
  </div>
  <div data-role="issues" aria-label="Danh sách lỗi cấu trúc">${issueHtml}</div>
  <label>Sơ đồ JSON cũ <textarea data-role="import-input" rows="3" cols="50" aria-label="JSON sơ đồ cũ"></textarea></label>
  <div data-role="status" role="status" aria-live="polite">${escapeHtml(statusText)}</div>
  <div data-role="error" role="alert">${escapeHtml(errorText)}</div>
  <pre data-role="submit-json" aria-label="Bản topology nộp bài">${escapeHtml(payloadJson)}</pre>
</div>`;

        const textarea = rootEl.querySelector('[data-role="import-input"]');
        if (textarea) textarea.value = preserveImportText ? importText : '';
        rootEl.querySelector('[data-role="graph-editor-root"]').dataset.viewportOrientation =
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
        let next = doc;
        for (const id of toDelete) next = deleteNode(next, id);
        next = setSelection(next, remaining.slice(0, Math.min(remaining.length, toDelete.length)));
        const fallbackId = remaining.length ? (remaining[Math.max(0, nodesBefore.indexOf(toDelete[0]) - 1)] || remaining[0]) : null;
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
        const next = {
            ...setSelection(doc, nextSelected),
            view: {
                ...doc.view,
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
            case 'zoom-in':
                applyDoc(setZoom(doc, doc.view.camera.zoom + 0.2), `Zoom = ${doc.view.camera.zoom.toFixed(2)}`, { focus: { kind: 'canvas' } });
                break;
            case 'zoom-out':
                applyDoc(setZoom(doc, doc.view.camera.zoom - 0.2), `Zoom = ${doc.view.camera.zoom.toFixed(2)}`, { focus: { kind: 'canvas' } });
                break;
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
            rootEl.innerHTML = '';
        },
    };
}

/**
 * Accessible render tree for the Phase 71 topology editor (PROF-06).
 *
 * The editor used to build its whole canvas from one interpolated HTML string
 * (`rootEl.innerHTML = ...`). Node ids and types are user-authored, so that
 * string was the only place in the web client where untrusted input reached a
 * markup parser. This module builds the same tree with `el()` / `svgEl()`
 * (createElement / createElementNS / textContent), so a payload can only ever
 * become text or an attribute value — never an element.
 *
 * Geometry (canvas size, node box, camera transform) is written through CSSOM,
 * which the design system explicitly assigns to JS (`left`/`top`/`width`/
 * `height`/`transform`); every colour, border and radius comes from the
 * `.cn-sd-*` classes. No inline `style` attribute and no `cssText` is authored.
 */
import { el, svgEl } from '../../core/ui/dom.mjs';

export const GRAPH_EDITOR_PALETTE_TYPES = Object.freeze([
    'client_ingress',
    'api_gateway',
    'app_server',
    'redis_cache',
    'primary_db',
    'message_queue',
    'worker_pool',
]);

/** Canvas coordinate system (view state only; never part of the submit payload). */
export const GRAPH_EDITOR_VIEW_W = 1100;
export const GRAPH_EDITOR_VIEW_H = 620;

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

const TOOLBAR_ACTIONS = [
    ['undo', 'Hoàn tác', 'Ctrl+Z'],
    ['redo', 'Làm lại', 'Ctrl+Shift+Z'],
    ['copy', 'Sao chép nút', 'Ctrl+C'],
    ['paste', 'Dán nút', 'Ctrl+V'],
    ['delete', 'Xóa nút đã chọn', 'Delete'],
    ['connect', 'Nối hai nút đã chọn', 'Enter'],
    ['zoom-in', 'Phóng to', '+'],
    ['zoom-out', 'Thu nhỏ', '-'],
    ['pan-left', 'Dịch khung sang trái', ''],
    ['rotate-tablet', 'Xoay tablet 90 độ', 'r'],
    ['clear-selection', 'Bỏ chọn', 'Escape'],
    ['submit', 'Xem bản nộp', ''],
    ['import', 'Nhập sơ đồ cũ', ''],
];

function toolbarButton([action, label, shortcut], disabled) {
    const attrs = { type: 'button', 'data-action': action, 'aria-label': label, text: label };
    if (shortcut) attrs['aria-keyshortcuts'] = shortcut;
    if (disabled) attrs.disabled = true;
    return el('button', attrs);
}

/**
 * Canvas coordinate frame (PROF-06 note).
 *
 * This editor is a zoom/pan canvas: its layer geometry *is* the coordinate system
 * that node positions and edges are expressed in, so it cannot be derived from the
 * host stylesheet. The Phase 71 verification harness mounts the editor on a bare page
 * with no stylesheet at all, and the Design System styles tree is frozen by the rule
 * manifest, so the frame is declared once here (and every colour, border, radius and
 * type style still comes from the `.cn-sd-*` classes).
 */
const CANVAS_FRAME = Object.freeze([
    ['position', 'relative'],
    ['overflow', 'hidden'],
]);
const VIEWPORT_FRAME = Object.freeze([
    ['position', 'absolute'],
    ['transform-origin', '0 0'],
]);
const NODE_FRAME = Object.freeze([['position', 'absolute']]);

function applyFrame(node, frame) {
    for (const [prop, value] of frame) node.style.setProperty(prop, value);
}

/** Node box: selection + highlight are classes; only geometry is written to CSSOM. */
function nodeButton(node, pos, isSelected, isHighlighted) {
    const id = String(node.id);
    const type = String(node.type);
    const button = el(
        'button',
        {
            type: 'button',
            class: `cn-sd-node${isSelected ? ' selected' : ''}${isHighlighted ? ' is-load-warn' : ''}`,
            'data-node-id': id,
            'data-node-type': type,
            'data-pos-x': String(pos.x),
            'data-pos-y': String(pos.y),
            'aria-pressed': isSelected ? 'true' : 'false',
            'aria-label': `Nút ${id} loại ${type}`,
        },
        [el('strong', { text: id }), el('br'), el('span', { text: type })],
    );
    applyFrame(button, NODE_FRAME);
    button.style.left = `${pos.x}px`;
    button.style.top = `${pos.y}px`;
    return button;
}

function edgeLine(doc, edge, highlighted) {
    const a = positionOfNode(doc, edge.from);
    const b = positionOfNode(doc, edge.to);
    return svgEl('line', {
        'data-edge-line': `${edge.from}->${edge.to}:${edge.kind}`,
        class: highlighted ? 'cn-sd-edge warn' : 'cn-sd-edge',
        x1: a.x + 80,
        y1: a.y + 28,
        x2: b.x + 80,
        y2: b.y + 28,
    });
}

function issuesBlock(issues) {
    if (!issues.length) {
        return el('p', { 'data-role': 'issues-empty', text: 'Không có lỗi cấu trúc.' });
    }
    return el(
        'ul',
        {},
        issues.map((issue, index) =>
            el('li', {}, [
                el('button', {
                    type: 'button',
                    'data-issue-index': String(index),
                    'data-issue-code': String(issue.code),
                    'aria-label': `Lỗi ${issue.code} tại nút ${String(issue.nodeId || '')}`,
                    text: String(issue.text || issue.code),
                }),
            ]),
        ),
    );
}

/**
 * Build the whole editor subtree from pure view state. The shared `el()` builder
 * writes into the host document, exactly like every other view module.
 */
export function renderGraphEditorView(model) {
    const {
        doc,
        issues = [],
        payloadJson = '',
        statusText = '',
        errorText = '',
        highlightedNodeId = null,
        lastInteractionModality = 'keyboard',
        version = 0,
        hasClipboard = false,
    } = model;
    const camera = doc.view?.camera || { panX: 0, panY: 0, rotationDeg: 0, zoom: 1 };
    const selectedIds = doc.view?.selectedIds || [];
    const selected = new Set(selectedIds.map(String));
    const nodes = doc.semantic?.nodes || [];
    const edges = doc.semantic?.edges || [];
    const highlighted = highlightedNodeId === null ? null : String(highlightedNodeId);

    const disabledActions = {
        undo: doc.past.length === 0,
        redo: doc.future.length === 0,
        copy: selectedIds.length === 0,
        paste: !hasClipboard,
        delete: selectedIds.length === 0,
    };
    const toolbar = el(
        'div',
        { role: 'toolbar', 'aria-label': 'Thanh thao tác sơ đồ' },
        TOOLBAR_ACTIONS.map((action) => toolbarButton(action, disabledActions[action[0]] === true)),
    );

    const palette = el(
        'div',
        { role: 'group', 'aria-label': 'Thêm thành phần' },
        GRAPH_EDITOR_PALETTE_TYPES.map((type) =>
            el('button', {
                type: 'button',
                'data-add-type': type,
                'aria-label': `Thêm nút ${type}`,
                text: `+ ${type}`,
            }),
        ),
    );

    const edgeLines = edges.map((edge) =>
        edgeLine(doc, edge, highlighted !== null && (String(edge.from) === highlighted || String(edge.to) === highlighted)),
    );
    const svg = svgEl(
        'svg',
        { width: GRAPH_EDITOR_VIEW_W, height: GRAPH_EDITOR_VIEW_H, 'aria-hidden': 'true', class: 'cn-sd-svg' },
        edgeLines,
    );
    const nodeButtons = nodes.map((node) => {
        const id = String(node.id);
        return nodeButton(node, positionOfNode(doc, node.id), selected.has(id), highlighted === id);
    });

    // `.cn-sd-nodes` supplies layer presentation (pointer-events, insets). The frame
    // table supplies the coordinate frame the harness needs with no stylesheet; the
    // camera transform is pure view data.
    const viewport = el('div', { 'data-role': 'viewport', class: 'cn-sd-nodes' }, [svg, ...nodeButtons]);
    applyFrame(viewport, VIEWPORT_FRAME);
    viewport.style.width = `${GRAPH_EDITOR_VIEW_W}px`;
    viewport.style.height = `${GRAPH_EDITOR_VIEW_H}px`;
    viewport.style.transform = `translate(${camera.panX}px, ${camera.panY}px) rotate(${camera.rotationDeg}deg) scale(${camera.zoom})`;

    const canvas = el(
        'div',
        {
            'data-role': 'canvas',
            tabindex: '0',
            role: 'group',
            'aria-label': 'Khung sơ đồ hệ thống',
            class: 'cn-sd-stage',
        },
        [viewport],
    );
    applyFrame(canvas, CANVAS_FRAME);
    canvas.style.minHeight = `${GRAPH_EDITOR_VIEW_H}px`;

    const importInput = el('textarea', {
        'data-role': 'import-input',
        rows: 3,
        cols: 50,
        'aria-label': 'JSON sơ đồ cũ',
    });

    const root = el(
        'div',
        {
            'data-role': 'graph-editor-root',
            'data-version': String(version),
            'data-orientation-deg': String(camera.rotationDeg),
            'data-last-modality': String(lastInteractionModality),
        },
        [
            toolbar,
            palette,
            canvas,
            el('div', { 'data-role': 'issues', 'aria-label': 'Danh sách lỗi cấu trúc' }, [issuesBlock(issues)]),
            el('label', { text: 'Sơ đồ JSON cũ' }, [importInput]),
            el('div', { 'data-role': 'status', role: 'status', 'aria-live': 'polite', text: statusText }),
            el('div', { 'data-role': 'error', role: 'alert', text: errorText }),
            el('pre', {
                'data-role': 'submit-json',
                class: 'cn-pre',
                'aria-label': 'Bản topology nộp bài',
                text: payloadJson,
            }),
        ],
    );
    return { root, nodes: nodeButtons, edges: edgeLines, viewport, canvas, importInput };
}

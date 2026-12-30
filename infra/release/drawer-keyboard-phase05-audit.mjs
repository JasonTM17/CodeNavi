#!/usr/bin/env node
/**
 * Phase 5 TC-05 drawer keyboard/resize/draft/focus-return audit.
 *
 * Real Chromium via `playwright-core` over a virtual origin (`context.route`
 * wildcard, zero host listening sockets). The harness page imports the pure
 * model `tests/spec-models/domain/drawer-keyboard-model.mjs` and the clean committed
 * module `apps/web/src/core/ui/overlay.mjs` (createFocusTrap,
 * setBackgroundInert, lockBackgroundScroll, focusableWithin).
 *
 * Scope: local drawer harness + pure model + clean HEAD overlay helpers. This
 * is NOT production workspace-view/problem-drawer wiring, NOT a screen reader
 * run, NOT a physical device run and NOT a GitHub Actions CI run.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/drawer-keyboard-phase05-evidence-v1.json';
export const MODEL_REL = 'tests/spec-models/domain/drawer-keyboard-model.mjs';
export const OVERLAY_REL = 'apps/web/src/core/ui/overlay.mjs';
export const VIRTUAL_ORIGIN = 'http://tc05-drawer.test';

export const DRAFT_TEXT = [
    'Lời giải: quy hoạch động O(n²) — nháp 🚀',
    'Dòng 2: kiểm tra dấu tiếng Việt ă â đ ê ô ơ ư',
    'Dòng 3: ắ ằ ẳ ẵ ặ ấ ầ ẩ ẫ ậ',
    'Dòng 4: emoji ✨🧪📝 và ngoặc «»',
    'Dòng 5: giữ nháp khi đổi chiều rộng',
    'Dòng 6: đóng rồi mở lại vẫn còn nguyên',
    'Dòng 7: lưu bất đồng bộ muộn không mở lại',
    'Dòng 8: không có lớp phủ tồn dư',
    'Dòng 9: focus quay về nút mở đúng một lần',
    'Dòng 10: kết thúc nháp',
].join('\n');

export const EXPECTED_FORWARD_TAB_IDS = [
    'drawer-resizer',
    'drawer-draft',
    'drawer-save',
    'drawer-close',
    'drawer-resizer',
    'drawer-draft',
];

export const EXPECTED_BACKWARD_TAB_IDS = [
    'drawer-resizer',
    'drawer-close',
    'drawer-save',
    'drawer-draft',
];

const require = createRequire(import.meta.url);

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeysDeep(value[k]);
        return out;
    }
    return value;
}

export function serializeCanonical(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

export function computePayloadSha256(evidence) {
    const { payloadSha256, ...rest } = evidence;
    void payloadSha256;
    return createHash('sha256').update(serializeCanonical(rest), 'utf8').digest('hex');
}

export function finalizeEvidence(core) {
    const withHash = { ...core, payloadSha256: computePayloadSha256(core) };
    return { object: withHash, text: serializeCanonical(withHash) };
}

async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright-core', 'playwright']) {
        try { candidates.push(pathToFileURL(require.resolve(pkg)).href); } catch {}
        candidates.push(pkg);
    }
    for (const c of candidates) {
        try {
            const mod = await import(c);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('playwright-core not found');
}

function candidateBrowserPaths() {
    if (process.platform !== 'win32') {
        return {
            chrome: [process.env.CODENAVI_CHROMIUM, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean),
            edge: [process.env.CODENAVI_EDGE].filter(Boolean),
        };
    }
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return {
        chrome: [
            process.env.CODENAVI_CHROMIUM,
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ].filter(Boolean),
        edge: [
            process.env.CODENAVI_EDGE,
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ].filter(Boolean),
    };
}

function findExisting(list) {
    return list.find((p) => p && existsSync(p)) || null;
}

const CSS_TEXT = [
    '*{box-sizing:border-box}',
    'html,body{margin:0;height:100%;font-family:Arial,sans-serif;line-height:1.45;color:#17212b;background:#fff}',
    'header,main{padding:12px}h1{font-size:20px;margin:0 0 8px}',
    'button{font:inherit;padding:6px 10px;margin:4px}',
    '#codenavi{min-height:100vh}',
    'body.cn-modal-open{overflow:hidden}',
    '.cn-drawer-overlay{position:fixed;inset:0;z-index:60;display:flex;justify-content:flex-end;background:rgba(15,23,42,0.35)}',
    '.cn-drawer-panel{position:relative;display:flex;flex-direction:column;gap:8px;height:100%;padding:12px 12px 12px 18px;background:#fff;box-shadow:-4px 0 12px rgba(0,0,0,0.25);overflow:hidden}',
    '.cn-drawer-resizer{position:absolute;left:0;top:0;bottom:0;width:10px;background:#cbd5e1;cursor:col-resize;touch-action:none}',
    '.cn-drawer-resizer[data-resizing="true"]{background:#1967d2}',
    '.cn-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '.cn-drawer-head h2{margin:0;font-size:18px}',
    '#drawer-draft{width:100%;height:96px;resize:none;font:14px/1.4 monospace;padding:6px}',
    '#drawer-status{min-height:20px;margin:0;font-size:13px;color:#475569}',
].join('\n');

const HARNESS_HTML = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>TC-05 Drawer Harness</title>
<link rel="stylesheet" href="/harness.css"></head><body>
<div id="codenavi">
<header id="site-header"><h1>CodeNavi — TC-05 Drawer</h1></header>
<main id="main-content">
<p>Nội dung nền phía sau bảng nháp.</p>
<button id="background-action" type="button">Hành động nền</button>
<button id="drawer-opener" type="button" aria-expanded="false" aria-controls="drawer-panel">Mở bảng nháp</button>
<span id="background-status" role="status" aria-live="polite"></span>
</main>
<div id="cn-overlay-root"></div>
</div>
<script type="module" src="/harness-client.mjs"></script>
</body></html>
`;

const HARNESS_CLIENT_JS = `
import * as model from '/src/domain/drawer-keyboard-model.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll, focusableWithin } from '/src/core/ui/overlay.mjs';

const variant = new URLSearchParams(location.search).get('variant') || 'none';
const opener = document.getElementById('drawer-opener');
const backgroundBtn = document.getElementById('background-action');
const backgroundStatus = document.getElementById('background-status');
const overlayRoot = document.getElementById('cn-overlay-root');
const header = document.getElementById('site-header');
const main = document.getElementById('main-content');

let state = model.createDrawerState();
let host = null;
let panel = null;
let draftEl = null;
let resizerEl = null;
let closeBtn = null;
let saveBtn = null;
let statusEl = null;
let trap = null;
let inertHandle = null;
let scrollHandle = null;
let debounceTimer = null;
let pendingSave = null;
let lastOpenDetail = null;
let lastCloseClickDetail = null;
let persistedScrollTop = 0;
let dragStartX = null;
let dragActive = false;

const metrics = {
  mouseClicks: 0,
  keyboardClicks: 0,
  backgroundClicks: 0,
  openDetails: [],
  closeDetails: [],
  openerFocusEvents: 0,
  openerFocusinEvents: 0,
};

window.addEventListener('click', function (ev) {
  if (ev.detail > 0) metrics.mouseClicks += 1;
  else metrics.keyboardClicks += 1;
}, true);
opener.addEventListener('focus', function () { metrics.openerFocusEvents += 1; });
opener.addEventListener('focusin', function () { metrics.openerFocusinEvents += 1; });
backgroundBtn.addEventListener('click', function () {
  metrics.backgroundClicks += 1;
  backgroundStatus.textContent = 'Đã bấm nút nền';
});
opener.addEventListener('click', function (ev) {
  lastOpenDetail = ev.detail;
  metrics.openDetails.push(ev.detail);
  openDrawer();
});

function syncDom() {
  if (!panel) return;
  panel.style.width = state.width + 'px';
  if (resizerEl) {
    resizerEl.setAttribute('aria-valuenow', String(state.width));
    resizerEl.setAttribute('data-resizing', state.isResizing ? 'true' : 'false');
  }
}

function mount() {
  host = document.createElement('div');
  host.id = 'drawer-layer';
  host.className = 'cn-drawer-overlay overlay';
  host.setAttribute('data-role', 'backdrop');
  panel = document.createElement('aside');
  panel.id = 'drawer-panel';
  panel.className = 'cn-drawer-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'drawer-title');
  panel.tabIndex = -1;
  const head = document.createElement('div');
  head.className = 'cn-drawer-head';
  const h2 = document.createElement('h2');
  h2.id = 'drawer-title';
  h2.textContent = 'Bảng nháp bài làm';
  closeBtn = document.createElement('button');
  closeBtn.id = 'drawer-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Đóng bảng nháp');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', function (ev) {
    lastCloseClickDetail = ev.detail;
    metrics.closeDetails.push({ reason: 'close-button', clickDetail: ev.detail });
    closeDrawer('close-button');
  });
  head.append(h2, closeBtn);
  resizerEl = document.createElement('div');
  resizerEl.id = 'drawer-resizer';
  resizerEl.className = 'cn-drawer-resizer';
  resizerEl.setAttribute('role', 'separator');
  resizerEl.setAttribute('aria-orientation', 'vertical');
  resizerEl.setAttribute('aria-label', 'Đổi chiều rộng bảng nháp');
  resizerEl.setAttribute('aria-valuemin', String(state.minWidth));
  resizerEl.setAttribute('aria-valuemax', String(state.maxWidth));
  resizerEl.tabIndex = 0;
  resizerEl.addEventListener('keydown', onResizerKeydown);
  resizerEl.addEventListener('pointerdown', onResizerPointerDown);
  const label = document.createElement('label');
  label.setAttribute('for', 'drawer-draft');
  label.textContent = 'Nháp bài làm';
  draftEl = document.createElement('textarea');
  draftEl.id = 'drawer-draft';
  draftEl.setAttribute('spellcheck', 'false');
  draftEl.addEventListener('input', onDraftInput);
  saveBtn = document.createElement('button');
  saveBtn.id = 'drawer-save';
  saveBtn.type = 'button';
  saveBtn.textContent = 'Lưu nháp';
  saveBtn.addEventListener('click', function () { startPendingSave(); });
  statusEl = document.createElement('p');
  statusEl.id = 'drawer-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  panel.append(head, resizerEl, label, draftEl, saveBtn, statusEl);
  host.append(panel);
  overlayRoot.append(host);
  syncDom();
}

function openDrawer() {
  if (state.phase === 'open') return;
  state = model.openDrawer(state);
  mount();
  trap = createFocusTrap(panel, { scope: 'document' });
  trap.activate();
  inertHandle = setBackgroundInert(panel);
  scrollHandle = lockBackgroundScroll(document.body);
  document.addEventListener('keydown', onDocumentKeydown, true);
  opener.setAttribute('aria-expanded', 'true');
  draftEl.value = state.draft;
  draftEl.scrollTop = persistedScrollTop;
  syncDom();
  const focusables = focusableWithin(panel);
  (focusables[0] || panel).focus({ preventScroll: true });
}

function closeDrawer(reason) {
  if (state.phase !== 'open') return false;
  const reasonStr = typeof reason === 'string' ? reason : 'unknown';
  if (draftEl) persistedScrollTop = draftEl.scrollTop;
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  state = model.closeDrawer(state, { reason: reasonStr });
  if (trap) { trap.deactivate(); trap = null; }
  if (inertHandle) { inertHandle.restore(); inertHandle = null; }
  if (scrollHandle) { scrollHandle.restore(); scrollHandle = null; }
  document.removeEventListener('keydown', onDocumentKeydown, true);
  removeDragListeners();
  if (host && host.parentNode) host.parentNode.removeChild(host);
  host = null;
  panel = null;
  draftEl = null;
  resizerEl = null;
  closeBtn = null;
  saveBtn = null;
  statusEl = null;
  opener.setAttribute('aria-expanded', 'false');
  const restore = model.consumeFocusRestore(state);
  state = restore.state;
  let restoredFocus = false;
  if (variant === 'no-restore') {
    restoredFocus = false;
  } else if (restore.focusOpener) {
    opener.focus({ preventScroll: true });
    restoredFocus = true;
    if (variant === 'double-restore') {
      setTimeout(function () {
        backgroundBtn.focus();
        opener.focus({ preventScroll: true });
      }, 25);
    }
  }
  return restoredFocus;
}

function onDocumentKeydown(ev) {
  if (ev.key !== 'Escape') return;
  const activeRole = document.activeElement === resizerEl ? 'resizer' : 'other';
  const resolved = model.resolveDrawerKeyAction('Escape', {
    phase: state.phase,
    isResizing: state.isResizing,
    activeRole: activeRole,
  });
  if (!resolved.preventDefault) return;
  ev.preventDefault();
  ev.stopPropagation();
  if (resolved.action === 'cancelResize') {
    state = model.cancelResize(state);
    syncDom();
  } else if (resolved.action === 'closeDrawer') {
    lastCloseClickDetail = null;
    metrics.closeDetails.push({ reason: 'escape', clickDetail: null });
    closeDrawer('escape');
  }
}

function onResizerKeydown(ev) {
  const resolved = model.resolveDrawerKeyAction(ev.key, {
    phase: state.phase,
    isResizing: state.isResizing,
    activeRole: 'resizer',
  });
  if (!resolved.preventDefault) return;
  ev.preventDefault();
  if (resolved.action === 'resizeBy') state = model.applyResizeDelta(state, resolved.delta);
  else if (resolved.action === 'resizeMin') state = model.resizeDrawer(state, state.minWidth);
  else if (resolved.action === 'resizeMax') state = model.resizeDrawer(state, state.maxWidth);
  else if (resolved.action === 'cancelResize') state = model.cancelResize(state);
  else if (resolved.action === 'closeDrawer') closeDrawer('escape');
  syncDom();
}

function onResizerPointerDown(ev) {
  if (state.phase !== 'open' || state.isResizing) return;
  ev.preventDefault();
  state = model.beginResize(state);
  dragStartX = ev.clientX;
  dragActive = true;
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragCancel);
  syncDom();
}

function onDragMove(ev) {
  if (!dragActive || !state.isResizing || dragStartX === null) return;
  const nextWidth = state.resizeStartWidth + (dragStartX - ev.clientX);
  state = model.resizeDrawer(state, nextWidth);
  syncDom();
}

function removeDragListeners() {
  dragActive = false;
  dragStartX = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragCancel);
}

function onDragEnd() {
  if (state.isResizing) state = model.commitResize(state);
  removeDragListeners();
  syncDom();
}

function onDragCancel() {
  if (state.isResizing) state = model.cancelResize(state);
  removeDragListeners();
  syncDom();
}

function onDraftInput() {
  state = model.setDraft(state, draftEl.value);
  if (statusEl) statusEl.textContent = 'Đang chờ lưu nháp…';
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  debounceTimer = setTimeout(function () {
    debounceTimer = null;
    startPendingSave();
  }, 40);
}

function startPendingSave() {
  if (!draftEl || state.phase !== 'open') return 0;
  state = model.scheduleDraftSave(state);
  const token = state.pendingSaveToken;
  pendingSave = { token: token, text: draftEl.value, resolved: false };
  if (statusEl) statusEl.textContent = 'Đang lưu nháp…';
  return token;
}

function resolveDelayedSave() {
  if (!pendingSave || pendingSave.resolved) {
    return { applied: false, reason: 'no-pending-save', phaseAfter: state.phase };
  }
  pendingSave.resolved = true;
  const res = model.resolveDraftSave(state, { token: pendingSave.token, savedText: pendingSave.text });
  state = res.state;
  if (statusEl) statusEl.textContent = '';
  return {
    applied: res.applied,
    reason: res.reason,
    effects: res.effects,
    phaseAfter: state.phase,
    overlayMounted: state.overlayMounted,
    openCount: state.openCount,
    closeCount: state.closeCount,
    draft: state.draft,
    drawerPanelCount: document.querySelectorAll('#drawer-panel').length,
    overlayElementCount: document.querySelectorAll('.overlay').length,
  };
}

function openSnapshot() {
  const dialog = document.getElementById('drawer-panel');
  const overlay = document.getElementById('drawer-layer');
  const active = document.activeElement;
  const overlayStyle = overlay ? getComputedStyle(overlay) : null;
  const bodyStyle = getComputedStyle(document.body);
  return {
    phase: state.phase,
    width: state.width,
    panelRectWidth: dialog ? Math.round(dialog.getBoundingClientRect().width) : null,
    dialogRole: dialog ? dialog.getAttribute('role') : null,
    ariaModal: dialog ? dialog.getAttribute('aria-modal') : null,
    ariaLabelledby: dialog ? dialog.getAttribute('aria-labelledby') : null,
    focusInsideDialog: Boolean(dialog && active && dialog.contains(active)),
    activeElementId: active && active.id ? active.id : null,
    overlayPresent: Boolean(overlay),
    overlayDisplay: overlayStyle ? overlayStyle.display : null,
    overlayVisibility: overlayStyle ? overlayStyle.visibility : null,
    overlayCount: document.querySelectorAll('.overlay').length,
    backdropCount: document.querySelectorAll('[data-role="backdrop"]').length,
    dialogElements: document.querySelectorAll('[role="dialog"][aria-modal="true"]').length,
    headerInert: header.inert === true,
    mainInert: main.inert === true,
    bodyHasModalClass: document.body.classList.contains('cn-modal-open'),
    bodyOverflow: bodyStyle.overflow,
    ariaExpanded: opener.getAttribute('aria-expanded'),
    ariaValueNow: resizerEl ? resizerEl.getAttribute('aria-valuenow') : null,
    ariaValueMin: resizerEl ? resizerEl.getAttribute('aria-valuemin') : null,
    ariaValueMax: resizerEl ? resizerEl.getAttribute('aria-valuemax') : null,
    openDetail: lastOpenDetail,
  };
}

function closeSnapshot() {
  const active = document.activeElement;
  const bodyStyle = getComputedStyle(document.body);
  let visibleOverlays = 0;
  const overlays = document.querySelectorAll('.overlay');
  for (const el of overlays) {
    const cs = getComputedStyle(el);
    if (cs.display !== 'none' && cs.visibility !== 'hidden') visibleOverlays += 1;
  }
  const rect = backgroundBtn.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return {
    phase: state.phase,
    overlayMountedState: state.overlayMounted,
    isResizing: state.isResizing,
    overlayElementCount: overlays.length,
    visibleOverlayCount: visibleOverlays,
    backdropCount: document.querySelectorAll('[data-role="backdrop"]').length,
    dialogElementCount: document.querySelectorAll('[role="dialog"][aria-modal="true"]').length,
    drawerLayerCount: document.querySelectorAll('#drawer-layer').length,
    bodyHasModalClass: document.body.classList.contains('cn-modal-open'),
    bodyOverflow: bodyStyle.overflow,
    bodyOverflowHidden: bodyStyle.overflow === 'hidden' || bodyStyle.overflowY === 'hidden',
    headerInert: header.inert === true,
    mainInert: main.inert === true,
    backgroundInert: header.inert === true || main.inert === true,
    activeElementId: active && active.id ? active.id : null,
    activeElementIsOpener: active === opener,
    ariaExpanded: opener.getAttribute('aria-expanded'),
    hitTestId: hit && hit.id ? hit.id : (hit ? hit.tagName : null),
    closeCount: state.closeCount,
    openCount: state.openCount,
    focusReturnCount: state.focusReturnCount,
    lastSaveOutcome: state.lastSaveOutcome,
    draft: state.draft,
    draftUtf8Bytes: model.utf8ByteLength(state.draft),
  };
}

function draftSnapshot() {
  const value = draftEl ? draftEl.value : null;
  return {
    present: Boolean(draftEl),
    value: value,
    utf8Bytes: value === null ? null : model.utf8ByteLength(value),
    scrollTop: draftEl ? Math.round(draftEl.scrollTop) : null,
    overflowing: draftEl ? draftEl.scrollHeight > draftEl.clientHeight : false,
  };
}

function resizerRect() {
  if (!resizerEl) return null;
  const r = resizerEl.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height };
}

function backgroundRect() {
  const r = backgroundBtn.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height };
}

window.__harness = {
  ready: true,
  variant: variant,
  state: function () { return JSON.parse(JSON.stringify(state)); },
  isOpen: function () { return state.phase === 'open'; },
  metrics: function () { return JSON.parse(JSON.stringify(metrics)); },
  openerFocusEvents: function () { return metrics.openerFocusEvents; },
  openerFocusinEvents: function () { return metrics.openerFocusinEvents; },
  pendingSaveToken: function () { return pendingSave && !pendingSave.resolved ? pendingSave.token : 0; },
  hasPendingSave: function () { return Boolean(pendingSave && !pendingSave.resolved); },
  resolveDelayedSave: resolveDelayedSave,
  openSnapshot: openSnapshot,
  closeSnapshot: closeSnapshot,
  draftSnapshot: draftSnapshot,
  resizerRect: resizerRect,
  backgroundRect: backgroundRect,
  focusResizer: function () { if (resizerEl) resizerEl.focus(); return document.activeElement && document.activeElement.id; },
  focusDraft: function () { if (draftEl) draftEl.focus(); return document.activeElement && document.activeElement.id; },
  activeId: function () { return document.activeElement && document.activeElement.id ? document.activeElement.id : null; },
  validateFocusReturn: function (events) {
    return model.validateFocusReturn({ openerFocusEvents: events, activeElementIsOpener: document.activeElement === opener });
  },
  panelWidth: function () { return panel ? Math.round(panel.getBoundingClientRect().width) : null; },
  addLateControl: function () {
    if (document.getElementById('late-added-control')) return true;
    const btn = document.createElement('button');
    btn.id = 'late-added-control';
    btn.type = 'button';
    btn.textContent = 'Điều khiển thêm sau khi đóng';
    main.append(btn);
    return true;
  },
  timerSnapshot: function () { return window.__timerSnapshot ? window.__timerSnapshot() : null; },
};
`;

function timerInitScript() {
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    const activeTimeouts = new Set();
    const activeIntervals = new Set();

    window.setTimeout = function trackedSetTimeout(fn, ms, ...rest) {
        let id;
        const wrapped = typeof fn === 'function'
            ? function wrappedTimerCallback(...args) {
                activeTimeouts.delete(id);
                return fn.apply(this, args);
            }
            : fn;
        id = origSetTimeout(wrapped, ms, ...rest);
        activeTimeouts.add(id);
        return id;
    };
    window.clearTimeout = function trackedClearTimeout(id) {
        activeTimeouts.delete(id);
        return origClearTimeout(id);
    };
    window.setInterval = function trackedSetInterval(fn, ms, ...rest) {
        const id = origSetInterval(fn, ms, ...rest);
        activeIntervals.add(id);
        return id;
    };
    window.clearInterval = function trackedClearInterval(id) {
        activeIntervals.delete(id);
        return origClearInterval(id);
    };
    window.__timerSnapshot = () => ({
        activeTimeouts: activeTimeouts.size,
        activeIntervals: activeIntervals.size,
    });
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
};

async function attachVirtualRoutes(context, rootDir, net) {
    const readLf = (rel) => readFileSync(join(rootDir, ...rel.split('/')), 'utf8').replace(/\r\n/g, '\n');
    const modelSource = readLf(MODEL_REL);
    const overlaySource = readLf(OVERLAY_REL);
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== VIRTUAL_ORIGIN) {
            net.blockedExternal += 1;
            await route.abort('blockedbyclient');
            return;
        }
        const path = url.pathname;
        if (path === '/harness.html') {
            await route.fulfill({ status: 200, contentType: MIME['.html'], body: HARNESS_HTML });
            return;
        }
        if (path === '/harness.css') {
            await route.fulfill({ status: 200, contentType: MIME['.css'], body: CSS_TEXT });
            return;
        }
        if (path === '/harness-client.mjs') {
            await route.fulfill({ status: 200, contentType: MIME['.mjs'], body: HARNESS_CLIENT_JS });
            return;
        }
        if (path === '/src/domain/drawer-keyboard-model.mjs') {
            await route.fulfill({ status: 200, contentType: MIME['.mjs'], body: modelSource });
            return;
        }
        if (path === '/src/core/ui/overlay.mjs') {
            await route.fulfill({ status: 200, contentType: MIME['.mjs'], body: overlaySource });
            return;
        }
        await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'not found' });
    });
}

function makeCdpListenerCounter(cdp) {
    return async () => {
        const counts = {};
        const targets = {
            window: 'window',
            document: 'document',
            opener: 'document.getElementById("drawer-opener")',
            background: 'document.getElementById("background-action")',
        };
        try {
            for (const [name, expr] of Object.entries(targets)) {
                const evaluated = await cdp.send('Runtime.evaluate', {
                    expression: expr,
                    objectGroup: 'tc05-cdp-listeners',
                });
                const objectId = evaluated?.result?.objectId;
                if (!objectId) throw new Error(`CDP could not resolve objectId for ${name}`);
                const res = await cdp.send('DOMDebugger.getEventListeners', { objectId });
                counts[name] = Array.isArray(res.listeners) ? res.listeners.length : 0;
            }
        } finally {
            await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'tc05-cdp-listeners' });
        }
        return counts;
    };
}

async function recordResize(page, step, method) {
    return page.evaluate(({ stepName, methodName }) => {
        const s = window.__harness.state();
        const open = window.__harness.openSnapshot();
        const draft = window.__harness.draftSnapshot();
        const width = window.__harness.panelWidth();
        return {
            step: stepName,
            method: methodName,
            width,
            stateWidth: s.width,
            minWidth: s.minWidth,
            maxWidth: s.maxWidth,
            withinBounds: width === s.width && s.width >= s.minWidth && s.width <= s.maxWidth,
            ariaValueNow: open.ariaValueNow,
            isResizing: s.isResizing,
            phase: s.phase,
            draftUtf8Bytes: draft.utf8Bytes,
        };
    }, { stepName: step, methodName: method });
}

async function dragResizer(page, deltaX, { release = true } = {}) {
    const rect = await page.evaluate(() => window.__harness.resizerRect());
    await page.mouse.move(rect.x, rect.y);
    await page.mouse.down();
    await page.mouse.move(rect.x + deltaX, rect.y, { steps: 4 });
    if (release) await page.mouse.up();
    return rect;
}

function listenerDeltaOf(counts, baseline) {
    return {
        window: counts.window - baseline.window,
        document: counts.document - baseline.document,
        opener: counts.opener - baseline.opener,
        background: counts.background - baseline.background,
    };
}

async function runMainFlow(browser, rootDir, model) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const net = { blockedExternal: 0 };
    const allPageErrors = [];
    try {
        await context.addInitScript(timerInitScript);
        await attachVirtualRoutes(context, rootDir, net);
        const page = await context.newPage();
        page.on('pageerror', (err) => allPageErrors.push(String(err.message || err)));
        await page.goto(`${VIRTUAL_ORIGIN}/harness.html`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__harness && window.__harness.ready === true, null, { timeout: 30000 });

        const cdp = await context.newCDPSession(page);
        await cdp.send('Runtime.enable');
        await cdp.send('DOM.enable');
        const countCdp = makeCdpListenerCounter(cdp);

        const baselineCdp = await countCdp();
        const baselineTimers = await page.evaluate(() => window.__timerSnapshot());

        /* --- Cycle 1: open by Enter (keyboard only), draft, resize, close by Escape --- */
        await page.focus('#drawer-opener');
        const mouseClicksBeforeOpen1 = await page.evaluate(() => window.__harness.metrics().mouseClicks);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__harness.isOpen() === true, null, { timeout: 30000 });
        const open1 = await page.evaluate(() => window.__harness.openSnapshot());
        const mouseClicksAfterOpen1 = await page.evaluate(() => window.__harness.metrics().mouseClicks);
        const cdpDuringOpen1 = await countCdp();

        const forwardIds = [];
        let allInside = true;
        for (let i = 0; i < 6; i += 1) {
            await page.keyboard.press('Tab');
            const step = await page.evaluate(() => ({
                id: window.__harness.activeId(),
                inside: Boolean(document.getElementById('drawer-panel') && document.getElementById('drawer-panel').contains(document.activeElement)),
            }));
            forwardIds.push(step.id);
            if (!step.inside) allInside = false;
        }
        const backwardIds = [];
        for (let i = 0; i < 4; i += 1) {
            await page.keyboard.press('Shift+Tab');
            const step = await page.evaluate(() => ({
                id: window.__harness.activeId(),
                inside: Boolean(document.getElementById('drawer-panel') && document.getElementById('drawer-panel').contains(document.activeElement)),
            }));
            backwardIds.push(step.id);
            if (!step.inside) allInside = false;
        }

        await page.keyboard.insertText(DRAFT_TEXT);
        await page.waitForFunction(() => window.__harness.pendingSaveToken() === 1, null, { timeout: 30000 });
        const draftTyped = await page.evaluate(() => window.__harness.draftSnapshot());

        const transitions = [];
        transitions.push(await recordResize(page, 'initial-open-default', 'open-default'));
        await dragResizer(page, -140);
        transitions.push(await recordResize(page, 'pointer-drag-left-140', 'pointer-drag'));
        await page.evaluate(() => window.__harness.focusResizer());
        await page.keyboard.press('ArrowRight');
        transitions.push(await recordResize(page, 'keyboard-arrow-right-step', 'keyboard'));
        await page.keyboard.press('End');
        transitions.push(await recordResize(page, 'keyboard-end-clamp-max', 'keyboard'));
        await page.keyboard.press('ArrowRight');
        transitions.push(await recordResize(page, 'keyboard-arrow-right-at-max', 'keyboard'));
        await page.keyboard.press('Home');
        transitions.push(await recordResize(page, 'keyboard-home-clamp-min', 'keyboard'));
        await page.keyboard.press('ArrowLeft');
        transitions.push(await recordResize(page, 'keyboard-arrow-left-at-min', 'keyboard'));

        const rectCancel = await page.evaluate(() => window.__harness.resizerRect());
        await page.mouse.move(rectCancel.x, rectCancel.y);
        await page.mouse.down();
        await page.mouse.move(rectCancel.x - 100, rectCancel.y, { steps: 4 });
        transitions.push(await recordResize(page, 'mid-drag-before-pointercancel', 'pointer-drag'));
        await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
        transitions.push(await recordResize(page, 'pointercancel-restores-start-width', 'pointercancel'));
        await page.mouse.up();

        const rectEsc = await page.evaluate(() => window.__harness.resizerRect());
        await page.mouse.move(rectEsc.x, rectEsc.y);
        await page.mouse.down();
        await page.mouse.move(rectEsc.x - 60, rectEsc.y, { steps: 4 });
        transitions.push(await recordResize(page, 'mid-drag-before-escape', 'pointer-drag'));
        await page.keyboard.press('Escape');
        transitions.push(await recordResize(page, 'escape-cancels-resize-only', 'escape-during-resize'));
        const afterEscCancelOpen = await page.evaluate(() => window.__harness.openSnapshot());
        await page.mouse.up();

        await page.evaluate(() => window.__harness.focusResizer());
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        transitions.push(await recordResize(page, 'keyboard-arrow-right-twice-final', 'keyboard'));

        const draftAfterResizes = await page.evaluate(() => window.__harness.draftSnapshot());

        const beforeClose1 = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            openerFocusinEvents: window.__harness.openerFocusinEvents(),
            pendingSaveToken: window.__harness.pendingSaveToken(),
            draft: window.__harness.draftSnapshot(),
        }));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__harness.state().phase === 'closed', null, { timeout: 30000 });
        const afterCloseImmediateCounts = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            activeId: window.__harness.activeId(),
            activeIsOpener: document.activeElement === document.getElementById('drawer-opener'),
            pendingSaveToken: window.__harness.pendingSaveToken(),
        }));
        const afterCloseImmediate = await page.evaluate(() => window.__harness.closeSnapshot());
        const lateSave1 = await page.evaluate(() => window.__harness.resolveDelayedSave());
        const afterLateSaveCounts = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            openerFocusinEvents: window.__harness.openerFocusinEvents(),
            activeId: window.__harness.activeId(),
            pendingSaveToken: window.__harness.pendingSaveToken(),
        }));
        await page.waitForTimeout(500);
        const afterClose1 = await page.evaluate(() => window.__harness.closeSnapshot());
        const afterCounts1 = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            openerFocusinEvents: window.__harness.openerFocusinEvents(),
            metrics: window.__harness.metrics(),
            state: window.__harness.state(),
        }));
        const cdpAfterClose1 = await countCdp();
        const timersAfterClose1 = await page.evaluate(() => window.__timerSnapshot());

        const extraEscapeBeforeCount = await page.evaluate(() => window.__harness.openerFocusEvents());
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        const extraEscapeAfter = await page.evaluate(() => ({
            closeCount: window.__harness.state().closeCount,
            openerFocusEvents: window.__harness.openerFocusEvents(),
            activeId: window.__harness.activeId(),
        }));

        const lateControlBefore = await page.evaluate(() => window.__harness.openerFocusEvents());
        await page.evaluate(() => window.__harness.addLateControl());
        await page.waitForTimeout(200);
        const lateControlAfter = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            activeId: window.__harness.activeId(),
            activeIsOpener: document.activeElement === document.getElementById('drawer-opener'),
        }));

        const hitSnapshot1 = await page.evaluate(() => window.__harness.closeSnapshot());
        const bgClicksBefore = await page.evaluate(() => window.__harness.metrics().backgroundClicks);
        const bgRect = await page.evaluate(() => window.__harness.backgroundRect());
        await page.mouse.click(bgRect.x, bgRect.y);
        const bgClicksAfter = await page.evaluate(() => window.__harness.metrics().backgroundClicks);

        /* --- Cycle 2: reopen by Space, verify draft/scroll/width, close by close-button Enter --- */
        await page.focus('#drawer-opener');
        const mouseClicksBeforeOpen2 = await page.evaluate(() => window.__harness.metrics().mouseClicks);
        await page.keyboard.press('Space');
        await page.waitForFunction(() => window.__harness.isOpen() === true, null, { timeout: 30000 });
        const open2 = await page.evaluate(() => window.__harness.openSnapshot());
        const mouseClicksAfterOpen2 = await page.evaluate(() => window.__harness.metrics().mouseClicks);
        const draftAfterReopen = await page.evaluate(() => window.__harness.draftSnapshot());
        const stateAfterReopen = await page.evaluate(() => window.__harness.state());

        const beforeClose2 = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            openerFocusinEvents: window.__harness.openerFocusinEvents(),
            activeId: window.__harness.activeId(),
            pendingSaveToken: window.__harness.pendingSaveToken(),
        }));
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__harness.state().phase === 'closed', null, { timeout: 30000 });
        await page.waitForTimeout(500);
        const afterClose2 = await page.evaluate(() => window.__harness.closeSnapshot());
        const afterCounts2 = await page.evaluate(() => ({
            openerFocusEvents: window.__harness.openerFocusEvents(),
            openerFocusinEvents: window.__harness.openerFocusinEvents(),
            metrics: window.__harness.metrics(),
            state: window.__harness.state(),
            timers: window.__timerSnapshot(),
        }));
        const cdpAfterClose2 = await countCdp();

        const extra2BeforeCount = await page.evaluate(() => window.__harness.openerFocusEvents());
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        const extra2After = await page.evaluate(() => ({
            closeCount: window.__harness.state().closeCount,
            openerFocusEvents: window.__harness.openerFocusEvents(),
            activeId: window.__harness.activeId(),
        }));
        await page.close();

        /* --- Derived measurements and model validators --- */
        const listenerDeltaDuringOpen1 = listenerDeltaOf(cdpDuringOpen1, baselineCdp);
        const listenerDelta1 = listenerDeltaOf(cdpAfterClose1, baselineCdp);
        const listenerDelta2 = listenerDeltaOf(cdpAfterClose2, baselineCdp);
        const timerDelta1 = {
            activeTimeouts: timersAfterClose1.activeTimeouts - baselineTimers.activeTimeouts,
            activeIntervals: timersAfterClose1.activeIntervals - baselineTimers.activeIntervals,
        };
        const timerDelta2 = {
            activeTimeouts: afterCounts2.timers.activeTimeouts - baselineTimers.activeTimeouts,
            activeIntervals: afterCounts2.timers.activeIntervals - baselineTimers.activeIntervals,
        };

        const focusDelta1 = afterCounts1.openerFocusEvents - beforeClose1.openerFocusEvents;
        const focusinDelta1 = afterCounts1.openerFocusinEvents - beforeClose1.openerFocusinEvents;
        const focusDelta2 = afterCounts2.openerFocusEvents - beforeClose2.openerFocusEvents;
        const focusinDelta2 = afterCounts2.openerFocusinEvents - beforeClose2.openerFocusinEvents;
        const focusDeltaImmediate = afterCloseImmediateCounts.openerFocusEvents - beforeClose1.openerFocusEvents;
        const focusDeltaAfterLateSave = afterLateSaveCounts.openerFocusEvents - beforeClose1.openerFocusEvents;

        const focusValidation1 = model.validateFocusReturn({
            openerFocusEvents: focusDelta1,
            activeElementIsOpener: afterClose1.activeElementIsOpener,
        });
        const focusValidation2 = model.validateFocusReturn({
            openerFocusEvents: focusDelta2,
            activeElementIsOpener: afterClose2.activeElementIsOpener,
        });
        const draftResizeValidation = model.validateDraftPreservation({
            beforeText: draftTyped.value,
            afterText: draftAfterResizes.value,
            beforeUtf8Bytes: draftTyped.utf8Bytes,
            afterUtf8Bytes: draftAfterResizes.utf8Bytes,
        });
        const draftReopenValidation = model.validateDraftPreservation({
            beforeText: draftTyped.value,
            afterText: draftAfterReopen.value,
            beforeUtf8Bytes: draftTyped.utf8Bytes,
            afterUtf8Bytes: draftAfterReopen.utf8Bytes,
        });
        const lateSaveDraftValidation = model.validateDraftPreservation({
            beforeText: draftTyped.value,
            afterText: lateSave1.draft,
            beforeUtf8Bytes: draftTyped.utf8Bytes,
            afterUtf8Bytes: model.utf8ByteLength(lateSave1.draft),
        });
        const typedEqualsInput = draftTyped.value === DRAFT_TEXT;
        const overlayMetrics1 = {
            overlayElementCount: afterClose1.overlayElementCount,
            visibleOverlayCount: afterClose1.visibleOverlayCount,
            dialogElementCount: afterClose1.dialogElementCount,
            bodyHasModalClass: afterClose1.bodyHasModalClass,
            bodyOverflowHidden: afterClose1.bodyOverflowHidden,
            backgroundInert: afterClose1.backgroundInert,
            hitTestId: hitSnapshot1.hitTestId,
            expectedHitId: 'background-action',
            listenerDelta: listenerDelta1,
            timerDelta: timerDelta1,
        };
        const overlayMetrics2 = {
            overlayElementCount: afterClose2.overlayElementCount,
            visibleOverlayCount: afterClose2.visibleOverlayCount,
            dialogElementCount: afterClose2.dialogElementCount,
            bodyHasModalClass: afterClose2.bodyHasModalClass,
            bodyOverflowHidden: afterClose2.bodyOverflowHidden,
            backgroundInert: afterClose2.backgroundInert,
            hitTestId: afterClose2.hitTestId,
            expectedHitId: 'background-action',
            listenerDelta: listenerDelta2,
            timerDelta: timerDelta2,
        };
        const overlayValidation1 = model.validateOverlayCleanup(overlayMetrics1);
        const overlayValidation2 = model.validateOverlayCleanup(overlayMetrics2);
        const invariantsClosed1 = model.evaluateDrawerInvariants(afterCounts1.state);
        const invariantsClosed2 = model.evaluateDrawerInvariants(afterCounts2.state);
        const invariantsOpen1 = model.evaluateDrawerInvariants(model.openDrawer(model.createDrawerState({ initialWidth: 420 })));

        const widthValues = {
            initial: 420,
            dragLeft140: 560,
            arrowRightStep: 584,
            endMax: 720,
            arrowAtMax: 720,
            homeMin: 320,
            arrowAtMin: 320,
            pointerCancelDuringDrag: 420,
            pointerCancelRestored: 320,
            escapeDuringDrag: 380,
            escapeCancelRestored: 320,
            finalTwice: 368,
        };
        const widthSequenceOk =
            transitions[0].width === widthValues.initial &&
            transitions[1].width === widthValues.dragLeft140 &&
            transitions[2].width === widthValues.arrowRightStep &&
            transitions[3].width === widthValues.endMax &&
            transitions[4].width === widthValues.arrowAtMax &&
            transitions[5].width === widthValues.homeMin &&
            transitions[6].width === widthValues.arrowAtMin &&
            transitions[7].width === widthValues.pointerCancelDuringDrag &&
            transitions[8].width === widthValues.pointerCancelRestored &&
            transitions[9].width === widthValues.escapeDuringDrag &&
            transitions[10].width === widthValues.escapeCancelRestored &&
            transitions[11].width === widthValues.finalTwice &&
            transitions.every((t) => t.withinBounds && t.ariaValueNow === String(t.width) && t.draftUtf8Bytes === draftTyped.utf8Bytes);

        const scrollPreserved = beforeClose1.draft.scrollTop === draftAfterReopen.scrollTop;
        const lateSaveStayedClosed = lateSave1.applied === true &&
            lateSave1.reason === 'saved-after-close' &&
            lateSave1.effects.reopened === false &&
            lateSave1.effects.overwroteDraft === false &&
            lateSave1.phaseAfter === 'closed' &&
            lateSave1.overlayMounted === false &&
            lateSave1.openCount === 1 &&
            lateSave1.drawerPanelCount === 0 &&
            lateSave1.overlayElementCount === 0 &&
            lateSaveDraftValidation.ok === true;

        const escapeResizeOpen = afterEscCancelOpen.phase === 'open' &&
            afterEscCancelOpen.overlayPresent === true &&
            afterEscCancelOpen.overlayCount === 1 &&
            afterEscCancelOpen.dialogElements === 1;

        const openEnterOk = open1.phase === 'open' &&
            open1.openDetail === 0 &&
            mouseClicksAfterOpen1 - mouseClicksBeforeOpen1 === 0 &&
            open1.dialogRole === 'dialog' &&
            open1.ariaModal === 'true' &&
            open1.focusInsideDialog === true &&
            open1.activeElementId === 'drawer-close' &&
            open1.overlayPresent === true &&
            open1.overlayDisplay === 'flex' &&
            open1.headerInert === true &&
            open1.mainInert === true &&
            open1.bodyHasModalClass === true &&
            open1.bodyOverflow === 'hidden' &&
            open1.ariaExpanded === 'true';
        const openSpaceOk = open2.phase === 'open' &&
            open2.openDetail === 0 &&
            mouseClicksAfterOpen2 - mouseClicksBeforeOpen2 === 0 &&
            open2.dialogRole === 'dialog' &&
            open2.ariaModal === 'true' &&
            open2.focusInsideDialog === true &&
            open2.activeElementId === 'drawer-close' &&
            open2.overlayPresent === true &&
            open2.overlayDisplay === 'flex' &&
            open2.headerInert === true &&
            open2.mainInert === true &&
            open2.bodyHasModalClass === true &&
            open2.bodyOverflow === 'hidden' &&
            open2.ariaExpanded === 'true';
        const tabTrapOk = allInside === true &&
            JSON.stringify(forwardIds) === JSON.stringify(EXPECTED_FORWARD_TAB_IDS) &&
            JSON.stringify(backwardIds) === JSON.stringify(EXPECTED_BACKWARD_TAB_IDS);

        const lateControlOk = lateControlAfter.openerFocusEvents === lateControlBefore &&
            lateControlAfter.activeIsOpener === true;
        const extraEscape1Ok = extraEscapeAfter.closeCount === 1 &&
            extraEscapeAfter.openerFocusEvents === extraEscapeBeforeCount &&
            extraEscapeAfter.activeId === 'drawer-opener';
        const extraEscape2Ok = extra2After.closeCount === 2 &&
            extra2After.openerFocusEvents === extra2BeforeCount &&
            extra2After.activeId === 'drawer-opener';

        const backgroundClickDelta = bgClicksAfter - bgClicksBefore;
        const lateSaveFocusStable = afterLateSaveCounts.openerFocusEvents === afterCloseImmediateCounts.openerFocusEvents &&
            focusDeltaAfterLateSave === 1 &&
            afterLateSaveCounts.pendingSaveToken === 0;

        return {
            keyboardOpen: {
                enter: {
                    method: 'Enter',
                    openClickDetail: open1.openDetail,
                    mouseClicksDuringOpen: mouseClicksAfterOpen1 - mouseClicksBeforeOpen1,
                    phase: open1.phase,
                    dialogRole: open1.dialogRole,
                    ariaModal: open1.ariaModal,
                    ariaLabelledby: open1.ariaLabelledby,
                    focusInsideDialog: open1.focusInsideDialog,
                    activeElementId: open1.activeElementId,
                    overlayPresent: open1.overlayPresent,
                    overlayDisplay: open1.overlayDisplay,
                    overlayCount: open1.overlayCount,
                    backdropCount: open1.backdropCount,
                    dialogElements: open1.dialogElements,
                    headerInert: open1.headerInert,
                    mainInert: open1.mainInert,
                    bodyHasModalClass: open1.bodyHasModalClass,
                    bodyOverflow: open1.bodyOverflow,
                    ariaExpanded: open1.ariaExpanded,
                    ok: openEnterOk,
                },
                space: {
                    method: 'Space',
                    openClickDetail: open2.openDetail,
                    mouseClicksDuringOpen: mouseClicksAfterOpen2 - mouseClicksBeforeOpen2,
                    phase: open2.phase,
                    dialogRole: open2.dialogRole,
                    ariaModal: open2.ariaModal,
                    ariaLabelledby: open2.ariaLabelledby,
                    focusInsideDialog: open2.focusInsideDialog,
                    activeElementId: open2.activeElementId,
                    overlayPresent: open2.overlayPresent,
                    overlayDisplay: open2.overlayDisplay,
                    overlayCount: open2.overlayCount,
                    backdropCount: open2.backdropCount,
                    dialogElements: open2.dialogElements,
                    headerInert: open2.headerInert,
                    mainInert: open2.mainInert,
                    bodyHasModalClass: open2.bodyHasModalClass,
                    bodyOverflow: open2.bodyOverflow,
                    ariaExpanded: open2.ariaExpanded,
                    ok: openSpaceOk,
                },
            },
            tabTrap: {
                forwardTabs: forwardIds.length,
                backwardTabs: backwardIds.length,
                forwardIds,
                backwardIds,
                allFocusStayedInsideDialog: allInside,
                ok: tabTrapOk,
            },
            resize: {
                minWidth: 320,
                maxWidth: 720,
                step: 24,
                transitions,
                expectedWidths: widthValues,
                widthSequenceOk,
                cancelMidDragRestoredWidth: transitions[8].width === transitions[6].width && transitions[8].isResizing === false,
                escapeDuringResizeCancelledOnlyResize: transitions[10].width === transitions[6].width &&
                    transitions[10].isResizing === false && escapeResizeOpen,
                escapeDuringResizePhaseStayedOpen: escapeResizeOpen,
                draftBytesIdenticalAcrossResizes: draftResizeValidation.ok === true,
                draftResizeValidation,
            },
            draft: {
                inputText: DRAFT_TEXT,
                typedText: draftTyped.value,
                typedUtf8Bytes: draftTyped.utf8Bytes,
                typedEqualsInput,
                overflowingBeforeClose: draftTyped.overflowing,
                scrollTopAfterTyping: draftTyped.scrollTop,
                scrollTopAfterResizes: draftAfterResizes.scrollTop,
                scrollTopBeforeClose: beforeClose1.draft.scrollTop,
                afterResizesUtf8Bytes: draftAfterResizes.utf8Bytes,
                resizeValidation: draftResizeValidation,
                afterReopenText: draftAfterReopen.value,
                afterReopenUtf8Bytes: draftAfterReopen.utf8Bytes,
                reopenValidation: draftReopenValidation,
                scrollTopAfterReopen: draftAfterReopen.scrollTop,
                scrollPreserved,
                pendingSaveAtClose: beforeClose1.pendingSaveToken === 1,
                pendingSaveToken: beforeClose1.pendingSaveToken,
                lateSaveResolution: lateSave1,
                lateSaveDraftValidation,
                lateSaveStayedClosed,
                lateSaveFocusStable,
                ok: typedEqualsInput &&
                    draftResizeValidation.ok === true &&
                    draftReopenValidation.ok === true &&
                    scrollPreserved &&
                    beforeClose1.pendingSaveToken === 1 &&
                    lateSaveStayedClosed &&
                    lateSaveFocusStable,
            },
            closeFocus: {
                escape: {
                    closeReason: 'escape',
                    openerFocusEventsBeforeClose: beforeClose1.openerFocusEvents,
                    openerFocusEventsImmediatelyAfterClose: afterCloseImmediateCounts.openerFocusEvents,
                    openerFocusEventsAfterLateSave: afterLateSaveCounts.openerFocusEvents,
                    openerFocusEventsAfter500ms: afterCounts1.openerFocusEvents,
                    openerFocusEventsDeltaDuringCloseAnd500ms: focusDelta1,
                    openerFocusEventsDeltaImmediate: focusDeltaImmediate,
                    openerFocusinEventsDeltaDuringCloseAnd500ms: focusinDelta1,
                    validation: focusValidation1,
                    activeElementIsOpener: afterClose1.activeElementIsOpener,
                    activeElementId: afterClose1.activeElementId,
                    extraEscapeCloseCountAfter: extraEscapeAfter.closeCount,
                    extraEscapeFocusDelta: extraEscapeAfter.openerFocusEvents - extraEscapeBeforeCount,
                    lateAddedControlFocusDelta: lateControlAfter.openerFocusEvents - lateControlBefore,
                    lateAddedControlKeepsOpenerFocused: lateControlOk,
                    ok: focusValidation1.ok === true && focusDelta1 === 1 && focusinDelta1 === 1 &&
                        afterClose1.activeElementIsOpener === true && afterCloseImmediateCounts.activeIsOpener === true &&
                        extraEscape1Ok && lateControlOk && lateSaveFocusStable,
                },
                closeButtonEnter: {
                    closeReason: 'close-button',
                    closeClickDetail: afterCounts2.metrics.closeDetails[1] ? afterCounts2.metrics.closeDetails[1].clickDetail : null,
                    openerFocusEventsBeforeClose: beforeClose2.openerFocusEvents,
                    openerFocusEventsAfter500ms: afterCounts2.openerFocusEvents,
                    openerFocusEventsDeltaDuringCloseAnd500ms: focusDelta2,
                    openerFocusinEventsDeltaDuringCloseAnd500ms: focusinDelta2,
                    validation: focusValidation2,
                    activeElementIsOpener: afterClose2.activeElementIsOpener,
                    activeElementId: afterClose2.activeElementId,
                    extraEscapeCloseCountAfter: extra2After.closeCount,
                    extraEscapeFocusDelta: extra2After.openerFocusEvents - extra2BeforeCount,
                    ok: focusValidation2.ok === true && focusDelta2 === 1 && focusinDelta2 === 1 &&
                        afterClose2.activeElementIsOpener === true &&
                        afterCounts2.metrics.closeDetails.length === 2 &&
                        afterCounts2.metrics.closeDetails[1].clickDetail === 0 &&
                        extraEscape2Ok,
                },
                closedStateInvariantsAfterFirstClose: invariantsClosed1,
                closedStateInvariantsAfterSecondClose: invariantsClosed2,
                openStateInvariantsControl: invariantsOpen1,
                reopenState: {
                    widthAfterReopen: stateAfterReopen.width,
                    widthPersisted: stateAfterReopen.width === 368,
                    focusReturnCountAfterReopenReset: stateAfterReopen.focusReturnCount === 0,
                    draftVersion: stateAfterReopen.draftVersion,
                    savedVersion: stateAfterReopen.savedVersion,
                    lastSaveOutcomeBeforeCycle2Close: draftAfterReopen.present ? 'preserved' : 'missing',
                },
                ok: focusValidation1.ok === true && focusValidation2.ok === true &&
                    invariantsClosed1.ok === true && invariantsClosed2.ok === true && invariantsOpen1.ok === true,
            },
            overlayCleanup: {
                afterFirstClose: {
                    immediateSnapshot: {
                        phase: afterCloseImmediate.phase,
                        overlayMountedState: afterCloseImmediate.overlayMountedState,
                        overlayElementCount: afterCloseImmediate.overlayElementCount,
                        visibleOverlayCount: afterCloseImmediate.visibleOverlayCount,
                        dialogElementCount: afterCloseImmediate.dialogElementCount,
                        ariaExpanded: afterCloseImmediate.ariaExpanded,
                    },
                    overlayElementCount: overlayMetrics1.overlayElementCount,
                    visibleOverlayCount: overlayMetrics1.visibleOverlayCount,
                    dialogElementCount: overlayMetrics1.dialogElementCount,
                    backdropCount: afterClose1.backdropCount,
                    drawerLayerCount: afterClose1.drawerLayerCount,
                    bodyHasModalClass: overlayMetrics1.bodyHasModalClass,
                    bodyOverflow: afterClose1.bodyOverflow,
                    bodyOverflowHidden: overlayMetrics1.bodyOverflowHidden,
                    headerInert: afterClose1.headerInert,
                    mainInert: afterClose1.mainInert,
                    backgroundInert: overlayMetrics1.backgroundInert,
                    hitTestId: hitSnapshot1.hitTestId,
                    hitTestExpectedId: 'background-action',
                    backgroundClickDelta,
                    baselineCdpListeners: baselineCdp,
                    cdpListenersDuringOpen: cdpDuringOpen1,
                    cdpListenersAfterClose: cdpAfterClose1,
                    listenerDeltaDuringOpen: listenerDeltaDuringOpen1,
                    listenerDeltaAfterClose: listenerDelta1,
                    baselineTimers,
                    timersAfterClose: timersAfterClose1,
                    timerDeltaAfterClose: timerDelta1,
                    validation: overlayValidation1,
                },
                afterSecondClose: {
                    overlayElementCount: overlayMetrics2.overlayElementCount,
                    visibleOverlayCount: overlayMetrics2.visibleOverlayCount,
                    dialogElementCount: overlayMetrics2.dialogElementCount,
                    backdropCount: afterClose2.backdropCount,
                    drawerLayerCount: afterClose2.drawerLayerCount,
                    bodyHasModalClass: overlayMetrics2.bodyHasModalClass,
                    bodyOverflow: afterClose2.bodyOverflow,
                    bodyOverflowHidden: overlayMetrics2.bodyOverflowHidden,
                    headerInert: afterClose2.headerInert,
                    mainInert: afterClose2.mainInert,
                    backgroundInert: overlayMetrics2.backgroundInert,
                    hitTestId: afterClose2.hitTestId,
                    hitTestExpectedId: 'background-action',
                    cdpListenersAfterClose: cdpAfterClose2,
                    listenerDeltaAfterClose: listenerDelta2,
                    timersAfterClose: afterCounts2.timers,
                    timerDeltaAfterClose: timerDelta2,
                    validation: overlayValidation2,
                },
                ok: overlayValidation1.ok === true && overlayValidation2.ok === true && backgroundClickDelta === 1,
            },
            pageErrors: allPageErrors,
            blockedExternalRequests: net.blockedExternal,
            cdpInstrumentationNote: 'CDP DOMDebugger.getEventListeners on window, document, opener and background button; addInitScript tracked setTimeout/clearTimeout/setInterval/clearInterval active handles.',
        };
    } finally {
        await context.close();
    }
}

async function runNegativeVariant(browser, rootDir, variant) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const net = { blockedExternal: 0 };
    const pageErrors = [];
    try {
        await context.addInitScript(timerInitScript);
        await attachVirtualRoutes(context, rootDir, net);
        const page = await context.newPage();
        page.on('pageerror', (err) => pageErrors.push(String(err.message || err)));
        await page.goto(`${VIRTUAL_ORIGIN}/harness.html?variant=${variant}`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__harness && window.__harness.ready === true, null, { timeout: 30000 });
        await page.focus('#drawer-opener');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.__harness.isOpen() === true, null, { timeout: 30000 });
        const before = await page.evaluate(() => window.__harness.openerFocusEvents());
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => window.__harness.state().phase === 'closed', null, { timeout: 30000 });
        await page.waitForTimeout(600);
        const measured = await page.evaluate((beforeCount) => {
            const delta = window.__harness.openerFocusEvents() - beforeCount;
            return {
                delta,
                validation: window.__harness.validateFocusReturn(delta),
                activeId: window.__harness.activeId(),
                closeCount: window.__harness.state().closeCount,
                overlayElementCount: window.__harness.closeSnapshot().overlayElementCount,
            };
        }, before);
        await page.close();
        return {
            variant,
            openerFocusEventsDelta: measured.delta,
            validation: measured.validation,
            activeId: measured.activeId,
            closeCount: measured.closeCount,
            overlayElementCount: measured.overlayElementCount,
            pageErrors,
            blockedExternalRequests: net.blockedExternal,
        };
    } finally {
        await context.close();
    }
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const model = await import(pathToFileURL(join(rootDir, ...MODEL_REL.split('/'))).href);
    const { chromium } = await resolvePlaywright();
    const paths = candidateBrowserPaths();
    const chromePath = findExisting(paths.chrome);
    const executablePath = options.chromiumExecutablePath || chromePath;
    if (!executablePath) throw new Error('System Chrome/Chromium executable not found (never auto-downloaded).');

    const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    try {
        const main = await runMainFlow(browser, rootDir, model);
        const noRestore = await runNegativeVariant(browser, rootDir, 'no-restore');
        const doubleRestore = await runNegativeVariant(browser, rootDir, 'double-restore');

        const modelNegativeChecks = {
            focusCountZeroRejected: model.validateFocusReturn({ openerFocusEvents: 0, activeElementIsOpener: false }).ok === false,
            focusCountTwoRejected: model.validateFocusReturn({ openerFocusEvents: 2, activeElementIsOpener: true }).ok === false,
            focusCountOneAccepted: model.validateFocusReturn({ openerFocusEvents: 1, activeElementIsOpener: true }).ok === true,
            leftoverOverlayRejected: model.validateOverlayCleanup({
                overlayElementCount: 1,
                visibleOverlayCount: 1,
                dialogElementCount: 0,
                bodyHasModalClass: false,
                bodyOverflowHidden: false,
                backgroundInert: false,
                hitTestId: 'background-action',
                expectedHitId: 'background-action',
                listenerDelta: { window: 0, document: 0, opener: 0 },
                timerDelta: { activeTimeouts: 0, activeIntervals: 0 },
            }).ok === false,
            listenerDeltaRejected: model.validateOverlayCleanup({
                overlayElementCount: 0,
                visibleOverlayCount: 0,
                dialogElementCount: 0,
                bodyHasModalClass: false,
                bodyOverflowHidden: false,
                backgroundInert: false,
                hitTestId: 'background-action',
                expectedHitId: 'background-action',
                listenerDelta: { window: 1, document: 0, opener: 0 },
                timerDelta: { activeTimeouts: 0, activeIntervals: 0 },
            }).ok === false,
            staleSaveTokenRejected: (() => {
                const opened = model.scheduleDraftSave(model.setDraft(model.openDrawer(model.createDrawerState()), 'nháp mới'));
                const res = model.resolveDraftSave(opened, { token: 99, savedText: 'cũ' });
                return res.applied === false && res.reason === 'stale-token' && res.state.draft === 'nháp mới';
            })(),
            staleSaveDoesNotOverwriteOrReopen: (() => {
                let s = model.openDrawer(model.createDrawerState());
                s = model.setDraft(s, 'nháp mới');
                s = model.scheduleDraftSave(s);
                const token = s.pendingSaveToken;
                s = model.closeDrawer(s, { reason: 'escape' });
                const res = model.resolveDraftSave(s, { token, savedText: 'nháp cũ' });
                return res.applied === true && res.reason === 'saved-after-close' &&
                    res.effects.reopened === false && res.effects.overwroteDraft === false &&
                    res.state.phase === 'closed' && res.state.overlayMounted === false &&
                    res.state.openCount === 1 && res.state.draft === 'nháp mới';
            })(),
            overlayInvariantAfterCloseRejectsLeftover: (() => {
                const closed = model.closeDrawer(model.openDrawer(model.createDrawerState()), { reason: 'escape' });
                const buggy = { ...closed, overlayMounted: true };
                const verdict = model.evaluateDrawerInvariants(buggy);
                return verdict.ok === false && verdict.failures.includes('leftover-overlay-after-close');
            })(),
            doubleFocusRestoreRejected: (() => {
                const closed = model.closeDrawer(model.openDrawer(model.createDrawerState()), { reason: 'escape' });
                const first = model.consumeFocusRestore(closed);
                const second = model.consumeFocusRestore(first.state);
                return first.focusOpener === true && second.focusOpener === false && second.state.focusReturnCount === 1;
            })(),
        };

        const allNegativeModelChecks = Object.values(modelNegativeChecks).every(Boolean);
        const negativeControlsOk = allNegativeModelChecks &&
            noRestore.validation.ok === false &&
            noRestore.openerFocusEventsDelta === 0 &&
            noRestore.validation.actual === 0 &&
            doubleRestore.validation.ok === false &&
            doubleRestore.openerFocusEventsDelta === 2 &&
            doubleRestore.validation.actual === 2 &&
            noRestore.pageErrors.length === 0 &&
            doubleRestore.pageErrors.length === 0 &&
            noRestore.blockedExternalRequests === 0 &&
            doubleRestore.blockedExternalRequests === 0;

        const checks = {
            openEnterKeyboardOnly: main.keyboardOpen.enter.ok,
            openSpaceKeyboardOnly: main.keyboardOpen.space.ok,
            tabTrapStaysInsideDialog: main.tabTrap.ok,
            resizeClampAndKeyboardPointer: main.resize.widthSequenceOk &&
                main.resize.cancelMidDragRestoredWidth &&
                main.resize.escapeDuringResizeCancelledOnlyResize &&
                main.resize.draftBytesIdenticalAcrossResizes,
            draftPreservedAcrossResizeCloseReopen: main.draft.ok,
            focusReturnsExactlyOnceEscape: main.closeFocus.escape.ok,
            focusReturnsExactlyOnceCloseButton: main.closeFocus.closeButtonEnter.ok,
            focusReturnValidatorsPass: main.closeFocus.ok,
            noLeftoverOverlayOrListenerTimerLeak: main.overlayCleanup.ok,
            negativeControlsCatchDefects: negativeControlsOk,
            zeroPageErrors: main.pageErrors.length === 0 && main.blockedExternalRequests === 0,
        };
        const allChecksPassed = Object.values(checks).every(Boolean);

        const core = {
            schemaVersion: 1,
            phase: 5,
            target: 'TC-05',
            scope: {
                kind: 'HARNESS_WITH_CLEAN_HEAD_MODULES_PLUS_PURE_MODEL',
                modelPath: MODEL_REL,
                cleanHeadModulesUsed: [OVERLAY_REL],
                cleanModuleExportsUsed: ['createFocusTrap', 'setBackgroundInert', 'lockBackgroundScroll', 'focusableWithin'],
                harnessWiring:
                    'Local drawer DOM, width resizer, draft textarea and delayed-save deferred wired in the audit harness; production workspace-view/problem-drawer code is not imported or modified.',
                productionWorkspaceViewWiringModified: false,
                productionWorkspaceViewWiringTested: false,
                dirtyWorkingTreeModulesImported: false,
                virtualOrigin: VIRTUAL_ORIGIN,
                hostSocketsListened: 0,
                browserEngine: 'Chromium via playwright-core headless',
            },
            scopeLabels: {
                tc05: 'PASS_HARNESS_WITH_CLEAN_MODULES_REAL_CHROMIUM',
                productionScreenIntegration: 'NOT_RUN_PRODUCTION_SCREEN_INTEGRATION',
                screenReader: 'NOT_RUN_SCREEN_READER',
                physicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                githubActionsCi: 'NOT_RUN_CI',
            },
            keyboardOpen: main.keyboardOpen,
            tabTrap: main.tabTrap,
            resize: main.resize,
            draft: main.draft,
            closeFocus: main.closeFocus,
            overlayCleanup: main.overlayCleanup,
            negativeControls: {
                noRestoreVariant: noRestore,
                doubleRestoreVariant: doubleRestore,
                modelNegativeChecks,
                allModelChecksPassed: allNegativeModelChecks,
                ok: negativeControlsOk,
            },
            instrumentation: {
                listeners: main.cdpInstrumentationNote,
                timers: 'addInitScript wraps setTimeout/clearTimeout/setInterval/clearInterval with active-handle Sets; snapshot taken at baseline and after close.',
                network: 'context.route fulfills only the virtual origin; every other origin is aborted and counted.',
            },
            checks,
            allChecksPassed,
            pageErrors: main.pageErrors,
        };
        return finalizeEvidence(core).object;
    } finally {
        await browser.close();
    }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const outPath = join(ROOT, ...EVIDENCE_REL.split('/'));
    const evidence = await runAudit({ rootDir: ROOT });
    writeFileSync(outPath, serializeCanonical(evidence), 'utf8');
    console.log(`Wrote ${EVIDENCE_REL}: allChecksPassed=${evidence.allChecksPassed} checks=${Object.values(evidence.checks).filter(Boolean).length}/${Object.keys(evidence.checks).length} sha256=${evidence.payloadSha256}`);
    if (!evidence.allChecksPassed) process.exitCode = 1;
}

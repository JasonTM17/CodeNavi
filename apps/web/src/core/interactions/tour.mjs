// Phase 07 — 4-step onboarding tour (benchmark idea 17).
//
// Steps: catalog tracks -> open a problem -> run samples -> submit.
// The driver polls for each step's anchor selector, so it survives in-place
// route changes (the router disposes views and re-renders #cn-main). The tour
// only starts for a signed-in account with ZERO submissions (GET /submissions)
// and persists codenavi.toured once dismissed or completed. The bubble is a
// fixed-position overlay (anti-pattern 5): it never pushes layout, its card is
// pointer-transparent except for its own buttons, and it never covers its
// anchor. The anchor gets aria-describedby -> the bubble description.
import { el, storage } from '../ui/dom.mjs';
import { t, getLocale, LOCALE_EVENT } from '../i18n/i18n.mjs';
import { api, clientState } from '../http/api.mjs';
import { registerShortcut, anyModalOpen } from './shortcuts.mjs';
import { createFocusTrap } from '../ui/overlay.mjs';

const TOURED_KEY = 'codenavi.toured';
const POLL_MS = 400;
const EDGE_MARGIN = 8;
const GAP = 10;

const STEPS = [
    {
        selector: '.cn-catalog .cn-track-tabs-host',
        vi: 'Chọn một chủ đề luyện tập ở đây — mỗi track là một mảng kỹ năng riêng (Thuật toán, SQL, System Design, Design Pattern).',
        en: 'Pick a practice track here — each track is its own skill area (Algorithms, SQL, System Design, Design Patterns).',
    },
    {
        selector: '.cn-catalog a.cn-problem-title',
        vi: 'Mở một bài tập bất kỳ trong danh sách để xem đề bài, test mẫu và lời giải.',
        en: 'Open any problem from the list to read its statement, samples and editorial.',
    },
    {
        selector: 'button[data-action="run"]',
        vi: 'Nhấn ▷ Chạy mẫu để chạy code của bạn với các test mẫu công khai (Ctrl+Enter trong trình soạn thảo).',
        en: 'Press ▷ Run samples to run your code against the public samples (Ctrl+Enter in the editor).',
    },
    {
        selector: 'button[data-action="submit"]',
        vi: 'Khi đã sẵn sàng, Nộp bài để chấm toàn bộ test, kể cả test ẩn (Ctrl+Shift+Enter trong trình soạn thảo).',
        en: 'When ready, Submit to grade against all tests including hidden ones (Ctrl+Shift+Enter in the editor).',
    },
];

let host = null;
let card = null;
let titleEl = null;
let descEl = null;
let progressEl = null;
let nextBtn = null;
let skipBtn = null;
let active = false;
let stepIndex = 0;
let pollTimer = 0;
let escUnregister = null;
let highlighted = null; // { anchor, prevDescribedby }
let mounted = null;
let focusTrap = null;
let renderedStep = -1;
let renderedLocale = null;
let renderedAnchor = null;
let returnFocus = null;

function overlayRoot() {
    return document.querySelector('#cn-overlay-root') || document.body;
}

function ensureHost() {
    if (host) return;
    host = el('div', { id: 'cn-tour' });
    titleEl = el('strong', { id: 'cn-tour-title' });
    progressEl = el('span', { class: 'cn-tour-progress' });
    descEl = el('p', { class: 'cn-tour-desc', id: 'cn-tour-desc' });
    skipBtn = el('button', {
        type: 'button',
        class: 'cn-tour-btn',
        text: t('Bỏ qua', 'Skip'),
        onclick: () => finish(),
    });
    nextBtn = el('button', {
        type: 'button',
        class: 'cn-tour-btn primary',
        onclick: () => next(),
    });
    card = el(
        'div',
        {
            class: 'cn-tour-card',
            role: 'dialog',
            'aria-modal': 'false',
            'aria-labelledby': 'cn-tour-title',
            'aria-describedby': 'cn-tour-desc',
            tabindex: '-1',
            hidden: true,
        },
        [
            el('div', { class: 'cn-tour-head' }, [titleEl, progressEl]),
            descEl,
            el('div', { class: 'cn-tour-actions' }, [skipBtn, nextBtn]),
        ],
    );
    focusTrap = createFocusTrap(card, { scope: 'root' });
    host.append(card);
    overlayRoot().append(host);
}

/** Recompute locale-dependent copy for the active step, in place. */
function applyLabels(step = STEPS[stepIndex]) {
    if (!card || !step) return;
    const last = stepIndex >= STEPS.length - 1;
    titleEl.textContent = t('Bắt đầu nhanh với CodeNavi', 'Quick start with CodeNavi');
    descEl.textContent = t(step.vi, step.en);
    skipBtn.textContent = t('Bỏ qua', 'Skip');
    nextBtn.textContent = last ? t('Hoàn tất', 'Done') : t('Tiếp theo', 'Next');
}

function setHighlight(anchor) {
    if (highlighted && highlighted.anchor !== anchor) {
        highlighted.anchor.classList.remove('cn-tour-highlight');
        if (highlighted.prevDescribedby === null) highlighted.anchor.removeAttribute('aria-describedby');
        else highlighted.anchor.setAttribute('aria-describedby', highlighted.prevDescribedby);
    }
    if (highlighted?.anchor === anchor) return;
    const prev = anchor.getAttribute('aria-describedby');
    anchor.classList.add('cn-tour-highlight');
    anchor.setAttribute('aria-describedby', prev ? `${prev} cn-tour-desc` : 'cn-tour-desc');
    highlighted = { anchor, prevDescribedby: prev };
}

function clearHighlight() {
    if (!highlighted) return;
    highlighted.anchor.classList.remove('cn-tour-highlight');
    if (highlighted.prevDescribedby === null) highlighted.anchor.removeAttribute('aria-describedby');
    else highlighted.anchor.setAttribute('aria-describedby', highlighted.prevDescribedby);
    highlighted = null;
}

function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

/** Place the fixed card next to the anchor, clamped inside the viewport. */
function position(anchor) {
    if (!card || card.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const bw = card.offsetWidth;
    const bh = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = rect.left + rect.width / 2;
    const candidates = rect.width > vw * 0.45
        ? [
              ['bottom', pad - bw / 2, rect.bottom + GAP],
              ['top', pad - bw / 2, rect.top - GAP - bh],
              ['left', rect.left - GAP - bw, rect.top + rect.height / 2 - bh / 2],
              ['right', rect.right + GAP, rect.top + rect.height / 2 - bh / 2],
          ]
        : [
              ['right', rect.right + GAP, rect.top + rect.height / 2 - bh / 2],
              ['left', rect.left - GAP - bw, rect.top + rect.height / 2 - bh / 2],
              ['bottom', pad - bw / 2, rect.bottom + GAP],
              ['top', pad - bw / 2, rect.top - GAP - bh],
          ];
    const overlapsAnchor = (x, y) =>
        x < rect.right + 4 && x + bw > rect.left - 4 && y < rect.bottom + 4 && y + bh > rect.top - 4;
    let picked = null;
    for (const [pos, x, y] of candidates) {
        const cx = clamp(x, EDGE_MARGIN, Math.max(EDGE_MARGIN, vw - bw - EDGE_MARGIN));
        const cy = clamp(y, EDGE_MARGIN, Math.max(EDGE_MARGIN, vh - bh - EDGE_MARGIN));
        if (cx >= EDGE_MARGIN && cy >= EDGE_MARGIN && cx + bw <= vw - EDGE_MARGIN && cy + bh <= vh - EDGE_MARGIN && !overlapsAnchor(cx, cy)) {
            picked = [pos, cx, cy];
            break;
        }
    }
    if (!picked) {
        // No clean side: park it at the bottom edge, clamped, away from the anchor row.
        const cx = clamp(pad - bw / 2, EDGE_MARGIN, Math.max(EDGE_MARGIN, vw - bw - EDGE_MARGIN));
        const cy = rect.bottom + GAP + bh <= vh - EDGE_MARGIN
            ? clamp(rect.bottom + GAP, EDGE_MARGIN, vh - bh - EDGE_MARGIN)
            : clamp(rect.top - GAP - bh, EDGE_MARGIN, Math.max(EDGE_MARGIN, vh - bh - EDGE_MARGIN));
        picked = ['bottom', cx, cy];
    }
    const [pos, x, y] = picked;
    card.dataset.pos = pos;
    card.style.left = `${Math.round(x)}px`;
    card.style.top = `${Math.round(y)}px`;
}

function show(step, anchor) {
    ensureHost();
    const wasHidden = card.hidden;
    const stepChanged = renderedStep !== stepIndex;
    const currentLocale = getLocale();
    if (stepChanged || renderedLocale !== currentLocale) {
        applyLabels(step);
        renderedStep = stepIndex;
        renderedLocale = currentLocale;
    }
    const progress = `${stepIndex + 1}/${STEPS.length}`;
    if (progressEl.textContent !== progress) progressEl.textContent = progress;
    if (highlighted?.anchor !== anchor) setHighlight(anchor);
    if (wasHidden) card.hidden = false;
    if (wasHidden || renderedAnchor !== anchor) {
        position(anchor);
        renderedAnchor = anchor;
    }
    if (wasHidden || stepChanged) {
        card.focus({ preventScroll: true });
    }
}

function hide() {
    const focusWasInside = Boolean(card && card.contains(document.activeElement));
    if (card && !card.hidden) card.hidden = true;
    clearHighlight();
    renderedAnchor = null;
    if (active && focusWasInside) {
        const target =
            returnFocus && returnFocus.isConnected && returnFocus !== document.body
                ? returnFocus
                : document.querySelector('#cn-main');
        target?.focus?.({ preventScroll: true });
    }
}

function poll() {
    if (!active) return;
    const firstVisible = STEPS.findIndex((s) => document.querySelector(s.selector));
    if (firstVisible === -1) {
        hide();
        return;
    }
    // The user navigated ahead (e.g. straight into a problem): jump forward.
    if (firstVisible > stepIndex) stepIndex = firstVisible;
    const step = STEPS[stepIndex];
    const anchor = document.querySelector(step.selector);
    if (!anchor || !anchor.isConnected) {
        hide();
        return;
    }
    show(step, anchor);
}

function next() {
    if (stepIndex >= STEPS.length - 1) {
        finish();
        return;
    }
    stepIndex++;
    poll();
}

function finish() {
    if (!active) return;
    active = false;
    storage.set(TOURED_KEY, '1');
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = 0;
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
    focusTrap?.deactivate();
    if (escUnregister) {
        escUnregister();
        escUnregister = null;
    }
    const focusWasInside = Boolean(card && card.contains(document.activeElement));
    hide();
    renderedStep = -1;
    renderedLocale = null;
    if (focusWasInside) {
        const target =
            returnFocus && returnFocus.isConnected && returnFocus !== document.body
                ? returnFocus
                : document.querySelector('#cn-main');
        target?.focus?.({ preventScroll: true });
    }
    returnFocus = null;
}

function reposition() {
    if (!active || !card || card.hidden) return;
    const anchor = document.querySelector(STEPS[stepIndex]?.selector || '');
    if (anchor) position(anchor);
}

function begin() {
    active = true;
    stepIndex = 0;
    renderedStep = -1;
    renderedLocale = null;
    renderedAnchor = null;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ensureHost();
    focusTrap?.activate();
    pollTimer = setInterval(poll, POLL_MS);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    escUnregister = registerShortcut({
        id: 'tour-skip',
        keys: ['escape'],
        when: () => active && !anyModalOpen(),
        run: () => finish(),
    });
    poll();
}

/**
 * Check /submissions once; start the tour only for a signed-in account with
 * zero submissions and no codenavi.toured flag. Failures stay silent.
 */
async function start() {
    if (storage.get(TOURED_KEY) === '1') return;
    if (!clientState.session?.user?.id) return;
    try {
        const data = await api('/submissions?page=1&pageSize=1');
        const items = Array.isArray(data?.items) ? data.items : [];
        const total = Number(data?.total) || 0;
        if (items.length > 0 || total > 0) {
            storage.set(TOURED_KEY, '1'); // experienced account: never ask again
            return;
        }
    } catch {
        return; // offline / session hiccup: do not nag
    }
    begin();
}

/**
 * Mount the tour controller. Idempotent.
 * @param {{ navigate: (path: string) => void }} _opts
 */
export function mountTour(_opts) {
    if (mounted) return mounted;
    const onLocaleChange = () => {
        if (!active) return;
        poll();
    };
    window.addEventListener(LOCALE_EVENT, onLocaleChange);
    const api = {
        start,
        isActive: () => active,
        dispose() {
            finish();
            renderedStep = -1;
            renderedLocale = null;
            renderedAnchor = null;
            returnFocus = null;
            window.removeEventListener(LOCALE_EVENT, onLocaleChange);
            focusTrap?.deactivate();
            focusTrap = null;
            card?.remove();
            host?.remove();
            host = null;
            card = null;
            titleEl = null;
            descEl = null;
            progressEl = null;
            nextBtn = null;
            skipBtn = null;
            mounted = null;
        },
    };
    mounted = api;
    return api;
}
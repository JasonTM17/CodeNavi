// Phase 07 — 4-step onboarding tour (benchmark idea 17).
//
// Steps: catalog tracks -> open a problem -> run samples -> submit.
// The driver polls for each step's anchor selector, so it survives in-place
// route changes (the router disposes views and re-renders #cn-main). The tour
// only starts for a signed-in account with ZERO submissions (GET /submissions)
// and persists codenavi.toured once dismissed or completed. The bubble is a
// fixed-position overlay (anti-pattern 5): it never pushes layout, its card is
// pointer-transparent except for its own buttons, and it never covers its
// anchor. It is deliberately non-modal (aria-modal=false, no focus trap), so a
// keyboard user can keep using the page underneath while the bubble is open.
// The anchor gets aria-describedby -> the bubble description.
import { el, storage } from '../ui/dom.mjs';
import { t, getLocale, LOCALE_EVENT } from '../i18n/i18n.mjs';
import { api, clientState } from '../http/api.mjs';
import { registerShortcut, anyModalOpen } from './shortcuts.mjs';

const TOURED_KEY = 'codenavi.toured';
const LEGACY_TOURED_KEY = 'codenavi.toured';
const POLL_MS = 400;

/** Scope the onboarding dismissal flag to (domainId, userId). */
export function touredKeyFor(domainId, userId) {
    const domain = domainId === undefined || domainId === null ? '' : String(domainId).trim();
    const uid =
        typeof userId === 'number'
            ? (Number.isSafeInteger(userId) && userId > 0 ? String(userId) : '')
            : (typeof userId === 'string' ? userId.trim() : '');
    return domain && uid ? `${TOURED_KEY}:${encodeURIComponent(domain)}:${encodeURIComponent(uid)}` : null;
}

function currentTourKey() {
    return touredKeyFor(clientState.session?.domainId, clientState.session?.user?.id);
}

function hasToured(key) {
    if (!key) return false;
    if (storage.get(key) === '1') return true;
    // One-time migration of the pre-scope global flag: re-key it to this account
    // and remove the legacy key so it can never leak across tenants/users again.
    if (storage.get(LEGACY_TOURED_KEY) === '1') {
        storage.set(key, '1');
        storage.remove(LEGACY_TOURED_KEY);
        return true;
    }
    return false;
}
const EDGE_MARGIN = 8;
const GAP = 10;
const NARROW_VIEWPORT_MAX = 390;
const NARROW_OBSTRUCTION_SELECTORS = [
    '.cn-topbar',
    '.cn-filters',
    '.cn-filters-primary',
    '.cn-game-map-toolbar',
    '.cn-runbar',
    '.cn-author-actions',
];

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
let renderedStep = -1;
let renderedLocale = null;
let renderedAnchor = null;
let returnFocus = null;
let startController = null;
let activeTourKey = null;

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

function rectsOverlap(ax, ay, aw, ah, rect, pad = 0) {
    return (
        ax < rect.right + pad &&
        ax + aw > rect.left - pad &&
        ay < rect.bottom + pad &&
        ay + ah > rect.top - pad
    );
}

function overlapArea(ax, ay, aw, ah, rect) {
    const ox = Math.max(0, Math.min(ax + aw, rect.right) - Math.max(ax, rect.left));
    const oy = Math.max(0, Math.min(ay + ah, rect.bottom) - Math.max(ay, rect.top));
    return ox * oy;
}

/**
 * Pure placement solver for the onboarding tour card.
 * On narrow viewports (<= 390px) or when `occupiedRects` are supplied, subtracts
 * occupied topbar/filter/dock bands from the available vertical range and avoids
 * covering both the anchor and occupied controls.
 */
export function computeTourPlacement(anchorRect, cardSize, viewport, occupiedRects = []) {
    const bw = Math.max(0, Number(cardSize?.width) || 0);
    const bh = Math.max(0, Number(cardSize?.height) || 0);
    const vw = Math.max(0, Number(viewport?.width) || 0);
    const vh = Math.max(0, Number(viewport?.height) || 0);
    const obstacles = (Array.isArray(occupiedRects) ? occupiedRects : [])
        .filter((r) => r && r.right > r.left && r.bottom > r.top)
        .filter((r) => r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw);

    let safeTop = EDGE_MARGIN;
    let safeBottom = vh - EDGE_MARGIN;
    if (obstacles.length) {
        const topBands = obstacles.filter((r) => r.top < vh * 0.5 && r.bottom <= vh * 0.65).sort((a, b) => a.top - b.top);
        for (const band of topBands) {
            if (band.top <= safeTop + GAP + 8) {
                safeTop = Math.max(safeTop, band.bottom + GAP);
            }
        }
        const bottomBands = obstacles.filter((r) => r.bottom > vh * 0.5 && r.top >= vh * 0.35).sort((a, b) => b.bottom - a.bottom);
        for (const band of bottomBands) {
            if (band.bottom >= safeBottom - GAP - 8) {
                safeBottom = Math.min(safeBottom, band.top - GAP);
            }
        }
        if (safeBottom - safeTop < bh) {
            safeTop = EDGE_MARGIN;
            safeBottom = vh - EDGE_MARGIN;
        }
    }

    const pad = anchorRect.left + anchorRect.width / 2;
    const candidates = anchorRect.width > vw * 0.45
        ? [
              ['bottom', pad - bw / 2, anchorRect.bottom + GAP],
              ['top', pad - bw / 2, anchorRect.top - GAP - bh],
              ['left', anchorRect.left - GAP - bw, anchorRect.top + anchorRect.height / 2 - bh / 2],
              ['right', anchorRect.right + GAP, anchorRect.top + anchorRect.height / 2 - bh / 2],
          ]
        : [
              ['right', anchorRect.right + GAP, anchorRect.top + anchorRect.height / 2 - bh / 2],
              ['left', anchorRect.left - GAP - bw, anchorRect.top + anchorRect.height / 2 - bh / 2],
              ['bottom', pad - bw / 2, anchorRect.bottom + GAP],
              ['top', pad - bw / 2, anchorRect.top - GAP - bh],
          ];

    const maxX = Math.max(EDGE_MARGIN, vw - bw - EDGE_MARGIN);
    const maxY = Math.max(safeTop, safeBottom - bh);
    let picked = null;
    for (const [pos, x, y] of candidates) {
        const cx = clamp(x, EDGE_MARGIN, maxX);
        const cy = clamp(y, safeTop, maxY);
        const inBounds = cx >= EDGE_MARGIN && cy >= safeTop && cx + bw <= vw - EDGE_MARGIN && cy + bh <= safeBottom;
        const hitsAnchor = rectsOverlap(cx, cy, bw, bh, anchorRect, 4);
        const hitsObstacle = obstacles.some((obs) => rectsOverlap(cx, cy, bw, bh, obs, 2));
        if (inBounds && !hitsAnchor && !hitsObstacle) {
            picked = [pos, cx, cy];
            break;
        }
    }
    if (!picked) {
        const fallbackSpots = [
            ['bottom', clamp(pad - bw / 2, EDGE_MARGIN, maxX), clamp(anchorRect.bottom + GAP, safeTop, maxY)],
            ['top', clamp(pad - bw / 2, EDGE_MARGIN, maxX), clamp(anchorRect.top - GAP - bh, safeTop, maxY)],
            ['bottom', clamp(pad - bw / 2, EDGE_MARGIN, maxX), maxY],
            ['top', clamp(pad - bw / 2, EDGE_MARGIN, maxX), safeTop],
        ];
        let bestScore = Infinity;
        for (const [pos, cx, cy] of fallbackSpots) {
            const anchorPenalty = overlapArea(cx, cy, bw, bh, anchorRect) * 10;
            const obstaclePenalty = obstacles.reduce((sum, obs) => sum + overlapArea(cx, cy, bw, bh, obs), 0);
            const score = anchorPenalty + obstaclePenalty;
            if (score < bestScore) {
                bestScore = score;
                picked = [pos, cx, cy];
            }
        }
    }
    const [pos, x, y] = picked || ['bottom', EDGE_MARGIN, safeTop];
    return { pos, left: Math.round(x), top: Math.round(y), safeTop: Math.round(safeTop), safeBottom: Math.round(safeBottom) };
}

function collectOccupiedRects(vw, vh) {
    if (vw > NARROW_VIEWPORT_MAX || typeof document === 'undefined') return [];
    const seen = new Set();
    const rects = [];
    for (const selector of NARROW_OBSTRUCTION_SELECTORS) {
        for (const node of document.querySelectorAll(selector)) {
            if (!node || seen.has(node) || node.hidden || !node.isConnected) continue;
            seen.add(node);
            const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(node) : null;
            if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
            const r = node.getBoundingClientRect();
            if (!r || r.width <= 0 || r.height <= 0 || r.height >= vh * 0.5) continue;
            if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
            rects.push({
                left: Math.max(0, r.left),
                top: Math.max(0, r.top),
                right: Math.min(vw, r.right),
                bottom: Math.min(vh, r.bottom),
            });
        }
    }
    return rects;
}

/** Place the fixed card next to the anchor, clamped inside the safe viewport. */
function position(anchor) {
    if (!card || card.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const bw = card.offsetWidth;
    const bh = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const occupied = collectOccupiedRects(vw, vh);
    const { pos, left, top } = computeTourPlacement(rect, { width: bw, height: bh }, { width: vw, height: vh }, occupied);
    card.dataset.pos = pos;
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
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
    if (active && focusWasInside && !anyModalOpen()) {
        const target =
            returnFocus && returnFocus.isConnected && returnFocus !== document.body
                ? returnFocus
                : document.querySelector('#cn-main');
        target?.focus?.({ preventScroll: true });
    }
}

function poll() {
    if (!active) return;
    if (anyModalOpen()) {
        hide();
        return;
    }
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

function teardownTour() {
    if (!active) return;
    active = false;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = 0;
    window.removeEventListener('resize', reposition);
    window.removeEventListener('scroll', reposition, true);
    if (escUnregister) {
        escUnregister();
        escUnregister = null;
    }
    const focusWasInside = Boolean(card && card.contains(document.activeElement));
    hide();
    renderedStep = -1;
    renderedLocale = null;
    renderedAnchor = null;
    if (focusWasInside) {
        const target =
            returnFocus && returnFocus.isConnected && returnFocus !== document.body
                ? returnFocus
                : document.querySelector('#cn-main');
        target?.focus?.({ preventScroll: true });
    }
    returnFocus = null;
    activeTourKey = null;
}

/** Lifecycle cleanup (route/unmount/session): never records the tour as done. */
function stop() {
    startController?.abort();
    startController = null;
    teardownTour();
}

/** User-driven skip/done: records `toured` for the active (domainId, userId). */
function finish() {
    if (!active) return;
    const key = activeTourKey || currentTourKey();
    if (key) storage.set(key, '1');
    teardownTour();
}

function reposition() {
    if (!active || !card || card.hidden || anyModalOpen()) return;
    const anchor = document.querySelector(STEPS[stepIndex]?.selector || '');
    if (anchor) position(anchor);
}

function begin(tourKey = currentTourKey()) {
    active = true;
    activeTourKey = tourKey;
    stepIndex = 0;
    renderedStep = -1;
    renderedLocale = null;
    renderedAnchor = null;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ensureHost();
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
    const tourKey = currentTourKey();
    if (!tourKey || hasToured(tourKey)) return;
    startController?.abort();
    const controller = new AbortController();
    startController = controller;
    try {
        const data = await api('/submissions?page=1&pageSize=1', undefined, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        const total = Number(data?.total) || 0;
        if (items.length > 0 || total > 0) {
            storage.set(tourKey, '1'); // experienced account: never ask again
            return;
        }
    } catch {
        return; // offline / session hiccup / aborted start: do not nag
    } finally {
        if (startController === controller) startController = null;
    }
    if (controller.signal.aborted) return;
    begin(tourKey);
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
        stop,
        finish,
        isActive: () => active,
        dispose() {
            stop();
            renderedStep = -1;
            renderedLocale = null;
            renderedAnchor = null;
            returnFocus = null;
            window.removeEventListener(LOCALE_EVENT, onLocaleChange);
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
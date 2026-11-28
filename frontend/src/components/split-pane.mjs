import { el, storage } from '../core/dom.mjs';
import { t } from '../core/i18n.mjs';

/**
 * Persisted draggable split pane (research/06 idea 2, phase 03).
 *
 * Vanilla pointer-capture separator inserted between two grid panes:
 *   - role="separator", tabindex=0, arrow keys (Shift = coarse), Home/End,
 *     double-click resets to the default ratio;
 *   - ratio persisted under `codenavi.split` (additive codenavi.* key);
 *   - hidden at <=740px where the existing data-panel mobile tabs take over
 *     (anti-pattern 13) — the CSS media query switches .cn-workspace to
 *     display:block, the component just clears its inline grid columns.
 *
 * Styles are inline on purpose: styles/*.css is owned by phase 01, so this
 * component carries its own minimal styling via style.cssText (token vars).
 */

export const SPLIT_STORAGE_KEY = 'codenavi.split';

const SEPARATOR_WIDTH = 9;
const MOBILE_QUERY = '(max-width: 740px)';
const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;

function clampRatio(value, fallback) {
    const n = Number.parseFloat(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(MAX_RATIO, Math.max(MIN_RATIO, n));
}

export function createSplitPane({
    container,
    first,
    second,
    defaultRatio = 0.42,
    minFirst = 260,
    minSecond = 300,
    storageKey = SPLIT_STORAGE_KEY,
    onRatio,
} = {}) {
    if (!container || !first || !second) {
        throw new Error('createSplitPane requires container, first and second elements');
    }

    const separator = el('div', {
        class: 'cn-split-separator',
        role: 'separator',
        tabindex: '0',
        'aria-orientation': 'vertical',
        'aria-label': t(
            'Kéo hoặc dùng phím mũi tên để đổi tỉ lệ khung đề bài và khung soạn thảo',
            'Drag or use arrow keys to resize the statement and editor panes',
        ),
        'aria-valuemin': String(Math.round(MIN_RATIO * 100)),
        'aria-valuemax': String(Math.round(MAX_RATIO * 100)),
        'data-action': 'split-resize',
    });
    separator.style.cssText = [
        `width:${SEPARATOR_WIDTH}px`,
        'align-self:stretch',
        'margin:-6px 0',
        'cursor:col-resize',
        'position:relative',
        'touch-action:none',
        'border-radius:999px',
        'background:transparent',
        'border:0',
        'padding:0',
    ].join(';');

    const grip = el('div');
    grip.style.cssText = [
        'position:absolute',
        'left:3px',
        'top:50%',
        'transform:translateY(-50%)',
        'width:3px',
        'height:44px',
        'border-radius:999px',
        'background:var(--line)',
    ].join(';');
    separator.append(grip);
    separator.addEventListener('focus', () => {
        grip.style.background = 'var(--accent)';
    });
    separator.addEventListener('blur', () => {
        grip.style.background = 'var(--line)';
    });

    let ratio = clampRatio(storage.get(storageKey), defaultRatio);
    let dragging = false;
    let disposed = false;
    let raf = 0;
    let readyRaf = 0;

    const mq = window.matchMedia(MOBILE_QUERY);

    function metrics() {
        const cs = getComputedStyle(container);
        const rect = container.getBoundingClientRect();
        const padLeft = parseFloat(cs.paddingLeft) || 0;
        const padRight = parseFloat(cs.paddingRight) || 0;
        const gap = parseFloat(cs.columnGap || cs.gap) || 0;
        const avail = rect.width - padLeft - padRight - gap * 2 - SEPARATOR_WIDTH;
        return { avail: Math.max(120, avail), padLeft, rectLeft: rect.left };
    }

    function apply() {
        if (disposed) return;
        if (mq.matches) {
            // <=740px: existing data-panel tabs take over (anti-pattern 13).
            separator.hidden = true;
            container.style.gridTemplateColumns = '';
            return;
        }
        separator.hidden = false;
        const { avail } = metrics();
        const left = Math.min(Math.max(ratio * avail, minFirst), Math.max(minFirst, avail - minSecond));
        container.style.gridTemplateColumns = `${Math.round(left)}px ${SEPARATOR_WIDTH}px minmax(0, 1fr)`;
        separator.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
        // The layout.css `resize:horizontal` hack is superseded by this separator.
        first.style.resize = 'none';
    }

    function setRatio(next, persist = true) {
        ratio = clampRatio(next, defaultRatio);
        apply();
        if (persist) storage.set(storageKey, String(ratio));
        onRatio?.(ratio);
    }

    function onPointerDown(event) {
        if (disposed || mq.matches) return;
        dragging = true;
        separator.setPointerCapture?.(event.pointerId);
        event.preventDefault();
    }

    function onPointerMove(event) {
        if (!dragging || disposed || mq.matches) return;
        const { avail, padLeft, rectLeft } = metrics();
        setRatio((event.clientX - rectLeft - padLeft) / avail, false);
    }

    function onPointerEnd() {
        if (!dragging) return;
        dragging = false;
        storage.set(storageKey, String(ratio));
        onRatio?.(ratio);
    }

    function onKeyDown(event) {
        if (disposed || mq.matches) return;
        const step = event.shiftKey ? 0.08 : 0.02;
        if (event.key === 'ArrowLeft') {
            setRatio(ratio - step);
            event.preventDefault();
        } else if (event.key === 'ArrowRight') {
            setRatio(ratio + step);
            event.preventDefault();
        } else if (event.key === 'Home') {
            setRatio(MIN_RATIO);
            event.preventDefault();
        } else if (event.key === 'End') {
            setRatio(MAX_RATIO);
            event.preventDefault();
        }
    }

    function onDoubleClick() {
        if (disposed || mq.matches) return;
        setRatio(defaultRatio);
    }

    function onResize() {
        if (raf || disposed) return;
        raf = requestAnimationFrame(() => {
            raf = 0;
            apply();
        });
    }

    function onMqChange() {
        apply();
    }

    separator.addEventListener('pointerdown', onPointerDown);
    separator.addEventListener('pointermove', onPointerMove);
    separator.addEventListener('pointerup', onPointerEnd);
    separator.addEventListener('pointercancel', onPointerEnd);
    separator.addEventListener('keydown', onKeyDown);
    separator.addEventListener('dblclick', onDoubleClick);
    window.addEventListener('resize', onResize);
    mq.addEventListener('change', onMqChange);

    container.insertBefore(separator, second);
    apply();
    readyRaf = requestAnimationFrame(apply);

    return {
        separator,
        getRatio: () => ratio,
        setRatio,
        dispose() {
            if (disposed) return;
            disposed = true;
            window.removeEventListener('resize', onResize);
            mq.removeEventListener('change', onMqChange);
            if (raf) cancelAnimationFrame(raf);
            if (readyRaf) cancelAnimationFrame(readyRaf);
            container.style.gridTemplateColumns = '';
            separator.remove();
        },
    };
}

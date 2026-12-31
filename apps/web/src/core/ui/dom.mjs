import { stringifyJson, starGlyphs, isTerminalLifecycle } from '../state/state.mjs';
import { readStorageValue, writeStorageValue, removeStorageValue } from '../state/draft-store.mjs';
import { t, getLocale } from '../i18n/i18n.mjs';
import { el } from './element.mjs';

// Phase 01 / BUG-UI-20: el()/svgEl() live in ./element.mjs (leaf, zero imports)
// and markdown() in ./markdown.mjs. Both are re-exported below, so existing
// `import { el, markdown, ... } from 'core/ui/dom.mjs'` call sites keep working
// with the exact same names and signatures.
export { el, svgEl, SVG_NS } from './element.mjs';
export { markdown, MARKDOWN_ALLOWED } from './markdown.mjs';

export const storage = {
    get: (key) => readStorageValue(key),
    set: (key, value) => writeStorageValue(key, value),
    remove: (key) => removeStorageValue(key),
};

export const button = (text, action, primary = false) =>
    el('button', {
        type: 'button',
        class: `cn-button${primary ? ' primary' : ''}`,
        text,
        onclick: action,
    });

export const pre = (value) =>
    el('pre', {
        class: 'cn-pre',
        text: typeof value === 'string' ? value : stringifyJson(value, 2),
    });

export function select(options, value, label) {
    return el(
        'select',
        { class: 'cn-select', 'aria-label': label },
        options.map(([key, text]) => el('option', { value: key, text, selected: key === value })),
    );
}

export function empty(title, description, action = null) {
    const actions = action
        ? el('div', { class: 'cn-empty-actions' }, Array.isArray(action) ? action : [action])
        : null;
    return el('div', { class: 'cn-empty' }, [
        el('h2', { text: title }),
        el('p', { text: description }),
        actions,
    ]);
}

export function tags(values) {
    return el(
        'div',
        { class: 'cn-tags' },
        values.map((x) => el('span', { class: 'cn-tag', text: x })),
    );
}

export function difficulty(v) {
    return el('span', {
        class: `cn-difficulty ${v}`,
        text:
            {
                easy: t('Cơ bản', 'Easy'),
                medium: t('Trung bình', 'Medium'),
                hard: t('Nâng cao', 'Hard'),
            }[v] || v,
    });
}

export function showTable(headers, rows, hiddenColumns = []) {
    return el('div', { class: 'cn-table-wrap' }, [
        el('table', { class: 'cn-table' }, [
            el('thead', {}, [
                el(
                    'tr',
                    {},
                    headers.map((h, i) =>
                        el('th', {
                            text: h,
                            scope: 'col',
                            class: hiddenColumns.includes(i) ? 'cn-desktop-only' : '',
                        }),
                    ),
                ),
            ]),
            el('tbody', {}, rows),
        ]),
    ]);
}

/** Sticky global notice (errors). Now dismissible via a close button (S3). */
export function notice(message, error = false) {
    const n = document.querySelector('#cn-notice');
    if (!n) return;
    n.replaceChildren();
    if (!message) {
        n.hidden = true;
        return;
    }
    n.classList.toggle('error', !!error);
    n.setAttribute('role', error ? 'alert' : 'status');
    n.setAttribute('aria-live', error ? 'assertive' : 'polite');
    n.hidden = false;
    n.append(
        el('span', { class: 'cn-notice-text', text: message }),
        el('button', {
            type: 'button',
            class: 'cn-notice-close',
            text: '✕',
            'aria-label': t('Đóng thông báo', 'Dismiss notification'),
            onclick: () => {
                n.hidden = true;
                n.replaceChildren();
            },
        }),
    );
}

const TOAST_LIMIT = 3;
const TOAST_TIMEOUT = 4000;

/** Transient toast (success/info), aria-live polite, max 3 stacked, auto-dismiss (S3/D7). */
export function toast(message, { kind = 'info', timeout = TOAST_TIMEOUT } = {}) {
    let stack = document.querySelector('#cn-toasts');
    if (!stack) {
        stack = el('div', {
            id: 'cn-toasts',
            class: 'cn-toasts',
            role: 'status',
            'aria-live': 'polite',
        });
        // Mount inside the .cn-app shell so theme tokens (var(--panel) etc.) resolve.
        (document.querySelector('#codenavi') || document.body).append(stack);
    }
    while (stack.children.length >= TOAST_LIMIT) stack.firstElementChild?.remove();
    const toastController = new AbortController();
    const isError = kind === 'error';
    const item = el('div', {
        class: `cn-toast ${kind}`,
        ...(isError ? { role: 'alert', 'aria-live': 'assertive' } : {}),
        text: message,
    });
    let timer = null;
    const clearTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };
    const dismiss = () => {
        clearTimer();
        toastController.abort();
        if (item.isConnected !== false) item.remove();
    };
    item.append(
        el('button', {
            type: 'button',
            class: 'cn-toast-close',
            text: '✕',
            'aria-label': t('Đóng thông báo', 'Dismiss notification'),
            onclick: dismiss,
        }),
    );
    stack.append(item);
    if (timeout > 0) {
        let remaining = timeout;
        let startedAt = 0;
        let hovered = false;
        let focused = false;
        const startTimer = () => {
            if (timer !== null || toastController.signal.aborted) return;
            if (remaining <= 0) {
                dismiss();
                return;
            }
            startedAt = Date.now();
            timer = setTimeout(() => {
                timer = null;
                dismiss();
            }, remaining);
        };
        const pauseTimer = () => {
            if (timer === null) return;
            clearTimer();
            remaining = Math.max(0, remaining - (Date.now() - startedAt));
        };
        const resumeTimer = () => {
            if (hovered || focused || item.isConnected === false || toastController.signal.aborted) return;
            startTimer();
        };
        startTimer();
        item.addEventListener('pointerenter', () => {
            hovered = true;
            pauseTimer();
        }, { signal: toastController.signal });
        item.addEventListener('pointerleave', () => {
            hovered = false;
            resumeTimer();
        }, { signal: toastController.signal });
        item.addEventListener('focusin', () => {
            focused = true;
            pauseTimer();
        }, { signal: toastController.signal });
        item.addEventListener('focusout', (event) => {
            if (event?.relatedTarget && typeof item.contains === 'function' && item.contains(event.relatedTarget)) {
                return;
            }
            focused = false;
            resumeTimer();
        }, { signal: toastController.signal });
    }
    return item;
}

/** D1: locale-aware timestamp, Asia/Ho_Chi_Minh timezone. */
export function formatDateTime(value) {
    if (value === null || value === undefined || value === '') return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat(getLocale() === 'en' ? 'en-US' : 'vi-VN', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
    }).format(date);
}

/** D2: verdict pill incl. ungraded custom-run and failed_infra labels, mapped through t(). */
export function verdictBadge(record) {
    const r = record || {};
    if (r.lifecycle === 'failed_infra') {
        return el('span', {
            class: 'cn-verdict SE',
            'data-infra-error': 'true',
            text: t('Lỗi hạ tầng', 'Infrastructure error'),
        });
    }
    const ungraded =
        r.purpose === 'run' && r.runKind === 'custom' && r.verdict == null && r.executionStatus === 'completed';
    const isPending = !ungraded && !r.verdict && r.lifecycle && !isTerminalLifecycle(r.lifecycle);
    const lifecycleText =
        r.lifecycle === 'cancelled' || r.lifecycle === 'canceled'
            ? t('Đã hủy', 'Canceled')
            : r.lifecycle || '';
    return el('span', {
        class: `cn-verdict ${r.verdict || ''}${isPending ? ' is-pending' : ''}`,
        text: ungraded
            ? t('Đã chạy, chưa chấm', 'Completed, ungraded')
            : `${r.verdict || lifecycleText}${r.stars ? ` ${starGlyphs(r.stars)}` : ''}`,
    });
}

/** D3 + A15: pagination bar with labelled prev/next + numbered page pills (Stitch v2). */
export function pagination({ page, pages, total, onGo }) {
    const prev = button('←', () => onGo?.(page - 1));
    prev.disabled = page <= 1;
    prev.setAttribute('aria-label', t('Trang trước', 'Previous page'));
    const next = button('→', () => onGo?.(page + 1));
    next.disabled = page >= pages;
    next.setAttribute('aria-label', t('Trang sau', 'Next page'));
    const pageButtons = [];
    if (pages > 1) {
        const start = Math.max(1, page - 2);
        const end = Math.min(pages, start + 4);
        const realStart = Math.max(1, end - 4);
        for (let p = realStart; p <= end; p++) {
            const isCurrent = p === page;
            const b = el('button', {
                type: 'button',
                class: `cn-page-btn${isCurrent ? ' is-current' : ''}`,
                text: String(p),
                'aria-label': t(`Trang ${p}`, `Page ${p}`),
                ...(isCurrent ? { 'aria-current': 'page' } : {}),
                onclick: () => {
                    if (!isCurrent) onGo?.(p);
                },
            });
            pageButtons.push(b);
        }
    }
    return el('div', { class: 'cn-pagination' }, [
        el('span', {
            text: t(`${total} mục · Trang ${page}/${pages}`, `${total} items · Page ${page}/${pages}`),
        }),
        el('div', { class: 'cn-pagination-controls' }, [prev, ...pageButtons, next]),
    ]);
}

/** D4: custom-run stdout/result output blocks with truncation note. */
export function runOutputBlock(runOutput) {
    const block = el('div', { class: 'cn-run-output' });
    for (const [key, label] of [
        ['stdout', t('Nội dung stdout', 'Standard output')],
        ['result', t('Giá trị trả về', 'Returned value')],
    ]) {
        const output = runOutput?.[key];
        if (!output || typeof output.text !== 'string') continue;
        block.append(el('h3', { text: label }), pre(output.text));
        if (output.truncated) {
            block.append(
                el('small', {
                    text: t(
                        `Đang hiển thị một phần của ${output.bytes} byte đầu ra.`,
                        `Showing part of ${output.bytes} output bytes.`,
                    ),
                }),
            );
        }
    }
    return block;
}

/** D5: set aria-current="page" on the matching shell nav link, clear the rest. */
export function setActiveNav(key) { let active;
    document.querySelectorAll('.cn-nav a[data-nav]').forEach((a) => {
        if (key && a.getAttribute('data-nav') === key) { a.setAttribute('aria-current', 'page'); active = a; }
        else a.removeAttribute('aria-current');
    });
    // Move only the navigation rail, leaving route scroll restoration intact.
    const rail = active?.parentElement;
    if (!rail || rail.scrollWidth <= rail.clientWidth) return;
    const item = active.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right) rail.scrollLeft += item.left - bounds.left - (rail.clientWidth - item.width) / 2;
}

/** D10: loading placeholder for view-level loading states. */
export function loadingBlock() {
    return el('div', { class: 'cn-loading', role: 'status', text: t('Đang tải…', 'Loading…') });
}

/** D10: skeleton placeholder; kind is 'block' | 'list' | 'table'. */
export function skeleton(kind = 'block') {
    const rows = kind === 'table' ? 5 : kind === 'list' ? 4 : 3;
    return el(
        'div',
        { class: `cn-skeleton cn-skeleton-${kind}` },
        [
            el('span', {
                class: 'cn-sr-only',
                role: 'status',
                'aria-live': 'polite',
                text: t('Đang tải…', 'Loading…'),
            }),
            ...Array.from({ length: rows }, () => el('div', { class: 'cn-skeleton-row', 'aria-hidden': 'true' })),
        ],
    );
}

let uidCounter = 0;

/**
 * Cross-context unique id. crypto.randomUUID is unavailable on non-secure
 * origins (plain HTTP LAN hosts), so fall back to getRandomValues and finally
 * to a timestamp/counter/random string that never throws.
 */
export function uid(prefix = 'cn', cryptoSource = globalThis.crypto) {
    let value = '';
    try {
        if (cryptoSource && typeof cryptoSource.randomUUID === 'function') {
            value = String(cryptoSource.randomUUID());
        } else if (cryptoSource && typeof cryptoSource.getRandomValues === 'function') {
            const bytes = cryptoSource.getRandomValues(new Uint8Array(16));
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            value = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        }
    } catch {
        value = '';
    }
    if (!value) {
        uidCounter = (uidCounter + 1) % 0xffffff;
        value = `${Date.now().toString(36)}-${uidCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return prefix ? `${prefix}-${value}` : value;
}

/** Label+input pair wired by id (from the author-view pattern). Returns [label, input]. */
export function field(label, input) {
    const id = uid('cn-field');
    input.id = id;
    return [el('label', { htmlFor: id, text: label }), input];
}

/** L1 idiom: interval that clears itself once `scope` leaves the DOM or `signal` aborts. Returns a stop handle. */
export function selfCleaningInterval(fn, ms, scope, { signal } = {}) {
    if (signal?.aborted) return () => {};
    let stopped = false;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        signal?.removeEventListener?.('abort', stop);
    };
    const timer = setInterval(() => {
        if (stopped || signal?.aborted || !scope || !scope.isConnected) {
            stop();
            return;
        }
        fn();
    }, ms);
    signal?.addEventListener?.('abort', stop, { once: true });
    return stop;
}

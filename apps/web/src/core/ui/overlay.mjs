// Shared modal/overlay helpers (palette, shortcut map, tour, drawer/contest).
// Keeps Tab/Shift+Tab inside the dialog root, makes the app shell inert while
// a modal layer is open, and locks background scroll through `body.cn-modal-open`.
// Helpers restore only what they changed; callers keep owning Escape handling
// and focus restoration.

const MODAL_BODY_CLASS = 'cn-modal-open';

export const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    'summary',
    'audio[controls]',
    'video[controls]',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

function computedStyleReader(node) {
    const view = node?.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === 'function') {
        return (target) => view.getComputedStyle(target);
    }
    if (typeof globalThis.getComputedStyle === 'function') {
        return (target) => globalThis.getComputedStyle(target);
    }
    return null;
}

function isStyleHidden(node) {
    const getStyle = computedStyleReader(node);
    if (!getStyle) return false;
    for (let current = node; current; current = current.parentElement || null) {
        let style;
        try {
            style = getStyle(current);
        } catch {
            continue;
        }
        if (!style) continue;
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
            return true;
        }
    }
    return false;
}

function isFocusable(node) {
    if (!node || node.disabled || node.hidden) return false;
    if (node.inert === true) return false;
    if (typeof node.getAttribute === 'function') {
        if (node.getAttribute('aria-hidden') === 'true') return false;
        if (node.getAttribute('tabindex') === '-1') return false;
        if (node.getAttribute('contenteditable') === 'false') return false;
        const inertAttr = node.getAttribute('inert');
        if (inertAttr !== null && inertAttr !== undefined) return false;
    }
    if (typeof node.checkVisibility === 'function') {
        try {
            if (node.checkVisibility() === false) return false;
        } catch {}
    }
    if (typeof node.closest === 'function') {
        if (node.closest('[hidden]')) return false;
        if (node.closest('[inert]')) return false;
        if (node.closest('[aria-hidden="true"]')) return false;
    }
    if (isStyleHidden(node)) return false;
    return true;
}

/** Focusable descendants of root in DOM order. */
export function focusableWithin(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

/** Pure wrap-around helper: next focus index when tabbing through `count` items. */
export function nextFocusIndex(count, currentIndex, backwards = false) {
    if (!Number.isFinite(count) || count <= 0) return -1;
    if (currentIndex < 0 || currentIndex >= count) return backwards ? count - 1 : 0;
    return backwards ? (currentIndex - 1 + count) % count : (currentIndex + 1) % count;
}

/**
 * Create a Tab trap for `root`.
 * - scope: 'document' (default for true modals) catches Tab even if focus
 *   escaped to body; 'root' only traps while focus is inside the root (used
 *   for the non-modal onboarding bubble).
 */
export function createFocusTrap(root, { scope = 'document' } = {}) {
    let active = false;
    let listenerTarget = null;

    const onKeydown = (event) => {
        if (!active || event.key !== 'Tab' || event.defaultPrevented) return;
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const items = focusableWithin(root);
        if (!items.length) {
            if (root && typeof root.focus === 'function') {
                event.preventDefault();
                root.focus({ preventScroll: true });
            }
            return;
        }
        const doc = (root && root.ownerDocument) || (typeof document !== 'undefined' ? document : null);
        const current = doc ? doc.activeElement : null;
        const idx = items.indexOf(current);
        const first = items[0];
        const last = items[items.length - 1];
        if (idx === -1) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus({ preventScroll: true });
            return;
        }
        const next = nextFocusIndex(items.length, idx, event.shiftKey);
        if (event.shiftKey ? idx === 0 : idx === items.length - 1) {
            event.preventDefault();
            items[next].focus({ preventScroll: true });
        }
    };

    return {
        activate() {
            if (active) return;
            active = true;
            if (scope === 'root') {
                listenerTarget = root;
            } else {
                listenerTarget = (root && root.ownerDocument) || (typeof document !== 'undefined' ? document : null);
            }
            listenerTarget?.addEventListener('keydown', onKeydown);
        },
        deactivate() {
            if (!active) return;
            active = false;
            listenerTarget?.removeEventListener('keydown', onKeydown);
            listenerTarget = null;
        },
        isActive: () => active,
        handleKeydown: onKeydown,
    };
}

function shouldInertNode(node, host, overlayRoot) {
    if (!node) return false;
    if (node === host || node === overlayRoot) return false;
    if (node.id === 'cn-toasts') return false;
    if (node.tagName === 'SCRIPT') return false;
    return true;
}

/**
 * Make the rest of the app shell inert while an overlay owned by `host` is open.
 * Mirrors the contest modal/pattern drawer: when #cn-overlay-root sits inside
 * #codenavi, every sibling app-shell child is inerted (overlay root, toasts and
 * scripts excluded); otherwise the app root itself is inerted, with the body as
 * a fallback. Prior inert state is saved and restored idempotently.
 * @returns {{ restore: () => void }}
 */
export function setBackgroundInert(host = null) {
    const doc = host?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return { restore() {} };
    const overlayRoot = typeof doc.querySelector === 'function' ? doc.querySelector('#cn-overlay-root') : null;
    const app = typeof doc.querySelector === 'function' ? doc.querySelector('#codenavi') : null;
    const targets = [];
    if (app && overlayRoot && typeof app.contains === 'function' && app.contains(overlayRoot)) {
        for (const node of Array.from(app.children || [])) {
            if (shouldInertNode(node, host, overlayRoot)) targets.push(node);
        }
    } else if (app) {
        if (shouldInertNode(app, host, overlayRoot)) targets.push(app);
    } else if (doc.body) {
        const root = overlayRoot || doc.body;
        for (const node of Array.from(doc.body.children || [])) {
            if (shouldInertNode(node, host, root)) targets.push(node);
        }
    }
    const entries = [];
    for (const node of targets) {
        entries.push({ node, wasInert: Boolean(node.inert) });
        node.inert = true;
    }
    let restored = false;
    return {
        restore() {
            if (restored) return;
            restored = true;
            for (const { node, wasInert } of entries) {
                node.inert = wasInert;
                if (
                    !wasInert &&
                    typeof node.removeAttribute === 'function' &&
                    typeof node.hasAttribute === 'function' &&
                    node.hasAttribute('inert')
                ) {
                    node.removeAttribute('inert');
                }
            }
            entries.length = 0;
        },
    };
}

/**
 * Lock background scroll with body.cn-modal-open, remembering whether the body
 * was already locked by another layer so restore is safe and idempotent.
 * @returns {{ restore: () => void }}
 */
export function lockBackgroundScroll(body = null) {
    const target = body || (typeof document !== 'undefined' ? document.body : null);
    if (!target || !target.classList) return { restore() {} };
    const wasLocked = target.classList.contains(MODAL_BODY_CLASS);
    target.classList.add(MODAL_BODY_CLASS);
    let restored = false;
    return {
        restore() {
            if (restored) return;
            restored = true;
            if (!wasLocked) target.classList.remove(MODAL_BODY_CLASS);
        },
    };
}

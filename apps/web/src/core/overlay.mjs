// Shared modal/overlay focus-trap helpers (palette, shortcut map, tour).
// Keeps Tab/Shift+Tab inside the dialog root and restores nothing on its own:
// callers keep owning Escape handling and focus restoration.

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
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

function isFocusable(node) {
    if (!node || node.disabled || node.hidden) return false;
    if (typeof node.getAttribute === 'function') {
        if (node.getAttribute('aria-hidden') === 'true') return false;
        if (node.getAttribute('tabindex') === '-1') return false;
    }
    if (typeof node.closest === 'function' && node.closest('[hidden]')) return false;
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

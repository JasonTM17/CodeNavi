// Reusable phone bottom sheet for the System Design game studio.
// Mounted inside the level section / token scope (never document.body); reuses
// the shared focus trap and background scroll lock from core/ui/overlay.mjs.
import { el } from '../../core/ui/dom.mjs';
import { createFocusTrap, lockBackgroundScroll } from '../../core/ui/overlay.mjs';

/**
 * Create one phone sheet. Callers move their existing panel DOM into `body`
 * before `open()` and restore it in `onClose`, so selectors and handlers keep
 * working without cloning.
 */
export function createPhoneSheet({
    id,
    title = '',
    closeLabel = 'Đóng',
    className = '',
    onClose = null,
} = {}) {
    const titleId = `${id}-title`;
    const titleEl = el('h2', { class: 'cn-phone-sheet-title', id: titleId, text: title });
    const closeBtn = el('button', {
        type: 'button',
        class: 'cn-phone-sheet-close',
        'aria-label': closeLabel,
        text: '×',
        onclick: () => close(),
    });
    const body = el('div', { class: 'cn-phone-sheet-body' });
    const dialog = el('div', {
        class: `cn-phone-sheet${className ? ` ${className}` : ''}`,
        id,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        tabindex: '-1',
    }, [
        el('div', { class: 'cn-phone-sheet-head' }, [titleEl, closeBtn]),
        body,
    ]);
    const backdrop = el('div', {
        class: 'cn-phone-sheet-backdrop',
        'aria-hidden': 'true',
        onclick: () => close(),
    });
    const root = el('div', { class: 'cn-phone-sheet-overlay', hidden: true }, [backdrop, dialog]);
    const trap = createFocusTrap(dialog, { scope: 'document' });
    let openState = false;
    let scrollLock = null;
    let lastFocus = null;
    let inertEntries = [];

    // Inert every ancestor sibling that does not contain this sheet so keyboard
    // focus and screen-reader virtual cursor stay inside the modal dialog while
    // the topbar, board, action bar and other sheets behind it are blocked.
    function inertBackground() {
        if (typeof document === 'undefined' || !root.parentElement) return [];
        const entries = [];
        let current = root;
        while (current && current.parentElement) {
            const parent = current.parentElement;
            for (const child of Array.from(parent.children || [])) {
                if (child === current) continue;
                if (child.id === 'cn-toasts' || child.id === 'cn-overlay-root') continue;
                const tag = child.tagName;
                if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') continue;
                entries.push({ node: child, wasInert: Boolean(child.inert) });
            }
            current = parent;
            if (current === document.body || current === document.documentElement) break;
        }
        for (const entry of entries) entry.node.inert = true;
        return entries;
    }

    function restoreBackground() {
        for (const { node, wasInert } of inertEntries) {
            node.inert = wasInert;
            if (!wasInert && typeof node.removeAttribute === 'function' && node.hasAttribute('inert')) {
                node.removeAttribute('inert');
            }
        }
        inertEntries = [];
    }

    function onKeydown(event) {
        if (!openState) return;
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
    }

    function focusTargetFor(preferred) {
        if (preferred && typeof preferred.focus === 'function') return preferred;
        const inBody = body.querySelector('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])');
        return inBody || closeBtn;
    }

    function open({ opener = null, focus = null } = {}) {
        if (openState) return;
        openState = true;
        lastFocus = opener || (typeof document !== 'undefined' ? document.activeElement : null);
        root.hidden = false;
        root.classList.add('is-open');
        body.scrollTop = 0;
        inertEntries = inertBackground();
        trap.activate();
        scrollLock = lockBackgroundScroll();
        document.addEventListener('keydown', onKeydown, true);
        focusTargetFor(focus)?.focus({ preventScroll: true });
    }

    function close({ restoreFocus = true } = {}) {
        if (!openState) return;
        openState = false;
        root.classList.remove('is-open');
        root.hidden = true;
        document.removeEventListener('keydown', onKeydown, true);
        trap.deactivate();
        restoreBackground();
        scrollLock?.restore();
        scrollLock = null;
        const target = lastFocus;
        lastFocus = null;
        onClose?.();
        if (restoreFocus && target && target.isConnected && typeof target.focus === 'function') {
            target.focus({ preventScroll: true });
        }
    }

    return {
        root,
        dialog,
        body,
        open,
        close,
        isOpen: () => openState,
        setTitle(text) {
            titleEl.textContent = text;
        },
        setCloseLabel(text) {
            closeBtn.setAttribute('aria-label', text);
        },
        dispose() {
            close({ restoreFocus: false });
        },
    };
}

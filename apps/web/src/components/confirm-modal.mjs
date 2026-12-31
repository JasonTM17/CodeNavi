/**
 * Shared confirm dialog (BUG-UI-12) — replaces native `window.confirm()`.
 *
 * The native browser prompt ignores the dark theme (bright white OS chrome),
 * is not keyboard/trap consistent with the rest of the app, and cannot be
 * styled. This component renders the same decision through the design system
 * inside `#cn-overlay-root`, reusing only classes that already ship CSS:
 * `cn-overlay` / `cn-backdrop` / `cn-modal` / `cn-modal-head` /
 * `cn-modal-title` / `cn-modal-close` (shell-auth.css), `cn-shortcuts-body`
 * (padded scrollable dialog body, shell-auth.css), `cn-form-actions`
 * (catalog-workspace.css) and the `cn-button` variants (primary/danger/ghost).
 *
 * Accessibility: `role="dialog"` + `aria-modal="true"` + `aria-labelledby`,
 * focus trapped, focus restored to the trigger, background inert, background
 * scroll locked, Escape and backdrop both cancel.
 *
 * Resolution: the returned Promise settles exactly once. `close()` after a
 * settlement is a no-op, and `dispose()` is safe at any point (an unresolved
 * dialog resolves `false` so awaiting callers never hang).
 */
import { el } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';

const CONFIRM_MODAL_KIND = 'confirm';
let confirmSeq = 0;

const trimText = (value) => String(value ?? '').trim();

/** Pure copy resolution (no DOM) so defaults stay unit-testable. */
export function describeConfirm({ title, body, confirmLabel, cancelLabel, danger = false } = {}) {
    return {
        title: trimText(title) || t('Xác nhận', 'Confirm'),
        body: trimText(body),
        confirmLabel: trimText(confirmLabel) || t('Đồng ý', 'OK'),
        cancelLabel: trimText(cancelLabel) || t('Hủy', 'Cancel'),
        danger: Boolean(danger),
    };
}

/**
 * Create (but do not mount) the confirm dialog.
 * @param {object} [options]
 * @param {string} [options.title] dialog heading
 * @param {string} [options.body] question text
 * @param {string} [options.confirmLabel] primary action label
 * @param {string} [options.cancelLabel] cancel action label
 * @param {boolean} [options.danger] destructive styling for the primary action
 * @param {HTMLElement|null} [options.returnFocusTo] trigger to refocus on close
 * @param {Document|null} [options.documentRef]
 */
export function createConfirmModal({
    title,
    body,
    confirmLabel,
    cancelLabel,
    danger = false,
    returnFocusTo = null,
    documentRef = typeof document !== 'undefined' ? document : null,
} = {}) {
    const copy = describeConfirm({ title, body, confirmLabel, cancelLabel, danger });
    const doc = documentRef || (typeof document !== 'undefined' ? document : null);
    confirmSeq += 1;
    const titleId = `cn-confirm-title-${confirmSeq}`;
    const bodyId = `cn-confirm-body-${confirmSeq}`;
    let open = false;
    let disposed = false;
    let settled = false;
    let previousFocus = null;
    let restoreInert = null;
    let restoreScroll = null;
    let focusTrap = null;
    let resolveResult = () => {};
    const result = new Promise((resolve) => { resolveResult = resolve; });

    const cancelBtn = el('button', {
        type: 'button',
        class: 'cn-button ghost',
        text: copy.cancelLabel,
        onclick: () => close(false),
    });
    const confirmBtn = el('button', {
        type: 'button',
        class: copy.danger ? 'cn-button danger' : 'cn-button primary',
        text: copy.confirmLabel,
        onclick: () => close(true),
    });
    const dialogProps = {
        class: 'cn-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        tabindex: '-1',
    };
    if (copy.body) dialogProps['aria-describedby'] = bodyId;
    const dialog = el('div', dialogProps, [
        el('div', { class: 'cn-modal-head' }, [
            el('h2', { class: 'cn-modal-title', id: titleId, text: copy.title }),
            el('button', {
                type: 'button',
                class: 'cn-modal-close',
                text: '✕',
                'aria-label': t('Đóng hộp thoại', 'Close dialog'),
                onclick: () => close(false),
            }),
        ]),
        el('div', { class: 'cn-shortcuts-body' }, [
            copy.body ? el('p', { id: bodyId, text: copy.body }) : null,
            el('div', { class: 'cn-form-actions' }, [cancelBtn, confirmBtn]),
        ]),
    ]);
    const backdrop = el('div', {
        class: 'cn-backdrop',
        onclick: (event) => { if (event?.target === backdrop) close(false); },
    });
    const element = el('div', {
        class: 'cn-overlay',
        onclick: (event) => { if (event?.target === element) close(false); },
    }, [backdrop, dialog]);

    function settle(outcome) {
        if (settled) return false;
        settled = true;
        resolveResult(Boolean(outcome));
        return true;
    }

    function close(outcome = false) {
        settle(outcome);
        if (!open) return result;
        open = false;
        const focusTarget = returnFocusTo || previousFocus;
        setModal(CONFIRM_MODAL_KIND, false);
        doc?.removeEventListener?.('keydown', onKeydown, { capture: true });
        focusTrap?.deactivate();
        focusTrap = null;
        restoreInert?.restore?.();
        restoreInert = null;
        restoreScroll?.restore?.();
        restoreScroll = null;
        focusTarget?.focus?.({ preventScroll: true });
        // Unmount on close as well as dispose: a consumer that resolves through
        // close() must never leave a fixed, full-viewport overlay behind.
        element.remove?.();
        return result;
    }

    function onKeydown(event) {
        if (!open || event?.key !== 'Escape') return;
        event.preventDefault?.();
        event.stopPropagation?.();
        close(false);
    }

    function openDialog() {
        if (open || disposed || settled) return result;
        open = true;
        previousFocus = returnFocusTo || (doc ? doc.activeElement : null);
        const host = doc?.querySelector?.('#cn-overlay-root') || doc?.body || null;
        if (host && element.parentElement !== host) host.append?.(element);
        setModal(CONFIRM_MODAL_KIND, true);
        restoreInert = setBackgroundInert(element);
        restoreScroll = lockBackgroundScroll(doc?.body ?? null);
        focusTrap = createFocusTrap(dialog, { scope: 'document' });
        focusTrap.activate();
        doc?.addEventListener?.('keydown', onKeydown, { capture: true });
        (copy.danger ? cancelBtn : confirmBtn).focus?.({ preventScroll: true });
        return result;
    }

    function dispose() {
        if (disposed) return;
        close(false);
        disposed = true;
        element.remove?.();
    }

    return {
        element,
        dialog,
        confirmButton: confirmBtn,
        cancelButton: cancelBtn,
        copy,
        open: openDialog,
        close,
        isOpen: () => open,
        dispose,
    };
}

/**
 * One-shot helper: mount, await the user's decision, then remove the dialog.
 * @returns {Promise<boolean>} `true` only when the user confirms.
 */
export function confirmAction(options = {}) {
    const doc = options.documentRef || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return Promise.resolve(false);
    const modal = createConfirmModal(options);
    return modal.open().then((confirmed) => {
        modal.dispose();
        return confirmed;
    });
}

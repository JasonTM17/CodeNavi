/**
 * Single-slot confirm gate (BUG-UI-12) for views that mount a dialog into the
 * global `#cn-overlay-root`: because the overlay lives outside the view's DOM,
 * the view must own the dialog explicitly or it survives the route change.
 *
 * - `ask()` closes any previous dialog, opens one, and resolves `false` as soon
 *   as the dialog is disposed (teardown) instead of hanging the caller.
 * - `dispose()` closes the pending dialog; call it from the view's teardown.
 */
import { createConfirmModal } from '../../components/confirm-modal.mjs';

export function createConfirmGate({ documentRef = globalThis.document } = {}) {
    let pending = null;
    const close = () => {
        const modal = pending;
        pending = null;
        modal?.dispose();
    };
    return {
        async ask(options = {}) {
            close();
            const modal = createConfirmModal({ ...options, documentRef });
            pending = modal;
            try {
                return await modal.open();
            } finally {
                if (pending === modal) pending = null;
                modal.dispose();
            }
        },
        dispose: close,
        isOpen: () => pending !== null,
    };
}

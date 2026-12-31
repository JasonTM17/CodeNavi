/**
 * Accessible `409 DRAFT_CONFLICT` recovery modal (RD-04 / BR-03).
 *
 * Two honest choices for the learner:
 *  - "Giữ bản máy chủ"   → adopt `serverVersion` (and the server code) locally;
 *  - "Ghi đè bằng bản đang soạn" → one retry with `baseVersion = serverVersion`.
 *
 * Security (RT-DEEP-07): `serverCode` is rendered strictly through
 * `el('pre', { text: serverCode })`. Zero `innerHTML` / string-to-HTML sinks:
 * a hostile server payload is inert text, never markup.
 *
 * Accessibility: `role="dialog"` + `aria-modal="true"`, focus trapped with
 * `createFocusTrap`, background inert, background scroll locked, Escape/backdrop
 * cancel, and focus returned to the trigger on close.
 */
import { el } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';

function previewCode(code, maxLines = 12) {
    const text = String(code ?? '');
    const lines = text.split(/\r?\n/);
    if (lines.length <= maxLines) return text;
    return `${lines.slice(0, maxLines).join('\n')}\n…`;
}

/** Pure descriptive strings so the modal body is testable without a DOM. */
export function describeDraftConflict({ serverVersion = 0, updatedAt = null, deleted = false } = {}) {
    return {
        title: t('Bản nháp đã thay đổi trên máy chủ', 'This draft changed on the server'),
        body: deleted
            ? t(
                'Bản nháp trên máy chủ đã bị xóa. Bạn chỉ có thể ghi đè bằng bản đang soạn.',
                'The server draft was deleted. You can only overwrite it with your local copy.',
            )
            : t(
                `Máy chủ đang giữ phiên bản ${serverVersion}. Chọn cách hợp nhất để tiếp tục.`,
                `The server holds version ${serverVersion}. Choose how to merge before continuing.`,
            ),
        serverLabel: t('Bản máy chủ', 'Server draft'),
        localLabel: t('Bản đang soạn', 'Your draft'),
        keepLabel: t('Giữ bản máy chủ', 'Keep server draft'),
        overwriteLabel: t('Ghi đè bằng bản đang soạn', 'Overwrite with my draft'),
        cancelLabel: t('Để sau', ' Decide later'),
        version: Number(serverVersion) || 0,
        updatedAt,
    };
}

/**
 * Create (but do not mount) the conflict dialog.
 * @param {object} options
 * @param {number} options.serverVersion
 * @param {string} options.serverCode
 * @param {string} [options.localCode]
 * @param {boolean} [options.deleted]
 * @param {string|null} [options.updatedAt]
 * @param {() => void} [options.onKeepServer]
 * @param {() => void} [options.onOverwrite]
 * @param {() => void} [options.onCancel]
 * @param {HTMLElement|null} [options.returnFocusTo]
 */
export function createDraftConflictModal({
    serverVersion = 0,
    serverCode = '',
    localCode = '',
    deleted = false,
    updatedAt = null,
    onKeepServer = () => {},
    onOverwrite = () => {},
    onCancel = () => {},
    returnFocusTo = null,
    documentRef = typeof document !== 'undefined' ? document : null,
} = {}) {
    const copy = describeDraftConflict({ serverVersion, updatedAt, deleted });
    let open = false;
    let disposed = false;
    let restoreInert = null;
    let restoreScroll = null;
    let focusTrap = null;

    const serverPre = el('pre', { class: 'cn-draft-diff-code', text: serverCode });
    const localPre = el('pre', { class: 'cn-draft-diff-code', text: previewCode(localCode) });

    const keepBtn = el('button', {
        type: 'button',
        class: 'cn-button primary',
        text: copy.keepLabel,
        disabled: Boolean(deleted),
        hidden: Boolean(deleted),
        onclick: () => settle('keep-server'),
    });
    const overwriteBtn = el('button', {
        type: 'button',
        class: 'cn-button',
        text: copy.overwriteLabel,
        onclick: () => settle('overwrite'),
    });
    const cancelBtn = el('button', {
        type: 'button',
        class: 'cn-button ghost',
        text: copy.cancelLabel,
        onclick: () => settle('cancel'),
    });

    const dialog = el('div', {
        class: 'cn-draft-conflict',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'cn-draft-conflict-title',
        'aria-describedby': 'cn-draft-conflict-body',
        hidden: true,
    }, [
        el('h2', { id: 'cn-draft-conflict-title', class: 'cn-draft-conflict-title', text: copy.title }),
        el('p', { id: 'cn-draft-conflict-body', class: 'cn-draft-conflict-body', text: copy.body }),
        el('div', { class: 'cn-draft-diff' }, [
            el('section', { class: 'cn-draft-diff-col' }, [
                el('h3', { class: 'cn-draft-diff-label', text: copy.serverLabel }),
                el('p', { class: 'cn-draft-diff-version', text: `v${copy.version}` }),
                serverPre,
            ]),
            el('section', { class: 'cn-draft-diff-col' }, [
                el('h3', { class: 'cn-draft-diff-label', text: copy.localLabel }),
                localPre,
            ]),
        ]),
        el('div', { class: 'cn-draft-conflict-actions' }, [cancelBtn, overwriteBtn, keepBtn]),
    ]);

    const backdrop = el('div', { class: 'cn-draft-conflict-backdrop', hidden: true }, [dialog]);
    backdrop.addEventListener('click', (event) => {
        if (event?.target === backdrop) settle('cancel');
    });

    function settle(choice) {
        if (!open) return;
        if (choice === 'keep-server' && deleted) return;
        close();
        if (choice === 'keep-server') onKeepServer();
        else if (choice === 'overwrite') onOverwrite();
        else onCancel();
    }

    const onKeydown = (event) => {
        if (!open || event?.key !== 'Escape') return;
        event.preventDefault?.();
        settle('cancel');
    };

    function openDialog() {
        if (disposed || open) return;
        open = true;
        backdrop.hidden = false;
        dialog.hidden = false;
        setModal('draft-conflict', true);
        restoreInert = setBackgroundInert(backdrop);
        restoreScroll = lockBackgroundScroll(documentRef?.body ?? null);
        focusTrap = createFocusTrap(dialog, { scope: 'document' });
        focusTrap.activate();
        (deleted ? overwriteBtn : keepBtn).focus?.({ preventScroll: true });
        documentRef?.addEventListener?.('keydown', onKeydown);
    }

    function close() {
        if (!open) return;
        open = false;
        dialog.hidden = true;
        backdrop.hidden = true;
        setModal('draft-conflict', false);
        documentRef?.removeEventListener?.('keydown', onKeydown);
        focusTrap?.deactivate();
        focusTrap = null;
        restoreInert?.restore?.();
        restoreInert = null;
        restoreScroll?.restore?.();
        restoreScroll = null;
        returnFocusTo?.focus?.({ preventScroll: true });
    }

    function dispose() {
        if (disposed) return;
        close();
        disposed = true;
        backdrop.remove?.();
    }

    return {
        element: backdrop,
        dialog,
        serverCodeNode: serverPre,
        copy,
        open: openDialog,
        close,
        isOpen: () => open,
        settle,
        dispose,
    };
}

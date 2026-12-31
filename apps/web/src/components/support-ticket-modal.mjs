/**
 * Workspace "report a problem" surface (plan 07.6 / acceptance 07.6).
 *
 * The learner reports what they were looking at: the problem, and — when the
 * workspace has them — the current revision and submission record. The dialog
 * only ever sends identifiers and the learner's own words (see
 * `support-ticket.mjs`), shows `submitting` / created ticket / failure states,
 * and routes failures through the localized `errorMessage(code)` catalogue.
 *
 * Accessibility: shared `.cn-overlay`/`.cn-modal` shell, `role="dialog"` +
 * `aria-modal`, focus trapped by `createFocusTrap`, background inert + scroll
 * locked, Escape/backdrop cancel, and focus returned to the trigger. The
 * dialog is rebuilt per open, so copy always reflects the live locale and a
 * finished report starts clean.
 */
import { el, button, field } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';
import { guardedApi } from '../core/http/api.mjs';
import {
    DEFAULT_SUPPORT_CATEGORY,
    SUPPORT_CATEGORIES,
    SUPPORT_SUMMARY_MAX,
    createSupportTicketController,
    supportTicketBinding,
    supportTicketView,
} from './support-ticket.mjs';

const SUPPORT_MODAL_KIND = 'support-ticket';
const TITLE_ID = 'cn-support-title';
const MESSAGE_ID = 'cn-support-message';

function supportCopy() {
    return {
        title: t('Báo lỗi đề', 'Report a problem'),
        closeLabel: t('Đóng', 'Close'),
        categoryLabel: t('Loại', 'Category'),
        summaryLabel: t('Mô tả', 'Description'),
        submitLabel: t('Gửi', 'Send'),
    };
}

/**
 * Create (but do not mount) the report dialog.
 * @param {object} [options]
 * @param {() => object} [options.getBinding] problemId/revisionId/recordId read at submit time
 * @param {(path: string, body: object) => Promise<any>} [options.apiFn]
 * @param {HTMLElement|null} [options.returnFocusTo]
 * @param {HTMLElement|null} [options.host] overlay host (defaults to `#cn-overlay-root`)
 * @param {(ticket: object) => void} [options.onCreated]
 */
export function createSupportTicketModal({
    getBinding = () => ({}),
    apiFn = (path, body) => guardedApi(null, path, body),
    returnFocusTo = null,
    host = null,
    onCreated = () => {},
    documentRef = typeof document !== 'undefined' ? document : null,
} = {}) {
    let session = null;
    let disposed = false;

    function resolveHost() {
        if (host) return host;
        return documentRef?.querySelector?.('#cn-overlay-root') || documentRef?.body || null;
    }

    function buildSession(focusBackTo) {
        const copy = supportCopy();
        const controller = createSupportTicketController({ apiFn, getBinding });
        const messageEl = el('p', {
            id: MESSAGE_ID,
            class: 'cn-support-message',
            role: 'status',
            'aria-live': 'polite',
            text: '',
        });
        const createdEl = el('p', { class: 'cn-support-created', role: 'status', hidden: true, text: '' });
        const [categoryLabel, categorySelect] = field(
            copy.categoryLabel,
            el(
                'select',
                { class: 'cn-select' },
                SUPPORT_CATEGORIES.map((entry) => el('option', { value: entry.slug, text: t(entry.vi, entry.en) })),
            ),
        );
        categorySelect.value = DEFAULT_SUPPORT_CATEGORY;
        const [summaryLabel, summaryInput] = field(
            copy.summaryLabel,
            el('textarea', { class: 'cn-input cn-support-summary', rows: 4, maxlength: SUPPORT_SUMMARY_MAX }),
        );
        summaryInput.setAttribute('aria-required', 'true');
        summaryInput.setAttribute('aria-describedby', MESSAGE_ID);
        const bindingText = supportTicketBinding(getBinding() || {});
        const bindingEl = el('p', { class: 'cn-result-meta cn-support-binding', text: bindingText });

        const submitBtn = el('button', {
            type: 'button',
            class: 'cn-button primary',
            text: copy.submitLabel,
            'data-action': 'support-submit',
            onclick: () => controller.submit({ category: categorySelect.value, summary: summaryInput.value }),
        });
        const closeBtn = el('button', {
            type: 'button',
            class: 'cn-modal-close',
            text: '✕',
            'aria-label': copy.closeLabel,
            onclick: () => close(),
        });

        const dialog = el(
            'div',
            {
                class: 'cn-modal cn-support-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': TITLE_ID,
                'aria-busy': 'false',
            },
            [
                el('div', { class: 'cn-modal-head' }, [
                    el('h2', { class: 'cn-modal-title', id: TITLE_ID, text: copy.title }),
                    closeBtn,
                ]),
                el('div', { class: 'cn-support-body' }, [
                    bindingText ? bindingEl : null,
                    el('div', { class: 'cn-field' }, [categoryLabel, categorySelect]),
                    el('div', { class: 'cn-field' }, [summaryLabel, summaryInput]),
                    messageEl,
                    createdEl,
                    el('div', { class: 'cn-form-actions' }, [submitBtn]),
                ]),
            ],
        );
        // The message element id is stable so `aria-describedby` keeps pointing
        // at the live status line across states.

        const element = el('div', {
            class: 'cn-overlay cn-modal-backdrop',
            onclick: (event) => {
                if (event?.target === element) close();
            },
        }, [dialog]);

        const apply = (state) => {
            const view = supportTicketView(state);
            dialog.setAttribute('aria-busy', view.busy ? 'true' : 'false');
            submitBtn.disabled = view.locked;
            submitBtn.textContent = view.submitLabel;
            categorySelect.disabled = view.locked;
            summaryInput.disabled = view.locked;
            messageEl.textContent = view.message;
            messageEl.classList.toggle('is-error', view.isError);
            messageEl.setAttribute('role', view.isError ? 'alert' : 'status');
            messageEl.setAttribute('aria-live', view.isError ? 'assertive' : 'polite');
            createdEl.hidden = !view.ticketId;
            createdEl.textContent = view.ticketId ? `#${view.ticketId} · ${view.ticketStatus}` : '';
            if (view.phase === 'invalid') summaryInput.focus?.({ preventScroll: true });
            if (view.ticketId) {
                try {
                    onCreated(state.ticket);
                } catch {}
            }
        };

        const onKeydown = (event) => {
            if (event?.key !== 'Escape') return;
            event.preventDefault?.();
            close();
        };

        const unsubscribe = controller.subscribe(apply);
        apply(controller.getState());

        return {
            element,
            dialog,
            onKeydown,
            unsubscribe,
            summaryInput,
            returnFocusTo: focusBackTo,
            restoreInert: null,
            restoreScroll: null,
            focusTrap: null,
        };
    }

    function open() {
        if (disposed || session || !documentRef) return false;
        const mount = resolveHost();
        if (!mount) return false;
        const built = buildSession(documentRef.activeElement || returnFocusTo || null);
        session = built;
        mount.append(built.element);
        setModal(SUPPORT_MODAL_KIND, true);
        built.restoreInert = setBackgroundInert(built.element);
        built.restoreScroll = lockBackgroundScroll(documentRef.body || null);
        built.focusTrap = createFocusTrap(built.dialog, { scope: 'document' });
        built.focusTrap.activate();
        documentRef.addEventListener?.('keydown', built.onKeydown, true);
        built.summaryInput.focus?.({ preventScroll: true });
        return true;
    }

    function close() {
        const current = session;
        if (!current) return;
        session = null;
        current.unsubscribe?.();
        documentRef?.removeEventListener?.('keydown', current.onKeydown, true);
        current.focusTrap?.deactivate();
        setModal(SUPPORT_MODAL_KIND, false);
        current.restoreInert?.restore?.();
        current.restoreScroll?.restore?.();
        current.element?.remove?.();
        const focus = current.returnFocusTo || returnFocusTo || null;
        focus?.focus?.({ preventScroll: true });
    }

    function dispose() {
        if (disposed) return;
        close();
        disposed = true;
    }

    return {
        open,
        close,
        dispose,
        isOpen: () => Boolean(session),
    };
}

/** Trigger button for the workspace header; copy is relabelled by the caller. */
export function supportTicketTrigger(onOpen) {
    const btn = button('', onOpen);
    btn.classList.add('small');
    btn.dataset.action = 'report-problem';
    btn.setAttribute('aria-haspopup', 'dialog');
    return btn;
}

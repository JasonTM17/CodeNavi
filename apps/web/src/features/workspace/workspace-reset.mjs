/**
 * Reset-code control (Phase 2 extraction of `workspace-view.mjs`).
 *
 * Replacing learner code is destructive, so it always goes through the shared
 * confirm gate (focus returns to this button), and the editor write stays with
 * the caller (`onReset(starterCode)`), which owns the gutter sync + autosave.
 */
import { button } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';

export function createResetControl({ confirms, live = () => true, getStarter = () => '', onReset = () => {}, onRelabel = (fn) => fn() }) {
    const reset = button('', async () => {
        const replaceDraft = await confirms.ask({
            title: t('Đặt lại mã nguồn', 'Reset code'),
            body: t('Thay nội dung hiện tại bằng mã khởi đầu?', 'Replace the current draft with starter code?'),
            confirmLabel: t('Đặt lại', 'Reset'),
            cancelLabel: t('Hủy', 'Cancel'),
            danger: true,
            returnFocusTo: reset,
        });
        if (!live() || !replaceDraft) return;
        onReset(getStarter());
    });
    onRelabel(() => { reset.textContent = t('Đặt lại', 'Reset'); });
    reset.classList.add('small');
    reset.dataset.action = 'reset';
    return reset;
}

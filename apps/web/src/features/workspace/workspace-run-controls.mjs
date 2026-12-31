/**
 * Workspace run controls + result host (Phase 2 extraction).
 *
 * Owns the exact DOM the browser contracts pin:
 *  - `.cn-runbar` children `button[data-action="run"|"submit"|"cancel"]`
 *  - `#cn-result-heading`, `#cn-run-submit-hint`, `#cn-result-status`
 *    (role=status live region), `#cn-console-result` (role=tabpanel)
 *  - `defaultRunLabel()` wording per problem mode, overridden by the layout
 *    controller's single run-intent label (BUG-UI-11).
 *
 * Split out of `workspace-view.mjs` so the view stays under the 600-LOC ceiling.
 */
import { el, button } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';

export function createWorkspaceRunControls({
    isSysDesign = false,
    isPattern = false,
    supportsCustom = false,
    getSubmission = () => null,
    onRelabel = (fn) => { fn(); },
}) {
    const resultHeading = el('h3', { id: 'cn-result-heading' });
    onRelabel(() => { resultHeading.textContent = t('Kết quả', 'Results'); });
    const resultHint = el('p', { id: 'cn-run-submit-hint', class: 'cn-result-meta' });
    onRelabel(() => {
        resultHint.textContent = isSysDesign
            ? t('Chạy mô phỏng kiểm tra sóng tải công khai. Nộp bài chấm cả ẩn tải & tính sao.', 'Run simulates public waves. Submit grades hidden chaos waves and awards stars.')
            : isPattern
              ? t('Chạy kiểm tra kiểm định AST + Phase A/B. Nộp bài kích hoạt thêm Phase C (OCP Probe).', 'Run checks AST structure + Phase A/B. Submit additionally runs Phase C (OCP Probe).')
              : t('Run kiểm tra mẫu. Submit chấm toàn bộ bộ test.', 'Run checks samples. Submit grades the full test suite.');
    });
    const resultStatus = el('p', { id: 'cn-result-status', class: 'cn-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const resultBody = el('div', { class: 'cn-result-body' });
    const resultBox = el('div', { id: 'cn-console-result', class: 'cn-results', role: 'tabpanel', 'aria-labelledby': supportsCustom ? 'cn-console-tab-result' : 'cn-result-heading' }, [resultHeading, resultHint, resultBody]);

    const defaultRunLabel = () => isSysDesign ? t('▷ Chạy mô phỏng', '▷ Run simulation') : isPattern ? t('▷ Chạy kiểm tra', '▷ Run checks') : t('▷ Chạy mẫu', '▷ Run samples');
    const run = button(defaultRunLabel(), () => getSubmission()?.submit('run'));
    const submitButton = button('', () => getSubmission()?.submit('submit'), true);
    onRelabel(() => { submitButton.textContent = t('Nộp bài →', 'Submit →'); });
    run.setAttribute('aria-describedby', 'cn-run-submit-hint');
    submitButton.setAttribute('aria-describedby', 'cn-run-submit-hint');
    run.dataset.action = 'run';
    submitButton.dataset.action = 'submit';
    const cancel = button('', () => getSubmission()?.cancel());
    cancel.dataset.action = 'cancel';
    onRelabel(() => { cancel.textContent = t('Hủy chấm', 'Cancel judging'); });
    cancel.hidden = true;

    return { resultHeading, resultHint, resultStatus, resultBody, resultBox, run, submitButton, cancel, defaultRunLabel };
}

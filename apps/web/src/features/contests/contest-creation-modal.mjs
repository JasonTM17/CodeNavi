/**
 * Contest creation modal dialog with client-side validation and inline field errors.
 * Split from ./contest-view.mjs (P11 / OVL-07).
 */
import { el, notice } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { guardedApi } from '../../core/http/api.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../../core/ui/overlay.mjs';
import { setModal } from '../../core/interactions/shortcuts.mjs';
import {
    CONTEST_MIN_DURATION_MS,
    CONTEST_MAX_DURATION_MS,
    isoFromLocalInput,
} from './contest-time.mjs';

const CONTEST_TIME_HINT_ID = 'cn-contest-time-hint';
const CREATION_MODAL_KIND = 'contest-create';
let creationModal = null;

export function closeCreationModal() {
    if (!creationModal) return;
    const { backdrop, onKeydown, opener, trap, inertHandle, scrollLock } = creationModal;
    creationModal = null;
    document.removeEventListener('keydown', onKeydown, true);
    trap?.deactivate();
    setModal(CREATION_MODAL_KIND, false);
    inertHandle?.restore();
    scrollLock?.restore();
    backdrop.remove();
    if (opener && opener.isConnected) {
        opener.setAttribute('aria-expanded', 'false');
        opener.focus();
    }
}

function openCreationModal({ form, opener, firstField }) {
    closeCreationModal();
    const backdrop = el('div', {
        class: 'cn-overlay cn-modal-backdrop',
        onclick: (event) => { if (event.target === backdrop) closeCreationModal(); },
    });
    const dialog = el('div', { class: 'cn-modal cn-contest-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cn-contest-modal-title' }, [
        el('div', { class: 'cn-modal-head cn-contest-modal-head' }, [
            el('h2', { class: 'cn-modal-title', id: 'cn-contest-modal-title', text: t('Tạo contest ACM mới', 'Create a new ACM contest') }),
            el('button', { type: 'button', class: 'cn-button small', text: '✕', 'aria-label': t('Đóng hộp thoại', 'Close dialog'), onclick: () => closeCreationModal() }),
        ]),
        form,
    ]);
    backdrop.append(dialog);
    const trap = createFocusTrap(dialog, { scope: 'document' });
    const inertHandle = setBackgroundInert(backdrop);
    const scrollLock = lockBackgroundScroll(document.body);
    const onKeydown = (event) => { if (event.key === 'Escape') { event.preventDefault(); closeCreationModal(); } };
    (document.querySelector('#cn-overlay-root') || document.body).append(backdrop);
    document.addEventListener('keydown', onKeydown, true);
    trap.activate();
    setModal(CREATION_MODAL_KIND, true);
    if (opener) opener.setAttribute('aria-expanded', 'true');
    creationModal = { backdrop, onKeydown, opener, trap, inertHandle, scrollLock };
    firstField.focus();
}

export function creationPanel(main, onCreated) {
    const title = el('input', { class: 'cn-input', type: 'text', required: true, maxlength: 200 });
    const problemIds = el('input', { class: 'cn-input', type: 'text', required: true, placeholder: '1, 2, 3' });
    const startAt = el('input', { class: 'cn-input', type: 'datetime-local', required: true, step: 60, 'aria-describedby': CONTEST_TIME_HINT_ID });
    const endAt = el('input', { class: 'cn-input', type: 'datetime-local', required: true, step: 60, 'aria-describedby': CONTEST_TIME_HINT_ID });
    const freezeAt = el('input', { class: 'cn-input', type: 'datetime-local', step: 60, 'aria-describedby': CONTEST_TIME_HINT_ID });
    const penaltyMinutes = el('input', { class: 'cn-input', type: 'number', min: 0, max: 120, value: 20, required: true });
    const description = el('textarea', { class: 'cn-input cn-contest-description', rows: 4, maxlength: 8192 });
    const submit = el('button', { class: 'cn-button primary', type: 'submit', text: t('Tạo contest', 'Create contest') });

    const fields = {};
    const clearFieldError = (entry) => {
        if (!entry) return;
        entry.input.removeAttribute('aria-invalid');
        if (entry.describedBy?.length) entry.input.setAttribute('aria-describedby', entry.describedBy.join(' '));
        else entry.input.removeAttribute('aria-describedby');
        entry.error.textContent = '';
        entry.error.hidden = true;
    };
    const setFieldError = ({ input, error, describedBy = [] }, message) => {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', [...describedBy, error.id].join(' '));
        error.textContent = message;
        error.hidden = false;
    };
    const makeField = (key, labelText, input) => {
        const error = el('p', { class: 'cn-field-error', id: `cn-contest-error-${key}`, role: 'alert', hidden: true });
        const describedBy = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        fields[key] = { input, error, describedBy };
        input.addEventListener('input', () => clearFieldError(fields[key]));
        input.addEventListener('change', () => clearFieldError(fields[key]));
        return el('div', { class: 'cn-contest-field' }, [el('label', { class: 'cn-field' }, [el('span', { text: labelText }), input]), error]);
    };
    const formError = el('p', { class: 'cn-field-error cn-contest-form-error', role: 'alert', hidden: true });

    const form = el('form', {
        class: 'cn-contest-form',
        novalidate: true,
        onsubmit: async (event) => {
            event.preventDefault();
            Object.values(fields).forEach(clearFieldError);
            formError.textContent = '';
            formError.hidden = true;
            const idTokens = problemIds.value.split(',').map((part) => part.trim()).filter(Boolean);
            const ids = idTokens.map(Number);
            const startIso = isoFromLocalInput(startAt.value);
            const endIso = isoFromLocalInput(endAt.value);
            const freezeIso = isoFromLocalInput(freezeAt.value);
            const penalty = Number(penaltyMinutes.value);
            let firstInvalid = null;
            const fail = (key, message) => { setFieldError(fields[key], message); if (!firstInvalid) firstInvalid = fields[key].input; };

            if (!title.value.trim()) fail('title', t('Tên contest không được để trống.', 'Contest title must not be empty.'));
            if (!idTokens.length || ids.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
                fail('problemIds', t('Cần ít nhất một mã bài là số nguyên dương.', 'At least one positive integer problem ID is required.'));
            } else if (new Set(ids).size !== ids.length) fail('problemIds', t('Danh sách mã bài bị trùng.', 'Duplicate problem IDs.'));
            if (!startIso) fail('startAt', t('Cần thời điểm bắt đầu hợp lệ.', 'A valid start time is required.'));
            if (!endIso) fail('endAt', t('Cần thời điểm kết thúc hợp lệ.', 'A valid end time is required.'));
            else if (startIso) {
                const duration = +new Date(endIso) - +new Date(startIso);
                if (duration <= 0) fail('endAt', t('Thời điểm kết thúc phải sau thời điểm bắt đầu.', 'End must be after start.'));
                else if (duration < CONTEST_MIN_DURATION_MS || duration > CONTEST_MAX_DURATION_MS) fail('endAt', t('Khoảng thời gian contest phải từ 5 phút đến 30 ngày.', 'The contest duration must be between 5 minutes and 30 days.'));
            }
            if (freezeAt.value && !freezeIso) fail('freezeAt', t('Thời điểm đóng bảng điểm không hợp lệ.', 'Invalid scoreboard freeze time.'));
            else if (freezeIso && startIso && endIso && (+new Date(freezeIso) < +new Date(startIso) || +new Date(freezeIso) >= +new Date(endIso))) {
                fail('freezeAt', t('Thời điểm đóng bảng điểm phải nằm trong khoảng contest và trước khi kết thúc.', 'The scoreboard freeze time must fall inside the contest window and before the end.'));
            }
            if (!Number.isSafeInteger(penalty) || penalty < 0 || penalty > 120) fail('penalty', t('Phạt mỗi lượt sai phải là số nguyên từ 0 đến 120.', 'Penalty per wrong try must be an integer from 0 to 120.'));
            if (new TextEncoder().encode(description.value).length > 8192) fail('description', t('Mô tả không được vượt quá 8192 byte.', 'Description must not exceed 8192 bytes.'));
            if (firstInvalid) { firstInvalid.focus(); return; }

            submit.disabled = true;
            try {
                const payload = { title: title.value.trim(), description: description.value, problemIds: ids, startAt: startIso, endAt: endIso, penaltyMinutes: penalty };
                if (freezeIso) payload.freezeAt = freezeIso;
                const created = await guardedApi(main, '/contests', payload);
                closeCreationModal();
                notice(t('Contest đã được tạo.', 'Contest created.'));
                onCreated(created);
            } catch (error) {
                const fieldByCode = {
                    INVALID_CONTEST_TITLE: 'title', INVALID_CONTEST_DESCRIPTION: 'description',
                    INVALID_CONTEST_PROBLEMS: 'problemIds', DUPLICATE_CONTEST_PROBLEM: 'problemIds', CONTEST_PROBLEM_UNAVAILABLE: 'problemIds',
                    INVALID_CONTEST_START_AT: 'startAt', INVALID_CONTEST_END_AT: 'endAt', INVALID_CONTEST_WINDOW: 'endAt',
                    INVALID_CONTEST_FREEZE_AT: 'freezeAt', INVALID_CONTEST_FREEZE: 'freezeAt', INVALID_CONTEST_PENALTY: 'penalty',
                    INVALID_CONTEST: 'title', INVALID_JSON: 'title', INVALID_BODY: 'title',
                };
                const message = errorMessage(error);
                formError.textContent = message;
                formError.hidden = false;
                const key = fieldByCode[error?.code];
                if (key && fields[key]) { fail(key, message); fields[key].input.focus(); }
                notice(message, true);
            } finally {
                submit.disabled = false;
            }
        },
    }, [
        el('p', { id: CONTEST_TIME_HINT_ID, class: 'cn-result-meta cn-contest-time-hint', text: t('Thời gian dùng giờ Việt Nam (UTC+7).', 'Times use Vietnam time (UTC+7).') }),
        el('div', { class: 'cn-contest-form-grid' }, [
            makeField('title', t('Tên contest', 'Contest title'), title),
            makeField('problemIds', t('Mã bài (phân tách bằng dấu phẩy)', 'Problem IDs (comma-separated)'), problemIds),
            makeField('startAt', t('Bắt đầu', 'Starts'), startAt),
            makeField('endAt', t('Kết thúc', 'Ends'), endAt),
            makeField('freezeAt', t('Đóng bảng điểm (tuỳ chọn)', 'Scoreboard freeze (optional)'), freezeAt),
            makeField('penalty', t('Phạt mỗi lượt sai (phút)', 'Penalty per wrong try (minutes)'), penaltyMinutes),
        ]),
        makeField('description', t('Mô tả', 'Description'), description),
        formError,
        el('div', { class: 'cn-form-actions' }, [submit]),
    ]);

    const summary = el('summary', { text: t('Tạo contest ACM mới', 'Create a new ACM contest'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    summary.addEventListener('click', (event) => {
        event.preventDefault();
        openCreationModal({ form, opener: summary, firstField: title });
    });
    return el('details', { class: 'cn-contest-create' }, [summary]);
}

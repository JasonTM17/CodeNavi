/**
 * Auth form field primitives, card header, password reset, and email
 * verification panels (split from ./auth-view.mjs).
 */
import { el } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base } from '../../core/http/api.mjs';
import { navigateTo } from '../../core/router/navigation.mjs';

let fieldSequence = 0;

function passwordToggle(inputEl) {
    const toggle = el('button', {
        type: 'button',
        class: 'cn-auth-password-toggle',
        'aria-label': t('Hiện mật khẩu', 'Show password'),
        'aria-pressed': 'false',
    });
    const paint = (revealed) => {
        toggle.replaceChildren(revealed ? icon('eyeOff', { size: 16 }) : icon('eye', { size: 16 }));
        toggle.setAttribute('aria-pressed', String(revealed));
        toggle.setAttribute('aria-label', revealed ? t('Ẩn mật khẩu', 'Hide password') : t('Hiện mật khẩu', 'Show password'));
    };
    paint(false);
    toggle.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const revealed = inputEl.type === 'password';
        inputEl.type = revealed ? 'text' : 'password';
        paint(revealed);
        inputEl.focus({ preventScroll: true });
    });
    return toggle;
}

export function field(labelText, inputEl, { hint = '' } = {}) {
    const fieldId = inputEl.id || `cn-auth-field-${++fieldSequence}`;
    inputEl.id = fieldId;
    const labelTextNode = el('span', { text: labelText });
    const error = el('p', { id: `${fieldId}-error`, class: 'cn-field-error', role: 'alert', hidden: true });
    const hintNode = hint
        ? el('p', { id: `${fieldId}-hint`, class: 'cn-auth-hint', text: hint })
        : null;
    if (hintNode) inputEl.setAttribute('aria-describedby', hintNode.id);
    const label = el('label', { class: 'cn-field', htmlFor: fieldId }, [labelTextNode]);
    const control = inputEl.type === 'password'
        ? el('div', { class: 'cn-auth-control' }, [inputEl, passwordToggle(inputEl)])
        : inputEl;
    const node = el('div', { class: 'cn-auth-field' }, [label, control, error, hintNode]);
    node.input = inputEl;
    node.labelText = labelTextNode;
    node.setLabel = (text) => {
        labelTextNode.textContent = text;
    };
    node.setHint = (text, state = 'neutral') => {
        if (!hintNode) return;
        hintNode.textContent = text;
        hintNode.classList.toggle('is-valid', state === 'valid');
        hintNode.classList.toggle('is-invalid', state === 'invalid');
    };
    node.setError = (message) => {
        if (!message) {
            node.clearError();
            return;
        }
        error.textContent = message;
        error.hidden = false;
        inputEl.setAttribute('aria-invalid', 'true');
        inputEl.setAttribute('aria-describedby', error.id);
    };
    node.clearError = () => {
        error.textContent = '';
        error.hidden = true;
        inputEl.removeAttribute('aria-invalid');
        if (hintNode) inputEl.setAttribute('aria-describedby', hintNode.id);
        else inputEl.removeAttribute('aria-describedby');
    };
    inputEl.addEventListener('input', () => node.clearError());
    return node;
}

export function passwordRequirement(fieldNode) {
    const inputEl = fieldNode.input;
    const paint = () => {
        const length = inputEl.value.length;
        if (length === 0) {
            fieldNode.setHint(t('Tối thiểu 12 ký tự', 'At least 12 characters'), 'neutral');
        } else if (length < 12) {
            fieldNode.setHint(t(`Cần thêm ${12 - length} ký tự`, `${12 - length} more characters needed`), 'invalid');
        } else {
            fieldNode.setHint(t('Đã đủ 12 ký tự', '12+ characters ready'), 'valid');
        }
    };
    inputEl.addEventListener('input', paint);
    paint();
    return fieldNode;
}

export function input(type, autocomplete, value = '') {
    return el('input', { class: 'cn-input', type, autocomplete, value, required: true });
}

export function fieldByError(error, mapping) {
    return mapping[error?.code] || null;
}

export function showFieldError(target, error) {
    if (!target) return;
    target.setError(errorMessage(error));
    target.input.focus();
}

export function cardHeader(eyebrow, heading, subtitle) {
    return el('header', { class: 'cn-auth-card-head' }, [
        eyebrow ? el('p', { class: 'cn-auth-eyebrow', text: eyebrow }) : null,
        el('h2', { class: 'cn-auth-heading', text: heading }),
        subtitle ? el('p', { class: 'cn-auth-sub', text: subtitle }) : null,
    ].filter(Boolean));
}

export function renderResetPanel({ card, token, notice, scheduleResetRedirect }) {
    const newPassword = input('password', 'new-password');
    newPassword.minLength = 12;
    const newPasswordField = passwordRequirement(field(t('Mật khẩu mới', 'New password'), newPassword, {
        hint: t('Tối thiểu 12 ký tự', 'At least 12 characters'),
    }));
    const submit = el('button', { type: 'submit', class: 'cn-button primary', text: t('Đặt lại mật khẩu', 'Reset password') });
    const resetStatus = el('p', { class: 'cn-auth-status is-neutral', role: 'status', 'aria-live': 'polite', hidden: true });
    const form = el('form', {
        class: 'cn-form cn-auth-form',
        onsubmit: async (event) => {
            event.preventDefault();
            newPasswordField.clearError();
            submit.disabled = true;
            notice('');
            resetStatus.hidden = false;
            resetStatus.className = 'cn-auth-status is-neutral';
            resetStatus.textContent = t('Đang đặt lại mật khẩu…', 'Resetting password…');
            try {
                await api('/auth/password/reset', { token, password: newPassword.value });
                resetStatus.hidden = true;
                resetStatus.textContent = '';
                const success = t('Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.', 'Password has been reset. Sign in with your new password.');
                notice(success);
                scheduleResetRedirect(() => { navigateTo(`${base}/account`, { replace: true, restartSession: true }); }, 1200);
            } catch (error) {
                const message = errorMessage(error);
                resetStatus.hidden = true;
                resetStatus.textContent = '';
                notice(message, true);
                showFieldError(
                    fieldByError(error, { INVALID_PASSWORD_POLICY: newPasswordField }),
                    error,
                );
                submit.disabled = false;
            }
        },
    }, [
        newPasswordField,
        resetStatus,
        el('div', { class: 'cn-form-actions' }, [submit]),
    ]);
    card.replaceChildren(
        cardHeader(
            t('Khôi phục tài khoản', 'Account recovery'),
            t('Đặt lại mật khẩu', 'Reset password'),
            t(
                'Liên kết đặt lại chỉ dùng được một lần và hết hạn sau 30 phút.',
                'The reset link is single-use and expires after 30 minutes.',
            ),
        ),
        form,
    );
}

export function renderVerifyPanel({ card, token, isDisposed }) {
    const statusLine = el('p', {
        class: 'cn-auth-status is-neutral',
        role: 'status',
        'aria-live': 'polite',
        text: t('Đang xác nhận email…', 'Verifying email…'),
    });
    const back = el('button', {
        type: 'button',
        class: 'cn-button',
        text: t('Về trang tài khoản', 'Back to account'),
        onclick: () => navigateTo(`${base}/account`, { restartSession: true }),
    });
    card.replaceChildren(
        cardHeader(
            t('Xác minh danh tính', 'Identity check'),
            t('Xác nhận email', 'Email verification'),
            t('Liên kết xác nhận chỉ dùng được một lần.', 'The verification link is single-use.'),
        ),
        statusLine,
        el('div', { class: 'cn-form-actions cn-auth-actions' }, [back]),
    );
    api('/auth/email/verify', { token }).then(() => {
        if (isDisposed()) return;
        statusLine.className = 'cn-auth-status is-ok';
        statusLine.textContent = t('Email đã được xác nhận thành công.', 'Email verified successfully.');
    }).catch((error) => {
        if (isDisposed()) return;
        statusLine.className = 'cn-auth-status is-error';
        statusLine.textContent = errorMessage(error);
    });
}

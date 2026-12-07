import { el, button, notice } from '../../core/dom.mjs';
import { t, errorMessage } from '../../core/i18n.mjs';
import { api, clientState } from '../../core/api.mjs';
import { setSession } from '../../core/state.mjs';

const SESSION_EVENT = 'codenavi:session-changed';

function applySession(session) {
    setSession(session);
    clientState.sessionInvalid = false;
    window.dispatchEvent(new CustomEvent(SESSION_EVENT));
}

function field(label, input, help = '') {
    return el('label', { class: 'cn-field' }, [
        el('span', { text: label }),
        input,
        help ? el('small', { class: 'cn-muted', text: help }) : null,
    ]);
}

function input(name, type, autocomplete, placeholder = '') {
    return el('input', {
        class: 'cn-input',
        name,
        type,
        autocomplete,
        placeholder,
        required: true,
    });
}

function errorText(error) {
    const code = error?.code;
    const messages = {
        INVALID_CREDENTIALS: t('Email hoặc mật khẩu không đúng.', 'The email or password is incorrect.'),
        EMAIL_ALREADY_REGISTERED: t('Email này đã có tài khoản.', 'This email already has an account.'),
        WEAK_PASSWORD: t(
            'Mật khẩu cần ít nhất 12 ký tự và 3 nhóm ký tự khác nhau.',
            'Use at least 12 characters from 3 character classes.',
        ),
        INVALID_RESET_TOKEN: t('Liên kết đặt lại không hợp lệ hoặc đã hết hạn.', 'The reset token is invalid or expired.'),
        RATE_LIMITED: t('Bạn thao tác quá nhanh. Hãy thử lại sau.', 'Too many attempts. Please try again later.'),
    };
    return messages[code] || errorMessage(error);
}

async function submitForm(form, action) {
    const submit = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector('[data-auth-error]');
    if (errorBox) errorBox.textContent = '';
    if (submit) submit.disabled = true;
    try {
        await action(Object.fromEntries(new FormData(form).entries()));
    } catch (error) {
        if (errorBox) errorBox.textContent = errorText(error);
        else notice(errorText(error), true);
    } finally {
        if (submit) submit.disabled = false;
    }
}

function formShell(className, onSubmit, children) {
    const form = el('form', { class: `cn-form ${className}`, autocomplete: 'on' }, children);
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitForm(form, onSubmit);
    });
    return form;
}

function authErrorLine() {
    return el('p', { class: 'cn-form-error', role: 'alert', 'data-auth-error': '' });
}

function loginForm(refresh) {
    return formShell(
        'cn-auth-form',
        async (data) => {
            const session = await api('/auth/login', data);
            applySession(session);
            notice(t('Đăng nhập thành công.', 'Signed in successfully.'));
            refresh();
        },
        [
            field(t('Email', 'Email'), input('email', 'email', 'username')),
            field(t('Mật khẩu', 'Password'), input('password', 'password', 'current-password')),
            authErrorLine(),
            el('div', { class: 'cn-form-actions' }, [
                el('button', { class: 'cn-button primary', type: 'submit', text: t('Đăng nhập', 'Sign in') }),
            ]),
        ],
    );
}

function registerForm(refresh) {
    return formShell(
        'cn-auth-form',
        async (data) => {
            const session = await api('/auth/register', data);
            applySession(session);
            notice(t('Tài khoản đã được tạo.', 'Your account was created.'));
            refresh();
        },
        [
            field(t('Tên hiển thị', 'Display name'), input('name', 'text', 'name')),
            field(t('Email', 'Email'), input('email', 'email', 'username')),
            field(
                t('Mật khẩu', 'Password'),
                input('password', 'password', 'new-password'),
                t('Ít nhất 12 ký tự, gồm 3 trong 4 nhóm: thường, hoa, số, ký hiệu.', 'At least 12 characters using 3 of: lowercase, uppercase, number, symbol.'),
            ),
            authErrorLine(),
            el('div', { class: 'cn-form-actions' }, [
                el('button', { class: 'cn-button primary', type: 'submit', text: t('Tạo tài khoản', 'Create account') }),
            ]),
        ],
    );
}

function resetRequestForm() {
    return formShell(
        'cn-auth-form',
        async (data) => {
            await api('/auth/password/reset/request', data);
            notice(
                t(
                    'Nếu email tồn tại và hệ thống email đã được cấu hình, liên kết đặt lại sẽ được gửi.',
                    'If the email exists and mail delivery is configured, a reset link will be sent.',
                ),
            );
        },
        [
            field(t('Email khôi phục', 'Recovery email'), input('email', 'email', 'username')),
            authErrorLine(),
            el('div', { class: 'cn-form-actions' }, [
                el('button', { class: 'cn-button', type: 'submit', text: t('Gửi yêu cầu đặt lại', 'Request reset') }),
            ]),
        ],
    );
}

function resetConfirmForm() {
    return formShell(
        'cn-auth-form',
        async (data) => {
            await api('/auth/password/reset/confirm', data);
            notice(t('Mật khẩu đã được đặt lại. Hãy đăng nhập lại.', 'Password reset. Please sign in again.'));
        },
        [
            field(t('Mã đặt lại', 'Reset token'), input('token', 'text', 'one-time-code')),
            field(t('Mật khẩu mới', 'New password'), input('password', 'password', 'new-password')),
            authErrorLine(),
            el('div', { class: 'cn-form-actions' }, [
                el('button', { class: 'cn-button', type: 'submit', text: t('Đặt lại mật khẩu', 'Reset password') }),
            ]),
        ],
    );
}

function passwordChangeForm(refresh) {
    return formShell(
        'cn-auth-form',
        async (data) => {
            const session = await api('/auth/password/change', {
                currentPassword: data.currentPassword,
                newPassword: data.newPassword,
            });
            applySession(session);
            notice(t('Mật khẩu đã thay đổi.', 'Password changed.'));
            refresh();
        },
        [
            field(t('Mật khẩu hiện tại', 'Current password'), input('currentPassword', 'password', 'current-password')),
            field(t('Mật khẩu mới', 'New password'), input('newPassword', 'password', 'new-password')),
            authErrorLine(),
            el('div', { class: 'cn-form-actions' }, [
                el('button', { class: 'cn-button primary', type: 'submit', text: t('Đổi mật khẩu', 'Change password') }),
            ]),
        ],
    );
}

export function renderAuthView(main) {
    const refresh = () => renderAuthView(main);
    main.replaceChildren();

    if (clientState.session?.user) {
        const user = clientState.session.user;
        const logout = button(t('Đăng xuất', 'Sign out'), async () => {
            try {
                await api('/auth/logout', {});
                const fresh = await api('/session');
                applySession(fresh);
                notice(t('Đã đăng xuất.', 'Signed out.'));
                refresh();
            } catch (error) {
                notice(errorText(error), true);
            }
        });
        main.append(
            el('section', { class: 'cn-auth-shell' }, [
                el('div', { class: 'cn-card cn-auth-card' }, [
                    el('h1', { text: t('Tài khoản', 'Account') }),
                    el('p', { class: 'cn-muted', text: `${user.name} · #${user.id}` }),
                    el('div', { class: 'cn-form-actions' }, [logout]),
                ]),
                el('div', { class: 'cn-card cn-auth-card' }, [
                    el('h2', { text: t('Bảo mật mật khẩu', 'Password security') }),
                    passwordChangeForm(refresh),
                ]),
            ]),
        );
        return { dispose() {} };
    }

    main.append(
        el('section', { class: 'cn-auth-shell' }, [
            el('div', { class: 'cn-card cn-auth-card' }, [
                el('h1', { text: t('Đăng nhập', 'Sign in') }),
                loginForm(refresh),
            ]),
            el('div', { class: 'cn-card cn-auth-card' }, [
                el('h2', { text: t('Tạo tài khoản', 'Create account') }),
                registerForm(refresh),
            ]),
            el('div', { class: 'cn-card cn-auth-card cn-auth-wide' }, [
                el('h2', { text: t('Khôi phục mật khẩu', 'Password recovery') }),
                el('div', { class: 'cn-auth-grid-inner' }, [
                    el('section', {}, [el('h3', { text: t('Nhận mã', 'Request token') }), resetRequestForm()]),
                    el('section', {}, [el('h3', { text: t('Dùng mã', 'Use token') }), resetConfirmForm()]),
                ]),
            ]),
        ]),
    );
    return { dispose() {} };
}

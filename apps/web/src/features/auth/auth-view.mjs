import { el, button, notice, skeleton } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base } from '../../core/http/api.mjs';

let fieldSequence = 0;

function field(labelText, input) {
    const fieldId = input.id || `cn-auth-field-${++fieldSequence}`;
    input.id = fieldId;
    const labelTextNode = el('span', { text: labelText });
    const error = el('p', { id: `${fieldId}-error`, class: 'cn-field-error', role: 'alert', hidden: true });
    const control = el('label', { class: 'cn-field', htmlFor: fieldId }, [labelTextNode, input]);
    const node = el('div', { class: 'cn-auth-field' }, [control, error]);
    node.input = input;
    node.labelText = labelTextNode;
    node.setLabel = (text) => {
        labelTextNode.textContent = text;
    };
    node.setError = (message) => {
        if (!message) {
            node.clearError();
            return;
        }
        error.textContent = message;
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
    };
    node.clearError = () => {
        error.textContent = '';
        error.hidden = true;
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
    };
    input.addEventListener('input', () => node.clearError());
    return node;
}

function input(type, autocomplete, value = '') {
    return el('input', { class: 'cn-input', type, autocomplete, value, required: true });
}

function fieldByError(error, mapping) {
    return mapping[error?.code] || null;
}

function showFieldError(target, error) {
    if (!target) return;
    target.setError(errorMessage(error));
    target.input.focus();
}


async function refreshAndGo(path = '/history') {
    const fresh = await api('/session');
    const { setSession } = await import('../../core/state/state.mjs');
    setSession(fresh);
    location.href = `${base}${path}`;
}

function postAuthPath() {
    const next = new URLSearchParams(location.search).get('next');
    if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '/history';
    const pathname = next.split(/[?#]/, 1)[0];
    const internal = ['/', '/contests', '/leaderboard', '/author', '/history', '/account', '/game'].includes(pathname)
        || /^\/problems\/\d+$/.test(pathname)
        || /^\/game\/level\/\d+$/.test(pathname)
        || /^\/contests\/[a-f0-9-]{36}$/.test(pathname);
    return internal ? next : '/history';
}

function reauthenticationPath() {
    const next = postAuthPath();
    return `${base}/account${next === '/history' ? '' : `?next=${encodeURIComponent(next)}`}`;
}

export function renderAuthView(main) {
    const disposed = { value: false };
    let resetTimer = 0;
    let oidcController = null;
    const shell = el('section', { class: 'cn-auth-shell' });
    const title = el('h1', { class: 'cn-auth-title', text: t('Tài khoản CodeNavi', 'CodeNavi account') });
    const card = el('div', { class: 'cn-card cn-auth-card' });
    const intro = el('aside', { class: 'cn-auth-intro' }, [
        el('p', { class: 'cn-eyebrow', text: t('Luyện thi kỹ thuật', 'Engineering practice') }),
        title,
        el('p', {
            class: 'cn-auth-lead',
            text: t(
                'Một tài khoản cho bốn trụ cột: thuật toán, SQL, thiết kế hệ thống và mẫu thiết kế.',
                'One account for four pillars: algorithms, SQL, system design and design patterns.',
            ),
        }),
        el('ul', { class: 'cn-auth-points' }, [
            el('li', { text: t('Algorithm OJ · C++, Python, Java, JavaScript', 'Algorithm OJ · C++, Python, Java, JavaScript') }),
            el('li', { text: t('SQL Sandbox · PostgreSQL & MySQL', 'SQL Sandbox · PostgreSQL & MySQL') }),
            el('li', { text: t('System Design · mô phỏng tải xác định', 'System Design · deterministic load simulation') }),
            el('li', { text: t('Design Patterns · AST & OCP probe', 'Design Patterns · AST & OCP probe') }),
        ]),
    ]);
    shell.append(el('div', { class: 'cn-auth-layout' }, [intro, card]));
    main.replaceChildren(shell);

    const authError = new URLSearchParams(location.search).get('authError');
    if (authError && /^[A-Z0-9_]+$/.test(authError)) {
        history.replaceState(null, '', `${base}/account`);
        notice(errorMessage({ code: authError }), true);
    }

    async function run(action, body, successMessage) {
        notice('');
        try {
            const result = await api(action, body);
            notice(t(successMessage[0], successMessage[1]));
            await refreshAndGo(postAuthPath());
            return result;
        } catch (error) {
            notice(errorMessage(error), true);
            throw error;
        }
    }

    function renderSignedOut() {
        const username = input('text', 'username');
        username.maxLength = 32;
        username.pattern = '[A-Za-z0-9._\\-]{3,32}';
        username.autocapitalize = 'none';
        username.spellcheck = false;
        const password = input('password', 'current-password');
        const displayName = input('text', 'nickname');
        displayName.required = false;
        displayName.maxLength = 64;
        const newPassword = input('password', 'new-password');
        newPassword.minLength = 12;
        const mode = { value: 'login' };
        const usernameField = field(t('Tên đăng nhập', 'Username'), username);
        const displayNameField = field(t('Tên hiển thị', 'Display name'), displayName);
        const passwordField = field(t('Mật khẩu', 'Password'), password);
        const newPasswordField = field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword);
        const signedOutFields = [usernameField, displayNameField, passwordField, newPasswordField];
        const clearSignedOutErrors = () => {
            for (const item of signedOutFields) item.clearError();
        };
        const signedOutErrorTargets = () => ({
            INVALID_USERNAME: usernameField,
            USERNAME_UNAVAILABLE: usernameField,
            INVALID_PASSWORD_POLICY: mode.value === 'register' ? newPasswordField : passwordField,
            INVALID_CREDENTIALS: passwordField,
            INVALID_BODY: usernameField,
        });
        const submit = el('button', { type: 'submit', class: 'cn-button primary' });
        const toggle = button('', () => {
            mode.value = mode.value === 'login' ? 'register' : 'login';
            clearSignedOutErrors();
            notice('');
            renderForm();
            username.focus();
        });
        const form = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                clearSignedOutErrors();
                submit.disabled = true;
                try {
                    if (mode.value === 'forgot') {
                        notice('');
                        try {
                            await api('/auth/password/forgot', { username: username.value });
                            notice(t('Nếu tài khoản tồn tại, hướng dẫn đặt lại mật khẩu đã được gửi.', 'If the account exists, password reset instructions have been sent.'));
                        } catch (error) {
                            notice(errorMessage(error), true);
                            showFieldError(fieldByError(error, signedOutErrorTargets()), error);
                        }
                        submit.disabled = false;
                        return;
                    }
                    if (mode.value === 'login') {
                        await run('/auth/login', { username: username.value, password: password.value }, ['Đăng nhập thành công.', 'Signed in successfully.']);
                    } else {
                        await run('/auth/register', {
                            username: username.value,
                            displayName: displayName.value || username.value,
                            password: newPassword.value,
                        }, ['Tạo tài khoản thành công.', 'Account created successfully.']);
                    }
                } catch (error) {
                    showFieldError(fieldByError(error, signedOutErrorTargets()), error);
                    submit.disabled = false;
                }
            },
        });

        const forgotToggle = button(t('Quên mật khẩu?', 'Forgot password?'), () => {
            mode.value = 'forgot';
            clearSignedOutErrors();
            notice('');
            renderForm();
            username.focus();
        }, false);
        function renderForm() {
            const register = mode.value === 'register';
            const forgot = mode.value === 'forgot';
            submit.textContent = forgot
                ? t('Gửi hướng dẫn đặt lại', 'Send reset instructions')
                : register ? t('Tạo tài khoản', 'Create account') : t('Đăng nhập', 'Sign in');
            toggle.textContent = register || forgot
                ? t('Đã có tài khoản? Đăng nhập', 'Already have an account? Sign in')
                : t('Chưa có tài khoản? Đăng ký', 'Need an account? Register');
            usernameField.setLabel(t('Tên đăng nhập', 'Username'));
            displayNameField.setLabel(t('Tên hiển thị', 'Display name'));
            passwordField.setLabel(t('Mật khẩu', 'Password'));
            newPasswordField.setLabel(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'));
            form.replaceChildren(
                ...[
                    usernameField,
                    register ? displayNameField : null,
                    forgot ? null : register ? newPasswordField : passwordField,
                    el('div', { class: 'cn-form-actions' }, [
                        submit,
                        toggle,
                        !register && !forgot ? forgotToggle : null,
                    ]),
                ].filter(Boolean),
            );
        }
        renderForm();
        const oidcSection = el('div', { class: 'cn-oidc-providers' });
        card.replaceChildren(
            el('h2', { text: t('Đăng nhập hoặc tạo tài khoản', 'Sign in or create an account') }),
            el('p', {
                class: 'cn-muted',
                text: t(
                    'Phiên đăng nhập được lưu phía máy chủ; cookie HttpOnly chỉ giữ định danh phiên.',
                    'Sessions are stored server-side; the HttpOnly cookie only carries the session identifier.',
                ),
            }),
            form,
            oidcSection,
        );
        const controller = new AbortController();
        oidcController = controller;
        fetch(`${base}/api/v1/auth/oidc/providers`, { signal: controller.signal })
            .then((response) => (response.ok ? response.json() : { providers: [] }))
            .then((data) => {
                if (disposed.value || controller.signal.aborted) return;
                const providers = Array.isArray(data.providers) ? data.providers : [];
                if (!providers.length) return;
                oidcSection.replaceChildren(
                    el('p', { class: 'cn-muted', text: t('Hoặc đăng nhập qua:', 'Or sign in with:') }),
                    ...providers.map((provider) => el('a', {
                        class: 'cn-button cn-oidc-link',
                        href: `${base}/api/v1/auth/oidc/${encodeURIComponent(provider.key)}/start`,
                        text: provider.displayName,
                    })),
                );
            })
            .catch(() => {});
    }

    function renderSignedIn(user) {
        const currentPassword = input('password', 'current-password');
        const newPassword = input('password', 'new-password');
        const logout = button(t('Đăng xuất', 'Sign out'), async () => {
            logout.disabled = true;
            try {
                await api('/auth/logout', {});
                location.href = `${base}/account`;
            } catch (error) {
                notice(errorMessage(error), true);
                logout.disabled = false;
            }
        }, true);
        newPassword.minLength = 12;
        const currentPasswordField = field(t('Mật khẩu hiện tại', 'Current password'), currentPassword);
        const newPasswordField = field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword);
        const change = el('button', { type: 'submit', class: 'cn-button', text: t('Đổi mật khẩu', 'Change password') });
        const passwordForm = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                currentPasswordField.clearError();
                newPasswordField.clearError();
                change.disabled = true;
                try {
                    await api('/auth/password/change', { currentPassword: currentPassword.value, newPassword: newPassword.value });
                    location.href = reauthenticationPath();
                } catch (error) {
                    showFieldError(
                        fieldByError(error, {
                            INVALID_CREDENTIALS: currentPasswordField,
                            INVALID_PASSWORD_POLICY: newPasswordField,
                            INVALID_BODY: currentPasswordField,
                        }),
                        error,
                    );
                    notice(errorMessage(error), true);
                    change.disabled = false;
                }
            },
        }, [
            currentPasswordField,
            newPasswordField,
            el('div', { class: 'cn-form-actions' }, [change]),
        ]);
        const emailInput = input('email', 'email');
        emailInput.required = true;
        emailInput.maxLength = 254;
        const emailField = field(t('Email khôi phục', 'Recovery email'), emailInput);
        const emailStatus = el('p', { class: 'cn-muted', role: 'status', 'aria-live': 'polite' });
        const emailSave = el('button', { type: 'submit', class: 'cn-button', text: t('Lưu email', 'Save email') });
        const verifySend = button(t('Gửi email xác nhận', 'Send verification email'), async () => {
            verifySend.disabled = true;
            notice('');
            try {
                const result = await api('/auth/email/verify/request', {});
                notice(result.deliverable
                    ? t('Liên kết xác nhận đã được gửi tới email của bạn.', 'A verification link has been sent to your email.')
                    : t('Chưa thể gửi xác nhận — hãy lưu email trước.', 'Verification cannot be sent yet — save an email first.'), !result.deliverable);
            } catch (error) {
                notice(errorMessage(error), true);
            } finally {
                verifySend.disabled = false;
            }
        }, true);
        function renderEmailStatus(status) {
            emailInput.value = status.email || '';
            emailStatus.textContent = status.email
                ? status.verified
                    ? t('Email đã được xác nhận.', 'Email is verified.')
                    : t('Email chưa được xác nhận.', 'Email is not verified yet.')
                : t('Chưa có email nào cho tài khoản này.', 'No email is set for this account.');
        }
        const emailForm = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                emailField.clearError();
                emailSave.disabled = true;
                notice('');
                try {
                    await api('/auth/email/update', { email: emailInput.value });
                    const fresh = await api('/auth/email/status');
                    renderEmailStatus(fresh);
                    notice(t('Email đã được lưu.', 'Email saved.'));
                } catch (error) {
                    notice(errorMessage(error), true);
                    showFieldError(
                        fieldByError(error, { INVALID_EMAIL: emailField, INVALID_BODY: emailField }),
                        error,
                    );
                } finally {
                    emailSave.disabled = false;
                }
            },
        }, [
            emailField,
            el('div', { class: 'cn-form-actions' }, [emailSave, verifySend]),
        ]);
        api('/auth/email/status').then((status) => {
            if (!disposed.value) renderEmailStatus(status);
        }).catch(() => {});
        card.replaceChildren(
            el('h2', { text: user.name }),
            el('p', { class: 'cn-muted', text: t('Tài khoản đang đăng nhập.', 'This account is signed in.') }),
            el('div', { class: 'cn-form-actions' }, [logout]),
            el('h3', { text: t('Email khôi phục', 'Recovery email') }),
            emailStatus,
            emailForm,
            el('h3', { text: t('Bảo mật mật khẩu', 'Password security') }),
            passwordForm,
        );
    }


    function renderReset(token) {
        const newPassword = input('password', 'new-password');
        newPassword.minLength = 12;
        const newPasswordField = field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword);
        const submit = el('button', { type: 'submit', class: 'cn-button primary', text: t('Đặt lại mật khẩu', 'Reset password') });
        const resetStatus = el('p', { class: 'cn-muted', role: 'status', 'aria-live': 'polite' });
        const form = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                newPasswordField.clearError();
                submit.disabled = true;
                notice('');
                resetStatus.textContent = t('Đang đặt lại mật khẩu…', 'Resetting password…');
                try {
                    await api('/auth/password/reset', { token, password: newPassword.value });
                    resetStatus.textContent = '';
                    const success = t('Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.', 'Password has been reset. Sign in with your new password.');
                    notice(success);
                    clearTimeout(resetTimer);
                    resetTimer = setTimeout(() => { location.replace(`${base}/account`); }, 1200);
                } catch (error) {
                    const message = errorMessage(error);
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
            el('h2', { text: t('Đặt lại mật khẩu', 'Reset password') }),
            el('p', { class: 'cn-muted', text: t('Liên kết đặt lại chỉ dùng được một lần và hết hạn sau 30 phút.', 'The reset link is single-use and expires after 30 minutes.') }),
            form,
        );
    }

    function renderVerify(token) {
        const statusLine = el('p', {
            class: 'cn-muted',
            role: 'status',
            'aria-live': 'polite',
            text: t('Đang xác nhận email…', 'Verifying email…'),
        });
        const back = el('button', {
            type: 'button',
            class: 'cn-button',
            text: t('Về trang tài khoản', 'Back to account'),
            onclick: () => location.reload(),
        });
        card.replaceChildren(
            el('h2', { text: t('Xác nhận email', 'Email verification') }),
            statusLine,
            el('div', { class: 'cn-form-actions' }, [back]),
        );
        api('/auth/email/verify', { token }).then(() => {
            if (disposed.value) return;
            statusLine.textContent = t('Email đã được xác nhận thành công.', 'Email verified successfully.');
        }).catch((error) => {
            if (!disposed.value) statusLine.textContent = errorMessage(error);
        });
    }

    const params = new URLSearchParams(location.search);
    const resetToken = params.get('reset');
    const verifyToken = params.get('verify');
    if (verifyToken && /^[a-f0-9]{64}$/.test(verifyToken)) {
        history.replaceState(null, '', `${base}/account`);
        renderVerify(verifyToken);
    } else if (resetToken && /^[a-f0-9]{64}$/.test(resetToken)) {
        history.replaceState(null, '', `${base}/account`);
        renderReset(resetToken);
    } else {
        card.replaceChildren(skeleton('block'));
        api('/session').then((session) => {
            if (disposed.value) return;
            if (session.user) renderSignedIn(session.user);
            else renderSignedOut();
        }).catch((error) => {
            if (!disposed.value) {
                card.replaceChildren(el('p', { role: 'alert', text: errorMessage(error) }));
            }
        });
    }

    return {
        dispose() {
            disposed.value = true;
            clearTimeout(resetTimer);
            oidcController?.abort();
            oidcController = null;
        },
    };
}

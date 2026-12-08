import { el, button, notice } from '../../core/dom.mjs';
import { t, errorMessage } from '../../core/i18n.mjs';
import { api, base } from '../../core/api.mjs';

function field(labelText, input) {
    return el('label', { class: 'cn-field' }, [
        el('span', { text: labelText }),
        input,
    ]);
}

function input(type, autocomplete, value = '') {
    return el('input', { class: 'cn-input', type, autocomplete, value, required: true });
}


async function refreshAndGo(path = '/history') {
    const fresh = await api('/session');
    const { setSession } = await import('../../core/state.mjs');
    setSession(fresh);
    location.href = `${base}${path}`;
}

function postAuthPath() {
    const next = new URLSearchParams(location.search).get('next');
    if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '/history';
    const pathname = next.split(/[?#]/, 1)[0];
    const internal = ['/', '/contests', '/leaderboard', '/author', '/history', '/account'].includes(pathname)
        || /^\/problems\/\d+$/.test(pathname)
        || /^\/contests\/[a-f0-9-]{36}$/.test(pathname);
    return internal ? next : '/history';
}

function reauthenticationPath() {
    const next = postAuthPath();
    return `${base}/account${next === '/history' ? '' : `?next=${encodeURIComponent(next)}`}`;
}

export function renderAuthView(main) {
    const disposed = { value: false };
    const shell = el('section', { class: 'cn-auth-shell' });
    const title = el('h1', { text: t('Tài khoản CodeNavi', 'CodeNavi account') });
    const card = el('div', { class: 'cn-card cn-auth-card' });
    shell.append(title, card);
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
        const submit = el('button', { type: 'submit', class: 'cn-button primary' });
        const toggle = button('', () => {
            mode.value = mode.value === 'login' ? 'register' : 'login';
            notice('');
            renderForm();
        });
        const form = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                submit.disabled = true;
                try {
                    if (mode.value === 'forgot') {
                        notice('');
                        try {
                            await api('/auth/password/forgot', { username: username.value });
                            notice(t('Nếu tài khoản tồn tại, hướng dẫn đặt lại mật khẩu đã được gửi.', 'If the account exists, password reset instructions have been sent.'));
                        } catch (error) {
                            notice(errorMessage(error), true);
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
                } catch {
                    submit.disabled = false;
                }
            },
        });

        const forgotToggle = button(t('Quên mật khẩu?', 'Forgot password?'), () => {
            mode.value = 'forgot';
            renderForm();
        }, true);
        function renderForm() {
            const register = mode.value === 'register';
            const forgot = mode.value === 'forgot';
            submit.textContent = forgot
                ? t('Gửi hướng dẫn đặt lại', 'Send reset instructions')
                : register ? t('Tạo tài khoản', 'Create account') : t('Đăng nhập', 'Sign in');
            toggle.textContent = register || forgot
                ? t('Đã có tài khoản? Đăng nhập', 'Already have an account? Sign in')
                : t('Chưa có tài khoản? Đăng ký', 'Need an account? Register');
            form.replaceChildren(
                field(t('Tên đăng nhập', 'Username'), username),
                register ? field(t('Tên hiển thị', 'Display name'), displayName) : null,
                forgot ? null : register ? field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword) : field(t('Mật khẩu', 'Password'), password),
                el('div', { class: 'cn-form-actions' }, [submit, toggle, !register && !forgot ? forgotToggle : null]),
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
        fetch(`${base}/api/v1/auth/oidc/providers`)
            .then((response) => (response.ok ? response.json() : { providers: [] }))
            .then((data) => {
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
        const change = el('button', { type: 'submit', class: 'cn-button', text: t('Đổi mật khẩu', 'Change password') });
        const passwordForm = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                change.disabled = true;
                try {
                    await api('/auth/password/change', { currentPassword: currentPassword.value, newPassword: newPassword.value });
                    location.href = reauthenticationPath();
                } catch (error) {
                    notice(errorMessage(error), true);
                    change.disabled = false;
                }
            },
        }, [
            field(t('Mật khẩu hiện tại', 'Current password'), currentPassword),
            field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword),
            el('div', { class: 'cn-form-actions' }, [change]),
        ]);
        const emailInput = input('email', 'email');
        emailInput.required = true;
        emailInput.maxLength = 254;
        const emailStatus = el('p', { class: 'cn-muted' });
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
                emailSave.disabled = true;
                notice('');
                try {
                    await api('/auth/email/update', { email: emailInput.value });
                    const fresh = await api('/auth/email/status');
                    renderEmailStatus(fresh);
                    notice(t('Email đã được lưu.', 'Email saved.'));
                } catch (error) {
                    notice(errorMessage(error), true);
                } finally {
                    emailSave.disabled = false;
                }
            },
        }, [
            field(t('Email khôi phục', 'Recovery email'), emailInput),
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
        const submit = el('button', { type: 'submit', class: 'cn-button primary', text: t('Đặt lại mật khẩu', 'Reset password') });
        const form = el('form', {
            class: 'cn-form cn-auth-form',
            onsubmit: async (event) => {
                event.preventDefault();
                submit.disabled = true;
                notice('');
                try {
                    await api('/auth/password/reset', { token, password: newPassword.value });
                    notice(t('Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.', 'Password has been reset. Sign in with your new password.'));
                    setTimeout(() => { location.replace(`${base}/account`); }, 1200);
                } catch (error) {
                    notice(errorMessage(error), true);
                    submit.disabled = false;
                }
            },
        }, [
            field(t('Mật khẩu mới (tối thiểu 12 ký tự)', 'New password (minimum 12 characters)'), newPassword),
            el('div', { class: 'cn-form-actions' }, [submit]),
        ]);
        card.replaceChildren(
            el('h2', { text: t('Đặt lại mật khẩu', 'Reset password') }),
            el('p', { class: 'cn-muted', text: t('Liên kết đặt lại chỉ dùng được một lần và hết hạn sau 30 phút.', 'The reset link is single-use and expires after 30 minutes.') }),
            form,
        );
    }

    function renderVerify(token) {
        const statusLine = el('p', { class: 'cn-muted', text: t('Đang xác nhận email…', 'Verifying email…') });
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
    } else api('/session').then((session) => {
        if (disposed.value) return;
        if (session.user) renderSignedIn(session.user);
        else renderSignedOut();
    }).catch((error) => {
        if (!disposed.value) card.replaceChildren(el('p', { text: errorMessage(error) }));
    });

    return { dispose() { disposed.value = true; } };
}

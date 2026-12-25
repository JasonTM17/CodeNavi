import { el, button, notice, skeleton } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base } from '../../core/http/api.mjs';

let fieldSequence = 0;

function passwordToggle(input) {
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
        const revealed = input.type === 'password';
        input.type = revealed ? 'text' : 'password';
        paint(revealed);
        input.focus({ preventScroll: true });
    });
    return toggle;
}

function field(labelText, input, { hint = '' } = {}) {
    const fieldId = input.id || `cn-auth-field-${++fieldSequence}`;
    input.id = fieldId;
    const labelTextNode = el('span', { text: labelText });
    const error = el('p', { id: `${fieldId}-error`, class: 'cn-field-error', role: 'alert', hidden: true });
    const hintNode = hint
        ? el('p', { id: `${fieldId}-hint`, class: 'cn-auth-hint', text: hint })
        : null;
    if (hintNode) input.setAttribute('aria-describedby', hintNode.id);
    const label = el('label', { class: 'cn-field', htmlFor: fieldId }, [labelTextNode]);
    const control = input.type === 'password'
        ? el('div', { class: 'cn-auth-control' }, [input, passwordToggle(input)])
        : input;
    const node = el('div', { class: 'cn-auth-field' }, [label, control, error, hintNode]);
    node.input = input;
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
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
    };
    node.clearError = () => {
        error.textContent = '';
        error.hidden = true;
        input.removeAttribute('aria-invalid');
        if (hintNode) input.setAttribute('aria-describedby', hintNode.id);
        else input.removeAttribute('aria-describedby');
    };
    input.addEventListener('input', () => node.clearError());
    return node;
}

function passwordRequirement(fieldNode) {
    const input = fieldNode.input;
    const paint = () => {
        const length = input.value.length;
        if (length === 0) {
            fieldNode.setHint(t('Tối thiểu 12 ký tự', 'At least 12 characters'), 'neutral');
        } else if (length < 12) {
            fieldNode.setHint(t(`Cần thêm ${12 - length} ký tự`, `${12 - length} more characters needed`), 'invalid');
        } else {
            fieldNode.setHint(t('Đã đủ 12 ký tự', '12+ characters ready'), 'valid');
        }
    };
    input.addEventListener('input', paint);
    paint();
    return fieldNode;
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
    const pillars = el('ul', { class: 'cn-auth-points cn-auth-pillars' }, [
        el('li', { class: 'cn-auth-pillar' }, [
            el('span', { class: 'cn-auth-pillar-icon', 'aria-hidden': 'true' }, [icon('code', { size: 16 })]),
            el('span', { class: 'cn-auth-pillar-copy' }, [
                el('strong', { text: t('Algorithm OJ', 'Algorithm OJ') }),
                el('span', { text: t('C++ · Python · Java · JavaScript', 'C++ · Python · Java · JavaScript') }),
            ]),
        ]),
        el('li', { class: 'cn-auth-pillar' }, [
            el('span', { class: 'cn-auth-pillar-icon', 'aria-hidden': 'true' }, [icon('layers', { size: 16 })]),
            el('span', { class: 'cn-auth-pillar-copy' }, [
                el('strong', { text: t('SQL Sandbox', 'SQL Sandbox') }),
                el('span', { text: t('PostgreSQL · MySQL', 'PostgreSQL · MySQL') }),
            ]),
        ]),
        el('li', { class: 'cn-auth-pillar' }, [
            el('span', { class: 'cn-auth-pillar-icon', 'aria-hidden': 'true' }, [icon('grid', { size: 16 })]),
            el('span', { class: 'cn-auth-pillar-copy' }, [
                el('strong', { text: t('System Design', 'System Design') }),
                el('span', { text: t('Mô phỏng tải xác định', 'Deterministic load simulation') }),
            ]),
        ]),
        el('li', { class: 'cn-auth-pillar' }, [
            el('span', { class: 'cn-auth-pillar-icon', 'aria-hidden': 'true' }, [icon('shield', { size: 16 })]),
            el('span', { class: 'cn-auth-pillar-copy' }, [
                el('strong', { text: t('Design Patterns', 'Design Patterns') }),
                el('span', { text: t('AST · OCP probe', 'AST · OCP probe') }),
            ]),
        ]),
    ]);
    const intro = el('aside', { class: 'cn-auth-intro' }, [
        el('div', { class: 'cn-auth-intro-top' }, [
            el('span', { class: 'cn-auth-mark', 'aria-hidden': 'true' }, [icon('code', { size: 18 })]),
            el('p', { class: 'cn-eyebrow', text: t('Luyện thi kỹ thuật', 'Engineering practice') }),
        ]),
        title,
        el('p', {
            class: 'cn-auth-lead',
            text: t(
                'Một tài khoản cho bốn trụ cột: thuật toán, SQL, thiết kế hệ thống và mẫu thiết kế.',
                'One account for four pillars: algorithms, SQL, system design and design patterns.',
            ),
        }),
        pillars,
        el('p', { class: 'cn-auth-proof' }, [
            icon('checkCircle', { size: 14 }),
            el('span', {
                text: t('Cookie HttpOnly · phiên đăng nhập lưu phía máy chủ', 'HttpOnly cookie · server-side sessions'),
            }),
        ]),
    ]);
    shell.append(el('div', { class: 'cn-auth-layout' }, [intro, card]));
    main.replaceChildren(shell);

    const authError = new URLSearchParams(location.search).get('authError');
    if (authError && /^[A-Z0-9_]+$/.test(authError)) {
        history.replaceState(null, '', `${base}/account`);
        notice(errorMessage({ code: authError }), true);
    }

    function cardHeader(eyebrow, heading, subtitle) {
        return el('header', { class: 'cn-auth-card-head' }, [
            eyebrow ? el('p', { class: 'cn-auth-eyebrow', text: eyebrow }) : null,
            el('h2', { class: 'cn-auth-heading', text: heading }),
            subtitle ? el('p', { class: 'cn-auth-sub', text: subtitle }) : null,
        ].filter(Boolean));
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
        const usernameField = field(t('Tên đăng nhập', 'Username'), username, {
            hint: t('3–32 ký tự: chữ, số, dấu . _ -', '3–32 chars: letters, digits, . _ -'),
        });
        const displayNameField = field(t('Tên hiển thị', 'Display name'), displayName);
        const passwordField = field(t('Mật khẩu', 'Password'), password);
        const newPasswordField = passwordRequirement(field(t('Mật khẩu mới', 'New password'), newPassword, {
            hint: t('Tối thiểu 12 ký tự', 'At least 12 characters'),
        }));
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
            newPasswordField.setLabel(t('Mật khẩu mới', 'New password'));
            form.replaceChildren(
                ...[
                    usernameField,
                    register ? displayNameField : null,
                    forgot ? null : register ? newPasswordField : passwordField,
                    el('div', { class: 'cn-form-actions cn-auth-actions' }, [
                        submit,
                        el('div', { class: 'cn-auth-secondary' }, [
                            toggle,
                            !register && !forgot ? forgotToggle : null,
                        ].filter(Boolean)),
                    ]),
                ].filter(Boolean),
            );
        }
        renderForm();
        const oidcSection = el('div', { class: 'cn-oidc-providers' });
        card.replaceChildren(
            cardHeader(
                t('Chào mừng trở lại', 'Welcome back'),
                t('Đăng nhập hoặc tạo tài khoản', 'Sign in or create an account'),
                t(
                    'Phiên đăng nhập được lưu phía máy chủ; cookie HttpOnly chỉ giữ định danh phiên.',
                    'Sessions are stored server-side; the HttpOnly cookie only carries the session identifier.',
                ),
            ),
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
        }, false);
        logout.classList.add('cn-auth-signout');
        newPassword.minLength = 12;
        const currentPasswordField = field(t('Mật khẩu hiện tại', 'Current password'), currentPassword);
        const newPasswordField = passwordRequirement(field(t('Mật khẩu mới', 'New password'), newPassword, {
            hint: t('Tối thiểu 12 ký tự', 'At least 12 characters'),
        }));
        const change = el('button', { type: 'submit', class: 'cn-button primary', text: t('Đổi mật khẩu', 'Change password') });
        const passwordForm = el('form', {
            class: 'cn-form cn-auth-form cn-auth-password-form',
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
        const emailStatus = el('p', { class: 'cn-auth-status is-empty', role: 'status', 'aria-live': 'polite' });
        const emailSave = el('button', { type: 'submit', class: 'cn-button primary', text: t('Lưu email', 'Save email') });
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
        }, false);
        verifySend.classList.add('cn-auth-secondary-action');
        function renderEmailStatus(status) {
            emailInput.value = status.email || '';
            const hasEmail = Boolean(status.email);
            emailStatus.textContent = hasEmail
                ? status.verified
                    ? t('Email đã được xác nhận.', 'Email is verified.')
                    : t('Email chưa được xác nhận.', 'Email is not verified yet.')
                : t('Chưa có email nào cho tài khoản này.', 'No email is set for this account.');
            emailStatus.classList.toggle('is-ok', hasEmail && Boolean(status.verified));
            emailStatus.classList.toggle('is-warn', hasEmail && !status.verified);
            emailStatus.classList.toggle('is-empty', !hasEmail);
        }
        const emailForm = el('form', {
            class: 'cn-form cn-auth-form cn-auth-email-form',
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
        const initials = String(user.name || '?')
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((part) => part[0] || '')
            .join('')
            .toUpperCase() || '?';
        const accountHead = el('header', { class: 'cn-auth-account-head' }, [
            el('span', { class: 'cn-auth-avatar', 'aria-hidden': 'true', text: initials }),
            el('div', { class: 'cn-auth-account-identity' }, [
                el('p', { class: 'cn-auth-eyebrow', text: t('Tài khoản CodeNavi', 'CodeNavi account') }),
                el('h2', { class: 'cn-auth-heading', text: user.name }),
                el('p', { class: 'cn-auth-sub', text: t('Tài khoản đang đăng nhập.', 'This account is signed in.') }),
            ]),
            el('div', { class: 'cn-auth-account-actions' }, [logout]),
        ]);
        const emailSection = el('section', {
            class: 'cn-auth-section',
            'aria-labelledby': 'cn-auth-email-heading',
        }, [
            el('div', { class: 'cn-auth-section-head' }, [
                el('span', { class: 'cn-auth-section-icon', 'aria-hidden': 'true' }, [icon('mail', { size: 16 })]),
                el('h3', { id: 'cn-auth-email-heading', text: t('Xác minh email', 'Email verification') }),
            ]),
            emailStatus,
            emailForm,
        ]);
        const passwordSection = el('section', {
            class: 'cn-auth-section',
            'aria-labelledby': 'cn-auth-password-heading',
        }, [
            el('div', { class: 'cn-auth-section-head' }, [
                el('span', { class: 'cn-auth-section-icon', 'aria-hidden': 'true' }, [icon('lock', { size: 16 })]),
                el('h3', { id: 'cn-auth-password-heading', text: t('Bảo mật mật khẩu', 'Password security') }),
            ]),
            passwordForm,
        ]);
        card.replaceChildren(accountHead, el('div', { class: 'cn-auth-sections' }, [emailSection, passwordSection]));
    }


    function renderReset(token) {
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
                    clearTimeout(resetTimer);
                    resetTimer = setTimeout(() => { location.replace(`${base}/account`); }, 1200);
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

    function renderVerify(token) {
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
            onclick: () => location.reload(),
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
            if (disposed.value) return;
            statusLine.className = 'cn-auth-status is-ok';
            statusLine.textContent = t('Email đã được xác nhận thành công.', 'Email verified successfully.');
        }).catch((error) => {
            if (disposed.value) return;
            statusLine.className = 'cn-auth-status is-error';
            statusLine.textContent = errorMessage(error);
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

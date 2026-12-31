/**
 * Vanilla DOM AI/Socratic Tutor Drawer (DeepSeek RAG + static fallback).
 * Uses `el()` + `AbortController` with zero React/AntD dependencies (P13 / RAG-07).
 * Uses unique `.cn-tutor-*` classes scoped to `@layer features` in `tutor.css`.
 */
import { el } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';
import { api as sendApi, guardedApi } from '../core/http/api.mjs';

/** Reads stay on raw api(); authenticated mutations use guardedApi() for CSRF refresh. */
const api = (path, body, options) => {
    const method =
        options?.method === undefined
            ? body === undefined ? 'GET' : 'POST'
            : String(options.method).toUpperCase();
    return method === 'GET' ? sendApi(path, body, options) : guardedApi(null, path, body, options);
};

const PILLAR_BY_MODE = Object.freeze({
    stdin_stdout: 'algorithm',
    function: 'algorithm',
    class_sequence: 'algorithm',
    sql_query: 'sql',
    design_pattern: 'patterns',
    system_design: 'sysdesign',
});

export function pillarForProblemMode(mode) {
    return PILLAR_BY_MODE[mode] || 'algorithm';
}

/**
 * Consent copy is resolved at call time, never frozen at module/factory init,
 * so a locale switch updates an already-mounted drawer (A32).
 */
export function consentLabelFor(state, translate = t) {
    switch (String(state)) {
        case 'granted':
            return translate('Đã bật lưu ngữ cảnh AI', 'AI context retention on');
        case 'pending':
            return translate('Đang tải trạng thái đồng ý…', 'Loading consent status…');
        case 'unavailable':
            return translate('Chưa đọc được trạng thái đồng ý', 'Consent status unavailable');
        default:
            return translate('Chưa bật lưu ngữ cảnh AI', 'AI context retention off');
    }
}

export function tutorDeniedMessage(reason, translate = t) {
    switch (String(reason || '')) {
        case 'contest-active-locked':
            return translate('AI Tutor tạm khóa trong lúc đang diễn ra kỳ thi.', 'AI Tutor is locked while a contest is active.');
        case 'consent-not-granted':
            return translate('Bật lưu ngữ cảnh AI để dùng AI Tutor.', 'Enable AI context retention to use AI Tutor.');
        case 'level-not-unlocked':
            return translate('Hoàn thành màn chơi trước để mở khóa AI Tutor.', 'Complete the previous level to unlock AI Tutor.');
        case 'exam-mode-locked':
            return translate('AI Tutor tạm khóa trong chế độ thi.', 'AI Tutor is locked in exam mode.');
        default:
            return translate('Yêu cầu bị từ chối bởi chính sách an toàn.', 'Request was denied by the safety policy.');
    }
}

export function isTutorAuthError(error) {
    return (
        error?.status === 401 ||
        ['SESSION_REQUIRED', 'UNAUTHORIZED', 'AUTHENTICATION_REQUIRED', 'SESSION_CHANGED'].includes(error?.code)
    );
}

export function tutorAuthMessage(translate = t) {
    return translate(
        'Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Hãy đăng nhập lại để dùng AI Tutor.',
        'Your session expired or you are signed out. Sign in again to use AI Tutor.',
    );
}

export function createTutorDrawer({ problem, mode = 'practice' }) {
    let open = false;
    let disposed = false;
    let activeController = null;
    let consentController = null;
    let consentState = 'revoked';
    let lastConsent = null;
    let consentFailed = false;
    let consentUpdateFailed = false;

    const triggerBtn = el('button', {
        type: 'button',
        class: 'cn-tutor-trigger',
        'data-action': 'open-tutor-drawer',
        'aria-expanded': 'false',
        'aria-controls': `cn-tutor-drawer-${problem?.problemId ?? 'default'}`,
        text: t('Gợi ý AI', 'AI Tutor'),
        onclick: () => toggle(),
    });

    const badgeEl = el('span', { class: 'cn-tutor-badge', text: t('Gợi ý tĩnh', 'Static Hint') });
    const consentBadge = el('span', {
        class: 'cn-tutor-consent',
        role: 'status',
        'aria-live': 'polite',
        hidden: true,
        text: '',
    });
    const consentToggle = el('button', {
        type: 'button',
        class: 'cn-tutor-consent-toggle cn-button small',
        hidden: true,
        text: t('Bật lưu ngữ cảnh AI', 'Enable AI context retention'),
        onclick: () => toggleConsent(),
    });
    const statusEl = el('p', { class: 'cn-tutor-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const answerEl = el('div', { class: 'cn-tutor-answer' });
    const citationsEl = el('div', { class: 'cn-tutor-citations', hidden: true });
    const questionInput = el('textarea', {
        class: 'cn-tutor-input',
        rows: 3,
        maxlength: 1000,
        placeholder: t('Hỏi gợi ý Socratic (không xin full code)…', 'Ask for a Socratic hint (no full solution code)…'),
        'aria-label': t('Câu hỏi gửi AI Tutor', 'Question for AI Tutor'),
    });
    const submitBtn = el('button', { type: 'submit', class: 'cn-tutor-submit', text: t('Hỏi gợi ý', 'Ask hint') });
    const closeBtn = el('button', {
        type: 'button',
        class: 'cn-tutor-close',
        'aria-label': t('Đóng AI Tutor', 'Close AI Tutor'),
        text: '✕',
        onclick: () => setOpen(false),
    });

    const formEl = el('form', { class: 'cn-tutor-form', onsubmit: (ev) => { ev.preventDefault(); ask(); } }, [
        questionInput,
        el('div', { class: 'cn-tutor-actions' }, [
            el('span', { class: 'cn-tutor-note', text: t('Chế độ Socratic · có trích dẫn kiểm chứng', 'Socratic mode · citation-verified') }),
            submitBtn,
        ]),
    ]);

    const drawerEl = el('aside', {
        id: `cn-tutor-drawer-${problem?.problemId ?? 'default'}`,
        class: 'cn-tutor-drawer',
        role: 'complementary',
        'aria-label': t('Trợ lý học tập AI Tutor', 'AI Tutor Assistant'),
        hidden: true,
    }, [
        el('div', { class: 'cn-tutor-head' }, [
            el('div', { class: 'cn-tutor-title-wrap' }, [
                el('strong', { class: 'cn-tutor-title', text: t('AI Tutor (Socratic)', 'AI Tutor (Socratic)') }),
                badgeEl,
            ]),
            closeBtn,
        ]),
        el('div', { class: 'cn-tutor-consent-row' }, [consentBadge, consentToggle]),
        formEl,
        statusEl,
        answerEl,
        citationsEl,
    ]);

    function renderConsent(consent) {
        if (disposed) return;
        const state = String(consent?.consentState || 'revoked');
        const granted = Boolean(consent?.granted ?? state === 'granted');
        lastConsent = consent ?? null;
        consentFailed = false;
        consentUpdateFailed = false;
        consentBadge.hidden = false;
        consentBadge.className = `cn-tutor-consent is-${granted ? 'granted' : 'revoked'}`;
        consentBadge.textContent = consent?.erasureInProgress
            ? t('Đang xoá dữ liệu AI — tạm khóa', 'AI data erasure in progress — locked')
            : consentLabelFor(state);
        consentToggle.hidden = Boolean(consent?.erasureInProgress);
        consentToggle.textContent = granted
            ? t('Tắt lưu ngữ cảnh AI', 'Turn off AI context retention')
            : t('Bật lưu ngữ cảnh AI', 'Enable AI context retention');
        consentToggle.disabled = false;
        consentState = state;
    }

    async function loadConsent() {
        if (disposed) return;
        consentBadge.hidden = false;
        consentBadge.textContent = consentLabelFor('pending');
        consentFailed = false;
        consentUpdateFailed = false;
        lastConsent = null;
        consentController?.abort();
        const controller = new AbortController();
        consentController = controller;
        try {
            const consent = await api(
                `/tutor/privacy/consent?problemId=${encodeURIComponent(String(Number(problem?.problemId) || 1))}`,
                undefined,
                { signal: controller.signal },
            );
            if (disposed || controller.signal.aborted) return;
            renderConsent(consent);
        } catch (err) {
            if (disposed || controller.signal.aborted || err?.name === 'AbortError') return;
            consentFailed = true;
            consentBadge.hidden = false;
            consentBadge.className = 'cn-tutor-consent is-unavailable';
            consentBadge.textContent = consentLabelFor('unavailable');
            consentToggle.hidden = true;
        } finally {
            if (consentController === controller) consentController = null;
        }
    }

    async function toggleConsent() {
        if (disposed || consentToggle.disabled) return;
        consentToggle.disabled = true;
        const next = consentState === 'granted' ? 'revoked' : 'granted';
        try {
            const consent = await api('/tutor/privacy/consent', {
                problemId: Number(problem?.problemId) || 1,
                consentState: next,
            });
            if (disposed) return;
            renderConsent(consent);
        } catch (err) {
            if (disposed || err?.name === 'AbortError') return;
            consentUpdateFailed = true;
            consentToggle.disabled = false;
            consentBadge.className = 'cn-tutor-consent is-unavailable';
            consentBadge.textContent = isTutorAuthError(err)
                ? tutorAuthMessage()
                : t(
                    'Không cập nhật được đồng ý — thử lại sau.',
                    'Could not update consent — try again later.',
                );
        }
    }

    function setOpen(next) {
        if (disposed) return;
        open = Boolean(next);
        drawerEl.hidden = !open;
        triggerBtn.setAttribute('aria-expanded', String(open));
        if (open) {
            questionInput.focus?.();
            loadConsent();
        } else {
            consentController?.abort();
            consentController = null;
        }
    }

    function toggle() {
        setOpen(!open);
    }

    function renderResponse(data) {
        const respMode = data?.mode || 'static_fallback';
        if (respMode === 'denied') {
            badgeEl.textContent = t('Bị khóa chính sách', 'Policy Locked');
            badgeEl.className = 'cn-tutor-badge is-denied';
            statusEl.hidden = false;
            statusEl.textContent = tutorDeniedMessage(data?.policyReason);
            answerEl.replaceChildren();
            citationsEl.replaceChildren();
            citationsEl.hidden = true;
            return;
        }
        if (respMode === 'deepseek_rag') {
            badgeEl.textContent = 'AI Tutor · DeepSeek';
            badgeEl.className = 'cn-tutor-badge is-ai';
        } else {
            badgeEl.textContent = t('Gợi ý tĩnh', 'Static Hint');
            badgeEl.className = 'cn-tutor-badge is-static';
        }
        statusEl.hidden = true;
        answerEl.replaceChildren(el('p', { class: 'cn-tutor-answer-text', text: String(data?.answer || '') }));
        const cites = Array.isArray(data?.citations) ? data.citations : [];
        if (cites.length) {
            citationsEl.hidden = false;
            citationsEl.replaceChildren(
                el('span', { class: 'cn-tutor-citations-label', text: t('Trích dẫn đã kiểm chứng:', 'Verified citations:') }),
                ...cites.map((c) => el('span', {
                    class: 'cn-tutor-citation-chip',
                    title: String(c.quote || ''),
                    text: `${c.sourceId || 'source'} · ${String(c.chunkId || '').slice(0, 8)}`,
                })),
            );
        } else {
            citationsEl.replaceChildren();
            citationsEl.hidden = true;
        }
    }

    async function ask() {
        if (disposed) return;
        const question = String(questionInput.value || '').trim();
        if (!question) {
            statusEl.hidden = false;
            statusEl.textContent = t('Vui lòng nhập câu hỏi trước khi gửi.', 'Please enter a question first.');
            return;
        }
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;
        submitBtn.disabled = true;
        statusEl.hidden = false;
        statusEl.textContent = t('Đang phân tích gợi ý…', 'Preparing Socratic hint…');
        try {
            const payload = {
                problemId: Number(problem?.problemId) || 1,
                pillar: pillarForProblemMode(problem?.mode),
                mode,
                question,
            };
            const data = await api('/tutor/ask', payload, { signal: controller.signal });
            if (disposed || controller.signal.aborted) return;
            renderResponse(data);
        } catch (err) {
            if (disposed || controller.signal.aborted || err?.name === 'AbortError') return;
            if (isTutorAuthError(err)) {
                badgeEl.textContent = t('Cần đăng nhập', 'Sign in required');
                badgeEl.className = 'cn-tutor-badge is-denied';
                statusEl.hidden = false;
                statusEl.textContent = tutorAuthMessage();
                answerEl.replaceChildren();
                citationsEl.replaceChildren();
                citationsEl.hidden = true;
                return;
            }
            badgeEl.textContent = t('Gợi ý tĩnh', 'Static Hint');
            badgeEl.className = 'cn-tutor-badge is-static';
            statusEl.hidden = false;
            statusEl.textContent = t(
                'Không kết nối được máy chủ AI Tutor — chuyển sang gợi ý tĩnh an toàn.',
                'AI Tutor service unavailable — using safe static guidance.',
            );
            answerEl.replaceChildren(el('p', {
                class: 'cn-tutor-answer-text',
                text: t(
                    'Hãy kiểm tra lại điều kiện biên, chạy thử với dữ liệu nhỏ và đối chiếu giả định độ phức tạp/chi phí của bạn.',
                    'Re-check edge cases, trace a minimal example by hand, and verify your complexity or cost assumptions.',
                ),
            }));
            citationsEl.replaceChildren();
            citationsEl.hidden = true;
        } finally {
            if (activeController === controller) activeController = null;
            if (!disposed) submitBtn.disabled = false;
        }
    }

    function refresh() {
        if (disposed) return;
        triggerBtn.textContent = t('Gợi ý AI', 'AI Tutor');
        submitBtn.textContent = t('Hỏi gợi ý', 'Ask hint');
        closeBtn.setAttribute('aria-label', t('Đóng AI Tutor', 'Close AI Tutor'));
        questionInput.setAttribute('placeholder', t('Hỏi gợi ý Socratic (không xin full code)…', 'Ask for a Socratic hint (no full solution code)…'));
        // A32: the consent row is live copy, so a locale switch must refresh it
        // without re-opening the drawer or re-issuing the consent GET.
        if (consentBadge.hidden) return;
        if (consentUpdateFailed) {
            consentBadge.className = 'cn-tutor-consent is-unavailable';
            consentBadge.textContent = t(
                'Không cập nhật được đồng ý — thử lại sau.',
                'Could not update consent — try again later.',
            );
        } else if (consentFailed) {
            consentBadge.className = 'cn-tutor-consent is-unavailable';
            consentBadge.textContent = consentLabelFor('unavailable');
        } else if (lastConsent) {
            renderConsent(lastConsent);
        } else {
            consentBadge.textContent = consentLabelFor('pending');
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        activeController?.abort();
        activeController = null;
        consentController?.abort();
        consentController = null;
    }

    return {
        triggerBtn,
        drawerEl,
        open: () => setOpen(true),
        close: () => setOpen(false),
        toggle,
        ask,
        renderResponse,
        loadConsent,
        renderConsent,
        toggleConsent,
        refresh,
        dispose,
    };
}

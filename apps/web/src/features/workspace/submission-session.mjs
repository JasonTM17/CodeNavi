import {
    operationFingerprint,
    boundedDelay,
    applyPolledRecord,
    customRunInput,
    isTerminalLifecycle,
    normalizeSubmissionRecord,
    normalizeSubmissionList,
} from '../../core/state/state.mjs';
import { uid, notice as defaultNotice } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, freshSession, clientState } from '../../core/http/api.mjs';

/**
 * Workspace submission, cancel, polling, and resume-after-reload session.
 * Enforces a single poll timer per active record, reuses idempotency keys per
 * operation fingerprint, and fences every async apply against dispose/switch.
 */
export function createWorkspaceSubmissionSession({
    main,
    pid,
    problem,
    isSysDesign,
    supportsCustom,
    viewSignal,
    live,
    getRuntime,
    getRunKind,
    getCustomInputValue,
    isAvailable,
    isRunAvailable,
    setBusyButtons = () => {},
    setCancelDisabled = () => {},
    setAvailability = () => {},
    onAfterSubmit = () => {},
    onRenderResult = () => {},
    onResume = () => {},
    onInvalidateSubmit = () => {},
    getClientState = () => clientState,
    apiFn = api,
    freshSessionFn = freshSession,
    noticeFn = defaultNotice,
    createId = () => uid(''),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    pollIntervalMs = 800,
    delayFn = boundedDelay,
    queryNoticeEl = () => (typeof document !== 'undefined' ? document.querySelector('#cn-notice') : null),
}) {
    let timer = null;
    let current = null;
    let pendingOperation = null;
    let pollCheckCount = 0;
    let pollRequestSeq = 0;
    let lost = 0;
    let sending = false;
    let cancelBusy = false;
    let reconnectNoticeShown = null;
    let disposed = false;

    const reconnectNoticeText = () =>
        t(
            'Mất kết nối tạm thời. Bài nộp vẫn được chấm; đang kết nối lại.',
            'Connection interrupted. Judging continues; reconnecting.',
        );

    function showReconnectNotice() {
        const message = reconnectNoticeText();
        const n = queryNoticeEl();
        const visibleText = n && !n.hidden ? (n.querySelector('.cn-notice-text')?.textContent ?? '') : '';
        if (visibleText === message) {
            reconnectNoticeShown = message;
            return;
        }
        reconnectNoticeShown = message;
        noticeFn(message);
    }

    function clearReconnectNotice() {
        if (!reconnectNoticeShown) return;
        const n = queryNoticeEl();
        const visibleText = n && !n.hidden ? (n.querySelector('.cn-notice-text')?.textContent ?? '') : '';
        if (visibleText === reconnectNoticeShown) noticeFn('');
        reconnectNoticeShown = null;
    }

    async function pollSubmission(expectedId) {
        const cs = getClientState();
        // Check session identity periodically (not on every 800ms tick) so an
        // account switch is still detected while cutting polling requests ~75%.
        pollCheckCount += 1;
        if (pollCheckCount === 1 || pollCheckCount % 4 === 0) {
            await freshSessionFn(main);
            if (!live() || cs.sessionInvalid) {
                throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
            }
        }
        try {
            return await apiFn(`/submissions/${expectedId}`, undefined, { signal: viewSignal });
        } catch (e) {
            if (e?.code !== 'SESSION_REQUIRED' && e?.code !== 'CSRF' && e?.code !== 'CSRF_INVALID') throw e;
            if (!live() || cs.sessionInvalid) throw e;
            await freshSessionFn(main);
            if (!live() || cs.sessionInvalid) throw e;
            return await apiFn(`/submissions/${expectedId}`, undefined, { signal: viewSignal });
        }
    }

    function schedulePoll(delay) {
        clearTimer(timer);
        timer = null;
        const cs = getClientState();
        if (
            disposed ||
            !live() ||
            cs.sessionInvalid ||
            !current ||
            isTerminalLifecycle(current.lifecycle)
        ) {
            return;
        }
        const expectedId = current.recordId;
        const requestSeq = ++pollRequestSeq;
        timer = setTimer(async () => {
            timer = null;
            // A poll armed before another caller (draft autosave) met an account
            // switch must not fire a stale read: the ended session is already
            // announced, so the armed tick is dropped instead of extending the
            // in-flight traffic the user can no longer act on.
            if (disposed || !live() || getClientState().sessionInvalid || requestSeq !== pollRequestSeq) return;
            try {
                const incoming = await pollSubmission(expectedId);
                if (
                    disposed ||
                    !live() ||
                    getClientState().sessionInvalid ||
                    requestSeq !== pollRequestSeq ||
                    current?.recordId !== expectedId
                ) {
                    return;
                }
                current = applyPolledRecord(current, expectedId, incoming);
                lost = 0;
                clearReconnectNotice();
                onRenderResult(current);
                schedulePoll(pollIntervalMs);
            } catch (e) {
                if (disposed || !live()) return;
                if (e?.code === 'SESSION_CHANGED') {
                    pendingOperation = null;
                    reconnectNoticeShown = null;
                    noticeFn(errorMessage(e), true);
                    return;
                }
                if (getClientState().sessionInvalid || requestSeq !== pollRequestSeq || current?.recordId !== expectedId) return;
                showReconnectNotice();
                schedulePoll(delayFn(++lost));
            }
        }, delay);
    }

    async function submit(purpose) {
        if (disposed || !live() || sending || !isAvailable() || (purpose === 'run' && !isRunAvailable())) return;
        sending = true;
        setBusyButtons(true);
        noticeFn('');
        reconnectNoticeShown = null;

        try {
            await freshSessionFn(main);
            if (disposed || !live()) return;
            const cs = getClientState();
            const source = cs.editor.getValue();
            if (isSysDesign) {
                try {
                    JSON.parse(source);
                } catch {
                    throw Object.assign(new Error('Invalid topology JSON'), {
                        code: 'INVALID_TOPOLOGY_JSON',
                    });
                }
            }
            const body = {
                problemId: problem.problemId,
                revisionId: problem.revisionId,
                runtimeId: getRuntime(),
                source,
            };
            if (purpose === 'run' && supportsCustom && getRunKind() === 'custom') {
                body.input = customRunInput(problem.mode, getCustomInputValue());
            }
            const fingerprint = `${purpose}:${operationFingerprint(body)}`;
            if (!pendingOperation || pendingOperation.fingerprint !== fingerprint) {
                pendingOperation = { fingerprint, key: createId() };
            }
            body.idempotencyKey = pendingOperation.key;
            const started = await apiFn(purpose === 'run' ? '/submissions/runs' : '/submissions', body);
            if (disposed || !live() || getClientState().sessionInvalid) return;
            pollRequestSeq += 1;
            current = normalizeSubmissionRecord(started);
            pendingOperation = null;
            if (purpose === 'submit') {
                onInvalidateSubmit(problem.problemId);
            }
            onAfterSubmit(current);
            onRenderResult(current);
            schedulePoll(0);
        } catch (e) {
            if (disposed || !live()) return;
            noticeFn(errorMessage(e), true);
        } finally {
            sending = false;
            if (!disposed && live()) setAvailability();
        }
    }

    async function cancel() {
        if (disposed || !live() || cancelBusy || !current) return;
        cancelBusy = true;
        setCancelDisabled(true);
        const expectedId = current.recordId;
        try {
            await freshSessionFn(main);
            // The cancel intent was captured for `expectedId`: still deliver it
            // even if a newer run starts meanwhile; only the response apply is fenced.
            if (disposed || !live() || getClientState().sessionInvalid) return;
            const incoming = await apiFn(`/submissions/${expectedId}/cancel`, {});
            if (disposed || !live() || getClientState().sessionInvalid || current?.recordId !== expectedId) return;
            pollRequestSeq += 1;
            const merged = current ? { ...current, ...incoming } : incoming;
            current = applyPolledRecord(current, expectedId, merged);
            if (isTerminalLifecycle(current?.lifecycle)) clearPollTimer();
            onRenderResult(current);
        } catch (e) {
            if (disposed || !live()) return;
            noticeFn(errorMessage(e), true);
        } finally {
            cancelBusy = false;
            if (!disposed && live()) setCancelDisabled(false);
        }
    }

    // L1: resume-after-reload — attach to the latest non-terminal submission
    // for this exact problem and keep polling it (800ms + backoff, unchanged).
    async function resumePendingSubmission() {
        const cs = getClientState();
        if (disposed || !live() || !cs.session?.user || cs.sessionInvalid) return;
        try {
            const raw = await apiFn(`/submissions?problemId=${pid}`, undefined, { signal: viewSignal });
            if (disposed || !live() || getClientState().sessionInvalid) return;
            const data = normalizeSubmissionList(raw, { problemId: pid });
            const pending = data.items.find((r) => r && !isTerminalLifecycle(r.lifecycle));
            if (!pending && data.localHistory && !current && !sending && data.items[0]) {
                current = data.items[0];
                onRenderResult(current);
                return;
            }
            if (!pending || (current && current.recordId === pending.recordId)) return;
            pollRequestSeq += 1;
            current = pending;
            onResume(current);
            onRenderResult(current);
            schedulePoll(0);
        } catch {
            // Resume is best-effort; a failed lookup must not break the view.
        }
    }

    function clearPollTimer() {
        clearTimer(timer);
        timer = null;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        clearPollTimer();
        reconnectNoticeShown = null;
    }

    return {
        submit,
        cancel,
        pollSubmission,
        schedulePoll,
        resumePendingSubmission,
        clearPollTimer,
        dispose,
        getCurrent: () => current,
        isSending: () => sending,
        hasActiveTimer: () => timer !== null,
    };
}

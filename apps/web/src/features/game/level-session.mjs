import { uid } from '../../core/ui/dom.mjs';
import { api, guardedApi } from '../../core/http/api.mjs';
import { errorMessage } from '../../core/i18n/i18n.mjs';
import { boundedDelay, isTerminalLifecycle, normalizeSubmissionRecord } from '../../core/state/state.mjs';

/**
 * Game level submission/polling session controller.
 * Keeps idempotency keys per (purpose, request) fingerprint so retries cannot
 * reserve a second daily run. Cancelling poll waits on UI dispose never
 * cancels the server-side grading job.
 */
export function createGameLevelSession({
    levelId,
    getRevisionId,
    getRuntime,
    getSource,
    live,
    isPattern = false,
    isCode = false,
    onBeforeStart = () => {},
    setControlsDisabled = () => {},
    setStatus = () => {},
    setRawStatus = () => {},
    formatError = (error) => errorMessage(error),
    onCanceled = () => {},
    onResult = async () => {},
    onProfileRefresh = () => {},
    apiFn = api,
    guardedApiFn = null,
    createId = () => uid(''),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    maxPollAttempts = 60,
    maxPollFailures = 8,
    pollIntervalMs = 500,
    delayFn = boundedDelay,
}) {
    let runSeq = 0;
    let activeController = null;
    let pendingOperation = null;
    const pollWaiters = new Set();
    // Injected apiFn keeps unit harnesses deterministic; production mutations
    // refresh the session/CSRF token first so cross-tab sessions stay valid.
    const mutate =
        typeof guardedApiFn === 'function'
            ? guardedApiFn
            : apiFn === api
              ? (path, body, options) => guardedApi(null, path, body, options)
              : apiFn;

    function waitForNextPoll(ms, signal) {
        if (signal?.aborted) return Promise.resolve();
        return new Promise((resolve) => {
            const waiter = { timer: null, resolve: null };
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimer(waiter.timer);
                pollWaiters.delete(waiter);
                signal?.removeEventListener('abort', finish);
                resolve();
            };
            waiter.resolve = finish;
            pollWaiters.add(waiter);
            waiter.timer = setTimer(finish, ms);
            signal?.addEventListener('abort', finish, { once: true });
        });
    }

    function cancelPollWaits() {
        for (const waiter of [...pollWaiters]) waiter.resolve();
    }

    // Same idempotency discipline as the practice workspace: an identical
    // design retains its key, so retrying cannot reserve a second daily run.
    function operationKey(purpose, body) {
        const fingerprint = `${purpose}:${JSON.stringify(body)}`;
        if (!pendingOperation || pendingOperation.fingerprint !== fingerprint) {
            pendingOperation = { fingerprint, key: createId(), recordId: null };
        }
        return pendingOperation.key;
    }

    async function poll(recordId, controller, seq) {
        let failures = 0;
        for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            let record;
            try {
                record = await apiFn(`/submissions/${encodeURIComponent(recordId)}`, undefined, {
                    signal: controller.signal,
                });
                failures = 0;
            } catch (error) {
                if (!live() || seq !== runSeq || controller.signal.aborted || error?.name === 'AbortError') return null;
                failures += 1;
                if (failures >= maxPollFailures) throw error;
                await waitForNextPoll(delayFn(failures - 1), controller.signal);
                continue;
            }
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            const normalized = normalizeSubmissionRecord(record);
            // Spring writes `canceled`/`cancelled` and `failed_infra`; the shared
            // terminal set also covers the double-l spelling (A26).
            if (isTerminalLifecycle(normalized?.lifecycle)) return normalized;
            await waitForNextPoll(pollIntervalMs, controller.signal);
        }
        throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
    }

    async function submit(purpose) {
        if (!live() || activeController) return;
        const source = getSource();
        if (source == null) return;
        onBeforeStart();
        const seq = ++runSeq;
        activeController?.abort();
        cancelPollWaits();
        const controller = new AbortController();
        activeController = controller;
        setControlsDisabled(true);
        setStatus(
            isPattern ? 'game.pattern.running' : isCode ? 'game.code.running' : 'game.running',
            {},
            'running',
            { announce: false },
        );
        let operation = null;
        try {
            const revisionId = getRevisionId();
            const runtime = getRuntime();
            const request = {
                problemId: Number(levelId),
                revisionId,
                runtimeId: runtime,
                source,
            };
            const key = operationKey(purpose, request);
            operation = pendingOperation;
            let recordId = operation?.recordId || null;
            if (!recordId) {
                const started =
                    purpose === 'submit'
                        ? await mutate(
                              '/game/runs',
                              {
                                  levelId: Number(levelId),
                                  topology: source,
                                  runtimeId: runtime,
                                  revisionId,
                                  idempotencyKey: key,
                              },
                              { signal: controller.signal },
                          )
                        : await mutate('/submissions/runs', { ...request, idempotencyKey: key }, { signal: controller.signal });
                if (!live() || seq !== runSeq || controller.signal.aborted) return;
                recordId = started.recordId || started._id || started.id;
                if (!recordId) throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
                if (pendingOperation === operation) operation.recordId = recordId;
            }
            const record = await poll(recordId, controller, seq);
            if (!record || !live() || seq !== runSeq) return;
            if (pendingOperation === operation) pendingOperation = null;
            if (record?.lifecycle === 'canceled') {
                onCanceled();
                setStatus('game.statusFailed', {}, 'crash');
                return;
            }
            await onResult(purpose, record, {
                signal: controller.signal,
                isCurrent: () => live() && seq === runSeq && !controller.signal.aborted,
            });
            if (!live() || seq !== runSeq) return;
            try {
                const nextProfile = await apiFn('/game/profile', undefined, { signal: controller.signal });
                if (live() && seq === runSeq) {
                    onProfileRefresh(nextProfile);
                }
            } catch {
                // A profile refresh failure must not turn a finished simulation
                // into a failed run; the next map/profile read can retry it.
            }
        } catch (error) {
            if (!live() || seq !== runSeq || error?.name === 'AbortError') return;
            setRawStatus(formatError(error));
        } finally {
            if (live() && seq === runSeq) {
                setControlsDisabled(false);
                activeController = null;
            }
        }
    }

    function dispose() {
        runSeq += 1;
        activeController?.abort();
        activeController = null;
        cancelPollWaits();
    }

    return {
        operationKey,
        poll,
        submit,
        waitForNextPoll,
        cancelPollWaits,
        dispose,
        isBusy: () => activeController !== null,
        getPendingOperation: () => pendingOperation,
    };
}

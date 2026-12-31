import { stringifyJson } from '../../core/state/state.mjs';
import {
    draftKey,
    customInputDraftKey,
    writeDraft,
    readDraftRaw,
    ownerIdentityOf,
} from '../../core/state/draft-store.mjs';
import { storage as defaultStorage } from '../../core/ui/dom.mjs';

/**
 * Workspace draft and custom-input persistence session.
 * Delegates storage, key scoping and pruning to core/state/draft-store.mjs (SSOT).
 */
export function createWorkspaceDraftSession({
    problem,
    getRuntime,
    getClientState,
    getCustomInput,
    getStarter,
    syncGutter = () => {},
    resetQuickSample = () => {},
    onStatusChange = () => {},
    draftKeyFn = draftKey,
    customInputDraftKeyFn = customInputDraftKey,
    writeDraftFn = writeDraft,
    storageRef = defaultStorage,
    localStorageRef,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    debounceMs = 300,
    draftSync = null,
}) {
    const mountedOwner = ownerIdentityOf(getClientState().session);
    let draftTimer = null;
    let customInputTimer = null;
    let lastSavedSource = null;
    let dirty = false;
    let restoringDraft = false;
    let draftStatusState = 'scoped';
    let syncState = draftSync ? 'idle' : 'off';

    const canWrite = () => {
        const cs = getClientState();
        if (cs.sessionInvalid || cs.suppressDraftWrite) return false;
        return ownerIdentityOf(cs.session) === mountedOwner;
    };

    /**
     * Remote 4-pillar sync (RD-04). Never blocks the local write: the local
     * draft is the SSOT, the remote copy is a background convenience that can
     * 409/429 without ever losing the learner's typing. `draftSync` is
     * optional, so the local-only session keeps working (offline, guest).
     */
    function syncRemoteNow(value) {
        if (!draftSync?.client || !canWrite()) return Promise.resolve({ ok: false, skipped: true });
        if (draftSync.client.isPaused()) {
            syncState = 'rate-limited';
            draftSync.onRetryAfter?.({
                retryAfterMs: draftSync.client.pauseRemainingMs(),
                resumeAt: draftSync.client.pauseUntilMs(),
            });
            return Promise.resolve({ ok: false, rateLimited: true });
        }
        if (draftSync.client.isAborted()) return Promise.resolve({ ok: false, aborted: true });
        syncState = 'syncing';
        return draftSync.client
            .pushDraft({
                track: draftSync.track,
                problemId: draftSync.problemId,
                language: draftSync.language,
                revisionId: draftSync.revisionId,
                content: value,
                // The client owns the optimistic-lock base per draft identity
                // (A16); passing a cached value from the previous language
                // leaked a `cpp` version into the `python` write.
            })
            .then((result) => {
                if (result.conflict) {
                    syncState = 'conflict';
                    draftSync.onConflict?.(result, { localCode: value });
                } else if (result.rateLimited) {
                    syncState = 'rate-limited';
                    draftSync.onRetryAfter?.({
                        retryAfterMs: result.retryAfterMs,
                        resumeAt: draftSync.client.pauseUntilMs(),
                    });
                } else if (result.ok) {
                    syncState = 'synced';
                } else {
                    syncState = 'offline';
                }
                return result;
            })
            .catch(() => {
                syncState = 'offline';
                return { ok: false, offline: true };
            });
    }

    const readRaw = (key) => readDraftRaw(key, localStorageRef);

    // P5: draft writes are debounced 300ms and skip unchanged values; flush on
    // runtime switch, pagehide/visibilitychange and view dispose.
    function flushDraft() {
        clearTimer(draftTimer);
        draftTimer = null;
        const cs = getClientState();
        if (!canWrite() || !cs.editor) return false;
        const key = draftKeyFn(cs.session, problem, getRuntime());
        if (!key) return false;
        const value = cs.editor.getValue();
        if (value === lastSavedSource) return false;
        if (writeDraftFn(key, value)) {
            lastSavedSource = value;
            draftStatusState = 'saved';
            if (draftSync) syncRemoteNow(value);
        } else {
            draftStatusState = 'unavailable';
        }
        onStatusChange(draftStatusState);
        return draftStatusState === 'saved';
    }

    function saveDraft() {
        if (restoringDraft) return;
        const cs = getClientState();
        if (!canWrite() || !cs.editor) return;
        if (cs.editor.getValue() === lastSavedSource) {
            dirty = false;
            return;
        }
        dirty = true;
        clearTimer(draftTimer);
        draftTimer = setTimer(flushDraft, debounceMs);
    }

    function flushCustomInput() {
        clearTimer(customInputTimer);
        customInputTimer = null;
        if (!canWrite()) return false;
        const customInput = getCustomInput?.();
        if (!customInput) return false;
        const cs = getClientState();
        const key = customInputDraftKeyFn(cs.session, problem, getRuntime());
        if (!key) return false;
        return Boolean(writeDraftFn(key, customInput.value));
    }

    function scheduleCustomInputSave() {
        resetQuickSample();
        if (!canWrite()) return;
        clearTimer(customInputTimer);
        customInputTimer = setTimer(flushCustomInput, debounceMs);
    }

    function restoreDraft() {
        const cs = getClientState();
        const runtime = getRuntime();
        const key = draftKeyFn(cs.session, problem, runtime);
        const value = readRaw(key);
        restoringDraft = true;
        try {
            cs.editor?.setValue(value ?? getStarter());
        } finally {
            restoringDraft = false;
        }
        syncGutter();
        lastSavedSource = cs.editor?.getValue?.() ?? null;
        const customInput = getCustomInput?.();
        if (customInput) {
            const inputKey = customInputDraftKeyFn(cs.session, problem, runtime);
            const sample = problem.samples?.[0]?.input;
            customInput.value =
                (inputKey ? storageRef.get(inputKey) : null) ??
                (problem.mode === 'stdin_stdout'
                    ? String(sample ?? '')
                    : stringifyJson(sample ?? [], 2));
        }
        resetQuickSample();
        dirty = false;
    }

    function clearTimers() {
        clearTimer(draftTimer);
        draftTimer = null;
        clearTimer(customInputTimer);
        customInputTimer = null;
    }

    function dispose() {
        flushDraft();
        flushCustomInput();
        clearTimers();
    }

    return {
        flushDraft,
        saveDraft,
        flushCustomInput,
        scheduleCustomInputSave,
        restoreDraft,
        clearTimers,
        dispose,
        currentDraftKey: () => draftKeyFn(getClientState().session, problem, getRuntime()),
        isDirty: () => dirty,
        getStatusState: () => draftStatusState,
        getMountedOwner: () => mountedOwner,
        canWrite,
        syncRemoteNow,
        getSyncState: () => syncState,
    };
}

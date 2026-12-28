import { draftKey, customInputDraftKey, writeDraft, stringifyJson } from '../../core/state/state.mjs';
import { storage as defaultStorage } from '../../core/ui/dom.mjs';

function ownerIdentityOf(session) {
    const domain = session?.domainId || 'default';
    const uid = session?.user?.id;
    return uid !== null && uid !== undefined && uid !== '' ? `${domain}:user:${uid}` : `${domain}:guest`;
}

/**
 * Workspace draft and custom-input persistence session.
 * Captures the owning account at mount so an account switch never flushes the
 * previous user's buffered source or custom input into the new user's key.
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
}) {
    const mountedOwner = ownerIdentityOf(getClientState().session);
    let draftTimer = null;
    let customInputTimer = null;
    let lastSavedSource = null;
    let dirty = false;
    let restoringDraft = false;
    let draftStatusState = 'scoped';

    const canWrite = () => {
        const cs = getClientState();
        if (cs.sessionInvalid || cs.suppressDraftWrite) return false;
        return ownerIdentityOf(cs.session) === mountedOwner;
    };

    const readRaw = (key) => {
        if (!key) return null;
        try {
            const target = localStorageRef !== undefined ? localStorageRef : (typeof localStorage !== 'undefined' ? localStorage : null);
            return target && typeof target.getItem === 'function' ? target.getItem(key) : null;
        } catch {
            return null;
        }
    };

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
    };
}

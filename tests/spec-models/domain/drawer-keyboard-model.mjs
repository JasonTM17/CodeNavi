/**
 * Pure drawer keyboard/resize/draft/focus-return state machine (Phase 5, TC-05).
 *
 * Zero imports and zero browser globals: every transition is a pure function
 * over plain serializable state, so the same rules run in Node unit tests and
 * inside the Chromium harness module.
 *
 * Rules encoded here:
 * - open/close transitions are idempotent; the overlay flag tracks the phase;
 * - width is always clamped inside [minWidth, maxWidth];
 * - canceling a resize restores the width captured when the resize began;
 * - a pending async save that resolves after close can never reopen the drawer,
 *   mount an overlay or overwrite the current draft;
 * - focus restoration to the opener is consumed exactly once per close session.
 */

export const DRAWER_PHASES = Object.freeze(['closed', 'open']);

export const DEFAULT_WIDTH = 420;
export const MIN_WIDTH = 320;
export const MAX_WIDTH = 720;
export const RESIZE_STEP = 24;
export const FOCUS_RETURN_EXPECTED = 1;

export const DRAWER_SAVE_OUTCOMES = Object.freeze([
    'saved',
    'saved-outdated-draft',
    'saved-after-close',
    'stale-token',
    'no-pending-save',
]);

export const DRAWER_KEY_ACTIONS = Object.freeze([
    'none',
    'closeDrawer',
    'cancelResize',
    'resizeBy',
    'resizeMin',
    'resizeMax',
]);

/** Clamp a width into [minWidth, maxWidth]; non-finite input falls to the low bound. */
export function clampWidth(width, minWidth = MIN_WIDTH, maxWidth = MAX_WIDTH) {
    const loRaw = Number.isFinite(minWidth) ? Math.round(minWidth) : MIN_WIDTH;
    const hiRaw = Number.isFinite(maxWidth) ? Math.round(maxWidth) : MAX_WIDTH;
    const low = Math.min(loRaw, hiRaw);
    const high = Math.max(loRaw, hiRaw);
    if (typeof width !== 'number' || !Number.isFinite(width)) return low;
    return Math.min(high, Math.max(low, Math.round(width)));
}

/** UTF-8 byte length without relying on any platform encoder. */
export function utf8ByteLength(text) {
    const value = String(text ?? '');
    let bytes = 0;
    for (const ch of value) {
        const cp = ch.codePointAt(0);
        if (cp <= 0x7f) bytes += 1;
        else if (cp <= 0x7ff) bytes += 2;
        else if (cp <= 0xffff) bytes += 3;
        else bytes += 4;
    }
    return bytes;
}

export function createDrawerState(options = {}) {
    const minRaw = Number.isFinite(options.minWidth) ? Math.round(options.minWidth) : MIN_WIDTH;
    const maxRaw = Number.isFinite(options.maxWidth) ? Math.round(options.maxWidth) : MAX_WIDTH;
    const minWidth = Math.min(minRaw, maxRaw);
    const maxWidth = Math.max(minRaw, maxRaw);
    const width = clampWidth(options.initialWidth ?? DEFAULT_WIDTH, minWidth, maxWidth);
    const draft = typeof options.initialDraft === 'string' ? options.initialDraft : '';
    return {
        phase: 'closed',
        width,
        minWidth,
        maxWidth,
        isResizing: false,
        resizeStartWidth: width,
        draft,
        draftVersion: 0,
        savedVersion: 0,
        saveTokenSeq: 0,
        pendingSaveToken: 0,
        pendingSaveVersion: null,
        lastSaveOutcome: null,
        lateSaveAfterCloseCount: 0,
        openCount: 0,
        closeCount: 0,
        closeReason: null,
        overlayMounted: false,
        focusReturnPending: false,
        focusReturned: false,
        focusReturnCount: 0,
        totalFocusReturns: 0,
        openerFocusEvents: 0,
    };
}

export function openDrawer(state) {
    if (!state || state.phase === 'open') return state;
    return {
        ...state,
        phase: 'open',
        overlayMounted: true,
        isResizing: false,
        resizeStartWidth: state.width,
        closeReason: null,
        openCount: state.openCount + 1,
        focusReturnPending: false,
        focusReturned: false,
        focusReturnCount: 0,
    };
}

export function closeDrawer(state, meta = {}) {
    if (!state || state.phase !== 'open') return state;
    return {
        ...state,
        phase: 'closed',
        overlayMounted: false,
        isResizing: false,
        resizeStartWidth: state.width,
        closeCount: state.closeCount + 1,
        closeReason: typeof meta.reason === 'string' ? meta.reason : 'unknown',
        focusReturnPending: true,
        focusReturned: false,
        focusReturnCount: 0,
    };
}

export function beginResize(state) {
    if (!state || state.phase !== 'open' || state.isResizing) return state;
    return {
        ...state,
        isResizing: true,
        resizeStartWidth: state.width,
    };
}

export function resizeDrawer(state, nextWidth) {
    if (!state || state.phase !== 'open') return state;
    const width = clampWidth(nextWidth, state.minWidth, state.maxWidth);
    return { ...state, width };
}

export function applyResizeDelta(state, delta, multiplier = 1) {
    if (!state || state.phase !== 'open') return state;
    const steps = Number.isFinite(delta) ? Math.round(delta) : 0;
    const scale = Number.isFinite(multiplier) ? multiplier : 1;
    return resizeDrawer(state, state.width + steps * scale * RESIZE_STEP);
}

export function commitResize(state) {
    if (!state || !state.isResizing) return state;
    return { ...state, isResizing: false, resizeStartWidth: state.width };
}

export function cancelResize(state) {
    if (!state || !state.isResizing) return state;
    return {
        ...state,
        width: clampWidth(state.resizeStartWidth, state.minWidth, state.maxWidth),
        isResizing: false,
    };
}

export function setDraft(state, text) {
    if (!state || state.phase !== 'open') return state;
    const value = String(text ?? '');
    if (value === state.draft) return state;
    return {
        ...state,
        draft: value,
        draftVersion: state.draftVersion + 1,
    };
}

export function scheduleDraftSave(state) {
    if (!state || state.phase !== 'open') return state;
    const seq = state.saveTokenSeq + 1;
    return {
        ...state,
        saveTokenSeq: seq,
        pendingSaveToken: seq,
        pendingSaveVersion: state.draftVersion,
    };
}

/**
 * Resolve an async draft save. The result never reopens the drawer, never
 * mounts an overlay and never rewrites the current draft text.
 */
export function resolveDraftSave(state, result = {}) {
    const baseEffects = { reopened: false, overwroteDraft: false };
    if (!state || state.pendingSaveToken === 0) {
        return { state, applied: false, reason: 'no-pending-save', effects: { ...baseEffects } };
    }
    if (result.token !== state.pendingSaveToken) {
        return { state, applied: false, reason: 'stale-token', effects: { ...baseEffects } };
    }
    const closedWhilePending = state.phase !== 'open';
    let reason;
    if (closedWhilePending) reason = 'saved-after-close';
    else if (state.pendingSaveVersion !== state.draftVersion) reason = 'saved-outdated-draft';
    else reason = 'saved';
    const savedVersion = state.pendingSaveVersion === null ? state.savedVersion : state.pendingSaveVersion;
    const next = {
        ...state,
        pendingSaveToken: 0,
        pendingSaveVersion: null,
        lastSaveOutcome: reason,
        savedVersion,
        lateSaveAfterCloseCount: closedWhilePending
            ? state.lateSaveAfterCloseCount + 1
            : state.lateSaveAfterCloseCount,
    };
    return { state: next, applied: true, reason, effects: { ...baseEffects } };
}

/** Consume the single focus-restore token granted by the latest close. */
export function consumeFocusRestore(state) {
    if (!state || state.phase !== 'closed') {
        return { state, focusOpener: false, reason: 'drawer-open' };
    }
    if (state.focusReturnPending !== true || state.focusReturned === true) {
        return {
            state,
            focusOpener: false,
            reason: state.focusReturned === true ? 'already-returned' : 'no-pending-restore',
        };
    }
    const next = {
        ...state,
        focusReturnPending: false,
        focusReturned: true,
        focusReturnCount: state.focusReturnCount + 1,
        totalFocusReturns: state.totalFocusReturns + 1,
    };
    return { state: next, focusOpener: true, reason: 'restore-once' };
}

export function recordOpenerFocus(state) {
    if (!state) return state;
    return { ...state, openerFocusEvents: state.openerFocusEvents + 1 };
}

export function resolveDrawerKeyAction(key, context = {}) {
    const phase = context.phase === 'open' ? 'open' : 'closed';
    const isResizing = context.isResizing === true;
    const activeRole = typeof context.activeRole === 'string' ? context.activeRole : 'other';
    if (key === 'Escape') {
        if (phase !== 'open') return { action: 'none', preventDefault: false };
        if (isResizing) return { action: 'cancelResize', preventDefault: true };
        return { action: 'closeDrawer', preventDefault: true };
    }
    if (phase !== 'open' || activeRole !== 'resizer') {
        return { action: 'none', preventDefault: false };
    }
    if (key === 'ArrowLeft') return { action: 'resizeBy', delta: -1, preventDefault: true };
    if (key === 'ArrowRight') return { action: 'resizeBy', delta: 1, preventDefault: true };
    if (key === 'Home') return { action: 'resizeMin', preventDefault: true };
    if (key === 'End') return { action: 'resizeMax', preventDefault: true };
    return { action: 'none', preventDefault: false };
}

/** Apply a key event resolved from the current phase/role. */
export function applyDrawerKeyAction(state, key, context = {}) {
    const resolved = resolveDrawerKeyAction(key, {
        phase: state.phase,
        isResizing: state.isResizing,
        activeRole: context.activeRole,
    });
    if (!resolved.preventDefault) {
        return { state, action: 'none', preventDefault: false };
    }
    if (resolved.action === 'cancelResize') {
        return { state: cancelResize(state), action: resolved.action, preventDefault: true };
    }
    if (resolved.action === 'closeDrawer') {
        return { state: closeDrawer(state, { reason: 'escape' }), action: resolved.action, preventDefault: true };
    }
    if (resolved.action === 'resizeBy') {
        return { state: applyResizeDelta(state, resolved.delta), action: resolved.action, preventDefault: true };
    }
    if (resolved.action === 'resizeMin') {
        return { state: resizeDrawer(state, state.minWidth), action: resolved.action, preventDefault: true };
    }
    if (resolved.action === 'resizeMax') {
        return { state: resizeDrawer(state, state.maxWidth), action: resolved.action, preventDefault: true };
    }
    return { state, action: 'none', preventDefault: false };
}

/** Overlay/phase/width/focus-once invariants for a single drawer state. */
export function evaluateDrawerInvariants(state) {
    if (!state) {
        return { ok: false, failures: ['missing-state'], phase: null, overlayMounted: false, expectedOverlayMounted: false };
    }
    const failures = [];
    const phaseValid = state.phase === 'open' || state.phase === 'closed';
    if (!phaseValid) failures.push('invalid-phase');
    const expectedOverlay = phaseValid && state.phase === 'open';
    if (state.overlayMounted !== expectedOverlay) {
        failures.push(expectedOverlay ? 'open-without-overlay' : 'leftover-overlay-after-close');
    }
    if (state.phase !== 'open' && state.isResizing === true) failures.push('resizing-while-closed');
    const widthWithinBounds = state.width === clampWidth(state.width, state.minWidth, state.maxWidth);
    if (!widthWithinBounds) failures.push('width-out-of-bounds');
    if (state.focusReturnCount > 1) failures.push('focus-returned-more-than-once');
    if (typeof state.draft !== 'string') failures.push('draft-not-string');
    return {
        ok: failures.length === 0,
        failures,
        phase: state.phase,
        overlayMounted: state.overlayMounted,
        expectedOverlayMounted: expectedOverlay,
        widthWithinBounds,
        focusReturnedAtMostOnce: state.focusReturnCount <= 1,
    };
}

/** Focus must return to the opener exactly once and leave focus on the opener. */
export function validateFocusReturn(metrics = {}) {
    const expected = FOCUS_RETURN_EXPECTED;
    const actual = Number.isFinite(metrics.openerFocusEvents) ? metrics.openerFocusEvents : 0;
    const activeElementIsOpener = metrics.activeElementIsOpener === true;
    const failures = [];
    if (actual !== expected) {
        if (actual === 0) failures.push('focus-not-restored');
        else if (actual > expected) failures.push('focus-restored-multiple-times');
        else failures.push('focus-count-mismatch');
    }
    if (!activeElementIsOpener) failures.push('active-element-not-opener');
    return { ok: failures.length === 0, expected, actual, activeElementIsOpener, failures };
}

/** Draft text and UTF-8 bytes must match exactly across resize/close/reopen. */
export function validateDraftPreservation(metrics = {}) {
    const beforeText = typeof metrics.beforeText === 'string' ? metrics.beforeText : '';
    const afterText = typeof metrics.afterText === 'string' ? metrics.afterText : '';
    const beforeUtf8 = utf8ByteLength(beforeText);
    const afterUtf8 = utf8ByteLength(afterText);
    const failures = [];
    if (beforeText !== afterText) failures.push('text-differs');
    if (beforeUtf8 !== afterUtf8) failures.push('utf8-bytes-differ');
    if (metrics.beforeUtf8Bytes !== undefined && metrics.beforeUtf8Bytes !== beforeUtf8) {
        failures.push('before-bytes-reported-mismatch');
    }
    if (metrics.afterUtf8Bytes !== undefined && metrics.afterUtf8Bytes !== afterUtf8) {
        failures.push('after-bytes-reported-mismatch');
    }
    return {
        ok: failures.length === 0,
        textEqual: beforeText === afterText,
        byteEqual: beforeUtf8 === afterUtf8,
        beforeUtf8Bytes: beforeUtf8,
        afterUtf8Bytes: afterUtf8,
        failures,
    };
}

/** No leftover overlay, body lock, inert background, listener or timer delta after close. */
export function validateOverlayCleanup(metrics = {}) {
    const failures = [];
    if (metrics.overlayElementCount !== 0) failures.push('overlay-elements-remain');
    if (metrics.visibleOverlayCount !== 0) failures.push('overlay-visible');
    if (metrics.dialogElementCount !== 0) failures.push('dialog-elements-remain');
    if (metrics.bodyHasModalClass !== false) failures.push('body-modal-class-left');
    if (metrics.bodyOverflowHidden !== false) failures.push('body-overflow-still-hidden');
    if (metrics.backgroundInert !== false) failures.push('background-still-inert');
    if (metrics.hitTestId !== metrics.expectedHitId) failures.push('hit-test-not-background');
    const listenerDelta = metrics.listenerDelta || {};
    if (listenerDelta.window !== 0 || listenerDelta.document !== 0 || listenerDelta.opener !== 0) {
        failures.push('listener-delta-nonzero');
    }
    const timerDelta = metrics.timerDelta || {};
    if (timerDelta.activeTimeouts !== 0 || timerDelta.activeIntervals !== 0) {
        failures.push('timer-delta-nonzero');
    }
    return { ok: failures.length === 0, failures };
}

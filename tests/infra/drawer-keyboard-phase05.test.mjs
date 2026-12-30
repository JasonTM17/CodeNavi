/**
 * Phase 5 TC-05 drawer keyboard/resize/draft/focus-return tests.
 *
 * - Pure model invariants over plain state (no DOM globals, no imports).
 * - Real Chromium `runAudit()` compared byte/structure-identically
 *   (`assert.deepStrictEqual`) against the committed canonical evidence JSON,
 *   with explicit per-clause assertions so the oracle cannot silently weaken.
 *
 * Never reads planning folders or VCS metadata. Run:
 *   node --test --test-concurrency=1 tests/infra/drawer-keyboard-phase05.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    runAudit,
    serializeCanonical,
    computePayloadSha256,
    EVIDENCE_REL,
    MODEL_REL,
    DRAFT_TEXT,
    EXPECTED_FORWARD_TAB_IDS,
    EXPECTED_BACKWARD_TAB_IDS,
} from '../../infra/release/drawer-keyboard-phase05-audit.mjs';
import * as model from '../spec-models/domain/drawer-keyboard-model.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

function openWithDraft(text = '') {
    let state = model.openDrawer(model.createDrawerState());
    if (text) state = model.setDraft(state, text);
    return state;
}

test('model is pure: zero imports and zero DOM global references', () => {
    const src = readFileSync(join(ROOT, ...MODEL_REL.split('/')), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(/^\s*import\s/m.test(src), false, 'pure model has zero imports');
    assert.equal(/^\s*export\s.*\bfrom\b/m.test(src), false, 'pure model has zero re-exports');
    for (const token of ['window.', 'document.', 'HTMLElement', 'getComputedStyle(', 'localStorage', 'fetch(', 'process.']) {
        assert.equal(src.includes(token), false, `model must not reference ${token}`);
    }
});

test('clampWidth bounds, rounding, non-finite fallback and inverted bounds', () => {
    assert.equal(model.clampWidth(200), 320);
    assert.equal(model.clampWidth(900), 720);
    assert.equal(model.clampWidth(500), 500);
    assert.equal(model.clampWidth(500.6), 501);
    assert.equal(model.clampWidth(Number.NaN), 320);
    assert.equal(model.clampWidth('500'), 320);
    assert.equal(model.clampWidth(Infinity), 320);
    assert.equal(model.clampWidth(500, 700, 300), 500, 'inverted bounds still clamp inside [300,700]');
    assert.equal(model.clampWidth(100, 700, 300), 300);
    assert.equal(model.clampWidth(900, 700, 300), 700);
    const s = model.createDrawerState({ initialWidth: 5000, minWidth: 300, maxWidth: 600 });
    assert.equal(s.width, 600);
    assert.equal(s.minWidth, 300);
    assert.equal(s.maxWidth, 600);
});

test('open/close transitions are idempotent and keep the overlay invariant', () => {
    const closed = model.createDrawerState();
    assert.equal(closed.phase, 'closed');
    assert.equal(closed.overlayMounted, false);
    assert.equal(model.evaluateDrawerInvariants(closed).ok, true);
    assert.deepEqual(model.evaluateDrawerInvariants(closed).failures, []);

    const opened = model.openDrawer(closed);
    assert.equal(opened.phase, 'open');
    assert.equal(opened.overlayMounted, true);
    assert.equal(opened.openCount, 1);
    assert.equal(model.openDrawer(opened), opened, 'second open is a no-op');
    assert.equal(model.evaluateDrawerInvariants(opened).ok, true);

    const closedAgain = model.closeDrawer(opened, { reason: 'escape' });
    assert.equal(closedAgain.phase, 'closed');
    assert.equal(closedAgain.overlayMounted, false);
    assert.equal(closedAgain.closeCount, 1);
    assert.equal(closedAgain.closeReason, 'escape');
    assert.equal(closedAgain.focusReturnPending, true);
    assert.equal(model.closeDrawer(closedAgain, { reason: 'escape' }), closedAgain, 'second close is a no-op');
    assert.equal(model.evaluateDrawerInvariants(closedAgain).ok, true);

    const buggy = { ...closedAgain, overlayMounted: true };
    const verdict = model.evaluateDrawerInvariants(buggy);
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.failures, ['leftover-overlay-after-close']);
    const resizingClosed = model.evaluateDrawerInvariants({ ...closedAgain, isResizing: true });
    assert.equal(resizingClosed.ok, false);
    assert.ok(resizingClosed.failures.includes('resizing-while-closed'));
    const badWidth = model.evaluateDrawerInvariants({ ...opened, width: 9999 });
    assert.equal(badWidth.ok, false);
    assert.ok(badWidth.failures.includes('width-out-of-bounds'));
});

test('resize clamps, commits, cancels back to start width and preserves the draft', () => {
    let s = openWithDraft('nháp giữ nguyên');
    assert.equal(s.width, 420);
    assert.equal(model.resizeDrawer(s, 9999).width, 720);
    assert.equal(model.resizeDrawer(s, -50).width, 320);
    assert.equal(model.applyResizeDelta(s, 1).width, 444);
    assert.equal(model.applyResizeDelta(s, -1).width, 396);

    const dragStart = model.beginResize(s);
    assert.equal(dragStart.isResizing, true);
    assert.equal(dragStart.resizeStartWidth, 420);
    const dragged = model.resizeDrawer(dragStart, 580);
    assert.equal(dragged.width, 580);
    assert.equal(dragged.draft, 'nháp giữ nguyên');
    assert.equal(model.cancelResize(dragged).width, 420);
    assert.equal(model.cancelResize(dragged).isResizing, false);
    const committed = model.commitResize(dragged);
    assert.equal(committed.width, 580);
    assert.equal(committed.isResizing, false);
    assert.equal(committed.resizeStartWidth, 580);
    assert.equal(model.beginResize(dragged), dragged, 'cannot start resize while already resizing');
    assert.equal(model.beginResize(committed).isResizing, true, 'committed state can start a new resize');
    assert.equal(model.resizeDrawer(model.createDrawerState(), 500).width, 420, 'closed drawer ignores resize');
    assert.equal(model.beginResize(model.createDrawerState()).isResizing, false);
    assert.equal(model.cancelResize(s), s, 'cancel without active resize is a no-op');
});

test('keyboard resolver: Escape cancels resize or closes; resizer arrows/Home/End resize', () => {
    assert.deepEqual(model.resolveDrawerKeyAction('Escape', { phase: 'closed' }), { action: 'none', preventDefault: false });
    assert.deepEqual(model.resolveDrawerKeyAction('Escape', { phase: 'open', isResizing: false }), { action: 'closeDrawer', preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('Escape', { phase: 'open', isResizing: true }), { action: 'cancelResize', preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('ArrowRight', { phase: 'open', activeRole: 'resizer' }), { action: 'resizeBy', delta: 1, preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('ArrowLeft', { phase: 'open', activeRole: 'resizer' }), { action: 'resizeBy', delta: -1, preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('Home', { phase: 'open', activeRole: 'resizer' }), { action: 'resizeMin', preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('End', { phase: 'open', activeRole: 'resizer' }), { action: 'resizeMax', preventDefault: true });
    assert.deepEqual(model.resolveDrawerKeyAction('ArrowRight', { phase: 'open', activeRole: 'other' }), { action: 'none', preventDefault: false });
    assert.deepEqual(model.resolveDrawerKeyAction('ArrowRight', { phase: 'closed', activeRole: 'resizer' }), { action: 'none', preventDefault: false });

    let s = openWithDraft('abc');
    s = model.applyDrawerKeyAction(s, 'ArrowRight', { activeRole: 'resizer' }).state;
    assert.equal(s.width, 444);
    s = model.applyDrawerKeyAction(s, 'End', { activeRole: 'resizer' }).state;
    assert.equal(s.width, 720);
    s = model.applyDrawerKeyAction(s, 'Home', { activeRole: 'resizer' }).state;
    assert.equal(s.width, 320);

    const resizing = model.beginResize(model.resizeDrawer(s, 500));
    const cancelled = model.applyDrawerKeyAction(resizing, 'Escape', { activeRole: 'resizer' });
    assert.equal(cancelled.action, 'cancelResize');
    assert.equal(cancelled.state.width, 500);
    assert.equal(cancelled.state.isResizing, false);
    assert.equal(cancelled.state.phase, 'open');
    assert.equal(cancelled.state.overlayMounted, true);

    const closed = model.applyDrawerKeyAction(cancelled.state, 'Escape', { activeRole: 'resizer' });
    assert.equal(closed.action, 'closeDrawer');
    assert.equal(closed.state.phase, 'closed');
    assert.equal(closed.state.overlayMounted, false);
    const noop = model.applyDrawerKeyAction(closed.state, 'Escape', { activeRole: 'resizer' });
    assert.equal(noop.action, 'none');
    assert.equal(noop.state.closeCount, 1);
});

test('focus returns exactly once per close session and validators reject 0 or 2 events', () => {
    let s = model.openDrawer(model.createDrawerState());
    s = model.closeDrawer(s, { reason: 'escape' });
    const first = model.consumeFocusRestore(s);
    assert.equal(first.focusOpener, true);
    assert.equal(first.state.focusReturnCount, 1);
    assert.equal(first.state.totalFocusReturns, 1);
    assert.equal(first.state.focusReturned, true);
    const second = model.consumeFocusRestore(first.state);
    assert.equal(second.focusOpener, false);
    assert.equal(second.reason, 'already-returned');
    assert.equal(second.state.focusReturnCount, 1);

    let reopened = model.openDrawer(first.state);
    assert.equal(reopened.focusReturnCount, 0);
    assert.equal(reopened.focusReturned, false);
    assert.equal(model.consumeFocusRestore(reopened).focusOpener, false, 'open drawer has no focus restore');
    reopened = model.closeDrawer(reopened, { reason: 'close-button' });
    const nextSession = model.consumeFocusRestore(reopened);
    assert.equal(nextSession.focusOpener, true);
    assert.equal(nextSession.state.focusReturnCount, 1, 'per-session count resets');
    assert.equal(nextSession.state.totalFocusReturns, 2, 'cumulative count keeps history');
    assert.equal(model.consumeFocusRestore(nextSession.state).focusOpener, false, 'closed state consumed once only');

    assert.deepEqual(model.validateFocusReturn({ openerFocusEvents: 1, activeElementIsOpener: true }), {
        ok: true, expected: 1, actual: 1, activeElementIsOpener: true, failures: [],
    });
    const zero = model.validateFocusReturn({ openerFocusEvents: 0, activeElementIsOpener: false });
    assert.equal(zero.ok, false);
    assert.deepEqual(zero.failures, ['focus-not-restored', 'active-element-not-opener']);
    const two = model.validateFocusReturn({ openerFocusEvents: 2, activeElementIsOpener: true });
    assert.equal(two.ok, false);
    assert.deepEqual(two.failures, ['focus-restored-multiple-times']);
    const wrongTarget = model.validateFocusReturn({ openerFocusEvents: 1, activeElementIsOpener: false });
    assert.equal(wrongTarget.ok, false);
    assert.deepEqual(wrongTarget.failures, ['active-element-not-opener']);
    assert.equal(model.recordOpenerFocus(model.createDrawerState()).openerFocusEvents, 1);
});

test('draft preservation: UTF-8 bytes, resize/close/reopen equality and stale async save guard', () => {
    assert.equal(model.utf8ByteLength('abc'), 3);
    assert.equal(model.utf8ByteLength('ăâđêôơư'), 14);
    assert.equal(model.utf8ByteLength('🚀✨'), 7);
    assert.equal(model.utf8ByteLength(DRAFT_TEXT), Buffer.byteLength(DRAFT_TEXT, 'utf8'));
    assert.equal(model.utf8ByteLength(DRAFT_TEXT), 491);

    let s = model.createDrawerState();
    assert.equal(model.setDraft(s, 'không mở thì không sửa').draft, '', 'closed drawer ignores draft edits');
    s = model.openDrawer(s);
    s = model.setDraft(s, DRAFT_TEXT);
    assert.equal(s.draftVersion, 1);
    assert.equal(model.setDraft(s, DRAFT_TEXT), s, 'same text does not bump version');
    const bytesBefore = model.utf8ByteLength(s.draft);
    s = model.beginResize(s);
    s = model.resizeDrawer(s, 600);
    s = model.cancelResize(s);
    s = model.resizeDrawer(s, 368);
    assert.equal(s.draft, DRAFT_TEXT);
    assert.equal(model.utf8ByteLength(s.draft), bytesBefore);

    s = model.scheduleDraftSave(s);
    assert.equal(s.pendingSaveToken, 1);
    const token = s.pendingSaveToken;
    const stale = model.resolveDraftSave(s, { token: 99, savedText: 'cũ' });
    assert.equal(stale.applied, false);
    assert.equal(stale.reason, 'stale-token');
    assert.equal(stale.state.pendingSaveToken, 1);
    assert.deepEqual(stale.effects, { reopened: false, overwroteDraft: false });

    const savedOpen = model.resolveDraftSave(s, { token, savedText: DRAFT_TEXT });
    assert.equal(savedOpen.applied, true);
    assert.equal(savedOpen.reason, 'saved');
    assert.equal(savedOpen.state.pendingSaveToken, 0);
    assert.equal(savedOpen.state.savedVersion, 1);
    const duplicate = model.resolveDraftSave(savedOpen.state, { token, savedText: DRAFT_TEXT });
    assert.equal(duplicate.applied, false);
    assert.equal(duplicate.reason, 'no-pending-save');

    // Outdated draft version: save resolved after a newer edit never rewrites the draft.
    let edited = model.openDrawer(model.createDrawerState());
    edited = model.setDraft(edited, 'bản một');
    edited = model.scheduleDraftSave(edited);
    const oldToken = edited.pendingSaveToken;
    edited = model.setDraft(edited, 'bản hai mới hơn');
    const outdated = model.resolveDraftSave(edited, { token: oldToken, savedText: 'bản một' });
    assert.equal(outdated.applied, true);
    assert.equal(outdated.reason, 'saved-outdated-draft');
    assert.equal(outdated.state.draft, 'bản hai mới hơn');
    assert.equal(outdated.state.savedVersion, 1);

    // Close while a save is pending: late resolve must not reopen or overwrite.
    let pending = model.openDrawer(model.createDrawerState());
    pending = model.setDraft(pending, DRAFT_TEXT);
    pending = model.scheduleDraftSave(pending);
    const lateToken = pending.pendingSaveToken;
    pending = model.closeDrawer(pending, { reason: 'escape' });
    assert.equal(pending.pendingSaveToken, lateToken, 'pending save survives close in model state');
    const late = model.resolveDraftSave(pending, { token: lateToken, savedText: 'bản cũ' });
    assert.equal(late.applied, true);
    assert.equal(late.reason, 'saved-after-close');
    assert.deepEqual(late.effects, { reopened: false, overwroteDraft: false });
    assert.equal(late.state.phase, 'closed');
    assert.equal(late.state.overlayMounted, false);
    assert.equal(late.state.openCount, 1);
    assert.equal(late.state.closeCount, 1);
    assert.equal(late.state.draft, DRAFT_TEXT);
    assert.equal(late.state.lastSaveOutcome, 'saved-after-close');
    assert.equal(late.state.lateSaveAfterCloseCount, 1);
    assert.equal(model.evaluateDrawerInvariants(late.state).ok, true);
    const noSave = model.resolveDraftSave(model.createDrawerState(), { token: 1 });
    assert.equal(noSave.applied, false);
    assert.equal(noSave.reason, 'no-pending-save');

    const preserved = model.validateDraftPreservation({ beforeText: DRAFT_TEXT, afterText: DRAFT_TEXT });
    assert.equal(preserved.ok, true);
    assert.equal(preserved.beforeUtf8Bytes, 491);
    assert.equal(preserved.afterUtf8Bytes, 491);
    const changed = model.validateDraftPreservation({ beforeText: DRAFT_TEXT, afterText: `${DRAFT_TEXT} ` });
    assert.equal(changed.ok, false);
    assert.ok(changed.failures.includes('text-differs'));
    assert.ok(changed.failures.includes('utf8-bytes-differ'));
});

test('overlay cleanup validator accepts clean close and rejects every leftover class', () => {
    const clean = {
        overlayElementCount: 0,
        visibleOverlayCount: 0,
        dialogElementCount: 0,
        bodyHasModalClass: false,
        bodyOverflowHidden: false,
        backgroundInert: false,
        hitTestId: 'background-action',
        expectedHitId: 'background-action',
        listenerDelta: { window: 0, document: 0, opener: 0 },
        timerDelta: { activeTimeouts: 0, activeIntervals: 0 },
    };
    assert.deepEqual(model.validateOverlayCleanup(clean), { ok: true, failures: [] });
    const cases = [
        [{ overlayElementCount: 1 }, 'overlay-elements-remain'],
        [{ visibleOverlayCount: 1 }, 'overlay-visible'],
        [{ dialogElementCount: 1 }, 'dialog-elements-remain'],
        [{ bodyHasModalClass: true }, 'body-modal-class-left'],
        [{ bodyOverflowHidden: true }, 'body-overflow-still-hidden'],
        [{ backgroundInert: true }, 'background-still-inert'],
        [{ hitTestId: 'drawer-layer' }, 'hit-test-not-background'],
        [{ listenerDelta: { window: 1, document: 0, opener: 0 } }, 'listener-delta-nonzero'],
        [{ listenerDelta: { window: 0, document: 1, opener: 0 } }, 'listener-delta-nonzero'],
        [{ listenerDelta: { window: 0, document: 0, opener: 1 } }, 'listener-delta-nonzero'],
        [{ timerDelta: { activeTimeouts: 1, activeIntervals: 0 } }, 'timer-delta-nonzero'],
        [{ timerDelta: { activeTimeouts: 0, activeIntervals: 1 } }, 'timer-delta-nonzero'],
    ];
    for (const [patch, failure] of cases) {
        const verdict = model.validateOverlayCleanup({ ...clean, ...patch });
        assert.equal(verdict.ok, false, `expected failure ${failure}`);
        assert.ok(verdict.failures.includes(failure), `expected ${failure} in ${verdict.failures.join(',')}`);
    }
});

test('canonical evidence JSON is LF, hash-valid and equals a fresh real Chromium runAudit()', { timeout: 118000 }, async () => {
    const raw = readFileSync(join(ROOT, ...EVIDENCE_REL.split('/')), 'utf8');
    assert.equal(raw.includes('\r'), false, 'evidence JSON is LF only');
    assert.ok(raw.endsWith('\n') && !raw.endsWith('\n\n'), 'single trailing newline');
    const saved = JSON.parse(raw);
    assert.equal(serializeCanonical(saved), raw, 'canonical key-sorted serialization');
    assert.equal(computePayloadSha256(saved), saved.payloadSha256, 'payload SHA-256 matches canonical payload');

    const measured = await runAudit({ rootDir: ROOT });
    assert.equal(computePayloadSha256(measured), measured.payloadSha256, 'live payload SHA-256 matches canonical payload');
    assert.equal(measured.allChecksPassed, true, 'all live drawer audit checks passed');
    if (process.platform === 'win32') {
        assert.deepEqual(measured, saved, 'deterministic real Chromium audit equals committed canonical evidence');
    } else {
        // Cross-OS default monospace font line-height (Windows DirectWrite vs Ubuntu FreeType)
        // shifts textarea scrollTop by a few pixels while preserving exact scroll invariants.
        const d = measured.draft;
        for (const field of ['scrollTopAfterTyping', 'scrollTopAfterResizes', 'scrollTopBeforeClose', 'scrollTopAfterReopen']) {
            assert.ok(Number.isInteger(d[field]) && d[field] > 0, `${field} must be a positive integer`);
        }
        assert.ok(d.scrollTopAfterResizes >= d.scrollTopAfterTyping, 'scroll position stays scrolled down after resize');
        assert.equal(d.scrollTopBeforeClose, d.scrollTopAfterResizes, 'scrollTop before close matches scrollTop after resizes');
        assert.equal(d.scrollTopAfterReopen, d.scrollTopBeforeClose, 'restored scrollTop after reopen matches captured scrollTop before close');
        assert.equal(d.scrollPreserved, true, 'scrollPreserved invariant holds');

        const stripFontScrollMetrics = (doc) => {
            const clone = structuredClone(doc);
            clone.draft.scrollTopAfterTyping = '<font-scroll-top-after-typing>';
            clone.draft.scrollTopAfterResizes = '<font-scroll-top-after-resizes>';
            clone.draft.scrollTopBeforeClose = '<font-scroll-top-before-close>';
            clone.draft.scrollTopAfterReopen = '<font-scroll-top-after-reopen>';
            clone.payloadSha256 = '<host-env-dependent>';
            return clone;
        };
        assert.deepEqual(
            stripFontScrollMetrics(measured),
            stripFontScrollMetrics(saved),
            'deterministic real Chromium audit equals committed canonical evidence (excluding font-metric scrollTop pixels and payloadSha256)',
        );
    }

    assert.equal(saved.allChecksPassed, true);
    assert.equal(Object.values(saved.checks).every((v) => v === true), true);
    assert.deepEqual(saved.pageErrors, []);
    assert.equal(saved.scope.kind, 'HARNESS_WITH_CLEAN_HEAD_MODULES_PLUS_PURE_MODEL');
    assert.equal(saved.scope.hostSocketsListened, 0);
    assert.equal(saved.scope.productionWorkspaceViewWiringModified, false);
    assert.equal(saved.scope.productionWorkspaceViewWiringTested, false);
    assert.equal(saved.scope.dirtyWorkingTreeModulesImported, false);
    assert.deepEqual(saved.scopeLabels, {
        tc05: 'PASS_HARNESS_WITH_CLEAN_MODULES_REAL_CHROMIUM',
        productionScreenIntegration: 'NOT_RUN_PRODUCTION_SCREEN_INTEGRATION',
        screenReader: 'NOT_RUN_SCREEN_READER',
        physicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
        humanStudy: 'NOT_RUN_HUMAN_STUDY',
        githubActionsCi: 'NOT_RUN_CI',
    });

    // 1. Keyboard-only open: Enter and Space, zero mouse clicks, focus inside dialog.
    for (const open of [saved.keyboardOpen.enter, saved.keyboardOpen.space]) {
        assert.equal(open.ok, true);
        assert.equal(open.openClickDetail, 0);
        assert.equal(open.mouseClicksDuringOpen, 0);
        assert.equal(open.phase, 'open');
        assert.equal(open.dialogRole, 'dialog');
        assert.equal(open.ariaModal, 'true');
        assert.equal(open.focusInsideDialog, true);
        assert.equal(open.activeElementId, 'drawer-close');
        assert.equal(open.overlayPresent, true);
        assert.equal(open.overlayDisplay, 'flex');
        assert.equal(open.headerInert, true);
        assert.equal(open.mainInert, true);
        assert.equal(open.bodyHasModalClass, true);
        assert.equal(open.bodyOverflow, 'hidden');
        assert.equal(open.ariaExpanded, 'true');
    }
    assert.equal(saved.tabTrap.ok, true);
    assert.deepEqual(saved.tabTrap.forwardIds, EXPECTED_FORWARD_TAB_IDS);
    assert.deepEqual(saved.tabTrap.backwardIds, EXPECTED_BACKWARD_TAB_IDS);
    assert.equal(saved.tabTrap.allFocusStayedInsideDialog, true);

    // 2. Width resize: drag, keyboard steps, min/max clamping, cancel/escape mid-drag.
    assert.deepEqual(saved.resize.transitions.map((t) => [t.step, t.width]), [
        ['initial-open-default', 420],
        ['pointer-drag-left-140', 560],
        ['keyboard-arrow-right-step', 584],
        ['keyboard-end-clamp-max', 720],
        ['keyboard-arrow-right-at-max', 720],
        ['keyboard-home-clamp-min', 320],
        ['keyboard-arrow-left-at-min', 320],
        ['mid-drag-before-pointercancel', 420],
        ['pointercancel-restores-start-width', 320],
        ['mid-drag-before-escape', 380],
        ['escape-cancels-resize-only', 320],
        ['keyboard-arrow-right-twice-final', 368],
    ]);
    assert.equal(saved.resize.transitions.every((t) => t.withinBounds && t.ariaValueNow === String(t.width) && t.phase === 'open'), true);
    assert.equal(saved.resize.transitions.every((t) => t.draftUtf8Bytes === 491), true);
    assert.equal(saved.resize.widthSequenceOk, true);
    assert.equal(saved.resize.cancelMidDragRestoredWidth, true);
    assert.equal(saved.resize.escapeDuringResizeCancelledOnlyResize, true);
    assert.equal(saved.resize.escapeDuringResizePhaseStayedOpen, true);
    assert.equal(saved.resize.minWidth, 320);
    assert.equal(saved.resize.maxWidth, 720);

    // 3. Draft preserved byte-identically across resize/close/reopen, including late save.
    assert.equal(saved.draft.typedEqualsInput, true);
    assert.equal(saved.draft.typedText, DRAFT_TEXT);
    assert.equal(saved.draft.typedUtf8Bytes, 491);
    assert.equal(saved.draft.typedUtf8Bytes, Buffer.byteLength(DRAFT_TEXT, 'utf8'));
    assert.equal(saved.draft.overflowingBeforeClose, true);
    assert.equal(saved.draft.scrollTopBeforeClose, 127);
    assert.equal(saved.draft.scrollTopAfterReopen, 127);
    assert.equal(saved.draft.scrollPreserved, true);
    assert.equal(saved.draft.reopenValidation.ok, true);
    assert.equal(saved.draft.reopenValidation.textEqual, true);
    assert.equal(saved.draft.reopenValidation.byteEqual, true);
    assert.equal(saved.draft.reopenValidation.beforeUtf8Bytes, 491);
    assert.equal(saved.draft.reopenValidation.afterUtf8Bytes, 491);
    assert.equal(saved.draft.resizeValidation.ok, true);
    assert.equal(saved.draft.pendingSaveAtClose, true);
    assert.equal(saved.draft.pendingSaveToken, 1);
    assert.equal(saved.draft.lateSaveResolution.applied, true);
    assert.equal(saved.draft.lateSaveResolution.reason, 'saved-after-close');
    assert.deepEqual(saved.draft.lateSaveResolution.effects, { reopened: false, overwroteDraft: false });
    assert.equal(saved.draft.lateSaveResolution.phaseAfter, 'closed');
    assert.equal(saved.draft.lateSaveResolution.overlayMounted, false);
    assert.equal(saved.draft.lateSaveResolution.openCount, 1);
    assert.equal(saved.draft.lateSaveResolution.closeCount, 1);
    assert.equal(saved.draft.lateSaveResolution.drawerPanelCount, 0);
    assert.equal(saved.draft.lateSaveResolution.overlayElementCount, 0);
    assert.equal(saved.draft.lateSaveResolution.draft, DRAFT_TEXT);
    assert.equal(saved.draft.lateSaveStayedClosed, true);
    assert.equal(saved.draft.lateSaveFocusStable, true);
    assert.equal(saved.draft.ok, true);

    // 4. Focus returns to the exact opener exactly once per open->close session.
    const esc = saved.closeFocus.escape;
    assert.equal(esc.ok, true);
    assert.equal(esc.openerFocusEventsBeforeClose, 1);
    assert.equal(esc.openerFocusEventsImmediatelyAfterClose, 2);
    assert.equal(esc.openerFocusEventsAfter500ms, 2);
    assert.equal(esc.openerFocusEventsDeltaDuringCloseAnd500ms, 1);
    assert.equal(esc.openerFocusEventsDeltaImmediate, 1);
    assert.equal(esc.openerFocusinEventsDeltaDuringCloseAnd500ms, 1);
    assert.equal(esc.validation.ok, true);
    assert.equal(esc.validation.expected, 1);
    assert.equal(esc.validation.actual, 1);
    assert.equal(esc.activeElementIsOpener, true);
    assert.equal(esc.activeElementId, 'drawer-opener');
    assert.equal(esc.extraEscapeCloseCountAfter, 1);
    assert.equal(esc.extraEscapeFocusDelta, 0);
    assert.equal(esc.lateAddedControlFocusDelta, 0);
    assert.equal(esc.lateAddedControlKeepsOpenerFocused, true);

    const btn = saved.closeFocus.closeButtonEnter;
    assert.equal(btn.ok, true);
    assert.equal(btn.closeReason, 'close-button');
    assert.equal(btn.closeClickDetail, 0);
    assert.equal(btn.openerFocusEventsBeforeClose, 3);
    assert.equal(btn.openerFocusEventsAfter500ms, 4);
    assert.equal(btn.openerFocusEventsDeltaDuringCloseAnd500ms, 1);
    assert.equal(btn.openerFocusinEventsDeltaDuringCloseAnd500ms, 1);
    assert.equal(btn.validation.ok, true);
    assert.equal(btn.validation.actual, 1);
    assert.equal(btn.activeElementIsOpener, true);
    assert.equal(btn.extraEscapeCloseCountAfter, 2);
    assert.equal(btn.extraEscapeFocusDelta, 0);

    assert.equal(saved.closeFocus.closedStateInvariantsAfterFirstClose.ok, true);
    assert.equal(saved.closeFocus.closedStateInvariantsAfterSecondClose.ok, true);
    assert.equal(saved.closeFocus.openStateInvariantsControl.ok, true);
    assert.equal(saved.closeFocus.reopenState.widthPersisted, true);
    assert.equal(saved.closeFocus.reopenState.focusReturnCountAfterReopenReset, true);
    assert.equal(saved.closeFocus.ok, true);

    // 5. No leftover overlay, body lock, inert background, listeners or timers.
    const first = saved.overlayCleanup.afterFirstClose;
    const second = saved.overlayCleanup.afterSecondClose;
    assert.equal(first.overlayElementCount, 0);
    assert.equal(first.visibleOverlayCount, 0);
    assert.equal(first.dialogElementCount, 0);
    assert.equal(first.backdropCount, 0);
    assert.equal(first.drawerLayerCount, 0);
    assert.equal(first.bodyHasModalClass, false);
    assert.equal(first.bodyOverflowHidden, false);
    assert.equal(first.bodyOverflow, 'visible');
    assert.equal(first.headerInert, false);
    assert.equal(first.mainInert, false);
    assert.equal(first.hitTestId, 'background-action');
    assert.equal(first.hitTestExpectedId, 'background-action');
    assert.equal(first.backgroundClickDelta, 1);
    assert.deepEqual(first.immediateSnapshot, {
        phase: 'closed',
        overlayMountedState: false,
        overlayElementCount: 0,
        visibleOverlayCount: 0,
        dialogElementCount: 0,
        ariaExpanded: 'false',
    });
    assert.deepEqual(first.baselineCdpListeners, { window: 14, document: 0, opener: 3, background: 1 });
    assert.deepEqual(first.cdpListenersDuringOpen, { window: 14, document: 2, opener: 3, background: 1 });
    assert.deepEqual(first.cdpListenersAfterClose, first.baselineCdpListeners);
    assert.deepEqual(first.listenerDeltaDuringOpen, { window: 0, document: 2, opener: 0, background: 0 });
    assert.deepEqual(first.listenerDeltaAfterClose, { window: 0, document: 0, opener: 0, background: 0 });
    assert.deepEqual(first.timerDeltaAfterClose, { activeTimeouts: 0, activeIntervals: 0 });
    assert.equal(first.validation.ok, true);
    assert.equal(second.overlayElementCount, 0);
    assert.equal(second.visibleOverlayCount, 0);
    assert.equal(second.dialogElementCount, 0);
    assert.equal(second.bodyHasModalClass, false);
    assert.equal(second.bodyOverflowHidden, false);
    assert.equal(second.backgroundInert, false);
    assert.equal(second.hitTestId, 'background-action');
    assert.deepEqual(second.cdpListenersAfterClose, first.baselineCdpListeners);
    assert.deepEqual(second.listenerDeltaAfterClose, { window: 0, document: 0, opener: 0, background: 0 });
    assert.deepEqual(second.timerDeltaAfterClose, { activeTimeouts: 0, activeIntervals: 0 });
    assert.equal(second.validation.ok, true);
    assert.equal(saved.overlayCleanup.ok, true);

    // 6. Negative controls catch focus-restore defects in real Chromium and in the model.
    const noRestore = saved.negativeControls.noRestoreVariant;
    const doubleRestore = saved.negativeControls.doubleRestoreVariant;
    assert.equal(noRestore.variant, 'no-restore');
    assert.equal(noRestore.openerFocusEventsDelta, 0);
    assert.equal(noRestore.validation.ok, false);
    assert.equal(noRestore.validation.expected, 1);
    assert.equal(noRestore.validation.actual, 0);
    assert.deepEqual(noRestore.validation.failures, ['focus-not-restored', 'active-element-not-opener']);
    assert.equal(noRestore.activeId, null);
    assert.equal(noRestore.closeCount, 1);
    assert.equal(noRestore.overlayElementCount, 0);
    assert.deepEqual(noRestore.pageErrors, []);
    assert.equal(doubleRestore.variant, 'double-restore');
    assert.equal(doubleRestore.openerFocusEventsDelta, 2);
    assert.equal(doubleRestore.validation.ok, false);
    assert.equal(doubleRestore.validation.actual, 2);
    assert.deepEqual(doubleRestore.validation.failures, ['focus-restored-multiple-times']);
    assert.equal(doubleRestore.activeId, 'drawer-opener');
    assert.equal(doubleRestore.overlayElementCount, 0);
    assert.deepEqual(doubleRestore.pageErrors, []);
    assert.equal(saved.negativeControls.allModelChecksPassed, true);
    assert.equal(Object.values(saved.negativeControls.modelNegativeChecks).every(Boolean), true);
    assert.equal(saved.negativeControls.ok, true);
});

/**
 * Phase 29 accessibility keyboard/focus/keymap tests.
 *
 * - Pure model invariants over plain descriptors (no DOM globals in model).
 * - Real Chromium audit `runAudit()` compared byte/structure-identically
 *   (`assert.deepStrictEqual`) against canonical evidence JSON (zero volatile
 *   timing/random/host-path fields).
 *
 * Run: node --test tests/infra/a11y-phase29.test.mjs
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
} from '../../infra/release/a11y-phase29-audit.mjs';
import * as model from '../spec-models/domain/accessibility/focus-keymap-model.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

test('model is pure: source has no DOM global usage or feature/component imports', () => {
    const src = readFileSync(join(ROOT, ...MODEL_REL.split('/')), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(/^\s*import\s/m.test(src), false, 'pure model has zero imports');
    for (const token of ['window.', 'document.', 'HTMLElement', 'getComputedStyle(', 'localStorage', 'fetch(']) {
        assert.equal(src.includes(token), false, `model must not reference DOM global ${token}`);
    }
});

test('focus order: positive tabindex first, DOM order ties, disabled/hidden/inert/tabindex<0 skipped', () => {
    const descs = [
        { id: 'b', tagName: 'BUTTON', tabIndex: 0 },
        { id: 'p5b', tagName: 'BUTTON', tabIndex: 5 },
        { id: 'dis', tagName: 'BUTTON', tabIndex: 0, disabled: true },
        { id: 'hid', tagName: 'BUTTON', tabIndex: 0, hidden: true },
        { id: 'disp', tagName: 'BUTTON', tabIndex: 0, display: 'none' },
        { id: 'vis', tagName: 'BUTTON', tabIndex: 0, visibility: 'hidden' },
        { id: 'inert', tagName: 'BUTTON', tabIndex: 0, inert: true },
        { id: 'anc-inert', tagName: 'BUTTON', tabIndex: 0, ancestorInert: true },
        { id: 'neg', tagName: 'BUTTON', tabIndex: -1 },
        { id: 'p5a', tagName: 'BUTTON', tabIndex: 5 },
        { id: 'p2', tagName: 'BUTTON', tabIndex: 2 },
        { id: 'a', tagName: 'A', tabIndex: 0, hasHref: true },
        { id: 'hid-input', tagName: 'INPUT', type: 'hidden', tabIndex: 0 },
    ];
    const res = model.computeFocusOrder(descs);
    assert.deepEqual(res.order, ['p2', 'p5b', 'p5a', 'b', 'a']);
    assert.equal(res.positiveTabIndexCount, 3);
    assert.equal(res.matchesDomOrder, false);
    assert.equal(res.skipped.length, 8);
    const byId = Object.fromEntries(res.skipped.map((s) => [s.id, s.reason]));
    assert.equal(byId.dis, 'disabled');
    assert.equal(byId.hid, 'hidden');
    assert.equal(byId.inert, 'inert');
    assert.equal(byId['anc-inert'], 'inert');
    assert.equal(byId.neg, 'negative-tabindex');
    assert.equal(byId.disp, 'display-none');
    assert.equal(byId.vis, 'visibility-hidden');
    assert.equal(byId['hid-input'], 'input-type-hidden');

    const domOnly = model.computeFocusOrder(descs.filter((d) => d.tabIndex <= 0));
    assert.equal(domOnly.matchesDomOrder, true);

    assert.equal(model.nextRovingIndex(3, 2, 1, true), 0);
    assert.equal(model.nextRovingIndex(3, 0, -1, true), 2);
    assert.equal(model.nextRovingIndex(3, 0, -1, false), 0);
    assert.equal(model.nextRovingIndex(0, 0, 1, true), -1);
});

test('skip link and heading hierarchy contracts accept valid and reject broken shapes', () => {
    const goodTarget = { id: 'main-content', tagName: 'MAIN', tabIndex: -1, isMainLandmark: true };
    const base = {
        href: '#main-content',
        target: goodTarget,
        targetMatchCount: 1,
        firstTabStop: true,
        visibleOnFocus: true,
        nextFocusInsideMain: true,
    };
    assert.equal(model.validateSkipLink(base).ok, true);
    assert.equal(model.validateSkipLink({ ...base, firstTabStop: false }).ok, false);
    assert.equal(model.validateSkipLink({ ...base, visibleOnFocus: false }).ok, false);
    assert.equal(model.validateSkipLink({ ...base, nextFocusInsideMain: false }).ok, false);
    assert.equal(model.validateSkipLink({ ...base, targetMatchCount: 2 }).ok, false);
    assert.equal(model.validateSkipLink({ ...base, target: { ...goodTarget, id: 'other' } }).ok, false);
    assert.equal(model.validateSkipLink({ ...base, target: { ...goodTarget, tabIndex: 0, focusableNatively: false } }).ok, false);

    assert.equal(model.checkHeadingsHierarchy([1, 2, 3, 2, 2]).ok, true);
    const skipped = model.checkHeadingsHierarchy([1, 3, 4]);
    assert.equal(skipped.ok, false);
    assert.deepEqual(skipped.skippedLevelPairs, [{ fromIndex: 0, fromLevel: 1, toIndex: 1, toLevel: 3 }]);
    assert.equal(model.checkHeadingsHierarchy([2, 3]).ok, false, 'missing h1 flagged');
});

test('accessible name precedence and icon-only unnamed detection', () => {
    assert.deepEqual(model.computeAccessibleName({ ariaLabel: ' Lưu ', ariaLabelledByTexts: ['Khác'] }), { name: 'Lưu', source: 'aria-label' });
    assert.deepEqual(model.computeAccessibleName({ ariaLabel: '   ', ariaLabelledByTexts: ['Xóa', 'mục'], title: 'T' }), { name: 'Xóa mục', source: 'aria-labelledby' });
    assert.deepEqual(model.computeAccessibleName({ visibleTextContent: 'Nút chữ', title: 'T' }), { name: 'Nút chữ', source: 'text' });
    assert.deepEqual(model.computeAccessibleName({ title: 'Phóng to', svgTitle: 'SVG' }), { name: 'Phóng to', source: 'title' });
    assert.deepEqual(model.computeAccessibleName({ svgTitle: 'Lọc' }), { name: 'Lọc', source: 'svg-title' });
    assert.deepEqual(model.computeAccessibleName({}), { name: '', source: 'none' });

    const res = model.checkIconAccessibleName([
        { id: 'ok-label', isIconOnly: true, ariaLabel: 'Lưu' },
        { id: 'unnamed', isIconOnly: true, ariaLabel: '  ' },
        { id: 'ok-text', isIconOnly: false, visibleTextContent: 'Gửi' },
    ]);
    assert.equal(res.ok, false);
    assert.equal(res.iconOnlyCount, 2);
    assert.equal(res.iconOnlyUnnamedCount, 1);
    assert.equal(res.results.find((r) => r.id === 'unnamed').iconOnlyUnnamed, true);
});

test('error announcement binding: aria-invalid + describedby non-empty + alert/live region', () => {
    const good = {
        ariaInvalid: 'true',
        ariaDescribedBy: 'hint err',
        describedTargets: [{ id: 'hint', text: 'Nhập số nguyên' }, { id: 'err', text: 'Giá trị không hợp lệ' }],
        errorRole: 'alert',
        errorText: 'Giá trị không hợp lệ',
    };
    assert.equal(model.validateErrorAnnouncement(good).ok, true);
    assert.deepEqual(model.validateErrorAnnouncement(good).resolvedDescribedIds, ['hint', 'err']);
    assert.equal(model.validateErrorAnnouncement({ ...good, ariaInvalid: 'false' }).ok, false);
    assert.equal(model.validateErrorAnnouncement({ ...good, describedTargets: [{ id: 'err', text: '' }] }).ok, false);
    assert.equal(model.validateErrorAnnouncement({ ...good, errorRole: null }).ok, false);
    assert.equal(model.validateErrorAnnouncement({ ...good, errorRole: null, statusAriaLive: 'polite' }).ok, true, 'polite status live region also satisfies announcement channel');
});

test('non-color encoding requires text/symbol channels and distinct signatures across statuses', () => {
    const good = model.checkNonColorStatusEncoding([
        { id: 'ac', statusCode: 'AC', color: 'green', textLabel: 'AC Đạt', symbolGlyph: '✓' },
        { id: 'wa', statusCode: 'WA', color: 'red', textLabel: 'WA Sai', symbolGlyph: '✕' },
    ]);
    assert.equal(good.ok, true);
    assert.equal(good.signaturesDistinct, true);
    const colorOnly = model.checkNonColorStatusEncoding([{ id: 'ac', textLabel: '', symbolGlyph: '' }]);
    assert.equal(colorOnly.ok, false);
    const sameTextDiffColor = model.checkNonColorStatusEncoding([
        { id: '1', color: 'green', textLabel: 'Trạng thái' },
        { id: '2', color: 'red', textLabel: 'Trạng thái' },
    ]);
    assert.equal(sameTextDiffColor.allHaveNonColorChannel, true);
    assert.equal(sameTextDiffColor.signaturesDistinct, false);
    assert.equal(sameTextDiffColor.ok, false);
});

test('canonical keymap table covers tab/modal/editor/studio and matches resolveKeymapAction', () => {
    assert.deepEqual([...model.KEYMAP_SURFACES], ['tab', 'modal', 'editor', 'studio']);
    for (const surface of model.KEYMAP_SURFACES) {
        assert.ok(model.KEYMAP_TABLE.some((row) => row.surface === surface), `keymap rows for ${surface}`);
    }
    assert.equal(model.TAB_ACTIVATION_MODE, 'automatic');
    assert.deepEqual(model.resolveKeymapAction('tab', { key: 'ArrowRight' }), { action: 'moveTabNext', delta: 1, select: true, preventDefault: true });
    assert.deepEqual(model.resolveKeymapAction('tab', { key: 'ArrowLeft' }).delta, -1);
    assert.equal(model.resolveKeymapAction('tab', { key: 'Tab' }).preventDefault, false);
    assert.equal(model.resolveKeymapAction('modal', { key: 'Escape' }).action, 'closeModalAndRestoreFocus');
    assert.equal(model.resolveKeymapAction('modal', { key: 'Escape' }).restoreFocusCount, 1);

    const plainTab = model.resolveKeymapAction('editor', { key: 'Tab' }, { exitArmed: false });
    assert.equal(plainTab.action, 'indentCode');
    assert.equal(plainTab.preventDefault, true);
    const esc = model.resolveKeymapAction('editor', { key: 'Escape' }, { exitArmed: false });
    assert.equal(esc.action, 'armEditorExit');
    assert.equal(esc.exitArmed, true);
    const exitNext = model.resolveKeymapAction('editor', { key: 'Tab' }, { exitArmed: true });
    assert.equal(exitNext.action, 'exitEditorNext');
    assert.equal(exitNext.direction, 1);
    const exitPrev = model.resolveKeymapAction('editor', { key: 'Tab', shiftKey: true }, { exitArmed: true });
    assert.equal(exitPrev.action, 'exitEditorPrev');
    assert.equal(exitPrev.direction, -1);
    // Typing another key after Escape disarms exit so Tab indents instead of exiting.
    const disarm = model.resolveKeymapAction('editor', { key: 'a' }, { exitArmed: true });
    assert.equal(disarm.action, 'disarmEditorExit');
    assert.equal(disarm.exitArmed, false);
    assert.equal(model.resolveKeymapAction('editor', { key: 'Tab' }, { exitArmed: disarm.exitArmed }).action, 'indentCode');
    const chord = model.resolveKeymapAction('editor', { key: 'Enter', ctrlKey: true }, { exitArmed: false });
    assert.equal(chord.action, 'submitOrRun');
    assert.equal(chord.chord, 'Control+Enter');

    assert.equal(model.resolveKeymapAction('studio', { key: 'g' }).action, 'focusStudioGraph');
    assert.equal(model.resolveKeymapAction('studio', { key: 'z', ctrlKey: true }).action, 'undoPlacement');
    assert.equal(model.resolveKeymapAction('studio', { key: 'z', metaKey: true }).action, 'undoPlacement');
    assert.equal(model.resolveKeymapAction('studio', { key: 'ArrowRight' }, { phase: 'picking' }).announceBeforeDrop, true);
    assert.equal(model.resolveKeymapAction('studio', { key: 'Enter' }, { phase: 'picking' }).announceAfterDrop, true);
    assert.equal(model.resolveKeymapAction('unknown', { key: 'Tab' }).action, 'none');
});

test('non-drag placement state machine announces target BEFORE drop and result AFTER drop, undo and Escape cancel', () => {
    const candidates = [{ id: 'app', label: 'Máy chủ app' }, { id: 'db', label: 'CSDL db' }];
    let s = model.createKeyboardPlacementSession();
    let r = model.reduceKeyboardPlacement(s, { type: 'SELECT_SOURCE', sourceId: 'ingress', sourceLabel: 'Cổng ingress', candidates });
    assert.equal(r.state.phase, 'picking');
    assert.equal(r.announcements.length, 2);
    assert.ok(r.announcements.every((a) => a.beforeDrop));
    assert.deepEqual(r.effects, [{ type: 'FOCUS_CANDIDATE', candidateId: 'app' }]);

    r = model.reduceKeyboardPlacement(r.state, { type: 'KEY', keyInput: { key: 'ArrowRight' } });
    assert.equal(r.state.candidateIndex, 1);
    assert.equal(r.effects[0].candidateId, 'db');
    assert.ok(r.announcements[0].text.includes('CSDL db') && r.announcements[0].beforeDrop);

    const beforeSeq = r.announcements[0].seq;
    const confirm = model.reduceKeyboardPlacement(r.state, { type: 'KEY', keyInput: { key: ' ' } });
    assert.equal(confirm.state.placedEdges.length, 1);
    assert.deepEqual(confirm.state.placedEdges[0], { from: 'ingress', to: 'db', kind: 'sync' });
    assert.ok(confirm.announcements[0].afterDrop && confirm.announcements[0].seq > beforeSeq);
    assert.deepEqual(confirm.effects[0], { type: 'PLACE_EDGE', edge: { from: 'ingress', to: 'db', kind: 'sync' }, returnFocusTo: 'ingress' });

    const undo = model.reduceKeyboardPlacement(confirm.state, { type: 'KEY', keyInput: { key: 'z', ctrlKey: true } });
    assert.equal(undo.state.placedEdges.length, 0);
    assert.equal(undo.effects[0].type, 'UNDO_PLACEMENT');

    // Escape cancel from picking never places and returns focus to source.
    const c = model.reduceKeyboardPlacement(s, { type: 'SELECT_SOURCE', sourceId: 'ingress', sourceLabel: 'Cổng ingress', candidates }).state;
    const cMoved = model.reduceKeyboardPlacement(c, { type: 'KEY', keyInput: { key: 'ArrowRight' } }).state;
    assert.equal(cMoved.phase, 'picking');
    const cancelled = model.reduceKeyboardPlacement(cMoved, { type: 'KEY', keyInput: { key: 'Escape' } });
    assert.equal(cancelled.state.phase, 'idle');
    assert.equal(cancelled.state.placedEdges.length, 0);
    assert.deepEqual(cancelled.effects, [{ type: 'CANCEL_PLACEMENT', returnFocusTo: 'ingress' }]);
});

test('table cell navigation and polling meaningful-change filter', () => {
    assert.deepEqual(model.moveTableCell({ row: 0, col: 0 }, 'ArrowRight', { rowCount: 2, colCount: 3 }), { row: 0, col: 1, handled: true });
    assert.deepEqual(model.moveTableCell({ row: 1, col: 2 }, 'ArrowRight', { rowCount: 2, colCount: 3 }), { row: 1, col: 2, handled: true });
    assert.deepEqual(model.moveTableCell({ row: 1, col: 2 }, 'Home', { rowCount: 2, colCount: 3 }), { row: 1, col: 0, handled: true });
    assert.deepEqual(model.moveTableCell({ row: 1, col: 0 }, 'End', { rowCount: 2, colCount: 3 }), { row: 1, col: 2, handled: true });
    assert.deepEqual(model.moveTableCell({ row: 1, col: 0 }, 'Enter', { rowCount: 2, colCount: 3 }), { row: 1, col: 0, handled: false });

    const samples = [
        { status: 'queued', progress: 0 },
        { status: 'queued', progress: 5 },
        { status: 'running', progress: 10 },
        { status: 'running', progress: 25 },
        { status: 'running', progress: 40 },
        { status: 'running', progress: 55 },
        { status: 'running', progress: 70 },
        { status: 'running', progress: 85 },
        { status: 'running', progress: 99 },
        { status: 'finished', verdict: 'AC', progress: 100 },
    ];
    let st = { lastSignature: null, announcements: [] };
    const announcedIndices = [];
    samples.forEach((sample, idx) => {
        const r = model.reducePollAnnouncement(st, sample);
        st = r.state;
        if (r.announce) announcedIndices.push(idx);
    });
    assert.deepEqual(announcedIndices, [0, 2, 9]);
    assert.equal(st.announcements.length, 3);
});

test('canonical evidence JSON is LF canonical, hash-valid and matches fresh real Chromium runAudit() via deepStrictEqual', { timeout: 90000 }, async () => {
    const raw = readFileSync(join(ROOT, ...EVIDENCE_REL.split('/')), 'utf8');
    assert.equal(raw.includes('\r'), false, 'evidence JSON is LF only');
    assert.ok(raw.endsWith('\n') && !raw.endsWith('\n\n'), 'single trailing newline');
    const saved = JSON.parse(raw);
    assert.equal(serializeCanonical(saved), raw, 'canonical key-sorted serialization');
    assert.equal(computePayloadSha256(saved), saved.payloadSha256, 'payload SHA-256 matches canonical payload');

    const measured = await runAudit({ rootDir: ROOT });
    assert.equal(computePayloadSha256(measured), measured.payloadSha256, 'live payload SHA-256 matches canonical payload');

    // Host-environment metadata (exact Chromium patch version, whether Edge/Firefox
    // are installed on the host) legitimately differs between Windows and Ubuntu CI.
    // Every behavioral check, keymap, scope, summary and screen-reader boundary is
    // still compared strictly via deepEqual below.
    const stripHostBrowserEnv = (doc) => {
        const clone = structuredClone(doc);
        const primary = clone.browserMatrix.measuredBrowsers[0];
        assert.ok(primary && primary.browserLabel === 'Google Chrome (Chromium)');
        assert.ok(typeof primary.browserProduct === 'string' && primary.browserProduct.length > 0);
        assert.ok(typeof primary.browserVersion === 'string' && primary.browserVersion.length > 0);
        primary.browserProduct = '<host-chromium>';
        primary.browserVersion = '<host-chromium-version>';
        clone.browserMatrix.measuredBrowsers = [primary];
        clone.browserMatrix.secondaryBrowserComparison = '<host-secondary>';
        clone.browserMatrix.unmeasuredBrowsers = clone.browserMatrix.unmeasuredBrowsers.map((entry) => (
            entry.browser === 'Firefox'
                ? { browser: 'Firefox', status: '<host-firefox-status>' }
                : entry
        ));
        clone.payloadSha256 = '<host-env-dependent>';
        return clone;
    };
    assert.deepEqual(
        stripHostBrowserEnv(measured),
        stripHostBrowserEnv(saved),
        '100% deterministic real Chromium audit equals committed canonical evidence (excluding host browser version/availability metadata)',
    );
    for (const browser of measured.browserMatrix.measuredBrowsers) {
        assert.equal(browser.result, 'PASS');
        assert.equal(browser.pageErrorCount, 0);
    }
    if (measured.browserMatrix.measuredBrowsers.length === 2) {
        assert.equal(measured.browserMatrix.secondaryBrowserComparison.secondaryRun, 'PASS');
        assert.equal(measured.browserMatrix.secondaryBrowserComparison.groupResultsMatchPrimary, true);
    } else {
        assert.equal(measured.browserMatrix.measuredBrowsers.length, 1);
        assert.equal(measured.browserMatrix.secondaryBrowserComparison.secondaryRun, 'NOT_RUN_EDGE_ABSENT');
    }
    const measuredFirefox = measured.browserMatrix.unmeasuredBrowsers.find((b) => b.browser === 'Firefox');
    assert.ok(['NOT_RUN_BROWSER_NOT_INSTALLED', 'NOT_RUN_FIREFOX_PRESENT_NOT_EXECUTED'].includes(measuredFirefox?.status));

    assert.equal(saved.summary.allGroupsPassed, true);
    assert.equal(saved.summary.passedCheckGroups, 15);
    assert.equal(saved.summary.totalCheckGroups, 15);
    assert.deepEqual(saved.summary.pageErrors, []);
    assert.equal(saved.scope.hostSocketsListened, 0);
    assert.equal(saved.scope.productionWorkspaceViewWiringModified, false);

    // Explicit per-clause spot checks so weakening the oracle cannot silently pass.
    assert.equal(saved.checks.focusSkip.skipLink.ok, true);
    assert.equal(saved.checks.focusSkip.modelMatchesBrowser, true);
    assert.equal(saved.checks.positiveTabindexProbe.ok, true);
    assert.equal(saved.checks.headings.ok, true);
    assert.equal(saved.checks.icons.ok, true);
    assert.equal(saved.checks.errorAnnouncement.ok, true);
    assert.equal(saved.checks.nonColor.ok, true);
    assert.equal(saved.checks.tabs.ok, true);
    assert.equal(saved.checks.modal.afterEscape.openerFocusEvents, 1);
    assert.equal(saved.checks.modal.afterSecondEscape.closeCount, 1);
    assert.equal(saved.checks.keyboardLearnerLoop.unexpectedBodyFocusCount, 0);
    assert.equal(saved.checks.keyboardLearnerLoop.inputCounts.mouseClicks, 0);
    assert.equal(saved.checks.nonDragStudio.ok, true);
    assert.ok(saved.checks.nonDragStudio.beforeDropDescription.order < saved.checks.nonDragStudio.afterDropResult.order);
    assert.equal(saved.checks.tableNavigation.ok, true);
    assert.equal(saved.checks.pollingLiveRegion.pollsTotal, 10);
    assert.equal(saved.checks.pollingLiveRegion.noOpPolls, 7);
    assert.equal(saved.checks.pollingLiveRegion.mutationObserverRecords, 3);
    assert.equal(saved.checks.reducedMotion.animationDurationSec, 0);
    assert.equal(saved.checks.zoom200Reflow.noPageHorizontalOverflow, true);
    assert.equal(saved.checks.cleanWorkbenchKeyboardNonDrag.ok, true);

    assert.deepEqual([...saved.keymap.surfaces].sort(), ['editor', 'modal', 'studio', 'tab']);
    assert.equal(saved.keymap.measuredSurfacesInChromium.editor.escapeThenTabExited, true);
    for (const browser of saved.browserMatrix.measuredBrowsers) assert.equal(browser.result, 'PASS');
    assert.equal(saved.browserMatrix.measuredBrowsers.length, 2);
    assert.deepEqual(Object.values(saved.browserMatrix.screenReaders), [
        'NOT_RUN_SCREEN_READER', 'NOT_RUN_SCREEN_READER', 'NOT_RUN_SCREEN_READER', 'NOT_RUN_SCREEN_READER',
    ]);
});

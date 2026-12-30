/**
 * Phase 32 — editor usability, versioned diagnostics and snapshot/adapter coordinate regression.
 *
 * Runs pure domain tests on `tests/spec-models/domain/editor-versioned-diagnostics.mjs` plus a
 * fresh full `runAudit()` (which itself drives real Chromium via virtual origin and real
 * keyboard/mouse events on a real `<textarea>` + `attachCodeEditorGutter` harness) and
 * compares the full result with committed canonical evidence via `deepStrictEqual` and
 * byte-for-byte canonical LF equality.
 *
 * Never touches `plans/`, `.git` or any tracked file. No listening sockets, no route literals.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
    COORDINATE_KINDS,
    actionForKeyEvent,
    applyDraftEdit,
    applyLateResult,
    buildSourceMap,
    convertCoordinate,
    createEditorSession,
    currentDraftVerdictView,
    gradedSnapshotView,
    jumpToDiagnostic,
    layoutRegionsForWidth,
    mapVersionedDiagnostic,
    runSubmitActionsModel,
    selectGradedSnapshot,
    setEditorFocusState,
    snapshotOnAction,
} from '../spec-models/domain/editor-versioned-diagnostics.mjs';
import { canonicalJson, runAudit } from '../../infra/release/editor-phase32-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVIDENCE_PATH = join(ROOT, 'infra/release/editor-phase32-evidence-v1.json');
const DOC_PATH = join(ROOT, 'docs/editor-phase32.md');
const FORBIDDEN_SEQ = /\u1eddI|\u1edfI/;

function readLf(path) {
    return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

function sampleSource() {
    return [
        '\t// Xin chào thế giới — tiếng Việt 🚀🧪',
        '\tconst thongBao = "😀 xin chào 🚀"; // chú thích',
        '\t// dòng ba có tab\tthụt đôi\tvà emoji 😀',
        '\t// dòng bốn có emoji 🧪 và tab\trồi chữ',
        '\t\tconst kếtQuả = "🚀" + missingFn(); // dòng lỗi biên dịch 5',
        'console.log(kếtQuả);',
    ].join('\r\n');
}

test('Phase 32 pure: Run vs Submit labels, shortcuts, explanations match HEAD shortcuts.mjs', () => {
    const [run, submit] = runSubmitActionsModel();
    assert.equal(run.label, 'Chạy thử');
    assert.equal(submit.label, 'Nộp bài');
    assert.equal(run.ariaKeyshortcuts, 'Control+Enter');
    assert.equal(submit.ariaKeyshortcuts, 'Control+Shift+Enter');
    assert.notEqual(run.label, submit.label);
    assert.notEqual(run.shortcut, submit.shortcut);
    assert.equal(run.usesSampleOrCustomInput, true);
    assert.equal(run.usesFullHiddenSuite, false);
    assert.equal(run.givesScore, false);
    assert.equal(run.consumesQuota, false);
    assert.equal(submit.usesSampleOrCustomInput, false);
    assert.equal(submit.usesFullHiddenSuite, true);
    assert.equal(submit.givesScore, true);
    assert.equal(submit.consumesQuota, true);
    assert.match(run.explanation, /dữ liệu mẫu/);
    assert.match(submit.explanation, /bộ test ẩn/);
    assert.match(submit.explanation, /quota/);

    assert.equal(actionForKeyEvent({ key: 'Enter', ctrlKey: true, shiftKey: false }), 'run');
    assert.equal(actionForKeyEvent({ key: 'Enter', ctrlKey: true, shiftKey: true }), 'submit');
    assert.equal(actionForKeyEvent({ key: 'Enter', metaKey: true, shiftKey: true }), 'submit');
    assert.equal(actionForKeyEvent({ key: 'Enter', ctrlKey: true, altKey: true }), null);
    assert.equal(actionForKeyEvent({ key: 'Enter', shiftKey: true }), null);
    assert.equal(actionForKeyEvent({ key: 'Enter', ctrlKey: true, isComposing: true }), null);

    const shortcutsSource = readLf(join(ROOT, 'apps/web/src/core/interactions/shortcuts.mjs'));
    assert.ok(shortcutsSource.includes("['Ctrl', 'Enter']"), 'HEAD shortcuts.mjs documents Ctrl+Enter in editor');
    assert.ok(shortcutsSource.includes("['Ctrl', '⇧', 'Enter']"), 'HEAD shortcuts.mjs documents Ctrl+Shift+Enter in editor');
});

test('Phase 32 pure: width region selector boundaries and deterministic ordered regions', () => {
    const expectedOrdered = ['statement', 'code', 'stdin', 'diagnostics', 'history'];
    for (const w of [320, 767, 768, 1023, 1024, 1439, 1440, 2560]) {
        const r = layoutRegionsForWidth(w);
        assert.deepEqual(r.orderedRegions, expectedOrdered);
    }
    assert.equal(layoutRegionsForWidth(767).mode, 'narrow-single-pane-tabs');
    assert.equal(layoutRegionsForWidth(767).columns, 1);
    assert.equal(layoutRegionsForWidth(768).mode, 'compact-code-plus-tabbed-sidepane');
    assert.equal(layoutRegionsForWidth(768).columns, 2);
    assert.equal(layoutRegionsForWidth(1023).columns, 2);
    assert.equal(layoutRegionsForWidth(1024).mode, 'medium-2col-all-visible');
    assert.deepEqual(layoutRegionsForWidth(1024).simultaneousVisible, expectedOrdered);
    assert.equal(layoutRegionsForWidth(1439).columns, 2);
    assert.equal(layoutRegionsForWidth(1440).mode, 'wide-3col-all-visible');
    assert.equal(layoutRegionsForWidth(1440).columns, 3);
    assert.deepEqual(layoutRegionsForWidth(1440).simultaneousVisible, expectedOrdered);
});

test('Phase 32 pure: all coordinate kinds + CRLF/UTF-8/emoji/tab math and refusal negative controls', () => {
    const source = sampleSource();
    const map = buildSourceMap(source);
    assert.equal(map.lineEnding, 'CRLF');
    assert.equal(map.crlfCount, 5);
    const line5 = map.lines[4];
    const col0 = line5.text.indexOf('missingFn');
    const editorOffset = line5.editorStartUtf16 + col0;
    const rawOffset = line5.rawStartUtf16 + col0;
    assert.equal(rawOffset - editorOffset, 4, '4 preceding CRLF lines add exactly 4 CR code units in raw source');
    assert.equal(source[rawOffset - 1] === '\r', false);
    assert.equal(map.editorText.slice(editorOffset, editorOffset + 9), 'missingFn');

    const cpCol0 = [...line5.text.slice(0, col0)].length;
    assert.ok(cpCol0 < col0, 'emoji before target reduces codepoint count relative to UTF-16');
    const byteOffset = new TextEncoder().encode(map.editorText.slice(0, editorOffset)).length;

    const allToTarget = [
        { kind: 'line-col-1', line: 5, column: col0 + 1 },
        { kind: 'line-col-1based', line: 5, column: col0 + 1 },
        { kind: 'line-col-0', line: 4, column: col0 },
        { kind: 'line-col-0based', line: 4, column: col0 },
        { kind: 'utf16-offset', offset: editorOffset },
        { kind: 'utf8-byte-offset', byteOffset },
        { kind: 'lsp-line-char', line: 4, character: col0 },
        { kind: 'lsp-line-char', start: { line: 4, character: col0 } },
        { kind: 'gcc-line-col', line: 5, column: col0 + 1, columnUnit: 'utf16' },
        { kind: 'gcc-line-col', line: 5, column: cpCol0 + 1, columnUnit: 'codepoint' },
        { kind: 'gcc-line-col', line: 5, column: 38, columnUnit: 'visual-tab', tabSize: 8 },
    ];

    for (const input of allToTarget) {
        const r = convertCoordinate(input, source);
        assert.equal(r.ok, true, JSON.stringify(input));
        assert.equal(r.editorOffset, editorOffset, JSON.stringify(input));
        assert.equal(r.rawOffset, rawOffset, JSON.stringify(input));
        assert.equal(r.line1, 5);
        assert.equal(r.column1Utf16, col0 + 1);
    }

    // Python traceback line-only: exact line 5, first-nonws policy at first non-tab char (`const` after two tabs).
    const py = convertCoordinate({ kind: 'python-traceback', line: 5 }, map);
    assert.equal(py.ok, true);
    assert.equal(py.line1, 5);
    assert.equal(py.columnPolicy, 'first-nonws');
    assert.equal(py.confidence, 'line-only-policy');
    assert.equal(py.column1Utf16, 3);
    assert.equal(map.editorText.slice(py.editorOffset, py.editorOffset + 5), 'const');

    // Negative controls.
    const emojiIdx = map.editorText.indexOf('🚀');
    const emojiByte = new TextEncoder().encode(map.editorText.slice(0, emojiIdx)).length;
    assert.equal(convertCoordinate({ kind: 'utf8-byte-offset', byteOffset: emojiByte + 2 }, map).reason, 'MID_CODEPOINT_BYTE_OFFSET');
    assert.equal(convertCoordinate({ kind: 'line-col-1', line: 99, column: 1 }, map).reason, 'LINE_OUT_OF_RANGE');
    assert.equal(convertCoordinate({ kind: 'line-col-1', line: 5, column: 9999 }, map).reason, 'COLUMN_OUT_OF_RANGE');
    assert.equal(convertCoordinate({ kind: 'bogus', line: 1, column: 1 }, map).reason, 'UNKNOWN_COORDINATE_KIND');
    assert.equal(canonicalCoordAliasWorks('byte-offset'), true);
});

function canonicalCoordAliasWorks(alias) {
    const map = buildSourceMap('a\nb');
    const r = convertCoordinate({ kind: alias, byteOffset: 2 }, map);
    return r.ok && r.editorOffset === 2 && r.line1 === 2;
}

test('Phase 32 pure: versioned session store, snapshot binding, stale refusal and out-of-order results', () => {
    const source = sampleSource();
    let st = createEditorSession({ source });
    assert.equal(st.draftRevision, 1);

    // Non-changing edit does not bump revision.
    const noopEdit = applyDraftEdit(st, { source, tMs: 0 });
    assert.equal(noopEdit.changed, false);
    assert.equal(noopEdit.state.draftRevision, 1);

    const r1 = snapshotOnAction(st, { kind: 'run', stdin: '3 4\n', tMs: 0 });
    st = r1.state;
    const snap1Id = r1.snapshot.snapshotId;
    assert.equal(r1.snapshot.lineEnding, 'CRLF');
    assert.equal(r1.snapshot.draftRevision, 1);
    assert.equal(r1.snapshot.consumesQuota, false);
    assert.equal(r1.snapshot.usesSampleOrCustomInput, true);

    const freshTypingRes = applyLateResult(st, {
        snapshotId: snap1Id,
        verdict: 'CE',
        tMs: 10,
        userIsTyping: true,
        diagnostics: [{ id: 'err-1', message: 'missingFn', coordinate: { kind: 'line-col-1', line: 5, column: 20 } }],
    });
    st = freshTypingRes.state;
    assert.equal(freshTypingRes.movedCaret, false);
    assert.match(freshTypingRes.explanation, /giữ nguyên focus/);
    assert.equal(jumpToDiagnostic(st, { diagnosticId: 'err-1' }).moved, true);

    // Edit shifts lines; stale diagnostic must refuse to move and explain.
    const edited = '// thêm dòng mới\n' + normalizeLf(source);
    st = applyDraftEdit(st, { source: edited, caretOffset: 5, selectionEnd: 5, tMs: 20, typing: true }).state;
    assert.equal(st.draftRevision, 2);
    const staleJump = jumpToDiagnostic(st, { diagnosticId: 'err-1' });
    assert.equal(staleJump.moved, false);
    assert.equal(staleJump.reason, 'STALE_VERSION');
    assert.equal(staleJump.selectionStart, null);
    assert.match(staleJump.explanation, /đã sửa/);

    // Second snapshot (submit) on rev 2, finishes AC at tMs 30; snap1 late CE arrives at tMs 40.
    const sub = snapshotOnAction(st, { kind: 'submit', tMs: 25 });
    st = sub.state;
    assert.equal(sub.snapshot.consumesQuota, true);
    assert.equal(sub.snapshot.usesFullHiddenSuite, true);
    assert.equal(sub.snapshot.stdin, null);
    st = applyLateResult(st, { snapshotId: sub.snapshot.snapshotId, verdict: 'AC', tMs: 30, userIsTyping: false }).state;
    st = applyLateResult(st, { snapshotId: snap1Id, verdict: 'CE', tMs: 40, userIsTyping: true }).state;

    assert.equal(gradedSnapshotView(st, snap1Id).verdict, 'CE');
    assert.equal(gradedSnapshotView(st, snap1Id).matchesCurrentDraft, false);
    assert.equal(gradedSnapshotView(st, sub.snapshot.snapshotId).verdict, 'AC');
    assert.equal(currentDraftVerdictView(st).verdict, 'AC');
    assert.equal(currentDraftVerdictView(st).snapshotId, sub.snapshot.snapshotId);

    const selOld = selectGradedSnapshot(st, snap1Id);
    assert.equal(selOld.ok, true);
    assert.equal(selOld.selection.verdict, 'CE');
    assert.equal(selOld.selection.badgeData['data-matches-current'], 'false');
    assert.equal(selOld.selection.badgeData['data-stale'], 'true');
    assert.equal(selectGradedSnapshot(st, 'nope').ok, false);
    assert.equal(applyLateResult(st, { snapshotId: 'nope', verdict: 'AC' }).ok, false);

    // Wrapper provenance diagnostic is message-only and never jumpable.
    const snapObj = st.snapshots[0];
    const wrapperD = mapVersionedDiagnostic(
        { id: 'w', message: 'wrapper', provenance: 'wrapper', coordinate: { kind: 'line-col-1', line: 5, column: 20 } },
        { snapshot: snapObj },
    );
    assert.equal(wrapperD.jumpable, false);
    assert.equal(wrapperD.messageOnly, true);
});

function normalizeLf(s) {
    return s.replace(/\r\n/g, '\n');
}

test('Phase 32 canonical evidence: runAudit() in Node + real Chromium deepStrictEqual evidence JSON', { timeout: 110000 }, async () => {
    const committedLf = readLf(EVIDENCE_PATH);
    const committedParsed = JSON.parse(committedLf);
    const live = await runAudit();

    // Full structural equality and canonical LF byte equality (independent run determinism).
    if (process.platform === 'win32') {
        assert.deepEqual(live, committedParsed);
        assert.equal(canonicalJson(live), committedLf);
    } else {
        // Cross-OS default monospace font line-height (Windows DirectWrite vs Ubuntu FreeType)
        // shifts textarea.rows=12 height (rects.*.h / stacked rects.*.y) by a few px, while
        // every width, x coordinate, region mode, column count, diagnostic, shortcut, and
        // coordinate-conversion result must match strictly.
        const stripVerticalFontMetrics = (doc) => {
            const clone = structuredClone(doc);
            for (const entry of clone.browser.widthLayoutsInDom.containerWidths) {
                for (const [region, rect] of Object.entries(entry.rects)) {
                    assert.ok(Number.isInteger(rect.h) && rect.h > 0, `${region} height positive at ${entry.widthPx}px`);
                    assert.ok(Number.isInteger(rect.y) && rect.y >= 0, `${region} y non-negative at ${entry.widthPx}px`);
                    if (region === 'code') assert.ok(rect.h >= 180, `code min-height honored at ${entry.widthPx}px`);
                    rect.h = '<font-line-height>';
                    rect.y = '<font-line-y>';
                }
            }
            return clone;
        };
        assert.deepEqual(stripVerticalFontMetrics(live), stripVerticalFontMetrics(committedParsed));
        assert.equal(canonicalJson(committedParsed), committedLf);
    }

    assert.equal(live.result, 'PASS');
    assert.equal(live.summary.allPassed, true);
    assert.equal(live.summary.purePass, true);
    assert.equal(live.summary.browserPass, true);
    assert.equal(live.summary.widthDomPass, true);
    assert.equal(live.summary.allCanonicalCoordinateKindsCoveredInDom, true);
    assert.equal(live.summary.coordinateKindCountCanonical, COORDINATE_KINDS.length);
    assert.equal(live.summary.domCoordinatePassCount, live.summary.domCoordinateCaseCount);
    assert.equal(live.summary.pureCoordinatePassCount, live.summary.pureCoordinateCaseCount);
    assert.equal(live.summary.negativeControlPassCount, live.summary.negativeControlCount);
    assert.deepEqual(live.browser.pageErrors, []);
    assert.equal(live.browser.hostSocketsListened, 0);
    assert.equal(live.browser.domCoordinateRegression.cases.every((c) => c.pass), true);
    assert.equal(live.browser.shortcutKeys.pass, true);
    assert.equal(live.browser.typingFocusRetention.pass, true);
    assert.equal(live.browser.pendingState.pass, true);
    assert.equal(live.browser.ceAndLateAfterEdit.freshCe.pass, true);
    assert.equal(live.browser.ceAndLateAfterEdit.lateAfterEdit.pass, true);
    assert.equal(live.browser.ceAndLateAfterEdit.staleReturnToError.pass, true);
    assert.equal(live.browser.fixRerunHistory.pass, true);
});

test('Phase 32 doc, evidence and source hygiene: coordinate tables and zero forbidden sequences', () => {
    const doc = readLf(DOC_PATH);
    const evidenceText = readLf(EVIDENCE_PATH);
    const moduleText = readLf(join(ROOT, 'tests/spec-models/domain/editor-versioned-diagnostics.mjs'));
    const testText = readLf(fileURLToPath(import.meta.url));

    for (const kind of COORDINATE_KINDS) {
        assert.ok(doc.includes(kind), `doc must document coordinate kind ${kind}`);
    }
    for (const needle of ['Chạy thử', 'Nộp bài', 'Control+Enter', 'Control+Shift+Enter', 'Đến dòng lỗi', 'STALE_VERSION', '1440', '1024', '768']) {
        assert.ok(doc.includes(needle), `doc must mention ${needle}`);
    }
    for (const [name, text] of [
        ['docs/editor-phase32.md', doc],
        ['evidence', evidenceText],
        ['domain module', moduleText],
        ['test file', testText],
    ]) {
        assert.equal(FORBIDDEN_SEQ.test(text), false, `${name} must not contain forbidden U+1EDD+U+0049 or U+1EDF+U+0049 sequence`);
    }
});

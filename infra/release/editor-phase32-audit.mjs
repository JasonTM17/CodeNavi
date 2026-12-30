#!/usr/bin/env node
/**
 * Phase 32 canonical audit — editor usability, versioned diagnostics and snapshot/adapter coords.
 *
 * Exports runAudit() and canonicalJson(value). `runAudit()` executes:
 *  1. Pure deterministic model checks in Node on `editor-versioned-diagnostics.mjs`
 *     (clean HEAD imports only: `./ide-history.mjs`, `./compile-diagnostics.mjs`),
 *     cross-checked with Node `crypto` SHA-256.
 *  2. Real Chromium checks on a focused DOM harness with a real `<textarea>`,
 *     real `attachCodeEditorGutter` and real DOM buttons/keyboard/mouse. Modules are
 *     served from a virtual origin `http://editor32.test` via Playwright route interception
 *     — zero listening sockets (never port 8888).
 *
 * Deterministic output: no wall timestamps (monotonic logical `tMs` counters only),
 * no browser build strings, sorted-key LF canonical JSON.
 * Never reads `plans/` or `.git`. CLI writes `editor-phase32-evidence-v1.json` (or `--check`).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    COORDINATE_KINDS,
    actionForKeyEvent,
    applyDraftEdit,
    applyLateResult,
    buildSourceMap,
    codeSha256Of,
    convertCoordinate,
    createEditorSession,
    currentDraftVerdictView,
    gradedSnapshotView,
    jumpToDiagnostic,
    layoutRegionsForWidth,
    mapVersionedDiagnostic,
    parseAdapterText,
    runSubmitActionsModel,
    selectGradedSnapshot,
    setEditorFocusState,
    snapshotOnAction,
    sha256Hex,
    unrunEditsView,
    visualColumnOfPrefix,
    normalizeEditorEol,
} from '../../tests/spec-models/domain/editor-versioned-diagnostics.mjs';
import { mapDiagnostics, isStale } from '../../apps/web/src/domain/compile-diagnostics.mjs';
import { digestSource } from '../../apps/web/src/domain/ide-history.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/editor-phase32-evidence-v1.json';
const ORIGIN = 'http://editor32.test';

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeysDeep(value[k]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

function loadPlaywright() {
    const requireFromHere = createRequire(import.meta.url);
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    candidates.push('playwright-core');
    for (const c of candidates) {
        try {
            return requireFromHere(c);
        } catch {}
    }
    // Fallback via workspace root package.json (clean node_modules junctions).
    const requireFromRoot = createRequire(join(ROOT, 'package.json'));
    return requireFromRoot('playwright-core');
}

function detectChromeExecutable() {
    for (const envKey of ['CODENAVI_CHROME_PATH', 'CODENAVI_CHROMIUM']) {
        if (process.env[envKey] && existsSync(process.env[envKey])) return process.env[envKey];
    }
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    return candidates.find((p) => p && existsSync(p));
}

/** Shared source fixture: CRLF, Vietnamese multi-byte, tabs and non-BMP emoji before line 5 error. */
function phase32SourceLines() {
    return [
        '\t// Xin chào thế giới — tiếng Việt có dấu 🚀🧪',
        '\tconst thongBao = "😀 xin chào 🚀"; // chú thích',
        '\t// dòng ba có tab\tthụt đôi\tvà emoji 😀',
        '\t// dòng bốn có emoji 🧪 và tab\trồi chữ',
        '\t\tconst kếtQuả = "🚀" + missingFn(); // dòng lỗi biên dịch 5',
        'console.log(kếtQuả);',
    ];
}

function makePhase32Source() {
    return phase32SourceLines().join('\r\n');
}

function computeCoordinateSuite(source) {
    const map = buildSourceMap(source);
    const lineIndex0 = 4; // line 5 (1-based)
    const lineInfo = map.lines[lineIndex0];
    const token = 'missingFn';
    const col0Utf16 = lineInfo.text.indexOf(token);
    assert.ok(col0Utf16 > 0, 'target token exists on line 5');
    const targetEditorOffset = lineInfo.editorStartUtf16 + col0Utf16;
    assert.equal(map.editorText.slice(targetEditorOffset, targetEditorOffset + token.length), token);

    const col1Utf16 = col0Utf16 + 1;
    const cpCol0 = [...lineInfo.text.slice(0, col0Utf16)].length;
    const cpCol1 = cpCol0 + 1;
    const visCol8_0 = visualColumnOfPrefix(lineInfo.text, col0Utf16, 8);
    const visCol4_0 = visualColumnOfPrefix(lineInfo.text, col0Utf16, 4);
    const byteOffset = new TextEncoder().encode(map.editorText.slice(0, targetEditorOffset)).length;

    // Assert the three column semantics genuinely disagree on raw numbers before conversion.
    assert.notEqual(col0Utf16, cpCol0, 'emoji before target makes UTF-16 col != codepoint col');
    assert.notEqual(col0Utf16, visCol8_0, 'leading tabs make UTF-16 col != visual tab col');

    const gccParsed = parseAdapterText('gcc-line-col', `submission.cpp:${lineIndex0 + 1}:${col1Utf16}: error: undeclared identifier '${token}'`);
    assert.equal(gccParsed.ok, true);
    const pyParsed = parseAdapterText('python-traceback', `  File "submission.py", line ${lineIndex0 + 1}, in <module>`);
    assert.equal(pyParsed.ok, true);

    const firstNonWsOnLine = lineInfo.text.search(/\S/);

    const cases = [
        { id: 'line-col-1', label: 'line-col-1 (alias line-col-1based)', kind: 'line-col-1', input: { kind: 'line-col-1', line: 5, column: col1Utf16 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'line-col-1based-alias', label: 'line-col-1based alias', kind: 'line-col-1', input: { kind: 'line-col-1based', line: 5, column: col1Utf16 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'line-col-0', label: 'line-col-0 (alias line-col-0based)', kind: 'line-col-0', input: { kind: 'line-col-0', line: 4, column: col0Utf16 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'line-col-0based-alias', label: 'line-col-0based alias', kind: 'line-col-0', input: { kind: 'line-col-0based', line: 4, column: col0Utf16 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'utf16-offset', label: 'utf16-offset', kind: 'utf16-offset', input: { kind: 'utf16-offset', offset: targetEditorOffset }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'utf8-byte-offset', label: 'utf8-byte-offset', kind: 'utf8-byte-offset', input: { kind: 'utf8-byte-offset', byteOffset }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'lsp-line-char', label: 'lsp-line-char (LSP range.start UTF-16)', kind: 'lsp-line-char', input: { kind: 'lsp-line-char', range: { start: { line: 4, character: col0Utf16 } } }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'gcc-line-col-utf16', label: 'gcc-line-col columnUnit=utf16', kind: 'gcc-line-col', input: { ...gccParsed.coordinate, columnUnit: 'utf16' }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'gcc-line-col-codepoint', label: 'gcc-line-col columnUnit=codepoint', kind: 'gcc-line-col', input: { kind: 'gcc-line-col', line: 5, column: cpCol1, columnUnit: 'codepoint' }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'gcc-line-col-visual-tab8', label: 'gcc-line-col columnUnit=visual-tab tabSize=8', kind: 'gcc-line-col', input: { kind: 'gcc-line-col', line: 5, column: visCol8_0 + 1, columnUnit: 'visual-tab', tabSize: 8 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'gcc-line-col-visual-tab4', label: 'gcc-line-col columnUnit=visual-tab tabSize=4', kind: 'gcc-line-col', input: { kind: 'gcc-line-col', line: 5, column: visCol4_0 + 1, columnUnit: 'visual-tab', tabSize: 4 }, expectedOffset: targetEditorOffset, expectedCol1: col1Utf16, landsOnToken: true },
        { id: 'python-traceback', label: 'python-traceback line N -> first-nonws policy', kind: 'python-traceback', input: pyParsed.coordinate, expectedOffset: lineInfo.editorStartUtf16 + firstNonWsOnLine, expectedCol1: firstNonWsOnLine + 1, landsOnToken: false },
    ];

    return { map, token, targetEditorOffset, col0Utf16, col1Utf16, cpCol1, visCol8_0, visCol4_0, byteOffset, firstNonWsOnLine, cases };
}

function runPureChecks() {
    const source = makePhase32Source();
    const map = buildSourceMap(source);
    const suite = computeCoordinateSuite(source);

    // 1. SHA-256 against Node crypto oracle.
    const shaVectors = ['', 'abc', source, 'tiếng Việt 🚀😀\r\n\tx'];
    const sha256AllMatchNode = shaVectors.every((s) => sha256Hex(s) === createHash('sha256').update(s, 'utf8').digest('hex'));

    // 2. CRLF / LF line-ending map and never landing on CR.
    const crlfOnlyOnLineEnds = map.lines.every((l) => !l.text.includes('\r') && !l.text.includes('\n'));
    const offsetsNeverLandOnCr = map.editorLineStartUtf16.every((o) => map.editorText[o - 1] !== '\r');

    // 3. Coordinate conversion checks for every kind + alias + column unit.
    const coordinateConversions = suite.cases.map((c) => {
        const r = convertCoordinate(c.input, map);
        const charSlice = r.ok ? map.editorText.slice(r.editorOffset, r.editorOffset + suite.token.length) : null;
        const pass =
            r.ok === true &&
            r.editorOffset === c.expectedOffset &&
            r.line1 === 5 &&
            r.column1Utf16 === c.expectedCol1 &&
            r.snappedToTabBoundary === false &&
            (!c.landsOnToken || charSlice === suite.token);
        return {
            id: c.id,
            kind: c.kind,
            label: c.label,
            input: c.input,
            editorOffset: r.editorOffset,
            expectedOffset: c.expectedOffset,
            rawOffset: r.rawOffset ?? null,
            line1: r.line1 ?? null,
            column1Utf16: r.column1Utf16 ?? null,
            codepointColumn1: r.codepointColumn1 ?? null,
            visualColumn1: r.visualColumn1 ?? null,
            columnPolicy: r.columnPolicy ?? null,
            confidence: r.confidence ?? null,
            charSliceAtCursor: charSlice,
            expectedLine: 5,
            pass,
        };
    });

    // 4. Negative controls: mid-codepoint byte offset, out-of-range line/col, bad kind, wrapper provenance.
    const emojiIndexInEditor = map.editorText.indexOf('🚀');
    const emojiByteStart = new TextEncoder().encode(map.editorText.slice(0, emojiIndexInEditor)).length;
    const midByte = convertCoordinate({ kind: 'utf8-byte-offset', byteOffset: emojiByteStart + 1 }, map);
    const line999 = convertCoordinate({ kind: 'line-col-1', line: 999, column: 1 }, map);
    const colOverflow = convertCoordinate({ kind: 'line-col-0', line: 0, column: 9999 }, map);
    const unknownKind = convertCoordinate({ kind: 'not-a-kind', line: 1, column: 1 }, map);
    const snapForMap = { snapshotId: 'neg-snap', draftRevision: 1, codeSha256: codeSha256Of(source), sourceDigest: digestSource(source), source };
    const wrapperDiag = mapVersionedDiagnostic(
        { id: 'wrapper-d', message: 'wrapper harness failure', provenance: 'wrapper', coordinate: { kind: 'line-col-1', line: 5, column: suite.col1Utf16 } },
        { snapshot: snapForMap, sourceMap: map },
    );

    // Cross-check with clean HEAD compile-diagnostics.mjs provenance + isStale.
    const ceMapped = mapDiagnostics(
        { provenance: 'user', diagnostics: [{ line: 5, column: suite.col1Utf16, message: 'use of undeclared identifier missingFn', file: 'submission.cpp' }], sourceFile: 'submission.cpp' },
        { source: map.editorText },
    );
    const ceSummaryMapped = mapDiagnostics(
        { diagnostics: [{ line: 5, column: suite.col1Utf16, message: 'runner.py internal', file: 'runner.py' }] },
        { source: map.editorText },
    );
    const headDiagnosticsIntegration = {
        userProvenanceJumpable: ceMapped.diagnostics[0].jumpable,
        userLine: ceMapped.diagnostics[0].line,
        userColumn: ceMapped.diagnostics[0].column,
        wrapperProvenance: ceSummaryMapped.diagnostics[0].provenance,
        wrapperJumpable: ceSummaryMapped.diagnostics[0].jumpable,
        isStaleOnSameDigest: isStale(ceMapped.diagnostics[0], digestSource(map.editorText)),
        isStaleAfterEdit: isStale(ceMapped.diagnostics[0], digestSource(map.editorText + '\n// sửa thêm')),
    };

    // 5. Pure session state machine scenarios with monotonic logical tMs (0, 10, 20, ...).
    const runSubmit = runSubmitActionsModel();
    const run = runSubmit[0];
    const submit = runSubmit[1];
    const runSubmitDistinct =
        run.label !== submit.label &&
        run.shortcut !== submit.shortcut &&
        run.ariaKeyshortcuts !== submit.ariaKeyshortcuts &&
        run.explanation !== submit.explanation &&
        run.usesSampleOrCustomInput === true &&
        run.usesFullHiddenSuite === false &&
        run.givesScore === false &&
        run.consumesQuota === false &&
        submit.usesFullHiddenSuite === true &&
        submit.givesScore === true &&
        submit.consumesQuota === true &&
        actionForKeyEvent({ key: 'Enter', ctrlKey: true, shiftKey: false }) === 'run' &&
        actionForKeyEvent({ key: 'Enter', ctrlKey: true, shiftKey: true }) === 'submit' &&
        actionForKeyEvent({ key: 'Enter', metaKey: true, shiftKey: false }) === 'run' &&
        actionForKeyEvent({ key: 'Enter', ctrlKey: true, altKey: true }) === null &&
        actionForKeyEvent({ key: 'Enter', ctrlKey: false, shiftKey: true }) === null;

    let st = createEditorSession({ source });
    const revInitial = st.draftRevision;
    const s1 = snapshotOnAction(st, { kind: 'run', stdin: '1 2\n', tMs: 0 });
    st = s1.state;
    const run1Id = s1.snapshot.snapshotId;
    const late1 = applyLateResult(st, {
        snapshotId: run1Id,
        verdict: 'CE',
        tMs: 10,
        userIsTyping: true,
        diagnostics: [{ id: 'd-line5', message: 'undeclared missingFn', provenance: 'user', coordinateKind: 'line-col-1', line: 5, column: suite.col1Utf16 }],
    });
    st = late1.state;
    const freshJump = jumpToDiagnostic(st, { diagnosticId: 'd-line5' });
    const freshViewWhileTyping = gradedSnapshotView(st);

    // User edits draft while typing (insert comment line at top -> error moves to line 6 on edited draft).
    const editedSource = '// sửa thêm dòng đầu\r\n' + normalizeEditorEol(source);
    const editRes = applyDraftEdit(st, { source: editedSource, caretOffset: 10, selectionEnd: 10, tMs: 20, typing: true });
    st = editRes.state;

    // Stale return-to-error-line must refuse and explain.
    const staleJump = jumpToDiagnostic(st, { diagnosticId: 'd-line5' });

    // run2 snapshot on edited draft + WA result, then run1 LATE result arrives last at tMs=40.
    const s2 = snapshotOnAction(st, { kind: 'submit', tMs: 30 });
    st = s2.state;
    const run2Id = s2.snapshot.snapshotId;
    const r2Done = applyLateResult(st, { snapshotId: run2Id, verdict: 'AC', tMs: 35, userIsTyping: false });
    st = r2Done.state;
    const r1LateAfterR2 = applyLateResult(st, {
        snapshotId: run1Id,
        verdict: 'CE',
        tMs: 40,
        userIsTyping: true,
        diagnostics: [{ id: 'd-line5', message: 'undeclared missingFn', provenance: 'user', coordinateKind: 'line-col-1', line: 5, column: suite.col1Utf16 }],
    });
    st = r1LateAfterR2.state;

    // Out-of-order arrival never overwrote run2 verdict or rebound run1 to current draft.
    const view1 = gradedSnapshotView(st, run1Id);
    const view2 = gradedSnapshotView(st, run2Id);
    const currentVerdict = currentDraftVerdictView(st);

    // Explicit selection of run1 vs run2 via selectGradedSnapshot.
    const sel1 = selectGradedSnapshot(st, run1Id);
    const sel2 = selectGradedSnapshot(sel1.state, run2Id);

    // Edit again after run2 -> unrun edits explanation appears and current draft verdict becomes null.
    const editAgain = applyDraftEdit(sel2.state, { source: normalizeEditorEol(editedSource) + '\n// chỉnh sửa tiếp', tMs: 50, typing: true }).state;
    const unrunBanner = unrunEditsView(editAgain);
    const currentAfterEditAgain = currentDraftVerdictView(editAgain);

    // Fresh version + typing flag (focus in editor, caret at 12, draft unchanged): late verdict keeps focus/caret with typing explanation.
    const tmSnapRes = snapshotOnAction(createEditorSession({ source }), { kind: 'run', tMs: 0 });
    const tmBaseState = setEditorFocusState(tmSnapRes.state, { isTyping: true, caretOffset: 12, selectionEnd: 12, tMs: 5 });
    const tmApply = applyLateResult(tmBaseState, {
        snapshotId: tmSnapRes.snapshot.snapshotId,
        verdict: 'WA',
        tMs: 10,
        diagnostics: [{ id: 'tm-d', message: 'WA line 5', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: suite.col1Utf16 } }],
    });

    const sessionMachine = {
        sameVersionTypingExplanation: tmApply.explanation,
        sameVersionTypingPass: tmApply.matchesCurrentDraft === true && tmApply.movedCaret === false && tmApply.focusEffect === 'none' && tmApply.explanation.includes('giữ nguyên focus'),
        logicalTimestampsMs: st.eventLog.map((e) => e.tMs),
        logicalTimestampsMonotonic: st.eventLog.every((e, i, arr) => i === 0 || e.tMs >= arr[i - 1].tMs),
        revInitial,
        revAfterFirstEdit: editRes.draftRevision,
        revisionIncrementedOnEdit: editRes.draftRevision === revInitial + 1,
        snapshotKinds: [s1.snapshot.kind, s2.snapshot.kind],
        snapshot1LineEnding: s1.snapshot.lineEnding,
        snapshotLineEndingMapRows: s1.snapshot.lineEndingMap.length,
        snapshotLineEndingMapHasCrlf: s1.snapshot.lineEndingMap.slice(0, -1).every((r) => r.eol === '\r\n'),
        freshJumpMoved: freshJump.moved,
        freshJumpOffsetMatches: freshJump.selectionStart === suite.targetEditorOffset,
        freshJumpLine: freshJump.line,
        lateResultJumpRequested: r1LateAfterR2.jumpRequested,
        lateResultFocusEffect: r1LateAfterR2.focusEffect,
        staleJumpMoved: staleJump.moved,
        staleJumpReason: staleJump.reason,
        staleJumpKeepsCaretNull: staleJump.selectionStart === null && staleJump.focusEditor === false,
        staleExplanationHasVersionWords: staleJump.explanation.includes('đã sửa') && staleJump.explanation.includes('phiên bản'),
        lateOldExplanationHasDaSua: r1LateAfterR2.explanation.includes('đã sửa'),
        view1Verdict: view1.verdict,
        view1MatchesCurrentDraft: view1.matchesCurrentDraft,
        view1BadgeVersion: view1.badgeData['data-version'],
        view2Verdict: view2.verdict,
        view2MatchesCurrentDraft: view2.matchesCurrentDraft,
        currentDraftVerdictAfterOutOfOrder: currentVerdict.verdict,
        currentDraftVerdictSnapshot: currentVerdict.snapshotId,
        selectedRun1Verdict: sel1.selection.verdict,
        selectedRun1MatchesCurrent: sel1.selection.matchesCurrentDraft,
        selectedRun2Verdict: sel2.selection.verdict,
        selectedRun2MatchesCurrent: sel2.selection.matchesCurrentDraft,
        selectedRun1Then2HashesDiffer: sel1.selection.codeSha256 !== sel2.selection.codeSha256,
        unrunBannerShownAfterEditAgain: unrunBanner.show,
        unrunBannerTextHasExplanation: unrunBanner.bannerText.includes('đã sửa tiếp'),
        currentDraftVerdictAfterEditAgain: currentAfterEditAgain.verdict,
        unknownSnapshotResultRejected: applyLateResult(st, { snapshotId: 'missing-snap', verdict: 'WA' }).ok === false,
        pass:
            tmApply.matchesCurrentDraft === true &&
            tmApply.movedCaret === false &&
            tmApply.explanation.includes('giữ nguyên focus') &&
            freshJump.moved === true &&
            freshJump.selectionStart === suite.targetEditorOffset &&
            staleJump.moved === false &&
            staleJump.reason === 'STALE_VERSION' &&
            r1LateAfterR2.movedCaret === false &&
            view1.verdict === 'CE' &&
            view1.matchesCurrentDraft === false &&
            view1.badgeData['data-version'] === String(revInitial) &&
            view2.verdict === 'AC' &&
            view2.matchesCurrentDraft === true &&
            currentVerdict.verdict === 'AC' &&
            currentVerdict.snapshotId === run2Id &&
            sel1.selection.verdict === 'CE' &&
            sel1.selection.matchesCurrentDraft === false &&
            sel2.selection.verdict === 'AC' &&
            sel2.selection.matchesCurrentDraft === true &&
            unrunBanner.show === true &&
            currentAfterEditAgain.verdict === null,
    };

    // Refusal cases: wrapper provenance, out-of-range line -> message-only + snapshot link, moved:false.
    let refusalState = createEditorSession({ source });
    const refSnap = snapshotOnAction(refusalState, { kind: 'run', tMs: 0 });
    refusalState = refSnap.state;
    const refApply = applyLateResult(refusalState, {
        snapshotId: refSnap.snapshot.snapshotId,
        verdict: 'CE',
        tMs: 10,
        userIsTyping: false,
        diagnostics: [
            { id: 'w-diag', message: 'harness wrapper error', provenance: 'wrapper', coordinate: { kind: 'line-col-1', line: 5, column: suite.col1Utf16 } },
            { id: 'oor-diag', message: 'line 999 out of range', provenance: 'user', coordinate: { kind: 'line-col-1', line: 999, column: 1 } },
            { id: 'good-diag', message: 'real user error line 5', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: suite.col1Utf16 } },
        ],
    });
    refusalState = refApply.state;
    const wrapperJump = jumpToDiagnostic(refusalState, { diagnosticId: 'w-diag' });
    const oorJump = jumpToDiagnostic(refusalState, { diagnosticId: 'oor-diag' });
    const goodJump = jumpToDiagnostic(refusalState, { diagnosticId: 'good-diag' });

    const negativeControls = [
        { id: 'mid-codepoint-byte-offset', expectedReason: 'MID_CODEPOINT_BYTE_OFFSET', actualOk: midByte.ok, actualReason: midByte.reason, editorOffset: midByte.editorOffset, pass: midByte.ok === false && midByte.reason === 'MID_CODEPOINT_BYTE_OFFSET' && midByte.editorOffset === null },
        { id: 'line-out-of-range-999', expectedReason: 'LINE_OUT_OF_RANGE', actualOk: line999.ok, actualReason: line999.reason, pass: line999.ok === false && line999.reason === 'LINE_OUT_OF_RANGE' },
        { id: 'column-out-of-range', expectedReason: 'COLUMN_OUT_OF_RANGE', actualOk: colOverflow.ok, actualReason: colOverflow.reason, pass: colOverflow.ok === false && colOverflow.reason === 'COLUMN_OUT_OF_RANGE' },
        { id: 'unknown-coordinate-kind', expectedReason: 'UNKNOWN_COORDINATE_KIND', actualOk: unknownKind.ok, actualReason: unknownKind.reason, pass: unknownKind.ok === false && unknownKind.reason === 'UNKNOWN_COORDINATE_KIND' },
        { id: 'visual-tab-col-misread-as-utf16-char-col', expectedReason: 'WRONG_OFFSET_NEGATIVE_CONTROL', actualOffset: convertCoordinate({ kind: 'line-col-1', line: 5, column: suite.visCol8_0 + 1 }, map).editorOffset, expectedOffset: suite.targetEditorOffset, pass: convertCoordinate({ kind: 'line-col-1', line: 5, column: suite.visCol8_0 + 1 }, map).editorOffset !== suite.targetEditorOffset },
        { id: 'codepoint-col-misread-as-utf16-char-col', expectedReason: 'WRONG_OFFSET_NEGATIVE_CONTROL', actualOffset: convertCoordinate({ kind: 'line-col-1', line: 5, column: suite.cpCol1 }, map).editorOffset, expectedOffset: suite.targetEditorOffset, pass: convertCoordinate({ kind: 'line-col-1', line: 5, column: suite.cpCol1 }, map).editorOffset !== suite.targetEditorOffset },
        { id: 'wrapper-provenance-refuses-jump', expectedReason: 'NON_USER_PROVENANCE', actualReason: wrapperJump.reason, moved: wrapperJump.moved, messageOnly: wrapperDiag.messageOnly, snapshotLinked: wrapperJump.snapshotId === refSnap.snapshot.snapshotId, pass: wrapperDiag.jumpable === false && wrapperDiag.messageOnly === true && wrapperJump.moved === false && wrapperJump.reason === 'NON_USER_PROVENANCE' && wrapperJump.explanation.includes(refSnap.snapshot.snapshotId) },
        { id: 'out-of-range-line-jump-refused', expectedReason: 'UNMAPPABLE_LOCATION', actualReason: oorJump.reason, moved: oorJump.moved, snapshotLinked: oorJump.snapshotId === refSnap.snapshot.snapshotId, pass: oorJump.moved === false && oorJump.reason === 'LINE_OUT_OF_RANGE' && oorJump.explanation.includes(refSnap.snapshot.snapshotId) },
        { id: 'good-line-5-moves-exactly', expectedReason: null, actualReason: goodJump.reason, moved: goodJump.moved, selectionStart: goodJump.selectionStart, pass: goodJump.moved === true && goodJump.selectionStart === suite.targetEditorOffset },
    ];

    const widths = [360, 767, 768, 1023, 1024, 1439, 1440, 1920].map((w) => {
        const r = layoutRegionsForWidth(w);
        return { widthPx: w, mode: r.mode, columns: r.columns, simultaneousVisible: r.simultaneousVisible, tabbedRegions: r.tabbedRegions, orderedRegions: r.orderedRegions, defaultActiveTab: r.defaultActiveTab, gridTemplateAreas: r.gridTemplateAreas };
    });

    return {
        runSubmitModel: { run, submit, distinctAndNonContradictory: runSubmitDistinct },
        sourceFacts: {
            lineEnding: map.lineEnding,
            crlfCount: map.crlfCount,
            lineCount: map.lineCount,
            rawUtf16Length: map.rawUtf16Length,
            editorUtf16Length: map.editorUtf16Length,
            targetLine: 5,
            token: suite.token,
            expectedEditorOffset: suite.targetEditorOffset,
            expectedColumn1Utf16: suite.col1Utf16,
            utf16Column0: suite.col0Utf16,
            codepointColumn1: suite.cpCol1,
            visualColumn8Plus1: suite.visCol8_0 + 1,
            visualColumn4Plus1: suite.visCol4_0 + 1,
            utf8ByteOffset: suite.byteOffset,
        },
        sha256AllMatchNode,
        crlfOnlyOnLineEnds,
        offsetsNeverLandOnCr,
        coordinateConversions,
        negativeControls,
        headDiagnosticsIntegration,
        sessionMachine,
        widthLayouts: widths,
    };
}

/** Browser harness HTML + inline module script (imports clean modules served by context.route). */
function buildHarnessHtml() {
    return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>Phase 32 editor versioned diagnostics harness</title>
<style>
body { font-family: monospace; margin: 0; padding: 8px; }
#layout-host { display: grid; box-sizing: border-box; gap: 4px; border: 1px solid #999; }
.pane { border: 1px solid #ccc; min-height: 32px; min-width: 60px; padding: 2px; background: #fff; }
[data-region="code"] { min-height: 180px; }
.line-marker { display: inline-block; width: 28px; font-size: 10px; border: 1px solid #ddd; margin-right: 2px; }
.line-marker.is-error-highlight { background: #ffd6d6; font-weight: bold; }
.cn-editor-gutter-line.is-active { font-weight: bold; }
</style>
</head>
<body>
<div id="toolbar">
  <button id="btn-run" type="button">Chạy thử</button>
  <button id="btn-submit" type="button">Nộp bài</button>
  <button id="btn-return-error" type="button">Đến dòng lỗi</button>
  <span id="last-intent" data-intent="">(chưa có lệnh)</span>
</div>
<p id="run-action-explain"></p>
<p id="submit-action-explain"></p>

<div id="layout-host">
  <section class="pane" data-region="statement" id="pane-statement">Đề bài</section>
  <section class="pane" data-region="code" id="pane-code">
    <div id="editor-surface-host"></div>
    <div class="cn-editor-statusbar-host" id="editor-statusbar-host"></div>
  </section>
  <section class="pane" data-region="stdin" id="pane-stdin"><input id="stdin-input" type="text" value="10 20"></section>
  <section class="pane" data-region="diagnostics" id="pane-diagnostics"><div id="diag-list"></div><div id="pending-indicator" hidden>Đang chờ chấm…</div></section>
  <section class="pane" data-region="history" id="pane-history">
    <select id="snapshot-select" aria-label="Chọn bản đã chạy hoặc nộp"><option value="">-- chọn bản --</option></select>
    <div id="verdict-badge" data-snapshot-id="" data-version="" data-code-sha256="" data-verdict="" data-status="" data-matches-current="false" data-stale="true"></div>
    <div id="current-draft-verdict" data-has-verdict="false"></div>
    <div id="version-explain"></div>
    <div id="unrun-edits-banner" hidden></div>
  </section>
</div>

<div id="line-markers" aria-hidden="true"></div>
<div id="jump-explain" data-moved="" data-reason=""></div>
<div id="last-late-explain"></div>

<script type="module">
import * as vd from '/tests/spec-models/domain/editor-versioned-diagnostics.mjs';
import { attachCodeEditorGutter, cursorPositionOf } from '/apps/web/src/components/code-editor-gutter.mjs';

const INITIAL_SOURCE = ${JSON.stringify(makePhase32Source())};
const textarea = document.createElement('textarea');
textarea.id = 'code-editor';
textarea.rows = 12;
textarea.cols = 90;
textarea.style.width = '720px';
textarea.value = INITIAL_SOURCE;

const gutter = attachCodeEditorGutter({ textarea, runtimeLabel: () => 'C++' });
document.querySelector('#editor-surface-host').append(gutter.surface);
document.querySelector('#editor-statusbar-host').append(gutter.statusBar);

let session = vd.createEditorSession({ source: INITIAL_SOURCE });
let logicalMs = 0;
let intentCounts = { run: 0, submit: 0 };
let activeLayout = vd.layoutRegionsForWidth(1440);

window.__focusCount = 0;
window.__blurCount = 0;
window.__lastJumpResult = null;
window.__lastLateApply = null;
window.__lastLateApplyDone = false;
textarea.addEventListener('focus', () => { window.__focusCount += 1; });
textarea.addEventListener('blur', () => { window.__blurCount += 1; });

function tickMs(step = 10) {
    logicalMs += step;
    return logicalMs;
}

function renderMarkers() {
    const host = document.querySelector('#line-markers');
    const total = cursorPositionOf(textarea.value, textarea.selectionStart).totalLines;
    const keep = host.querySelector('.is-error-highlight')?.dataset.lineN || null;
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= total; i++) {
        const d = document.createElement('div');
        d.className = 'line-marker' + (String(i) === keep ? ' is-error-highlight' : '');
        d.dataset.lineN = String(i);
        d.textContent = String(i);
        frag.append(d);
    }
    host.replaceChildren(frag);
}

function setHighlightLine(line) {
    document.querySelectorAll('#line-markers .line-marker').forEach((el) => {
        el.classList.toggle('is-error-highlight', Number(el.dataset.lineN) === line);
    });
}

function renderState() {
    const sel = vd.selectGradedSnapshot(session, session.selectedSnapshotId).selection;
    const badge = document.querySelector('#verdict-badge');
    badge.textContent = sel.found
        ? (sel.status === 'pending' ? 'Chờ chấm (' + sel.snapshotId + ')' : (sel.verdict || 'Chưa có verdict') + ' · ' + sel.snapshotId)
        : 'Chưa chọn bản';
    if (sel.found) {
        for (const [k, v] of Object.entries(sel.badgeData)) badge.setAttribute(k, v);
        document.querySelector('#version-explain').textContent = sel.bannerText;
    }
    const cur = vd.currentDraftVerdictView(session);
    const curEl = document.querySelector('#current-draft-verdict');
    curEl.dataset.hasVerdict = String(cur.verdict !== null);
    curEl.textContent = cur.verdict !== null ? 'Kết quả mã hiện tại: ' + cur.verdict : cur.explanation;

    const anyPending = session.snapshots.some((s) => s.status === 'pending');
    document.querySelector('#pending-indicator').hidden = !anyPending;

    const unrun = vd.unrunEditsView(session);
    const banner = document.querySelector('#unrun-edits-banner');
    banner.hidden = !unrun.show;
    banner.textContent = unrun.bannerText;

    // Snapshot selector options (preserve selection).
    const select = document.querySelector('#snapshot-select');
    const currentVal = session.selectedSnapshotId || '';
    const opts = [new Option('-- chọn bản --', '')];
    for (const s of session.snapshots) {
        opts.push(new Option(s.actionLabel + ' ' + s.snapshotId + ' (phiên bản ' + s.draftRevision + ')', s.snapshotId));
    }
    select.replaceChildren(...opts);
    select.value = currentVal;

    // Diagnostic list for selected snapshot (or all if none selected).
    const targetSnap = session.selectedSnapshotId;
    const diags = session.diagnostics.filter((d) => targetSnap ? d.snapshotId === targetSnap : true);
    const list = document.querySelector('#diag-list');
    const buttons = diags.map((d) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'diag-item';
        b.dataset.diagId = d.id;
        b.textContent = (d.position ? 'Dòng ' + d.position.line1 + ' cột ' + d.position.column1Utf16 : 'Không rõ vị trí') + ': ' + d.message;
        b.addEventListener('click', () => triggerReturn(d.id));
        b.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                triggerReturn(d.id);
            }
        });
        return b;
    });
    list.replaceChildren(...buttons);
}

function applyActionIntent(kind) {
    const res = vd.snapshotOnAction(session, {
        kind,
        stdin: document.querySelector('#stdin-input').value,
        tMs: tickMs(),
    });
    session = res.state;
    intentCounts[kind] += 1;
    const intentEl = document.querySelector('#last-intent');
    intentEl.dataset.intent = kind;
    intentEl.textContent = kind === 'run' ? 'run-intent:' + res.snapshot.snapshotId : 'submit-intent:' + res.snapshot.snapshotId;
    renderState();
    return res.snapshot.snapshotId;
}

function triggerReturn(diagId = null) {
    const res = vd.jumpToDiagnostic(session, { diagnosticId: diagId || null });
    window.__lastJumpResult = res;
    const el = document.querySelector('#jump-explain');
    el.dataset.moved = String(res.moved);
    el.dataset.reason = res.reason || '';
    el.textContent = res.explanation;
    if (res.moved) {
        textarea.focus({ preventScroll: false });
        textarea.setSelectionRange(res.selectionStart, res.selectionEnd);
        gutter.sync();
        setHighlightLine(res.highlightLine);
    }
    return res;
}

document.querySelector('#btn-run').addEventListener('click', () => applyActionIntent('run'));
document.querySelector('#btn-submit').addEventListener('click', () => applyActionIntent('submit'));
document.querySelector('#btn-return-error').addEventListener('click', () => triggerReturn());
document.querySelector('#snapshot-select').addEventListener('change', (ev) => {
    if (ev.target.value) {
        session = vd.selectGradedSnapshot(session, ev.target.value).state;
    } else {
        session = { ...session, selectedSnapshotId: null };
    }
    renderState();
});

function editorKeydown(ev) {
    const intent = vd.actionForKeyEvent(ev);
    if (intent) {
        ev.preventDefault();
        applyActionIntent(intent);
    }
}
textarea.addEventListener('keydown', editorKeydown);
document.querySelector('#stdin-input').addEventListener('keydown', editorKeydown);
textarea.addEventListener('input', () => {
    const r = vd.applyDraftEdit(session, {
        source: textarea.value,
        caretOffset: textarea.selectionStart,
        selectionEnd: textarea.selectionEnd,
        tMs: tickMs(1),
        typing: true,
    });
    session = r.state;
    renderMarkers();
    renderState();
});

window.__harness = {
    getState: () => session,
    getIntentCounts: () => ({ ...intentCounts }),
    resetSession() {
        textarea.value = INITIAL_SOURCE;
        session = vd.createEditorSession({ source: INITIAL_SOURCE });
        logicalMs = 0;
        intentCounts = { run: 0, submit: 0 };
        document.querySelector('#jump-explain').textContent = '';
        document.querySelector('#jump-explain').dataset.moved = '';
        document.querySelector('#last-late-explain').textContent = '';
        window.__lastJumpResult = null;
        window.__lastLateApply = null;
        window.__lastLateApplyDone = false;
        setHighlightLine(null);
        renderMarkers();
        gutter.sync();
        renderState();
    },
    applyResult(opts) {
        const ta = document.querySelector('#code-editor');
        const selBefore = ta.selectionStart;
        const fBefore = window.__focusCount;
        const bBefore = window.__blurCount;
        const res = vd.applyLateResult(session, { ...opts, tMs: tickMs() });
        if (res.ok) session = res.state;
        window.__lastLateApply = res;
        window.__lastLateHandlerEffect = {
            selectionDelta: ta.selectionStart - selBefore,
            focusDelta: window.__focusCount - fBefore,
            blurDelta: window.__blurCount - bBefore,
            activeElementId: document.activeElement?.id || null,
        };
        document.querySelector('#last-late-explain').textContent = res.explanation || '';
        renderState();
        return {
            ok: res.ok,
            movedCaret: res.movedCaret ?? false,
            jumpRequested: res.jumpRequested ?? false,
            focusEffect: res.focusEffect ?? null,
            matchesCurrentDraft: res.matchesCurrentDraft ?? null,
            explanation: res.explanation || '',
            reason: res.reason || null,
            handlerEffect: window.__lastLateHandlerEffect,
        };
    },
    scheduleResult(opts, delayMs = 25) {
        window.__lastLateApplyDone = false;
        setTimeout(() => {
            window.__harness.applyResult(opts);
            window.__lastLateApplyDone = true;
        }, delayMs);
    },
    selectSnapshotUi(id) {
        session = vd.selectGradedSnapshot(session, id).state;
        renderState();
    },
    applyContainerWidth(px) {
        const host = document.querySelector('#layout-host');
        host.style.width = px + 'px';
        activeLayout = vd.layoutRegionsForWidth(host.getBoundingClientRect().width);
        host.style.gridTemplateColumns = 'repeat(' + activeLayout.columns + ', minmax(0, 1fr))';
        host.style.gridTemplateAreas = activeLayout.gridTemplateAreas.map((r) => '"' + r + '"').join(' ');
        for (const id of activeLayout.orderedRegions) {
            const el = document.querySelector('[data-region="' + id + '"]');
            const isTabbed = activeLayout.tabbedRegions.includes(id);
            const isActiveTab = id === activeLayout.defaultActiveTab;
            const show = !isTabbed || isActiveTab || (activeLayout.defaultActiveTab === 'code' && id === 'code');
            el.hidden = !show;
            el.style.display = show ? '' : 'none';
            if (id === 'code') el.style.gridArea = 'code';
            else if (isTabbed && show) el.style.gridArea = activeLayout.mode === 'narrow-single-pane-tabs' ? 'active-pane' : 'active-tab';
            else el.style.gridArea = id;
        }
        if (activeLayout.defaultActiveTab === 'code') {
            // Narrow default active tab is code; no side-pane region shown.
        }
        const measuredVisible = [];
        const rects = {};
        for (const id of activeLayout.orderedRegions) {
            const el = document.querySelector('[data-region="' + id + '"]');
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const visible = !el.hidden && cs.display !== 'none' && r.width > 0 && r.height > 0;
            if (visible) {
                measuredVisible.push(id);
                rects[id] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
            }
        }
        return {
            widthPx: px,
            measuredContainerWidth: host.getBoundingClientRect().width,
            mode: activeLayout.mode,
            columns: activeLayout.columns,
            orderedRegions: activeLayout.orderedRegions.slice(),
            measuredVisible,
            rects,
        };
    },
    snapshotInfo(id) {
        const s = session.snapshots.find((x) => x.snapshotId === id);
        if (!s) return null;
        return { snapshotId: s.snapshotId, kind: s.kind, draftRevision: s.draftRevision, codeSha256: s.codeSha256, lineEnding: s.lineEnding, lineEndingMapLength: s.lineEndingMap.length, status: s.status, verdict: s.verdict, usesSampleOrCustomInput: s.usesSampleOrCustomInput, usesFullHiddenSuite: s.usesFullHiddenSuite, consumesQuota: s.consumesQuota, givesScore: s.givesScore };
    },
    diagnosticsMeta() {
        return session.diagnostics.map((d) => ({ id: d.id, snapshotId: d.snapshotId, jumpable: d.jumpable, line: d.position?.line1 ?? null, editorOffset: d.position?.editorOffset ?? null, kind: d.coordinateKind }));
    },
    cursorInfo() {
        const pos = cursorPositionOf(textarea.value, textarea.selectionStart);
        return {
            selectionStart: textarea.selectionStart,
            selectionEnd: textarea.selectionEnd,
            line: pos.line,
            column: pos.column,
            activeGutterLine: document.querySelector('.cn-editor-gutter-line.is-active')?.textContent || null,
            highlightMarkerLine: document.querySelector('.line-marker.is-error-highlight')?.dataset.lineN || null,
            activeElementId: document.activeElement?.id || null,
            focusCount: window.__focusCount,
            blurCount: window.__blurCount,
            cursorLabel: document.querySelector('.cn-editor-cursor')?.textContent || '',
        };
    },
};

renderMarkers();
renderState();
gutter.sync();
window.__vdReady = true;
</script>
</body>
</html>`;
}

async function runBrowserChecks() {
    const { chromium } = loadPlaywright();
    const executablePath = detectChromeExecutable();
    const browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ viewport: { width: 1700, height: 1100 } });

    const source = makePhase32Source();
    const suite = computeCoordinateSuite(source);
    const actions = runSubmitActionsModel();

    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === '/editor32.html') {
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: buildHarnessHtml() });
        }
        if (pathname.startsWith('/apps/') || pathname.startsWith('/tests/spec-models/')) {
            const rel = pathname.replace(/^\/+/, '');
            const full = resolve(ROOT, rel);
            if (!full.startsWith(ROOT + sep) || !['.mjs', '.js'].includes(extname(full)) || !existsSync(full) || !statSync(full).isFile()) {
                return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
            }
            return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: readFileSync(full, 'utf8') });
        }
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });

    const report = {
        virtualOrigin: ORIGIN,
        hostSocketsListened: 0,
        pageErrors: [],
    };

    try {
        const page = await context.newPage();
        page.on('pageerror', (e) => report.pageErrors.push(String(e?.message || e)));
        await page.goto(`${ORIGIN}/editor32.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__vdReady === true);

        // --- A. Run vs Submit real buttons, aria-keyshortcuts and real keydown shortcuts ---
        // Wire aria-keyshortcuts / aria-describedby / title directly from the pure model.
        await page.evaluate(({ run, submit }) => {
            const btnRun = document.querySelector('#btn-run');
            const btnSubmit = document.querySelector('#btn-submit');
            btnRun.setAttribute('aria-keyshortcuts', run.ariaKeyshortcuts);
            btnRun.setAttribute('aria-describedby', run.explanationId);
            btnRun.setAttribute('title', run.explanation);
            btnSubmit.setAttribute('aria-keyshortcuts', submit.ariaKeyshortcuts);
            btnSubmit.setAttribute('aria-describedby', submit.explanationId);
            btnSubmit.setAttribute('title', submit.explanation);
        }, { run: actions[0], submit: actions[1] });
        report.actionsDom = await page.evaluate(() => {
            const btnRun = document.querySelector('#btn-run');
            const btnSubmit = document.querySelector('#btn-submit');
            const descVisible = (btn) => {
                const id = btn.getAttribute('aria-describedby');
                const p = document.getElementById(id);
                return Boolean(p && p.getBoundingClientRect().height > 0 && p.textContent.trim().length > 20);
            };
            return {
                runLabel: btnRun.textContent.trim(),
                submitLabel: btnSubmit.textContent.trim(),
                runAriaKeyshortcuts: btnRun.getAttribute('aria-keyshortcuts'),
                submitAriaKeyshortcuts: btnSubmit.getAttribute('aria-keyshortcuts'),
                runExplainedBy: btnRun.getAttribute('aria-describedby'),
                submitExplainedBy: btnSubmit.getAttribute('aria-describedby'),
                runExplanationText: document.getElementById(btnRun.getAttribute('aria-describedby')).textContent,
                submitExplanationText: document.getElementById(btnSubmit.getAttribute('aria-describedby')).textContent,
                runTitle: btnRun.getAttribute('title'),
                submitTitle: btnSubmit.getAttribute('title'),
                runExplanationVisible: descVisible(btnRun),
                submitExplanationVisible: descVisible(btnSubmit),
            };
        });

        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter');
        const afterCtrlEnter = await page.evaluate(() => ({
            intent: document.querySelector('#last-intent').dataset.intent,
            intentText: document.querySelector('#last-intent').textContent,
            counts: window.__harness.getIntentCounts(),
            activeId: document.activeElement?.id,
            selectedSnap: window.__harness.getState().selectedSnapshotId,
            lastSnapshot: window.__harness.snapshotInfo(window.__harness.getState().selectedSnapshotId),
        }));
        await page.keyboard.press('Control+Shift+Enter');
        const afterCtrlShiftEnter = await page.evaluate(() => ({
            intent: document.querySelector('#last-intent').dataset.intent,
            intentText: document.querySelector('#last-intent').textContent,
            counts: window.__harness.getIntentCounts(),
            activeId: document.activeElement?.id,
            selectedSnap: window.__harness.getState().selectedSnapshotId,
            lastSnapshot: window.__harness.snapshotInfo(window.__harness.getState().selectedSnapshotId),
        }));
        await page.keyboard.press('Control+Alt+Enter');
        const afterCtrlAltEnter = await page.evaluate(() => ({
            intent: document.querySelector('#last-intent').dataset.intent,
            counts: window.__harness.getIntentCounts(),
        }));
        report.shortcutKeys = {
            afterCtrlEnter,
            afterCtrlShiftEnter,
            afterCtrlAltEnter,
            pass:
                afterCtrlEnter.intent === 'run' &&
                afterCtrlEnter.counts.run === 1 &&
                afterCtrlEnter.counts.submit === 0 &&
                afterCtrlEnter.lastSnapshot.kind === 'run' &&
                afterCtrlEnter.lastSnapshot.usesSampleOrCustomInput === true &&
                afterCtrlEnter.lastSnapshot.consumesQuota === false &&
                afterCtrlShiftEnter.intent === 'submit' &&
                afterCtrlShiftEnter.counts.run === 1 &&
                afterCtrlShiftEnter.counts.submit === 1 &&
                afterCtrlShiftEnter.lastSnapshot.kind === 'submit' &&
                afterCtrlShiftEnter.lastSnapshot.usesFullHiddenSuite === true &&
                afterCtrlShiftEnter.lastSnapshot.consumesQuota === true &&
                afterCtrlShiftEnter.activeId === 'code-editor' &&
                afterCtrlAltEnter.intent === 'submit' &&
                afterCtrlAltEnter.counts.run === 1 &&
                afterCtrlAltEnter.counts.submit === 1,
        };

        // --- B. Real DOM region layout by container width ---
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const widthResults = [];
        for (const px of [640, 768, 900, 1024, 1200, 1440]) {
            widthResults.push(await page.evaluate((w) => window.__harness.applyContainerWidth(w), px));
        }
        // Boundary values verified on the pure selector inside the page realm too.
        const boundaryLayouts = await page.evaluate(async () => {
            const { layoutRegionsForWidth } = await import('/tests/spec-models/domain/editor-versioned-diagnostics.mjs');
            return [767, 768, 1023, 1024, 1439, 1440].map((w) => ({ w, mode: layoutRegionsForWidth(w).mode, columns: layoutRegionsForWidth(w).columns }));
        });
        report.widthLayoutsInDom = { containerWidths: widthResults, boundaryLayouts };

        // --- C. Coordinate kinds -> exact caret selectionStart, line & highlight marker in real textarea ---
        await page.evaluate(() => window.__harness.resetSession());
        // Create a Run snapshot on the CRLF source via Control+Enter.
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter');
        const coordSnapId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        const coordSnapMeta = await page.evaluate((id) => window.__harness.snapshotInfo(id), coordSnapId);
        assert.equal(coordSnapMeta.lineEnding, 'CRLF', 'run snapshot stores original CRLF line ending');
        assert.ok(coordSnapMeta.lineEndingMapLength >= 6, 'snapshot line-ending map covers CRLF lines');

        // Apply one CE result carrying every coordinate kind + variants on the matching snapshot.
        await page.evaluate(({ cases }) => {
            const diags = cases.map((c) => ({
                id: 'coord-' + c.id,
                message: 'undeclared ' + c.kind,
                provenance: 'user',
                coordinate: c.input,
            }));
            window.__harness.applyResult({ snapshotId: window.__harness.getState().selectedSnapshotId, verdict: 'CE', diagnostics: diags });
        }, { cases: suite.cases });

        const domCoordinateResults = [];
        for (let i = 0; i < suite.cases.length; i++) {
            const c = suite.cases[i];
            const diagId = 'coord-' + c.id;
            // User caret placed elsewhere first via real keyboard Ctrl+Home (goes to offset 0).
            await page.locator('#code-editor').focus();
            await page.keyboard.press('Control+Home');
            const beforeSel = (await page.evaluate(() => window.__harness.cursorInfo())).selectionStart;
            assert.equal(beforeSel, 0);

            // Alternate trigger mechanism: mouse click on diagnostic item vs Enter key on diagnostic item.
            if (i % 2 === 0) {
                await page.locator(`.diag-item[data-diag-id="${diagId}"]`).click();
            } else {
                await page.locator(`.diag-item[data-diag-id="${diagId}"]`).focus();
                await page.keyboard.press('Enter');
            }
            const info = await page.evaluate(() => window.__harness.cursorInfo());
            const jumpRes = await page.evaluate(() => ({
                moved: window.__lastJumpResult?.moved,
                reason: window.__lastJumpResult?.reason,
                diagnosticId: window.__lastJumpResult?.diagnosticId,
            }));
            const sliceAtCursor = await page.evaluate(([start, len]) => {
                const v = document.querySelector('#code-editor').value;
                return v.slice(start, start + len);
            }, [info.selectionStart, suite.token.length]);

            const lineMatches = info.line === 5 && info.activeGutterLine === '5' && info.highlightMarkerLine === '5';
            const pass =
                jumpRes.moved === true &&
                jumpRes.diagnosticId === diagId &&
                info.selectionStart === c.expectedOffset &&
                info.selectionEnd === c.expectedOffset &&
                lineMatches &&
                (!c.landsOnToken || sliceAtCursor === suite.token);

            domCoordinateResults.push({
                caseId: c.id,
                coordinateKind: c.kind,
                label: c.label,
                trigger: i % 2 === 0 ? 'mouse-click-diagnostic-item' : 'keyboard-Enter-on-diagnostic-item',
                diagnosticId: diagId,
                selectionStartBefore: beforeSel,
                selectionStart: info.selectionStart,
                expectedSelectionStart: c.expectedOffset,
                selectionEnd: info.selectionEnd,
                line: info.line,
                columnUtf16: info.column,
                expectedLine: 5,
                expectedColumnUtf16: c.expectedCol1,
                activeGutterLine: info.activeGutterLine,
                highlightMarkerLine: info.highlightMarkerLine,
                cursorStatusLabel: info.cursorLabel,
                charSliceAtCursor: sliceAtCursor,
                activeElementId: info.activeElementId,
                moved: jumpRes.moved,
                pass,
            });
        }

        // Also test explicit return-to-error-line BUTTON (#btn-return-error) after moving caret elsewhere via real mouse click on a different spot / Ctrl+End:
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+End');
        const caretElsewhere = (await page.evaluate(() => window.__harness.cursorInfo())).selectionStart;
        // Select first diagnostic as target by clicking its item? That would jump already; instead expose selected snapshot default return (first jumpable diag = coord-line-col-1, expected offset = targetEditorOffset).
        await page.locator('#btn-return-error').click();
        const returnBtnInfo = await page.evaluate(() => window.__harness.cursorInfo());
        const returnButtonCase = {
            action: 'click-#btn-return-error-after-Ctrl+End',
            selectionStartBefore: caretElsewhere,
            selectionStartAfter: returnBtnInfo.selectionStart,
            expectedSelectionStart: suite.targetEditorOffset,
            line: returnBtnInfo.line,
            highlightMarkerLine: returnBtnInfo.highlightMarkerLine,
            activeElementId: returnBtnInfo.activeElementId,
            pass: caretElsewhere !== suite.targetEditorOffset && returnBtnInfo.selectionStart === suite.targetEditorOffset && returnBtnInfo.highlightMarkerLine === '5' && returnBtnInfo.activeElementId === 'code-editor',
        };

        // --- D. Typing focus retention while async diagnostic verdict arrives via real timer ---
        await page.locator('#code-editor').focus();
        const line1TargetCaret = 6;
        await page.evaluate((pos) => {
            const ta = document.querySelector('#code-editor');
            ta.setSelectionRange(pos, pos);
        }, line1TargetCaret);
        // D0. Same-version verdict arriving while user has typing focus (draft not yet edited): typing branch message + 0 caret move.
        const sameVersionTypingDom = await page.evaluate(({ snapId, col1 }) => {
            const ta = document.querySelector('#code-editor');
            ta.setSelectionRange(6, 6);
            const r = window.__harness.applyResult({
                snapshotId: snapId,
                verdict: 'CE',
                userIsTyping: true,
                diagnostics: [{ id: 'same-ver-typing-diag', message: 'same version CE line 5', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: col1 } }],
            });
            return {
                selectionStartAfter: ta.selectionStart,
                activeElementId: document.activeElement?.id,
                matchesCurrentDraft: r.matchesCurrentDraft,
                handlerEffect: r.handlerEffect,
                explanation: document.querySelector('#last-late-explain').textContent,
            };
        }, { snapId: coordSnapId, col1: suite.col1Utf16 });
        // Re-select coordSnapId so list shows its diagnostics cleanly before the timer step.
        await page.evaluate((id) => window.__harness.selectSnapshotUi(id), coordSnapId);
        const beforeTypingLate = await page.evaluate(() => window.__harness.cursorInfo());
        await page.evaluate(({ snapshotId, col1 }) => {
            window.__harness.scheduleResult(
                {
                    snapshotId,
                    verdict: 'CE',
                    userIsTyping: true,
                    diagnostics: [{ id: 'late-typing-diag', message: 'late error line 5', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: col1 } }],
                },
                50,
            );
        }, { snapshotId: coordSnapId, col1: suite.col1Utf16 });
        await page.keyboard.type('z');
        // Wait deterministically for the scheduled result to arrive between keystrokes
        // (draft revision 2) rather than racing waitForTimeout(15) against setTimeout(20).
        await page.waitForFunction(() => window.__lastLateApplyDone === true, null, { timeout: 5000 });
        await page.keyboard.insertText('á');
        const afterTypingLate = await page.evaluate(() => window.__harness.cursorInfo());
        const typedTextLengthUtf16 = 'z'.length + 'á'.length;
        const lastLateTypingApply = await page.evaluate(() => ({
            movedCaret: window.__lastLateApply.movedCaret,
            jumpRequested: window.__lastLateApply.jumpRequested,
            focusEffect: window.__lastLateApply.focusEffect,
            explanation: document.querySelector('#last-late-explain').textContent,
        }));
        report.typingFocusRetention = {
            sameVersionTypingDom,
            caretBefore: beforeTypingLate.selectionStart,
            caretAfter: afterTypingLate.selectionStart,
            caretDelta: afterTypingLate.selectionStart - beforeTypingLate.selectionStart,
            expectedCaretDelta: typedTextLengthUtf16,
            errorLineTargetOffset: suite.targetEditorOffset,
            activeElementBefore: beforeTypingLate.activeElementId,
            activeElementAfter: afterTypingLate.activeElementId,
            focusEventDelta: afterTypingLate.focusCount - beforeTypingLate.focusCount,
            blurEventDelta: afterTypingLate.blurCount - beforeTypingLate.blurCount,
            lastLateApply: lastLateTypingApply,
            pass:
                sameVersionTypingDom.selectionStartAfter === 6 &&
                sameVersionTypingDom.activeElementId === 'code-editor' &&
                sameVersionTypingDom.matchesCurrentDraft === true &&
                sameVersionTypingDom.handlerEffect.selectionDelta === 0 &&
                sameVersionTypingDom.handlerEffect.focusDelta === 0 &&
                sameVersionTypingDom.handlerEffect.blurDelta === 0 &&
                sameVersionTypingDom.explanation.includes('giữ nguyên focus') &&
                afterTypingLate.activeElementId === 'code-editor' &&
                beforeTypingLate.activeElementId === 'code-editor' &&
                afterTypingLate.selectionStart - beforeTypingLate.selectionStart === typedTextLengthUtf16 &&
                afterTypingLate.selectionStart !== suite.targetEditorOffset &&
                afterTypingLate.focusCount - beforeTypingLate.focusCount === 0 &&
                afterTypingLate.blurCount - beforeTypingLate.blurCount === 0 &&
                lastLateTypingApply.movedCaret === false &&
                lastLateTypingApply.jumpRequested === false,
        };

        // --- E. CE on matching version vs PENDING vs late result AFTER user edited ---
        // E1. CE fresh on a brand-new snapshot taken at the current (post-typing-test) draft version.
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter');
        const freshCeSnapId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        await page.keyboard.press('Control+Home');
        await page.evaluate(({ snapId, col1 }) => {
            window.__harness.applyResult({
                snapshotId: snapId,
                verdict: 'CE',
                userIsTyping: false,
                diagnostics: [{ id: 'fresh-ce-line5', message: 'CE line 5 missingFn', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: col1 } }],
            });
        }, { snapId: freshCeSnapId, col1: suite.col1Utf16 });
        await page.evaluate((id) => window.__harness.selectSnapshotUi(id), freshCeSnapId);
        const currentTokenOffsetAfterLine1Edit = await page.evaluate(() => document.querySelector('#code-editor').value.indexOf('missingFn'));
        await page.locator('.diag-item[data-diag-id="fresh-ce-line5"]').click();
        const afterFreshCeJump = await page.evaluate(() => ({
            cursor: window.__harness.cursorInfo(),
            badge: document.querySelector('#verdict-badge').dataset,
            text: document.querySelector('#verdict-badge').textContent,
            slice: document.querySelector('#code-editor').value.slice(document.querySelector('#code-editor').selectionStart, document.querySelector('#code-editor').selectionStart + 9),
        }));

        // E2. PENDING run: press Control+Enter to create a pending snapshot, put caret somewhere, deliver pending status.
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter');
        const pendingSnapId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        await page.keyboard.press('Control+Home');
        const beforePendingSel = (await page.evaluate(() => window.__harness.cursorInfo())).selectionStart;
        await page.evaluate((id) => {
            window.__harness.applyResult({ snapshotId: id, status: 'pending', verdict: null, diagnostics: [] });
        }, pendingSnapId);
        const pendingDom = await page.evaluate(() => {
            const p = document.querySelector('#pending-indicator');
            const badge = document.querySelector('#verdict-badge');
            return {
                pendingVisible: !p.hidden && p.getBoundingClientRect().height > 0,
                badgeStatus: badge.dataset.status,
                badgeVerdict: badge.dataset.verdict,
                currentDraftHasVerdict: document.querySelector('#current-draft-verdict').dataset.hasVerdict,
            };
        });
        const afterPendingCursor = await page.evaluate(() => window.__harness.cursorInfo());
        report.pendingState = {
            pendingSnapId,
            beforePendingSelectionStart: beforePendingSel,
            afterPendingSelectionStart: afterPendingCursor.selectionStart,
            dom: pendingDom,
            pass:
                pendingDom.pendingVisible === true &&
                pendingDom.badgeStatus === 'pending' &&
                pendingDom.badgeVerdict === '' &&
                afterPendingCursor.selectionStart === beforePendingSel &&
                afterPendingCursor.highlightMarkerLine !== null,
        };

        // E3. Late result AFTER user edited: fresh base snapshot, user types 'XYZ' at caret on line 2,
        // then base snapshot's result arrives late via real timer while user types 'q'.
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter');
        const lateBaseSnapId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        const lateBaseMeta = await page.evaluate((id) => window.__harness.snapshotInfo(id), lateBaseSnapId);
        await page.evaluate(() => {
            const ta = document.querySelector('#code-editor');
            const line2Start = ta.value.indexOf('\n') + 1;
            ta.focus();
            ta.setSelectionRange(line2Start + 4, line2Start + 4);
        });
        await page.keyboard.type('XYZ');
        // Put caret at a known fixed offset after the edit (no typing during setSelectionRange).
        await page.evaluate(() => {
            const ta = document.querySelector('#code-editor');
            ta.setSelectionRange(42, 42);
        });
        await page.evaluate(({ snapId, col1 }) => {
            window.__harness.scheduleResult(
                {
                    snapshotId: snapId,
                    verdict: 'CE',
                    diagnostics: [{ id: 'late-after-edit-diag', message: 'late CE on old version', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: col1 } }],
                },
                50,
            );
        }, { snapId: lateBaseSnapId, col1: suite.col1Utf16 });
        await page.keyboard.insertText('q');
        await page.waitForFunction(() => window.__lastLateApplyDone === true, null, { timeout: 5000 });
        // Select the late result's own snapshot so badge shows its verdict/version/hash explicitly.
        await page.evaluate((id) => window.__harness.selectSnapshotUi(id), lateBaseSnapId);
        const staleDom = await page.evaluate(() => {
            const badge = document.querySelector('#verdict-badge');
            return {
                badgeVersion: badge.dataset.version,
                badgeSnapshotId: badge.dataset.snapshotId,
                badgeCodeSha256: badge.dataset.codeSha256,
                badgeVerdict: badge.dataset.verdict,
                badgeMatchesCurrent: badge.dataset.matchesCurrent,
                badgeStale: badge.dataset.stale,
                versionExplainText: document.querySelector('#version-explain').textContent,
                lateExplainText: document.querySelector('#last-late-explain').textContent,
                currentDraftVerdictText: document.querySelector('#current-draft-verdict').textContent,
                currentDraftHasVerdict: document.querySelector('#current-draft-verdict').dataset.hasVerdict,
                currentDraftRevision: window.__harness.getState().draftRevision,
                lateHandlerEffect: window.__lastLateHandlerEffect,
            };
        });
        const lateAfter = await page.evaluate(() => window.__harness.cursorInfo());

        // Stale return-to-error action after moving caret elsewhere (caret placed at offset 0 via Ctrl+Home):
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Home');
        const staleJumpBefore = (await page.evaluate(() => window.__harness.cursorInfo())).selectionStart;
        await page.evaluate((id) => window.__harness.selectSnapshotUi(id), lateBaseSnapId);
        await page.locator('#diag-list .diag-item[data-diag-id="late-after-edit-diag"]').click();
        const staleJumpAfterInfo = await page.evaluate(() => window.__harness.cursorInfo());
        const staleJumpExplain = await page.evaluate(() => ({
            moved: window.__lastJumpResult.moved,
            reason: window.__lastJumpResult.reason,
            text: document.querySelector('#jump-explain').textContent,
            dataMoved: document.querySelector('#jump-explain').dataset.moved,
        }));

        report.ceAndLateAfterEdit = {
            freshCe: {
                selectionStart: afterFreshCeJump.cursor.selectionStart,
                expectedSelectionStartInCurrentDraft: currentTokenOffsetAfterLine1Edit,
                originalPreTypingOffset: suite.targetEditorOffset,
                charSliceAtCursor: afterFreshCeJump.slice,
                line: afterFreshCeJump.cursor.line,
                columnUtf16: afterFreshCeJump.cursor.column,
                expectedColumnUtf16: suite.col1Utf16,
                highlightMarkerLine: afterFreshCeJump.cursor.highlightMarkerLine,
                badgeMatchesCurrent: afterFreshCeJump.badge.matchesCurrent,
                badgeVersion: afterFreshCeJump.badge.version,
                pass:
                    afterFreshCeJump.cursor.selectionStart === currentTokenOffsetAfterLine1Edit &&
                    afterFreshCeJump.slice === suite.token &&
                    afterFreshCeJump.cursor.line === 5 &&
                    afterFreshCeJump.cursor.column === suite.col1Utf16 &&
                    afterFreshCeJump.cursor.highlightMarkerLine === '5' &&
                    afterFreshCeJump.badge.matchesCurrent === 'true',
            },
            lateAfterEdit: {
                baseSnapshotId: lateBaseSnapId,
                revisionOfLateSnapshot: lateBaseMeta.draftRevision,
                currentDraftRevisionAfterAllTyping: staleDom.currentDraftRevision,
                lateSnapshotCodeSha256: lateBaseMeta.codeSha256,
                caretAfterLateDelivery: lateAfter.selectionStart,
                lateHandlerEffectMeasuredInsideApply: staleDom.lateHandlerEffect,
                activeElementAfter: lateAfter.activeElementId,
                dom: staleDom,
                pass:
                    staleDom.currentDraftRevision > lateBaseMeta.draftRevision &&
                    staleDom.lateHandlerEffect.selectionDelta === 0 &&
                    staleDom.lateHandlerEffect.focusDelta === 0 &&
                    staleDom.lateHandlerEffect.blurDelta === 0 &&
                    lateAfter.activeElementId === 'code-editor' &&
                    staleDom.badgeSnapshotId === lateBaseSnapId &&
                    staleDom.badgeMatchesCurrent === 'false' &&
                    staleDom.badgeStale === 'true' &&
                    staleDom.badgeVersion === String(lateBaseMeta.draftRevision) &&
                    staleDom.badgeVersion !== String(staleDom.currentDraftRevision) &&
                    staleDom.badgeCodeSha256 === lateBaseMeta.codeSha256 &&
                    staleDom.lateExplainText.includes('đã sửa') &&
                    staleDom.versionExplainText.includes('KHÔNG phải mã hiện tại') &&
                    staleDom.currentDraftHasVerdict === 'false',
            },
            staleReturnToError: {
                diagnosticId: 'late-after-edit-diag',
                selectionStartBeforeTrigger: staleJumpBefore,
                selectionStartAfterTrigger: staleJumpAfterInfo.selectionStart,
                highlightMarkerLineAfter: staleJumpAfterInfo.highlightMarkerLine,
                jumpResult: staleJumpExplain,
                pass:
                    staleJumpExplain.moved === false &&
                    staleJumpExplain.reason === 'STALE_VERSION' &&
                    staleJumpAfterInfo.selectionStart === staleJumpBefore &&
                    staleJumpAfterInfo.selectionStart !== suite.targetEditorOffset &&
                    staleJumpExplain.text.includes('đã sửa') &&
                    staleJumpExplain.dataMoved === 'false',
            },
        };

        // --- F. Fix error -> run2 -> select run1 vs run2 by mouse and keyboard -> edit again banner ---
        await page.evaluate(() => window.__harness.resetSession());
        await page.locator('#code-editor').focus();
        await page.keyboard.press('Control+Enter'); // run1 at rev 1
        const run1SelId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        await page.evaluate(({ id, col1 }) => {
            window.__harness.applyResult({
                snapshotId: id,
                verdict: 'CE',
                userIsTyping: false,
                diagnostics: [{ id: 'run1-err', message: 'missingFn undeclared', provenance: 'user', coordinate: { kind: 'line-col-1', line: 5, column: col1 } }],
            });
        }, { id: run1SelId, col1: suite.col1Utf16 });
        const run1Meta = await page.evaluate((id) => window.__harness.snapshotInfo(id), run1SelId);

        // User fixes error on line 5 via real keyboard: select token range then type replacement.
        await page.evaluate(() => {
            const ta = document.querySelector('#code-editor');
            const idx = ta.value.indexOf('missingFn');
            ta.focus();
            ta.setSelectionRange(idx, idx + 'missingFn'.length);
        });
        await page.keyboard.type('printf');
        const afterFixEditState = await page.evaluate(() => {
            const s = window.__harness.getState();
            return { draftRevision: s.draftRevision, hasMissingFn: document.querySelector('#code-editor').value.includes('missingFn') };
        });

        // Run again via real shortcut -> run2, result AC arrives.
        await page.keyboard.press('Control+Enter');
        const run2SelId = await page.evaluate(() => window.__harness.getState().selectedSnapshotId);
        await page.evaluate((id) => {
            window.__harness.applyResult({ snapshotId: id, verdict: 'AC', userIsTyping: false, diagnostics: [] });
        }, run2SelId);
        const run2Meta = await page.evaluate((id) => window.__harness.snapshotInfo(id), run2SelId);

        // Select run1 via mouse-style selectOption, then run2 via real keyboard ArrowDown on focused select.
        await page.selectOption('#snapshot-select', run1SelId);
        const selectedRun1Dom = await page.evaluate(() => {
            const b = document.querySelector('#verdict-badge');
            return {
                snapshotId: b.dataset.snapshotId,
                version: b.dataset.version,
                codeSha256: b.dataset.codeSha256,
                verdict: b.dataset.verdict,
                matchesCurrent: b.dataset.matchesCurrent,
                stale: b.dataset.stale,
                text: b.textContent,
            };
        });
        await page.locator('#snapshot-select').focus();
        await page.keyboard.press('Home'); // placeholder option (value '')
        await page.keyboard.press('ArrowDown'); // run1 option
        await page.keyboard.press('ArrowDown'); // run2 option
        await page.keyboard.press('Enter');
        const selectedRun2Dom = await page.evaluate(() => ({
            selectValue: document.querySelector('#snapshot-select').value,
            snapshotId: document.querySelector('#verdict-badge').dataset.snapshotId,
            version: document.querySelector('#verdict-badge').dataset.version,
            codeSha256: document.querySelector('#verdict-badge').dataset.codeSha256,
            verdict: document.querySelector('#verdict-badge').dataset.verdict,
            matchesCurrent: document.querySelector('#verdict-badge').dataset.matchesCurrent,
        }));

        // User edits again after run2 -> explanation banner appears, run2 verdict no longer marked current.
        await page.locator('#code-editor').focus();
        await page.keyboard.press('End');
        await page.keyboard.type(' // chỉnh sửa thêm');
        const afterSecondEditDom = await page.evaluate(() => {
            const banner = document.querySelector('#unrun-edits-banner');
            const b = document.querySelector('#verdict-badge');
            return {
                bannerVisible: !banner.hidden && banner.textContent.length > 0,
                bannerText: banner.textContent,
                badgeMatchesCurrent: b.dataset.matchesCurrent,
                badgeStale: b.dataset.stale,
                currentDraftHasVerdict: document.querySelector('#current-draft-verdict').dataset.hasVerdict,
            };
        });

        report.fixRerunHistory = {
            run1Id: run1SelId,
            run2Id: run2SelId,
            run1Meta,
            run2Meta,
            afterFixEditState,
            revisionDeltaFromTypingPrintf: afterFixEditState.draftRevision - run1Meta.draftRevision,
            selectedRun1Dom,
            selectedRun2Dom,
            afterSecondEditDom,
            pass:
                run1SelId !== run2SelId &&
                afterFixEditState.hasMissingFn === false &&
                afterFixEditState.draftRevision > run1Meta.draftRevision &&
                run2Meta.draftRevision === afterFixEditState.draftRevision &&
                selectedRun1Dom.snapshotId === run1SelId &&
                selectedRun1Dom.verdict === 'CE' &&
                selectedRun1Dom.codeSha256 === run1Meta.codeSha256 &&
                selectedRun1Dom.version === String(run1Meta.draftRevision) &&
                selectedRun1Dom.matchesCurrent === 'false' &&
                selectedRun2Dom.selectValue === run2SelId &&
                selectedRun2Dom.verdict === 'AC' &&
                selectedRun2Dom.codeSha256 === run2Meta.codeSha256 &&
                selectedRun2Dom.matchesCurrent === 'true' &&
                afterSecondEditDom.bannerVisible === true &&
                afterSecondEditDom.bannerText.includes('đã sửa tiếp') &&
                afterSecondEditDom.badgeMatchesCurrent === 'false' &&
                afterSecondEditDom.currentDraftHasVerdict === 'false',
        };

        report.domCoordinateRegression = {
            cases: domCoordinateResults,
            returnButtonCase,
            coveredCoordinateKinds: [...new Set(domCoordinateResults.map((c) => c.coordinateKind))].sort(),
            allCanonicalKindsCoveredInDom: COORDINATE_KINDS.every((k) => domCoordinateResults.some((c) => c.coordinateKind === k)),
            allPassed: domCoordinateResults.every((c) => c.pass) && returnButtonCase.pass,
        };
        report.result =
            report.pageErrors.length === 0 &&
            report.shortcutKeys.pass &&
            report.domCoordinateRegression.allPassed &&
            report.typingFocusRetention.pass &&
            report.pendingState.pass &&
            report.ceAndLateAfterEdit.freshCe.pass &&
            report.ceAndLateAfterEdit.lateAfterEdit.pass &&
            report.ceAndLateAfterEdit.staleReturnToError.pass &&
            report.fixRerunHistory.pass
                ? 'PASS'
                : 'FAIL';
    } finally {
        await browser.close();
    }
    return report;
}

export async function runAudit() {
    const pure = runPureChecks();
    const browser = await runBrowserChecks();

    const purePass =
        pure.sha256AllMatchNode &&
        pure.crlfOnlyOnLineEnds &&
        pure.offsetsNeverLandOnCr &&
        pure.runSubmitModel.distinctAndNonContradictory &&
        pure.coordinateConversions.every((c) => c.pass) &&
        pure.negativeControls.every((n) => n.pass) &&
        pure.sessionMachine.pass &&
        pure.headDiagnosticsIntegration.userProvenanceJumpable === true &&
        pure.headDiagnosticsIntegration.wrapperJumpable === false &&
        pure.headDiagnosticsIntegration.isStaleAfterEdit === true;

    const allCanonicalKinds = COORDINATE_KINDS.slice().sort();
    const widthDomExpected = {
        640: ['code'],
        768: ['code', 'statement'],
        900: ['code', 'statement'],
        1024: ['code', 'diagnostics', 'history', 'statement', 'stdin'],
        1200: ['code', 'diagnostics', 'history', 'statement', 'stdin'],
        1440: ['code', 'diagnostics', 'history', 'statement', 'stdin'],
    };
    const widthDomPass = browser.widthLayoutsInDom.containerWidths.every((r) => {
        const expected = widthDomExpected[r.widthPx].slice().sort();
        return JSON.stringify(r.measuredVisible.slice().sort()) === JSON.stringify(expected) && r.measuredContainerWidth === r.widthPx;
    });

    return sortKeysDeep({
        v: 1,
        phase: 32,
        tc: 'TC-32-editor-usability-versioned-diagnostics',
        scope: {
            domainModule: 'tests/spec-models/domain/editor-versioned-diagnostics.mjs',
            harness: 'focused DOM harness with real textarea, real attachCodeEditorGutter and real DOM buttons in headless Chromium',
            productionWorkspaceViewWired: false,
            productionWorkspaceViewScope: 'NOT_RUN_PRODUCTION_SCREEN_INTEGRATION (workspace-view.mjs unchanged at HEAD)',
            screenReader: 'NOT_RUN_SCREEN_READER',
            physicalKeyboardHardware: 'NOT_RUN_PHYSICAL_KEYBOARD_HARDWARE',
            ciRun: 'NOT_RUN_CI',
        },
        coordinateKindsCanonical: allCanonicalKinds,
        pure,
        browser: {
            ...browser,
            widthLayoutDomPass: widthDomPass,
        },
        summary: {
            coordinateKindCountCanonical: COORDINATE_KINDS.length,
            pureCoordinateCaseCount: pure.coordinateConversions.length,
            pureCoordinatePassCount: pure.coordinateConversions.filter((c) => c.pass).length,
            negativeControlCount: pure.negativeControls.length,
            negativeControlPassCount: pure.negativeControls.filter((n) => n.pass).length,
            domCoordinateCaseCount: browser.domCoordinateRegression.cases.length,
            domCoordinatePassCount: browser.domCoordinateRegression.cases.filter((c) => c.pass).length,
            allCanonicalCoordinateKindsCoveredInDom: browser.domCoordinateRegression.allCanonicalKindsCoveredInDom,
            returnToErrorButtonPassed: browser.domCoordinateRegression.returnButtonCase.pass,
            widthDomPass,
            purePass,
            browserPass: browser.result === 'PASS',
            allPassed: purePass && browser.result === 'PASS' && widthDomPass,
        },
        result: purePass && browser.result === 'PASS' && widthDomPass ? 'PASS' : 'FAIL',
    });
}

const isCli = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isCli) {
    const evidence = await runAudit();
    const outPath = join(ROOT, EVIDENCE_REL);
    const text = canonicalJson(evidence);
    if (process.argv.includes('--check')) {
        const existing = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
        if (existing !== text || evidence.result !== 'PASS') {
            console.error('editor-phase32 evidence mismatch or FAIL');
            process.exit(1);
        }
        console.log('editor-phase32 evidence --check PASS');
    } else {
        writeFileSync(outPath, text, { encoding: 'utf8' });
        console.log(`Wrote ${EVIDENCE_REL}: result=${evidence.result} allPassed=${evidence.summary.allPassed}`);
        if (evidence.result !== 'PASS') process.exit(1);
    }
}

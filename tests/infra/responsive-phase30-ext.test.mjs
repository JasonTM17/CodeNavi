/**
 * Phase 30 extended responsive layout suite — pure model unit contracts plus a
 * full real-Chromium re-run asserted deepStrictEqual against committed canonical
 * evidence and deterministic DOM-geometry SVG renders.
 *
 * Never reads plans/ or .git; never touches TCP listening ports (virtual origin
 * via Playwright context.route inside runAudit).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    CANONICAL_WIDTHS,
    EVIDENCE_REL,
    SVG_AFTER_REL,
    SVG_BEFORE_REL,
    SWEEP_WIDTHS,
    buildGeometrySvg,
    computePayloadSha256,
    runAudit,
    serializeCanonical,
} from '../../infra/release/responsive-phase30-audit.mjs';
import {
    createPaneSession,
    decidePaneLayout,
    evaluateSoftWrap,
    findClippedElements,
    reducePaneSession,
    resolveWrapPolicy,
    textDisplayUnits,
} from '../spec-models/domain/ui-layout/responsive-pane-model.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const norm = (s) => String(s).replace(/\r\n/g, '\n');

test('pure domain model source stays free of DOM globals, node imports and forbidden sequences', () => {
    const src = norm(readFileSync(join(ROOT, 'tests/spec-models/domain/ui-layout/responsive-pane-model.mjs'), 'utf8'));
    assert.doesNotMatch(src, /from\s+['"]node:/, 'domain module must not import node: builtins');
    assert.doesNotMatch(src, /\b(window|document|localStorage|sessionStorage|fetch)\b/, 'domain module must not reference DOM/browser globals');
    assert.doesNotMatch(src, /\u1eddI|\u1edfI/, 'no forbidden Vietnamese-diacritic + I sequence');
});

test('pure model: content-driven breakpoints decide 3 columns, 2 columns or 3 tabs from min-content widths', () => {
    const base = { paneMinWidths: { statement: 200, editor: 220, results: 160 }, actionBarMinWidth: 210, gapPx: 8 };
    // threeMin = 200 + max(220,210) + 160 + 16 = 596; twoMin = 200 + 220 + 8 = 428.
    const atThree = decidePaneLayout({ ...base, availableWidth: 596 });
    assert.equal(atThree.mode, 'three-columns');
    assert.equal(atThree.columnCount, 3);
    assert.equal(atThree.tabCount, 0);
    assert.equal(atThree.sharedDraftModel, true);
    assert.equal(atThree.threeColumnMinWidth, 596);

    const justBelowThree = decidePaneLayout({ ...base, availableWidth: 595.99 });
    assert.equal(justBelowThree.mode, 'two-columns');
    assert.equal(justBelowThree.columnCount, 2);
    assert.equal(justBelowThree.threeColumnMinWidth, 596);

    const atTwo = decidePaneLayout({ ...base, availableWidth: 428 });
    assert.equal(atTwo.mode, 'two-columns');
    assert.equal(atTwo.threeColumnMinWidth, 596);
    assert.equal(atTwo.twoColumnMinWidth, 428);

    const justBelowTwo = decidePaneLayout({ ...base, availableWidth: 427.99 });
    assert.equal(justBelowTwo.mode, 'tabs');
    assert.equal(justBelowTwo.columnCount, 1);
    assert.equal(justBelowTwo.tabCount, 3);
    assert.equal(justBelowTwo.sharedDraftModel, true);

    // Action bar wider than editor min-content dominates effective editor minimum width.
    const wideBar = decidePaneLayout({ ...base, actionBarMinWidth: 300, availableWidth: 250 });
    assert.equal(wideBar.effectiveEditorMinWidth, 300);
    assert.equal(wideBar.twoColumnMinWidth, 508);
    assert.equal(wideBar.mode, 'tabs');

    assert.throws(() => decidePaneLayout({ ...base, availableWidth: -1 }), /non-negative/);
});

test('pure model: soft-wrap / line-break evaluator splits by code point, budget and CRLF hard breaks', () => {
    assert.equal(textDisplayUnits('abc'), 3);
    assert.equal(textDisplayUnits('🚀'), 2);
    const text = 'Cho n số nguyên mô tả chênh lệch kiện hàng.\r\n' + 'token_' + 'x'.repeat(60) + ' kết thúc 🚀🧪';
    const wrap = evaluateSoftWrap({ text, maxWidthPx: 180, unitWidthPx: 7.5, breakLongTokens: true });
    assert.equal(wrap.unitBudgetPerLine, 24);
    assert.equal(wrap.hardBreakCount, 1);
    assert.equal(wrap.crlfCount, 1);
    assert.equal(wrap.allLinesWithinBudget, true);
    assert.equal(wrap.overflowLineCount, 0);
    assert.ok(wrap.softWrapBreakCount > 2, 'narrow width produces multiple soft-wrap breaks');
    // Surrogate pairs are never torn apart by an anywhere break.
    for (const line of wrap.lines) {
        assert.doesNotMatch(line.text, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
    }

    const unbroken = 'x'.repeat(80);
    const noBreak = evaluateSoftWrap({ text: unbroken, maxWidthPx: 200, unitWidthPx: 10, breakLongTokens: false });
    assert.equal(noBreak.overflowLineCount, 1);
    assert.equal(noBreak.allLinesWithinBudget, false);
    assert.equal(noBreak.lines[0].text, unbroken);
    const yesBreak = evaluateSoftWrap({ text: unbroken, maxWidthPx: 200, unitWidthPx: 10, breakLongTokens: true });
    assert.equal(yesBreak.overflowLineCount, 0);
    assert.equal(yesBreak.lines.map((l) => l.text).join(''), unbroken);

    assert.throws(() => evaluateSoftWrap({ text: 'abc', maxWidthPx: 5, unitWidthPx: 10 }), /narrower than one/);
});

test('pure model: wrap policy by role and clipped-element detector with internal scroll exclusion', () => {
    const prose = resolveWrapPolicy({ role: 'prose', availableWidth: 260 });
    assert.equal(prose.overflowWrap, 'anywhere');
    assert.equal(prose.horizontalScroll, false);
    const code = resolveWrapPolicy({ role: 'code', availableWidth: 260 });
    assert.equal(code.whiteSpace, 'pre');
    assert.equal(code.horizontalScroll, true);

    const r = findClippedElements({
        viewportWidth: 320,
        elements: [
            { selector: '#ok', tag: 'div', left: 0, right: 300, top: 0, bottom: 40, width: 300, height: 40, visible: true },
            { selector: '#wide-cell-inside-scroller', tag: 'td', left: 200, right: 900, top: 60, bottom: 90, width: 700, height: 30, visible: true, insideScrollableX: true },
            { selector: '#clipped-action', tag: 'button', left: 260, right: 370, top: 100, bottom: 136, width: 110, height: 36, visible: true, isAction: true, isPrimaryAction: true, insideScrollableX: false },
            { selector: '#hidden-offscreen', tag: 'div', left: 500, right: 900, top: 0, bottom: 10, width: 400, height: 10, visible: false },
        ],
        keyboardTopPx: 320,
    });
    assert.equal(r.clippedCount, 1);
    assert.equal(r.clipped[0].selector, '#clipped-action');
    assert.equal(r.clipped[0].reason, 'right-outside-viewport');
    assert.equal(r.primaryActionClipped, true);
    assert.equal(r.excludedInsideInternalScrollCount, 1, 'scrollable table cell excluded from clipped list');
    assert.equal(r.keyboardCoveredActions.length, 0, 'clipped button bottom 136 is above keyboard top 320');

    const kb = findClippedElements({
        viewportWidth: 390,
        keyboardTopPx: 440,
        elements: [
            { selector: '#sub', tag: 'button', left: 10, right: 100, top: 425, bottom: 461, width: 90, height: 36, visible: true, isAction: true, isPrimaryAction: true },
            { selector: '#prose-below', tag: 'p', left: 10, right: 300, top: 600, bottom: 700, width: 290, height: 100, visible: true },
        ],
    });
    assert.equal(kb.clippedCount, 0, 'vertically below-fold non-action content is not horizontally clipped');
    assert.equal(kb.keyboardCoveredActions.length, 1);
    assert.equal(kb.keyboardCoveredActions[0].selector, '#sub');
});

test('pure model: pane session reducer keeps one logical draft (incl. CRLF) across layout modes and tabs', () => {
    const s0 = createPaneSession({ draftText: 'a\r\nb 🚀', activePane: 'statement' });
    const s1 = reducePaneSession(s0, { type: 'set-layout', mode: 'tabs' });
    const s2 = reducePaneSession(s1, { type: 'select-pane', pane: 'statement' });
    const s3 = reducePaneSession(s2, { type: 'set-layout', mode: 'three-columns' });
    assert.equal(s3.draftText, 'a\r\nb 🚀', 'CRLF preserved byte-identical in logical model');
    assert.equal(s3.lastRenderedEditorText, 'a\nb 🚀', 'textarea binding uses HTML LF-normalized value');
    assert.equal(s3.activePane, 'statement');
    assert.equal(s3.layoutMode, 'three-columns');
    const withScroll = reducePaneSession(s3, { type: 'set-scroll', pane: 'editor', scrollTop: 123 });
    assert.equal(withScroll.scroll.editor, 123);
    assert.equal(s3.scroll.editor, 0, 'reducer is immutable');
});

let livePromise = null;
function getLive() {
    if (!livePromise) livePromise = runAudit({ rootDir: ROOT, screenshotDir: null });
    return livePromise;
}

test('committed canonical evidence JSON and geometry SVG renders are canonical, clean and reproducible from live Chromium', { timeout: 90000 }, async () => {
    const rawJson = norm(readFileSync(join(ROOT, EVIDENCE_REL), 'utf8'));
    const committed = JSON.parse(rawJson);
    assert.equal(rawJson, serializeCanonical(committed), 'committed JSON is canonical sorted-key LF JSON with trailing newline');
    assert.equal(computePayloadSha256(committed), committed.payloadSha256, 'payloadSha256 recomputes');
    assert.doesNotMatch(rawJson, /[A-Za-z]:\\/, 'no absolute Windows host paths in evidence JSON');
    assert.doesNotMatch(rawJson, /"\d{4}-\d{2}-\d{2}T\d{2}:/, 'no wall ISO timestamps in deterministic evidence');
    assert.ok(!rawJson.includes('8888'), 'no forbidden port substring in evidence JSON');
    assert.doesNotMatch(rawJson, /\u1eddI|\u1edfI/, 'no forbidden sequence in evidence JSON');

    const committedBeforeSvg = norm(readFileSync(join(ROOT, SVG_BEFORE_REL), 'utf8'));
    const committedAfterSvg = norm(readFileSync(join(ROOT, SVG_AFTER_REL), 'utf8'));
    for (const svg of [committedBeforeSvg, committedAfterSvg]) {
        assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'SVG root element');
        assert.ok(svg.endsWith('</svg>\n'), 'SVG ends with newline');
        assert.ok(svg.includes('DOM-geometry SVG render (không phải raster screenshot)'), 'SVG explicitly labelled as DOM-geometry render, not raster screenshot');
        assert.doesNotMatch(svg, /\u1eddI|\u1edfI/);
    }

    // Pure generator determinism smoke check.
    const sampleSvgInput = {
        variant: 'probe',
        title: 'T',
        subtitle: 'S',
        panels: [{
            label: 'P', problemLabel: 'Bài 1', viewportWidth: 320, viewportHeight: 640,
            keyboardZoneTop: null, keyboardZoneBottom: null,
            metrics: { overflowPx: 0, clippedCount: 0, clippedActionCount: 0, visiblePaneCount: 1, topRowColumnCount: 1, tableLocalScroll: true, submitOk: true, submitLabel: 'OK' },
            boxes: [{ shortLabel: 'A', x: 0, y: 0, width: 100, height: 50, bg: '#ffffff', stroke: '#000000', textColor: '#111111', highlight: true }],
        }],
    };
    assert.equal(buildGeometrySvg(sampleSvgInput), buildGeometrySvg(sampleSvgInput));

    const live = await getLive();
    assert.equal(live.screenshots.length, 0, 'test run never writes raster screenshots');
    assert.equal(live.evidence.summary.allPass, true, 'live Chromium audit passes all summary gates');
    if (process.platform === 'win32') {
        assert.deepEqual(live.evidence, committed, 'live Chromium re-run matches committed canonical evidence byte-for-byte semantically');
        assert.equal(live.evidenceText, rawJson, 'live canonical JSON string byte-identical after LF normalization');
        assert.equal(live.svgBefore, committedBeforeSvg, 'live before SVG matches committed before SVG');
        assert.equal(live.svgAfter, committedAfterSvg, 'live after SVG matches committed after SVG');
    } else {
        // Cross-OS font rasterization (DirectWrite on Windows vs FreeType on Ubuntu CI)
        // shifts subpixel rect/scrollWidth/line-break counts by ~1-2%, while every
        // structural, provenance, CSS, and behavioral invariant must still match strictly.
        for (const key of [
            'phase', 'schemaVersion', 'title', 'visualEvidenceLabel', 'visualEvidenceNote',
            'problems', 'runtimeHealth', 'shippedCleanCss', 'summary', 'transport', 'orientation',
        ]) {
            assert.deepEqual(live.evidence[key], committed[key], `cross-OS invariant mismatch on ${key}`);
        }
        assert.deepEqual(live.evidence.beforeAfter.canonicalWidths, committed.beforeAfter.canonicalWidths);
        assert.deepEqual(live.evidence.beforeAfter.summary, committed.beforeAfter.summary);
        assert.deepEqual(live.evidence.viewportSweep.widths, committed.viewportSweep.widths);
        assert.equal(live.evidence.viewportSweep.allNoPageOverflow, true);
        assert.equal(live.evidence.viewportSweep.allTableLocalScroll, true);
        assert.equal(live.evidence.viewportSweep.allCodeLocalScroll, true);
        assert.equal(live.evidence.viewportSweep.allSubmitHorizontallyInViewport, true);
        assert.equal(live.evidence.viewportSweep.allZeroClippedElements, true);
        assert.equal(live.evidence.containerSpace.allModesCovered, true);
        assert.equal(live.evidence.containerSpace.allMatchModel, true);
        assert.equal(live.evidence.virtualKeyboard.allAfterPass, true);
        assert.equal(live.evidence.zoom200.reflowAllPass, true);
        assert.equal(live.evidence.zoom200.cdpPageScaleAllPass, true);
        assert.equal(live.evidence.statePreservation.pass, true);
        for (const [label, liveSvg, refSvg] of [
            ['before', live.svgBefore, committedBeforeSvg],
            ['after', live.svgAfter, committedAfterSvg],
        ]) {
            assert.ok(liveSvg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), `${label} SVG root`);
            assert.ok(liveSvg.endsWith('</svg>\n'), `${label} SVG trailing newline`);
            assert.ok(liveSvg.includes('DOM-geometry SVG render (không phải raster screenshot)'), `${label} SVG label`);
            assert.doesNotMatch(liveSvg, /\u1eddI|\u1edfI/);
            assert.equal((liveSvg.match(/<rect\b/g) || []).length, (refSvg.match(/<rect\b/g) || []).length, `${label} SVG rect count matches baseline`);
        }
    }
});

test('live audit scope: problem provenance, clean CSS via virtual origin, 0 page errors and all summary gates true', async () => {
    const { evidence } = await getLive();
    assert.equal(evidence.summary.allPass, true);
    for (const [key, value] of Object.entries(evidence.summary)) {
        assert.equal(value, true, `summary.${key} must be true`);
    }
    assert.deepEqual(evidence.problems.map((p) => p.problemNumber), [1, 21]);
    for (const p of evidence.problems) {
        const raw = JSON.parse(readFileSync(join(ROOT, p.sourceRel), 'utf8'));
        assert.equal(raw.title, p.title);
        assert.equal(sha256HexLocal(raw.statement.vi), p.statementViSha256, `statement hash matches real problem #${p.problemNumber} file`);
    }
    assert.equal(evidence.transport.externalRequestCount, 0);
    assert.equal(evidence.runtimeHealth.pageErrorCount, 0);
    assert.ok(evidence.transport.servedFiles.includes('apps/web/src/styles/design-system/tokens/primitives.css'));
    assert.ok(evidence.transport.servedFiles.includes('apps/web/src/styles/layout.css'));
    assert.ok(evidence.transport.servedFiles.includes('apps/web/src/styles/design-system/components/catalog-workspace.css'));
    assert.ok(evidence.transport.servedFiles.includes('tests/spec-models/domain/ui-layout/responsive-pane-model.mjs'));
    assert.equal(evidence.shippedCleanCss.tableWrapOverflowXFromShippedCatalogCss, 'auto');
    assert.equal(evidence.shippedCleanCss.editorWhiteSpaceFromShippedWorkspaceCss, 'pre');
});

function sha256HexLocal(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

test('live audit scope: container-space breakpoints, 1920→320 sweep, orientation, zoom 200% and keyboard cases', async () => {
    const { evidence: e } = await getLive();
    assert.equal(e.containerSpace.windowViewportHeldAt.width, 1440);
    assert.ok(e.containerSpace.allModesCovered && e.containerSpace.allMatchModel);
    assert.deepEqual(e.containerSpace.observedModes, ['tabs', 'three-columns', 'two-columns']);
    assert.ok(e.containerSpace.rows.every((r) => r.windowInnerWidthPx === 1440), 'window width stays wide during container-space proof');

    assert.deepEqual(e.viewportSweep.widths, SWEEP_WIDTHS);
    assert.deepEqual(e.viewportSweep.widths, [...e.viewportSweep.widths].sort((a, b) => b - a), 'sweep runs 1920 down to 320');
    assert.ok(e.viewportSweep.allNoPageOverflow);
    assert.ok(e.viewportSweep.allTableLocalScroll);
    assert.ok(e.viewportSweep.allCodeLocalScroll);
    assert.ok(e.viewportSweep.allSubmitHorizontallyInViewport);
    assert.ok(e.viewportSweep.allZeroClippedElements);
    assert.ok(e.viewportSweep.minExcludedInsideInternalScrollCount > 0, 'wide table cells outside viewport are excluded because they scroll internally');
    assert.ok(e.viewportSweep.lineBreakReflow.monotonicNonDecreasingAsWidthShrinks);

    assert.ok(e.orientation.allPass);
    assert.deepEqual(e.orientation.rows.map((r) => r.orientation).slice(0, 5), ['portrait', 'landscape', 'portrait', 'portrait', 'landscape']);
    assert.ok(e.zoom200.reflowAllPass && e.zoom200.cdpPageScaleAllPass && e.zoom200.deviceScaleFactor2Context.pass);
    assert.equal(e.zoom200.cdpPageScaleRows.length, 3);
    assert.ok(e.zoom200.cdpPageScaleRows.every((r) => r.visualScale === 2 && r.noPageHorizontalOverflow));
    assert.equal(e.zoom200.deviceScaleFactor2Context.devicePixelRatio, 2);

    assert.ok(e.virtualKeyboard.allAfterPass);
    assert.equal(e.virtualKeyboard.cases.length, 3);
    for (const c of e.virtualKeyboard.cases) {
        assert.ok(c.after.submitRect.bottom <= c.keyboardTopPx, `${c.id}: submit bottom ${c.after.submitRect.bottom} <= keyboard top ${c.keyboardTopPx}`);
        assert.equal(c.after.editorStillFocused, true, `${c.id}: editor stays focused`);
        assert.ok(c.after.visualViewport, `${c.id}: visualViewport measured`);
        assert.equal(c.baselineWithoutResponsiveController.submitAboveKeyboard, false, `${c.id}: unadapted baseline covered by keyboard`);
    }
});

test('live audit scope: state preservation, table/code local scroll, before/after same problem and clipped-element lists', async () => {
    const { evidence: e } = await getLive();
    const sp = e.statePreservation;
    assert.ok(sp.pass);
    assert.ok(sp.draftByteIdenticalAfterTransitions && sp.scrollTopAndLeftExactRestored);
    assert.ok(sp.initialScroll.statementScrollTop > 0);
    assert.equal(sp.finalScroll.statementScrollTop, sp.initialScroll.statementScrollTop);
    assert.equal(sp.initialScroll.editorScrollLeft, 36);
    assert.equal(sp.finalScroll.editorScrollLeft, 36);
    assert.ok(sp.crlfModelByteIdentical && sp.singleSharedDraftModel && sp.tabClickSelectionPersisted);
    assert.ok(sp.steps.every((s) => s.editorDomCount === 1 && s.storeSameReference));

    assert.deepEqual(e.beforeAfter.canonicalWidths, CANONICAL_WIDTHS);
    assert.ok(e.beforeAfter.summary.pass);
    assert.equal(e.beforeAfter.summary.beforeOverflowWidthCountProblem1, 5);
    assert.equal(e.beforeAfter.summary.afterOverflowWidthCountProblem1, 0);
    assert.equal(e.beforeAfter.summary.afterTotalClippedElementsAcross5Widths, 0);
    assert.equal(e.beforeAfter.summary.beforeSubmitClippedWidthCount, 2);
    assert.equal(e.beforeAfter.summary.afterSubmitClippedWidthCount, 0);
    assert.equal(e.beforeAfter.summary.afterTableLocalScrollAll5, true);

    for (const w of CANONICAL_WIDTHS) {
        assert.deepEqual(e.clippedElementReport.afterByCanonicalWidth[String(w)], [], `after clipped list at ${w}px is empty`);
        assert.ok(e.clippedElementReport.beforeByCanonicalWidth[String(w)].length > 0, `baseline clipped list at ${w}px non-empty (detector positive control)`);
    }
    assert.equal(e.clippedElementReport.afterSubmitInClippedListCount, 0);
    assert.equal(e.clippedElementReport.beforeSubmitInClippedListCount, 2);
    assert.ok(e.visualEvidenceLabel.includes('không phải raster screenshot'));
});


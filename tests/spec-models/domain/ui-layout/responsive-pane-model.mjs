/**
 * Phase 30 — pure responsive pane, line-break and clipping model.
 *
 * Pure ES module: no imports, no DOM globals, no timers, no randomness.
 * All geometry is passed in as plain numbers/objects measured by the caller.
 * Coordinate outputs are rounded to 2 decimal places to stay canonical.
 */

export const PANE_LAYOUT_MODES = Object.freeze(['three-columns', 'two-columns', 'tabs']);
export const PANE_IDS = Object.freeze(['statement', 'editor', 'results']);

const DEFAULT_TOLERANCE_PX = 0.5;

function round2(n) {
    if (!Number.isFinite(n)) return 0;
    const v = Math.round((n + Number.EPSILON) * 100) / 100;
    return Object.is(v, -0) ? 0 : v;
}

function assertNonNegativeFinite(value, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new TypeError(`${label} must be a non-negative finite number`);
    }
}

/**
 * Content-space breakpoint decision.
 *
 * Given the width available to the workspace container (which may be smaller
 * than the viewport when the host panel is narrow), the min-content widths of
 * the 3 panes and the single-row min-content width of the action bar, decide:
 *   - 'three-columns': all 3 panes fit side by side at or above their min-content;
 *   - 'two-columns':   statement + editor (with action bar) fit side by side;
 *   - 'tabs':          collapse to 3 tabs while keeping one shared draft model.
 */
export function decidePaneLayout({
    availableWidth,
    paneMinWidths,
    actionBarMinWidth,
    gapPx = 8,
} = {}) {
    assertNonNegativeFinite(availableWidth, 'availableWidth');
    assertNonNegativeFinite(gapPx, 'gapPx');
    assertNonNegativeFinite(actionBarMinWidth, 'actionBarMinWidth');
    if (!paneMinWidths || typeof paneMinWidths !== 'object') {
        throw new TypeError('paneMinWidths is required');
    }
    for (const id of PANE_IDS) {
        assertNonNegativeFinite(paneMinWidths[id], `paneMinWidths.${id}`);
    }

    const effectiveEditorMinWidth = Math.max(paneMinWidths.editor, actionBarMinWidth);
    const threeColumnMinWidth = round2(
        paneMinWidths.statement + effectiveEditorMinWidth + paneMinWidths.results + 2 * gapPx,
    );
    const twoColumnMinWidth = round2(
        paneMinWidths.statement + effectiveEditorMinWidth + gapPx,
    );
    const width = round2(availableWidth);

    let mode = 'tabs';
    let reason = 'below-two-column-min-content';
    if (width >= threeColumnMinWidth) {
        mode = 'three-columns';
        reason = 'fits-three-pane-min-content-and-action-bar';
    } else if (width >= twoColumnMinWidth) {
        mode = 'two-columns';
        reason = 'fits-statement-and-editor-with-action-bar';
    }

    return {
        mode,
        reason,
        availableWidth: width,
        paneMinWidths: {
            statement: round2(paneMinWidths.statement),
            editor: round2(paneMinWidths.editor),
            results: round2(paneMinWidths.results),
        },
        actionBarMinWidth: round2(actionBarMinWidth),
        effectiveEditorMinWidth: round2(effectiveEditorMinWidth),
        gapPx: round2(gapPx),
        threeColumnMinWidth,
        twoColumnMinWidth,
        columnCount: mode === 'three-columns' ? 3 : mode === 'two-columns' ? 2 : 1,
        tabCount: mode === 'tabs' ? 3 : 0,
        sharedDraftModel: true,
    };
}

/**
 * Display width in terminal-style units: CJK / emoji code points count as 2,
 * combining marks count as 0, other code points count as 1. Iterates by code
 * point so surrogate pairs (emoji) are never split.
 */
export function textDisplayUnits(text) {
    let units = 0;
    for (const ch of String(text)) {
        const cp = ch.codePointAt(0);
        if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0xfe20 && cp <= 0xfe2f)) {
            continue;
        }
        if (
            (cp >= 0x1100 && cp <= 0x115f)
            || (cp >= 0x2e80 && cp <= 0xa4cf)
            || (cp >= 0xac00 && cp <= 0xd7a3)
            || (cp >= 0xf900 && cp <= 0xfaff)
            || (cp >= 0xfe30 && cp <= 0xfe6f)
            || (cp >= 0xff00 && cp <= 0xff60)
            || (cp >= 0x1f300 && cp <= 0x1faff)
            || (cp >= 0x20000 && cp <= 0x3fffd)
        ) {
            units += 2;
        } else {
            units += 1;
        }
    }
    return units;
}

/**
 * Soft-wrap / line-break rule evaluator.
 *
 * Given text and an available inline content width plus measured unit advance,
 * computes greedy wrap lines. Two modes are evaluated explicitly:
 *   - breakLongTokens=false (like `overflow-wrap: normal` on an unbreakable token):
 *     a token wider than the budget moves to its own line and overflows it;
 *   - breakLongTokens=true (like `overflow-wrap: anywhere` / soft-wrap rule):
 *     unbreakable tokens split at code-point-safe unit boundaries so no line
 *     exceeds the unit budget.
 *
 * Rejoining `line.text` for a given `hardLineIndex` reproduces the exact input
 * hard line (CRLF/LF separators are reported separately, never silently dropped).
 */
export function evaluateSoftWrap({
    text,
    maxWidthPx,
    unitWidthPx,
    breakLongTokens = true,
} = {}) {
    assertNonNegativeFinite(maxWidthPx, 'maxWidthPx');
    if (typeof unitWidthPx !== 'number' || !Number.isFinite(unitWidthPx) || unitWidthPx <= 0) {
        throw new TypeError('unitWidthPx must be a positive finite number');
    }
    const budget = Math.floor(maxWidthPx / unitWidthPx);
    if (budget < 1) {
        throw new RangeError('maxWidthPx is narrower than one display unit');
    }

    const raw = String(text);
    const hardLines = raw.split(/\r\n|\n|\r/);
    const hardBreakCount = hardLines.length - 1;
    const crlfCount = (raw.match(/\r\n/g) || []).length;
    const lines = [];

    hardLines.forEach((hardLine, hardLineIndex) => {
        const chunks = hardLine.match(/\s+|\S+/gu) || [];
        let current = '';
        let currentUnits = 0;

        const flush = (breakReason) => {
            if (current.length > 0) {
                lines.push({ hardLineIndex, text: current, widthUnits: currentUnits, breakReason });
                current = '';
                currentUnits = 0;
            }
        };

        for (const chunk of chunks) {
            const chunkUnits = textDisplayUnits(chunk);
            if (currentUnits + chunkUnits <= budget) {
                current += chunk;
                currentUnits += chunkUnits;
                continue;
            }
            if (chunkUnits <= budget) {
                // Token fits on a fresh line: wrap at the boundary before it.
                flush('space');
                current = chunk;
                currentUnits = chunkUnits;
                continue;
            }
            // Token itself exceeds one full line budget.
            if (!breakLongTokens) {
                flush('space');
                lines.push({ hardLineIndex, text: chunk, widthUnits: chunkUnits, breakReason: 'overflow' });
                continue;
            }
            // breakLongTokens=true: flush partial line then split by code points.
            flush('anywhere');
            for (const ch of chunk) {
                const u = textDisplayUnits(ch);
                if (currentUnits > 0 && currentUnits + u > budget) {
                    flush('anywhere');
                }
                current += ch;
                currentUnits += u;
            }
        }
        flush('end-of-hard-line');
        if (hardLine.length === 0) {
            lines.push({
                hardLineIndex,
                text: '',
                widthUnits: 0,
                breakReason: 'end-of-hard-line',
            });
        }
    });

    for (let i = 0; i < hardLines.length; i += 1) {
        const joined = lines.filter((l) => l.hardLineIndex === i).map((l) => l.text).join('');
        if (joined !== hardLines[i]) {
            throw new Error(`soft-wrap round-trip mismatch on hard line ${i}`);
        }
    }

    const softWrapBreakCount = lines.length - hardLines.length;
    const overflowLineCount = lines.filter((l) => l.widthUnits > budget).length;
    const maxLineUnits = lines.reduce((m, l) => Math.max(m, l.widthUnits), 0);
    return {
        maxWidthPx: round2(maxWidthPx),
        unitWidthPx: round2(unitWidthPx),
        unitBudgetPerLine: budget,
        breakLongTokens: Boolean(breakLongTokens),
        lineCount: lines.length,
        hardLineCount: hardLines.length,
        hardBreakCount,
        crlfCount,
        softWrapBreakCount,
        overflowLineCount,
        allLinesWithinBudget: overflowLineCount === 0,
        maxLineUnits,
        lines,
    };
}

/**
 * Line-break policy evaluator for an element role ('prose' | 'code' | 'table-cell' | 'action-label').
 * Maps content role + measured available width to the wrapping policy that must be applied.
 */
export function resolveWrapPolicy({ role, availableWidth, minReadableMeasurePx = 0 } = {}) {
    assertNonNegativeFinite(availableWidth, 'availableWidth');
    assertNonNegativeFinite(minReadableMeasurePx, 'minReadableMeasurePx');
    const narrow = availableWidth < Math.max(minReadableMeasurePx, 1);
    switch (role) {
        case 'prose':
            return { role, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'normal', horizontalScroll: false, narrow };
        case 'code':
            return { role, whiteSpace: 'pre', overflowWrap: 'normal', wordBreak: 'normal', horizontalScroll: true, narrow };
        case 'table-cell':
            return { role, whiteSpace: 'nowrap', overflowWrap: 'normal', wordBreak: 'normal', horizontalScroll: true, narrow };
        case 'action-label':
            return { role, whiteSpace: 'nowrap', overflowWrap: 'normal', wordBreak: 'keep-all', horizontalScroll: false, narrow };
        default:
            throw new RangeError(`unknown wrap role: ${String(role)}`);
    }
}

/**
 * Pure clipped-element detector over measured element descriptors.
 *
 * Each item in `elements`:
 *   { selector, label?, tag, id?, left, top, right, bottom, width, height,
 *     visible, isAction, isPrimaryAction, insideScrollableX, insideScrollableY,
 *     overflowX?, overflowY? }
 *
 * Horizontal clipping rule (matches TC-30 / Phase 30 contract):
 *   rect.right > viewportWidth + tolerance OR rect.left < -tolerance.
 * Elements that are descendants of an internally horizontally scrollable
 * region (`insideScrollableX === true` and container really scrolls) are NOT
 * reported as clipped elements of the page; they are counted separately.
 * Separately reports action buttons covered by an emulated virtual keyboard
 * (`keyboardTopPx !== null` and element bottom extends below keyboard top).
 */
export function findClippedElements({
    viewportWidth,
    elements = [],
    tolerancePx = DEFAULT_TOLERANCE_PX,
    keyboardTopPx = null,
} = {}) {
    assertNonNegativeFinite(viewportWidth, 'viewportWidth');
    assertNonNegativeFinite(tolerancePx, 'tolerancePx');
    if (keyboardTopPx !== null) assertNonNegativeFinite(keyboardTopPx, 'keyboardTopPx');

    const clipped = [];
    const keyboardCoveredActions = [];
    let excludedInsideInternalScrollCount = 0;
    let visibleCount = 0;

    for (const el of elements) {
        if (!el || el.visible === false || (el.width <= 0 && el.height <= 0)) continue;
        visibleCount += 1;
        const left = round2(el.left);
        const right = round2(el.right);
        const top = round2(el.top);
        const bottom = round2(el.bottom);

        const horizontalOverflow = left < -tolerancePx || right > viewportWidth + tolerancePx;
        if (horizontalOverflow) {
            if (el.insideScrollableX === true) {
                excludedInsideInternalScrollCount += 1;
            } else {
                clipped.push({
                    selector: el.selector,
                    label: el.label || el.id || el.tag || el.selector,
                    tag: el.tag || 'div',
                    isAction: Boolean(el.isAction),
                    isPrimaryAction: Boolean(el.isPrimaryAction),
                    reason: left < -tolerancePx ? 'left-outside-viewport' : 'right-outside-viewport',
                    left,
                    right,
                    top,
                    bottom,
                    overflowPx: round2(left < -tolerancePx ? -left : right - viewportWidth),
                });
            }
        }

        if (keyboardTopPx !== null && el.isAction === true && bottom > keyboardTopPx + tolerancePx) {
            keyboardCoveredActions.push({
                selector: el.selector,
                label: el.label || el.id || el.selector,
                isPrimaryAction: Boolean(el.isPrimaryAction),
                top,
                bottom,
                keyboardTopPx: round2(keyboardTopPx),
            });
        }
    }

    const primaryActionClipped = clipped.some((c) => c.isPrimaryAction);
    return {
        viewportWidth: round2(viewportWidth),
        tolerancePx: round2(tolerancePx),
        visibleCount,
        clippedCount: clipped.length,
        clipped,
        excludedInsideInternalScrollCount,
        keyboardCoveredActions,
        primaryActionClipped,
    };
}

/**
 * Pure single-draft / pane session reducer.
 * One logical editor text buffer and one scroll-position record live in the
 * session regardless of whether presentation is 3 columns, 2 columns or tabs.
 */
export function createPaneSession({
    draftText = '',
    activePane = 'editor',
    statementScrollTop = 0,
    editorScrollTop = 0,
    resultsScrollTop = 0,
} = {}) {
    if (!PANE_IDS.includes(activePane)) throw new RangeError(`unknown activePane: ${activePane}`);
    return {
        draftText: String(draftText),
        activePane,
        layoutMode: 'three-columns',
        lastRenderedEditorText: String(draftText).replace(/\r\n/g, '\n'),
        scroll: {
            statement: statementScrollTop,
            editor: editorScrollTop,
            results: resultsScrollTop,
        },
    };
}

export function reducePaneSession(session, event) {
    if (!session || typeof session !== 'object') throw new TypeError('session is required');
    switch (event?.type) {
        case 'input': {
            if (typeof event.text !== 'string') throw new TypeError('input.text must be string');
            return { ...session, draftText: event.text, lastRenderedEditorText: event.text.replace(/\r\n/g, '\n') };
        }
        case 'select-pane': {
            if (!PANE_IDS.includes(event.pane)) throw new RangeError(`unknown pane: ${event.pane}`);
            return { ...session, activePane: event.pane };
        }
        case 'set-layout': {
            if (!PANE_LAYOUT_MODES.includes(event.mode)) throw new RangeError(`unknown layout mode: ${event.mode}`);
            return { ...session, layoutMode: event.mode };
        }
        case 'set-scroll': {
            if (!PANE_IDS.includes(event.pane)) throw new RangeError(`unknown pane: ${event.pane}`);
            assertNonNegativeFinite(event.scrollTop, 'scrollTop');
            return { ...session, scroll: { ...session.scroll, [event.pane]: round2(event.scrollTop) } };
        }
        default:
            throw new RangeError(`unknown pane session event: ${String(event?.type)}`);
    }
}

import { el } from '../core/ui/dom.mjs';
import { t } from '../core/i18n/i18n.mjs';

/**
 * Line diff viewer for PUBLIC run data only (research/06 idea 3, phase 03).
 *
 * Anti-pattern 6 (binding): never render hidden test data. Callers must pass
 * expected text taken from `problem.samples` (public) and actual text from a
 * purpose=run record (`runOutput`), never from submit records.
 *
 * Rendering uses el()/textContent only — rows are <div>s (NOT <pre>) so the
 * existing e2e contract on `.cn-results pre` (custom-run stdout/result blocks)
 * is untouched. Lines are capped (~400 per side) with a truncation notice.
 */

export const DIFF_LINE_CAP = 400;

/** LCS-based line diff. Returns op rows plus truncation flags. */
export function computeLineDiff(expectedText, actualText, cap = DIFF_LINE_CAP) {
    const expectedLines = String(expectedText ?? '').replace(/\r\n/g, '\n').split('\n');
    const actualLines = String(actualText ?? '').replace(/\r\n/g, '\n').split('\n');
    const truncatedExpected = expectedLines.length > cap;
    const truncatedActual = actualLines.length > cap;
    const a = truncatedExpected ? expectedLines.slice(0, cap) : expectedLines;
    const b = truncatedActual ? actualLines.slice(0, cap) : actualLines;
    const n = a.length;
    const m = b.length;
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            dp[i * stride + j] =
                a[i] === b[j]
                    ? dp[(i + 1) * stride + j + 1] + 1
                    : Math.max(dp[(i + 1) * stride + j], dp[i * stride + j + 1]);
        }
    }
    const rows = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            rows.push({ type: 'same', text: a[i] });
            i++;
            j++;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
            rows.push({ type: 'del', text: a[i] });
            i++;
        } else {
            rows.push({ type: 'add', text: b[j] });
            j++;
        }
    }
    while (i < n) rows.push({ type: 'del', text: a[i++] });
    while (j < m) rows.push({ type: 'add', text: b[j++] });
    return {
        rows,
        truncatedExpected,
        truncatedActual,
        expectedCount: expectedLines.length,
        actualCount: actualLines.length,
    };
}

function lineRow(row) {
    const type = row ? row.type : 'empty';
    const attrs = {
        class: `cn-diff-line is-${type}`,
        text: row ? row.text : '',
        'data-diff-type': type,
    };
    if (!row) {
        attrs['aria-hidden'] = 'true';
    } else {
        attrs.role = 'group';
        if (row.type === 'add') attrs['aria-label'] = `${t('Dòng thêm', 'Added line')}: ${row.text}`;
        else if (row.type === 'del') attrs['aria-label'] = `${t('Dòng xóa', 'Removed line')}: ${row.text}`;
        else attrs['aria-label'] = `${t('Dòng không đổi', 'Unchanged line')}: ${row.text}`;
    }
    return el('div', attrs);
}

function makePane(labelText) {
    const pane = el('div', { class: 'cn-diff-pane' });
    const header = el('div', { class: 'cn-diff-header', text: labelText });
    pane.append(header);
    return pane;
}

/**
 * Two-pane expected-vs-actual line diff. `expectedText` must come from public
 * samples; `actualText` from a run record. Never pass submit/hidden data.
 */
export function diffView(expectedText, actualText, { expectedLabel, actualLabel } = {}) {
    const { rows, truncatedExpected, truncatedActual, expectedCount, actualCount } = computeLineDiff(
        expectedText,
        actualText,
    );
    const wrap = el('div', { class: 'cn-diff' });
    const left = makePane(expectedLabel ?? t('Kỳ vọng (mẫu công khai)', 'Expected (public sample)'));
    const right = makePane(actualLabel ?? t('Thực tế', 'Actual'));
    for (const row of rows) {
        left.append(lineRow(row.type === 'add' ? null : row));
        right.append(lineRow(row.type === 'del' ? null : row));
    }
    wrap.append(left, right);
    if (truncatedExpected || truncatedActual) {
        const parts = [];
        if (truncatedExpected) parts.push(t(`kỳ vọng: ${expectedCount} dòng`, `expected: ${expectedCount} lines`));
        if (truncatedActual) parts.push(t(`thực tế: ${actualCount} dòng`, `actual: ${actualCount} lines`));
        wrap.append(
            el('p', {
                class: 'cn-result-meta',
                text: t(
                    `Diff đã được rút gọn (${parts.join(', ')}); chỉ hiển thị ${DIFF_LINE_CAP} dòng đầu.`,
                    `Diff truncated (${parts.join(', ')}); showing the first ${DIFF_LINE_CAP} lines.`,
                ),
            }),
        );
    }
    return wrap;
}

export const SAMPLE_CHIP_STATES = Object.freeze(['pass', 'fail', 'unknown']);

/**
 * Normalize one sample chip entry to 'pass' | 'fail' | 'unknown'.
 * Supports legacy booleans (`true` → pass, `false` → fail), state strings,
 * legacy `{ state }` objects and `{ pass: boolean | null | undefined }`.
 * Missing or null per-sample status is neutral/unknown, never a false fail.
 */
export function sampleChipState(check) {
    if (typeof check === 'boolean') return check ? 'pass' : 'fail';
    if (typeof check === 'string') return check === 'pass' || check === 'fail' ? check : 'unknown';
    if (!check || typeof check !== 'object') return 'unknown';
    if (check.state === 'pass' || check.state === 'fail' || check.state === 'unknown') return check.state;
    if (check.pass === true) return 'pass';
    if (check.pass === false) return 'fail';
    return 'unknown';
}

/** Pure chip view-model shared by rendering and unit tests. */
export function sampleChipSpec(check) {
    const state = sampleChipState(check);
    const object = check && typeof check === 'object' ? check : null;
    const label = object?.label === undefined || object?.label === null ? '' : String(object.label);
    const glyph = state === 'pass' ? '✓' : state === 'fail' ? '✗' : '?';
    return {
        state,
        className: `cn-sample-chip is-${state}`,
        text: label ? `${label} ${glyph}` : glyph,
        title: object?.title ? String(object.title) : '',
    };
}

/**
 * Per-sample result chips. Accepts legacy `{ label, state: 'pass'|'fail'|'unknown', title? }`,
 * `{ label, pass: boolean | null | undefined }`, state strings ('pass'|'fail'|'unknown')
 * and booleans (true → pass, false → fail). Unknown renders the neutral `is-unknown` chip.
 */
export function sampleChips(checks) {
    const wrap = el('div', { class: 'cn-sample-chips' });
    for (const check of checks || []) {
        const spec = sampleChipSpec(check);
        const chip = el('span', {
            class: spec.className,
            text: spec.text,
            'data-state': spec.state,
        });
        if (spec.title) chip.title = spec.title;
        wrap.append(chip);
    }
    return wrap;
}

/** Best-effort equality for a chip: trimmed text, then JSON-normalized. */
export function outputsMatch(expectedText, actualText) {
    const e = String(expectedText ?? '').replace(/\r\n/g, '\n');
    const a = String(actualText ?? '').replace(/\r\n/g, '\n');
    if (e.trim() === a.trim()) return true;
    try {
        return JSON.stringify(JSON.parse(e)) === JSON.stringify(JSON.parse(a));
    } catch {
        return false;
    }
}

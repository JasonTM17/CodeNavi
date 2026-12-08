import { el } from '../core/dom.mjs';
import { t } from '../core/i18n.mjs';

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
    const div = el('div', { text: row ? row.text : '' });
    let background = 'transparent';
    let color = 'var(--text)';
    if (row && row.type === 'add') {
        background = 'var(--ok-soft)';
        color = 'var(--ok)';
    } else if (row && row.type === 'del') {
        background = 'var(--danger-soft)';
        color = 'var(--danger-ink)';
    }
    div.style.cssText = [
        'white-space:pre',
        'overflow-wrap:anywhere',
        'font:11px/1.6 ui-monospace,Consolas,monospace',
        'padding:0 8px',
        `background:${background}`,
        `color:${color}`,
        'min-height:17.6px',
    ].join(';');
    return div;
}

function makePane(labelText) {
    const pane = el('div', { class: 'cn-diff-pane' });
    pane.style.cssText = [
        'min-width:0',
        'overflow:auto',
        'max-height:420px',
        'border:1px solid var(--line)',
        'border-radius:var(--radius-md)',
        'background:var(--code)',
    ].join(';');
    const header = el('div', { text: labelText });
    header.style.cssText = [
        'font-size:11px',
        'font-weight:700',
        'color:var(--muted)',
        'padding:4px 8px',
        'border-bottom:1px solid var(--line)',
        'background:var(--panel)',
    ].join(';');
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
    wrap.style.cssText = 'display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:8px; margin:8px 0;';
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

/**
 * Per-sample pass/fail chips. `checks`: [{ label, state: 'pass'|'fail', title? }].
 */
export function sampleChips(checks) {
    const wrap = el('div', { class: 'cn-sample-chips' });
    wrap.style.cssText = 'display:flex; flex-wrap:wrap; gap:6px; margin:8px 0;';
    for (const check of checks || []) {
        const pass = check.state === 'pass';
        const chip = el('span', { text: `${check.label} ${pass ? '✓' : '✗'}` });
        chip.style.cssText = [
            'font-size:11px',
            'font-weight:700',
            'padding:2px 10px',
            'border-radius:999px',
            `border:1px solid ${pass ? 'var(--ok)' : 'var(--danger)'}`,
            `color:${pass ? 'var(--ok)' : 'var(--danger-ink)'}`,
            `background:${pass ? 'var(--ok-soft)' : 'var(--danger-soft)'}`,
        ].join(';');
        if (check.title) chip.title = String(check.title);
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

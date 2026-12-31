/**
 * Compile-diagnostic panel (Phase 2 / BUG-UI-02).
 *
 * Wraps the pure `domain/compile-diagnostics.mjs` contract:
 *  - `mapDiagnostics` sanitises host paths and hidden values before anything
 *    reaches the DOM; this module never re-emits raw payload text, so it cannot
 *    re-leak a path.
 *  - `ceSummary` supplies the provenance title/counts for the summary line.
 *  - `isStale` compares the digest captured with the diagnostic against the
 *    current editor digest. After the learner edits, `markStale()` paints the
 *    rows stale and disables them so nobody can jump to an outdated line.
 *
 * DOM only: every node goes through `el()`, text through `textContent`. No
 * `innerHTML`, no new dependency. The controller must supply `getSource` (for
 * the digest) and `revealLine(line, column)` (optional; without it the rows
 * still render and are honest about not being jumpable).
 *
 * Public API (consumed by the workspace controller):
 *   const panel = createDiagnosticsPanel({ getSource, revealLine });
 *   panel.build(payload)  -> `.cn-diagnostics` node (list or truthful empty)
 *   panel.markStale()     -> paints + disables rows whose source changed
 *   panel.clear()         -> forgets the rendered rows
 *   hasCompilePayload(payload) -> true for CE / compileError / diagnostics
 */
import { el } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import {
    MAX_DIAGNOSTICS,
    ceSummary,
    isStale,
    mapDiagnostics,
} from '../../domain/compile-diagnostics.mjs';
import { digestSource } from '../../domain/ide-history.mjs';

const SEVERITY_LABELS = Object.freeze({
    error: { vi: 'Lỗi', en: 'Error', pill: 'cn-pill is-danger' },
    warning: { vi: 'Cảnh báo', en: 'Warning', pill: 'cn-pill is-warn' },
    note: { vi: 'Ghi chú', en: 'Note', pill: 'cn-pill is-muted' },
    info: { vi: 'Thông tin', en: 'Info', pill: 'cn-pill is-muted' },
});

/** True when the record/payload carries compile evidence worth a panel. */
export function hasCompilePayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    if (typeof payload.verdict === 'string' && payload.verdict.trim().toUpperCase() === 'CE') return true;
    if (Array.isArray(payload.diagnostics) && payload.diagnostics.length > 0) return true;
    return Boolean(payload.compileError && typeof payload.compileError === 'object');
}

function severityLabel(severity) {
    const entry = SEVERITY_LABELS[severity] ?? SEVERITY_LABELS.error;
    return t(entry.vi, entry.en);
}

function severityPill(severity) {
    const entry = SEVERITY_LABELS[severity] ?? SEVERITY_LABELS.error;
    return entry.pill;
}

/** Map even when the payload carries an unusable digest/source; never throw at the UI. */
function mapSafely(payload, source) {
    const digest = typeof payload?.sourceDigest === 'string' ? payload.sourceDigest.trim() : null;
    if (typeof source === 'string') {
        if (digest) {
            try {
                return mapDiagnostics(payload, { source, sourceDigest: digest });
            } catch {
                // INVALID_DIGEST from a foreign payload: fall back to a local digest.
            }
        }
        try {
            return mapDiagnostics(payload, { source });
        } catch {
            return null;
        }
    }
    try {
        return mapDiagnostics(payload);
    } catch {
        return null;
    }
}

function summaryText(summary, diagnostics) {
    const title = t(summary.title.vi, summary.title.en);
    const errors = diagnostics.filter((item) => item.severity === 'error').length;
    const warnings = diagnostics.filter((item) => item.severity === 'warning').length;
    const parts = [
        t(`tổng ${summary.count}`, `total ${summary.count}`),
        t(`${errors} lỗi`, `${errors} errors`),
    ];
    if (warnings) parts.push(t(`${warnings} cảnh báo`, `${warnings} warnings`));
    parts.push(
        t(
            `${summary.counts.user} trong mã · ${summary.counts.wrapper} khung chạy · ${summary.counts.system} hệ thống`,
            `${summary.counts.user} in your code · ${summary.counts.wrapper} wrapper · ${summary.counts.system} system`,
        ),
    );
    return `${title}: ${parts.join(' · ')}`;
}

function locationText(diagnostic) {
    if (diagnostic.line === null) return t('Không rõ dòng', 'No line');
    if (diagnostic.column === null) return String(diagnostic.line);
    return `${diagnostic.line}:${diagnostic.column}`;
}

export function createDiagnosticsPanel({ getSource = null, revealLine = null } = {}) {
    let rows = [];

    const readSource = () => {
        const value = typeof getSource === 'function' ? getSource() : null;
        return typeof value === 'string' ? value : null;
    };

    function rowNode(diagnostic, stale) {
        const canJump =
            diagnostic.jumpable === true && typeof revealLine === 'function' && !stale;
        const location = locationText(diagnostic);
        const label = `${location} · ${severityLabel(diagnostic.severity)} · ${diagnostic.message}`;
        const row = el(
            'button',
            {
                type: 'button',
                class: `cn-diagnostics-item is-${diagnostic.severity}${stale ? ' cn-diagnostics-stale' : ''}`,
                'data-line': diagnostic.line === null ? '' : String(diagnostic.line),
                'data-column': diagnostic.column === null ? '' : String(diagnostic.column),
                'data-provenance': diagnostic.provenance,
                'data-severity': diagnostic.severity,
                'data-stale': stale ? 'true' : 'false',
                'aria-label': label,
                ...(canJump ? {} : { disabled: true, 'aria-disabled': 'true' }),
                onclick: () => {
                    if (!canJump || row.dataset.stale === 'true') return;
                    row.dataset.visited = 'true';
                    row.setAttribute('data-visited', 'true');
                    revealLine(
                        diagnostic.line,
                        diagnostic.column === null ? 1 : diagnostic.column,
                    );
                },
                title: diagnostic.message || undefined,
            },
            [
                el('span', { class: 'cn-diagnostics-loc', text: location }),
                el('span', { class: severityPill(diagnostic.severity), text: severityLabel(diagnostic.severity) }),
                el('span', { class: 'cn-diagnostics-msg', text: diagnostic.message }),
            ],
        );
        if (stale) row.dataset.stale = 'true';
        return row;
    }

    function build(payload) {
        rows = [];
        const root = el('div', { class: 'cn-diagnostics', 'data-diagnostics-panel': 'true' });
        if (!hasCompilePayload(payload)) {
            root.append(
                el('p', {
                    class: 'cn-diagnostics-empty',
                    text: t(
                        'Không có lỗi biên dịch để hiển thị.',
                        'No compile diagnostics to show.',
                    ),
                }),
            );
            return root;
        }
        const source = readSource();
        const report = mapSafely(payload, source);
        if (!report || report.diagnostics.length === 0) {
            root.append(
                el('p', {
                    class: 'cn-diagnostics-empty',
                    text: t(
                        'Bài chấm báo CE nhưng không gửi chi tiết lỗi. Chạy lại để nhận thông báo mới.',
                        'The judge reported CE without diagnostic details. Run again for a fresh message.',
                    ),
                }),
            );
            return root;
        }
        const summary = ceSummary(report.diagnostics);
        const currentDigest = source === null ? null : digestSource(source);
        root.dataset.count = String(summary.count);
        root.append(
            el('p', {
                class: 'cn-diagnostics-msg',
                'data-diagnostics-summary': 'true',
                text: summaryText(summary, report.diagnostics),
            }),
        );
        for (const diagnostic of report.diagnostics) {
            const stale = currentDigest !== null && isStale(diagnostic, currentDigest);
            const node = rowNode(diagnostic, stale);
            rows.push({ node, diagnostic, stale });
            root.append(node);
        }
        if (report.truncated) {
            root.append(
                el('p', {
                    class: 'cn-diagnostics-msg',
                    text: t(
                        `Chỉ hiển thị ${MAX_DIAGNOSTICS} lỗi đầu tiên.`,
                        `Showing the first ${MAX_DIAGNOSTICS} diagnostics.`,
                    ),
                }),
            );
        }
        return root;
    }

    /** Called by the controller after the learner edits the editor buffer. */
    function markStale() {
        const source = readSource();
        const digest = source === null ? null : digestSource(source);
        if (!digest) return 0;
        let marked = 0;
        for (const entry of rows) {
            if (entry.stale || !isStale(entry.diagnostic, digest)) continue;
            entry.stale = true;
            marked += 1;
            entry.node.className = entry.node.className.includes('cn-diagnostics-stale')
                ? entry.node.className
                : `${entry.node.className} cn-diagnostics-stale`;
            entry.node.dataset.stale = 'true';
            entry.node.setAttribute('data-stale', 'true');
            entry.node.setAttribute('aria-disabled', 'true');
            entry.node.setAttribute('disabled', 'true');
        }
        return marked;
    }

    function clear() {
        rows = [];
    }

    return { build, markStale, clear };
}

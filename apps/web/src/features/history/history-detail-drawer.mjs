/**
 * History submission detail inspector, read-only Monaco loader, and LCS diff renderer.
 * Split from ./history-view.mjs (P11 / OVL-07).
 */
import { el, button, pre, showTable, toast, formatDateTime, verdictBadge, runOutputBlock, uid } from '../../core/ui/dom.mjs';
import { t, MODE_LABELS, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { base } from '../../core/http/api.mjs';
import { computeLcsOps, LCS_TOO_LARGE } from '../../domain/lcs.mjs';
import { renderPatternVerdict } from '../../components/pattern-studio.mjs';
import { verdictTone, verdictCellKey, formatRuntime, formatMemory, shortRuntime } from './history-table.mjs';

const MONACO_LANGUAGES = { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript', postgresql: 'sql', mysql: 'sql', sysdesign_sim: 'json' };
const DIFF_ROW_CAP = 400;

export function diffLines(aText, bText) {
    const a = String(aText ?? '').replace(/\r\n/g, '\n').split('\n');
    const b = String(bText ?? '').replace(/\r\n/g, '\n').split('\n');
    const LIMIT = 800;
    let ops;
    try { ops = computeLcsOps(a, b, { maxCells: (LIMIT + 1) * (LIMIT + 1) }); }
    catch (err) { if (err?.code === LCS_TOO_LARGE) return { truncated: true, rows: [] }; throw err; }
    return {
        truncated: false,
        rows: ops.map((op) =>
            op.type === 'equal'
                ? { mark: ' ', text: a[op.aIndex], aLine: op.aIndex + 1, bLine: op.bIndex + 1 }
                : op.type === 'delete'
                  ? { mark: '-', text: a[op.aIndex], aLine: op.aIndex + 1, bLine: null }
                  : { mark: '+', text: b[op.bIndex], aLine: null, bLine: op.bIndex + 1 },
        ),
    };
}

export async function loadMonacoReadOnly(host, value, runtimeId, fallbackPre, onMounted) {
    if (!window.HydroExports?.loadMonaco) return;
    try {
        const { monaco } = await window.HydroExports.loadMonaco([]);
        if (!host.isConnected) return;
        host.hidden = false;
        fallbackPre.hidden = true;
        onMounted(monaco.editor.create(host, {
            value,
            language: MONACO_LANGUAGES[runtimeId] || 'plaintext',
            readOnly: true,
            automaticLayout: true,
            minimap: { enabled: false },
            fontSize: 13,
            scrollBeyondLastLine: false,
            theme: document.querySelector('#codenavi')?.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
        }));
    } catch {
        host.hidden = true;
        fallbackPre.hidden = false;
    }
}

export function historyModeLabel(full) {
    if (full?.mode) return MODE_LABELS[full.mode] || String(full.mode);
    return full?.pillar ? String(full.pillar) : '';
}

function previewCellText(cell) {
    if (cell === null || cell === undefined) return '';
    if (typeof cell === 'object') return cell.text ?? cell.value ?? JSON.stringify(cell);
    return String(cell);
}

function previewTable(preview) {
    if (!preview || !Array.isArray(preview.columns) || !Array.isArray(preview.rows)) return null;
    const rows = preview.rows.map((row) =>
        el('tr', {}, (Array.isArray(row) ? row : []).map((cell) => el('td', { text: previewCellText(cell) }))));
    return el('section', { class: 'cn-history-preview' }, [
        el('h3', { text: t('Bảng kết quả SQL', 'SQL result preview') }),
        showTable(preview.columns.map((column) => String(column?.name ?? '')), rows),
        preview.truncated ? el('small', { class: 'cn-result-meta', text: t('Bảng đã được rút gọn.', 'Preview truncated.') }) : null,
    ].filter(Boolean));
}

function systemDesignSummary(preview) {
    if (!preview || typeof preview !== 'object') return null;
    const summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {};
    const stats = [
        [t('Sao', 'Stars'), Number.isSafeInteger(preview.stars) ? `${preview.stars}/3` : '—'],
        [t('Chi phí/tháng', 'Monthly cost'), Number.isFinite(Number(preview.monthlyCostUsd)) ? `$${Number(preview.monthlyCostUsd)}` : '—'],
        [t('Đạt SLO', 'SLO met'), preview.sloMet === undefined ? '—' : (preview.sloMet ? t('Có', 'Yes') : t('Không', 'No'))],
        ['p95', Number.isFinite(Number(summary.p95LatencyMs)) ? `${Number(summary.p95LatencyMs)} ms` : '—'],
        ['p99', Number.isFinite(Number(summary.p99LatencyMs)) ? `${Number(summary.p99LatencyMs)} ms` : '—'],
        [t('Thông lượng', 'Throughput'), Number.isFinite(Number(summary.throughputRps)) ? `${Number(summary.throughputRps)} RPS` : '—'],
    ];
    return el('section', { class: 'cn-history-preview' }, [
        el('h3', { text: t('Kết quả mô phỏng System Design', 'System Design simulation result') }),
        el('div', { class: 'cn-history-kpis' }, stats.map(([label, value]) =>
            el('div', { class: 'cn-history-kpi' }, [el('span', { class: 'cn-history-kpi-label', text: label }), el('strong', { text: value })]))),
    ]);
}

function patternPreview(record, problemLabel) {
    if (!record?.designPatternPreview) return null;
    const container = el('section', { class: 'cn-history-preview' }, [
        el('h3', { text: t('Kết quả Design Pattern', 'Design Pattern result') }),
    ]);
    if (!renderPatternVerdict(container, record, { problemId: record.problemId }, undefined, [])) return null;
    container.append(el('p', { class: 'cn-result-meta', text: problemLabel(record.problemId) }));
    return container;
}

/** A15: the public pillar preview travels with the detail DTO; surface it here too. */
export function historyPreviewNodes(full, problemLabel = () => '') {
    return [
        previewTable(full?.preview),
        systemDesignSummary(full?.systemDesignPreview),
        patternPreview(full, problemLabel),
    ].filter(Boolean);
}

export function evaluateRerunEligibility(full) {
    if (!full || typeof full.source !== 'string') {
        return {
            allowed: false,
            code: 'SOURCE_UNAVAILABLE',
            reasonText: t(
                'Không thể chạy lại vì mã nguồn không được cung cấp theo chính sách quyền đọc.',
                'Cannot re-run because the source is unavailable under the read policy.',
            ),
        };
    }
    const isCustomRun = full.purpose === 'run' && full.runKind === 'custom';
    const hasCustomInput = Object.hasOwn(full, 'customInput') && full.customInput !== null && full.customInput !== undefined;
    if (isCustomRun && !hasCustomInput) {
        return {
            allowed: false,
            code: 'CUSTOM_INPUT_ERASED',
            reasonText: t(
                'Không thể chạy lại lượt Run tùy chỉnh vì dữ liệu đầu vào đã được xóa sau khi chấm (không tự chuyển sang chạy mẫu).',
                'Cannot re-run this custom run because its input was erased after execution (refusing to downgrade it to a sample run).',
            ),
        };
    }
    return { allowed: true, code: null, reasonText: '' };
}

export function renderHistoryDetail({ full, detail, problemLabel, disposeMonaco, setMonaco, onRerun, onClose, scrollToDetail }) {
    disposeMonaco();
    const problemId = full.problemId ?? full.pid;
    const hasSource = typeof full.source === 'string';
    const sourceText = hasSource ? full.source : '';
    const lineCount = hasSource ? sourceText.split('\n').length : 0;
    const rerunCheck = evaluateRerunEligibility(full);
    const sourceUnavailableId = uid('cn-source-unavailable');
    const rerunDisabledId = uid('cn-rerun-disabled');
    const sourcePre = hasSource ? pre(sourceText) : null;
    const sourceUnavailable = hasSource ? null : el('div', { id: sourceUnavailableId, class: 'cn-notice', role: 'status' }, [
        el('span', { class: 'cn-notice-text', text: t('Bạn không có quyền xem mã nguồn bài nộp này. Không thể sao chép hoặc chạy lại.', 'You do not have permission to view this submission’s source. Copy and re-run are disabled.') }),
    ]);
    const rerunUnavailable = hasSource && !rerunCheck.allowed ? el('div', { id: rerunDisabledId, class: 'cn-notice', role: 'status' }, [
        el('span', { class: 'cn-notice-text', text: rerunCheck.reasonText }),
    ]) : null;
    const monacoHost = el('div', { class: 'cn-monaco', hidden: true });
    const customDetail = [];
    if (full.purpose === 'run' && full.runKind === 'custom') {
        if (Object.hasOwn(full, 'customInput') && full.customInput != null) {
            customDetail.push(el('h3', { text: t('Dữ liệu đã chạy', 'Executed input') }), pre(full.customInput));
        }
        if (full.executionStatus === 'completed') customDetail.push(el('p', { text: t('Đã chạy — chưa kiểm tra đúng/sai', 'Completed — correctness not checked') }));
        if (full.runOutput) customDetail.push(runOutputBlock(full.runOutput));
    }

    const copyBtn = button(t('Sao chép mã', 'Copy code'), async () => {
        if (!hasSource) return;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(sourceText);
                toast(t('Đã sao chép mã nguồn', 'Source copied'), { kind: 'success', timeout: 2200 });
                return;
            }
        } catch {}
        toast(t('Không thể sao chép tự động.', 'Unable to copy automatically.'), { kind: 'error' });
    });
    copyBtn.classList.add('small');
    copyBtn.disabled = !hasSource;
    if (!hasSource) copyBtn.setAttribute('aria-describedby', sourceUnavailableId);

    const rerunBtn = button(t('Chạy lại', 'Re-run'), () => onRerun(full, rerunBtn));
    rerunBtn.classList.add('small');
    rerunBtn.disabled = !rerunCheck.allowed;
    if (!rerunCheck.allowed) rerunBtn.setAttribute('aria-describedby', hasSource ? rerunDisabledId : sourceUnavailableId);

    const detailHeading = el('h2', { tabindex: '-1', text: t('Mã nguồn đã nộp', 'Submitted source') });
    const modeLabel = historyModeLabel(full);
    detail.replaceChildren(
        el('section', { class: `cn-history-inspector is-${verdictTone(verdictCellKey(full))}` }, [
            el('div', { class: 'cn-history-inspector-head' }, [
                el('div', { class: 'cn-history-inspector-title' }, [
                    detailHeading,
                    el('p', { class: 'cn-result-meta', text: `${problemLabel(problemId)}${modeLabel ? ` · ${modeLabel}` : ''} · ${full.recordId.slice(0, 12)} · ${full.revisionId}` }),
                ]),
                el('div', { class: 'cn-history-detail-actions' }, [
                    verdictBadge(full),
                    el('a', { class: 'cn-button small', href: `${base}/problems/${problemId}`, text: t('Mở đề bài', 'Open problem') }),
                    copyBtn,
                    rerunBtn,
                    el('button', { type: 'button', class: 'cn-button small', text: t('Đóng', 'Close'), onclick: onClose }),
                ]),
            ]),
            el('div', { class: 'cn-history-inspector-kpis' }, [
                [t('Thời gian chạy', 'Runtime'), formatRuntime(full.timeMs)],
                [t('Bộ nhớ', 'Memory'), formatMemory(full.memoryKiB)],
                [t('Ngôn ngữ', 'Language'), RUNTIME_LABELS[full.runtimeId] || full.runtimeId],
                [t('Thời điểm nộp', 'Submitted at'), formatDateTime(full.createdAt)],
            ].map(([lbl, val]) => el('div', { class: 'cn-history-kpi' }, [el('span', { class: 'cn-history-kpi-label', text: lbl }), el('strong', { text: val })]))),
            hasSource ? el('div', { class: 'cn-code-frame' }, [
                el('div', { class: 'cn-code-frame-head' }, [el('span', { text: RUNTIME_LABELS[full.runtimeId] || full.runtimeId }), el('span', { text: t(`${lineCount} dòng`, `${lineCount} lines`) })]),
                monacoHost,
                sourcePre,
            ]) : sourceUnavailable,
            rerunUnavailable,
            ...historyPreviewNodes(full, problemLabel),
            ...customDetail,
        ].filter(Boolean)),
    );
    if (hasSource) loadMonacoReadOnly(monacoHost, sourceText, full.runtimeId, sourcePre, setMonaco);
    scrollToDetail();
    detailHeading.focus({ preventScroll: true });
}

export function renderHistoryDiff({ a, b, detail, problemLabel, disposeMonaco, scrollToDetail }) {
    disposeMonaco();
    const { rows, truncated } = diffLines(a.source || '', b.source || '');
    const shown = truncated ? [] : rows.slice(0, DIFF_ROW_CAP);
    const addedCount = truncated ? 0 : rows.filter((r) => r.mark === '+').length;
    const removedCount = truncated ? 0 : rows.filter((r) => r.mark === '-').length;
    const markLabel = (mark) => (mark === '+' ? t('Thêm', 'Added') : mark === '-' ? t('Xóa', 'Removed') : t('Không đổi', 'Unchanged'));
    detail.replaceChildren(
        el('section', { class: 'cn-history-inspector' }, [
            el('div', { class: 'cn-history-inspector-head' }, [
                el('div', { class: 'cn-history-inspector-title' }, [
                    el('h2', { text: t('So sánh mã nguồn', 'Source diff') }),
                    el('p', { class: 'cn-result-meta', text: `${problemLabel(a.problemId)} · ${a.recordId.slice(0, 8)} → ${b.recordId.slice(0, 8)}` }),
                ]),
                !truncated ? el('div', { class: 'cn-history-diff-stats' }, [el('span', { class: 'cn-diff-stat is-add', text: `+${addedCount}` }), el('span', { class: 'cn-diff-stat is-del', text: `-${removedCount}` })]) : null,
            ]),
            el('div', { class: 'cn-history-diff-legend' }, [
                el('div', { class: 'cn-history-diff-pick' }, [verdictBadge(a), el('span', { text: `${shortRuntime(a.runtimeId)} · ${formatRuntime(a.timeMs)} · ${formatMemory(a.memoryKiB)}` })]),
                el('span', { text: '→', 'aria-hidden': 'true' }),
                el('div', { class: 'cn-history-diff-pick' }, [verdictBadge(b), el('span', { text: `${shortRuntime(b.runtimeId)} · ${formatRuntime(b.timeMs)} · ${formatMemory(b.memoryKiB)}` })]),
            ]),
            truncated
                ? el('div', { class: 'cn-notice', role: 'status' }, [el('span', { class: 'cn-notice-text', text: t('Mã nguồn quá lớn để tính khác biệt. Hãy so sánh thủ công hoặc giảm kích thước tệp.', 'This source is too large to diff. Compare manually or reduce the file size.') })])
                : el('div', { class: 'cn-code-frame' }, [
                      el('div', { class: 'cn-pre' }, shown.map((row) => el('div', { class: `cn-diff-line ${row.mark === '+' ? 'is-add' : row.mark === '-' ? 'is-del' : 'is-same'}` }, [
                          el('span', { class: 'cn-sr-only', text: `${markLabel(row.mark)}: ` }),
                          el('span', { class: 'cn-diff-ln', text: row.aLine != null ? String(row.aLine) : '', 'aria-hidden': 'true' }),
                          el('span', { class: 'cn-diff-ln', text: row.bLine != null ? String(row.bLine) : '', 'aria-hidden': 'true' }),
                          el('span', { text: row.mark === ' ' ? '  ' : `${row.mark} `, 'aria-hidden': 'true' }),
                          el('span', { text: row.text || ' ' }),
                      ]))),
                  ]),
            !truncated && rows.length > shown.length ? el('p', { class: 'cn-result-meta', text: t(`Diff hiển thị ${shown.length}/${rows.length} dòng.`, `Showing ${shown.length}/${rows.length} diff lines.`) }) : null,
        ]),
    );
    scrollToDetail();
}

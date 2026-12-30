/**
 * History submission table, verdict helpers, summary filter chips, and sidebar stats builder.
 * Split from ./history-view.mjs (P11 / OVL-07).
 */
import { el, button, empty, difficulty, formatDateTime, verdictBadge, pagination, toast } from '../../core/ui/dom.mjs';
import { t, getLocale, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { base } from '../../core/http/api.mjs';
import { prefetchProblem } from '../../core/http/catalog-cache.mjs';
import { isTerminalLifecycle, normalizeSubmissionRecord } from '../../core/state/state.mjs';
import { mountWidget } from '../../components/ui-widgets.mjs';

const SHORT_RUNTIME_LABELS = {
    cpp: 'C++', python: 'Python', java: 'Java', javascript: 'JS',
    postgresql: 'PostgreSQL', mysql: 'MySQL', sysdesign_sim: 'SysDesign', pattern_ts: 'TS Pattern',
};
const VERDICT_ORDER = ['AC', 'WA', 'TLE', 'MLE', 'OLE', 'RE', 'CE', 'SE'];

export function verdictTone(code) {
    if (code === 'AC') return 'ok';
    if (['WA', 'RE', 'CE', 'SE'].includes(code)) return 'danger';
    if (['TLE', 'MLE', 'OLE'].includes(code)) return 'warn';
    if (['queued', 'running', 'compiling', 'judging'].includes(code)) return 'accent';
    return 'muted';
}

export function verdictLabel(code) {
    const map = {
        AC: t('Accepted (AC)', 'Accepted (AC)'),
        WA: t('Wrong Answer (WA)', 'Wrong Answer (WA)'),
        TLE: t('Time Limit (TLE)', 'Time Limit (TLE)'),
        MLE: t('Memory Limit (MLE)', 'Memory Limit (MLE)'),
        OLE: t('Output Limit (OLE)', 'Output Limit (OLE)'),
        RE: t('Runtime Error (RE)', 'Runtime Error (RE)'),
        CE: t('Compile Error (CE)', 'Compile Error (CE)'),
        SE: t('System Error (SE)', 'System Error (SE)'),
        OTHER: t('Khác / Chưa chấm', 'Other / Ungraded'),
    };
    return map[code] || code;
}

export function verdictCellKey(record) {
    const r = record || {};
    if (r.purpose === 'run' && r.runKind === 'custom' && r.verdict == null && r.executionStatus === 'completed') return 'OTHER';
    return r.verdict || 'OTHER';
}

export const formatRuntime = (ms) => (Number.isFinite(ms) ? `${ms.toFixed(1)} ms` : '—');
export const formatMemory = (kib) => (!Number.isFinite(kib) ? '—' : kib >= 1024 ? `${(kib / 1024).toFixed(1)} MB` : `${Math.round(kib)} KiB`);
export const shortRuntime = (runtimeId) => SHORT_RUNTIME_LABELS[runtimeId] || RUNTIME_LABELS[runtimeId] || runtimeId || '—';

export function syncHistorySidebar({
    data,
    problemId,
    workbench,
    sidebarHost,
    getSidebarWidget,
    setSidebarWidget,
    verdictFilters,
    runtimeFilter,
    purposeFilter,
    hasActiveFilters,
    onProblemQuerySubmit,
    onVerdictsChange,
    onRuntimeChange,
    onPurposeChange,
    onToggleVerdictStat,
    onReset,
}) {
    const items = Array.isArray(data?.items) ? data.items : [];
    const currentWidget = getSidebarWidget();
    if (!items.length && !problemId) {
        workbench.classList.add('is-empty');
        currentWidget?.dispose();
        setSidebarWidget(null);
        sidebarHost.hidden = true;
        return;
    }
    workbench.classList.remove('is-empty');
    sidebarHost.hidden = false;

    const verdictCounts = new Map();
    const runtimeCounts = new Map();
    for (const r of items) {
        const key = verdictCellKey(r);
        verdictCounts.set(key, (verdictCounts.get(key) || 0) + 1);
        if (r.runtimeId) runtimeCounts.set(r.runtimeId, (runtimeCounts.get(r.runtimeId) || 0) + 1);
    }
    const orderedCodes = [...VERDICT_ORDER.filter((c) => verdictCounts.has(c)), ...(verdictCounts.has('OTHER') ? ['OTHER'] : [])];
    const props = {
        locale: getLocale(),
        problemQuery: problemId,
        verdictValues: verdictFilters,
        runtimeValue: runtimeFilter,
        purposeValue: purposeFilter,
        verdictOptions: orderedCodes.map((code) => ({ value: code, label: `${code} (${verdictCounts.get(code)})` })),
        runtimeOptions: [...runtimeCounts.entries()].map(([id, count]) => ({ value: id, label: `${RUNTIME_LABELS[id] || id} (${count})` })),
        purposeOptions: [{ value: '', label: t('Tất cả', 'All') }, { value: 'submit', label: t('Nộp bài', 'Submit') }, { value: 'run', label: t('Chạy thử', 'Run') }],
        stats: orderedCodes.map((code) => ({ code, label: verdictLabel(code), count: verdictCounts.get(code) || 0, tone: verdictTone(code) })),
        totalCount: items.length,
        acCount: verdictCounts.get('AC') || 0,
        hasActiveFilters: hasActiveFilters(),
        onProblemQuerySubmit,
        onVerdictsChange,
        onRuntimeChange,
        onPurposeChange,
        onToggleVerdictStat,
        onReset,
    };
    if (!currentWidget) setSidebarWidget(mountWidget(sidebarHost, 'HistorySidebarPanel', props));
    else currentWidget.update(props);
}

export function renderHistorySummaryBar({ summaryBar, shownCount, allCount, totalApi, verdictFilters, runtimeFilter, purposeFilter, onRemoveVerdict, onClearRuntime, onClearPurpose, onReset }) {
    const chips = verdictFilters.map((code) => el('span', { class: 'cn-filter-chip' }, [
        el('span', { text: `${t('Kết quả', 'Verdict')}: ${code}` }),
        el('button', { type: 'button', text: '✕', 'aria-label': t(`Bỏ lọc ${code}`, `Remove ${code} filter`), onclick: () => onRemoveVerdict(code) }),
    ]));
    if (runtimeFilter) {
        chips.push(el('span', { class: 'cn-filter-chip' }, [
            el('span', { text: shortRuntime(runtimeFilter) }),
            el('button', { type: 'button', text: '✕', 'aria-label': t('Bỏ lọc ngôn ngữ', 'Remove language filter'), onclick: onClearRuntime }),
        ]));
    }
    if (purposeFilter) {
        chips.push(el('span', { class: 'cn-filter-chip' }, [
            el('span', { text: purposeFilter === 'submit' ? t('Nộp bài', 'Submit') : t('Chạy thử', 'Run') }),
            el('button', { type: 'button', text: '✕', 'aria-label': t('Bỏ lọc loại chạy', 'Remove run-type filter'), onclick: onClearPurpose }),
        ]));
    }
    summaryBar.replaceChildren(...[
        el('span', { class: 'cn-history-summary-text', text: t(`Hiển thị ${shownCount}/${allCount} bài trên trang · Tổng ${Number.isFinite(totalApi) ? totalApi : allCount} lượt`, `Showing ${shownCount}/${allCount} on page · ${Number.isFinite(totalApi) ? totalApi : allCount} total`) }),
        chips.length ? el('div', { class: 'cn-history-active-chips' }, [...chips, el('button', { type: 'button', class: 'cn-button small', text: t('Xóa hết', 'Clear all'), onclick: onReset })]) : null,
    ].filter(Boolean));
}

export function renderHistoryTable({
    data,
    page,
    listHost,
    summaryBar,
    verdictFilters,
    runtimeFilter,
    purposeFilter,
    selected,
    activeRecordId,
    problemMap,
    problemLabel,
    updateCompareButton,
    onOpenDetail,
    onPageChange,
    onReset,
    onRemoveVerdict,
    onClearRuntime,
    onClearPurpose,
}) {
    const allItems = Array.isArray(data?.items) ? data.items.map(normalizeSubmissionRecord) : [];
    const items = allItems.filter((r) => {
        if (verdictFilters.length > 0 && !verdictFilters.includes(verdictCellKey(r))) return false;
        if (runtimeFilter && r.runtimeId !== runtimeFilter) return false;
        if (purposeFilter && r.purpose !== purposeFilter) return false;
        return true;
    });
    if (!allItems.length) {
        summaryBar.replaceChildren();
        listHost.replaceChildren(empty(t('Bạn chưa có bài nộp', 'No submissions yet'), t('Bắt đầu từ một bài tập trong ngân hàng đề.', 'Start with a problem from the catalog.'), el('a', { class: 'cn-button primary', href: base, text: t('Đi tới kho bài tập', 'Go to the problem catalog') })));
        return;
    }
    renderHistorySummaryBar({ summaryBar, shownCount: items.length, allCount: allItems.length, totalApi: data?.total, verdictFilters, runtimeFilter, purposeFilter, onRemoveVerdict, onClearRuntime, onClearPurpose, onReset });
    if (!items.length) {
        listHost.replaceChildren(empty(t('Không có bài nộp khớp bộ lọc trên trang này', 'No submissions match the filter on this page'), t('Thử xóa bộ lọc kết quả, ngôn ngữ hoặc loại chạy.', 'Clear the verdict, language, or run-type filter.'), button(t('Xóa bộ lọc', 'Clear filters'), onReset, true)));
        return;
    }
    const rows = items.map((r) => {
        const problemId = r.problemId ?? r.pid;
        const detailBtn = button(t('Chi tiết', 'Details'), () => onOpenDetail(r, detailBtn));
        detailBtn.classList.add('small');
        const isPending = !r.verdict && r.lifecycle && !isTerminalLifecycle(r.lifecycle);
        const isInfraFailed = r.lifecycle === 'failed_infra';
        const probInfo = problemMap.get(Number(problemId));
        return el('tr', { 'data-record-id': String(r.recordId), 'data-lifecycle': String(r.lifecycle || ''), class: activeRecordId === r.recordId ? 'is-active' : '' }, [
            el('td', { class: 'cn-sub-check-cell' }, [
                el('input', {
                    type: 'checkbox',
                    checked: selected.has(r.recordId),
                    'aria-label': t(`Chọn bài nộp ${r.recordId} (bài #${problemId}) để so sánh`, `Select submission ${r.recordId} (problem #${problemId}) to compare`),
                    onchange: (ev) => {
                        if (ev.target.checked) {
                            if (selected.size >= 2) { ev.target.checked = false; toast(t('Chỉ chọn được tối đa hai bài nộp để so sánh.', 'Select at most two submissions to compare.')); return; }
                            selected.set(r.recordId, r);
                        } else selected.delete(r.recordId);
                        updateCompareButton();
                    },
                }),
            ]),
            el('td', { class: `cn-sub-verdict-cell ${r.verdict ? `is-${r.verdict}` : isInfraFailed ? 'is-SE' : isPending ? 'is-pending' : ''}`.trim() }, [
                el('div', { class: 'cn-sub-verdict-top' }, [
                    isInfraFailed
                        ? el('span', { class: 'cn-verdict SE', text: t('Lỗi hạ tầng', 'Infrastructure error') })
                        : verdictBadge(r),
                ]),
                el('div', { class: 'cn-sub-verdict-lang', text: shortRuntime(r.runtimeId) }),
            ]),
            el('td', { class: 'cn-sub-problem-cell' }, [
                el('a', { class: 'cn-sub-problem-link', href: `${base}/problems/${problemId}`, text: problemLabel(problemId), onpointerenter: () => prefetchProblem(problemId), onfocus: () => prefetchProblem(problemId) }),
                el('div', { class: 'cn-sub-meta-row' }, [
                    el('span', { class: `cn-sub-purpose ${r.purpose === 'run' ? 'is-run' : 'is-submit'}`, text: r.purpose === 'submit' ? t('Nộp bài', 'Submit') : r.purpose === 'run' ? t('Chạy thử', 'Run') : r.purpose }),
                    probInfo?.difficulty ? difficulty(probInfo.difficulty) : null,
                    el('span', { class: 'cn-sub-time', text: formatDateTime(r.createdAt) }),
                ]),
            ]),
            el('td', { class: 'cn-sub-metrics-cell cn-desktop-only' }, [
                el('div', { class: 'cn-sub-metric-runtime', text: formatRuntime(r.timeMs) }),
                el('div', { class: 'cn-sub-metric-memory', text: formatMemory(r.memoryKiB) }),
            ]),
            el('td', { class: 'cn-sub-action-cell' }, [detailBtn]),
        ]);
    });
    const pageSize = data.pageSize || 20;
    const hasTotal = !data.isArraySource && Number.isFinite(data.total);
    const pages = hasTotal ? Math.max(1, Math.ceil(data.total / pageSize)) : data.hasMore === true ? page + 1 : page;
    listHost.replaceChildren(
        el('div', { class: 'cn-table-wrap cn-submissions-wrap' }, [
            el('table', { class: 'cn-table cn-submissions-table' }, [
                el('thead', {}, [el('tr', {}, [
                    el('th', { scope: 'col', class: 'cn-sub-check-col', text: '' }),
                    el('th', { scope: 'col', text: t('Kết quả / Ngôn ngữ', 'Verdict / Lang') }),
                    el('th', { scope: 'col', text: t('Bài tập & Thời gian', 'Problem & Time') }),
                    el('th', { scope: 'col', class: 'cn-desktop-only cn-sub-metrics-col', text: t('Hiệu năng', 'Metrics') }),
                    el('th', { scope: 'col', class: 'cn-sub-action-col', text: '' }),
                ])]),
                el('tbody', {}, rows),
            ]),
        ]),
        pagination({ page: Math.min(Math.max(1, page), pages), pages, total: hasTotal ? data.total : items.length, onGo: onPageChange }),
    );
}

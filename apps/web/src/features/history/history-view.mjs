import { el, button, pre, empty, difficulty, notice, toast, formatDateTime, verdictBadge, pagination, runOutputBlock, skeleton, uid } from '../../core/ui/dom.mjs';
import { t, getLocale, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { api, base, guardedApi, freshSession, clientState } from '../../core/http/api.mjs';
import { fetchAllProblems, prefetchProblem } from '../../core/http/catalog-cache.mjs';
import { renderProfileStrip } from '../../components/profile-strip.mjs';
import { mountAntdWidget } from '../../components/antd-bridge.mjs';

// Read-only Monaco in the detail drawer uses the same host-injected lazy loader
// pattern as the workspace (replicated locally to avoid cross-worker coupling).
const MONACO_LANGUAGES = {
    cpp: 'cpp',
    python: 'python',
    java: 'java',
    javascript: 'javascript',
    postgresql: 'sql',
    mysql: 'sql',
    sysdesign_sim: 'json',
};

const SHORT_RUNTIME_LABELS = {
    cpp: 'C++',
    python: 'Python',
    java: 'Java',
    javascript: 'JS',
    postgresql: 'PostgreSQL',
    mysql: 'MySQL',
    sysdesign_sim: 'SysDesign',
    pattern_ts: 'TS Pattern',
};

const VERDICT_ORDER = ['AC', 'WA', 'TLE', 'MLE', 'OLE', 'RE', 'CE', 'SE'];
const DIFF_ROW_CAP = 400;

function prefersReducedMotion() {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function verdictTone(code) {
    if (code === 'AC') return 'ok';
    if (['WA', 'RE', 'CE', 'SE'].includes(code)) return 'danger';
    if (['TLE', 'MLE', 'OLE'].includes(code)) return 'warn';
    if (['queued', 'running', 'compiling', 'judging'].includes(code)) return 'accent';
    return 'muted';
}

function verdictLabel(code) {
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

function verdictCellKey(record) {
    const r = record || {};
    const ungraded =
        r.purpose === 'run' && r.runKind === 'custom' && r.verdict == null && r.executionStatus === 'completed';
    if (ungraded) return 'OTHER';
    if (r.verdict) return r.verdict;
    return 'OTHER';
}

function formatRuntime(ms) {
    return Number.isFinite(ms) ? `${ms.toFixed(1)} ms` : '—';
}

function formatMemory(kib) {
    if (!Number.isFinite(kib)) return '—';
    if (kib >= 1024) return `${(kib / 1024).toFixed(1)} MB`;
    return `${Math.round(kib)} KiB`;
}

function shortRuntime(runtimeId) {
    return SHORT_RUNTIME_LABELS[runtimeId] || RUNTIME_LABELS[runtimeId] || runtimeId || '—';
}

/**
 * Small local line diff (LCS) for "So sánh" — duplicated on purpose instead of
 * importing a phase-03 component to avoid cross-worker coupling. Pure: no DOM.
 */
function diffLines(aText, bText) {
    const a = String(aText ?? '').split('\n');
    const b = String(bText ?? '').split('\n');
    const LIMIT = 800;
    if (a.length * b.length > LIMIT * LIMIT) {
        return { truncated: true, rows: [] };
    }
    const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const rows = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            rows.push({ mark: ' ', text: a[i], aLine: i + 1, bLine: j + 1 });
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            rows.push({ mark: '-', text: a[i], aLine: i + 1, bLine: null });
            i++;
        } else {
            rows.push({ mark: '+', text: b[j], aLine: null, bLine: j + 1 });
            j++;
        }
    }
    while (i < a.length) rows.push({ mark: '-', text: a[i], aLine: i + 1, bLine: null }), i++;
    while (j < b.length) rows.push({ mark: '+', text: b[j], aLine: null, bLine: j + 1 }), j++;
    return { truncated: false, rows };
}

export async function renderHistoryView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    let requestSeq = 0;
    let activeController = null;
    let detailSeq = 0;
    let detailController = null;
    let compareSeq = 0;
    let compareController = null;
    let monacoEditor = null;
    let stripHandle = null;
    let sidebarWidget = null;
    let disposed = false;
    const live = () => !disposed && routeActive();

    async function fetchSubmission(recordId, signal) {
        await freshSession(main);
        if (signal?.aborted || !live()) {
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        return api(`/submissions/${recordId}`, undefined, { signal });
    }

    const root = el('section', { class: 'cn-history-section' });
    const toolbar = el('div', { class: 'cn-history-head-actions' });
    const summaryBar = el('div', { class: 'cn-history-summary-bar' });
    const listHost = el('div');
    const detail = el('div', { class: 'cn-history-detail' });
    const sidebarHost = el('aside', {
        class: 'cn-history-sidebar',
        'aria-label': t('Bộ lọc và thống kê bài nộp', 'Submission filters and statistics'),
    });
    const mainCol = el('div', { class: 'cn-history-main' }, [summaryBar, listHost, detail]);
    const workbench = el('div', { class: 'cn-history-workbench' }, [mainCol, sidebarHost]);

    root.append(
        el('div', { class: 'cn-page-head cn-history-page-head' }, [
            el('div', { class: 'cn-history-page-title' }, [
                el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
                el('p', {
                    class: 'cn-page-sub',
                    text: t(
                        'Lọc đa tiêu chí, xem kết quả nhanh, so sánh diff và chạy lại mã nguồn tức thì.',
                        'Filter by status and language, scan verdicts, diff code, and re-run instantly.',
                    ),
                }),
            ]),
            toolbar,
        ]),
        workbench,
    );
    main.replaceChildren(root);

    const params = new URLSearchParams(location.search);
    const selected = new Map(); // recordId -> row item, for "So sánh" (max 2)
    const problemMap = new Map(); // problemId -> { title, difficulty, mode }
    let verdictFilters = [];
    let runtimeFilter = '';
    let purposeFilter = '';
    let lastLoadedData = null;
    let lastLoadedPage = 1;
    let activeRecordId = null;

    function disposeMonaco() {
        try {
            monacoEditor?.dispose();
        } catch {}
        monacoEditor = null;
    }

    function scrollToDetail() {
        detail.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    }

    function problemLabel(problemId) {
        const info = problemMap.get(Number(problemId));
        if (!info?.title) return `#${problemId}`;
        return `#${problemId} · ${displayProblemTitle(info.title, getLocale())}`;
    }

    function hasActiveFilters() {
        return Boolean(
            params.get('problemId') ||
                verdictFilters.length > 0 ||
                runtimeFilter ||
                purposeFilter,
        );
    }

    function resetAllFilters() {
        verdictFilters = [];
        runtimeFilter = '';
        purposeFilter = '';
        const hadProblemFilter = params.has('problemId');
        if (hadProblemFilter) {
            params.delete('problemId');
            params.set('page', '1');
            load({ push: true });
            return;
        }
        renderToolbar();
        renderSidebar(lastLoadedData);
        renderList(lastLoadedData, lastLoadedPage);
    }

    function applyProblemQuery(rawValue) {
        const cleaned = String(rawValue || '').replace(/^#/, '').trim();
        if (!cleaned) {
            if (params.has('problemId')) {
                params.delete('problemId');
                params.set('page', '1');
                load({ push: true });
            }
            return;
        }
        const parsed = Number.parseInt(cleaned, 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1) {
            toast(t('Mã bài tập phải là số nguyên dương (VD: 8).', 'Problem ID must be a positive integer (e.g. 8).'), {
                kind: 'error',
            });
            return;
        }
        params.set('problemId', String(parsed));
        params.set('page', '1');
        load({ push: true });
    }

    async function loadCatalogTitles() {
        try {
            const items = await fetchAllProblems();
            if (!live() || !Array.isArray(items)) return;
            for (const item of items) {
                problemMap.set(Number(item.problemId), {
                    title: item.title,
                    difficulty: item.difficulty,
                    mode: item.mode,
                });
            }
            if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage);
        } catch {
            // Non-blocking enrichment: bare #id links remain intact if catalog fetch fails.
        }
    }

    async function load({ push = false } = {}) {
        if (!live()) return;
        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;

        selected.clear();
        compareSeq++;
        compareController?.abort();
        compareController = null;
        const page = Math.max(1, Number(params.get('page')) || 1);
        const problemId = params.get('problemId') || '';
        const qs = params.toString();
        history[push ? 'pushState' : 'replaceState'](null, '', qs ? `${base}/history?${qs}` : `${base}/history`);

        renderToolbar();
        listHost.setAttribute('aria-busy', 'true');
        listHost.replaceChildren(skeleton('table'));
        try {
            const apiParams = new URLSearchParams();
            if (problemId) apiParams.set('problemId', problemId);
            apiParams.set('page', String(page));
            let data = await api(`/submissions?${apiParams}`, undefined, { signal: controller.signal });
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            let displayPage = page;
            if (Number.isFinite(data.total)) {
                const pageSize = data.pageSize || 20;
                const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
                const responsePage = Math.max(1, Number(data.page) || page);
                if (page > lastPage || responsePage > lastPage) {
                    const target = lastPage;
                    displayPage = target;
                    if (params.get('page') !== String(target)) {
                        params.set('page', String(target));
                        const clampQs = params.toString();
                        history.replaceState(null, '', clampQs ? `${base}/history?${clampQs}` : `${base}/history`);
                    }
                    if (page !== target) {
                        const retryParams = new URLSearchParams(apiParams);
                        retryParams.set('page', String(target));
                        data = await api(`/submissions?${retryParams}`, undefined, { signal: controller.signal });
                        if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
                    }
                }
            }
            listHost.removeAttribute('aria-busy');
            lastLoadedData = data;
            lastLoadedPage = displayPage;
            renderSidebar(data);
            renderList(data, displayPage);
        } catch (e) {
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            listHost.removeAttribute('aria-busy');
            workbench.classList.add('is-empty');
            summaryBar.replaceChildren();
            listHost.replaceChildren(
                empty(t('Không tải được lịch sử', 'Could not load submissions'), errorMessage(e)),
                el('p', { class: 'cn-empty-cta' }, [button(t('Thử lại', 'Retry'), () => load())]),
            );
        }
    }

    function updateCompareButton() {
        const compareBtn = toolbar.querySelector('#cn-history-compare');
        if (!compareBtn) return;
        compareBtn.disabled = selected.size !== 2;
        compareBtn.textContent = selected.size > 0
            ? `${t('So sánh', 'Compare')} (${selected.size}/2)`
            : t('So sánh', 'Compare');
    }

    function renderToolbar() {
        const problemId = params.get('problemId') || '';
        const compareBtn = button(
            selected.size > 0 ? `${t('So sánh', 'Compare')} (${selected.size}/2)` : t('So sánh', 'Compare'),
            () => compareSelected(),
        );
        compareBtn.disabled = selected.size !== 2;
        compareBtn.id = 'cn-history-compare';
        toolbar.replaceChildren(
            ...[
                problemId
                    ? el('span', { class: 'cn-filter-chip' }, [
                          el('span', { text: `${t('Bài', 'Problem')} #${problemId}` }),
                          el('button', {
                              type: 'button',
                              text: '✕',
                              'aria-label': t('Bỏ lọc theo bài này', 'Clear problem filter'),
                              onclick: () => {
                                  params.delete('problemId');
                                  params.set('page', '1');
                                  selected.clear();
                                  load({ push: true });
                              },
                          }),
                      ])
                    : null,
                compareBtn,
            ].filter(Boolean),
        );
    }

    function renderSidebar(data) {
        const items = Array.isArray(data?.items) ? data.items : [];
        const problemId = params.get('problemId') || '';
        if (!items.length && !problemId) {
            workbench.classList.add('is-empty');
            sidebarWidget?.dispose();
            sidebarWidget = null;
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

        const orderedCodes = [
            ...VERDICT_ORDER.filter((c) => verdictCounts.has(c)),
            ...(verdictCounts.has('OTHER') ? ['OTHER'] : []),
        ];
        const stats = orderedCodes.map((code) => ({
            code,
            label: verdictLabel(code),
            count: verdictCounts.get(code) || 0,
            tone: verdictTone(code),
        }));
        const props = {
            locale: getLocale(),
            problemQuery: problemId,
            verdictValues: verdictFilters,
            runtimeValue: runtimeFilter,
            purposeValue: purposeFilter,
            verdictOptions: orderedCodes.map((code) => ({
                value: code,
                label: `${code} (${verdictCounts.get(code)})`,
            })),
            runtimeOptions: [...runtimeCounts.entries()].map(([id, count]) => ({
                value: id,
                label: `${RUNTIME_LABELS[id] || id} (${count})`,
            })),
            purposeOptions: [
                { value: '', label: t('Tất cả', 'All') },
                { value: 'submit', label: t('Nộp bài', 'Submit') },
                { value: 'run', label: t('Chạy thử', 'Run') },
            ],
            stats,
            totalCount: items.length,
            acCount: verdictCounts.get('AC') || 0,
            hasActiveFilters: hasActiveFilters(),
            onProblemQuerySubmit: applyProblemQuery,
            onVerdictsChange: (vals) => {
                verdictFilters = vals;
                renderSidebar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
            onRuntimeChange: (val) => {
                runtimeFilter = val;
                renderSidebar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
            onPurposeChange: (val) => {
                purposeFilter = val;
                renderSidebar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
            onToggleVerdictStat: (code) => {
                if (verdictFilters.includes(code)) {
                    verdictFilters = verdictFilters.filter((c) => c !== code);
                } else {
                    verdictFilters = [...verdictFilters, code];
                }
                renderSidebar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
            onReset: resetAllFilters,
        };
        if (!sidebarWidget) {
            sidebarWidget = mountAntdWidget(sidebarHost, 'HistorySidebarPanel', props);
        } else {
            sidebarWidget.update(props);
        }
    }

    function renderSummaryBar(shownCount, allCount, totalApi) {
        const chips = [];
        for (const code of verdictFilters) {
            chips.push(
                el('span', { class: 'cn-filter-chip' }, [
                    el('span', { text: `${t('Kết quả', 'Verdict')}: ${code}` }),
                    el('button', {
                        type: 'button',
                        text: '✕',
                        'aria-label': t(`Bỏ lọc ${code}`, `Remove ${code} filter`),
                        onclick: () => {
                            verdictFilters = verdictFilters.filter((c) => c !== code);
                            renderSidebar(lastLoadedData);
                            renderList(lastLoadedData, lastLoadedPage);
                        },
                    }),
                ]),
            );
        }
        if (runtimeFilter) {
            chips.push(
                el('span', { class: 'cn-filter-chip' }, [
                    el('span', { text: shortRuntime(runtimeFilter) }),
                    el('button', {
                        type: 'button',
                        text: '✕',
                        'aria-label': t('Bỏ lọc ngôn ngữ', 'Remove language filter'),
                        onclick: () => {
                            runtimeFilter = '';
                            renderSidebar(lastLoadedData);
                            renderList(lastLoadedData, lastLoadedPage);
                        },
                    }),
                ]),
            );
        }
        if (purposeFilter) {
            chips.push(
                el('span', { class: 'cn-filter-chip' }, [
                    el('span', { text: purposeFilter === 'submit' ? t('Nộp bài', 'Submit') : t('Chạy thử', 'Run') }),
                    el('button', {
                        type: 'button',
                        text: '✕',
                        'aria-label': t('Bỏ lọc loại chạy', 'Remove run-type filter'),
                        onclick: () => {
                            purposeFilter = '';
                            renderSidebar(lastLoadedData);
                            renderList(lastLoadedData, lastLoadedPage);
                        },
                    }),
                ]),
            );
        }
        const totalLabel = Number.isFinite(totalApi) ? totalApi : allCount;
        summaryBar.replaceChildren(
            ...[
                el('span', {
                    class: 'cn-history-summary-text',
                    text: t(
                        `Hiển thị ${shownCount}/${allCount} bài trên trang · Tổng ${totalLabel} lượt`,
                        `Showing ${shownCount}/${allCount} on page · ${totalLabel} total`,
                    ),
                }),
                chips.length
                    ? el('div', { class: 'cn-history-active-chips' }, [
                          ...chips,
                          el('button', {
                              type: 'button',
                              class: 'cn-button small',
                              text: t('Xóa hết', 'Clear all'),
                              onclick: resetAllFilters,
                          }),
                      ])
                    : null,
            ].filter(Boolean),
        );
    }

    function renderList(data, page) {
        const allItems = Array.isArray(data?.items) ? data.items : [];
        const items = allItems.filter((r) => {
            if (verdictFilters.length > 0 && !verdictFilters.includes(verdictCellKey(r))) return false;
            if (runtimeFilter && r.runtimeId !== runtimeFilter) return false;
            if (purposeFilter && r.purpose !== purposeFilter) return false;
            return true;
        });

        if (!allItems.length) {
            summaryBar.replaceChildren();
            listHost.replaceChildren(
                empty(
                    t('Bạn chưa có bài nộp', 'No submissions yet'),
                    t(
                        'Bắt đầu từ một bài tập trong ngân hàng đề.',
                        'Start with a problem from the catalog.',
                    ),
                    el('a', {
                        class: 'cn-button primary',
                        href: base,
                        text: t('Đi tới kho bài tập', 'Go to the problem catalog'),
                    }),
                ),
            );
            return;
        }

        renderSummaryBar(items.length, allItems.length, data?.total);

        if (!items.length) {
            listHost.replaceChildren(
                empty(
                    t('Không có bài nộp khớp bộ lọc trên trang này', 'No submissions match the filter on this page'),
                    t('Thử xóa bộ lọc kết quả, ngôn ngữ hoặc loại chạy.', 'Clear the verdict, language, or run-type filter.'),
                    button(t('Xóa bộ lọc', 'Clear filters'), resetAllFilters, true),
                ),
            );
            return;
        }

        const rows = items.map((r) => {
            const detailBtn = button(t('Chi tiết', 'Details'), () => openDetail(r, detailBtn));
            detailBtn.classList.add('small');
            const isPending = !r.verdict && r.lifecycle && !['finished', 'canceled'].includes(r.lifecycle);
            const verdictClass = r.verdict ? `is-${r.verdict}` : isPending ? 'is-pending' : '';
            const probInfo = problemMap.get(Number(r.problemId));
            const probLink = el('a', {
                class: 'cn-sub-problem-link',
                href: `${base}/problems/${r.problemId}`,
                text: problemLabel(r.problemId),
                onpointerenter: () => prefetchProblem(r.problemId),
                onfocus: () => prefetchProblem(r.problemId),
            });
            const purposeText =
                r.purpose === 'submit'
                    ? t('Nộp bài', 'Submit')
                    : r.purpose === 'run'
                      ? t('Chạy thử', 'Run')
                      : r.purpose;

            const tr = el(
                'tr',
                {
                    'data-record-id': String(r.recordId),
                    class: activeRecordId === r.recordId ? 'is-active' : '',
                },
                [
                    el('td', { class: 'cn-sub-check-cell' }, [
                        el('input', {
                            type: 'checkbox',
                            checked: selected.has(r.recordId),
                            'aria-label': t(
                                `Chọn bài nộp ${r.recordId} (bài #${r.problemId}) để so sánh`,
                                `Select submission ${r.recordId} (problem #${r.problemId}) to compare`,
                            ),
                            onchange: (ev) => {
                                if (ev.target.checked) {
                                    if (selected.size >= 2) {
                                        ev.target.checked = false;
                                        toast(
                                            t('Chỉ chọn được tối đa hai bài nộp để so sánh.', 'Select at most two submissions to compare.'),
                                        );
                                        return;
                                    }
                                    selected.set(r.recordId, r);
                                } else {
                                    selected.delete(r.recordId);
                                }
                                updateCompareButton();
                            },
                        }),
                    ]),
                    el('td', { class: `cn-sub-verdict-cell ${verdictClass}`.trim() }, [
                        el('div', { class: 'cn-sub-verdict-top' }, [verdictBadge(r)]),
                        el('div', {
                            class: 'cn-sub-verdict-lang',
                            text: shortRuntime(r.runtimeId),
                        }),
                    ]),
                    el('td', { class: 'cn-sub-problem-cell' }, [
                        probLink,
                        el('div', { class: 'cn-sub-meta-row' }, [
                            el('span', { class: `cn-sub-purpose ${r.purpose === 'run' ? 'is-run' : 'is-submit'}`, text: purposeText }),
                            probInfo?.difficulty ? difficulty(probInfo.difficulty) : null,
                            el('span', { class: 'cn-sub-time', text: formatDateTime(r.createdAt) }),
                        ]),
                    ]),
                    el('td', { class: 'cn-sub-metrics-cell cn-desktop-only' }, [
                        el('div', { class: 'cn-sub-metric-runtime', text: formatRuntime(r.timeMs) }),
                        el('div', { class: 'cn-sub-metric-memory', text: formatMemory(r.memoryKiB) }),
                    ]),
                    el('td', { class: 'cn-sub-action-cell' }, [detailBtn]),
                ],
            );
            return tr;
        });

        const pageSize = data.pageSize || 20;
        const hasTotal = Number.isFinite(data.total);
        const hasMore = data.hasMore ?? items.length >= pageSize;
        const pages = hasTotal ? Math.max(1, Math.ceil(data.total / pageSize)) : hasMore ? page + 1 : page;
        const safePage = Math.min(Math.max(1, page), pages);

        const table = el('div', { class: 'cn-table-wrap cn-submissions-wrap' }, [
            el('table', { class: 'cn-table cn-submissions-table' }, [
                el('thead', {}, [
                    el('tr', {}, [
                        el('th', { scope: 'col', class: 'cn-sub-check-col', text: '' }),
                        el('th', { scope: 'col', text: t('Kết quả / Ngôn ngữ', 'Verdict / Lang') }),
                        el('th', { scope: 'col', text: t('Bài tập & Thời gian', 'Problem & Time') }),
                        el('th', { scope: 'col', class: 'cn-desktop-only cn-sub-metrics-col', text: t('Hiệu năng', 'Metrics') }),
                        el('th', { scope: 'col', class: 'cn-sub-action-col', text: '' }),
                    ]),
                ]),
                el('tbody', {}, rows),
            ]),
        ]);

        listHost.replaceChildren(
            table,
            pagination({
                page: safePage,
                pages,
                total: hasTotal ? data.total : items.length,
                onGo: (nextPage) => {
                    params.set('page', String(nextPage));
                    load({ push: true });
                },
            }),
        );
    }

    async function openDetail(r, trigger) {
        if (!live()) return;
        const requestId = ++detailSeq;
        detailController?.abort();
        const controller = new AbortController();
        detailController = controller;
        if (trigger) {
            trigger.disabled = true;
            trigger.setAttribute('aria-busy', 'true');
        }
        try {
            const full = await fetchSubmission(r.recordId, controller.signal);
            if (requestId !== detailSeq || controller.signal.aborted || !live()) return;
            if (clientState.sessionInvalid) return;
            activeRecordId = full.recordId;
            if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage);
            renderDetail(full);
        } catch (e) {
            if (
                requestId !== detailSeq ||
                controller.signal.aborted ||
                e?.name === 'AbortError' ||
                !live() ||
                clientState.sessionInvalid
            ) {
                return;
            }
            notice(errorMessage(e), true);
        } finally {
            if (detailController === controller) detailController = null;
            if (trigger?.isConnected) {
                trigger.disabled = false;
                trigger.removeAttribute('aria-busy');
            }
        }
    }

    function renderDetail(full) {
        disposeMonaco();
        const hasSource = typeof full.source === 'string';
        const sourceText = hasSource ? full.source : '';
        const lineCount = hasSource ? sourceText.split('\n').length : 0;
        const sourceUnavailableId = uid('cn-source-unavailable');
        const sourcePre = hasSource ? pre(sourceText) : null;
        const sourceUnavailable = hasSource
            ? null
            : el('div', { id: sourceUnavailableId, class: 'cn-notice', role: 'status' }, [
                  el('span', {
                      class: 'cn-notice-text',
                      text: t(
                          'Bạn không có quyền xem mã nguồn bài nộp này. Không thể sao chép hoặc chạy lại.',
                          'You do not have permission to view this submission’s source. Copy and re-run are disabled.',
                      ),
                  }),
              ]);
        const monacoHost = el('div', { class: 'cn-monaco', hidden: true });
        const customDetail = [];
        if (full.purpose === 'run' && full.runKind === 'custom') {
            if (Object.hasOwn(full, 'customInput')) {
                customDetail.push(
                    el('h3', { text: t('Dữ liệu đã chạy', 'Executed input') }),
                    pre(full.customInput),
                );
            }
            if (full.executionStatus === 'completed') {
                customDetail.push(
                    el('p', {
                        text: t(
                            'Đã chạy — chưa kiểm tra đúng/sai',
                            'Completed — correctness not checked',
                        ),
                    }),
                );
            }
            customDetail.push(runOutputBlock(full.runOutput));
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

        const rerunBtn = button(t('Chạy lại', 'Re-run'), () => rerun(full, rerunBtn));
        rerunBtn.classList.add('small');
        rerunBtn.disabled = !hasSource;
        if (!hasSource) rerunBtn.setAttribute('aria-describedby', sourceUnavailableId);

        const closeBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            text: t('Đóng', 'Close'),
            onclick: () => {
                disposeMonaco();
                activeRecordId = null;
                detail.replaceChildren();
                if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage);
            },
        });

        const detailHeading = el('h2', {
            tabindex: '-1',
            text: t('Mã nguồn đã nộp', 'Submitted source'),
        });

        const tone = verdictTone(verdictCellKey(full));
        detail.replaceChildren(
            el('section', { class: `cn-history-inspector is-${tone}` }, [
                el('div', { class: 'cn-history-inspector-head' }, [
                    el('div', { class: 'cn-history-inspector-title' }, [
                        detailHeading,
                        el('p', {
                            class: 'cn-result-meta',
                            text: `${problemLabel(full.problemId)} · ${full.recordId.slice(0, 12)} · ${full.revisionId}`,
                        }),
                    ]),
                    el('div', { class: 'cn-history-detail-actions' }, [
                        verdictBadge(full),
                        el('a', {
                            class: 'cn-button small',
                            href: `${base}/problems/${full.problemId}`,
                            text: t('Mở đề bài', 'Open problem'),
                        }),
                        copyBtn,
                        rerunBtn,
                        closeBtn,
                    ]),
                ]),
                el('div', { class: 'cn-history-inspector-kpis' }, [
                    el('div', { class: 'cn-history-kpi' }, [
                        el('span', { class: 'cn-history-kpi-label', text: t('Thời gian chạy', 'Runtime') }),
                        el('strong', { text: formatRuntime(full.timeMs) }),
                    ]),
                    el('div', { class: 'cn-history-kpi' }, [
                        el('span', { class: 'cn-history-kpi-label', text: t('Bộ nhớ', 'Memory') }),
                        el('strong', { text: formatMemory(full.memoryKiB) }),
                    ]),
                    el('div', { class: 'cn-history-kpi' }, [
                        el('span', { class: 'cn-history-kpi-label', text: t('Ngôn ngữ', 'Language') }),
                        el('strong', { text: RUNTIME_LABELS[full.runtimeId] || full.runtimeId }),
                    ]),
                    el('div', { class: 'cn-history-kpi' }, [
                        el('span', { class: 'cn-history-kpi-label', text: t('Thời điểm nộp', 'Submitted at') }),
                        el('strong', { text: formatDateTime(full.createdAt) }),
                    ]),
                ]),
                hasSource
                    ? el('div', { class: 'cn-code-frame' }, [
                          el('div', { class: 'cn-code-frame-head' }, [
                              el('span', { text: RUNTIME_LABELS[full.runtimeId] || full.runtimeId }),
                              el('span', {
                                  text: t(`${lineCount} dòng`, `${lineCount} lines`),
                              }),
                          ]),
                          monacoHost,
                          sourcePre,
                      ])
                    : sourceUnavailable,
                ...customDetail,
            ]),
        );
        if (hasSource) loadMonacoReadOnly(monacoHost, sourceText, full.runtimeId, sourcePre);
        scrollToDetail();
        detailHeading.focus({ preventScroll: true });
    }

    async function loadMonacoReadOnly(host, value, runtimeId, fallbackPre) {
        if (!window.HydroExports?.loadMonaco) return;
        try {
            const { monaco } = await window.HydroExports.loadMonaco([]);
            if (!host.isConnected) return;
            host.hidden = false;
            fallbackPre.hidden = true;
            monacoEditor = monaco.editor.create(host, {
                value,
                language: MONACO_LANGUAGES[runtimeId] || 'plaintext',
                readOnly: true,
                automaticLayout: true,
                minimap: { enabled: false },
                fontSize: 13,
                scrollBeyondLastLine: false,
                theme: document.querySelector('#codenavi')?.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
            });
        } catch {
            host.hidden = true;
            fallbackPre.hidden = false;
        }
    }

    async function rerun(full, btn) {
        const hasSource = typeof full.source === 'string';
        if (!hasSource) {
            if (live()) {
                notice(
                    t(
                        'Không thể chạy lại vì mã nguồn không khả dụng.',
                        'Cannot re-run because the source is unavailable.',
                    ),
                    true,
                );
            }
            if (btn) btn.disabled = true;
            return;
        }
        if (btn) btn.disabled = true;
        try {
            const body = {
                problemId: full.problemId,
                revisionId: full.revisionId,
                runtimeId: full.runtimeId,
                source: full.source,
                idempotencyKey: uid(''),
            };
            if (full.purpose === 'run' && full.runKind === 'custom' && Object.hasOwn(full, 'customInput')) {
                body.input = full.customInput;
            }
            const path = full.purpose === 'run' ? '/runs' : '/submissions';
            await guardedApi(main, path, body);
            if (clientState.sessionInvalid || !live()) return;
            toast(
                t(
                    'Đã gửi lại bài này — bản ghi mới sẽ xuất hiện đầu danh sách.',
                    'Re-submitted — the new record will appear at the top of the list.',
                ),
            );
            await load();
        } catch (e) {
            if (!live()) return;
            notice(errorMessage(e), true);
        } finally {
            if (btn) btn.disabled = !hasSource;
        }
    }

    async function compareSelected() {
        const picks = [...selected.values()];
        if (picks.length !== 2) return;
        if (!live()) return;
        const [a, b] = picks;
        const requestId = ++compareSeq;
        compareController?.abort();
        const controller = new AbortController();
        compareController = controller;
        const compareBtn = toolbar.querySelector('#cn-history-compare');
        if (compareBtn) {
            compareBtn.disabled = true;
            compareBtn.setAttribute('aria-busy', 'true');
        }
        const restoreCompareBtn = () => {
            if (!compareBtn?.isConnected) return;
            updateCompareButton();
            compareBtn.removeAttribute('aria-busy');
        };
        try {
            const [fullA, fullB] = await Promise.all([
                fetchSubmission(a.recordId, controller.signal),
                fetchSubmission(b.recordId, controller.signal),
            ]);
            if (requestId !== compareSeq || controller.signal.aborted || !live()) return;
            if (clientState.sessionInvalid) return;
            if (fullA.problemId !== fullB.problemId) {
                notice(
                    t(
                        'Chỉ so sánh được hai bài nộp của cùng một bài tập.',
                        'Only two submissions of the same problem can be compared.',
                    ),
                    true,
                );
                return;
            }
            renderDiff(fullA, fullB);
        } catch (e) {
            if (
                requestId !== compareSeq ||
                controller.signal.aborted ||
                e?.name === 'AbortError' ||
                !live() ||
                clientState.sessionInvalid
            ) {
                return;
            }
            notice(errorMessage(e), true);
        } finally {
            if (compareController === controller) compareController = null;
            if (requestId === compareSeq) restoreCompareBtn();
        }
    }

    function renderDiff(a, b) {
        disposeMonaco();
        const { rows, truncated } = diffLines(a.source || '', b.source || '');
        const shown = truncated ? [] : rows.slice(0, DIFF_ROW_CAP);
        const addedCount = truncated ? 0 : rows.filter((r) => r.mark === '+').length;
        const removedCount = truncated ? 0 : rows.filter((r) => r.mark === '-').length;
        const markLabel = (mark) =>
            mark === '+'
                ? t('Thêm', 'Added')
                : mark === '-'
                  ? t('Xóa', 'Removed')
                  : t('Không đổi', 'Unchanged');
        detail.replaceChildren(
            el('section', { class: 'cn-history-inspector' }, [
                el('div', { class: 'cn-history-inspector-head' }, [
                    el('div', { class: 'cn-history-inspector-title' }, [
                        el('h2', { text: t('So sánh mã nguồn', 'Source diff') }),
                        el('p', {
                            class: 'cn-result-meta',
                            text: `${problemLabel(a.problemId)} · ${a.recordId.slice(0, 8)} → ${b.recordId.slice(0, 8)}`,
                        }),
                    ]),
                    !truncated
                        ? el('div', { class: 'cn-history-diff-stats' }, [
                              el('span', { class: 'cn-diff-stat is-add', text: `+${addedCount}` }),
                              el('span', { class: 'cn-diff-stat is-del', text: `-${removedCount}` }),
                          ])
                        : null,
                ]),
                el('div', { class: 'cn-history-diff-legend' }, [
                    el('div', { class: 'cn-history-diff-pick' }, [
                        verdictBadge(a),
                        el('span', { text: `${shortRuntime(a.runtimeId)} · ${formatRuntime(a.timeMs)} · ${formatMemory(a.memoryKiB)}` }),
                    ]),
                    el('span', { text: '→', 'aria-hidden': 'true' }),
                    el('div', { class: 'cn-history-diff-pick' }, [
                        verdictBadge(b),
                        el('span', { text: `${shortRuntime(b.runtimeId)} · ${formatRuntime(b.timeMs)} · ${formatMemory(b.memoryKiB)}` }),
                    ]),
                ]),
                truncated
                    ? el('div', { class: 'cn-notice', role: 'status' }, [
                          el('span', {
                              class: 'cn-notice-text',
                              text: t(
                                  'Mã nguồn quá lớn để tính khác biệt. Hãy so sánh thủ công hoặc giảm kích thước tệp.',
                                  'This source is too large to diff. Compare manually or reduce the file size.',
                              ),
                          }),
                      ])
                    : el('div', { class: 'cn-code-frame' }, [
                          el('div', { class: 'cn-pre' }, [
                              ...shown.map((row) => {
                                  const markClass = row.mark === '+' ? 'is-add' : row.mark === '-' ? 'is-del' : 'is-same';
                                  return el('div', { class: `cn-diff-line ${markClass}` }, [
                                      el('span', {
                                          class: 'cn-sr-only',
                                          text: `${markLabel(row.mark)}: `,
                                      }),
                                      el('span', {
                                          class: 'cn-diff-ln',
                                          text: row.aLine != null ? String(row.aLine) : '',
                                          'aria-hidden': 'true',
                                      }),
                                      el('span', {
                                          class: 'cn-diff-ln',
                                          text: row.bLine != null ? String(row.bLine) : '',
                                          'aria-hidden': 'true',
                                      }),
                                      el('span', {
                                          text: row.mark === ' ' ? '  ' : `${row.mark} `,
                                          'aria-hidden': 'true',
                                      }),
                                      el('span', { text: row.text || ' ' }),
                                  ]);
                              }),
                          ]),
                      ]),
                !truncated && rows.length > shown.length
                    ? el('p', {
                          class: 'cn-result-meta',
                          text: t(
                              `Diff hiển thị ${shown.length}/${rows.length} dòng.`,
                              `Showing ${shown.length}/${rows.length} diff lines.`,
                          ),
                      })
                    : null,
            ]),
        );
        scrollToDetail();
    }

    const view = {
        dispose() {
            if (disposed) return;
            disposed = true;
            requestSeq++;
            activeController?.abort();
            detailSeq++;
            detailController?.abort();
            detailController = null;
            compareSeq++;
            compareController?.abort();
            compareController = null;
            disposeMonaco();
            sidebarWidget?.dispose();
            sidebarWidget = null;
            stripHandle?.dispose();
            stripHandle = null;
        },
    };

    if (!clientState.session?.user) {
        root.replaceChildren(
            el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
            empty(
                t('Đăng nhập để xem bài nộp', 'Sign in to view submissions'),
                t(
                    'Lịch sử và mã nguồn chỉ hiển thị theo quyền tài khoản.',
                    'Submission history and source are protected by account permissions.',
                ),
            ),
            el('p', { class: 'cn-empty-cta' }, [
                el('a', { class: 'cn-button', href: base, text: t('Về kho bài tập', 'Back to the problem catalog') }),
            ]),
        );
        return view;
    }

    const stripHost = el('div', { class: 'cn-profile-strip-host' });
    root.insertBefore(stripHost, workbench);
    stripHandle = renderProfileStrip(stripHost, { signal: ctx?.signal });

    loadCatalogTitles();
    await load();
    return view;
}

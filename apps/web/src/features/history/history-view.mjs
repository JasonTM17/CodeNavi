import { el, button, pre, empty, showTable, notice, toast, formatDateTime, verdictBadge, pagination, runOutputBlock, skeleton, uid } from '../../core/ui/dom.mjs';
import { t, getLocale, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, guardedApi, freshSession, clientState } from '../../core/http/api.mjs';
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

const DIFF_ROW_CAP = 400;

function prefersReducedMotion() {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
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
        // Too large to diff meaningfully: do not fabricate an all-deleted /
        // all-added pairing. Callers surface an explicit "too large" notice.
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

    // S2-style guard: last-issued load wins; dispose() aborts in-flight work.
    let requestSeq = 0;
    let activeController = null;
    let detailSeq = 0;
    let detailController = null;
    let compareSeq = 0;
    let compareController = null;
    let monacoEditor = null;
    let stripHandle = null;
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
    const toolbar = el('div', { class: 'cn-filters' });
    const verdictFilterBar = el('div', { class: 'cn-history-filters' });
    const listHost = el('div');
    const detail = el('div', { class: 'cn-history-detail' });
    root.append(
        el('div', { class: 'cn-page-head' }, [
            el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
            el('p', {
                class: 'cn-page-sub',
                text: t(
                    'Theo dõi kết quả chạy, so sánh diff giữa các lần nộp và chạy lại mã nguồn nhanh chóng.',
                    'Inspect verdicts, diff code across submissions, and re-run solutions instantly.',
                ),
            }),
        ]),
        toolbar,
        verdictFilterBar,
        listHost,
        detail,
    );
    main.replaceChildren(root);

    const params = new URLSearchParams(location.search);
    const selected = new Map(); // recordId -> row item, for "So sánh" (max 2)
    let verdictFilter = '';
    let purposeFilter = '';
    let lastLoadedData = null;
    let lastLoadedPage = 1;
    let filterWidget = null;

    function disposeMonaco() {
        try {
            monacoEditor?.dispose();
        } catch {}
        monacoEditor = null;
    }

    function scrollToDetail() {
        detail.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    }

    async function load({ push = false } = {}) {
        if (!live()) return;
        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;

        // Selection refers to rows of the list being replaced; never leave an
        // invisible selection enabling Compare across a reload/pagination/filter.
        selected.clear();
        compareSeq++;
        compareController?.abort();
        compareController = null;
        const page = Math.max(1, Number(params.get('page')) || 1);
        const problemId = params.get('problemId') || '';
        // R5: pagination/filter changes push a history entry (?page/?problemId names
        // unchanged); popstate re-renders via the phase-02 router.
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
            renderFilterBar(data);
            renderList(data, displayPage);
        } catch (e) {
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            listHost.removeAttribute('aria-busy');
            listHost.replaceChildren(
                empty(t('Không tải được lịch sử', 'Could not load submissions'), errorMessage(e)),
                el('p', {}, [button(t('Thử lại', 'Retry'), () => load())]),
            );
        }
    }

    function renderToolbar() {
        const problemId = params.get('problemId') || '';
        const compareBtn = button(t('So sánh', 'Compare'), () => compareSelected());
        compareBtn.disabled = selected.size !== 2;
        compareBtn.id = 'cn-history-compare';
        toolbar.replaceChildren(
            ...[
                problemId
                    ? el('span', { class: 'cn-tag accent' }, [
                          el('span', { text: `${t('Bài', 'Problem')} #${problemId}` }),
                          el('button', {
                              type: 'button',
                              class: 'cn-button small',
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

    function renderFilterBar(data) {
        const items = Array.isArray(data?.items) ? data.items : [];
        if (!items.length) {
            filterWidget?.dispose();
            filterWidget = null;
            verdictFilterBar.replaceChildren();
            return;
        }
        const verdictCounts = new Map();
        for (const r of items) {
            const key = r.verdict || r.lifecycle || 'other';
            verdictCounts.set(key, (verdictCounts.get(key) || 0) + 1);
        }
        const props = {
            locale: getLocale(),
            verdictAriaLabel: t('Lọc kết quả trên trang', 'Filter verdicts on page'),
            purposeAriaLabel: t('Lọc loại chạy', 'Filter run type'),
            verdictValue: verdictFilter,
            purposeValue: purposeFilter,
            verdictOptions: [
                { value: '', label: `${t('Tất cả', 'All')} (${items.length})` },
                ...['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'SE']
                    .filter((code) => verdictCounts.has(code))
                    .map((code) => ({ value: code, label: `${code} (${verdictCounts.get(code)})` })),
            ],
            purposeOptions: [
                { value: '', label: t('Mọi loại', 'All runs') },
                { value: 'submit', label: 'Submit' },
                { value: 'run', label: 'Run' },
            ],
            onVerdictChange: (code) => {
                verdictFilter = code;
                renderFilterBar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
            onPurposeChange: (val) => {
                purposeFilter = val;
                renderFilterBar(lastLoadedData);
                renderList(lastLoadedData, lastLoadedPage);
            },
        };
        if (!filterWidget) {
            filterWidget = mountAntdWidget(verdictFilterBar, 'HistoryQuickFilters', props);
        } else {
            filterWidget.update(props);
        }
    }

    function renderList(data, page) {
        const allItems = Array.isArray(data.items) ? data.items : [];
        const items = allItems.filter((r) => {
            if (verdictFilter && (r.verdict || r.lifecycle || '') !== verdictFilter) return false;
            if (purposeFilter && r.purpose !== purposeFilter) return false;
            return true;
        });
        if (!allItems.length) {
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
        if (!items.length) {
            listHost.replaceChildren(
                empty(
                    t('Không có bài nộp khớp bộ lọc trên trang này', 'No submissions match the filter on this page'),
                    t('Thử xóa bộ lọc kết quả hoặc loại chạy.', 'Clear the verdict or run-type filter.'),
                    button(t('Xóa bộ lọc', 'Clear filters'), () => {
                        verdictFilter = '';
                        purposeFilter = '';
                        renderFilterBar(lastLoadedData);
                        renderList(lastLoadedData, lastLoadedPage);
                    }, true),
                ),
            );
            return;
        }
        const rows = items.map((r) => {
            const detailBtn = button(t('Chi tiết', 'Details'), () => openDetail(r, detailBtn));
            return el('tr', { 'data-record-id': String(r.recordId) }, [
                el('td', {}, [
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
                            const compareBtn = toolbar.querySelector('#cn-history-compare');
                            if (compareBtn) compareBtn.disabled = selected.size !== 2;
                        },
                    }),
                ]),
                el('td', {}, [
                    el('a', { href: `${base}/problems/${r.problemId}`, text: `#${r.problemId}` }),
                ]),
                el('td', { text: RUNTIME_LABELS[r.runtimeId] || r.runtimeId }),
                el('td', {
                    text:
                        r.purpose === 'submit'
                            ? t('Nộp bài', 'Submit')
                            : r.purpose === 'run'
                              ? t('Chạy thử', 'Run')
                              : r.purpose,
                }),
                el('td', {}, [verdictBadge(r)]),
                el('td', {
                    class: 'cn-desktop-only',
                    text: Number.isFinite(r.timeMs) ? `${r.timeMs.toFixed(1)} ms` : '—',
                }),
                el('td', {
                    class: 'cn-desktop-only',
                    text: Number.isFinite(r.memoryKiB) ? `${r.memoryKiB} KiB` : '—',
                }),
                el('td', { text: formatDateTime(r.createdAt) }),
                el('td', {}, [detailBtn]),
            ]);
        });
        // L4 + D3/A15: total/hasMore from the API when present, heuristic otherwise.
        const pageSize = data.pageSize || 20;
        const hasTotal = Number.isFinite(data.total);
        const hasMore = data.hasMore ?? items.length >= pageSize;
        const pages = hasTotal ? Math.max(1, Math.ceil(data.total / pageSize)) : hasMore ? page + 1 : page;
        const safePage = Math.min(Math.max(1, page), pages);
        listHost.replaceChildren(
            showTable(
                [
                    '',
                    t('Bài', 'Problem'),
                    t('Ngôn ngữ', 'Language'),
                    t('Chạy / Nộp', 'Run / Submit'),
                    t('Kết quả', 'Result'),
                    t('Thời gian chạy', 'Runtime'),
                    t('Bộ nhớ', 'Memory'),
                    t('Thời gian UTC+7', 'Time UTC+7'),
                    '',
                ],
                rows,
                [5, 6],
            ),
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
        const sourceUnavailableId = uid('cn-source-unavailable');
        // The <pre> fallback stays in the DOM for available source (no-Monaco path
        // + e2e target). Missing source is never replaced with placeholder copy.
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
        const detailHeading = el('h2', {
            tabindex: '-1',
            text: t('Mã nguồn đã nộp', 'Submitted source'),
        });
        detail.replaceChildren(
            el('section', { class: 'cn-sample' }, [
                el('div', { class: 'cn-history-detail-head' }, [
                    el('div', {}, [
                        detailHeading,
                        el('p', {
                            class: 'cn-result-meta',
                            text: `${full.recordId} · ${full.revisionId}`,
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
                    ]),
                ]),
                ...(hasSource ? [monacoHost, sourcePre] : [sourceUnavailable]),
                ...customDetail,
            ]),
        );
        if (hasSource) loadMonacoReadOnly(monacoHost, sourceText, full.runtimeId, sourcePre);
        scrollToDetail();
        detailHeading.focus({ preventScroll: true });
    }

    async function loadMonacoReadOnly(host, value, runtimeId, fallbackPre) {
        if (!window.HydroExports?.loadMonaco) return; // <pre> fallback stays visible
        try {
            const { monaco } = await window.HydroExports.loadMonaco([]);
            if (!host.isConnected) return;
            host.hidden = false;
            fallbackPre.hidden = true; // kept in the DOM as the fallback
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
                // Fresh idempotency key: a re-run must create a NEW record, never
                // replay the original operation (operationFingerprint dedupe in the
                // workspace deliberately does not apply here).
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
            compareBtn.disabled = selected.size !== 2;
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
        const markLabel = (mark) =>
            mark === '+'
                ? t('Thêm', 'Added')
                : mark === '-'
                  ? t('Xóa', 'Removed')
                  : t('Không đổi', 'Unchanged');
        detail.replaceChildren(
            el('section', { class: 'cn-sample' }, [
                el('h2', { text: t('So sánh mã nguồn', 'Source diff') }),
                el('p', {
                    class: 'cn-result-meta',
                    text: `${t('Bài', 'Problem')} #${a.problemId} · ${a.recordId} → ${b.recordId}`,
                }),
                el('div', { class: 'cn-history-diff-legend' }, [
                    verdictBadge(a),
                    el('span', { text: `${RUNTIME_LABELS[a.runtimeId] || a.runtimeId} · ${a.recordId.slice(0, 8)}` }),
                    el('span', { text: '→' }),
                    verdictBadge(b),
                    el('span', { text: `${RUNTIME_LABELS[b.runtimeId] || b.runtimeId} · ${b.recordId.slice(0, 8)}` }),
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
                    : el('div', { class: 'cn-pre' }, [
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
            requestSeq++; // invalidate any in-flight load
            activeController?.abort();
            detailSeq++;
            detailController?.abort();
            detailController = null;
            compareSeq++;
            compareController?.abort();
            compareController = null;
            disposeMonaco();
            filterWidget?.dispose();
            filterWidget = null;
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
            el('p', {}, [
                el('a', { class: 'cn-button', href: base, text: t('Về kho bài tập', 'Back to the problem catalog') }),
            ]),
        );
        return view;
    }

    // Phase 08 (idea 11): engagement strip above the toolbar — streaks/XP/badges
    // derived from existing /submissions + /leaderboard data. Self-contained:
    // it never blocks the list below and is torn down with the view.
    const stripHost = el('div', { class: 'cn-profile-strip-host' });
    root.insertBefore(stripHost, toolbar);
    stripHandle = renderProfileStrip(stripHost, { signal: ctx?.signal });

    await load();
    return view;
}
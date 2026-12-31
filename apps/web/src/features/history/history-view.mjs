import { el, button, empty, notice, toast, skeleton, uid } from '../../core/ui/dom.mjs';
import { t, getLocale, errorMessage } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { api, base, guardedApi, freshSession, clientState } from '../../core/http/api.mjs';
import { fetchAllProblems } from '../../core/http/catalog-cache.mjs';
import { normalizeSubmissionList, normalizeSubmissionRecord } from '../../core/state/state.mjs';
import { renderProfileStrip } from '../../components/profile-strip.mjs';
import { syncHistorySidebar, renderHistoryTable } from './history-table.mjs';
import { renderHistoryDetail, renderHistoryDiff, evaluateRerunEligibility } from './history-detail-drawer.mjs';

const prefersReducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export async function renderHistoryView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    let requestSeq = 0; let activeController = null;
    let detailSeq = 0; let detailController = null;
    let compareSeq = 0; let compareController = null;
    let monacoEditor = null; let stripHandle = null; let sidebarWidget = null;
    let disposed = false;
    const live = () => !disposed && routeActive();

    async function fetchSubmission(recordId, signal) {
        await freshSession(main);
        if (signal?.aborted || !live()) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        return api(`/submissions/${recordId}`, undefined, { signal });
    }

    const root = el('section', { class: 'cn-history-section' });
    const toolbar = el('div', { class: 'cn-history-head-actions' });
    const summaryBar = el('div', { class: 'cn-history-summary-bar' });
    const listHost = el('div');
    const detail = el('div', { class: 'cn-history-detail' });
    const sidebarHost = el('aside', { class: 'cn-history-sidebar', 'aria-label': t('Bộ lọc và thống kê bài nộp', 'Submission filters and statistics') });
    const workbench = el('div', { class: 'cn-history-workbench' }, [el('div', { class: 'cn-history-main' }, [summaryBar, listHost, detail]), sidebarHost]);
    root.append(
        el('div', { class: 'cn-page-head cn-history-page-head' }, [
            el('div', { class: 'cn-history-page-title' }, [
                el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
                el('p', { class: 'cn-page-sub', text: t('Lọc đa tiêu chí, xem kết quả nhanh, so sánh diff và chạy lại mã nguồn tức thì.', 'Filter by status and language, scan verdicts, diff code, and re-run instantly.') }),
            ]),
            toolbar,
        ]),
        workbench,
    );
    main.replaceChildren(root);

    const params = new URLSearchParams(location.search);
    const selected = new Map();
    const problemMap = new Map();
    let verdictFilters = []; let runtimeFilter = ''; let purposeFilter = '';
    let lastLoadedData = null; let lastLoadedPage = 1; let activeRecordId = null;

    const disposeMonaco = () => { try { monacoEditor?.dispose(); } catch {} monacoEditor = null; };
    const scrollToDetail = () => detail.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    const problemLabel = (problemId) => {
        const info = problemMap.get(Number(problemId));
        return info?.title ? `#${problemId} · ${displayProblemTitle(info.title, getLocale())}` : `#${problemId}`;
    };
    const hasActiveFilters = () => Boolean(params.get('problemId') || verdictFilters.length > 0 || runtimeFilter || purposeFilter);
    const rerenderView = () => { renderSidebar(lastLoadedData); renderList(lastLoadedData, lastLoadedPage); };

    const resetAllFilters = () => {
        verdictFilters = []; runtimeFilter = ''; purposeFilter = '';
        if (params.has('problemId')) { params.delete('problemId'); params.set('page', '1'); load({ push: true }); return; }
        renderToolbar(); rerenderView();
    };
    const applyProblemQuery = (rawValue) => {
        const cleaned = String(rawValue || '').replace(/^#/, '').trim();
        if (!cleaned) { if (params.has('problemId')) { params.delete('problemId'); params.set('page', '1'); load({ push: true }); } return; }
        const parsed = Number.parseInt(cleaned, 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1) { toast(t('Mã bài tập phải là số nguyên dương (VD: 8).', 'Problem ID must be a positive integer (e.g. 8).'), { kind: 'error' }); return; }
        params.set('problemId', String(parsed)); params.set('page', '1'); load({ push: true });
    };

    const renderSidebar = (data) => syncHistorySidebar({
        data, problemId: params.get('problemId') || '', workbench, sidebarHost,
        getSidebarWidget: () => sidebarWidget, setSidebarWidget: (w) => { sidebarWidget = w; },
        verdictFilters, runtimeFilter, purposeFilter, hasActiveFilters,
        onProblemQuerySubmit: applyProblemQuery,
        onVerdictsChange: (vals) => { verdictFilters = vals; rerenderView(); },
        onRuntimeChange: (val) => { runtimeFilter = val; rerenderView(); },
        onPurposeChange: (val) => { purposeFilter = val; rerenderView(); },
        onToggleVerdictStat: (code) => { verdictFilters = verdictFilters.includes(code) ? verdictFilters.filter((c) => c !== code) : [...verdictFilters, code]; rerenderView(); },
        onReset: resetAllFilters,
    });

    const updateCompareButton = () => {
        const compareBtn = toolbar.querySelector('#cn-history-compare');
        if (!compareBtn) return;
        compareBtn.disabled = selected.size !== 2;
        compareBtn.textContent = selected.size > 0 ? `${t('So sánh', 'Compare')} (${selected.size}/2)` : t('So sánh', 'Compare');
    };

    const renderToolbar = () => {
        const problemId = params.get('problemId') || '';
        const compareBtn = button(selected.size > 0 ? `${t('So sánh', 'Compare')} (${selected.size}/2)` : t('So sánh', 'Compare'), () => compareSelected());
        compareBtn.disabled = selected.size !== 2; compareBtn.id = 'cn-history-compare';
        toolbar.replaceChildren(...[
            problemId ? el('span', { class: 'cn-filter-chip' }, [
                el('span', { text: `${t('Bài', 'Problem')} #${problemId}` }),
                el('button', { type: 'button', text: '✕', 'aria-label': t('Bỏ lọc theo bài này', 'Clear problem filter'), onclick: () => { params.delete('problemId'); params.set('page', '1'); selected.clear(); load({ push: true }); } }),
            ]) : null,
            compareBtn,
        ].filter(Boolean));
    };

    const renderList = (data, page) => renderHistoryTable({
        data, page, listHost, summaryBar, verdictFilters, runtimeFilter, purposeFilter, selected, activeRecordId,
        problemMap, problemLabel, updateCompareButton, onOpenDetail: openDetail,
        onPageChange: (nextPage) => { params.set('page', String(nextPage)); load({ push: true }); },
        onReset: resetAllFilters,
        onRemoveVerdict: (code) => { verdictFilters = verdictFilters.filter((c) => c !== code); rerenderView(); },
        onClearRuntime: () => { runtimeFilter = ''; rerenderView(); },
        onClearPurpose: () => { purposeFilter = ''; rerenderView(); },
    });

    async function loadCatalogTitles() {
        try {
            const items = await fetchAllProblems();
            if (!live() || !Array.isArray(items)) return;
            for (const item of items) problemMap.set(Number(item.problemId), { title: item.title, difficulty: item.difficulty, mode: item.mode });
            if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage);
        } catch {}
    }

    async function load({ push = false } = {}) {
        if (!live()) return;
        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;
        selected.clear(); compareSeq++; compareController?.abort(); compareController = null;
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
            const rawData = await api(`/submissions?${apiParams}`, undefined, { signal: controller.signal });
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            let data = normalizeSubmissionList(rawData, { problemId });
            let displayPage = page;
            if (!data.isArraySource && Number.isFinite(data.total)) {
                const lastPage = Math.max(1, Math.ceil(data.total / (data.pageSize || 20)));
                if (page > lastPage || (Math.max(1, Number(data.page) || page)) > lastPage) {
                    displayPage = lastPage;
                    if (params.get('page') !== String(lastPage)) {
                        params.set('page', String(lastPage));
                        history.replaceState(null, '', params.toString() ? `${base}/history?${params.toString()}` : `${base}/history`);
                    }
                    if (page !== lastPage) {
                        apiParams.set('page', String(lastPage));
                        const reloaded = await api(`/submissions?${apiParams}`, undefined, { signal: controller.signal });
                        if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
                        data = normalizeSubmissionList(reloaded, { problemId });
                    }
                }
            }
            listHost.removeAttribute('aria-busy');
            lastLoadedData = data; lastLoadedPage = displayPage;
            renderSidebar(data); renderList(data, displayPage);
        } catch (e) {
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            listHost.removeAttribute('aria-busy');
            workbench.classList.add('is-empty');
            summaryBar.replaceChildren();
            listHost.replaceChildren(empty(t('Không tải được lịch sử', 'Could not load submissions'), errorMessage(e)), el('p', { class: 'cn-empty-cta' }, [button(t('Thử lại', 'Retry'), () => load())]));
        }
    }

    async function openDetail(r, trigger) {
        if (!live()) return;
        const requestId = ++detailSeq; detailController?.abort();
        const controller = new AbortController(); detailController = controller;
        if (trigger) { trigger.disabled = true; trigger.setAttribute('aria-busy', 'true'); }
        try {
            const full = normalizeSubmissionRecord(await fetchSubmission(r.recordId, controller.signal));
            if (requestId !== detailSeq || controller.signal.aborted || !live() || clientState.sessionInvalid) return;
            activeRecordId = full.recordId;
            if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage);
            renderHistoryDetail({
                full, detail, problemLabel, disposeMonaco,
                setMonaco: (ed) => { monacoEditor = ed; },
                onRerun: rerun,
                onClose: () => { disposeMonaco(); activeRecordId = null; detail.replaceChildren(); if (lastLoadedData) renderList(lastLoadedData, lastLoadedPage); },
                scrollToDetail,
            });
        } catch (e) {
            if (requestId !== detailSeq || controller.signal.aborted || e?.name === 'AbortError' || !live() || clientState.sessionInvalid) return;
            notice(errorMessage(e), true);
        } finally {
            if (detailController === controller) detailController = null;
            if (trigger?.isConnected) { trigger.disabled = false; trigger.removeAttribute('aria-busy'); }
        }
    }

    async function rerun(full, btn) {
        const eligibility = evaluateRerunEligibility(full);
        if (!eligibility.allowed) {
            if (live()) notice(eligibility.reasonText, true);
            if (btn) btn.disabled = true;
            return;
        }
        if (btn) btn.disabled = true;
        try {
            const problemId = full.problemId ?? full.pid;
            const body = { problemId, revisionId: full.revisionId, runtimeId: full.runtimeId, source: full.source, idempotencyKey: uid('') };
            if (full.purpose === 'run' && full.runKind === 'custom') body.input = full.customInput;
            await guardedApi(main, full.purpose === 'run' ? '/submissions/runs' : '/submissions', body);
            if (clientState.sessionInvalid || !live()) return;
            toast(t('Đã gửi lại bài này — bản ghi mới sẽ xuất hiện đầu danh sách.', 'Re-submitted — the new record will appear at the top of the list.'));
            await load();
        } catch (e) { if (live()) notice(errorMessage(e), true); }
        finally { if (btn) btn.disabled = !evaluateRerunEligibility(full).allowed; }
    }

    async function compareSelected() {
        const picks = [...selected.values()];
        if (picks.length !== 2 || !live()) return;
        const requestId = ++compareSeq; compareController?.abort();
        const controller = new AbortController(); compareController = controller;
        const compareBtn = toolbar.querySelector('#cn-history-compare');
        if (compareBtn) { compareBtn.disabled = true; compareBtn.setAttribute('aria-busy', 'true'); }
        try {
            const [rawA, rawB] = await Promise.all([fetchSubmission(picks[0].recordId, controller.signal), fetchSubmission(picks[1].recordId, controller.signal)]);
            if (requestId !== compareSeq || controller.signal.aborted || !live() || clientState.sessionInvalid) return;
            const fullA = normalizeSubmissionRecord(rawA);
            const fullB = normalizeSubmissionRecord(rawB);
            if (fullA.problemId !== fullB.problemId) { notice(t('Chỉ so sánh được hai bài nộp của cùng một bài tập.', 'Only two submissions of the same problem can be compared.'), true); return; }
            renderHistoryDiff({ a: fullA, b: fullB, detail, problemLabel, disposeMonaco, scrollToDetail });
        } catch (e) {
            if (requestId !== compareSeq || controller.signal.aborted || e?.name === 'AbortError' || !live() || clientState.sessionInvalid) return;
            notice(errorMessage(e), true);
        } finally {
            if (compareController === controller) compareController = null;
            if (requestId === compareSeq && compareBtn?.isConnected) { updateCompareButton(); compareBtn.removeAttribute('aria-busy'); }
        }
    }

    const view = {
        dispose() {
            if (disposed) return;
            disposed = true;
            requestSeq++; activeController?.abort();
            detailSeq++; detailController?.abort(); detailController = null;
            compareSeq++; compareController?.abort(); compareController = null;
            disposeMonaco();
            sidebarWidget?.dispose(); sidebarWidget = null;
            stripHandle?.dispose(); stripHandle = null;
        },
    };

    if (!clientState.session?.user) {
        root.replaceChildren(
            el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
            empty(t('Đăng nhập để xem bài nộp', 'Sign in to view submissions'), t('Lịch sử và mã nguồn chỉ hiển thị theo quyền tài khoản.', 'Submission history and source are protected by account permissions.')),
            el('p', { class: 'cn-empty-cta' }, [el('a', { class: 'cn-button', href: base, text: t('Về kho bài tập', 'Back to the problem catalog') })]),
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

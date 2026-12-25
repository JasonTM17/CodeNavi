import {
    TRACKS,
    problemTrack,
    starGlyphs,
    filterCatalogItems,
} from '../../core/state/state.mjs';

import {
    el,
    button,
    select,
    empty,
    difficulty,
    showTable,
    pagination,
    toast,
    skeleton,
} from '../../core/ui/dom.mjs';

import { t, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { icon } from '../../core/ui/icons.mjs';

import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';

import { fetchAllProblems, pickRandomProblem } from '../../components/problem-drawer.mjs';

// Idea 15: search input is debounced before it triggers a reload.
const SEARCH_DEBOUNCE_MS = 250;
const PAGE_SIZE = 20;
// P7/L3: the backend /problems endpoint has a fixed pageSize of 20 and ignores a
// ?pageSize override, so the capped fallback is a small bounded page batch
// (4 pages cover all 67 seeded problems) issued as ONE parallel batch instead of
// the old 10-page fan-out. The first request still asks for pageSize=200 so a
// backend that learns the param gets a single capped request.
const CLIENT_PAGE_CAP = 4;

// A16: the progress cell keeps its visible glyph as the only DOM text and carries
// a localized accessible name via role="img" + aria-label on the glyph span.
const PROGRESS_META = {
    solved: { glyph: '✓', vi: 'Đã giải', en: 'Solved' },
    attempted: { glyph: '◔', vi: 'Đã thử', en: 'Attempted' },
    unattempted: { glyph: '—', vi: 'Chưa làm', en: 'Not started' },
};

// Idea 15: multi-field fuzzy match — every whitespace token of the query must hit
// the problem id, title or tags haystack (title-only matching lives in state.mjs).
function matchesQuery(p, qText) {
    const tokens = String(qText || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    const haystack = `${p.problemId ?? ''} ${p.title ?? ''} ${(p.tags || []).join(' ')}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}

export async function renderCatalogView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    const query = new URLSearchParams(location.search);
    let activeTrack = query.get('track') || (query.get('mode') ? problemTrack(query.get('mode')) : '');
    if (!TRACKS.some((tr) => tr.id === activeTrack)) activeTrack = '';

    // S2: monotonically increasing request id + AbortController — the last-issued
    // load wins and every stale response is dropped before it touches the DOM.
    let requestSeq = 0;
    let activeController = null;
    let searchTimer = null;
    let sortKey = 'id';
    let sortDir = 'asc';
    let catalogSnapshot = [];
    let catalogSnapshotLoaded = false;
    let snapshotPromise = null;
    let lastData = null;
    const bookmarkOverrides = new Map();

    const searchClearBtn = el('button', {
        type: 'button',
        class: 'cn-search-clear',
        text: '✕',
        hidden: !(query.get('q') || ''),
        'aria-label': t('Xóa từ khóa tìm kiếm', 'Clear search'),
        onclick: () => {
            q.value = '';
            searchClearBtn.hidden = true;
            query.set('page', '1');
            load({ push: true });
            q.focus();
        },
    });
    const q = el('input', {
        class: 'cn-input cn-search',
        placeholder: t('Tìm tên bài, mã hoặc tag…', 'Search titles, IDs or tags…'),
        value: query.get('q') || '',
        'aria-label': t('Tìm bài', 'Search problems'),
        oninput: () => {
            searchClearBtn.hidden = !q.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                query.set('page', '1');
                load({ push: true });
            }, SEARCH_DEBOUNCE_MS);
        },
    });
    const searchWrap = el('div', { class: 'cn-search-wrap' }, [
        el('span', { class: 'cn-search-icon' }, [icon('search', { size: 15 })]),
        q,
        searchClearBtn,
    ]);
    const mode = select(
        [['', t('Tất cả dạng bài', 'All modes')], ...Object.entries(MODE_LABELS)],
        query.get('mode') || '',
        t('Dạng bài', 'Mode'),
    );
    let appliedMode = mode.value;
    const level = select(
        [
            ['', t('Độ khó', 'Difficulty')],
            ['easy', t('Cơ bản', 'Easy')],
            ['medium', t('Trung bình', 'Medium')],
            ['hard', t('Nâng cao', 'Hard')],
        ],
        query.get('difficulty') || '',
        t('Độ khó', 'Difficulty'),
    );
    const progress = select(
        [
            ['', t('Tiến độ', 'Progress')],
            ['unattempted', t('Chưa làm', 'Not started')],
            ['attempted', t('Đã thử', 'Attempted')],
            ['solved', t('Đã giải', 'Solved')],
        ],
        query.get('progress') || '',
        t('Tiến độ', 'Progress'),
    );
    const runtimeFilter = select(
        [
            ['', t('Mọi môi trường', 'All runtimes')],
            ...Object.entries(RUNTIME_LABELS),
        ],
        query.get('runtime') || '',
        t('Môi trường', 'Runtime'),
    );
    const tag = el('input', {
        class: 'cn-input',
        placeholder: t('Nhãn chủ đề', 'Topic tag'),
        value: query.get('tag') || '',
        'aria-label': t('Nhãn chủ đề', 'Tag'),
        size: 12,
    });

    const trackTabs = el('div', {
        class: 'cn-track-tabs',
        role: 'tablist',
        'aria-label': t('Chọn chủ đề luyện tập', 'Practice tracks'),
    });
    const trackButtons = new Map();
    for (const tr of TRACKS) {
        const btn = el(
            'button',
            {
                type: 'button',
                role: 'tab',
                class: `cn-track-tab${activeTrack === tr.id ? ' active' : ''}`,
                'aria-selected': String(activeTrack === tr.id),
                'data-track': tr.id || 'all',
                onclick: () => {
                    activeTrack = tr.id;
                    if (tr.id === 'sql') mode.value = 'sql_query';
                    else if (tr.id === 'system_design') mode.value = 'system_design';
                    else if (tr.id === 'design_pattern') mode.value = 'design_pattern';
                    else if (tr.id === '') mode.value = '';
                    else if (!['stdin_stdout', 'function', 'class_sequence'].includes(mode.value)) {
                        mode.value = '';
                    }
                    appliedMode = mode.value;
                    query.set('page', '1');
                    syncTabs();
                    load({ push: true });
                },
            },
            [
                el('span', { text: t(tr.vi, tr.en) }),
                el('span', { class: 'cn-track-count', text: String(tr.count) }),
            ],
        );
        trackButtons.set(tr.id, btn);
        trackTabs.append(btn);
    }

    function syncTabs() {
        for (const [id, btn] of trackButtons.entries()) {
            const on = id === activeTrack;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', String(on));
        }
    }

    const kpiStrip = el('div', {
        class: 'cn-kpi-grid',
        'aria-label': t('Tổng quan tiến độ', 'Progress summary'),
    });
    const progressStrip = el('div', {
        class: 'cn-catalog-progress',
        'aria-label': t('Tiến độ theo độ khó', 'Progress by difficulty'),
    });
    const randomPickBtn = el('button', {
        type: 'button',
        class: 'cn-button',
        'data-action': 'catalog-random',
        onclick: async () => {
            try {
                const items = catalogSnapshot.length ? catalogSnapshot : await fetchAllProblems();
                const filtered = filterCatalogItems(items, {
                    track: activeTrack,
                    mode: mode.value,
                    difficulty: level.value,
                    progress: progress.value,
                    runtime: runtimeFilter.value,
                    tag: tag.value,
                }).filter((p) => matchesQuery(p, q.value));
                const pick = pickRandomProblem(filtered.length ? filtered : items);
                if (!pick) return;
                const url = `${base}/problems/${pick.problemId}`;
                history.pushState(null, '', url);
                window.dispatchEvent(new PopStateEvent('popstate'));
            } catch {
                toast(t('Không tải được danh sách bài.', 'Could not load problems.'), { kind: 'error' });
            }
        },
    }, [icon('shuffle', { size: 14 }), el('span', { text: t('Chọn ngẫu nhiên', 'Pick one') })]);
    const activeFiltersBar = el('div', { class: 'cn-active-filters', hidden: true });
    const content = el('section');
    const writeCatalogUrl = (push) => {
        const qs = query.toString();
        history[push ? 'pushState' : 'replaceState'](null, '', qs ? `${base}?${qs}` : base);
    };
    const clearAllFilters = () => {
        activeTrack = '';
        q.value = '';
        searchClearBtn.hidden = true;
        mode.value = '';
        appliedMode = '';
        level.value = '';
        progress.value = '';
        runtimeFilter.value = '';
        tag.value = '';
        query.set('page', '1');
        syncTabs();
        load({ push: true });
    };
    const form = el(
        'form',
        {
            class: 'cn-filters',
            onsubmit: (event) => {
                event.preventDefault();
                clearTimeout(searchTimer);
                if (mode.value) {
                    activeTrack = problemTrack(mode.value);
                } else if (appliedMode && activeTrack === problemTrack(appliedMode)) {
                    // Clearing Mode must not leave its associated track filter behind.
                    activeTrack = '';
                }
                appliedMode = mode.value;
                syncTabs();
                query.set('page', '1');
                load({ push: true });
            },
        },
        [
            searchWrap,
            mode,
            level,
            progress,
            runtimeFilter,
            tag,
            el('button', { class: 'cn-button primary', type: 'submit', text: t('Lọc', 'Filter') }),
        ],
    );
    const results = el('div');
    content.append(kpiStrip, trackTabs, form, activeFiltersBar, results);

    function renderDifficultyProgress(sourceItems) {
        const scoped = activeTrack
            ? sourceItems.filter((p) => problemTrack(p.mode) === activeTrack)
            : sourceItems;
        const counts = {
            easy: { solved: 0, total: 0 },
            medium: { solved: 0, total: 0 },
            hard: { solved: 0, total: 0 },
        };
        for (const p of scoped) {
            const bucket = counts[p.difficulty];
            if (!bucket) continue;
            bucket.total += 1;
            if (p.progress === 'solved') bucket.solved += 1;
        }
        const total = Math.max(1, scoped.length);
        const makeSeg = (cls, count) => {
            const seg = el('span', { class: `cn-progress-seg ${cls}` });
            seg.style.width = `${((count / total) * 100).toFixed(2)}%`;
            return seg;
        };
        const bar = el('div', { class: 'cn-progress-bar', 'aria-hidden': 'true' }, [
            makeSeg('easy', counts.easy.solved),
            makeSeg('medium', counts.medium.solved),
            makeSeg('hard', counts.hard.solved),
        ]);
        const legend = el('div', { class: 'cn-progress-legend' }, [
            el('span', { class: 'is-easy' }, [
                t('Cơ bản ', 'Easy '),
                el('strong', { text: `${counts.easy.solved}/${counts.easy.total}` }),
            ]),
            el('span', { class: 'is-medium' }, [
                t('TB ', 'Med '),
                el('strong', { text: `${counts.medium.solved}/${counts.medium.total}` }),
            ]),
            el('span', { class: 'is-hard' }, [
                t('Khó ', 'Hard '),
                el('strong', { text: `${counts.hard.solved}/${counts.hard.total}` }),
            ]),
        ]);
        progressStrip.replaceChildren(legend, bar);
    }

    function renderActiveFilters() {
        const chips = [];
        const addChip = (label, onRemove) => {
            chips.push(
                el('span', { class: 'cn-filter-chip' }, [
                    el('span', { text: label }),
                    el('button', {
                        type: 'button',
                        text: '✕',
                        'aria-label': t(`Xóa bộ lọc ${label}`, `Remove filter ${label}`),
                        onclick: onRemove,
                    }),
                ]),
            );
        };
        if (activeTrack) {
            const trackMeta = TRACKS.find((tr) => tr.id === activeTrack);
            if (trackMeta) {
                addChip(`${t('Chủ đề', 'Track')}: ${t(trackMeta.vi, trackMeta.en)}`, () => {
                    const removedTrack = activeTrack;
                    activeTrack = '';
                    if (mode.value && problemTrack(mode.value) === removedTrack) {
                        mode.value = '';
                        appliedMode = '';
                    }
                    query.set('page', '1');
                    syncTabs();
                    load({ push: true });
                });
            }
        }
        if (q.value.trim()) {
            addChip(`${t('Từ khóa', 'Query')}: ${q.value.trim()}`, () => {
                q.value = '';
                searchClearBtn.hidden = true;
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (mode.value) {
            addChip(`${t('Dạng', 'Mode')}: ${MODE_LABELS[mode.value] || mode.value}`, () => {
                const removedMode = mode.value;
                mode.value = '';
                appliedMode = '';
                if (activeTrack && problemTrack(removedMode) === activeTrack) {
                    activeTrack = '';
                }
                query.set('page', '1');
                syncTabs();
                load({ push: true });
            });
        }
        if (level.value) {
            const diffMap = { easy: t('Cơ bản', 'Easy'), medium: t('Trung bình', 'Medium'), hard: t('Nâng cao', 'Hard') };
            addChip(`${t('Độ khó', 'Difficulty')}: ${diffMap[level.value] || level.value}`, () => {
                level.value = '';
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (progress.value) {
            const progMap = {
                unattempted: t('Chưa làm', 'Not started'),
                attempted: t('Đã thử', 'Attempted'),
                solved: t('Đã giải', 'Solved'),
            };
            addChip(`${t('Tiến độ', 'Progress')}: ${progMap[progress.value] || progress.value}`, () => {
                progress.value = '';
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (runtimeFilter.value) {
            addChip(`${t('Môi trường', 'Runtime')}: ${RUNTIME_LABELS[runtimeFilter.value] || runtimeFilter.value}`, () => {
                runtimeFilter.value = '';
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (tag.value.trim()) {
            addChip(`#${tag.value.trim()}`, () => {
                tag.value = '';
                query.set('page', '1');
                load({ push: true });
            });
        }
        activeFiltersBar.hidden = chips.length === 0;
        if (!chips.length) {
            activeFiltersBar.replaceChildren();
            return;
        }
        chips.push(
            el('button', {
                type: 'button',
                class: 'cn-button small ghost',
                text: t('Xóa tất cả', 'Clear all'),
                onclick: clearAllFilters,
            }),
        );
        activeFiltersBar.replaceChildren(...chips);
    }

    const DIFF_ORDER = { easy: 1, medium: 2, hard: 3 };
    function sortItems(items) {
        if (sortKey === 'id' && sortDir === 'asc') return items;
        const dir = sortDir === 'desc' ? -1 : 1;
        return [...items].sort((a, b) => {
            if (sortKey === 'difficulty') {
                return ((DIFF_ORDER[a.difficulty] || 0) - (DIFF_ORDER[b.difficulty] || 0)) * dir
                    || (Number(a.problemId) - Number(b.problemId));
            }
            if (sortKey === 'title') {
                return String(a.title || '').localeCompare(String(b.title || '')) * dir;
            }
            return (Number(a.problemId) - Number(b.problemId)) * dir;
        });
    }

    function toggleSort(nextKey) {
        if (sortKey === nextKey) {
            sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        } else {
            sortKey = nextKey;
            sortDir = 'asc';
        }
        load({ push: false });
    }

    const signedOutHint = clientState.session?.user
        ? null
        : el('span', {
              id: 'cn-bookmark-signin-hint',
              class: 'cn-sr-only',
              text: t('Đăng nhập để lưu bài tập.', 'Sign in to bookmark problems.'),
          });
    main.replaceChildren(
        el('div', { class: 'cn-catalog' }, [
            el('div', { class: 'cn-catalog-bar' }, [
                el('div', { class: 'cn-catalog-heading' }, [
                    // A10: the catalog landing title is a real h1 (class kept for styling/e2e).
                    el('h1', { class: 'cn-side-title', text: t('Kho bài tập', 'Problem catalog') }),
                    el('p', {
                        class: 'cn-catalog-sub',
                        text: t(
                            'Luyện tập 4 trụ cột: Thuật toán, SQL, System Design & Design Patterns',
                            'Practice 4 pillars: Algorithms, SQL, System Design & Design Patterns',
                        ),
                    }),
                ]),
                el('div', { class: 'cn-catalog-header-actions' }, [progressStrip, randomPickBtn]),
            ]),
            content,
            signedOutHint,
        ]),
    );

    function kpiCard(label, value, { suffix = '', iconName = 'grid', tone = '' } = {}) {
        return el('div', { class: 'cn-kpi-card' }, [
            el('div', { class: 'cn-kpi-copy' }, [
                el('span', { text: label }),
                el('div', { class: 'cn-kpi-value-row' }, [
                    el('strong', { text: value }),
                    suffix ? el('span', { class: 'cn-kpi-suffix', text: suffix }) : null,
                ]),
            ]),
            el('span', { class: `cn-kpi-icon${tone ? ` is-${tone}` : ''}` }, [icon(iconName, { size: 17 })]),
        ]);
    }

    function renderKpis(items, totalCount, { complete = false } = {}) {
        const solvedCount = items.filter((p) => p.progress === 'solved').length;
        const starsEarned = items.reduce(
            (sum, p) => sum + (Number.isSafeInteger(p.bestStars) ? p.bestStars : 0),
            0,
        );
        const sysCount = items.filter((p) => p.mode === 'system_design').length;
        const trackMeta = TRACKS.find((tr) => tr.id === activeTrack) || TRACKS[0];
        kpiStrip.replaceChildren(
            kpiCard(t('Số bài hiển thị', 'Visible problems'), String(totalCount), { iconName: 'grid' }),
            kpiCard(
                complete ? t('Đã giải', 'Solved') : t('Đã hoàn thành (trang)', 'Solved (page)'),
                String(solvedCount),
                {
                    suffix: `/ ${items.length}`,
                    iconName: 'checkCircle',
                    tone: 'ok',
                },
            ),
            kpiCard(t('Sao System Design', 'SysDesign stars'), String(starsEarned), {
                suffix: sysCount ? `/ ${sysCount * 3}` : '★',
                iconName: 'star',
                tone: 'gold',
            }),
            kpiCard(t('Trụ cột đang chọn', 'Active track'), t(trackMeta.vi, trackMeta.en), {
                iconName: 'layers',
                tone: 'accent',
            }),
        );
    }

    function filterSnapshotItems(items) {
        return filterCatalogItems(items, {
            track: activeTrack,
            mode: mode.value,
            difficulty: level.value,
            progress: progress.value,
            runtime: runtimeFilter.value,
            tag: tag.value,
        }).filter((p) => matchesQuery(p, q.value));
    }

    function setSnapshotBookmark(problemId, value) {
        const key = String(problemId);
        bookmarkOverrides.set(key, Boolean(value));
        const snapshotItem = catalogSnapshot.find((item) => String(item.problemId) === key);
        if (snapshotItem) snapshotItem.bookmarked = Boolean(value);
    }

    function ensureSnapshot() {
        if (catalogSnapshotLoaded || snapshotPromise) return snapshotPromise;
        snapshotPromise = fetchAllProblems()
            .then((all) => {
                snapshotPromise = null;
                if (!routeActive()) return all;
                for (const item of all) {
                    const override = bookmarkOverrides.get(String(item.problemId));
                    if (override !== undefined) item.bookmarked = override;
                }
                catalogSnapshot = all;
                catalogSnapshotLoaded = true;
                if (lastData) {
                    const scope = filterSnapshotItems(all);
                    renderKpis(scope, scope.length, { complete: true });
                    renderDifficultyProgress(scope);
                }
                return all;
            })
            .catch(() => {
                // Non-fatal: page results stay usable and the next load retries.
                snapshotPromise = null;
                return null;
            });
        return snapshotPromise;
    }

    async function load({ push = false } = {}) {
        if (!routeActive()) return;
        // Keep the ?track/?q/?mode/... param names identical (e2e depends on ?page/?q).
        for (const [key, value] of Object.entries({
            track: activeTrack,
            q: q.value,
            mode: mode.value,
            difficulty: level.value,
            progress: progress.value,
            runtime: runtimeFilter.value,
            tag: tag.value,
        })) {
            value ? query.set(key, value) : query.delete(key);
        }
        // R5: user-initiated filter changes push a history entry; the initial load
        // only replaces. popstate re-renders via the phase-02 router.
        writeCatalogUrl(push);
        lastData = null;
        ensureSnapshot();

        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;

        results.setAttribute('aria-busy', 'true');
        results.replaceChildren(skeleton('table'));
        try {
            const apiParams = new URLSearchParams();
            for (const key of ['q', 'mode', 'difficulty', 'progress', 'tag', 'page']) {
                if (query.get(key)) apiParams.set(key, query.get(key));
            }
            if (activeTrack === 'sql' && !apiParams.get('mode')) apiParams.set('mode', 'sql_query');
            if (activeTrack === 'system_design' && !apiParams.get('mode')) apiParams.set('mode', 'system_design');
            if (activeTrack === 'design_pattern' && !apiParams.get('mode')) apiParams.set('mode', 'design_pattern');

            const qText = (q.value || '').trim();
            // Client-side filtering is needed for the runtime filter (no server
            // param), for multi-field search (server q is title-only), for the
            // algorithm track without an explicit mode, and for non-default sorting.
            renderActiveFilters();
            const needsClientFilter =
                Boolean(runtimeFilter.value) ||
                Boolean(qText) ||
                (activeTrack === 'algorithm' && !mode.value) ||
                !(sortKey === 'id' && sortDir === 'asc');
            let data;
            if (!needsClientFilter) {
                const requestedPage = Math.max(1, Number(query.get('page')) || 1);
                data = await api(`/problems?${apiParams}`, undefined, { signal: controller.signal });
                if (requestId !== requestSeq || controller.signal.aborted || !routeActive()) return;
                const responseTotal = Number.isFinite(data.total) ? data.total : (data.items?.length || 0);
                const responsePageSize = data.pageSize || PAGE_SIZE;
                const lastPage = Math.max(1, Math.ceil(responseTotal / responsePageSize));
                const responsePage = Math.max(1, Number(data.page) || requestedPage);
                if (requestedPage > lastPage || responsePage > lastPage) {
                    const target = lastPage;
                    query.set('page', String(target));
                    writeCatalogUrl(false);
                    apiParams.set('page', String(target));
                    // One bounded clamp retry; never loop on a misbehaving server.
                    data = await api(`/problems?${apiParams}`, undefined, { signal: controller.signal });
                }
            } else {
                // q/tag/runtime are matched locally, so they must not narrow the fetch.
                for (const key of ['q', 'tag', 'runtime']) apiParams.delete(key);
                const firstParams = new URLSearchParams(apiParams);
                firstParams.set('page', '1');
                // Single capped request attempt (P7); backends with a fixed pageSize ignore it.
                firstParams.set('pageSize', '200');
                const first = await api(`/problems?${firstParams}`, undefined, { signal: controller.signal });
                if (requestId !== requestSeq || controller.signal.aborted || !routeActive()) return;
                const allItems = [...(first.items || [])];
                const fetchedPageSize = first.pageSize || PAGE_SIZE;
                const total = Number.isFinite(first.total) ? first.total : allItems.length;
                const totalPages = Math.min(CLIENT_PAGE_CAP, Math.max(1, Math.ceil(total / fetchedPageSize)));
                if (totalPages > 1 && allItems.length < total) {
                    const rest = await Promise.all(
                        Array.from({ length: totalPages - 1 }, (_, i) => {
                            const p = new URLSearchParams(apiParams);
                            p.set('page', String(i + 2));
                            return api(`/problems?${p}`, undefined, { signal: controller.signal }).catch(() => ({ items: [] }));
                        }),
                    );
                    for (const pageData of rest) allItems.push(...(pageData.items || []));
                }
                if (requestId !== requestSeq || controller.signal.aborted || !routeActive()) return;
                const filtered = sortItems(
                    filterCatalogItems(allItems, {
                        track: activeTrack,
                        mode: mode.value,
                        difficulty: level.value,
                        progress: progress.value,
                        runtime: runtimeFilter.value,
                        tag: tag.value,
                    }).filter((p) => matchesQuery(p, qText)),
                );
                const rawPage = query.get('page');
                const curPage = Math.max(1, Number(rawPage) || 1);
                const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
                const safePage = Math.min(curPage, pages);
                if (rawPage !== null && rawPage !== String(safePage)) {
                    query.set('page', String(safePage));
                    writeCatalogUrl(false);
                }
                data = {
                    items: filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
                    total: filtered.length,
                    page: safePage,
                    pageSize: PAGE_SIZE,
                };
            }
            if (requestId !== requestSeq || controller.signal.aborted || !routeActive()) return; // stale response
            results.removeAttribute('aria-busy');
            lastData = data;
            const completeScope = catalogSnapshotLoaded;
            const scopedItems = completeScope ? filterSnapshotItems(catalogSnapshot) : data.items;
            const scopedTotal = completeScope ? scopedItems.length : data.total;

            if (!data.items.length) {
                renderKpis(scopedItems, scopedTotal, { complete: completeScope });
                renderDifficultyProgress(scopedItems);
                results.replaceChildren(
                    empty(
                        t('Chưa có bài phù hợp', 'No matching problems'),
                        t(
                            'Thử đổi bộ lọc. Đề mới chỉ xuất hiện sau khi được kiểm định và xuất bản.',
                            'Try different filters. New problems appear after validation and publication.',
                        ),
                    ),
                    el('p', {}, [
                        button(t('Xóa bộ lọc', 'Clear filters'), clearAllFilters),
                    ]),
                );
                return;
            }
            renderKpis(scopedItems, scopedTotal, { complete: completeScope });
            renderDifficultyProgress(scopedItems);
            const currentTagLower = tag.value.trim().toLowerCase();
            const rows = data.items.map((p) => {
                const subBadges = [];
                if (p.mode === 'system_design') {
                    subBadges.push(
                        el('span', {
                            class: `cn-star-pill${p.bestStars > 0 ? ' earned' : ''}`,
                            title: t('Số sao đạt được', 'Earned stars'),
                            text: starGlyphs(p.bestStars || 0),
                        }),
                    );
                    if (p.world) subBadges.push(el('span', { class: 'cn-tag', text: p.world }));
                }
                if (p.mode === 'design_pattern' && p.patternFamily) {
                    subBadges.push(el('span', { class: 'cn-tag accent', text: p.patternFamily }));
                }
                const progKey = p.progress || 'unattempted';
                const meta = PROGRESS_META[progKey] || { glyph: '—', vi: String(progKey), en: String(progKey) };
                const rowTags = el(
                    'div',
                    { class: 'cn-tags cn-inline-tags' },
                    (p.tags || []).map((tagText) => {
                        const isActiveTag = String(tagText).toLowerCase() === currentTagLower;
                        return el('button', {
                            type: 'button',
                            class: `cn-tag${isActiveTag ? ' is-active' : ''}`,
                            'aria-pressed': String(isActiveTag),
                            title: t(`Lọc theo nhãn ${tagText}`, `Filter by tag ${tagText}`),
                            text: tagText,
                            onclick: () => {
                                tag.value = isActiveTag ? '' : String(tagText);
                                query.set('page', '1');
                                load({ push: true });
                            },
                        });
                    }),
                );
                const bookmarkLabel = t(`Lưu bài ${p.problemId}`, `Bookmark problem ${p.problemId}`);
                const bookmarkControls = [];
                let bookmarkBusy = false;
                const signedIn = () => Boolean(clientState.session?.user);
                const paintBookmark = (value) => {
                    const userSignedIn = signedIn();
                    for (const btn of bookmarkControls) {
                        btn.textContent = value ? '★' : '☆';
                        btn.classList.toggle('is-bookmarked', Boolean(value));
                        btn.setAttribute('aria-pressed', String(Boolean(value)));
                        btn.setAttribute('aria-label', bookmarkLabel);
                        btn.title = userSignedIn
                            ? (value ? t('Bỏ lưu', 'Remove bookmark') : t('Lưu bài tập', 'Bookmark problem'))
                            : t('Đăng nhập để lưu bài', 'Sign in to bookmark');
                        btn.disabled = !userSignedIn || bookmarkBusy;
                        if (userSignedIn) btn.removeAttribute('aria-describedby');
                        else btn.setAttribute('aria-describedby', 'cn-bookmark-signin-hint');
                    }
                };
                const toggleBookmark = async () => {
                    if (bookmarkBusy || !signedIn()) return;
                    const prev = Boolean(p.bookmarked);
                    const next = !prev;
                    bookmarkBusy = true;
                    p.bookmarked = next;
                    setSnapshotBookmark(p.problemId, next);
                    paintBookmark(next);
                    try {
                        const d = await guardedApi(main, `/problems/${p.problemId}/bookmark`, { bookmarked: next });
                        if (clientState.sessionInvalid || !routeActive()) {
                            p.bookmarked = prev;
                            setSnapshotBookmark(p.problemId, prev);
                            bookmarkBusy = false;
                            return;
                        }
                        const confirmed = typeof d?.bookmarked === 'boolean' ? d.bookmarked : next;
                        p.bookmarked = confirmed;
                        setSnapshotBookmark(p.problemId, confirmed);
                        bookmarkBusy = false;
                        paintBookmark(confirmed);
                        toast(
                            confirmed
                                ? t(`Đã lưu bài #${p.problemId}`, `Bookmarked #${p.problemId}`)
                                : t(`Đã bỏ lưu bài #${p.problemId}`, `Removed bookmark #${p.problemId}`),
                            { kind: 'success', timeout: 2000 },
                        );
                    } catch (err) {
                        p.bookmarked = prev;
                        setSnapshotBookmark(p.problemId, prev);
                        bookmarkBusy = false;
                        paintBookmark(prev);
                        if (routeActive()) toast(errorMessage(err), { kind: 'error' });
                    }
                };
                const makeBookmarkButton = (extraClass = '') => {
                    const btn = el('button', {
                        type: 'button',
                        class: `cn-row-bookmark${extraClass ? ` ${extraClass}` : ''}${p.bookmarked ? ' is-bookmarked' : ''}`,
                        text: p.bookmarked ? '★' : '☆',
                        disabled: !signedIn(),
                        'aria-pressed': String(Boolean(p.bookmarked)),
                        'aria-label': bookmarkLabel,
                        title: signedIn()
                            ? (p.bookmarked ? t('Bỏ lưu', 'Remove bookmark') : t('Lưu bài tập', 'Bookmark problem'))
                            : t('Đăng nhập để lưu bài', 'Sign in to bookmark'),
                        onclick: toggleBookmark,
                    });
                    bookmarkControls.push(btn);
                    return btn;
                };
                const bookmarkBtn = makeBookmarkButton();
                const mobileBookmarkBtn = makeBookmarkButton('cn-row-bookmark-mobile');
                paintBookmark(Boolean(p.bookmarked));
                return el('tr', { 'data-problem-id': String(p.problemId), 'data-mode': p.mode }, [
                    el('td', {}, [
                        el('span', {
                            class: `cn-progress-glyph is-${progKey}`,
                            role: 'img',
                            'aria-label': t(meta.vi, meta.en),
                            text: meta.glyph,
                        }),
                    ]),
                    el('td', {}, [
                        el('div', { class: 'cn-title-row' }, [
                            el('a', {
                                class: 'cn-problem-title',
                                href: `${base}/problems/${p.problemId}`,
                                text: `${p.problemId}. ${p.title}`,
                            }),
                            mobileBookmarkBtn,
                            ...subBadges,
                            rowTags,
                        ]),
                    ]),
                    el('td', {}, [difficulty(p.difficulty)]),
                    el('td', { class: 'cn-desktop-only', text: MODE_LABELS[p.mode] || p.mode }),
                    el('td', { class: 'cn-desktop-only' }, [bookmarkBtn]),
                ]);
            });
            const pages = Math.max(1, Math.ceil(data.total / (data.pageSize || PAGE_SIZE)));
            const page = Math.min(Math.max(1, Number(data.page) || 1), pages);
            const sortArrow = (key) => (sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '');
            const tableWrap = showTable(
                ['', t('Bài tập', 'Problem'), t('Độ khó', 'Difficulty'), t('Dạng', 'Mode'), ''],
                rows,
                [3, 4],
            );
            const ths = tableWrap.querySelectorAll('thead th');
            if (ths[1]) {
                ths[1].setAttribute('aria-sort', sortKey === 'title' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
                ths[1].replaceChildren(
                    el('button', {
                        type: 'button',
                        class: 'cn-sort-btn',
                        text: `${t('Bài tập', 'Problem')}${sortArrow('title')}`,
                        onclick: () => toggleSort('title'),
                    }),
                );
            }
            if (ths[2]) {
                ths[2].setAttribute('aria-sort', sortKey === 'difficulty' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
                ths[2].replaceChildren(
                    el('button', {
                        type: 'button',
                        class: 'cn-sort-btn',
                        text: `${t('Độ khó', 'Difficulty')}${sortArrow('difficulty')}`,
                        onclick: () => toggleSort('difficulty'),
                    }),
                );
            }
            results.replaceChildren(
                tableWrap,
                // D3 + A15: shared pagination bar with labelled prev/next buttons.
                pagination({
                    page,
                    pages,
                    total: data.total,
                    onGo: (nextPage) => {
                        query.set('page', String(nextPage));
                        load({ push: true });
                    },
                }),
            );
        } catch (e) {
            if (requestId !== requestSeq || controller.signal.aborted || !routeActive()) return; // superseded by a newer load
            results.removeAttribute('aria-busy');
            results.replaceChildren(
                empty(t('Không tải được danh sách', 'Could not load problems'), errorMessage(e)),
                el('p', {}, [button(t('Thử lại', 'Retry'), () => load())]),
            );
        }
    }

    // The initial load also starts the non-blocking full-catalog fetch so the
    // complete filtered scope drives KPIs/progress without delaying first paint.
    await load();

    // L1 dispose contract: the in-place router calls this before swapping views.
    return {
        dispose() {
            requestSeq++; // invalidate any in-flight load
            activeController?.abort();
            clearTimeout(searchTimer);
        },
    };
}

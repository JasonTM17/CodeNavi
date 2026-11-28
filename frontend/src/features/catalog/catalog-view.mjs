import {
    TRACKS,
    problemTrack,
    starGlyphs,
    filterCatalogItems,
} from '../../core/state.mjs';

import {
    el,
    button,
    select,
    empty,
    tags,
    difficulty,
    showTable,
    pagination,
    setActiveNav,
    skeleton,
} from '../../core/dom.mjs';

import { t, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n.mjs';

import { api, base } from '../../core/api.mjs';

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

// Skeleton rows are unstyled in the stylesheets, so give them a minimal local
// treatment (token colors only) to make loading visible in both themes.
function decorateSkeleton(node) {
    for (const row of node.children) {
        row.style.height = '16px';
        row.style.marginBottom = 'var(--space-2)';
        row.style.borderRadius = 'var(--radius-sm)';
        row.style.background = 'color-mix(in srgb, var(--line) 55%, transparent)';
    }
    return node;
}

export async function renderCatalogView(main) {

    setActiveNav('practice');
    const query = new URLSearchParams(location.search);
    let activeTrack = query.get('track') || (query.get('mode') ? problemTrack(query.get('mode')) : '');
    if (!TRACKS.some((tr) => tr.id === activeTrack)) activeTrack = '';

    // S2: monotonically increasing request id + AbortController — the last-issued
    // load wins and every stale response is dropped before it touches the DOM.
    let requestSeq = 0;
    let activeController = null;
    let searchTimer = null;

    const q = el('input', {
        class: 'cn-input cn-search',
        placeholder: t('Tìm tên bài…', 'Search problem titles…'),
        value: query.get('q') || '',
        'aria-label': t('Tìm bài', 'Search problems'),
        oninput: () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                query.set('page', '1');
                load({ push: true });
            }, SEARCH_DEBOUNCE_MS);
        },
    });
    const mode = select(
        [['', t('Tất cả dạng bài', 'All modes')], ...Object.entries(MODE_LABELS)],
        query.get('mode') || '',
        t('Dạng bài', 'Mode'),
    );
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
    const content = el('section');
    const form = el(
        'form',
        {
            class: 'cn-filters',
            onsubmit: (event) => {
                event.preventDefault();
                clearTimeout(searchTimer);
                if (mode.value) activeTrack = problemTrack(mode.value);
                syncTabs();
                query.set('page', '1');
                load({ push: true });
            },
        },
        [
            q,
            mode,
            level,
            progress,
            runtimeFilter,
            tag,
            el('button', { class: 'cn-button', type: 'submit', text: t('Lọc', 'Filter') }),
        ],
    );
    const results = el('div');
    content.append(trackTabs, kpiStrip, form, results);

    main.replaceChildren(
        el('div', { class: 'cn-catalog' }, [
            el('div', { class: 'cn-catalog-bar' }, [
                // A10: the catalog landing title is a real h1 (class kept for styling/e2e).
                el('h1', { class: 'cn-side-title', text: t('Kho bài tập', 'Problem catalog') }),
                kpiStrip,
            ]),
            content,
        ]),
    );

    function renderKpis(items, totalCount) {
        const solvedCount = items.filter((p) => p.progress === 'solved').length;
        const starsEarned = items.reduce(
            (sum, p) => sum + (Number.isSafeInteger(p.bestStars) ? p.bestStars : 0),
            0,
        );
        const sysCount = items.filter((p) => p.mode === 'system_design').length;
        const trackMeta = TRACKS.find((tr) => tr.id === activeTrack) || TRACKS[0];
        kpiStrip.replaceChildren(
            el('div', { class: 'cn-kpi-card' }, [
                el('span', { text: t('Số bài hiển thị', 'Visible problems') }),
                el('strong', { text: String(totalCount) }),
            ]),
            el('div', { class: 'cn-kpi-card' }, [
                el('span', { text: t('Đã hoàn thành (trang)', 'Solved (page)') }),
                el('strong', { text: `${solvedCount} / ${items.length}` }),
            ]),
            el('div', { class: 'cn-kpi-card' }, [
                el('span', { text: t('Sao System Design', 'SysDesign stars') }),
                el('strong', { text: `★ ${starsEarned}${sysCount ? ` / ${sysCount * 3}` : ''}` }),
            ]),
            el('div', { class: 'cn-kpi-card' }, [
                el('span', { text: t('Trụ cột đang chọn', 'Active track') }),
                el('strong', { text: t(trackMeta.vi, trackMeta.en) }),
            ]),
        );
    }

    async function load({ push = false } = {}) {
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
        const qs = query.toString();
        history[push ? 'pushState' : 'replaceState'](null, '', qs ? `${base}?${qs}` : base);

        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;

        results.setAttribute('aria-busy', 'true');
        results.replaceChildren(decorateSkeleton(skeleton('table')));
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
            // param), for multi-field search (server q is title-only) and for the
            // algorithm track without an explicit mode.
            const needsClientFilter =
                Boolean(runtimeFilter.value) || Boolean(qText) || (activeTrack === 'algorithm' && !mode.value);
            let data;
            if (!needsClientFilter) {
                data = await api(`/problems?${apiParams}`, undefined, { signal: controller.signal });
            } else {
                // q/tag/runtime are matched locally, so they must not narrow the fetch.
                for (const key of ['q', 'tag', 'runtime']) apiParams.delete(key);
                const firstParams = new URLSearchParams(apiParams);
                firstParams.set('page', '1');
                // Single capped request attempt (P7); backends with a fixed pageSize ignore it.
                firstParams.set('pageSize', '200');
                const first = await api(`/problems?${firstParams}`, undefined, { signal: controller.signal });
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
                const filtered = filterCatalogItems(allItems, {
                    track: activeTrack,
                    mode: mode.value,
                    difficulty: level.value,
                    progress: progress.value,
                    runtime: runtimeFilter.value,
                    tag: tag.value,
                }).filter((p) => matchesQuery(p, qText));
                const curPage = Math.max(1, Number(query.get('page')) || 1);
                data = {
                    items: filtered.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE),
                    total: filtered.length,
                    page: curPage,
                    pageSize: PAGE_SIZE,
                };
            }
            if (requestId !== requestSeq || controller.signal.aborted) return; // stale response
            results.removeAttribute('aria-busy');

            if (!data.items.length) {
                renderKpis([], 0);
                results.replaceChildren(
                    empty(
                        t('Chưa có bài phù hợp', 'No matching problems'),
                        t(
                            'Thử đổi bộ lọc. Đề mới chỉ xuất hiện sau khi được kiểm định và xuất bản.',
                            'Try different filters. New problems appear after validation and publication.',
                        ),
                    ),
                );
                return;
            }
            renderKpis(data.items, data.total);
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
                const meta = PROGRESS_META[p.progress] || { glyph: '—', vi: String(p.progress || ''), en: String(p.progress || '') };
                return el('tr', { 'data-problem-id': String(p.problemId), 'data-mode': p.mode }, [
                    el('td', {}, [
                        el('span', {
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
                            ...subBadges,
                        ]),
                        tags(p.tags || []),
                    ]),
                    el('td', {}, [difficulty(p.difficulty)]),
                    el('td', { class: 'cn-desktop-only', text: MODE_LABELS[p.mode] || p.mode }),
                    el('td', { text: p.bookmarked ? '★' : '', title: t('Đã lưu', 'Bookmarked') }),
                ]);
            });
            const page = data.page || 1;
            const pages = Math.max(1, Math.ceil(data.total / (data.pageSize || PAGE_SIZE)));
            results.replaceChildren(
                showTable(
                    ['', t('Bài tập', 'Problem'), t('Độ khó', 'Difficulty'), t('Dạng', 'Mode'), ''],
                    rows,
                    [3],
                ),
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
            if (requestId !== requestSeq || controller.signal.aborted) return; // superseded by a newer load
            results.removeAttribute('aria-busy');
            results.replaceChildren(
                empty(t('Không tải được danh sách', 'Could not load problems'), errorMessage(e)),
                el('p', {}, [button(t('Thử lại', 'Retry'), () => load())]),
            );
        }
    }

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

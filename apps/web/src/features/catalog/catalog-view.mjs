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

import { t, getLocale, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { icon } from '../../core/ui/icons.mjs';

import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';
import {
    fetchAllProblems,
    getCatalogVersion,
    prefetchProblem,
    updateCatalogItem,
} from '../../core/http/catalog-cache.mjs';
import { anyModalOpen, isEditableTarget } from '../../core/interactions/shortcuts.mjs';

import { pickRandomProblem } from '../../components/problem-drawer.mjs';
import { mountAntdWidget } from '../../components/antd-bridge.mjs';
import { recommendProblems } from '../../domain/recommendations.mjs';
import { buildActivityHeatmap, pickDailyChallenge } from '../../domain/engagement.mjs';
import { projectShareableQuery } from '../../domain/navigation/route-state.mjs';

// Idea 15: search input is debounced before it triggers a reload.
const SEARCH_DEBOUNCE_MS = 250;
const PAGE_SIZE = 20;

// A16: the progress cell keeps its visible glyph as the only DOM text and carries
// a localized accessible name via role="img" + aria-label on the glyph span.
const PROGRESS_META = {
    solved: { glyph: '✓', vi: 'Đã giải', en: 'Solved' },
    attempted: { glyph: '◔', vi: 'Đã thử', en: 'Attempted' },
    unattempted: { glyph: '—', vi: 'Chưa làm', en: 'Not started' },
};

// System Design worlds are stored as slugs (e.g. world-4-ai); surface the
// localized human title while keeping the slug available in the title attr.
const WORLD_LABELS = Object.freeze({
    'world-1-surge': ['Nền tảng', 'Foundations'],
    'world-2-bottleneck': ['Hệ thống tải cao', 'High-Traffic Systems'],
    'world-3-chaos': ['Chaos & đa vùng AZ', 'Chaos & Multi-AZ'],
    'world-4-ai': ['AI / RAG & Quản trị token', 'AI / RAG & Token Governance'],
});

const TRACK_SUBTITLES = Object.freeze({
    '': ['4 trụ cột', 'All 4 tracks'],
    algorithm: ['DP · Graph · Tree', 'DP · Graph · Tree'],
    sql: ['Window · CTE · Cohort', 'Window · CTE · Cohort'],
    system_design: ['SLO · Chaos · RAG', 'SLO · Chaos · RAG'],
    design_pattern: ['GoF · SOLID · AST', 'GoF · SOLID · AST'],
});

import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';

function worldLabel(world) {
    const pair = WORLD_LABELS[world];
    return pair ? t(pair[0], pair[1]) : String(world || '');
}

// Idea 15: multi-field fuzzy match — every whitespace token of the query must hit
// the problem id, title or tags haystack (title-only matching lives in state.mjs).
function matchesQuery(p, qText) {
    const tokens = String(qText || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    const enTitle = displayProblemTitle(p.title, 'en');
    const haystack = `${p.problemId ?? ''} ${p.title ?? ''} ${enTitle} ${(p.tags || []).join(' ')}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}

export async function renderCatalogView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    const rawQuery = new URLSearchParams(location.search);
    const projected = projectShareableQuery(location.search);
    const needsQueryStrip = projected.droppedKeys.length > 0 || rawQuery.size !== projected.keys.length;
    if (needsQueryStrip) {
        history.replaceState(null, '', `${location.pathname}${projected.search}${location.hash}`);
        window.dispatchEvent(new Event('codenavi:locationchange'));
    }
    const query = needsQueryStrip ? new URLSearchParams(projected.search) : rawQuery;
    let activeTrack = query.get('track') || (query.get('mode') ? problemTrack(query.get('mode')) : '');
    if (!TRACKS.some((tr) => tr.id === activeTrack)) activeTrack = '';

    // S2: monotonically increasing request id + AbortController — the last-issued
    // load wins and every stale response is dropped before it touches the DOM.
    let requestSeq = 0;
    let searchTimer = null;
    let sortKey = 'id';
    let sortDir = 'asc';
    let savedOnly = query.get('saved') === '1';
    let selectedDifficulty = query.get('difficulty') || '';
    let catalogSnapshot = [];
    let catalogSnapshotLoaded = false;
    let snapshotVersion = -1;
    let snapshotPromise = null;
    let lastData = null;
    const bookmarkOverrides = new Map();
    const quickBar = el('div', { class: 'cn-quick-bar' });
    const studyPlansHost = el('div', { class: 'cn-study-plans-host' });
    const trackTabsHost = el('div', { class: 'cn-track-tabs-host' });
    let studyPlansWidget = null;
    let trackWidget = null;
    let quickWidget = null;
    let sidebarWidget = null;
    let heatmapModel = buildActivityHeatmap([], 84);
    let heatmapFetched = false;
    let lastTopTags = [];
    let lastRecs = [];
    let lastSidebarKpis = [];
    let lastSidebarBuckets = [];
    let lastSidebarSolved = 0;
    let lastSidebarTotal = 0;
    const headerSubtitle = el('p', {
        class: 'cn-catalog-sub',
        text: t(
            '99 bài · Thuật toán, SQL, System Design & Design Patterns',
            '99 problems · Algorithms, SQL, System Design & Design Patterns',
        ),
    });
    const dailyStrip = el('div', {
        class: 'cn-daily-strip-host',
        role: 'region',
        'aria-label': t('Thử thách hôm nay', 'Daily challenge'),
    });

    function formatShortDate(dateKey) {
        const parts = String(dateKey || '').split('-');
        return parts.length === 3 ? `${parts[2]}/${parts[1]}` : '';
    }

    function renderDailyChallenge(allItems = null) {
        const pick = Array.isArray(allItems) && allItems.length ? pickDailyChallenge(allItems) : null;
        if (!pick) {
            dailyStrip.replaceChildren();
            return;
        }
        const p = pick.problem;
        const solved = p.progress === 'solved';
        const shortDate = formatShortDate(pick.dateKey);
        const stripLink = el('a', {
            class: 'cn-daily-strip',
            href: `${base}/problems/${p.problemId}`,
            onpointerenter: () => prefetchProblem(p.problemId),
            onfocus: () => prefetchProblem(p.problemId),
        }, [
            el('span', {
                class: 'cn-daily-strip-kicker',
                text: shortDate
                    ? `${t('Hôm nay', 'Daily')} ${shortDate}`
                    : t('Hôm nay', 'Daily'),
            }),
            el('span', { class: 'cn-daily-strip-title', text: `${p.problemId}. ${displayProblemTitle(p.title)}` }),
            solved
                ? el('span', { class: 'cn-daily-strip-status is-solved', text: '✓' })
                : el('span', { class: 'cn-daily-strip-cta', text: t('Giải →', 'Solve →') }),
        ]);
        dailyStrip.replaceChildren(stripLink);
    }

    function syncArenaMeta(allItems = null) {
        const hasItems = Array.isArray(allItems) && allItems.length > 0;
        const total = hasItems ? allItems.length : 99;
        headerSubtitle.textContent = t(
            `${total} bài · Thuật toán, SQL, System Design & Design Patterns`,
            `${total} problems · Algorithms, SQL, System Design & Design Patterns`,
        );
        renderDailyChallenge(hasItems ? allItems : null);
    }
    syncArenaMeta();

    function getStudyPlansProps() {
        const hasSnapshot = catalogSnapshotLoaded && catalogSnapshot.length > 0;
        const { counts, solved } = hasSnapshot ? computeTrackCounts(catalogSnapshot) : { counts: null, solved: null };
        const fallback = { algorithm: 32, sql: 32, system_design: 20, design_pattern: 15 };
        return {
            locale: getLocale(),
            heading: t('Lộ trình luyện tập', 'Study Plans'),
            subheading: '',
            activeTrack,
            plans: [
                {
                    id: 'algorithm',
                    title: t('Algorithms', 'Algorithms'),
                    tagline: t('DP · Graph · Tree', 'DP · Graph · Tree'),
                    badge: `${counts ? counts.algorithm : fallback.algorithm}`,
                    count: counts ? counts.algorithm : fallback.algorithm,
                    solved: solved ? solved.algorithm : 0,
                },
                {
                    id: 'sql',
                    title: t('SQL Lab', 'SQL Lab'),
                    tagline: t('Window · CTE · Cohort', 'Window · CTE · Cohort'),
                    badge: `${counts ? counts.sql : fallback.sql}`,
                    count: counts ? counts.sql : fallback.sql,
                    solved: solved ? solved.sql : 0,
                },
                {
                    id: 'system_design',
                    title: t('SysDesign Game', 'SysDesign Game'),
                    tagline: t('SLO · Chaos · RAG', 'SLO · Chaos · RAG'),
                    badge: `${counts ? counts.system_design : fallback.system_design}`,
                    count: counts ? counts.system_design : fallback.system_design,
                    solved: solved ? solved.system_design : 0,
                    launchHref: `${base}/game`,
                    launchLabel: t('Chơi →', 'Play →'),
                },
                {
                    id: 'design_pattern',
                    title: t('Design Patterns', 'Design Patterns'),
                    tagline: t('GoF · SOLID · AST', 'GoF · SOLID · AST'),
                    badge: `${counts ? counts.design_pattern : fallback.design_pattern}`,
                    count: counts ? counts.design_pattern : fallback.design_pattern,
                    solved: solved ? solved.design_pattern : 0,
                },
            ],
            onSelect: (trackId) => {
                const tr = TRACKS.find((item) => item.id === trackId) || TRACKS[0];
                if (tr) selectTrack(tr);
            },
        };
    }

    async function loadHeatmapData() {
        if (heatmapFetched) return;
        heatmapFetched = true;
        if (!clientState.session?.user) {
            heatmapModel = buildActivityHeatmap([], 84);
            sidebarWidget?.update(getSidebarProps());
            return;
        }
        try {
            const first = await api('/submissions?page=1', undefined, { signal: ctx?.signal });
            if (!routeActive()) return;
            const records = Array.isArray(first?.items) ? [...first.items] : [];
            const pageSize = Number(first?.pageSize) || 20;
            const total = Number(first?.total) || records.length;
            if (total > pageSize) {
                const extraPages = total > pageSize * 2 ? [2, 3] : [2];
                const extra = await Promise.allSettled(
                    extraPages.map((pNum) => api(`/submissions?page=${pNum}`, undefined, { signal: ctx?.signal })),
                );
                for (const res of extra) {
                    if (res.status === 'fulfilled' && Array.isArray(res.value?.items)) {
                        records.push(...res.value.items);
                    }
                }
            }
            if (!routeActive()) return;
            heatmapModel = buildActivityHeatmap(records, 84);
            sidebarWidget?.update(getSidebarProps());
        } catch {
            // Fail soft: guest/network error keeps empty 84-day grid cleanly.
            heatmapModel = buildActivityHeatmap([], 84);
        }
    }

    function computeTrackCounts(allItems) {
        const counts = { '': allItems.length, algorithm: 0, sql: 0, system_design: 0, design_pattern: 0 };
        const solved = { '': 0, algorithm: 0, sql: 0, system_design: 0, design_pattern: 0 };
        for (const item of allItems) {
            const tr = problemTrack(item.mode);
            counts[tr] = (counts[tr] || 0) + 1;
            if (item.progress === 'solved') {
                solved[''] += 1;
                solved[tr] = (solved[tr] || 0) + 1;
            }
        }
        return { counts, solved };
    }

    function getTrackProps() {
        const hasSnapshot = catalogSnapshotLoaded && catalogSnapshot.length > 0;
        const { counts, solved } = hasSnapshot ? computeTrackCounts(catalogSnapshot) : { counts: null, solved: null };
        return {
            locale: getLocale(),
            ariaLabel: t('Chọn chủ đề luyện tập', 'Practice tracks'),
            activeTrack,
            tracks: TRACKS.map((tr) => {
                const subPair = TRACK_SUBTITLES[tr.id] || ['', ''];
                return {
                    id: tr.id,
                    label: t(tr.vi, tr.en),
                    subtitle: t(subPair[0], subPair[1]),
                    count: counts ? (counts[tr.id] ?? 0) : tr.count,
                    solved: solved ? (solved[tr.id] ?? 0) : 0,
                };
            }),
            onSelect: (trackId) => {
                const tr = TRACKS.find((item) => item.id === trackId);
                if (tr) selectTrack(tr);
            },
        };
    }

    function getQuickProps() {
        return {
            locale: getLocale(),
            difficulty: selectedDifficulty || '',
            savedOnly,
            savedLabel: t('Đã lưu', 'Saved'),
            difficultyAriaLabel: t('Lọc nhanh theo độ khó', 'Quick difficulty filter'),
            tagsAriaLabel: t('Chủ đề phổ biến', 'Popular tags'),
            difficultyOptions: [
                { value: '', label: t('Tất cả', 'All') },
                { value: 'easy', label: t('Cơ bản', 'Easy') },
                { value: 'medium', label: t('Trung bình', 'Medium') },
                { value: 'hard', label: t('Nâng cao', 'Hard') },
            ],
            topTags: lastTopTags,
            showTags: advancedOpen,
            onDifficultyChange: (val) => {
                selectedDifficulty = val;
                syncQuickDiffPills();
                query.set('page', '1');
                load({ push: true });
            },
            onSavedToggle: () => {
                savedOnly = !savedOnly;
                syncQuickDiffPills();
                query.set('page', '1');
                load({ push: true });
            },
            onTagClick: (label, currentlyActive) => {
                tag.value = currentlyActive ? '' : label;
                syncMoreFiltersBtn();
                query.set('page', '1');
                load({ push: true });
            },
        };
    }

    function getSidebarProps() {
        return {
            locale: getLocale(),
            progressTitle: t('Tiến độ luyện tập', 'Practice progress'),
            progressAriaLabel: t('Tiến độ theo độ khó', 'Progress by difficulty'),
            kpiAriaLabel: t('Tổng quan tiến độ', 'Progress summary'),
            solvedTotal: lastSidebarSolved,
            totalCount: lastSidebarTotal,
            buckets: lastSidebarBuckets,
            kpis: lastSidebarKpis,
            heatmap: {
                title: t('Lịch hoạt động (12 tuần)', 'Activity (12 weeks)'),
                streakLabel:
                    heatmapModel.streak.current > 0
                        ? t(`Chuỗi ${heatmapModel.streak.current} ngày`, `${heatmapModel.streak.current}d streak`)
                        : t('0 ngày liên tiếp', '0d streak'),
                summaryLabel: t(
                    `${heatmapModel.activeDays} ngày · ${heatmapModel.totalSubmissions} bài nộp`,
                    `${heatmapModel.activeDays} active days · ${heatmapModel.totalSubmissions} subs`,
                ),
                emptyHint: t('Đăng nhập & nộp bài để lên chuỗi ngày', 'Sign in & submit to build your streak'),
                lessLabel: t('Ít', 'Less'),
                moreLabel: t('Nhiều', 'More'),
                signedIn: Boolean(clientState.session?.user),
                totalSubmissions: heatmapModel.totalSubmissions,
                activeDays: heatmapModel.activeDays,
                currentStreak: heatmapModel.streak.current,
                cells: heatmapModel.cells,
            },
            recTitle: t('Đề xuất cho bạn', 'Recommended for you'),
            recSub: t(
                'Dựa trên tiến độ, bookmark và các bài bạn đang làm dở.',
                'Based on your progress, bookmarks and in-progress problems.',
            ),
            recommendations: lastRecs,
            campaign: {
                badge: t('Interactive Lab', 'Interactive Lab'),
                title: t('Chiến dịch GonnaCrash', 'GonnaCrash Campaign'),
                subtitle: t(
                    'Xử lý sự cố tải cao, Chaos đa vùng AZ, AI/RAG & refactor Design Patterns theo thời gian thực.',
                    'Survive traffic surges, multi-AZ chaos, AI/RAG governance & live Design Pattern refactors.',
                ),
                ctaLabel: t('Mở bản đồ chiến dịch', 'Launch Campaign Map'),
                href: `${base}/game`,
            },
            onPrefetch: (problemId) => prefetchProblem(problemId),
        };
    }

    function syncTrackCounts(allItems) {
        if (!Array.isArray(allItems) || !allItems.length) return;
        trackWidget?.update(getTrackProps());
        studyPlansWidget?.update(getStudyPlansProps());
    }

    function renderTopTags(allItems) {
        const scoped = activeTrack
            ? allItems.filter((p) => problemTrack(p.mode) === activeTrack)
            : allItems;
        const freq = new Map();
        for (const p of scoped) {
            for (const raw of p.tags || []) {
                const label = String(raw || '').trim();
                if (!label) continue;
                const key = label.toLowerCase();
                const entry = freq.get(key) || { label, count: 0 };
                entry.count += 1;
                freq.set(key, entry);
            }
        }
        const currentLower = tag.value.trim().toLowerCase();
        lastTopTags = [...freq.values()]
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
            .slice(0, 8)
            .map(({ label, count }) => ({
                label,
                count,
                active: label.toLowerCase() === currentLower,
            }));
        quickWidget?.update(getQuickProps());
    }

    function syncQuickDiffPills() {
        quickWidget?.update(getQuickProps());
    }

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
        placeholder: t('Nhãn chủ đề (vd: array, dp, cte…)', 'Topic tag (e.g. array, dp, cte…)'),
        value: query.get('tag') || '',
        'aria-label': t('Nhãn chủ đề', 'Tag'),
        size: 16,
    });
    let advancedOpen = Boolean(query.get('runtime') || query.get('tag'));
    const moreCountBadge = el('span', { class: 'cn-more-count', hidden: true });
    const moreFiltersBtn = el('button', {
        type: 'button',
        class: `cn-button cn-more-filters-btn${advancedOpen ? ' is-open' : ''}`,
        'aria-expanded': String(advancedOpen),
        'aria-controls': 'cn-catalog-advanced-filters',
        onclick: () => {
            advancedOpen = !advancedOpen;
            advancedFiltersRow.hidden = !advancedOpen;
            moreFiltersBtn.classList.toggle('is-open', advancedOpen);
            moreFiltersBtn.setAttribute('aria-expanded', String(advancedOpen));
            quickWidget?.update(getQuickProps());
        },
    }, [icon('sliders', { size: 13 }), el('span', { text: t('Lọc thêm', 'More') }), moreCountBadge]);
    const advancedFiltersRow = el('div', {
        id: 'cn-catalog-advanced-filters',
        class: 'cn-filters-advanced',
        hidden: !advancedOpen,
    }, [
        el('div', { class: 'cn-filter-field' }, [
            el('span', { class: 'cn-filter-label', text: t('Môi trường chạy', 'Runtime') }),
            runtimeFilter,
        ]),
        el('div', { class: 'cn-filter-field' }, [
            el('span', { class: 'cn-filter-label', text: t('Nhãn chủ đề', 'Topic tag') }),
            tag,
        ]),
    ]);
    function syncMoreFiltersBtn() {
        const count = (runtimeFilter.value ? 1 : 0) + (tag.value.trim() ? 1 : 0);
        moreCountBadge.hidden = count === 0;
        moreCountBadge.textContent = String(count);
        moreFiltersBtn.classList.toggle('has-active', count > 0);
    }
    runtimeFilter.addEventListener('change', syncMoreFiltersBtn);
    tag.addEventListener('input', syncMoreFiltersBtn);
    syncMoreFiltersBtn();

    function selectTrack(tr) {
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
    }

    function syncTabs() {
        results?.setAttribute('aria-labelledby', `cn-catalog-tab-${activeTrack || 'all'}`);
        trackWidget?.update(getTrackProps());
        studyPlansWidget?.update(getStudyPlansProps());
    }

    const randomPickBtn = el('button', {
        type: 'button',
        class: 'cn-button',
        'data-action': 'catalog-random',
        onclick: async () => {
            try {
                const items = await requestSnapshot();
                const filtered = filterCatalogItems(items, {
                    track: activeTrack,
                    mode: mode.value,
                    difficulty: selectedDifficulty,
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
    const campaignHeroCta = el('a', {
        class: 'cn-button primary cn-arena-cta',
        href: `${base}/game`,
    }, [icon('layers', { size: 14 }), el('span', { text: t('Game System Design →', 'System Design Game →') })]);
    const activeFiltersBar = el('div', { class: 'cn-active-filters', hidden: true });
    const content = el('section', { class: 'cn-catalog-layout' });
    const mainColumn = el('div', { class: 'cn-catalog-main' });
    const sideColumn = el('aside', {
        class: 'cn-catalog-side',
        'aria-label': t('Tiến độ và gợi ý', 'Progress and recommendations'),
    });
    const writeCatalogUrl = (push) => {
        const qs = query.toString();
        history[push ? 'pushState' : 'replaceState'](null, '', qs ? `${base}?${qs}` : base);
        window.dispatchEvent(new Event('codenavi:locationchange'));
    };
    const clearAllFilters = () => {
        activeTrack = '';
        q.value = '';
        searchClearBtn.hidden = true;
        mode.value = '';
        appliedMode = '';
        selectedDifficulty = '';
        progress.value = '';
        runtimeFilter.value = '';
        tag.value = '';
        savedOnly = false;
        syncMoreFiltersBtn();
        syncQuickDiffPills();
        query.set('page', '1');
        syncTabs();
        load({ push: true });
    };
    const filtersPrimaryRow = el('div', { class: 'cn-filters-primary' }, [
        searchWrap,
        mode,
        progress,
        moreFiltersBtn,
        el('button', { class: 'cn-button', type: 'submit', text: t('Lọc', 'Filter') }),
    ]);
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
                syncMoreFiltersBtn();
                syncTabs();
                query.set('page', '1');
                load({ push: true });
            },
        },
        [filtersPrimaryRow, advancedFiltersRow],
    );
    const results = el('div', {
        id: 'cn-catalog-results',
        role: 'tabpanel',
        'aria-labelledby': `cn-catalog-tab-${activeTrack || 'all'}`,
    });
    const toolbarCard = el('div', { class: 'cn-catalog-toolbar' }, [form, quickBar, activeFiltersBar]);
    mainColumn.append(studyPlansHost, trackTabsHost, toolbarCard, results);
    content.append(mainColumn, sideColumn);

    studyPlansWidget = mountAntdWidget(studyPlansHost, 'StudyPlansWidget', getStudyPlansProps());
    trackWidget = mountAntdWidget(trackTabsHost, 'TrackPrepKit', getTrackProps());
    quickWidget = mountAntdWidget(quickBar, 'CatalogQuickControls', getQuickProps());
    sidebarWidget = mountAntdWidget(sideColumn, 'CatalogSidebar', getSidebarProps());
    loadHeatmapData();

    function recReasonText(rec) {
        const reason = rec?.reason;
        if (reason && typeof reason === 'object') {
            const locale = getLocale();
            return reason[locale] || reason.vi || reason.en || String(rec?.reasonKey || '');
        }
        return String(reason || rec?.reasonKey || '');
    }

    function renderRecommendations() {
        if (!catalogSnapshotLoaded || !catalogSnapshot.length) {
            lastRecs = [];
            sidebarWidget?.update(getSidebarProps());
            return;
        }
        let recs = [];
        try {
            recs = recommendProblems(catalogSnapshot, { limit: 3, currentProblemId: null }) || [];
        } catch {
            recs = [];
        }
        if (!Array.isArray(recs) || !recs.length) {
            lastRecs = [];
            sidebarWidget?.update(getSidebarProps());
            return;
        }
        const diffMap = {
            easy: t('Cơ bản', 'Easy'),
            medium: t('Trung bình', 'Medium'),
            hard: t('Nâng cao', 'Hard'),
        };
        lastRecs = recs
            .filter((rec) => rec?.problemId != null)
            .map((rec) => ({
                problemId: rec.problemId,
                title: displayProblemTitle(rec.title ?? ''),
                difficulty: rec.difficulty || 'medium',
                difficultyLabel: diffMap[rec.difficulty] || String(rec.difficulty || ''),
                modeLabel: MODE_LABELS[rec.mode] || rec.mode || '',
                pillar: problemTrack(rec.mode),
                reason: recReasonText(rec),
                href: `${base}/problems/${rec.problemId}`,
            }));
        sidebarWidget?.update(getSidebarProps());
    }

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
        lastSidebarSolved = counts.easy.solved + counts.medium.solved + counts.hard.solved;
        lastSidebarTotal = scoped.length;
        lastSidebarBuckets = [
            { label: t('Cơ bản', 'Easy'), key: 'easy', solved: counts.easy.solved, total: counts.easy.total },
            { label: t('Trung bình', 'Medium'), key: 'medium', solved: counts.medium.solved, total: counts.medium.total },
            { label: t('Nâng cao', 'Hard'), key: 'hard', solved: counts.hard.solved, total: counts.hard.total },
        ];
        sidebarWidget?.update(getSidebarProps());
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
        if (selectedDifficulty) {
            const diffMap = { easy: t('Cơ bản', 'Easy'), medium: t('Trung bình', 'Medium'), hard: t('Nâng cao', 'Hard') };
            addChip(`${t('Độ khó', 'Difficulty')}: ${diffMap[selectedDifficulty] || selectedDifficulty}`, () => {
                selectedDifficulty = '';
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
                syncMoreFiltersBtn();
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (tag.value.trim()) {
            addChip(`#${tag.value.trim()}`, () => {
                tag.value = '';
                syncMoreFiltersBtn();
                query.set('page', '1');
                load({ push: true });
            });
        }
        if (savedOnly) {
            addChip(t('Đã lưu', 'Saved'), () => {
                savedOnly = false;
                syncQuickDiffPills();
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
            el('div', { class: 'cn-catalog-header' }, [
                el('div', { class: 'cn-catalog-heading' }, [
                    // A10: the catalog landing title is a real h1 (class kept for styling/e2e).
                    el('h1', { class: 'cn-side-title', text: t('Kho bài tập', 'Problem catalog') }),
                    headerSubtitle,
                ]),
                el('div', { class: 'cn-catalog-header-right' }, [
                    dailyStrip,
                    randomPickBtn,
                ]),
            ]),
            content,
            signedOutHint,
        ]),
    );

    function renderKpis(items, totalCount, { complete = false } = {}) {
        const solvedCount = items.filter((p) => p.progress === 'solved').length;
        const starsEarned = items.reduce(
            (sum, p) => sum + (Number.isSafeInteger(p.bestStars) ? p.bestStars : 0),
            0,
        );
        const sysCount = items.filter((p) => p.mode === 'system_design').length;
        const trackMeta = TRACKS.find((tr) => tr.id === activeTrack) || TRACKS[0];
        lastSidebarKpis = [
            { label: t('Số bài hiển thị', 'Visible problems'), value: String(totalCount) },
            {
                label: complete ? t('Đã giải', 'Solved') : t('Đã hoàn thành (trang)', 'Solved (page)'),
                value: String(solvedCount),
                suffix: `/ ${items.length}`,
            },
            {
                label: t('Sao System Design', 'SysDesign stars'),
                value: String(starsEarned),
                suffix: sysCount ? `/ ${sysCount * 3}` : '★',
            },
            { label: t('Trụ cột đang chọn', 'Active track'), value: t(trackMeta.vi, trackMeta.en) },
        ];
        sidebarWidget?.update(getSidebarProps());
    }

    function filterSnapshotItems(items) {
        return filterCatalogItems(items, {
            track: activeTrack,
            mode: mode.value,
            difficulty: selectedDifficulty,
            progress: progress.value,
            runtime: runtimeFilter.value,
            tag: tag.value,
        }).filter((p) => (!savedOnly || p.bookmarked) && matchesQuery(p, q.value));
    }

    function setSnapshotBookmark(problemId, value) {
        const key = String(problemId);
        bookmarkOverrides.set(key, Boolean(value));
        const snapshotItem = catalogSnapshot.find((item) => String(item.problemId) === key);
        if (snapshotItem) snapshotItem.bookmarked = Boolean(value);
    }

    function resetStaleSnapshot() {
        if (catalogSnapshotLoaded && snapshotVersion !== getCatalogVersion()) {
            catalogSnapshotLoaded = false;
            snapshotVersion = -1;
            catalogSnapshot = [];
            renderRecommendations();
        }
    }

    // Single shared catalog fetch for KPIs, filtering, pagination, sort and
    // random pick. Rejects on failure (never caches partial pages) so the view
    // can show its Retry state instead of silently wrong data.
    function requestSnapshot() {
        resetStaleSnapshot();
        if (catalogSnapshotLoaded) return Promise.resolve(catalogSnapshot);
        if (snapshotPromise) return snapshotPromise;
        const startVersion = getCatalogVersion();
        snapshotPromise = fetchAllProblems()
            .then((all) => {
                snapshotPromise = null;
                if (!routeActive()) return all;
                if (getCatalogVersion() !== startVersion) {
                    catalogSnapshotLoaded = false;
                    snapshotVersion = -1;
                    renderRecommendations();
                    return requestSnapshot();
                }
                for (const item of all) {
                    const override = bookmarkOverrides.get(String(item.problemId));
                    if (override !== undefined) item.bookmarked = override;
                }
                catalogSnapshot = all;
                catalogSnapshotLoaded = true;
                snapshotVersion = startVersion;
                syncTrackCounts(all);
                syncArenaMeta(all);
                renderTopTags(all);
                if (routeActive()) renderRecommendations();
                if (lastData) {
                    const scope = filterSnapshotItems(all);
                    renderKpis(scope, scope.length, { complete: true });
                    renderDifficultyProgress(scope);
                }
                return all;
            })
            .catch((error) => {
                snapshotPromise = null;
                throw error;
            });
        return snapshotPromise;
    }

    function ensureSnapshot() {
        requestSnapshot().catch(() => {
            // Non-blocking warm-up for the KPI strip; load() owns the error UI.
        });
    }

    async function load({ push = false } = {}) {
        if (!routeActive()) return;
        // Keep the ?track/?q/?mode/... param names identical (e2e depends on ?page/?q).
        for (const [key, value] of Object.entries({
            track: activeTrack,
            q: q.value,
            mode: mode.value,
            difficulty: selectedDifficulty,
            progress: progress.value,
            runtime: runtimeFilter.value,
            tag: tag.value,
            saved: savedOnly ? '1' : '',
        })) {
            value ? query.set(key, value) : query.delete(key);
        }
        syncQuickDiffPills();
        // R5: user-initiated filter changes push a history entry; the initial load
        // only replaces. popstate re-renders via the phase-02 router.
        writeCatalogUrl(push);
        lastData = null;
        ensureSnapshot();

        const requestId = ++requestSeq;
        results.setAttribute('aria-busy', 'true');
        results.replaceChildren(skeleton('table'));
        try {
            renderActiveFilters();
            const qText = (q.value || '').trim();
            // One shared snapshot serves every filter/search/sort/pagination path
            // (including runtime + multi-field search that the server cannot do).
            const allItems = await requestSnapshot();
            if (requestId !== requestSeq || !routeActive()) return;
            const filtered = sortItems(
                filterCatalogItems(allItems, {
                    track: activeTrack,
                    mode: mode.value,
                    difficulty: selectedDifficulty,
                    progress: progress.value,
                    runtime: runtimeFilter.value,
                    tag: tag.value,
                }).filter((p) => (!savedOnly || p.bookmarked) && matchesQuery(p, qText)),
            );
            renderTopTags(allItems);
            const rawPage = query.get('page');
            const curPage = Math.max(1, Number(rawPage) || 1);
            const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
            const safePage = Math.min(curPage, totalPages);
            if (rawPage !== null && rawPage !== String(safePage)) {
                query.set('page', String(safePage));
                writeCatalogUrl(false);
            }
            const data = {
                items: filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
                total: filtered.length,
                page: safePage,
                pageSize: PAGE_SIZE,
            };
            if (requestId !== requestSeq || !routeActive()) return; // stale response
            results.removeAttribute('aria-busy');
            lastData = data;
            const completeScope = true;
            const scopedItems = filterSnapshotItems(catalogSnapshot);
            const scopedTotal = scopedItems.length;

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
                            role: 'img',
                            'aria-label': t(
                                `${Math.max(0, Math.min(3, Number(p.bestStars) || 0))}/3 sao đạt được`,
                                `${Math.max(0, Math.min(3, Number(p.bestStars) || 0))}/3 stars earned`,
                            ),
                            title: t('Số sao đạt được', 'Earned stars'),
                            text: starGlyphs(p.bestStars || 0),
                        }),
                    );
                    if (p.world) {
                        subBadges.push(
                            el('span', {
                                class: 'cn-tag',
                                text: worldLabel(p.world),
                                title: p.world,
                                'data-world': p.world,
                            }),
                        );
                    }
                }
                if (p.mode === 'design_pattern' && p.patternFamily) {
                    subBadges.push(el('span', { class: 'cn-tag accent', text: gameTopicLabel(p.patternFamily, getLocale()) }));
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
                            updateCatalogItem(p.problemId, { bookmarked: prev });
                            if (routeActive()) renderRecommendations();
                            bookmarkBusy = false;
                            return;
                        }
                        const confirmed = typeof d?.bookmarked === 'boolean' ? d.bookmarked : next;
                        p.bookmarked = confirmed;
                        setSnapshotBookmark(p.problemId, confirmed);
                        updateCatalogItem(p.problemId, { bookmarked: confirmed });
                        renderRecommendations();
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
                        updateCatalogItem(p.problemId, { bookmarked: prev });
                        renderRecommendations();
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
                const rowPillar = problemTrack(p.mode);
                const hasSubMeta = subBadges.length > 0 || (Array.isArray(p.tags) && p.tags.length > 0);
                return el('tr', { 'data-problem-id': String(p.problemId), 'data-mode': p.mode, 'data-pillar': rowPillar }, [
                    el('td', {}, [
                        el('span', {
                            class: `cn-progress-glyph is-${progKey}`,
                            role: 'img',
                            'aria-label': t(meta.vi, meta.en),
                            text: meta.glyph,
                        }),
                    ]),
                    el('td', {}, [
                        el('div', { class: 'cn-title-stack' }, [
                            el('div', { class: 'cn-title-row' }, [
                                el(
                                    'a',
                                    {
                                        class: 'cn-problem-title',
                                        href: `${base}/problems/${p.problemId}`,
                                        onpointerenter: () => prefetchProblem(p.problemId),
                                        onfocus: () => prefetchProblem(p.problemId),
                                    },
                                    [
                                        el('span', { class: 'cn-problem-num', text: `${p.problemId}. ` }),
                                        el('span', { class: 'cn-problem-name', text: displayProblemTitle(p.title) }),
                                    ],
                                ),
                                mobileBookmarkBtn,
                            ]),
                            hasSubMeta
                                ? el('div', { class: 'cn-title-sub' }, [...subBadges, rowTags])
                                : null,
                        ]),
                    ]),
                    el('td', {}, [difficulty(p.difficulty)]),
                    el('td', { class: 'cn-desktop-only' }, [
                        el('span', { class: 'cn-mode-cell', 'data-pillar': rowPillar }, [
                            el('span', { class: 'cn-pillar-dot', 'aria-hidden': 'true' }),
                            el('span', { text: MODE_LABELS[p.mode] || p.mode }),
                        ]),
                    ]),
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
            if (requestId !== requestSeq || !routeActive()) return; // superseded by a newer load
            results.removeAttribute('aria-busy');
            results.replaceChildren(
                empty(t('Không tải được danh sách', 'Could not load problems'), errorMessage(e)),
                el('p', {}, [
                    button(t('Thử lại', 'Retry'), () => {
                        load();
                    }),
                ]),
            );
        }
    }

    await load();

    const onSearchSlash = (event) => {
        if (event.defaultPrevented || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
        if (anyModalOpen() || isEditableTarget(event.target)) return;
        event.preventDefault();
        q.focus();
        q.select();
    };
    document.addEventListener('keydown', onSearchSlash);

    // L1 dispose contract: the in-place router calls this before swapping views.
    return {
        dispose() {
            requestSeq++; // invalidate any in-flight load
            clearTimeout(searchTimer);
            document.removeEventListener('keydown', onSearchSlash);
            trackWidget?.dispose();
            studyPlansWidget?.dispose();
            quickWidget?.dispose();
            sidebarWidget?.dispose();
            trackWidget = null;
            studyPlansWidget = null;
            quickWidget = null;
            sidebarWidget = null;
        },
    };
}
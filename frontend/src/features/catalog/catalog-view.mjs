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
} from '../../core/dom.mjs';
import { t, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n.mjs';
import { api, base, clientState } from '../../core/api.mjs';

export async function renderCatalogView(main) {
    document.querySelector('[data-nav=practice]')?.setAttribute('aria-current', 'page');
    const query = new URLSearchParams(location.search);
    let activeTrack = query.get('track') || (query.get('mode') ? problemTrack(query.get('mode')) : '');
    if (!TRACKS.some((tr) => tr.id === activeTrack)) activeTrack = '';

    const q = el('input', {
        class: 'cn-input cn-search',
        placeholder: t('Tìm tên bài…', 'Search problem titles…'),
        value: query.get('q') || '',
        'aria-label': t('Tìm bài', 'Search problems'),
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
        'Difficulty',
    );
    const progress = select(
        [
            ['', t('Tiến độ', 'Progress')],
            ['unattempted', t('Chưa làm', 'Not started')],
            ['attempted', t('Đã thử', 'Attempted')],
            ['solved', t('Đã giải', 'Solved')],
        ],
        query.get('progress') || '',
        'Progress',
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
        'aria-label': 'Tag',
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
                    load();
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
                if (mode.value) activeTrack = problemTrack(mode.value);
                syncTabs();
                query.set('page', '1');
                load();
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

    const side = el('aside', { class: 'cn-side' }, [
        el('div', { class: 'cn-side-title', text: t('4 Trụ cột học tập', '4 Learning Pillars') }),
        el('a', { href: base, text: t('Tất cả bài tập (67)', 'All problems (67)') }),
        el('a', { href: `${base}?track=algorithm`, text: t('Thuật toán (20)', 'Algorithms (20)') }),
        el('a', { href: `${base}?mode=sql_query`, text: 'SQL Lab (20)' }),
        el('a', { href: `${base}?mode=system_design`, text: 'System Design (12)' }),
        el('a', { href: `${base}?mode=design_pattern`, text: 'Design Patterns (15)' }),
        el('div', {
            class: 'cn-side-title',
            style: 'margin-top:16px',
            text: t('Không gian của bạn', 'Your workspace'),
        }),
        el('a', { href: `${base}/history`, text: t('Lịch sử của tôi', 'My submissions') }),
    ]);
    if (clientState.session?.permissions?.author) {
        side.append(
            el('a', { href: `${base}/author`, text: t('Biên soạn đề', 'Author problems') }),
        );
    }
    side.append(
        el('p', {
            text: t(
                'Chọn trụ cột phù hợp, rèn tư duy hệ thống và kiểm chứng lời giải.',
                'Pick a pillar, design cleanly, and verify every edge case.',
            ),
        }),
    );

    main.replaceChildren(
        el('section', { class: 'cn-hero' }, [
            el('p', { class: 'cn-eyebrow', text: 'ALGORITHMS · SQL · SYSTEM DESIGN · PATTERNS' }),
            el('h1', {
                text: t('Mỗi bài toán, một bước tiến.', 'Make progress, one problem at a time.'),
            }),
            el('p', {
                class: 'cn-lead',
                text: t(
                    'Đấu trường 4 trụ cột: Thuật toán, SQL Lab, System Design Crash Lab và Design Pattern Studio trong một không gian thống nhất.',
                    '4-Pillar Engineering Arena: Algorithms, SQL Lab, System Design Crash Lab, and Design Pattern Studio in one unified workspace.',
                ),
            }),
        ]),
        el('div', { class: 'cn-catalog' }, [side, content]),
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

    async function load() {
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
        history.replaceState(null, '', `${base}?${query}`);
        results.replaceChildren(empty(t('Đang tải…', 'Loading…'), ''));
        try {
            const apiParams = new URLSearchParams();
            for (const key of ['q', 'mode', 'difficulty', 'progress', 'tag', 'page']) {
                if (query.get(key)) apiParams.set(key, query.get(key));
            }
            if (activeTrack === 'sql' && !apiParams.get('mode')) apiParams.set('mode', 'sql_query');
            if (activeTrack === 'system_design' && !apiParams.get('mode')) apiParams.set('mode', 'system_design');
            if (activeTrack === 'design_pattern' && !apiParams.get('mode')) apiParams.set('mode', 'design_pattern');

            const needsClientFilter =
                (activeTrack === 'algorithm' && !mode.value) || Boolean(runtimeFilter.value);
            let data;
            if (!needsClientFilter) {
                data = await api(`/problems?${apiParams}`);
            } else {
                const baseParams = new URLSearchParams(apiParams);
                baseParams.set('page', '1');
                const first = await api(`/problems?${baseParams}`);
                const allItems = [...(first.items || [])];
                const totalPages = Math.min(
                    10,
                    Math.ceil((first.total || allItems.length) / (first.pageSize || 20)),
                );
                if (totalPages > 1) {
                    const rest = await Promise.all(
                        Array.from({ length: totalPages - 1 }, (_, i) => {
                            const p = new URLSearchParams(baseParams);
                            p.set('page', String(i + 2));
                            return api(`/problems?${p}`);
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
                    q: q.value,
                    tag: tag.value,
                });
                const curPage = Math.max(1, Number(query.get('page')) || 1);
                const pageSize = 20;
                data = {
                    items: filtered.slice((curPage - 1) * pageSize, curPage * pageSize),
                    total: filtered.length,
                    page: curPage,
                    pageSize,
                };
            }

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
                return el('tr', { 'data-problem-id': String(p.problemId), 'data-mode': p.mode }, [
                    el('td', {
                        text: p.progress === 'solved' ? '✓' : p.progress === 'attempted' ? '◔' : '—',
                        'aria-label': p.progress,
                    }),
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
            const pages = Math.max(1, Math.ceil(data.total / (data.pageSize || 20)));
            const prev = button('←', () => {
                query.set('page', String(page - 1));
                load();
            });
            prev.disabled = page <= 1;
            const next = button('→', () => {
                query.set('page', String(page + 1));
                load();
            });
            next.disabled = page >= pages;
            results.replaceChildren(
                showTable(
                    ['', t('Bài tập', 'Problem'), t('Độ khó', 'Difficulty'), t('Dạng', 'Mode'), ''],
                    rows,
                    [3],
                ),
                el('div', { class: 'cn-pagination' }, [
                    el('span', {
                        text: t(
                            `${data.total} bài · Trang ${page}/${pages}`,
                            `${data.total} problems · Page ${page}/${pages}`,
                        ),
                    }),
                    el('div', { class: 'cn-pagination-controls' }, [prev, next]),
                ]),
            );
        } catch (e) {
            results.replaceChildren(
                empty(t('Không tải được danh sách', 'Could not load problems'), errorMessage(e)),
            );
        }
    }

    await load();
}

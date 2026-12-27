import { el, empty, showTable, button, formatDateTime, skeleton } from '../../core/ui/dom.mjs';

import { t, getLocale, errorMessage } from '../../core/i18n/i18n.mjs';

import { api, base, clientState } from '../../core/http/api.mjs';
import { renderProfileStrip } from '../../components/profile-strip.mjs';
import { mountAntdWidget } from '../../components/antd-bridge.mjs';

export async function renderLeaderboardView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    // S2-style guard: last-issued load wins; dispose() aborts in-flight work.
    let requestSeq = 0;
    let activeController = null;
    let disposed = false;
    let stripHandle = null;
    let podiumHandle = null;
    const live = () => !disposed && routeActive();

    const section = el('section', { class: 'cn-leaderboard-section' }, [
        el('div', { class: 'cn-page-head' }, [
            el('h1', { text: t('Bảng xếp hạng luyện tập', 'Practice leaderboard') }),
            el('p', {
                class: 'cn-page-sub',
                text: t(
                    'Xếp hạng theo số bài AC, tỉ lệ chấp nhận và hoạt động gần nhất trên toàn hệ thống.',
                    'Ranked by accepted problems, AC rate, and latest verified activity.',
                ),
            }),
        ]),
    ]);
    const stripHost = el('div', { class: 'cn-profile-strip-host' });
    const content = el('div');
    section.append(stripHost, content);
    main.replaceChildren(section);

    // Phase 08 (idea 11): engagement strip (streaks/XP/badges) derived from
    // existing /submissions + /leaderboard data. Self-hides when signed out and
    // is torn down with the view.
    stripHandle = renderProfileStrip(stripHost, { signal: ctx?.signal });

    async function load() {
        if (!live()) return;
        const requestId = ++requestSeq;
        activeController?.abort();
        const controller = new AbortController();
        activeController = controller;

        content.setAttribute('aria-busy', 'true');
        content.replaceChildren(skeleton('table'));
        try {
            const data = await api('/leaderboard', undefined, { signal: controller.signal });
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            content.removeAttribute('aria-busy');
            renderData(data);
        } catch (e) {
            if (requestId !== requestSeq || controller.signal.aborted || !live()) return;
            content.removeAttribute('aria-busy');
            content.replaceChildren(
                empty(t('Không tải được bảng xếp hạng', 'Could not load the leaderboard'), errorMessage(e)),
                el('p', {}, [button(t('Thử lại', 'Retry'), () => load())]),
            );
        }
    }

    function renderData(data) {
        if (!data.items?.length) {
            content.replaceChildren(
                empty(
                    t('Chưa có dữ liệu xếp hạng', 'No ranking data yet'),
                    t('Hãy nộp một lời giải AC cho bài public để xuất hiện tại đây.', 'Submit an accepted solution to a public problem to appear here.'),
                    el('a', {
                        class: 'cn-button primary',
                        href: base,
                        text: t('Luyện tập ngay', 'Start practicing'),
                    }),
                ),
            );
            return;
        }
        const myUid = Number(clientState.session?.user?.id);
        const items = data.items || [];
        const displayName = (row) => row.displayName || `User #${row.uid}`;
        const acceptanceRate = (row) => Math.max(0, Math.min(100, Number(row.acceptanceRate) || 0));
        const solverTier = (solved) => {
            const count = Number(solved) || 0;
            if (count >= 40) return { key: 'gm', label: 'Grandmaster' };
            if (count >= 25) return { key: 'master', label: 'Master' };
            if (count >= 12) return { key: 'spec', label: 'Specialist' };
            if (count >= 5) return { key: 'pupil', label: 'Pupil' };
            return { key: 'newbie', label: 'Newbie' };
        };

        let searchQuery = '';
        let quickFilter = 'all'; // 'all' | 'top10' | 'ac80'

        const topThree = items.slice(0, 3);
        const podiumHost = el('div', { class: 'cn-leader-podium-host' });
        podiumHandle?.dispose();
        podiumHandle = mountAntdWidget(podiumHost, 'LeaderboardPodiumWidget', {
            locale: getLocale(),
            entries: topThree.map((row) => ({
                uid: Number(row.uid),
                rank: Number(row.rank),
                displayName: displayName(row),
                initial: displayName(row).trim().slice(0, 1).toUpperCase(),
                solved: Number(row.solved) || 0,
                acceptanceRate: acceptanceRate(row),
                meta: t(
                    `${row.solved} bài · ${acceptanceRate(row)}% AC`,
                    `${row.solved} solved · ${acceptanceRate(row)}% AC`,
                ),
                isMe: Number(row.uid) === myUid,
            })),
        });

        const tableHost = el('div');
        const countLabel = el('span', { class: 'cn-leader-count' });
        const searchInput = el('input', {
            type: 'search',
            class: 'cn-input cn-leader-search',
            placeholder: t('Tìm theo tên người dùng...', 'Search by handle...'),
            'aria-label': t('Tìm theo tên người dùng', 'Search by handle'),
        });
        const filterBtns = [
            { key: 'all', label: t('Tất cả', 'All') },
            { key: 'top10', label: 'Top 10' },
            { key: 'ac80', label: 'AC ≥ 80%' },
        ].map(({ key, label }) => {
            const b = el('button', {
                type: 'button',
                class: `cn-leader-filter-btn${quickFilter === key ? ' is-active' : ''}`,
                text: label,
                'aria-pressed': String(quickFilter === key),
                onclick: () => {
                    quickFilter = key;
                    for (const entry of filterBtns) {
                        const active = entry.key === quickFilter;
                        entry.el.classList.toggle('is-active', active);
                        entry.el.setAttribute('aria-pressed', String(active));
                    }
                    renderTable();
                },
            });
            return { key, el: b };
        });

        const toolbar = el('div', { class: 'cn-leader-toolbar' }, [
            el('div', { class: 'cn-leader-filter-group', role: 'group', 'aria-label': t('Lọc bảng xếp hạng', 'Filter leaderboard') }, filterBtns.map((f) => f.el)),
            el('div', { class: 'cn-leader-search-wrap' }, [searchInput, countLabel]),
        ]);

        const renderTable = () => {
            const q = searchQuery.trim().toLowerCase();
            const filtered = items.filter((row) => {
                if (quickFilter === 'top10' && Number(row.rank) > 10) return false;
                if (quickFilter === 'ac80' && acceptanceRate(row) < 80) return false;
                if (q && !displayName(row).toLowerCase().includes(q)) return false;
                return true;
            });
            countLabel.textContent = t(
                `Hiển thị ${filtered.length}/${items.length}`,
                `Showing ${filtered.length}/${items.length}`,
            );
            if (!filtered.length) {
                tableHost.replaceChildren(
                    empty(
                        t('Không tìm thấy thí sinh phù hợp', 'No matching contestants'),
                        t('Thử đổi từ khóa hoặc xóa bộ lọc nhanh.', 'Try a different handle or clear the quick filter.'),
                        button(t('Xóa bộ lọc', 'Clear filters'), () => {
                            searchQuery = '';
                            searchInput.value = '';
                            quickFilter = 'all';
                            for (const entry of filterBtns) {
                                const active = entry.key === 'all';
                                entry.el.classList.toggle('is-active', active);
                                entry.el.setAttribute('aria-pressed', String(active));
                            }
                            renderTable();
                        }, true),
                    ),
                );
                return;
            }
            const rows = filtered.map((row) => {
                const isMe = Number(row.uid) === myUid;
                const rate = acceptanceRate(row);
                const tier = solverTier(row.solved);
                return el('tr', {
                    class: `${row.rank <= 3 ? 'is-top ' : ''}${isMe ? 'is-me ' : ''}`.trim() || undefined,
                }, [
                    el('td', {}, [
                        el('span', {
                            class: `cn-rank-badge${row.rank <= 3 ? ' is-top' : ''}`,
                            text: String(row.rank),
                            'aria-label': t(`Hạng ${row.rank}`, `Rank ${row.rank}`),
                        }),
                    ]),
                    el('td', {}, [
                        el('div', { class: 'cn-leader-user' }, [
                            el('span', {
                                class: 'cn-avatar',
                                text: displayName(row).trim().slice(0, 1).toUpperCase(),
                                'aria-hidden': 'true',
                            }),
                            el('span', {
                                class: `cn-tier-dot tier-${tier.key}`,
                                title: tier.label,
                                'aria-hidden': 'true',
                            }),
                            el('span', { class: `cn-leader-handle tier-${tier.key}`, text: displayName(row) }),
                            isMe ? el('span', { class: 'cn-you-badge', text: t('Bạn', 'You') }) : null,
                        ]),
                    ]),
                    el('td', {}, [el('strong', { class: 'cn-leader-solved', text: String(row.solved) })]),
                    el('td', { text: String(row.submissions) }),
                    el('td', {}, [
                        el('div', { class: 'cn-ac-cell' }, [
                            el('span', { text: `${rate}%` }),
                            el('progress', {
                                class: 'cn-ac-progress',
                                max: 100,
                                value: rate,
                                'aria-label': t(`Tỉ lệ AC ${rate}%`, `AC rate ${rate}%`),
                            }),
                        ]),
                    ]),
                    el('td', { text: formatDateTime(row.lastActivityAt) }),
                ]);
            });
            tableHost.replaceChildren(
                showTable(
                    [
                        '#',
                        t('Thí sinh', 'Contestant'),
                        t('Bài AC', 'Solved'),
                        t('Submit', 'Submissions'),
                        t('Tỉ lệ AC', 'AC rate'),
                        t('Hoạt động gần nhất', 'Last activity'),
                    ],
                    rows,
                ),
            );
        };

        searchInput.addEventListener('input', () => {
            searchQuery = searchInput.value;
            renderTable();
        });

        const total = Number(data.total) || 0;
        const shownNote = total > items.length
            ? el('p', {
                class: 'cn-result-meta',
                text: t(
                    `Top ${items.length} / ${total} thí sinh.`,
                    `Top ${items.length} of ${total} contestants.`,
                ),
            })
            : null;

        renderTable();
        content.replaceChildren(
            podiumHost,
            toolbar,
            tableHost,
            ...[shownNote].filter(Boolean),
            el('p', {
                class: 'cn-result-meta',
                text: t(
                    `Bảng xếp hạng được tính lại từ ${data.projection?.authoritativeRecords ?? 0} bài nộp công khai đã hoàn tất.`,
                    `Recomputed from ${data.projection?.authoritativeRecords ?? 0} finished public submissions.`,
                ),
            }),
        );
    }

    await load();

    // L1 dispose contract: the in-place router calls this before swapping views.
    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            requestSeq++; // invalidate any in-flight load
            activeController?.abort();
            stripHandle?.dispose();
            stripHandle = null;
            podiumHandle?.dispose();
            podiumHandle = null;
        },
    };
}
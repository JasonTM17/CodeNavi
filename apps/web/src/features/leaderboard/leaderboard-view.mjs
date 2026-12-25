import { el, empty, showTable, button, formatDateTime, skeleton } from '../../core/dom.mjs';

import { t, errorMessage } from '../../core/i18n.mjs';

import { api, clientState } from '../../core/api.mjs';
import { renderProfileStrip } from '../../components/profile-strip.mjs';

export async function renderLeaderboardView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    // S2-style guard: last-issued load wins; dispose() aborts in-flight work.
    let requestSeq = 0;
    let activeController = null;
    let disposed = false;
    let stripHandle = null;
    const live = () => !disposed && routeActive();

    const section = el('section', { class: 'cn-leaderboard-section' }, [
        el('h1', { text: t('Bảng xếp hạng luyện tập', 'Practice leaderboard') }),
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
                ),
            );
            return;
        }
        const myUid = Number(clientState.session?.user?.id);
        const items = data.items || [];
        const displayName = (row) => row.displayName || `User #${row.uid}`;
        const topThree = items.slice(0, 3);
        const podium = el(
            'ol',
            { class: 'cn-leader-podium', 'aria-label': t('Ba thí sinh dẫn đầu', 'Top three contestants') },
            topThree.map((row, index) =>
                el('li', {
                    class: `cn-podium-card is-rank-${index + 1}${Number(row.uid) === myUid ? ' is-me' : ''}`,
                }, [
                    el('span', { class: 'cn-podium-rank', text: `#${row.rank}` }),
                    el('span', {
                        class: 'cn-avatar',
                        text: displayName(row).trim().slice(0, 1).toUpperCase(),
                        'aria-hidden': 'true',
                    }),
                    el('strong', { class: 'cn-podium-name', text: displayName(row) }),
                    el('span', {
                        class: 'cn-podium-meta',
                        text: t(
                            `${row.solved} bài · ${row.acceptanceRate}% AC`,
                            `${row.solved} solved · ${row.acceptanceRate}% AC`,
                        ),
                    }),
                ]),
            ),
        );
        const rows = items.map((row) => {
            const isMe = Number(row.uid) === myUid;
            const rate = Math.max(0, Math.min(100, Number(row.acceptanceRate) || 0));
            return el('tr', {
                class: `${row.rank <= 3 ? 'is-top ' : ''}${isMe ? 'is-me' : ''}`.trim() || undefined,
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
                        el('span', { text: displayName(row) }),
                        isMe ? el('span', { class: 'cn-you-badge', text: t('Bạn', 'You') }) : null,
                    ]),
                ]),
                el('td', {}, [el('strong', { class: 'cn-leader-solved', text: String(row.solved) })]),
                el('td', { text: String(row.submissions) }),
                el('td', {}, [
                    el('div', { class: 'cn-ac-cell' }, [
                        el('span', { text: `${row.acceptanceRate}%` }),
                        el('progress', {
                            class: 'cn-ac-progress',
                            max: 100,
                            value: rate,
                            'aria-label': t(`Tỉ lệ AC ${row.acceptanceRate}%`, `AC rate ${row.acceptanceRate}%`),
                        }),
                    ]),
                ]),
                // D1: shared locale-aware formatter instead of a local Intl copy.
                el('td', { text: formatDateTime(row.lastActivityAt) }),
            ]);
        });
        content.replaceChildren(
            podium,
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
            el('p', {
                class: 'cn-result-meta',
                text: t(
                    `Projection replay-safe từ ${data.projection?.authoritativeRecords ?? 0} submit public đã hoàn tất.`,
                    `Replay-safe projection from ${data.projection?.authoritativeRecords ?? 0} finished public submissions.`,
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
        },
    };
}

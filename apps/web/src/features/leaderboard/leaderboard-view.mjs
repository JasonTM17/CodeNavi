import { el, empty, showTable, button, formatDateTime, skeleton } from '../../core/dom.mjs';

import { t, errorMessage } from '../../core/i18n.mjs';

import { api } from '../../core/api.mjs';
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
        content.replaceChildren(
            showTable(
                [
                    '#',
                    t('Thí sinh', 'Contestant'),
                    t('Bài AC', 'Solved'),
                    t('Submit', 'Submissions'),
                    t('Tỉ lệ AC', 'AC rate'),
                    t('Hoạt động gần nhất', 'Last activity'),
                ],
                data.items.map((row) => el('tr', {}, [
                    el('td', {}, [el('strong', { text: String(row.rank) })]),
                    el('td', {}, [
                        el('div', { class: 'cn-leader-user' }, [
                            el('span', { class: 'cn-avatar', text: (row.displayName || `U${row.uid}`).trim().slice(0, 1).toUpperCase() }),
                            el('span', { text: row.displayName || `User #${row.uid}` }),
                        ]),
                    ]),
                    el('td', {}, [el('strong', { class: 'cn-leader-solved', text: String(row.solved) })]),
                    el('td', { text: String(row.submissions) }),
                    el('td', { text: `${row.acceptanceRate}%` }),
                    // D1: shared locale-aware formatter instead of a local Intl copy.
                    el('td', { text: formatDateTime(row.lastActivityAt) }),
                ])),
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

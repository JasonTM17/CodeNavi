import { el, empty, showTable } from '../../core/dom.mjs';
import { t, getLocale } from '../../core/i18n.mjs';
import { api } from '../../core/api.mjs';

function formatDate(value) {
    if (!value) return '—';
    return new Intl.DateTimeFormat(getLocale() === 'vi' ? 'vi-VN' : 'en-US', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date(value));
}

export async function renderLeaderboardView(main) {
    document.querySelector('[data-nav=leaderboard]')?.setAttribute('aria-current', 'page');
    const data = await api('/leaderboard');
    const section = el('section', { class: 'cn-leaderboard-section' }, [
        el('p', { class: 'cn-eyebrow', text: 'RANKING' }),
        el('h1', { text: t('Bảng xếp hạng luyện tập', 'Practice leaderboard') }),
        el('p', {
            class: 'cn-lead',
            text: t(
                'Xếp hạng theo số bài public đã AC, tính lại từ các submit đã hoàn tất; Run và validation không được tính.',
                'Ranked by distinct accepted public problems, recomputed from finished submissions; runs and validation jobs are excluded.',
            ),
        }),
    ]);
    if (!data.items?.length) {
        section.append(empty(
            t('Chưa có dữ liệu xếp hạng', 'No ranking data yet'),
            t('Hãy nộp một lời giải AC cho bài public để xuất hiện tại đây.', 'Submit an accepted solution to a public problem to appear here.'),
        ));
    } else {
        section.append(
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
                    el('td', { text: formatDate(row.lastActivityAt) }),
                ])),
            ),
            el('p', {
                class: 'cn-result-meta',
                text: t(
                    `Projection replay-safe từ ${data.projection.authoritativeRecords} submit public đã hoàn tất.`,
                    `Replay-safe projection from ${data.projection.authoritativeRecords} finished public submissions.`,
                ),
            }),
        );
    }
    main.replaceChildren(section);
}

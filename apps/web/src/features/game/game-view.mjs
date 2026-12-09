import { el } from '../../core/dom.mjs';
import { api } from '../../core/api.mjs';
import { t } from '../../core/i18n.mjs';
import { starGlyphs } from '../../core/state.mjs';

/**
 * Campaign map: every world, every level, the stars earned and where the player currently is.
 * Data comes from GET /game/map and GET /game/profile, both pure replays - the browser never
 * computes a star itself.
 */

const RANK_LABELS = {
    bronze: ['Đồng', 'Bronze'],
    silver: ['Bạc', 'Silver'],
    gold: ['Vàng', 'Gold'],
    platinum: ['Bạch kim', 'Platinum'],
    diamond: ['Kim cương', 'Diamond'],
    master: ['Cao thủ', 'Master'],
    grandmaster: ['Đại kiện tướng', 'Grandmaster'],
};

function levelCell(level, position) {
    return el('a', {
        class: `cn-game-level${level.isBoss ? ' is-boss' : ''}${position?.levelId === level.levelId ? ' is-here' : ''}`,
        href: `/codenavi/game/level/${level.levelId}`,
        title: `${level.levelId}`,
        'aria-label': t(
            `Level ${level.levelId}: ${starGlyphs(level.stars)}`,
            `Level ${level.levelId}: ${starGlyphs(level.stars)}`,
        ),
    }, [
        el('span', { class: 'cn-game-level-no', text: String(level.levelId) }),
        el('span', { class: 'cn-game-level-stars', text: starGlyphs(level.stars) }),
        level.isBoss ? el('span', { class: 'cn-game-level-boss', text: '♛', 'aria-hidden': 'true' }) : null,
    ].filter(Boolean));
}

export async function renderGameMapView(main) {
    const [map, profile] = await Promise.all([api('/game/map'), api('/game/profile')]);
    const byWorld = new Map();
    for (const level of map.levels) {
        if (!byWorld.has(level.worldId)) byWorld.set(level.worldId, []);
        byWorld.get(level.worldId).push(level);
    }
    const rank = RANK_LABELS[profile.rank] || [profile.rank, profile.rank];
    const node = el('section', { class: 'cn-game cn-game-map', 'aria-label': t('Bản đồ chiến dịch', 'Campaign map') }, [
        el('header', { class: 'cn-game-head' }, [
            el('h1', { class: 'cn-game-title', text: t('Giữ hệ thống không sập', 'Keep it standing') }),
            el('p', {
                class: 'cn-game-sub',
                text: t(
                    `Danh hiệu ${t(rank[0], rank[1])} · ${profile.totalStars} sao`,
                    `${t(rank[0], rank[1])} · ${profile.totalStars} stars`,
                ),
            }),
            profile.signedIn
                ? el('p', {
                    class: 'cn-game-quota',
                    text: t(
                        `Lượt hôm nay: ${profile.runsUsed}/${profile.runLimit}`,
                        `Runs today: ${profile.runsUsed}/${profile.runLimit}`,
                    ),
                })
                : el('p', {
                    class: 'cn-game-quota',
                    text: t('Đăng nhập để lưu tiến trình.', 'Sign in to save progress.'),
                }),
        ]),
        el(
            'div',
            { class: 'cn-game-worlds' },
            [...byWorld.entries()].map(([worldId, levels]) => {
                const meta = (profile.worlds || []).find((world) => world.id === worldId);
                const earned = levels.reduce((sum, level) => sum + level.stars, 0);
                return el('article', { class: 'cn-game-world' }, [
                    el('h2', { class: 'cn-game-world-title', text: meta?.title || worldId }),
                    el('p', {
                        class: 'cn-game-world-meta',
                        text: t(`${earned}/${meta?.maxStars || levels.length * 3} sao`, `${earned}/${meta?.maxStars || levels.length * 3} stars`),
                    }),
                    el('div', { class: 'cn-game-levels' }, levels.map((level) => levelCell(level, map.position))),
                ]);
            }),
        ),
    ]);
    main.replaceChildren(node);
    return { dispose: () => {} };
}

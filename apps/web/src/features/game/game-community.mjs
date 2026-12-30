/**
 * Game community panel: rank progress, badges, and weekly leaderboard
 * (split from ./game-view.mjs).
 */
import { el, showTable } from '../../core/ui/dom.mjs';
import { tg, gameRankLabel, gameTopicLabel, GAME_STRINGS } from '../../core/i18n/strings/game.mjs';
import { gameGlyphSvg } from './world-diagrams.mjs';
import { worldDisplayTitle } from './game-map-cards.mjs';

function badgeTierLabel(tier) {
    const key = `game.badgeTier.${String(tier || '')}`;
    return Object.hasOwn(GAME_STRINGS, key) ? tg(key) : String(tier || '');
}

function badgeLabel(badge, worldMeta) {
    if (badge?.kind === 'boss') {
        return tg('game.badgeKind.boss', { world: worldDisplayTitle(badge.worldId, worldMeta.get(badge.worldId)) });
    }
    if (badge?.kind === 'topic') {
        return tg('game.badgeKind.topic', { topic: gameTopicLabel(badge.topic), tier: badgeTierLabel(badge.tier) });
    }
    return tg('game.badgeKind.world', {
        world: worldDisplayTitle(badge?.worldId, worldMeta.get(badge?.worldId)),
        tier: badgeTierLabel(badge?.tier),
    });
}

export function buildCommunitySection(profile, weekly, worldMeta, totalStars) {
    const badges = profile?.signedIn && Array.isArray(profile.badges) ? profile.badges : [];
    const rp = profile?.signedIn && profile.rankProgress && typeof profile.rankProgress === 'object'
        ? profile.rankProgress
        : null;
    const nextRankId = rp?.nextRankId ? String(rp.nextRankId) : null;
    const currentMin = Number(rp?.currentMinStars);
    const nextMin = Number(rp?.nextRankMinStars);
    const hasNextStep = Boolean(rp && nextRankId && Number.isFinite(currentMin) && Number.isFinite(nextMin) && nextMin > currentMin);

    const progressChildren = [];
    if (rp) {
        if (hasNextStep) {
            const safeNow = Math.min(nextMin, Math.max(currentMin, Number(totalStars) || 0));
            const percent = Math.min(100, Math.max(0, Math.round(((safeNow - currentMin) / (nextMin - currentMin)) * 100)));
            const fill = el('span', { class: 'cn-game-progress-fill' });
            fill.style.width = `${percent}%`;
            progressChildren.push(
                el('span', { class: 'cn-game-rank-next-label', text: tg('game.rankToNext', { count: rp.starsToNextRank, rank: gameRankLabel(nextRankId) }) }),
                el('div', {
                    class: 'cn-game-progress cn-game-rank-progress',
                    role: 'progressbar',
                    'aria-label': tg('game.rankProgress.aria', { rank: gameRankLabel(nextRankId) }),
                    'aria-valuemin': String(currentMin),
                    'aria-valuemax': String(nextMin),
                    'aria-valuenow': String(safeNow),
                }, [
                    el('span', { class: 'cn-game-progress-track', 'aria-hidden': 'true' }, [fill]),
                ]),
            );
        } else {
            progressChildren.push(el('span', { class: 'cn-game-rank-next-label', text: tg('game.rankMaxed') }));
        }
    }

    const badgesCard = profile?.signedIn
        ? el('section', {
              class: 'cn-game-panel cn-game-badges-card',
              'data-testid': 'game-badges-card',
              'aria-label': tg('game.badgesTitle'),
          }, [
              el('div', { class: 'cn-game-panel-head' }, [
                  el('h2', { class: 'cn-game-panel-title', text: tg('game.badgesTitle') }),
                  el('span', { class: 'cn-game-panel-meta', text: tg('game.badgesCount', { earned: badges.length }) }),
              ]),
              badges.length
                  ? el('ul', { class: 'cn-game-badge-list' }, badges.map((badge) => {
                        const glyph = badge.kind === 'boss' ? 'crown' : badge.kind === 'topic' ? 'target' : 'globe';
                        return el('li', { class: 'cn-game-badge-chip' }, [
                            el('span', { class: 'cn-game-badge-chip-icon' }, [gameGlyphSvg(glyph, 15)]),
                            el('span', { class: 'cn-game-badge-chip-text', text: badgeLabel(badge, worldMeta) }),
                        ]);
                    }))
                  : el('p', { class: 'cn-game-panel-empty', text: tg('game.badgesEmpty') }),
          ])
        : null;

    const progressPanel = rp
        ? el('div', { class: 'cn-game-rank-next', 'data-testid': 'game-rank-progress' }, [
              el('span', { class: 'cn-game-rank-next-rank', text: gameRankLabel(rp.rankId || profile.rank) }),
              ...progressChildren,
          ])
        : null;

    const entries = Array.isArray(weekly?.entries) ? weekly.entries : [];
    const totalPlayers = Number.isSafeInteger(weekly?.totalPlayers) ? weekly.totalPlayers : entries.length;
    const viewer = weekly?.viewer || null;
    const viewerInRows = viewer && entries.some((entry) => Number(entry.uid) === Number(viewer.uid));

    const weeklyRows = entries.map((entry) =>
        el('tr', {
            class: entry.isMe ? 'cn-game-weekly-me' : undefined,
            'data-user-id': String(entry.uid),
            'data-rank': String(entry.rank),
        }, [
            el('td', { class: 'cn-game-weekly-rank', text: String(entry.rank) }),
            el('td', {}, [
                el('div', { class: 'cn-game-weekly-member' }, [
                    el('span', { class: 'cn-game-weekly-name', text: entry.displayName || tg('game.weekly.anonymous') }),
                    entry.isMe ? el('span', { class: 'cn-game-weekly-you', text: tg('game.weekly.you') }) : null,
                ].filter(Boolean)),
            ]),
            el('td', { class: 'cn-game-weekly-num', text: String(entry.clearedLevels) }),
            el('td', { class: 'cn-game-weekly-num' }, [
                el('strong', { class: 'cn-game-weekly-points', text: String(entry.points) }),
            ]),
        ]),
    );

    const weeklyBody = entries.length
        ? [
              showTable(
                  [
                      tg('game.weekly.rank'),
                      tg('game.weekly.member'),
                      tg('game.weekly.cleared'),
                      tg('game.weekly.points'),
                  ],
                  weeklyRows,
              ),
              viewer && !viewerInRows
                  ? el('p', {
                        class: 'cn-game-weekly-viewer',
                        'data-testid': 'weekly-viewer-summary',
                        text: tg('game.weekly.viewer', { rank: viewer.rank, points: viewer.points }),
                    })
                  : null,
          ].filter(Boolean)
        : [el('p', { class: 'cn-game-panel-empty', text: tg('game.weekly.empty') })];

    const weeklyCard = el('section', {
        class: 'cn-game-panel cn-game-weekly-card',
        'data-testid': 'game-weekly-card',
        'aria-label': tg('game.weekly.title'),
    }, [
        el('div', { class: 'cn-game-panel-head' }, [
            el('h2', { class: 'cn-game-panel-title', text: tg('game.weekly.title') }),
            el('span', { class: 'cn-game-panel-meta', text: tg('game.weekly.meta', { count: totalPlayers }) }),
        ]),
        ...weeklyBody,
    ]);

    return el('section', {
        class: 'cn-game-community',
        'data-testid': 'game-community',
    }, [
        el('div', { class: 'cn-game-community-grid' }, [
            profile?.signedIn || progressPanel
                ? el('div', { class: 'cn-game-community-side' }, [progressPanel, badgesCard].filter(Boolean))
                : null,
            weeklyCard,
        ].filter(Boolean)),
    ]);
}

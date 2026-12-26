import { el, button } from '../../core/ui/dom.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { tg, gameRankLabel, gameTopicLabel, GAME_STRINGS } from '../../core/i18n/strings/game.mjs';
import { starGlyphs } from '../../core/state/state.mjs';
import { rankProgressOf, WORLD_UNLOCK_RATIO } from '../../domain/progression.mjs';

/** Return a safe, localized difficulty label without inventing a progression rule. */
function difficultyLabel(value) {
    return ['easy', 'medium', 'hard'].includes(value) ? tg(`game.difficulty.${value}`) : (value || '—');
}

function levelCell(level, position, unlocked = true) {
    const isHere = position?.levelId === level.levelId;
    const title = level.title || tg('game.levelFallback', { id: level.levelId });
    const suffix = `${isHere ? ` · ${tg('game.youAreHere')}` : ''}${unlocked ? '' : ` · ${tg('game.worldLocked')}`}`;
    const classes = [
        'cn-game-level',
        'cn-game-level-card',
        level.isBoss ? 'is-boss' : '',
        isHere ? 'is-here' : '',
        level.stars > 0 ? 'is-cleared' : '',
        unlocked ? '' : 'is-preview',
    ].filter(Boolean).join(' ');
    const topics = Array.isArray(level.topics) ? level.topics.slice(0, 3) : [];
    return el('a', {
        class: classes,
        href: `${base}/game/level/${encodeURIComponent(level.levelId)}`,
        'data-level-id': level.levelId,
        'aria-label': tg('game.levelAria', { id: level.levelId, title, stars: level.stars || 0, suffix }),
        ...(isHere ? { 'aria-current': 'step' } : {}),
        ...(unlocked ? {} : { 'data-preview': 'true' }),
    }, [
        el('span', { class: 'cn-game-level-top' }, [
            el('span', { class: 'cn-game-level-no', text: String(level.levelId) }),
            el('span', { class: 'cn-game-level-stars', text: starGlyphs(level.stars || 0), 'aria-hidden': 'true' }),
            level.isBoss ? el('span', { class: 'cn-game-level-boss', text: '♛', 'aria-hidden': 'true' }) : null,
        ].filter(Boolean)),
        el('span', { class: 'cn-game-level-title', text: title }),
        topics.length ? el('span', { class: 'cn-game-level-topics' }, topics.map((topic) =>
            el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic) }),
        )) : null,
        el('span', { class: 'cn-game-level-footer' }, [
            el('span', {
                class: isHere ? 'cn-game-you-are-here' : '',
                text: isHere
                    ? tg('game.youAreHere')
                    : level.isBoss
                      ? tg('game.boss')
                      : level.stars > 0
                        ? tg('game.cleared')
                        : difficultyLabel(level.difficulty),
            }),
            el('span', {
                class: 'cn-game-level-cta',
                text: unlocked ? tg('game.openLevel') : tg('game.worldLocked'),
                'aria-hidden': 'true',
            }),
        ]),
    ].filter(Boolean));
}

function worldDisplayTitle(worldId, meta) {
    const key = `world.${worldId}`;
    return Object.hasOwn(GAME_STRINGS, key)
        ? tg(key)
        : (meta?.title && meta.title !== worldId ? meta.title : tg('game.worldFallback', { id: worldId }));
}

function levelStars(level) {
    return Number(level?.stars) || 0;
}

/**
 * Deterministic next-level recommendation derived only from the public map
 * projection and profile progress. Returns null when nothing qualifies.
 */
function deriveNextRecommendation({ worldIds, byWorld, worldMeta, map }) {
    const unlockedWorldIds = worldIds.filter((worldId) => (worldMeta.get(worldId) || {}).unlocked !== false);
    if (!unlockedWorldIds.length) return null;

    const positionLevelId = map?.position?.levelId;
    let currentWorldId = null;
    let currentIndex = -1;
    if (positionLevelId !== undefined && positionLevelId !== null) {
        for (const worldId of worldIds) {
            const list = byWorld.get(worldId) || [];
            const index = list.findIndex((level) => String(level.levelId) === String(positionLevelId));
            if (index >= 0) {
                currentWorldId = worldId;
                currentIndex = index;
                break;
            }
        }
    }
    const currentUnlocked = currentWorldId !== null && unlockedWorldIds.includes(currentWorldId);
    const unlockedStart = currentUnlocked ? unlockedWorldIds.indexOf(currentWorldId) : -1;
    const orderedUnlocked = unlockedStart >= 0
        ? [...unlockedWorldIds.slice(unlockedStart), ...unlockedWorldIds.slice(0, unlockedStart)]
        : unlockedWorldIds;

    let picked = null;
    if (currentUnlocked) {
        const list = byWorld.get(currentWorldId) || [];
        const currentLevel = currentIndex >= 0 ? list[currentIndex] : null;
        if (currentLevel && levelStars(currentLevel) < 1) {
            // The learner's current map position is still uncleared: continue it first
            // instead of jumping ahead to a later level in the same world.
            picked = { level: currentLevel, worldId: currentWorldId };
        } else {
            const after = list.slice(currentIndex + 1).find((level) => levelStars(level) < 1);
            if (after) picked = { level: after, worldId: currentWorldId };
            else {
                const first = list.find((level) => levelStars(level) < 1);
                if (first) picked = { level: first, worldId: currentWorldId };
            }
        }
    }
    if (!picked) {
        const nextWorlds = currentUnlocked ? orderedUnlocked.slice(1) : orderedUnlocked;
        for (const worldId of nextWorlds) {
            const level = (byWorld.get(worldId) || []).find((entry) => levelStars(entry) < 1);
            if (level) {
                picked = { level, worldId };
                break;
            }
        }
    }
    let mode = 'next';
    if (!picked) {
        for (const worldId of orderedUnlocked) {
            const level = (byWorld.get(worldId) || []).find((entry) => levelStars(entry) < 3);
            if (level) {
                picked = { level, worldId };
                mode = 'polish';
                break;
            }
        }
    }
    if (!picked) return null;
    const status = mode === 'polish' ? 'polish' : (positionLevelId !== undefined && positionLevelId !== null ? 'continue' : 'new');
    return { ...picked, mode, status };
}

function nextRecommendationBanner(rec, meta) {
    const level = rec.level;
    const title = level.title || tg('game.levelFallback', { id: level.levelId });
    const worldTitle = rec.worldId ? worldDisplayTitle(rec.worldId, meta) : '';
    const reason = rec.mode === 'polish'
        ? tg('game.nextRec.starPolish')
        : worldTitle
          ? tg('game.nextRec.continueWorld', { world: worldTitle })
          : tg('game.nextRec.continue');
    return el('div', {
        class: 'cn-game-next-rec',
        role: 'region',
        'aria-label': tg('game.nextRec.aria'),
        'data-status': rec.status,
        'data-level-id': level.levelId,
    }, [
        el('div', { class: 'cn-game-next-rec-copy' }, [
            el('p', { class: 'cn-game-next-rec-eyebrow', text: tg('game.nextRec.label') }),
            el('p', { class: 'cn-game-next-rec-title', text: `${level.levelId} · ${title}` }),
            el('p', { class: 'cn-game-next-rec-reason', text: reason }),
        ]),
        el('a', {
            class: 'cn-button primary cn-game-next-rec-link',
            href: `${base}/game/level/${encodeURIComponent(level.levelId)}`,
            text: tg('game.nextRec.open'),
        }),
    ]);
}

function statCard(label, value, accent = false) {
    return el('div', { class: 'cn-game-stat' }, [
        el('span', { class: 'cn-game-stat-label', text: label }),
        el('strong', { class: `cn-game-stat-value${accent ? ' accent' : ''}`, text: value }),
    ]);
}

function rankCard(totalStars, serverProgress = null) {
    const progress = serverProgress && Number.isSafeInteger(serverProgress.percent)
        ? serverProgress
        : rankProgressOf(totalStars);
    const rankLabel = gameRankLabel(progress.rank);
    const nextLabel = progress.nextRank ? gameRankLabel(progress.nextRank) : '';
    const fill = el('span', { class: 'cn-game-rank-fill' });
    fill.style.width = `${progress.percent}%`;
    return el('div', { class: 'cn-game-stat cn-game-rank-card', 'data-rank': progress.rank }, [
        el('span', { class: 'cn-game-stat-label', text: tg('game.rank') }),
        el('strong', { class: 'cn-game-stat-value accent', text: rankLabel }),
        el('span', {
            class: 'cn-game-rank-track',
            role: 'progressbar',
            'aria-label': tg('game.rankProgress.aria', { rank: rankLabel }),
            'aria-valuemin': '0',
            'aria-valuemax': '100',
            'aria-valuenow': String(progress.percent),
        }, [fill]),
        el('span', {
            class: 'cn-game-rank-sub',
            text: progress.nextRank
                ? tg('game.rankProgress.next', { remaining: progress.starsToNext, next: nextLabel })
                : tg('game.rankProgress.max'),
        }),
    ]);
}

function worldBadgeTiers(profile, worldId) {
    const badges = Array.isArray(profile?.badges) ? profile.badges : [];
    return badges
        .filter((badge) => badge && badge.kind === 'world' && badge.worldId === worldId)
        .map((badge) => badge.tier)
        .filter((tier) => Object.hasOwn(GAME_STRINGS, `game.badgeTier.${tier}`));
}

/**
 * Campaign map composition. The server remains authoritative for stars, world
 * unlock state and hint tiers; this module only turns that projection into UI.
 */
export async function renderGameMapView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    let disposed = false;
    const live = () => !disposed && routeActive();

    // Map is public and profile is an optional personalization read. Show a
    // game-owned loading state, fetch both in parallel, and keep a guest's
    // campaign usable even if the profile read fails.
    main.replaceChildren(
        el('section', { class: 'cn-game cn-game-state cn-game-loading', role: 'region', 'aria-label': tg('game.mapAria') }, [
            el('div', { class: 'cn-game-empty', role: 'status' }, [
                el('p', { text: tg('game.loading') }),
            ]),
        ]),
    );

    const signedIn = Boolean(clientState.session?.user);
    const [mapResult, profileResult] = await Promise.allSettled([
        api('/game/map', undefined, { signal: ctx?.signal }),
        api('/game/profile', undefined, { signal: ctx?.signal }),
    ]);
    if (!live()) return { dispose() {} };
    if (mapResult.status === 'rejected') {
        const retry = button(tg('game.retry'), () => {
            if (!live()) return;
            renderGameMapView(main, ctx).catch(() => {});
        }, true);
        main.replaceChildren(
            el('section', { class: 'cn-game cn-game-state cn-game-error', role: 'region', 'aria-label': tg('game.mapAria') }, [
                el('div', { class: 'cn-game-empty', role: 'alert' }, [
                    el('h2', { text: tg('game.loadError') }),
                    el('p', {}, [retry]),
                ]),
            ]),
        );
        return {
            dispose() {
                disposed = true;
            },
        };
    }
    const map = mapResult.value;
    let profile = null;
    let profileUnavailable = false;
    if (profileResult.status === 'fulfilled') {
        profile = profileResult.value;
    } else if (signedIn) {
        profileUnavailable = true;
    }

    const levels = Array.isArray(map.levels) ? map.levels : [];
    const byWorld = new Map();
    for (const level of levels) {
        if (!byWorld.has(level.worldId)) byWorld.set(level.worldId, []);
        byWorld.get(level.worldId).push(level);
    }
    const worldMeta = new Map((map.worlds || profile?.worlds || []).map((world) => [world.id, world]));
    const worldIds = [
        ...(map.worlds || []).map((world) => world.id),
        ...[...byWorld.keys()].filter((id) => !worldMeta.has(id)),
    ];
    const totalStars = Number.isSafeInteger(map.totalStars) ? map.totalStars : (profile?.totalStars || 0);
    const runsUsed = Number.isSafeInteger(profile?.runsUsed) ? profile.runsUsed : 0;
    const runLimit = Number.isSafeInteger(profile?.runLimit) ? profile.runLimit : 100;
    // Campaign-wide progress (ported from the Stitch dark campaign-map reference):
    // the hero shows one progressbar over all worlds, derived only from the public
    // projection — the server remains authoritative for stars and world state.
    let campaignMax = 0;
    for (const worldId of worldIds) {
        const meta = worldMeta.get(worldId) || {};
        const worldLevels = byWorld.get(worldId) || [];
        campaignMax += Number.isSafeInteger(meta.maxStars) && meta.maxStars > 0 ? meta.maxStars : worldLevels.length * 3;
    }
    const campaignPercent = campaignMax > 0 ? Math.min(100, Math.round((totalStars / campaignMax) * 100)) : 0;
    const campaignFill = el('span', { class: 'cn-game-progress-fill' });
    campaignFill.style.width = `${campaignPercent}%`;
    const quotaBadge = profileUnavailable
        ? el('span', {
            class: 'cn-game-badge muted cn-game-quota cn-game-profile-unavailable',
            role: 'status',
            text: tg('game.profileUnavailable'),
        })
        : !profile?.signedIn
          ? el('span', { class: 'cn-game-badge muted cn-game-quota', text: tg('game.signIn') })
          : null;
    // Rank, stars and signed-in quota are presented once, in the stat cards
    // below. The hero keeps only a status badge when no signed-in quota exists.
    const heroBadges = [quotaBadge].filter(Boolean);

    const worldStats = new Map(worldIds.map((worldId) => {
        const worldLevels = byWorld.get(worldId) || [];
        const meta = worldMeta.get(worldId) || {};
        const earned = Number.isSafeInteger(meta.earned)
            ? meta.earned
            : worldLevels.reduce((sum, level) => sum + (level.stars || 0), 0);
        const maxStars = Number.isSafeInteger(meta.maxStars) && meta.maxStars > 0
            ? meta.maxStars
            : worldLevels.length * 3;
        const cleared = Number.isSafeInteger(meta.cleared)
            ? meta.cleared
            : worldLevels.filter((level) => level.stars > 0).length;
        const unlocked = meta.unlocked !== false;
        return [worldId, {
            earned,
            maxStars,
            cleared,
            levels: worldLevels.length,
            unlocked,
            percent: maxStars > 0 ? Math.min(100, Math.round((earned / maxStars) * 100)) : 0,
        }];
    }));
    const unlockGuidance = (worldId) => {
        const meta = worldMeta.get(worldId) || {};
        if (meta.unlocked !== false) return null;
        const index = worldIds.indexOf(worldId);
        if (index <= 0) return null;
        let earned = 0;
        let possible = 0;
        for (const priorId of worldIds.slice(0, index)) {
            const priorMeta = worldMeta.get(priorId) || {};
            if (meta.pillar && priorMeta.pillar && priorMeta.pillar !== meta.pillar) continue;
            const stats = worldStats.get(priorId);
            earned += stats?.earned || 0;
            possible += stats?.maxStars || 0;
        }
        if (!possible) return null;
        const required = Math.ceil(possible * WORLD_UNLOCK_RATIO);
        return { earned, possible, required, remaining: Math.max(0, required - earned) };
    };

    const nextRec = deriveNextRecommendation({ worldIds, byWorld, worldMeta, map });
    const nextRecNode = nextRec
        ? nextRecommendationBanner(nextRec, worldMeta.get(nextRec.worldId) || {})
        : null;

    const node = el('section', { class: 'cn-game cn-game-map', role: 'region', 'aria-label': tg('game.mapAria') }, [
        el('header', { class: 'cn-game-hero' }, [
            el('div', { class: 'cn-game-hero-copy' }, [
                el('p', { class: 'cn-game-eyebrow', text: tg('game.eyebrow') }),
                el('h1', { class: 'cn-game-title', text: tg('game.title') }),
                el('p', { class: 'cn-game-sub', text: tg('game.subtitle') }),
                heroBadges.length ? el('div', { class: 'cn-game-hero-badges' }, heroBadges) : null,
                el('div', {
                    class: 'cn-game-progress cn-game-campaign-progress',
                    role: 'progressbar',
                    'aria-label': tg('game.campaignProgress'),
                    'aria-valuemin': '0',
                    'aria-valuemax': String(campaignMax),
                    'aria-valuenow': String(Math.min(totalStars, campaignMax)),
                }, [
                    el('span', { class: 'cn-game-progress-track', 'aria-hidden': 'true' }, [campaignFill]),
                    el('span', {
                        class: 'cn-game-progress-value',
                        text: tg('game.campaignProgressValue', { earned: totalStars, max: campaignMax, percent: campaignPercent }),
                    }),
                ]),
            ]),
            el('div', { class: 'cn-game-stat-grid', role: 'group', 'aria-label': tg('game.mapAria') }, [
                rankCard(totalStars, map.rankProgress || profile?.rankProgress || null),
                statCard(tg('game.stars'), String(totalStars), true),
                statCard(tg('game.runs'), profile?.signedIn ? `${runsUsed}/${runLimit}` : '—'),
            ]),
        ]),
        nextRecNode,
        el('div', { class: 'cn-game-worlds' }, worldIds.map((worldId) => {
            const worldLevels = byWorld.get(worldId) || [];
            const meta = worldMeta.get(worldId) || {};
            const { earned, maxStars, cleared, unlocked, percent } = worldStats.get(worldId);
            const fill = el('span', { class: 'cn-game-progress-fill' });
            fill.style.width = `${percent}%`;
            const localizedKey = `world.${worldId}`;
            const title = Object.hasOwn(GAME_STRINGS, localizedKey)
                ? tg(localizedKey)
                : (meta.title && meta.title !== worldId ? meta.title : tg('game.worldFallback', { id: worldId }));
            const descKey = `worldDesc.${worldId}`;
            const description = Object.hasOwn(GAME_STRINGS, descKey) ? tg(descKey) : '';
            const guidance = unlockGuidance(worldId);
            const badgeTiers = worldBadgeTiers(profile, worldId);
            return el('article', {
                class: `cn-game-world${unlocked ? '' : ' is-locked'}`,
                'data-world-id': worldId,
                'data-unlocked': String(unlocked),
                'data-badges': badgeTiers.join(','),
            }, [
                el('div', { class: 'cn-game-world-head' }, [
                    el('div', { class: 'cn-game-world-heading' }, [
                        el('h2', { class: 'cn-game-world-title', text: title }),
                        description ? el('p', { class: 'cn-game-world-desc', text: description }) : null,
                        el('p', {
                            class: 'cn-game-world-meta',
                            text: tg('game.worldProgress', {
                                earned,
                                max: maxStars,
                                cleared,
                                levels: worldLevels.length,
                            }),
                        }),
                        badgeTiers.length
                            ? el('div', {
                                class: 'cn-game-world-badges',
                                role: 'list',
                                'aria-label': tg('game.badges.aria'),
                            }, badgeTiers.map((tier) => el('span', {
                                class: `cn-game-world-badge is-${tier}`,
                                role: 'listitem',
                                text: `✦ ${tg(`game.badgeTier.${tier}`)}`,
                            })))
                            : null,
                        guidance
                            ? el('p', {
                                class: 'cn-game-world-unlock',
                                'data-remaining': String(guidance.remaining),
                                text: tg('game.worldUnlockNeed', {
                                    remaining: guidance.remaining,
                                    required: guidance.required,
                                    possible: guidance.possible,
                                }),
                            })
                            : null,
                    ]),
                    el('span', {
                        class: `cn-game-world-status${unlocked ? ' unlocked' : ''}`,
                        text: unlocked ? tg('game.worldUnlocked') : tg('game.worldLocked'),
                    }),
                ]),
                el('div', {
                    class: 'cn-game-progress',
                    role: 'progressbar',
                    'aria-label': title,
                    'aria-valuemin': '0',
                    'aria-valuemax': String(maxStars),
                    'aria-valuenow': String(earned),
                }, [
                    el('span', { class: 'cn-game-progress-track', 'aria-hidden': 'true' }, [fill]),
                    el('span', { class: 'cn-game-progress-value', text: `${earned}/${maxStars} ★` }),
                ]),
                el('div', { class: 'cn-game-levels' }, worldLevels.map((level) => levelCell(level, map.position, unlocked))),
            ]);
        })),
    ].filter(Boolean));

    if (!disposed && routeActive()) main.replaceChildren(node);
    return {
        dispose() {
            disposed = true;
        },
    };
}

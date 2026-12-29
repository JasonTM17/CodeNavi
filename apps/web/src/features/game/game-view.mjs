import { el, button, showTable } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { tg, gameRankLabel, gameTopicLabel, GAME_STRINGS, displayGameLevelTitle } from '../../core/i18n/strings/game.mjs';
import { buildWorldBannerSvg, gameGlyphSvg } from './world-diagrams.mjs';
import { projectShareableQuery, SHAREABLE_GAME_KEYS } from '../../domain/navigation/route-state.mjs';

function difficultyLabel(value) {
    return ['easy', 'medium', 'hard'].includes(value) ? tg(`game.difficulty.${value}`) : (value || '—');
}

function difficultyDots(value) {
    const filled = value === 'hard' ? 3 : value === 'medium' ? 2 : 1;
    const tone = ['easy', 'medium', 'hard'].includes(value) ? ` is-${value}` : '';
    return el('span', { class: `cn-game-diff-dots${tone}`, 'aria-hidden': 'true' }, [
        el('span', { class: filled >= 1 ? 'dot on' : 'dot' }),
        el('span', { class: filled >= 2 ? 'dot on' : 'dot' }),
        el('span', { class: filled >= 3 ? 'dot on' : 'dot' }),
    ]);
}

function foldSearch(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd');
}

function levelStarsRow(starsCount) {
    const count = Number.isSafeInteger(starsCount) ? starsCount : 0;
    return el('span', { class: 'cn-game-level-stars', 'aria-hidden': 'true' }, [0, 1, 2].map((index) =>
        el('span', {
            class: `cn-game-star${index < count ? ' is-on' : ''}`,
        }, [icon(index < count ? 'starFill' : 'star', { size: 13 })]),
    ));
}

function levelCell(level, position, unlocked = true) {
    const isHere = position?.levelId === level.levelId;
    const title = displayGameLevelTitle(level);
    const suffix = `${isHere ? ` · ${tg('game.youAreHere')}` : ''}${unlocked ? '' : ` · ${tg('game.worldLocked')}`}`;
    const classes = [
        'cn-game-level',
        'cn-game-level-card',
        level.isBoss ? 'is-boss' : '',
        isHere ? 'is-here' : '',
        level.stars > 0 ? 'is-cleared' : '',
        unlocked ? '' : 'is-preview',
    ].filter(Boolean).join(' ');
    const topics = Array.isArray(level.topics) ? level.topics : [];
    const haystack = foldSearch([
        level.levelId,
        title,
        level.title || '',
        ...topics,
        ...topics.map((topic) => gameTopicLabel(topic)),
    ].join(' '));
    const footerStatus = isHere
        ? tg('game.youAreHere')
        : level.isBoss
          ? tg('game.boss')
          : level.stars > 0
            ? tg('game.cleared')
            : difficultyLabel(level.difficulty);
    return el('a', {
        class: classes,
        href: `${base}/game/level/${encodeURIComponent(level.levelId)}`,
        'data-level-id': level.levelId,
        'data-search': haystack,
        'aria-label': tg('game.levelAria', { id: level.levelId, title, stars: level.stars || 0, suffix }),
        ...(isHere ? { 'aria-current': 'step' } : {}),
        ...(unlocked ? {} : { 'data-preview': 'true' }),
    }, [
        el('span', { class: 'cn-game-level-top' }, [
            el('span', { class: 'cn-game-level-no', text: String(level.levelId) }),
            level.isBoss
                ? el('span', { class: 'cn-game-level-boss', title: tg('game.boss'), 'aria-hidden': 'true' }, [gameGlyphSvg('crown', 15)])
                : null,
            levelStarsRow(level.stars),
        ].filter(Boolean)),
        el('span', { class: 'cn-game-level-title', text: title }),
        el('span', { class: 'cn-game-level-footer' }, [
            el('span', { class: 'cn-game-level-footer-left' }, [
                !isHere && !level.isBoss && !(level.stars > 0) ? difficultyDots(level.difficulty) : null,
                el('span', {
                    class: isHere ? 'cn-game-you-are-here' : 'cn-game-level-state-text',
                    text: footerStatus,
                }),
            ].filter(Boolean)),
            el('span', {
                class: 'cn-game-level-cta',
                text: unlocked ? tg('game.openLevel') : tg('game.worldLocked'),
                'aria-hidden': 'true',
            }),
        ]),
    ]);
}

function worldDisplayTitle(worldId, meta) {
    const key = `world.${worldId}`;
    return Object.hasOwn(GAME_STRINGS, key)
        ? tg(key)
        : (meta?.title && meta.title !== worldId ? meta.title : tg('game.worldFallback', { id: worldId }));
}

const WORLD_PILLAR_ORDER = ['system_design', 'design_pattern', 'algorithm', 'sql'];
const PILLAR_KIND = Object.freeze({
    system_design: 'sysdesign',
    design_pattern: 'patterns',
    algorithm: 'algorithm',
    sql: 'sql',
});
const PILLAR_FOR_MODE = Object.freeze({
    sysdesign: 'system_design',
    patterns: 'design_pattern',
    algorithm: 'algorithm',
    sql: 'sql',
});

function modeFromPillarQuery(value) {
    const raw = String(value || '').trim();
    if (Object.hasOwn(PILLAR_KIND, raw)) return PILLAR_KIND[raw];
    if (Object.hasOwn(PILLAR_FOR_MODE, raw)) return raw;
    return null;
}

const WORLD_ART_TONES = Object.freeze({
    'world-1-surge': 'teal',
    'world-2-bottleneck': 'rose',
    'world-3-chaos': 'coral',
    'world-4-ai': 'blue',
    'patterns-creational': 'violet',
    'patterns-structural': 'cyan',
    'patterns-behavioral': 'amber',
    'patterns-resilience': 'mint',
    'algo-1-foundations': 'mint',
    'algo-2-advanced': 'amber',
    'sql-1-analytics': 'cyan',
    'sql-2-advanced': 'rose',
});

function kindForPillar(pillar) {
    return PILLAR_KIND[pillar] || 'sysdesign';
}

function inferWorldPillar(worldId, meta, byWorld) {
    if (meta && PILLAR_KIND[meta.pillar]) return meta.pillar;
    const fromLevels = (byWorld.get(worldId) || []).find((level) => PILLAR_KIND[level?.pillar])?.pillar;
    if (fromLevels) return fromLevels;
    const id = String(worldId || '');
    if (id.startsWith('patterns-')) return 'design_pattern';
    if (id.startsWith('algo-')) return 'algorithm';
    if (id.startsWith('sql-')) return 'sql';
    return 'system_design';
}

function levelStars(level) {
    return Number(level?.stars) || 0;
}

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
    const title = displayGameLevelTitle(level);
    const worldTitle = rec.worldId ? worldDisplayTitle(rec.worldId, meta) : '';
    const reason = rec.mode === 'polish'
        ? tg('game.nextRec.starPolish')
        : worldTitle
          ? tg('game.nextRec.continueWorld', { world: worldTitle })
          : tg('game.nextRec.continue');
    const topics = (Array.isArray(level.topics) ? level.topics : []).slice(0, 3);
    return el('div', {
        class: 'cn-game-next-rec',
        role: 'region',
        'aria-label': tg('game.nextRec.aria'),
        'data-status': rec.status,
        'data-level-id': level.levelId,
    }, [
        el('div', { class: 'cn-game-next-rec-head' }, [
            el('span', { class: 'cn-game-next-rec-num', 'aria-hidden': 'true', text: String(level.levelId) }),
            el('p', { class: 'cn-game-next-rec-eyebrow', text: tg('game.nextRec.label') }),
            level.isBoss
                ? el('span', { class: 'cn-game-level-boss', title: tg('game.boss'), 'aria-hidden': 'true' }, [gameGlyphSvg('crown', 16)])
                : null,
        ]),
        el('p', { class: 'cn-game-next-rec-title', text: `${level.levelId} · ${title}` }),
        el('p', { class: 'cn-game-next-rec-reason', text: reason }),
        el('div', { class: 'cn-game-next-rec-foot' }, [
            topics.length
                ? el('div', { class: 'cn-game-next-rec-topics' }, topics.map((topic) =>
                    el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic) }),
                ))
                : null,
            el('a', {
                class: 'cn-button primary cn-game-next-rec-link',
                href: `${base}/game/level/${encodeURIComponent(level.levelId)}`,
                text: tg('game.nextRec.open'),
            }),
        ].filter(Boolean)),
    ]);
}

function statCard(label, value, accent = false) {
    return el('div', { class: 'cn-game-stat' }, [
        el('span', { class: 'cn-game-stat-label', text: label }),
        el('strong', { class: `cn-game-stat-value${accent ? ' accent' : ''}`, text: value }),
    ]);
}

function groupChapters(worldLevels) {
    const chapters = new Map();
    for (const level of worldLevels) {
        const key = String(level.chapterId || 'chapter-1');
        if (!chapters.has(key)) chapters.set(key, []);
        chapters.get(key).push(level);
    }
    return [...chapters.entries()].map(([chapterId, items]) => ({ chapterId, items }));
}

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

function buildCommunitySection(profile, weekly, worldMeta, totalStars) {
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

export async function renderGameMapView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    let disposed = false;
    const live = () => !disposed && routeActive();

    main.replaceChildren(
        el('section', { class: 'cn-game cn-game-state cn-game-loading', role: 'region', 'aria-label': tg('game.mapAria') }, [
            el('div', { class: 'cn-game-empty', role: 'status' }, [
                el('p', { text: tg('game.loading') }),
            ]),
        ]),
    );

    const signedIn = Boolean(clientState.session?.user);
    const [mapResult, profileResult, weeklyResult] = await Promise.allSettled([
        api('/game/map', undefined, { signal: ctx?.signal }),
        signedIn ? api('/game/profile', undefined, { signal: ctx?.signal }) : Promise.resolve(null),
        api('/game/weekly', undefined, { signal: ctx?.signal }),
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
    const rawWorldIds = [
        ...(map.worlds || []).map((world) => world.id),
        ...[...byWorld.keys()].filter((id) => !worldMeta.has(id)),
    ];
    const pillarByWorld = new Map(
        rawWorldIds.map((id) => [id, inferWorldPillar(id, worldMeta.get(id), byWorld)]),
    );
    const worldIds = [...rawWorldIds].sort((left, right) => {
        const leftRank = WORLD_PILLAR_ORDER.indexOf(pillarByWorld.get(left));
        const rightRank = WORLD_PILLAR_ORDER.indexOf(pillarByWorld.get(right));
        const rankDelta = (leftRank < 0 ? WORLD_PILLAR_ORDER.length : leftRank) -
            (rightRank < 0 ? WORLD_PILLAR_ORDER.length : rightRank);
        return rankDelta || rawWorldIds.indexOf(left) - rawWorldIds.indexOf(right);
    });
    const levelCountByPillar = Object.fromEntries(WORLD_PILLAR_ORDER.map((pillar) => [pillar, 0]));
    for (const worldId of worldIds) {
        const pillar = pillarByWorld.get(worldId) || 'system_design';
        levelCountByPillar[pillar] = (levelCountByPillar[pillar] || 0) + (byWorld.get(worldId)?.length || 0);
    }
    const totalStars = Number.isSafeInteger(map.totalStars) ? map.totalStars : (profile?.totalStars || 0);
    const rank = map.rank || profile?.rank || 'bronze';
    const runsUsed = Number.isSafeInteger(profile?.runsUsed) ? profile.runsUsed : 0;
    const runLimit = Number.isSafeInteger(profile?.runLimit) ? profile.runLimit : 100;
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

    const nextRec = deriveNextRecommendation({ worldIds, byWorld, worldMeta, map });
    const nextRecNode = nextRec
        ? nextRecommendationBanner(nextRec, worldMeta.get(nextRec.worldId) || {})
        : null;
    const heroPlayHref = nextRec
        ? `${base}/game/level/${encodeURIComponent(nextRec.level.levelId)}`
        : `${base}/game`;
    const heroPlayLabel = totalStars > 0 || nextRec?.status === 'continue' ? tg('game.ctaContinue') : tg('game.ctaPlay');
    const previewWorldId = nextRec?.worldId || worldIds[0] || 'world-1-surge';
    const previewPillar = pillarByWorld.get(previewWorldId) || 'system_design';
    const windowTitle = nextRec
        ? `${displayGameLevelTitle(nextRec.level)} · ${worldDisplayTitle(nextRec.worldId, worldMeta.get(nextRec.worldId) || {})}`
        : tg('game.mapAria');

    const worldEntries = worldIds.map((worldId) => {
        const worldLevels = byWorld.get(worldId) || [];
        const meta = worldMeta.get(worldId) || {};
        const pillar = pillarByWorld.get(worldId) || 'system_design';
        const kind = kindForPillar(pillar);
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
        const percent = maxStars > 0 ? Math.min(100, Math.round((earned / maxStars) * 100)) : 0;
        const fill = el('span', { class: 'cn-game-progress-fill' });
        fill.style.width = `${percent}%`;
        const title = worldDisplayTitle(worldId, meta);
        const descKey = `worldDesc.${worldId}`;
        const description = Object.hasOwn(GAME_STRINGS, descKey) ? tg(descKey) : '';
        const artTone = WORLD_ART_TONES[worldId] || 'teal';
        const levelCount = worldLevels.length;
        const layoutMod = worldId === 'patterns-resilience'
            ? 'is-dp-capstone'
            : worldId === 'patterns-creational'
              ? 'is-wide-cols-4'
              : (worldId === 'patterns-structural' || worldId === 'patterns-behavioral')
                ? 'is-wide-cols-5'
                : levelCount >= 12
                  ? (levelCount >= 18 ? 'is-wide-cols-5' : 'is-wide-cols-4')
                  : 'is-half';
        const uniqueTopics = [...new Set(worldLevels.flatMap((level) => Array.isArray(level.topics) ? level.topics : []))].slice(0, 5);
        const chapters = groupChapters(worldLevels).map((chapter, chapterIdx) => {
            const cells = chapter.items.map((level) => ({
                level,
                cell: levelCell(level, map.position, unlocked),
            }));
            const node = el('div', { class: 'cn-game-chapter', 'data-chapter-id': chapter.chapterId }, [
                el('p', {
                    class: 'cn-game-chapter-label',
                    text: tg('game.chapterLabel', { index: chapterIdx + 1, count: chapter.items.length }),
                }),
                el('div', { class: 'cn-game-levels' }, cells.map((entry) => entry.cell)),
            ]);
            return { chapterId: chapter.chapterId, node, cells };
        });
        const chaptersNode = el('div', { class: 'cn-game-chapters' }, chapters.map((chapter) => chapter.node));
        const topicsNode = uniqueTopics.length
            ? el('p', {
                class: 'cn-game-world-topics',
                text: tg('game.worldTopics', { topics: uniqueTopics.map((topic) => gameTopicLabel(topic)).join(' · ') }),
            })
            : null;
        let worldCollapsed = false;
        const worldToggle = el('button', {
            type: 'button',
            class: 'cn-game-world-toggle',
            'aria-expanded': 'true',
            'aria-label': `${tg('game.worldCollapse')}: ${title}`,
            title: tg('game.worldCollapse'),
            onclick: () => {
                worldCollapsed = !worldCollapsed;
                wNode.classList.toggle('is-collapsed', worldCollapsed);
                chaptersNode.hidden = worldCollapsed;
                if (topicsNode) topicsNode.hidden = worldCollapsed;
                worldToggle.setAttribute('aria-expanded', String(!worldCollapsed));
                const actionLabel = tg(worldCollapsed ? 'game.worldExpand' : 'game.worldCollapse');
                worldToggle.setAttribute('aria-label', `${actionLabel}: ${title}`);
                worldToggle.setAttribute('title', actionLabel);
            },
        }, [gameGlyphSvg('chevronDown', 16)]);
        const wNode = el('article', {
            class: `cn-game-world ${layoutMod}${unlocked ? '' : ' is-locked'}`,
            'data-world-id': worldId,
            'data-world-kind': kind,
            'data-world-pillar': pillar,
            'data-unlocked': String(unlocked),
            'data-art-tone': artTone,
        }, [
            el('div', { class: 'cn-game-world-banner', 'data-art-tone': artTone, 'aria-hidden': 'true' }, [
                buildWorldBannerSvg(worldId, pillar),
            ]),
            el('div', { class: 'cn-game-world-body' }, [
                el('div', { class: 'cn-game-world-head' }, [
                    el('div', { class: 'cn-game-world-heading' }, [
                        el('h2', { class: 'cn-game-world-title', text: title }),
                        description ? el('p', { class: 'cn-game-world-desc', text: description }) : null,
                    ].filter(Boolean)),
                    el('div', { class: 'cn-game-world-head-right' }, [
                        el('span', {
                            class: `cn-game-world-status${unlocked ? ' unlocked' : ''}`,
                            text: unlocked ? tg('game.worldUnlocked') : tg('game.worldLocked'),
                        }),
                        worldToggle,
                    ]),
                ]),
                el('div', { class: 'cn-game-world-progress-row' }, [
                    el('p', {
                        class: 'cn-game-world-meta',
                        text: tg('game.worldProgress', {
                            earned,
                            max: maxStars,
                            cleared,
                            levels: worldLevels.length,
                        }),
                    }),
                    el('div', {
                        class: 'cn-game-progress',
                        role: 'progressbar',
                        'aria-label': title,
                        'aria-valuemin': '0',
                        'aria-valuemax': String(maxStars),
                        'aria-valuenow': String(earned),
                    }, [
                        el('span', { class: 'cn-game-progress-track', 'aria-hidden': 'true' }, [fill]),
                    ]),
                ]),
                chaptersNode,
                topicsNode,
            ].filter(Boolean)),
        ]);
        return { worldId, kind, wNode, chapters };
    });

    const modeTabs = [
        { id: 'all', label: tg('game.filter.all', { count: levels.length }) },
        { id: 'sysdesign', label: tg('game.filter.sysdesign', { count: levelCountByPillar.system_design }) },
        { id: 'patterns', label: tg('game.filter.patterns', { count: levelCountByPillar.design_pattern }) },
        { id: 'algorithm', label: tg('game.filter.algorithm', { count: levelCountByPillar.algorithm }) },
        { id: 'sql', label: tg('game.filter.sql', { count: levelCountByPillar.sql }) },
    ];
    const rawQuery = new URLSearchParams(location.search);
    const projected = projectShareableQuery(location.search, SHAREABLE_GAME_KEYS);
    const projectedParams = new URLSearchParams(projected.search);
    let activeMode = modeFromPillarQuery(projectedParams.get('pillar')) || 'all';
    let searchQuery = projectedParams.get('q') || '';
    const canonicalParams = new URLSearchParams();
    if (PILLAR_FOR_MODE[activeMode]) canonicalParams.set('pillar', PILLAR_FOR_MODE[activeMode]);
    if (searchQuery.trim()) canonicalParams.set('q', searchQuery.trim());
    const canonicalSearch = canonicalParams.toString() ? `?${canonicalParams.toString()}` : '';
    const needsCanonicalize =
        projected.droppedKeys.length > 0 ||
        rawQuery.size !== projected.keys.length ||
        canonicalSearch !== projected.search;
    if (needsCanonicalize) {
        const next = `${location.pathname}${canonicalSearch}${location.hash}`;
        if (next !== `${location.pathname}${location.search}${location.hash}`) {
            history.replaceState(history.state, '', next);
            window.dispatchEvent(new Event('codenavi:locationchange'));
        }
    }

    function syncGameMapUrl(mode, query, { push = false } = {}) {
        const params = new URLSearchParams();
        const pillar = PILLAR_FOR_MODE[mode];
        if (pillar) params.set('pillar', pillar);
        const trimmed = String(query || '').trim();
        if (trimmed) params.set('q', trimmed);
        const safe = projectShareableQuery(params, SHAREABLE_GAME_KEYS);
        const next = `${location.pathname}${safe.search}${location.hash}`;
        if (next === `${location.pathname}${location.search}${location.hash}`) return;
        if (push) history.pushState(null, '', next);
        else history.replaceState(history.state, '', next);
        window.dispatchEvent(new Event('codenavi:locationchange'));
    }

    const searchInput = el('input', {
        type: 'search',
        class: 'cn-game-search-input',
        value: searchQuery,
        placeholder: tg('game.searchPlaceholder'),
        'aria-label': tg('game.searchLabel'),
    });
    const searchClearBtn = el('button', {
        type: 'button',
        class: 'cn-game-search-clear',
        'aria-label': tg('game.searchClear'),
        hidden: true,
    }, [icon('x', { size: 14 })]);

    const emptyResetBtn = el('button', {
        type: 'button',
        class: 'cn-button cn-game-filter-reset',
        text: tg('game.searchClear'),
    });

    const emptyFilter = el('div', { class: 'cn-game-empty-filter', role: 'status', hidden: true }, [
        el('p', { text: tg('game.searchEmpty') }),
        emptyResetBtn,
    ]);

    const modeTabButtons = modeTabs.map((tab) => el('button', {
        type: 'button',
        class: `cn-game-mode-tab${tab.id === activeMode ? ' active' : ''}`,
        'data-mode-filter': tab.id,
        'aria-pressed': String(tab.id === activeMode),
        text: tab.label,
        onclick: () => {
            if (activeMode === tab.id) return;
            activeMode = tab.id;
            syncGameMapUrl(activeMode, searchQuery, { push: true });
            applyMapFilter();
        },
    }));

    function applyMapFilter() {
        for (const b of modeTabButtons) {
            const active = b.getAttribute('data-mode-filter') === activeMode;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
        }
        searchClearBtn.hidden = searchQuery.length === 0;
        const q = foldSearch(searchQuery.trim());
        let anyVisible = false;
        for (const entry of worldEntries) {
            const modeMatch = activeMode === 'all' || entry.kind === activeMode;
            let visibleInWorld = 0;
            for (const chapter of entry.chapters) {
                let visibleInChapter = 0;
                for (const item of chapter.cells) {
                    const searchMatch = !q || (item.cell.getAttribute('data-search') || '').includes(q);
                    item.cell.hidden = !searchMatch;
                    if (searchMatch) visibleInChapter += 1;
                }
                chapter.node.hidden = visibleInChapter === 0;
                visibleInWorld += visibleInChapter;
            }
            const showWorld = modeMatch && (q ? visibleInWorld > 0 : true);
            entry.wNode.hidden = !showWorld;
            if (q && visibleInWorld > 0 && entry.wNode.classList.contains('is-collapsed')) {
                entry.wNode.classList.remove('is-collapsed');
                const ch = entry.wNode.querySelector('.cn-game-chapters');
                const tp = entry.wNode.querySelector('.cn-game-world-topics');
                const btn = entry.wNode.querySelector('.cn-game-world-toggle');
                if (ch) ch.hidden = false;
                if (tp) tp.hidden = false;
                if (btn) btn.setAttribute('aria-expanded', 'true');
            }
            if (showWorld) anyVisible = true;
        }
        emptyFilter.hidden = anyVisible;
    }

    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        syncGameMapUrl(activeMode, searchQuery, { push: false });
        applyMapFilter();
    });
    searchClearBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
        syncGameMapUrl(activeMode, searchQuery, { push: false });
        applyMapFilter();
        searchInput.focus();
    });
    emptyResetBtn.addEventListener('click', () => {
        const modeChanged = activeMode !== 'all';
        searchQuery = '';
        searchInput.value = '';
        activeMode = 'all';
        syncGameMapUrl(activeMode, searchQuery, { push: modeChanged });
        applyMapFilter();
    });

    const onPopState = () => {
        if (!live()) return;
        const proj = projectShareableQuery(location.search, SHAREABLE_GAME_KEYS);
        const params = new URLSearchParams(proj.search);
        activeMode = modeFromPillarQuery(params.get('pillar')) || 'all';
        searchQuery = params.get('q') || '';
        if (searchInput.value !== searchQuery) searchInput.value = searchQuery;
        applyMapFilter();
    };

    const modeFilterBar = el('div', {
        class: 'cn-game-mode-tabs',
        role: 'group',
        'aria-label': tg('game.filter.aria'),
    }, modeTabButtons);

    const factsList = el('div', { class: 'cn-game-facts' }, [
        el('span', { class: 'cn-game-fact' }, [icon('checkCircle', { size: 16 }), el('span', { text: tg('game.factFree') })]),
        el('span', { class: 'cn-game-fact' }, [icon('clock', { size: 16 }), el('span', { text: tg('game.factRuns', { limit: runLimit }) })]),
        el('span', { class: 'cn-game-fact' }, [gameGlyphSvg('globe', 16), el('span', { text: tg('game.factLang') })]),
        el('span', { class: 'cn-game-fact' }, [gameGlyphSvg('devices', 16), el('span', { text: tg('game.factDevice') })]),
    ]);

    const scrollToWorlds = (event) => {
        event?.preventDefault?.();
        const target = document.getElementById('cn-game-worlds');
        if (!target) return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    };

    const node = el('section', { class: 'cn-game cn-game-map', role: 'region', 'aria-label': tg('game.mapAria') }, [
        el('header', { class: 'cn-game-hero' }, [
            el('div', { class: 'cn-game-hero-in' }, [
                el('div', { class: 'cn-game-hero-copy' }, [
                    el('p', { class: 'cn-game-eyebrow' }, [
                        el('span', { class: 'cn-game-eyebrow-dot', 'aria-hidden': 'true' }),
                        el('span', { text: tg('game.eyebrow') }),
                    ]),
                    el('h1', { class: 'cn-game-title' }, [
                        el('span', { class: 'cn-game-title-line', text: tg('game.title') }),
                        el('span', { class: 'cn-game-title-line is-accent', text: tg('game.titleAccent', { count: levels.length }) }),
                    ]),
                    el('p', { class: 'cn-game-sub', text: tg('game.subtitle') }),
                    el('div', { class: 'cn-game-ctas' }, [
                        el('a', {
                            class: 'cn-game-cta-primary',
                            href: heroPlayHref,
                            text: heroPlayLabel,
                        }, [icon('play', { size: 16 })]),
                        el('button', {
                            type: 'button',
                            class: 'cn-game-cta-secondary',
                            text: tg('game.ctaExplore'),
                            onclick: scrollToWorlds,
                        }),
                    ]),
                    factsList,
                    quotaBadge ? el('div', { class: 'cn-game-hero-badges' }, [quotaBadge]) : null,
                ].filter(Boolean)),
                el('div', { class: 'cn-game-window' }, [
                    el('div', { class: 'cn-game-window-bar' }, [
                        el('span', { class: 'cn-game-window-dots', 'aria-hidden': 'true' }, [
                            el('span', { class: 'cn-game-window-dot' }),
                            el('span', { class: 'cn-game-window-dot' }),
                            el('span', { class: 'cn-game-window-dot' }),
                        ]),
                        el('span', { class: 'cn-game-window-title', text: windowTitle }),
                        el('span', { class: 'cn-game-window-url', 'aria-hidden': 'true', text: 'codenavi/game' }),
                    ]),
                    el('div', { class: 'cn-game-window-body' }, [
                        el('div', { class: 'cn-game-window-preview' }, [
                            el('div', { class: 'cn-game-window-art', 'aria-hidden': 'true' }, [
                                buildWorldBannerSvg(previewWorldId, previewPillar),
                            ]),
                            nextRecNode,
                        ].filter(Boolean)),
                        el('div', { class: 'cn-game-window-side' }, [
                            el('div', { class: 'cn-game-campaign-card' }, [
                                el('div', { class: 'cn-game-campaign-head' }, [
                                    el('span', { class: 'cn-game-campaign-label', text: tg('game.campaignProgress') }),
                                    el('span', { class: 'cn-game-campaign-stars', text: `${totalStars}/${campaignMax} ★` }),
                                ]),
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
                                statCard(tg('game.rank'), gameRankLabel(rank), true),
                                statCard(tg('game.stars'), String(totalStars), true),
                                statCard(tg('game.runs'), profile?.signedIn ? `${runsUsed}/${runLimit}` : '—'),
                            ]),

                        ].filter(Boolean)),
                    ]),
                ]),
            ]),
        ]),
        el('section', { class: 'cn-game-catalog', 'aria-labelledby': 'cn-game-worlds-title' }, [
            el('div', { class: 'cn-game-worlds-intro', id: 'cn-game-worlds' }, [
                el('div', { class: 'cn-game-worlds-intro-copy' }, [
                    el('p', { class: 'cn-game-worlds-kicker', text: tg('game.worldsKicker', { worlds: worldIds.length }) }),
                    el('h2', { class: 'cn-game-worlds-title', id: 'cn-game-worlds-title' }, [
                        el('span', { class: 'cn-game-worlds-title-line', text: tg('game.worldsTitle') }),
                        el('span', { class: 'cn-game-worlds-title-line is-soft', text: tg('game.worldsTitleSoft') }),
                    ]),
                    el('p', { class: 'cn-game-worlds-lead', text: tg('game.worldsLead') }),
                ]),
            ]),
            el('div', { class: 'cn-game-map-toolbar' }, [
                modeFilterBar,
                el('div', { class: 'cn-game-search' }, [
                    icon('search', { size: 16 }),
                    searchInput,
                    searchClearBtn,
                ]),
            ]),
            el('div', { class: 'cn-game-worlds' }, worldEntries.map((entry) => entry.wNode)),
            emptyFilter,
            el('p', { class: 'cn-game-roadmap cn-game-map-legend' }, [
                gameGlyphSvg('crown', 16),
                el('span', { text: tg('game.mapLegend') }),
            ]),
        ]),
        buildCommunitySection(
            profile,
            weeklyResult.status === 'fulfilled' ? weeklyResult.value : null,
            worldMeta,
            totalStars,
        ),
    ]);

    if (!disposed && routeActive()) {
        main.replaceChildren(node);
        applyMapFilter();
        window.addEventListener('popstate', onPopState);
    }
    return {
        dispose() {
            disposed = true;
            window.removeEventListener('popstate', onPopState);
        },
    };
}

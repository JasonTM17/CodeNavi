/**
 * Game campaign world cards, level tiles, next-level recommendation banner,
 * and pillar/search helpers (split from ./game-view.mjs).
 */
import { el } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { base } from '../../core/http/api.mjs';
import { tg, gameTopicLabel, GAME_STRINGS, displayGameLevelTitle } from '../../core/i18n/strings/game.mjs';
import { buildWorldBannerSvg, gameGlyphSvg } from './world-diagrams.mjs';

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

export function foldSearch(value) {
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

export function worldDisplayTitle(worldId, meta) {
    const key = `world.${worldId}`;
    return Object.hasOwn(GAME_STRINGS, key)
        ? tg(key)
        : (meta?.title && meta.title !== worldId ? meta.title : tg('game.worldFallback', { id: worldId }));
}

export const WORLD_PILLAR_ORDER = ['system_design', 'design_pattern', 'algorithm', 'sql'];
export const PILLAR_KIND = Object.freeze({
    system_design: 'sysdesign',
    design_pattern: 'patterns',
    algorithm: 'algorithm',
    sql: 'sql',
});
export const PILLAR_FOR_MODE = Object.freeze({
    sysdesign: 'system_design',
    patterns: 'design_pattern',
    algorithm: 'algorithm',
    sql: 'sql',
});

export function modeFromPillarQuery(value) {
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

export function inferWorldPillar(worldId, meta, byWorld) {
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

export function deriveNextRecommendation({ worldIds, byWorld, worldMeta, map }) {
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

export function nextRecommendationBanner(rec, meta) {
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
            el('span', { class: 'cn-game-next-rec-num', 'aria-hidden': 'true' }, [gameGlyphSvg('target', 16)]),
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

export function statCard(label, value, accent = false) {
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

export function buildWorldCard({ worldId, worldLevels, meta, pillar, position }) {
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
            cell: levelCell(level, position, unlocked),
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
}

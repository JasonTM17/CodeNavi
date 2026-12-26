'use strict';

/**
 * Authoritative campaign progression spine for CodeNavi's game pillar.
 *
 * Pure by design: no store, no clock read, no i18n, no upward import. Every value a player
 * sees - effective stars, title rank, world unlock, badges, weekly points - is a function of
 * records the system already owns, so nothing here can drift from the replay-safe projection
 * rule in ADR 0008. The browser mirror in `apps/web/src/domain/progression.mjs` re-implements
 * only the presentation half, and both sides are asserted against one shared fixture.
 */

const TIMEZONE = 'Asia/Ho_Chi_Minh';
const DAY_MS = 86400000;
const WORLD_UNLOCK_RATIO = 0.7;
const SOLUTION_HINT_TIER = 'solution';
const SOLUTION_TIER_STAR_CAP = 1;
const WEEKLY_POINTS_PER_STAR = 1;
const WEEKLY_POINTS_BOSS_BONUS = 2;

const TITLE_RANKS = Object.freeze([
    { id: 'bronze', minStars: 0 },
    { id: 'silver', minStars: 20 },
    { id: 'gold', minStars: 45 },
    { id: 'platinum', minStars: 75 },
    { id: 'diamond', minStars: 110 },
    { id: 'master', minStars: 150 },
    { id: 'grandmaster', minStars: 185 },
]);

const WORLD_BADGE_TIERS = Object.freeze([
    { id: 'bronze', ratio: 0.25 },
    { id: 'silver', ratio: 0.5 },
    { id: 'gold', ratio: 0.75 },
    { id: 'legend', ratio: 0.9 },
]);

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;

function asDate(value) {    const date = value instanceof Date ? value : new Date(value ?? '');
    if (!Number.isFinite(+date)) return null;
    return date;
}

/** `YYYY-MM-DD` in the game timezone, matching the streak key in apps/web/src/domain/engagement.mjs. */
function dayKeyOf(value) {
    const date = asDate(value);
    if (!date) return null;
    const parts = {};
    for (const part of partsFormatter.formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function utcOrdinals(value) {
    const date = asDate(value);
    if (!date) return null;
    const parts = {};
    for (const part of partsFormatter.formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = Number(part.value);
    }
    return { year: parts.year, ordinal: Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS) };
}

/** ISO-8601 week key (`YYYY-Www`) computed on the Vietnam calendar day, not UTC. */
function weekKeyOf(value) {
    const stamp = utcOrdinals(value);
    if (!stamp) return null;
    // Epoch day 0 is a Thursday, so weekday 0 = Monday. The ISO year belongs to the week's
    // Thursday: 2025-12-31 already sits in 2026-W01 because its Thursday is New Year's Day.
    const thursdayOf = (ordinal) => ordinal + 3 - mod(ordinal + 3, 7);
    const thursday = thursdayOf(stamp.ordinal);
    const isoYear = new Date(thursday * DAY_MS).getUTCFullYear();
    const week1Thursday = thursdayOf(Math.floor(Date.UTC(isoYear, 0, 4) / DAY_MS));
    return `${isoYear}-W${String(Math.floor((thursday - week1Thursday) / 7) + 1).padStart(2, '0')}`;
}

/**
 * Opening a solution-tier hint caps a level at one star. The cap is a projection rule, never
 * a rewrite of the engine verdict, so re-running the same topology still reports three stars.
 */
function effectiveStars(engineStars, hintTiers = []) {
    const stars = Number.isSafeInteger(engineStars) ? Math.max(0, Math.min(3, engineStars)) : 0;
    if (hintTiers.includes(SOLUTION_HINT_TIER)) return Math.min(stars, SOLUTION_TIER_STAR_CAP);
    return stars;
}

function titleRankOf(totalStars) {
    let rank = TITLE_RANKS[0];
    for (const candidate of TITLE_RANKS) if (totalStars >= candidate.minStars) rank = candidate;
    return rank;
}

/** Rank progress toward the next title; pure and deterministic for both API and UI. */
function rankProgressOf(totalStars) {
    const stars = Number.isFinite(Number(totalStars)) ? Math.max(0, Math.floor(Number(totalStars))) : 0;
    const rank = titleRankOf(stars);
    const index = TITLE_RANKS.findIndex((candidate) => candidate.id === rank.id);
    const next = TITLE_RANKS[index + 1] || null;
    if (!next) {
        return {
            rank: rank.id,
            minStars: rank.minStars,
            nextRank: null,
            nextMinStars: null,
            starsToNext: 0,
            percent: 100,
        };
    }
    const span = next.minStars - rank.minStars;
    const into = Math.max(0, Math.min(span, stars - rank.minStars));
    return {
        rank: rank.id,
        minStars: rank.minStars,
        nextRank: next.id,
        nextMinStars: next.minStars,
        starsToNext: Math.max(0, next.minStars - stars),
        percent: Math.round((into / span) * 100),
    };
}

function perWorldTotals(campaign, bestStarsByLevel) {
    const totals = {};
    for (const level of campaign.levels) {
        const bucket = totals[level.worldId] || (totals[level.worldId] = { earned: 0, possible: 0, cleared: 0, levels: 0 });
        const awarded = effectiveStars(bestStarsByLevel[level.levelId] || 0, bestStarsByLevel[`${level.levelId}:hints`] || []);
        bucket.levels += 1;
        bucket.possible += 3;
        if (awarded > 0) bucket.cleared += 1;
        bucket.earned += awarded;
    }
    return totals;
}

/**
 * A world opens once the player holds 70% of the stars available in the worlds before it.
 * An already-opened world never re-locks, and the first world is always open.
 */
function worldUnlocked(campaign, totals, worldId, previouslyUnlocked = []) {
    const index = campaign.worlds.findIndex((world) => world.id === worldId);
    if (index <= 0) return true;
    if (previouslyUnlocked.includes(worldId)) return true;
    const target = campaign.worlds[index];
    let earned = 0;
    let possible = 0;
    for (const world of campaign.worlds.slice(0, index)) {
        // A campaign pillar gates itself: stars earned on design patterns must not decide
        // whether the next system-design world opens, and the other way round.
        if (target?.pillar && world.pillar && world.pillar !== target.pillar) continue;
        earned += totals[world.id]?.earned || 0;
        possible += world.maxStars || totals[world.id]?.possible || 0;
    }
    if (!possible) return true;
    return earned >= Math.ceil(possible * WORLD_UNLOCK_RATIO);
}

function badgesOf(campaign, totals, stats = {}) {
    const badges = [];
    for (const world of campaign.worlds) {
        const earned = totals[world.id]?.earned || 0;
        const max = world.maxStars || totals[world.id]?.possible || 0;
        if (!max) continue;
        for (const tier of WORLD_BADGE_TIERS) {
            if (earned >= Math.ceil(max * tier.ratio)) badges.push({ kind: 'world', worldId: world.id, tier: tier.id });
        }
        if (stats.bossClearedWorlds?.includes(world.id)) badges.push({ kind: 'boss', worldId: world.id });
    }
    for (const [topic, count] of Object.entries(stats.topicAcCounts || {})) {
        if (count >= 5) badges.push({ kind: 'topic', topic, tier: count >= 15 ? 'gold' : 'bronze' });
    }
    return badges;
}

/** Weekly points: stars awarded on levels cleared during the Vietnam-time week, plus a boss bonus. */
function weeklyPointsOf(records, now = new Date()) {
    const week = weekKeyOf(now);
    const counted = new Set();
    let points = 0;
    for (const record of records) {
        if (record.weekKey !== week) continue;
        if (!record.levelId || !record.stars) continue;
        const key = `${record.levelId}:${record.uid}`;
        if (counted.has(key)) continue;
        counted.add(key);
        points += record.stars * WEEKLY_POINTS_PER_STAR + (record.isBoss ? WEEKLY_POINTS_BOSS_BONUS : 0);
    }
    return points;
}

/** Where the player is on the map, and which level the most players are currently stuck on. */
function mapPosition(campaign, bestStarsByLevel) {
    let position = null;
    for (const level of campaign.levels) {
        if (!effectiveStars(bestStarsByLevel[level.levelId] || 0, bestStarsByLevel[`${level.levelId}:hints`] || [])) {
            position = { levelId: level.levelId, worldId: level.worldId, chapterId: level.chapterId };
            break;
        }
    }
    return position || { levelId: campaign.levels[campaign.levels.length - 1]?.levelId || null, last: true };
}

module.exports = {
    TIMEZONE,
    WORLD_UNLOCK_RATIO,
    SOLUTION_HINT_TIER,
    SOLUTION_TIER_STAR_CAP,
    TITLE_RANKS,
    WORLD_BADGE_TIERS,
    dayKeyOf,
    weekKeyOf,
    effectiveStars,
    titleRankOf,
    rankProgressOf,
    perWorldTotals,
    worldUnlocked,
    badgesOf,
    weeklyPointsOf,
    mapPosition,
};

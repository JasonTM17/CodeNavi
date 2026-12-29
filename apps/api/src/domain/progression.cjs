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

const HINT_TIER_ORDER = Object.freeze(['nudge', 'diagram', 'solution']);

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

const offsetFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    timeZoneName: 'longOffset',
});

const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;

function timezoneOffsetMs(value) {
    const part = offsetFormatter.formatToParts(value).find((entry) => entry.type === 'timeZoneName');
    const match = part ? /GMT([+-])(\d{2}):(\d{2})/.exec(part.value) : null;
    if (!match) return 7 * 3600000;
    const sign = match[1] === '-' ? -1 : 1;
    return sign * (Number(match[2]) * 60 + Number(match[3])) * 60000;
}

// Epoch day 0 is a Thursday, so weekday 0 = Monday. The ISO year belongs to the week's Thursday.
function thursdayOrdinalOf(ordinal) {
    return ordinal + 3 - mod(ordinal + 3, 7);
}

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
    // 2025-12-31 already sits in 2026-W01 because its Thursday is New Year's Day.
    const thursday = thursdayOrdinalOf(stamp.ordinal);
    const isoYear = new Date(thursday * DAY_MS).getUTCFullYear();
    const week1Thursday = thursdayOrdinalOf(Math.floor(Date.UTC(isoYear, 0, 4) / DAY_MS));
    return `${isoYear}-W${String(Math.floor((thursday - week1Thursday) / 7) + 1).padStart(2, '0')}`;
}

/** Half-open UTC instant window `[start, end)` of the Vietnam ISO week containing `value`. */
function weekWindowOf(value) {
    const stamp = utcOrdinals(value);
    if (!stamp) return null;
    const mondayOrdinal = thursdayOrdinalOf(stamp.ordinal) - 3;
    const firstGuess = mondayOrdinal * DAY_MS - timezoneOffsetMs(new Date(value));
    const startMs = mondayOrdinal * DAY_MS - timezoneOffsetMs(new Date(firstGuess));
    return {
        weekKey: weekKeyOf(value),
        start: new Date(startMs),
        end: new Date(startMs + 7 * DAY_MS),
    };
}

/**
 * Opening a solution-tier hint caps a level at one star. The cap is a projection rule, never
 * a rewrite of the engine verdict, so re-running the same topology still reports three stars.
 */
function solutionHintStarCapOf(campaign) {
    const cap = campaign?.rules?.solutionHintStarCap;
    return Number.isSafeInteger(cap) && cap >= 0 && cap <= 3 ? cap : SOLUTION_TIER_STAR_CAP;
}

function effectiveStarsFor(campaign, engineStars, hintTiers = []) {
    const stars = Number.isSafeInteger(engineStars) ? Math.max(0, Math.min(3, engineStars)) : 0;
    if (hintTiers.includes(SOLUTION_HINT_TIER)) return Math.min(stars, solutionHintStarCapOf(campaign));
    return stars;
}

function effectiveStars(engineStars, hintTiers = []) {
    return effectiveStarsFor(null, engineStars, hintTiers);
}

function worldUnlockRatioOf(campaign) {
    const ratio = Number(campaign?.rules?.worldUnlockStarRatio);
    return Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : WORLD_UNLOCK_RATIO;
}

function dailyRunQuotaOf(campaign) {
    const quota = Number(campaign?.rules?.dailyRunQuota);
    return Number.isSafeInteger(quota) && quota >= 1 ? quota : 100;
}

function titleRankOf(totalStars) {
    let rank = TITLE_RANKS[0];
    for (const candidate of TITLE_RANKS) if (totalStars >= candidate.minStars) rank = candidate;
    return rank;
}

function perWorldTotals(campaign, bestStarsByLevel) {
    const totals = {};
    for (const level of campaign.levels) {
        const bucket = totals[level.worldId] || (totals[level.worldId] = { earned: 0, possible: 0, cleared: 0, levels: 0 });
        const awarded = effectiveStarsFor(campaign, bestStarsByLevel[level.levelId] || 0, bestStarsByLevel[`${level.levelId}:hints`] || []);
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
    return earned >= Math.ceil(possible * worldUnlockRatioOf(campaign));
}

function recordStarsOf(record) {
    if (Number.isSafeInteger(record?.stars)) return record.stars;
    if (Number.isSafeInteger(record?.codenavi?.stars)) return record.codenavi.stars;
    return 0;
}

/** Rebuilds the best-stars map as it stood at instant `at` from append-only records and hint timestamps. */
function bestStarsAsOf(records, hintRows, at) {
    const atMs = at instanceof Date ? at.getTime() : new Date(at).getTime();
    const out = {};
    for (const record of records || []) {
        const levelId = record?.levelId !== undefined && record?.levelId !== null
            ? String(record.levelId)
            : String(record?.pid ?? '');
        if (!levelId || levelId === 'undefined') continue;
        const rawCreated = record.createdAt ?? record.codenavi?.createdAt;
        const createdMs = rawCreated ? new Date(rawCreated).getTime() : null;
        if (createdMs !== null && Number.isFinite(createdMs) && createdMs > atMs) continue;
        const stars = recordStarsOf(record);
        if (stars > (out[levelId] || 0)) out[levelId] = stars;
    }
    for (const hint of hintRows || []) {
        const levelId = String(hint?.levelId ?? '');
        if (!levelId || !HINT_TIER_ORDER.includes(hint.tier)) continue;
        const openedMs = hint.openedAt ? new Date(hint.openedAt).getTime() : null;
        if (openedMs !== null && Number.isFinite(openedMs) && openedMs > atMs) continue;
        const key = `${levelId}:hints`;
        const tiers = out[key] || [];
        if (!tiers.includes(hint.tier)) {
            tiers.push(hint.tier);
            tiers.sort((a, b) => HINT_TIER_ORDER.indexOf(a) - HINT_TIER_ORDER.indexOf(b));
        }
        out[key] = tiers;
    }
    return out;
}

/**
 * Every world open at `now` plus every world that was ever open before a solution-hint star
 * drop. Effective stars only decrease at solution-hint `openedAt` instants, so sampling `now`,
 * `openedAt` and `openedAt - 1` visits a point in every constant segment of earned stars(t)
 * and therefore finds the exact never-relock set without any stored progress counter.
 */
function unlockedWorldIds(campaign, records, hintRows, now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const candidates = new Set([nowMs]);
    for (const hint of hintRows || []) {
        if (hint?.tier !== SOLUTION_HINT_TIER) continue;
        const openedMs = hint.openedAt ? new Date(hint.openedAt).getTime() : NaN;
        if (!Number.isFinite(openedMs) || openedMs > nowMs) continue;
        candidates.add(openedMs);
        candidates.add(openedMs - 1);
    }
    const times = [...candidates].filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
    const unlocked = new Set();
    for (const t of times) {
        const best = bestStarsAsOf(records, hintRows, new Date(t));
        const totals = perWorldTotals(campaign, best);
        const prior = [...unlocked];
        for (const world of campaign.worlds) {
            if (!unlocked.has(world.id) && worldUnlocked(campaign, totals, world.id, prior)) {
                unlocked.add(world.id);
            }
        }
    }
    return campaign.worlds.filter((world) => unlocked.has(world.id)).map((world) => world.id);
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

function bossAndTopicStats(campaign, bestStarsByLevel) {
    const bossClearedWorlds = [];
    for (const world of campaign.worlds) {
        const bosses = campaign.levels.filter((level) => level.worldId === world.id && level.isBoss);
        if (!bosses.length) continue;
        const cleared = bosses.every((level) => effectiveStarsFor(
            campaign,
            bestStarsByLevel[level.levelId] || 0,
            bestStarsByLevel[`${level.levelId}:hints`] || [],
        ) > 0);
        if (cleared) bossClearedWorlds.push(world.id);
    }
    const topicAcCounts = Object.create(null);
    for (const level of campaign.levels) {
        const awarded = effectiveStarsFor(
            campaign,
            bestStarsByLevel[level.levelId] || 0,
            bestStarsByLevel[`${level.levelId}:hints`] || [],
        );
        if (awarded <= 0 || !Array.isArray(level.topics)) continue;
        for (const topic of new Set(level.topics.filter((tag) => typeof tag === 'string' && tag.length > 0))) {
            topicAcCounts[topic] = (topicAcCounts[topic] || 0) + 1;
        }
    }
    return { bossClearedWorlds, topicAcCounts: { ...topicAcCounts } };
}

function rankProgressOf(totalStars) {
    const stars = Number.isFinite(totalStars) && totalStars > 0 ? Math.floor(totalStars) : 0;
    const rank = titleRankOf(stars);
    const index = TITLE_RANKS.findIndex((candidate) => candidate.id === rank.id);
    const next = TITLE_RANKS[index + 1] || null;
    return {
        rankId: rank.id,
        currentMinStars: rank.minStars,
        nextRankId: next ? next.id : null,
        nextRankMinStars: next ? next.minStars : null,
        starsToNextRank: next ? Math.max(0, next.minStars - stars) : 0,
    };
}

function weeklySummaryForGroup(records, week) {
    const bestByLevel = new Map();
    for (const record of records || []) {
        if (record?.weekKey !== week || !record.levelId) continue;
        const stars = Number.isSafeInteger(record.stars) ? record.stars : 0;
        if (stars <= 0) continue;
        const key = String(record.levelId);
        const prev = bestByLevel.get(key);
        if (!prev) bestByLevel.set(key, { stars, isBoss: record.isBoss === true });
        else {
            prev.stars = Math.max(prev.stars, stars);
            prev.isBoss = prev.isBoss || record.isBoss === true;
        }
    }
    let points = 0;
    let bossClears = 0;
    for (const entry of bestByLevel.values()) {
        points += entry.stars * WEEKLY_POINTS_PER_STAR + (entry.isBoss ? WEEKLY_POINTS_BOSS_BONUS : 0);
        if (entry.isBoss) bossClears += 1;
    }
    return { points, clearedLevels: bestByLevel.size, bossClears };
}

/** Weekly points: each level counted once per account per week at its best in-week stars, plus boss bonus. */
function weeklyPointsOf(records, now = new Date()) {
    const week = weekKeyOf(now);
    const byUid = new Map();
    for (const record of records || []) {
        if (!record || record.weekKey !== week) continue;
        const key = record.uid === undefined ? '' : String(record.uid);
        const list = byUid.get(key) || [];
        list.push(record);
        byUid.set(key, list);
    }
    let total = 0;
    for (const list of byUid.values()) total += weeklySummaryForGroup(list, week).points;
    return total;
}

function weeklyBoardOf(records, now = new Date(), options = {}) {
    const week = weekKeyOf(now);
    const rawLimit = Number.isSafeInteger(options.limit) && options.limit >= 1 ? options.limit : 50;
    const limit = Math.min(1000, rawLimit);
    const byUid = new Map();
    for (const record of records || []) {
        if (!record || record.uid === undefined || record.uid === null) continue;
        const key = String(record.uid);
        const list = byUid.get(key) || [];
        list.push(record);
        byUid.set(key, list);
    }
    const ranked = [];
    for (const list of byUid.values()) {
        const summary = weeklySummaryForGroup(list, week);
        if (summary.points <= 0) continue;
        ranked.push({ uid: list[0].uid, ...summary });
    }
    ranked.sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (typeof a.uid === 'number' && typeof b.uid === 'number') return a.uid - b.uid;
        return String(a.uid) < String(b.uid) ? -1 : String(a.uid) > String(b.uid) ? 1 : 0;
    });
    const entries = ranked.map((entry) => ({ ...entry, rank: 0 }));
    for (let index = 0; index < entries.length; index += 1) {
        entries[index].rank = index > 0 && entries[index].points === entries[index - 1].points
            ? entries[index - 1].rank
            : index + 1;
    }
    const viewerUid = options.viewerUid;
    const viewer = viewerUid === undefined || viewerUid === null
        ? null
        : entries.find((entry) => entry.uid === viewerUid) || null;
    return {
        weekKey: week,
        totalPlayers: entries.length,
        entries: entries.slice(0, limit).map((entry) => ({ ...entry })),
        viewer: viewer ? { ...viewer } : null,
    };
}

/** Where the player is on the map, and which level the most players are currently stuck on. */
function mapPosition(campaign, bestStarsByLevel) {
    let position = null;
    for (const level of campaign.levels) {
        if (!effectiveStarsFor(campaign, bestStarsByLevel[level.levelId] || 0, bestStarsByLevel[`${level.levelId}:hints`] || [])) {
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
    weekWindowOf,
    effectiveStars,
    effectiveStarsFor,
    solutionHintStarCapOf,
    worldUnlockRatioOf,
    dailyRunQuotaOf,
    titleRankOf,
    rankProgressOf,
    perWorldTotals,
    worldUnlocked,
    bestStarsAsOf,
    unlockedWorldIds,
    bossAndTopicStats,
    badgesOf,
    weeklyPointsOf,
    weeklyBoardOf,
    mapPosition,
};

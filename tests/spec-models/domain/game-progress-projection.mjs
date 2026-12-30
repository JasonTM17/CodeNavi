/**
 * Phase 39 pure game-progress projection and quota ledger model.
 *
 * Browser-safe ESM module: no DOM globals, no imports, no clock reads, no I/O.
 * It rebuilds stars, unlocks and daily run quota deterministically from an
 * append-only source event log:
 *  - every event carries a source id (`sourceId` for results/hints,
 *    `operationRef` for run ledger events) and a `ruleVersion`;
 *  - result events are keyed by `(sourceId, revision)`: a higher revision for
 *    the same source replaces the old contribution instead of adding to it;
 *  - exact duplicate `eventId`s are ignored, so replaying the log twice yields
 *    the same projection without doubling rewards;
 *  - the quota day key is always computed in Asia/Ho_Chi_Minh;
 *  - levels are keyed by level id, never by content digest, so two levels with
 *    identical content keep independent stars and quota units;
 *  - a failing or non-AC result on one level never changes another level.
 */

export const GAME_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const MODEL_RULE_VERSION = 'game-rules-v1';
export const WORLD_UNLOCK_RATIO = 0.7;
export const SOLUTION_HINT_TIER = 'solution';
export const SOLUTION_STAR_CAP = 1;
export const DAILY_RUN_QUOTA = 100;
export const HINT_TIER_ORDER = Object.freeze(['nudge', 'diagram', 'solution']);
export const VERDICTS = Object.freeze(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE']);

export const TITLE_RANKS = Object.freeze([
    { id: 'bronze', minStars: 0 },
    { id: 'silver', minStars: 20 },
    { id: 'gold', minStars: 45 },
    { id: 'platinum', minStars: 75 },
    { id: 'diamond', minStars: 110 },
    { id: 'master', minStars: 150 },
    { id: 'grandmaster', minStars: 185 },
]);

const MAX_ID_LENGTH = 128;
const MAX_CONTENT_DIGEST_LENGTH = 128;
const MAX_EVENTS = 100000;

function fail(code, details = null) {
    const error = new Error(code);
    error.code = code;
    if (details) Object.assign(error, details);
    return error;
}

function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function nonEmptyId(value, field, code) {
    if (typeof value !== 'string') throw fail(code, { field });
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_ID_LENGTH) throw fail(code, { field });
    return trimmed;
}

function positiveInt(value, field, code, fallback) {
    if (value === undefined && fallback !== undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 1) throw fail(code, { field });
    return value;
}

function asDate(value) {
    const date = value instanceof Date ? value : new Date(value ?? '');
    return Number.isFinite(+date) ? date : null;
}

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: GAME_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

/** `YYYY-MM-DD` calendar day in Asia/Ho_Chi_Minh; null for invalid instants. */
export function dayKeyOf(value) {
    const date = asDate(value);
    if (!date) return null;
    const parts = {};
    for (const part of partsFormatter.formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function looksLikeDayKey(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function normalizeRules(rules, ruleVersionOption) {
    const raw = rules === undefined || rules === null ? {} : rules;
    if (!plain(raw)) throw fail('INVALID_RULES');
    if (raw.timezone !== undefined && raw.timezone !== GAME_TIMEZONE) {
        throw fail('UNSUPPORTED_TIMEZONE', { timezone: raw.timezone });
    }
    const ratio =
        Number.isFinite(raw.worldUnlockStarRatio) && raw.worldUnlockStarRatio > 0 && raw.worldUnlockStarRatio <= 1
            ? raw.worldUnlockStarRatio
            : WORLD_UNLOCK_RATIO;
    const quota = Number.isSafeInteger(raw.dailyRunQuota) && raw.dailyRunQuota >= 1 ? raw.dailyRunQuota : DAILY_RUN_QUOTA;
    const cap =
        Number.isSafeInteger(raw.solutionHintStarCap) && raw.solutionHintStarCap >= 0 && raw.solutionHintStarCap <= 3
            ? raw.solutionHintStarCap
            : SOLUTION_STAR_CAP;
    const versionInput = ruleVersionOption !== undefined ? ruleVersionOption : raw.ruleVersion;
    const ruleVersion =
        versionInput === undefined
            ? MODEL_RULE_VERSION
            : nonEmptyId(versionInput, 'ruleVersion', 'INVALID_RULE_VERSION');
    return Object.freeze({
        timezone: GAME_TIMEZONE,
        worldUnlockStarRatio: ratio,
        dailyRunQuota: quota,
        solutionHintStarCap: cap,
        ruleVersion,
    });
}

export function normalizeCampaign(campaign) {
    if (!plain(campaign) || !Array.isArray(campaign.worlds) || !Array.isArray(campaign.levels)) {
        throw fail('INVALID_CAMPAIGN');
    }
    const worlds = campaign.worlds.map((world) => {
        if (!plain(world)) throw fail('INVALID_WORLD');
        const id = nonEmptyId(world.id, 'world.id', 'INVALID_WORLD');
        const maxStars = Number.isSafeInteger(world.maxStars) && world.maxStars > 0 ? world.maxStars : 0;
        if (!maxStars) throw fail('INVALID_WORLD', { field: 'world.maxStars' });
        return Object.freeze({
            id,
            pillar: typeof world.pillar === 'string' && world.pillar.trim() ? world.pillar.trim() : null,
            maxStars,
        });
    });
    const worldIds = new Set(worlds.map((world) => world.id));
    if (worldIds.size !== worlds.length) throw fail('DUPLICATE_WORLD');
    const seenLevels = new Set();
    const levels = campaign.levels.map((level) => {
        if (!plain(level)) throw fail('INVALID_LEVEL');
        const levelId = nonEmptyId(String(level.levelId ?? ''), 'level.levelId', 'INVALID_LEVEL');
        if (seenLevels.has(levelId)) throw fail('DUPLICATE_LEVEL', { levelId });
        seenLevels.add(levelId);
        const worldId = nonEmptyId(String(level.worldId ?? ''), 'level.worldId', 'INVALID_LEVEL');
        if (!worldIds.has(worldId)) throw fail('UNKNOWN_WORLD', { levelId, worldId });
        const contentDigest =
            level.contentDigest === undefined
                ? null
                : nonEmptyId(level.contentDigest, 'level.contentDigest', 'INVALID_LEVEL');
        return Object.freeze({
            levelId,
            worldId,
            chapterId: typeof level.chapterId === 'string' ? level.chapterId : '',
            isBoss: level.isBoss === true,
            pillar: typeof level.pillar === 'string' && level.pillar.trim() ? level.pillar.trim() : null,
            contentDigest,
        });
    });
    return Object.freeze({ worlds: Object.freeze(worlds), levels: Object.freeze(levels) });
}

export function effectiveStarsFor(rules, engineStars, hintTiers = []) {
    const normalized = normalizeRules(rules);
    const stars = Number.isSafeInteger(engineStars) ? Math.max(0, Math.min(3, engineStars)) : 0;
    if (Array.isArray(hintTiers) && hintTiers.includes(SOLUTION_HINT_TIER)) {
        return Math.min(stars, normalized.solutionHintStarCap);
    }
    return stars;
}

export function titleRankOf(totalStars) {
    let rank = TITLE_RANKS[0];
    for (const candidate of TITLE_RANKS) {
        if (totalStars >= candidate.minStars) rank = candidate;
    }
    return { id: rank.id, minStars: rank.minStars };
}

function canonicalStringify(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`;
    if (value && typeof value === 'object') {
        const keys = Object.keys(value).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export function stableStringify(value) {
    return canonicalStringify(value);
}

function eventPayloadFingerprint(event) {
    const copy = { ...event };
    delete copy.eventId;
    return canonicalStringify(copy);
}

function normalizeEvent(raw, campaign, rules) {
    if (!plain(raw)) throw fail('INVALID_EVENT');
    if (raw.kind !== 'result' && raw.kind !== 'hint' && raw.kind !== 'run') throw fail('INVALID_EVENT_KIND');
    const eventId = nonEmptyId(raw.eventId, 'eventId', 'INVALID_EVENT_ID');
    const ruleVersion = nonEmptyId(raw.ruleVersion, 'ruleVersion', 'INVALID_RULE_VERSION');
    if (ruleVersion !== rules.ruleVersion) {
        throw fail('RULE_VERSION_MISMATCH', { eventId, expected: rules.ruleVersion, received: ruleVersion });
    }
    const date = asDate(raw.occurredAt);
    if (!date) throw fail('INVALID_EVENT_TIME', { eventId });
    const occurredAtMs = date.getTime();
    const occurredAt = new Date(occurredAtMs).toISOString();
    const levelIdOf = (value) => {
        const levelId = nonEmptyId(String(value ?? ''), 'levelId', 'INVALID_EVENT');
        if (!campaign.levels.some((level) => level.levelId === levelId)) {
            throw fail('UNKNOWN_LEVEL', { levelId });
        }
        return levelId;
    };
    if (raw.kind === 'result') {
        const sourceId = nonEmptyId(raw.sourceId, 'sourceId', 'INVALID_SOURCE_ID');
        const levelId = levelIdOf(raw.levelId);
        if (!VERDICTS.includes(raw.verdict)) throw fail('INVALID_VERDICT', { verdict: raw.verdict });
        if (!Number.isSafeInteger(raw.engineStars) || raw.engineStars < 0 || raw.engineStars > 3) {
            throw fail('INVALID_ENGINE_STARS', { engineStars: raw.engineStars });
        }
        if (raw.verdict !== 'AC' && raw.engineStars !== 0) {
            throw fail('NON_AC_STARS_FORBIDDEN', { sourceId, verdict: raw.verdict });
        }
        const revision = positiveInt(raw.revision, 'revision', 'INVALID_REVISION', 1);
        const contentDigest =
            raw.contentDigest === undefined || raw.contentDigest === null
                ? null
                : nonEmptyId(raw.contentDigest, 'contentDigest', 'INVALID_CONTENT_DIGEST');
        return {
            kind: 'result',
            eventId,
            sourceId,
            levelId,
            verdict: raw.verdict,
            engineStars: raw.engineStars,
            revision,
            contentDigest,
            occurredAt,
            occurredAtMs,
            ruleVersion,
        };
    }
    if (raw.kind === 'hint') {
        const sourceId = nonEmptyId(raw.sourceId, 'sourceId', 'INVALID_SOURCE_ID');
        const levelId = levelIdOf(raw.levelId);
        if (!HINT_TIER_ORDER.includes(raw.tier)) throw fail('INVALID_HINT_TIER', { tier: raw.tier });
        return {
            kind: 'hint',
            eventId,
            sourceId,
            levelId,
            tier: raw.tier,
            occurredAt,
            occurredAtMs,
            ruleVersion,
        };
    }
    const operationRef = nonEmptyId(raw.operationRef, 'operationRef', 'INVALID_OPERATION_REF');
    if (!['reserve', 'commit', 'release', 'reject'].includes(raw.action)) throw fail('INVALID_RUN_ACTION');
    const levelId = levelIdOf(raw.levelId);
    const designDigest =
        raw.designDigest === undefined && raw.action === 'reject'
            ? null
            : nonEmptyId(raw.designDigest, 'designDigest', 'INVALID_DESIGN_DIGEST');
    let dayKey = dayKeyOf(occurredAtMs);
    if (raw.dayKey !== undefined) {
        if (!looksLikeDayKey(raw.dayKey)) throw fail('INVALID_DAY_KEY');
        if (raw.dayKey !== dayKey) throw fail('DAY_KEY_MISMATCH', { expected: dayKey, received: raw.dayKey });
    }
    return {
        kind: 'run',
        eventId,
        operationRef,
        levelId,
        designDigest,
        action: raw.action,
        dayKey,
        occurredAt,
        occurredAtMs,
        ruleVersion,
    };
}

function eventSortKey(event) {
    const kindOrder = event.kind === 'result' ? 1 : event.kind === 'hint' ? 2 : 3;
    const sourceKey =
        event.kind === 'run' ? event.operationRef : event.sourceId;
    return `${String(event.occurredAtMs).padStart(16, '0')}|${kindOrder}|${sourceKey}|${String(event.revision ?? 0).padStart(6, '0')}|${event.eventId}`;
}

export function sortEventsCanonically(events) {
    return [...events].sort((left, right) => {
        const a = eventSortKey(left);
        const b = eventSortKey(right);
        return a < b ? -1 : a > b ? 1 : 0;
    });
}

function perWorldTotals(campaign, rules, bestStarsByLevel, hintTiersByLevel) {
    const totals = {};
    for (const level of campaign.levels) {
        const bucket = totals[level.worldId] || (totals[level.worldId] = { earned: 0, possible: 0, cleared: 0, levels: 0 });
        const awarded = effectiveStarsFor(
            rules,
            bestStarsByLevel[level.levelId] || 0,
            hintTiersByLevel[level.levelId] || [],
        );
        bucket.levels += 1;
        bucket.possible += 3;
        if (awarded > 0) bucket.cleared += 1;
        bucket.earned += awarded;
    }
    return totals;
}

function worldUnlocked(campaign, totals, worldId, previouslyUnlocked, rules) {
    const index = campaign.worlds.findIndex((world) => world.id === worldId);
    if (index <= 0) return true;
    if (previouslyUnlocked.includes(worldId)) return true;
    const target = campaign.worlds[index];
    let earned = 0;
    let possible = 0;
    for (const world of campaign.worlds.slice(0, index)) {
        if (target?.pillar && world.pillar && world.pillar !== target.pillar) continue;
        earned += totals[world.id]?.earned || 0;
        possible += world.maxStars || totals[world.id]?.possible || 0;
    }
    if (!possible) return true;
    return earned >= Math.ceil(possible * rules.worldUnlockStarRatio);
}

function unlockedWorldsAt(campaign, rules, bestStarsByLevel, hintTiersByLevel, previouslyUnlocked) {
    const totals = perWorldTotals(campaign, rules, bestStarsByLevel, hintTiersByLevel);
    const unlocked = new Set(previouslyUnlocked);
    for (const world of campaign.worlds) {
        if (!unlocked.has(world.id) && worldUnlocked(campaign, totals, world.id, [...unlocked], rules)) {
            unlocked.add(world.id);
        }
    }
    return unlocked;
}

function buildQuotaProjection(events, campaign, rules) {
    const levels = new Map(campaign.levels.map((level) => [level.levelId, level]));
    const units = new Map();
    const operationPayloads = new Map();
    let rejectedCount = 0;
    const sorted = sortEventsCanonically(events.filter((event) => event.kind === 'run'));
    for (const event of sorted) {
        if (event.action === 'reject') {
            rejectedCount += 1;
            continue;
        }
        const level = levels.get(event.levelId);
        if (!level) throw fail('UNKNOWN_LEVEL', { levelId: event.levelId });
        const unitKey = `${event.dayKey}|${event.levelId}|${event.designDigest}`;
        const payload = unitKey;
        const known = operationPayloads.get(event.operationRef);
        if (known !== undefined && known !== payload) {
            throw fail('OPERATION_REF_CONFLICT', { operationRef: event.operationRef });
        }
        operationPayloads.set(event.operationRef, payload);
        let unit = units.get(unitKey);
        if (!unit) {
            unit = {
                dayKey: event.dayKey,
                levelId: event.levelId,
                designDigest: event.designDigest,
                refs: new Set(),
                settled: false,
                operations: new Set(),
            };
            units.set(unitKey, unit);
        }
        unit.operations.add(event.operationRef);
        if (event.action === 'reserve') {
            unit.refs.add(event.operationRef);
        } else if (event.action === 'commit') {
            unit.refs.delete(event.operationRef);
            unit.settled = true;
        } else if (event.action === 'release') {
            unit.refs.delete(event.operationRef);
            if (unit.refs.size === 0 && !unit.settled) units.delete(unitKey);
        }
    }
    const daysMap = new Map();
    let totalCountedUnits = 0;
    for (const unit of units.values()) {
        const counted = unit.settled || unit.refs.size > 0;
        if (!counted) continue;
        totalCountedUnits += 1;
        const bucket = daysMap.get(unit.dayKey) || [];
        bucket.push({
            dayKey: unit.dayKey,
            levelId: unit.levelId,
            designDigest: unit.designDigest,
            settled: unit.settled,
            refs: unit.refs.size,
            operations: [...unit.operations].sort(),
        });
        daysMap.set(unit.dayKey, bucket);
    }
    const days = [...daysMap.keys()].sort().map((dayKey) => {
        const unitList = daysMap.get(dayKey).sort((a, b) => {
            const ka = `${a.levelId}|${a.designDigest}`;
            const kb = `${b.levelId}|${b.designDigest}`;
            return ka < kb ? -1 : ka > kb ? 1 : 0;
        });
        const used = unitList.length;
        return {
            dayKey,
            used,
            limit: rules.dailyRunQuota,
            withinLimit: used <= rules.dailyRunQuota,
            units: unitList,
        };
    });
    return {
        totalCountedUnits,
        rejectedEvents: rejectedCount,
        days,
        usedForDay(dayKey) {
            return days.find((entry) => entry.dayKey === dayKey)?.used ?? 0;
        },
    };
}

function buildProgressProjection(events, campaign, rules) {
    const sorted = sortEventsCanonically(events);
    const hintTiersByLevel = {};
    const latestResultBySource = new Map();
    const bestEngineByLevel = {};
    const levelById = new Map(campaign.levels.map((level) => [level.levelId, level]));
    const starChanges = [];

    const recomputeTotals = () => {
        const totals = perWorldTotals(campaign, rules, bestEngineByLevel, hintTiersByLevel);
        return Object.values(totals).reduce((sum, bucket) => sum + bucket.earned, 0);
    };
    const levelStars = (levelId) => {
        const level = levelById.get(levelId);
        if (!level) return 0;
        return effectiveStarsFor(rules, bestEngineByLevel[levelId] || 0, hintTiersByLevel[levelId] || []);
    };
    const bestForLevel = (levelId) => {
        let best = 0;
        for (const event of latestResultBySource.values()) {
            if (event.levelId === levelId && event.engineStars > best) best = event.engineStars;
        }
        return best;
    };

    let unlocked = new Set();
    let totalStars = 0;
    for (const event of sorted) {
        if (event.kind === 'result') {
            const level = levelById.get(event.levelId);
            if (!level) throw fail('UNKNOWN_LEVEL', { levelId: event.levelId });
            const totalBefore = recomputeTotals();
            const starsBefore = levelStars(event.levelId);
            const previous = latestResultBySource.get(event.sourceId);
            if (previous && previous.levelId !== event.levelId) {
                throw fail('SOURCE_LEVEL_MISMATCH', { sourceId: event.sourceId });
            }
            latestResultBySource.set(event.sourceId, event);
            bestEngineByLevel[event.levelId] = bestForLevel(event.levelId);
            const starsAfter = levelStars(event.levelId);
            const totalAfter = recomputeTotals();
            starChanges.push({
                kind: 'result',
                sourceId: event.sourceId,
                levelId: event.levelId,
                revision: event.revision,
                verdict: event.verdict,
                engineStars: event.engineStars,
                levelStarsBefore: starsBefore,
                levelStarsAfter: starsAfter,
                totalStarsBefore: totalBefore,
                totalStarsAfter: totalAfter,
                ruleVersion: event.ruleVersion,
            });
            unlocked = unlockedWorldsAt(campaign, rules, bestEngineByLevel, hintTiersByLevel, unlocked);
        } else if (event.kind === 'hint') {
            const tiers = hintTiersByLevel[event.levelId] || [];
            if (!tiers.includes(event.tier)) {
                const totalBefore = recomputeTotals();
                const starsBefore = levelStars(event.levelId);
                const next = [...tiers, event.tier].sort(
                    (a, b) => HINT_TIER_ORDER.indexOf(a) - HINT_TIER_ORDER.indexOf(b),
                );
                hintTiersByLevel[event.levelId] = next;
                const starsAfter = levelStars(event.levelId);
                const totalAfter = recomputeTotals();
                starChanges.push({
                    kind: 'hint',
                    sourceId: event.sourceId,
                    levelId: event.levelId,
                    tier: event.tier,
                    levelStarsBefore: starsBefore,
                    levelStarsAfter: starsAfter,
                    totalStarsBefore: totalBefore,
                    totalStarsAfter: totalAfter,
                    ruleVersion: event.ruleVersion,
                });
                unlocked = unlockedWorldsAt(campaign, rules, bestEngineByLevel, hintTiersByLevel, unlocked);
            }
        }
    }
    unlocked = unlockedWorldsAt(campaign, rules, bestEngineByLevel, hintTiersByLevel, unlocked);
    totalStars = recomputeTotals();

    const contributingSourcesByLevel = {};
    for (const level of campaign.levels) contributingSourcesByLevel[level.levelId] = [];
    for (const event of latestResultBySource.values()) {
        if (event.verdict === 'AC' && event.engineStars > 0) {
            contributingSourcesByLevel[event.levelId].push(event.sourceId);
        }
    }
    for (const key of Object.keys(contributingSourcesByLevel)) {
        contributingSourcesByLevel[key].sort();
    }

    const levels = campaign.levels
        .map((level) => {
            const hintTiers = [...(hintTiersByLevel[level.levelId] || [])];
            const engineStars = bestEngineByLevel[level.levelId] || 0;
            return {
                levelId: level.levelId,
                worldId: level.worldId,
                pillar: level.pillar,
                engineStars,
                hintTiers,
                stars: effectiveStarsFor(rules, engineStars, hintTiers),
                sourceIds: contributingSourcesByLevel[level.levelId],
            };
        })
        .sort((a, b) => (a.levelId < b.levelId ? -1 : a.levelId > b.levelId ? 1 : 0));

    const totals = perWorldTotals(campaign, rules, bestEngineByLevel, hintTiersByLevel);
    const worlds = campaign.worlds
        .map((world) => ({
            id: world.id,
            pillar: world.pillar,
            maxStars: world.maxStars,
            earned: totals[world.id]?.earned || 0,
            cleared: totals[world.id]?.cleared || 0,
            levels: totals[world.id]?.levels || 0,
            unlocked: unlocked.has(world.id),
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const replacedSources = [];
    const sourcesSeen = new Map();
    for (const event of sorted) {
        if (event.kind !== 'result') continue;
        if (sourcesSeen.has(event.sourceId)) replacedSources.push(event.sourceId);
        sourcesSeen.set(event.sourceId, event.revision);
    }

    return {
        ruleVersion: rules.ruleVersion,
        rules: { ...rules },
        totalStars,
        rank: titleRankOf(totalStars),
        levels,
        worlds,
        starChanges,
        replacedSources: [...new Set(replacedSources)].sort(),
        sourceCounts: {
            resultSources: new Set([...latestResultBySource.keys()]).size,
            resultEvents: sorted.filter((event) => event.kind === 'result').length,
            hintEvents: sorted.filter((event) => event.kind === 'hint').length,
            runEvents: sorted.filter((event) => event.kind === 'run').length,
        },
    };
}

function projectAll(state, campaign, rules) {
    const progress = buildProgressProjection(state.events, campaign, rules);
    const quota = buildQuotaProjection(state.events, campaign, rules);
    return {
        ...progress,
        quota: {
            totalCountedUnits: quota.totalCountedUnits,
            rejectedEvents: quota.rejectedEvents,
            days: quota.days,
        },
        counts: {
            totalEvents: state.events.length,
            duplicatesIgnored: state.duplicatesIgnored,
        },
    };
}

export function createGameProgressLedger(options = {}) {
    if (!plain(options)) throw fail('INVALID_LEDGER_OPTIONS');
    const campaign = normalizeCampaign(options.campaign);
    const rules = normalizeRules(options.rules, options.ruleVersion);
    const eventIds = new Map();
    const sourceLevels = new Map();
    const sourceRevisions = new Map();
    const operationRefs = new Map();
    const state = { events: [], duplicatesIgnored: 0 };

    function append(raw) {
        if (state.events.length >= MAX_EVENTS) throw fail('EVENT_LIMIT');
        const event = normalizeEvent(raw, campaign, rules);
        const existing = eventIds.get(event.eventId);
        if (existing) {
            if (eventPayloadFingerprint(existing) === eventPayloadFingerprint(event)) {
                state.duplicatesIgnored += 1;
                return { accepted: false, duplicate: true, eventId: event.eventId };
            }
            throw fail('EVENT_ID_CONFLICT', { eventId: event.eventId });
        }
        if (event.kind === 'result') {
            const knownLevel = sourceLevels.get(event.sourceId);
            if (knownLevel && knownLevel !== event.levelId) {
                throw fail('SOURCE_LEVEL_MISMATCH', { sourceId: event.sourceId });
            }
            const revisionKey = `${event.sourceId}|${event.revision}`;
            const existingRevision = sourceRevisions.get(revisionKey);
            if (existingRevision) {
                if (eventPayloadFingerprint(existingRevision) === eventPayloadFingerprint(event)) {
                    state.duplicatesIgnored += 1;
                    return { accepted: false, duplicate: true, eventId: event.eventId };
                }
                throw fail('SOURCE_REVISION_CONFLICT', { sourceId: event.sourceId, revision: event.revision });
            }
            sourceLevels.set(event.sourceId, event.levelId);
            sourceRevisions.set(revisionKey, event);
        }
        if (event.kind === 'run' && event.action !== 'reject') {
            const payload = `${event.dayKey}|${event.levelId}|${event.designDigest}`;
            const known = operationRefs.get(event.operationRef);
            if (known !== undefined && known !== payload) {
                throw fail('OPERATION_REF_CONFLICT', { operationRef: event.operationRef });
            }
            operationRefs.set(event.operationRef, payload);
        }
        eventIds.set(event.eventId, event);
        state.events.push(event);
        return { accepted: true, duplicate: false, eventId: event.eventId };
    }

    function appendResult(input) {
        return append({ ...input, kind: 'result', ruleVersion: rules.ruleVersion });
    }
    function appendHint(input) {
        return append({ ...input, kind: 'hint', ruleVersion: rules.ruleVersion });
    }
    function appendRun(input) {
        return append({ ...input, kind: 'run', ruleVersion: rules.ruleVersion });
    }

    function orderedEvents() {
        return sortEventsCanonically(state.events).map((event) => ({ ...event }));
    }

    function project() {
        const projection = projectAll(state, campaign, rules);
        return JSON.parse(JSON.stringify(projection));
    }

    return {
        campaign,
        rules,
        ruleVersion: rules.ruleVersion,
        append,
        appendResult,
        appendHint,
        appendRun,
        orderedEvents,
        project,
        get size() {
            return state.events.length;
        },
    };
}

export function rebuildGameProjection(input = {}) {
    if (!plain(input) || !Array.isArray(input.events)) throw fail('INVALID_PROJECTION_INPUT');
    const ledger = createGameProgressLedger({
        campaign: input.campaign,
        rules: input.rules,
        ruleVersion: input.ruleVersion,
    });
    for (const event of input.events) {
        if (!plain(event)) throw fail('INVALID_EVENT');
        ledger.append(event);
    }
    return ledger.project();
}

export function canonicalProjectionJson(projection) {
    return stableStringify(projection);
}

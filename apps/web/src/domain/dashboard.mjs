/**
 * Pure learning-dashboard contract (plan F2). It derives every number from the
 * read-only record projection the history view already renders (`publicRecord`,
 * apps/api/src/domain/validation/projection.cjs:192) plus the catalog slice;
 * there is no new endpoint and no write.
 *
 * Frozen rules, one place each:
 *  - an AC rate counts only graded Submit outcomes (algorithm modes by default),
 *    never Run, canceled, system-error or superseded duplicate records, and it
 *    uses the final effective verdict after a rejudge bump (`generation` and
 *    `sequence` are the same fence the server applies in
 *    apps/api/src/contexts/submission/repository/submission-repository.ts:313);
 *  - weak topics rank DISTINCT attempted-and-unsolved problems, so one problem
 *    submitted twenty times never becomes the weakest topic;
 *  - solved-problem counts stay separate from submission counts;
 *  - System Design reports stars and goals instead of forcing every attempt
 *    through AC.
 *
 * The module reads `apps/web/src/domain/engagement.mjs` conventions (same
 * Asia/Ho_Chi_Minh day keys, same star cap) but never imports it, so the four
 * pillar totals can be asserted against it without a cycle.
 */

export const DAY_MS = 86400000;

/** Star cap and record mode families shared with the rest of the web domain. */
export const MAX_STARS = 3;
export const ALGORITHM_MODES = Object.freeze(['stdin_stdout', 'function', 'class_sequence']);
export const AC_RATE_WINDOW_DAYS = 30;
export const LOW_DATA_ATTEMPTS = 5;

export const TRACK_IDS = Object.freeze(['algorithm', 'sql', 'system_design', 'design_pattern']);

export function modeTrack(mode) {
    if (mode === 'sql_query') return 'sql';
    if (mode === 'system_design') return 'system_design';
    if (mode === 'design_pattern') return 'design_pattern';
    return 'algorithm';
}

function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function listOf(value) {
    if (Array.isArray(value)) return value;
    if (plain(value) && Array.isArray(value.items)) return value.items;
    return [];
}

function recordIdOf(record) {
    if (!plain(record)) return null;
    if (typeof record.recordId === 'string' && record.recordId) return record.recordId;
    if (record._id !== undefined && record._id !== null) return String(record._id);
    return null;
}

function timeOf(record) {
    const value = record?.createdAt;
    const date = value instanceof Date ? value : new Date(value ?? '');
    return Number.isFinite(+date) ? +date : null;
}

function iso(value) {
    const date = value instanceof Date ? value : new Date(value ?? '');
    return Number.isFinite(+date) ? date.toISOString() : null;
}

function safeInt(value) {
    return Number.isSafeInteger(value) ? value : 0;
}

function versionOf(record) {
    return [
        safeInt(record?.generation),
        safeInt(record?.sequence),
        timeOf(record) ?? 0,
    ];
}

function isNewer(a, b) {
    const left = versionOf(a);
    const right = versionOf(b);
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return left[index] > right[index];
    }
    return false;
}

/**
 * Collapse duplicate judge documents for one record id to the final effective
 * version, then order newest first (the order the history list renders).
 */
export function effectiveRecords(records) {
    const raw = listOf(records);
    const byId = new Map();
    for (const item of raw) {
        const recordId = recordIdOf(item);
        if (!recordId) continue;
        const existing = byId.get(recordId);
        if (!existing || isNewer(item, existing)) byId.set(recordId, item);
    }
    const unique = [...byId.values()].sort((a, b) => {
        const delta = (timeOf(b) ?? 0) - (timeOf(a) ?? 0);
        if (delta !== 0) return delta;
        return recordIdOf(a) < recordIdOf(b) ? -1 : recordIdOf(a) > recordIdOf(b) ? 1 : 0;
    });
    return Object.freeze({
        records: unique,
        rawCount: raw.length,
        uniqueCount: unique.length,
        collapsedDuplicates: raw.length - unique.length,
    });
}

/** A graded Submit: finished, with a real verdict (custom/sample Run is never AC). */
export function isGradedSubmit(record) {
    return (
        plain(record) &&
        record.purpose === 'submit' &&
        record.lifecycle === 'finished' &&
        record.verdict !== null &&
        record.verdict !== undefined
    );
}

/** An attempt the learner actually made and that the judge graded; SE is service-side. */
export function isAttemptedOutcome(record) {
    return isGradedSubmit(record) && record.verdict !== 'SE';
}

function isAlgorithmSubmit(record, modes = ALGORITHM_MODES) {
    return isAttemptedOutcome(record) && modes.includes(record.mode);
}

function solvedProblemIds(records) {
    const ids = new Set();
    for (const record of effectiveRecords(records).records) {
        if (isGradedSubmit(record) && record.verdict === 'AC' && Number.isSafeInteger(record.problemId)) {
            ids.add(record.problemId);
        }
    }
    return ids;
}

function attemptedProblemIds(records) {
    const ids = new Set();
    for (const record of effectiveRecords(records).records) {
        if (isAttemptedOutcome(record) && Number.isSafeInteger(record.problemId)) ids.add(record.problemId);
    }
    return ids;
}

/**
 * AC rate over graded algorithm-submit outcomes inside the window. Excludes
 * Run, canceled, system error (SE) and superseded duplicates by construction,
 * and returns the denominator so the UI can show "3/27 trong 30 ngày".
 */
export function acRate(records, { windowDays = AC_RATE_WINDOW_DAYS, now = new Date(), modes = ALGORITHM_MODES } = {}) {
    const days = Number.isSafeInteger(windowDays) && windowDays > 0 ? windowDays : AC_RATE_WINDOW_DAYS;
    const end = +new Date(now instanceof Date ? now : new Date(now ?? ''));
    if (!Number.isFinite(end)) return frozenRate(0, 0, days, true);
    const start = end - days * DAY_MS;
    const eligible = effectiveRecords(records).records.filter((record) => {
        if (!isAlgorithmSubmit(record, modes)) return false;
        const stamp = timeOf(record);
        return stamp !== null && stamp >= start && stamp <= end;
    });
    const numerator = eligible.filter((record) => record.verdict === 'AC').length;
    return frozenRate(numerator, eligible.length, days, eligible.length < LOW_DATA_ATTEMPTS);
}

function frozenRate(numerator, denominator, windowDays, lowData) {
    const rate = denominator ? Math.round((numerator / denominator) * 1000) / 1000 : 0;
    return Object.freeze({ numerator, denominator, rate, windowDays, lowData });
}

function catalogIndex(catalog) {
    const items = new Map();
    for (const item of listOf(catalog)) {
        if (!plain(item)) continue;
        const problemId = item.problemId;
        if (!Number.isSafeInteger(problemId) || problemId <= 0) continue;
        if (items.has(problemId)) continue;
        items.set(problemId, Object.freeze({
            problemId,
            mode: typeof item.mode === 'string' ? item.mode : 'stdin_stdout',
            track: modeTrack(typeof item.mode === 'string' ? item.mode : 'stdin_stdout'),
            tags: Array.isArray(item.tags)
                ? [...new Set(item.tags.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => tag.trim()))]
                : [],
            progress: typeof item.progress === 'string' ? item.progress : null,
        }));
    }
    return items;
}

function topicOrder(a, b) {
    if (a.problemCount !== b.problemCount) return b.problemCount - a.problemCount;
    return a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0;
}

/**
 * Rank topics by distinct attempted-but-unsolved problems. Submission volume is
 * never an input, so #77 sent twenty times contributes exactly one problem.
 */
export function weakTopics(records, catalog = []) {
    const index = catalogIndex(catalog);
    if (!index.size) return Object.freeze([]);
    const effective = effectiveRecords(records).records;
    const attempted = new Set();
    const solved = new Set();
    for (const record of effective) {
        if (!isAttemptedOutcome(record) || !index.has(record.problemId)) continue;
        attempted.add(record.problemId);
        const item = index.get(record.problemId);
        if (record.verdict === 'AC' || item.progress === 'solved') solved.add(record.problemId);
    }
    const byTopic = new Map();
    for (const problemId of attempted) {
        if (solved.has(problemId)) continue;
        const item = index.get(problemId);
        const topics = item.tags.length ? item.tags : [item.track];
        for (const topic of topics) {
            if (!byTopic.has(topic)) byTopic.set(topic, new Set());
            byTopic.get(topic).add(problemId);
        }
    }
    const rows = [];
    for (const [topic, ids] of byTopic) {
        rows.push(Object.freeze({
            topic,
            problemCount: ids.size,
            problemIds: Object.freeze([...ids].sort((a, b) => a - b)),
        }));
    }
    rows.sort(topicOrder);
    return Object.freeze(rows);
}

/** The newest attempt on a problem that is still unsolved, or null when all are solved. */
export function continueWhereLeftOff(records) {
    const solved = solvedProblemIds(records);
    for (const record of effectiveRecords(records).records) {
        if (!isAttemptedOutcome(record) || solved.has(record.problemId)) continue;
        return Object.freeze({
            problemId: record.problemId,
            recordId: recordIdOf(record),
            mode: record.mode,
            verdict: record.verdict,
            createdAt: iso(record.createdAt),
        });
    }
    return null;
}

/**
 * Per-pillar progress. Solved problems and attempts are distinct counts; System
 * Design adds stars and catalog goals instead of collapsing everything to AC.
 */
export function pillarProgress(records, { catalog = [] } = {}) {
    const effective = effectiveRecords(records).records;
    const solved = { algorithm: new Set(), sql: new Set(), system_design: new Set(), design_pattern: new Set() };
    const attempted = { algorithm: new Set(), sql: new Set(), system_design: new Set(), design_pattern: new Set() };
    const sdStars = new Map();
    const patternStars = new Map();
    for (const record of effective) {
        if (!isAttemptedOutcome(record) || !Number.isSafeInteger(record.problemId)) continue;
        const track = modeTrack(record.mode);
        attempted[track].add(record.problemId);
        if (record.verdict !== 'AC') continue;
        solved[track].add(record.problemId);
        if (track === 'system_design' || track === 'design_pattern') {
            const stars = Number.isSafeInteger(record.stars) ? Math.min(MAX_STARS, Math.max(0, record.stars)) : 0;
            const target = track === 'system_design' ? sdStars : patternStars;
            target.set(record.problemId, Math.max(target.get(record.problemId) || 0, stars));
        }
    }
    const index = catalogIndex(catalog);
    let sdGoalTotal = 0;
    for (const item of index.values()) {
        if (item.track === 'system_design') sdGoalTotal += 1;
    }
    return Object.freeze({
        algorithmSolved: solved.algorithm.size,
        algorithmAttempted: attempted.algorithm.size,
        sqlSolved: solved.sql.size,
        sqlAttempted: attempted.sql.size,
        systemDesignSolved: solved.system_design.size,
        systemDesignAttempted: attempted.system_design.size,
        systemDesignStars: [...sdStars.values()].reduce((sum, stars) => sum + stars, 0),
        systemDesignGoals: Object.freeze({ cleared: solved.system_design.size, total: sdGoalTotal }),
        patternSolved: solved.design_pattern.size,
        patternAttempted: attempted.design_pattern.size,
        patternStars: [...patternStars.values()].reduce((sum, stars) => sum + stars, 0),
    });
}

function idSet(values) {
    return new Set((Array.isArray(values) ? values : []).filter((value) => Number.isSafeInteger(value)));
}

/**
 * Wrong-and-unfixed review queue. A later AC removes a problem from the queue;
 * mark keeps it visible, defer and skip hide it while staying explicit.
 */
export function reviewList(records, { marked = [], deferred = [], skipped = [] } = {}) {
    const markedIds = idSet(marked);
    const deferredIds = idSet(deferred);
    const skippedIds = idSet(skipped);
    const solved = solvedProblemIds(records);
    const latest = new Map();
    const ascending = effectiveRecords(records).records.slice().sort((a, b) => {
        const delta = (timeOf(a) ?? 0) - (timeOf(b) ?? 0);
        if (delta !== 0) return delta;
        return recordIdOf(a) < recordIdOf(b) ? -1 : 1;
    });
    for (const record of ascending) {
        if (!isAttemptedOutcome(record) || !Number.isSafeInteger(record.problemId)) continue;
        latest.set(record.problemId, record);
    }
    const items = [];
    const deferredOut = [];
    const skippedOut = [];
    for (const [problemId, record] of latest) {
        if (solved.has(problemId) || record.verdict === 'AC') continue;
        if (skippedIds.has(problemId)) {
            skippedOut.push(problemId);
            continue;
        }
        if (deferredIds.has(problemId)) {
            deferredOut.push(problemId);
            continue;
        }
        items.push(Object.freeze({
            problemId,
            recordId: recordIdOf(record),
            verdict: record.verdict,
            mode: record.mode,
            createdAt: iso(record.createdAt),
            state: markedIds.has(problemId) ? 'marked' : 'open',
        }));
    }
    items.sort((a, b) => a.problemId - b.problemId);
    deferredOut.sort((a, b) => a - b);
    skippedOut.sort((a, b) => a - b);
    return Object.freeze({
        items: Object.freeze(items),
        deferred: Object.freeze(deferredOut),
        skipped: Object.freeze(skippedOut),
    });
}

/** Aggregate totals shared by dashboard, history and the game hub. */
export function totals(records) {
    const effective = effectiveRecords(records);
    let runs = 0;
    let systemErrors = 0;
    let canceled = 0;
    let eligibleSubmissions = 0;
    for (const record of effective.records) {
        if (!plain(record)) continue;
        if (record.purpose === 'run') runs += 1;
        if (record.lifecycle === 'canceled') canceled += 1;
        if (!isGradedSubmit(record)) continue;
        eligibleSubmissions += 1;
        if (record.verdict === 'SE') systemErrors += 1;
    }
    return Object.freeze({
        records: effective.rawCount,
        uniqueRecords: effective.uniqueCount,
        collapsedDuplicates: effective.collapsedDuplicates,
        runs,
        canceled,
        systemErrors,
        eligibleSubmissions,
        solved: solvedProblemIds(effective.records).size,
        attempted: attemptedProblemIds(effective.records).size,
    });
}

function summary(records, options) {
    const rate = acRate(records, options);
    return Object.freeze({ acRate: rate, solved: totals(records).solved, reviewCount: reviewList(records).items.length });
}

/**
 * Rejudge is a server-side in-place verdict bump. Recompute from the updated
 * stored records only; the previous projection never leaks into the new one.
 */
export function recomputeOnRejudge(oldRecords, newRecords, options = {}) {
    return Object.freeze({
        before: summary(oldRecords, options),
        after: learningDashboard(newRecords, options),
    });
}

/**
 * Full dashboard projection: the single place the three surfaces read.
 * Deep-equals its JSON round-trip, so "after re-login" recomputation from stored
 * bytes matches the live in-memory projection.
 */
export function learningDashboard(records, { catalog = [], now = new Date(), windowDays = AC_RATE_WINDOW_DAYS } = {}) {
    const effective = effectiveRecords(records);
    const sortedCatalog = listOf(catalog).slice().sort((a, b) => (a?.problemId ?? 0) - (b?.problemId ?? 0));
    return Object.freeze({
        windowDays,
        now: iso(now),
        acRate: acRate(effective.records, { windowDays, now }),
        weakTopics: weakTopics(effective.records, sortedCatalog),
        continueFrom: continueWhereLeftOff(effective.records),
        pillars: pillarProgress(effective.records, { catalog: sortedCatalog }),
        review: reviewList(effective.records),
        totals: totals(records),
    });
}

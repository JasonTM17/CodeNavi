/**
 * Current-intent screen binding and server-authoritative score projection for
 * exercise workspaces (Phase 06 / TC-06).
 *
 * Pure ESM module: no DOM, no fetch, no timers, no storage and no clock reads.
 * A caller binds the active exercise context `{ problemId, mode, revisionId }`;
 * every bind advances a monotonic `intentSeq`. Server results are stored in a
 * keyed score store `(problemId, mode, revisionId)` exactly once per distinct
 * server record. Only a result that matches the currently bound context (and
 * whose optional `intentSeq` is the latest intent) may update the visible
 * score or trigger a screen transition. A late result for problem A after the
 * learner switched to problem B therefore updates A's own store entry once and
 * never overwrites B's visible score or navigates away from B.
 */

export const INTENT_REASONS = Object.freeze({
    INVALID_CONTEXT: 'INVALID_CONTEXT',
    INVALID_RESULT: 'INVALID_RESULT',
    NON_SERVER_RESULT: 'NON_SERVER_RESULT',
    INVALID_NAVIGATION: 'INVALID_NAVIGATION',
    NO_CURRENT_INTENT: 'NO_CURRENT_INTENT',
    STALE_INTENT: 'STALE_INTENT',
    INTENT_NOT_CURRENT: 'INTENT_NOT_CURRENT',
    APPLIED_CURRENT: 'APPLIED_CURRENT',
    STORED_ONLY: 'STORED_ONLY',
    DUPLICATE_RESULT: 'DUPLICATE_RESULT',
    STALE_RESULT: 'STALE_RESULT',
    NAVIGATED: 'NAVIGATED',
});

const MAX_ID_BYTES = 128;
const MAX_TARGET_BYTES = 512;
const utf8Encoder = new TextEncoder();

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

function textField(value, field, maxBytes, code) {
    if (typeof value !== 'string') throw fail(code, { field });
    const trimmed = value.trim();
    if (!trimmed || utf8Encoder.encode(trimmed).length > maxBytes) throw fail(code, { field });
    return trimmed;
}

function normalizeContext(input, code = INTENT_REASONS.INVALID_CONTEXT) {
    if (!plain(input)) throw fail(code);
    const problemId = input.problemId;
    if (!Number.isSafeInteger(problemId) || problemId < 1) throw fail(code, { field: 'problemId' });
    const mode = textField(input.mode, 'mode', 64, code);
    const revisionId = textField(input.revisionId, 'revisionId', MAX_ID_BYTES, code);
    return { problemId, mode, revisionId };
}

function scoreKey(context) {
    return `${context.problemId}|${context.mode}|${context.revisionId}`;
}

function normalizeResult(input) {
    if (!plain(input)) throw fail(INTENT_REASONS.INVALID_RESULT);
    if (input.source !== undefined && input.source !== 'server') {
        throw fail(INTENT_REASONS.NON_SERVER_RESULT);
    }
    const context = normalizeContext(input, INTENT_REASONS.INVALID_RESULT);
    const recordId = textField(input.recordId, 'recordId', MAX_ID_BYTES, INTENT_REASONS.INVALID_RESULT);
    let intentSeq;
    if (input.intentSeq !== undefined) {
        if (!Number.isSafeInteger(input.intentSeq) || input.intentSeq < 1) {
            throw fail(INTENT_REASONS.INVALID_RESULT, { field: 'intentSeq' });
        }
        intentSeq = input.intentSeq;
    }
    let stars = 0;
    if (input.stars !== undefined) {
        if (!Number.isSafeInteger(input.stars) || input.stars < 0 || input.stars > 3) {
            throw fail(INTENT_REASONS.INVALID_RESULT, { field: 'stars' });
        }
        stars = input.stars;
    }
    let score = stars;
    if (input.score !== undefined) {
        if (typeof input.score !== 'number' || !Number.isFinite(input.score) || input.score < 0 || input.score > 1e9) {
            throw fail(INTENT_REASONS.INVALID_RESULT, { field: 'score' });
        }
        score = input.score;
    }
    return { ...context, recordId, ...(intentSeq !== undefined ? { intentSeq } : {}), stars, score };
}

function snapshotEntry(entry) {
    if (!entry) return null;
    return {
        problemId: entry.problemId,
        mode: entry.mode,
        revisionId: entry.revisionId,
        recordId: entry.recordId,
        stars: entry.stars,
        score: entry.score,
        appliedCount: entry.appliedCount,
        ...(entry.lastIntentSeq !== undefined ? { lastIntentSeq: entry.lastIntentSeq } : {}),
    };
}

function snapshotContext(context) {
    return context ? { ...context } : null;
}

/**
 * Create an isolated current-intent model instance.
 */
export function createCurrentIntentModel() {
    let nextIntentSeq = 0;
    let currentIntent = null;
    let visibleScore = null;
    const store = new Map();
    const navigationLog = [];

    function bindIntent(input) {
        const context = normalizeContext(input);
        nextIntentSeq += 1;
        currentIntent = Object.freeze({ ...context, intentSeq: nextIntentSeq });
        const existing = store.get(scoreKey(context));
        visibleScore = existing ? snapshotEntry(existing) : null;
        return {
            intentSeq: currentIntent.intentSeq,
            context: snapshotContext(currentIntent),
            visibleScore: visibleScore ? { ...visibleScore } : null,
            scoreHydratedFromStore: Boolean(existing),
        };
    }

    function applyServerResult(input) {
        const result = normalizeResult(input);
        const key = scoreKey(result);
        let entry = store.get(key) || null;
        let duplicate = false;
        let stale = false;

        if (entry) {
            if (entry.seenRecordIds.has(result.recordId)) {
                duplicate = true;
            } else if (
                result.intentSeq !== undefined &&
                entry.lastIntentSeq !== undefined &&
                result.intentSeq < entry.lastIntentSeq
            ) {
                stale = true;
            }
        }

        let appliedToStore = false;
        if (!duplicate && !stale) {
            if (!entry) {
                entry = {
                    problemId: result.problemId,
                    mode: result.mode,
                    revisionId: result.revisionId,
                    recordId: result.recordId,
                    stars: result.stars,
                    score: result.score,
                    appliedCount: 0,
                    lastIntentSeq: undefined,
                    seenRecordIds: new Set(),
                };
                store.set(key, entry);
            }
            entry.recordId = result.recordId;
            entry.stars = result.stars;
            entry.score = result.score;
            entry.appliedCount += 1;
            if (result.intentSeq !== undefined) entry.lastIntentSeq = result.intentSeq;
            entry.seenRecordIds.add(result.recordId);
            appliedToStore = true;
        }

        const matchedCurrentIntent =
            Boolean(currentIntent) &&
            currentIntent.problemId === result.problemId &&
            currentIntent.mode === result.mode &&
            currentIntent.revisionId === result.revisionId;
        const intentSeqMatchesCurrent =
            result.intentSeq === undefined
                ? true
                : Boolean(currentIntent) && result.intentSeq === currentIntent.intentSeq;

        let visibleScoreUpdated = false;
        if (matchedCurrentIntent && intentSeqMatchesCurrent && !stale && !duplicate) {
            visibleScore = snapshotEntry(entry);
            visibleScoreUpdated = true;
        }

        const status = duplicate
            ? INTENT_REASONS.DUPLICATE_RESULT
            : stale
              ? INTENT_REASONS.STALE_RESULT
              : matchedCurrentIntent && intentSeqMatchesCurrent
                ? INTENT_REASONS.APPLIED_CURRENT
                : INTENT_REASONS.STORED_ONLY;

        return {
            accepted: true,
            status,
            appliedToStore,
            duplicate,
            stale,
            matchedCurrentIntent,
            intentSeqMatchesCurrent,
            visibleScoreUpdated,
            visibleScore: visibleScore ? { ...visibleScore } : null,
            currentIntent: snapshotContext(currentIntent),
            storeEntry: snapshotEntry(entry),
        };
    }

    function requestNavigate(input) {
        if (!plain(input)) throw fail(INTENT_REASONS.INVALID_NAVIGATION);
        const to = textField(input.to, 'to', MAX_TARGET_BYTES, INTENT_REASONS.INVALID_NAVIGATION);
        const intentSeq = input.intentSeq;
        if (!Number.isSafeInteger(intentSeq) || intentSeq < 1) {
            throw fail(INTENT_REASONS.INVALID_NAVIGATION, { field: 'intentSeq' });
        }
        if (!currentIntent) {
            const outcome = { allowed: false, reason: INTENT_REASONS.NO_CURRENT_INTENT, to, intentSeq };
            navigationLog.push({ ...outcome });
            return outcome;
        }
        if (intentSeq !== currentIntent.intentSeq) {
            const reason =
                intentSeq < currentIntent.intentSeq
                    ? INTENT_REASONS.STALE_INTENT
                    : INTENT_REASONS.INTENT_NOT_CURRENT;
            const outcome = { allowed: false, reason, to, intentSeq, currentIntent: snapshotContext(currentIntent) };
            navigationLog.push({ allowed: false, reason, to, intentSeq });
            return outcome;
        }
        const outcome = {
            allowed: true,
            reason: INTENT_REASONS.NAVIGATED,
            to,
            intentSeq,
            navigationCount: navigationLog.filter((item) => item.allowed === true).length + 1,
            currentIntent: snapshotContext(currentIntent),
        };
        navigationLog.push({ allowed: true, reason: INTENT_REASONS.NAVIGATED, to, intentSeq });
        return outcome;
    }

    function getScore(problemId, mode, revisionId) {
        const context = normalizeContext({ problemId, mode, revisionId });
        return snapshotEntry(store.get(scoreKey(context)) || null);
    }

    function getCurrentIntent() {
        return snapshotContext(currentIntent);
    }

    function getVisibleScore() {
        return visibleScore ? { ...visibleScore } : null;
    }

    function snapshot() {
        const storedScores = [...store.entries()]
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([, entry]) => snapshotEntry(entry));
        return {
            currentIntent: snapshotContext(currentIntent),
            visibleScore: visibleScore ? { ...visibleScore } : null,
            storedScores,
            navigationLog: navigationLog.map((item) => ({ ...item })),
        };
    }

    return Object.freeze({
        bindIntent,
        applyServerResult,
        requestNavigate,
        getCurrentIntent,
        getVisibleScore,
        getScore,
        snapshot,
        get intentSeq() {
            return nextIntentSeq;
        },
    });
}

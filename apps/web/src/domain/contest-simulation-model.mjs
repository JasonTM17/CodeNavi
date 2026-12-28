/**
 * Pure contest simulation model (Phase 06 / 06I).
 *
 * Zero imports, zero DOM globals, zero I/O. Every helper takes explicit
 * contest data plus explicit instants so Node unit tests and the clean-HEAD
 * audit can prove freeze, deadline and problem-edit rules deterministically.
 *
 * Rules mirror the clean-HEAD contest domain (`apps/api/src/domain/contest.cjs`)
 * and the measured HTTP contract of the contest, submission and authoring
 * contexts:
 *   - state: archived | upcoming | running | frozen | ended
 *   - freeze projection applies only while running and now >= freezeAt
 *   - public board hides records with createdAt >= cutoffAt (freezeAt while
 *     frozen, endAt otherwise); staff `full=true` view reveals them
 *   - contest window for replay is [startAt, endAt)
 *   - registration is refused once ended; submissions are not contest-scoped
 *     at HEAD, so a post-deadline record is admitted upstream but excluded by
 *     the scoreboard window
 *   - a problem edit creates a new revision pointer; old records keep their
 *     original revision binding while new records bind to the new revision
 */

export const CONTEST_PHASES = Object.freeze({
    ARCHIVED: 'archived',
    UPCOMING: 'upcoming',
    RUNNING: 'running',
    FROZEN: 'frozen',
    ENDED: 'ended',
});

export const CLOCK_GUARD_REASONS = Object.freeze({
    OK: 'OK',
    INVALID_SERVER_TIME: 'INVALID_SERVER_TIME',
    INVALID_CLIENT_CLOCK: 'INVALID_CLIENT_CLOCK',
    ROUND_TRIP_TOO_LARGE: 'ROUND_TRIP_TOO_LARGE',
    SKEW_EXCEEDED: 'SKEW_EXCEEDED',
});

function toEpochMs(value) {
    if (value instanceof Date) {
        const time = value.getTime();
        return Number.isFinite(time) ? time : null;
    }
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.length > 0) {
        const time = Date.parse(value);
        return Number.isFinite(time) ? time : null;
    }
    return null;
}

function requireEpochMs(value, label) {
    const time = toEpochMs(value);
    if (time === null) throw new TypeError(`INVALID_INSTANT:${label}`);
    return time;
}

function contestBounds(contest) {
    if (!contest || typeof contest !== 'object') throw new TypeError('INVALID_CONTEST');
    const startAtMs = requireEpochMs(contest.startAt, 'startAt');
    const endAtMs = requireEpochMs(contest.endAt, 'endAt');
    const freezeAtMs = contest.freezeAt === undefined || contest.freezeAt === null
        ? null
        : requireEpochMs(contest.freezeAt, 'freezeAt');
    return { startAtMs, endAtMs, freezeAtMs, status: contest.status === 'archived' ? 'archived' : 'published' };
}

/**
 * Phase at an explicit instant. `frozen` is the running sub-phase after
 * `freezeAt` and before `endAt`; exact boundaries follow the server rule:
 * startAt is already running, freezeAt is already frozen, endAt is ended.
 */
export function phaseAt(contest, now) {
    const { startAtMs, endAtMs, freezeAtMs, status } = contestBounds(contest);
    const nowMs = requireEpochMs(now, 'now');
    if (status === 'archived') return CONTEST_PHASES.ARCHIVED;
    if (nowMs < startAtMs) return CONTEST_PHASES.UPCOMING;
    if (nowMs >= endAtMs) return CONTEST_PHASES.ENDED;
    if (freezeAtMs !== null && nowMs >= freezeAtMs) return CONTEST_PHASES.FROZEN;
    return CONTEST_PHASES.RUNNING;
}

/**
 * Freeze projection cutoff mirroring `projectionCutoff` in contest.cjs.
 * Returns epoch milliseconds plus the frozen flag.
 */
export function projectionView(contest, now, includeFrozenOut = false) {
    const { endAtMs, freezeAtMs } = contestBounds(contest);
    const nowMs = requireEpochMs(now, 'now');
    if (
        includeFrozenOut !== true &&
        freezeAtMs !== null &&
        nowMs >= freezeAtMs &&
        nowMs < endAtMs
    ) {
        return { frozen: true, cutoffAtMs: freezeAtMs, endAtMs, freezeAtMs };
    }
    return { frozen: false, cutoffAtMs: endAtMs, endAtMs, freezeAtMs };
}

/**
 * True when a finished submit record created at `createdAt` is inside the
 * replay window and before the active projection cutoff. Boundaries:
 * createdAt === startAt counts; createdAt === cutoffAt or endAt is excluded.
 */
export function isRecordVisible(contest, createdAt, now, includeFrozenOut = false) {
    const { startAtMs, endAtMs } = contestBounds(contest);
    const createdMs = toEpochMs(createdAt);
    if (createdMs === null) return false;
    const view = projectionView(contest, now, includeFrozenOut);
    if (createdMs < startAtMs) return false;
    if (createdMs >= endAtMs) return false;
    return createdMs < view.cutoffAtMs;
}

/**
 * Filters records (each with a `createdAt` field) through the freeze-aware
 * visibility rule without mutating the input array.
 */
export function filterVisibleRecords(contest, records, now, includeFrozenOut = false) {
    if (!Array.isArray(records)) return [];
    return records.filter((record) => isRecordVisible(
        contest,
        record && typeof record === 'object' ? record.createdAt : record,
        now,
        includeFrozenOut,
    ));
}

/**
 * Server-clock delta guard. Given the server instant read from a contest
 * response (`serverNow`) and the local send/receive instants of that request,
 * derive the clock offset at the request midpoint and refuse to trust an
 * anchor that is malformed, has an impossible/large round trip, or drifts
 * beyond `maxSkewMs`.
 */
export function clockGuard({
    serverNow,
    clientSentAt,
    clientReceivedAt,
    maxSkewMs = 5000,
    maxRoundTripMs = 5000,
}) {
    const serverMs = toEpochMs(serverNow);
    if (serverMs === null) {
        return { trusted: false, reason: CLOCK_GUARD_REASONS.INVALID_SERVER_TIME, deltaMs: null, roundTripMs: null };
    }
    const sentMs = toEpochMs(clientSentAt);
    const receivedMs = toEpochMs(clientReceivedAt);
    if (sentMs === null || receivedMs === null || receivedMs < sentMs) {
        return { trusted: false, reason: CLOCK_GUARD_REASONS.INVALID_CLIENT_CLOCK, deltaMs: null, roundTripMs: null };
    }
    const roundTripMs = receivedMs - sentMs;
    if (roundTripMs > maxRoundTripMs) {
        return { trusted: false, reason: CLOCK_GUARD_REASONS.ROUND_TRIP_TOO_LARGE, deltaMs: null, roundTripMs };
    }
    const midpointMs = sentMs + roundTripMs / 2;
    const deltaMs = Math.round(serverMs - midpointMs);
    if (!Number.isFinite(deltaMs) || Math.abs(deltaMs) > maxSkewMs) {
        return { trusted: false, reason: CLOCK_GUARD_REASONS.SKEW_EXCEEDED, deltaMs, roundTripMs };
    }
    return { trusted: true, reason: CLOCK_GUARD_REASONS.OK, deltaMs, roundTripMs };
}

/**
 * Near-deadline decision at an explicit instant, mirroring the measured
 * clean-HEAD contract: registration is allowed before endAt (and contest not
 * archived); a record scores only inside [startAt, endAt). At endAt-1ms both
 * are open; at endAt both are closed for registration and scoring.
 */
export function deadlineDecision(contest, timestamp) {
    const { startAtMs, endAtMs, status } = contestBounds(contest);
    const atMs = requireEpochMs(timestamp, 'timestamp');
    return {
        phase: phaseAt(contest, atMs),
        inContestWindow: atMs >= startAtMs && atMs < endAtMs,
        registrationAllowed: status !== 'archived' && atMs < endAtMs,
        recordScoringEligible: atMs >= startAtMs && atMs < endAtMs,
        marginToEndMs: endAtMs - atMs,
    };
}

function bindingOf(record) {
    const row = record && typeof record === 'object' ? record : {};
    const context = row.codenavi && typeof row.codenavi === 'object' ? row.codenavi : row;
    const revisionId = typeof context.revisionId === 'string' && context.revisionId
        ? context.revisionId
        : null;
    const revisionDigest = typeof context.revisionDigest === 'string' && context.revisionDigest
        ? context.revisionDigest
        : null;
    const source = typeof row.source === 'string'
        ? row.source
        : (typeof row.code === 'string' ? row.code : null);
    const verdict = typeof context.verdict === 'string' ? context.verdict : null;
    const lifecycle = typeof context.lifecycle === 'string' ? context.lifecycle : null;
    return { revisionId, revisionDigest, source, verdict, lifecycle };
}

/** Normalized revision/content binding of a record row or detail payload. */
export function recordBinding(record) {
    return bindingOf(record);
}

/**
 * Verifies the measured contract for editing a problem while a contest runs:
 * the old record keeps its original revision/source, the active pointer moves
 * to the new revision, and a new record binds to the new revision/source.
 */
export function verifyEditMapping({
    oldBefore,
    oldAfter,
    newRecord,
    oldRevisionId,
    newRevisionId,
    activeRevisionId,
    oldSource,
    newSource,
}) {
    const before = bindingOf(oldBefore);
    const after = bindingOf(oldAfter);
    const fresh = newRecord === undefined || newRecord === null ? null : bindingOf(newRecord);
    const revisionsDistinct = typeof oldRevisionId === 'string'
        && typeof newRevisionId === 'string'
        && oldRevisionId.length > 0
        && newRevisionId.length > 0
        && oldRevisionId !== newRevisionId;
    const checks = {
        revisionsDistinct,
        oldKeptOriginalRevision: after.revisionId === oldRevisionId,
        oldUnchangedAcrossEdit: before.revisionId !== null && after.revisionId === before.revisionId && after.source === before.source,
        oldSourceMatchesOriginal: oldSource === undefined || after.source === oldSource,
        activeRevisionIsNew: activeRevisionId === newRevisionId,
        newBoundToNewRevision: fresh === null ? true : fresh.revisionId === newRevisionId,
        newSourceMatchesNew: fresh === null || newSource === undefined ? true : fresh.source === newSource,
        newDiffersFromOldRevision: fresh === null ? true : fresh.revisionId !== oldRevisionId,
    };
    const violations = Object.entries(checks)
        .filter(([, value]) => value !== true)
        .map(([key]) => key);
    return { checks, violations, ok: violations.length === 0 };
}

function collectStrings(value, out = [], seen = new Set()) {
    if (typeof value === 'string') {
        out.push(value);
        return out;
    }
    if (value === null || value === undefined || typeof value !== 'object') return out;
    if (seen.has(value)) return out;
    seen.add(value);
    if (Array.isArray(value)) {
        for (const entry of value) collectStrings(entry, out, seen);
        return out;
    }
    for (const entry of Object.values(value)) collectStrings(entry, out, seen);
    return out;
}

/**
 * Leak checker: returns the forbidden markers found in any nested string of
 * `value`. Markers must be non-empty strings; an empty marker list never flags.
 */
export function findForbiddenMarkers(value, markers) {
    if (!Array.isArray(markers) || markers.length === 0) return [];
    const needles = [...new Set(markers.filter((marker) => typeof marker === 'string' && marker.length > 0))];
    if (!needles.length) return [];
    const strings = collectStrings(value);
    return needles.filter((marker) => strings.some((text) => text.includes(marker)));
}

/** Structured leak report used by callers that only record counts/booleans. */
export function leakCheck(value, markers) {
    const leaks = findForbiddenMarkers(value, markers);
    return { clean: leaks.length === 0, leakCount: leaks.length, leaks };
}

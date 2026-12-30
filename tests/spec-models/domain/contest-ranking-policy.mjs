/**
 * Pure contest time, freeze and ranking policy for Phase 40.
 *
 * No DOM globals, no imports, no I/O, no clock reads: every instant is passed
 * in by the caller. The rules mirror `apps/api/src/domain/contest.cjs` so
 * boundary math, tie ordering, viewer cutoff and freeze visibility can be
 * exercised deterministically in Node and compared against the server
 * projection.
 */

export const CONTEST_STATES = Object.freeze(['upcoming', 'running', 'ended', 'archived']);

export const TIE_BREAK_RULE = Object.freeze([
    'solved_desc',
    'penaltyMinutes_asc',
    'lastAcceptedAt_asc_nulls_last',
    'uid_asc',
]);

export const CLOSE_BOUNDARY_OFFSETS_MS = Object.freeze([-1, 0, 1]);

export const TC40_SURFACES = Object.freeze(['board', 'export', 'nextPage']);

const PENALTY_VERDICTS = new Set(['WA', 'RE', 'TLE', 'MLE', 'OLE']);

const CANONICAL_ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function instantEpoch(value) {
    if (value instanceof Date) {
        const time = value.getTime();
        return Number.isFinite(time) ? time : null;
    }
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    if (!ISO_WITH_ZONE.test(value)) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function toDate(value) {
    const epoch = instantEpoch(value);
    return epoch === null ? null : new Date(epoch);
}

function isDateInstance(value) {
    return value instanceof Date && Number.isFinite(value.getTime());
}

/**
 * Lenient instant normalization: accepts Date, epoch milliseconds or an
 * ISO-8601 string with Z or an explicit offset and returns the UTC ISO form.
 */
export function normalizeInstant(value) {
    const epoch = instantEpoch(value);
    if (epoch === null) return { ok: false, iso: null, epochMs: null };
    return { ok: true, iso: new Date(epoch).toISOString(), epochMs: epoch };
}

/**
 * Contest payload instant rule mirrored from `parseContestDate`: only the
 * canonical UTC Z form (with `.000Z` optional when milliseconds are zero) is
 * accepted; offsets such as `+07:00` are rejected.
 */
export function parseCanonicalContestInstant(value, fieldName = 'START_AT') {
    const errorCode = `INVALID_CONTEST_${fieldName}`;
    if (typeof value !== 'string' || !CANONICAL_ISO_UTC.test(value)) {
        return { ok: false, iso: null, epochMs: null, errorCode };
    }
    const parsed = new Date(value);
    const canonical = Number.isFinite(+parsed) ? parsed.toISOString() : '';
    if (!canonical || (value !== canonical && value !== canonical.replace('.000Z', 'Z'))) {
        return { ok: false, iso: null, epochMs: null, errorCode };
    }
    return { ok: true, iso: canonical, epochMs: +parsed, errorCode: null };
}

function stateAtEpoch(contest, current) {
    if (contest?.status === 'archived') return 'archived';
    if (current < instantEpoch(contest?.startAt)) return 'upcoming';
    if (current < instantEpoch(contest?.endAt)) return 'running';
    return 'ended';
}

export function contestStateAt(contest, now = new Date()) {
    const current = instantEpoch(now);
    if (current === null) throw new TypeError('INVALID_CONTEST_INSTANT');
    return stateAtEpoch(contest, current);
}

/**
 * Viewer-dependent projection cutoff mirrored from `projectionCutoff`:
 * public board freezes at `freezeAt` while `freezeAt <= now < endAt`; the
 * staff view (`includeFrozenOut`) and the post-end board use `endAt`.
 */
export function projectionCutoffAt(contest, now = new Date(), includeFrozenOut = false) {
    const current = instantEpoch(now);
    if (current === null) throw new TypeError('INVALID_CONTEST_INSTANT');
    const freezeEpoch = isDateInstance(contest?.freezeAt) ? +contest.freezeAt : instantEpoch(contest?.freezeAt);
    const endEpoch = instantEpoch(contest?.endAt);
    if (
        !includeFrozenOut &&
        freezeEpoch !== null &&
        current >= freezeEpoch &&
        current < endEpoch
    ) {
        return {
            frozen: true,
            cutoffSource: 'freezeAt',
            cutoffAtIso: new Date(freezeEpoch).toISOString(),
            cutoffAtMs: freezeEpoch,
        };
    }
    return {
        frozen: false,
        cutoffSource: 'endAt',
        cutoffAtIso: new Date(endEpoch).toISOString(),
        cutoffAtMs: endEpoch,
    };
}

const STATE_OFFSETS = Object.freeze([-1, 0, 1]);

export function stateBoundaryMatrix(contest, center) {
    const centerEpoch = instantEpoch(center);
    if (centerEpoch === null) throw new TypeError('INVALID_CONTEST_INSTANT');
    return STATE_OFFSETS.map((offsetMs) => {
        const instant = new Date(centerEpoch + offsetMs);
        return {
            offsetMs,
            instantIso: instant.toISOString(),
            state: contestStateAt(contest, instant),
        };
    });
}

export function freezeBoundaryMatrix(contest, center, includeFrozenOut = false) {
    const centerEpoch = instantEpoch(center);
    if (centerEpoch === null) throw new TypeError('INVALID_CONTEST_INSTANT');
    return STATE_OFFSETS.map((offsetMs) => {
        const instant = new Date(centerEpoch + offsetMs);
        const cutoff = projectionCutoffAt(contest, instant, includeFrozenOut);
        return {
            offsetMs,
            instantIso: instant.toISOString(),
            frozen: cutoff.frozen,
            cutoffSource: cutoff.cutoffSource,
            cutoffAtIso: cutoff.cutoffAtIso,
        };
    });
}

/**
 * Deterministic tie-break comparator:
 * solved desc, penalty asc, lastAcceptedAt asc (nulls last), uid asc.
 */
export function compareStandingRows(left, right) {
    const solvedDelta = (Number(right?.solved) || 0) - (Number(left?.solved) || 0);
    if (solvedDelta !== 0) return solvedDelta;
    const penaltyDelta = (Number(left?.penaltyMinutes) || 0) - (Number(right?.penaltyMinutes) || 0);
    if (penaltyDelta !== 0) return penaltyDelta;
    const leftAccepted = instantEpoch(left?.lastAcceptedAt ?? null);
    const rightAccepted = instantEpoch(right?.lastAcceptedAt ?? null);
    if (leftAccepted !== rightAccepted) {
        if (leftAccepted === null) return 1;
        if (rightAccepted === null) return -1;
        return leftAccepted - rightAccepted;
    }
    return (Number(left?.uid) || 0) - (Number(right?.uid) || 0);
}

/**
 * Sort standing rows by the approved comparator and assign competition ranks:
 * equal solved+penalty share the previous rank (mirrors `computeScoreboard`).
 */
export function rankStandingRows(rows) {
    const ordered = [...rows].sort(compareStandingRows);
    let previousKey = null;
    let previousRank = 0;
    return ordered.map((row, index) => {
        const key = `${row.solved}:${row.penaltyMinutes}`;
        const rank = key === previousKey ? previousRank : index + 1;
        previousKey = key;
        previousRank = rank;
        return { ...row, rank };
    });
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Viewer filter: selects the authoritative finished submit records visible to
 * one viewer under the contest window, registration and freeze cutoff rules.
 * Scoring is intentionally not performed here.
 */
export function selectVisibleRecords(records, contest, registrations, now, includeFrozenOut = false) {
    const cutoff = projectionCutoffAt(contest, now, includeFrozenOut);
    const startEpoch = instantEpoch(contest.startAt);
    const endEpoch = instantEpoch(contest.endAt);
    const cutoffEpoch = cutoff.cutoffAtMs;
    const problemSet = new Set(contest.problemIds);
    const joinedByUid = new Map();
    for (const registration of registrations || []) {
        if (!registration || !isDateInstance(registration.joinedAt)) continue;
        if (+registration.joinedAt >= endEpoch) continue;
        joinedByUid.set(registration.uid, +registration.joinedAt);
    }
    const visible = [];
    for (const record of records || []) {
        const context = record?.codenavi || {};
        if (!isDateInstance(context.createdAt)) continue;
        if (!problemSet.has(record.pid)) continue;
        const createdEpoch = +context.createdAt;
        if (createdEpoch < startEpoch || createdEpoch >= endEpoch || createdEpoch >= cutoffEpoch) continue;
        if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;
        if (!joinedByUid.has(record.uid)) continue;
        if (joinedByUid.get(record.uid) > createdEpoch) continue;
        visible.push(record);
    }
    return visible.sort((left, right) => {
        const delta = +left.codenavi.createdAt - +right.codenavi.createdAt;
        return delta || String(left._id).localeCompare(String(right._id));
    });
}

function zeroCell() {
    return {
        attempts: 0,
        nonScoring: 0,
        solved: false,
        penaltyMinutes: 0,
        acceptedAt: null,
    };
}

/**
 * Pure scoring pass over already viewer-filtered records. It knows nothing
 * about `now` or `includeFrozenOut`, so the same scoring routine serves every
 * audience when given that audience's visible record set.
 */
export function computeStandingsFromRecords(contest, registrations, visibleRecords) {
    const startEpoch = instantEpoch(contest.startAt);
    const endEpoch = instantEpoch(contest.endAt);
    const problemSet = new Set(contest.problemIds);
    const rows = new Map();
    for (const registration of registrations || []) {
        if (!registration || !isDateInstance(registration.joinedAt)) continue;
        if (+registration.joinedAt >= endEpoch) continue;
        rows.set(registration.uid, {
            uid: registration.uid,
            displayName: typeof registration.displayName === 'string' ? registration.displayName : null,
            joinedAt: registration.joinedAt,
            solved: 0,
            penaltyMinutes: 0,
            attempts: 0,
            lastAcceptedAt: null,
            problems: new Map(),
        });
    }
    const ordered = [...(visibleRecords || [])].sort((left, right) => {
        const delta = +left.codenavi.createdAt - +right.codenavi.createdAt;
        return delta || String(left._id).localeCompare(String(right._id));
    });
    for (const record of ordered) {
        const context = record.codenavi || {};
        if (!isDateInstance(context.createdAt)) continue;
        if (!problemSet.has(record.pid)) continue;
        if (+context.createdAt < startEpoch || +context.createdAt >= endEpoch) continue;
        if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;
        const row = rows.get(record.uid);
        if (!row || +row.joinedAt > +context.createdAt) continue;
        if (!row.problems.has(record.pid)) row.problems.set(record.pid, zeroCell());
        const cell = row.problems.get(record.pid);
        if (cell.solved) continue;
        if (context.verdict === 'AC') {
            cell.attempts += 1;
            cell.solved = true;
            cell.acceptedAt = context.createdAt;
            const elapsedMinutes = Math.floor((+context.createdAt - startEpoch) / 60000);
            cell.penaltyMinutes = elapsedMinutes + (cell.attempts - 1) * contest.penaltyMinutes;
            row.solved += 1;
            row.penaltyMinutes += cell.penaltyMinutes;
            row.attempts += 1;
            if (!row.lastAcceptedAt || +context.createdAt > +row.lastAcceptedAt) row.lastAcceptedAt = context.createdAt;
        } else if (PENALTY_VERDICTS.has(context.verdict)) {
            cell.attempts += 1;
            row.attempts += 1;
        } else {
            cell.nonScoring += 1;
        }
    }
    const shaped = [...rows.values()].map((row) => ({
        rank: 0,
        uid: row.uid,
        displayName: row.displayName,
        solved: row.solved,
        penaltyMinutes: row.penaltyMinutes,
        attempts: row.attempts,
        lastAcceptedAt: row.lastAcceptedAt,
        problems: Object.fromEntries(
            contest.problemIds.map((pid) => {
                const cell = row.problems.get(pid) || zeroCell();
                return [String(pid), {
                    attempts: cell.attempts,
                    nonScoring: cell.nonScoring,
                    solved: cell.solved,
                    penaltyMinutes: cell.penaltyMinutes,
                    acceptedAt: cell.acceptedAt,
                }];
            }),
        ),
    }));
    return rankStandingRows(shaped);
}

/**
 * Full reference projection mirroring `computeScoreboard`: viewer filter first,
 * then viewer-independent scoring.
 */
export function projectScoreboardForViewer(contest, registrations, records, now = new Date(), includeFrozenOut = false) {
    const current = toDate(now);
    if (!current) throw new TypeError('INVALID_CONTEST_INSTANT');
    const cutoff = projectionCutoffAt(contest, current, includeFrozenOut);
    const visible = selectVisibleRecords(records, contest, registrations, current, includeFrozenOut);
    const rows = computeStandingsFromRecords(contest, registrations, visible);
    return {
        contestId: contest._id,
        scoring: 'acm',
        generatedAt: current,
        frozen: cutoff.frozen,
        cutoffAt: new Date(cutoff.cutoffAtMs),
        participantCount: rows.length,
        rows,
    };
}

/**
 * Candidate cache-key descriptor that binds a cached projection to the contest
 * window and freeze version. The clean server does not use this key (responses
 * are recomputed with `Cache-Control: no-store`); the model exists to test the
 * binding contract and to document the missing server capability.
 */
export function freezeVersionOf(contest) {
    const startIso = toDate(contest.startAt)?.toISOString() ?? 'invalid';
    const endIso = toDate(contest.endAt)?.toISOString() ?? 'invalid';
    const freeze = toDate(contest.freezeAt);
    const freezeIso = freeze ? freeze.toISOString() : 'none';
    return `${contest._id}:${startIso}:${freezeIso}:${endIso}`;
}

export function freezeCacheDescriptor(contest) {
    return {
        freezeVersion: freezeVersionOf(contest),
        dependsOnFreezeAt: true,
        bindsWindow: ['startAt', 'freezeAt', 'endAt'],
    };
}

/**
 * Leak sentinel checker: returns every sentinel found in a response body.
 * `clean: true` means no probe token appeared in the public serialization.
 */
export function findLeakedSentinels(body, sentinels) {
    const text = typeof body === 'string'
        ? body
        : body === undefined
          ? ''
          : JSON.stringify(body);
    const probes = [...new Set((sentinels || []).filter((item) => typeof item === 'string' && item.length > 0))].sort();
    const matchedSentinels = probes.filter((sentinel) => text.includes(sentinel));
    return {
        clean: matchedSentinels.length === 0,
        leakCount: matchedSentinels.length,
        matchedSentinels,
    };
}

/**
 * TC-40 close-boundary matrix: 3 close offsets x 3 named surfaces. Only the
 * board surface exists on the clean server; export and next-page are marked
 * unsupported so callers cannot claim the 9 combinations were exercised.
 */
export function buildCloseBoundaryMatrix(contest, records, registrations) {
    const endEpoch = instantEpoch(contest.endAt);
    if (endEpoch === null) throw new TypeError('INVALID_CONTEST_INSTANT');
    const cells = [];
    for (const offsetMs of CLOSE_BOUNDARY_OFFSETS_MS) {
        const now = new Date(endEpoch + offsetMs);
        const board = projectScoreboardForViewer(contest, registrations, records, now, false);
        for (const surface of TC40_SURFACES) {
            if (surface === 'board') {
                cells.push({
                    offsetMs,
                    surface,
                    supported: true,
                    state: contestStateAt(contest, now),
                    frozen: board.frozen,
                    cutoffAtIso: board.cutoffAt.toISOString(),
                    visibleRows: board.rows.map((row) => ({
                        uid: row.uid,
                        rank: row.rank,
                        solved: row.solved,
                        penaltyMinutes: row.penaltyMinutes,
                        attempts: row.attempts,
                    })),
                });
            } else {
                cells.push({
                    offsetMs,
                    surface,
                    supported: false,
                    reason: 'SURFACE_NOT_PRESENT_AT_HEAD',
                });
            }
        }
    }
    return {
        offsetsMs: [...CLOSE_BOUNDARY_OFFSETS_MS],
        surfaces: [...TC40_SURFACES],
        cells,
        supportedCellCount: cells.filter((cell) => cell.supported).length,
        unsupportedCellCount: cells.filter((cell) => !cell.supported).length,
        complete: cells.every((cell) => cell.supported),
    };
}

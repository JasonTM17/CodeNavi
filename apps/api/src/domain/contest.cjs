'use strict';

const { fail, plain, string } = require('./validation.cjs');

const CONTEST_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PENALTY_VERDICTS = new Set(['WA', 'RE', 'TLE', 'MLE', 'OLE']);
const MAX_CONTEST_PROBLEMS = 32;
const MIN_DURATION_MS = 5 * 60 * 1000;
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

function parseContestDate(value, name) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
        fail(`INVALID_CONTEST_${name}`, 400);
    }
    const parsed = new Date(value);
    const canonical = Number.isFinite(+parsed) ? parsed.toISOString() : '';
    if (!canonical || (value !== canonical && value !== canonical.replace('.000Z', 'Z'))) {
        fail(`INVALID_CONTEST_${name}`, 400);
    }
    return parsed;
}

function validateContestPayload(body) {
    if (!plain(body)) fail('INVALID_CONTEST', 400);
    const allowed = new Set(['title', 'description', 'problemIds', 'startAt', 'endAt', 'freezeAt', 'penaltyMinutes']);
    if (Object.keys(body).some((key) => !allowed.has(key))) fail('UNEXPECTED_FIELD', 400);
    const title = string(body.title, 'CONTEST_TITLE', 200).trim();
    if (!title) fail('INVALID_CONTEST_TITLE', 400);
    const description = body.description === undefined || body.description === ''
        ? ''
        : string(body.description, 'CONTEST_DESCRIPTION', 8192);
    if (!Array.isArray(body.problemIds) || !body.problemIds.length || body.problemIds.length > MAX_CONTEST_PROBLEMS) {
        fail('INVALID_CONTEST_PROBLEMS', 400);
    }
    const problemIds = body.problemIds.map((value) => {
        if (!Number.isSafeInteger(value) || value < 1 || value > 1000000) fail('INVALID_CONTEST_PROBLEMS', 400);
        return value;
    });
    if (new Set(problemIds).size !== problemIds.length) fail('DUPLICATE_CONTEST_PROBLEM', 400);
    const startAt = parseContestDate(body.startAt, 'START_AT');
    const endAt = parseContestDate(body.endAt, 'END_AT');
    const duration = +endAt - +startAt;
    if (duration < MIN_DURATION_MS || duration > MAX_DURATION_MS) fail('INVALID_CONTEST_WINDOW', 400);
    let freezeAt = null;
    if (body.freezeAt !== undefined && body.freezeAt !== null) {
        freezeAt = parseContestDate(body.freezeAt, 'FREEZE_AT');
        if (+freezeAt < +startAt || +freezeAt >= +endAt) fail('INVALID_CONTEST_FREEZE', 400);
    }
    const penaltyMinutes = body.penaltyMinutes === undefined ? 20 : body.penaltyMinutes;
    if (!Number.isSafeInteger(penaltyMinutes) || penaltyMinutes < 0 || penaltyMinutes > 120) {
        fail('INVALID_CONTEST_PENALTY', 400);
    }
    return { title, description, problemIds, startAt, endAt, freezeAt, penaltyMinutes };
}

function validateContestId(value) {
    if (typeof value !== 'string' || !CONTEST_ID_PATTERN.test(value)) fail('INVALID_CONTEST_ID', 400);
    return value;
}

function validateClarificationPayload(body, answerOnly = false) {
    if (!plain(body)) fail('INVALID_CLARIFICATION', 400);
    const field = answerOnly ? 'answer' : 'body';
    const allowed = answerOnly ? new Set(['answer']) : new Set(['body', 'kind']);
    if (Object.keys(body).some((key) => !allowed.has(key))) fail('UNEXPECTED_FIELD', 400);
    const text = string(body[field], `CLARIFICATION_${field.toUpperCase()}`, 2000).trim();
    if (!text) fail(`INVALID_CLARIFICATION_${field.toUpperCase()}`, 400);
    const result = { [field]: text };
    if (!answerOnly) {
        if (body.kind !== undefined && !['question', 'announcement'].includes(body.kind)) {
            fail('INVALID_CLARIFICATION_KIND', 400);
        }
        result.kind = body.kind === 'announcement' ? 'announcement' : 'question';
    }
    return result;
}

/**
 * Resolves the clock a contest decision is made with. `undefined`/`null` mean
 * "now"; a Date, epoch milliseconds, numeric string or ISO string is honored,
 * and an unparseable value also falls back to now. Without this, a caller that
 * passed an ISO string made `state` and `serverNow` disagree, because `+string`
 * is NaN and the payload still serialized a Date.
 */
function contestInstant(value) {
    if (value === undefined || value === null) return new Date();
    const candidate = value instanceof Date ? value : new Date(value);
    return Number.isFinite(+candidate) ? candidate : new Date();
}

function contestState(contest, now = new Date()) {
    if (contest.status === 'archived') return 'archived';
    const current = +now;
    if (current < +contest.startAt) return 'upcoming';
    if (current < +contest.endAt) return 'running';
    return 'ended';
}

function projectionCutoff(contest, now = new Date(), includeFrozenOut = false) {
    if (
        !includeFrozenOut &&
        contest.freezeAt instanceof Date &&
        +now >= +contest.freezeAt &&
        +now < +contest.endAt
    ) {
        return { cutoffAt: contest.freezeAt, frozen: true };
    }
    return { cutoffAt: contest.endAt, frozen: false };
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

function compareNullableDates(left, right) {
    if (left === right) return 0;
    if (!left) return 1;
    if (!right) return -1;
    return +left - +right;
}

function compareRecordOrder(left, right) {
    const timeDelta = +left.codenavi.createdAt - +right.codenavi.createdAt;
    return timeDelta || String(left._id).localeCompare(String(right._id));
}

/**
 * Viewer/cutoff filter only: returns the authoritative finished submit records
 * visible under the contest window and the viewer's cutoff. Scoring is kept
 * separate so no ranking function receives a viewer or permission flag.
 */
function selectVisibleRecords(contest, records, now = new Date(), includeFrozenOut = false) {
    const { cutoffAt } = projectionCutoff(contest, now, includeFrozenOut);
    const problemSet = new Set(contest.problemIds);
    const visible = [];

    for (const record of records || []) {
        const context = record && record.codenavi ? record.codenavi : {};
        const createdAt = context.createdAt;
        if (!(createdAt instanceof Date)) continue;
        if (!problemSet.has(record.pid)) continue;
        if (+createdAt < +contest.startAt || +createdAt >= +contest.endAt || +createdAt >= +cutoffAt) continue;
        if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;
        visible.push(record);
    }

    return visible.sort(compareRecordOrder);
}

/**
 * Pure ACM standings/ranking over an already viewer-filtered record set. It
 * takes no viewer, clock or permission flag, so every audience uses the same
 * scoring and tie-break rules:
 * solved desc, penaltyMinutes asc, lastAcceptedAt asc nulls last, uid asc.
 *
 * This deliberately has no increment or callback side effect: duplicate judge
 * callbacks, crash recovery and rejudge generation changes cannot double-count
 * a submission because the record document remains the only source of truth.
 */
function computeStandingsFromRecords(contest, registrations, visibleRecords) {
    const problemSet = new Set(contest.problemIds);
    const rows = new Map();

    for (const registration of registrations || []) {
        if (!registration || !(registration.joinedAt instanceof Date) || +registration.joinedAt >= +contest.endAt) continue;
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

    const ordered = [...(visibleRecords || [])].sort(compareRecordOrder);

    for (const record of ordered) {
        const context = record.codenavi || {};
        const createdAt = context.createdAt;
        if (!(createdAt instanceof Date)) continue;
        if (!problemSet.has(record.pid)) continue;
        if (+createdAt < +contest.startAt || +createdAt >= +contest.endAt) continue;
        if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;
        const row = rows.get(record.uid);
        if (!row || +row.joinedAt > +createdAt) continue;
        if (!row.problems.has(record.pid)) row.problems.set(record.pid, zeroCell());
        const cell = row.problems.get(record.pid);
        if (cell.solved) continue;

        if (context.verdict === 'AC') {
            cell.attempts += 1;
            cell.solved = true;
            cell.acceptedAt = createdAt;
            const elapsedMinutes = Math.floor((+createdAt - +contest.startAt) / 60000);
            cell.penaltyMinutes = elapsedMinutes + (cell.attempts - 1) * contest.penaltyMinutes;
            row.solved += 1;
            row.penaltyMinutes += cell.penaltyMinutes;
            row.attempts += 1;
            if (!row.lastAcceptedAt || +createdAt > +row.lastAcceptedAt) row.lastAcceptedAt = createdAt;
        } else if (PENALTY_VERDICTS.has(context.verdict)) {
            cell.attempts += 1;
            row.attempts += 1;
        } else {
            cell.nonScoring += 1;
        }
    }

    const sorted = [...rows.values()].sort((left, right) =>
        right.solved - left.solved ||
        left.penaltyMinutes - right.penaltyMinutes ||
        compareNullableDates(left.lastAcceptedAt, right.lastAcceptedAt) ||
        left.uid - right.uid,
    );

    let previousKey = null;
    let previousRank = 0;
    return sorted.map((row, index) => {
        const key = `${row.solved}:${row.penaltyMinutes}`;
        const rank = key === previousKey ? previousRank : index + 1;
        previousKey = key;
        previousRank = rank;
        return {
            rank,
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
        };
    });
}

/**
 * Recompute ACM standings from authoritative finished submit records. Kept as
 * the compatibility facade: viewer filtering first, then viewer-independent
 * scoring.
 */
function computeScoreboard(contest, registrations, records, now = new Date(), includeFrozenOut = false) {
    const { cutoffAt, frozen } = projectionCutoff(contest, now, includeFrozenOut);
    const visible = selectVisibleRecords(contest, records, now, includeFrozenOut);
    const rows = computeStandingsFromRecords(contest, registrations, visible);
    return {
        contestId: contest._id,
        scoring: 'acm',
        generatedAt: now,
        frozen,
        cutoffAt,
        participantCount: rows.length,
        rows,
    };
}

function publicContest(contest, options = {}) {
    const now = contestInstant(options.now);
    return {
        contestId: contest._id,
        title: contest.title,
        description: contest.description,
        problemIds: [...contest.problemIds],
        startAt: contest.startAt,
        endAt: contest.endAt,
        freezeAt: contest.freezeAt || null,
        penaltyMinutes: contest.penaltyMinutes,
        scoring: 'acm',
        status: contest.status,
        state: contestState(contest, now),
        // The clock the response itself was decided with: clients anchor their
        // countdown to this instant instead of their own device clock, so a wrong
        // or drifting device time cannot move a deadline or show extra minutes.
        serverNow: now.toISOString(),
        participantCount: Number.isSafeInteger(options.participantCount) ? options.participantCount : 0,
        registered: options.registered === true,
        canManage: options.canManage === true,
        createdAt: contest.createdAt,
    };
}

module.exports = {
    CONTEST_ID_PATTERN,
    validateContestPayload,
    validateContestId,
    validateClarificationPayload,
    contestState,
    projectionCutoff,
    selectVisibleRecords,
    computeStandingsFromRecords,
    computeScoreboard,
    publicContest,
};

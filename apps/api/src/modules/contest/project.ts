/**
 * Pure, replay-safe contest projection.
 *
 * Standings are derived from authoritative submission records on every call.
 * There is no score counter, no clock except the `now` passed in, and no
 * mutation of the caller's arrays: projecting the same input twice produces
 * deep-equal standings. A duplicate callback (duplicate `recordId`) counts
 * once.
 */

import {
    PENALTY_MINUTES,
    type ContestPhase,
    type ContestProblemRef,
    type ProjectedCell,
    type ProjectedRow,
    type ProjectStandingsInput,
    type Standings,
    type StandingsView,
} from './types.ts';

/** Minimal contest clock used by phase math. */
export interface ContestClock {
    startAt: Date;
    endAt: Date;
    freezeMinutes: number;
}

const ACCEPTED_STATUS = 1;
const CANCELED_STATUS = 9;
/** WA, TLE, MLE, OLE, RE. CE and SE never solve and never add penalty. */
const PENALTY_STATUSES: ReadonlySet<number> = new Set([2, 3, 4, 5, 6]);
/** A pending submit increments `pending` and neither solves nor penalizes. */
const PENDING_LIFECYCLES: ReadonlySet<string> = new Set([
    'queued',
    'preparing',
    'compiling',
    'running',
    'checking',
]);
const SUBMIT_PURPOSE = 'submit';
const MS_PER_MINUTE = 60_000;

/** Instant after which submissions are hidden from the public view. */
export function freezeInstant(contest: ContestClock): Date {
    return new Date(contest.endAt.getTime() - contest.freezeMinutes * MS_PER_MINUTE);
}

export function contestPhase(contest: ContestClock, now: Date): ContestPhase {
    if (now.getTime() < contest.startAt.getTime()) {
        return 'upcoming';
    }
    if (now.getTime() >= contest.endAt.getTime()) {
        return 'ended';
    }
    if (contest.freezeMinutes > 0 && now.getTime() >= freezeInstant(contest).getTime()) {
        return 'frozen';
    }
    return 'live';
}

interface PreparedRecord {
    recordId: string;
    uid: number;
    problemId: number;
    lifecycle: string;
    status: number;
    at: Date;
}

function compareStrings(a: string, b: string): number {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

/**
 * Parse, validate, dedupe and window the raw records. Returns the records that
 * count for the given view, ordered by createdAt then recordId ascending.
 * The input array is never mutated.
 */
function prepareRecords(
    contest: ContestClock,
    records: ReadonlyArray<ProjectStandingsInput['records'][number]>,
    now: Date,
    view: StandingsView,
): PreparedRecord[] {
    const candidates: PreparedRecord[] = [];
    for (const record of records) {
        if (record.purpose !== SUBMIT_PURPOSE) continue;
        if (record.lifecycle === 'canceled') continue;
        if (record.status === CANCELED_STATUS) continue;
        const at = new Date(record.createdAt);
        if (Number.isNaN(at.getTime())) continue;
        candidates.push({
            recordId: record.recordId,
            uid: record.uid,
            problemId: record.problemId,
            lifecycle: record.lifecycle,
            status: record.status,
            at,
        });
    }

    candidates.sort(
        (a, b) => a.at.getTime() - b.at.getTime() || compareStrings(a.recordId, b.recordId),
    );

    // Dedupe by recordId, keeping the first occurrence in sorted order.
    const byRecordId = new Map<string, PreparedRecord>();
    for (const candidate of candidates) {
        if (!byRecordId.has(candidate.recordId)) {
            byRecordId.set(candidate.recordId, candidate);
        }
    }

    // Before the contest starts, ignore every record.
    if (now.getTime() < contest.startAt.getTime()) {
        return [];
    }

    let windowed = [...byRecordId.values()].filter(
        (record) =>
            record.at.getTime() >= contest.startAt.getTime() &&
            record.at.getTime() < contest.endAt.getTime(),
    );

    // A frozen public view hides records at or after the freeze instant.
    // The live view during freeze, and both views after the end, see them.
    if (view === 'public' && contestPhase(contest, now) === 'frozen') {
        const freeze = freezeInstant(contest);
        windowed = windowed.filter((record) => record.at.getTime() < freeze.getTime());
    }

    return windowed;
}

interface CellState {
    solved: boolean;
    wrong: number;
    pending: number;
    acceptedAt: Date | null;
}

export function projectStandings(input: ProjectStandingsInput): Standings {
    const { contest, now, view, registrations, records } = input;
    const phase = contestPhase(contest, now);

    // Registered display names: duplicate uids keep the first name.
    const displayNames = new Map<number, string>();
    for (const registration of registrations) {
        if (!displayNames.has(registration.uid)) {
            displayNames.set(registration.uid, registration.displayName);
        }
    }

    // Contest problem labels, in contest.problems order.
    const labels = new Map<number, string>();
    for (const problem of contest.problems) {
        if (!labels.has(problem.problemId)) {
            labels.set(problem.problemId, problem.label);
        }
    }

    const prepared = prepareRecords(contest, records, now, view);

    const states = new Map<string, CellState>();
    for (const record of prepared) {
        if (!displayNames.has(record.uid)) continue;
        if (!labels.has(record.problemId)) continue;
        const key = `${record.uid}:${record.problemId}`;
        let state = states.get(key);
        if (!state) {
            state = { solved: false, wrong: 0, pending: 0, acceptedAt: null };
            states.set(key, state);
        }
        // Everything after the first AC is ignored.
        if (state.solved) continue;
        if (PENDING_LIFECYCLES.has(record.lifecycle)) {
            state.pending += 1;
            continue;
        }
        if (record.lifecycle === 'finished' && record.status === ACCEPTED_STATUS) {
            state.solved = true;
            state.acceptedAt = record.at;
            continue;
        }
        if (PENALTY_STATUSES.has(record.status)) {
            state.wrong += 1;
        }
        // CE, SE and any other status neither solve nor penalize.
    }

    const rows: ProjectedRow[] = [];
    for (const [uid, displayName] of displayNames) {
        const problems: Record<string, ProjectedCell> = {};
        let solved = 0;
        let penaltyMinutes = 0;
        for (const problem of contest.problems as ContestProblemRef[]) {
            const state = states.get(`${uid}:${problem.problemId}`);
            const minutes = state?.acceptedAt
                ? Math.max(
                      0,
                      Math.floor(
                          (state.acceptedAt.getTime() - contest.startAt.getTime()) / MS_PER_MINUTE,
                      ),
                  )
                : null;
            const cell: ProjectedCell = {
                problemId: problem.problemId,
                label: problem.label,
                solved: state?.solved ?? false,
                wrongBeforeAccept: state?.wrong ?? 0,
                pending: state?.pending ?? 0,
                acceptedAt: state?.acceptedAt ? state.acceptedAt.toISOString() : null,
                minutes,
            };
            problems[problem.label] = cell;
            if (cell.solved) {
                solved += 1;
                penaltyMinutes += (minutes ?? 0) + PENALTY_MINUTES * cell.wrongBeforeAccept;
            }
        }
        rows.push({ uid, displayName, solved, penaltyMinutes, rank: 0, problems });
    }

    rows.sort(
        (a, b) =>
            b.solved - a.solved || a.penaltyMinutes - b.penaltyMinutes || a.uid - b.uid,
    );

    // Competition ranking: ties share a rank and the next rank skips.
    let rank = 0;
    for (let i = 0; i < rows.length; i += 1) {
        const previous = rows[i - 1];
        if (
            i === 0 ||
            previous.solved !== rows[i].solved ||
            previous.penaltyMinutes !== rows[i].penaltyMinutes
        ) {
            rank = i + 1;
        }
        rows[i].rank = rank;
    }

    return {
        contestId: contest._id,
        view,
        frozen: phase === 'frozen' && view === 'public',
        revealed: now.getTime() >= contest.endAt.getTime(),
        phase,
        generatedAt: now.toISOString(),
        columns: contest.problems.map((problem) => ({
            problemId: problem.problemId,
            label: problem.label,
        })),
        rows,
    };
}

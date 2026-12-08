import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    contestPhase,
    freezeInstant,
    projectStandings,
} from '../../apps/api/src/modules/contest/project.ts';
import type {
    ContestRecordInput,
    ProjectStandingsInput,
    Standings,
    StandingsView,
} from '../../apps/api/src/modules/contest/types.ts';

const START = new Date('2024-05-01T10:00:00.000Z');
const END = new Date('2024-05-01T13:00:00.000Z');

interface ContestFixture {
    _id: string;
    startAt: Date;
    endAt: Date;
    freezeMinutes: number;
    problems: Array<{ problemId: number; label: string }>;
}

function makeContest(freezeMinutes = 0): ContestFixture {
    return {
        _id: 'a'.repeat(24),
        startAt: START,
        endAt: END,
        freezeMinutes,
        problems: [
            { problemId: 1, label: 'A' },
            { problemId: 2, label: 'B' },
        ],
    };
}

function makeRecords(overrides: Partial<ContestRecordInput>[]): ContestRecordInput[] {
    return overrides.map((override, index) => ({
        recordId: `r${index + 1}`,
        uid: 1,
        problemId: 1,
        purpose: 'submit',
        lifecycle: 'finished',
        status: 1,
        createdAt: '2024-05-01T10:30:00.000Z',
        ...override,
    }));
}

interface ProjectOptions {
    now: Date;
    view?: StandingsView;
    freezeMinutes?: number;
    registrations?: Array<{ uid: number; displayName: string }>;
    records: ContestRecordInput[];
}

function project(options: ProjectOptions): Standings {
    return projectStandings({
        contest: makeContest(options.freezeMinutes ?? 0),
        now: options.now,
        view: options.view ?? 'public',
        registrations: options.registrations ?? [{ uid: 1, displayName: 'Alice' }],
        records: options.records,
    });
}

const DURING = new Date('2024-05-01T11:00:00.000Z');
const AC_AT = '2024-05-01T10:30:00.000Z';

function zeroCell(problemId: number, label: string) {
    return {
        problemId,
        label,
        solved: false,
        wrongBeforeAccept: 0,
        pending: 0,
        acceptedAt: null,
        minutes: null,
    };
}

test('projecting the same input twice is deep-equal and does not mutate inputs', () => {
    const records = makeRecords([
        { recordId: 'x1', status: 2, createdAt: '2024-05-01T10:10:00.000Z' },
        { recordId: 'x2', status: 1, createdAt: AC_AT },
        { lifecycle: 'running', status: 2, createdAt: '2024-05-01T10:40:00.000Z' },
    ]);
    const registrations = [
        { uid: 1, displayName: 'Alice' },
        { uid: 2, displayName: 'Bob' },
    ];
    const input: ProjectStandingsInput = {
        contest: makeContest(0),
        now: DURING,
        view: 'public',
        registrations,
        records,
    };
    const recordsSnapshot = makeRecords(
        records.map((record) => ({ ...record })),
    );
    const first = projectStandings(input);
    const second = projectStandings(input);

    assert.deepEqual(second, first);
    assert.deepEqual(records, recordsSnapshot);
    assert.deepEqual(registrations, [
        { uid: 1, displayName: 'Alice' },
        { uid: 2, displayName: 'Bob' },
    ]);
    assert.equal(first.contestId, 'a'.repeat(24));
    assert.equal(first.generatedAt, DURING.toISOString());
    assert.deepEqual(first.columns, [
        { problemId: 1, label: 'A' },
        { problemId: 2, label: 'B' },
    ]);
});

test('a duplicate recordId counts once, keeping the first after sorting', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { recordId: 'dup', uid: 1, problemId: 1, status: 1, createdAt: '2024-05-01T10:30:00.000Z' },
            { recordId: 'dup', uid: 1, problemId: 1, status: 2, createdAt: '2024-05-01T10:50:00.000Z' },
            { recordId: 'same', uid: 1, problemId: 2, status: 2, createdAt: '2024-05-01T10:10:00.000Z' },
            { recordId: 'same', uid: 1, problemId: 2, status: 2, createdAt: '2024-05-01T10:15:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.equal(row.solved, 1);
    assert.equal(row.penaltyMinutes, 30);
    assert.deepEqual(row.problems.A, {
        problemId: 1,
        label: 'A',
        solved: true,
        wrongBeforeAccept: 0,
        pending: 0,
        acceptedAt: '2024-05-01T10:30:00.000Z',
        minutes: 30,
    });
    assert.equal(row.problems.B.wrongBeforeAccept, 1);
    assert.equal(row.problems.B.solved, false);
});

test('records with purpose "run" are ignored', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { purpose: 'run', status: 1, createdAt: AC_AT },
            { recordId: 'r2', purpose: 'run', status: 2, createdAt: '2024-05-01T10:20:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.equal(row.solved, 0);
    assert.equal(row.penaltyMinutes, 0);
    assert.deepEqual(row.problems.A, zeroCell(1, 'A'));
});

test('canceled status and canceled lifecycle are ignored', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 9, createdAt: AC_AT },
            { recordId: 'c2', lifecycle: 'canceled', status: 1, createdAt: AC_AT },
            { recordId: 'c3', status: 1, createdAt: AC_AT },
        ]),
    });

    const row = standings.rows[0];
    assert.equal(row.solved, 1);
    assert.equal(row.penaltyMinutes, 30);
    assert.equal(row.problems.A.acceptedAt, AC_AT);
});

test('CE and SE never penalize and never block a later AC', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 7, createdAt: '2024-05-01T10:05:00.000Z' },
            { recordId: 'r2', status: 8, createdAt: '2024-05-01T10:10:00.000Z' },
            { recordId: 'r3', status: 1, createdAt: '2024-05-01T10:20:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.deepEqual(row.problems.A, {
        problemId: 1,
        label: 'A',
        solved: true,
        wrongBeforeAccept: 0,
        pending: 0,
        acceptedAt: '2024-05-01T10:20:00.000Z',
        minutes: 20,
    });
    assert.equal(row.penaltyMinutes, 20);
});

test('TLE, MLE, OLE and RE before the first AC each add one penalty', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 3, createdAt: '2024-05-01T10:05:00.000Z' },
            { recordId: 'r2', status: 4, createdAt: '2024-05-01T10:06:00.000Z' },
            { recordId: 'r3', status: 5, createdAt: '2024-05-01T10:07:00.000Z' },
            { recordId: 'r4', status: 6, createdAt: '2024-05-01T10:08:00.000Z' },
            { recordId: 'r5', status: 1, createdAt: '2024-05-01T10:20:00.000Z' },
        ]),
    });
    assert.equal(standings.rows[0].problems.A.wrongBeforeAccept, 4);
    assert.equal(standings.rows[0].problems.A.solved, true);
    assert.equal(standings.rows[0].penaltyMinutes, 20 + 20 * 4);
});

test('a wrong answer before the first AC adds 20 penalty minutes', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 2, createdAt: '2024-05-01T10:10:00.000Z' },
            { recordId: 'r2', status: 1, createdAt: '2024-05-01T10:30:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.deepEqual(row.problems.A, {
        problemId: 1,
        label: 'A',
        solved: true,
        wrongBeforeAccept: 1,
        pending: 0,
        acceptedAt: '2024-05-01T10:30:00.000Z',
        minutes: 30,
    });
    assert.equal(row.penaltyMinutes, 50);
});

test('a wrong answer after the AC adds no extra penalty', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 1, createdAt: '2024-05-01T10:30:00.000Z' },
            { recordId: 'r2', status: 2, createdAt: '2024-05-01T11:00:00.000Z' },
            { recordId: 'r3', lifecycle: 'running', status: 2, createdAt: '2024-05-01T11:10:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.equal(row.problems.A.wrongBeforeAccept, 0);
    assert.equal(row.problems.A.pending, 0);
    assert.equal(row.problems.A.minutes, 30);
    assert.equal(row.penaltyMinutes, 30);
});

test('records outside the window are ignored, invalid dates are skipped', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { status: 1, createdAt: '2024-05-01T09:59:59.999Z' },
            { recordId: 'r2', status: 2, createdAt: 'not-a-date' },
            { recordId: 'r3', status: 2, createdAt: '2024-05-01T13:00:00.000Z' },
            { recordId: 'r4', status: 2, createdAt: '2024-05-01T10:00:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.equal(row.problems.A.wrongBeforeAccept, 1);
    assert.equal(row.solved, 0);
    // Unsolved problems add 0 penalty minutes.
    assert.equal(row.penaltyMinutes, 0);
});

test('a pending submit does not solve or penalize, even after an AC', () => {
    const standings = project({
        now: DURING,
        records: makeRecords([
            { lifecycle: 'running', status: 2, createdAt: '2024-05-01T10:10:00.000Z' },
            { recordId: 'r2', lifecycle: 'queued', status: 2, createdAt: '2024-05-01T10:15:00.000Z' },
            { recordId: 'r3', status: 1, createdAt: '2024-05-01T10:20:00.000Z' },
            { recordId: 'r4', lifecycle: 'checking', status: 2, createdAt: '2024-05-01T10:40:00.000Z' },
        ]),
    });

    const row = standings.rows[0];
    assert.deepEqual(row.problems.A, {
        problemId: 1,
        label: 'A',
        solved: true,
        wrongBeforeAccept: 0,
        pending: 2,
        acceptedAt: '2024-05-01T10:20:00.000Z',
        minutes: 20,
    });
    assert.equal(row.penaltyMinutes, 20);
});

test('freeze hides a post-freeze AC from the public view and shows it on live', () => {
    const records = makeRecords([
        { status: 1, createdAt: '2024-05-01T12:15:00.000Z' },
    ]);
    const now = new Date('2024-05-01T12:30:00.000Z');

    assert.equal(freezeInstant(makeContest(60)).toISOString(), '2024-05-01T12:00:00.000Z');
    assert.equal(contestPhase(makeContest(60), now), 'frozen');

    const publicView = project({ now, freezeMinutes: 60, records });
    assert.equal(publicView.phase, 'frozen');
    assert.equal(publicView.frozen, true);
    assert.equal(publicView.revealed, false);
    assert.deepEqual(publicView.rows[0].problems.A, zeroCell(1, 'A'));
    assert.equal(publicView.rows[0].solved, 0);
    assert.equal(publicView.rows[0].penaltyMinutes, 0);

    const liveView = project({ now, freezeMinutes: 60, records, view: 'live' });
    assert.equal(liveView.phase, 'frozen');
    assert.equal(liveView.frozen, false);
    assert.equal(liveView.revealed, false);
    assert.equal(liveView.rows[0].problems.A.solved, true);
    assert.equal(liveView.rows[0].problems.A.acceptedAt, '2024-05-01T12:15:00.000Z');
});

test('after endAt the public view sees every in-window record and the contest is revealed', () => {
    const records = makeRecords([
        { status: 1, createdAt: '2024-05-01T12:15:00.000Z' },
    ]);
    const now = new Date('2024-05-01T13:30:00.000Z');

    assert.equal(contestPhase(makeContest(60), now), 'ended');

    const publicView = project({ now, freezeMinutes: 60, records });
    assert.equal(publicView.phase, 'ended');
    assert.equal(publicView.frozen, false);
    assert.equal(publicView.revealed, true);
    assert.equal(publicView.rows[0].problems.A.solved, true);
    assert.equal(publicView.rows[0].problems.A.minutes, 135);

    const liveView = project({ now, freezeMinutes: 60, records, view: 'live' });
    assert.deepEqual(liveView.rows[0].problems.A, publicView.rows[0].problems.A);
});

test('before startAt registrants appear with zeros and records are ignored', () => {
    const now = new Date('2024-05-01T09:00:00.000Z');
    const standings = project({
        now,
        registrations: [
            { uid: 1, displayName: 'Alice' },
            { uid: 2, displayName: 'Bob' },
        ],
        records: makeRecords([
            { uid: 1, status: 1, createdAt: AC_AT },
            { recordId: 'r2', uid: 2, status: 2, createdAt: AC_AT },
        ]),
    });

    assert.equal(contestPhase(makeContest(0), now), 'upcoming');
    assert.equal(standings.phase, 'upcoming');
    assert.equal(standings.frozen, false);
    assert.equal(standings.revealed, false);
    assert.equal(standings.rows.length, 2);
    for (const row of standings.rows) {
        assert.equal(row.solved, 0);
        assert.equal(row.penaltyMinutes, 0);
        assert.equal(row.rank, 1);
        assert.deepEqual(row.problems.A, zeroCell(1, 'A'));
        assert.deepEqual(row.problems.B, zeroCell(2, 'B'));
    }
});

test('competition ranking: ties share the rank and the next rank skips', () => {
    const standings = project({
        now: new Date('2024-05-01T12:00:00.000Z'),
        registrations: [
            { uid: 3, displayName: 'Cara' },
            { uid: 1, displayName: 'Alice' },
            { uid: 2, displayName: 'Bob' },
        ],
        records: makeRecords([
            { uid: 1, status: 1, createdAt: '2024-05-01T10:30:00.000Z' },
            { recordId: 'r2', uid: 2, status: 1, createdAt: '2024-05-01T10:30:00.000Z' },
            { recordId: 'r3', uid: 3, status: 1, createdAt: '2024-05-01T10:40:00.000Z' },
        ]),
    });

    assert.deepEqual(
        standings.rows.map((row) => ({ uid: row.uid, rank: row.rank, penaltyMinutes: row.penaltyMinutes })),
        [
            { uid: 1, rank: 1, penaltyMinutes: 30 },
            { uid: 2, rank: 1, penaltyMinutes: 30 },
            { uid: 3, rank: 3, penaltyMinutes: 40 },
        ],
    );
});

test('unregistered uids and unknown problemIds are ignored; duplicate registrations keep the first name', () => {
    const standings = project({
        now: DURING,
        registrations: [
            { uid: 1, displayName: 'Alice' },
            { uid: 1, displayName: 'Alice Clone' },
        ],
        records: makeRecords([
            { uid: 99, status: 1, createdAt: AC_AT },
            { recordId: 'r2', uid: 1, problemId: 42, status: 1, createdAt: AC_AT },
            { recordId: 'r3', uid: 1, problemId: 1, status: 2, createdAt: '2024-05-01T10:10:00.000Z' },
        ]),
    });

    assert.equal(standings.rows.length, 1);
    const row = standings.rows[0];
    assert.equal(row.displayName, 'Alice');
    assert.deepEqual(row.problems.A, {
        problemId: 1,
        label: 'A',
        solved: false,
        wrongBeforeAccept: 1,
        pending: 0,
        acceptedAt: null,
        minutes: null,
    });
    assert.deepEqual(row.problems.B, zeroCell(2, 'B'));
    assert.equal(row.penaltyMinutes, 0);
});

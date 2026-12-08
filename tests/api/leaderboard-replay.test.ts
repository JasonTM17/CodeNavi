import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { computeLeaderboard } = createRequire(import.meta.url)('../../apps/api/src/domain/leaderboard.cjs');

const now = new Date('2026-11-28T00:00:00.000Z');

function record(uid: number, pid: number, createdAt: Date, verdict: string) {
    return {
        uid,
        pid,
        codenavi: { verdict, createdAt },
    };
}

test('the same records produce the same ranking on a second call', () => {
    const records = [
        record(4, 1, new Date('2026-01-01T00:10:00.000Z'), 'WA'),
        record(1, 9, new Date('2026-01-01T00:20:00.000Z'), 'AC'),
        record(1, 9, new Date('2026-01-01T00:30:00.000Z'), 'AC'),
        record(2, 9, new Date('2026-01-01T00:00:00.000Z'), 'AC'),
        record(2, 8, new Date('2026-01-01T00:10:00.000Z'), 'AC'),
        record(1, 8, new Date('2026-01-01T00:40:00.000Z'), 'WA'),
        record(3, 9, new Date('2026-01-01T00:20:00.000Z'), 'AC'),
        record(3, 8, new Date('2026-01-01T00:30:00.000Z'), 'WA'),
    ];
    const profiles = [
        { uid: 1, displayName: 'Alice' },
        { uid: 2, displayName: 'Bob' },
    ];
    const before = structuredClone(records);

    const first = computeLeaderboard(records, profiles, now);
    const second = computeLeaderboard(records, profiles, now);

    assert.deepEqual(records, before);
    assert.deepEqual(
        second.rows.map((row: { rank: number; uid: number }) => ({ rank: row.rank, uid: row.uid })),
        first.rows.map((row: { rank: number; uid: number }) => ({ rank: row.rank, uid: row.uid })),
    );
    assert.deepEqual(second, first);
    assert.deepEqual(
        first.rows.map((row: { rank: number; uid: number }) => ({ rank: row.rank, uid: row.uid })),
        [
            { rank: 1, uid: 2 },
            { rank: 2, uid: 3 },
            { rank: 3, uid: 1 },
            { rank: 4, uid: 4 },
        ],
    );
});

test('two AC records for one pid count as one solved problem', () => {
    const records = [
        record(1, 7, new Date('2026-01-01T00:00:00.000Z'), 'AC'),
        record(1, 7, new Date('2026-01-01T00:05:00.000Z'), 'AC'),
    ];
    const board = computeLeaderboard(records, [{ uid: 1, displayName: 'Alice' }], now);

    assert.equal(board.rows.length, 1);
    assert.equal(board.rows[0].uid, 1);
    assert.equal(board.rows[0].solved, 1);
    assert.equal(board.rows[0].accepted, 2);
    assert.equal(board.rows[0].submissions, 2);
});

test('a non-AC record increases submissions but not solved', () => {
    const profiles = [{ uid: 1, displayName: 'Alice' }];
    const accepted = record(1, 7, new Date('2026-01-01T00:00:00.000Z'), 'AC');
    const before = computeLeaderboard([accepted], profiles, now);
    const after = computeLeaderboard(
        [accepted, record(1, 8, new Date('2026-01-01T00:05:00.000Z'), 'WA')],
        profiles,
        now,
    );

    assert.equal(before.rows[0].solved, 1);
    assert.equal(before.rows[0].submissions, 1);
    assert.equal(after.rows[0].solved, before.rows[0].solved);
    assert.equal(after.rows[0].submissions, before.rows[0].submissions + 1);
    assert.equal(after.rows[0].accepted, 1);
});

test('displayName comes from the profile and a missing profile does not throw', () => {
    const records = [
        record(1, 7, new Date('2026-01-01T00:00:00.000Z'), 'AC'),
        record(2, 7, new Date('2026-01-01T00:01:00.000Z'), 'AC'),
    ];
    const profiles = [{ uid: 1, displayName: 'Alice' }];

    const board = computeLeaderboard(records, profiles, now);
    const named = board.rows.find((row: { uid: number }) => row.uid === 1);
    const missing = board.rows.find((row: { uid: number }) => row.uid === 2);

    assert.equal(named.displayName, 'Alice');
    assert.equal(missing.displayName, null);
    assert.doesNotThrow(() => computeLeaderboard(records, [], now));
    assert.equal(computeLeaderboard(records, [], now).rows.every((row: { displayName: string | null }) => row.displayName === null), true);
});

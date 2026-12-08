import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { handleContestHttpApi } from '../../apps/api/src/contexts/contest/http.ts';
import { requirePerm } from '../../apps/api/src/transport/api-context.ts';
import type { ApiContext } from '../../apps/api/src/transport/api-context.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const contestDomain = require('../../apps/api/src/domain/contest.cjs');

/**
 * Granular property coverage for the wired contest path: `computeScoreboard`
 * in `domain/contest.cjs` and `handleContestHttpApi` in
 * `contexts/contest/http.ts`.
 *
 * These cases were ported from the pre-standalone contest lifecycle that used
 * to sit next to the wired one (`contest-service.ts`, `project.ts`,
 * `routes.ts`, `types.ts`, retired together with ADR 0009's tracked orphans).
 * The retired projection had a wider vocabulary than the live one, so two of
 * its properties are deliberately *not* ported: duplicate-`recordId`
 * suppression, which the live single-`_id` query makes unreachable, and the
 * draft / slug / private-visibility lifecycle, which no surface ever served.
 */

const START_AT = new Date('2026-01-01T10:00:00Z');
const END_AT = new Date('2026-01-01T12:00:00Z');
const FREEZE_AT = new Date('2026-01-01T11:00:00Z');
const PENALTY_MINUTES = 20;

function atMinute(minute: number) {
    return new Date(+START_AT + minute * 60000);
}

function contest(overrides: any = {}) {
    return {
        _id: '11111111-1111-4111-8111-111111111111',
        title: 'Projection Cup',
        problemIds: [1, 2],
        startAt: START_AT,
        endAt: END_AT,
        freezeAt: FREEZE_AT,
        penaltyMinutes: PENALTY_MINUTES,
        status: 'published',
        ...overrides,
    };
}

function registration(uid: number, joinedMinute: number, displayName = `User ${uid}`, overrides: any = {}) {
    return { uid, displayName, joinedAt: atMinute(joinedMinute), ...overrides };
}

function record(uid: number, pid: number, minute: number, verdict: string, suffix: number, overrides: any = {}) {
    return {
        _id: String(suffix).padStart(24, '0'),
        uid,
        pid,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            createdAt: atMinute(minute),
            ...overrides,
        },
    };
}

function rowOf(board: any, uid: number) {
    return board.rows.find((row: any) => row.uid === uid);
}

function project(contestInput: any, registrations: any[], records: any[], now: Date, includeFrozenOut = false) {
    return contestDomain.computeScoreboard(contestInput, registrations, records, now, includeFrozenOut);
}

// --- projection determinism -------------------------------------------------

test('the same replay is deep-equal twice and never mutates its inputs', () => {
    const base = contest();
    const registrations = [registration(1, -30), registration(2, 5)];
    const records = [
        record(1, 1, 10, 'WA', 1),
        record(1, 1, 20, 'AC', 2),
        record(2, 1, 15, 'AC', 3),
    ];
    const frozenRegistrations = structuredClone(registrations);
    const frozenRecords = structuredClone(records);
    const frozenContest = structuredClone(base);
    const now = atMinute(90);

    const first = project(base, registrations, records, now);
    const second = project(base, registrations, records, now);
    assert.deepEqual(second.rows, first.rows);
    assert.deepEqual(records, frozenRecords);
    assert.deepEqual(registrations, frozenRegistrations);
    assert.deepEqual(base, frozenContest);
});

test('rows are ordered by the board key, not by the order records arrived', () => {
    const board = project(
        contest(),
        [registration(7, 0), registration(9, 0)],
        [
            record(9, 1, 5, 'AC', 1),
            record(7, 1, 30, 'AC', 2),
            record(7, 2, 40, 'AC', 3),
        ],
        atMinute(60),
        true,
    );
    assert.deepEqual(board.rows.map((row: any) => row.uid), [7, 9]);
});

// --- record filtering -------------------------------------------------------

test('a run record never scores, even when it is the only accepted verdict', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 10, 'AC', 1, { purpose: 'run' })],
        atMinute(60),
        true,
    );
    assert.equal(rowOf(board, 1).solved, 0);
    assert.equal(rowOf(board, 1).attempts, 0);
    assert.equal(rowOf(board, 1).problems['1'].nonScoring, 0);
});

test('only a finished record counts: running, queued and canceled are skipped', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [
            record(1, 1, 10, 'AC', 1, { lifecycle: 'running' }),
            record(1, 1, 20, 'AC', 2, { lifecycle: 'queued' }),
            record(1, 1, 30, 'AC', 3, { lifecycle: 'canceled' }),
        ],
        atMinute(60),
        true,
    );
    assert.equal(rowOf(board, 1).solved, 0);
    assert.deepEqual(board.rows.map((row: any) => row.attempts), [0]);
});

test('a record without a usable createdAt is skipped instead of poisoning the board', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 10, 'AC', 1, { createdAt: '2026-01-01T10:10:00Z' })],
        atMinute(60),
        true,
    );
    assert.equal(rowOf(board, 1).solved, 0);
    assert.equal(rowOf(board, 1).problems['1'].attempts, 0);
});

test('records outside the contest window are ignored at both edges', () => {
    const board = project(
        contest(),
        [registration(1, -60), registration(2, -60)],
        [record(1, 1, -5, 'AC', 1), record(2, 1, 120, 'AC', 2)],
        atMinute(180),
        true,
    );
    assert.equal(rowOf(board, 1).solved, 0);
    assert.equal(rowOf(board, 2).solved, 0);
    assert.equal(board.participantCount, 2);
});

test('a record for a problem outside the contest is ignored entirely', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 99, 10, 'AC', 1)],
        atMinute(60),
        true,
    );
    assert.equal(rowOf(board, 1).solved, 0);
    assert.deepEqual(Object.keys(rowOf(board, 1).problems), ['1', '2']);
});

test('an unregistered uid never appears on the board', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 10, 'AC', 1), record(555, 1, 5, 'AC', 2)],
        atMinute(60),
        true,
    );
    assert.deepEqual(board.rows.map((row: any) => row.uid), [1]);
});

// --- verdict accounting -----------------------------------------------------

test('each of WA, RE, TLE, MLE and OLE before the AC adds one penalty', () => {
    const verdicts = ['WA', 'RE', 'TLE', 'MLE', 'OLE'];
    const board = project(
        contest(),
        [registration(1, 0)],
        [
            ...verdicts.map((verdict, index) => record(1, 1, 5 + index, verdict, index + 1)),
            record(1, 1, 60, 'AC', 9),
        ],
        atMinute(90),
        true,
    );
    const cell = rowOf(board, 1).problems['1'];
    assert.equal(cell.attempts, 6);
    assert.equal(cell.solved, true);
    assert.equal(cell.penaltyMinutes, 60 + 5 * PENALTY_MINUTES);
    assert.equal(rowOf(board, 1).attempts, 6);
});

test('a wrong answer before the first AC costs elapsed time plus one penalty', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 10, 'WA', 1), record(1, 1, 20, 'AC', 2)],
        atMinute(60),
        true,
    );
    assert.equal(rowOf(board, 1).penaltyMinutes, 20 + PENALTY_MINUTES);
});

test('a non-penalty verdict is tallied apart and never blocks a later AC', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 5, 'CE', 1), record(1, 1, 6, 'IE', 2), record(1, 1, 30, 'AC', 3)],
        atMinute(60),
        true,
    );
    const cell = rowOf(board, 1).problems['1'];
    assert.equal(cell.nonScoring, 2);
    assert.equal(cell.attempts, 1);
    assert.equal(cell.solved, true);
    assert.equal(cell.penaltyMinutes, 30);
    assert.equal(rowOf(board, 1).attempts, 1);
});

test('a record for the same problem after the AC changes nothing', () => {
    const before = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 20, 'AC', 1)],
        atMinute(60),
        true,
    );
    const after = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 20, 'AC', 1), record(1, 1, 40, 'WA', 2), record(1, 1, 50, 'AC', 3)],
        atMinute(60),
        true,
    );
    assert.deepEqual(after.rows, before.rows);
});

test('two accepted solves sum their penalties and keep the later accepted time', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 20, 'AC', 1), record(1, 2, 45, 'WA', 2), record(1, 2, 50, 'AC', 3)],
        atMinute(60),
        true,
    );
    const row = rowOf(board, 1);
    assert.equal(row.solved, 2);
    assert.equal(row.penaltyMinutes, 20 + (50 + PENALTY_MINUTES));
    assert.equal(+row.lastAcceptedAt, +atMinute(50));
});

// --- registration semantics -------------------------------------------------

test('a registration at or after the close is excluded from the board', () => {
    const board = project(
        contest(),
        [registration(1, 120), registration(2, 121)],
        [],
        atMinute(180),
        true,
    );
    assert.equal(board.participantCount, 0);
    assert.deepEqual(board.rows, []);
});

test('a registration without a usable joinedAt is excluded', () => {
    const board = project(
        contest(),
        [registration(1, 0, 'Ghost', { joinedAt: undefined })],
        [],
        atMinute(60),
        true,
    );
    assert.deepEqual(board.rows, []);
});

test('records made before a participant registered do not count for them', () => {
    const board = project(
        contest(),
        [registration(1, 30)],
        [record(1, 1, 10, 'AC', 1), record(1, 1, 40, 'WA', 2), record(1, 1, 50, 'AC', 3)],
        atMinute(60),
        true,
    );
    const row = rowOf(board, 1);
    assert.equal(row.solved, 1);
    assert.equal(row.attempts, 2);
    assert.equal(row.penaltyMinutes, 50 + PENALTY_MINUTES);
});

// --- freeze / reveal --------------------------------------------------------

test('the public board hides a post-freeze AC while the full board reveals it', () => {
    const records = [record(1, 1, 75, 'AC', 1)];
    const publicBoard = project(contest(), [registration(1, 0)], records, atMinute(90), false);
    assert.equal(publicBoard.frozen, true);
    assert.equal(+publicBoard.cutoffAt, +FREEZE_AT);
    assert.equal(rowOf(publicBoard, 1).solved, 0);

    const fullBoard = project(contest(), [registration(1, 0)], records, atMinute(90), true);
    assert.equal(fullBoard.frozen, false);
    assert.equal(+fullBoard.cutoffAt, +END_AT);
    assert.equal(rowOf(fullBoard, 1).solved, 1);
});

test('the freeze only bites while the contest is still running', () => {
    const board = project(contest(), [registration(1, 0)], [], atMinute(180), false);
    assert.equal(board.frozen, false);
    assert.equal(+board.cutoffAt, +END_AT);
});

test('after the close the public board reveals every in-window record', () => {
    const board = project(
        contest(),
        [registration(1, 0)],
        [record(1, 1, 65, 'AC', 1), record(1, 2, 75, 'AC', 2)],
        atMinute(180),
        false,
    );
    assert.equal(board.frozen, false);
    assert.equal(rowOf(board, 1).solved, 2);
});

test('a contest without a freeze is never reported as frozen', () => {
    const board = project(
        contest({ freezeAt: null }),
        [registration(1, 0)],
        [record(1, 1, 65, 'AC', 1)],
        atMinute(90),
        false,
    );
    assert.equal(board.frozen, false);
    assert.equal(+board.cutoffAt, +END_AT);
    assert.equal(rowOf(board, 1).solved, 1);
});

test('the projection is window-bounded rather than wall-clock bounded', () => {
    // Recorded deliberately: `generatedAt` is informational, and the cutoff is
    // the freeze or the close. A record inside the window is therefore counted
    // even if it is dated after the supplied `now`, which is only reachable
    // through clock skew or a hand-built replay, not through the HTTP surface.
    const board = project(contest(), [registration(1, 0)], [record(1, 1, 60, 'AC', 1)], atMinute(10), true);
    assert.equal(+board.generatedAt, +atMinute(10));
    assert.equal(rowOf(board, 1).solved, 1);
});

// --- ranking ----------------------------------------------------------------

test('competition ranking: ties share the rank and the next rank skips', () => {
    const board = project(
        contest(),
        [registration(1, 0), registration(2, 0), registration(3, 0)],
        [
            record(1, 1, 10, 'AC', 1),
            record(2, 1, 10, 'AC', 2),
            record(3, 1, 20, 'AC', 3),
        ],
        atMinute(60),
        true,
    );
    assert.deepEqual(
        board.rows.map((row: any) => [row.rank, row.uid]),
        [[1, 1], [1, 2], [3, 3]],
    );
});

test('an exact board-key tie is broken by the last accept, then by uid', () => {
    const board = project(
        contest(),
        [registration(1, 0), registration(2, 0), registration(3, 0)],
        [
            record(1, 1, 10, 'AC', 1),
            record(1, 2, 70, 'AC', 2),
            record(2, 1, 30, 'AC', 3),
            record(2, 2, 50, 'AC', 4),
            record(3, 1, 30, 'AC', 5),
            record(3, 2, 50, 'AC', 6),
        ],
        atMinute(90),
        true,
    );
    assert.deepEqual(
        board.rows.map((row: any) => row.uid),
        [2, 3, 1],
    );
    // Ranking is keyed on the board key alone (solved, penalty); the last accept
    // and the uid order the rows without promoting one of them above the others.
    assert.deepEqual(board.rows.map((row: any) => row.rank), [1, 1, 1]);
});

test('zero-score registrants still appear so the board matches the roster', () => {
    const board = project(contest(), [registration(4, 5, 'Carol')], [], atMinute(30), true);
    assert.equal(board.participantCount, 1);
    const row = rowOf(board, 4);
    assert.equal(row.displayName, 'Carol');
    assert.equal(row.solved, 0);
    assert.equal(row.penaltyMinutes, 0);
    assert.equal(row.lastAcceptedAt, null);
    assert.deepEqual(row.problems['1'], {
        attempts: 0,
        nonScoring: 0,
        solved: false,
        penaltyMinutes: 0,
        acceptedAt: null,
    });
});

test('the board header names the scoring model and the replay inputs', () => {
    const board = project(contest({ _id: 'a'.repeat(24) }), [registration(1, 0)], [], atMinute(30), true);
    assert.equal(board.contestId, 'a'.repeat(24));
    assert.equal(board.scoring, 'acm');
    assert.equal(board.participantCount, 1);
    assert.ok(board.generatedAt instanceof Date);
});

// --- HTTP route contract ----------------------------------------------------

interface Sent {
    status: number;
    body: unknown;
}

function fakeContext(overrides: Partial<ApiContext> & { user?: any } = {}) {
    const calls: Array<{ operation: string; args: unknown[] }> = [];
    const reads: number[] = [];
    const sends: Sent[] = [];
    const limits: string[] = [];
    const record = (operation: string, value: unknown = { operation }) => async (...args: unknown[]) => {
        calls.push({ operation, args });
        return value;
    };
    const user = overrides.user ?? buildUser(1, 'Admin', 'admin');
    const ctx = {
        method: 'GET',
        path: '/contests',
        url: new URL('http://localhost/codenavi/api/v1/contests'),
        domainId: 'default',
        user,
        rateLimiter: { check: (key: string) => limits.push(key) },
        readJsonBody: async (maxBytes: number) => {
            reads.push(maxBytes);
            return {};
        },
        sendJson: (status: number, body: unknown) => sends.push({ status, body }),
        requirePerm: requirePerm,
        service: {
            listContests: record('listContests', { items: [], total: 0 }),
            createContest: record('createContest', { contestId: 'new' }),
            contestById: record('contestById', { _id: 'a'.repeat(24), createdBy: 1, problemIds: [] }),
            contestDetail: record('contestDetail', { contestId: 'a'.repeat(24) }),
            contestScoreboard: record('contestScoreboard', { rows: [] }),
            registerContest: record('registerContest', { registered: true }),
            listClarifications: record('listClarifications', { items: [] }),
            createClarification: record('createClarification', { _id: 'c' }),
            answerClarification: record('answerClarification', { _id: 'c' }),
            archiveContest: record('archiveContest', { status: 'archived' }),
        },
        ...overrides,
    } as unknown as ApiContext;
    return { ctx, calls, reads, sends, limits };
}

async function claim(ctx: ApiContext) {
    return handleContestHttpApi(ctx);
}

test('a route the contest context does not own is declined without side effects', async () => {
    const { ctx, calls, reads, sends } = fakeContext({ method: 'POST', path: '/problems' });
    assert.equal(await claim(ctx), false);
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, []);
});

test('the list and detail routes forward the caller identity, not a reconstructed one', async () => {
    const listed = fakeContext({ method: 'GET', path: '/contests' });
    assert.equal(await claim(listed.ctx), true);
    assert.deepEqual(listed.calls.map((call) => call.operation), ['listContests']);
    assert.deepEqual(listed.calls[0].args, ['default', listed.ctx.user]);
    assert.equal(listed.sends[0].status, 200);

    const detail = fakeContext({ method: 'GET', path: '/contests/' + 'a'.repeat(24) });
    assert.equal(await claim(detail.ctx), true);
    assert.deepEqual(detail.calls.map((call) => call.operation), ['contestDetail']);
    assert.equal(detail.sends[0].status, 200);
});

test('a longer action path is never parsed as GET /contests/:id', async () => {
    const { ctx, calls, sends } = fakeContext({
        method: 'GET',
        path: `/contests/${'a'.repeat(24)}/clarifications`,
    });
    assert.equal(await claim(ctx), true);
    assert.deepEqual(calls.map((call) => call.operation), ['listClarifications']);
    assert.equal(sends[0].status, 200);
});

test('creating a contest needs both publish rights and problem data access', async () => {
    const learner = fakeContext({
        method: 'POST',
        path: '/contests',
        user: buildUser(2, 'Learner', 'learner'),
    });
    await assert.rejects(() => claim(learner.ctx), { code: 'PERMISSION_DENIED' });
    assert.deepEqual(learner.calls, []);
    assert.deepEqual(learner.limits, [], 'the permission gate must run before the bucket is spent');
});

test('the create route spends a bounded body and a named rate bucket', async () => {
    const { ctx, reads, limits, sends } = fakeContext({ method: 'POST', path: '/contests' });
    assert.equal(await claim(ctx), true);
    assert.deepEqual(reads, [64 * 1024]);
    assert.deepEqual(limits, ['contest-create:1']);
    assert.equal(sends[0].status, 201);
});

test('the full scoreboard is refused outright, never silently downgraded', async () => {
    const scoreboardPath = `/contests/${'a'.repeat(24)}/scoreboard`;
    const learner = fakeContext({
        method: 'GET',
        path: scoreboardPath,
        url: new URL(`http://localhost/codenavi/api/v1${scoreboardPath}?full=true`),
        user: buildUser(2, 'Learner', 'learner'),
    });
    await assert.rejects(() => claim(learner.ctx), { code: 'PERMISSION_DENIED' });
    assert.deepEqual(learner.sends, []);
    assert.deepEqual(learner.calls.map((call) => call.operation), ['contestById']);
});

test('the contest owner may read the full board and a plain caller gets the public view', async () => {
    const scoreboardPath = `/contests/${'a'.repeat(24)}/scoreboard`;
    const owner = fakeContext({
        method: 'GET',
        path: scoreboardPath,
        url: new URL(`http://localhost/codenavi/api/v1${scoreboardPath}?full=true`),
    });
    assert.equal(await claim(owner.ctx), true);
    assert.deepEqual(owner.calls.map((call) => call.operation), ['contestById', 'contestScoreboard']);
    assert.deepEqual(owner.calls[1].args, ['default', 'a'.repeat(24), true]);

    const publicCaller = fakeContext({
        method: 'GET',
        path: scoreboardPath,
        url: new URL(`http://localhost/codenavi/api/v1${scoreboardPath}`),
        user: buildUser(2, 'Learner', 'learner'),
    });
    assert.equal(await claim(publicCaller.ctx), true);
    assert.equal(publicCaller.calls[1].args[2], false);
});

test('registration rejects an unexpected field before the roster is touched', async () => {
    const { ctx, calls, reads } = fakeContext({
        method: 'POST',
        path: `/contests/${'a'.repeat(24)}/register`,
        readJsonBody: async (maxBytes: number) => {
            reads.push(maxBytes);
            return { uid: 999 };
        },
    });
    await assert.rejects(() => claim(ctx), { code: 'UNEXPECTED_FIELD' });
    assert.deepEqual(reads, [16 * 1024]);
    assert.deepEqual(calls, []);
});

test('archiving a contest requires staff rights and passes the rejudge flag down', async () => {
    const learner = fakeContext({
        method: 'POST',
        path: `/contests/${'a'.repeat(24)}/archive`,
        user: buildUser(2, 'Learner', 'learner'),
    });
    await assert.rejects(() => claim(learner.ctx), { code: 'PERMISSION_DENIED' });
    assert.deepEqual(learner.calls, []);

    const author = fakeContext({
        method: 'POST',
        path: `/contests/${'a'.repeat(24)}/archive`,
        user: buildUser(3, 'Author', 'author'),
    });
    assert.equal(await claim(author.ctx), true);
    assert.deepEqual(author.calls[0].args, ['default', 'a'.repeat(24), 3, false]);

    const staff = fakeContext({
        method: 'POST',
        path: `/contests/${'a'.repeat(24)}/archive`,
        user: buildUser(4, 'Staff', 'admin'),
    });
    assert.equal(await claim(staff.ctx), true);
    assert.deepEqual(staff.calls[0].args, ['default', 'a'.repeat(24), 4, true]);
});

test('answering a clarification forwards both identifiers without collapsing them', async () => {
    const contestId = 'a'.repeat(24);
    const clarificationId = 'b'.repeat(24);
    const { ctx, calls } = fakeContext({
        method: 'POST',
        path: `/contests/${contestId}/clarifications/${clarificationId}/answer`,
    });
    assert.equal(await claim(ctx), true);
    assert.deepEqual(calls[0].args[1], contestId);
    assert.deepEqual(calls[0].args[2], clarificationId);
});

test('the four replayable contest mutations each get their own rate bucket', async () => {
    const cases = [
        ['POST', '/contests', 'contest-create:1'],
        ['POST', `/contests/${'a'.repeat(24)}/register`, 'contest-register:1'],
        ['POST', `/contests/${'a'.repeat(24)}/clarifications`, 'contest-clarify:1'],
        ['POST', `/contests/${'a'.repeat(24)}/clarifications/${'b'.repeat(24)}/answer`, 'contest-answer:1'],
    ] as const;
    const seen: string[] = [];
    for (const [method, path, expected] of cases) {
        const probe = fakeContext({ method, path });
        assert.equal(await claim(probe.ctx), true, `${method} ${path}`);
        assert.deepEqual(probe.limits, [expected], `${method} ${path}`);
        seen.push(...probe.limits);
    }
    assert.equal(new Set(seen).size, cases.length, 'one bucket per route, never a shared key');
});

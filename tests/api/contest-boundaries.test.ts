import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const contestDomain = require('../../apps/api/src/domain/contest.cjs');

/**
 * Exact-instant coverage for the contest time boundary (plan F3 / E09, E18).
 *
 * Every fixture below is seeded into a real `MemoryStore` and read back through
 * `CodeNaviService.contestScoreboard`, so the repository window
 * (`codenavi.createdAt >= startAt && < endAt`) and the domain guard in
 * `domain/contest.cjs` are both on the path. The HTTP tests use `port: 0` and
 * the dev-local identity switch to prove the role gate on the public board.
 *
 * The instant rules proven here are the ones the code actually implements:
 *   - `contestState` (contest.cjs:78): `now < startAt` upcoming, `now < endAt`
 *     running, otherwise ended. A registration is refused only in `ended`
 *     (contest-context.ts:135 -> `CONTEST_ENDED`), so pre-registration during
 *     `upcoming` is intentionally open.
 *   - `computeScoreboard` (contest.cjs:151) keeps records with
 *     `createdAt >= startAt && createdAt < endAt && createdAt < cutoffAt`,
 *     so `startAt` is inclusive and `endAt` is exclusive. Plan F3 states the
 *     same: a receipt at `endAt` sits outside the contest window.
 *   - the projection reads `codenavi.createdAt` (the admission/receipt instant
 *     stamped in submission-context.ts:292), never `judgeAt` (stamped at
 *     finalize), so a late grade keeps the receipt instant.
 */

const DOMAIN_ID = 'default';
const START_AT = new Date('2026-01-01T10:00:00.000Z');
const FREEZE_AT = new Date('2026-01-01T11:00:00.000Z');
const END_AT = new Date('2026-01-01T12:00:00.000Z');
const PENALTY_MINUTES = 20;
const CONTEST_ID = '11111111-1111-4111-8111-111111111111';
const UPCOMING_ID = '22222222-2222-4222-8222-222222222222';
const CLOSED_ID = '33333333-3333-4333-8333-333333333333';

let recordSeq = 0;

function contestDoc(overrides: any = {}) {
    return {
        _id: CONTEST_ID,
        domainId: DOMAIN_ID,
        title: 'Boundary Cup',
        description: '',
        problemIds: [1, 2],
        startAt: START_AT,
        endAt: END_AT,
        freezeAt: FREEZE_AT,
        penaltyMinutes: PENALTY_MINUTES,
        status: 'published',
        createdBy: 1,
        createdAt: START_AT,
        updatedAt: START_AT,
        ...overrides,
    };
}

function registrationDoc(uid: number, joinedAt: Date, overrides: any = {}) {
    return {
        domainId: DOMAIN_ID,
        contestId: CONTEST_ID,
        uid,
        displayName: `User ${uid}`,
        joinedAt,
        ...overrides,
    };
}

function recordDoc(
    uid: number,
    pid: number,
    createdAt: Date,
    verdict: string,
    options: { _id?: string; judgeAt?: Date | null; lifecycle?: string; purpose?: string } = {},
) {
    const id = options._id ?? String(++recordSeq).padStart(24, '0');
    return {
        _id: id,
        domainId: DOMAIN_ID,
        pid,
        uid,
        lang: 'python',
        code: '',
        judgeAt: options.judgeAt ?? null,
        codenavi: {
            purpose: options.purpose ?? 'submit',
            lifecycle: options.lifecycle ?? 'finished',
            verdict,
            createdAt,
            updatedAt: createdAt,
        },
    };
}

async function seedContest(store: MemoryStore, contest: any, registrations: any[] = [], records: any[] = []) {
    await store.collection('codenavi.contests').insertOne(contest);
    for (const registration of registrations) {
        await store.collection('codenavi.contest.registrations').insertOne(registration);
    }
    for (const record of records) await store.collection('records').insertOne(record);
}

/** Boots the real composition root on an ephemeral port; the store is injected. */
async function boot(options: { devLocal?: boolean } = {}) {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN_ID,
        devLocal: options.devLocal === true,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
    });
    const info = await app.start();
    return { app, store, info };
}

function boardOf(app: any, contestId: string, now: Date, includeFrozenOut = false) {
    return app.service.contestScoreboard(DOMAIN_ID, contestId, includeFrozenOut, now);
}

function rowOf(board: any, uid: number) {
    return board.rows.find((row: any) => row.uid === uid);
}

function sumOf(board: any, field: string) {
    return board.rows.reduce((total: number, row: any) => total + row[field], 0);
}

// --- exact instants ---------------------------------------------------------

test('startAt is inclusive and endAt is exclusive for receipts, registration, and roster rows', async () => {
    const { app, store } = await boot();
    try {
        const contest = contestDoc();
        const registrations = [
            registrationDoc(1, new Date(+START_AT - 1)),
            registrationDoc(2, START_AT),
            registrationDoc(3, new Date(+END_AT - 1)),
            registrationDoc(4, END_AT),
        ];
        const records = [
            recordDoc(1, 1, new Date(+START_AT - 1), 'AC'),
            recordDoc(1, 1, START_AT, 'AC'),
            recordDoc(2, 1, START_AT, 'AC'),
            recordDoc(3, 1, new Date(+END_AT - 1), 'AC'),
            recordDoc(4, 1, new Date(+END_AT - 1), 'AC'),
            recordDoc(4, 1, END_AT, 'AC'),
        ];
        await seedContest(store, contest, registrations, records);

        // The exact clock rules the service consults.
        assert.equal(contestDomain.contestState(contest, new Date(+START_AT - 1)), 'upcoming');
        assert.equal(contestDomain.contestState(contest, START_AT), 'running');
        assert.equal(contestDomain.contestState(contest, new Date(+END_AT - 1)), 'running');
        assert.equal(contestDomain.contestState(contest, END_AT), 'ended');

        const board = await boardOf(app, CONTEST_ID, new Date(+END_AT + 3600000));

        // A registration at the close is excluded from the roster (joinedAt >= endAt).
        assert.equal(board.rows.length, 3);
        assert.equal(board.participantCount, 3);

        // Receipt exactly at startAt counts; 1 ms earlier never appears.
        const first = rowOf(board, 1);
        assert.equal(first.solved, 1, 'the startAt receipt is inside the window');
        assert.equal(first.penaltyMinutes, 0);
        assert.equal(first.attempts, 1, 'the startAt-1ms receipt is outside the window');
        assert.equal(first.problems['1'].attempts, 1);

        const second = rowOf(board, 2);
        assert.equal(second.solved, 1);
        assert.equal(second.attempts, 1);

        // Receipt 1 ms before the close counts; the row at exactly endAt is gone,
        // so its in-window record cannot score either.
        const third = rowOf(board, 3);
        assert.equal(third.solved, 1);
        assert.equal(third.penaltyMinutes, Math.floor((+END_AT - 1 - +START_AT) / 60000), 'elapsed time uses the receipt instant');
        assert.equal(third.lastAcceptedAt instanceof Date, true);
        assert.equal(+third.lastAcceptedAt, +END_AT - 1);
        assert.equal(rowOf(board, 4), undefined, 'a registration at endAt never enters the board');

        assert.equal(board.rows.length, 3);
        assert.equal(sumOf(board, 'solved'), 3);
        assert.equal(sumOf(board, 'attempts'), 3);
        assert.equal(sumOf(board, 'penaltyMinutes'), 119);
        assert.equal(board.projection.authoritativeRecords, 4, 'the store returns only createdAt in [startAt, endAt)');
    } finally {
        await app.close();
    }
});

test('registration is refused only after the close, so pre-registration stays open', async () => {
    const { app, store } = await boot();
    try {
        const now = Date.now();
        const upcoming = contestDoc({
            _id: UPCOMING_ID,
            startAt: new Date(now + 3600000),
            endAt: new Date(now + 7200000),
            freezeAt: null,
        });
        const closed = contestDoc({
            _id: CLOSED_ID,
            startAt: new Date(now - 7200000),
            endAt: new Date(now - 1000),
            freezeAt: null,
        });
        await seedContest(store, upcoming);
        await seedContest(store, closed);

        // contestState at startAt-1ms is `upcoming`, so `!== 'ended'` and the
        // registration path (contest-context.ts:135) accepts it by design.
        const early = await app.service.registerContest(DOMAIN_ID, UPCOMING_ID, buildUser(11, 'Early', 'learner'));
        assert.equal(early.registered, true);
        assert.ok(+early.joinedAt >= now - 1000 && +early.joinedAt <= Date.now(), 'joinedAt is the registration instant');
        assert.equal(early.participantCount, 1);

        // At or after endAt the state is `ended` and the use case fails closed.
        await assert.rejects(
            () => app.service.registerContest(DOMAIN_ID, CLOSED_ID, buildUser(12, 'Late', 'learner')),
            { code: 'CONTEST_ENDED', status: 409 },
            'a registration at/after endAt is refused with CONTEST_ENDED',
        );
    } finally {
        await app.close();
    }
});

test('a late grade keeps the stored receipt instant and nothing arrives after the close', async () => {
    const { app, store } = await boot();
    try {
        const contest = contestDoc();
        const joined = new Date(+START_AT - 3600000);
        const registrations = [registrationDoc(1, joined), registrationDoc(2, joined), registrationDoc(3, joined)];
        const lateGrade = new Date(+END_AT + 3600000);
        const records = [
            recordDoc(1, 1, new Date(+END_AT - 2), 'WA', { judgeAt: lateGrade }),
            recordDoc(1, 1, new Date(+END_AT - 1), 'AC', { judgeAt: new Date(+END_AT + 7200000) }),
            recordDoc(2, 1, END_AT, 'AC', { judgeAt: new Date(+END_AT + 10800000) }),
            recordDoc(3, 1, new Date(+END_AT + 1), 'AC', { judgeAt: new Date(+END_AT + 14400000) }),
        ];
        await seedContest(store, contest, registrations, records);

        const board = await boardOf(app, CONTEST_ID, new Date(+END_AT + 6 * 3600000));
        assert.equal(board.frozen, false);
        assert.equal(board.rows.length, 3);

        // Receipts at endAt-2ms/endAt-1ms are inside the window although the
        // verdict documents were finished well after the close.
        const row = rowOf(board, 1);
        assert.equal(row.solved, 1);
        assert.equal(row.attempts, 2);
        assert.equal(row.penaltyMinutes, Math.floor((+END_AT - 1 - +START_AT) / 60000) + PENALTY_MINUTES);
        assert.equal(+row.lastAcceptedAt, +END_AT - 1);

        // Receipt at endAt exactly and 1 ms later are outside the window; even a
        // finished AC cannot promote them.
        assert.equal(rowOf(board, 2).solved, 0);
        assert.equal(rowOf(board, 2).problems['1'].attempts, 0);
        assert.equal(rowOf(board, 3).solved, 0);
        assert.equal(rowOf(board, 3).problems['1'].attempts, 0);

        assert.equal(sumOf(board, 'solved'), 1);
        assert.equal(sumOf(board, 'attempts'), 2);
        assert.equal(sumOf(board, 'penaltyMinutes'), 139);
        assert.equal(board.projection.authoritativeRecords, 2, 'only the two in-window receipts are replayed');

        // The proof that the grade really was late: judgeAt is after endAt, the
        // receipt createdAt that scored is before it.
        const graded = records[2]; // AC receipt exactly at endAt, graded +3h later
        assert.ok(+graded.judgeAt > +END_AT);
        assert.equal(+graded.codenavi.createdAt, +END_AT);
    } finally {
        await app.close();
    }
});

// --- freeze visibility matrix ----------------------------------------------

interface Sent {
    status: number;
    json: any;
    text: string;
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown): Promise<Sent> {
        const headers: Record<string, string> = {};
        if (this.cookie) headers.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            headers.Origin = this.origin;
            headers['Content-Type'] = 'application/json';
            if (this.csrfToken) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, json, text };
    }

    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }

    async become(role: string, id: number, name: string) {
        const changed = await this.req('POST', '/codenavi/api/v1/dev/role', { role, id, name });
        assert.equal(changed.status, 200);
        return this.session();
    }
}

test('a frozen public board hides receipts at and after freezeAt; the exact role matrix', async () => {
    const { app, store, info } = await boot({ devLocal: true });
    try {
        const now = Date.now();
        const startAt = new Date(now - 3600000);
        const freezeAt = new Date(now - 60000);
        const endAt = new Date(now + 1800000);
        const contest = contestDoc({ startAt, endAt, freezeAt, createdBy: 4 });
        const registrations = [
            registrationDoc(1, startAt),
            registrationDoc(2, startAt),
            registrationDoc(3, startAt),
        ];
        const records = [
            recordDoc(1, 1, new Date(+freezeAt - 1), 'AC'),
            recordDoc(2, 1, freezeAt, 'AC'),
            recordDoc(3, 1, new Date(+freezeAt + 1), 'AC'),
        ];
        await seedContest(store, contest, registrations, records);

        const admin = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        const creator = new ClientJar(info.origin);
        const outsider = new ClientJar(info.origin);
        await admin.session();
        await learner.session();
        await creator.session();
        await outsider.session();
        await learner.become('learner', 2, 'Learner');
        await creator.become('author', 4, 'Creator');
        await outsider.become('author', 9, 'Outsider');

        const path = `/codenavi/api/v1/contests/${CONTEST_ID}/scoreboard`;

        // 1. anonymous/public view of a learner: frozen at freezeAt, no rows for
        //    the receipt exactly at freezeAt or the one 1 ms after.
        const publicBoard = await learner.req('GET', path);
        assert.equal(publicBoard.status, 200);
        assert.equal(publicBoard.json.frozen, true);
        assert.equal(publicBoard.json.cutoffAt, freezeAt.toISOString());
        assert.equal(publicBoard.json.rows.length, 3);

        const visible = publicBoard.json.rows.find((row: any) => row.uid === 1);
        const atFreeze = publicBoard.json.rows.find((row: any) => row.uid === 2);
        const afterFreeze = publicBoard.json.rows.find((row: any) => row.uid === 3);
        assert.equal(visible.solved, 1, 'the receipt 1 ms before freezeAt is public');
        assert.equal(visible.problems['1'].attempts, 1);
        assert.equal(atFreeze.solved, 0, 'the receipt exactly at freezeAt is hidden');
        assert.equal(atFreeze.problems['1'].attempts, 0);
        assert.equal(atFreeze.problems['1'].acceptedAt, null);
        assert.equal(atFreeze.lastAcceptedAt, null);
        assert.equal(afterFreeze.solved, 0, 'the receipt after freezeAt is hidden');
        assert.equal(afterFreeze.problems['1'].attempts, 0);
        // Replay metadata is not role-scoped: it reports how many in-window
        // records exist (3) even though only one is rendered. No verdict or
        // score leaks with it; recorded in reports/contest-integrity.md.
        assert.equal(publicBoard.json.projection.authoritativeRecords, 3);

        // 2. exact role matrix for the `?full=true` staff view.
        //    learner -> 403, author who is not the creator -> 403,
        //    creator author -> 200 full, admin (rejudge) -> 200 full.
        const learnerFull = await learner.req('GET', `${path}?full=true`);
        assert.equal(learnerFull.status, 403);
        assert.equal(learnerFull.json.error.code, 'PERMISSION_DENIED');
        assert.equal(learnerFull.json.rows, undefined, 'a refused staff view sends no board');

        const outsiderFull = await outsider.req('GET', `${path}?full=true`);
        assert.equal(outsiderFull.status, 403);
        assert.equal(outsiderFull.json.error.code, 'PERMISSION_DENIED');
        assert.equal(outsiderFull.json.rows, undefined);

        for (const staff of [creator, admin]) {
            const full = await staff.req('GET', `${path}?full=true`);
            assert.equal(full.status, 200);
            assert.equal(full.json.frozen, false);
            assert.equal(full.json.cutoffAt, endAt.toISOString());
            for (const uid of [1, 2, 3]) {
                assert.equal(full.json.rows.find((row: any) => row.uid === uid).solved, 1, `full board reveals uid ${uid}`);
            }
        }

        // 3. rights never widen the implicit public view: an admin asking for the
        //    plain board still gets the frozen projection.
        const adminPublic = await admin.req('GET', path);
        assert.equal(adminPublic.status, 200);
        assert.equal(adminPublic.json.frozen, true);
        assert.equal(adminPublic.json.cutoffAt, freezeAt.toISOString());
        assert.equal(adminPublic.json.rows.find((row: any) => row.uid === 2).solved, 0);
    } finally {
        await app.close();
    }
});

test('after endAt the public board recomputes the full replay, including freeze-time grades', async () => {
    const { app, store, info } = await boot({ devLocal: true });
    try {
        const now = Date.now();
        const startAt = new Date(now - 7200000);
        const freezeAt = new Date(now - 5400000);
        const endAt = new Date(now - 60000);
        const contest = contestDoc({ startAt, endAt, freezeAt, createdBy: 4 });
        const joined = new Date(now - 7200000);
        const registrations = [registrationDoc(1, joined), registrationDoc(2, joined), registrationDoc(3, joined)];
        const records = [
            // Receipt exactly at freezeAt: hidden while frozen, revealed after the close.
            recordDoc(1, 1, freezeAt, 'AC', { judgeAt: new Date(now - 30000) }),
            // Receipt 1 ms before the close, graded after it.
            recordDoc(2, 1, new Date(+endAt - 1), 'AC', { judgeAt: new Date(now + 60000) }),
            // Receipt exactly at the close: outside the window.
            recordDoc(3, 1, endAt, 'AC', { judgeAt: new Date(now + 120000) }),
        ];
        await seedContest(store, contest, registrations, records);

        const admin = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        await admin.session();
        await learner.session();
        await learner.become('learner', 2, 'Learner');

        const path = `/codenavi/api/v1/contests/${CONTEST_ID}/scoreboard`;
        const publicBoard = await learner.req('GET', path);
        assert.equal(publicBoard.status, 200);
        assert.equal(publicBoard.json.frozen, false, 'the freeze stops biting at endAt');
        assert.equal(publicBoard.json.cutoffAt, endAt.toISOString());
        assert.equal(publicBoard.json.rows.length, 3);
        assert.equal(publicBoard.json.projection.authoritativeRecords, 2);
        assert.equal(
            publicBoard.json.rows.reduce((total: number, row: any) => total + row.solved, 0),
            2,
        );
        assert.equal(publicBoard.json.rows.find((row: any) => row.uid === 1).solved, 1, 'the freeze-time grade is revealed');
        assert.equal(publicBoard.json.rows.find((row: any) => row.uid === 2).solved, 1, 'the late grade keeps its receipt');
        assert.equal(publicBoard.json.rows.find((row: any) => row.uid === 3).solved, 0, 'a receipt at endAt stays outside');
        // uid 1 accepted at freezeAt (+30 min), uid 2 at endAt-1ms (+118 min).
        assert.equal(
            publicBoard.json.rows.reduce((total: number, row: any) => total + row.penaltyMinutes, 0),
            30 + 118,
        );

        const full = await admin.req('GET', `${path}?full=true`);
        assert.equal(full.status, 200);
        assert.equal(full.json.frozen, false);
        assert.deepEqual(full.json.rows, publicBoard.json.rows, 'after the close the two views agree');
    } finally {
        await app.close();
    }
});

// --- tie-break determinism --------------------------------------------------

test('identical board keys tie-break by last accept then uid, stable across replay and input order', async () => {
    const { app, store } = await boot();
    try {
        const contest = contestDoc();
        const joined = new Date(+START_AT - 3600000);
        const registrations = [
            registrationDoc(9, joined),
            registrationDoc(2, joined),
            registrationDoc(5, joined),
            registrationDoc(0, joined),
            registrationDoc(1, joined),
        ];
        // All of uid 9, 2 and 5 finish on 1 solved / 30 penalty minutes:
        // uid 9 solves at +10 after a start-instant WA, uid 2 and 5 at +30.
        const records = [
            recordDoc(9, 1, START_AT, 'WA'),
            recordDoc(9, 1, new Date(+START_AT + 10 * 60000), 'AC'),
            recordDoc(2, 1, new Date(+START_AT + 30 * 60000), 'AC'),
            recordDoc(5, 1, new Date(+START_AT + 30 * 60000), 'AC'),
        ];
        await seedContest(store, contest, registrations, records);
        const now = new Date(+END_AT + 3600000);

        // contest.cjs:177-182: solved desc, penaltyMinutes asc,
        // compareNullableDates(lastAcceptedAt) asc (done rows before null),
        // then uid asc. The rank key is `${solved}:${penaltyMinutes}` only
        // (contest.cjs:194), so a uid tie-break still shares the same rank.
        const first = await boardOf(app, CONTEST_ID, now);
        assert.deepEqual(first.rows.map((row: any) => row.uid), [9, 2, 5, 0, 1]);
        assert.deepEqual(first.rows.map((row: any) => row.rank), [1, 1, 1, 4, 4]);
        for (const uid of [9, 2, 5]) {
            const row = rowOf(first, uid);
            assert.equal(row.solved, 1);
            assert.equal(row.penaltyMinutes, 30, `uid ${uid} is on the same board key`);
        }
        assert.equal(+rowOf(first, 9).lastAcceptedAt, +START_AT + 10 * 60000, 'the earlier last accept orders first');
        assert.equal(rowOf(first, 0).lastAcceptedAt, null);
        assert.equal(rowOf(first, 1).lastAcceptedAt, null);

        const serviceBoard = await boardOf(app, CONTEST_ID, now);
        assert.deepEqual(serviceBoard.rows, first.rows, 'two recomputations are deep-equal');

        const reversedBoard = contestDomain.computeScoreboard(
            contest,
            [...registrations].reverse(),
            [...records].reverse(),
            now,
            false,
        );
        assert.deepEqual(reversedBoard.rows, serviceBoard.rows, 'reverse input order changes nothing');
        assert.deepEqual(reversedBoard.rows.map((row: any) => row.uid), [9, 2, 5, 0, 1]);
    } finally {
        await app.close();
    }
});

// --- pre-registration and duplicate submissions -----------------------------

test('a pre-registration receipt never scores and a duplicate finish never moves the board', async () => {
    const { app, store } = await boot();
    try {
        const contest = contestDoc();
        const registrations = [registrationDoc(1, new Date(+START_AT + 20 * 60000)), registrationDoc(2, START_AT)];
        const duplicateKey = '400000000000000000000001';
        const records = [
            // uid 1 submitted before registering: ignored entirely.
            recordDoc(1, 1, new Date(+START_AT + 10 * 60000), 'AC'),
            recordDoc(1, 1, new Date(+START_AT + 30 * 60000), 'AC'),
            // uid 2 gets the same finished AC delivered twice (distinct ids,
            // same receipt): the second delivery is not a second solve.
            recordDoc(2, 1, new Date(+START_AT + 30 * 60000), 'AC', { _id: duplicateKey }),
        ];
        await seedContest(store, contest, registrations, records);
        const now = new Date(+END_AT + 3600000);

        const before = await boardOf(app, CONTEST_ID, now);
        assert.equal(before.rows.length, 2);
        assert.equal(sumOf(before, 'solved'), 2);
        assert.equal(sumOf(before, 'attempts'), 2);
        assert.deepEqual(
            rowOf(before, 1).problems['1'],
            { attempts: 1, nonScoring: 0, solved: true, penaltyMinutes: 30, acceptedAt: new Date(+START_AT + 30 * 60000) },
        );

        await store.collection('records').insertOne(
            recordDoc(2, 1, new Date(+START_AT + 30 * 60000), 'AC'),
        );
        const after = await boardOf(app, CONTEST_ID, now);
        assert.deepEqual(after.rows, before.rows, 'a duplicate finish AC changes no cell');

        // The same record document cannot be inserted twice at all.
        await assert.rejects(
            () => store.collection('records').insertOne(records[2]),
            { code: 11000 },
            'the authoritative record id is unique',
        );
        const afterReplay = await boardOf(app, CONTEST_ID, now);
        assert.deepEqual(afterReplay.rows, before.rows);
        assert.equal(sumOf(afterReplay, 'solved'), 2);
        assert.equal(sumOf(afterReplay, 'penaltyMinutes'), 60);
    } finally {
        await app.close();
    }
});
test('the payload stamps the same instant that decided its state', () => {
    const contest = contestDoc();
    const upcomingAt = new Date(+START_AT - 1000);
    const upcoming = contestDomain.publicContest(contest, { now: upcomingAt });
    assert.equal(upcoming.serverNow, upcomingAt.toISOString());
    assert.equal(upcoming.state, 'upcoming');

    const running = contestDomain.publicContest(contest, { now: START_AT });
    assert.equal(running.serverNow, START_AT.toISOString());
    assert.equal(running.state, 'running');

    const ended = contestDomain.publicContest(contest, { now: END_AT });
    assert.equal(ended.state, 'ended');
    // A client can reproduce the state from the stamped clock alone, which is
    // exactly what the countdown does instead of trusting the device clock.
    assert.equal(contestDomain.contestState(contest, new Date(ended.serverNow)), 'ended');

    // A missing clock still yields a usable instant, never an empty string.
    const unclocked = contestDomain.publicContest(contest, {});
    assert.ok(Number.isFinite(+new Date(unclocked.serverNow)), 'defaults to the current instant');
});
test('publicContest resolves the clock from every accepted shape, and state agrees with the stamp', () => {
    const contest = contestDoc();
    const upcomingAt = new Date(+START_AT - 1);
    for (const [label, now] of [
        ['Date', upcomingAt],
        ['epoch milliseconds', +upcomingAt],
        ['ISO string', upcomingAt.toISOString()],
    ] as const) {
        const payload = contestDomain.publicContest(contest, { now });
        assert.equal(payload.serverNow, upcomingAt.toISOString(), ` stamps the parsed instant`);
        assert.equal(payload.state, 'upcoming', ` state agrees with the stamp`);
        // The documented invariant: the client can reproduce state from serverNow.
        assert.equal(contestDomain.contestState(contest, new Date(payload.serverNow)), payload.state);
    }

    // Epoch zero is a real instant, not "unset": it must not fall back to the wall clock.
    const epoch = contestDomain.publicContest(contest, { now: 0 });
    assert.equal(epoch.serverNow, new Date(0).toISOString());
    assert.equal(epoch.state, 'upcoming');

    // An unparseable clock falls back to now instead of throwing or serializing NaN.
    const invalid = contestDomain.publicContest(contest, { now: 'not-a-time' });
    assert.ok(Number.isFinite(+new Date(invalid.serverNow)));
    assert.equal(contestDomain.contestState(contest, new Date(invalid.serverNow)), invalid.state);
});
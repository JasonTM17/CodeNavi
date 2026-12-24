/** Real Mongo live-contest scale drill: many participants, concurrent queue-executed
 * submissions across multiple problems, scoreboard verified against an independent
 * oracle recomputed from authoritative records, and freeze-cutoff precision. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const databaseName = `codenavi_contest_scale_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
const PROBLEMS = [7, 8, 9];
const PARTICIPANTS = 16;
let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;
let service: CodeNaviService;
let executorControl: { flipToAc: boolean };

function user(uid: number, permissions: any = { submit: true }) {
    return { id: uid, name: `User ${uid}`, permissions } as any;
}

async function until(check: () => Promise<any>, label: string, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(75);
    }
    assert.fail(`Timed out: ${label}`);
}

/** Deterministic per-(user, problem) verdict scripts. Empty means the user never
 * attempts the problem; sequences end in AC for solvers or exhaust in WA. */
function scriptFor(uid: number, pid: number): string[] {
    const variants: string[][] = [
        ['AC'],
        ['WA', 'AC'],
        ['WA', 'WA', 'AC'],
        ['WA', 'WA'],
        ['WA'],
        [],
    ];
    return variants[(uid * 7 + pid * 3) % variants.length];
}

/** Independent ICPC oracle: recompute the expected board from authoritative records.
 * Deliberately written straight from the scoring rules rather than sharing code with
 * the implementation under test. */
function oracleBoard(contest: any, registrations: any[], records: any[], cutoffAt: Date) {
    const rows = new Map<number, any>();
    for (const registration of registrations) {
        rows.set(registration.uid, {
            uid: registration.uid,
            solved: 0,
            penaltyMinutes: 0,
            lastAcceptedAt: null as Date | null,
            problems: new Map<number, any>(),
        });
    }
    const ordered = [...records].sort((a, b) => {
        const delta = +new Date(a.codenavi.createdAt) - +new Date(b.codenavi.createdAt);
        return delta || String(a._id) - String(b._id);
    });
    for (const record of ordered) {
        const context = record.codenavi;
        const createdAt = new Date(context.createdAt);
        if (!PROBLEMS.includes(record.pid)) continue;
        if (+createdAt < +contest.startAt || +createdAt >= +contest.endAt || +createdAt >= +cutoffAt) continue;
        if (context.purpose !== 'submit' || context.lifecycle !== 'finished') continue;
        const row = rows.get(record.uid);
        if (!row) continue;
        if (!row.problems.has(record.pid)) row.problems.set(record.pid, { solved: false, attempts: 0 });
        const cell = row.problems.get(record.pid);
        if (cell.solved) continue;
        if (context.verdict === 'AC') {
            cell.attempts += 1;
            cell.solved = true;
            const elapsed = Math.floor((+createdAt - +contest.startAt) / 60000);
            row.solved += 1;
            row.penaltyMinutes += elapsed + (cell.attempts - 1) * contest.penaltyMinutes;
            if (!row.lastAcceptedAt || +createdAt > +row.lastAcceptedAt) row.lastAcceptedAt = createdAt;
        } else {
            cell.attempts += 1;
        }
    }
    const compareNullable = (left: Date | null, right: Date | null) => {
        if (left === null && right === null) return 0;
        if (left === null) return 1;
        if (right === null) return -1;
        return +left - +right;
    };
    return [...rows.values()]
        .sort((a, b) => b.solved - a.solved || a.penaltyMinutes - b.penaltyMinutes || compareNullable(a.lastAcceptedAt, b.lastAcceptedAt) || a.uid - b.uid);
}

describe('Mongo live contest scale drill', { concurrency: false, timeout: 180000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri = externalMongoUrl;
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        client = await MongoClient.connect(uri);
        db = client.db(databaseName);
        service = new CodeNaviService(new MongoStore(db, client), { worker: true, concurrency: 4 });
        await service.initialize();
        executorControl = { flipToAc: false };
        await service.registerExecutor('stdin_stdout', 'python', {
            execute: async (job: any) => ({
                verdict: executorControl.flipToAc || job.source !== 'verdict:WA' ? 'AC' : 'WA',
                reasonCode: 'TRUSTED_SCALE_TEST',
                timeMs: 1,
                memoryKiB: 1,
            }),
            version: 'scale-test-v1',
            runtimeDigest,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'scale-test',
        });

        for (const pid of PROBLEMS) {
            const manifest = {
                contractVersion: 1,
                title: `Scale fixture ${pid}`,
                mode: 'stdin_stdout',
                runtimes: ['python'],
                difficulty: 'easy',
                algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
                limits: { maxSourceBytes: 10000 },
                samples: [{ input: '1 2', expected: '3' }],
                testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
            };
            const digest = domain.digest(manifest);
            await db.collection('problems').insertOne({
                domainId: 'one', docId: pid, owner: 1, hidden: false, createdAt: new Date(),
            });
            await db.collection('codenavi.revisions').insertOne({
                _id: `scale-revision-${pid}`,
                domainId: 'one',
                problemId: pid,
                status: 'published',
                manifest,
                digest,
                certificate: {
                    contractVersion: 1,
                    manifestDigest: digest,
                    runtimes: {
                        python: {
                            referencePassed: true,
                            mutantsRejected: true,
                            executorVersion: 'scale-test-v1',
                            runtimeDigest,
                        },
                    },
                },
            });
            await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: pid, revisionId: `scale-revision-${pid}` });
        }
    }, { timeout: 60000 });

    after(async () => {
        try {
            await service?.destroy();
            if (db) await db.dropDatabase().catch(() => {});
            await client?.close();
        } finally {
            await mongod?.stop();
        }
    });

    async function submitScripted(uid: number, pid: number, verdicts: string[]) {
        const outcomes: any[] = [];
        for (const verdict of verdicts) {
            const saved = await service.submit('one', uid, 'submit', {
                problemId: pid,
                revisionId: `scale-revision-${pid}`,
                runtimeId: 'python',
                source: `verdict:${verdict}`,
                idempotencyKey: randomUUID(),
            });
            const finished = await until(async () => {
                const row = await service.getRecord('one', saved.recordId, uid);
                return row?.codenavi?.lifecycle === 'finished' ? row : null;
            }, `finish uid ${uid} pid ${pid}`);
            outcomes.push(finished);
            if (verdict === 'AC') break;
        }
        return outcomes;
    }

    it('scoreboard at scale matches an independent oracle, with exact freeze-cutoff projection', async () => {
        const startAt = new Date(Date.now() - 60000);
        const freezeAt = new Date(Date.now() + 12000);
        const endAt = new Date(Date.now() + 30 * 60000);
        const created = await service.createContest('one', 1, {
            title: 'Scale Drill Cup',
            description: '',
            problemIds: PROBLEMS,
            startAt: startAt.toISOString(),
            endAt: endAt.toISOString(),
            freezeAt: freezeAt.toISOString(),
            penaltyMinutes: 20,
        });
        const contestId = created.contestId || created._id;
        assert.ok(contestId);

        // Concurrent registration of all participants.
        const uids = Array.from({ length: PARTICIPANTS }, (_, index) => 11 + index);
        await Promise.all(uids.map((uid) => service.registerContest('one', contestId, user(uid))));
        const registrations = await db.collection('codenavi.contest.registrations')
            .find({ domainId: 'one', contestId: created._id?.toString?.() ?? contestId })
            .toArray()
            .catch(() => []);
        const registrationsAny = registrations.length
            ? registrations
            : await db.collection('codenavi.contest.registrations').find({ domainId: 'one' }).toArray();
        assert.equal(registrationsAny.length, PARTICIPANTS, 'all participants registered exactly once');

        // Phase 1: scripted concurrent submissions through the real queue, pre-freeze.
        await Promise.all(
            uids.flatMap((uid) => PROBLEMS.map((pid) => submitScripted(uid, pid, scriptFor(uid, pid)))),
        );

        // Wait for the freeze boundary, then phase 2: a few extra solves post-freeze.
        const waitMs = +freezeAt - Date.now() + 300;
        if (waitMs > 0) await delay(waitMs);
        const postFreezeSolvers = [11, 12];
        for (const uid of postFreezeSolvers) {
            await submitScripted(uid, PROBLEMS[0], ['AC']).catch(() => null);
        }

        const contest = await service.contestById('one', contestId);
        const records = await db.collection('records').find({
            domainId: 'one',
            pid: { $in: PROBLEMS },
            'codenavi.purpose': 'submit',
            'codenavi.lifecycle': 'finished',
        }).toArray();
        assert.ok(records.length > 40, `scale evidence requires many finished records, got ${records.length}`);

        // Non-vacuity: the drill must actually contain records on both sides of the freeze.
        const preFreeze = records.filter((r: any) => +new Date(r.codenavi.createdAt) < +freezeAt);
        const postFreeze = records.filter((r: any) => +new Date(r.codenavi.createdAt) >= +freezeAt);
        assert.ok(preFreeze.length > 0, 'records exist before the freeze boundary');
        assert.ok(postFreeze.length > 0, 'records exist after the freeze boundary');

        // Unfrozen projection (includeFrozenOut) must match the oracle over ALL records.
        const full = await service.contestScoreboard('one', contestId, true);
        const expectedFull = oracleBoard(contest, registrationsAny, records, new Date(contest.endAt));
        assert.equal(full.rows.length, expectedFull.length, 'participant row count matches');
        for (let index = 0; index < expectedFull.length; index++) {
            assert.equal(full.rows[index].uid, expectedFull[index].uid, `rank ${index + 1} uid ordering matches oracle`);
            assert.equal(full.rows[index].solved, expectedFull[index].solved, `uid ${full.rows[index].uid} solved count matches oracle`);
            assert.equal(full.rows[index].penaltyMinutes, expectedFull[index].penaltyMinutes, `uid ${full.rows[index].uid} penalty matches oracle`);
        }

        // Frozen projection must match the oracle truncated at the freeze boundary.
        const frozenNow = new Date(+freezeAt + 1000);
        const frozen = await service.contestScoreboard('one', contestId, false, frozenNow);
        assert.equal(frozen.frozen, true, 'projection is frozen after freezeAt');
        const expectedFrozen = oracleBoard(contest, registrationsAny, records, freezeAt);
        assert.equal(frozen.rows.length, expectedFrozen.length);
        for (let index = 0; index < expectedFrozen.length; index++) {
            assert.equal(frozen.rows[index].uid, expectedFrozen[index].uid, `frozen rank ${index + 1} uid matches oracle`);
            assert.equal(frozen.rows[index].solved, expectedFrozen[index].solved, `frozen uid ${frozen.rows[index].uid} solved matches oracle`);
            assert.equal(frozen.rows[index].penaltyMinutes, expectedFrozen[index].penaltyMinutes, `frozen uid ${frozen.rows[index].uid} penalty matches oracle`);
        }

        // Freeze decisiveness: at least one post-freeze AC must change the unfrozen board
        // relative to the frozen one, proving the cutoff actually bites.
        // ordering may differ across projections; compare per-uid instead
        const fullByUid = new Map(expectedFull.map((row: any) => [row.uid, row]));
        const frozenByUid = new Map(expectedFrozen.map((row: any) => [row.uid, row]));
        const changed = [...fullByUid.keys()].filter((uid) => fullByUid.get(uid).solved !== frozenByUid.get(uid)?.solved);
        assert.ok(changed.length > 0, 'at least one participant solves more in the unfrozen projection (freeze is decisive)');

        // Timing-agnostic decisiveness: derive the expected changed set straight from
        // authoritative records — a uid is expected-changed iff at least one problem's
        // FIRST AC (in time order) lands post-freeze. This is independent of when any
        // phase-1 execution happened to complete, so slow CI cannot flake the assertion.
        const firstAcTiming = new Map<string, 'pre' | 'post'>();
        const ordered = [...records].sort((a: any, b: any) => +new Date(a.codenavi.createdAt) - +new Date(b.codenavi.createdAt));
        for (const record of ordered) {
            if (!PROBLEMS.includes(record.pid)) continue;
            const key = `${record.uid}:${record.pid}`;
            if (firstAcTiming.has(key) || record.codenavi.verdict !== 'AC') continue;
            firstAcTiming.set(key, +new Date(record.codenavi.createdAt) < +freezeAt ? 'pre' : 'post');
        }
        const expectedChanged = [...new Set(
            [...firstAcTiming.entries()].filter(([, timing]) => timing === 'post').map(([key]) => Number(key.split(':')[0])),
        )].sort((a, b) => a - b);
        assert.deepEqual(
            [...changed].sort((a, b) => a - b),
            expectedChanged,
            'changed set matches the independently derived post-freeze first-AC set',
        );
        assert.ok(expectedChanged.length > 0, 'derived post-freeze first-AC set is non-empty (non-vacuous freeze drill)');

        // Rejudge-in-contest: a rejudged WA record that now verifies AC must flow into the
        // record-derived projection on the next read, with no stale cache in between.
        const waOnly = records.filter((r: any) => {
            if (r.codenavi.verdict !== 'WA') return false;
            const ownerRecords = records.filter((o: any) => o.uid === r.uid && o.pid === r.pid);
            return !ownerRecords.some((o: any) => o.codenavi.verdict === 'AC');
        });
        assert.ok(waOnly.length > 0, 'drill contains an unsolved problem with failed attempts');
        const target = waOnly[0];
        executorControl.flipToAc = true;
        await service.rejudge('one', String(target._id), { id: target.uid, permissions: { rejudge: true } });
        await until(async () => {
            const row = await db.collection('records').findOne({ _id: target._id });
            return row?.codenavi?.verdict === 'AC' && row?.codenavi?.lifecycle === 'finished' ? row : null;
        }, `rejudge flip uid ${target.uid} pid ${target.pid}`);

        // The post-rejudge unfrozen board must again match the oracle exactly when the
        // oracle is recomputed over the post-rejudge authoritative record set.
        const recordsAfter = await db.collection('records').find({
            domainId: 'one',
            pid: { $in: PROBLEMS },
            'codenavi.purpose': 'submit',
            'codenavi.lifecycle': 'finished',
        }).toArray();
        const boardAfter = await service.contestScoreboard('one', contestId, true);
        const expectedAfter = oracleBoard(contest, registrationsAny, recordsAfter, new Date(contest.endAt));
        assert.equal(boardAfter.rows.length, expectedAfter.length);
        for (let index = 0; index < expectedAfter.length; index++) {
            assert.equal(boardAfter.rows[index].uid, expectedAfter[index].uid, `post-rejudge rank ${index + 1} uid matches oracle`);
            assert.equal(boardAfter.rows[index].solved, expectedAfter[index].solved, `post-rejudge uid ${boardAfter.rows[index].uid} solved matches oracle`);
            assert.equal(boardAfter.rows[index].penaltyMinutes, expectedAfter[index].penaltyMinutes, `post-rejudge uid ${boardAfter.rows[index].uid} penalty matches oracle`);
        }
        // Decisive non-vacuity for the rejudge phase: the target user's solved count
        // increases by exactly one relative to the pre-rejudge unfrozen board, because
        // the flipped record is the only change in the authoritative set.
        const targetBefore = full.rows.find((row: any) => row.uid === target.uid);
        const targetAfter = boardAfter.rows.find((row: any) => row.uid === target.uid);
        assert.equal(
            targetAfter.solved - targetBefore.solved,
            1,
            `rejudge adds exactly one solve for uid ${target.uid} (before ${targetBefore.solved}, after ${targetAfter.solved})`,
        );
    });
});

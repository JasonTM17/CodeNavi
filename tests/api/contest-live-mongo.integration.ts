/** Real Mongo live-contest drill: creation, registration, queue-executed scoring, freeze, clarifications, archive. */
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

const databaseName = `codenavi_contest_live_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;
let service: CodeNaviService;

function user(uid: number, permissions: any = { submit: true }) {
    return { id: uid, name: `User ${uid}`, permissions } as any;
}

async function until(check: () => Promise<any>, label: string, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(50);
    }
    assert.fail(`Timed out: ${label}`);
}

async function submitAndFinish(uid: number, source: string) {
    const saved = await service.submit('one', uid, 'submit', {
        problemId: 7,
        revisionId: 'contest-live-revision',
        runtimeId: 'python',
        source,
        idempotencyKey: randomUUID(),
    });
    const record = await until(async () => {
        const row = await service.getRecord('one', saved.recordId, uid);
        return row?.codenavi?.lifecycle === 'finished' ? row : null;
    }, `finish uid ${uid}`);
    return record;
}

describe('Mongo live contest drill', { concurrency: false, timeout: 60000 }, () => {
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
        service = new CodeNaviService(new MongoStore(db, client), { worker: true, concurrency: 2 });
        await service.initialize();
        await service.registerExecutor('stdin_stdout', 'python', {
            execute: async (job: any) => ({
                verdict: job.source === 'TRUSTED_FAIL_MARKER' ? 'WA' : 'AC',
                reasonCode: 'TRUSTED_CONTEST_LIVE_TEST',
                timeMs: 1,
                memoryKiB: 1,
            }),
            version: 'contest-live-v1',
            runtimeDigest,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'integration:contest-live-drill',
        });
        const manifest = {
            contractVersion: 1,
            title: 'Contest live fixture',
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
            domainId: 'one', docId: 7, owner: 1, hidden: false, createdAt: new Date(),
        });
        await db.collection('codenavi.revisions').insertOne({
            _id: 'contest-live-revision',
            domainId: 'one',
            problemId: 7,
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
                        executorVersion: 'contest-live-v1',
                        runtimeDigest,
                    },
                },
            },
        });
        await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: 'contest-live-revision' });
    }, { timeout: 60000 });

    after(async () => {
        try {
            await service?.destroy();
            if (db) await db.dropDatabase().catch(() => {});
            await client?.close();
        } finally {
            if (mongod) await mongod.stop();
        }
    });

    it('runs a live contest with queue-executed scoring, freeze projection, clarifications and archive', async () => {
        const startAt = new Date(Date.now() - 2 * 60000);
        const endAt = new Date(Date.now() + 3 * 60000);
        const created = await service.createContest('one', 1, {
            title: 'Live Drill Cup',
            description: '',
            problemIds: [7],
            startAt: startAt.toISOString(),
            endAt: endAt.toISOString(),
            penaltyMinutes: 20,
        });
        const contestId = created.contestId || created._id;
        assert.ok(contestId);

        for (const uid of [11, 12, 13]) {
            const registration = await service.registerContest('one', contestId, user(uid));
            assert.equal(registration.registered, true);
        }
        const detail = await service.contestDetail('one', contestId, user(11));
        assert.equal(detail.participantCount, 3);
        assert.equal(detail.problems[0].available, true);
        // Clients anchor their countdown to this instant, so it must be the clock
        // the API decided `state` with, not a missing/opaque field.
        assert.ok(Number.isFinite(+new Date(detail.serverNow)), 'detail carries a real serverNow');
        assert.equal(detail.state, 'running', 'the window is open at the stamped instant');

        // The list shares the same projection, so a client on the list page can
        // count down without falling back to its device clock.
        const listed = await service.listContests('one', null);
        assert.equal(listed.items.length, 1, 'the published contest is listed');
        assert.ok(Number.isFinite(+new Date(listed.items[0].serverNow)), 'list items carry serverNow too');
        assert.equal(listed.items[0].state, 'running');

        // Pre-freeze scoring through the real queue: user 11 fails once then solves, user 12 solves clean, user 13 fails.
        const fail11 = await submitAndFinish(11, 'TRUSTED_FAIL_MARKER');
        assert.equal(fail11.codenavi.verdict, 'WA');
        const ac11 = await submitAndFinish(11, 'print(3)');
        const ac12 = await submitAndFinish(12, 'print(3)');
        const fail13 = await submitAndFinish(13, 'TRUSTED_FAIL_MARKER');
        assert.equal(ac11.codenavi.verdict, 'AC');
        assert.equal(ac12.codenavi.verdict, 'AC');
        assert.equal(fail13.codenavi.verdict, 'WA');

        const elapsed = (record: any) => Math.floor((+new Date(record.codenavi.createdAt) - +startAt) / 60000);
        const board = await service.contestScoreboard('one', contestId);
        assert.equal(board.participantCount, 3);
        assert.equal(board.frozen, false);
        assert.equal(board.projection.source, 'finished-submit-records');
        const [first, second, third] = board.rows;
        assert.equal(first.uid, 12, 'clean first-try solve must outrank a solve with a failed attempt');
        assert.equal(first.solved, 1);
        assert.equal(first.penaltyMinutes, elapsed(ac12));
        assert.equal(second.uid, 11);
        assert.equal(second.solved, 1);
        assert.equal(second.penaltyMinutes, elapsed(ac11) + 20);
        assert.equal(third.uid, 13);
        assert.equal(third.solved, 0);
        assert.equal(first.rank, 1);
        assert.equal(second.rank, 2);

        // Replay determinism with a fixed clock: recomputation is pure and record-derived.
        const fixedNow = new Date();
        const replayA = await service.contestScoreboard('one', contestId, false, fixedNow);
        const replayB = await service.contestScoreboard('one', contestId, false, fixedNow);
        assert.deepEqual(replayA, replayB);

        // Clarification flow: registered user asks, bystander is rejected, creator answers and announces.
        const question = await service.createClarification('one', contestId, user(13), { body: 'Is input bounded?' });
        assert.equal(question.kind, 'question');
        await assert.rejects(
            service.createClarification('one', contestId, user(99), { body: 'bystander question' }),
            { code: 'PERMISSION_DENIED' },
        );
        await assert.rejects(
            service.createClarification('one', contestId, user(13), { body: 'sneaky', kind: 'announcement' }),
            { code: 'PERMISSION_DENIED' },
        );
        const staff = user(1, { submit: true, rejudge: true });
        const answered = await service.answerClarification('one', contestId, question._id, staff, { answer: 'Yes, bounded.' });
        assert.equal(answered.answer, 'Yes, bounded.');
        const announcement = await service.createClarification('one', contestId, staff, { body: 'Standings frozen soon.', kind: 'announcement' });
        assert.equal(announcement.kind, 'announcement');

        // Freeze transition (direct timestamp update replaces a minutes-long wait; documented in docs).
        await db.collection('codenavi.contests').updateOne(
            { _id: contestId },
            { $set: { freezeAt: new Date() } },
        );
        const ac13postFreeze = await submitAndFinish(13, 'print(3)');
        assert.equal(ac13postFreeze.codenavi.verdict, 'AC');

        const publicBoard = await service.contestScoreboard('one', contestId);
        assert.equal(publicBoard.frozen, true);
        const frozenThird = publicBoard.rows.find((row: any) => row.uid === 13);
        assert.equal(frozenThird.solved, 0, 'post-freeze solve must not affect the frozen public board');
        const managerBoard = await service.contestScoreboard('one', contestId, true);
        const managerThird = managerBoard.rows.find((row: any) => row.uid === 13);
        assert.equal(managerThird.solved, 1, 'manager projection must include post-freeze solving');
        assert.equal(managerBoard.frozen, false);

        // Archive permission fence then creator archive.
        await assert.rejects(service.archiveContest('one', contestId, 11), { code: 'PERMISSION_DENIED' });
        const archived = await service.archiveContest('one', contestId, 1);
        assert.equal(archived.status, 'archived');
        await assert.rejects(service.contestDetail('one', contestId, user(11)), { code: 'CONTEST_NOT_FOUND' });
        await assert.rejects(service.contestScoreboard('one', contestId), { code: 'CONTEST_NOT_FOUND' });
    });
});

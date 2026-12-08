/** Real Mongo rolling-upgrade drill: mixed-version executor fleets must route
 * tasks exactly by certificate-pinned executor version, never execute on the
 * wrong version, fail admission closed when the pinned version is unavailable,
 * and recover stranded in-flight work when the pinned version returns
 * (drain-before-retire upgrade pattern). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../backend/src/repositories/store.ts';
import { CodeNaviService } from '../../backend/src/modules/core/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../backend/src/domain/validation.cjs');

const databaseName = `codenavi_rolling_upgrade_${randomUUID().replaceAll('-', '')}`;
const DIGEST_V1 = `sha256:${'c'.repeat(64)}`;
const DIGEST_V2 = `sha256:${'d'.repeat(64)}`;
let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;

const invocations: { worker: string, recordId: string }[] = [];

function executorFor(worker: string, version: string, runtimeDigest: string) {
    return {
        execute: async (job: any) => {
            invocations.push({ worker, recordId: String(job.recordId) });
            return { verdict: 'AC', reasonCode: `EXECUTED_BY_${worker}`, timeMs: 1, memoryKiB: 1 };
        },
        version,
        runtimeDigest,
        verified: true,
        cancellationSafe: true,
        customRunVerified: true,
        evidenceRef: `rolling-test-${worker}`,
    };
}

async function bootService(worker: boolean) {
    const service = new CodeNaviService(new MongoStore(db, client), { worker });
    await service.initialize();
    return service;
}

function manifestDoc() {
    return {
        contractVersion: 1,
        title: 'Rolling upgrade fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
}

async function insertRevision(revisionId: string, executorVersion: string, runtimeDigest: string) {
    const manifest = manifestDoc();
    const digest = domain.digest(manifest);
    await db.collection('codenavi.revisions').insertOne({
        _id: revisionId,
        domainId: 'one',
        problemId: 1,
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
                    executorVersion,
                    runtimeDigest,
                },
            },
        },
    });
    await db.collection('codenavi.publications').updateOne(
        { domainId: 'one', problemId: 1 },
        { $set: { domainId: 'one', problemId: 1, revisionId } },
        { upsert: true },
    );
}

async function waitForTerminal(recordId: any, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const row = await db.collection('records').findOne({ _id: recordId });
        if (row && domain.TERMINAL.includes(row.codenavi?.lifecycle)) return row;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
}

async function submitThrough(api: CodeNaviService, revisionId: string) {
    const saved = await api.submit('one', 3, 'submit', {
        problemId: 1,
        revisionId,
        runtimeId: 'python',
        source: 'print(1)',
        idempotencyKey: randomUUID(),
    });
    const row = await db.collection('records').find({ domainId: 'one' }).sort({ _id: -1 }).limit(1).next();
    assert.ok(row, 'record row exists after submit');
    return { saved, row };
}

describe('mixed-version rolling upgrade on real mongo', () => {
    let api: CodeNaviService;
    let workerV1: CodeNaviService;
    let workerV2: CodeNaviService;

    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri = externalMongoUrl;
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
            });
            uri = mongod.getUri();
        }
        client = await MongoClient.connect(uri);
        db = client.db(databaseName);
        await db.collection('problems').insertOne({
            domainId: 'one', docId: 1, owner: 1, hidden: false, createdAt: new Date(),
        });
        await insertRevision('rev-v1', 'roll-v1', DIGEST_V1);

        api = await bootService(false);
        workerV1 = await bootService(true);
        workerV2 = await bootService(true);
        await workerV1.registerExecutor('stdin_stdout', 'python', executorFor('v1', 'roll-v1', DIGEST_V1));
        await workerV2.registerExecutor('stdin_stdout', 'python', executorFor('v2', 'roll-v2', DIGEST_V2));
    });

    after(async () => {
        await api?.destroy();
        await workerV1?.destroy();
        await workerV2?.destroy();
        await client?.close();
        await mongod?.stop();
    });

    it('coexisting versions execute tasks only on the certificate-pinned executor version', async () => {
        const before1 = invocations.length;
        // Repeated submissions: if routing were broken, first-claim-wins would send at
        // least one task to the wrong worker with high probability across rounds.
        for (let round = 0; round < 3; round++) {
            const { row } = await submitThrough(api, 'rev-v1');
            const terminal = await waitForTerminal(row._id);
            assert.ok(terminal, 'v1-pinned submission reaches a terminal state with both versions registered');
            assert.equal(terminal.codenavi?.verdict, 'AC');
            const mine = invocations.slice(before1).filter((entry) => entry.recordId === String(row._id));
            assert.ok(mine.length >= 1, 'task was executed at least once');
            assert.ok(mine.every((entry) => entry.worker === 'v1'), 'every execution of a v1-pinned task ran on the v1 worker');
        }
    });

    it('re-attested revision pinning v2 routes new submissions to the v2 worker only', async () => {
        await insertRevision('rev-v2', 'roll-v2', DIGEST_V2);
        // The operational meaning of re-attestation: the superseded revision is no longer submittable.
        await assert.rejects(
            () => submitThrough(api, 'rev-v1'),
            (error) => error?.code === 'REVISION_CHANGED',
            'submitting the superseded v1-pinning revision must be rejected once publication moves on',
        );
        const before1 = invocations.length;
        for (let round = 0; round < 3; round++) {
            const { row } = await submitThrough(api, 'rev-v2');
            const terminal = await waitForTerminal(row._id);
            assert.ok(terminal, 'v2-pinned submission reaches a terminal state');
            const mine = invocations.slice(before1).filter((entry) => entry.recordId === String(row._id));
            assert.ok(mine.length >= 1, 'task was executed at least once');
            assert.ok(mine.every((entry) => entry.worker === 'v2'), 'every execution of a v2-pinned task ran on the v2 worker');
        }
    });

    it('admission fails closed when the certificate-pinned version is not registered anywhere', async () => {
        await insertRevision('rev-v3', 'roll-v3-never-registered', `sha256:${'e'.repeat(64)}`);
        const recordsBefore = await db.collection('records').countDocuments({ domainId: 'one' });
        await assert.rejects(
            () => submitThrough(api, 'rev-v3'),
            (error) => error?.code === 'CAPABILITY_UNAVAILABLE',
            'submit against a revision pinning an unregistered executor version must be rejected',
        );
        const recordsAfter = await db.collection('records').countDocuments({ domainId: 'one' });
        assert.equal(recordsAfter, recordsBefore, 'rejected admission leaves no record row behind');
        await db.collection('codenavi.publications').updateOne(
            { domainId: 'one', problemId: 1 },
            { $set: { revisionId: 'rev-v1' } },
        );
    });

    it('retiring v1 strands in-flight v1 work without wrong-version execution, and v1 return recovers it', async () => {
        // Publication is currently at rev-v2; move it back to the v1-pinning revision
        // so v1 work is admissible again for this phase.
        await db.collection('codenavi.publications').updateOne(
            { domainId: 'one', problemId: 1 },
            { $set: { revisionId: 'rev-v1' } },
        );
        // Retire the only v1 drainer, then keep the v1 control-plane registration
        // alive on the non-draining api instance. The topology is now explicit:
        // v1 is registered (admission can exact-match) but zero v1 drainers exist.
        await workerV1.destroy();
        await api.registerExecutor('stdin_stdout', 'python', executorFor('v1-controlplane', 'roll-v1', DIGEST_V1));
        const before1 = invocations.length;
        const { row } = await submitThrough(api, 'rev-v1');
        const recordId = String(row._id);

        // Control: a concurrent v2-pinned submission must complete on v2 DURING the
        // stranding window, proving the v2 worker was alive and polling while it
        // declined the v1-tagged task. Publication flips per submission because the
        // active revision gates submit; this mirrors a real mixed fleet mid-upgrade.
        const windowStart = Date.now();
        let controlFinishedAt = 0;
        const strandingProbe = (async () => {
            await db.collection('codenavi.publications').updateOne(
                { domainId: 'one', problemId: 1 },
                { $set: { revisionId: 'rev-v2' } },
            );
            const control = await submitThrough(api, 'rev-v2');
            const controlTerminal = await waitForTerminal(control.row._id);
            assert.ok(controlTerminal, 'v2 control submission completes during the stranding window (v2 worker liveness proof)');
            controlFinishedAt = Date.now();
            await db.collection('codenavi.publications').updateOne(
                { domainId: 'one', problemId: 1 },
                { $set: { revisionId: 'rev-v1' } },
            );
        })();

        // The window spans a full reconcile sweep (5s interval), so even the
        // re-enqueue path (the only mechanism that rewrites routing metadata) fires
        // while no v1 drainer exists.
        await new Promise((resolve) => setTimeout(resolve, 6200));
        await strandingProbe;
        assert.ok(
            controlFinishedAt > 0 && controlFinishedAt - windowStart < 6200,
            'v2 control completed strictly inside the stranding window, proving the v2 worker polled while declining the v1 task',
        );
        const stranded = await db.collection('records').findOne({ _id: row._id });
        assert.equal(stranded?.codenavi?.lifecycle, 'queued', 'in-flight v1 task stays queued, not lost or terminal');
        assert.ok(
            !invocations.slice(before1).some((entry) => entry.recordId === recordId),
            'no worker executed the stranded task while its pinned version was retired',
        );

        // Drain-before-retire recovery: a v1 worker returns and the stranded task completes on v1.
        const returningV1 = await bootService(true);
        try {
            await returningV1.registerExecutor('stdin_stdout', 'python', executorFor('v1', 'roll-v1', DIGEST_V1));
            const terminal = await waitForTerminal(row._id);
            assert.ok(terminal, 'stranded task reaches a terminal state once the pinned version returns');
            assert.equal(terminal.codenavi?.verdict, 'AC');
            const mine = invocations.filter((entry) => entry.recordId === recordId);
            assert.ok(mine.length >= 1, 'stranded task executed after recovery');
            assert.ok(mine.every((entry) => entry.worker === 'v1'), 'recovered execution ran on the pinned v1 worker');
        } finally {
            await returningV1.destroy();
        }
    });
});

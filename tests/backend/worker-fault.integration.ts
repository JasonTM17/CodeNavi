/** Real Mongo worker-crash recovery drill. Executor is trusted fixture code and never evaluates learner source. */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { MongoStore, ObjectId } from '../../backend/src/repositories/store.ts';
import { CodeNaviService } from '../../backend/src/modules/core/codenavi-service.ts';

const databaseName = `codenavi_fault_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let client: MongoClient;
let uri = '';
let store: MongoStore;
let service: CodeNaviService;
let body: any;

const trustedExecute = async (job: any) => ({
    verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
    reasonCode: 'TRUSTED_FAULT_TEST',
    timeMs: 1,
    memoryKiB: 1,
});

function manifest() {
    return {
        contractVersion: 1,
        title: 'Worker fault fixture',
        statement: { vi: 'Dữ liệu kiểm thử tin cậy.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['integration'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private-1', input: 'HIDDEN_INPUT', expected: 'HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'TRUSTED_STARTER_MARKER' },
        referenceSolutions: { python: 'TRUSTED_REFERENCE_MARKER' },
        mutantSolutions: { python: ['TRUSTED_MUTANT_MARKER'] },
        provenance: { author: 'CodeNavi integration fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

async function until(check: () => Promise<any>, label: string, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(100);
    }
    assert.fail(`Timed out: ${label}`);
}

describe('Mongo worker-crash recovery drill', { concurrency: false, timeout: 45000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        if (externalMongoUrl) {
            uri = externalMongoUrl;
        } else {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        client = await MongoClient.connect(uri);
        store = new MongoStore(client.db(databaseName), client);
        service = new CodeNaviService(store, { worker: false, leaseMs: 10000 });
        await service.initialize();
    }, { timeout: 60000 });

    beforeEach(async () => {
        for (const name of ['problems', 'records', 'record.histories', 'tasks', 'codenavi.revisions', 'codenavi.publications', 'codenavi.operations', 'codenavi.audit']) {
            await client.db(databaseName).collection(name).deleteMany({});
        }
        service.capabilities.clear();
        await service.registerExecutor('stdin_stdout', 'python', {
            execute: trustedExecute,
            version: 'trusted-fault-test-v1',
            runtimeDigest,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'integration:trusted-fault-recovery',
        });
        await service.createProblemDoc('school', 3, manifest(), { problemId: 7, hidden: true });
        const draft = await service.createDraft('school', 7, 3, manifest());
        await service.validateDraft('school', 7, draft.revisionId, 3);
        await service.publish('school', 7, draft.revisionId, 3);
        body = {
            problemId: 7,
            revisionId: draft.revisionId,
            runtimeId: 'python',
            source: 'LEARNER_SNAPSHOT_NEVER_EXECUTED',
            idempotencyKey: randomUUID(),
        };
    });

    it('requeues a killed worker generation, removes orphan claimed queue rows, and completes once', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const rid = new ObjectId(saved.recordId);
        const child = spawn(process.execPath, ['tests/backend/fixtures/crash-worker.ts', uri, databaseName], {
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let childOutput = '';
        child.stdout.on('data', (chunk) => { childOutput += chunk; });
        child.stderr.on('data', (chunk) => { childOutput += chunk; });
        try {
            await until(async () => childOutput.includes('CRASH_WORKER_EXECUTING'), `worker claim output\n${childOutput}`, 10000);
            const exit = once(child, 'exit');
            child.kill('SIGKILL');
            const [code, signal] = await exit;
            assert.notEqual(code, 0, `worker should not exit cleanly: ${String(code)} ${String(signal)}`);

            const crashed = await service.records.findOne({ _id: rid });
            assert.equal(crashed.codenavi.lifecycle, 'running');
            assert.equal(crashed.codenavi.generation, 1);
            assert.equal(await service.queue.countDocuments({ rid, generation: 1, status: 'claimed' }), 1);

            const recovered = await until(async () => {
                await service.reconcile();
                const record = await service.records.findOne({ _id: rid });
                return record?.codenavi.lifecycle === 'queued' && record.codenavi.generation === 2 ? record : null;
            }, 'expired worker lease recovery', 16000);
            assert.notEqual(recovered.codenavi.attemptId, crashed.codenavi.attemptId);
            assert.equal(await service.queue.countDocuments({ rid, generation: 1 }), 0, 'orphan claimed row must be reconciled');
            assert.equal(await service.queue.countDocuments({ rid, generation: 2, status: 'pending' }), 1);

            const task = await service.queue.findOneAndUpdate(
                { type: 'codenavi', status: 'pending', rid, generation: 2 },
                { $set: { status: 'claimed', claimedAt: new Date() } },
                { returnDocument: 'after' },
            );
            assert.ok(task);
            await service.executeTask(task);
            await service.queue.deleteOne({ _id: task._id, status: 'claimed' });
            const finished = await service.records.findOne({ _id: rid });
            assert.equal(finished.codenavi.lifecycle, 'finished');
            assert.equal(finished.codenavi.verdict, 'AC');
            assert.equal(finished.codenavi.generation, 2);
            assert.equal(await service.records.countDocuments({ _id: rid }), 1);
            assert.equal(await service.queue.countDocuments({ rid }), 0);
        } finally {
            if (!child.killed) child.kill('SIGKILL');
        }
    });

    after(async () => {
        try {
            await service?.destroy();
            await client?.close();
        } finally {
            if (mongod) await mongod.stop();
        }
    });
});

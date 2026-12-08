/** Real cross-process drill: API process admits through a separate worker OS process registry heartbeat. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../backend/src/repositories/store.ts';
import { CodeNaviService } from '../../backend/src/modules/core/codenavi-service.ts';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../backend/src/domain/validation.cjs');

const databaseName = `codenavi_mp_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let client: MongoClient;
let uri = '';
let db: any;
let api: CodeNaviService;

function revision() {
    const manifest = {
        contractVersion: 1,
        title: 'Multiprocess capability fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    return {
        _id: 'mp-revision-one',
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
                    executorVersion: 'mp-capability-v1',
                    runtimeDigest,
                },
            },
        },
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

function spawnWorker() {
    const child = spawn(process.execPath, ['tests/backend/fixtures/capability-worker.ts', uri, databaseName], {
        cwd: process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    return { child, output: () => output };
}

async function submitAndFinish(key: string) {
    const saved = await api.submit('one', 3, 'submit', {
        problemId: 7,
        revisionId: 'mp-revision-one',
        runtimeId: 'python',
        source: 'print(3)',
        idempotencyKey: key,
    });
    return await until(async () => {
        const record = await api.getRecord('one', saved.recordId, 3);
        return record?.codenavi?.lifecycle === 'finished' ? record : null;
    }, `cross-process completion for ${key}`, 12000);
}

describe('Mongo cross-process capability heartbeat drill', { concurrency: false, timeout: 60000 }, () => {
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
        db = client.db(databaseName);
        api = new CodeNaviService(new MongoStore(db, client), { worker: false });
        await api.initialize();
        const rev = revision();
        await db.collection('codenavi.revisions').insertOne(rev);
        await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    }, { timeout: 60000 });

    it('executes through a separate worker process, expires its registration after kill, and recovers on restart', async () => {
        const first = spawnWorker();
        let second: { child: ChildProcess; output: () => string } | null = null;
        try {
            await until(async () => first.output().includes('CAPABILITY_WORKER_READY'), `first worker ready\n${first.output()}`, 10000);

            const finished = await submitAndFinish(randomUUID());
            assert.equal(finished.codenavi.verdict, 'AC');
            await until(
                async () => (await db.collection('tasks').countDocuments({ type: 'codenavi' })) === 0,
                'queue row cleanup after cross-process completion',
                5000,
            );

            const exit = once(first.child, 'exit');
            first.child.kill('SIGKILL');
            await exit;

            await until(async () => {
                const row = await db.collection('codenavi.executor.capabilities').findOne({ key: 'stdin_stdout:python' });
                if (!row) return { missing: true };
                return row.expiresAt instanceof Date && +row.expiresAt + 250 < Date.now() ? row : null;
            }, 'worker registration expiry after SIGKILL', 13000);
            await assert.rejects(
                api.submit('one', 3, 'submit', {
                    problemId: 7,
                    revisionId: 'mp-revision-one',
                    runtimeId: 'python',
                    source: 'print(3)',
                    idempotencyKey: randomUUID(),
                }),
                { code: 'CAPABILITY_UNAVAILABLE' },
            );

            second = spawnWorker();
            await until(async () => second!.output().includes('CAPABILITY_WORKER_READY'), `second worker ready\n${second!.output()}`, 10000);
            const recovered = await submitAndFinish(randomUUID());
            assert.equal(recovered.codenavi.verdict, 'AC');
        } finally {
            if (!first.child.killed) first.child.kill('SIGKILL');
            if (second && !second.child.killed) second.child.kill('SIGKILL');
        }
    });

    after(async () => {
        try {
            await api?.destroy();
            if (db) await db.dropDatabase().catch(() => {});
            await client?.close();
        } finally {
            if (mongod) await mongod.stop();
        }
    });
});

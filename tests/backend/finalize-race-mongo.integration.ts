/** Real Mongo distributed-finalize drill: independent service instances racing to
 * finalize the same record must produce exactly-once effects. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../backend/src/repositories/store.ts';
import { CodeNaviService } from '../../backend/src/modules/core/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../backend/src/domain/validation.cjs');

const databaseName = `codenavi_finalize_race_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;
let serviceA: CodeNaviService;
let serviceB: CodeNaviService;

async function bootService() {
    const service = new CodeNaviService(new MongoStore(db, client), { worker: false });
    await service.initialize();
    return service;
}

describe('distributed finalize race on real mongo', () => {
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
        serviceA = await bootService();
        serviceB = await bootService();
        await serviceA.registerExecutor('stdin_stdout', 'python', {
            execute: async () => ({ verdict: 'AC', reasonCode: 'RACE_TEST', timeMs: 1, memoryKiB: 1 }),
            version: 'race-test-v1',
            runtimeDigest: `sha256:${'b'.repeat(64)}`,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'race-test',
        });

        const manifest = {
            contractVersion: 1,
            title: 'Finalize race fixture',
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
            domainId: 'one', docId: 1, owner: 1, hidden: false, createdAt: new Date(),
        });
        await db.collection('codenavi.revisions').insertOne({
            _id: 'race-revision',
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
                        executorVersion: 'race-test-v1',
                        runtimeDigest: `sha256:${'b'.repeat(64)}`,
                    },
                },
            },
        });
        await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 1, revisionId: 'race-revision' });
    });

    after(async () => {
        await serviceA?.destroy();
        await serviceB?.destroy();
        await client?.close();
        await mongod?.stop();
    });

    it('two independent instances racing finalize produce exactly one winner and one finished record', async () => {
        // Seed a problem + revision so submit passes validation through the full pipeline.
        const rounds = 5;
        for (let round = 0; round < rounds; round++) {
            const saved = await serviceA.submit('one', 3, 'submit', {
                problemId: 1,
                revisionId: 'race-revision',
                runtimeId: 'python',
                source: 'print(1)',
                idempotencyKey: randomUUID(),
            });
            // Read the freshly created record straight out of mongo.
            const row = await db.collection('records').find({ domainId: 'one' }).sort({ _id: -1 }).limit(1).next();
            assert.ok(row, 'record row exists');
            assert.equal(String(row._id), saved.recordId, 'latest row is the one just submitted');

            // Put the record into a running leased state, as a real worker would hold it.
            const token = 'f'.repeat(32);
            const sequence = 7;
            await db.collection('records').updateOne(
                { _id: row._id },
                {
                    $set: {
                        'codenavi.lifecycle': 'running',
                        'codenavi.leaseHash': domain.tokenHash(token),
                        'codenavi.leaseUntil': new Date(Date.now() + 60000),
                        'codenavi.sequence': sequence,
                    },
                },
            );
            const identity = {
                recordId: row._id,
                domainId: 'one',
                attemptId: row.codenavi.attemptId,
                generation: row.codenavi.generation,
                leaseToken: token,
            };

            // fenceFilter requires the finalize sequence to exceed the stored sequence.
            const finalizeSequence = sequence + 1;

            // Race both instances on the same identity+sequence.
            const [outcomeA, outcomeB] = await Promise.all([
                serviceA.finalize(identity, finalizeSequence, { verdict: 'AC', reasonCode: 'RACE_A', timeMs: 1, memoryKiB: 1 }),
                serviceB.finalize(identity, finalizeSequence, { verdict: 'WA', reasonCode: 'RACE_B', timeMs: 2, memoryKiB: 2 }),
            ]);
            const winners = [outcomeA, outcomeB].filter(Boolean).length;
            assert.equal(winners, 1, `round ${round}: exactly one instance wins the finalize race`);

            const finished = await db.collection('records').findOne({ _id: row._id });
            assert.equal(finished.codenavi.lifecycle, 'finished');
            const winnerVerdict = outcomeA ? 'AC' : 'WA';
            assert.equal(finished.codenavi.verdict, winnerVerdict, 'the winner\u2019s verdict is the persisted one');

            // A late retry from the loser (or a duplicate worker completion) must not overwrite.
            const retry = await serviceB.finalize(identity, finalizeSequence, { verdict: 'CE', reasonCode: 'LATE_RETRY', timeMs: 9, memoryKiB: 9 });
            assert.equal(retry, false, 'late retry is fenced');
            const after = await db.collection('records').findOne({ _id: row._id });
            assert.equal(after.codenavi.verdict, winnerVerdict, 'late retry does not overwrite the finished record');
            assert.equal(after.codenavi.sequence, finalizeSequence);
        }
    });

    it('each fence violation is independently decisive on an otherwise-eligible running record', async () => {
        // Self-contained: seed a fresh running+leased record, then prove each single
        // violation alone causes fencing while every other fence field stays valid.
        const mkRow = async () => {
            const saved = await serviceA.submit('one', 3, 'submit', {
                problemId: 1,
                revisionId: 'race-revision',
                runtimeId: 'python',
                source: 'print(1)',
                idempotencyKey: randomUUID(),
            });
            const row = await db.collection('records').find({ domainId: 'one' }).sort({ _id: -1 }).limit(1).next();
            assert.equal(String(row._id), saved.recordId);
            const token = 'f'.repeat(32);
            await db.collection('records').updateOne(
                { _id: row._id },
                {
                    $set: {
                        'codenavi.lifecycle': 'running',
                        'codenavi.leaseHash': domain.tokenHash(token),
                        'codenavi.leaseUntil': new Date(Date.now() + 60000),
                        'codenavi.sequence': 7,
                    },
                },
            );
            const fresh = await db.collection('records').findOne({ _id: row._id });
            return {
                row: fresh,
                identity: {
                    recordId: fresh._id,
                    domainId: 'one',
                    attemptId: fresh.codenavi.attemptId,
                    generation: fresh.codenavi.generation,
                    leaseToken: token,
                },
            };
        };
        const body = { verdict: 'AC', reasonCode: 'FENCE_PROBE', timeMs: 1, memoryKiB: 1 };

        // Baseline control: fully valid identity on a running record MUST finalize,
        // proving the record itself is otherwise-eligible in this drill setup.
        const control = await mkRow();
        assert.equal(await serviceA.finalize(control.identity, 8, body), true, 'control: valid identity finalizes');

        // Wrong lease token alone: every other field valid.
        const wrongToken = await mkRow();
        assert.equal(
            await serviceB.finalize({ ...wrongToken.identity, leaseToken: 'e'.repeat(32) }, 8, body),
            false,
            'wrong lease token alone fences the write',
        );
        assert.notEqual((await db.collection('records').findOne({ _id: wrongToken.row._id })).codenavi.lifecycle, 'finished');

        // Stale sequence alone: finalize sequence not exceeding the stored one.
        const staleSeq = await mkRow();
        assert.equal(
            await serviceB.finalize(staleSeq.identity, 7, body),
            false,
            'sequence equal to stored sequence is fenced',
        );
        assert.notEqual((await db.collection('records').findOne({ _id: staleSeq.row._id })).codenavi.lifecycle, 'finished');

        // Wrong generation alone.
        const wrongGen = await mkRow();
        assert.equal(
            await serviceB.finalize({ ...wrongGen.identity, generation: wrongGen.identity.generation + 1 }, 8, body),
            false,
            'wrong generation alone fences the write',
        );
        assert.notEqual((await db.collection('records').findOne({ _id: wrongGen.row._id })).codenavi.lifecycle, 'finished');

        // Queued lifecycle alone: lease/identity valid but lifecycle is not finalizable.
        const queued = await mkRow();
        await db.collection('records').updateOne({ _id: queued.row._id }, { $set: { 'codenavi.lifecycle': 'queued' } });
        assert.equal(await serviceB.finalize(queued.identity, 8, body), false, 'queued lifecycle alone is fenced');

        // Sanity: each untouched otherwise-eligible record can still finalize afterwards,
        // proving the fencing was decisive rather than the record being broken.
        assert.equal(await serviceA.finalize(wrongToken.identity, 8, body), true, 'wrong-token record still finalizable with correct token');
        assert.equal(await serviceA.finalize(staleSeq.identity, 8, body), true, 'stale-seq record finalizable with newer sequence');
        assert.equal(await serviceA.finalize(wrongGen.identity, 8, body), true, 'wrong-gen record finalizable with correct generation');
    });
});

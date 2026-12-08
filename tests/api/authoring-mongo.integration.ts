/** Real Mongo authoring-pipeline proof with trusted fixture executors only. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';

const databaseName = `codenavi_authoring_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

function manifest() {
    return {
        contractVersion: 1,
        title: 'Authoring pipeline fixture',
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

describe('Mongo authoring pipeline', { concurrency: false, timeout: 60000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        if (externalMongoUrl) {
            uri = externalMongoUrl;
            return;
        }
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        mongod = await MongoMemoryServer.create({
            binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
            instance: { dbName: databaseName },
        });
        uri = mongod.getUri();
    }, { timeout: 60000 });

    after(async () => {
        if (mongod) await mongod.stop();
    });

    it('validates references twice and mutants once, publishes through the lock, and archives safely', async () => {
        const client = await MongoClient.connect(uri);
        try {
            const db = client.db(databaseName);
            const store = new MongoStore(db, client);
            const service = new CodeNaviService(store, { worker: false });
            await service.initialize();
            const calls: Array<{ source: string; purpose: string; attemptId: string }> = [];
            await service.registerExecutor('stdin_stdout', 'python', {
                version: 'trusted-authoring-test-v1',
                runtimeDigest,
                verified: true,
                cancellationSafe: true,
                evidenceRef: 'integration:trusted-authoring-no-source-execution',
                execute: async (job: any) => {
                    calls.push({ source: job.source, purpose: job.purpose, attemptId: job.attemptId });
                    return {
                        verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
                        reasonCode: 'TRUSTED_AUTHORING_TEST',
                        timeMs: 1,
                        memoryKiB: 1,
                    };
                },
            });

            await service.createProblemDoc('school', 3, manifest(), { problemId: 7, hidden: true });
            const draft = await service.createDraft('school', 7, 3, manifest());
            const validated = await service.validateDraft('school', 7, draft.revisionId, 3);
            assert.deepEqual(validated.runtimes, ['python']);
            assert.deepEqual(calls.map((call) => call.source), [
                'TRUSTED_REFERENCE_MARKER',
                'TRUSTED_REFERENCE_MARKER',
                'TRUSTED_MUTANT_MARKER',
            ]);
            assert.ok(calls.every((call) => call.purpose === 'validate'));
            assert.equal(new Set(calls.map((call) => call.attemptId)).size, 3);

            const validatedRevision = await service.revision('school', 7, draft.revisionId);
            assert.equal(validatedRevision.status, 'validated');
            assert.equal(validatedRevision.validationActive, false);
            assert.equal(validatedRevision.validationCleanupPending, false);
            assert.equal(validatedRevision.certificate.manifestDigest, validatedRevision.digest);
            assert.equal(validatedRevision.certificate.runtimes.python.referencePassed, true);
            assert.equal(validatedRevision.certificate.runtimes.python.mutantsRejected, true);
            assert.equal(validatedRevision.certificate.runtimes.python.runtimeDigest, runtimeDigest);

            const published = await service.publish('school', 7, draft.revisionId, 3);
            assert.equal(published.status, 'published');
            const publication = await service.publications.findOne({ domainId: 'school', problemId: 7 });
            assert.equal(publication.revisionId, draft.revisionId);
            assert.equal(publication.digest, validatedRevision.digest);
            assert.equal((await service.getProblemDoc('school', 7)).hidden, false);
            assert.equal((await service.activeRevision('school', 7))._id, draft.revisionId);
            await assert.rejects(service.validateDraft('school', 7, draft.revisionId, 3), { code: 'DRAFT_NOT_FOUND' });

            const archived = await service.archive('school', 7, draft.revisionId, 3);
            assert.equal(archived.status, 'archived');
            assert.equal((await service.getProblemDoc('school', 7)).hidden, true);
            assert.equal((await service.publications.findOne({ domainId: 'school', problemId: 7 })).revisionId, undefined);
            assert.equal(await service.activeRevision('school', 7), null);
        } finally {
            try {
                await client.db(databaseName).dropDatabase();
            } finally {
                await client.close();
            }
        }
    });
});

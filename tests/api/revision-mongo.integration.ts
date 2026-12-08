/** Real Mongo proof for indexed author-revision cursor traversal. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';

const databaseName = `codenavi_revision_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

function makeRevision(index: number) {
    return {
        _id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        domainId: 'one',
        problemId: 7,
        status: 'draft',
        digest: `sha256:${'a'.repeat(64)}`,
        createdAt: new Date(Date.UTC(2026, 10, 27) + Math.floor(index / 7) * 1000),
        createdBy: 3,
        manifest: { hidden: 'PRIVATE_FIXTURE' },
        certificate: { private: 'PRIVATE_REFERENCE' },
    };
}

function stages(stage: any): any[] {
    return stage ? [stage, ...stages(stage.inputStage), ...(stage.inputStages || []).flatMap(stages)] : [];
}

describe('Mongo author revision cursor traversal', { concurrency: false, timeout: 60000 }, () => {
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

    it('uses the cursor index and traverses 237 revisions exactly once without private fields', async () => {
        const client = await MongoClient.connect(uri);
        try {
            const db = client.db(databaseName);
            const store = new MongoStore(db, client);
            const service = new CodeNaviService(store, { worker: false });
            await service.initialize();
            const source = Array.from({ length: 237 }, (_, index) => makeRevision(index));
            const shuffled = [...source.filter((_, index) => index % 2), ...source.filter((_, index) => !(index % 2))];
            await db.collection('codenavi.revisions').insertMany(shuffled);

            const explain = await db.collection('codenavi.revisions')
                .find({ domainId: 'one', problemId: 7 })
                .project({ _id: 1, status: 1, digest: 1, createdAt: 1, createdBy: 1 })
                .collation({ locale: 'simple' })
                .sort({ createdAt: -1, _id: -1 })
                .limit(38)
                .explain('executionStats');
            const allStages = stages(explain.executionStats?.executionStages || explain.queryPlanner?.winningPlan);
            assert.ok(allStages.some((stage) => stage.indexName === 'codenavi_revision_cursor_v1'), 'cursor query must use codenavi_revision_cursor_v1');
            assert.ok(!allStages.some((stage) => stage.stage === 'COLLSCAN'), 'cursor query must not collection-scan');

            const started = performance.now();
            const seen: string[] = [];
            let cursor: string | null = null;
            let requests = 0;
            do {
                assert.ok(++requests <= 7, 'continuation must advance');
                const page = await service.listRevisions('one', 7, { pageSize: 37, ...(cursor ? { cursor } : {}) });
                const serialized = JSON.stringify(page);
                assert.equal(serialized.includes('PRIVATE_FIXTURE'), false);
                assert.equal(serialized.includes('PRIVATE_REFERENCE'), false);
                seen.push(...page.items.map((item) => item.revisionId));
                cursor = page.nextCursor;
            } while (cursor);
            const elapsedMs = Math.round((performance.now() - started) * 10) / 10;
            assert.deepEqual(seen, source.toReversed().map((revision) => revision._id));
            assert.equal(new Set(seen).size, 237);
            console.log(`MONGO_REVISION_CURSOR_TRAVERSAL documents=237 pageSize=37 requests=${requests} elapsedMs=${elapsedMs}`);
        } finally {
            try {
                await client.db(databaseName).dropDatabase();
            } finally {
                await client.close();
            }
        }
    });
});

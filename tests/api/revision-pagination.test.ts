import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MemoryStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const domain = require('../../apps/api/src/domain/validation.cjs');

function makeRevision(index: number, changes: Record<string, any> = {}) {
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
        validationAttemptId: 'PRIVATE_VALIDATION_OWNER',
        validationCleanupPending: true,
        ...changes,
    };
}

async function setup(documents: any[] = []) {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    for (const doc of documents) {
        await service.revisions.insertOne(doc);
    }
    return { service, store, revisions: store.collection('codenavi.revisions') };
}

test('revision cursor traversal covers more than 100 revisions exactly once, including timestamp ties', async () => {
    const source = Array.from({ length: 237 }, (_, index) => makeRevision(index));
    const shuffled = [...source.filter((_, index) => index % 2), ...source.filter((_, index) => !(index % 2))];
    const expected = source.toReversed().map((revision) => revision._id);
    for (const pageSize of [1, 20, 37, 100]) {
        const { service } = await setup(shuffled);
        const seen: string[] = [];
        let cursor: string | null = null;
        let requests = 0;
        do {
            assert.ok(++requests <= Math.ceil(source.length / pageSize), 'Continuation must advance on every page');
            const page = await service.listRevisions('one', 7, { pageSize, ...(cursor ? { cursor } : {}) });
            assert.equal(page.pageSize, pageSize);
            assert.ok(page.items.length <= pageSize);
            assert.equal(page.hasMore, page.nextCursor !== null);
            seen.push(...page.items.map((item) => item.revisionId));
            cursor = page.nextCursor;
        } while (cursor);
        assert.deepEqual(seen, expected);
        assert.equal(new Set(seen).size, source.length);
    }
});

test('newer inserts and deletion of an already-seen cursor row do not repeat or omit existing revisions', async () => {
    const createdAt = new Date('2026-11-27T01:00:00.000Z');
    const source = Array.from({ length: 51 }, (_, index) => makeRevision(index, { createdAt }));
    const { service, revisions } = await setup([...source]);
    const first = await service.listRevisions('one', 7, { pageSize: 10 });
    const seen = first.items.map((item) => item.revisionId);
    await revisions.insertOne(makeRevision(100, { createdAt }));
    await revisions.insertOne(makeRevision(101, { createdAt: new Date('2026-11-28T00:00:00.000Z') }));
    await revisions.deleteOne({ _id: first.items.at(-1)!.revisionId });
    let cursor = first.nextCursor;
    let requests = 0;
    while (cursor) {
        assert.ok(++requests <= 6, 'Continuation must finish despite inter-page writes');
        const page = await service.listRevisions('one', 7, { pageSize: 10, cursor });
        seen.push(...page.items.map((item) => item.revisionId));
        cursor = page.nextCursor;
    }
    assert.deepEqual(seen, source.toReversed().map((item) => item._id));
    const refreshed = await service.listRevisions('one', 7, { pageSize: 2 });
    assert.deepEqual(refreshed.items.map((item) => item.revisionId), [makeRevision(101)._id, makeRevision(100)._id]);
});

test('empty, default-size, maximum-size and exact final pages report an honest continuation', async () => {
    const empty = await setup();
    assert.deepEqual(await empty.service.listRevisions('one', 7), { items: [], pageSize: 20, hasMore: false, nextCursor: null });
    const { service } = await setup(Array.from({ length: 40 }, (_, index) => makeRevision(index)));
    const first = await service.listRevisions('one', 7);
    assert.equal(first.items.length, 20);
    assert.equal(first.hasMore, true);
    const last = await service.listRevisions('one', 7, { cursor: first.nextCursor });
    assert.equal(last.items.length, 20);
    assert.equal(last.hasMore, false);
    assert.equal(last.nextCursor, null);
    const maximum = await service.listRevisions('one', 7, { pageSize: '100' });
    assert.equal(maximum.items.length, 40);
    assert.equal(maximum.pageSize, 100);
    assert.equal(maximum.nextCursor, null);
});

test('invalid page sizes and malformed/scoped cursors fail before querying revision data', async () => {
    const { service, revisions } = await setup();
    const origFind = revisions.find.bind(revisions);
    let queries = 0;
    revisions.find = (...args: any[]) => {
        queries++;
        return origFind(...args);
    };
    for (const pageSize of [0, -1, 101, 1.2, NaN, Infinity, null, true, [], {}, '', '0', '01', '20x', '1e2', '20.0', ' 20 ']) {
        await assert.rejects(() => service.listRevisions('one', 7, { pageSize }), { code: 'INVALID_PAGE_SIZE', status: 400 });
    }
    const payload = { v: 1, domainId: 'one', problemId: 7, createdAt: '2026-11-27T00:00:00.000Z', revisionId: makeRevision(1)._id };
    const encode = (item: any) => Buffer.from(contracts.canonicalJson(item)).toString('base64url');
    const valid = encode(payload);
    const invalid = [
        null, 1, {}, [], '', '%%%', 'A'.repeat(1025), `${valid}=`,
        Buffer.from([0xff, 0xfe]).toString('base64url'),
        Buffer.from('{').toString('base64url'),
        Buffer.from(contracts.canonicalJson(payload).replace('"v":1', '"v":1,"v":1')).toString('base64url'),
        encode({ ...payload, v: 2 }),
        encode({ ...payload, domainId: 'two' }),
        encode({ ...payload, problemId: 8 }),
        encode({ ...payload, extra: 'unexpected' }),
        encode({ ...payload, createdAt: '2026-02-30T00:00:00.000Z' }),
        encode({ ...payload, createdAt: '2026-11-27T00:00:00+00:00' }),
        encode({ ...payload, revisionId: { $ne: null } }),
        encode({ ...payload, revisionId: 'not-a-uuid' }),
    ];
    for (const cursor of invalid) {
        await assert.rejects(() => service.listRevisions('one', 7, { cursor }), { code: 'INVALID_REVISION_CURSOR', status: 400 });
    }
    assert.equal(queries, 0);
    assert.equal((await service.listRevisions('one', 7, { cursor: valid })).items.length, 0);
});

test('revision pages remain problem/domain scoped and use a private-data-safe metadata allowlist', async () => {
    const publicFields = makeRevision(1, { publishedAt: new Date('2026-11-27T02:00:00.000Z'), archivedAt: new Date('2026-11-27T03:00:00.000Z') });
    const { service } = await setup([
        publicFields,
        makeRevision(2),
        makeRevision(100, { domainId: 'two' }),
        makeRevision(101, { problemId: 8 }),
    ]);
    const page = await service.listRevisions('one', 7, { pageSize: 1 });
    const final = await service.listRevisions('one', 7, { cursor: page.nextCursor });
    assert.deepEqual([...page.items, ...final.items].map((item) => item.revisionId), [makeRevision(2)._id, makeRevision(1)._id]);
    assert.deepEqual(
        Object.keys(final.items[0]).sort(),
        ['revisionId', 'status', 'digest', 'createdAt', 'createdBy', 'publishedAt', 'archivedAt'].sort(),
    );
    const encoded = domain.apiJson({ page, final }).toString('utf8');
    for (const privateField of ['PRIVATE_', 'manifest', 'certificate', 'validationAttemptId', 'validationCleanupPending']) {
        assert.equal(encoded.includes(privateField), false);
    }
    await assert.rejects(() => service.listRevisions('two', 7, { cursor: page.nextCursor }), { code: 'INVALID_REVISION_CURSOR' });
    await assert.rejects(() => service.listRevisions('one', 8, { cursor: page.nextCursor }), { code: 'INVALID_REVISION_CURSOR' });
});

test('HTTP author revision endpoint preserves RBAC and problem isolation without leaking private fields', async () => {
    let activeUser = buildUser(3, 'Author', 'author');
    const app = createApp({
        domainId: 'one',
        devLocal: false,
        seedProblems: false,
        worker: false,
        authenticate: () => activeUser,
    });
    const info = await app.start();
    try {
        await app.service.problems.insertOne({ domainId: 'one', docId: 7, owner: 3, hidden: false, title: 'Sample', tag: [] });
        await app.service.revisions.insertOne(makeRevision(1));
        await app.service.revisions.insertOne(makeRevision(2));

        const res1 = await fetch(`${info.origin}/codenavi/api/v1/authoring/problems/7/revisions?pageSize=1`);
        assert.equal(res1.status, 200);
        const body1 = await res1.json();
        assert.equal(body1.items.length, 1);
        assert.equal(body1.hasMore, true);
        assert.equal(JSON.stringify(body1).includes('PRIVATE_'), false);

        // Non-owner learner denied
        activeUser = buildUser(4, 'Learner', 'learner');
        const denied = await fetch(`${info.origin}/codenavi/api/v1/authoring/problems/7/revisions?cursor=${encodeURIComponent(body1.nextCursor)}`);
        assert.equal(denied.status, 403);

        // Hidden problem denied for non-privileged learner
        await app.service.problems.updateOne({ domainId: 'one', docId: 7 }, { $set: { hidden: true } });
        const hiddenDenied = await fetch(`${info.origin}/codenavi/api/v1/authoring/problems/7/revisions`);
        assert.equal(hiddenDenied.status, 404);

        // Owner author continues cursor cleanly
        activeUser = buildUser(3, 'Author', 'author');
        const res2 = await fetch(`${info.origin}/codenavi/api/v1/authoring/problems/7/revisions?cursor=${encodeURIComponent(body1.nextCursor)}`);
        assert.equal(res2.status, 200);
        const body2 = await res2.json();
        assert.equal(body2.items[0].revisionId, makeRevision(1)._id);
        assert.equal(body2.hasMore, false);
    } finally {
        await app.close();
    }
});

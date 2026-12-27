import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { CatalogService } from '../../apps/api/src/contexts/catalog/service/catalog-service.ts';
import { filterCatalogItems } from '../../apps/web/src/core/state/state.mjs';

const domainId = 'catalog-filter-contract';
const fixtures = [
    { problemId: 1, tags: ['Array', 'literal.+'] },
    { problemId: 2, tags: ['array', 'literalZZ'] },
    { problemId: 3, tags: ['other'] },
    { problemId: 4, tags: [' Array '] },
];

async function seedMemoryStore(store: MemoryStore) {
    for (const fixture of fixtures) {
        const revisionId = `rev-${fixture.problemId}`;
        await store.collection('problems').insertOne({
            domainId,
            docId: fixture.problemId,
            owner: 9,
            hidden: false,
        });
        await store.collection('codenavi.revisions').insertOne({
            _id: revisionId,
            domainId,
            problemId: fixture.problemId,
            status: 'published',
            manifest: {
                title: `Problem ${fixture.problemId}`,
                tags: fixture.tags,
                mode: 'stdin_stdout',
                difficulty: 'easy',
            },
        });
        await store.collection('codenavi.publications').insertOne({
            domainId,
            problemId: fixture.problemId,
            revisionId,
        });
    }
}

async function memoryTagIds(store: MemoryStore, tag: string) {
    const result = await store.catalogQuery({
        domainId,
        uid: 9,
        includeHidden: true,
        tag,
        page: 1,
        pageSize: 20,
    });
    return result.items.map((item: any) => item.pdoc.docId);
}

test('MemoryStore and the browser catalog share input-trimmed, case-insensitive, literal exact-label tag semantics', async () => {
    const store = new MemoryStore();
    await seedMemoryStore(store);
    const browserItems = fixtures.map((fixture) => ({
        problemId: fixture.problemId,
        title: `Problem ${fixture.problemId}`,
        mode: 'stdin_stdout',
        tags: fixture.tags,
    }));

    for (const [tag, expected] of [
        ['array', [1, 2]],
        ['ARRAY', [1, 2]],
        ['  array  ', [1, 2]],
        [' LITERAL.+ ', [1]],
        ['   ', [1, 2, 3, 4]],
        ['missing', []],
    ] as const) {
        assert.deepEqual(await memoryTagIds(store, tag), expected, `MemoryStore tag=${JSON.stringify(tag)}`);
        assert.deepEqual(
            filterCatalogItems(browserItems, { tag }).map((item) => item.problemId),
            expected,
            `browser tag=${JSON.stringify(tag)}`,
        );
    }
});

test('CatalogService trims tag input and omits a whitespace-only filter before persistence', async () => {
    const service = new CatalogService(new MemoryStore());
    const seen: any[] = [];
    (service.repository as any).catalogQuery = async (options: any) => {
        seen.push(options);
        return { items: [], total: 0 };
    };
    const user = { id: 9, permissions: { viewProblem: true } } as any;

    await service.catalog(domainId, user, { tag: '  ArRaY  ' });
    await service.catalog(domainId, user, { tag: '   ' });

    assert.equal(seen[0].tag, 'ArRaY');
    assert.equal(seen[1].tag, undefined);
});

test('CatalogService honors bounded pageSize requests (1..100, default 20)', async () => {
    const service = new CatalogService(new MemoryStore());
    const seen: any[] = [];
    (service.repository as any).catalogQuery = async (options: any) => {
        seen.push(options);
        return { items: [], total: 0 };
    };
    const user = { id: 9, permissions: { viewProblem: true } } as any;

    await service.catalog(domainId, user, {});
    await service.catalog(domainId, user, { pageSize: '100' });
    await service.catalog(domainId, user, { pageSize: '9999' });
    await service.catalog(domainId, user, { pageSize: '0' });

    assert.equal(seen[0].pageSize, 20);
    assert.equal(seen[1].pageSize, 100);
    assert.equal(seen[2].pageSize, 100);
    assert.equal(seen[3].pageSize, 1);
});

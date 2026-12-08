import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { MemoryStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';
import { registerSysDesignExecutor } from '../../apps/api/src/modules/judges/sysdesign-executor.ts';
import { loadCatalogManifests, seedDevCatalog } from '../../apps/api/src/modules/seed/problem-seeder.ts';

const problemsDir = resolve(import.meta.dirname, '../../problems');

test('loadCatalogManifests loads and validates all 67 problems across 4 tracks', () => {
    const entries = loadCatalogManifests(problemsDir);
    assert.equal(entries.length, 67);
    assert.deepEqual(
        entries.map((e) => e.problemId),
        Array.from({ length: 67 }, (_, i) => i + 1),
    );
    const counts = entries.reduce<Record<string, number>>((acc, e) => {
        acc[e.track] = (acc[e.track] || 0) + 1;
        return acc;
    }, {});
    assert.deepEqual(counts, {
        algorithms: 20,
        sql: 20,
        'system-design': 12,
        'design-patterns': 15,
    });
});

test('seedDevCatalog publishes all 67 problems idempotently and validates System Design via self-attestation', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const cleanSysDesign = await registerSysDesignExecutor(service);
    try {
        const first = await seedDevCatalog(service, { problemsDir });
        assert.equal(first.total, 67);
        assert.equal(first.seeded, 67);
        assert.deepEqual(first.tracks, {
            algorithms: 20,
            sql: 20,
            'system-design': 12,
            'design-patterns': 15,
        });

        const catalog = await service.catalog('default', { id: 1, permissions: { viewProblem: true, viewHidden: true } } as any, { page: 1 });
        assert.equal(catalog.total, 67);
        assert.equal(catalog.items.length, 20);

        // System design problems (41..52) have published & validated revisions
        for (let pid = 41; pid <= 52; pid++) {
            const rev = await service.activeRevision('default', pid);
            assert.ok(rev);
            assert.equal(rev.status, 'published');
            assert.equal(rev.manifest.mode, 'system_design');
            assert.equal(rev.certificate?.runtimes?.sysdesign_sim?.referencePassed, true);
        }

        // Second run is a no-op because digests match
        const second = await seedDevCatalog(service, { problemsDir });
        assert.equal(second.total, 67);
        assert.equal(second.seeded, 0);
    } finally {
        await cleanSysDesign();
        await service.destroy();
    }
});

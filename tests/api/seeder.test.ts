import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { registerSysDesignExecutor } from '../../apps/api/src/executors/sysdesign-executor.ts';
import { loadCatalogManifests, seedDevCatalog } from '../../apps/api/src/bootstrap/content/problem-seeder.ts';

const problemsDir = resolve(import.meta.dirname, '../../content/problems');
const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

test('loadCatalogManifests loads and validates all 99 problems across 4 tracks', () => {
    const entries = loadCatalogManifests(problemsDir);
    assert.equal(entries.length, 99);
    assert.deepEqual(
        entries.map((e) => e.problemId).sort((a, b) => a - b),
        Array.from({ length: 99 }, (_, i) => i + 1),
    );
    const counts = entries.reduce<Record<string, number>>((acc, e) => {
        acc[e.track] = (acc[e.track] || 0) + 1;
        return acc;
    }, {});
    assert.deepEqual(counts, {
        algorithms: 32,
        sql: 32,
        'system-design': 20,
        'design-patterns': 15,
    });
});

test('seedDevCatalog publishes all 99 problems idempotently and validates System Design via self-attestation', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const cleanSysDesign = await registerSysDesignExecutor(service);
    try {
        const first = await seedDevCatalog(service, { problemsDir });
        assert.equal(first.total, 99);
        assert.equal(first.seeded, 99);
        assert.deepEqual(first.tracks, {
            algorithms: 32,
            sql: 32,
            'system-design': 20,
            'design-patterns': 15,
        });

        const catalog = await service.catalog('default', { id: 1, permissions: { viewProblem: true, viewHidden: true } } as any, { page: 1 });
        assert.equal(catalog.total, 99);
        assert.equal(catalog.items.length, 20);

        // System design problems (41..52 and 92..99) have published & validated revisions
        for (const pid of [...Array.from({ length: 12 }, (_, i) => 41 + i), ...Array.from({ length: 8 }, (_, i) => 92 + i)]) {
            const rev = await service.activeRevision('default', pid);
            assert.ok(rev);
            assert.equal(rev.status, 'published');
            assert.equal(rev.manifest.mode, 'system_design');
            assert.equal(rev.certificate?.runtimes?.sysdesign_sim?.referencePassed, true);
        }

        // Second run is a no-op because digests match
        const second = await seedDevCatalog(service, { problemsDir });
        assert.equal(second.total, 99);
        assert.equal(second.seeded, 0);
    } finally {
        await cleanSysDesign();
        await service.destroy();
    }
});

test('seedDevCatalog refreshes same-digest certificates from shared capabilities without reseeding', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const cleanSysDesign = await registerSysDesignExecutor(service);
    try {
        await seedDevCatalog(service, { problemsDir });
        const before = await service.activeRevision('default', 1);
        assert.equal(before.certificate?.runtimes?.cpp, undefined);
        const originalValidatedAt = before.certificate.validatedAt.getTime();
        const originalValidatedBy = before.certificate.validatedBy;

        const removeCpp = await service.registerExecutor('stdin_stdout', 'cpp', {
            execute: async () => {
                throw new Error('seed certificate refresh must not execute submissions');
            },
            version: 'codenavi-harness/1',
            runtimeDigest: `sha256:${'a'.repeat(64)}`,
            verified: true,
            cancellationSafe: true,
            customRunVerified: true,
            evidenceRef: 'sha256:test-evidence',
        });
        try {
            const second = await seedDevCatalog(service, { problemsDir });
            assert.equal(second.seeded, 0);
            const after = await service.activeRevision('default', 1);
            assert.equal(after.digest, before.digest);
            assert.equal(after.certificate?.runtimes?.cpp?.runtimeDigest, `sha256:${'a'.repeat(64)}`);
            assert.equal(after.certificate?.runtimes?.cpp?.referencePassed, true);
            assert.equal(after.certificate?.runtimes?.cpp?.mutantsRejected, true);
            assert.equal(after.certificate?.runtimes?.cpp?.evidenceRef, 'sha256:test-evidence');
            assert.equal(after.certificate.validatedAt.getTime(), originalValidatedAt, 'refresh preserves original validation time');
            assert.equal(after.certificate.validatedBy, originalValidatedBy, 'refresh preserves original validator');
            assert.equal(after.certificate.refreshedBy, 1);
            assert.ok(after.certificate.refreshedAt instanceof Date);

            const validatedAt = after.certificate.validatedAt.getTime();
            const refreshedAt = after.certificate.refreshedAt.getTime();
            const third = await seedDevCatalog(service, { problemsDir });
            assert.equal(third.seeded, 0);
            const unchanged = await service.activeRevision('default', 1);
            assert.equal(unchanged.certificate.validatedAt.getTime(), validatedAt, 'an unchanged certificate is not rewritten');
            assert.equal(unchanged.certificate.refreshedAt.getTime(), refreshedAt, 'an unchanged refresh is not rewritten');
        } finally {
            await removeCpp();
        }
    } finally {
        await cleanSysDesign();
        await service.destroy();
    }
});

test('seedDevCatalog preserves author validation and fails closed until a new runtime is revalidated', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    try {
        await seedDevCatalog(service, { problemsDir });
        const seeded = await service.activeRevision('default', 1);
        const authorCertificate = {
            contractVersion: seeded.certificate.contractVersion,
            manifestDigest: seeded.digest,
            runtimes: {
                cpp: {
                    executorVersion: 'author-harness/1',
                    runtimeDigest: `sha256:${'a'.repeat(64)}`,
                    referencePassed: true,
                    mutantsRejected: true,
                    evidenceRef: 'author-evidence-v1',
                },
            },
            validatedAt: new Date('2026-01-02T03:04:05.000Z'),
            validatedBy: 7,
        };
        await service.revisions.updateOne(
            { _id: seeded._id },
            { $set: { createdBy: 7, publishedBy: 7, certificate: authorCertificate } },
        );
        const before = await service.activeRevision('default', 1);
        const removeCpp = await service.registerExecutor('stdin_stdout', 'cpp', {
            execute: async () => {
                throw new Error('seeder must not execute or revalidate an author revision');
            },
            version: 'author-harness/2',
            runtimeDigest: `sha256:${'b'.repeat(64)}`,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'runtime-evidence-v2',
        });
        try {
            const result = await seedDevCatalog(service, { problemsDir, ownerUid: 1 });
            assert.equal(result.seeded, 0);
            const after = await service.activeRevision('default', 1);
            assert.deepEqual(after.certificate, before.certificate, 'author attestation and provenance must not be overwritten');
            assert.equal(after.createdBy, 7);
            assert.equal(after.publishedBy, 7);
            assert.equal(after.certificate.refreshedBy, undefined);
            const capabilities = await service.sharedCapabilityMap(after.certificate);
            assert.equal(
                domain.certificateValidForRuntime(after, 'cpp', capabilities),
                false,
                'a new runtime must remain inadmissible until the author revalidates the revision',
            );
        } finally {
            await removeCpp();
        }
    } finally {
        await service.destroy();
    }
});

test('seedDevCatalog advances revision and publication cleanly on manifest change and skips author-owned revisions', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    try {
        await seedDevCatalog(service, { problemsDir });
        const original = await service.activeRevision('default', 1);
        assert.ok(original);

        // Simulate an older seeder-managed revision at the deterministic id with a stale digest.
        const staleManifest = structuredClone(original.manifest);
        staleManifest.title = 'Stale Title Before Reseed';
        const staleDigest = domain.digest(staleManifest);
        await service.revisions.updateOne(
            { _id: original._id },
            { $set: { manifest: staleManifest, digest: staleDigest, controlEpoch: 1 } },
        );
        await service.publications.updateOne(
            { domainId: 'default', problemId: 1 },
            { $set: { revisionId: original._id, digest: staleDigest, epoch: 1 } },
        );

        const reseeded = await seedDevCatalog(service, { problemsDir });
        assert.equal(reseeded.seeded, 1, 'only the stale seeder-managed problem reseeds');
        const updated = await service.activeRevision('default', 1);
        const pub = await service.publications.findOne({ domainId: 'default', problemId: 1 });
        assert.notEqual(updated._id, original._id, 'a fresh revision id avoids colliding with the stale deterministic id');
        assert.equal(updated.digest, original.digest);
        assert.equal(pub.digest, updated.digest, 'publication and active revision share the new digest');
        assert.equal(pub.epoch, 2, 'publication epoch advances instead of resetting to 1');

        const noop = await seedDevCatalog(service, { problemsDir });
        assert.equal(noop.seeded, 0, 'subsequent seed with matching digest is a no-op');

        // Now mark problem 2 as author-owned with a custom digest: seeder must leave it alone.
        const prob2 = await service.activeRevision('default', 2);
        const customManifest = structuredClone(prob2.manifest);
        customManifest.title = 'Author Custom Problem 2';
        const customDigest = domain.digest(customManifest);
        await service.revisions.updateOne(
            { _id: prob2._id },
            {
                $set: {
                    createdBy: 42,
                    publishedBy: 42,
                    manifest: customManifest,
                    digest: customDigest,
                    'certificate.validatedBy': 42,
                },
            },
        );
        await service.publications.updateOne(
            { domainId: 'default', problemId: 2 },
            { $set: { digest: customDigest } },
        );
        const afterAuthor = await seedDevCatalog(service, { problemsDir, ownerUid: 1 });
        assert.equal(afterAuthor.seeded, 0, 'author-owned revision with different digest is not overwritten');
        const kept = await service.activeRevision('default', 2);
        assert.equal(kept.digest, customDigest);
        assert.equal(kept.createdBy, 42);
    } finally {
        await service.destroy();
    }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MemoryStore } from '../../../apps/api/src/platform/store.ts';
import {
    ClientJar,
    createFixtureKit,
    createManifest,
    createMemoryFixture,
    createRecord,
    createRevision,
} from './app-fixtures.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../apps/api/src/domain/validation.cjs');

test('shared fixture factories return fresh objects and arrays on every call', () => {
    const options = { title: 'Fresh fixture', tags: ['f4'], hiddenInput: 'HIDDEN_MARKER_O6' };
    const first = createManifest(options);
    const second = createManifest(options);
    assert.notEqual(first, second);
    assert.notEqual(first.tags, second.tags);
    assert.notEqual(first.testcases, second.testcases);
    assert.notEqual(first.testcases[0], second.testcases[0]);
    first.tags.push('mutated');
    first.testcases[0].input = 'MUTATED';
    assert.deepEqual(second.tags, ['f4']);
    assert.equal(second.testcases[0].input, 'HIDDEN_MARKER_O6');

    const kit = createFixtureKit({ manifest: options, runtimeDigest: `sha256:${'c'.repeat(64)}` });
    const revisionA = kit.revision('rev-a', 'alpha', 100, 'published', 501);
    const revisionB = kit.revision('rev-a', 'alpha', 100, 'published', 501);
    assert.notEqual(revisionA, revisionB);
    assert.notEqual(revisionA.manifest, revisionB.manifest);
    assert.equal(revisionA.digest, domain.digest(revisionA.manifest));
    assert.equal(revisionB.certificate.runtimes.python.runtimeDigest, `sha256:${'c'.repeat(64)}`);
    revisionA.manifest.title = 'tampered';
    assert.notEqual(domain.digest(revisionA.manifest), revisionA.digest, 'digest must bind manifest content');
});

test('shared app fixture keeps stores and apps isolated while seeding fresh ids', async () => {
    const first = createMemoryFixture({ domains: ['alpha', 'beta'], authenticate: () => null });
    const second = createMemoryFixture({ domains: ['alpha'], authenticate: () => null });
    assert.ok(first.store instanceof MemoryStore);
    assert.ok(second.store instanceof MemoryStore);
    assert.notEqual(first.store, second.store);
    assert.notEqual(first.alpha, first.beta);
    assert.equal(first.alpha, first.alpha);

    const kit = createFixtureKit({ manifest: { title: 'Seed fixture', hiddenInput: 'HIDDEN_SEED' } });
    await kit.seedProblem(first.store, { domainId: 'alpha', docId: 100, owner: 501, hidden: false, revisionId: 'rev-100' });
    await kit.seedProblem(first.store, { domainId: 'alpha', docId: 101, owner: 502, hidden: true, revisionId: 'rev-101', status: 'validated' });
    const firstProblems = (first.store.collection('problems') as any).docs;
    const secondProblems = (second.store.collection('problems') as any).docs;
    assert.equal(firstProblems.length, 2);
    assert.equal(secondProblems.length, 0, 'a second fixture never sees first fixture data');
    assert.equal((first.store.collection('codenavi.publications') as any).docs.length, 1);
    assert.equal((first.store.collection('codenavi.revisions') as any).docs.length, 2);

    const recordA = kit.record({ domainId: 'alpha', uid: 501, pid: 100, code: 'SOURCE_A', revisionId: 'rev-100' });
    const recordB = kit.record({ domainId: 'alpha', uid: 501, pid: 100, code: 'SOURCE_A', revisionId: 'rev-100' });
    assert.notEqual(recordA._id, recordB._id);
    assert.notEqual(recordA.codenavi.createdAt, undefined);
    assert.equal(recordA.code, 'SOURCE_A');
    const cra = new ClientJar('http://127.0.0.1:1');
    const crb = new ClientJar('http://127.0.0.1:1');
    assert.notEqual(cra, crb);
    assert.equal(cra.cookie, '');
    assert.equal(crb.csrfToken, '');
});

test('direct shared factories bind manifest digest and preserve runtime options', () => {
    const manifest = createManifest({ title: 'Direct fixture', hiddenInput: 'DIRECT_HIDDEN' });
    const revision = createRevision({
        id: 'rev-direct',
        domainId: 'alpha',
        problemId: 7,
        status: 'published',
        createdBy: 501,
        manifest,
        runtimeDigest: `sha256:${'d'.repeat(64)}`,
    });
    assert.equal(revision.manifest, manifest);
    assert.equal(revision.certificate.manifestDigest, revision.digest);
    assert.equal(revision.certificate.runtimes.python.runtimeDigest, `sha256:${'d'.repeat(64)}`);
    const record = createRecord(
        { domainId: 'alpha', uid: 501, pid: 7, code: 'DIRECT_SOURCE', revisionId: 'rev-direct' },
        { manifest, time: 12, memory: 1024 },
    );
    assert.equal(record.time, 12);
    assert.equal(record.memory, 1024);
    assert.equal(record.codenavi.revisionDigest, revision.digest);
    assert.equal(createRecord({ domainId: 'alpha', uid: 1, pid: 1, code: '', revisionId: 'r' }).time, 0);
});

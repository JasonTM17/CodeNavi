// Phase 95: offline cross-stack contract fixture digest parity checks.
// Uses only committed fixtures, a canonical lock file and OS temp fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    computeFixtureParity,
    FIXTURE_BUNDLES,
    FIXTURE_PARITY_ALGORITHM,
    FIXTURE_PARITY_LOCK_PATH,
    lfNormalize,
    verifyFixtureParityLock,
} from '../../infra/scripts/gates/ci-evidence-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const lockPath = join(root, 'packages/contracts/fixture-parity-v1.json');

function sha256Hex(text) {
    return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function makeSyntheticRepo(t) {
    const dir = mkdtempSync(join(os.tmpdir(), 'cn-fixture-parity-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const schemaPath = join(dir, 'packages/contracts/schema/protocol-v1.schema.json');
    mkdirSync(dirname(schemaPath), { recursive: true });
    writeFileSync(schemaPath, JSON.stringify({ properties: { contractVersion: { const: 1 } } }), 'utf8');
    for (const name of FIXTURE_BUNDLES) {
        const bundleDir = join(dir, 'packages/contracts/fixtures', name);
        mkdirSync(bundleDir, { recursive: true });
        writeFileSync(join(bundleDir, `sample-${name}.json`), `{"bundle":"${name}"}\n`, 'utf8');
        if (name === 'mobile-v1') {
            const sample = lfNormalize(readFileSync(join(bundleDir, 'sample-mobile-v1.json'), 'utf8'));
            writeFileSync(join(bundleDir, 'manifest.json'), JSON.stringify({
                files: [{ file: 'sample-mobile-v1.json', sha256: sha256Hex(sample) }],
            }, null, 2) + '\n', 'utf8');
        }
    }
    const computed = computeFixtureParity(dir);
    const lock = {
        schemaVersion: 1,
        contractVersion: computed.contractVersion,
        algorithm: FIXTURE_PARITY_ALGORITHM,
        bundles: Object.fromEntries(FIXTURE_BUNDLES.map((name) => [name, {
            dir: computed.bundles[name].dir,
            files: computed.bundles[name].files,
            sha256: computed.bundles[name].sha256,
        }])),
        combinedSha256: computed.combinedSha256,
    };
    writeFileSync(join(dir, FIXTURE_PARITY_LOCK_PATH), JSON.stringify(lock, null, 2) + '\n', 'utf8');
    return { dir, lock, computed, schemaPath };
}

test('canonical fixture parity lock matches live contract fixtures and mobile-v1 manifest digests', () => {
    assert.ok(existsSync(lockPath), 'packages/contracts/fixture-parity-v1.json must exist');
    const result = verifyFixtureParityLock(root);
    assert.equal(result.ok, true, `fixture parity lock errors: ${result.errors.join('; ')}`);
    assert.equal(FIXTURE_PARITY_ALGORITHM, 'sha256-lf-normalized-file-lines-v1');
    assert.equal(result.lock.algorithm, 'sha256-lf-normalized-file-lines-v1');
    assert.equal(result.lock.contractVersion, 1);

    const schema = JSON.parse(readFileSync(join(root, 'packages/contracts/schema/protocol-v1.schema.json'), 'utf8'));
    assert.equal(result.lock.contractVersion, schema.properties.contractVersion.const);
    const computed = computeFixtureParity(root);
    assert.equal(computed.combinedSha256, result.lock.combinedSha256);
    const lockBundles = Object.keys(result.lock.bundles).sort();
    assert.deepEqual(lockBundles, [...FIXTURE_BUNDLES].sort());
    assert.deepEqual(result.lock.bundles.compat.files, [
        'openapi-v1-prod-snapshot.json',
        'route-snapshot.json',
        'tc22-cases.json',
        'wire-codecs.json',
    ]);
    assert.equal(result.lock.bundles.judging.files.length, 18);
    assert.equal(result.lock.bundles['mobile-v1'].files.length, 8);

    const mobileDir = join(root, 'packages/contracts/fixtures/mobile-v1');
    const manifest = JSON.parse(readFileSync(join(mobileDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.files.length, 7, 'mobile-v1 manifest lists every non-manifest fixture');
    for (const entry of manifest.files) {
        const raw = lfNormalize(readFileSync(join(mobileDir, entry.file), 'utf8'));
        assert.equal(sha256Hex(raw), entry.sha256, `mobile-v1 manifest digest drift for ${entry.file}`);
    }

    const judgingDir = join(root, 'packages/contracts/fixtures/judging');
    const judgingManifest = JSON.parse(readFileSync(join(judgingDir, 'manifest.json'), 'utf8'));
    const onDisk = readdirSync(judgingDir).filter((f) => f.endsWith('.json') && f !== 'manifest.json').sort();
    assert.deepEqual(judgingManifest.cases.map((c) => c.file).sort(), onDisk);
    assert.equal(judgingManifest.cases.length, 17);
});

test('all five stacks carry an offline consumer of the shared fixture parity lock', () => {
    const stackConsumers = {
        web: 'tests/contracts/fixture-parity.test.mjs',
        spring: 'apps/server/contract-tests/src/test/kotlin/vn/codenavi/contracts/FixtureDigestParityTest.kt',
        android: 'apps/android/app/src/test/java/dev/codenavi/app/testing/FixtureParityLockTest.kt',
        go: 'workers/go-runner/internal/workerproto/fixture_parity_test.go',
        python: 'tests/sql/test_contract_transport.py',
    };
    for (const [stack, relPath] of Object.entries(stackConsumers)) {
        const abs = join(root, relPath);
        assert.ok(existsSync(abs), `${stack} fixture parity consumer missing: ${relPath}`);
        const source = readFileSync(abs, 'utf8');
        assert.ok(source.includes('fixture-parity-v1.json'), `${stack} consumer must reference fixture-parity-v1.json`);
        assert.ok(source.includes(FIXTURE_PARITY_ALGORITHM), `${stack} consumer must pin ${FIXTURE_PARITY_ALGORITHM}`);
    }
    // Existing fixture consumers still point at the same shared contract fixture trees.
    const androidCorpus = readFileSync(join(root, 'apps/android/app/src/test/java/dev/codenavi/app/testing/MobileV1Corpus.kt'), 'utf8');
    assert.ok(androidCorpus.includes('mobile-v1') && androidCorpus.includes('manifest') && androidCorpus.includes('SHA-256'));
    const androidTestPaths = readFileSync(join(root, 'apps/android/app/src/test/java/dev/codenavi/app/testing/TestPaths.kt'), 'utf8');
    assert.ok(androidTestPaths.includes('packages/contracts/fixtures/mobile-v1/manifest.json'));
    const goAudit = readFileSync(join(root, 'workers/go-runner/internal/audit/workerproto/broker_audit.go'), 'utf8');
    assert.ok(goAudit.includes('packages/contracts/fixtures/judging/manifest.json'));
    const webMobile = readFileSync(join(root, 'tests/contracts/mobile-v1.test.mjs'), 'utf8');
    assert.ok(webMobile.includes("'packages/contracts/fixtures/mobile-v1'"));
});

test('fixture parity lock verification rejects tampered fixture bytes or tampered combined digest', (t) => {
    const { dir, computed } = makeSyntheticRepo(t);
    const good = verifyFixtureParityLock(dir);
    assert.equal(good.ok, true, good.errors.join('; '));

    const compatFile = join(dir, computed.bundles.compat.dir, computed.bundles.compat.files[0]);
    writeFileSync(compatFile, `${readFileSync(compatFile, 'utf8')} `, 'utf8');
    const tampered = verifyFixtureParityLock(dir);
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e) => e.startsWith('compat: sha256')), tampered.errors.join('; '));
    assert.ok(tampered.errors.some((e) => e.startsWith('combinedSha256')), tampered.errors.join('; '));

    const { dir: dir2 } = makeSyntheticRepo(t);
    const lockFile = join(dir2, FIXTURE_PARITY_LOCK_PATH);
    const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
    lock.combinedSha256 = '0'.repeat(64);
    writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n', 'utf8');
    const badCombined = verifyFixtureParityLock(dir2);
    assert.equal(badCombined.ok, false);
    assert.ok(badCombined.errors.some((e) => e.startsWith('combinedSha256')), badCombined.errors.join('; '));
});

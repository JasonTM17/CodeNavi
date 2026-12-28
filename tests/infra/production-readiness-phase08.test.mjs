/**
 * Phase 08 production-readiness offline audit contract.
 *
 * Proves:
 *   - a fresh `runAudit()` deep-equals the committed canonical evidence JSON and
 *     the CLI writes the exact same bytes;
 *   - a single tampered digest in a profile copy, a tampered manifest byte and a
 *     tampered fixture byte are each rejected with an exact reason and field;
 *   - restore outside the source environment matches 100% of locked file hashes,
 *     counts and bytes, and leaves the origin snapshot unchanged;
 *   - read-only verification runs before the write probe on a separate target,
 *     performs zero writes and the original restore target stays byte- and
 *     mtime-identical afterwards;
 *   - the snapshot comparator detects added files, changed bytes and mtime-only
 *     changes (negative control for the read-only no-mutation claim).
 *
 * Everything runs in isolated `os.tmpdir()` directories cleaned by `t.after`.
 * This suite never reads `plans/` or `.git`, never touches `.env*`, never opens a
 * socket and never invokes git or Docker.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
    BUNDLE_ID, EVIDENCE_PATH, MARKER_RECORD_ID, SCOPE_LABEL, canonicalJsonStringify,
    buildTrialProfile, compareSnapshots, computeProfileSha256, runAudit, runOfflineDrill,
    sha256Hex, snapshotDirectory, verifyTrialProfile, writeSyntheticBundle,
} from '../../infra/release/production-readiness-phase08-audit.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const EVIDENCE_FILE = resolve(REPO_ROOT, EVIDENCE_PATH);
const AUDIT_SCRIPT = resolve(REPO_ROOT, 'infra/release/production-readiness-phase08-audit.mjs');

function makeTemp(t, label) {
    const dir = mkdtempSync(join(tmpdir(), `codenavi-phase08-test-${label}-`));
    t.after(() => {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    return dir;
}

test('fresh audit run equals committed canonical evidence byte-for-byte', async () => {
    const raw = readFileSync(EVIDENCE_FILE, 'utf8');
    assert.equal(raw.includes('\r'), false, 'evidence must be LF-only');
    assert.equal(raw.endsWith('\n'), true, 'evidence must end with a newline');
    const committed = JSON.parse(raw);
    assert.equal(raw, canonicalJsonStringify(committed), 'committed evidence must be canonical sorted-key JSON');

    const fresh = await runAudit();
    assert.deepStrictEqual(fresh, committed);
    assert.equal(committed.checksPassed, true);
    assert.equal(committed.scopeLabel, SCOPE_LABEL);
    assert.equal(committed.scope.stagingEnvironmentUsed, false);
    assert.equal(committed.boundaries.stagingE12, 'NOT_RUN_STAGING_E12');
    assert.equal(committed.boundaries.e22RollbackQueuedTurnsTwoVersions, 'NOT_RUN_E22');
    assert.equal(committed.boundaries.phase98, 'NOT_RUN_PHASE_98');
    assert.equal(committed.boundaries.g7OwnerSignatures, 'PENDING_HUMAN');
    assert.equal(committed.boundaries.githubActionsCi, 'NOT_RUN_CI');
    assert.equal(committed.boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(committed.boundaries.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(committed.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(committed.restoreOutsideSource.allLockedHashesMatchLock, true);
    assert.equal(committed.restoreOutsideSource.hashMatchPercent, 100);
    assert.equal(committed.readOnlyVerification.noMutationObserved, true);
    assert.equal(committed.writeProbe.readOnlyTargetUnchangedAfterWriteProbe, true);

    const tempRoot = resolve(tmpdir());
    assert.equal(raw.includes(tempRoot), false, 'host temp path must not appear in evidence');
    assert.equal(raw.includes(tempRoot.replaceAll('\\', '\\\\')), false, 'host temp path must not appear in evidence');
    assert.equal(raw.includes(REPO_ROOT), false, 'repository path must not appear in evidence');
    assert.equal(raw.includes(REPO_ROOT.replaceAll('\\', '\\\\')), false, 'repository path must not appear in evidence');
    assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(raw), false, 'clock timestamp must not appear in evidence');
});

test('CLI writes canonical evidence identical to the committed JSON via --out', (t) => {
    const dir = makeTemp(t, 'cli');
    const out = join(dir, 'evidence.json');
    const result = spawnSync(process.execPath, [AUDIT_SCRIPT, '--out', out], {
        encoding: 'utf8',
        windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(out, 'utf8'), readFileSync(EVIDENCE_FILE, 'utf8'));
});

test('tampered profile digest copies are rejected with exact reason and field', (t) => {
    const origin = makeTemp(t, 'profile');
    const bundleDir = join(origin, 'bundle');
    const bundleInfo = writeSyntheticBundle(bundleDir);
    const profile = buildTrialProfile(bundleDir);

    assert.equal(profile.fileCount, 5);
    assert.equal(profile.totalBytes, bundleInfo.files.reduce((sum, file) => sum + file.bytes, 0));
    assert.equal(profile.files.length, 5);
    assert.equal(bundleInfo.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256)), true);

    const original = verifyTrialProfile(profile, bundleDir);
    assert.equal(original.ok, true);
    assert.equal(original.reason, null);
    assert.equal(original.verifiedDigests.profileSha256, true);
    assert.equal(original.verifiedDigests.manifestSha256, true);
    assert.equal(original.verifiedDigests.fileDigests, 5);
    assert.equal(original.fileCountVerified, 5);
    assert.equal(original.totalBytesVerified, profile.totalBytes);

    const tamperedCopy = structuredClone(profile);
    tamperedCopy.files[1].sha256 = 'f'.repeat(64);
    const rejectedProfile = verifyTrialProfile(tamperedCopy, bundleDir);
    assert.equal(rejectedProfile.ok, false);
    assert.equal(rejectedProfile.reason, 'profile-digest-mismatch');
    assert.equal(rejectedProfile.field, 'profileSha256');
    assert.equal(rejectedProfile.verifiedDigests.profileSha256, false);

    const rehashed = structuredClone(profile);
    rehashed.files[1].sha256 = sha256Hex(Buffer.from('phase08-tampered-digest', 'utf8'));
    rehashed.profileSha256 = computeProfileSha256(rehashed);
    const rejectedFileLock = verifyTrialProfile(rehashed, bundleDir);
    assert.equal(rejectedFileLock.ok, false);
    assert.equal(rejectedFileLock.reason, 'file-digest-mismatch');
    assert.equal(rejectedFileLock.field, 'files[1].sha256');
    assert.equal(rejectedFileLock.path, profile.files[1].path);
    assert.equal(rejectedFileLock.verifiedDigests.fileDigests, 1);

    const rehashedManifest = structuredClone(profile);
    rehashedManifest.manifestSha256 = '1'.repeat(64);
    rehashedManifest.profileSha256 = computeProfileSha256(rehashedManifest);
    const rejectedManifest = verifyTrialProfile(rehashedManifest, bundleDir);
    assert.equal(rejectedManifest.ok, false);
    assert.equal(rejectedManifest.reason, 'manifest-digest-mismatch');
    assert.equal(rejectedManifest.field, 'manifestSha256');
    assert.equal(rejectedManifest.verifiedDigests.manifestSha256, false);
});

test('tampered fixture byte and manifest byte are rejected without touching origin', (t) => {
    const origin = makeTemp(t, 'origin');
    const tamper = makeTemp(t, 'tamper');
    const bundleDir = join(origin, 'bundle');
    writeSyntheticBundle(bundleDir);
    const profile = buildTrialProfile(bundleDir);
    writeFileSync(join(origin, 'trial-profile.json'), canonicalJsonStringify(profile), 'utf8');
    const before = snapshotDirectory(origin);

    const fixtureTamperDir = join(tamper, 'fixture-tamper');
    cpSync(bundleDir, fixtureTamperDir, { recursive: true });
    const fixturePath = join(fixtureTamperDir, profile.files[0].path);
    const fixtureText = readFileSync(fixturePath, 'utf8');
    const tamperedFixtureText = fixtureText.replace('9001', '9002');
    assert.notEqual(tamperedFixtureText, fixtureText);
    assert.equal(Buffer.byteLength(tamperedFixtureText), Buffer.byteLength(fixtureText));
    writeFileSync(fixturePath, tamperedFixtureText, 'utf8');
    const fixtureResult = verifyTrialProfile(profile, fixtureTamperDir);
    assert.equal(fixtureResult.ok, false);
    assert.equal(fixtureResult.reason, 'file-digest-mismatch');
    assert.equal(fixtureResult.field, 'files[0].sha256');
    assert.equal(fixtureResult.path, profile.files[0].path);
    assert.equal(fixtureResult.verifiedDigests.profileSha256, true);
    assert.equal(fixtureResult.verifiedDigests.manifestSha256, true);

    const manifestTamperDir = join(tamper, 'manifest-tamper');
    cpSync(bundleDir, manifestTamperDir, { recursive: true });
    const manifestPath = join(manifestTamperDir, 'manifest.json');
    const manifestText = readFileSync(manifestPath, 'utf8');
    const tamperedManifestText = manifestText.replace(BUNDLE_ID, `${BUNDLE_ID.slice(0, -1)}X`);
    assert.notEqual(tamperedManifestText, manifestText);
    writeFileSync(manifestPath, tamperedManifestText, 'utf8');
    const manifestResult = verifyTrialProfile(profile, manifestTamperDir);
    assert.equal(manifestResult.ok, false);
    assert.equal(manifestResult.reason, 'manifest-digest-mismatch');
    assert.equal(manifestResult.field, 'manifestSha256');

    const after = snapshotDirectory(origin);
    const comparison = compareSnapshots(before, after);
    assert.equal(comparison.identical, true);
    assert.equal(verifyTrialProfile(profile, bundleDir).ok, true);
});

test('read-only verification runs before write probe and original target stays untouched', () => {
    const drill = runOfflineDrill();

    assert.equal(drill.checksPassed, true);
    assert.equal(drill.scopeLabel, SCOPE_LABEL);
    assert.equal(drill.restoreOutsideSource.sourceOriginOutsideRepo, true);
    assert.equal(drill.restoreOutsideSource.restoredTargetOutsideRepo, true);
    assert.equal(drill.restoreOutsideSource.sourceAndTargetDistinct, true);
    assert.equal(drill.restoreOutsideSource.lockedFileCountRestored, drill.fixture.fileCount);
    assert.equal(drill.restoreOutsideSource.lockedBytesRestored, drill.fixture.totalBytes);
    assert.equal(drill.restoreOutsideSource.hashMatchPercent, 100);
    assert.equal(drill.restoreOutsideSource.sourceOriginUntouchedThroughAllPhases, true);

    assert.equal(drill.readOnlyVerification.executedBeforeWriteProbe, true);
    assert.equal(drill.readOnlyVerification.mode, 'read-only');
    assert.equal(drill.readOnlyVerification.openFlag, 'r');
    assert.equal(drill.readOnlyVerification.filesOpenedReadOnly, drill.fixture.fileCount);
    assert.equal(drill.readOnlyVerification.bytesRead, drill.fixture.totalBytes);
    assert.equal(drill.readOnlyVerification.hashesVerifiedAgainstLock, drill.fixture.fileCount);
    assert.equal(drill.readOnlyVerification.writesPerformed, 0);
    assert.equal(drill.readOnlyVerification.fileListUnchanged, true);
    assert.equal(drill.readOnlyVerification.contentHashesUnchanged, true);
    assert.equal(drill.readOnlyVerification.mtimeUnchanged, true);
    assert.equal(drill.readOnlyVerification.noMutationObserved, true);
    assert.equal(drill.readOnlyVerification.snapshotBefore.treeDigest, drill.readOnlyVerification.snapshotAfter.treeDigest);

    assert.equal(drill.writeProbe.executedAfterReadOnlyVerification, true);
    assert.equal(drill.writeProbe.writeProbeTargetOutsideRepo, true);
    assert.equal(drill.writeProbe.writeProbeTargetDistinctFromReadOnlyTarget, true);
    assert.equal(drill.writeProbe.restoredFilesCopiedIntoWriteProbe, drill.fixture.fileCount);
    assert.equal(drill.writeProbe.markerPath, 'write-probe/marker.json');
    assert.equal(drill.writeProbe.markerRecordId, MARKER_RECORD_ID);
    assert.equal(drill.writeProbe.markerWritten, true);
    assert.equal(drill.writeProbe.markerExists, true);
    assert.equal(drill.writeProbe.markerReadBackMatches, true);
    assert.equal(drill.writeProbe.markerAbsentInReadOnlyTarget, true);
    assert.equal(drill.writeProbe.readOnlyTargetStillVerifiesAgainstLock, true);
    assert.equal(drill.writeProbe.readOnlyTargetFileListUnchanged, true);
    assert.equal(drill.writeProbe.readOnlyTargetHashesUnchanged, true);
    assert.equal(drill.writeProbe.readOnlyTargetMtimeUnchanged, true);
    assert.equal(drill.writeProbe.readOnlyTargetUnchangedAfterWriteProbe, true);
    assert.equal(
        drill.writeProbe.readOnlyTargetSnapshotBeforeWrite.treeDigest,
        drill.writeProbe.readOnlyTargetSnapshotAfterWrite.treeDigest,
    );
    assert.equal(drill.restoreOutsideSource.restoredTargetTreeDigest, drill.readOnlyVerification.snapshotBefore.treeDigest);

    assert.equal(drill.tempDirectories.count, 4);
    assert.equal(drill.tempDirectories.allOutsideRepo, true);
    assert.equal(drill.tempDirectories.allDistinct, true);
    assert.equal(drill.tempDirectories.allRemovedAfterFinally, true);
});

test('snapshot comparator detects added files, changed bytes and mtime-only changes', (t) => {
    const dir = makeTemp(t, 'detector');
    const fileA = join(dir, 'a.json');
    writeFileSync(fileA, '{"synthetic":true}\n', 'utf8');
    const before = snapshotDirectory(dir);
    writeFileSync(join(dir, 'b.txt'), 'added\n', 'utf8');
    writeFileSync(fileA, '{"synthetic":false}\n', 'utf8');
    const after = snapshotDirectory(dir);
    const comparison = compareSnapshots(before, after);
    assert.equal(comparison.identical, false);
    assert.deepEqual(comparison.addedPaths, ['b.txt']);
    assert.deepEqual(comparison.changedPaths, ['a.json']);
    assert.equal(comparison.removedPaths.length, 0);

    const mtimeBefore = snapshotDirectory(dir);
    const future = new Date(Date.now() + 5000);
    utimesSync(fileA, future, future);
    const mtimeAfter = snapshotDirectory(dir);
    const mtimeComparison = compareSnapshots(mtimeBefore, mtimeAfter);
    assert.equal(mtimeComparison.identical, false);
    assert.deepEqual(mtimeComparison.mtimeChangedPaths, ['a.json']);
    assert.equal(mtimeComparison.changedPaths.length, 0);
});

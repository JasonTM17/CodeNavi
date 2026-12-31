import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit, raceRecordForPlatform } from '../../infra/release/sandbox-lifecycle-phase48-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let cachedAudit = null;
function auditOnce() {
    if (!cachedAudit) cachedAudit = runAudit({ rootDir });
    return cachedAudit;
}

test('Phase 48 LifecycleRunner audit reproduces canonical evidence byte-for-byte on clean tree', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(rootDir, 'infra/release/sandbox-lifecycle-phase48-evidence-v1.json'), 'utf8'));
    const live = auditOnce();
    assert.match(live.goToolchain, /^1\.26\.\d+$/, 'live Go toolchain must be in the 1.26.x series');
    assert.match(committed.goToolchain, /^1\.26\.\d+$/, 'committed Go toolchain must be in the 1.26.x series');
    // The sandbox suite is OS-tagged: the Windows Job Object tree-kill test cannot
    // exist on Linux and the unix process-group test cannot exist on Windows, so no
    // single race record can equal both hosts. Compare the record committed for the
    // platform actually running, keep every other field byte-for-byte, and require
    // both records so neither OS can silently drop out of the canonical evidence.
    assert.equal(committed.fullPackageRaceTest.platform, 'win32', 'canonical race record stays the Windows host run');
    assert.deepEqual(
        Object.keys(committed.fullPackageRaceTestByPlatform ?? {}).sort(),
        ['linux'],
        'canonical evidence must also carry the Linux CI race record',
    );
    const committedRace = raceRecordForPlatform(committed);
    assert.ok(committedRace, `no committed race record for platform ${process.platform}`);
    const { fullPackageRaceTest: _committedRace, fullPackageRaceTestByPlatform: _byPlatform, ...committedRest } = committed;
    const { fullPackageRaceTest: liveRace, ...liveRest } = live;
    assert.deepEqual(liveRace, committedRace, `race record for ${process.platform} must match the committed one`);
    assert.deepEqual(
        { ...liveRest, goToolchain: '<normalized>' },
        { ...committedRest, goToolchain: '<normalized>' },
    );
    assert.equal(live.goVetExitCode, 0);
    assert.equal(live.dataRaceDetected, false);
    assert.equal(live.fullPackageRaceTest.exitCode, 0);
    assert.equal(live.fullPackageRaceTest.failActions, 0);
    assert.equal(live.fullPackageRaceTest.topLevelFailCount, 0);
    // TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget needs symlink creation
    // privileges on Windows (unavailable to normal users without Developer Mode), so
    // that single test may self-skip on win32. Linux must always run it; any other
    // skip anywhere fails the gate.
    const allowedSkippedGoTests = process.platform === 'win32'
        ? ['TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget']
        : [];
    const skippedGoTests = live.fullPackageRaceTest.topLevelSkippedNamesSorted ?? [];
    assert.deepEqual(skippedGoTests, allowedSkippedGoTests, 'only the documented win32 symlink-privilege test may skip');
    assert.equal(live.fullPackageRaceTest.topLevelSkippedCount, allowedSkippedGoTests.length);
    assert.equal(live.fullPackageRaceTest.skipActions, allowedSkippedGoTests.length);
    assert.equal(live.fullPackageRaceTest.topLevelPassCount >= 14, true, 'expected >=14 top-level Go tests (TC-48 + Phase 48 extension) passing');
    assert.equal(live.allInvariantsPass, true);
});

test('Phase 48 race evidence is selected per platform instead of assuming the host OS', () => {
    const canonical = JSON.parse(fs.readFileSync(path.join(rootDir, 'infra/release/sandbox-lifecycle-phase48-evidence-v1.json'), 'utf8'));
    const win32 = raceRecordForPlatform(canonical, 'win32');
    const linux = raceRecordForPlatform(canonical, 'linux');
    assert.equal(win32.platform, 'win32');
    assert.equal(linux.platform, 'linux');
    assert.equal(win32, canonical.fullPackageRaceTest, 'win32 resolves to the canonical top-level record');
    // The two hosts must not share one list: Windows runs the Job Object tree-kill
    // test, Linux runs the process-group cgroup test and the symlink-privilege test.
    assert.ok(win32.passedTests.includes('TestTimeoutKillsTheWholeDescendantTree'));
    assert.ok(!linux.passedTests.includes('TestTimeoutKillsTheWholeDescendantTree'));
    assert.ok(linux.passedTests.includes('TestKillProcessGroupWritesCgroupKill'));
    assert.ok(linux.passedTests.includes('TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget'));
    assert.equal(linux.topLevelPassCount, linux.passedTests.length);
    assert.equal(linux.topLevelFailCount, 0);
    assert.equal(linux.topLevelSkippedCount, 0);
    // An unrecorded platform must resolve to null so the gate fails loudly.
    assert.equal(raceRecordForPlatform(canonical, 'darwin'), null);
});

test('Phase 48 fault matrix, J6 codes, slot quarantine and verified return invariants hold on real child processes', () => {
    const live = auditOnce();
    const sc = Object.fromEntries(live.scenarios.filter(s => !s.scenario.includes('_meta:')).map(s => [s.scenario, s]));
    assert.deepEqual(Object.keys(sc).sort(), [
        'cleanup_fault_quarantine',
        'compile_error_ce',
        'create_fault_image_missing',
        'external_cancel_mid_run',
        'output_limit_ole',
        'wall_timeout_se',
    ]);
    // Item 0 clauses: create error, compiler error, timeout, output limit, mid-phase cancel, before/after state.
    assert.equal(sc.create_fault_image_missing.reasonCode, 'IMAGE_MISSING');
    assert.equal(sc.compile_error_ce.verdict, 'CE');
    assert.equal(sc.wall_timeout_se.infraErrorCode, 'SANDBOX_TIMEOUT');
    assert.equal(sc.output_limit_ole.verdict, 'OLE');
    assert.equal(sc.external_cancel_mid_run.reasonCode, 'CANCELLED');
    for (const key of Object.keys(sc)) {
        assert.equal(sc[key].stateAfterPhase, 'cleanup_finished', `${key} ends in cleanup_finished`);
        assert.equal(sc[key].schemaValid, true, `${key} passes contract.ValidateResult`);
    }
    // Item 1 clauses: slot isolation, J6 error codes, cleanup records in journal.
    assert.equal(live.quarantineInspectionMeta.journalEventSequence.includes('slot_released'), true);
    assert.equal(live.quarantineInspectionMeta.journalEventSequence.includes('slot_quarantined'), true);
    assert.equal(live.quarantineInspectionMeta.journalContainsSecretKeys, false);
    // Item 5 clauses: structured allocation/release journal, quarantined slot list, return conditions.
    assert.deepEqual(live.quarantineInspectionMeta, {
        failedInspectionReturned: false,
        inspectionReturnEventCount: 1,
        journalContainsSecretKeys: false,
        journalEventSequence: live.quarantineInspectionMeta.journalEventSequence,
        passedInspectionReturned: true,
        quarantineListLenDuringQuarantine: 1,
        reuseSameSlot: true,
        reuseVerdict: 'AC',
        timeoutInspectionReturned: false,
    });
    assert.equal(live.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
});

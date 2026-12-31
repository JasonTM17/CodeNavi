import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit } from '../../infra/release/sandbox-lifecycle-phase48-audit.mjs';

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
    assert.deepEqual(
        { ...live, goToolchain: '<normalized>' },
        { ...committed, goToolchain: '<normalized>' },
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

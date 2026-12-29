import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runWorkerLifecyclePhase46Audit, canonicalJson, EVIDENCE_REL } from '../../infra/release/worker-lifecycle-46-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 46 worker-lifecycle-v1 Go protocol suite passes go vet and go test -race with 0 skip and matches committed evidence', { timeout: 180000 }, () => {
    const live = runWorkerLifecyclePhase46Audit();
    const committed = readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(canonicalJson(live), committed, 'canonical evidence JSON matches live go vet + go test -race run');

    const s = live.summary;
    assert.equal(s.goVetExitCode, 0);
    assert.equal(s.goTestRaceExitCode, 0);
    assert.equal(s.packagePassed, true);
    assert.equal(s.topLevelTestsPassed, 12);
    assert.equal(s.topLevelTestsFailed, 0);
    assert.equal(s.topLevelTestsSkipped, 0);
    assert.deepEqual(s.passedTestNamesSorted, [
        'TestPhase16BrokerAuditLimits',
        'TestPhase16DeterministicBrokerSummary',
        'TestPhase16FixtureManifestAgreement',
        'TestPhase46HTTPAuthWorkerBindingProfileAllowlistAndStrictVersion',
        'TestPhase46HTTPConcurrentDuplicateResultCountedOnce',
        'TestPhase46HTTPInfraErrorBecomesSENeverLearnerVerdictAndPublicClean',
        'TestPhase46HTTPLeaseExpiryRequeueBumpsGenerationAndRejectsOldWorker',
        'TestPhase46HTTPLifecycleHappyPathAndJobV1RoundTrip',
        'TestPhase46HTTPTwoPhaseCancelRejectsLateResultAndHeartbeatSignalsCancel',
        'TestPhase46PublicDTORejectsWorkerOnlyFields',
        'TestPhase46WorkerStateTransitionTable',
        'TestSharedContractFixtureParityLock',
    ]);

    const p = s.protocolSummary;
    assert.equal(p.operations.length, 6);
    assert.equal(p.forbiddenPort8888Used, false);
    assert.equal(p.twoPhaseCancelBlocksInProgressAndLateResults, true);
    assert.equal(p.renewSequenceReplayRejected, true);
    assert.equal(p.renewLeaseCappedByJobDeadline, true);
    assert.equal(p.expiredLeaseReclaimBumpsGeneration, true);
    assert.equal(p.concurrentDuplicateResultsCountedOnce, true);
    assert.equal(p.infraErrorNormalizesVerdictToSE, true);
    assert.equal(p.publicDTOCompileTimeAllowlistPlusRuntimeGuard, true);
});

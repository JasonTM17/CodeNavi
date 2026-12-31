// Phase 16 item 3 — four judges on isolated local Linux Docker containers with
// real timeout, cancel and worker-lost-connection scenarios.
// Runs runAudit({ root }) against the current tree and compares the complete
// canonical evidence object with the committed evidence JSON. runAudit owns all
// container/network/temp cleanup in finally and verifies zero leftovers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runAudit } from '../../infra/release/linux-judge-parity-phase16-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(repoRoot, 'infra', 'release', 'linux-judge-parity-phase16-evidence-v1.json');

test('Phase 16 item 3: four judges on isolated Linux containers with timeout, cancel and worker disconnect', { timeout: 170_000 }, async () => {
    const evidenceRaw = fs.readFileSync(evidencePath, 'utf8');
    assert.equal(evidenceRaw.includes('\r\n'), false, 'canonical evidence must be LF-only');
    assert.equal(evidenceRaw.endsWith('\n'), true, 'canonical evidence must end with a trailing newline');
    const expected = JSON.parse(evidenceRaw);

    const audit = await runAudit({ root: repoRoot });
    assert.deepStrictEqual(audit, expected);

    // Scope and image pins.
    assert.equal(audit.schemaVersion, 'linux-judge-parity-phase16-evidence-v1');
    assert.equal(audit.scope.productionIsolationEvidence, false);
    assert.equal(audit.scope.externalSandboxLinuxService, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(audit.boundaries.productionLinuxGoJudgeService, 'NOT_RUN');
    assert.equal(audit.boundaries.productionCgroupSeccompHostIsolation, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(audit.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(audit.boundaries.g6Certification, 'NOT_RUN');
    assert.equal(audit.boundaries.githubActionsCi, 'NOT_RUN_CI');
    assert.equal(audit.boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    for (const key of ['sandbox', 'sqlWorker', 'postgres', 'mysql']) {
        assert.match(audit.images[key].imageId, /^sha256:[a-f0-9]{64}$/);
        assert.match(audit.images[key].repoDigest, /@sha256:[a-f0-9]{64}$/);
        assert.equal(audit.images[key].ref, audit.images[key].repoDigest);
    }

    // Linux container isolation observations.
    const iso = audit.isolation.observedInsideSandboxContainer;
    assert.equal(iso.platform, 'Linux');
    assert.equal(iso.linux, true);
    assert.equal(iso.cgroupV2, true);
    assert.equal(iso.cpuMax, '100000 100000');
    assert.equal(iso.memoryMaxBytes, 536870912);
    assert.equal(iso.pidsMax, 128);
    assert.equal(iso.capabilities.effectiveZero, true);
    assert.equal(iso.capabilities.boundingZero, true);
    assert.equal(iso.readOnlyRootfsWriteAttemptFailed, true);
    assert.equal(iso.networkInterfaceEth0Absent, true);
    assert.deepEqual(iso.tools, { gpp: true, python3: true, node: true, goJudgeBinaryPresent: true });
    const inspect = audit.isolation.observedDockerInspect;
    assert.equal(inspect.networkMode, 'none');
    assert.equal(inspect.memoryBytes, 536870912);
    assert.equal(inspect.nanoCpus, 1_000_000_000);
    assert.equal(inspect.pidsLimit, 128);
    assert.equal(inspect.readonlyRootfs, true);
    assert.equal(inspect.capDropIncludesAll, true);
    assert.equal(inspect.noNewPrivileges, true);
    assert.equal(inspect.publishedPortCount, 0);

    // Four judges.
    const algorithm = audit.judges.algorithm;
    assert.equal(algorithm.status, 'PASS');
    assert.equal(algorithm.exitCode, 0);
    assert.equal(algorithm.caseCount, 16);
    assert.equal(algorithm.allCleanupConfirmed, true);
    assert.equal(algorithm.allWorkspacesRemoved, true);
    assert.equal(algorithm.pycFileCount, 0);
    assert.deepEqual(algorithm.executedRuntimesSorted, ['cpp', 'javascript', 'python']);
    const algoVerdicts = new Set(algorithm.cases.map((c) => c.verdict));
    for (const verdict of ['AC', 'WA', 'CE', 'RE', 'TLE', 'OLE']) assert.equal(algoVerdicts.has(verdict), true, `algorithm missing ${verdict}`);
    const algoTle = algorithm.cases.find((c) => c.name === 'python_tle');
    assert.equal(algoTle.verdict, 'TLE');
    assert.equal(algoTle.reasonCode, 'TIME_LIMIT_EXCEEDED');
    assert.equal(algoTle.caseTimedOut[0], true);

    const patterns = audit.judges.patterns;
    assert.equal(patterns.status, 'PASS');
    assert.equal(patterns.exitCode, 0);
    assert.equal(patterns.caseCount, 7);
    assert.equal(patterns.patternId, 'factory-method-logistics');
    assert.equal(patterns.allCleanupConfirmed, true);
    assert.equal(patterns.allWorkspacesRemoved, true);
    assert.equal(patterns.pycFileCount, 0);
    // Java is the fourth supported runtime in the patterns lane (03ae3caca), so the
    // rejection assertion became an acceptance assertion: false is a positive
    // execution claim (java reaches AC and cleans up), mirroring
    // go-mode-runners-phase16. It still fails if Java stops being accepted.
    assert.equal(patterns.javaRuntimeRejected, false);
    const patternVerdicts = new Set(patterns.cases.map((c) => c.verdict));
    for (const verdict of ['AC', 'WA', 'CE']) assert.equal(patternVerdicts.has(verdict), true, `patterns missing ${verdict}`);

    const systemDesign = audit.judges.systemDesign;
    assert.equal(systemDesign.status, 'PASS');
    assert.equal(systemDesign.exitCode, 0);
    assert.equal(systemDesign.caseCount, 9);
    assert.equal(systemDesign.referenceMatchesGolden, true);
    assert.equal(systemDesign.starterMatchesGolden, true);
    assert.equal(systemDesign.mutantsMatchGolden, true);
    assert.equal(systemDesign.missingIngressRejected, true);
    assert.equal(systemDesign.disallowedComponentRejected, true);
    assert.equal(systemDesign.overloadNegativeDetected, true);
    const sysVerdicts = new Set(systemDesign.cases.map((c) => c.verdict));
    for (const verdict of ['AC', 'WA', 'CE']) assert.equal(sysVerdicts.has(verdict), true, `systemDesign missing ${verdict}`);

    const sql = audit.judges.sql;
    assert.equal(sql.status, 'PASS');
    assert.equal(sql.postgresql.verdict, 'AC');
    assert.equal(sql.postgresql.reasonCode, 'ACCEPTED');
    assert.equal(sql.postgresql.passed, 1);
    assert.equal(sql.postgresql.total, 1);
    assert.equal(sql.postgresql.lifecycle, 'finished');
    assert.match(sql.postgresql.runtime.serverVersion, /^17\./);
    assert.equal(sql.mysql.verdict, 'AC');
    assert.equal(sql.mysql.reasonCode, 'ACCEPTED');
    assert.equal(sql.mysql.passed, 1);
    assert.equal(sql.mysql.total, 1);
    assert.match(sql.mysql.runtime.serverVersion, /^8\.4\./);
    assert.equal(sql.dbSlots.mainWorkerProvisioned, 7);
    assert.equal(sql.dbSlots.mainWorkerCleanedByWorker, 6);
    assert.equal(sql.dbSlots.retryWorkerProvisioned, 1);
    assert.equal(sql.dbSlots.retryWorkerCleanedByWorker, 1);
    assert.equal(sql.dbSlots.orphanCleanedByHarness, 1);
    assert.equal(sql.dbSlots.totalProvisioned, 8);
    assert.equal(sql.dbSlots.leftover, 0);

    // Timeout scenario (Go judge container + real SQL job).
    const timeout = audit.scenarios.timeout;
    assert.equal(timeout.goJudge.killedWhileRunning, true);
    assert.equal(timeout.goJudge.containerExitCode, 137);
    assert.equal(timeout.goJudge.completedResultProducedBeforeDeadline, false);
    assert.equal(timeout.goJudge.longJobIterations, 5);
    assert.equal(timeout.goJudge.partialResultAccepted, false);
    assert.equal(timeout.goJudge.leftoverContainers, 0);
    assert.equal(timeout.goJudge.judgeLevelTleCase.verdict, 'TLE');
    assert.equal(timeout.goJudge.judgeLevelTleCase.reasonCode, 'TIME_LIMIT_EXCEEDED');
    assert.equal(timeout.goJudge.freshRerun.exitCode, 0);
    assert.equal(timeout.goJudge.freshRerun.caseCount, 16);
    assert.equal(timeout.sql.queryMs, 2000);
    assert.equal(timeout.sql.queryStartedBeforeTimeout, true);
    assert.equal(timeout.sql.dbContainerRunningDuringQuery, true);
    assert.equal(timeout.sql.httpStatus, 200);
    assert.equal(timeout.sql.verdict, 'TLE');
    assert.equal(timeout.sql.reasonCode, 'SQL_QUERY_TIMEOUT');
    assert.equal(timeout.sql.dbContainersLeftAfterResponse, 0);
    assert.equal(timeout.sql.followUpControl.verdict, 'AC');

    // Cancel scenario (Go judge container + real SQL /v1/cancel).
    const cancel = audit.scenarios.cancel;
    assert.equal(cancel.goJudge.cancelSignal, 'SIGKILL');
    assert.equal(cancel.goJudge.containerExitCode, 137);
    assert.equal(cancel.goJudge.completedResultProducedBeforeCancel, false);
    assert.equal(cancel.goJudge.longJobIterations, 4);
    assert.equal(cancel.goJudge.partialResultAccepted, false);
    assert.equal(cancel.goJudge.leftoverContainers, 0);
    assert.equal(cancel.goJudge.freshRerun.exitCode, 0);
    assert.equal(cancel.goJudge.freshRerun.caseCount, 7);
    assert.equal(cancel.sql.queryStartedBeforeCancel, true);
    assert.equal(cancel.sql.dbContainerRunningDuringQuery, true);
    assert.equal(cancel.sql.cancelHttpStatus, 202);
    assert.deepEqual(cancel.sql.cancelResponse, { cancelRequested: true });
    assert.equal(cancel.sql.executeHttpStatus, 200);
    assert.equal(cancel.sql.lifecycle, 'canceled');
    assert.equal(cancel.sql.verdict, 'SE');
    assert.equal(cancel.sql.reasonCode, 'CANCELED');
    assert.equal(cancel.sql.identitySequenceIncremented, true);
    assert.equal(cancel.sql.leaseTokenPreserved, true);
    assert.equal(cancel.sql.dbContainersLeftAfterResponse, 0);
    assert.equal(cancel.sql.followUpControl.verdict, 'AC');

    // Worker lost connection scenario (Go judge container killed + SQL worker container killed).
    const disconnect = audit.scenarios.workerDisconnect;
    assert.equal(disconnect.goJudge.attempts, 2);
    assert.equal(disconnect.goJudge.firstAttemptExitCode, 137);
    assert.equal(disconnect.goJudge.firstAttemptResultProduced, false);
    assert.equal(disconnect.goJudge.secondAttemptExitCode, 0);
    assert.equal(disconnect.goJudge.secondAttemptVerdict, 'AC');
    assert.equal(disconnect.goJudge.acceptedResults, 1);
    assert.equal(disconnect.goJudge.leftoverContainers, 0);
    assert.equal(disconnect.sql.attempts, 2);
    assert.equal(disconnect.sql.firstAttempt.workerKilledMidJob, true);
    assert.equal(disconnect.sql.firstAttempt.slotProvisionStarted, true);
    assert.equal(disconnect.sql.firstAttempt.httpResponseReceived, false);
    assert.equal(disconnect.sql.firstAttempt.connectionError, true);
    assert.equal(disconnect.sql.firstAttempt.orphanDbContainersDetected, 1);
    assert.equal(disconnect.sql.firstAttempt.orphanDbContainersCleaned, 1);
    assert.equal(disconnect.sql.firstAttempt.orphansLeftAfterCleanup, 0);
    assert.equal(disconnect.sql.secondAttempt.sameJobIdentityRequeued, true);
    assert.equal(disconnect.sql.secondAttempt.httpStatus, 200);
    assert.equal(disconnect.sql.secondAttempt.verdict, 'AC');
    assert.equal(disconnect.sql.secondAttempt.reasonCode, 'ACCEPTED');
    assert.equal(disconnect.sql.acceptedSettlements, 1);
    assert.equal(disconnect.sql.dbContainersLeftAfterRun, 0);

    // Cleanup and canonical hygiene.
    assert.equal(audit.cleanup.ownedContainersRemainingAfterCleanup, 0);
    assert.equal(audit.cleanup.ownedNetworksRemainingAfterCleanup, 0);
    assert.equal(audit.cleanup.port8888Used, false);
    assert.equal(audit.cleanup.tempHarnessRemoved, true);
    assert.equal(audit.cleanup.harnessContainersCreated, 12);

    const serialized = JSON.stringify(audit);
    assert.equal(serialized.includes(repoRoot), false, 'canonical evidence must not contain the host repo path');
    assert.equal(/[A-Za-z]:[\\/]/.test(serialized), false, 'canonical evidence must not contain host drive paths');
    assert.equal(serialized.includes('Bearer '), false, 'canonical evidence must not contain auth headers');
    assert.equal(serialized.includes('"password"'), false, 'canonical evidence must not contain passwords');
});

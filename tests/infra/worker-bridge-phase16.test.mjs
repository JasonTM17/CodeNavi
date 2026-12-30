import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit, canonicalJson, EVIDENCE_REL } from '../../infra/release/worker-bridge-phase16-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 16 item 4: job -> approved config -> lease-bound run -> result report -> independent cleanup reproduces canonical evidence on clean tree', { timeout: 118000 }, async () => {
    const committedText = fs.readFileSync(path.join(rootDir, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n');
    const committed = JSON.parse(committedText);
    const live = await runAudit({ rootDir });

    assert.deepStrictEqual(live, committed);
    assert.equal(canonicalJson(live), committedText, 'canonical evidence JSON matches live audit byte-for-byte');
    assert.equal(committedText.endsWith('\n'), true, 'canonical evidence ends with LF');
    assert.equal(committedText.includes('\r'), false, 'canonical evidence has no CRLF');

    // Go vet + ONE go test -race -json run of the audit/workerbridge package.
    const gt = live.goTest;
    assert.deepStrictEqual(gt.goVetCommand, ['go', 'vet', '-tags=audit', './internal/audit/workerbridge/...', './internal/workerbridge/...']);
    assert.deepStrictEqual(gt.goTestRaceCommand, ['go', 'test', '-tags=audit', '-race', '-count=1', '-json', './internal/audit/workerbridge/...']);
    assert.equal(gt.goVetExitCode, 0);
    assert.equal(gt.goTestRaceExitCode, 0);
    assert.equal(gt.raceDetectorEnabled, true);
    assert.equal(gt.dataRaceDetected, false);
    assert.equal(gt.packagePassed, true);
    assert.deepStrictEqual(gt.packagePassedNamesSorted, ['codenavi.dev/workers/go-runner/internal/audit/workerbridge']);
    assert.deepStrictEqual(gt.packageFailedNamesSorted, []);
    assert.equal(gt.passActions, 2);
    assert.equal(gt.failActions, 0);
    assert.equal(gt.skipActions, 0);
    assert.equal(gt.topLevelTestsPassedCount, 2);
    assert.equal(gt.topLevelTestsFailedCount, 0);
    assert.equal(gt.topLevelTestsSkippedCount, 0);
    assert.deepStrictEqual(gt.topLevelTestNamesSorted, [
        'TestPhase16BridgeAuditApprovedConfigLeaseReportCleanup',
        'TestPhase16BridgeDeterministicSummary',
    ]);
    assert.deepStrictEqual(gt.expectedTopLevelTestNamesSorted, gt.topLevelTestNamesSorted);
    assert.equal(gt.expectedTopLevelTestsPresent, true);

    const s = live.bridgeSummary;
    assert.equal(s.schemaVersion, 1);
    assert.equal(s.evidenceClass, 'phase16-job-bridge-approved-config-lease-report-independent-cleanup');
    assert.equal(s.scopeLabel, 'windows-host-real-os-processes-approved-profiles-python-javascript-cpp');
    assert.equal(s.springReal, false);

    // Broker HTTP protocol over loopback 127.0.0.1 ephemeral port, never 8888.
    assert.deepStrictEqual(s.protocol, {
        schemaVersion: 'worker-lifecycle-v1',
        listenerHost: '127.0.0.1',
        ephemeralPortAllocated: true,
        forbiddenPort8888Used: false,
        realHTTPClient: true,
        serviceTokenAuth: 'hmac-sha256-bearer-bound-worker-profile',
        endpointsUsed: ['claim', 'heartbeat', 'register', 'renew', 'result'],
        endpointCount: 5,
        brokerMode: 'in-memory trial coordinator (server.go) on 127.0.0.1:0, not production Spring/PostgreSQL',
    });

    // Approved execution configuration via sandbox.BuildArgv + fixed limits + negatives.
    const a = s.approvedConfig;
    assert.deepStrictEqual(a.executedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.equal(a.executedRuntimeCount, 3);
    assert.deepStrictEqual(a.resolvedApprovedProfilesSorted, ['cpp', 'java', 'javascript', 'python']);
    assert.equal(a.resolvedApprovedProfileCount, 4);
    assert.deepStrictEqual(a.compiledAndRanRuntimesSorted, ['cpp']);
    assert.deepStrictEqual(a.runPhaseVerifiedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.equal(a.builderUsesSandboxBuildArgv, true);
    assert.deepStrictEqual(a.approvedArgvProfiles, [
        { runtimeId: 'cpp', profile: 'cpp', hasCompile: true, compileArgv: ['g++', '-std=c++17', '-O2', 'main.cpp', '-o', 'main'], runArgv: ['./main'] },
        { runtimeId: 'java', profile: 'java', hasCompile: true, compileArgv: ['javac', '-encoding', 'UTF-8', 'Main.java'], runArgv: ['java', '-XX:+UseSerialGC', '-Xmx256m', '-XX:MaxMetaspaceSize=96m', '-XX:-UsePerfData', '-Dfile.encoding=UTF-8', 'Main'] },
        { runtimeId: 'javascript', profile: 'javascript', hasCompile: false, compileArgv: [], runArgv: ['node', 'main.js'] },
        { runtimeId: 'python', profile: 'python', hasCompile: false, compileArgv: [], runArgv: ['python3', '-I', 'main.py'] },
    ]);
    assert.deepStrictEqual(a.fixedLimits, {
        cpuQuotaMs: 5000,
        wallMs: 10000,
        memoryLimitBytes: 268435456,
        pidsLimit: 64,
        fsizeBytes: 8388608,
        nofile: 64,
        network: 'none',
        readonlyRootfs: true,
    });
    assert.equal(a.fixedLimitsLabel, 'cpuQuotaMs=5000;wallMs=10000;memoryLimitBytes=268435456;pidsLimit=64;fsizeBytes=8388608;nofile=64;network=none;readonlyRootfs=true');
    assert.equal(a.hostToolchainTranslations.length, 4);
    assert.equal(a.unapprovedRuntimeId, 'postgresql');
    assert.equal(a.unapprovedRuntimeRejected, true);
    assert.equal(a.unapprovedRuntimeCode, 'ERR_INVALID_FIELD');
    assert.equal(a.mismatchedProfileRejected, true);
    assert.equal(a.mismatchedProfileCode, 'ERR_INVALID_FIELD');
    assert.equal(a.mismatchedLimitsRejected, true);
    assert.equal(a.mismatchedLimitsCode, 'ERR_INVALID_FIELD');
    assert.equal(a.httpUnapprovedRuntimeRegisterStatus, 403);
    assert.equal(a.httpUnapprovedRuntimeRegisterCode, 'ERR_AUTH_PROFILE_FORBIDDEN');
    assert.equal(a.httpMismatchedProfileClaimStatus, 403);
    assert.equal(a.httpMismatchedProfileClaimCode, 'ERR_AUTH_PROFILE_FORBIDDEN');

    // Lease binding + submit negatives + expiry + post-result behavior.
    const l = s.leaseBinding;
    assert.equal(l.leaseTokenLength, 64);
    assert.equal(l.attemptIdLength, 36);
    assert.equal(l.recordIdLength, 24);
    assert.equal(l.generation, 1);
    assert.equal(l.jobSequence, 1);
    assert.equal(l.renewSequence, 2);
    assert.equal(l.resultSequence, 3);
    assert.equal(l.resultSequenceExceedsJobSequence, true);
    assert.equal(l.allCasesLeaseShapeMatches, true);
    assert.equal(l.renewGrantedLeaseMs, 30000);
    assert.equal(l.allMainHeartbeatsLeaseValid, true);
    assert.equal(l.allMainHeartbeatsCancelFalse, true);
    assert.equal(l.heartbeatAckCode, 'OK');
    assert.equal(l.allResultEnvelopesValid, true);
    assert.equal(l.resultValidationCode, 'OK');
    assert.equal(l.allResultTimingsTotalGteSubPhases, true);
    assert.equal(l.allResultBindingsMatchLease, true);
    assert.equal(l.allInfraNullUnlessSE, true);
    assert.equal(l.wrongGenerationSubmitStatus, 409);
    assert.equal(l.wrongGenerationSubmitCode, 'ERR_INVALID_GENERATION');
    assert.equal(l.wrongLeaseTokenSubmitStatus, 409);
    assert.equal(l.wrongLeaseTokenSubmitCode, 'ERR_LEASE_TOKEN_MISMATCH');
    assert.equal(l.expiredHeartbeatStatus, 200);
    assert.equal(l.expiredHeartbeatLeaseValid, false);
    assert.equal(l.expiredHeartbeatCode, 'ERR_LEASE_EXPIRED');
    assert.equal(l.expiredLeaseSubmitStatus, 409);
    assert.equal(l.expiredLeaseSubmitCode, 'ERR_LEASE_EXPIRED');
    assert.equal(l.rejectedSubmitsAppliedDelta, 0);
    assert.equal(l.allPostResultHeartbeatsLeaseValidFalse, true);
    assert.equal(l.postResultHeartbeatCode, 'ERR_ATTEMPT_NOT_FOUND');
    assert.equal(l.allPostResultRenewsRejected, true);
    assert.equal(l.postResultRenewStatus, 409);
    assert.equal(l.postResultRenewCode, 'ERR_INVALID_WORKER_STATE');

    // Four real executions: 3 AC + 1 real compile-error CE across cpp/python/js.
    const e = s.executions;
    assert.equal(e.executedCaseCount, 4);
    assert.equal(e.acceptedVerdictCount, 3);
    assert.equal(e.compileErrorCount, 1);
    assert.equal(e.compiledAndRanCaseCount, 1);
    assert.equal(e.runAttemptedCaseCount, 3);
    assert.deepStrictEqual(e.runtimesExecutedSorted, ['cpp', 'javascript', 'python']);
    assert.equal(e.allJobsValid, true);
    assert.equal(e.allApprovedConfigsResolved, true);
    assert.equal(e.allLeaseBoundToLifecycle, true);
    assert.equal(e.allResultEnvelopesValid, true);
    assert.equal(e.allResultBindingsMatchLease, true);
    assert.equal(e.allSequencesExceedJobSequence, true);
    assert.equal(e.allTimingsTotalGteSubPhases, true);
    assert.equal(e.allInfraNullUnlessSE, true);
    assert.equal(e.allBrokerSettledOnce, true);
    assert.equal(e.allReplaysIdempotent, true);
    assert.equal(e.allCleanupConfirmed, true);
    assert.equal(e.allSlotsReleased, true);
    assert.equal(e.allSlotsIdleAfter, true);
    assert.equal(e.allIndependentWorkspaceRemoved, true);
    assert.equal(e.allJournalCleanupConfirmed, true);
    assert.equal(e.pycFileCount, 0);
    assert.deepStrictEqual(e.cases.map((c) => c.caseId), ['cpp_ac', 'cpp_ce', 'javascript_ac', 'python_ac']);

    const expectedCases = {
        cpp_ac: { verdict: 'AC', reason: 'ALL_TESTS_MATCH', compile: true, run: true, journal: 8, compileArgv: ['g++', '-std=c++17', '-O2', 'main.cpp', '-o', 'main'], runArgv: ['./main'] },
        cpp_ce: { verdict: 'CE', reason: 'COMPILE_ERROR', compile: true, run: false, journal: 6, compileArgv: ['g++', '-std=c++17', '-O2', 'main.cpp', '-o', 'main'], runArgv: ['./main'] },
        javascript_ac: { verdict: 'AC', reason: 'ALL_TESTS_MATCH', compile: false, run: true, journal: 6, compileArgv: [], runArgv: ['node', 'main.js'] },
        python_ac: { verdict: 'AC', reason: 'ALL_TESTS_MATCH', compile: false, run: true, journal: 6, compileArgv: [], runArgv: ['python3', '-I', 'main.py'] },
    };
    for (const c of e.cases) {
        const want = expectedCases[c.caseId];
        assert.equal(c.runtimeId, c.caseId.split('_')[0]);
        assert.equal(c.profile, c.runtimeId);
        assert.equal(c.mode, 'stdin_stdout');
        assert.equal(c.jobEnvelopeValidated, true);
        assert.equal(c.jobValidationCode, 'OK');
        assert.equal(c.claimedJobCount, 1);
        assert.equal(c.approvedConfigResolved, true);
        assert.deepStrictEqual(c.compileArgv, want.compileArgv);
        assert.deepStrictEqual(c.runArgv, want.runArgv);
        assert.equal(c.fixedLimitsApplied, true);
        assert.equal(c.leaseBoundToLifecycle, true);
        assert.equal(c.verdict, want.verdict);
        assert.equal(c.reasonCode, want.reason);
        assert.equal(c.infraErrorCodePresent, false);
        assert.equal(c.infraErrorCode, '');
        assert.equal(c.compileAttempted, want.compile);
        assert.equal(c.runAttempted, want.run);
        assert.equal(c.childProcessExited, true);
        assert.equal(c.outputLimitExceeded, false);
        assert.equal(c.resultEnvelopeValid, true);
        assert.equal(c.resultValidationCode, 'OK');
        assert.equal(c.resultBindsLeaseIdentity, true);
        assert.equal(c.sequenceExceedsJobSequence, true);
        assert.equal(c.timingsTotalGteSubPhases, true);
        assert.equal(c.infraNullUnlessSE, true);
        assert.equal(c.compileTimingPresent, want.compile);
        assert.equal(c.runTimingPresent, want.run);
        assert.equal(c.cleanupTimingPresent, true);
        assert.equal(c.brokerAccepted, true);
        assert.equal(c.brokerVerdict, want.verdict);
        assert.equal(c.brokerState, 'finished');
        assert.equal(c.appliedResultCountAfterFirst, 1);
        assert.equal(c.replayStatus, 200);
        assert.equal(c.replayIdempotent, true);
        assert.equal(c.replayAccepted, true);
        assert.equal(c.replaySameVerdict, true);
        assert.equal(c.appliedResultCountAfterReplay, 1);
        assert.equal(c.settledOnce, true);
        assert.equal(c.cleanupConfirmed, true);
        assert.equal(c.slotReleased, true);
        assert.equal(c.slotQuarantined, false);
        assert.equal(c.slotId, 'slot-0');
        assert.equal(c.slotStateAfter, 'idle');
        assert.equal(c.stateAfterWorkspaceExists, false);
        assert.equal(c.cleanupUnconfirmedMetric, 0);
        assert.equal(c.slotAllocatedEvents, 1);
        assert.equal(c.slotReleasedEvents, 1);
        assert.equal(c.slotReleasedCleanupConfirmed, true);
        assert.equal(c.slotQuarantinedEvents, 0);
        assert.equal(c.journalEventCount, want.journal);
        assert.equal(c.journalSlotReleasedCleanupConfirmed, true);
        assert.equal(c.independentWorkspaceExists, false);
        assert.equal(c.independentWorkspaceEntryCount, 0);
        assert.equal(c.independentWorkspaceLeftoverDir, 0);
        assert.equal(c.independentCleanupConfirmed, true);
        assert.equal(c.postResultHeartbeatStatus, 200);
        assert.equal(c.postResultHeartbeatLeaseValid, false);
        assert.equal(c.postResultHeartbeatCode, 'ERR_ATTEMPT_NOT_FOUND');
        assert.equal(c.postResultRenewStatus, 409);
        assert.equal(c.postResultRenewCode, 'ERR_INVALID_WORKER_STATE');
    }

    // Cleanup fault: SE/CLEANUP_FAILED, quarantined slot not released or reused.
    const f = s.cleanupFault;
    assert.equal(f.faultInjected, true);
    assert.equal(f.profile, 'python');
    assert.equal(f.verdict, 'SE');
    assert.equal(f.reasonCode, 'CLEANUP_FAILED');
    assert.equal(f.infraErrorCode, 'CLEANUP_FAILED');
    assert.equal(f.resultEnvelopeValid, true);
    assert.equal(f.resultValidationCode, 'OK');
    assert.equal(f.brokerFaultReportStatus, 200);
    assert.equal(f.brokerFaultReportAccepted, true);
    assert.equal(f.brokerFaultReportVerdict, 'SE');
    assert.equal(f.brokerFaultReportState, 'finished');
    assert.equal(f.appliedResultCountAfterFaultReport, 1);
    assert.equal(f.cleanupConfirmed, false);
    assert.equal(f.slotQuarantined, true);
    assert.equal(f.slotReleased, false);
    assert.equal(f.slotId, 'slot-0');
    assert.equal(f.slotStateAfter, 'quarantined');
    assert.equal(f.quarantinedSlotCount, 1);
    assert.equal(f.quarantineCode, 'CLEANUP_FAILED');
    assert.equal(f.quarantineCount, 1);
    assert.equal(f.cleanupUnconfirmedMetric, 1);
    assert.equal(f.workspaceStillExists, true);
    assert.equal(f.independentWorkspaceEntryCount > 0, true);
    assert.equal(f.independentCleanupConfirmed, false);
    assert.equal(f.slotQuarantinedEvents, 1);
    assert.equal(f.slotReleasedEvents, 0);
    assert.equal(f.quarantineJournalEventPresent, true);
    assert.equal(f.quarantineEventCleanupConfirmed, false);
    assert.equal(f.slotAllocatedEventsAfterFault, 1);
    assert.equal(f.subsequentRunBlocked, true);
    assert.equal(f.subsequentRunError, 'context deadline exceeded');
    assert.equal(f.slotStateRemainsQuarantined, true);
    assert.equal(f.subsequentAttemptWorkspaceExists, false);
    assert.equal(f.slotReusedAfterQuarantine, false);
    assert.equal(f.noCleanSlotFalselyReturned, true);

    // Boundaries and deterministic-output hygiene.
    assert.deepStrictEqual(s.boundaries, {
        springLive: 'NOT_RUN_SPRING_LIVE',
        externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
        g6Certification: 'NOT_RUN',
        githubActionsCi: 'NOT_RUN_CI',
        humanStudy: 'NOT_RUN_HUMAN_STUDY',
        brokerPersistence: 'in-memory Go trial coordinator (server.go), not PostgreSQL production queue',
        sandboxIsolation: 'local-windows-host-os-child-processes-no-cgroups-seccomp-namespaces',
        javaProfileExecution: 'NOT_RUN',
        forbiddenPort8888Used: false,
        untrackedAppsServerTouched: false,
    });
    assert.equal(/D:[\\/]+CodeNavi|C:[\\/]+Users|AppData/i.test(committedText), false, 'no host paths in canonical evidence');
    assert.equal(/"leaseToken"\s*:|"workerId"\s*:|"attemptId"\s*:|"jobId"\s*:/i.test(committedText), false, 'no random ticket identifiers in canonical evidence');
    assert.equal(/"(?:timestampUnixMs|wallMsMeasured|durationMs|port)"\s*:/i.test(committedText), false, 'no volatile timing/port fields in canonical evidence');
});

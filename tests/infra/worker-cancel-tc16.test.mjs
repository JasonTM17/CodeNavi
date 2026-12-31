// Phase 16 / TC-16 independent worker-cancel verification (non-Docker default).
// Runs against the repository tree containing this file (clean git archive tree
// in verification). Never reads .git or plans/, never uses port 8888, and skips
// nothing by default. Docker DB cancel proof lives in
// tests/infra/worker-cancel-tc16-docker.test.mjs behind CODENAVI_TC16_DOCKER=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    EXTERNAL_SANDBOX_NOT_RUN,
    SIMULATED_ORCHESTRATOR_MODEL,
    SimulatedOrchestrator,
    admitJobEnvelope,
    buildApprovedJobEnvelope,
    evaluateTc16Invariants,
    makeResultEnvelope,
    runDossier52OnSimulatedOrchestrator,
    runFourJudgeLocalMatrix,
    runGoSuiteVerification,
    runNodeContractParitySuites,
    runPythonWorkerVerification,
    runSimulatedTc16Scenario,
} from '../../infra/release/worker-cancel-audit.mjs';
import { loadIsolationCatalog } from '../../infra/release/profile-attestation.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Lazy singletons: heavy real Go/Python subprocess probes run once per process.
let goPromise;
let pyPromise;
const getGo = () => (goPromise ||= Promise.resolve().then(() => runGoSuiteVerification(repoRoot)));
const getPy = () => (pyPromise ||= Promise.resolve().then(() => runPythonWorkerVerification(repoRoot)));

test('audit module is pure on import and never references .git or plans/', () => {
    const src = fs.readFileSync(path.resolve(repoRoot, 'infra/release/worker-cancel-audit.mjs'), 'utf8');
    assert.equal(src.includes('plans/'), false, 'audit module must not reference plans/');
    assert.equal(/\.git(?:[\\/]|[^a-zA-Z])/.test(src), false, 'audit module must not reference .git paths');
});

test('profile-bound job-v1 admission: approved profiles pass, over-budget and wrong pairs fail closed', () => {
    const catalog = loadIsolationCatalog(repoRoot);
    const nowMs = 1_800_000_000_000;
    const digest = `sha256:${'a'.repeat(64)}`;
    const profile = catalog.profiles.find((p) => p.profileId === 'code-unprivileged-sandbox');
    const req = profile.requiredHostAttestation;
    // Synthetic attestation record only: validates the admission gate logic,
    // NOT real Linux kernel/cgroup/seccomp properties of this Windows host.
    const syntheticHost = {
        attestedAtMs: nowMs - 1_000, expiresAtMs: nowMs + 60_000,
        imageDigest: digest, isolationClass: profile.isolationClass,
        seccompMode: req.seccompProfileEnforced ? 'filter' : undefined,
        seccompProfileEnforced: req.seccompProfileEnforced || undefined,
        cgroupsVersion: req.cgroupsVersion, cgroupControllers: req.requiredCgroupControllers || ['cpu', 'memory', 'pids'],
        noNewPrivs: req.noNewPrivs || undefined, privileged: req.privileged === false ? false : undefined,
        cgroupHostNamespace: req.cgroupHostNamespace === false ? false : undefined,
        cgroupRwMount: req.cgroupRwMount === false ? false : undefined,
        dockerSocketMounted: req.dockerSocketMounted === false ? false : undefined,
        socketProxyPolicyEnforced: req.socketProxyPolicyEnforced || undefined,
        networkIsolationVerified: req.networkIsolationVerified || undefined,
        readonlyRootfsVerified: req.readonlyRootfsVerified || undefined,
        deterministicSimOnly: req.deterministicSimOnly || undefined,
    };
    for (const k of Object.keys(syntheticHost)) if (syntheticHost[k] === undefined) delete syntheticHost[k];

    const base = { profile, jobId: 'a'.repeat(24), attemptId: 'attempt_tc16_admission_01', leaseToken: 'L'.repeat(40) };
    const good = buildApprovedJobEnvelope({ ...base, mode: 'stdin_stdout', runtimeId: 'cpp' });
    assert.equal(Object.hasOwn(good.limits, 'tmpfsSizeBytes'), false);
    assert.deepEqual(admitJobEnvelope({ envelope: good, profile, hostAttestation: syntheticHost, expectedImageDigest: digest, nowMs }), {
        admitted: true, reasons: [], stage: 'admitted',
    });

    // Every catalog profile can bind a matching mode/runtime envelope within limits.
    for (const p of catalog.profiles) {
        const env = buildApprovedJobEnvelope({
            profile: p, jobId: 'b'.repeat(24), attemptId: 'attempt_tc16_admission_02', leaseToken: 'M'.repeat(40),
            mode: p.modes[0], runtimeId: p.runtimes[0],
        });
        const adm = admitJobEnvelope({ envelope: env, profile: p, nowMs });
        assert.equal(adm.admitted, true, `${p.profileId} rejected: ${adm.reasons.join(',')}`);
    }

    const overWall = buildApprovedJobEnvelope({ ...base, mode: 'stdin_stdout', runtimeId: 'cpp', limitOverrides: { wallMs: profile.limits.wallMs + 1000 } });
    const overRes = admitJobEnvelope({ envelope: overWall, profile, hostAttestation: syntheticHost, expectedImageDigest: digest, nowMs });
    assert.equal(overRes.admitted, false);
    assert.ok(overRes.reasons.includes('wallMs-exceeds-profile-ceiling'));

    const wrongModeProfile = buildApprovedJobEnvelope({ ...base, mode: 'design_pattern', runtimeId: 'cpp' });
    assert.equal(admitJobEnvelope({ envelope: wrongModeProfile, profile, nowMs }).reasons.includes('mode-not-in-profile'), true);

    const pairMismatch = buildApprovedJobEnvelope({ ...base, mode: 'stdin_stdout', runtimeId: 'postgresql' });
    const pairRes = admitJobEnvelope({ envelope: pairMismatch, profile, nowMs });
    assert.equal(pairRes.admitted, false);
    assert.ok(pairRes.reasons.some((r) => r.startsWith('mode-runtime-mismatch:')));

    assert.equal(admitJobEnvelope({
        envelope: good, profile, expectedImageDigest: digest, nowMs,
        hostAttestation: { ...syntheticHost, expiresAtMs: nowMs - 1 },
    }).reasons.includes('attestation-expired'), true);

    // Legacy priorities and extra limit keys fail job-v1 schema at envelope build time.
    for (const legacyPriority of [-20, 0]) {
        assert.throws(() => buildApprovedJobEnvelope({ ...base, mode: 'stdin_stdout', runtimeId: 'cpp', priority: legacyPriority }));
    }
    assert.throws(() => buildApprovedJobEnvelope({ ...base, mode: 'stdin_stdout', runtimeId: 'cpp', limitOverrides: { tmpfsSizeBytes: 1024 } }));
});

test('TC-16 simulated orchestrator (labelled model, not Spring): 20+ jobs cancel mid-run, late results, dirty slot, quarantine, lease generations', () => {
    for (const totalJobs of [20, 24, 29]) {
        const s = runSimulatedTc16Scenario({ totalJobs });
        assert.equal(s.model, SIMULATED_ORCHESTRATOR_MODEL);
        assert.equal(s.springReal, false);
        assert.equal(s.ok, true, `invariant failures: ${JSON.stringify(s.invariantAudit)} stepChecks=${JSON.stringify(s.stepChecks)}`);
        assert.ok(s.totalJobs >= 20);
        assert.equal(s.j1FinalState, 'CANCELLED');
        assert.equal(s.j2FinalState, 'CANCELLED');
        assert.equal(s.succeededJobs, totalJobs - 2);
        assert.equal(s.dirtySlotReuses, 0);
        assert.equal(s.dirtyFreeSlotsAtEnd, 0);
        assert.equal(s.quarantinedPostAssignments, 0);
        assert.equal(s.quarantinedSlotCount, 1);
        assert.equal(s.lostJobs, 0);
        assert.equal(s.unaccountedJobs, 0);
        assert.equal(s.receiptCount, s.succeededJobs);
        assert.equal(s.scoreAwardCount, s.succeededJobs);
        assert.ok(s.j1LateResultsIgnored === s.j1LateResultsAttempted);
        assert.ok(s.j2LateResultsIgnored === s.j2LateResultsAttempted);
        assert.equal(s.slotCounts.OCCUPIED, 0);
        assert.equal(s.slotCounts.AWAITING_CLEANUP, 0);
        assert.equal(s.slotConservationOk, true);
    }

    // Direct state-machine checks: CANCELLED is absorbing even for retry/cancel; result sequence must advance.
    const orch = new SimulatedOrchestrator({ slotCount: 1 });
    orch.enqueue({ label: 'X1' });
    const c = orch.claim('X1');
    orch.start('X1', c.lease.leaseToken);
    orch.cancel('X1');
    assert.equal(orch.cancel('X1').code, 'ALREADY_CANCELLED');
    assert.equal(orch.requeueForRetry('X1').code, 'CANCELLED_ABSORBING');
    assert.equal(orch.claim('X1').code, 'ABSORBING_STATE');
    const clean = orch.confirmSlotCleanup(c.lease.slotId, { success: true });
    assert.equal(clean.ok, true);
    orch.enqueue({ label: 'X2' });
    const c2 = orch.claim('X2');
    orch.start('X2', c2.lease.leaseToken);
    assert.equal(c2.lease.slotId, c.lease.slotId);
    assert.equal(orch.submitResult(makeResultEnvelope(c2.lease, { sequence: c2.lease.sequence })).code, 'LATE_RESULT_IGNORED');
});

test('TC-16 negative oracle: evaluateTc16Invariants rejects corrupted summaries', () => {
    const good = runSimulatedTc16Scenario({ totalJobs: 21 });
    const mutations = [
        { dirtySlotReuses: 1 },
        { dirtyFreeSlotsAtEnd: 1 },
        { quarantinedPostAssignments: 1 },
        { quarantinedSlotCount: 0 },
        { lostJobs: 1 },
        { receiptCount: good.receiptCount - 1 },
        { j1FinalState: 'SUCCEEDED' },
        { model: 'spring-real-claim' },
        { stepChecks: { ...good.stepChecks, j4RunsOnSlot0OnlyAfterCleanupConfirmed: false } },
    ];
    for (const patch of mutations) {
        const res = evaluateTc16Invariants({ ...good, ...patch });
        assert.equal(res.ok, false, `mutation should have been caught: ${JSON.stringify(patch)}`);
    }
});

test('Go worker real suite: go vet clean, exact named tests pass via JSON actions, 0 fail 0 skip, TC-51 virtual-clock matrix clean', async () => {
    const g = await getGo();
    assert.equal(g.vet.exitCode, 0, `go vet stderr: ${g.vet.stderrTail}`);
    assert.equal(
        g.goTest.exitCode,
        0,
        `go test exit=${g.goTest.exitCode} fail=${g.goTest.testCounts?.fail ?? -1} failedTests=${(g.goTest.failedTests || []).join(', ') || 'none'}`,
    );
    assert.equal(g.goTest.testCounts.fail, 0, `failedTests: ${(g.goTest.failedTests || []).join(', ')}`);
    // TestLiveSpringQueueProbe is the sole opt-in live Spring/PG17 probe test in internal/tc47probe.
    // On win32 only, TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget may self-skip when
    // the host lacks symlink-creation privileges; on Linux it must run. Reject every other skip.
    const allowedSkips = new Set(['TestLiveSpringQueueProbe']);
    if (process.platform === 'win32') {
        allowedSkips.add('TestC16RemoveWorkspaceWithRetryDoesNotChmodSymlinkTarget');
    }
    const unexpectedSkips = g.goTest.skippedTests.filter((name) => !allowedSkips.has(name));
    assert.deepEqual(unexpectedSkips, [], `unexpected skipped Go tests: ${unexpectedSkips.join(', ')}`);
    assert.ok(g.goTest.topLevelCounts.pass >= 60, `expected >=60 passing top-level Go tests, got ${g.goTest.topLevelCounts.pass}`);
    const mustPass = [
        'TestTC46CanonicalSixCasesGo',
        'TestJobStrictEdgeRules',
        'TestResultInfraSeparationAndTimings',
        'TestTC47CompileRunBudgetSeparation',
        'TestTC47DrainTimeoutCancelsAndReleasesSlots',
        'TestTC47LeaseLossCancelsWithCauseAndEmitsOnce',
        'TestTC47SlotLimitTwoCancelWaiting',
        'TestTC48CleanupFaultQuarantineNeverReusedAndIsolation',
        'TestTC48NextAttemptNeverSeesPriorSentinelEvenSameID',
        'TestTC48FixedApprovedArgv',
        'TestTC51CleanupHangPastDeadline',
        'TestTC51NetworkDropDuringResultPost',
        'TestTC51SigkillAfterClaim',
        'TestTC51StaleResultReplayAfterWorkerBSettled',
        'TestTC51ThreeStopPointsAndLateReplay',
        'TestWeightedSemaphoreCancellationWhileBlocked',
    ];
    for (const name of mustPass) {
        assert.ok(g.goTest.passedTestNames.includes(name), `expected Go test ${name} action=pass in JSON stream`);
    }
    assert.ok(Array.isArray(g.tc51Summary?.scenarios) && g.tc51Summary.scenarios.length === 13);
    for (const sc of g.tc51Summary.scenarios) {
        assert.equal(sc.lostJobs, 0, `TC-51 ${sc.name} lost jobs`);
        assert.equal(sc.duplicateSettles, 0, `TC-51 ${sc.name} duplicate settles`);
        if (!sc.name.startsWith('fairness_')) assert.equal(sc.scoreAwardCount, 1, `TC-51 ${sc.name} score award count`);
    }
});

test('Go overlay probe (real AttemptRunner/Scheduler/LocalSandbox + Node child): cancel, survivor, quarantine, Handle.Cancel facts and spec gaps', async () => {
    const g = await getGo();
    const p = g.overlayProbe;
    assert.equal(p.exitCode, 0, 'overlay probe TestTC16ExternalProbe must exit 0');
    assert.equal(p.passed, true);
    const r = p.report;
    assert.ok(r);
    assert.equal(r.localNodeAttempt.verdict, 'AC');
    assert.equal(r.localNodeAttempt.workspaceRemoved, true);
    assert.equal(r.localNodeAttempt.inUseAtCleanup, 1, 'slot still held while cleanup runs');
    assert.equal(r.localNodeAttempt.inUseAfter, 0);

    // Spec gap observation (kept visible, not hidden): no checker on AttemptSpec.
    assert.equal(r.wrongStdoutCaptured, 'WRONG_ANSWER');
    assert.equal(r.wrongStdoutExitZeroVerdict, 'AC');

    const cm = r.cancelMidRun;
    assert.equal(cm.verdict, 'SE');
    assert.equal(cm.infraErrorCode, 'GOJUDGE_UNAVAILABLE');
    assert.equal(cm.cleanupConfirmed, true);
    assert.equal(cm.slotReleased, true);
    assert.ok(cm.inUseAtCleanup >= 1, 'dirty slot cannot be reused before cleanup finishes');
    assert.equal(cm.inUseAfterBoth, 0);
    assert.equal(cm.workspaceRemoved, true);
    assert.deepEqual(cm.concurrentSurvivor, { verdict: 'AC', stdout: 'B_SURVIVED', cleanupConfirmed: true });

    assert.equal(r.quarantine.slotQuarantined, true);
    assert.equal(r.quarantine.infraErrorCode, 'CLEANUP_FAILED');
    assert.equal(r.quarantine.cleanupUnconfirmedMetric, 1);
    assert.equal(r.quarantine.quarantinedCount, 1);
    assert.equal(r.quarantine.nextJobVerdict, 'AC');
    assert.equal(r.quarantine.nextJobWorkspaceDifferent, true);

    assert.equal(r.handleCancelRunning.inUseBeforeCleanupRelease, 2);
    assert.equal(r.handleCancelRunning.errIsJobCanceled, true);
    assert.equal(r.handleCancelRunning.otherJobCompleted, true);
    assert.equal(r.handleCancelRunning.inUseAfter, 0);
    assert.equal(r.handleCancelRunning.freeSlotsAfter, 2);

    assert.match(r.sysdesign.buildArgvError, /no approved profile/i);
    assert.equal(r.sysdesign.inUseAfter, 0);
    assert.equal(r.attemptSpecHasModeField, false);
    assert.equal(r.attemptSpecHasSourceField, false);
});

test('Go contract-codec binary matches JS job-v1 reference codec across manifest + legacy edge fixtures', async () => {
    const g = await getGo();
    const c = g.codecFixtureParity;
    assert.equal(c.buildExitCode, 0);
    assert.equal(c.runExitCode, 0);
    assert.ok(c.totalCases >= 20);
    assert.equal(c.expectedMatches, c.totalCases);
    assert.deepEqual(c.mismatches, []);
    assert.equal(c.customOutcomes['custom-missing-leaseToken.json'].accepted, false);
    assert.equal(c.customOutcomes['custom-legacy-priority-minus20.json'].accepted, false);
});

test('Python SQL protocol + real WorkerServer HTTP cancel + real execute_job/comparator + 85 non-Docker unit tests (0 skip)', async () => {
    const py = await getPy();
    assert.equal(py.exitCode, 0);
    assert.equal(py.contractVersion, 1);
    assert.equal(py.schemaPathInCleanTree, true);

    const byPolicy = Object.fromEntries(py.policy.map((x) => [x.name, x]));
    assert.equal(byPolicy['pg-valid-select'].accepted, true);
    assert.equal(byPolicy['mysql-valid-select'].accepted, true);
    assert.equal(byPolicy['mysql-ifnull-accepted'].accepted, true);
    assert.equal(byPolicy['pg-ifnull-rejected'].code, 'SQL_FUNCTION_DIALECT_UNSUPPORTED');
    assert.equal(byPolicy['pg-sleep-rejected'].code, 'SQL_AST_NODE_NOT_ALLOWED');
    assert.equal(byPolicy['multi-statement-rejected'].code, 'SQL_SINGLE_STATEMENT_REQUIRED');
    assert.equal(byPolicy['delete-rejected'].code, 'SQL_POLICY_VIOLATION');

    assert.equal(py.identityValidation[0].accepted, true);
    for (const neg of py.identityValidation.slice(1)) {
        assert.equal(neg.accepted, false, `${neg.name} must be rejected`);
        assert.equal(neg.code, 'INVALID_CONTRACT');
    }

    const neg = py.protocol.negative;
    assert.equal(neg.contractVersion2Rejected, 'UNSUPPORTED_CONTRACT_VERSION');
    assert.equal(neg.forgedVerdictRejected, 'INVALID_CONTRACT');
    assert.equal(neg.protocolV1AllowsValidatePurpose, true, 'legacy protocol-v1 allows purpose=validate (job-v1 does not)');
    assert.deepEqual(py.jobV1PurposeEnum, ['run', 'submit']);

    const pre = py.protocol.preCancelExecute;
    assert.equal(pre.lifecycle, 'canceled');
    assert.equal(pre.verdict, 'SE');
    assert.equal(pre.reasonCode, 'CANCELED');
    assert.equal(pre.completedDatasets, 0);
    assert.equal(pre.sequenceBumpedByOne, true);
    assert.equal(pre.leaseTokenPreserved, true);
    assert.equal(py.protocol.preCancelResultIdentityValid, true);
    assert.equal(py.preCancelResultIsJobV1Schema, false, 'legacy SQL result is contractVersion 1 + timingMs, not ResultEnvelopeV1');

    const h = py.httpCancel;
    assert.notEqual(h.serverPort, 8888);
    assert.equal(h.cancelStatus, 202);
    assert.deepEqual(h.cancelBody, { cancelRequested: true });
    assert.equal(h.cancelAckBeforeCleanupCompleted, true, '202 cancel ack must return before cleanup completes');
    assert.equal(h.survivorJ2DoneWhileCancelledSlotCleanupHeld, true, 'survivor J2 completes while cancelled J1 cleanup is still held');
    assert.equal(h.executeStatus, 200);
    assert.equal(h.executeBody.lifecycle, 'canceled');
    assert.equal(h.executeBody.verdict, 'SE');
    assert.equal(h.executeBody.reasonCode, 'CANCELED');
    assert.equal(h.executeResponseAfterCleanupDone, true, '200 execute result returns only after cleanup');
    assert.equal(h.survivorJ2.status, 200);
    assert.equal(h.survivorJ2.verdict, 'AC');
    assert.equal(h.survivorJ2.reasonCode, 'ACCEPTED');
    assert.equal(h.survivorJ2.sequenceOk, true);
    assert.equal(h.survivorJ2.leaseTokenOk, true);
    assert.equal(h.preExecuteCancelTombstone.cancelStatus, 202);
    assert.equal(h.preExecuteCancelTombstone.lifecycle, 'canceled');
    assert.equal(h.preExecuteCancelTombstone.reasonCode, 'CANCELED');
    assert.equal(h.preExecuteCancelTombstone.slotCreatedBefore, h.preExecuteCancelTombstone.slotCreatedAfter, 'pre-execute tombstone creates 0 slots');
    assert.equal(h.sameAttemptNewGenerationUnblocked.verdict, 'AC');
    assert.equal(h.capacityFullyReleased, true);
    assert.equal(h.activeMapEmpty, true);

    assert.equal(py.unitTests.testsRun, 85);
    assert.equal(py.unitTests.failures, 0, JSON.stringify(py.unitTests.failureIds));
    assert.equal(py.unitTests.errors, 0, JSON.stringify(py.unitTests.errorIds));
    assert.equal(py.unitTests.skipped, 0);
});

test('Four-judge local matrix: C++ AC/WA/timeout, Patterns AC/starter WA/mutant WA, SysDesign 40/40 golden, SQL non-Docker', async () => {
    const py = await getPy();
    const matrix = await runFourJudgeLocalMatrix(repoRoot, { pythonSqlSummary: py });
    assert.equal(matrix.length, 4);
    for (const row of matrix) {
        assert.equal(row.localStatus, 'PASS', `${row.judge} local matrix failed: ${JSON.stringify(row)}`);
        assert.equal(row.productionIsolationEvidence, false);
        assert.equal(row.linuxIsolatedVerification, EXTERNAL_SANDBOX_NOT_RUN);
        assert.equal(row.externalTcpWorkerLoss, 'NOT_RUN');
    }
    const [algo, pat, sys, sql] = matrix;
    assert.equal(algo.reference.verdict, 'AC');
    assert.equal(algo.wrongVariant.verdict, 'WA');
    assert.equal(algo.timeoutProbe.timedOutAndKilled, true);
    assert.equal(pat.reference.verdict, 'AC');
    assert.equal(pat.starter.verdict, 'WA');
    assert.equal(pat.mutant0.verdict, 'WA');
    assert.equal(sys.goldenVectorsTotal, 20);
    assert.equal(sys.referencePlusStarterMatched, 40);
    assert.equal(sql.unitTests.skipped, 0);
});

test('Hồ sơ 52 on simulated orchestrator: 272 key-set parity, 1-for-1 ID swap detection, cancelled slot & SE break parity', () => {
    const d = runDossier52OnSimulatedOrchestrator(repoRoot);
    assert.equal(d.model, SIMULATED_ORCHESTRATOR_MODEL);
    assert.equal(d.springReal, false);
    assert.equal(d.baseTotalKeys, 272);
    assert.deepEqual(d.pillarCounts, { algorithms: 128, sql: 64, systemDesign: 20, designPatterns: 60 });
    assert.equal(d.cleanKeySetOk, true);
    assert.equal(d.idSwapSameCountDetected.expectedCount, d.idSwapSameCountDetected.actualCount);
    assert.equal(d.idSwapSameCountDetected.missingCount, 1);
    assert.equal(d.idSwapSameCountDetected.unexpectedCount, 1);
    assert.equal(d.idSwapSameCountDetected.ok, false);
    assert.equal(d.sampleParity.clean.ok, true);
    assert.equal(d.sampleParity.clean.certifiedKeyCount, d.sampleParity.expectedKeyCount);
    assert.equal(d.sampleParity.withCancelledSlot0LateResult.ok, false);
    assert.equal(d.sampleParity.withCancelledSlot0LateResult.lateResultsIgnored.length, 1);
    assert.equal(d.sampleParity.withCancelledSlot0LateResult.recordsCount, d.sampleParity.clean.certifiedSlotCount - 1);
    assert.ok(d.sampleParity.withCancelledSlot0LateResult.lateResultsIgnored.some((x) => x.code === 'LATE_RESULT_IGNORED'));
    assert.ok(d.sampleParity.withCancelledSlot0LateResult.missingSlotReasons.some((m) => m.reasons.includes('no-record')));
    assert.equal(d.sampleParity.seRecordInjected.ok, false);
    assert.equal(d.full272ExecutionCertified, false);
    assert.equal(d.full272Scope, EXTERNAL_SANDBOX_NOT_RUN);
});

test('Clean-tree Node contract suites: TC-52 (7), TC-45 (8), job-v1 (8) all pass with 0 skipped', () => {
    const suites = runNodeContractParitySuites(repoRoot);
    for (const s of suites) {
        assert.equal(s.exitCode, 0, `${s.name} exit nonzero: ${s.tail}`);
        assert.equal(s.tests, s.expectedPass, `${s.name} total`);
        assert.equal(s.pass, s.expectedPass, `${s.name} pass`);
        assert.equal(s.fail, 0, `${s.name} fail`);
        assert.equal(s.skipped, 0, `${s.name} skipped`);
    }
});

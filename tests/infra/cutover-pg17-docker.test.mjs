/**
 * Opt-in live PostgreSQL 17.12 Docker verification for Phase 17 / TC-17 and Phase 18 / TC-18.
 *
 * Enable with CODENAVI_CUTOVER_DOCKER=1.
 * Without the env flag, only one tiny pure sanity test runs and nothing is skipped (0 skipped
 * in both modes). With the flag, real disposable PostgreSQL 17.12 container + two Python writer
 * OS processes are exercised end-to-end and all containers of label io.codenavi.audit=tc17-cutover
 * are removed afterwards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import {
    CUTOVER_DOCKER_LABEL,
    PYTHON_RPC_SCRIPT,
    SCHEMA_STATEMENTS,
    countLeaseOverlaps,
    resolvePythonCommand,
    runCutoverFencingAudit,
} from '../../infra/release/cutover-fencing-audit.mjs';

test('cutover PG17 harness sanity: embedded Python script and DDL exported without bytecode writes', () => {
    assert.equal(typeof runCutoverFencingAudit, 'function');
    assert.equal(typeof PYTHON_RPC_SCRIPT, 'string');
    assert.ok(PYTHON_RPC_SCRIPT.includes('sys.dont_write_bytecode = True'));
    assert.ok(PYTHON_RPC_SCRIPT.includes('FOR SHARE'));
    assert.ok(SCHEMA_STATEMENTS.length >= 15);
    const py = resolvePythonCommand({ root: process.cwd() });
    assert.ok(typeof py === 'string' && py.length > 0);
});

if (process.env.CODENAVI_CUTOVER_DOCKER === '1') {
    test(
        'TC-17 two-direction fencing on real PostgreSQL 17.12 with in-flight cut job and TC-18 model/dossier',
        { timeout: 145_000 },
        async () => {
            const t0 = Date.now();
            const audit = await runCutoverFencingAudit({
                pythonPath: process.env.CODENAVI_SQL_PYTHON || undefined,
            });
            const wallMs = Date.now() - t0;

            // Independent Docker label check outside the orchestrator.
            const ps = spawnSync('docker', ['ps', '-aq', '--filter', `label=${CUTOVER_DOCKER_LABEL}`], {
                encoding: 'utf8',
                windowsHide: true,
                timeout: 20_000,
            });
            const remainingLabelContainers = ps.stdout ? ps.stdout.split(/\r?\n/).filter(Boolean) : [];

            assert.equal(remainingLabelContainers.length, 0, `leftover audit containers: ${remainingLabelContainers.join(',')}`);
            assert.ok(audit.dockerHygiene, 'docker hygiene summary present');
            assert.equal(audit.dockerHygiene.remainingOwnedContainerCount, 0);
            assert.deepEqual(audit.dockerHygiene.baselineProtectedMissingIds, [], 'protected baseline containers must never be removed');
            assert.deepEqual(audit.dockerHygiene.baselineProtectedRunningMissingIds, [], 'protected running baseline containers must never be stopped');
            assert.equal(audit.dockerHygiene.maxConcurrentOwnedContainers, 1);
            assert.ok(wallMs < 150_000, `opt-in wall time ${wallMs} ms must be < 150000 ms`);

            assert.ok(audit.ok, `audit.ok false: ${JSON.stringify(audit.sqlVerification).slice(0, 1200)}`);
            assert.equal(audit.evidenceLabel, 'writerProcessesModelOnRealPostgres17');
            assert.ok(audit.postgres.serverVersion.startsWith('17.'), `server_version=${audit.postgres.serverVersion}`);
            assert.equal(audit.postgres.serverVersionNum, '170012');
            assert.equal(audit.postgres.portBinding.loopbackOnly, true);
            assert.equal(audit.postgres.portBinding.port8888Used, false);
            assert.equal(audit.springStagingHttpLive, 'NOT_RUN');
            assert.equal(audit.nodeStagingHttpLive, 'NOT_RUN');
            assert.equal(audit.patroniFailoverKill9, 'NOT_RUN');
            assert.equal(audit.pgBackRestHaWalAndPitr, 'NOT_RUN');
            assert.equal(audit.real7DayObservation, 'NOT_RUN');
            assert.equal(audit.humanSignOff, 'pending');

            const s = audit.sqlVerification;
            assert.equal(s.hai_ben_ghi_cung_luc, 0);
            assert.equal(s.overlapLeaseIntervalsSql, 0);
            assert.equal(countLeaseOverlaps(audit.leases), 0);
            assert.equal(s.overlapSameAttemptDifferentWriter, 0);
            assert.equal(s.resultsOutsideValidLeaseInterval, 0);
            assert.equal(s.lostAcceptedCount, 0);
            assert.equal(s.duplicateRowsCount, 0);
            assert.equal(s.resultsNodeCount, s.resultsNodeDistinctAttemptId);
            assert.equal(s.resultsSpringCount, s.resultsSpringDistinctAttemptId);
            assert.equal(s.resultsNodeCount, s.acceptedEnqueuesDistinctCount);
            assert.equal(s.crossStoreSymmetricDifference, 0);
            assert.equal(s.queueNodeRemainingQueued, 0);
            assert.equal(s.queueSpringRemainingQueued, 0);
            assert.equal(audit.epochsStrictlyIncreasing, true);
            assert.equal(audit.twoQueuesAndStoresIsolated, true);

            // Worker process table access isolation: each worker process only ever touches its own queue/result tables.
            assert.ok(audit.workerTableAccessAudit.nodeWorkerTablesTouched.every((t) => !t.startsWith('queue_') || t === 'queue_node'));
            assert.ok(audit.workerTableAccessAudit.springWorkerTablesTouched.every((t) => !t.startsWith('queue_') || t === 'queue_spring'));
            assert.ok(audit.workerTableAccessAudit.nodeWorkerTablesTouched.every((t) => !t.startsWith('results_') || t === 'results_node'));
            assert.ok(audit.workerTableAccessAudit.springWorkerTablesTouched.every((t) => !t.startsWith('results_') || t === 'results_spring'));

            assert.deepEqual(audit.directions.map((d) => d.direction), ['node->spring', 'spring->node']);
            for (const d of audit.directions) {
                assert.deepEqual(d.stepOrder.map((x) => x.order), [1, 2, 3, 4, 5, 6]);
                assert.ok(d.inFlightAtCut.pgStatActivitySleepingBackendsConfirmed >= 1);
                assert.ok(d.inFlightAtCut.step2UpdateLockWaitMs >= 900, `expected lock wait on in-flight job, got ${d.inFlightAtCut.step2UpdateLockWaitMs}`);
                assert.equal(d.inFlightAtCut.committedBeforeHandover, true);
                assert.equal(d.inFlightAtCut.slowWriteClientStatus, 'COMMITTED');
                assert.equal(d.epochAfter, d.epochBefore + 1);
                assert.equal(d.reconciliation.deltaBeforeReconcile > 0, true);
                assert.equal(d.reconciliation.copiedRun2, 0);
                assert.equal(d.reconciliation.deltaAfterReconcile, 0);
                assert.equal(d.freezeAndLateRejections.lateRejectedCount, d.freezeAndLateRejections.lateWriteAttempts);
                assert.equal(d.freezeAndLateRejections.lateRowsCommittedSource + d.freezeAndLateRejections.lateRowsCommittedTarget, 0);
                assert.equal(d.freezeAndLateRejections.rogueDirectBusinessCommitted, 0);
                assert.equal(d.freezeAndLateRejections.burstAcceptedCount, 100);
                assert.equal(d.stateAfterStep6.state, 'NORMAL');
            }

            // TC-18 model + real repo dossier inside live audit payload.
            assert.equal(audit.tc18.discrepancyStep.decision, 'STOP_RAMP_AND_RECONCILE');
            assert.equal(audit.tc18.discrepancyStep.rampHalted, true);
            assert.equal(audit.tc18.discrepancyStep.trafficRatioPercentAfter, audit.tc18.rungBeforeDiscrepancy.trafficRatioPercent);
            assert.equal(audit.tc18.furtherRampAttemptsWhileHalted.allRejectedWithStableCode, true);
            assert.equal(audit.tc18.autoWriterSwitchesWhileUnlocked.allRejectedWithWriterLockRequired, true);
            assert.equal(audit.tc18.aiAttempts.allRejected, true);
            assert.equal(audit.tc18.simulatedWindowChecks.hypotheticalEvidenceAt167h59m.rollbackExpired, false);
            assert.equal(audit.tc18.simulatedWindowChecks.hypotheticalEvidenceAt168h.rollbackExpired, true);
            assert.equal(audit.tc18.simulatedWindowChecks.realEvidenceAt168h.retireNodeAllowed, false);
            assert.equal(audit.currentRepoDossier.decision, 'NO_GO');
            assert.equal(audit.currentRepoDossier.retireNodeAllowed, false);
            assert.equal(audit.currentRepoDossier.ownerSignOff, 'pending');
            assert.equal(audit.currentRepoDossier.aiEnabled, false);
        },
    );
}

/**
 * Phase 49 items 1-2: PostgreSQL 17 + MySQL 8.4 mixed fixtures (NULL,
 * duplicates, collation, Decimal), stop during create, stop after result read
 * before compare, separate dialect reports, no cross-run row leakage, live
 * cleanup and deterministic quarantine fault injection.
 *
 * Runs the live audit once in a clean-tree-safe way, compares the canonical
 * object against the committed evidence JSON, and checks semantic and negative
 * controls. Never reads plans/ or .git metadata; cleanup runs in finally inside
 * the audit and a read-only Docker leftover check runs in after().
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    CI_NOT_RUN,
    CONTAINER_NAME_PREFIX,
    DEFAULT_ROOT,
    EVIDENCE_FILENAME,
    EXTERNAL_SANDBOX_NOT_RUN,
    HUMAN_STUDY_NOT_RUN,
    LIVE_DAEMON_FAILURE_NOT_RUN,
    PINNED_MYSQL_IMAGE,
    PINNED_POSTGRES_IMAGE,
    QUARANTINE_FAULT_METHOD,
    SCHEMA_VERSION,
    SCOPE_LABEL,
    SPRING_LIVE_NOT_RUN,
    canonicalize,
    runAudit,
    serializeCanonicalJson,
} from '../../infra/release/sql-faults-phase49-audit.mjs';

const root = DEFAULT_ROOT;
const evidencePath = path.join(root, 'infra', 'release', EVIDENCE_FILENAME);
let liveEvidence = null;

before(async () => {
    liveEvidence = await runAudit({ root });
}, { timeout: 115_000 });

after(() => {
    const leftover = spawnSync('docker', ['ps', '-aq', '--filter', `name=^/${CONTAINER_NAME_PREFIX}`], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
    });
    assert.equal(leftover.status, 0);
    assert.equal(String(leftover.stdout || '').trim(), '', 'zero codenavi-tc49flt containers may remain after the suite');
});

test('Phase 49 SQL fault evidence matches live audit byte-for-byte and has no nondeterministic fields', () => {
    assert.ok(liveEvidence);
    const committedText = fs.readFileSync(evidencePath, 'utf8').replaceAll('\r\n', '\n');
    const committed = JSON.parse(committedText);
    assert.equal(liveEvidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(committed.schemaVersion, SCHEMA_VERSION);
    assert.equal(committed.phase, 49);
    assert.deepEqual(canonicalize(liveEvidence), canonicalize(committed));
    assert.equal(serializeCanonicalJson(liveEvidence), serializeCanonicalJson(committed));
    assert.equal(committedText, serializeCanonicalJson(committed), 'committed evidence is canonical LF JSON');
    assert.equal(committedText.endsWith('\n'), true);
    assert.equal(/[A-Za-z]:[\\/]Users[\\/]|D:[\\/]CodeNavi|\/Users\//.test(committedText), false, 'no host paths in evidence');
    assert.equal(new RegExp(`${CONTAINER_NAME_PREFIX}[0-9a-f]`).test(committedText), false, 'no random container names');
    assert.equal(/"(?:wallMs|elapsedMs|port|containerId|timestamp|slotId)":/.test(committedText), false, 'no nondeterministic keys');
    assert.equal(/[0-9a-f]{64}/.test(committedText.replaceAll(/sha256:[0-9a-f]{64}/g, 'sha256:<digest>')), false, 'only pinned image digests');
    assert.equal(/\u1eddI|\u1edfI/.test(committedText), false, 'evidence avoids forbidden Vietnamese letter sequences');
    assert.deepEqual(committed.boundaries, {
        hostScope: SCOPE_LABEL,
        productionIsolationEvidence: false,
        cleanupQuarantineFaultInjection: QUARANTINE_FAULT_METHOD,
        liveDockerDaemonFailure: LIVE_DAEMON_FAILURE_NOT_RUN,
        externalSandboxLinux: EXTERNAL_SANDBOX_NOT_RUN,
        springLive: SPRING_LIVE_NOT_RUN,
        githubActionsCi: CI_NOT_RUN,
        humanStudy: HUMAN_STUDY_NOT_RUN,
        port8888Constraint: 'never used or bound by audit containers',
    });
});

test('Item 1: both dialects prove NULL duplicate collation Decimal fixtures and both stop points', () => {
    assert.ok(liveEvidence);
    const s = liveEvidence.summary;
    assert.equal(s.dialectsRun, 2);
    assert.equal(s.fixtureCasesPerDialect, 7);
    assert.equal(s.fixtureCasesTotal, 14);
    assert.equal(s.allFixtureChecksPassed, true);
    assert.equal(s.normalControlACVerified, true);
    assert.equal(s.normalControlWAVerified, true);
    assert.equal(s.stopDuringCreateVerified, true);
    assert.equal(s.stopAfterReadBeforeCompareVerified, true);
    assert.equal(s.comparatorCallsOnStopAfterReadFaultPath, 0);
    assert.equal(s.comparatorCallsOnQuarantineFaultPath, 0);
    assert.equal(s.candidateConnectionsAfterRead, 0);
    assert.equal(s.containersCreated, 12);
    assert.equal(s.containersRemaining, 0);
    assert.deepEqual(s.containersCreatedByDialect, { postgresql: 6, mysql: 6 });
    assert.equal(s.leftoverPrefixedContainers, 0);
    assert.equal(s.loopbackOnlyPortBindings, true);
    assert.equal(s.port8888Used, false);
    assert.equal(s.sampledPortBindings, 12);
    assert.equal(s.newPycRemaining, 0);
    assert.equal(s.tempWorkDirRemoved, true);

    const expected = {
        postgresql: {
            image: PINNED_POSTGRES_IMAGE,
            // Exactly what the lock-pinned postgres:17-bookworm image reports in this live run.
            serverVersion: '17.12 (Debian 17.12-1.pgdg12+1)',
            driver: 'psycopg',
            driverVersion: '3.3.9',
            collation: ['alpha', 'Alpha', 'Alpha', 'ALPHA'],
        },
        mysql: {
            image: PINNED_MYSQL_IMAGE,
            serverVersion: '8.4.13',
            driver: 'PyMySQL',
            driverVersion: '1.2.4',
            collation: ['ALPHA', 'Alpha', 'Alpha', 'alpha'],
        },
    };
    for (const [dialect, want] of Object.entries(expected)) {
        const report = liveEvidence.dialectReports[dialect];
        assert.equal(report.dialect, dialect);
        assert.equal(report.ran, true);
        assert.equal(report.image, want.image);
        const f = report.fixtures;
        assert.equal(f.serverVersion, want.serverVersion);
        assert.equal(f.driver, want.driver);
        assert.equal(f.driverVersion, want.driverVersion);
        assert.equal(f.preProvisionUserTables, 0);
        assert.equal(f.policyValidatedFixtures, true);
        assert.deepEqual(f.mixedNullDuplicateDecimalBag, { equal: true, reasonCode: 'ACCEPTED', rowCount: 6 });
        assert.deepEqual(f.duplicateDistinctMultiplicityLoss, { equal: false, reasonCode: 'ROW_COUNT_MISMATCH', rowCount: 3 });
        assert.deepEqual(f.nullNotTextLiteral, { equalWithNullLiteral: true, equalWithTextNULL: false });
        assert.deepEqual(f.caseSensitiveEquality, { equal: true, reasonCode: 'ACCEPTED', rowCount: 2 });
        assert.deepEqual(f.collationOrder, {
            observedLabels: want.collation,
            expectedDialectLabels: want.collation,
            matchesDialectOrder: true,
            crossDialectOrderRejected: true,
        });
        assert.deepEqual(f.decimalScaleEquivalent, { equal: true, reasonCode: 'ACCEPTED', rowCount: 4 });
        assert.deepEqual(f.decimalRoundingIgnoresTolerance, { equal: false, reasonCode: 'RESULT_MISMATCH' });
        assert.equal(f.crossMarkerRows, 0);
        assert.deepEqual(f.cleanup, { containersCreated: 1, containerRemoved: true, slotDirectoryRemoved: true });

        const createCancel = report.cancelDuringCreate;
        assert.equal(createCancel.manifestObservedDuringCreation, true);
        assert.equal(createCancel.cancelEventSet, true);
        assert.equal(createCancel.verdict, 'SE');
        assert.equal(createCancel.reasonCode, 'CANCELED');
        assert.equal(createCancel.lifecycle, 'canceled');
        assert.equal(createCancel.completedDatasets, 0);
        assert.equal(createCancel.passed, 0);
        assert.equal(createCancel.compareCalls, 0);
        assert.equal(createCancel.containersCreated, 1);
        assert.equal(createCancel.containerRemoved, true);
        assert.equal(createCancel.slotDirectoriesEmpty, true);

        const stop = report.stopAfterReadBeforeCompare;
        assert.equal(stop.hookRan, true);
        assert.equal(stop.rowsReadBeforeCancel, 2);
        assert.equal(stop.candidateConnectionsAfterRead, 0);
        assert.equal(stop.verdict, 'SE');
        assert.equal(stop.reasonCode, 'CANCELED');
        assert.equal(stop.lifecycle, 'canceled');
        assert.equal(stop.completedDatasets, 0);
        assert.equal(stop.passed, 0);
        assert.equal(stop.compareCalls, 0);
        assert.equal(stop.compareTimingZero, true);
        assert.equal(stop.queryTimingRecordedPositive, true);
        assert.equal(stop.cleanupTimingRecordedPositive, true);
        assert.equal(stop.noPartialLearnerVerdict, true);
        assert.equal(stop.containersCreated, 1);
        assert.equal(stop.containerRemoved, true);
        assert.equal(stop.slotDirectoriesEmpty, true);
        assert.equal(stop.faultInjectionMethod, 'POST_READ_PRE_COMPARE_CANCEL_FLAG');

        assert.deepEqual(report.portConstraints, {
            sampledBindings: 6,
            loopbackOnly: true,
            port8888Used: false,
            loopbackPublishRequests: 6,
        });
        assert.deepEqual(report.containerLifecycle, {
            containersCreated: 6,
            containersRemaining: 0,
            allRemovedByExactId: true,
            slotDirectoriesRemaining: 0,
        });
    }
});

test('Item 2: separate dialect reports, two-run no-leak controls, live cleanup and shim quarantine path', () => {
    assert.ok(liveEvidence);
    const pg = liveEvidence.dialectReports.postgresql;
    const my = liveEvidence.dialectReports.mysql;
    assert.notEqual(pg, my);
    assert.notEqual(pg.image, my.image);
    assert.equal(liveEvidence.summary.separateDialectReports, true);
    assert.equal(liveEvidence.summary.twoNormalRunsNoRowLeakage, true);
    assert.equal(liveEvidence.summary.quarantinePathProven, true);
    assert.equal(liveEvidence.summary.cleanupQuarantineFaultInjectionMethod, QUARANTINE_FAULT_METHOD);
    assert.equal(liveEvidence.summary.liveDockerDaemonFailureTested, false);

    for (const report of [pg, my]) {
        assert.deepEqual(report.controls.normalAC, {
            verdict: 'AC',
            reasonCode: 'ACCEPTED',
            lifecycle: 'finished',
            completedDatasets: 1,
            passed: 1,
            compareCalls: 1,
            compareEqual: true,
            markerIsolation: { containsOwnMarker: true, noForeignMarkers: true, publicRowCount: 2 },
        });
        assert.deepEqual(report.controls.normalWA, {
            verdict: 'WA',
            reasonCode: 'RESULT_MISMATCH',
            lifecycle: 'finished',
            completedDatasets: 1,
            passed: 0,
            compareCalls: 1,
            compareEqual: false,
            markerIsolation: { containsOwnMarker: true, noForeignMarkers: true, publicRowCount: 4 },
        });
        assert.deepEqual(report.controls.twoRunsNoLeakage, {
            distinctContainers: true,
            run1OnlyOwnMarkers: true,
            run2OnlyOwnMarkers: true,
            containersRemoved: true,
            slotDirectoriesEmpty: true,
            containersCreated: 1,
        });

        const q = report.quarantine;
        assert.equal(q.resultVerdict, 'SE');
        assert.equal(q.reasonCode, 'SLOT_CLEANUP_FAILED');
        assert.equal(q.lifecycle, 'finished');
        assert.equal(q.completedDatasets, 0);
        assert.equal(q.passed, 0);
        assert.equal(q.compareCalls, 0);
        assert.equal(q.notFalseSuccess, true);
        assert.equal(q.manifestState, 'quarantined');
        assert.equal(q.manifestHasContainerId, true);
        assert.equal(q.manifestSlotIdMatchesDirectory, true);
        assert.equal(q.containerStillPresentAfterFailedRemove, true);
        assert.equal(q.slotDirectoryRetainedForQuarantine, true);
        assert.equal(q.rmFailuresInjectedForOwnedContainer, 1);
        assert.equal(q.cleanupContainersCreated, 1);
        assert.equal(q.faultInjectionMethod, QUARANTINE_FAULT_METHOD);
        assert.deepEqual(q.nextJobWhileQuarantined, {
            verdict: 'AC',
            reasonCode: 'ACCEPTED',
            lifecycle: 'finished',
            completedDatasets: 1,
            passed: 1,
            compareCalls: 1,
            markerIsolation: { containsOwnMarker: true, noForeignMarkers: true, publicRowCount: 2 },
            containersCreated: 1,
            usedDifferentSlotAndContainer: true,
            quarantinedContainerStillPresent: true,
            quarantinedSlotDirectoryStillOnlyEntry: true,
            containerRemovedAfterJob: true,
            slotDirectoryRemoved: true,
        });
        assert.deepEqual(q.sweeper, {
            removed: 1,
            quarantined: 0,
            containerRemovedByRealDockerAfterSweep: true,
            slotDirectoryRemoved: true,
        });
    }
});

test('Negative controls: fault paths skip comparator, quarantine is never success, loopback-only and no port 8888', () => {
    assert.ok(liveEvidence);
    for (const report of [liveEvidence.dialectReports.postgresql, liveEvidence.dialectReports.mysql]) {
        // Normal control comparisons happen once, while both fault paths make zero comparator calls.
        assert.equal(report.controls.normalAC.compareCalls, 1);
        assert.equal(report.controls.normalWA.compareCalls, 1);
        assert.equal(report.stopAfterReadBeforeCompare.compareCalls, 0);
        assert.equal(report.quarantine.compareCalls, 0);
        assert.equal(report.stopAfterReadBeforeCompare.candidateConnectionsAfterRead, 0);
        assert.equal(report.stopAfterReadBeforeCompare.noPartialLearnerVerdict, true);
        assert.notEqual(report.quarantine.resultVerdict, 'AC');
        assert.notEqual(report.quarantine.resultVerdict, 'WA');
        assert.equal(report.quarantine.notFalseSuccess, true);
        assert.equal(report.quarantine.containerStillPresentAfterFailedRemove, true);
        assert.equal(report.quarantine.sweeper.removed, 1);
        assert.equal(report.portConstraints.port8888Used, false);
        assert.equal(report.portConstraints.loopbackOnly, true);
        assert.equal(report.portConstraints.sampledBindings, report.containerLifecycle.containersCreated);
        assert.equal(report.containerLifecycle.containersCreated, report.containerLifecycle.containersRemaining + 6);
    }
    assert.equal(liveEvidence.summary.port8888Used, false);
    assert.equal(liveEvidence.summary.leftoverPrefixedContainers, 0);
    assert.deepEqual(liveEvidence.imagePins, { postgresql: PINNED_POSTGRES_IMAGE, mysql: PINNED_MYSQL_IMAGE });
    assert.equal(liveEvidence.containerPolicy.namePrefix, CONTAINER_NAME_PREFIX);
    assert.equal(liveEvidence.containerPolicy.port8888Used, false);
    assert.equal(liveEvidence.containerPolicy.exactIdCleanupInFinally, true);
    assert.equal(liveEvidence.containerPolicy.safetyNetRecoveredContainers, 0);
});

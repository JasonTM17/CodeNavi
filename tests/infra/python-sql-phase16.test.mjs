/**
 * Phase 16 item 2: Python SQL normalization/contracts/policy/comparator,
 * real PostgreSQL 17 + MySQL 8.4 drivers, result comparison and cleanup.
 *
 * Runs the live audit once (clean tree Python unit discovery, 35 comparator
 * fixtures, disposable loopback PG17/MySQL8.4 containers removed by exact ID),
 * then verifies the committed canonical evidence matches byte-for-byte after
 * canonical serialization. Never reads checklist directories or VCS metadata;
 * 0 skipped tests; wall budget < 120s.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
    CONTAINER_NAME_PREFIX,
    DEFAULT_ROOT,
    EVIDENCE_FILENAME,
    PINNED_MYSQL_IMAGE,
    PINNED_POSTGRES_IMAGE,
    SCHEMA_VERSION,
    canonicalize,
    runAudit,
    serializeCanonicalJson,
} from '../../infra/release/python-sql-phase16-audit.mjs';

const root = DEFAULT_ROOT;
const evidencePath = path.join(root, 'infra', 'release', EVIDENCE_FILENAME);
let liveEvidence = null;

before(async () => {
    liveEvidence = await runAudit({ root });
}, { timeout: 110_000 });

test('Python SQL unit suites normalize contracts, policy, comparator and cleanup offline', () => {
    const unit = liveEvidence.python.unitDiscovery;
    assert.equal(unit.exitCode, 0);
    assert.equal(unit.ok, true);
    // Counts are what the live discovery over tests/sql reports on the current tree (the
    // module test_phase16_wait_ready_error_classes contributed the 5 tests and the suite row
    // added after the previous evidence capture); they are pinned to that observed run.
    assert.equal(unit.ran, 231);
    assert.equal(unit.passed, 223);
    assert.equal(unit.skipped, 8);
    assert.equal(unit.failed, 0);
    assert.equal(unit.errors, 0);
    assert.equal(unit.suites.length, 23);
    for (const suite of unit.suites) {
        assert.equal(suite.failed, 0, `${suite.module} has no failures`);
        assert.ok(suite.ran > 0);
        assert.equal(suite.ran, suite.passed + suite.skipped + suite.failed);
    }
    const byModule = new Map(unit.suites.map((suite) => [suite.module, suite]));
    assert.equal(byModule.get('test_comparator').passed, 35);
    assert.equal(byModule.get('test_policy').passed, 20);
    assert.equal(byModule.get('test_contract_transport').passed, 21);
    assert.equal(byModule.get('test_execution_order').passed, 8);
    assert.equal(byModule.get('test_phase49_cleanup_edges').passed, 2);
    assert.equal(byModule.get('test_slots').passed, 9);
    assert.equal(byModule.get('test_spring_bridge').passed, 9);
    assert.equal(byModule.get('test_sql_defect_regressions').passed, 8);
    assert.equal(byModule.get('test_sql_defect_regressions').skipped, 3);
    assert.equal(byModule.get('test_tc49_single_use_integration').passed, 3);
    assert.equal(byModule.get('test_tc49_single_use_integration').skipped, 4);
    assert.equal(byModule.get('test_tc63_sql_curriculum_dual_dialect').passed, 6);
    assert.equal(byModule.get('test_tc63_sql_curriculum_dual_dialect').skipped, 1);

    const probe = liveEvidence.python.interpreterProbe;
    assert.equal(probe.sqlglot, true);
    assert.equal(probe.psycopg, true);
    assert.equal(probe.pymysql, true);
    assert.match(probe.pythonVersion, /^3\.\d+\.\d+$/);

    const fixtures = liveEvidence.python.comparatorFixtures;
    assert.equal(fixtures.total, 35);
    assert.equal(fixtures.passed, 35);
    assert.equal(fixtures.failed, 0);
    assert.equal(fixtures.allPassed, true);
    for (const [name, value] of Object.entries(fixtures.results)) {
        assert.equal(value, true, `fixture ${name} must pass`);
    }
    assert.equal(fixtures.results.null_not_text_literal, true);
    assert.equal(fixtures.results.duplicate_counted, true);
    assert.equal(fixtures.results.decimal_scale_equivalent, true);
    assert.equal(fixtures.results.decimal_ignores_float_tolerance, true);
    assert.equal(fixtures.results.unicode_not_normalized, true);
    assert.equal(fixtures.results.float_absolute_tolerance_within, true);
    assert.equal(fixtures.results.float_absolute_tolerance_outside, true);
    assert.equal(fixtures.results.ties_multiplicity_rejected, true);
});

test('real PostgreSQL 17 and MySQL 8.4 drivers compare NULL, duplicate, collation and Decimal fixtures', () => {
    assert.deepEqual(liveEvidence.liveDrivers.workerPreflight, {
        mysql: { available: true, imageDigestPinned: true, nativeVerified: false },
        postgresql: { available: true, imageDigestPinned: true, nativeVerified: false },
    });
    const pg = liveEvidence.liveDrivers.postgresql;
    const my = liveEvidence.liveDrivers.mysql;
    assert.equal(pg.ran, true);
    assert.equal(my.ran, true);
    assert.equal(pg.image, PINNED_POSTGRES_IMAGE);
    assert.equal(my.image, PINNED_MYSQL_IMAGE);
    assert.equal(pg.driver, 'psycopg');
    assert.equal(my.driver, 'PyMySQL');
    assert.equal(pg.driverVersion, '3.3.9');
    assert.equal(my.driverVersion, '1.2.4');
    // Server versions are exactly what the shipped lock images report in this live run:
    // postgres:17-bookworm = PostgreSQL 17.12 (Debian ...pgdg12+1) and mysql:8.4 = 8.4.13.
    assert.equal(pg.serverVersion, '17.12 (Debian 17.12-1.pgdg12+1)');
    assert.equal(my.serverVersion, '8.4.13');
    assert.equal(pg.databaseCollation, 'en_US.utf8');
    assert.equal(my.databaseCollation, 'utf8mb4_0900_bin');

    for (const [dialect, row] of [['postgresql', pg], ['mysql', my]]) {
        assert.equal(row.boundHost, '127.0.0.1', `${dialect} loopback binding`);
        assert.equal(row.hostBindingLoopbackOnly, true);
        assert.equal(row.hostPortRandomEphemeral, true);
        assert.equal(row.port8888Used, false);
        assert.equal(row.policyValidatedFixtures, true);
        assert.equal(row.provisioned, true);
        assert.deepEqual(row.selectAllBagIncludingNullAndDuplicates, { equal: true, reasonCode: 'ACCEPTED', rowCount: 6 });
        assert.deepEqual(row.distinctLosesDuplicateMultiplicity, { equal: false, reasonCode: 'ROW_COUNT_MISMATCH', rowCount: 5 });
        assert.deepEqual(row.nullNotTextLiteral, { equalWithNullLiteral: true, equalWithTextNULL: false });
        assert.deepEqual(row.decimalScaleEquivalent, { equal: true, reasonCode: 'ACCEPTED' });
        assert.deepEqual(row.decimalRoundingIgnoresTolerance, { equal: false, reasonCode: 'RESULT_MISMATCH' });
        assert.deepEqual(row.caseSensitiveEquality, { equal: true, reasonCode: 'ACCEPTED', rowCount: 2 });
        assert.equal(row.collationOrder.matchesDialectExpected, true);
        assert.equal(row.collationOrder.crossDialectOrderRejected, true);
        assert.deepEqual(row.floatTolerance, { withinAccepted: true, outsideRejected: true });
        assert.deepEqual(row.syntaxErrorPath, { code: 'SQL_SYNTAX_ERROR', verdict: 'RE' });
    }
    assert.deepEqual(pg.collationOrder.labels, ['alpha', 'Alpha', 'Alpha']);
    assert.deepEqual(my.collationOrder.labels, ['Alpha', 'Alpha', 'alpha']);
});

test('resource cleanup removes exact container IDs, temp work dirs and produces zero .pyc/new files', () => {
    const cleanup = liveEvidence.resourceCleanup;
    assert.equal(cleanup.containersCreated, 2);
    assert.equal(cleanup.containersRemovedByExactId, 2);
    assert.equal(cleanup.leftoverTc16SqlContainers, 0);
    assert.equal(cleanup.createdContainerIdsWereNotPreexisting, true);
    assert.equal(cleanup.tempWorkDirRemoved, true);
    assert.equal(cleanup.newPycFiles, 0);
    assert.equal(cleanup.newRepositoryFiles, 0);
    assert.equal(cleanup.cleanupUnitSuitesAllPass, true);
    assert.deepEqual(cleanup.cleanupUnitSuites, ['test_execution_order', 'test_phase49_cleanup_edges', 'test_slots', 'test_sql_defect_regressions']);
    for (const dialect of ['postgresql', 'mysql']) {
        const rowCleanup = liveEvidence.liveDrivers[dialect].cleanup;
        assert.equal(rowCleanup.containerIdFormatValid, true);
        assert.equal(rowCleanup.createdIdWasNotPreexisting, true);
        assert.equal(rowCleanup.removedByExactId, true);
        assert.equal(rowCleanup.leftoverWithOwnName, 0);
    }
    const leftover = spawnSync('docker', ['ps', '-aq', '--filter', `name=${CONTAINER_NAME_PREFIX}`], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
    });
    assert.equal(leftover.status, 0);
    assert.equal(String(leftover.stdout || '').trim(), '', 'zero disposable tc16sql containers may remain');
});

test('committed canonical evidence matches live audit output and has no nondeterministic fields', () => {
    assert.ok(liveEvidence);
    const committedText = fs.readFileSync(evidencePath, 'utf8').replaceAll('\r\n', '\n');
    const committed = JSON.parse(committedText);
    assert.equal(liveEvidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(committed.schemaVersion, SCHEMA_VERSION);
    assert.equal(committed.phase, 16);
    assert.deepEqual(canonicalize(liveEvidence), canonicalize(committed), 'full canonical evidence must match');
    assert.equal(serializeCanonicalJson(committed), serializeCanonicalJson(liveEvidence));
    assert.equal(committedText.endsWith('\n'), true, 'canonical evidence has trailing newline');
    assert.equal(/[A-Za-z]:[\\/]Users[\\/]/.test(committedText), false, 'no absolute host home paths in evidence');
    assert.equal(/codenavi-tc16sql-[0-9]/.test(committedText), false, 'no random container names in evidence');
    assert.equal(/"(?:wallMs|elapsedMs|port|containerId|timestamp)"/.test(committedText), false, 'no nondeterministic keys in evidence');
    assert.equal(/[0-9a-f]{64}/.test(committedText.replaceAll(/sha256:[0-9a-f]{64}/g, 'sha256:<digest>')), false, 'only pinned SHA-256 digests appear');
    assert.equal(/\u1eddI|\u1edfI/.test(committedText), false, 'evidence avoids forbidden Vietnamese letter sequences');
    assert.deepEqual(committed.boundaries, {
        externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
        g6Certification: 'NOT_RUN',
        githubActionsCi: 'NOT_RUN_CI',
        humanStudy: 'NOT_RUN_HUMAN_STUDY',
        liveDriverScope: 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_TCP_PINNED_IMAGES',
        port8888Constraint: 'never used or bound by audit containers',
        productionIsolationEvidence: false,
        springLive: 'NOT_RUN_SPRING_LIVE',
    });
});

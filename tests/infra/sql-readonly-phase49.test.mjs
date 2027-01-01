/**
 * Phase 49 items 0 and 3: per-job read-only SQL roles, read/row quota and
 * resource cleanup on real local PostgreSQL 17 + MySQL 8.4 containers.
 *
 * Runs the live audit once (own loopback Docker containers removed by exact ID
 * in finally), then verifies committed canonical evidence matches byte-for-byte
 * after canonical serialization and asserts every target clause and negative
 * case. Never reads checklist directories or VCS metadata; 0 skipped tests;
 * wall budget < 120s.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    CONTAINER_NAME_PREFIX,
    DEFAULT_ROOT,
    EVIDENCE_FILENAME,
    NOT_RUN,
    NOT_RUN_CI,
    NOT_RUN_EXTERNAL_SANDBOX,
    NOT_RUN_HUMAN_STUDY,
    NOT_RUN_SPRING_LIVE,
    PINNED_MYSQL_DIGEST,
    PINNED_POSTGRES_DIGEST,
    SCHEMA_VERSION,
    SCOPE,
    canonicalize,
    runAudit,
    serializeCanonicalJson,
} from '../../infra/release/sql-readonly-phase49-audit.mjs';

const root = DEFAULT_ROOT;
const evidencePath = path.join(root, 'infra', 'release', EVIDENCE_FILENAME);
let liveEvidence = null;

before(async () => {
    liveEvidence = await runAudit({ root });
}, { timeout: 115_000 });

function assertAllTrue(object, keys, label) {
    for (const key of keys) {
        assert.equal(object[key], true, `${label}.${key} must be true`);
    }
}

// Engine codes are anchored to the live run and to the product source that produces them:
// `readonly_guard.attempt` opens every probe as a read-only transaction
// (`readonly_guard.py:304` PostgreSQL, `:324` MySQL), so on PostgreSQL writes and DDL die
// before the privilege check (`25006`, mapped at `readonly_dialect_provisioner.py:219`) and
// on MySQL only DDL does (`1792`, mapped at `:239`) while DML still hits the privilege
// check (`1142`). Cross-schema SELECTs stay privilege denials (`42501` / `1142`).
const DENIED_ORDER = ['insert', 'update', 'delete', 'createTable', 'createTempTable', 'dropTable', 'alterTable', 'truncate'];
const DENIED_WRITES = ['insert', 'update', 'delete'];
const DENIED_DDL = ['createTable', 'createTempTable', 'dropTable', 'alterTable', 'truncate'];

function deniedExpectation(code, errorClass, names = DENIED_ORDER) {
    return Object.fromEntries(names.map((name) => [name, { code, errorClass }]));
}

const EXPECTED_DIALECTS = {
    postgresql: {
        imageDigest: PINNED_POSTGRES_DIGEST,
        serverVersion: '17.12',
        driver: 'psycopg',
        timeoutEngineCode: '57014',
        timeoutEngineClass: 'QueryCanceled',
        denied: deniedExpectation('25006', 'ReadOnlySqlTransaction'),
        crossEngineCode: '42501',
        crossEngineClass: 'InsufficientPrivilege',
        loginErrorCode: 'connection_failed',
        timeoutEnforcement: 'role_default_plus_session_local',
    },
    mysql: {
        imageDigest: PINNED_MYSQL_DIGEST,
        serverVersion: '8.4.13',
        driver: 'PyMySQL',
        timeoutEngineCode: 3024,
        timeoutEngineClass: 'OperationalError',
        denied: {
            ...deniedExpectation(1142, 'OperationalError', DENIED_WRITES),
            ...deniedExpectation(1792, 'OperationalError', DENIED_DDL),
        },
        crossEngineCode: 1142,
        crossEngineClass: 'OperationalError',
        loginErrorCode: 1045,
        timeoutEnforcement: 'session_variable',
    },
};

test('architecture separates parser, policy, driver, comparator and per-job guard responsibilities', () => {
    const architecture = liveEvidence.architecture;
    assertAllTrue(architecture, [
        'modulesImportable',
        'policyExportsValidateSql',
        'policyUsesSqlglot',
        'policyAvoidsDatabaseDriversAndComparator',
        'driverPostgresqlExportsProvisionExecute',
        'driverMysqlExportsProvisionExecute',
        'driverPostgresqlUsesPsycopg',
        'driverMysqlUsesPymysql',
        'driversAvoidSqlglotAndComparator',
        'comparatorExportsCompare',
        'comparatorAvoidsDatabaseDriversAndSqlglot',
        'executorExportsExecuteJob',
        'executorImportsPolicyAndComparator',
        'executorResolvesDriverByDialectDynamically',
        'slotsExportsSlotAndReapExpired',
        'slotsModuleLevelAvoidsDatabaseDrivers',
        'slotsDriverImportsConfinedToPrivateHelpers',
        'slotsAdminBootstrapUsesDriversLazily',
        'readonlyGuardExports',
        'responsibilitiesSeparated',
    ], 'architecture');
});

test('comparator normalizes Decimal before compare and applies tolerance to float only', () => {
    const comparator = liveEvidence.comparator;
    assert.equal(comparator.decimalScaleEquivalent, true);
    assert.equal(comparator.decimalScaleReason, 'ACCEPTED');
    assert.equal(comparator.decimalToleranceIgnored, true);
    assert.equal(comparator.decimalToleranceReason, 'RESULT_MISMATCH');
    assert.equal(comparator.floatWithinTolerance, true);
    assert.equal(comparator.floatWithinToleranceReason, 'ACCEPTED');
    assert.equal(comparator.floatOutsideTolerance, false);
    assert.equal(comparator.floatOutsideToleranceReason, 'RESULT_MISMATCH');
    assert.equal(comparator.nullEqualsNull, true);
    assert.equal(comparator.duplicateMultiplicityMatters, true);
    assert.equal(comparator.duplicateReason, 'ROW_COUNT_MISMATCH');
    assert.equal(comparator.toleranceFloatOnly, true);
});

test('readonly guard rejects unsupported or incomplete use and hides secrets in repr', () => {
    assertAllTrue(liveEvidence.guardNegatives, [
        'unsupportedDialectRejected',
        'emptyJobIdRejected',
        'nonPositiveRowsQuotaRejected',
        'nonPositiveBytesQuotaRejected',
        'nonPositiveTimeoutRejected',
        'readBeforeProvisionRejected',
        'attemptBeforeProvisionRejected',
        'guardReprHidesPassword',
        'targetReprHidesAdminPassword',
    ], 'guardNegatives');
});

for (const [dialect, expected] of Object.entries(EXPECTED_DIALECTS)) {
    test(`${dialect}: per-job schema, read-only role, statement timeout, read quota, lost client and cleanup`, () => {
        const report = liveEvidence.dialects[dialect];
        assert.ok(report, `${dialect} evidence present`);
        assert.equal(report.imageDigest, expected.imageDigest);
        assert.equal(report.serverVersion, expected.serverVersion);
        assert.equal(report.driver, expected.driver);
        assert.match(report.driverVersion, /^\d+\.\d+\.\d+$/);

        assertAllTrue(report.roles, [
            'twoJobsDistinctSchemas',
            'twoJobsDistinctRoles',
            'schemaNamePatternValid',
            'roleNamePatternValid',
            'passwordGeneratedLengthAtLeast32',
            'learnerConnectionUserIsPerJobRole',
            'learnerConnectionUserDiffersFromAdmin',
            'twoJobsConnectionUsersDiffer',
        ], `${dialect}.roles`);

        assertAllTrue(report.datasets, [
            'independentPerJobSchemas',
            'markersIndependent',
        ], `${dialect}.datasets`);
        assert.equal(report.datasets.seededItemsPerJob, 5);
        assert.deepEqual(report.datasets.jobAReadMarkers, ['job-a-1', 'job-a-2']);
        assert.deepEqual(report.datasets.jobBReadMarkers, ['job-b-1', 'job-b-2']);

        const timeout = report.statementTimeout;
        assert.equal(timeout.configuredMs, 2000);
        assert.equal(timeout.enforcement, expected.timeoutEnforcement);
        assert.equal(timeout.timedOut, true);
        assert.equal(timeout.errorCode, 'SQL_QUERY_TIMEOUT');
        assert.equal(timeout.verdict, 'TLE');
        assert.equal(timeout.engineCode, expected.timeoutEngineCode);
        assert.equal(timeout.engineClass, expected.timeoutEngineClass);
        if (dialect === 'postgresql') {
            assert.equal(timeout.observedStatementTimeoutSetting, '2s');
            assert.equal(timeout.observedTransactionReadOnly, 'on');
        } else {
            assert.equal(timeout.observedMaxExecutionTimeMs, 2000);
            assert.equal(timeout.observedTimeZone, '+00:00');
        }

        const cap = report.readCap;
        assert.equal(cap.maxRows, 3);
        assert.equal(cap.maxReadBytes, 100);
        assert.equal(cap.allowedSelectSucceeded, true);
        assert.equal(cap.allowedSelectRowCount, 2);
        assert.equal(cap.allowedSelectByteCount, 16);
        assert.equal(cap.exactRowCapBoundarySucceeded, true);
        assert.equal(cap.exactRowCapBoundaryRows, 3);
        assert.equal(cap.rowOverCapRejected, true);
        assert.equal(cap.rowOverCapCode, 'SQL_ROW_QUOTA_EXCEEDED');
        assert.equal(cap.rowOverCapVerdict, 'OLE');
        assert.equal(cap.rowOverCapLimit, 3);
        assert.equal(cap.rowOverCapObservedRows, 4);
        assert.equal(cap.byteCapWithinSucceeded, true);
        assert.equal(cap.byteCapWithinRowCount, 2);
        assert.equal(cap.byteCapWithinByteCount, 82);
        assert.equal(cap.byteOverCapRejected, true);
        assert.equal(cap.byteOverCapCode, 'SQL_READ_BYTE_QUOTA_EXCEEDED');
        assert.equal(cap.byteOverCapVerdict, 'OLE');
        assert.equal(cap.byteOverCapLimit, 100);
        assert.equal(cap.byteOverCapObservedBytes, 123);

        const privileges = report.privileges;
        assert.equal(privileges.allowedSelectSucceeded, true);
        assert.equal(privileges.allowedSelectRowCount, 2);
        assert.deepEqual(Object.keys(privileges.denied).sort(), [...DENIED_ORDER].sort());
        assert.deepEqual(Object.keys(expected.denied).sort(), [...DENIED_ORDER].sort(), `${dialect} expectation table covers every denied probe`);
        for (const name of DENIED_ORDER) {
            const outcome = privileges.denied[name];
            const want = expected.denied[name];
            assert.equal(outcome.rejected, true, `${dialect} ${name} must be rejected`);
            assert.equal(outcome.mappedCode, 'SQL_PERMISSION_DENIED', `${dialect} ${name} mapped code`);
            assert.equal(outcome.mappedVerdict, 'RE', `${dialect} ${name} mapped verdict`);
            assert.equal(outcome.errorClass, want.errorClass, `${dialect} ${name} engine class`);
            assert.equal(outcome.errorCode, want.code, `${dialect} ${name} engine code`);
        }
        const cross = privileges.crossJobSchema;
        assert.equal(cross.bothDirectionsRejected, true);
        for (const direction of ['jobAToJobB', 'jobBToJobA']) {
            assert.equal(cross[direction].rejected, true);
            assert.equal(cross[direction].errorCode, expected.crossEngineCode);
            assert.equal(cross[direction].errorClass, expected.crossEngineClass);
            assert.equal(cross[direction].mappedCode, 'SQL_PERMISSION_DENIED');
            assert.equal(cross[direction].mappedVerdict, 'RE');
        }

        const lost = report.lostClient;
        assert.equal(lost.activeSessionObservedBeforeKill, true);
        assert.equal(lost.clientProcessKilled, true);
        assert.equal(lost.naturalSessionGoneAfterClientLoss, false);
        assert.equal(lost.serverSideTerminationUsed, true);
        assert.equal(lost.serverSideSessionsTerminated, 1);
        assert.equal(lost.sessionGoneAfterClientLoss, true);
        assert.equal(lost.lingeringSessionsAfterLoss, 0);

        const cleanup = report.cleanup;
        assertAllTrue(cleanup, [
            'roleDroppedJobA',
            'roleDroppedJobB',
            'schemaDroppedJobA',
            'schemaDroppedJobB',
            'loginAfterCleanupRejected',
            'cleanupIdempotent',
            'unprovisionedCleanupIdempotent',
        ], `${dialect}.cleanup`);
        assert.deepEqual(cleanup.loginAfterCleanupErrorCode, { jobA: expected.loginErrorCode, jobB: expected.loginErrorCode });
        assert.deepEqual(cleanup.loginAfterCleanupErrorClass, { jobA: 'OperationalError', jobB: 'OperationalError' });
    });
}

test('resource cleanup removes both own containers by exact id and leaves no .pyc or temp files', () => {
    const cleanup = liveEvidence.resourceCleanup;
    assert.equal(cleanup.containersCreated, 2);
    assert.equal(cleanup.containersRemovedByExactId, 2);
    assert.equal(cleanup.leftoverPrefixedContainers, 0);
    assert.equal(cleanup.leftoverOwnRunContainers, 0);
    assert.equal(cleanup.createdContainerIdsWereNotPreexisting, true);
    assert.equal(cleanup.tempWorkDirRemoved, true);
    assert.equal(cleanup.newPycFiles, 0);
});

test('boundaries remain explicit and scope is local Docker Desktop Windows loopback only', () => {
    const boundaries = liveEvidence.boundaries;
    assert.equal(liveEvidence.scope, SCOPE);
    assert.equal(boundaries.scope, SCOPE);
    assert.equal(boundaries.springLive, NOT_RUN_SPRING_LIVE);
    assert.equal(boundaries.externalSandbox, NOT_RUN_EXTERNAL_SANDBOX);
    assert.equal(boundaries.githubActionsCi, NOT_RUN_CI);
    assert.equal(boundaries.humanStudy, NOT_RUN_HUMAN_STUDY);
    assert.equal(boundaries.productionLinuxIsolation, NOT_RUN);
    assert.equal(boundaries.productionIsolationEvidence, false);
    assert.equal(boundaries.port8888Constraint, 'never used or bound by audit containers');
    assert.equal(SCOPE, 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_OWN_CONTAINERS');
    assert.equal(CONTAINER_NAME_PREFIX, 'codenavi-tc49ro-');
});

test('committed canonical evidence matches live audit byte-for-byte and contains no nondeterministic or secret data', () => {
    assert.ok(liveEvidence);
    assert.equal(liveEvidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(liveEvidence.phase, 49);
    const committedRaw = fs.readFileSync(evidencePath, 'utf8');
    assert.equal(committedRaw.includes('\r'), false, 'canonical JSON is LF only');
    assert.equal(committedRaw.endsWith('\n'), true, 'canonical JSON has trailing newline');
    const committed = JSON.parse(committedRaw);
    assert.deepEqual(canonicalize(liveEvidence), canonicalize(committed), 'full canonical evidence must match');
    assert.equal(serializeCanonicalJson(committed), committedRaw, 'committed JSON must already be canonically serialized');
    assert.equal(serializeCanonicalJson(liveEvidence), committedRaw, 'live evidence must serialize to committed bytes');
    assert.equal(/[A-Za-z]:[\\/]Users[\\/]/.test(committedRaw), false, 'no absolute host home paths');
    assert.equal(committedRaw.includes(CONTAINER_NAME_PREFIX), false, 'no container name prefix in evidence');
    assert.equal(/"(?:wallMs|elapsedMs|port|containerId|timestamp)"/.test(committedRaw), false, 'no nondeterministic keys');
    assert.equal(/"(?:role|schema)Name"\s*:\s*"/.test(committedRaw), false, 'no generated role/schema names');
    assert.equal(/trial_[0-9a-f]{20}|codenavi_ro_[0-9a-f]{20}/.test(committedRaw), false, 'no generated role/schema identifiers');
    assert.equal(/codenavi_bootstrap|"root"/.test(committedRaw), false, 'no admin account names in evidence');
});

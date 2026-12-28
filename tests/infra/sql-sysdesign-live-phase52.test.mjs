/**
 * Phase 52 / Phase 04 live parity audit on real local containers:
 * - 64 SQL dialect pairs (32 problems x PostgreSQL 17/MySQL 8.4) with an
 *   honest certification gate; failures are recorded, never forced green.
 * - 20 System Design problems: Node golden vectors plus Go simulator inside a
 *   Linux sandbox container, compared decision-by-decision.
 *
 * Runs runAudit({ root }) once, compares the full canonical evidence with the
 * committed LF JSON, asserts exact observed counts/failures, cleanup
 * invariants, and negative/tamper controls. 0 skipped tests.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CONTAINER_PREFIX,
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
    evaluatePairCertification,
    runAudit,
    serializeCanonicalJson,
    validateParityEvidence,
} from '../../infra/release/sql-sysdesign-live-phase52-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(root, 'infra', 'release', EVIDENCE_FILENAME);
let liveEvidence = null;
let committedRaw = '';

before(async () => {
    committedRaw = fs.readFileSync(evidencePath, 'utf8');
    liveEvidence = await runAudit({ root });
}, { timeout: 360_000 });

test('SQL: 64 pairs executed honestly with 58 certified and 6 explicit blockers', () => {
    const sql = liveEvidence.sql;
    assert.equal(sql.problemsTotal, 32);
    assert.equal(sql.pairsTotal, 64);
    assert.equal(sql.pairsExecuted, 64);
    assert.equal(sql.pairKeysUnique, 64);
    assert.equal(sql.pairs.length, 64);
    assert.equal(sql.pairsCertified, 58);
    assert.equal(sql.oracleAC, 62);
    assert.equal(sql.mutantWA, 60);
    assert.equal(sql.mutantRejectedNoAC, 61);
    assert.equal(sql.oracleDatasetRuns, 280);
    assert.equal(sql.oracleDatasetsTotal, 280);
    assert.equal(sql.mutantsRunTotal, 64);
    assert.equal(sql.mutantsTotalAvailable, 64);
    assert.deepEqual(sql.dialects, ['postgresql', 'mysql']);
    assert.deepEqual(sql.oracleVerdictCounts, { AC: 270, WA: 10 });
    assert.deepEqual(sql.mutantVerdictCounts, { AC: 3, RE: 1, WA: 60 });
    assert.deepEqual(sql.byDialect, {
        mysql: {
            pairs: 32,
            certified: 28,
            oracleAC: 30,
            mutantWA: 30,
            mutantRejectedNoAC: 30,
            oracleDatasetRuns: 140,
            mutantsRun: 32,
        },
        postgresql: {
            pairs: 32,
            certified: 30,
            oracleAC: 32,
            mutantWA: 30,
            mutantRejectedNoAC: 31,
            oracleDatasetRuns: 140,
            mutantsRun: 32,
        },
    });

    assert.equal(sql.runtime.label, 'HOST_PYTHON_CODENAVI_SQL_PACKAGES_AGAINST_OWN_REAL_PG17_MYSQL84_CONTAINERS');
    assert.equal(sql.runtime.python.pythonVersion, '3.12.13');
    assert.equal(sql.runtime.python.psycopgVersion, '3.3.9');
    assert.equal(sql.runtime.python.pymysqlVersion, '1.2.4');
    assert.equal(sql.runtime.python.sqlglotVersion, '30.35.0');
    assert.equal(sql.runtime.dialectEnvironments.postgresql.serverVersion, '17.12 (Debian 17.12-1.pgdg13+1)');
    assert.equal(sql.runtime.dialectEnvironments.postgresql.driverVersion, '3.3.9');
    assert.equal(sql.runtime.dialectEnvironments.postgresql.imageDigest, PINNED_POSTGRES_DIGEST);
    assert.equal(sql.runtime.dialectEnvironments.mysql.serverVersion, '8.4.13');
    assert.equal(sql.runtime.dialectEnvironments.mysql.driverVersion, '1.2.4');
    assert.equal(sql.runtime.dialectEnvironments.mysql.imageDigest, PINNED_MYSQL_DIGEST);

    const byKey = new Map(sql.pairs.map((pair) => [pair.pairKey, pair]));
    assert.equal(byKey.size, 64);
    for (const pair of sql.pairs) {
        assert.equal(pair.pairKey, `${pair.levelId}:${pair.dialect}`);
        assert.equal(pair.fixtureIsolationVerified, true);
        assert.equal(pair.oracle.datasetsRun, pair.oracle.datasetsTotal);
        assert.equal(pair.oracle.datasetsTotal, pair.datasetsTotal);
        assert.equal(pair.oracle.verdicts.length, pair.datasetsTotal);
        assert.equal(pair.mutants.run, pair.mutants.total);
        assert.equal(pair.mutants.verdicts.length, pair.mutants.total);
        assert.equal(pair.mutants.waCount, pair.mutants.verdicts.filter((v) => v === 'WA').length);
        assert.equal(pair.mutants.acPassedCount, pair.mutants.verdicts.filter((v) => v === 'AC').length);
        const gate = evaluatePairCertification(pair.oracle.verdicts, pair.mutants.verdicts);
        assert.equal(pair.certification.certified, gate.certified, pair.pairKey);
        assert.equal(pair.certification.blockReason, gate.blockReason, pair.pairKey);
        if (pair.certification.certified) {
            assert.ok(pair.oracle.verdicts.every((v) => v === 'AC'), `${pair.pairKey} oracle AC`);
            assert.equal(pair.mutants.verdicts.includes('AC'), false, `${pair.pairKey} no mutant AC`);
            assert.equal(pair.mutants.verdicts.includes('WA'), true, `${pair.pairKey} mutant WA`);
            assert.equal(pair.certification.blockReason, null);
        } else {
            assert.ok(pair.certification.blockReason, pair.pairKey);
        }
        for (let i = 0; i < pair.oracle.verdicts.length; i += 1) {
            if (pair.oracle.verdicts[i] === 'AC') assert.equal(pair.oracle.reasonCodes[i], 'ACCEPTED');
            assert.equal(typeof pair.oracle.comparisonReasonCodes[i], 'string');
        }
        for (let i = 0; i < pair.mutants.verdicts.length; i += 1) {
            if (pair.mutants.verdicts[i] === 'WA') assert.equal(pair.mutants.reasonCodes[i], 'RESULT_MISMATCH');
            if (pair.mutants.verdicts[i] === 'AC') assert.equal(pair.mutants.reasonCodes[i], 'ACCEPTED');
        }
    }

    // Failed pairs are recorded as evidence, not hidden or forced to certify.
    const uncertified = new Map(sql.uncertifiedPairs.map((entry) => [entry.pairKey, entry]));
    assert.deepEqual([...uncertified.keys()].sort(), [
        '81:mysql',
        '84:mysql',
        '84:postgresql',
        '87:mysql',
        '87:postgresql',
        '91:mysql',
    ]);
    assert.equal(uncertified.size, 64 - sql.pairsCertified);

    const mysqlTypeMismatch = uncertified.get('81:mysql');
    assert.equal(mysqlTypeMismatch.slug, '22-session-segmentation');
    assert.equal(mysqlTypeMismatch.blockReason, 'ORACLE_NOT_ACCEPTED');
    assert.deepEqual(mysqlTypeMismatch.oracleVerdicts, ['WA', 'WA', 'WA', 'WA', 'WA']);
    assert.deepEqual(mysqlTypeMismatch.oracleReasonCodes, ['RESULT_MISMATCH', 'RESULT_MISMATCH', 'RESULT_MISMATCH', 'RESULT_MISMATCH', 'RESULT_MISMATCH']);
    assert.deepEqual(mysqlTypeMismatch.oracleComparisonReasonCodes, [
        'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH',
    ]);
    assert.deepEqual(mysqlTypeMismatch.mutantVerdicts, ['WA']);
    assert.equal(mysqlTypeMismatch.mutantDetails[0].reasonCode, 'RESULT_MISMATCH');
    assert.equal(mysqlTypeMismatch.mutantDetails[0].datasetsEvaluated, 1);
    assert.equal(mysqlTypeMismatch.mutantDetails[0].mismatchDatasetId, 'sample');

    const slaMismatch = uncertified.get('91:mysql');
    assert.equal(slaMismatch.slug, '32-sla-breach-minutes');
    assert.equal(slaMismatch.blockReason, 'ORACLE_NOT_ACCEPTED');
    assert.deepEqual(slaMismatch.oracleVerdicts, ['WA', 'WA', 'WA', 'WA', 'WA']);
    assert.deepEqual(slaMismatch.oracleComparisonReasonCodes, [
        'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH', 'COLUMN_TYPE_MISMATCH',
    ]);

    const pgYoy = uncertified.get('84:postgresql');
    assert.equal(pgYoy.slug, '25-yoy-growth-rate');
    assert.equal(pgYoy.blockReason, 'NO_EXPECTED_MUTANT_REJECTION');
    assert.deepEqual(pgYoy.oracleVerdicts, ['AC', 'AC', 'AC', 'AC', 'AC']);
    assert.deepEqual(pgYoy.mutantVerdicts, ['RE']);
    assert.deepEqual(pgYoy.mutantReasonCodes, ['SQL_EXECUTION_ERROR']);
    assert.equal(pgYoy.mutantDetails[0].reasonCode, 'SQL_EXECUTION_ERROR');
    assert.equal(pgYoy.mutantDetails[0].datasetsEvaluated, 2);
    assert.equal(pgYoy.mutantDetails[0].datasetsTotal, 5);
    assert.equal(pgYoy.mutantDetails[0].mismatchDatasetId, 'edge-1');

    for (const key of ['84:mysql', '87:postgresql', '87:mysql']) {
        const entry = uncertified.get(key);
        assert.equal(entry.blockReason, 'WRONG_VARIANT_PASSED', key);
        assert.deepEqual(entry.mutantVerdicts, ['AC'], key);
        assert.deepEqual(entry.mutantReasonCodes, ['ACCEPTED'], key);
        assert.equal(entry.mutantDetails[0].datasetsEvaluated, 5, key);
        assert.equal(entry.mutantDetails[0].mismatchDatasetId, null, key);
    }

    const cross = sql.crossCheckExecuteJob;
    assert.equal(cross.problemSlug, '01-paid-orders');
    assert.equal(cross.purpose, 'submit');
    assert.equal(cross.bothAccepted, true);
    assert.equal(cross.slotContainersLeftAfterRun, 0);
    for (const dialect of ['postgresql', 'mysql']) {
        const result = cross.results[dialect];
        assert.equal(result.verdict, 'AC');
        assert.equal(result.reasonCode, 'ACCEPTED');
        assert.equal(result.passed, 4);
        assert.equal(result.total, 4);
        assert.equal(result.completedDatasets, 4);
        assert.equal(result.totalDatasets, 4);
        assert.equal(result.lifecycle, 'finished');
        assert.equal(result.runtime.dialect, dialect);
        assert.equal(result.runtime.checkerVersion, 'codenavi-sql-0.1.0');
        assert.equal(result.runtime.imageDigest, dialect === 'postgresql' ? PINNED_POSTGRES_DIGEST : PINNED_MYSQL_DIGEST);
    }
});

test('System Design: Node golden 20/20 and Go Linux container parity 20/20', () => {
    const sd = liveEvidence.systemDesign;
    assert.equal(sd.problemsTotal, 20);
    assert.equal(sd.goldenMatchedProblems, 20);
    assert.equal(sd.referenceAC, 20);
    assert.equal(sd.starterWA, 20);
    assert.equal(sd.mutantsTotal, 68);
    assert.equal(sd.mutantsWA, 68);
    assert.equal(sd.referenceRunPurposeVerified, 20);
    assert.equal(sd.allGoldenMatch, true);
    assert.equal(sd.goldenVectorSource, 'tests/sysdesign/golden-vectors.json');
    assert.equal(sd.problems.length, 20);
    assert.equal(new Set(sd.problems.map((problem) => problem.slug)).size, 20);

    let mutants = 0;
    for (const problem of sd.problems) {
        assert.match(problem.slug, /^\d\d-/);
        assert.equal(problem.goldenMatches, true, problem.slug);
        assert.equal(problem.goMatchesNode, true, problem.slug);
        assert.equal(problem.reference.verdict, 'AC', problem.slug);
        assert.equal(problem.reference.purpose, 'submit', problem.slug);
        assert.equal(problem.starter.verdict, 'WA', problem.slug);
        assert.equal(problem.starter.purpose, 'submit', problem.slug);
        assert.equal(problem.referenceRunPurpose.verdict, 'AC', problem.slug);
        assert.equal(problem.referenceRunPurpose.purpose, 'run', problem.slug);
        assert.ok(problem.mutants.length >= 3, problem.slug);
        for (const mutant of problem.mutants) {
            assert.equal(mutant.verdict, 'WA', problem.slug);
            assert.equal(mutant.purpose, 'submit', problem.slug);
        }
        mutants += problem.mutants.length;
        for (const frozen of [problem.reference, problem.starter, problem.referenceRunPurpose, ...problem.mutants]) {
            assert.equal(typeof frozen.previewDigest, 'string');
            assert.equal(typeof frozen.crashDigest, 'string');
            assert.equal(typeof frozen.nodeCount, 'number');
            assert.equal(typeof frozen.overloadedCount, 'number');
        }
    }
    assert.equal(mutants, 68);

    const go = sd.goContainerParity;
    assert.equal(go.containerLinux, true);
    assert.equal(go.uname, 'Linux');
    assert.equal(go.containerExitCode, 0);
    assert.equal(go.testCase, 'TestPhase52SysdesignAllPublishedProblemsParity');
    assert.equal(go.problemsCompared, 20);
    assert.equal(go.problemsMatched, 20);
    assert.equal(go.referenceMatched, 20);
    assert.equal(go.starterMatched, 20);
    assert.equal(go.referenceRunPurposeMatched, 20);
    assert.equal(go.mutantsCompared, 68);
    assert.equal(go.mutantsMatched, 68);
    assert.equal(go.allMatched, true);
    assert.deepEqual(go.decisionFields, [
        'verdict', 'reasonCode', 'stars', 'monthlyCostUsd', 'sloMet', 'nodeCount', 'overloadedCount', 'firstCrash', 'purpose',
    ]);
    assert.equal(go.imageRepoDigest, liveEvidence.images.sandbox.repoDigest);
    assert.equal(go.imageId, liveEvidence.images.sandbox.imageId);
});

test('cleanup, image pins and boundaries are explicit', () => {
    const cleanup = liveEvidence.cleanup;
    assert.equal(cleanup.ownedContainerPrefix, CONTAINER_PREFIX);
    assert.equal(cleanup.databaseContainersCreated, 2);
    assert.equal(cleanup.goSandboxContainersCreated, 1);
    assert.equal(cleanup.ownedContainersCreated, 3);
    assert.equal(cleanup.ownedContainersRemovedByExactId, 3);
    assert.equal(cleanup.leftoverOwnRunContainers, 0);
    assert.equal(cleanup.leftoverPrefixedContainers, 0);
    assert.equal(cleanup.createdContainerIdsWereNotPreexisting, true);
    assert.equal(cleanup.tempWorkDirRemoved, true);
    assert.equal(cleanup.newPycFiles, 0);
    assert.equal(cleanup.port8888Used, false);

    assert.equal(liveEvidence.images.postgresql.repoDigest, `postgres@${PINNED_POSTGRES_DIGEST}`);
    assert.equal(liveEvidence.images.postgresql.pinnedDigestMatched, true);
    assert.equal(liveEvidence.images.mysql.repoDigest, `mysql@${PINNED_MYSQL_DIGEST}`);
    assert.equal(liveEvidence.images.mysql.pinnedDigestMatched, true);
    assert.match(liveEvidence.images.sandbox.repoDigest, /^codenavi-sandbox@sha256:[a-f0-9]{64}$/);

    assert.equal(liveEvidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(liveEvidence.phase, 52);
    assert.equal(liveEvidence.scope, SCOPE);
    const boundaries = liveEvidence.boundaries;
    assert.equal(boundaries.productionLinuxGoJudgeService, NOT_RUN);
    assert.equal(boundaries.productionCgroupSeccompHostIsolation, NOT_RUN_EXTERNAL_SANDBOX);
    assert.equal(boundaries.productionIsolationEvidence, false);
    assert.equal(boundaries.springLive, NOT_RUN_SPRING_LIVE);
    assert.equal(boundaries.g6Certification, NOT_RUN);
    assert.equal(boundaries.githubActionsCi, NOT_RUN_CI);
    assert.equal(boundaries.humanStudy, NOT_RUN_HUMAN_STUDY);
    assert.equal(boundaries.browserUi, NOT_RUN);
    assert.equal(boundaries.algorithmPatternsRuntimeParity, NOT_RUN);
    assert.equal(boundaries.sqlWorkerContainerUsed, false);
});

test('committed canonical evidence matches live audit byte-for-byte and has no secrets or nondeterministic data', () => {
    assert.ok(liveEvidence);
    assert.equal(committedRaw.includes('\r'), false, 'canonical JSON is LF only');
    assert.equal(committedRaw.endsWith('\n'), true, 'canonical JSON has trailing newline');
    const committed = JSON.parse(committedRaw);
    assert.deepEqual(canonicalize(liveEvidence), canonicalize(committed), 'full canonical evidence must match');
    assert.equal(serializeCanonicalJson(committed), committedRaw, 'committed JSON must already be canonical');
    assert.equal(serializeCanonicalJson(liveEvidence), committedRaw, 'live evidence must serialize to committed bytes');
    assert.equal(/[A-Za-z]:[\\/]/.test(committedRaw), false, 'no absolute Windows host paths');
    assert.equal(/\/(?:Users|home)\//.test(committedRaw), false, 'no host home paths');
    assert.equal(new RegExp(`${CONTAINER_PREFIX}[a-z0-9]`).test(committedRaw), false, 'no owned container name with run id');
    assert.equal(/"(?:wallMs|elapsedMs|durationMs|port|containerId|timestamp|startedAt|finishedAt)"/.test(committedRaw), false, 'no nondeterministic keys');
    assert.equal(/TC52_[A-Z_]*PASSWORD/.test(committedRaw), false, 'no env password names');
    assert.equal(/"(?:password|secret|token)"\s*:/.test(committedRaw), false, 'no secret keys');
    assert.equal(/codenavi_bootstrap|"root"/.test(committedRaw), false, 'no admin account names');
});

test('negative controls: certification gate rejects wrong variants, bad oracles and missing mutants', () => {
    const oracle = ['AC', 'AC', 'AC', 'AC'];
    const mutants = ['WA', 'RE'];
    const snapshot = JSON.stringify([oracle, mutants]);
    const good = evaluatePairCertification(oracle, mutants);
    assert.equal(good.certified, true);
    assert.equal(good.blockReason, null);
    assert.equal(JSON.stringify([oracle, mutants]), snapshot, 'inputs are not mutated');

    const leaked = evaluatePairCertification(['AC'], ['WA', 'AC']);
    assert.equal(leaked.certified, false);
    assert.equal(leaked.blockReason, 'WRONG_VARIANT_PASSED');

    for (const badOracle of [[], ['WA'], ['SE'], ['AC', 'WA'], ['AC', 'SE']]) {
        const gate = evaluatePairCertification(badOracle, ['WA']);
        assert.equal(gate.certified, false);
        assert.equal(gate.oracleOk, false);
        assert.equal(gate.blockReason, 'ORACLE_NOT_ACCEPTED');
    }
    const noMutants = evaluatePairCertification(['AC'], []);
    assert.equal(noMutants.certified, false);
    assert.equal(noMutants.blockReason, 'NO_EXPECTED_MUTANT_REJECTION');
    assert.ok(noMutants.rejectionNote);
    const nonWa = evaluatePairCertification(['AC'], ['RE', 'CE']);
    assert.equal(nonWa.certified, false);
    assert.equal(nonWa.blockReason, 'NO_EXPECTED_MUTANT_REJECTION');
    assert.equal(evaluatePairCertification(['WA'], ['AC']).blockReason, 'WRONG_VARIANT_PASSED');
});

test('tamper tests: altered evidence is rejected by validateParityEvidence', () => {
    assert.equal(validateParityEvidence(liveEvidence), true);
    const clone = () => JSON.parse(JSON.stringify(liveEvidence));
    const rejects = (mutate, pattern) => {
        const tampered = clone();
        mutate(tampered);
        assert.throws(() => validateParityEvidence(tampered), pattern || /INVALID_PHASE52_EVIDENCE/);
    };

    rejects((e) => { e.sql.pairs[0].oracle.verdicts[0] = 'WA'; });
    rejects((e) => { e.sql.pairs[0].mutants.verdicts[0] = 'AC'; });
    rejects((e) => { e.sql.pairs.pop(); });
    rejects((e) => { e.sql.pairs[1].pairKey = e.sql.pairs[0].pairKey; });
    rejects((e) => { e.sql.pairsCertified = 64; });
    rejects((e) => { e.sql.pairs.push({ ...e.sql.pairs[0] }); });
    rejects((e) => { e.sql.uncertifiedPairs.pop(); });
    rejects((e) => {
        const pair = e.sql.pairs.find((entry) => entry.pairKey === '81:mysql');
        pair.certification.certified = true;
        pair.certification.blockReason = null;
    });
    rejects((e) => {
        const entry = e.sql.uncertifiedPairs.find((item) => item.pairKey === '81:mysql');
        entry.oracleComparisonReasonCodes[0] = 'ACCEPTED';
    });
    rejects((e) => { e.sql.crossCheckExecuteJob.results.mysql.verdict = 'WA'; });
    rejects((e) => { e.sql.crossCheckExecuteJob.slotContainersLeftAfterRun = 1; });
    rejects((e) => { e.systemDesign.problems[0].reference.verdict = 'WA'; });
    rejects((e) => { e.systemDesign.problems[0].goMatchesNode = false; });
    rejects((e) => { e.systemDesign.goContainerParity.problemsMatched = 19; });
    rejects((e) => { e.systemDesign.mutantsWA = 67; });
    rejects((e) => { e.cleanup.leftoverOwnRunContainers = 1; });
    rejects((e) => { e.cleanup.ownedContainersRemovedByExactId = 2; });
    rejects((e) => { e.boundaries.productionIsolationEvidence = true; });
});

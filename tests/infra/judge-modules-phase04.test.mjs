/**
 * Phase 04 J6 + TC-04 offline contract audit.
 *
 * Runs the real audit over the current tree, compares byte-for-byte canonical
 * evidence, asserts the honest NOT_RUN boundaries, and exercises negative
 * controls proving the audit/contract helpers actually fail on broken
 * invariants instead of silently passing.
 */
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    EVIDENCE_FILENAME,
    SCHEMA_VERSION,
    canonicalize,
    collectInvariantFailures,
    evaluateResultShape,
    isCrossTrackExecutorImport,
    isPackageToAppImport,
    runAudit,
    serializeCanonicalJson,
} from '../../infra/release/judge-modules-phase04-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(repoRoot, 'infra', 'release', EVIDENCE_FILENAME);
let liveAudit;

before(async () => {
    liveAudit = await runAudit({ root: repoRoot });
});

test('audit module is import-safe and confines itself to offline contracts', () => {
    const source = fs.readFileSync(
        path.join(repoRoot, 'infra', 'release', 'judge-modules-phase04-audit.mjs'),
        'utf8',
    );
    assert.equal(source.includes('plans/'), false, 'audit must not reference plan artifacts');
    assert.equal(source.includes("'.env'") || source.includes('".env"'), false, 'audit must not read environment files');
    assert.equal(source.includes('docker run'), false, 'audit must not invoke Docker');
    assert.equal(typeof runAudit, 'function');
    assert.equal(typeof collectInvariantFailures, 'function');
});

test('committed Phase 04 evidence is canonical LF JSON matching the live audit', () => {
    const raw = fs.readFileSync(evidencePath, 'utf8');
    assert.equal(raw.includes('\r\n'), false, 'canonical evidence must be LF-only');
    assert.equal(raw.endsWith('\n'), true, 'canonical evidence must end with a newline');
    const committed = JSON.parse(raw);
    assert.equal(committed.schemaVersion, SCHEMA_VERSION);
    assert.deepStrictEqual(liveAudit, committed);
    assert.equal(serializeCanonicalJson(liveAudit), raw, 'live canonical serialization must match committed bytes');

    assert.equal(raw.includes(repoRoot), false, 'canonical evidence must not contain the host repo path');
    assert.equal(/[A-Za-z]:[\\/]/.test(raw), false, 'canonical evidence must not contain host drive paths');
    assert.equal(/\b\d{4}-\d{2}-\d{2}T/.test(raw), false, 'canonical evidence must not contain timestamps');
    assert.equal(raw.includes('Bearer '), false, 'canonical evidence must not contain auth headers');
    assert.equal(/"(?:password|token|secret)"/i.test(raw), false, 'canonical evidence must not contain secrets');
});

test('false certification claims stay explicitly NOT_RUN with honest open decomposition items', () => {
    assert.deepStrictEqual(liveAudit.boundaries, {
        browserUi: 'NOT_RUN',
        dockerMissingImageLive: 'NOT_RUN',
        g4Live: 'NOT_RUN',
        g6Certification: 'NOT_RUN',
        githubActionsCi: 'NOT_RUN_CI',
        j4Certification: 'NOT_RUN',
        j5FairnessMeasurements: 'NOT_RUN',
        javaRuntimeAlgorithmPatterns: 'NOT_RUN',
        linuxGoJudgeService: 'NOT_RUN',
        liveMultiRuntimeCertification: 'NOT_RUN',
        springLive: 'NOT_RUN_SPRING_LIVE',
        staging: 'NOT_RUN',
    });
    assert.equal(liveAudit.scope.docker, 'NOT_RUN');
    assert.equal(liveAudit.scope.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(liveAudit.scope.productionIsolationEvidence, false);
    assert.equal(liveAudit.j6_5.liveBeforeAfterComparison, 'NOT_RUN');
    assert.equal(liveAudit.tc04.scope, 'offline-contract-only; live Docker missing-image run NOT_RUN');

    // Internal decomposition ceilings are now met while live certification stays NOT_RUN.
    assert.ok(liveAudit.lineCounts['packages/judge-patterns/src/structural-analyzer.ts'] <= 800);
    assert.ok(liveAudit.lineCounts['packages/judge-patterns/src/harness.ts'] <= 400);
    assert.ok(liveAudit.lineCounts['packages/judge-sysdesign/src/simulator.ts'] <= 800);
    assert.equal(liveAudit.decompositionStatus.J6_3, 'VERIFIED_OFFLINE');
    assert.equal(liveAudit.decompositionStatus.J6_4, 'VERIFIED_OFFLINE');
    assert.deepStrictEqual(liveAudit.openDecompositionItems, []);
    assert.deepStrictEqual(collectInvariantFailures(liveAudit), []);
});

test('J6.0 decomposition boundaries and shared identity hold across all four tracks', () => {
    const j60 = liveAudit.j6_0;
    assert.deepStrictEqual(j60.executorTracksSorted, ['algorithm', 'pattern', 'sql', 'sysdesign']);
    assert.deepStrictEqual(j60.crossTrackImportViolations, []);
    assert.deepStrictEqual(j60.packageToAppImportViolations, []);
    assert.equal(j60.executorCycleCount, 0);
    assert.equal(j60.requiredPythonFilesPresent, true);
    for (const track of j60.executorTracksSorted) {
        assert.equal(j60.requiredExecutorFilesPresent[track], true, track);
        assert.equal(j60.facadeThin[track], true, track);
        assert.equal(j60.facadeIdentity[track], true, track);
    }
    assert.ok(Object.values(j60.coordinatorBoundaries).every(Boolean));
    assert.ok(Object.values(j60.sharedIdentity).every(Boolean));
    assert.ok(Object.values(j60.layoutContractDocs).every(Boolean));
});

test('J6.1-J6.4 interface contracts, fixture reuse and positive/negative/mutant oracles pass offline', () => {
    const algorithm = liveAudit.j6_1;
    assert.deepStrictEqual(algorithm.casePlan.kinds, {
        class_sequence: true,
        custom: true,
        function: true,
        stdin_stdout: true,
    });
    assert.equal(algorithm.casePlan.rejectsInvalidCustom, true);
    assert.equal(algorithm.casePlan.invalidInputRejectedBeforeResources, true);
    assert.ok(Object.values(algorithm.lifecycle).every(Boolean));
    assert.deepStrictEqual(algorithm.resultShapeFailures, []);
    assert.deepStrictEqual(algorithm.catalogFixtures, {
        harnessPlans: 128,
        hiddenCases: 123,
        negativeCases: 155,
        negativeWa: 155,
        positiveAc: 155,
        positiveCases: 155,
        problems: 32,
        runtimePairs: 128,
    });

    const sql = liveAudit.j6_2;
    assert.equal(sql.nodeAdapter.identityMismatchRejectedBeforeResult, true);
    assert.equal(sql.nodeAdapter.waCompletedDatasetNotPassed, true);
    assert.equal(sql.nodeAdapter.hiddenDiagnosticsAbsentFromCoreResult, true);
    assert.equal(sql.nodeAdapter.certificateChecks.acceptsValidSyntheticFixture, true);
    assert.equal(sql.nodeAdapter.certificateChecks.rejectsWindowsLoopbackIsolation, true);
    assert.equal(sql.pythonAdapter.acceptsNodeSqlJob, true);
    assert.equal(sql.pythonAdapter.nodeToPythonDatasetDigestParity, true);
    assert.equal(sql.pythonAdapter.rejectsHiddenDatasetOnRun, true);
    assert.equal(sql.pythonAdapter.rejectsDigestMismatch, true);
    assert.equal(sql.pythonAdapter.comparatorFixtures.passed, 14);
    assert.equal(sql.pythonAdapter.comparatorFixtures.total, 14);
    assert.equal(sql.pythonAdapter.largePreviewTruncated, true);
    assert.deepStrictEqual(sql.resultShapeFailures, []);
    assert.deepStrictEqual(sql.catalog, {
        hiddenTestcases: 109,
        problems: 32,
        runtimePairs: 64,
        testcases: 141,
    });

    const sysdesign = liveAudit.j6_3;
    assert.equal(sysdesign.startupAttestation.checks, 11);
    assert.equal(sysdesign.startupAttestation.allChecksTrue, true);
    assert.deepStrictEqual(sysdesign.goldenVectors, {
        mutantsMatch: 68,
        mutantsTotal: 68,
        problems: 20,
        referencesMatch: 20,
        startersMatch: 20,
    });
    assert.ok(Object.values(sysdesign.hiddenPrivacy).every(Boolean));
    assert.ok(Object.values(sysdesign.executor).every(Boolean));
    assert.deepStrictEqual(sysdesign.resultShapeFailures, []);

    const patterns = liveAudit.j6_4;
    assert.equal(patterns.catalog.problems, 15);
    assert.equal(patterns.catalog.runtimePairs, 60);
    assert.equal(patterns.catalog.referenceStructuralPass, 60);
    assert.equal(patterns.catalog.starterStructuralFail, 60);
    assert.equal(patterns.catalog.mutants, 120);
    assert.equal(patterns.catalog.mutantsStructuralFail, 67);
    assert.equal(patterns.catalog.mutantsStructuralPass, 53);
    assert.equal(patterns.catalog.harnessPlansGenerated, 120);
    assert.equal(patterns.catalog.harnessPlanChecksPassed, 120);
    assert.equal(patterns.catalog.nonceLeakedIntoPlanFiles, false);
    assert.ok(Object.values(patterns.harnessNegatives).every(Boolean));
    assert.ok(Object.values(patterns.executor).every(Boolean));
    assert.deepStrictEqual(patterns.resultShapeFailures, []);
});

test('shared interface parity, registration matrix and TC-04 fail-closed contracts hold', () => {
    const table = liveAudit.sharedJudgeInterface.runtimePairTable;
    assert.equal(table.modePairCount, 19);
    assert.equal(table.c17RuntimeEnabled, false);
    assert.deepStrictEqual(table.modeRuntimeCounts, {
        algorithm: 12,
        design_pattern: 4,
        sql_query: 2,
        system_design: 1,
    });
    assert.deepStrictEqual(table.runtimesSorted, [
        'cpp',
        'java',
        'javascript',
        'mysql',
        'postgresql',
        'python',
        'sysdesign_sim',
    ]);

    const matrix = liveAudit.sharedJudgeInterface.contentMatrix;
    assert.equal(matrix.totalPairs, 272);
    assert.equal(matrix.uniqueKeys, 272);
    assert.deepStrictEqual(matrix.pillarPairs, {
        algorithms: 128,
        designPatterns: 60,
        sql: 64,
        systemDesign: 20,
    });
    assert.equal(matrix.c17AbsentFromPublishedMatrix, true);
    assert.deepStrictEqual(matrix.c17SimulationOnly, {
        addedAlgorithmPairs: 132,
        addedOnPilotProblemIds: [1, 2, 3, 4],
        addedPairs: 4,
        exactlyFourAdded: true,
        removedPairs: 0,
        totalPairs: 276,
    });

    const reg = liveAudit.sharedJudgeInterface.registrations;
    assert.equal(reg.registeredCount, 19);
    assert.deepStrictEqual(reg.registeredKeysSorted, reg.expectedKeysSorted);
    assert.equal(reg.descriptorShapeOk, true);
    assert.equal(reg.unregisteredAfterDispose, true);
    assert.ok(Object.values(reg.algorithmValidation).every(Boolean));
    assert.ok(Object.values(reg.patternValidation).every(Boolean));
    assert.ok(Object.values(reg.failClosed).every(Boolean));

    const missingImage = liveAudit.tc04.missingImageContract;
    assert.equal(missingImage.seAccepted, true);
    assert.equal(missingImage.waRejected, true);
    assert.equal(missingImage.ceRejected, true);
    assert.equal(missingImage.allInfraCodesRejectNonSe, true);
    assert.equal(missingImage.allInfraCodesAcceptSe, true);
    assert.equal(missingImage.rejectedNonSeCombinations, 42);
    assert.equal(missingImage.infraCodesSorted.length, 6);

    const missingCap = liveAudit.tc04.missingCapabilityGate;
    assert.equal(missingCap.pairsChecked, 19);
    assert.equal(missingCap.exactPairBlocked, 19);
    assert.equal(missingCap.siblingChecks, 50);
    assert.equal(missingCap.siblingUnaffected, 50);
    assert.equal(missingCap.manifestRequiresAllRuntimes, true);
});

test('negative controls: import boundary helpers fire on cross-track and package->app edges', () => {
    assert.equal(
        isCrossTrackExecutorImport(
            'apps/api/src/executors/sql/executor.ts',
            'apps/api/src/executors/algorithm/executor-attestation.ts',
        ),
        true,
    );
    assert.equal(
        isCrossTrackExecutorImport(
            'apps/api/src/executors/pattern/executor.ts',
            'apps/api/src/executors/algorithm-executor.ts',
        ),
        true,
    );
    assert.equal(
        isCrossTrackExecutorImport(
            'apps/api/src/executors/sql/executor.ts',
            'apps/api/src/platform/execution/evidence-identity.ts',
        ),
        false,
    );
    assert.equal(
        isCrossTrackExecutorImport(
            'apps/api/src/executors/algorithm/executor.ts',
            'apps/api/src/executors/algorithm/case-plan.ts',
        ),
        false,
    );
    assert.equal(isPackageToAppImport('packages/judge-algorithms/src/index.ts', 'apps/api/src/app.ts'), true);
    assert.equal(isPackageToAppImport('packages/judge-algorithms/src/index.ts', 'packages/contracts/index.cjs'), false);
});

test('negative controls: result-shape contract rejects malformed executor outputs', () => {
    const valid = { verdict: 'AC', reasonCode: 'ALL_TESTS_MATCH', timeMs: 4, memoryKiB: 100, passed: 2, total: 2 };
    assert.deepStrictEqual(evaluateResultShape(valid), { ok: true, errors: [] });
    assert.equal(evaluateResultShape({ ...valid, memoryKiB: undefined }).ok, true, 'missing memoryKiB is allowed');
    assert.deepStrictEqual(evaluateResultShape({ ...valid, verdict: 'IE' }).errors, ['invalid-verdict']);
    assert.ok(evaluateResultShape({ ...valid, reasonCode: 'bad reason' }).errors.includes('invalid-reason-code'));
    assert.ok(evaluateResultShape({ ...valid, timeMs: -1 }).errors.includes('invalid-timeMs'));
    assert.ok(evaluateResultShape({ ...valid, memoryKiB: -1 }).errors.includes('invalid-memoryKiB'));
    assert.ok(evaluateResultShape({ ...valid, passed: 3, total: 2 }).errors.includes('passed-exceeds-total'));
    assert.ok(evaluateResultShape({ ...valid, total: 1.5 }).errors.includes('invalid-total'));

    const customOk = {
        verdict: null,
        executionStatus: 'completed',
        reasonCode: 'CUSTOM_RUN_COMPLETED',
        timeMs: 1,
        memoryKiB: 1,
        runOutput: {},
    };
    assert.deepStrictEqual(evaluateResultShape(customOk, { custom: true }), { ok: true, errors: [] });
    assert.ok(
        evaluateResultShape({ ...customOk, passed: 1 }, { custom: true }).errors.includes(
            'custom-completed-forbidden-score-field',
        ),
    );
    assert.ok(
        evaluateResultShape({ ...customOk, verdict: 'AC' }, { custom: true }).errors.includes(
            'custom-completed-verdict-must-be-null',
        ),
    );
    assert.ok(
        evaluateResultShape({ ...customOk, runOutput: undefined }, { custom: true }).errors.includes(
            'custom-missing-run-output',
        ),
    );
    assert.ok(
        evaluateResultShape(
            { verdict: 'CE', executionStatus: 'failed', reasonCode: 'COMPILE_ERROR', timeMs: 1, runOutput: {} },
            { custom: true },
        ).errors.includes('custom-failed-forbidden-output-field'),
    );
    assert.equal(evaluateResultShape(null).ok, false);
});

test('negative controls: invariant evaluator rejects corrupted evidence claims', () => {
    const mutate = (label, fn, expectedCode) => {
        const copy = structuredClone(liveAudit);
        fn(copy);
        const failures = collectInvariantFailures(copy);
        assert.ok(failures.includes(expectedCode), `${label}: expected ${expectedCode}, got ${failures.join(',')}`);
    };
    mutate('fake G6 pass', (a) => {
        a.boundaries.g6Certification = 'PASS';
    }, 'boundary-g6-not-run');
    mutate('fake Docker pass', (a) => {
        a.boundaries.dockerMissingImageLive = 'PASS';
    }, 'boundary-docker-missing-image-not-run');
    mutate('fake production isolation', (a) => {
        a.scope.productionIsolationEvidence = true;
    }, 'scope-no-production-isolation-claim');
    mutate('cross-track import', (a) => {
        a.j6_0.crossTrackImportViolations = ['sql->algorithm'];
    }, 'j6-0-no-cross-track-import');
    mutate('algorithm cleanup uncertainty dropped', (a) => {
        a.j6_1.lifecycle.cleanupUnconfirmedPropagates = false;
    }, 'j6-1-lifecycle');
    mutate('algorithm negative oracle broken', (a) => {
        a.j6_1.catalogFixtures.negativeWa = 154;
    }, 'j6-1-independent-positive-negative');
    mutate('python digest parity broken', (a) => {
        a.j6_2.pythonAdapter.nodeToPythonDatasetDigestParity = false;
    }, 'j6-2-digest-parity');
    mutate('hidden privacy leak', (a) => {
        a.j6_3.hiddenPrivacy.hiddenCanaryAbsentFromSubmitPreview = false;
    }, 'j6-3-hidden-privacy');
    mutate('sealed legacy oracle not fail-closed', (a) => {
        a.j6_3.startupAttestation.allChecksTrue = false;
    }, 'j6-3-attestation-checks');
    mutate('sealed legacy oracle failed checks drifted', (a) => {
        a.j6_3.startupAttestation.runtimeDigestSha256 = false;
    }, 'j6-3-attestation-digest');
    mutate('nonce embedded in plan', (a) => {
        a.j6_4.catalog.nonceLeakedIntoPlanFiles = true;
    }, 'j6-4-nonce-not-in-plan');
    mutate('fake complete J6.3 with open file', (a) => {
        a.openDecompositionItems.push('packages/judge-sysdesign/src/simulator.ts:single-file-999-lines');
    }, 'j6-3-status');
    mutate('fake complete J6.4 with open file', (a) => {
        a.openDecompositionItems.push('packages/judge-patterns/src/harness.ts:single-file-999-lines');
    }, 'j6-4-status');
    mutate('missing registration', (a) => {
        a.sharedJudgeInterface.registrations.registeredCount = 18;
    }, 'shared-registration-count');
    mutate('C17 silently enabled', (a) => {
        a.sharedJudgeInterface.runtimePairTable.c17RuntimeEnabled = true;
    }, 'shared-c17-not-enabled');
    mutate('missing image blames learner', (a) => {
        a.tc04.missingImageContract.waRejected = false;
    }, 'tc04-missing-image-wa-rejected');
    mutate('missing capability not blocked', (a) => {
        a.tc04.missingCapabilityGate.exactPairBlocked = 18;
    }, 'tc04-missing-capability-gate');
    mutate('suite inventory broken', (a) => {
        a.j6_5.allRequiredSuitesPresent = false;
    }, 'j6-5-suites-present');
});

test('canonicalize sorts object keys deterministically without reordering arrays', () => {
    assert.deepStrictEqual(canonicalize({ b: 1, a: { d: 2, c: [3, 1] } }), { a: { c: [3, 1], d: 2 }, b: 1 });
    assert.equal(
        serializeCanonicalJson({ z: 1, a: 2 }),
        '{\n  "a": 2,\n  "z": 1\n}\n',
    );
});

/**
 * Phase 16 item 1: Go-native runners for Algorithm, Design Patterns and the
 * System Design simulator.
 *
 * Runs the live audit once (go vet + ONE go test -race -count=1 -json across
 * the three new packages), compares canonical evidence byte-for-byte with the
 * committed JSON, asserts per-mode real-run semantics and negatives, and
 * cross-checks the Go System Design simulator against the clean TypeScript
 * reference on the 01-viral-blog-launch scenario (reference, run purpose,
 * starter, 3 mutants, 3 negative topologies). Never reads checklist files or
 * VCS metadata; 0 skipped tests.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit, canonicalJson, EVIDENCE_REL, EXPECTED_TOP_LEVEL_TESTS } from '../../infra/release/go-mode-runners-phase16-audit.mjs';
import { simulateArchitecture } from '../../packages/judge-sysdesign/src/index.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(rootDir, EVIDENCE_REL);
let liveEvidence = null;

before(async () => {
    liveEvidence = await runAudit({ rootDir });
}, { timeout: 118000 });

function byName(cases) {
    const map = new Map();
    for (const item of cases) map.set(item.name, item);
    return map;
}

function normalizePlatformEvidence(actualEvidence, expectedEvidence) {
    const actual = structuredClone(actualEvidence);
    const expected = structuredClone(expectedEvidence);
    const expectedByName = byName(expected.algorithm.cases);
    for (const c of actual.algorithm.cases) {
        const exp = expectedByName.get(c.name);
        if (!exp) continue;
        assert.equal(c.caseExitCodes.length, exp.caseExitCodes.length, `${c.name} caseExitCodes length mismatch`);
        c.caseExitCodes = c.caseExitCodes.map((code, idx) => {
            const isKilled = Boolean(c.caseTimedOut?.[idx] || c.caseOutputLimitExceeded?.[idx]);
            if (isKilled) {
                assert.notEqual(code, 0, `${c.name}[${idx}] killed case must exit nonzero`);
                assert.ok(
                    code === -1 || code === 1,
                    `${c.name}[${idx}] killed case exit code must be -1 (Unix SIGKILL) or 1 (Windows TerminateProcess), got ${code}`,
                );
                return exp.caseExitCodes[idx];
            }
            if (exp.caseExitCodes[idx] === 0) {
                assert.equal(code, 0, `${c.name}[${idx}] normal case must exit 0`);
            }
            return code;
        });
        c.actualBoundedSample = c.actualBoundedSample.map((s) => s.replace(/\r\n/g, '\n'));
        exp.actualBoundedSample = exp.actualBoundedSample.map((s) => s.replace(/\r\n/g, '\n'));
    }
    return { actual, expected };
}

test('Phase 16 item 1: canonical evidence matches live clean-tree audit and Go counts are zero fail/skip/race', { timeout: 118000 }, () => {
    const committedText = fs.readFileSync(evidencePath, 'utf8').replace(/\r\n/g, '\n');
    const committed = JSON.parse(committedText);
    if (process.platform === 'win32') {
        assert.deepStrictEqual(liveEvidence, committed);
        assert.equal(canonicalJson(liveEvidence), committedText, 'canonical evidence matches live audit byte-for-byte');
    } else {
        const { actual, expected } = normalizePlatformEvidence(liveEvidence, committed);
        assert.deepStrictEqual(actual, expected);
        assert.equal(canonicalJson(actual), canonicalJson(expected), 'canonical evidence matches live audit byte-for-byte after OS line-ending/kill-code normalization');
    }
    assert.equal(committedText.endsWith('\n'), true, 'canonical evidence ends with LF');
    assert.equal(committedText.includes('\r'), false, 'canonical evidence has no CRLF');

    assert.equal(liveEvidence.schemaVersion, 'go-mode-runners-phase16-evidence-v1');
    assert.equal(liveEvidence.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(liveEvidence.boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(liveEvidence.boundaries.g6Certification, 'NOT_RUN');
    assert.equal(liveEvidence.boundaries.githubActionsCi, 'NOT_RUN_CI');
    assert.equal(liveEvidence.boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(liveEvidence.boundaries.forbiddenPort8888Used, false);

    const gt = liveEvidence.goTest;
    assert.deepStrictEqual(gt.goVetCommand, ['go', 'vet', './internal/algorithm/...', './internal/patterns/...', './internal/sysdesign/...']);
    assert.deepStrictEqual(gt.goTestRaceCommand, ['go', 'test', '-race', '-count=1', '-json', './internal/algorithm/...', './internal/patterns/...', './internal/sysdesign/...']);
    assert.equal(gt.goVetExitCode, 0);
    assert.equal(gt.goTestRaceExitCode, 0);
    assert.equal(gt.raceDetectorEnabled, true);
    assert.equal(gt.dataRaceDetected, false);
    assert.equal(gt.packagePassed, true);
    assert.deepStrictEqual(gt.packagePassedNamesSorted, [
        'codenavi.dev/workers/go-runner/internal/algorithm',
        'codenavi.dev/workers/go-runner/internal/patterns',
        'codenavi.dev/workers/go-runner/internal/sysdesign',
    ]);
    assert.deepStrictEqual(gt.packageFailedNamesSorted, []);
    // 50 top-level passes plus t.Run subtest passes across the algorithm,
    // patterns and sysdesign packages (hardening + Phase 2/16 suites included).
    assert.equal(gt.passActions, 57);
    assert.equal(gt.failActions, 0);
    assert.equal(gt.skipActions, 0);
    assert.equal(gt.topLevelTestsPassedCount, 50);
    assert.equal(gt.topLevelTestsFailedCount, 0);
    assert.equal(gt.topLevelTestsSkippedCount, 0);
    assert.deepStrictEqual(gt.topLevelTestNamesSorted, EXPECTED_TOP_LEVEL_TESTS);
    assert.deepStrictEqual(gt.topLevelFailedNamesSorted, []);
    assert.deepStrictEqual(gt.topLevelSkippedNamesSorted, []);
    assert.equal(gt.expectedTopLevelTestsPresent, true);
    assert.equal(gt.summaryOutputsCollected, 3);
    assert.equal(gt.tempSummaryDirCleaned, true);
});

test('Algorithm Go runner executes real cpp/python/javascript runs, comparators and verdict failures', () => {
    const algo = liveEvidence.algorithm;
    assert.equal(algo.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.deepStrictEqual(algo.supportedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.deepStrictEqual(algo.comparatorsSorted, ['bag', 'exact', 'numeric', 'tokens']);
    assert.deepStrictEqual(algo.executedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.equal(algo.caseCount, 16);
    assert.equal(algo.allCleanupConfirmed, true);
    assert.equal(algo.allWorkspacesRemoved, true);
    assert.equal(algo.pycFileCount, 0);
    assert.equal(algo.unknownRuntimeRejected, true);
    assert.equal(algo.invalidRuntimeRejected, true);
    assert.equal(algo.invalidComparatorRejected, true);

    const cases = byName(algo.cases);
    assert.equal(cases.size, 16);
    for (const name of ['cpp_ac', 'python_ac', 'javascript_ac']) {
        const c = cases.get(name);
        assert.equal(c.verdict, 'AC', `${name} real AC`);
        assert.equal(c.reasonCode, 'ALL_TESTS_MATCH');
        assert.equal(c.passed, 4);
        assert.equal(c.total, 4);
        assert.deepStrictEqual(c.caseVerdicts, ['AC', 'AC', 'AC', 'AC']);
        assert.deepStrictEqual(c.caseReasons, ['MATCH', 'MATCH', 'MATCH', 'MATCH']);
        assert.equal(c.runAttempted, true);
        assert.equal(c.cleanupConfirmed, true);
        assert.equal(c.workspaceRemoved, true);
        assert.equal(c.pycFileCount, 0);
        assert.equal(c.actualBoundedSample[0].trim(), '13');
    }
    assert.equal(cases.get('cpp_ac').compileAttempted, true);
    assert.equal(cases.get('cpp_ac').syntaxChecked, false);
    assert.equal(cases.get('python_ac').compileAttempted, false);
    assert.equal(cases.get('python_ac').syntaxChecked, true);
    assert.equal(cases.get('javascript_ac').syntaxChecked, true);

    const wa = cases.get('python_wa_token_mismatch');
    assert.equal(wa.verdict, 'WA');
    assert.equal(wa.reasonCode, 'TOKEN_MISMATCH');
    assert.deepStrictEqual(wa.caseVerdicts, ['WA']);
    assert.deepStrictEqual(wa.actualBoundedSample.map((s) => s.replace(/\r\n/g, '\n')), ['12\n']);
    assert.equal(cases.get('javascript_wa_token_count').verdict, 'WA');
    assert.equal(cases.get('javascript_wa_token_count').reasonCode, 'TOKEN_COUNT_MISMATCH');
    assert.equal(cases.get('python_exact_mismatch').verdict, 'WA');
    assert.equal(cases.get('python_exact_mismatch').reasonCode, 'TEXT_MISMATCH');
    assert.equal(cases.get('python_exact_match').verdict, 'AC');
    assert.equal(cases.get('python_numeric_within').verdict, 'AC');
    assert.equal(cases.get('python_numeric_outside').verdict, 'WA');
    assert.equal(cases.get('python_numeric_outside').reasonCode, 'TOKEN_MISMATCH');
    assert.equal(cases.get('python_bag_unordered').verdict, 'AC');

    const cppCE = cases.get('cpp_ce');
    assert.equal(cppCE.verdict, 'CE');
    assert.equal(cppCE.reasonCode, 'COMPILE_ERROR');
    assert.equal(cppCE.compileAttempted, true);
    assert.equal(cppCE.runAttempted, false);
    for (const name of ['python_ce', 'javascript_ce']) {
        const c = cases.get(name);
        assert.equal(c.verdict, 'CE');
        assert.equal(c.reasonCode, 'COMPILE_ERROR');
        assert.equal(c.syntaxChecked, true);
        assert.equal(c.runAttempted, false);
    }
    const re = cases.get('python_re');
    assert.equal(re.verdict, 'RE');
    assert.equal(re.reasonCode, 'RUNTIME_ERROR');
    assert.deepStrictEqual(re.caseExitCodes, [3]);
    const tle = cases.get('python_tle');
    assert.equal(tle.verdict, 'TLE');
    assert.equal(tle.reasonCode, 'TIME_LIMIT_EXCEEDED');
    assert.deepStrictEqual(tle.caseTimedOut, [true]);
    const ole = cases.get('python_ole');
    assert.equal(ole.verdict, 'OLE');
    assert.equal(ole.reasonCode, 'OUTPUT_LIMIT_EXCEEDED');
    assert.deepStrictEqual(ole.caseOutputLimitExceeded, [true]);
});

test('Design Patterns Go runner is Go-native for structure/harness/verdict, runs real cpp/python/javascript cases and accepts java as the fourth executable runtime', () => {
    const pat = liveEvidence.patterns;
    assert.equal(pat.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(pat.problemSlug, '01-factory-method-logistics');
    assert.equal(pat.patternId, 'factory-method-logistics');
    assert.equal(pat.structuralRulesCount, 4);
    // The summary enumerates the seven case-driven runs only; the java reference
    // run is exercised outside that case list by the Go test itself.
    assert.deepStrictEqual(pat.supportedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.deepStrictEqual(pat.executedRuntimesSorted, ['cpp', 'javascript', 'python']);
    assert.deepStrictEqual(pat.goNativeParts, [
        'structural-analyzer-strip-mask-symbols-rules-metrics',
        'driver-harness-builder-python-javascript-cpp',
        'nonce-protocol-parser-phase-verdict',
        'verdict-phase-count-and-workspace-cleanup',
    ]);
    assert.deepStrictEqual(pat.delegatedParts, ['learner-and-driver-execution-via-host-g++-python--B--I-node']);
    assert.equal(pat.caseCount, 7);
    assert.equal(pat.allCleanupConfirmed, true);
    assert.equal(pat.allWorkspacesRemoved, true);
    assert.equal(pat.pycFileCount, 0);
    // Java as the fourth runtime (V3-P1-T03): the flag is only true when the
    // runner rejected java with ErrUnsupportedRuntime. The Go test fatals unless
    // java reaches AC and cleans up, so false is a positive execution claim; the
    // zero-skip pin additionally proves the algorithm java suite (which self-
    // skips without a JDK) did not skip on this host.
    assert.equal(pat.javaRuntimeRejected, false);
    assert.equal(liveEvidence.goTest.skipActions, 0);
    assert.equal(liveEvidence.goTest.topLevelTestsSkippedCount, 0);

    const cases = byName(pat.cases);
    for (const name of ['python_reference_ac', 'javascript_reference_ac', 'cpp_reference_ac']) {
        const c = cases.get(name);
        assert.equal(c.verdict, 'AC', name);
        assert.equal(c.reasonCode, 'ALL_PATTERN_CHECKS_PASSED');
        assert.equal(c.passed, 7);
        assert.equal(c.total, 7);
        assert.equal(c.structuralPassed, true);
        assert.equal(c.structuralPassedCount, 4);
        assert.equal(c.structuralTotalCount, 4);
        assert.deepStrictEqual(c.structuralChecks.map((x) => x.ruleId), [
            'declare-factory-method-types',
            'no-type-switch-in-creator',
            'no-concrete-transport-in-creator',
            'creator-delegates-to-transport',
        ]);
        assert.ok(c.structuralChecks.every((x) => x.passed));
        assert.deepStrictEqual(c.phaseA, { passed: true, passedCount: 3, totalCount: 3 });
        assert.deepStrictEqual(c.phaseB, { passed: true, passedCount: 2, totalCount: 2 });
        assert.deepStrictEqual(c.phaseC, { passed: true, passedCount: 2, totalCount: 2 });
        assert.equal(c.compileAttempted, true);
        assert.equal(c.runAttempted, true);
        assert.equal(c.pycFileCount, 0);
    }

    const mutant = cases.get('python_structural_mutant_negative');
    assert.equal(mutant.verdict, 'WA');
    assert.equal(mutant.reasonCode, 'ANTI_PATTERN_TYPE_SWITCH_DETECTED');
    assert.equal(mutant.passed, 2);
    assert.equal(mutant.total, 7);
    assert.equal(mutant.structuralPassed, false);
    assert.equal(mutant.structuralPassedCount, 2);
    assert.equal(mutant.structuralTotalCount, 4);
    assert.equal(mutant.structuralChecks[0].passed, true);
    assert.equal(mutant.structuralChecks[1].passed, false);
    assert.equal(mutant.structuralChecks[1].reasonCode, 'ANTI_PATTERN_TYPE_SWITCH_DETECTED');
    assert.equal(mutant.structuralChecks[2].passed, false);
    assert.equal(mutant.structuralChecks[2].reasonCode, 'TIGHT_CONCRETE_COUPLING');
    assert.equal(mutant.compileAttempted, false);
    assert.equal(mutant.runAttempted, false);
    assert.deepStrictEqual(mutant.phaseA, { passed: false, passedCount: 0, totalCount: 3, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' });
    assert.deepStrictEqual(mutant.phaseB, { passed: false, passedCount: 0, totalCount: 2, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' });
    assert.deepStrictEqual(mutant.phaseC, { passed: false, passedCount: 0, totalCount: 2, reasonCode: 'SKIPPED_STRUCTURAL_FAIL' });

    const jsMutant = cases.get('javascript_structural_mutant_negative');
    assert.equal(jsMutant.verdict, 'WA');
    assert.equal(jsMutant.structuralPassed, false);
    assert.equal(jsMutant.runAttempted, false);
    assert.equal(jsMutant.phaseA.reasonCode, 'SKIPPED_STRUCTURAL_FAIL');

    const behavior = cases.get('python_behavior_negative_wrong_road_cost');
    assert.equal(behavior.verdict, 'WA');
    assert.equal(behavior.reasonCode, 'FUNCTIONAL_PARITY_FAILED');
    assert.equal(behavior.passed, 4);
    assert.equal(behavior.total, 7);
    assert.equal(behavior.structuralPassedCount, 4);
    assert.equal(behavior.runAttempted, true);
    assert.deepStrictEqual(behavior.phaseA, { passed: false, passedCount: 2, totalCount: 3, reasonCode: 'FUNCTIONAL_PARITY_FAILED' });
    assert.deepStrictEqual(behavior.phaseB, { passed: false, passedCount: 0, totalCount: 2, reasonCode: 'SKIPPED_PHASE_A_FAILED' });
    assert.deepStrictEqual(behavior.phaseC, { passed: false, passedCount: 0, totalCount: 2, reasonCode: 'SKIPPED_PHASE_A_FAILED' });

    const compileError = cases.get('python_compile_error_negative');
    assert.equal(compileError.verdict, 'CE');
    assert.equal(compileError.reasonCode, 'COMPILE_ERROR');
    assert.equal(compileError.passed, 4);
    assert.equal(compileError.total, 7);
    assert.equal(compileError.structuralPassed, true);
    assert.equal(compileError.runAttempted, false);
    assert.equal(compileError.phaseA.reasonCode, 'SKIPPED_COMPILE_ERROR');
    assert.equal(compileError.phaseB.reasonCode, 'SKIPPED_COMPILE_ERROR');
    assert.equal(compileError.phaseC.reasonCode, 'SKIPPED_COMPILE_ERROR');
});

test('System Design Go simulator matches the clean TypeScript reference on scenario 01 and detects negative topologies', () => {
    const sys = liveEvidence.sysdesign;
    assert.equal(sys.scenarioSlug, '01-viral-blog-launch');
    assert.equal(sys.portedComponentCount, 17);
    assert.deepStrictEqual(sys.portedComponentTypesSorted, [
        'api_gateway', 'app_server', 'client_ingress', 'dns_cdn', 'guardrail_waf',
        'llm_router', 'load_balancer', 'message_queue', 'object_storage', 'pgbouncer_pooler',
        'primary_db', 'read_replica', 'redis_cache', 'search_index', 'sharded_db',
        'vector_db', 'worker_pool',
    ]);
    assert.equal(sys.caseCount, 9);
    assert.equal(sys.referenceMatchesGolden, true);
    assert.equal(sys.starterMatchesGolden, true);
    assert.equal(sys.mutantsMatchGolden, true);
    assert.equal(sys.missingIngressRejected, true);
    assert.equal(sys.disallowedComponentRejected, true);
    assert.equal(sys.overloadNegativeDetected, true);

    const cases = byName(sys.cases);
    const reference = cases.get('reference_submit');
    assert.equal(reference.verdict, 'AC');
    assert.equal(reference.reasonCode, 'SLO_AND_BUDGET_MET');
    assert.equal(reference.stars, 3);
    assert.equal(reference.monthlyCostUsd, 253);
    assert.equal(reference.sloMet, true);
    assert.equal(reference.passed, 2);
    assert.equal(reference.total, 2);
    assert.equal(reference.systemDesignPreview.summary.p95LatencyMs, 37.622);
    assert.equal(reference.systemDesignPreview.nodeLoad.length, 6);
    assert.equal(reference.systemDesignPreview.nodeLoad.filter((n) => n.overloaded).length, 0);
    assert.equal(reference.systemDesignPreview.bottleneckNodeId, 'db');
    assert.equal(reference.crashes.length, 0);

    const starter = cases.get('starter_submit');
    assert.equal(starter.verdict, 'WA');
    assert.equal(starter.reasonCode, 'ORIGIN_BANDWIDTH_EXHAUSTED');
    assert.equal(starter.stars, 0);
    assert.equal(starter.monthlyCostUsd, 70);
    assert.equal(starter.systemDesignPreview.nodeLoad.length, 3);
    assert.equal(starter.systemDesignPreview.nodeLoad.filter((n) => n.overloaded).length, 1);
    assert.equal(starter.crashes[0].reasonCode, 'ORIGIN_BANDWIDTH_EXHAUSTED');
    assert.equal(starter.crashes[0].nodeId, 'app');
    assert.equal(starter.crashes[0].metric, 720);
    assert.equal(starter.crashes[0].threshold, 0);

    const missing = cases.get('negative_missing_ingress');
    assert.equal(missing.verdict, 'CE');
    assert.equal(missing.reasonCode, 'MISSING_INGRESS');
    assert.equal(missing.crashes.length, 1);
    assert.equal(missing.crashes[0].nodeId, null);

    const overload = cases.get('negative_overload_undersized_app_and_db');
    assert.equal(overload.verdict, 'WA');
    assert.equal(overload.sloMet, false);
    assert.ok(overload.systemDesignPreview.nodeLoad.some((n) => n.overloaded));

    // Live cross-check against the clean TypeScript reference simulator.
    const problem = JSON.parse(fs.readFileSync(path.join(rootDir, 'content', 'problems', 'system-design', '01-viral-blog-launch', 'problem.json'), 'utf8'));
    const spec = problem.systemDesign;
    const ref = problem.referenceSolutions.sysdesign_sim;
    const starterTopo = problem.starterCode.sysdesign_sim;
    const mutants = problem.mutantSolutions.sysdesign_sim;
    const topologies = {
        reference_submit: [ref, 'submit'],
        reference_run_public_only: [ref, 'run'],
        starter_submit: [starterTopo, 'submit'],
        mutant0_no_cdn_cache: [mutants[0], 'submit'],
        mutant1_cdn_without_read_cache: [mutants[1], 'submit'],
        mutant2_overprovisioned_budget: [mutants[2], 'submit'],
        negative_missing_ingress: ['{"nodes":[{"id":"app","type":"app_server","tier":"t1_starter","replicas":1},{"id":"db","type":"primary_db","tier":"t1_starter","replicas":1}],"edges":[{"from":"app","to":"db"}]}', 'submit'],
        negative_disallowed_component: [ref.replace('"type": "dns_cdn"', '"type": "guardrail_waf"'), 'submit'],
        negative_overload_undersized_app_and_db: ['{"nodes":[{"id":"ingress","type":"client_ingress"},{"id":"cdn","type":"dns_cdn","tier":"t1_starter","replicas":1,"config":{"staticOffloadRatio":0.9}},{"id":"lb","type":"load_balancer","tier":"t1_starter","replicas":1},{"id":"app","type":"app_server","tier":"t1_starter","replicas":1,"config":{"dbPoolSize":20}},{"id":"cache","type":"redis_cache","tier":"t1_starter","replicas":1,"config":{"ttlSeconds":120,"singleflightLock":true}},{"id":"db","type":"primary_db","tier":"t1_starter","replicas":1}],"edges":[{"from":"ingress","to":"cdn"},{"from":"cdn","to":"lb"},{"from":"lb","to":"app"},{"from":"app","to":"cache"},{"from":"app","to":"db"}]}', 'submit'],
    };
    for (const sc of sys.cases) {
        const [topology, purpose] = topologies[sc.name];
        const ts = JSON.parse(JSON.stringify(simulateArchitecture(spec, topology, { purpose })));
        assert.equal(sc.verdict, ts.verdict, `${sc.name} verdict`);
        assert.equal(sc.reasonCode, ts.reasonCode, `${sc.name} reasonCode`);
        assert.equal(sc.stars, ts.stars, `${sc.name} stars`);
        assert.equal(sc.monthlyCostUsd, ts.monthlyCostUsd, `${sc.name} monthlyCostUsd`);
        assert.equal(sc.inferenceCostUsd, ts.inferenceCostUsd, `${sc.name} inferenceCostUsd`);
        assert.equal(sc.infrastructureCostUsd, ts.infrastructureCostUsd, `${sc.name} infrastructureCostUsd`);
        assert.equal(sc.sloMet, ts.sloMet, `${sc.name} sloMet`);
        assert.equal(sc.passed, ts.passed, `${sc.name} passed`);
        assert.equal(sc.total, ts.total, `${sc.name} total`);
        assert.equal(sc.timeMs, ts.timeMs, `${sc.name} timeMs`);
        assert.equal(sc.memoryKiB, ts.memoryKiB, `${sc.name} memoryKiB`);
        assert.deepStrictEqual(sc.systemDesignPreview.summary, ts.systemDesignPreview.summary, `${sc.name} summary`);
        assert.deepStrictEqual(sc.systemDesignPreview.nodeLoad ?? [], ts.systemDesignPreview.nodeLoad ?? [], `${sc.name} nodeLoad`);
        assert.deepStrictEqual(sc.systemDesignPreview.waves, ts.systemDesignPreview.waves, `${sc.name} waves`);
        assert.equal(sc.systemDesignPreview.bottleneckNodeId ?? null, ts.systemDesignPreview.bottleneckNodeId ?? null, `${sc.name} bottleneckNodeId`);
        assert.deepStrictEqual(sc.crashes, ts.crashReport.crashes, `${sc.name} crashes`);
        assert.deepStrictEqual(sc.nodeStats, ts.crashReport.nodeStats, `${sc.name} nodeStats`);
    }
});

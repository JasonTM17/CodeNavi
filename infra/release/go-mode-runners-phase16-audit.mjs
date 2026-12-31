#!/usr/bin/env node
/**
 * Phase 16 item 1 audit: Go-native mode runners for Algorithm, Design Patterns
 * and the System Design simulator.
 *
 * Runs `go vet` and ONE `go test -race -count=1 -json` over the three new
 * packages under `workers/go-runner` (cwd workers/go-runner, timeout 180000),
 * reads deterministic per-mode summaries written by Go tests into a temporary
 * directory via CODENAVI_P16M_SUMMARY_DIR (removed in finally), and writes
 * canonical LF JSON evidence with counts, verdicts, booleans, runtime names and
 * expected outputs only: no wall ms, random temp paths, ports or timestamps.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/go-mode-runners-phase16-audit.mjs [--out <dir>]
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'go-mode-runners-phase16-evidence-v1.json';
export const EVIDENCE_REL = `infra/release/${EVIDENCE_FILENAME}`;
export const SCHEMA_VERSION = 'go-mode-runners-phase16-evidence-v1';
export const SCOPE_LABEL = 'windows-host-real-os-processes-go-runners-algorithm-patterns-sysdesign-no-cgroup-isolation';
export const ITEM_TEXT = 'Dựng Go runner cho Algorithm, Patterns và simulator System Design.';

export const GO_VET_ARGS = ['vet', './internal/algorithm/...', './internal/patterns/...', './internal/sysdesign/...'];
export const GO_TEST_ARGS = ['test', '-race', '-count=1', '-json', './internal/algorithm/...', './internal/patterns/...', './internal/sysdesign/...'];
/**
 * Every top-level test that must pass inside the three audited packages, so the
 * canonical evidence fingerprints the whole surface instead of only the four
 * Phase 16 / Phase 52 entry points. The Java runtime tests (V3-P1-T03, Java as
 * the fourth approved language runtime) skip themselves when the host has no
 * JDK, which is why the evidence also pins zero skipped tests.
 */
export const EXPECTED_TOP_LEVEL_TESTS = [
    'TestAlgorithmBackgroundChildHoldingStdoutIsProcessLeak',
    'TestAlgorithmLearnerChildEnvScrubsWorkerToken',
    'TestAlgorithmStdinStdoutCppReferenceSolutionsStillPass',
    'TestAllDesignPatternCppReferenceSolutionsCompileAndPass',
    'TestC02ConfigCapsBoundaries',
    'TestC02FallbackRequiresSeparatelyPaidStandby',
    'TestC02GraphInvariantsEdgeOrderAppServerDurableRoute',
    'TestC02PublishedSystemDesignProblemsRejectNoDatabaseAttacks',
    'TestC05ParityGatewayShedAndLoadBalancerPeakRps',
    'TestC15DispatchRejectsFStringTemplateMultilineAndAliasing',
    'TestC15JavaNestedAbstractAndEncapsulationParity',
    'TestC15LexerPreservesFStringAndTemplateInterpolations',
    'TestC15PublishedReferenceStructuresStillPass',
    'TestC16AlgorithmIsolatesTestcaseDirsAndHarnessLock',
    'TestC16LogsAreBoundedWhenStructuredTamperFails',
    'TestC25aJavaCodecPreservesNegativeZeroToken',
    'TestC25bMemoryEventsOOMKillDrivesMLE',
    'TestC25bSpoofedStderrDoesNotProduceMLE',
    'TestC25bStructuredContractLimitsAndCustomRunSync',
    'TestC25bVerboseCompileStderrTruncatesInsteadOfOLE',
    'TestC25cJavaAssertEqIsStrictStructuralEquality',
    'TestC25cJavaScriptAssertEqIsStrictStructuralEquality',
    'TestC25cZeroRpsWaveDoesNotInventDeliveredThroughput',
    'TestCppBitsStdcppInReferenceSourceIsNormalizedToStdHeaders',
    'TestCppCompileStderrFilterOnlyKeepsLearnerSourceLines',
    'TestCppCompileUsesHardeningFlagsAndFiltersDiagnostics',
    'TestCppIncludeAndInjectionAttacksAreRejectedBeforeCompile',
    'TestCppTemplateBombFailsClosedWithinBudget',
    'TestCustomRunStderrDoesNotLeakHostPaths',
    'TestJavaPatternRuntimeRealRuns',
    'TestJavaRunFlagsAreSharedAndImmutable',
    'TestJavaRuntimeRealRunsAndMemoryVerdict',
    'TestPYCScanIsScopedToTheAttemptWorkspace',
    'TestParentDeadlineSurfacesTheSandboxTimeout',
    'TestPatternParentDeadlineSurfacesTheSandboxTimeout',
    'TestPatternsBackgroundChildHoldingStdoutIsProcessLeak',
    'TestPatternsBackgroundChildHoldingTraceSocketDoesNotStall',
    'TestPatternsCppAdditionalAllowedStlHeaderResolves',
    'TestPatternsCppIncludeAndInjectionAttacksAreRejected',
    'TestPatternsCppMacroBypassIsRejected',
    'TestPatternsLearnerChildEnvScrubsWorkerToken',
    'TestPatternsTraceHelper',
    'TestPhase16AlgorithmRunnerRealRuns',
    'TestPhase16PatternsRunnerRealRuns',
    'TestPhase16SysdesignSimulatorCleanScenarioParityAndNegatives',
    'TestPhase52SysdesignAllPublishedProblemsParity',
    'TestRequireJavaToolchainFailsClosedWithoutTheJDK',
    'TestStructuredCppHostIncludeAttackRejected',
    'TestTranslateApprovedArgvAllowlist',
    'TestTypedHarness',
].sort();

export const BOUNDARIES = {
    springLive: 'NOT_RUN_SPRING_LIVE',
    externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
    sandboxIsolation: 'NOT_RUN_EXTERNAL_SANDBOX',
    javaRuntimeExecution: 'NOT_RUN',
    g6Certification: 'NOT_RUN',
    githubActionsCi: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    productionMongo: 'NOT_RUN',
    forbiddenPort8888Used: false,
    untrackedAppsServerTouched: false,
};

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function readLf(absPath) {
    return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
}

export function childEnv(rootDir, extra = {}) {
    const env = { ...process.env };
    const pathValue = process.env.Path ?? process.env.PATH ?? process.env.path ?? '';
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
    }
    env[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValue;
    delete env.NODE_TEST_CONTEXT;
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONUTF8 = '1';
    for (const [key, value] of Object.entries(extra)) env[key] = value;
    return env;
}

function runCmd(cmd, args, cwd, timeoutMs, rootDir, extraEnv = {}) {
    const r = spawnSync(cmd, args, {
        cwd,
        env: childEnv(rootDir, extraEnv),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) {
        throw new Error(`${cmd} ${args.join(' ')} failed to run: ${r.error.message}\n${r.stderr || ''}`);
    }
    if (r.status === null) {
        throw new Error(`${cmd} ${args.join(' ')} terminated without exit status (timeout ${timeoutMs}ms)\n${r.stderr || ''}`);
    }
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function parseGoTestJson(stdout) {
    const packagePassed = new Set();
    const packageFailed = new Set();
    const topPassed = new Set();
    const topFailed = new Set();
    const topSkipped = new Set();
    let passActions = 0;
    let failActions = 0;
    let skipActions = 0;
    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let ev;
        try {
            ev = JSON.parse(trimmed);
        } catch {
            continue;
        }
        if (!ev.Test) {
            if (ev.Package && ev.Action === 'pass') packagePassed.add(ev.Package);
            if (ev.Package && ev.Action === 'fail') packageFailed.add(ev.Package);
            if (ev.Package && ev.Action === 'skip') packageFailed.add(`${ev.Package} (package-skipped)`);
            continue;
        }
        if (ev.Action === 'pass') {
            passActions++;
            if (!ev.Test.includes('/')) topPassed.add(ev.Test);
        } else if (ev.Action === 'fail') {
            failActions++;
            if (!ev.Test.includes('/')) topFailed.add(ev.Test);
        } else if (ev.Action === 'skip') {
            skipActions++;
            if (!ev.Test.includes('/')) topSkipped.add(ev.Test);
        }
    }
    for (const name of topFailed) topPassed.delete(name);
    for (const name of topSkipped) topPassed.delete(name);
    const sorted = (set) => [...set].sort();
    return {
        packagePassed: packagePassed.size === 3 && packageFailed.size === 0,
        packagePassedNamesSorted: sorted(packagePassed),
        packageFailedNamesSorted: sorted(packageFailed),
        passActions,
        failActions,
        skipActions,
        topLevelTestsPassedCount: topPassed.size,
        topLevelTestsFailedCount: topFailed.size,
        topLevelTestsSkippedCount: topSkipped.size,
        topLevelTestNamesSorted: sorted(topPassed),
        topLevelFailedNamesSorted: sorted(topFailed),
        topLevelSkippedNamesSorted: sorted(topSkipped),
    };
}

function readSummary(summaryDir, name) {
    const p = join(summaryDir, `${name}.json`);
    if (!existsSync(p)) throw new Error(`Go test did not write ${name}.json into CODENAVI_P16M_SUMMARY_DIR`);
    return JSON.parse(readLf(p));
}

export async function runAudit({ rootDir = DEFAULT_ROOT } = {}) {
    const root = resolve(rootDir);
    const goDir = join(root, 'workers', 'go-runner');
    const goModPath = join(goDir, 'go.mod');
    if (!existsSync(goModPath)) throw new Error(`missing go.mod: ${goModPath}`);

    const goBin = process.env.CODENAVI_GO_BIN || 'go';
    const goTmp = mkdtempSync(join(os.tmpdir(), 'codenavi-p16m-go-'));
    const summaryDir = join(goTmp, 'summary');
    mkdirSync(summaryDir, { recursive: true });
    let tempCleaned = false;
    try {
        const vet = runCmd(goBin, GO_VET_ARGS, goDir, 120000, root);
        if (vet.status !== 0) {
            throw new Error(`go vet failed (exit ${vet.status}): ${vet.stderr.slice(0, 1200)}`);
        }
        const test = runCmd(goBin, GO_TEST_ARGS, goDir, 180000, root, {
            CODENAVI_P16M_SUMMARY_DIR: summaryDir,
        });
        const parsed = parseGoTestJson(test.stdout);
        const dataRaceDetected = /DATA RACE/.test(`${test.stdout}\n${test.stderr}`);
        const expectedPresent = EXPECTED_TOP_LEVEL_TESTS.every((name) => parsed.topLevelTestNamesSorted.includes(name));
        const algorithm = readSummary(summaryDir, 'algorithm');
        const patterns = readSummary(summaryDir, 'patterns');
        const sysdesign = readSummary(summaryDir, 'sysdesign');

        const goTest = {
            goVetCommand: ['go', ...GO_VET_ARGS],
            goTestRaceCommand: ['go', ...GO_TEST_ARGS],
            goVetExitCode: vet.status,
            goTestRaceExitCode: test.status,
            raceDetectorEnabled: true,
            dataRaceDetected,
            packagePassed: parsed.packagePassed,
            packagePassedNamesSorted: parsed.packagePassedNamesSorted,
            packageFailedNamesSorted: parsed.packageFailedNamesSorted,
            passActions: parsed.passActions,
            failActions: parsed.failActions,
            skipActions: parsed.skipActions,
            topLevelTestsPassedCount: parsed.topLevelTestsPassedCount,
            topLevelTestsFailedCount: parsed.topLevelTestsFailedCount,
            topLevelTestsSkippedCount: parsed.topLevelTestsSkippedCount,
            topLevelTestNamesSorted: parsed.topLevelTestNamesSorted,
            topLevelFailedNamesSorted: parsed.topLevelFailedNamesSorted,
            topLevelSkippedNamesSorted: parsed.topLevelSkippedNamesSorted,
            expectedTopLevelTestNamesSorted: EXPECTED_TOP_LEVEL_TESTS,
            expectedTopLevelTestsPresent: expectedPresent,
            summaryOutputsCollected: 3,
            tempSummaryDirCleaned: false,
        };

        rmSync(goTmp, { recursive: true, force: true });
        tempCleaned = !existsSync(goTmp);
        goTest.tempSummaryDirCleaned = tempCleaned;

        return canonicalize({
            schemaVersion: SCHEMA_VERSION,
            evidenceClass: 'phase16-go-mode-runners-algorithm-patterns-sysdesign-host-real-runs',
            scopeLabel: SCOPE_LABEL,
            itemText: ITEM_TEXT,
            goTest,
            algorithm,
            patterns,
            sysdesign,
            boundaries: BOUNDARIES,
        });
    } finally {
        rmSync(goTmp, { recursive: true, force: true });
    }
}

function isMainModule() {
    if (!process.argv[1]) return false;
    try {
        return resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();
    } catch {
        return false;
    }
}

if (isMainModule()) {
    const args = process.argv.slice(2);
    let outDir = join(DEFAULT_ROOT, 'infra', 'release');
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) {
            outDir = resolve(args[++i]);
        }
    }
    mkdirSync(outDir, { recursive: true });
    const evidence = await runAudit({ rootDir: DEFAULT_ROOT });
    const outPath = join(outDir, EVIDENCE_FILENAME);
    writeFileSync(outPath, canonicalJson(evidence), 'utf8');
    process.stdout.write(`${EVIDENCE_FILENAME} written\n`);
}

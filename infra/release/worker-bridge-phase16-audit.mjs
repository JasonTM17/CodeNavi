#!/usr/bin/env node
/**
 * Phase 16 item 4 audit: job ticket -> approved execution config -> lease-bound
 * real OS process lifecycle -> ResultEnvelopeV1 report -> broker settle/replay
 * -> independent cleanup confirmation + cleanup fault quarantine.
 *
 * Runs go vet and ONE go test -race -count=1 -json ./internal/workerbridge/...
 * in the clean root workers/go-runner directory, reads the deterministic Go
 * summary via temp CODENAVI_P16B_SUMMARY_OUT (cleaned in finally), and writes
 * canonical LF JSON evidence (no wall ms, random ports, tokens or host paths).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/worker-bridge-phase16-evidence-v1.json';

const EXPECTED_PHASE16B_GO_TESTS = [
    'TestPhase16BridgeAuditApprovedConfigLeaseReportCleanup',
    'TestPhase16BridgeDeterministicSummary',
];

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

function readLf(absPath) {
    return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
}

function childEnv(extra = {}) {
    const env = { ...process.env, ...extra };
    delete env.NODE_TEST_CONTEXT;
    env.PYTHONDONTWRITEBYTECODE = '1';
    return env;
}

function runCmd(cmd, args, cwd, timeoutMs, extraEnv = {}) {
    const r = spawnSync(cmd, args, {
        cwd,
        env: childEnv(extraEnv),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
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

function parseGoTestJson(stdout) {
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
    return {
        packagePassed: packagePassed.size > 0 && packageFailed.size === 0,
        packagePassedNamesSorted: [...packagePassed].sort(),
        packageFailedNamesSorted: [...packageFailed].sort(),
        passActions,
        failActions,
        skipActions,
        topLevelPassedNamesSorted: [...topPassed].sort(),
        topLevelFailedNamesSorted: [...topFailed].sort(),
        topLevelSkippedNamesSorted: [...topSkipped].sort(),
    };
}

export async function runAudit({ rootDir = ROOT } = {}) {
    const root = resolve(rootDir);
    const goDir = join(root, 'workers', 'go-runner');
    const goModPath = join(goDir, 'go.mod');
    if (!existsSync(goModPath)) throw new Error(`missing go.mod: ${goModPath}`);

    const goBin = process.env.CODENAVI_GO_BIN || 'go';
    const goTmp = mkdtempSync(join(os.tmpdir(), 'codenavi-p16b-go-'));
    let goTestInfo;
    let summary;
    try {
        const summaryOut = join(goTmp, 'go-summary.json');
        const vetArgs = ['vet', '-tags=audit', './internal/audit/workerbridge/...', './internal/workerbridge/...'];
        const testArgs = ['test', '-tags=audit', '-race', '-count=1', '-json', './internal/audit/workerbridge/...'];
        const vet = runCmd(goBin, vetArgs, goDir, 120000);
        if (vet.status !== 0) {
            throw new Error(`go vet failed (exit ${vet.status}): ${vet.stderr.slice(0, 1200)}`);
        }
        const test = runCmd(
            goBin,
            testArgs,
            goDir,
            180000,
            { CODENAVI_P16B_SUMMARY_OUT: summaryOut },
        );
        if (!existsSync(summaryOut)) {
            throw new Error(`go test did not write CODENAVI_P16B_SUMMARY_OUT (exit ${test.status}): ${test.stderr.slice(0, 1200)}`);
        }
        summary = JSON.parse(readLf(summaryOut));
        const parsed = parseGoTestJson(test.stdout);
        const dataRaceDetected = /DATA RACE/.test(test.stdout + '\n' + test.stderr);
        const expectedPresent = EXPECTED_PHASE16B_GO_TESTS.every((name) => parsed.topLevelPassedNamesSorted.includes(name));
        goTestInfo = {
            goVetCommand: ['go', ...vetArgs],
            goTestRaceCommand: ['go', ...testArgs],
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
            topLevelTestsPassedCount: parsed.topLevelPassedNamesSorted.length,
            topLevelTestsFailedCount: parsed.topLevelFailedNamesSorted.length,
            topLevelTestsSkippedCount: parsed.topLevelSkippedNamesSorted.length,
            topLevelTestNamesSorted: parsed.topLevelPassedNamesSorted,
            expectedTopLevelTestNamesSorted: [...EXPECTED_PHASE16B_GO_TESTS].sort(),
            topLevelFailedNamesSorted: parsed.topLevelFailedNamesSorted,
            topLevelSkippedNamesSorted: parsed.topLevelSkippedNamesSorted,
            expectedTopLevelTestsPresent: expectedPresent,
        };
        if (
            test.status !== 0 ||
            !goTestInfo.packagePassed ||
            goTestInfo.dataRaceDetected ||
            goTestInfo.failActions !== 0 ||
            goTestInfo.skipActions !== 0 ||
            goTestInfo.topLevelTestsFailedCount !== 0 ||
            goTestInfo.topLevelTestsSkippedCount !== 0 ||
            !expectedPresent
        ) {
            throw new Error(
                `go test -race contract failed: ${JSON.stringify({
                    status: test.status,
                    dataRaceDetected,
                    packagePassed: goTestInfo.packagePassed,
                    passActions: goTestInfo.passActions,
                    failActions: goTestInfo.failActions,
                    skipActions: goTestInfo.skipActions,
                    topLevelTestNamesSorted: goTestInfo.topLevelTestNamesSorted,
                    expectedPresent,
                })}\n${test.stderr.slice(0, 1200)}`,
            );
        }
    } finally {
        rmSync(goTmp, { recursive: true, force: true, maxRetries: 3 });
    }

    return {
        schemaVersion: 1,
        evidenceClass: 'phase16-job-bridge-approved-config-lease-report-independent-cleanup',
        goTest: goTestInfo,
        bridgeSummary: summary,
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? resolve(process.argv[outIdx + 1]) : ROOT;
    const doc = await runAudit({ rootDir: ROOT });
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, canonicalJson(doc), 'utf8');
    console.log('WORKER_BRIDGE_PHASE16_WRITTEN', target);
    console.log(
        JSON.stringify(
            {
                goVetExitCode: doc.goTest.goVetExitCode,
                goTestRaceExitCode: doc.goTest.goTestRaceExitCode,
                passActions: doc.goTest.passActions,
                topLevelTestNamesSorted: doc.goTest.topLevelTestNamesSorted,
                executedCaseCount: doc.bridgeSummary.executions.executedCaseCount,
                independentCleanupConfirmed: doc.bridgeSummary.executions.allIndependentWorkspaceRemoved,
                cleanupFaultQuarantined: doc.bridgeSummary.cleanupFault.slotQuarantined,
            },
            null,
            2,
        ),
    );
}

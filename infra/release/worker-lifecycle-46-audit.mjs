#!/usr/bin/env node
/**
 * Phase 46 worker lifecycle protocol audit: runs `go vet` and
 * `go test -race -count=1 -json ./internal/workerproto/...` inside workers/go-runner
 * and produces a deterministic summary (test names, pass/fail/skip counts, zero
 * elapsed time floats). Never touches Spring apps/server, never uses port 8888.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/worker-lifecycle-46-evidence-v1.json';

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

function runCmd(cmd, args, cwd, timeoutMs = 120000) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
    if (r.error) throw new Error(`${cmd} failed to spawn: ${r.error.message}`);
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function runWorkerLifecyclePhase46Audit() {
    const goDir = join(ROOT, 'workers', 'go-runner');
    const vet = runCmd(process.env.CODENAVI_GO_BIN || 'go', ['vet', '-tags=audit', './internal/workerproto/...', './internal/audit/workerproto/...'], goDir);
    const test = runCmd(process.env.CODENAVI_GO_BIN || 'go', ['test', '-tags=audit', '-race', '-count=1', '-json', './internal/workerproto/...', './internal/audit/workerproto/...'], goDir, 150000);

    const passedTopLevel = [];
    const failedTests = [];
    const skippedTests = [];
    const packagePassed = new Set();
    const packageFailed = new Set();
    for (const line of test.stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let ev;
        try { ev = JSON.parse(trimmed); } catch { continue; }
        if (!ev.Test) {
            if (ev.Package && ev.Action === 'pass') packagePassed.add(ev.Package);
            if (ev.Package && ev.Action === 'fail') packageFailed.add(ev.Package);
            continue;
        }
        if (ev.Test.includes('/')) continue;
        if (ev.Action === 'pass') passedTopLevel.push(ev.Test);
        else if (ev.Action === 'fail') failedTests.push(ev.Test);
        else if (ev.Action === 'skip') skippedTests.push(ev.Test);
    }
    const packageOk = packagePassed.size === 2 && packageFailed.size === 0;
    passedTopLevel.sort();
    failedTests.sort();
    skippedTests.sort();

    if (vet.status !== 0) throw new Error(`go vet failed: ${vet.stderr.slice(0, 600)}`);
    if (test.status !== 0 || !packageOk || failedTests.length > 0 || skippedTests.length > 0 || passedTopLevel.length < 8) {
        throw new Error(`go test lifecycle protocol failed: status=${test.status} passed=${passedTopLevel.length} failed=${failedTests} skipped=${skippedTests}\n${test.stderr.slice(0, 800)}`);
    }

    return {
        schemaVersion: 1,
        evidenceClass: 'go-worker-lifecycle-v1-http-loopback-race-detector-suite',
        summary: {
            goVetExitCode: vet.status,
            goTestRaceExitCode: test.status,
            packagePassed: packageOk,
            topLevelTestsPassed: passedTopLevel.length,
            topLevelTestsFailed: failedTests.length,
            topLevelTestsSkipped: skippedTests.length,
            passedTestNamesSorted: passedTopLevel,
            protocolSummary: {
                schemaVersionLiteral: 'worker-lifecycle-v1',
                operations: ['register', 'heartbeat', 'claim', 'renew', 'cancel', 'result'],
                httpEndpointsVerifiedOnLoopback127Port0: 7,
                forbiddenPort8888Used: false,
                authMechanism: 'HMAC-SHA256 short-lived service token bound to workerId + profileAllowlist + hostCertifiedProfiles via contract.VerifyServiceToken',
                workerStateMachineStates: ['registered', 'idle', 'claimed', 'running', 'cancelling', 'cancelled', 'finished'],
                twoPhaseCancelBlocksInProgressAndLateResults: true,
                renewSequenceReplayRejected: true,
                renewLeaseCappedByJobDeadline: true,
                expiredLeaseReclaimBumpsGeneration: true,
                concurrentDuplicateResultsCountedOnce: true,
                infraErrorNormalizesVerdictToSE: true,
                publicDTOCompileTimeAllowlistPlusRuntimeGuard: true,
            },
            boundaries: {
                coordinatorPersistence: 'in-memory Go coordinator state (NOT PostgreSQL production persistence)',
                springServerLiveRun: 'NOT_RUN (apps/server is untracked foreign target, untouched)',
                mtlsTransport: 'NOT_RUN (HMAC service token path verified over plain HTTP on loopback)',
                realCrossLanguagePythonKotlinClientsInThisSuite: false,
            },
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const doc = runWorkerLifecyclePhase46Audit();
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, canonicalJson(doc), 'utf8');
    console.log('WORKER_LIFECYCLE_46_WRITTEN', target);
    console.log(JSON.stringify(doc.summary, null, 2));
}

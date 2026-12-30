import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..');

function runCmd(cmd, args, opts = {}) {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', ...(opts.env || {}) };
    if (process.platform === 'win32') {
        for (const k of Object.keys(env)) {
            if (k.toLowerCase() === 'path' && k !== 'Path') delete env[k];
        }
    }
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(cmd, args, {
        cwd: opts.cwd, env, encoding: 'utf8', timeout: opts.timeoutMs || 180000, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    });
    return {
        status: r.status === null ? -1 : r.status,
        stdout: r.stdout || '',
        stderr: r.stderr || '',
        error: r.error ? String(r.error.message || r.error) : null,
    };
}

function parseGoTestJSON(out) {
    const topPass = new Set();
    const topFail = new Set();
    const topSkip = new Set();
    let passActions = 0, failActions = 0, skipActions = 0;
    for (const line of out.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        let ev;
        try { ev = JSON.parse(t); } catch { continue; }
        if (!ev.Test) continue;
        if (ev.Action === 'pass') { passActions++; if (!ev.Test.includes('/')) topPass.add(ev.Test); }
        if (ev.Action === 'fail') { failActions++; if (!ev.Test.includes('/')) topFail.add(ev.Test); }
        if (ev.Action === 'skip') { skipActions++; if (!ev.Test.includes('/')) topSkip.add(ev.Test); }
    }
    for (const t of topFail) topPass.delete(t);
    for (const t of topSkip) topPass.delete(t);
    return {
        topLevelPassCount: topPass.size,
        topLevelFailCount: topFail.size,
        topLevelSkippedCount: topSkip.size,
        passActions, failActions, skipActions,
        passedTests: [...topPass].sort(),
    };
}

export function runAudit(options = {}) {
    const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
    const goDir = path.join(rootDir, 'workers', 'go-runner');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-p51-audit-'));
    try {
        const vet = runCmd('go', ['vet', '-tags=audit', './internal/recovery/...', './internal/audit/recovery/...'], { cwd: goDir, timeoutMs: 120000 });
        if (vet.status !== 0) throw new Error('go vet failed: ' + vet.stderr);
        const verRes = runCmd('go', ['version'], { cwd: goDir, timeoutMs: 30000 });
        const goVersion = verRes.stdout.trim().replace(/^go version go(\S+) .*/, '$1');

        const summaryPath = path.join(tmp, 'summary.json');
        const timingsPath = path.join(tmp, 'timings.json');
        const fullRace = runCmd('go', ['test', '-tags=audit', '-race', '-count=1', '-json', './internal/recovery/...', './internal/audit/recovery/...'], {
            cwd: goDir,
            env: { CODENAVI_P51_SUMMARY_OUT: summaryPath, CODENAVI_P51_TIMINGS_OUT: timingsPath },
            timeoutMs: 200000,
        });
        const raceStats = parseGoTestJSON(fullRace.stdout + '\n' + fullRace.stderr);
        const dataRaceDetected = /DATA RACE/.test(fullRace.stdout + fullRace.stderr);
        if (fullRace.status !== 0 || raceStats.failActions !== 0 || raceStats.topLevelFailCount !== 0 || dataRaceDetected) {
            throw new Error(`full recovery -race package failed: status=${fullRace.status} stats=${JSON.stringify(raceStats)}\n${fullRace.stderr.slice(0, 3000)}`);
        }
        const sum = JSON.parse(fs.readFileSync(summaryPath, 'utf8').replace(/\r\n/g, '\n'));
        const timings = JSON.parse(fs.readFileSync(timingsPath, 'utf8').replace(/\r\n/g, '\n'));

        const existingTc51Tests = sumTc51TestsPresent(raceStats.passedTests);
        const canonical = {
            schemaVersion: 'phase51-worker-recovery-real-process-audit-v1',
            scopeLabel: sum.scopeLabel,
            externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            goToolchain: goVersion,
            goVetExitCode: vet.status,
            raceDetectorEnabled: true,
            dataRaceDetected,
            packageRaceTests: {
                exitCode: fullRace.status,
                ...raceStats,
                existingTc51TopLevelTestsVerifiedPresentAndPassed: existingTc51Tests,
            },
            determinismNote: 'Canonical JSON contains only structural counts, IDs, orders, ratios and booleans (no wall-clock ms or random ports); Node test re-runs full go test -race on clean tree and asserts deepStrictEqual against this file.',
            measuredTimingSampleNote: 'Per-phase compile/run/check wall times are measured for every one of the 180 runs and asserted positive inside Go test, and cold mean total exceeds warm mean total per runtime; raw ms aggregates vary by host load so they are not frozen in this canonical JSON.',
            summary: sum,
            observedTimingsNotPartOfDeepEqual: timings.groupMeans,
        };
        // Remove non-deterministic observed timings from the canonical deepEqual target.
        delete canonical.observedTimingsNotPartOfDeepEqual;
        return canonical;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

function sumTc51TestsPresent(passed) {
    const want = [
        'TestTC51CleanupHangPastDeadline',
        'TestTC51ClockSkewPlusMinus30s',
        'TestTC51FairnessSimulatedCostModelReversedOrder',
        'TestTC51NetworkDropDuringResultPost',
        'TestTC51SigkillAfterClaim',
        'TestTC51StaleResultReplayAfterWorkerBSettled',
        'TestTC51ThreeStopPointsAndLateReplay',
    ];
    return want.every((w) => passed.includes(w));
}

export function canonicalStringify(value) {
    return JSON.stringify(value, null, 2).replace(/\r\n/g, '\n') + '\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const result = runAudit({ rootDir });
    const outPath = path.join(rootDir, 'infra', 'release', 'worker-recovery-phase51-evidence-v1.json');
    fs.writeFileSync(outPath, canonicalStringify(result), 'utf8');
    console.log('wrote ' + outPath);
}

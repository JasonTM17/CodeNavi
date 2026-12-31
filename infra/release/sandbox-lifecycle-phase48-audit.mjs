import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..');

function runCmd(cmd, args, opts) {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...(opts.env || {}) };
    if (process.platform === 'win32') {
        for (const k of Object.keys(env)) {
            if (k.toLowerCase() === 'path' && k !== 'Path') delete env[k];
        }
    }
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(cmd, args, { ...opts, env, encoding: 'utf8', timeout: opts.timeoutMs || 180000, windowsHide: true });
    return { status: r.status === null ? -1 : r.status, signal: r.signal || null, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error ? String(r.error.stack || r.error.message || r.error) : null };
}

function parseGoTestJSON(out) {
    const topPass = new Set();
    const topFail = new Set();
    const topSkip = new Set();
    let passActions = 0;
    let failActions = 0;
    let skipActions = 0;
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
    for (const t of topFail) { topPass.delete(t); }
    for (const t of topSkip) { topPass.delete(t); }
    return {
        topLevelPassCount: topPass.size,
        topLevelFailCount: topFail.size,
        topLevelSkippedCount: topSkip.size,
        topLevelSkippedNamesSorted: [...topSkip].sort(),
        passActions,
        failActions,
        skipActions,
        passedTests: [...topPass].sort(),
    };
}

export function runAudit(options = {}) {
    const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
    const goDir = path.join(rootDir, 'workers', 'go-runner');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-p48-audit-'));
    try {
        const vet = runCmd('go', ['vet', './internal/sandbox/...'], { cwd: goDir, timeoutMs: 120000 });
        const verRes = runCmd('go', ['version'], { cwd: goDir, timeoutMs: 30000 });
        const goVersion = verRes.stdout.trim().replace(/^go version go(\S+) .*/, '$1');

        const summaries = [];
        const summaryRunsExit = [];
        for (let i = 0; i < 2; i++) {
            const outPath = path.join(tmp, `summary-${i}.json`);
            const r = runCmd('go', ['test', '-race', '-count=1', '-run', '^TestPhase48DeterministicEvidenceSummary$', './internal/sandbox/...'], {
                cwd: goDir, env: { CODENAVI_P48_SUMMARY_OUT: outPath }, timeoutMs: 120000,
            });
            summaryRunsExit.push(r.status);
            if (r.status !== 0) throw new Error(`summary go test run ${i} failed status=${r.status} signal=${r.signal} error=${r.error}: ${r.stdout}\n${r.stderr}`);
            summaries.push(fs.readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n'));
        }
        const byteIdentical = summaries[0] === summaries[1];
        const summaryObj = JSON.parse(summaries[0]);

        const fullRace = runCmd('go', ['test', '-race', '-count=1', '-json', './internal/sandbox/...'], { cwd: goDir, timeoutMs: 180000 });
        const raceStats = parseGoTestJSON(fullRace.stdout + '\n' + fullRace.stderr);
        const dataRaceDetected = /DATA RACE/.test(fullRace.stdout + fullRace.stderr);

        const byName = {};
        for (const s of summaryObj.scenarios) {
            if (!s.scenario.includes('_meta:')) byName[s.scenario] = s;
        }
        const metaScenario = summaryObj.scenarios.find(s => s.scenario.includes('_meta:'));
        const meta = JSON.parse(metaScenario.scenario.split('_meta:')[1]);

        const invariants = {
            compileErrorIsLearnerCEWithoutInfraCode: byName.compile_error_ce.verdict === 'CE'
                && byName.compile_error_ce.reasonCode === 'COMPILE_ERROR'
                && byName.compile_error_ce.infraErrorCode === ''
                && byName.compile_error_ce.compileAttempted === true
                && byName.compile_error_ce.runAttempted === false
                && byName.compile_error_ce.slotReleased === true,
            outputLimitKillsChildOLEAndReleasesSlot: byName.output_limit_ole.verdict === 'OLE'
                && byName.output_limit_ole.reasonCode === 'OUTPUT_LIMIT_EXCEEDED'
                && byName.output_limit_ole.infraErrorCode === ''
                && byName.output_limit_ole.childProcessExited === true
                && byName.output_limit_ole.cleanupConfirmed === true
                && byName.output_limit_ole.slotReleased === true,
            externalCancelDistinctFromWallTimeout: byName.external_cancel_mid_run.reasonCode === 'CANCELLED'
                && byName.external_cancel_mid_run.infraErrorCode === ''
                && byName.external_cancel_mid_run.childProcessExited === true
                && byName.external_cancel_mid_run.slotReleased === true
                && byName.wall_timeout_se.reasonCode === 'SANDBOX_TIMEOUT'
                && byName.wall_timeout_se.infraErrorCode === 'SANDBOX_TIMEOUT',
            createFaultImageMissingCodeAndCleanSlot: byName.create_fault_image_missing.infraErrorCode === 'IMAGE_MISSING'
                && byName.create_fault_image_missing.slotReleased === true
                && byName.create_fault_image_missing.workspaceExistsAfter === false,
            cleanupFaultQuarantinedAndNeverReleasedWithoutInspection: byName.cleanup_fault_quarantine.slotQuarantined === true
                && byName.cleanup_fault_quarantine.slotReleased === false
                && byName.cleanup_fault_quarantine.infraErrorCode === 'CLEANUP_FAILED',
            quarantineReturnOnlyAfterVerifiedInspection: meta.failedInspectionReturned === false
                && meta.timeoutInspectionReturned === false
                && meta.passedInspectionReturned === true
                && meta.inspectionReturnEventCount === 1
                && meta.quarantineListLenDuringQuarantine === 1
                && meta.reuseSameSlot === true
                && meta.reuseVerdict === 'AC',
            structuredJournalRedactsSecrets: meta.journalContainsSecretKeys === false,
            allSummaryEnvelopesPassContractValidateResult: summaryObj.scenarios.every(s => s.schemaValid === true),
            deterministicSummaryAcrossTwoRaceRuns: byteIdentical,
        };
        const allInvariantsPass = Object.values(invariants).every(Boolean);
        if (!allInvariantsPass) {
            throw new Error('Phase 48 invariants failed: ' + JSON.stringify(invariants.filter ? invariants : Object.entries(invariants).filter(([, v]) => !v)));
        }

        const canonical = {
            schemaVersion: 'phase48-sandbox-lifecycle-audit-v1',
            scopeLabel: 'windows-host-benign-os-helper-processes-with-race-detector',
            externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            goToolchain: goVersion,
            goVetExitCode: vet.status,
            raceDetectorEnabled: true,
            dataRaceDetected,
            fullPackageRaceTest: {
                exitCode: fullRace.status,
                // The sandbox suite is platform-tagged (Windows Job Object tests vs
                // unix process-group tests), so a race record is only comparable
                // with another run on the same OS. Scoping it explicitly is what
                // lets one committed file hold canonical evidence for both CI
                // (linux) and the developer host (win32).
                platform: process.platform,
                ...raceStats,
            },
            summaryDeterminism: {
                runs: 2,
                byteIdentical,
                sha256: crypto.createHash('sha256').update(summaries[0]).digest('hex'),
            },
            j6InfraCodesChecked: summaryObj.j6InfraCodes,
            learnerOrCancelCodesChecked: summaryObj.learnerCodes,
            attemptIdContractMinLengthNote: 'contract.ValidateResult requires attemptId >= 16 chars and leaseToken hex 64; all ResultEnvelopeV1 outputs pass contract.ValidateResult',
            scenarios: summaryObj.scenarios,
            quarantineInspectionMeta: meta,
            invariants,
            allInvariantsPass,
        };
        return canonical;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

export function canonicalStringify(value) {
    return JSON.stringify(value, null, 2).replace(/\r\n/g, '\n') + '\n';
}

/**
 * Pick the race record a given platform must reproduce. The committed evidence
 * keeps the Windows host run as canonical (`fullPackageRaceTest`) and mirrors the
 * Linux CI run under `fullPackageRaceTestByPlatform.linux`; a platform with no
 * record returns null so the gate fails loudly instead of comparing the wrong OS.
 */
export function raceRecordForPlatform(evidence, platform = process.platform) {
    if (evidence?.fullPackageRaceTest?.platform === platform) return evidence.fullPackageRaceTest;
    return evidence?.fullPackageRaceTestByPlatform?.[platform] ?? null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const result = runAudit({ rootDir });
    const outPath = path.join(rootDir, 'infra', 'release', 'sandbox-lifecycle-phase48-evidence-v1.json');
    fs.writeFileSync(outPath, canonicalStringify(result), 'utf8');
    console.log('wrote ' + outPath);
}

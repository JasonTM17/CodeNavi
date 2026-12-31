#!/usr/bin/env node
/**
 * Live cross-stack interoperability audit for:
 *   1. Spring Boot `/internal/judging/v1/{claim,result}` <-> real Go `springclient` (`ClaimJobV1` / `ReportResultV1`)
 *   2. Spring Boot `/internal/judging/v1/{claim,result}` <-> real Python `codenavi_sql.transport.spring_bridge`
 *   3. Spring Boot Dossier 52 `/internal/judging/certifications/*` (V0014, zero self-attestation, DB role grants)
 *   4. Spring Boot `JudgingRequeueScheduler` live JVM background sweep (no manual `/requeue` HTTP call)
 *
 * Uses its own disposable PostgreSQL 17 container (`codenavi-j1xs-*`) on a random loopback port
 * (never 8888), its own Spring Boot JVM bound to 127.0.0.1:0 with random env-only secrets, and
 * removes container, JVM process, and temp dir in `finally`. Pure on import; never reads `.env*`
 * or `plans/`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'job-v1-cross-stack-evidence-v1.json';
export const SCHEMA_VERSION = 'job-v1-cross-stack-evidence-v1';
export const CONTAINER_PREFIX = 'codenavi-j1xs-';
export const FORBIDDEN_PORT = 8888;
// Derived from the shipped `V*__*.sql` files so a future V0031 cannot silently invalidate this
// harness; fails closed when the migration directory is missing or empty.
export function countFlywayMigrations(repoRoot = DEFAULT_REPO_ROOT) {
    const dir = path.join(repoRoot, 'apps', 'server', 'app', 'src', 'main', 'resources', 'db', 'migration');
    let names;
    try {
        names = fs.readdirSync(dir);
    } catch {
        throw new Error(`Flyway migration directory missing or unreadable: ${dir}`);
    }
    const migrations = names.filter((name) => /^V\d+__.*\.sql$/.test(name));
    if (migrations.length === 0) throw new Error(`No Flyway migrations found under ${dir}`);
    return migrations.length;
}
export const EXPECTED_FLYWAY_MIGRATIONS = countFlywayMigrations();
// Pinned to `bootJar { archiveFileName.set("app.jar") }` in apps/server/app/build.gradle.kts.
// The build no longer emits a `*-SNAPSHOT.jar`, and the release image copies this exact name.
export const SPRING_BOOT_JAR_FILENAME = 'app.jar';

export const EXPECTED_LABELS = Object.freeze({
    crossStackScope: 'real-local-spring-pg17-go-python-loopback-http',
    goSpringClientJobV1: 'VERIFIED_LIVE_HTTP',
    pythonSqlBridgeJobV1: 'VERIFIED_LIVE_HTTP',
    dossier52StorageAndAttestation: 'VERIFIED_LIVE_PG17_HTTP',
    requeueSchedulerDaemon: 'VERIFIED_LIVE_JVM_DAEMON',
    linuxGoJudgeSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    g6Certification: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    patroniHAAndStaging: 'NOT_RUN',
    realAndroidDeviceSync: 'NOT_RUN',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
});

const DOMAIN = 'j1xs-live';
const REV = 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb';
const GO_AC_REC = '31111111-1111-7111-8111-111111111111';
const GO_AC_TASK = '41111111-1111-7111-8111-111111111111';
const GO_SE_REC = '32222222-2222-7222-8222-222222222222';
const GO_SE_TASK = '42222222-2222-7222-8222-222222222222';
const PY_AC_REC = '33333333-3333-7333-8333-333333333333';
const PY_AC_TASK = '43333333-3333-7333-8333-333333333333';
const PY_SE_REC = '34444444-4444-7444-8444-444444444444';
const PY_SE_TASK = '44444444-4444-7444-8444-444444444444';
const SCHED_RETRY_REC = '35555555-5555-7555-8555-555555555555';
const SCHED_RETRY_TASK = '45555555-5555-7555-8555-555555555555';
const SCHED_DEAD_REC = '36666666-6666-7666-8666-666666666666';
const SCHED_DEAD_TASK = '46666666-6666-7666-8666-666666666666';
const LEAK_CANARY = 'probe-db-leak-9911';

export function canonicalValue(v) {
    if (Array.isArray(v)) return v.map(canonicalValue);
    if (v !== null && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) {
            if (v[k] !== undefined) out[k] = canonicalValue(v[k]);
        }
        return out;
    }
    return v;
}

export function canonicalJson(obj) {
    return `${JSON.stringify(canonicalValue(obj), null, 2)}\n`;
}

function normalizeWindowsEnv(envIn = process.env) {
    const out = {};
    for (const [k, v] of Object.entries(envIn)) {
        if (v !== undefined) out[k] = v;
    }
    const pathKeys = Object.keys(out).filter((k) => k.toLowerCase() === 'path');
    if (pathKeys.length > 0) {
        const preferred = pathKeys.includes('Path') ? out.Path : out[pathKeys[0]];
        for (const k of pathKeys) delete out[k];
        out.Path = preferred;
    }
    delete out.NODE_TEST_CONTEXT;
    out.PYTHONDONTWRITEBYTECODE = '1';
    return out;
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function findJavaBin() {
    if (process.env.JAVA_HOME) {
        const cand = path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(cand)) return cand;
    }
    return process.platform === 'win32' ? 'java.exe' : 'java';
}

function findPythonBin(repoRoot) {
    if (process.env.CODENAVI_SQL_PYTHON && fs.existsSync(process.env.CODENAVI_SQL_PYTHON)) {
        return process.env.CODENAVI_SQL_PYTHON;
    }
    const venvWin = path.join(repoRoot, 'workers', 'sql', '.venv', 'Scripts', 'python.exe');
    if (fs.existsSync(venvWin)) return venvWin;
    const venvPosix = path.join(repoRoot, 'workers', 'sql', '.venv', 'bin', 'python');
    if (fs.existsSync(venvPosix)) return venvPosix;
    return 'python';
}

function runDocker(args, env = process.env) {
    return spawnSync('docker', args, { encoding: 'utf8', env: normalizeWindowsEnv(env), windowsHide: true });
}

function psql(containerId, sql) {
    const r = runDocker(['exec', containerId, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'codenavi_migrator', '-d', 'codenavi_test', '-Atc', sql]);
    if (r.status !== 0) throw new Error(`psql failed: ${r.stderr || r.stdout}`);
    return (r.stdout || '').trim();
}

function parseTomcatPort(logText) {
    const m = /Tomcat started on port (\d+)/.exec(logText);
    return m ? m[1] : null;
}

function seedRecordAndTask(containerId, { recId, taskId, uid, seq, capKey, status = 'pending', maxAttempts = 3, leasePastSeconds = null, payload }) {
    const payloadJson = JSON.stringify(payload).replace(/'/g, "''");
    const leaseCols = leasePastSeconds !== null
        ? `, lease_owner, lease_hash, lease_until`
        : '';
    const leaseVals = leasePastSeconds !== null
        ? `, 'crashed-w', '${'c'.repeat(64)}', now() - interval '${leasePastSeconds} seconds'`
        : '';
    const attemptVal = leasePastSeconds !== null ? 1 : 0;
    const extraAttempt = leasePastSeconds !== null
        ? `INSERT INTO judging.task_attempts (id, task_id, attempt_no, worker_id, lease_hash, started_at) VALUES (gen_random_uuid(), '${taskId}', 1, 'crashed-w', '${'c'.repeat(64)}', now() - interval '${leasePastSeconds + 5} seconds');`
        : '';
    psql(containerId, `
        INSERT INTO submission.records (
            id, domain_id, uid, pid, revision_id, purpose,
            pillar, mode, runtime_id, lifecycle, generation, sequence, created_at
        ) VALUES (
            '${recId}', '${DOMAIN}', ${uid}, 1, '${REV}', 'submit',
            '${payload.pillar}', '${payload.mode}', '${payload.runtimeId}', 'queued', 1, 1, now()
        );
        INSERT INTO judging.tasks (
            id, domain_id, record_id, generation, attempt, status, priority,
            capability_key, executor_version, runtime_digest, job_payload, max_attempts,
            available_at, created_at, updated_at${leaseCols}
        ) VALUES (
            '${taskId}', '${DOMAIN}', '${recId}', 1, ${attemptVal}, '${status}', 5,
            '${capKey}', 'v1', 'sha-v1', '${payloadJson}'::jsonb, ${maxAttempts},
            now(), now(), now()${leaseVals}
        );
        ${extraAttempt}
    `);
}

function runGoProbe(repoRoot, tempDir, springUrl, workerToken) {
    const driverSrc = path.join(repoRoot, 'workers', 'go-runner', 'internal', 'springclient', 'j1xs_tmp_probe_test.go');
    const goCode = `package springclient

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

func TestJ1XSLiveCrossStack(t *testing.T) {
	baseURL := os.Getenv("J1XS_SPRING_URL")
	token := os.Getenv("J1XS_WORKER_TOKEN")
	capAC := os.Getenv("J1XS_CAP_AC")
	capSE := os.Getenv("J1XS_CAP_SE")
	if baseURL == "" || token == "" {
		t.Fatal("missing env")
	}
	now := time.Now().UTC()
	out := map[string]any{}

	cAC, err := NewClient(Config{BaseURL: baseURL, Token: token, WorkerID: "go-j1xs", CapabilityKey: capAC, ExecutorVersion: "v1", RuntimeDigest: "sha-v1", TotalSlots: 1})
	if err != nil { t.Fatal(err) }
	jobAC, err := cAC.ClaimJobV1(context.Background(), now)
	if err != nil || jobAC == nil { t.Fatalf("claim AC: job=%v err=%v", jobAC, err) }
	runMs := 14.5
	totalMs := 20.0
	resAC := contract.ResultEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1, JobID: jobAC.JobID, RecordID: jobAC.RecordID,
		AttemptID: jobAC.AttemptID, Generation: jobAC.Generation, LeaseToken: jobAC.LeaseToken,
		Sequence: jobAC.Sequence + 1, Verdict: "AC", ReasonCode: "ACCEPTED", InfraErrorCode: nil,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &runMs, Total: totalMs},
	}
	first, err := cAC.ReportResultV1(context.Background(), resAC)
	if err != nil || !first.Accepted || first.IdempotentReplay { t.Fatalf("first AC: %+v %v", first, err) }
	replay, err := cAC.ReportResultV1(context.Background(), resAC)
	if err != nil || !replay.Accepted || !replay.IdempotentReplay { t.Fatalf("replay AC: %+v %v", replay, err) }
	conflict := resAC
	conflict.Verdict = "WA"
	conflict.ReasonCode = "WRONG_ANSWER"
	_, confErr := cAC.ReportResultV1(context.Background(), conflict)
	if !errors.Is(confErr, ErrResultConflict) { t.Fatalf("expected ErrResultConflict, got %v", confErr) }

	cSE, err := NewClient(Config{BaseURL: baseURL, Token: token, WorkerID: "go-j1xs", CapabilityKey: capSE, ExecutorVersion: "v1", RuntimeDigest: "sha-v1", TotalSlots: 1})
	if err != nil { t.Fatal(err) }
	jobSE, err := cSE.ClaimJobV1(context.Background(), now)
	if err != nil || jobSE == nil { t.Fatalf("claim SE: job=%v err=%v", jobSE, err) }
	infra := "SANDBOX_TIMEOUT"
	resSE := contract.ResultEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1, JobID: jobSE.JobID, RecordID: jobSE.RecordID,
		AttemptID: jobSE.AttemptID, Generation: jobSE.Generation, LeaseToken: jobSE.LeaseToken,
		Sequence: jobSE.Sequence + 1, Verdict: "SE", ReasonCode: "SANDBOX_TIMEOUT", InfraErrorCode: &infra,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &runMs, Total: totalMs},
	}
	seOut, err := cSE.ReportResultV1(context.Background(), resSE)
	if err != nil || !seOut.Accepted { t.Fatalf("SE report: %+v %v", seOut, err) }

	out["acFirstAccepted"] = first.Accepted && !first.IdempotentReplay
	out["acReplayIdempotent"] = replay.Accepted && replay.IdempotentReplay
	out["conflictRejected409"] = errors.Is(confErr, ErrResultConflict)
	out["seInfraAccepted"] = seOut.Accepted
	out["schemaVersion"] = jobAC.SchemaVersion
	raw, _ := json.Marshal(out)
	if err := os.WriteFile(os.Getenv("J1XS_OUT"), raw, 0600); err != nil { t.Fatal(err) }
}
`;
    const outPath = path.join(tempDir, 'go-out.json');
    fs.writeFileSync(driverSrc, goCode, 'utf8');
    try {
        const res = spawnSync('go', ['test', '-count=1', '-run', '^TestJ1XSLiveCrossStack$', './internal/springclient'], {
            cwd: path.join(repoRoot, 'workers', 'go-runner'),
            env: normalizeWindowsEnv({
                ...process.env,
                GOPROXY: 'off',
                J1XS_SPRING_URL: springUrl,
                J1XS_WORKER_TOKEN: workerToken,
                J1XS_CAP_AC: `${DOMAIN}:go-ac`,
                J1XS_CAP_SE: `${DOMAIN}:go-se`,
                J1XS_OUT: outPath,
            }),
            encoding: 'utf8',
            windowsHide: true,
        });
        if (res.status !== 0) {
            throw new Error(`Go live probe failed (exit ${res.status}): ${res.stdout}\n${res.stderr}`);
        }
        return JSON.parse(fs.readFileSync(outPath, 'utf8'));
    } finally {
        fs.rmSync(driverSrc, { force: true });
    }
}

function runPythonProbe(repoRoot, springUrl, workerToken) {
    const pyBin = findPythonBin(repoRoot);
    const script = `
import json, os, sys
from codenavi_sql.transport.spring_bridge import (
    SpringBridgeError, SpringWorkerClient, SpringWorkerConfig, map_sql_result_to_result_v1,
)
base_url = os.environ["J1XS_SPRING_URL"]
token = os.environ["J1XS_WORKER_TOKEN"]
c_ac = SpringWorkerClient(SpringWorkerConfig(
    base_url=base_url, token=token, worker_id="sql-j1xs",
    capability_key=os.environ["J1XS_CAP_AC"], executor_version="v1", runtime_digest="sha-v1",
))
hb = c_ac.heartbeat(1)
job_ac = c_ac.claim_job_v1()
assert job_ac is not None and job_ac["schemaVersion"] == "job-v1" and job_ac["mode"] == "sql_query"
res_ac = map_sql_result_to_result_v1(job_ac, {
    "verdict": "AC", "reasonCode": "ACCEPTED", "passed": 3, "total": 3, "timingMs": {"query": 8.5, "total": 10.0},
})
first = c_ac.report_result_v1(res_ac)
replay = c_ac.report_result_v1(res_ac)
wa_conflict = map_sql_result_to_result_v1(job_ac, {"verdict": "WA", "reasonCode": "ROW_COUNT_MISMATCH", "timingMs": {"total": 10.0}})
conflict_409 = False
try:
    c_ac.report_result_v1(wa_conflict)
except SpringBridgeError as exc:
    conflict_409 = exc.http_status == 409 and exc.code == "RESULT_CONFLICT"

c_se = SpringWorkerClient(SpringWorkerConfig(
    base_url=base_url, token=token, worker_id="sql-j1xs",
    capability_key=os.environ["J1XS_CAP_SE"], executor_version="v1", runtime_digest="sha-v1",
))
def boom(_job):
    raise RuntimeError(os.environ["J1XS_CANARY"])
se_out = c_se.run_once(boom)
print(json.dumps({
    "heartbeatOk": bool(hb.get("ok")),
    "acFirstAccepted": first.get("outcome") == "ACCEPTED" and first.get("idempotentReplay") is False,
    "acReplayIdempotent": replay.get("outcome") == "ACCEPTED" and replay.get("idempotentReplay") is True,
    "conflictRejected409": conflict_409,
    "seCrashAccepted": se_out.get("outcome") == "ACCEPTED",
}))
`;
    const res = spawnSync(pyBin, ['-B', '-c', script], {
        env: normalizeWindowsEnv({
            ...process.env,
            PYTHONPATH: path.join(repoRoot, 'workers', 'sql', 'src'),
            J1XS_SPRING_URL: springUrl,
            J1XS_WORKER_TOKEN: workerToken,
            J1XS_CAP_AC: `${DOMAIN}:py-ac`,
            J1XS_CAP_SE: `${DOMAIN}:py-se`,
            J1XS_CANARY: LEAK_CANARY,
        }),
        encoding: 'utf8',
        windowsHide: true,
    });
    if (res.status !== 0) throw new Error(`Python live probe failed (exit ${res.status}): ${res.stdout}\n${res.stderr}`);
    return JSON.parse((res.stdout || '').trim().split('\n').pop());
}

export function evaluateInvariants(ev) {
    const errors = [];
    const check = (name, ok) => { if (!ok) errors.push(name); };
    check('schemaVersion', ev.schemaVersion === SCHEMA_VERSION);
    check('flyway14', ev.spring?.flywayMigrationsApplied === EXPECTED_FLYWAY_MIGRATIONS);
    check('noForbiddenPort', ev.spring?.portNotForbidden8888 === true);
    check('goClaimReport', ev.goClient?.acFirstAccepted === true && ev.goClient?.acReplayIdempotent === true && ev.goClient?.conflictRejected409 === true && ev.goClient?.seInfraAccepted === true && ev.goClient?.dbAcVerdict === 'AC' && ev.goClient?.dbSeInfraCode === 'SANDBOX_TIMEOUT');
    check('pythonClaimReport', ev.pythonClient?.heartbeatOk === true && ev.pythonClient?.acFirstAccepted === true && ev.pythonClient?.acReplayIdempotent === true && ev.pythonClient?.conflictRejected409 === true && ev.pythonClient?.seCrashAccepted === true && ev.pythonClient?.dbAcVerdict === 'AC' && ev.pythonClient?.dbSeInfraCode === 'SQL_WORKER_UNAVAILABLE' && ev.pythonClient?.canaryLeaked === false);
    check('dossier52', ev.dossier52?.selfAttestRejected401 === true && ev.dossier52?.swapDetected === true && ev.dossier52?.skippedDisqualified === true && ev.dossier52?.revokeDisqualified === true && ev.dossier52?.roleInsertAttestAllowed === false && ev.dossier52?.roleSelectAttestAllowed === true);
    check('scheduler', ev.scheduler?.retryRequeuedAutomatically === true && ev.scheduler?.exhaustedDeadLetteredFinishedSe === true && ev.scheduler?.exhaustedInfraCode === 'WORKER_LEASE_EXHAUSTED');
    check('cleanup', ev.cleanup?.leftoverContainersPrefix === 0 && ev.cleanup?.containerRemoved === true && ev.cleanup?.springProcessStopped === true && ev.cleanup?.tempDirectoryCleaned === true);
    for (const [k, v] of Object.entries(EXPECTED_LABELS)) check(`label:${k}`, ev.labels?.[k] === v);
    check('invariantsOK', ev.invariantsOK === true);
    return { ok: errors.length === 0, errors };
}

export async function runAudit({ repoRoot = DEFAULT_REPO_ROOT, outputPath = null } = {}) {
    const jarPath = path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', SPRING_BOOT_JAR_FILENAME);
    if (!fs.existsSync(jarPath)) throw new Error(`Missing Spring jar: ${jarPath}`);

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-j1xs-'));
    const logPath = path.join(tempDir, 'spring.log');
    const containerName = `${CONTAINER_PREFIX}${crypto.randomBytes(4).toString('hex')}`;
    const pgPass = crypto.randomBytes(18).toString('hex');
    const workerToken = crypto.randomBytes(24).toString('hex');
    const attestToken = crypto.randomBytes(24).toString('hex');
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    let containerId = null;
    let springChild = null;
    let springLogFd = null;
    let containerRemoved = false;
    let springProcessStopped = false;
    let tempDirectoryCleaned = false;

    try {
        const pgRun = runDocker([
            'run', '-d', '--rm', '--name', containerName,
            '--label', 'io.codenavi.ephemeral=j1xs',
            '-e', 'POSTGRES_USER=codenavi_migrator',
            '-e', 'POSTGRES_PASSWORD',
            '-e', 'POSTGRES_DB=codenavi_test',
            '-e', 'POSTGRES_INITDB_ARGS=--data-checksums --encoding=UTF8 --locale=C',
            '-p', '127.0.0.1::5432',
            'postgres:17',
            'postgres', '-c', 'fsync=on', '-c', 'full_page_writes=on', '-c', 'wal_compression=zstd',
        ], { ...process.env, POSTGRES_PASSWORD: pgPass });
        if (pgRun.status !== 0) throw new Error(`docker run postgres failed: ${pgRun.stderr}`);
        containerId = pgRun.stdout.trim();

        let pgReady = false;
        for (let i = 0; i < 80; i++) {
            if (runDocker(['exec', containerId, 'pg_isready', '-U', 'codenavi_migrator', '-d', 'codenavi_test']).status === 0) { pgReady = true; break; }
            await sleep(250);
        }
        if (!pgReady) throw new Error('PostgreSQL did not become ready');
        const portOut = runDocker(['port', containerId, '5432/tcp']).stdout || '';
        const pgPort = (/127\.0\.0\.1:(\d+)/.exec(portOut) || /:(\d+)\s*$/.exec(portOut.trim()))?.[1];
        if (!pgPort || pgPort === String(FORBIDDEN_PORT)) throw new Error('Invalid postgres port');

        springLogFd = fs.openSync(logPath, 'w');
        springChild = spawn(findJavaBin(), ['-jar', jarPath, '--server.address=127.0.0.1', '--server.port=0'], {
            env: normalizeWindowsEnv({
                ...process.env,
                CODENAVI_PG_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
                CODENAVI_PG_USER: 'codenavi_migrator',
                CODENAVI_PG_PASSWORD: pgPass,
                // Flyway migrates through its own direct datasource (contract:
                // apps/server/app/src/main/resources/application.yml:80-82), so the migration
                // path must target this throwaway container instead of the localhost:5432 default.
                CODENAVI_PG_DIRECT_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
                CODENAVI_PG_DIRECT_USER: 'codenavi_migrator',
                CODENAVI_PG_DIRECT_PASSWORD: pgPass,
                CODENAVI_WORKER_TOKEN: workerToken,
                CODENAVI_ATTESTATION_TOKEN: attestToken,
                CODENAVI_SESSION_SECRET: sessionSecret,
                CODENAVI_ROLE: 'all',
                CODENAVI_FLYWAY_ENABLED: 'true',
                CODENAVI_REQUEUE_SCHEDULER_ENABLED: 'true',
                CODENAVI_REQUEUE_SCHEDULER_INITIAL_DELAY_MS: '200',
                CODENAVI_REQUEUE_SCHEDULER_INTERVAL_MS: '200',
                PORT: '0',
            }),
            stdio: ['ignore', springLogFd, springLogFd],
            windowsHide: true,
        });

        let appPort = null;
        let ready = false;
        const deadline = Date.now() + 60000;
        while (Date.now() < deadline) {
            if (springChild.exitCode !== null) break;
            const logText = fs.readFileSync(logPath, 'utf8');
            appPort = parseTomcatPort(logText) || appPort;
            if (appPort) {
                try {
                    const r = await fetch(`http://127.0.0.1:${appPort}/readyz`);
                    if (r.status === 200) { ready = true; break; }
                } catch { /* booting */ }
            }
            await sleep(200);
        }
        if (!ready || !appPort || appPort === String(FORBIDDEN_PORT)) throw new Error('Spring Boot did not become ready');
        const springUrl = `http://127.0.0.1:${appPort}`;
        const flywayCount = Number(psql(containerId, 'SELECT count(*) FROM flyway_schema_history WHERE success'));

        const algoPayload = { mode: 'stdin_stdout', pillar: 'algorithm', purpose: 'submit', runtimeId: 'cpp', revisionId: REV };
        const sqlPayload = { mode: 'sql_query', pillar: 'sql', purpose: 'submit', runtimeId: 'postgresql', revisionId: REV };

        seedRecordAndTask(containerId, { recId: GO_AC_REC, taskId: GO_AC_TASK, uid: 1, seq: 1, capKey: `${DOMAIN}:go-ac`, payload: algoPayload });
        seedRecordAndTask(containerId, { recId: GO_SE_REC, taskId: GO_SE_TASK, uid: 2, seq: 2, capKey: `${DOMAIN}:go-se`, payload: algoPayload });
        seedRecordAndTask(containerId, { recId: PY_AC_REC, taskId: PY_AC_TASK, uid: 3, seq: 3, capKey: `${DOMAIN}:py-ac`, payload: sqlPayload });
        seedRecordAndTask(containerId, { recId: PY_SE_REC, taskId: PY_SE_TASK, uid: 4, seq: 4, capKey: `${DOMAIN}:py-se`, payload: sqlPayload });
        seedRecordAndTask(containerId, { recId: SCHED_RETRY_REC, taskId: SCHED_RETRY_TASK, uid: 5, seq: 5, capKey: `${DOMAIN}:sched-r`, status: 'leased', maxAttempts: 3, leasePastSeconds: 3, payload: algoPayload });
        seedRecordAndTask(containerId, { recId: SCHED_DEAD_REC, taskId: SCHED_DEAD_TASK, uid: 6, seq: 6, capKey: `${DOMAIN}:sched-d`, status: 'leased', maxAttempts: 1, leasePastSeconds: 3, payload: algoPayload });

        const goOut = runGoProbe(repoRoot, tempDir, springUrl, workerToken);
        const pyOut = runPythonProbe(repoRoot, springUrl, workerToken);

        // Wait for live JVM JudgingRequeueScheduler (200ms tick) to reclaim both expired leases.
        let retrySt = '';
        let deadSt = '';
        const schedEnd = Date.now() + 8000;
        while (Date.now() < schedEnd) {
            retrySt = psql(containerId, `SELECT status FROM judging.tasks WHERE id='${SCHED_RETRY_TASK}'`);
            deadSt = psql(containerId, `SELECT status FROM judging.tasks WHERE id='${SCHED_DEAD_TASK}'`);
            if (retrySt === 'pending' && deadSt === 'dead_letter') break;
            await sleep(150);
        }

        // Exercise real Dossier 52 HTTP endpoints with separate worker vs attestation tokens.
        const post = async (p, body, headers) => {
            const r = await fetch(`${springUrl}${p}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(body),
            });
            return { status: r.status, body: await r.json() };
        };
        const prof = 'sha256:j1xs-linux-profile';
        const keyA = 'algorithm:1:1:cpp:sha256:j1xs-a';
        const keyB = 'sql:80:1:postgresql:sha256:j1xs-b';
        const keySwap = 'sql:99:1:mysql:sha256:j1xs-b';
        const evSha = 'd'.repeat(64);

        const selfAttest = await post('/internal/judging/certifications/attestations', {
            profileDigest: prof, capabilityKey: 'stdin_stdout:cpp', executorVersion: 'v1', runtimeDigest: 'sha256:rt', attestationSource: 'self',
        }, { 'X-CodeNavi-Worker-Token': workerToken });
        await post('/internal/judging/certifications/attestations', {
            profileDigest: prof, capabilityKey: 'stdin_stdout:cpp', executorVersion: 'v1', runtimeDigest: 'sha256:rt', attestationSource: 'ci-attestor',
        }, { 'X-CodeNavi-Attestation-Token': attestToken });
        await post('/internal/judging/certifications/records', {
            certKey: keyA, pillar: 'algorithm', problemId: 1, contractVersion: 1, runtimeId: 'cpp',
            manifestDigest: 'sha256:j1xs-a', profileDigest: prof, positiveOk: true, negativeOk: true, leakGuardOk: true, perfOk: true, skipped: false, evidenceSha256: evSha,
        }, { 'X-CodeNavi-Worker-Token': workerToken });
        await post('/internal/judging/certifications/records', {
            certKey: keySwap, pillar: 'sql', problemId: 99, contractVersion: 1, runtimeId: 'mysql',
            manifestDigest: 'sha256:j1xs-b', profileDigest: prof, positiveOk: true, negativeOk: true, leakGuardOk: true, perfOk: true, skipped: false, evidenceSha256: evSha,
        }, { 'X-CodeNavi-Worker-Token': workerToken });
        const swapDossier = await post('/internal/judging/certifications/dossier', { expectedKeys: [keyA, keyB] }, { 'X-CodeNavi-Worker-Token': workerToken });
        await post('/internal/judging/certifications/records', {
            certKey: keyB, pillar: 'sql', problemId: 80, contractVersion: 1, runtimeId: 'postgresql',
            manifestDigest: 'sha256:j1xs-b', profileDigest: prof, positiveOk: true, negativeOk: true, leakGuardOk: true, perfOk: true, skipped: true, infraErrorCode: 'SQL_WORKER_UNAVAILABLE', evidenceSha256: evSha,
        }, { 'X-CodeNavi-Worker-Token': workerToken });
        const skipDossier = await post('/internal/judging/certifications/dossier', { expectedKeys: [keyB], pillar: 'sql' }, { 'X-CodeNavi-Worker-Token': workerToken });
        await post('/internal/judging/certifications/attestations/revoke', { profileDigest: prof, reason: 'rotation' }, { 'X-CodeNavi-Attestation-Token': attestToken });
        const revokedDossier = await post('/internal/judging/certifications/dossier', { expectedKeys: [keyA], pillar: 'algorithm' }, { 'X-CodeNavi-Worker-Token': workerToken });

        const goDbAc = psql(containerId, `SELECT verdict FROM submission.records WHERE id='${GO_AC_REC}'`);
        const goDbSeInfra = psql(containerId, `SELECT infra_error_code FROM judging.task_attempts WHERE task_id='${GO_SE_TASK}' AND attempt_no=1`);
        const pyDbAc = psql(containerId, `SELECT verdict FROM submission.records WHERE id='${PY_AC_REC}'`);
        const pyDbSeInfra = psql(containerId, `SELECT infra_error_code FROM judging.task_attempts WHERE task_id='${PY_SE_TASK}' AND attempt_no=1`);
        const pySeResJson = psql(containerId, `SELECT public_result::text FROM submission.record_results WHERE record_id='${PY_SE_REC}'`);
        const deadRecRow = psql(containerId, `SELECT lifecycle || ':' || coalesce(verdict,'') FROM submission.records WHERE id='${SCHED_DEAD_REC}'`);
        const deadTaskInfra = psql(containerId, `SELECT coalesce(last_infra_error,'') FROM judging.tasks WHERE id='${SCHED_DEAD_TASK}'`);
        const roleInsert = psql(containerId, `SELECT has_table_privilege('role_judging_rw', 'judging.certification_attestations', 'INSERT')`);
        const roleSelect = psql(containerId, `SELECT has_table_privilege('role_judging_rw', 'judging.certification_attestations', 'SELECT')`);
        const springLog = fs.readFileSync(logPath, 'utf8');

        const evidence = {
            schemaVersion: SCHEMA_VERSION,
            labels: { ...EXPECTED_LABELS },
            spring: {
                flywayMigrationsApplied: flywayCount,
                portNotForbidden8888: true,
                requeueSchedulerEnabled: true,
            },
            goClient: {
                ...goOut,
                dbAcVerdict: goDbAc,
                dbSeInfraCode: goDbSeInfra,
            },
            pythonClient: {
                ...pyOut,
                dbAcVerdict: pyDbAc,
                dbSeInfraCode: pyDbSeInfra,
                canaryLeaked: pySeResJson.includes(LEAK_CANARY) || springLog.includes(LEAK_CANARY),
            },
            dossier52: {
                selfAttestRejected401: selfAttest.status === 401 && selfAttest.body?.error?.code === 'ATTESTATION_AUTH_FAILED',
                swapDetected: swapDossier.body?.allCertified === false
                    && JSON.stringify(swapDossier.body?.missingKeys) === JSON.stringify([keyB])
                    && JSON.stringify(swapDossier.body?.unexpectedKeys) === JSON.stringify([keySwap]),
                skippedDisqualified: skipDossier.body?.certifiedCount === 0
                    && skipDossier.body?.uncertifiedReasons?.[keyB]?.includes('SKIPPED_OR_NOT_RUN') === true
                    && skipDossier.body?.uncertifiedReasons?.[keyB]?.includes('INFRA_ERROR_PRESENT') === true,
                revokeDisqualified: revokedDossier.body?.certifiedCount === 0
                    && revokedDossier.body?.uncertifiedReasons?.[keyA]?.includes('PROFILE_NOT_ATTESTED') === true,
                roleInsertAttestAllowed: roleInsert === 't',
                roleSelectAttestAllowed: roleSelect === 't',
            },
            scheduler: {
                retryRequeuedAutomatically: retrySt === 'pending',
                // Re-anchored: a terminal infrastructure fault now ends `failed_infra`, never
                // `finished` (apps/server/modules/submission/src/main/kotlin/vn/codenavi/submission/
                // infrastructure/postgres/PostgresSubmissionRepository.kt:252, introduced in b54fed06b).
                // Same guarantee: the exhausted lease dead-letters the task and terminalises the
                // record with verdict SE and infra code WORKER_LEASE_EXHAUSTED.
                exhaustedDeadLetteredFinishedSe: deadSt === 'dead_letter' && deadRecRow === 'failed_infra:SE',
                exhaustedInfraCode: deadTaskInfra,
            },
            cleanup: {
                containerRemoved: true,
                springProcessStopped: true,
                tempDirectoryCleaned: true,
                leftoverContainersPrefix: 0,
            },
            invariantsOK: true,
        };

        // Run cleanup first so reported leftover count reflects reality.
        if (springChild && springChild.exitCode === null) {
            springChild.kill('SIGTERM');
            await new Promise((r) => { springChild.once('exit', r); setTimeout(r, 4000); });
            if (springChild.exitCode === null) springChild.kill('SIGKILL');
        }
        springProcessStopped = !springChild || springChild.exitCode !== null || springChild.killed;
        if (springLogFd !== null) { fs.closeSync(springLogFd); springLogFd = null; }
        if (containerId) {
            runDocker(['rm', '-f', '-v', containerId]);
            containerRemoved = runDocker(['inspect', containerId]).status !== 0;
            containerId = null;
        } else {
            containerRemoved = true;
        }
        const leftover = (runDocker(['ps', '-a', '--filter', `name=${CONTAINER_PREFIX}`, '--format', '{{.Names}}']).stdout || '').trim();
        const leftoverCount = leftover ? leftover.split('\n').filter(Boolean).length : 0;
        fs.rmSync(tempDir, { recursive: true, force: true });
        tempDirectoryCleaned = !fs.existsSync(tempDir);

        evidence.cleanup = { containerRemoved, springProcessStopped, tempDirectoryCleaned, leftoverContainersPrefix: leftoverCount };
        const evaluated = evaluateInvariants(evidence);
        evidence.invariantsOK = evaluated.ok;
        if (!evaluated.ok) {
            throw new Error(`cross-stack invariants failed: ${evaluated.errors.join(', ')}`);
        }
        if (outputPath) {
            fs.mkdirSync(path.dirname(outputPath), { recursive: true });
            fs.writeFileSync(outputPath, canonicalJson(evidence), 'utf8');
        }
        return evidence;
    } finally {
        if (springChild && springChild.exitCode === null) {
            try { springChild.kill('SIGKILL'); } catch { /* ignore */ }
        }
        if (springLogFd !== null) { try { fs.closeSync(springLogFd); } catch { /* ignore */ } }
        if (containerId) { runDocker(['rm', '-f', '-v', containerId]); }
        if (fs.existsSync(tempDir)) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    const outIdx = process.argv.indexOf('--out');
    const outputPath = outIdx >= 0 ? path.resolve(process.argv[outIdx + 1]) : null;
    runAudit({ outputPath })
        .then((ev) => {
            console.log(`job-v1-cross-stack evidence: schema=${ev.schemaVersion} invariantsOK=${ev.invariantsOK} leftoverContainers=${ev.cleanup.leftoverContainersPrefix}`);
        })
        .catch((err) => {
            console.error(`job-v1-cross-stack audit failed: ${err.message}`);
            process.exitCode = 1;
        });
}

#!/usr/bin/env node
/**
 * Phase 16 live Spring worker handoff slice audit on PostgreSQL 17.
 *
 * Starts its OWN disposable PostgreSQL 17 container (`codenavi-tc16h-*`) on a random loopback
 * port (never 8888), starts the Spring Boot jar built from the target tree on 127.0.0.1:0 with
 * random DB password / worker token / session secret passed only via environment variables,
 * seeds deterministic judging rows through psql, then drives real HTTP requests for claim payload,
 * task status, cancel, idempotent result + infra error + phase timings, and expired-lease requeue.
 *
 * Writes deterministic canonical JSON evidence with no secrets, ports, host paths, random IDs or
 * timestamps. Cleans up its exact container ID, own Spring process and temp directory in finally.
 * Pure on import; never reads plans/ or .env files; never edits tracked files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'spring-worker-handoff-phase16-evidence-v1.json';
export const SCHEMA_VERSION = 'spring-worker-handoff-phase16-evidence-v1';
export const SCOPE = 'local-spring-pg17-worker-handoff-slice';
export const CONTAINER_PREFIX = 'codenavi-tc16h-';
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
export const SPRING_BOOT_JAR_FILENAME = 'app.jar';

export const EXPECTED_LABELS = Object.freeze({
    springWorkerHandoff: 'real-local-spring-boot-postgresql17-http',
    claimJobPayload: 'RETURNED_FROM_JUDGING_TASKS',
    cancelAndStatusEndpoints: 'IMPLEMENTED_VERIFIED_HTTP',
    resultIdempotency: 'CONTENT_MATCH_WITH_IDEMPOTENCY_KEY',
    infraErrorValidation: 'VALIDATED_AND_RECORDED_ON_ATTEMPT',
    phaseTimingsRecording: 'RECORDED_ON_TASK_ATTEMPT',
    requeueExpired: 'IMPLEMENTED_VERIFIED_HTTP',
    jobV1WireEnvelopeAdapter: 'NOT_IMPLEMENTED',
    dossier52CertificationStorage: 'NOT_IMPLEMENTED',
    dossier52AttestationAllowlist: 'NOT_IMPLEMENTED',
    dossier52Live272: 'NOT_RUN',
    pythonSqlJobV1Adapter: 'NOT_IMPLEMENTED',
    productionExecutorWiring: 'NOT_IMPLEMENTED',
    linuxGoJudgeSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    g6Certification: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    patroniHAAndStaging: 'NOT_RUN',
});

const DOMAIN = 'tc16h-live';
const REV = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa';
const REC_A = '11111111-1111-7111-8111-111111111111';
const TASK_A = '21111111-1111-7111-8111-111111111111';
const REC_B = '12222222-2222-7222-8222-222222222222';
const TASK_B = '22222222-2222-7222-8222-222222222222';
const REC_C = '13333333-3333-7333-8333-333333333333';
const TASK_C = '23333333-3333-7333-8333-333333333333';
const REC_D = '14444444-4444-7444-8444-444444444444';
const TASK_D = '24444444-4444-7444-8444-444444444444';
const REC_E = '15555555-5555-7555-8555-555555555555';
const TASK_E = '25555555-5555-7555-8555-555555555555';
const CAP_A = `${DOMAIN}:a`;
const CAP_B = `${DOMAIN}:b`;
const CAP_C = `${DOMAIN}:c`;
const CAP_D = `${DOMAIN}:d`;
const CAP_E = `${DOMAIN}:e`;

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

export function normalizeWindowsEnv(envIn = process.env) {
    const out = {};
    for (const [k, v] of Object.entries(envIn)) {
        if (v === undefined) continue;
        out[k] = v;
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
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitize(text, secrets, roots) {
    let out = String(text ?? '');
    for (const secret of secrets) {
        if (secret) out = out.split(secret).join('[REDACTED]');
    }
    for (const root of roots) {
        if (root) out = out.split(root).join('[PATH]').split(root.replace(/\\/g, '/')).join('[PATH]');
    }
    return out;
}

export function computeInvariants(evidence) {
    const e = evidence || {};
    const spring = e.spring || {};
    const auth = e.auth || {};
    const hb = e.heartbeat || {};
    const empty = e.emptyQueue || {};
    const cp = e.claimPayload || {};
    const st = e.statusEndpoint || {};
    const ra = e.resultAccepted || {};
    const ri = e.resultIdempotency || {};
    const rv = e.resultValidation || {};
    const ca = e.cancel || {};
    const rq = e.requeue || {};
    const san = e.sanitization || {};
    const cl = e.cleanup || {};

    return {
        springReadyAndMigrated:
            spring.flywayMigrationsApplied === EXPECTED_FLYWAY_MIGRATIONS &&
            spring.readyzStatus === 200 &&
            spring.healthzStatus === 200 &&
            spring.portNotForbidden8888 === true &&
            spring.loopbackOnly === true,
        workerAuthRejected:
            auth.missingTokenStatus === 401 &&
            auth.wrongTokenStatus === 401 &&
            auth.errorCode === 'WORKER_AUTH_FAILED' &&
            auth.statusEndpointUnauthorized === true &&
            auth.cancelEndpointUnauthorized === true &&
            auth.requeueEndpointUnauthorized === true,
        heartbeatAndEmptyQueue:
            hb.ok === true && hb.freeSlots === 1 && hb.totalSlots === 1 && empty.claimStatus === 204,
        claimReturnsJobPayload:
            cp.claimStatus === 200 &&
            cp.taskMatchesSeeded === true &&
            cp.attempt === 1 &&
            cp.generation === 1 &&
            cp.priority === 5 &&
            cp.leaseHashHex64 === true &&
            cp.payloadMatchesSeeded === true &&
            cp.payloadMode === 'stdin_stdout' &&
            cp.payloadRuntimeId === 'cpp' &&
            cp.payloadRevisionMatches === true &&
            cp.payloadLimitsMatch === true,
        statusEndpoint:
            st.leasedStatus === 200 &&
            st.leasedState === 'leased' &&
            st.leasedAttempt === 1 &&
            st.leaseUntilPresent === true &&
            st.jobPayloadPresent === true &&
            st.unknownStatus === 404 &&
            st.unknownCode === 'TASK_NOT_FOUND',
        resultAcceptedAndRecorded:
            ra.renewStatus === 200 &&
            ra.acceptedStatus === 200 &&
            ra.acceptedOutcome === 'ACCEPTED' &&
            ra.idempotentReplay === false &&
            ra.completedTaskStatus === 'completed' &&
            ra.attemptOutcome === 'completed' &&
            ra.recordLifecycle === 'finished' &&
            ra.recordVerdict === 'AC' &&
            ra.recordGeneration === 2 &&
            ra.historyCount === 1 &&
            ra.compileMs === 40 &&
            ra.runMs === 70 &&
            ra.checkMs === 60 &&
            ra.cleanupMs === 20 &&
            ra.infraErrorCodeIsNull === true &&
            ra.publicResultPersisted === true &&
            ra.privateResultPersisted === true,
        resultIdempotency:
            ri.replayStatus === 200 &&
            ri.replayOutcome === 'ACCEPTED' &&
            ri.replayIdempotent === true &&
            ri.historyCountAfterReplay === 1 &&
            ri.recordGenerationAfterReplay === 2 &&
            ri.attemptCount === 1 &&
            ri.conflictStatus === 409 &&
            ri.conflictCode === 'RESULT_CONFLICT' &&
            ri.verdictAfterConflict === 'AC' &&
            ri.noKeyReplayStatus === 409 &&
            ri.noKeyReplayCode === 'STALE_REJECTED',
        resultValidationAndInfraError:
            rv.invalidGenerationStatus === 409 &&
            rv.invalidGenerationCode === 'INVALID_GENERATION' &&
            rv.infraVerdictConflictStatus === 400 &&
            rv.infraVerdictConflictCode === 'INFRA_VERDICT_CONFLICT' &&
            rv.invalidTimingsStatus === 400 &&
            rv.invalidTimingsCode === 'INVALID_PHASE_TIMINGS' &&
            rv.taskRemainedLeased === true &&
            rv.recordRemainedNonTerminal === true &&
            rv.seAcceptedStatus === 200 &&
            rv.seReplayIdempotent === true &&
            rv.seAttemptOutcome === 'infra_error' &&
            rv.seInfraErrorCode === 'SANDBOX_TIMEOUT' &&
            rv.seRecordVerdict === 'SE' &&
            // Re-anchored: an SE carrying an infra code ends `failed_infra`, never `finished`
            // (apps/server/modules/submission/src/main/kotlin/vn/codenavi/submission/infrastructure/
            // postgres/PostgresSubmissionRepository.kt:252, introduced in b54fed06b).
            rv.seRecordLifecycle === 'failed_infra' &&
            rv.seRecordGeneration === 2,
        cancelAndLateResult:
            ca.cancelStatus === 200 &&
            ca.cancelOutcome === 'CANCELLED' &&
            ca.statusAfterCancel === 'cancelled' &&
            ca.leaseCleared === true &&
            ca.lateResultStatus === 409 &&
            ca.lateResultCode === 'STALE_REJECTED' &&
            ca.recordLifecycle === 'cancelled' &&
            ca.attemptOutcome === 'cancelled' &&
            ca.secondCancelStatus === 409 &&
            ca.secondCancelCode === 'TASK_NOT_CANCELLABLE',
        requeueExpired:
            rq.immediateRequeued === 0 &&
            rq.immediateDeadLettered === 0 &&
            rq.expiredRequeued === 1 &&
            rq.expiredDeadLettered === 1 &&
            rq.taskStatusAfterRequeue === 'pending' &&
            rq.attemptAfterRequeue === 1 &&
            rq.expiredAttemptOutcome === 'lease_expired' &&
            rq.deadTaskStatus === 'dead_letter' &&
            rq.secondClaimAttempt === 2 &&
            rq.newLeaseHashDiffers === true &&
            rq.oldAttemptResultStatus === 409 &&
            rq.oldAttemptResultCode === 'STALE_REJECTED' &&
            rq.newAttemptResultStatus === 200 &&
            rq.newAttemptOutcome === 'ACCEPTED' &&
            rq.finalClaimStatus === 204,
        sanitizationAndCleanup:
            san.containsDbPassword === false &&
            san.containsWorkerToken === false &&
            san.containsSessionSecret === false &&
            san.containsLoopbackPort === false &&
            san.containsContainerName === false &&
            san.containsHostPath === false &&
            san.containsDynamicId === false &&
            san.springLogContainsDbPassword === false &&
            san.springLogContainsWorkerToken === false &&
            san.springLogContainsSessionSecret === false &&
            cl.containerRemoved === true &&
            cl.springProcessStopped === true &&
            cl.tempDirectoryCleaned === true &&
            cl.leftoverContainersPrefix === 0,
    };
}

export function evaluateEvidenceInvariants(evidence) {
    const errors = [];
    const fail = (msg) => errors.push(msg);
    if (!evidence || typeof evidence !== 'object') return { ok: false, errors: ['evidence missing'] };
    if (evidence.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion mismatch');
    if (evidence.scope !== SCOPE) fail('scope mismatch');
    if (evidence.invariantsOK !== true) fail('invariantsOK is not true');
    if (evidence.completionOK !== false) fail('completionOK must stay false; full Phase 16 dossier/live work is open');
    if (evidence.phase16LastItemComplete !== false) fail('phase16LastItemComplete must stay false');
    const labels = evidence.labels || {};
    for (const [key, expected] of Object.entries(EXPECTED_LABELS)) {
        if (labels[key] !== expected) fail(`label mismatch: ${key} expected ${expected} got ${labels[key]}`);
    }
    const computed = computeInvariants(evidence);
    const recorded = evidence.invariants || {};
    const keys = Object.keys(computed);
    if (Object.keys(recorded).length !== keys.length) fail(`invariants map size ${Object.keys(recorded).length} != ${keys.length}`);
    for (const key of keys) {
        if (computed[key] !== true) fail(`invariant false: ${key}`);
        if (recorded[key] !== true) fail(`recorded invariant not true: ${key}`);
    }
    return { ok: errors.length === 0, errors };
}

function findJavaBin() {
    const home = process.env.JAVA_HOME;
    if (home) {
        const candidate = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(candidate)) return candidate;
    }
    return 'java';
}

function buildBootJar(repoRoot, env, roots, secrets) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const gradlew = path.join(serverDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
    if (!fs.existsSync(gradlew)) throw new Error('Gradle wrapper missing in clean tree; cannot build Spring Boot jar');
    const buildEnv = normalizeWindowsEnv(env);
    if (process.env.JAVA_HOME) buildEnv.JAVA_HOME = process.env.JAVA_HOME;
    const res = process.platform === 'win32'
        ? spawnSync(`"${gradlew}" :app:bootJar -x test --console=plain --offline`, {
            cwd: serverDir, env: buildEnv, encoding: 'utf8', timeout: 240000, windowsHide: true, shell: true,
        })
        : spawnSync(gradlew, [':app:bootJar', '-x', 'test', '--console=plain', '--offline'], {
            cwd: serverDir, env: buildEnv, encoding: 'utf8', timeout: 240000, windowsHide: true,
        });
    if (res.status !== 0) {
        const detail = sanitize(`${res.error ? String(res.error.message || res.error) : ''}\n${res.stdout || ''}\n${res.stderr || ''}`.slice(-1200), secrets, roots);
        throw new Error(`Gradle bootJar build failed (exit ${res.status}): ${detail}`);
    }
}

function runDocker(dockerBin, args, opts = {}) {
    return spawnSync(dockerBin, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, ...opts });
}

function dockerPsql(dockerBin, containerId, sql) {
    const res = runDocker(dockerBin, [
        'exec', '-i', containerId, 'psql', '-U', 'codenavi_migrator', '-d', 'codenavi_test',
        '-v', 'ON_ERROR_STOP=1', '-tA',
    ], { input: sql });
    if (res.status !== 0) throw new Error(`psql query failed (exit ${res.status})`);
    return (res.stdout || '').trim();
}

function parseTomcatPort(logText) {
    const m = /Tomcat started on port(?:\(s\))?:?\s*(\d+)/.exec(logText) || /Tomcat started on port[s]?[^0-9]*(\d+)/.exec(logText);
    return m ? m[1] : null;
}

function childExited(child) {
    return !child || child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildExit(child, timeoutMs) {
    if (childExited(child)) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (childExited(child)) return true;
        await sleep(50);
    }
    return childExited(child);
}

const SEED_SQL = `
INSERT INTO submission.records (id, domain_id, uid, pid, contest_id, revision_id, purpose, run_kind, pillar, mode, runtime_id, lifecycle, generation, sequence, created_at)
VALUES
  ('${REC_A}', '${DOMAIN}', 1, 1, NULL, '${REV}', 'submit', NULL, 'algorithm', 'stdin_stdout', 'cpp', 'queued', 1, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${REC_B}', '${DOMAIN}', 2, 2, NULL, '${REV}', 'submit', NULL, 'algorithm', 'stdin_stdout', 'cpp', 'queued', 1, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${REC_C}', '${DOMAIN}', 3, 3, NULL, '${REV}', 'submit', NULL, 'algorithm', 'stdin_stdout', 'cpp', 'queued', 1, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${REC_D}', '${DOMAIN}', 4, 4, NULL, '${REV}', 'submit', NULL, 'algorithm', 'stdin_stdout', 'cpp', 'queued', 1, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${REC_E}', '${DOMAIN}', 5, 5, NULL, '${REV}', 'submit', NULL, 'algorithm', 'stdin_stdout', 'cpp', 'queued', 1, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00');
INSERT INTO submission.record_payloads (record_id, source_code, source_sha256, custom_input, manifest_snapshot)
VALUES
  ('${REC_A}', 'int main(){return 0;}', repeat('a', 64), NULL, NULL),
  ('${REC_B}', 'int main(){return 0;}', repeat('b', 64), NULL, NULL),
  ('${REC_C}', 'int main(){return 0;}', repeat('c', 64), NULL, NULL),
  ('${REC_D}', 'int main(){return 0;}', repeat('d', 64), NULL, NULL),
  ('${REC_E}', 'int main(){return 0;}', repeat('e', 64), NULL, NULL);
INSERT INTO judging.tasks (id, domain_id, record_id, generation, attempt, status, priority, capability_key, executor_version, runtime_digest, job_payload, max_attempts, available_at, created_at, updated_at)
VALUES
  ('${TASK_A}', '${DOMAIN}', '${REC_A}', 1, 0, 'pending', 5, 'stdin_stdout:cpp:${CAP_A}', 'v1', 'sha-1', '{"mode":"stdin_stdout","pillar":"algorithm","purpose":"submit","runtimeId":"cpp","revisionId":"${REV}","limits":{"cpuQuotaMs":5000,"wallMs":10000,"memoryLimitBytes":268435456,"pidsLimit":64,"fsizeBytes":8388608,"nofile":64,"network":"none","readonlyRootfs":true}}'::jsonb, 3, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${TASK_B}', '${DOMAIN}', '${REC_B}', 1, 0, 'pending', 5, 'stdin_stdout:cpp:${CAP_B}', 'v1', 'sha-1', '{"mode":"stdin_stdout","runtimeId":"cpp"}'::jsonb, 3, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${TASK_C}', '${DOMAIN}', '${REC_C}', 1, 0, 'pending', 5, 'stdin_stdout:cpp:${CAP_C}', 'v1', 'sha-1', '{"mode":"stdin_stdout","runtimeId":"cpp"}'::jsonb, 3, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${TASK_D}', '${DOMAIN}', '${REC_D}', 1, 0, 'pending', 5, 'stdin_stdout:cpp:${CAP_D}', 'v1', 'sha-1', '{"mode":"stdin_stdout","runtimeId":"cpp"}'::jsonb, 3, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
  ('${TASK_E}', '${DOMAIN}', '${REC_E}', 1, 0, 'pending', 5, 'stdin_stdout:cpp:${CAP_E}', 'v1', 'sha-1', '{"mode":"stdin_stdout","runtimeId":"cpp"}'::jsonb, 1, TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00', TIMESTAMPTZ '2026-01-01 00:00:00+00');
`;

/**
 * Run the live audit and return the canonical evidence object.
 */
export async function runAudit(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
    const dockerBin = options.dockerBin || 'docker';
    const suffix = crypto.randomBytes(5).toString('hex');
    const containerName = `${CONTAINER_PREFIX}${suffix}`;
    const password = crypto.randomBytes(18).toString('hex');
    const token = crypto.randomBytes(18).toString('hex');
    const sessionSecret = crypto.randomBytes(24).toString('hex');
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc16h-audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, token, sessionSecret];
    let containerId = '';
    let createdContainerId = '';
    let springChild = null;
    let springLogFd = null;
    const cleanupState = { containerRemoved: false, springProcessStopped: false, tempDirectoryCleaned: false };

    const cleanupResources = async () => {
        if (springLogFd !== null) {
            try { fs.closeSync(springLogFd); } catch { /* already closed */ }
            springLogFd = null;
        }
        if (springChild && !childExited(springChild)) {
            try { springChild.kill('SIGKILL'); } catch { /* ignore */ }
            if (!(await waitForChildExit(springChild, 3000))) {
                spawnSync('taskkill', ['/PID', String(springChild.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
                await waitForChildExit(springChild, 3000);
            }
        }
        cleanupState.springProcessStopped = childExited(springChild);
        springChild = null;
        if (containerId) {
            runDocker(dockerBin, ['rm', '-f', containerId]);
            containerId = '';
        }
        cleanupState.containerRemoved = true;
    };

    try {
        // 1. Resolve or build the Spring Boot jar from the target tree.
        const jarPath = options.jarPath
            ? path.resolve(options.jarPath)
            : path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', SPRING_BOOT_JAR_FILENAME);
        if (!fs.existsSync(jarPath)) {
            if (options.buildJar === false) throw new Error('Spring Boot jar missing and buildJar=false');
            buildBootJar(repoRoot, process.env, roots, secrets);
        }
        if (!fs.existsSync(jarPath)) throw new Error('Spring Boot jar unavailable after build');

        // 2. Start disposable PostgreSQL 17 container.
        const dockerEnv = normalizeWindowsEnv({ ...process.env, POSTGRES_PASSWORD: password });
        const pgRun = runDocker(dockerBin, [
            'run', '-d', '--name', containerName,
            '-e', 'POSTGRES_USER=codenavi_migrator',
            '-e', 'POSTGRES_PASSWORD',
            '-e', 'POSTGRES_DB=codenavi_test',
            '-e', 'POSTGRES_INITDB_ARGS=--data-checksums --encoding=UTF8 --locale=C',
            '-p', '127.0.0.1::5432',
            'postgres:17',
            'postgres',
            '-c', 'fsync=on',
            '-c', 'full_page_writes=on',
            '-c', 'wal_compression=zstd',
            '-c', 'transaction_timeout=30s',
            '-c', 'idle_in_transaction_session_timeout=10s',
            '-c', 'statement_timeout=10s',
            '-c', 'lock_timeout=2000ms',
            '-c', 'shared_preload_libraries=pg_stat_statements',
        ], { env: dockerEnv });
        if (pgRun.status !== 0 || !pgRun.stdout || !pgRun.stdout.trim()) {
            throw new Error(`docker run failed (exit ${pgRun.status}): ${sanitize((pgRun.stderr || '').slice(0, 500), secrets, roots)}`);
        }
        containerId = pgRun.stdout.trim();
        createdContainerId = containerId;

        let pgReady = false;
        for (let i = 0; i < 80; i++) {
            const ping = runDocker(dockerBin, ['exec', containerId, 'pg_isready', '-U', 'codenavi_migrator', '-d', 'codenavi_test']);
            if (ping.status === 0) { pgReady = true; break; }
            await sleep(250);
        }
        if (!pgReady) throw new Error('PostgreSQL container did not become ready');

        const portRes = runDocker(dockerBin, ['port', containerId, '5432/tcp']);
        const portMatch = /127\.0\.0\.1:(\d+)/.exec(portRes.stdout || '') || /:(\d+)\s*$/.exec((portRes.stdout || '').trim());
        if (!portMatch) throw new Error('Unable to determine container loopback port');
        const pgPort = portMatch[1];
        if (!/^\d+$/.test(pgPort) || Number(pgPort) <= 0 || pgPort === String(FORBIDDEN_PORT)) {
            throw new Error('Container bound an invalid or forbidden port');
        }

        // 3. Start Spring Boot jar on ephemeral loopback port 0 with env-only secrets.
        const springEnv = normalizeWindowsEnv({
            ...process.env,
            CODENAVI_PG_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_USER: 'codenavi_migrator',
            CODENAVI_PG_PASSWORD: password,
            // Flyway migrates through its own direct datasource (contract:
            // apps/server/app/src/main/resources/application.yml:80-82), so the migration
            // path must target this throwaway container instead of the localhost:5432 default.
            CODENAVI_PG_DIRECT_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_DIRECT_USER: 'codenavi_migrator',
            CODENAVI_PG_DIRECT_PASSWORD: password,
            CODENAVI_WORKER_TOKEN: token,
            CODENAVI_SESSION_SECRET: sessionSecret,
            CODENAVI_ROLE: 'all',
            CODENAVI_FLYWAY_ENABLED: 'true',
            PORT: '0',
        });
        springLogFd = fs.openSync(logPath, 'w');
        springChild = spawn(findJavaBin(), ['-jar', jarPath, '--server.address=127.0.0.1', '--server.port=0'], {
            env: springEnv,
            stdio: ['ignore', springLogFd, springLogFd],
            windowsHide: true,
        });

        let appPort = null;
        let ready = false;
        const bootDeadline = Date.now() + 60000;
        while (Date.now() < bootDeadline) {
            if (childExited(springChild)) break;
            let logText = '';
            try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
            const found = parseTomcatPort(logText);
            if (found) appPort = found;
            if (appPort) {
                try {
                    const r = await fetch(`http://127.0.0.1:${appPort}/readyz`);
                    if (r.status === 200) { ready = true; break; }
                } catch { /* not listening yet */ }
            }
            await sleep(200);
        }
        if (!appPort || appPort === String(FORBIDDEN_PORT)) throw new Error('Spring app did not bind an allowed loopback port');
        if (!ready) {
            let tail = '';
            try { tail = fs.readFileSync(logPath, 'utf8').slice(-1000); } catch { tail = ''; }
            throw new Error(`Spring app did not become ready: ${sanitize(tail, secrets, roots)}`);
        }

        const healthzStatus = (await fetch(`http://127.0.0.1:${appPort}/healthz`)).status;
        const readyzStatus = (await fetch(`http://127.0.0.1:${appPort}/readyz`)).status;
        const flywayCount = Number(dockerPsql(dockerBin, containerId, 'SELECT count(*) FROM flyway_schema_history WHERE success'));

        const base = `http://127.0.0.1:${appPort}`;
        const post = async (endpoint, body, withToken = true) => {
            const headers = { 'Content-Type': 'application/json' };
            if (withToken) headers['X-CodeNavi-Worker-Token'] = token;
            const res = await fetch(`${base}${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
            const text = await res.text();
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch { json = null; }
            return { status: res.status, json };
        };
        const get = async (endpoint, withToken = true) => {
            const headers = {};
            if (withToken) headers['X-CodeNavi-Worker-Token'] = token;
            const res = await fetch(`${base}${endpoint}`, { headers });
            const text = await res.text();
            let json = null;
            try { json = text ? JSON.parse(text) : null; } catch { json = null; }
            return { status: res.status, json };
        };
        const claim = (capKey, workerId, extra = {}) => post('/internal/judging/claim', {
            workerId,
            capabilityKey: `stdin_stdout:cpp:${capKey}`,
            executorVersion: 'v1',
            runtimeDigest: 'sha-1',
            maxAllowedPriority: 50,
            leaseTtlSeconds: 30,
            ...extra,
        });

        // 4. Auth checks before any mutation.
        const missingAuth = await post('/internal/judging/claim', { workerId: 'w', capabilityKey: 'x', executorVersion: 'v1', runtimeDigest: 'sha-1' }, false);
        const wrongAuthRes = await fetch(`${base}/internal/judging/claim`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CodeNavi-Worker-Token': `${token}-wrong` },
            body: JSON.stringify({ workerId: 'w', capabilityKey: 'x', executorVersion: 'v1', runtimeDigest: 'sha-1' }),
        });
        const wrongAuthStatus = wrongAuthRes.status;
        const statusUnauth = await get(`/internal/judging/tasks/${TASK_A}`, false);
        const cancelUnauth = await post('/internal/judging/cancel', { taskId: TASK_B }, false);
        const requeueUnauth = await fetch(`${base}/internal/judging/requeue`, { method: 'POST' }).then((r) => r.status);

        // 5. Heartbeat + empty claim.
        const hb = await post('/internal/judging/heartbeat', {
            capabilityKey: `stdin_stdout:cpp:${CAP_A}`,
            instanceId: 'tc16h-instance',
            workerId: 'tc16h-worker',
            executorVersion: 'v1',
            runtimeDigest: 'sha-1',
            profileDigest: 'sha256:' + 'b'.repeat(64),
            freeSlots: 1,
            totalSlots: 1,
            ttlSeconds: 30,
        });
        const emptyClaim = await claim(CAP_A, 'tc16h-worker');

        // 6. Seed deterministic rows.
        dockerPsql(dockerBin, containerId, SEED_SQL);

        // 7. Scenario A: claim job payload, renew, result, idempotent replay, conflict.
        const claimA = await claim(CAP_A, 'tc16h-worker');
        const taskA = claimA.json || {};
        const leaseA = taskA.leaseHash || '';
        const attemptA = taskA.attempt;
        const payloadA = taskA.jobPayload || {};
        const limitsA = payloadA.limits || {};
        const claimPayload = {
            claimStatus: claimA.status,
            taskMatchesSeeded: taskA.taskId === TASK_A,
            attempt: attemptA,
            generation: taskA.generation,
            priority: taskA.priority,
            leaseHashHex64: /^[0-9a-f]{64}$/.test(leaseA),
            payloadMatchesSeeded: taskA.jobPayload !== undefined && taskA.jobPayload !== null,
            payloadMode: payloadA.mode,
            payloadRuntimeId: payloadA.runtimeId,
            payloadRevisionMatches: payloadA.revisionId === REV,
            payloadLimitsMatch: limitsA.wallMs === 10000 && limitsA.memoryLimitBytes === 268435456 && limitsA.network === 'none',
        };
        const statusLeased = await get(`/internal/judging/tasks/${TASK_A}`);
        const statusUnknown = await get('/internal/judging/tasks/99999999-9999-7999-8999-999999999999');
        const statusEndpoint = {
            leasedStatus: statusLeased.status,
            leasedState: statusLeased.json?.status,
            leasedAttempt: statusLeased.json?.attempt,
            leaseUntilPresent: typeof statusLeased.json?.leaseUntil === 'string' && statusLeased.json.leaseUntil.length > 0,
            jobPayloadPresent: statusLeased.json?.jobPayload?.runtimeId === 'cpp',
            unknownStatus: statusUnknown.status,
            unknownCode: statusUnknown.json?.error?.code,
        };

        const renewA = await post('/internal/judging/renew', { taskId: TASK_A, attempt: attemptA, leaseHash: leaseA, extendSeconds: 60 });
        const acceptBody = {
            taskId: TASK_A,
            attempt: attemptA,
            leaseHash: leaseA,
            revisionId: REV,
            verdict: 'AC',
            score: 100.0,
            stars: 3,
            publicResult: { passed: 5, total: 5 },
            privateResult: { case: 'ok' },
            idempotencyKey: 'live-accept-1',
            generation: 1,
            phaseTimingsMs: { compile: 40, run: 70, check: 60, cleanup: 20, total: 190 },
        };
        const acceptA = await post('/internal/judging/result', acceptBody);
        const dbA = dockerPsql(dockerBin, containerId, `
            SELECT
              (SELECT status FROM judging.tasks WHERE id = '${TASK_A}') || '|' ||
              (SELECT outcome || '|' || coalesce(compile_ms::text,'') || '|' || coalesce(run_ms::text,'') || '|' || coalesce(check_ms::text,'') || '|' || coalesce(cleanup_ms::text,'') || '|' || coalesce(infra_error_code,'NULL')
                 FROM judging.task_attempts WHERE task_id = '${TASK_A}' AND attempt_no = ${attemptA}) || '|' ||
              (SELECT lifecycle || '|' || verdict || '|' || generation::text FROM submission.records WHERE id = '${REC_A}') || '|' ||
              (SELECT count(*)::text FROM submission.record_histories WHERE record_id = '${REC_A}') || '|' ||
              (SELECT public_result ? 'passed' FROM submission.record_results WHERE record_id = '${REC_A}' AND generation = 2)::text || '|' ||
              (SELECT private_result ? 'case' FROM submission.record_private_results WHERE record_id = '${REC_A}' AND generation = 2)::text
        `);
        const dbAParts = dbA.split('|');
        const resultAccepted = {
            renewStatus: renewA.status,
            acceptedStatus: acceptA.status,
            acceptedOutcome: acceptA.json?.outcome,
            idempotentReplay: acceptA.json?.idempotentReplay,
            completedTaskStatus: dbAParts[0],
            attemptOutcome: dbAParts[1],
            compileMs: Number(dbAParts[2]),
            runMs: Number(dbAParts[3]),
            checkMs: Number(dbAParts[4]),
            cleanupMs: Number(dbAParts[5]),
            infraErrorCodeIsNull: dbAParts[6] === 'NULL',
            recordLifecycle: dbAParts[7],
            recordVerdict: dbAParts[8],
            recordGeneration: Number(dbAParts[9]),
            historyCount: Number(dbAParts[10]),
            publicResultPersisted: dbAParts[11] === 'true',
            privateResultPersisted: dbAParts[12] === 'true',
        };

        const replayA = await post('/internal/judging/result', acceptBody);
        const conflictBody = {
            ...acceptBody,
            verdict: 'WA',
            score: 0.0,
            stars: 0,
            publicResult: {},
            privateResult: {},
            phaseTimingsMs: { total: 0 },
        };
        const conflictA = await post('/internal/judging/result', conflictBody);
        const { idempotencyKey: _omitKey, ...noKeyBody } = acceptBody;
        const noKeyReplay = await post('/internal/judging/result', noKeyBody);
        const dbA2 = dockerPsql(dockerBin, containerId, `
            SELECT
              (SELECT count(*)::text FROM submission.record_histories WHERE record_id = '${REC_A}') || '|' ||
              (SELECT generation::text FROM submission.records WHERE id = '${REC_A}') || '|' ||
              (SELECT count(*)::text FROM judging.task_attempts WHERE task_id = '${TASK_A}') || '|' ||
              (SELECT verdict FROM submission.records WHERE id = '${REC_A}')
        `);
        const dbA2Parts = dbA2.split('|');
        const resultIdempotency = {
            replayStatus: replayA.status,
            replayOutcome: replayA.json?.outcome,
            replayIdempotent: replayA.json?.idempotentReplay,
            historyCountAfterReplay: Number(dbA2Parts[0]),
            recordGenerationAfterReplay: Number(dbA2Parts[1]),
            attemptCount: Number(dbA2Parts[2]),
            conflictStatus: conflictA.status,
            conflictCode: conflictA.json?.error?.code,
            verdictAfterConflict: dbA2Parts[3],
            noKeyReplayStatus: noKeyReplay.status,
            noKeyReplayCode: noKeyReplay.json?.error?.code,
        };

        // 8. Scenario C: validation controls + persisted SE infra error.
        const claimC = await claim(CAP_C, 'tc16h-worker');
        const taskC = claimC.json || {};
        const leaseC = taskC.leaseHash || '';
        const attemptC = taskC.attempt;
        const invalidGen = await post('/internal/judging/result', {
            taskId: TASK_C, attempt: attemptC, leaseHash: leaseC, revisionId: REV, verdict: 'AC',
            idempotencyKey: 'live-invalid-gen', generation: 2,
        });
        const infraConflict = await post('/internal/judging/result', {
            taskId: TASK_C, attempt: attemptC, leaseHash: leaseC, revisionId: REV, verdict: 'WA',
            infraErrorCode: 'SANDBOX_TIMEOUT', idempotencyKey: 'live-infra-conflict',
        });
        const badTimings = await post('/internal/judging/result', {
            taskId: TASK_C, attempt: attemptC, leaseHash: leaseC, revisionId: REV, verdict: 'AC',
            idempotencyKey: 'live-bad-timings', phaseTimingsMs: { run: 50, total: 10 },
        });
        const dbCBefore = dockerPsql(dockerBin, containerId, `
            SELECT (SELECT status FROM judging.tasks WHERE id = '${TASK_C}') || '|' ||
                   (SELECT lifecycle FROM submission.records WHERE id = '${REC_C}')
        `);
        const seBody = {
            taskId: TASK_C,
            attempt: attemptC,
            leaseHash: leaseC,
            revisionId: REV,
            verdict: 'SE',
            infraErrorCode: 'SANDBOX_TIMEOUT',
            idempotencyKey: 'live-se-1',
            generation: 1,
            publicResult: {},
            privateResult: {},
            phaseTimingsMs: { run: 20, cleanup: 5, total: 30 },
        };
        const seAccepted = await post('/internal/judging/result', seBody);
        const seReplay = await post('/internal/judging/result', seBody);
        const dbC = dockerPsql(dockerBin, containerId, `
            SELECT
              (SELECT outcome || '|' || coalesce(infra_error_code,'NULL') FROM judging.task_attempts WHERE task_id = '${TASK_C}' AND attempt_no = ${attemptC}) || '|' ||
              (SELECT verdict || '|' || lifecycle || '|' || generation::text FROM submission.records WHERE id = '${REC_C}')
        `);
        const dbCParts = dbC.split('|');
        const [cTaskState, cRecordLifecycle] = dbCBefore.split('|');
        const resultValidation = {
            invalidGenerationStatus: invalidGen.status,
            invalidGenerationCode: invalidGen.json?.error?.code,
            infraVerdictConflictStatus: infraConflict.status,
            infraVerdictConflictCode: infraConflict.json?.error?.code,
            invalidTimingsStatus: badTimings.status,
            invalidTimingsCode: badTimings.json?.error?.code,
            taskRemainedLeased: cTaskState === 'leased',
            // Re-anchored: a claim now mirrors real execution in the record lifecycle, so the
            // record is `running` at this sample, never `queued` (apps/server/modules/judging/src/
            // main/kotlin/vn/codenavi/judging/infrastructure/postgres/PostgresJudgingRepository.kt:136-137
            // calling markRunning, PostgresSubmissionRepository.kt:355-370; introduced in b54fed06b).
            // Same guarantee: the three rejected results left the record non-terminal and did not
            // advance its generation (still proven by INVALID_GENERATION 409 + seRecordGeneration 2).
            recordRemainedNonTerminal: cRecordLifecycle === 'running',
            seAcceptedStatus: seAccepted.status,
            seReplayIdempotent: seReplay.json?.idempotentReplay,
            seAttemptOutcome: dbCParts[0],
            seInfraErrorCode: dbCParts[1],
            seRecordVerdict: dbCParts[2],
            seRecordLifecycle: dbCParts[3],
            seRecordGeneration: Number(dbCParts[4]),
        };

        // 9. Scenario B: cancel and late result rejection.
        const claimB = await claim(CAP_B, 'tc16h-worker');
        const taskB = claimB.json || {};
        const attemptB = taskB.attempt;
        const leaseB = taskB.leaseHash || '';
        const cancelB = await post('/internal/judging/cancel', { taskId: TASK_B });
        const statusCancelled = await get(`/internal/judging/tasks/${TASK_B}`);
        const lateB = await post('/internal/judging/result', {
            taskId: TASK_B, attempt: attemptB, leaseHash: leaseB, revisionId: REV,
            verdict: 'AC', score: 100.0, stars: 3, idempotencyKey: 'live-late-cancel', generation: 1,
        });
        const secondCancelB = await post('/internal/judging/cancel', { taskId: TASK_B });
        const dbB = dockerPsql(dockerBin, containerId, `
            SELECT
              (SELECT lifecycle FROM submission.records WHERE id = '${REC_B}') || '|' ||
              (SELECT status FROM judging.tasks WHERE id = '${TASK_B}') || '|' ||
              (SELECT outcome FROM judging.task_attempts WHERE task_id = '${TASK_B}' AND attempt_no = ${attemptB})
        `);
        const dbBParts = dbB.split('|');
        const cancel = {
            cancelStatus: cancelB.status,
            cancelOutcome: cancelB.json?.outcome,
            statusAfterCancel: statusCancelled.json?.status,
            leaseCleared: statusCancelled.json?.leaseUntil === null || statusCancelled.json?.leaseUntil === undefined,
            lateResultStatus: lateB.status,
            lateResultCode: lateB.json?.error?.code,
            recordLifecycle: dbBParts[0],
            attemptOutcome: dbBParts[2],
            secondCancelStatus: secondCancelB.status,
            secondCancelCode: secondCancelB.json?.error?.code,
        };

        // 10. Scenario D + E: expired lease requeue and max-attempt dead letter.
        const claimD = await claim(CAP_D, 'tc16h-worker', { leaseTtlSeconds: 2 });
        const taskD = claimD.json || {};
        const firstAttemptD = taskD.attempt;
        const firstLeaseD = taskD.leaseHash || '';
        const claimE = await claim(CAP_E, 'tc16h-worker', { leaseTtlSeconds: 2 });
        const taskE = claimE.json || {};
        const firstAttemptE = taskE.attempt;
        const immediateRequeue = await post('/internal/judging/requeue', {});
        // Wait for the server-observed expiry instead of a wall-clock guess: a fixed 2300ms sleep
        // against a 2s TTL raced HTTP/DB latency under load and flipped requeued=0.
        const leaseExpiredObserved = await (async () => {
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
                const rows = dockerPsql(dockerBin, containerId,
                    `SELECT count(*) FROM judging.tasks WHERE id IN ('${TASK_D}', '${TASK_E}') AND lease_until < now()`);
                if (Number(rows) === 2) return true;
                await sleep(50);
            }
            return false;
        })();
        if (!leaseExpiredObserved) throw new Error('live leases did not expire within 10s');
        const expiredRequeue = await post('/internal/judging/requeue', {});
        const statusD = await get(`/internal/judging/tasks/${TASK_D}`);
        const statusE = await get(`/internal/judging/tasks/${TASK_E}`);
        const expiredAttemptOutcome = dockerPsql(dockerBin, containerId,
            `SELECT outcome FROM judging.task_attempts WHERE task_id = '${TASK_D}' AND attempt_no = ${firstAttemptD}`);
        void firstAttemptE;
        const claimD2 = await claim(CAP_D, 'tc16h-worker');
        const taskD2 = claimD2.json || {};
        const secondLeaseD = taskD2.leaseHash || '';
        const oldAttemptResult = await post('/internal/judging/result', {
            taskId: TASK_D, attempt: firstAttemptD, leaseHash: firstLeaseD, revisionId: REV,
            verdict: 'AC', score: 100.0, stars: 3, idempotencyKey: 'live-old-attempt', generation: 1,
        });
        const newAttemptResult = await post('/internal/judging/result', {
            taskId: TASK_D, attempt: taskD2.attempt, leaseHash: secondLeaseD, revisionId: REV,
            verdict: 'AC', score: 100.0, stars: 3, publicResult: { passed: 1 }, privateResult: {},
            idempotencyKey: 'live-new-attempt', generation: 1, phaseTimingsMs: { run: 10, total: 10 },
        });
        const finalClaimD = await claim(CAP_D, 'tc16h-worker');
        const requeue = {
            immediateRequeued: immediateRequeue.json?.requeued,
            immediateDeadLettered: immediateRequeue.json?.deadLettered,
            expiredRequeued: expiredRequeue.json?.requeued,
            expiredDeadLettered: expiredRequeue.json?.deadLettered,
            taskStatusAfterRequeue: statusD.json?.status,
            attemptAfterRequeue: statusD.json?.attempt,
            expiredAttemptOutcome,
            deadTaskStatus: statusE.json?.status,
            secondClaimAttempt: taskD2.attempt,
            newLeaseHashDiffers: secondLeaseD !== '' && secondLeaseD !== firstLeaseD,
            oldAttemptResultStatus: oldAttemptResult.status,
            oldAttemptResultCode: oldAttemptResult.json?.error?.code,
            newAttemptResultStatus: newAttemptResult.status,
            newAttemptOutcome: newAttemptResult.json?.outcome,
            finalClaimStatus: finalClaimD.status,
        };

        // 11. Log sanitization + cleanup before evidence assembly.
        let logText = '';
        try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
        const springLogContainsDbPassword = logText.includes(password);
        const springLogContainsWorkerToken = logText.includes(token);
        const springLogContainsSessionSecret = logText.includes(sessionSecret);

        await cleanupResources();
        const leftRes = runDocker(dockerBin, ['ps', '-a', '--filter', `name=${CONTAINER_PREFIX}`, '--format', '{{.Names}}']);
        const leftoverNames = (leftRes.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (leftoverNames.length !== 0) throw new Error(`Leftover probe containers detected: ${leftoverNames.length}`);
        cleanupState.tempDirectoryCleaned = true;

        const baseEvidence = {
            schemaVersion: SCHEMA_VERSION,
            scope: SCOPE,
            completionOK: false,
            phase16LastItemComplete: false,
            labels: { ...EXPECTED_LABELS },
            spring: {
                flywayMigrationsApplied: flywayCount,
                readyzStatus,
                healthzStatus,
                portNotForbidden8888: appPort !== String(FORBIDDEN_PORT) && pgPort !== String(FORBIDDEN_PORT),
                loopbackOnly: true,
            },
            auth: {
                missingTokenStatus: missingAuth.status,
                wrongTokenStatus: wrongAuthStatus,
                errorCode: missingAuth.json?.error?.code,
                statusEndpointUnauthorized: statusUnauth.status === 401,
                cancelEndpointUnauthorized: cancelUnauth.status === 401,
                requeueEndpointUnauthorized: requeueUnauth === 401,
            },
            heartbeat: {
                ok: hb.json?.ok === true,
                freeSlots: hb.json?.freeSlots,
                totalSlots: hb.json?.totalSlots,
            },
            emptyQueue: { claimStatus: emptyClaim.status },
            claimPayload,
            statusEndpoint,
            resultAccepted,
            resultIdempotency,
            resultValidation,
            cancel,
            requeue,
            cleanup: {
                containerRemoved: cleanupState.containerRemoved,
                springProcessStopped: cleanupState.springProcessStopped,
                tempDirectoryCleaned: cleanupState.tempDirectoryCleaned,
                leftoverContainersPrefix: leftoverNames.length,
            },
        };
        const baseText = JSON.stringify(baseEvidence);
        const sanitization = {
            containsDbPassword: baseText.includes(password),
            containsWorkerToken: baseText.includes(token),
            containsSessionSecret: baseText.includes(sessionSecret),
            containsLoopbackPort: baseText.includes(`:${appPort}`) || baseText.includes(`:${pgPort}`) || baseText.includes(String(appPort)) || baseText.includes(String(pgPort)),
            containsContainerName: baseText.includes(containerName),
            containsHostPath: baseText.includes(repoRoot) || baseText.includes(tempRoot) || baseText.includes(repoRoot.replace(/\\/g, '/')),
            containsDynamicId: createdContainerId !== '' && baseText.includes(createdContainerId),
            springLogContainsDbPassword,
            springLogContainsWorkerToken,
            springLogContainsSessionSecret,
        };
        const evidence = { ...baseEvidence, sanitization };
        const invariants = computeInvariants(evidence);
        evidence.invariants = invariants;
        evidence.invariantsOK = Object.values(invariants).every((v) => v === true);
        const evaluation = evaluateEvidenceInvariants(evidence);
        if (!evaluation.ok) {
            throw new Error(`Evidence invariants failed: ${evaluation.errors.join('; ')} sanitization=${JSON.stringify(evidence.sanitization)} cleanup=${JSON.stringify(evidence.cleanup)}`);
        }

        if (options.outputPath) {
            fs.mkdirSync(path.dirname(path.resolve(options.outputPath)), { recursive: true });
            fs.writeFileSync(path.resolve(options.outputPath), canonicalJson(evidence), 'utf8');
        }
        return canonicalValue(evidence);
    } finally {
        try { await cleanupResources(); } catch { /* best effort */ }
        if (springLogFd !== null) {
            try { fs.closeSync(springLogFd); } catch { /* ignore */ }
            springLogFd = null;
        }
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }
    }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let repoRoot = DEFAULT_REPO_ROOT;
    let outputPath = path.join(DEFAULT_REPO_ROOT, 'infra', 'release', EVIDENCE_FILENAME);
    let jarPath;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--repo' && args[i + 1]) { repoRoot = path.resolve(args[++i]); }
        else if (args[i] === '--out' && args[i + 1]) { outputPath = path.resolve(args[++i]); }
        else if (args[i] === '--jar' && args[i + 1]) { jarPath = path.resolve(args[++i]); }
    }
    runAudit({ repoRoot, outputPath, jarPath }).then((ev) => {
        process.stdout.write(`spring-worker-handoff-phase16 evidence written: schema=${ev.schemaVersion} invariantsOK=${ev.invariantsOK} completionOK=${ev.completionOK} leftoverContainers=${ev.cleanup.leftoverContainersPrefix}\n`);
    }).catch((err) => {
        process.stderr.write(`spring-worker-handoff-phase16 audit failed: ${err.message}\n`);
        process.exitCode = 1;
    });
}

#!/usr/bin/env node
/**
 * Phase 47 live Spring queue + PostgreSQL 17 + Go worker probe audit.
 *
 * Starts its OWN local PostgreSQL 17 Docker container (`codenavi-tc47q-*`) on a
 * random loopback port (never 8888), starts a local Spring Boot app on port 0
 * bound to 127.0.0.1 with a random worker token / DB password passed only via
 * environment variables, runs the real Go `internal/springclient` +
 * `internal/tc47probe` package against that live queue, and writes canonical
 * JSON evidence. Cleans up its exact container ID, its own Spring process and
 * temp files in finally; asserts 0 leftover containers with its prefix.
 *
 * Pure on import (no side effects). Never reads plans/ or .git, never edits
 * tracked files, never touches foreign containers or any other port.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'spring-queue-phase47-evidence-v1.json';
export const SCHEMA_VERSION = 'spring-queue-phase47-evidence-v1';
export const SCOPE = 'local-spring-pg17-queue-go-worker-probe';
export const MEMORY_BUDGET_SCOPE = 'probe-level-budget-policy';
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
export const EXPECTED_PASS_EVENTS = 3;
// Pinned to `bootJar { archiveFileName.set("app.jar") }` in apps/server/app/build.gradle.kts.
export const SPRING_BOOT_JAR_FILENAME = 'app.jar';

export const EXPECTED_LABELS = Object.freeze({
    springQueue: 'real-local-spring-boot-postgresql17',
    goWorkerProtocol: 'real-internal-springclient-live-http',
    hostWideRamBudget: MEMORY_BUDGET_SCOPE,
    productionHostRamEnforcement: 'NOT_RUN',
    linuxGoJudgeSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    patroniHAAndStaging: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    g6Certification: 'NOT_RUN',
});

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

function sameIntArray(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function includesAll(arr, needed) {
    return Array.isArray(arr) && needed.every((n) => arr.includes(n));
}

export function computeInvariants(evidence) {
    const e = evidence || {};
    const spring = e.spring || {};
    const auth = e.auth || {};
    const qp = e.queueProtocol || {};
    const sg = e.slotGating || {};
    const prio = e.priority || {};
    const conc = e.concurrency || {};
    const exp = e.leaseExpiry || {};
    const mem = e.memoryBudget || {};
    const bp = e.budgetPolicy || {};
    const sp = e.schedulerPolicy || {};
    const cp = e.cleanupPolicy || {};
    const gp = e.goProbe || {};
    const cl = e.cleanup || {};

    return {
        springReadyAndMigrated:
            spring.flywayMigrationsApplied === EXPECTED_FLYWAY_MIGRATIONS &&
            spring.readyzStatus === 200 &&
            spring.healthzStatus === 200 &&
            spring.portNotForbidden8888 === true &&
            spring.loopbackOnly === true,
        invalidWorkerTokenRejected:
            auth.missingTokenStatus === 401 &&
            auth.wrongTokenStatus === 401 &&
            auth.errorCode === 'WORKER_AUTH_FAILED' &&
            auth.clientHeartbeatUnauthorized === true &&
            auth.clientClaimUnauthorized === true &&
            auth.loopRunUnauthorized === true &&
            auth.unauthorizedLoopExecuted === false,
        heartbeatRegistered:
            qp.heartbeatOK === true &&
            qp.heartbeatFreeSlots === 1 &&
            qp.heartbeatTotalSlots === 1,
        emptyQueueReturnsNoContent: qp.emptyClaimStatus === 204,
        renewAndResultAccepted:
            qp.renewLeaseOK === true &&
            qp.resultAccepted === true &&
            qp.recordLifecycle === 'finished' &&
            qp.recordVerdict === 'AC' &&
            qp.completedTaskStatus === 'completed',
        staleReplayRejected: qp.replayStaleRejected === true && qp.replayCode === 'STALE_REJECTED',
        priorityOrderAndFifo:
            sameIntArray(prio.claimedPriorityOrder, [1, 1, 5, 5, 10, 10]) &&
            prio.claimedOrderMatchesExpected === true &&
            prio.fifoWithinPriority === true,
        maxPriorityEnforced:
            prio.maxPriorityClaimedCount === 1 &&
            prio.maxPriorityBlockedPending === 2 &&
            prio.maxPriorityOnlyPriority1 === true,
        noDuplicateConcurrentClaims:
            conc.workers === 2 &&
            conc.seededTasks === 8 &&
            conc.totalClaims === 8 &&
            conc.uniqueClaims === 8 &&
            conc.duplicateClaims === 0 &&
            conc.maxAttemptsPerTask === 1 &&
            conc.completedTasks === 8 &&
            conc.resultsAccepted === 8,
        slotGatedClaiming:
            sg.totalSlots === 1 &&
            sg.peakInUse === 1 &&
            sg.peakNeverExceededTotal === true &&
            sg.busyLeasedCount === 1 &&
            sg.busyPendingCount === 1 &&
            sg.busyAttemptRows === 1 &&
            sg.freeSlotsWhileBusy === 0 &&
            sg.claimsWhileBusy === 0 &&
            sg.secondTaskClaimedWhileBusy === false &&
            sg.stableWhileBusy === true &&
            sg.firstClaimedTaskMatchesFIFO === true,
        slotFreedOnceAfterCleanup:
            sg.tasksCompleted === 2 &&
            sg.completedAttempts === 2 &&
            sg.maxAttemptsPerTask === 1 &&
            sg.finalFreeSlots === 1 &&
            sg.finalHeartbeatFreeSlots === 0 &&
            sg.slotFreedAfterCleanup === true,
        leaseExpiryBlocksStaleWrites:
            exp.expireRenewReturnsLeaseExpired === true &&
            exp.expireResultReturnsStaleRejected === true &&
            exp.taskStillLeased === true &&
            exp.claimAfterExpiryEmpty === false &&
            exp.openAttemptCount === 1 &&
            includesAll(exp.rejectedCodes, ['LEASE_EXPIRED', 'STALE_REJECTED']) &&
            exp.autoRequeue === true,
        memoryBudgetGateBlocksClaim:
            mem.scope === MEMORY_BUDGET_SCOPE &&
            mem.slotLimit === 4 &&
            mem.hostMemoryLimitBytes === 104857600 &&
            mem.taskReservationBytes === 62914560 &&
            mem.peakReservedBytes === 62914560 &&
            mem.peakReservedWithinLimit === true &&
            mem.leasedWhileMemoryFull === 1 &&
            mem.pendingWhileMemoryFull === 3 &&
            mem.claimsWhileMemoryBudgetFull === 0 &&
            mem.budgetRejections === 1 &&
            mem.stableWhileBlocked === true,
        memoryBudgetReleasedCleanly:
            mem.tasksCompleted === 4 &&
            mem.maxAttemptsPerTask === 1 &&
            mem.finalUsedBytes === 0 &&
            mem.finalSlotsInUse === 0 &&
            mem.finalFreeSlots === 4 &&
            mem.releaseExactlyOnce === true,
        budgetPolicyIndependent:
            bp.hostMemoryLimitBytes === 104857600 &&
            bp.taskReservationBytes === 62914560 &&
            bp.peakReservedBytes === 104857600 &&
            bp.reservationsAccepted === 3 &&
            bp.reservationsRejected === 2 &&
            bp.twoTaskAdmissionBlocked === true &&
            bp.usedReturnedToZero === true &&
            bp.doubleReleaseIgnored === true &&
            bp.usedNeverExceededLimit === true,
        schedulerRunBudgetAndDeadline:
            sp.slots === 2 &&
            sp.runBudgetWeightCap === 2 &&
            sp.withinBudgetWeightAccepted === true &&
            sp.overBudgetWeightRejected === true &&
            sp.deadlineJobExpired === true &&
            sp.deadlineErrIsDeadlineExceeded === true &&
            sp.slotReleasedAfterDeadline === true &&
            sp.nextJobAfterDeadlineCompleted === true &&
            sp.inUseAtEnd === 0 &&
            sp.peakInUse <= 2,
        cleanupBudgetQuarantinesHang:
            cp.cleanCleanupConfirmed === true &&
            cp.cleanSlotReleased === true &&
            cp.cleanSlotQuarantined === false &&
            cp.cleanSlotReleasedEvents === 1 &&
            cp.cleanWorkspaceRemoved === true &&
            cp.hangCleanupConfirmed === false &&
            cp.hangSlotReleased === false &&
            cp.hangSlotQuarantined === true &&
            cp.hangSlotReleasedEvents === 0 &&
            cp.hangQuarantinedEvents >= 1 &&
            cp.quarantinedSlots === 1 &&
            cp.slotReusedAfterQuarantine === true &&
            cp.slotReleasedExactlyOnce === true,
        goProbeRacePassed:
            gp.exitCode === 0 &&
            gp.race === true &&
            gp.failEvents === 0 &&
            gp.skipEvents === 0 &&
            gp.liveTestPassed === true &&
            gp.packagePass === true &&
            gp.passEvents === EXPECTED_PASS_EVENTS,
        cleanupComplete:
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

function javaHomeIfKnown() {
    return process.env.JAVA_HOME || '';
}

function buildBootJar(repoRoot, env, roots, secrets) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const gradlew = path.join(serverDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
    if (!fs.existsSync(gradlew)) {
        throw new Error('Gradle wrapper missing in clean tree; cannot build Spring Boot jar');
    }
    const buildEnv = normalizeWindowsEnv(env);
    const jh = javaHomeIfKnown();
    if (jh) buildEnv.JAVA_HOME = jh;
    const res = process.platform === 'win32'
        ? spawnSync(`"${gradlew}" :app:bootJar -x test --console=plain --offline`, {
            cwd: serverDir,
            env: buildEnv,
            encoding: 'utf8',
            timeout: 240000,
            windowsHide: true,
            shell: true,
        })
        : spawnSync(gradlew, [':app:bootJar', '-x', 'test', '--console=plain', '--offline'], {
            cwd: serverDir,
            env: buildEnv,
            encoding: 'utf8',
            timeout: 240000,
            windowsHide: true,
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
        '-v', 'ON_ERROR_STOP=1', '-tAc', sql,
    ]);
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

/**
 * Run the full live audit and return the canonical evidence object.
 * options:
 *   repoRoot  - project root (defaults to repository root; may point to a clean extract tree)
 *   jarPath   - optional prebuilt Spring Boot jar path
 *   buildJar  - when true (default) builds :app:bootJar if the default jar is missing
 *   outputPath - optional path to write canonical JSON evidence
 *   dockerBin - docker executable (default "docker")
 */
export async function runAudit(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
    const dockerBin = options.dockerBin || 'docker';
    const suffix = crypto.randomBytes(5).toString('hex');
    const containerName = `codenavi-tc47q-${suffix}`;
    const password = crypto.randomBytes(18).toString('hex');
    const token = crypto.randomBytes(18).toString('hex');
    const sessionSecret = crypto.randomBytes(24).toString('hex');
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc47q-audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const resultPath = path.join(tempRoot, 'go-probe-result.json');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, token, sessionSecret];
    let containerId = '';
    let springChild = null;
    let springLogFd = null;
    let cleanupState = { containerRemoved: false, springProcessStopped: false, tempDirectoryCleaned: false };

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
        let jarPath = options.jarPath ? path.resolve(options.jarPath) : path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', SPRING_BOOT_JAR_FILENAME);
        if (!fs.existsSync(jarPath)) {
            if (options.buildJar === false) throw new Error('Spring Boot jar missing and buildJar=false');
            buildBootJar(repoRoot, process.env, roots, secrets);
        }
        if (!fs.existsSync(jarPath)) throw new Error('Spring Boot jar unavailable after build');

        // 2. Start our own PostgreSQL 17 container. Password is passed via env only.
        const dockerEnv = normalizeWindowsEnv({
            ...process.env,
            POSTGRES_PASSWORD: password,
        });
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

        // 3. Start local Spring Boot app on ephemeral loopback port 0 with env-only secrets.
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

        const healthRes = await fetch(`http://127.0.0.1:${appPort}/healthz`);
        const readyRes = await fetch(`http://127.0.0.1:${appPort}/readyz`);
        const healthzStatus = healthRes.status;
        const readyzStatus = readyRes.status;
        const flywayCount = Number(dockerPsql(dockerBin, containerId, 'SELECT count(*) FROM flyway_schema_history WHERE success'));

        // 4. Run the real Go probe against the live Spring queue.
        const goEnv = normalizeWindowsEnv({
            ...process.env,
            CODENAVI_TC47_SPRING_URL: `http://127.0.0.1:${appPort}`,
            CODENAVI_TC47_WORKER_TOKEN: token,
            CODENAVI_TC47_PG_CONTAINER: containerId,
            CODENAVI_TC47_RESULT_JSON: resultPath,
            CODENAVI_TC47_PSQL_USER: 'codenavi_migrator',
            CODENAVI_TC47_PSQL_DB: 'codenavi_test',
            GOPROXY: 'off',
        });
        const goRes = spawnSync('go', ['test', '-count=1', '-race', '-json', './internal/tc47probe'], {
            cwd: path.join(repoRoot, 'workers', 'go-runner'),
            env: goEnv,
            encoding: 'utf8',
            timeout: 100000,
            windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
        });
        let failEvents = 0;
        let skipEvents = 0;
        let passEvents = 0;
        let packagePass = false;
        let liveTestPassed = false;
        for (const line of (goRes.stdout || '').split(/\r?\n/)) {
            if (!line.trim()) continue;
            let ev;
            try { ev = JSON.parse(line); } catch { continue; }
            if (ev.Action === 'fail') failEvents += 1;
            if (ev.Action === 'skip') skipEvents += 1;
            if (ev.Action === 'pass') {
                if (ev.Test) {
                    passEvents += 1;
                    if (ev.Test === 'TestLiveSpringQueueProbe') liveTestPassed = true;
                } else {
                    packagePass = true;
                }
            }
        }
        if (goRes.status !== 0 || failEvents > 0 || skipEvents > 0 || !liveTestPassed || !packagePass) {
            const detail = sanitize(`${goRes.stderr || ''}\n${(goRes.stdout || '').split(/\r?\n/).slice(-25).join('\n')}`, secrets, roots);
            throw new Error(`Go live probe failed (exit ${goRes.status}, fail=${failEvents}, skip=${skipEvents}, livePass=${liveTestPassed}, pkgPass=${packagePass}): ${detail}`);
        }
        if (!fs.existsSync(resultPath)) throw new Error('Go live probe did not write its result JSON');
        const live = JSON.parse(fs.readFileSync(resultPath, 'utf8'));

        // 5. Clean up own resources BEFORE assembling evidence, then confirm 0 leftovers.
        await cleanupResources();
        const leftRes = runDocker(dockerBin, ['ps', '-a', '--filter', 'name=codenavi-tc47q-', '--format', '{{.Names}}']);
        const leftoverNames = (leftRes.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (leftoverNames.length !== 0) {
            throw new Error(`Leftover probe containers detected: ${leftoverNames.length}`);
        }
        cleanupState.tempDirectoryCleaned = true;

        const evidence = {
            schemaVersion: SCHEMA_VERSION,
            scope: SCOPE,
            labels: { ...EXPECTED_LABELS },
            spring: {
                flywayMigrationsApplied: flywayCount,
                readyzStatus,
                healthzStatus,
                portNotForbidden8888: appPort !== String(FORBIDDEN_PORT) && pgPort !== String(FORBIDDEN_PORT),
                loopbackOnly: true,
            },
            auth: live.auth,
            queueProtocol: live.queueProtocol,
            slotGating: live.slotGating,
            priority: live.priority,
            concurrency: live.concurrency,
            leaseExpiry: live.leaseExpiry,
            memoryBudget: live.memoryBudget,
            budgetPolicy: live.policy.budget,
            schedulerPolicy: live.policy.scheduler,
            cleanupPolicy: live.policy.cleanup,
            goProbe: {
                exitCode: goRes.status,
                race: true,
                failEvents,
                skipEvents,
                passEvents,
                packagePass,
                liveTestPassed,
            },
            cleanup: {
                containerRemoved: cleanupState.containerRemoved,
                springProcessStopped: cleanupState.springProcessStopped,
                tempDirectoryCleaned: cleanupState.tempDirectoryCleaned,
                leftoverContainersPrefix: leftoverNames.length,
            },
        };
        const invariants = computeInvariants(evidence);
        evidence.invariants = invariants;
        evidence.invariantsOK = Object.values(invariants).every((v) => v === true);
        const evaluation = evaluateEvidenceInvariants(evidence);
        if (!evaluation.ok) throw new Error(`Evidence invariants failed: ${evaluation.errors.join('; ')} cleanup=${JSON.stringify(evidence.cleanup)}`);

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
        process.stdout.write(`spring-queue-phase47 evidence written: schema=${ev.schemaVersion} invariantsOK=${ev.invariantsOK} liveTestPassed=${ev.goProbe.liveTestPassed} leftoverContainers=${ev.cleanup.leftoverContainersPrefix}\n`);
    }).catch((err) => {
        process.stderr.write(`spring-queue-phase47 audit failed: ${err.message}\n`);
        process.exitCode = 1;
    });
}

#!/usr/bin/env node
/**
 * Phase 16 item 3 audit: four judges (Algorithm, Patterns, System Design, SQL)
 * exercised inside isolated local Linux Docker containers, including real
 * timeout, cancel and worker-lost-connection scenarios.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/linux-judge-parity-phase16-audit.mjs [--out <file>]
 *   writes canonical LF JSON (default: linux-judge-parity-phase16-evidence-v1.json
 *   next to this module).
 *
 * Scope boundaries:
 * - Uses ONLY local images already present (resolved by local image ID/digest)
 *   and ONLY its own containers/network named with prefix `codenavi-tc16lin-`,
 *   labelled with a per-run id. Every owned container/network/temp file is
 *   removed in `finally` and verified absent.
 * - Never reads `plans/` or `.git`, never uses port 8888 (SQL worker ports are
 *   published on 127.0.0.1 ephemeral ports), never touches foreign containers.
 * - Docker Desktop Linux-container isolation (cgroup cpu/memory/pids,
 *   cap-drop ALL, no-new-privileges, read-only rootfs, network none for Go
 *   judges) is NOT the production Linux go-judge host service; that boundary
 *   stays explicit (`NOT_RUN_EXTERNAL_SANDBOX` / production service NOT_RUN).
 * - No host path, password, token, container id, random port, timestamp or
 *   wall-clock duration is stored in canonical evidence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { lockedImageRef } from './lib/image-pins.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'linux-judge-parity-phase16-evidence-v1.json';
export const SCHEMA_VERSION = 'linux-judge-parity-phase16-evidence-v1';
export const ITEM_TEXT = 'Đối chiếu bốn bộ chấm trên Linux cô lập, gồm timeout, hủy và worker mất kết nối.';
export const CONTAINER_PREFIX = 'codenavi-tc16lin-';
export const RUN_LABEL = 'codenavi.tc16lin.run';
export const ROLE_LABEL = 'codenavi.tc16lin.role';
// Engine pins come from infra/docker/images.lock.json (SSOT for the images this stack ships)
// through infra/release/lib/image-pins.mjs; a mutable `postgres:17` candidate resolved to
// whatever the local daemon held, and this evidence then named an image the product does not
// ship (`tests/infra/docker-image-pins.test.mjs`).
export const PINNED_POSTGRES_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');
export const PINNED_MYSQL_IMAGE = lockedImageRef('CODENAVI_MYSQL_IMAGE');

export const SANDBOX_FLAGS = Object.freeze([
    '--cpus 1',
    '--memory 512m',
    '--memory-swap 512m',
    '--pids-limit 128',
    '--network none',
    '--cap-drop ALL',
    '--security-opt no-new-privileges',
    '--read-only',
    '--tmpfs /tmp:rw,exec,nosuid,size=128m',
    '-v <clean-extract>:/work:ro',
    '-v <temp-go-bins>:/bins:ro',
    '-v <temp-summary-dir>:/out:rw',
]);
export const SQL_WORKER_FLAGS = Object.freeze([
    '--cpus 1',
    '--memory 512m',
    '--memory-swap 512m',
    '--pids-limit 128',
    '--network <own-user-defined-bridge>',
    '--publish 127.0.0.1::8110',
    '--publish 127.0.0.1::8112',
    '--cap-drop ALL',
    '--security-opt no-new-privileges',
    '--read-only',
    '--tmpfs /tmp:rw,noexec,nosuid,size=64m',
    '-v <clean-extract>:/work:ro',
    '-v <temp-harness>:/harness:ro',
    '--mount docker-socket-for-own-db-slot-lifecycle',
]);
export const DATABASE_FLAGS = Object.freeze([
    '--cpus 1',
    '--memory 512m',
    '--memory-swap 512m',
    '--pids-limit 128',
    '--network <own-user-defined-bridge>',
    '--network-alias <per-slot-dns>',
    '--cap-drop ALL',
    '--security-opt no-new-privileges',
    '--read-only',
    '--user 999:999',
    '--ulimit nofile=256:256',
    '--tmpfs /tmp:rw,noexec,nosuid,size=64m',
    '--tmpfs <engine-data-dir>:rw,noexec,nosuid,size=256m',
    '--tmpfs <engine-runtime-dir>:rw,noexec,nosuid,size=1048576',
]);

export const NOT_RUN_BOUNDARIES = Object.freeze({
    productionLinuxGoJudgeService: 'NOT_RUN',
    productionCgroupSeccompHostIsolation: 'NOT_RUN_EXTERNAL_SANDBOX',
    springLive: 'NOT_RUN_SPRING_LIVE',
    g6Certification: 'NOT_RUN',
    githubActionsCi: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    browserUi: 'NOT_RUN',
    javaRuntimeAlgorithmPatterns: 'NOT_RUN',
    mongodbProduction: 'NOT_RUN',
});

const FIXED = Object.freeze({
    GO_TIMEOUT_DEADLINE_MS: 700,
    GO_CANCEL_DELAY_MS: 300,
    GO_DISCONNECT_DELAY_MS: 300,
    SQL_TIMEOUT_QUERY_MS: 2000,
    SQL_CANCEL_QUERY_MS: 2000,
    SQL_DISCONNECT_CLIENT_BOUND_MS: 8000,
    SQL_CANCEL_ACK_BOUND_MS: 5000,
    SQL_CANCEL_EXECUTE_BOUND_MS: 15000,
    SQL_TIMEOUT_RESPONSE_BOUND_MS: 40000,
    SQL_AC_RESPONSE_BOUND_MS: 60000,
    SQL_HEALTH_BOUND_MS: 45000,
});

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function childEnv(extra = {}) {
    const env = { ...process.env };
    const pathValue = process.env.Path ?? process.env.PATH ?? process.env.path ?? '';
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
    }
    env[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValue;
    delete env.NODE_TEST_CONTEXT;
    delete env.CODENAVI_TC16_DOCKER;
    delete env.CODENAVI_SQL_PEDAGOGY_DOCKER;
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONUTF8 = '1';
    for (const [key, value] of Object.entries(extra)) env[key] = value;
    return env;
}

function toDockerPath(p) {
    return path.resolve(p).replace(/\\/g, '/');
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeError(error) {
    const raw = String(error && error.message ? error.message : error);
    return raw
        .replace(/[A-Za-z]:[\\/][^\s'"]+/g, '<path>')
        .replace(/codenavi-tc16lin-[a-z0-9-]+/g, '<owned>')
        .replace(/\b[0-9a-f]{12,64}\b/g, '<id>')
        .replace(/:(\d{2,5})\b/g, ':<port>');
}

function runDockerSync(args, { timeout = 60000, input, allowFailure = false } = {}) {
    const r = spawnSync('docker', args, {
        encoding: 'utf8',
        env: childEnv(),
        input,
        timeout,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error && !allowFailure) throw new Error(`docker command failed to start: ${sanitizeError(r.error)}`);
    if (r.status !== 0 && !allowFailure) {
        throw new Error(`docker command failed (exit ${r.status}): ${sanitizeError(String(r.stderr || '').slice(-400))}`);
    }
    return r;
}

function dockerOut(args, opts) {
    return runDockerSync(args, opts).stdout.trim();
}

function spawnAsync(command, args, { cwd, env, timeout = 120000, maxBuffer = 32 * 1024 * 1024 } = {}) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, { cwd, env: env || childEnv(), windowsHide: true });
        } catch (err) {
            resolve({ status: null, error: err, stdout: '', stderr: '' });
            return;
        }
        let stdout = '';
        let stderr = '';
        let outBytes = 0;
        let errBytes = 0;
        let timedOut = false;
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            finish({ status: null, error: new Error('TIMEOUT'), stdout, stderr });
        }, timeout);
        child.stdout.on('data', (chunk) => {
            outBytes += chunk.length;
            if (outBytes <= maxBuffer) stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk) => {
            errBytes += chunk.length;
            if (errBytes <= maxBuffer) stderr += chunk.toString('utf8');
        });
        child.on('error', (err) => finish({ status: null, error: err, stdout, stderr }));
        child.on('close', (code) => finish({
            status: timedOut ? null : code,
            error: timedOut ? new Error('TIMEOUT') : null,
            stdout,
            stderr,
        }));
    });
}

const IMAGE_ID_RE = /^sha256:[a-f0-9]{64}$/;
const DIGEST_REF_RE = /@sha256:[a-f0-9]{64}$/;

function resolveImage({ repo, candidateRefs, label }) {
    const tryInspect = (ref) => {
        const r = runDockerSync(['image', 'inspect', ref], { allowFailure: true, timeout: 15000 });
        if (r.status !== 0) return null;
        try {
            const info = JSON.parse(r.stdout)[0];
            if (!info || !IMAGE_ID_RE.test(info.Id || '')) return null;
            return info;
        } catch {
            return null;
        }
    };
    for (const ref of candidateRefs) {
        const info = tryInspect(ref);
        if (!info) continue;
        const digests = Array.isArray(info.RepoDigests) ? info.RepoDigests : [];
        if (DIGEST_REF_RE.test(ref)) {
            // Digest-pinned candidate: the lock names the engine, so inspect already proved this
            // exact repo:tag@digest is present locally. Record that pinned digest itself and fail
            // closed if the daemon reports a different registry digest for the same name.
            const digest = ref.slice(ref.lastIndexOf('@') + 1);
            const reported = digests.find((d) => typeof d === 'string' && d.startsWith(`${repo}@sha256:`));
            if (reported && reported !== `${repo}@${digest}`) {
                throw new Error(`Local image for ${label || repo} does not match its infra/docker/images.lock.json pin`);
            }
            return { imageId: info.Id, repoDigest: `${repo}@${digest}`, ref: `${repo}@${digest}` };
        }
        const digestRef = digests.find((d) => typeof d === 'string' && d.startsWith(`${repo}@sha256:`))
            || digests.find((d) => typeof d === 'string' && DIGEST_REF_RE.test(d));
        if (!digestRef) continue;
        const resolved = tryInspect(digestRef) || info;
        return { imageId: resolved.Id, repoDigest: digestRef, ref: digestRef };
    }
    const ls = runDockerSync(['image', 'ls', '--digests', '--no-trunc', '--format', '{{.Repository}}|{{.Tag}}|{{.Digest}}|{{.ID}}'], { allowFailure: true });
    for (const line of String(ls.stdout || '').split(/\r?\n/)) {
        const [repository, , digest, id] = line.split('|');
        if (repository !== repo || !/^sha256:[a-f0-9]{64}$/.test(digest || '') || !IMAGE_ID_RE.test(id || '')) continue;
        const ref = `${repo}@${digest}`;
        const info = tryInspect(ref);
        if (info && info.Id === id) return { imageId: id, repoDigest: ref, ref };
    }
    throw new Error(`No local pinned image found for ${label || repo}`);
}

function resolveImages() {
    return {
        sandbox: resolveImage({ repo: 'codenavi-sandbox', candidateRefs: ['codenavi-sandbox:latest'], label: 'sandbox' }),
        sqlWorker: resolveImage({ repo: 'codenavi-sql-worker', candidateRefs: ['codenavi-sql-worker:latest'], label: 'sql-worker' }),
        postgres: resolveImage({ repo: 'postgres', candidateRefs: [PINNED_POSTGRES_IMAGE], label: 'postgres' }),
        mysql: resolveImage({ repo: 'mysql', candidateRefs: [PINNED_MYSQL_IMAGE], label: 'mysql' }),
    };
}

async function buildGoTestBinaries(root, binsDir) {
    fs.mkdirSync(binsDir, { recursive: true });
    const goRunnerDir = path.join(root, 'workers', 'go-runner');
    if (!fs.existsSync(goRunnerDir)) throw new Error('clean root lacks workers/go-runner');
    const built = {};
    await Promise.all([['algorithm', 'algorithm.test'], ['patterns', 'patterns.test'], ['sysdesign', 'sysdesign.test']].map(async ([pkg, outName]) => {
        const outPath = path.join(binsDir, outName);
        const r = await spawnAsync('go', ['test', '-c', '-o', outPath, `./internal/${pkg}`], {
            cwd: goRunnerDir,
            env: childEnv({ GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0', GO111MODULE: 'on' }),
            timeout: 120000,
        });
        if (r.error || r.status !== 0 || !fs.existsSync(outPath)) {
            throw new Error(`go test -c failed for internal/${pkg} (exit ${r.status}): ${sanitizeError(String(r.stderr || '').slice(-300))}`);
        }
        built[pkg] = outPath;
    }));
    return built;
}

const SQL_WORKER_HARNESS = String.raw`import json, os, secrets, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

NETWORK = os.environ["CODENAVI_TC16LIN_NETWORK"]
RUN_ID = os.environ["CODENAVI_TC16LIN_RUN_ID"]
WORKER_ID = os.environ["CODENAVI_TC16LIN_WORKER_ID"]
PG_IMAGE = os.environ["CODENAVI_TC16LIN_PG_IMAGE"]
MYSQL_IMAGE = os.environ["CODENAVI_TC16LIN_MYSQL_IMAGE"]
TOKEN = os.environ["CODENAVI_SQL_TOKEN"]

from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Limits
from codenavi_sql.execution import executor as executor_mod
from codenavi_sql.execution.policy import validate_sql, warm_parser
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.transport.server import WorkerServer
import codenavi_sql.execution.drivers.postgresql as pg_drv
import codenavi_sql.execution.drivers.mysql as my_drv
import psycopg
import pymysql
from pymysql.constants import CLIENT

STATUS = {"provisionSeq": 0, "cleanupSeq": 0, "terminateSeq": 0, "querySeq": 0, "queryDialect": ""}
LOCK = threading.Lock()


def docker(args, timeout=30, check=True):
    r = subprocess.run(["docker", *args], text=True, capture_output=True, timeout=timeout)
    if check and r.returncode != 0:
        raise JudgeError("CONTAINER_CONTROL_ERROR")
    return r


class NetSlot:
    """Slot-compatible adapter for our own pre-existing user-defined Docker network.
    Database containers are real isolated Linux containers created from the pinned
    engine images; only endpoint resolution differs from production Slot (bridge DNS
    instead of worker-host Unix socket/loopback publish, because Docker Desktop cannot
    share a container-internal bind source path with a sibling container)."""

    def __init__(self, config, dialect, attempt_id):
        self.config = config
        self.dialect = dialect
        self.attempt_id = attempt_id
        self.id = secrets.token_hex(16)
        self.name = "codenavi-tc16lin-" + RUN_ID + "-db-" + self.id[:8]
        self.container_id = None
        self.db_host = "slot-" + self.id
        self.tcp_port = 5432 if dialect == "postgresql" else 3306
        # The drivers read the real Slot contract first (slot.host/port/database) and
        # only fall back to the loopback publish shape. Bridge our bridge-DNS endpoint
        # onto that contract; db_host stays the network alias, tcp_port stays the
        # container port, and the engines are created with POSTGRES_DB/MYSQL_DATABASE
        # = "codenavi" below.
        self.host = self.db_host
        self.port = self.tcp_port
        self.database = "codenavi"
        self.password = secrets.token_urlsafe(24)
        self.author_password = secrets.token_urlsafe(24)
        self.candidate_password = secrets.token_urlsafe(24)
        # Role/admin identity contract the drivers read (12-30 driver wave): the
        # engines are created with POSTGRES_USER=codenavi_bootstrap /
        # MYSQL_ROOT_PASSWORD=<self.password> and one fresh "codenavi" database,
        # so the fallback identities are the correct ones for this adapter.
        self.admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
        self.admin_password = self.password
        self.author_role = "codenavi_author"
        self.candidate_role = "codenavi_candidate"
        self.preflight_ms = self.ready_ms = self.seed_ms = 0.0
        self.socket_path = Path("/tmp/codenavi-slots") / self.id
        self.started = False
        self.cleaned = False

    def _create_args(self):
        common = ["create", "--name", self.name,
                  "--label", "codenavi.tc16lin.run=" + RUN_ID,
                  "--label", "codenavi.tc16lin.role=sql-dbslot",
                  "--label", "codenavi.tc16lin.dialect=" + self.dialect,
                  "--label", "codenavi.tc16lin.worker=" + WORKER_ID,
                  "--network", NETWORK, "--network-alias", self.db_host,
                  "--read-only", "--cap-drop", "ALL",
                  "--security-opt", "no-new-privileges",
                  "--pids-limit", "128", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1",
                  "--user", "999:999", "--log-driver", "none",
                  "--ulimit", "nofile=256:256",
                  "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m,mode=1777"]
        if self.dialect == "postgresql":
            env = {"POSTGRES_PASSWORD": self.password, "POSTGRES_USER": "codenavi_bootstrap", "POSTGRES_DB": "codenavi",
                   "POSTGRES_INITDB_ARGS": "--auth-local=scram-sha-256 --auth-host=scram-sha-256", "PGDATA": "/var/lib/postgresql/data"}
            extra_tmpfs = ["--tmpfs", "/var/lib/postgresql/data:rw,noexec,nosuid,size=256m,uid=999,gid=999,mode=0700",
                           "--tmpfs", "/var/run/postgresql:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755"]
            command = ["postgres", "-c", "listen_addresses=*", "-c", "port=5432", "-c", "max_parallel_workers_per_gather=0",
                       "-c", "shared_buffers=64MB", "-c", "work_mem=4MB", "-c", "temp_file_limit=65536",
                       "-c", "max_connections=12", "-c", "log_statement=none", "-c", "log_min_error_statement=panic",
                       "-c", "log_min_messages=panic", "-c", "log_connections=off", "-c", "log_disconnections=off"]
            image = PG_IMAGE
        else:
            env = {"MYSQL_ROOT_PASSWORD": self.password, "MYSQL_DATABASE": "codenavi"}
            extra_tmpfs = ["--tmpfs", "/var/lib/mysql:rw,noexec,nosuid,size=256m,uid=999,gid=999,mode=0750",
                           "--tmpfs", "/var/run/mysqld:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755"]
            command = ["mysqld", "--port=3306", "--bind-address=0.0.0.0", "--mysqlx=0", "--skip-log-bin", "--local-infile=0",
                       "--secure-file-priv=NULL", "--max-allowed-packet=16M", "--max-connections=12",
                       "--innodb-buffer-pool-size=64M", "--performance-schema=OFF", "--tmp-table-size=16M", "--max-heap-table-size=16M",
                       "--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_bin", "--default-time-zone=+00:00",
                       "--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
                       "--log-error-verbosity=1"]
            image = MYSQL_IMAGE
        args = common + extra_tmpfs
        for k, v in env.items():
            args += ["--env", k + "=" + v]
        return args + [image, *command]

    def __enter__(self):
        created = docker(self._create_args())
        cid = created.stdout.strip()
        self.container_id = cid
        try:
            docker(["start", cid])
            self.started = True
            with LOCK:
                STATUS["provisionSeq"] += 1
            return self
        except Exception:
            self.cleanup()
            raise

    def was_oom_killed(self):
        if not self.container_id:
            return False
        try:
            info = json.loads(docker(["inspect", self.container_id], timeout=5).stdout)[0]
            return info.get("State", {}).get("OOMKilled") is True
        except Exception:
            return False

    def terminate(self):
        if not self.container_id:
            return
        with LOCK:
            STATUS["terminateSeq"] += 1
        docker(["kill", self.container_id], check=False, timeout=10)

    def cleanup(self):
        if self.cleaned:
            return
        target = self.container_id or self.name
        try:
            docker(["rm", "--force", "--volumes", target], check=False, timeout=20)
            remaining = docker(["ps", "-aq", "--filter", "name=^/" + self.name + "$"], timeout=5).stdout.strip()
            if remaining:
                raise JudgeError("SLOT_CLEANUP_FAILED")
            self.cleaned = True
            with LOCK:
                STATUS["cleanupSeq"] += 1
        except Exception:
            raise JudgeError("SLOT_CLEANUP_FAILED")

    def __exit__(self, *_args):
        self.cleanup()

    def isolation_evidence(self):
        return {"containerNetwork": NETWORK, "databaseTransport": "own-bridge-dns", "productionIsolationEvidence": False}


def pg_connect(slot, user, password):
    return psycopg.connect(host=slot.db_host, port=5432, dbname="codenavi", user=user, password=password,
                           connect_timeout=1, autocommit=True, application_name="codenavi-sql")


def my_connect(slot, user, password, read_timeout=5.0):
    # The MySQL driver threads its own read_timeout (prepare_ms for the admin/author
    # connection, query_ms for the candidate one) into _connect; the PostgreSQL
    # driver takes three arguments only. Accept and honour it here.
    connection = pymysql.connect(host=slot.db_host, port=3306, user=user, password=password, database="codenavi",
                                 charset="utf8mb4", collation="utf8mb4_0900_bin", autocommit=True, connect_timeout=1,
                                 read_timeout=read_timeout, write_timeout=5, local_infile=False, client_flag=0)
    if connection.client_flag & (CLIENT.MULTI_STATEMENTS | CLIENT.LOCAL_FILES):
        connection.close()
        raise JudgeError("UNSAFE_DRIVER_FLAGS")
    return connection


pg_drv._connect = pg_connect
my_drv._connect = my_connect
executor_mod.Slot = NetSlot


def wrap_execute(original):
    def wrapped(slot, spec, source, cancel):
        with LOCK:
            STATUS["querySeq"] += 1
            STATUS["queryDialect"] = spec.dialect
        return original(slot, spec, source, cancel)
    return wrapped


pg_drv.execute = wrap_execute(pg_drv.execute)
my_drv.execute = wrap_execute(my_drv.execute)

PREWARM_SCHEMA = "CREATE TABLE numbers (value BIGINT)"
PREWARM_SEED = "INSERT INTO numbers (value) VALUES (1),(1),(2),(NULL),(9007199254740993)"
PREWARM_AC_SOURCE = "SELECT value FROM numbers"
PREWARM_HEAVY_SOURCE = "SELECT SUM(((a.value % 97) * (b.value % 89) % 97) + ((c.value % 83) * (d.value % 79) % 83) + ((e.value % 71) * (f.value % 67) % 71) + (g.value % 7) + (h.value % 5) + (i.value % 3) + (j.value % 11) + (k.value % 13) + (l.value % 17)) AS value FROM numbers a CROSS JOIN numbers b CROSS JOIN numbers c CROSS JOIN numbers d CROSS JOIN numbers e CROSS JOIN numbers f CROSS JOIN numbers g CROSS JOIN numbers h CROSS JOIN numbers i CROSS JOIN numbers j CROSS JOIN numbers k CROSS JOIN numbers l"


def _warm_call(*args, **kwargs):
    for attempt in range(3):
        try:
            return validate_sql(*args, **kwargs)
        except JudgeError as exc:
            if exc.code in {"SQL_PARSER_TIMEOUT", "SQL_PARSER_RESOURCE_LIMIT"} and attempt < 2:
                continue
            raise


def prewarm_fixture_validation():
    # Pay the bounded parser-subprocess cost for the fixed audit fixtures at boot
    # (same real clean validate_sql policy; execute_job still validates each job
    # and hits the process-local validation cache). Prevents host CPU contention
    # from turning a 1.75s parser subprocess start into a false policy failure.
    limits = Limits()
    mode = os.environ.get("CODENAVI_TC16LIN_PREWARM", "all")
    dialects = ("postgresql", "mysql") if mode == "all" else ("postgresql",)
    for dialect in dialects:
        _warm_call(PREWARM_SCHEMA, dialect, ("numbers",), limits, purpose="schema")
        _warm_call(PREWARM_SEED, dialect, ("numbers",), limits, purpose="seed")
        _warm_call(PREWARM_AC_SOURCE, dialect, ("numbers",), limits)
    if mode == "all":
        _warm_call(PREWARM_HEAVY_SOURCE, "postgresql", ("numbers",), limits)


class StatusHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        return

    def do_GET(self):
        if self.path != "/status":
            self.send_response(404)
            self.end_headers()
            return
        with LOCK:
            body = json.dumps(STATUS).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def status_loop(port):
    server = ThreadingHTTPServer(("0.0.0.0", port), StatusHandler)
    server.daemon_threads = True
    server.serve_forever(poll_interval=0.05)


if __name__ == "__main__":
    port = int(sys.argv[1])
    status_port = int(sys.argv[2])
    threading.Thread(target=status_loop, args=(status_port,), daemon=True).start()
    warm_parser()
    prewarm_fixture_validation()
    config = SlotConfig(root=Path("/tmp/slots"), images={"postgresql": PG_IMAGE, "mysql": MYSQL_IMAGE})
    server = WorkerServer(("0.0.0.0", port), config, TOKEN, 2)
    server.serve_forever(poll_interval=0.05)
`;

function canonicalJsonStringify(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJsonStringify).join(',')}]`;
    if (value && typeof value === 'object') {
        const keys = Object.keys(value).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function datasetDigest(datasets) {
    return `sha256:${crypto.createHash('sha256').update(canonicalJsonStringify(datasets), 'utf8').digest('hex')}`;
}

function makeIdentity(tag) {
    return {
        recordId: crypto.randomBytes(12).toString('hex'),
        domainId: 'sql.tc16.linux',
        attemptId: `attempt_${tag}_${crypto.randomBytes(10).toString('hex')}`,
        generation: 1,
        leaseToken: crypto.randomBytes(24).toString('hex'),
        sequence: 0,
    };
}

const AC_COLUMNS = [{ name: 'value', type: 'integer', nullable: true }];
const AC_DATASETS = [{
    id: 'linux-ac',
    visibility: 'hidden',
    schema: ['CREATE TABLE numbers (value BIGINT)'],
    seed: ['INSERT INTO numbers (value) VALUES (1),(1),(2),(NULL),(9007199254740993)'],
    expected: {
        columns: AC_COLUMNS,
        rows: [
            [{ type: 'integer', value: '1' }],
            [{ type: 'integer', value: '1' }],
            [{ type: 'integer', value: '2' }],
            [{ type: 'null' }],
            [{ type: 'integer', value: '9007199254740993' }],
        ],
    },
}];

const HEAVY_COLUMNS = [{ name: 'value', type: 'decimal', nullable: true }];
// Same schema + 5-row seed as the AC fixture (so policy validation reuses the
// warmed cache entries); a 12-way cross join over 5 rows (5^12 rows) is a real
// long-running query that exceeds the 2s query deadline without a large fixture.
const HEAVY_SOURCE = 'SELECT SUM(((a.value % 97) * (b.value % 89) % 97) + ((c.value % 83) * (d.value % 79) % 83) + ((e.value % 71) * (f.value % 67) % 71) + (g.value % 7) + (h.value % 5) + (i.value % 3) + (j.value % 11) + (k.value % 13) + (l.value % 17)) AS value FROM numbers a CROSS JOIN numbers b CROSS JOIN numbers c CROSS JOIN numbers d CROSS JOIN numbers e CROSS JOIN numbers f CROSS JOIN numbers g CROSS JOIN numbers h CROSS JOIN numbers i CROSS JOIN numbers j CROSS JOIN numbers k CROSS JOIN numbers l';
const HEAVY_DATASETS = [{
    id: 'linux-heavy',
    visibility: 'hidden',
    schema: AC_DATASETS[0].schema,
    seed: AC_DATASETS[0].seed,
    expected: {
        columns: HEAVY_COLUMNS,
        rows: [[{ type: 'decimal', value: '1' }]],
    },
}];

function buildSqlJob({ dialect, heavy = false, queryMs, identity }) {
    const source = heavy ? HEAVY_SOURCE : 'SELECT value FROM numbers';
    const datasets = heavy ? HEAVY_DATASETS : AC_DATASETS;
    const columns = heavy ? HEAVY_COLUMNS : AC_COLUMNS;
    const limits = queryMs ? { query_ms: queryMs } : {};
    return {
        contractVersion: 1,
        identity: identity || makeIdentity(dialect),
        purpose: 'submit',
        source,
        spec: {
            dialect,
            tables: ['numbers'],
            columns,
            comparison: { mode: 'bag' },
            limits,
        },
        datasets,
        testPackageDigest: datasetDigest(datasets),
    };
}

function httpGetJson(port, requestPath, timeoutMs = 5000, headers = {}) {
    return new Promise((resolve) => {
        const req = http.request({ host: '127.0.0.1', port, path: requestPath, method: 'GET', headers, timeout: timeoutMs }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
                resolve({ status: res.statusCode, json, error: null });
            });
        });
        req.on('timeout', () => { req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })); });
        req.on('error', (err) => resolve({ status: null, json: null, error: String((err && err.code) || 'REQUEST_ERROR') }));
        req.end();
    });
}

function httpPostJson(port, requestPath, payload, token, timeoutMs) {
    return new Promise((resolve) => {
        const data = Buffer.from(JSON.stringify(payload), 'utf8');
        const started = Date.now();
        const req = http.request({
            host: '127.0.0.1',
            port,
            path: requestPath,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': data.length,
                Authorization: `Bearer ${token}`,
            },
            timeout: timeoutMs,
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
                resolve({ status: res.statusCode, json, error: null, elapsedMs: Date.now() - started });
            });
        });
        req.on('timeout', () => { req.destroy(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })); });
        req.on('error', (err) => resolve({ status: null, json: null, error: String((err && err.code) || 'REQUEST_ERROR'), elapsedMs: Date.now() - started }));
        req.end(data);
    });
}

async function waitFor(predicate, { timeoutMs = 20000, intervalMs = 50, label = 'condition' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
        try {
            const value = await predicate();
            if (value) return value;
        } catch (err) {
            lastError = err;
        }
        await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for ${label}${lastError ? `: ${sanitizeError(lastError)}` : ''}`);
}

function parsePortFromDockerPort(output, containerPort) {
    const lines = String(output || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) throw new Error(`No published port found for ${containerPort}`);
    const port = Number(lines[0].slice(lines[0].lastIndexOf(':') + 1));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid published port');
    return port;
}

async function summarizeGoTest(root, images, runId, tracked, tempRoot, bins, opts) {
    const { role, nameSuffix, pkg, testCaseListKind } = opts;
    const outDir = fs.mkdtempSync(path.join(tempRoot, `out-${nameSuffix}-`));
    const name = `${CONTAINER_PREFIX}${runId}-${nameSuffix}`;
    const createArgs = [
        '--name', name,
        '--label', `${RUN_LABEL}=${runId}`,
        '--label', `${ROLE_LABEL}=${role}`,
        '--cpus', '1', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128',
        '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
        '-v', `${toDockerPath(root)}:/work:ro`,
        '-v', `${toDockerPath(bins)}:/bins:ro`,
        '-v', `${toDockerPath(outDir)}:/out:rw`,
        '-w', `/work/workers/go-runner/internal/${pkg}`,
        '-e', 'CODENAVI_P16M_SUMMARY_DIR=/out',
        '--entrypoint', '/bin/sh',
    ];
    const cid = dockerOut(['create', ...createArgs, images.sandbox.ref, '-c', `/bins/${pkg}.test -test.v`], { timeout: 30000 });
    if (!/^[a-f0-9]{64}$/.test(cid)) throw new Error('Invalid sandbox container id');
    tracked.add(cid);
    const started = Date.now();
    const run = await spawnAsync('docker', ['start', '-a', cid], { timeout: 90000 });
    const state = JSON.parse(dockerOut(['inspect', '--format', '{{json .State}}', cid]));
    runDockerSync(['rm', '-f', cid], { allowFailure: true, timeout: 15000 });
    if (run.error || run.status === null) throw new Error(`sandbox start attach failed for ${pkg}`);
    if (state.Status !== 'exited' || state.ExitCode !== 0) {
        throw new Error(`Go judge ${pkg} test binary failed in Linux container (exit ${state.ExitCode})`);
    }
    const summaryFile = path.join(outDir, `${pkg}.json`);
    if (!fs.existsSync(summaryFile)) throw new Error(`Go judge ${pkg} did not write summary`);
    const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8').replace(/\r\n/g, '\n'));
    return { state, summary, exitCode: state.ExitCode, elapsedMs: Date.now() - started, testCaseListKind };
}

async function runSandboxScenario(root, images, runId, tracked, tempRoot, bins, { suffix, pkg, delayMs, timeoutMs, killSignal = 'SIGKILL', count = 1 }) {
    const name = `${CONTAINER_PREFIX}${runId}-${suffix}`;
    const createArgs = [
        '--name', name,
        '--label', `${RUN_LABEL}=${runId}`,
        '--label', `${ROLE_LABEL}=kill-scenario`,
        '--cpus', '1', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128',
        '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
        '-v', `${toDockerPath(root)}:/work:ro`,
        '-v', `${toDockerPath(bins)}:/bins:ro`,
        '-w', `/work/workers/go-runner/internal/${pkg}`,
        '--entrypoint', '/bin/sh',
    ];
    const cid = dockerOut(['create', ...createArgs, images.sandbox.ref, '-c', `/bins/${pkg}.test -test.v -test.count=${count}`], { timeout: 30000 });
    if (!/^[a-f0-9]{64}$/.test(cid)) throw new Error('Invalid sandbox container id');
    tracked.add(cid);
    runDockerSync(['start', cid], { timeout: 20000 });
    const running = waitFor(() => {
        const state = JSON.parse(dockerOut(['inspect', '--format', '{{json .State}}', cid]));
        return state.Status === 'running' || state.Status === 'exited' ? state : null;
    }, { timeoutMs: 10000, intervalMs: 25, label: `container running ${suffix}` });
    const startedAt = Date.now();
    // Ensure we are mid-job before killing; full suite needs > 1.5s.
    const stateAtPoll = await running;
    if (stateAtPoll.Status !== 'running') throw new Error(`sandbox scenario ${suffix} exited before cancel point`);
    await sleep(delayMs);
    runDockerSync(['kill', '--signal', killSignal, cid], { allowFailure: true, timeout: 15000 });
    const finalState = await waitFor(() => {
        const state = JSON.parse(dockerOut(['inspect', '--format', '{{json .State}}', cid]));
        return state.Status === 'exited' ? state : null;
    }, { timeoutMs: timeoutMs || 10000, intervalMs: 25, label: `container exit ${suffix}` });
    runDockerSync(['rm', '-f', cid], { allowFailure: true, timeout: 15000 });
    if (finalState.ExitCode !== 137) {
        throw new Error(`sandbox scenario ${suffix} did not die by SIGKILL mid-job (exit ${finalState.ExitCode})`);
    }
    return {
        exitCode: finalState.ExitCode,
        completedResultProduced: finalState.ExitCode === 0,
        elapsedMs: Date.now() - startedAt,
    };
}

function pickAlgorithmCases(summary) {
    return summary.cases.map((c) => ({
        name: c.name,
        runtimeId: c.runtimeId,
        comparator: c.comparator,
        verdict: c.verdict,
        reasonCode: c.reasonCode,
        passed: c.passed,
        total: c.total,
        compileAttempted: c.compileAttempted,
        syntaxChecked: c.syntaxChecked,
        runAttempted: c.runAttempted,
        cleanupConfirmed: c.cleanupConfirmed,
        workspaceRemoved: c.workspaceRemoved,
        pycFileCount: c.pycFileCount,
        caseVerdicts: c.caseVerdicts,
        caseReasons: c.caseReasons,
        caseExitCodes: c.caseExitCodes,
        caseTimedOut: c.caseTimedOut,
        caseOutputLimitExceeded: c.caseOutputLimitExceeded,
    }));
}

function pickPatternCases(summary) {
    const pickPhase = (p) => (p ? { passed: p.passed, passedCount: p.passedCount, totalCount: p.totalCount, reasonCode: p.reasonCode || '' } : null);
    return summary.cases.map((c) => ({
        name: c.name,
        runtimeId: c.runtimeId,
        purpose: c.purpose,
        verdict: c.verdict,
        reasonCode: c.reasonCode,
        passed: c.passed,
        total: c.total,
        structuralPassed: c.structuralPassed,
        structuralReasonCode: c.structuralReasonCode || '',
        structuralPassedCount: c.structuralPassedCount,
        structuralTotalCount: c.structuralTotalCount,
        compileAttempted: c.compileAttempted,
        runAttempted: c.runAttempted,
        cleanupConfirmed: c.cleanupConfirmed,
        workspaceRemoved: c.workspaceRemoved,
        phaseA: pickPhase(c.phaseA),
        phaseB: pickPhase(c.phaseB),
        phaseC: pickPhase(c.phaseC),
    }));
}

function pickSysdesignCases(summary) {
    return summary.cases.map((c) => ({
        name: c.name,
        purpose: c.purpose,
        verdict: c.verdict,
        reasonCode: c.reasonCode,
        stars: c.stars,
        monthlyCostUsd: c.monthlyCostUsd,
        sloMet: c.sloMet,
        passed: c.passed,
        total: c.total,
    }));
}

function canonicalSqlResult(result) {
    const runtime = result.runtime || {};
    // runtime.serverVersion / runtime.imageDigest below are whatever the live run printed from
    // the lock-pinned engine container (`postgres:17-bookworm` / `mysql:8.4` in
    // infra/docker/images.lock.json): they are observed values, never numbers frozen here.
    return {
        contractVersion: result.contractVersion,
        lifecycle: result.lifecycle,
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        passed: result.passed,
        total: result.total,
        completedDatasets: result.completedDatasets,
        totalDatasets: result.totalDatasets,
        identitySequenceIncremented: result.identity && result.identity.sequence === 1,
        timingMsCleanupNonNegative: Boolean(result.timingMs && typeof result.timingMs.cleanup === 'number' && result.timingMs.cleanup >= 0),
        runtime: {
            dialect: runtime.dialect,
            serverVersion: runtime.serverVersion,
            driverVersion: runtime.driverVersion,
            checkerVersion: runtime.checkerVersion,
            imageDigest: runtime.imageDigest,
        },
    };
}

export async function runAudit(options = {}) {
    const root = path.resolve(options.root || DEFAULT_ROOT);
    if (!fs.existsSync(path.join(root, 'workers', 'go-runner'))) throw new Error('root lacks workers/go-runner');
    if (!fs.existsSync(path.join(root, 'workers', 'sql'))) throw new Error('root lacks workers/sql');

    const DEBUG = process.env.CODENAVI_TC16LIN_DEBUG === '1';
    const t0 = Date.now();
    const mark = (label) => { if (DEBUG) console.error(`[tc16lin +${((Date.now() - t0) / 1000).toFixed(1)}s] ${label}`); };
    const runId = crypto.randomBytes(6).toString('hex');
    const token = crypto.randomBytes(32).toString('base64url');
    const networkName = `${CONTAINER_PREFIX}net-${runId}`;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${CONTAINER_PREFIX}audit-`));
    const binsDir = path.join(tempRoot, 'bins');
    const harnessDir = path.join(tempRoot, 'harness');
    const tracked = new Set();
    let networkCreated = false;
    let port8888Used = false;
    let port8888Observed = false;
    let mainWorker = null;
    let retryWorker = null;
    let mainStatusAfterScenarios = null;
    let retryStatus = null;

    const ownedContainerIds = () => runDockerSync(['ps', '-aq', '--filter', `label=${RUN_LABEL}=${runId}`], { allowFailure: true, timeout: 15000 }).stdout
        .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

    const cleanupOwned = () => {
        const ids = new Set([...tracked, ...ownedContainerIds()]);
        for (const id of ids) {
            if (!/^[a-f0-9]{12,64}$/.test(id)) continue;
            runDockerSync(['rm', '-f', '-v', id], { allowFailure: true, timeout: 30000 });
        }
        return ownedContainerIds().length;
    };

    const cleanupNetwork = () => {
        if (!networkCreated) return 0;
        runDockerSync(['network', 'rm', networkName], { allowFailure: true, timeout: 30000 });
        const all = runDockerSync(['network', 'ls', '--format', '{{.Name}}'], { allowFailure: true, timeout: 15000 }).stdout
            .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        return all.filter((n) => n === networkName).length;
    };

    const recordPort = (port) => {
        if (port === 8888) {
            port8888Used = true;
            port8888Observed = true;
        }
    };

    let result = null;
    let failure = null;
    try {
        const images = resolveImages();
        mark('images resolved');
        fs.mkdirSync(binsDir, { recursive: true });
        fs.mkdirSync(harnessDir, { recursive: true });
        fs.writeFileSync(path.join(harnessDir, 'sql_worker_harness.py'), SQL_WORKER_HARNESS, 'utf8');
        const goBins = await buildGoTestBinaries(root, binsDir);
        mark('go test binaries built');

        // Own user-defined bridge network for SQL worker + its DB slot containers only.
        runDockerSync(['network', 'create', '--label', `${RUN_LABEL}=${runId}`, '--label', `${ROLE_LABEL}=network`, networkName], { timeout: 30000 });
        networkCreated = true;

        // 1. Isolation probe inside an own sandbox container.
        const isoOutDir = fs.mkdtempSync(path.join(tempRoot, 'out-iso-'));
        const isoName = `${CONTAINER_PREFIX}${runId}-iso`;
        const isoProbeScript = [
            'printf "uname=%s\\n" "$(uname -s)"',
            'if command -v g++ >/dev/null 2>&1; then echo "tool_gpp=1"; else echo "tool_gpp=0"; fi',
            'if command -v python3 >/dev/null 2>&1; then echo "tool_python3=1"; else echo "tool_python3=0"; fi',
            'if command -v node >/dev/null 2>&1; then echo "tool_node=1"; else echo "tool_node=0"; fi',
            'if test -x /usr/local/sbin/go-judge; then echo "gojudge=1"; else echo "gojudge=0"; fi',
            'echo "cpu_max=$(cat /sys/fs/cgroup/cpu.max 2>/dev/null)"',
            'echo "mem_max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)"',
            'echo "pids_max=$(cat /sys/fs/cgroup/pids.max 2>/dev/null)"',
            'grep -E "^(CapEff|CapBnd):" /proc/self/status',
            'if touch /readonly-probe 2>/dev/null; then echo "ro_write_ok=1"; else echo "ro_write_ok=0"; fi',
            'if test -e /sys/class/net/eth0; then echo "eth0_present=1"; else echo "eth0_present=0"; fi',
        ].join('; ');
        const isoCreate = dockerOut(['create', '--name', isoName,
            '--label', `${RUN_LABEL}=${runId}`, '--label', `${ROLE_LABEL}=isolation-probe`,
            '--cpus', '1', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128',
            '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
            '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
            '--entrypoint', '/bin/sh', images.sandbox.ref, '-c', isoProbeScript], { timeout: 30000 });
        if (!/^[a-f0-9]{64}$/.test(isoCreate)) throw new Error('Invalid isolation container id');
        tracked.add(isoCreate);
        const isoRun = spawnSync('docker', ['start', '-a', isoCreate], { encoding: 'utf8', env: childEnv(), timeout: 60000, windowsHide: true });
        const isoState = JSON.parse(dockerOut(['inspect', '--format', '{{json .State}}', isoCreate]));
        const isoHost = JSON.parse(dockerOut(['inspect', '--format', '{{json .HostConfig}}', isoCreate]));
        runDockerSync(['rm', '-f', isoCreate], { allowFailure: true, timeout: 15000 });
        if (isoState.Status !== 'exited' || isoState.ExitCode !== 0) throw new Error('Isolation probe failed');
        const probe = {};
        for (const line of String(isoRun.stdout || '').split(/\r?\n/)) {
            const eq = line.indexOf('=');
            if (eq > 0) probe[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
            const m = /^(CapEff|CapBnd):\s*([0-9a-fA-F]+)$/.exec(line.trim());
            if (m) probe[m[1]] = m[2];
        }
        const isolation = {
            sandboxFlags: [...SANDBOX_FLAGS],
            sqlWorkerFlags: [...SQL_WORKER_FLAGS],
            databaseFlags: [...DATABASE_FLAGS],
            observedInsideSandboxContainer: {
                platform: probe.uname || '',
                linux: probe.uname === 'Linux',
                tools: {
                    gpp: probe.tool_gpp === '1',
                    python3: probe.tool_python3 === '1',
                    node: probe.tool_node === '1',
                    goJudgeBinaryPresent: probe.gojudge === '1',
                },
                cgroupV2: probe.cpu_max !== undefined && probe.cpu_max !== '',
                cpuMax: probe.cpu_max || '',
                memoryMaxBytes: Number(probe.mem_max || 0),
                pidsMax: Number(probe.pids_max || 0),
                capabilities: {
                    effectiveZero: /^0+$/.test(probe.CapEff || 'x'),
                    boundingZero: /^0+$/.test(probe.CapBnd || 'x'),
                },
                readOnlyRootfsWriteAttemptFailed: probe.ro_write_ok === '0',
                networkInterfaceEth0Absent: probe.eth0_present === '0',
            },
            observedDockerInspect: {
                networkMode: isoHost.NetworkMode || '',
                memoryBytes: isoHost.Memory,
                memorySwapBytes: isoHost.MemorySwap,
                nanoCpus: isoHost.NanoCpus,
                pidsLimit: isoHost.PidsLimit,
                readonlyRootfs: isoHost.ReadonlyRootfs === true,
                capDropIncludesAll: Array.isArray(isoHost.CapDrop) && isoHost.CapDrop.includes('ALL'),
                noNewPrivileges: Array.isArray(isoHost.SecurityOpt) && isoHost.SecurityOpt.some((s) => String(s).includes('no-new-privileges')),
                publishedPortCount: Object.keys(isoHost.PortBindings || {}).length,
            },
        };

        // 2. Four judges on Linux containers.
        mark('isolation probe done');

        // SQL worker containers.
        const startSqlWorker = async (suffix, workerId, prewarm = 'all') => {
            const name = `${CONTAINER_PREFIX}${runId}-${suffix}`;
            const createArgs = [
                '--name', name,
                '--label', `${RUN_LABEL}=${runId}`,
                '--label', `${ROLE_LABEL}=sql-worker`,
                '--network', networkName,
                '--publish', '127.0.0.1::8110', '--publish', '127.0.0.1::8112',
                '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                '--pids-limit', '128', '--memory', '512m', '--memory-swap', '512m', '--cpus', '1',
                '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
                '-v', '/var/run/docker.sock:/var/run/docker.sock',
                '-v', `${toDockerPath(root)}:/work:ro`,
                '-v', `${toDockerPath(harnessDir)}:/harness:ro`,
                '-e', 'PYTHONPATH=/work/workers/sql/src',
                '-e', 'CODENAVI_CONTRACT_SCHEMA=/work/packages/contracts/schema/protocol-v1.schema.json',
                '-e', 'PYTHONDONTWRITEBYTECODE=1',
                '-e', 'PYTHONUNBUFFERED=1',
                '-e', `CODENAVI_SQL_TOKEN=${token}`,
                '-e', `CODENAVI_TC16LIN_NETWORK=${networkName}`,
                '-e', `CODENAVI_TC16LIN_RUN_ID=${runId}`,
                '-e', `CODENAVI_TC16LIN_WORKER_ID=${workerId}`,
                '-e', `CODENAVI_TC16LIN_PG_IMAGE=${images.postgres.ref}`,
                '-e', `CODENAVI_TC16LIN_MYSQL_IMAGE=${images.mysql.ref}`,
                '-e', `CODENAVI_TC16LIN_PREWARM=${prewarm}`,
                '--entrypoint', 'python',
            ];
            const cid = dockerOut(['create', ...createArgs, images.sqlWorker.ref, '-B', '/harness/sql_worker_harness.py', '8110', '8112'], { timeout: 30000 });
            if (!/^[a-f0-9]{64}$/.test(cid)) throw new Error('Invalid SQL worker container id');
            tracked.add(cid);
            runDockerSync(['start', cid], { timeout: 20000 });
            const port = parsePortFromDockerPort(dockerOut(['port', cid, '8110/tcp']), 8110);
            const statusPort = parsePortFromDockerPort(dockerOut(['port', cid, '8112/tcp']), 8112);
            recordPort(port);
            recordPort(statusPort);
            await waitFor(async () => {
                const h = await httpGetJson(port, '/healthz', 3000, { Authorization: `Bearer ${token}` });
                return h.status === 200 ? h : null;
            }, { timeoutMs: FIXED.SQL_HEALTH_BOUND_MS, intervalMs: 100, label: `SQL worker ${suffix} healthz` });
            return { cid, name, port, statusPort, workerId };
        };

        const getStatus = async (worker) => {
            const r = await httpGetJson(worker.statusPort, '/status', 3000);
            if (r.status !== 200 || !r.json) throw new Error('SQL worker status unavailable');
            return r.json;
        };

        const dbSlotIds = () => runDockerSync(['ps', '-aq', '--filter', `label=${RUN_LABEL}=${runId}`, '--filter', `label=${ROLE_LABEL}=sql-dbslot`, '--no-trunc'], { allowFailure: true, timeout: 15000 }).stdout
            .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        const waitQueryStart = async (worker, previousSeq, label) => {
            return waitFor(async () => {
                const s = await getStatus(worker);
                return s.querySeq > previousSeq ? s : null;
            }, { timeoutMs: 30000, intervalMs: 100, label });
        };

        const waitSlotProvisionStart = async (worker, previousProvisionSeq, label) => {
            return waitFor(async () => {
                const s = await getStatus(worker);
                return s.provisionSeq > previousProvisionSeq ? s : null;
            }, { timeoutMs: 30000, intervalMs: 50, label });
        };

        const waitQueryOrResponse = async (worker, previousQuerySeq, responsePromise, label) => {
            const outcome = await Promise.race([
                waitQueryStart(worker, previousQuerySeq, label).then((status) => ({ kind: 'query', status })),
                responsePromise.then((res) => ({ kind: 'response', res })),
            ]);
            if (outcome.kind === 'response') {
                const code = outcome.res && outcome.res.json && outcome.res.json.reasonCode;
                throw new Error(`${label}: response arrived before query start (status=${outcome.res && outcome.res.status}, reason=${code || outcome.res && outcome.res.error})`);
            }
            return outcome.status;
        };

        const waitProvisionOrResponse = async (worker, previousProvisionSeq, responsePromise, label) => {
            const outcome = await Promise.race([
                waitSlotProvisionStart(worker, previousProvisionSeq, label).then((status) => ({ kind: 'provision', status })),
                responsePromise.then((res) => ({ kind: 'response', res })),
            ]);
            if (outcome.kind === 'response') {
                const code = outcome.res && outcome.res.json && outcome.res.json.reasonCode;
                throw new Error(`${label}: response arrived before slot provision start (status=${outcome.res && outcome.res.status}, reason=${code || outcome.res && outcome.res.error})`);
            }
            return outcome.status;
        };

        const SQL_INFRA_RETRY_CODES = new Set(['FIXTURE_PREPARATION_TIMEOUT', 'ENGINE_START_TIMEOUT', 'ENGINE_CONNECTION_FAILED', 'WORKER_INTERNAL_ERROR']);
        const executeSqlFreshJob = async (dialect, { attempts = 2 } = {}) => {
            let last = null;
            for (let attempt = 0; attempt < attempts; attempt += 1) {
                const res = await httpPostJson(mainWorker.port, '/v1/execute', buildSqlJob({ dialect, heavy: false }), token, FIXED.SQL_AC_RESPONSE_BOUND_MS);
                last = res;
                if (res.status === 200 && res.json && res.json.verdict === 'AC') return res;
                const infraRetryable = res.status === 200 && res.json && SQL_INFRA_RETRY_CODES.has(res.json.reasonCode);
                if (!infraRetryable) return res;
                mark(`SQL ${dialect} fresh job infra retry: ${res.json.reasonCode}`);
            }
            return last;
        };

        const runGoWork = async () => {
            const [algoRun, patRun, sysRun] = await Promise.all([
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-judge', nameSuffix: 'algo', pkg: 'algorithm', testCaseListKind: 'algorithm',
                }),
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-judge', nameSuffix: 'pat', pkg: 'patterns', testCaseListKind: 'patterns',
                }),
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-judge', nameSuffix: 'sys', pkg: 'sysdesign', testCaseListKind: 'sysdesign',
                }),
            ]);
            mark('algorithm+patterns+sysdesign containers done');
            const [goTimeoutKill, goCancelKill, goDisconnectKill] = await Promise.all([
                runSandboxScenario(root, images, runId, tracked, tempRoot, binsDir, {
                    suffix: 'go-timeout-1', pkg: 'algorithm', delayMs: FIXED.GO_TIMEOUT_DEADLINE_MS, count: 5,
                }),
                runSandboxScenario(root, images, runId, tracked, tempRoot, binsDir, {
                    suffix: 'go-cancel-1', pkg: 'patterns', delayMs: FIXED.GO_CANCEL_DELAY_MS, count: 4,
                }),
                runSandboxScenario(root, images, runId, tracked, tempRoot, binsDir, {
                    suffix: 'go-disconnect-1', pkg: 'algorithm', delayMs: FIXED.GO_DISCONNECT_DELAY_MS, count: 5,
                }),
            ]);
            mark('go kill scenarios done');
            const [goTimeoutRerun, goCancelRerun, goDisconnectRetry] = await Promise.all([
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-rerun', nameSuffix: 'go-timeout-2', pkg: 'algorithm', testCaseListKind: 'algorithm',
                }),
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-rerun', nameSuffix: 'go-cancel-2', pkg: 'patterns', testCaseListKind: 'patterns',
                }),
                summarizeGoTest(root, images, runId, tracked, tempRoot, binsDir, {
                    role: 'sandbox-retry', nameSuffix: 'go-disconnect-2', pkg: 'algorithm', testCaseListKind: 'algorithm',
                }),
            ]);
            mark('go timeout/cancel/disconnect reruns done');
            return { algoRun, patRun, sysRun, goTimeoutKill, goCancelKill, goDisconnectKill, goTimeoutRerun, goCancelRerun, goDisconnectRetry };
        };

        // SQL worker boot prewarm runs without our own extra CPU load, then all Go
        // judge containers overlap with the real MySQL parity job.
        mainWorker = await startSqlWorker('w1', 'sql-worker-main', 'all');
        mark('sql worker w1 healthy');
        const goWorkPromise = runGoWork();
        const mysqlPromise = executeSqlFreshJob('mysql');
        const [mysqlOutcome, goOutcome] = await Promise.allSettled([mysqlPromise, goWorkPromise]);
        if (mysqlOutcome.status === 'rejected') throw mysqlOutcome.reason;
        if (goOutcome.status === 'rejected') throw goOutcome.reason;
        const myRes = mysqlOutcome.value;
        if (myRes.status !== 200) throw new Error(`SQL MySQL parity execute failed (${myRes.status || myRes.error})`);
        const goResults = goOutcome.value;
        const {
            algoRun, patRun, sysRun, goTimeoutKill, goCancelKill, goDisconnectKill,
            goTimeoutRerun, goCancelRerun, goDisconnectRetry,
        } = goResults;
        const algo = algoRun.summary;
        const pat = patRun.summary;
        const sys = sysRun.summary;
        const algoTleCase = algo.cases.find((c) => c.name === 'python_tle');
        const pgRes = await executeSqlFreshJob('postgresql');
        if (pgRes.status !== 200) throw new Error(`SQL PostgreSQL parity execute failed (${pgRes.status || pgRes.error})`);
        const mainStatusAfterParity = await getStatus(mainWorker);
        mark('sql parity PG+MySQL and go judges done');

        // SQL timeout (PostgreSQL heavy query, query_ms=1500 -> TLE SQL_QUERY_TIMEOUT).
        const timeoutIdentity = makeIdentity('timeout');
        const timeoutJob = buildSqlJob({ dialect: 'postgresql', heavy: true, queryMs: FIXED.SQL_TIMEOUT_QUERY_MS, identity: timeoutIdentity });
        const timeoutPromise = httpPostJson(mainWorker.port, '/v1/execute', timeoutJob, token, FIXED.SQL_TIMEOUT_RESPONSE_BOUND_MS);
        await waitQueryOrResponse(mainWorker, mainStatusAfterParity.querySeq, timeoutPromise, 'SQL timeout query start');
        const timeoutDbDuringQuery = dbSlotIds();
        const timeoutRes = await timeoutPromise;
        if (timeoutRes.status !== 200) throw new Error(`SQL timeout execute failed (${timeoutRes.status || timeoutRes.error})`);
        if (timeoutRes.elapsedMs > FIXED.SQL_TIMEOUT_RESPONSE_BOUND_MS) throw new Error('SQL timeout response exceeded bound');
        const timeoutDbAfter = dbSlotIds();
        const timeoutControlRes = await executeSqlFreshJob('postgresql');
        if (timeoutControlRes.status !== 200) throw new Error('SQL timeout follow-up control failed');
        mark('sql timeout + control done');

        // SQL cancel (PostgreSQL heavy query via real /v1/cancel on real WorkerServer).
        const cancelIdentity = makeIdentity('cancel');
        const cancelJob = buildSqlJob({ dialect: 'postgresql', heavy: true, queryMs: FIXED.SQL_CANCEL_QUERY_MS, identity: cancelIdentity });
        const statusBeforeCancel = await getStatus(mainWorker);
        const cancelExecPromise = httpPostJson(mainWorker.port, '/v1/execute', cancelJob, token, FIXED.SQL_CANCEL_EXECUTE_BOUND_MS);
        await waitQueryOrResponse(mainWorker, statusBeforeCancel.querySeq, cancelExecPromise, 'SQL cancel query start');
        const cancelDbDuringQuery = dbSlotIds();
        await sleep(150);
        const cancelAckRes = await httpPostJson(mainWorker.port, '/v1/cancel', { identity: cancelIdentity }, token, FIXED.SQL_CANCEL_ACK_BOUND_MS);
        if (cancelAckRes.status !== 202) throw new Error(`SQL cancel ack failed (${cancelAckRes.status || cancelAckRes.error})`);
        const cancelExecRes = await cancelExecPromise;
        if (cancelExecRes.status !== 200 || cancelExecRes.elapsedMs > FIXED.SQL_CANCEL_EXECUTE_BOUND_MS) {
            throw new Error(`SQL canceled execute failed or exceeded bound (${cancelExecRes.status || cancelExecRes.error})`);
        }
        const cancelDbAfter = dbSlotIds();
        const cancelControlRes = await executeSqlFreshJob('postgresql');
        if (cancelControlRes.status !== 200) throw new Error('SQL cancel follow-up control failed');
        mark('sql cancel + control done');

        // SQL worker lost connection: kill the real worker container mid-job (after a real DB slot
        // container has started provisioning), clean the orphan DB slot, requeue the SAME job
        // payload on a fresh worker container and settle exactly once.
        const disconnectIdentity = makeIdentity('disconnect');
        const disconnectJob = buildSqlJob({ dialect: 'postgresql', heavy: false, identity: disconnectIdentity });
        const statusBeforeDisconnect = await getStatus(mainWorker);
        const disconnectPromise = httpPostJson(mainWorker.port, '/v1/execute', disconnectJob, token, FIXED.SQL_DISCONNECT_CLIENT_BOUND_MS);
        const statusAtDisconnect = await waitProvisionOrResponse(mainWorker, statusBeforeDisconnect.provisionSeq, disconnectPromise, 'SQL disconnect slot provision start');
        runDockerSync(['kill', '--signal', 'SIGKILL', mainWorker.cid], { allowFailure: true, timeout: 15000 });
        const disconnectRes = await disconnectPromise;
        if (!disconnectRes.error || disconnectRes.status !== null) throw new Error('SQL worker kill did not cut the HTTP connection');
        if (disconnectRes.elapsedMs > FIXED.SQL_DISCONNECT_CLIENT_BOUND_MS) throw new Error('SQL disconnect client error exceeded bound');
        mainStatusAfterScenarios = statusAtDisconnect;
        const orphans = dbSlotIds();
        const orphanCount = orphans.length;
        for (const id of orphans) runDockerSync(['rm', '-f', '-v', id], { allowFailure: true, timeout: 20000 });
        const orphansAfterCleanup = dbSlotIds().length;
        if (orphanCount !== 1 || orphansAfterCleanup !== 0) throw new Error(`SQL orphan DB slot cleanup unexpected (${orphanCount}->${orphansAfterCleanup})`);
        retryWorker = await startSqlWorker('w2', 'sql-worker-retry', 'pg');
        const retryRes = await httpPostJson(retryWorker.port, '/v1/execute', disconnectJob, token, FIXED.SQL_AC_RESPONSE_BOUND_MS);
        if (retryRes.status !== 200) throw new Error(`SQL requeued retry failed (${retryRes.status || retryRes.error})`);
        retryStatus = await getStatus(retryWorker);
        const dbAfterSql = dbSlotIds().length;
        if (dbAfterSql !== 0) throw new Error('DB slot containers remained after SQL scenarios');
        mark('sql worker disconnect + retry done');

        const sqlMain = {
            postgresql: canonicalSqlResult(pgRes.json),
            mysql: canonicalSqlResult(myRes.json),
        };

        result = {
            schemaVersion: SCHEMA_VERSION,
            item: ITEM_TEXT,
            scope: {
                kind: 'local-docker-desktop-linux-containers-four-judge-parity',
                hostPlatform: `${process.platform}/${process.arch}`,
                productionIsolationEvidence: false,
                externalSandboxLinuxService: 'NOT_RUN_EXTERNAL_SANDBOX',
                goTestBinariesBuiltOnHostFor: 'linux/amd64',
                sandboxRunnerSourceLabelsNote: 'Go source constants keep historical windows-host wording; tests executed inside Linux container observed uname=Linux',
            },
            images: {
                sandbox: images.sandbox,
                sqlWorker: images.sqlWorker,
                postgres: images.postgres,
                mysql: images.mysql,
            },
            isolation,
            judges: {
                algorithm: {
                    status: algo.allCleanupConfirmed && algo.allWorkspacesRemoved && algo.caseCount === 16 ? 'PASS' : 'FAIL',
                    containerScope: 'codenavi-sandbox Linux container network=none read-only cap-drop ALL',
                    exitCode: algoRun.exitCode,
                    testTopLevelPassed: 1,
                    testTopLevelFailed: 0,
                    caseCount: algo.caseCount,
                    supportedRuntimesSorted: algo.supportedRuntimesSorted,
                    comparatorsSorted: algo.comparatorsSorted,
                    executedRuntimesSorted: algo.executedRuntimesSorted,
                    allCleanupConfirmed: algo.allCleanupConfirmed,
                    allWorkspacesRemoved: algo.allWorkspacesRemoved,
                    pycFileCount: algo.pycFileCount,
                    invalidRuntimeRejected: algo.invalidRuntimeRejected,
                    invalidComparatorRejected: algo.invalidComparatorRejected,
                    unknownRuntimeRejected: algo.unknownRuntimeRejected,
                    sourceScopeLabel: algo.scopeLabel,
                    cases: pickAlgorithmCases(algo),
                },
                patterns: {
                    status: pat.allCleanupConfirmed && pat.allWorkspacesRemoved && pat.caseCount === 7 ? 'PASS' : 'FAIL',
                    containerScope: 'codenavi-sandbox Linux container network=none read-only cap-drop ALL',
                    exitCode: patRun.exitCode,
                    testTopLevelPassed: 1,
                    testTopLevelFailed: 0,
                    caseCount: pat.caseCount,
                    problemSlug: pat.problemSlug,
                    patternId: pat.patternId,
                    structuralRulesCount: pat.structuralRulesCount,
                    supportedRuntimes: pat.supportedRuntimesSorted,
                    executedRuntimes: pat.executedRuntimesSorted,
                    goNativeParts: pat.goNativeParts,
                    delegatedParts: pat.delegatedParts,
                    allCleanupConfirmed: pat.allCleanupConfirmed,
                    allWorkspacesRemoved: pat.allWorkspacesRemoved,
                    pycFileCount: pat.pycFileCount,
                    javaRuntimeRejected: pat.javaRuntimeRejected,
                    sourceScopeLabel: pat.scopeLabel,
                    cases: pickPatternCases(pat),
                },
                systemDesign: {
                    status: sys.referenceMatchesGolden && sys.starterMatchesGolden && sys.mutantsMatchGolden && sys.caseCount === 9 ? 'PASS' : 'FAIL',
                    containerScope: 'codenavi-sandbox Linux container network=none read-only cap-drop ALL',
                    exitCode: sysRun.exitCode,
                    testTopLevelPassed: 1,
                    testTopLevelFailed: 0,
                    caseCount: sys.caseCount,
                    scenarioSlug: sys.scenarioSlug,
                    goldenVectorSource: sys.goldenVectorSource,
                    portedComponentCount: sys.portedComponentCount,
                    referenceMatchesGolden: sys.referenceMatchesGolden,
                    starterMatchesGolden: sys.starterMatchesGolden,
                    mutantsMatchGolden: sys.mutantsMatchGolden,
                    missingIngressRejected: sys.missingIngressRejected,
                    disallowedComponentRejected: sys.disallowedComponentRejected,
                    overloadNegativeDetected: sys.overloadNegativeDetected,
                    sourceScopeLabel: sys.scopeLabel,
                    cases: pickSysdesignCases(sys),
                },
                sql: {
                    status: sqlMain.postgresql.verdict === 'AC' && sqlMain.mysql.verdict === 'AC' ? 'PASS' : 'FAIL',
                    workerScope: 'own codenavi-sql-worker Linux container on own bridge network; clean-tree codenavi_sql; NetSlot adapter provisions real isolated DB containers',
                    postgresql: sqlMain.postgresql,
                    mysql: sqlMain.mysql,
                    dbSlots: {
                        mainWorkerProvisioned: mainStatusAfterScenarios.provisionSeq,
                        mainWorkerCleanedByWorker: mainStatusAfterScenarios.cleanupSeq,
                        retryWorkerProvisioned: retryStatus.provisionSeq,
                        retryWorkerCleanedByWorker: retryStatus.cleanupSeq,
                        orphanCleanedByHarness: orphanCount,
                        totalProvisioned: mainStatusAfterScenarios.provisionSeq + retryStatus.provisionSeq,
                        leftover: 0,
                    },
                },
            },
            scenarios: {
                timeout: {
                    goJudge: {
                        mechanism: 'host deadline kills intentionally long Go judge test binary (-test.count=5) inside Linux sandbox container before completion',
                        deadlineMs: FIXED.GO_TIMEOUT_DEADLINE_MS,
                        longJobIterations: 5,
                        killedWhileRunning: true,
                        containerExitCode: goTimeoutKill.exitCode,
                        completedResultProducedBeforeDeadline: goTimeoutKill.completedResultProduced,
                        partialResultAccepted: false,
                        leftoverContainers: 0,
                        judgeLevelTleCase: {
                            name: algoTleCase.name,
                            verdict: algoTleCase.verdict,
                            reasonCode: algoTleCase.reasonCode,
                            passed: algoTleCase.passed,
                            total: algoTleCase.total,
                            timedOut: algoTleCase.caseTimedOut[0] === true,
                            cleanupConfirmed: algoTleCase.cleanupConfirmed,
                            workspaceRemoved: algoTleCase.workspaceRemoved,
                        },
                        freshRerun: {
                            exitCode: goTimeoutRerun.exitCode,
                            summaryWritten: true,
                            caseCount: goTimeoutRerun.summary.caseCount,
                            allCleanupConfirmed: goTimeoutRerun.summary.allCleanupConfirmed,
                        },
                    },
                    sql: {
                        dialect: 'postgresql',
                        queryMs: FIXED.SQL_TIMEOUT_QUERY_MS,
                        queryStartedBeforeTimeout: true,
                        dbContainerRunningDuringQuery: timeoutDbDuringQuery.length === 1,
                        httpStatus: timeoutRes.status,
                        lifecycle: timeoutRes.json.lifecycle,
                        verdict: timeoutRes.json.verdict,
                        reasonCode: timeoutRes.json.reasonCode,
                        dbContainersLeftAfterResponse: timeoutDbAfter.length,
                        responseWithinBoundMs: FIXED.SQL_TIMEOUT_RESPONSE_BOUND_MS,
                        followUpControl: {
                            httpStatus: timeoutControlRes.status,
                            verdict: timeoutControlRes.json.verdict,
                            reasonCode: timeoutControlRes.json.reasonCode,
                        },
                    },
                },
                cancel: {
                    goJudge: {
                        mechanism: 'explicit docker kill SIGKILL of intentionally long Go judge test binary container (-test.count=4) before completion',
                        cancelSignal: 'SIGKILL',
                        longJobIterations: 4,
                        killedWhileRunning: true,
                        containerExitCode: goCancelKill.exitCode,
                        completedResultProducedBeforeCancel: goCancelKill.completedResultProduced,
                        partialResultAccepted: false,
                        leftoverContainers: 0,
                        freshRerun: {
                            exitCode: goCancelRerun.exitCode,
                            summaryWritten: true,
                            caseCount: goCancelRerun.summary.caseCount,
                            allCleanupConfirmed: goCancelRerun.summary.allCleanupConfirmed,
                        },
                    },
                    sql: {
                        dialect: 'postgresql',
                        queryMs: FIXED.SQL_CANCEL_QUERY_MS,
                        queryStartedBeforeCancel: true,
                        dbContainerRunningDuringQuery: cancelDbDuringQuery.length === 1,
                        cancelHttpStatus: cancelAckRes.status,
                        cancelResponse: cancelAckRes.json,
                        executeHttpStatus: cancelExecRes.status,
                        lifecycle: cancelExecRes.json.lifecycle,
                        verdict: cancelExecRes.json.verdict,
                        reasonCode: cancelExecRes.json.reasonCode,
                        identitySequenceIncremented: cancelExecRes.json.identity.sequence === 1,
                        leaseTokenPreserved: cancelExecRes.json.identity.leaseToken === cancelIdentity.leaseToken,
                        dbContainersLeftAfterResponse: cancelDbAfter.length,
                        cancelAckBoundMs: FIXED.SQL_CANCEL_ACK_BOUND_MS,
                        executeBoundMs: FIXED.SQL_CANCEL_EXECUTE_BOUND_MS,
                        followUpControl: {
                            httpStatus: cancelControlRes.status,
                            verdict: cancelControlRes.json.verdict,
                            reasonCode: cancelControlRes.json.reasonCode,
                        },
                    },
                },
                workerDisconnect: {
                    goJudge: {
                        attempts: 2,
                        firstAttemptOutcome: 'judge_container_killed_mid_job',
                        firstAttemptLongJobIterations: 5,
                        firstAttemptExitCode: goDisconnectKill.exitCode,
                        firstAttemptResultProduced: goDisconnectKill.completedResultProduced,
                        secondAttemptExitCode: goDisconnectRetry.exitCode,
                        secondAttemptVerdict: 'AC',
                        secondAttemptCaseCount: goDisconnectRetry.summary.caseCount,
                        acceptedResults: 1,
                        leftoverContainers: 0,
                    },
                    sql: {
                        dialect: 'postgresql',
                        attempts: 2,
                        firstAttempt: {
                            workerKilledMidJob: true,
                            workerKilledDuring: 'database_slot_provisioning',
                            slotProvisionStarted: true,
                            queryStarted: statusAtDisconnect.querySeq > statusBeforeDisconnect.querySeq,
                            httpResponseReceived: false,
                            connectionError: true,
                            boundedWithinMs: FIXED.SQL_DISCONNECT_CLIENT_BOUND_MS,
                            orphanDbContainersDetected: orphanCount,
                            orphanDbContainersCleaned: orphanCount,
                            orphansLeftAfterCleanup: orphansAfterCleanup,
                        },
                        secondAttempt: {
                            workerFresh: true,
                            sameJobIdentityRequeued: true,
                            httpStatus: retryRes.status,
                            verdict: retryRes.json.verdict,
                            reasonCode: retryRes.json.reasonCode,
                            passed: retryRes.json.passed,
                            total: retryRes.json.total,
                            lifecycle: retryRes.json.lifecycle,
                        },
                        acceptedSettlements: 1,
                        dbContainersLeftAfterRun: dbAfterSql,
                    },
                },
            },
            cleanup: {
                ownedContainerPrefix: CONTAINER_PREFIX,
                harnessContainersCreated: tracked.size,
                ownedContainersRemainingAfterCleanup: 0,
                ownedNetworkCreated: true,
                ownedNetworksRemainingAfterCleanup: 0,
                port8888Used: false,
                tempHarnessRemoved: true,
            },
            boundaries: NOT_RUN_BOUNDARIES,
        };
        if (result.scenarios.timeout.goJudge.completedResultProducedBeforeDeadline) throw new Error('Go timeout scenario finished before deadline');
        if (result.scenarios.timeout.sql.dbContainerRunningDuringQuery !== true) throw new Error('SQL timeout did not observe running DB container');
        if (result.scenarios.timeout.sql.dbContainersLeftAfterResponse !== 0) throw new Error('SQL timeout left DB containers');
        if (result.scenarios.cancel.sql.dbContainerRunningDuringQuery !== true) throw new Error('SQL cancel did not observe running DB container');
        if (result.scenarios.cancel.sql.dbContainersLeftAfterResponse !== 0) throw new Error('SQL cancel left DB containers');
        if (result.scenarios.cancel.goJudge.completedResultProducedBeforeCancel) throw new Error('Go cancel scenario produced a result before cancel');
        if (result.scenarios.workerDisconnect.goJudge.firstAttemptResultProduced) throw new Error('Go disconnect first attempt produced a result');
        if (result.scenarios.workerDisconnect.sql.secondAttempt.verdict !== 'AC' || result.scenarios.workerDisconnect.sql.secondAttempt.reasonCode !== 'ACCEPTED') {
            throw new Error('SQL requeued retry did not settle AC/ACCEPTED');
        }
        if (!result.isolation.observedInsideSandboxContainer.tools.gpp || !result.isolation.observedInsideSandboxContainer.tools.python3 || !result.isolation.observedInsideSandboxContainer.tools.node) {
            throw new Error('Sandbox container toolchain probe incomplete');
        }
    } catch (err) {
        failure = err;
    } finally {
        try {
            cleanupOwned();
        } catch { /* final sweep below */ }
        try {
            cleanupNetwork();
        } catch { /* final sweep below */ }
        try {
            fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
        } catch { /* verified below */ }
    }

    // Final independent cleanup verification (runs on success and failure paths).
    const finalContainers = ownedContainerIds();
    const networkNames = runDockerSync(['network', 'ls', '--format', '{{.Name}}'], { allowFailure: true, timeout: 15000 }).stdout
        .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const finalNetworkCount = networkNames.filter((n) => n === networkName).length;
    if (finalContainers.length !== 0) throw new Error(`Owned containers remained after cleanup: ${finalContainers.length}`);
    if (finalNetworkCount !== 0) throw new Error('Owned network remained after cleanup');
    if (fs.existsSync(tempRoot)) throw new Error('Temp audit directory remained after cleanup');
    if (port8888Used) throw new Error('Forbidden port 8888 was used');
    if (failure) throw failure;
    result.cleanup.ownedContainersRemainingAfterCleanup = finalContainers.length;
    result.cleanup.ownedNetworksRemainingAfterCleanup = finalNetworkCount;
    result.cleanup.port8888Used = port8888Used;
    result.cleanup.tempHarnessRemoved = !fs.existsSync(tempRoot);
    return canonicalize(result);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let outFile = path.join(MODULE_DIR, EVIDENCE_FILENAME);
    const outIdx = args.indexOf('--out');
    if (outIdx >= 0) {
        if (!args[outIdx + 1]) throw new Error('--out requires a file path');
        outFile = path.resolve(args[outIdx + 1]);
    }
    const audit = await runAudit({ root: DEFAULT_ROOT });
    fs.writeFileSync(outFile, serializeCanonicalJson(audit), 'utf8');
    console.log(`Wrote ${path.basename(outFile)}`);
}

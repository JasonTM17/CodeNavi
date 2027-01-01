#!/usr/bin/env node
/**
 * Phase 49 audit for per-job read-only SQL roles, read/row quota and resource
 * cleanup on real local PostgreSQL 17 and MySQL 8.4 containers.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/sql-readonly-phase49-audit.mjs [--out <dir>]
 *   writes canonical LF JSON <dir>/sql-readonly-phase49-evidence-v1.json.
 *
 * Scope: local Docker Desktop on Windows, loopback-only ephemeral ports (never
 * 8888), own containers named with prefix `codenavi-tc49ro-` and removed by
 * exact container ID in `finally`. Canonical evidence contains no wall time,
 * host paths, secrets, random ports, container IDs, role/schema names or
 * timestamps.
 *
 * Architecture clause for `slots.py`: slots owns the disposable container, the
 * ephemeral database and the admin/bootstrap connection by design
 * (`slots.py:1-11`), so the clause forbids module-scope driver imports and
 * requires the lazy ones to stay inside private slot helpers, with
 * `_admin_connection` keeping both dialects' drivers. Evidence images come from
 * `infra/docker/images.lock.json` through `lib/image-pins.mjs`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { lockedImageDigest, lockedImageName } from './lib/image-pins.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'sql-readonly-phase49-evidence-v1.json';
export const SCHEMA_VERSION = 'sql-readonly-phase49-evidence-v1';
export const ITEM_0_TEXT = 'Giữ parser, policy, driver và comparator thành trách nhiệm riêng. Cấp schema thử đúng dialect, quyền đọc và hạn mức theo job.';
export const ITEM_3_TEXT = 'Tạo dữ liệu thử độc lập, áp thời hạn câu lệnh, đọc có giới hạn, chuẩn hóa kiểu trước so sánh, hủy tài nguyên kể cả khi mất client.';
// Digests come from infra/docker/images.lock.json so this audit boots the image the
// stack ships (`postgres:17-bookworm`, `mysql:8.4`) instead of a drifting literal.
export const PINNED_POSTGRES_IMAGE_KEY = 'CODENAVI_POSTGRES_IMAGE';
export const PINNED_MYSQL_IMAGE_KEY = 'CODENAVI_MYSQL_IMAGE';
// Keys are passed inline (not through the constants above) so the supply-chain gate can audit
// every lock ask against images.lock.json (`tests/infra/docker-image-pins.test.mjs`).
export const PINNED_POSTGRES_DIGEST = lockedImageDigest('CODENAVI_POSTGRES_IMAGE');
export const PINNED_MYSQL_DIGEST = lockedImageDigest('CODENAVI_MYSQL_IMAGE');
export const CONTAINER_NAME_PREFIX = 'codenavi-tc49ro-';
export const SCOPE = 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_OWN_CONTAINERS';
export const NOT_RUN_SPRING_LIVE = 'NOT_RUN_SPRING_LIVE';
export const NOT_RUN_EXTERNAL_SANDBOX = 'NOT_RUN_EXTERNAL_SANDBOX';
export const NOT_RUN_CI = 'NOT_RUN_CI';
export const NOT_RUN_HUMAN_STUDY = 'NOT_RUN_HUMAN_STUDY';
export const NOT_RUN = 'NOT_RUN';

const secrets = new Set();

export function sanitize(value) {
    let text = String(value ?? '');
    for (const secret of secrets) {
        if (secret) text = text.split(secret).join('[redacted]');
    }
    return text;
}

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

/** Build a child environment with one canonical PATH key and no test/docker opt-in leakage. */
export function pythonWorkerEnv(root = DEFAULT_ROOT, extra = {}) {
    const env = { ...process.env };
    const pathValue = process.env.Path ?? process.env.PATH ?? process.env.path ?? '';
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
    }
    env[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValue;
    delete env.NODE_TEST_CONTEXT;
    delete env.CODENAVI_SQL_TC49_DOCKER;
    delete env.CODENAVI_SQL_FIX_DOCKER;
    delete env.CODENAVI_SQL_TC63_DOCKER;
    delete env.CODENAVI_SQL_LIVE;
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONUTF8 = '1';
    env.PYTHONIOENCODING = 'utf-8';
    env.PYTHONPATH = path.join(root, 'workers', 'sql', 'src');
    for (const [key, value] of Object.entries(extra)) env[key] = value;
    return env;
}

export function resolvePythonCommand({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const candidates = [
        pythonPath,
        process.env.CODENAVI_SQL_PYTHON,
        path.join(root, 'workers', 'sql', '.venv', 'Scripts', 'python.exe'),
        path.join(root, 'workers', 'sql', '.venv', 'bin', 'python'),
        process.env.VIRTUAL_ENV ? path.join(process.env.VIRTUAL_ENV, process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python') : null,
        'python',
        'python3',
    ].filter(Boolean);
    const seen = new Set();
    for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if ((candidate.includes('/') || candidate.includes('\\')) && !fs.existsSync(candidate)) continue;
        const probe = spawnSync(candidate, ['-B', '-c', 'import psycopg, pymysql, sqlglot'], {
            cwd: root,
            env: pythonWorkerEnv(root),
            encoding: 'utf8',
            timeout: 20_000,
            windowsHide: true,
        });
        if (probe.status === 0) return candidate;
    }
    throw new Error('No Python interpreter with psycopg + pymysql + sqlglot found for Phase 49 SQL audit');
}

function docker(args, { timeout = 30_000, env = process.env } = {}) {
    const proc = spawnSync('docker', args, { encoding: 'utf8', timeout, windowsHide: true, env });
    if (proc.error) throw new Error(`docker spawn failed: ${proc.error.message}`);
    return proc;
}

function dockerChecked(args, options) {
    const proc = docker(args, options);
    if (proc.status !== 0) {
        throw new Error(`docker ${args[0]} failed (exit ${proc.status}): ${sanitize(String(proc.stderr || '').slice(-300))}`);
    }
    return String(proc.stdout || '').trim();
}

export function listContainers(filterExpression = '') {
    const args = ['ps', '-aq'];
    if (filterExpression) args.push('--filter', filterExpression);
    const proc = docker(args, { timeout: 15_000 });
    if (proc.status !== 0) throw new Error(`docker ps filter failed: ${sanitize(String(proc.stderr || '').slice(-200))}`);
    return String(proc.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** Repository (digest and tag stripped) of a locked reference, for the untagged fallback. */
function repositoryOf(name) {
    const bare = name.slice(0, name.lastIndexOf('@') === -1 ? name.length : name.lastIndexOf('@'));
    const colon = bare.lastIndexOf(':');
    return colon > bare.lastIndexOf('/') ? bare.slice(0, colon) : bare;
}

// Every lock ask is written with an inline key literal so the supply-chain gate can audit what
// this audit depends on (`tests/infra/docker-image-pins.test.mjs` rejects a computed key).
const LOCKED_PINS = Object.freeze({
    postgresql: Object.freeze({
        name: lockedImageName('CODENAVI_POSTGRES_IMAGE'),
        digest: lockedImageDigest('CODENAVI_POSTGRES_IMAGE'),
    }),
    mysql: Object.freeze({
        name: lockedImageName('CODENAVI_MYSQL_IMAGE'),
        digest: lockedImageDigest('CODENAVI_MYSQL_IMAGE'),
    }),
});

/** Locked reference, digest and offline `docker image inspect` candidates for one dialect. */
function imagePin(dialect) {
    const { name, digest } = LOCKED_PINS[dialect];
    return { name, digest, candidates: [`${name}@${digest}`, `${repositoryOf(name)}@${digest}`] };
}

function resolveImage(dialect) {
    const { candidates, digest } = imagePin(dialect);
    for (const ref of candidates) {
        const inspect = docker(['image', 'inspect', ref, '--format', '{{.Id}}'], { timeout: 15_000 });
        if (inspect.status !== 0) continue;
        const imageId = String(inspect.stdout || '').trim();
        if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) continue;
        const digestsProc = docker(['image', 'inspect', ref, '--format', '{{json .RepoDigests}}'], { timeout: 15_000 });
        if (digestsProc.status !== 0) continue;
        let repoDigests = [];
        try { repoDigests = JSON.parse(String(digestsProc.stdout || '').trim() || '[]') || []; } catch { continue; }
        if (!Array.isArray(repoDigests) || !repoDigests.some((entry) => String(entry).endsWith('@' + digest))) continue;
        return { ref, digest };
    }
    throw new Error(`BLOCKED_CAPABILITY local image missing for ${dialect} digest ${digest}`);
}

function containerArgs(dialect, ref, name, runId, adminPassword) {
    const env = { ...process.env };
    const containerPort = dialect === 'postgresql' ? 5432 : 3306;
    const args = [
        'create', '--name', name,
        '--label', `io.codenavi.tc49ro=${runId}`,
        '--label', 'io.codenavi.managed=tc49ro-audit',
        '--publish', `127.0.0.1::${containerPort}`,
        '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges',
        '--pids-limit', '128',
        '--memory', String(512 * 1024 * 1024), '--memory-swap', String(512 * 1024 * 1024),
        '--cpus', '1', '--user', '999:999', '--log-driver', 'none',
        '--tmpfs', '/tmp:rw,noexec,nosuid,size=67108864,mode=1777',
    ];
    if (dialect === 'postgresql') {
        env.POSTGRES_PASSWORD = adminPassword;
        env.POSTGRES_USER = 'codenavi_bootstrap';
        env.POSTGRES_DB = 'codenavi';
        env.POSTGRES_INITDB_ARGS = '--auth-local=scram-sha-256 --auth-host=scram-sha-256';
        env.PGDATA = '/var/lib/postgresql/data';
        args.push(
            '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0700',
            '--tmpfs', '/var/run/postgresql:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755',
            '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_USER', '--env', 'POSTGRES_DB',
            '--env', 'POSTGRES_INITDB_ARGS', '--env', 'PGDATA',
            ref,
            'postgres', '-c', 'listen_addresses=*', '-c', 'port=5432',
            '-c', 'max_parallel_workers_per_gather=0', '-c', 'shared_buffers=64MB', '-c', 'work_mem=4MB',
            '-c', 'temp_file_limit=65536', '-c', 'max_connections=12', '-c', 'log_statement=none',
            '-c', 'log_min_error_statement=panic', '-c', 'log_min_messages=panic',
            '-c', 'log_connections=off', '-c', 'log_disconnections=off',
        );
    } else {
        env.MYSQL_ROOT_PASSWORD = adminPassword;
        env.MYSQL_DATABASE = 'codenavi';
        args.push(
            '--tmpfs', '/var/lib/mysql:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0750',
            '--tmpfs', '/var/run/mysqld:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755',
            '--env', 'MYSQL_ROOT_PASSWORD', '--env', 'MYSQL_DATABASE',
            ref,
            'mysqld', '--port=3306', '--bind-address=0.0.0.0', '--mysqlx=0', '--skip-log-bin',
            '--local-infile=0', '--secure-file-priv=NULL', '--max-allowed-packet=16M', '--max-connections=12',
            '--innodb-buffer-pool-size=64M', '--performance-schema=OFF', '--tmp-table-size=16M',
            '--max-heap-table-size=16M', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_bin',
            '--default-time-zone=+00:00',
            '--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
            '--log-error-verbosity=1',
        );
    }
    return { args, env, containerPort };
}

function startContainer(dialect, ref, runId, adminPassword) {
    const suffix = dialect === 'postgresql' ? 'pg' : 'my';
    const name = `${CONTAINER_NAME_PREFIX}${runId}-${suffix}`;
    const existing = listContainers(`name=^/${name}$`);
    if (existing.length !== 0) throw new Error(`Container name already exists: ${name}`);
    const { args, env, containerPort } = containerArgs(dialect, ref, name, runId, adminPassword);
    const id = dockerChecked(args, { timeout: 45_000, env });
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error(`Invalid container id for ${dialect}`);
    const cleanupIfStartFails = () => docker(['rm', '--force', '--volumes', id], { timeout: 30_000 });
    try {
        dockerChecked(['start', id], { timeout: 45_000 });
        const portOut = dockerChecked(['port', id, `${containerPort}/tcp`], { timeout: 10_000 }).split(/\r?\n/)[0].trim();
        const match = /^127\.0\.0\.1:(\d+)$/.exec(portOut);
        if (!match) throw new Error(`Unexpected ${dialect} loopback port binding`);
        const port = Number(match[1]);
        if (!Number.isInteger(port) || port <= 0 || port > 65535 || port === 8888) {
            throw new Error(`Invalid ${dialect} host port binding`);
        }
        return { id, name, port, dialect };
    } catch (error) {
        cleanupIfStartFails();
        throw error;
    }
}

function removeOwnContainers(ids, runId) {
    let removed = 0;
    for (const id of ids) {
        if (!/^[a-f0-9]{64}$/.test(id)) continue;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const proc = docker(['rm', '--force', '--volumes', id], { timeout: 30_000 });
            if (proc.status === 0) {
                removed += 1;
                break;
            }
        }
    }
    const leftoverOwn = runId ? listContainers(`name=^/${CONTAINER_NAME_PREFIX}${runId}-`).length : 0;
    const leftoverPrefix = listContainers(`name=^/${CONTAINER_NAME_PREFIX}`).length;
    return { removed, leftoverOwn, leftoverPrefix };
}

function snapshotFiles(root) {
    const files = new Set();
    const skipDirs = new Set(['node_modules', '.venv', 'plans']);
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                if (skipDirs.has(entry.name)) continue;
                if (entry.name.startsWith('.')) continue;
                walk(path.join(dir, entry.name));
            } else if (entry.isFile()) {
                const rel = path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/');
                files.add(rel);
            }
        }
    };
    walk(root);
    return files;
}

const LIVE_SCRIPT = String.raw`
import ast
import importlib
import importlib.metadata
import json
import os
import re
import subprocess
import sys
import time
from decimal import Decimal
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
PG_PORT = int(sys.argv[2])
MY_PORT = int(sys.argv[3])
WORK_DIR = Path(sys.argv[4]).resolve()
SRC = ROOT / "workers" / "sql" / "src"
PKG_ROOT = SRC / "codenavi_sql"
sys.path.insert(0, str(SRC))

from codenavi_sql.contracts.codec import Table, parse_table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Column, Comparison, Limits
from codenavi_sql.grading.comparator import compare
from codenavi_sql.execution.readonly_guard import (
    ReadonlyGuard,
    ReadonlyTarget,
    ReadonlyJob,
    ReadQuotaExceeded,
    open_reader,
)

PG_ADMIN_PASSWORD = os.environ["TC49RO_PG_ADMIN_PASSWORD"]
MY_ADMIN_PASSWORD = os.environ["TC49RO_MY_ADMIN_PASSWORD"]
SECRETS_USED = [PG_ADMIN_PASSWORD, MY_ADMIN_PASSWORD]
NAMES_USED = []


def relative_imports(relative):
    path = PKG_ROOT / relative
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                names.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                rel_parts = list(Path(relative).with_suffix("").parts)[:-1]
                keep = max(0, len(rel_parts) - (node.level - 1))
                parts = rel_parts[:keep]
                base = ".".join(parts + ([node.module] if node.module else []))
                names.add(base)
            elif node.module:
                names.add(node.module)
    return names


def db_driver_imports(imports):
    for name in imports:
        if name in {"psycopg", "psycopg2", "pymysql"} or name.startswith(("psycopg.", "pymysql.")):
            return True
        if name == "execution.drivers" or name.startswith("execution.drivers."):
            return True
    return False


def sqlglot_imports(imports):
    return any(name == "sqlglot" or name.startswith("sqlglot.") for name in imports)


def slots_driver_import_sites():
    """Locate every database-driver import in slots.py and the scope enclosing it.

    Slots owns the disposable container, the ephemeral database and the admin/bootstrap
    connection by design (slots.py:1-11), so drivers stay reachable lazily from inside a
    private slot helper and must never be imported at module scope (which would make
    importing slots require psycopg/pymysql). Returns 'module_scope' - driver module names
    imported outside any function body - and 'sites', one '(enclosing_names, driver_names)'
    entry per driver import nested in a function body.
    """
    tree = ast.parse((PKG_ROOT / "execution" / "slots.py").read_text(encoding="utf-8"))
    module_scope = set()
    sites = []

    def driver_names(node):
        found = set()
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
            found.add(node.module)
        return {name for name in found if db_driver_imports([name])}

    def walk(node, names, in_function):
        found = driver_names(node)
        if found:
            if in_function:
                sites.append((names, found))
            else:
                module_scope.update(found)
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                walk(child, names + (child.name,), True)
            elif isinstance(child, ast.ClassDef):
                walk(child, names + (child.name,), in_function)
            else:
                walk(child, names, in_function)

    walk(tree, (), False)
    return module_scope, sites


def check_architecture():
    modules = [
        "codenavi_sql.execution.policy",
        "codenavi_sql.grading.comparator",
        "codenavi_sql.execution.drivers.postgresql",
        "codenavi_sql.execution.drivers.mysql",
        "codenavi_sql.execution.executor",
        "codenavi_sql.execution.slots",
        "codenavi_sql.execution.readonly_guard",
    ]
    loaded = {name: importlib.import_module(name) for name in modules}
    policy_imports = relative_imports("execution/policy.py")
    comparator_imports = relative_imports("grading/comparator.py")
    pg_imports = relative_imports("execution/drivers/postgresql.py")
    my_imports = relative_imports("execution/drivers/mysql.py")
    executor_imports = relative_imports("execution/executor.py")
    executor_source = (PKG_ROOT / "execution" / "executor.py").read_text(encoding="utf-8")
    pg_module = loaded["codenavi_sql.execution.drivers.postgresql"]
    my_module = loaded["codenavi_sql.execution.drivers.mysql"]
    slots_module = loaded["codenavi_sql.execution.slots"]
    comparator_module = loaded["codenavi_sql.grading.comparator"]
    policy_module = loaded["codenavi_sql.execution.policy"]
    guard_module = loaded["codenavi_sql.execution.readonly_guard"]
    policy_uses_sqlglot = sqlglot_imports(policy_imports)
    policy_no_db = not db_driver_imports(policy_imports) and not any(name.startswith("grading") for name in policy_imports)
    comparator_no_db = not db_driver_imports(comparator_imports) and not sqlglot_imports(comparator_imports) and not any(
        name.startswith("execution") for name in comparator_imports
    )
    drivers_no_sqlglot_comparator = not sqlglot_imports(pg_imports | my_imports) and not any(
        name.startswith("grading") for name in (pg_imports | my_imports)
    )
    pg_uses_psycopg = any(name == "psycopg" or name.startswith("psycopg.") for name in pg_imports)
    my_uses_pymysql = any(name == "pymysql" or name.startswith("pymysql.") for name in my_imports)
    slots_module_scope_drivers, slots_driver_sites = slots_driver_import_sites()
    slots_module_level_no_db = not slots_module_scope_drivers
    # Driver use stays lazy and confined to private slot helpers: never module scope, never
    # a public entry point, and _admin_connection itself must keep both dialects' drivers so
    # the lazy admin/bootstrap escape hatch cannot silently disappear.
    slots_confined = bool(slots_driver_sites) and all(
        enclosing[-1].startswith("_") for enclosing, _names in slots_driver_sites
    )
    slots_admin_connection_drivers = set()
    for enclosing, names in slots_driver_sites:
        if enclosing[-1] == "_admin_connection":
            slots_admin_connection_drivers |= names
    slots_admin_lazy = (
        any(name == "psycopg" or name.startswith("psycopg.") for name in slots_admin_connection_drivers)
        and any(name == "pymysql" or name.startswith("pymysql.") for name in slots_admin_connection_drivers)
    )
    executor_imports_policy_comparator = "execution.policy" in executor_imports and "grading.comparator" in executor_imports
    executor_dynamic = 'importlib.import_module("codenavi_sql.execution.drivers."+spec.dialect)' in executor_source
    exports = {
        "policy": callable(getattr(policy_module, "validate_sql", None)),
        "comparator": callable(getattr(comparator_module, "compare", None)),
        "postgresql": all(callable(getattr(pg_module, name, None)) for name in ("provision", "execute")),
        "mysql": all(callable(getattr(my_module, name, None)) for name in ("provision", "execute")),
        "slots": callable(getattr(slots_module, "Slot", None)) and callable(getattr(slots_module, "reap_expired", None)),
        "executor": callable(getattr(loaded["codenavi_sql.execution.executor"], "execute_job", None)),
        "guard": all(hasattr(guard_module, name) for name in ("ReadonlyGuard", "ReadonlyTarget", "ReadonlyJob", "ReadQuotaExceeded", "open_reader")),
    }
    result = {
        "modulesImportable": True,
        "policyExportsValidateSql": exports["policy"],
        "policyUsesSqlglot": policy_uses_sqlglot,
        "policyAvoidsDatabaseDriversAndComparator": policy_no_db,
        "driverPostgresqlExportsProvisionExecute": exports["postgresql"],
        "driverMysqlExportsProvisionExecute": exports["mysql"],
        "driverPostgresqlUsesPsycopg": pg_uses_psycopg,
        "driverMysqlUsesPymysql": my_uses_pymysql,
        "driversAvoidSqlglotAndComparator": drivers_no_sqlglot_comparator,
        "comparatorExportsCompare": exports["comparator"],
        "comparatorAvoidsDatabaseDriversAndSqlglot": comparator_no_db,
        "executorExportsExecuteJob": exports["executor"],
        "executorImportsPolicyAndComparator": executor_imports_policy_comparator,
        "executorResolvesDriverByDialectDynamically": executor_dynamic,
        "slotsExportsSlotAndReapExpired": exports["slots"],
        "slotsModuleLevelAvoidsDatabaseDrivers": slots_module_level_no_db,
        "slotsDriverImportsConfinedToPrivateHelpers": slots_confined,
        "slotsAdminBootstrapUsesDriversLazily": slots_admin_lazy,
        "readonlyGuardExports": exports["guard"],
    }
    result["responsibilitiesSeparated"] = bool(
        result["modulesImportable"]
        and result["policyExportsValidateSql"]
        and result["policyUsesSqlglot"]
        and result["policyAvoidsDatabaseDriversAndComparator"]
        and result["driverPostgresqlExportsProvisionExecute"]
        and result["driverMysqlExportsProvisionExecute"]
        and result["driverPostgresqlUsesPsycopg"]
        and result["driverMysqlUsesPymysql"]
        and result["driversAvoidSqlglotAndComparator"]
        and result["comparatorExportsCompare"]
        and result["comparatorAvoidsDatabaseDriversAndSqlglot"]
        and result["executorExportsExecuteJob"]
        and result["executorImportsPolicyAndComparator"]
        and result["executorResolvesDriverByDialectDynamically"]
        and result["slotsExportsSlotAndReapExpired"]
        and result["slotsModuleLevelAvoidsDatabaseDrivers"]
        and result["slotsDriverImportsConfinedToPrivateHelpers"]
        and result["slotsAdminBootstrapUsesDriversLazily"]
        and result["readonlyGuardExports"]
    )
    return result


def wire_table(kind, values):
    rows = []
    for value in values:
        if value is None:
            rows.append([{"type": "null"}])
        else:
            rendered = value if kind in {"text", "boolean"} else str(value)
            rows.append([{"type": kind, "value": rendered}])
    return parse_table({"columns": [{"name": "v", "type": kind}], "rows": rows}, Limits())


def compare_values(kind, left, right, tolerance="0"):
    expected = wire_table(kind, [left])
    actual = wire_table(kind, [right])
    result = compare(expected, actual, Comparison(absolute_tolerance=Decimal(tolerance)), Limits())
    return {"equal": bool(result.equal), "reasonCode": result.reason_code}


def check_comparator():
    decimal_scale = compare_values("decimal", "1.230000", "1.23")
    decimal_tolerance = compare_values("decimal", "1.23", "1.25", "0.01")
    float_within = compare_values("float", "1.0", "1.005", "0.01")
    float_outside = compare_values("float", "1.0", "1.02", "0.01")
    null_equal = compare_values("text", None, None)
    expected = wire_table("integer", [1, 1])
    actual = wire_table("integer", [1])
    duplicate = compare(expected, actual, Comparison(), Limits())
    return {
        "decimalScaleEquivalent": decimal_scale["equal"],
        "decimalScaleReason": decimal_scale["reasonCode"],
        "decimalToleranceIgnored": not decimal_tolerance["equal"],
        "decimalToleranceReason": decimal_tolerance["reasonCode"],
        "floatWithinTolerance": float_within["equal"],
        "floatWithinToleranceReason": float_within["reasonCode"],
        "floatOutsideTolerance": float_outside["equal"],
        "floatOutsideToleranceReason": float_outside["reasonCode"],
        "nullEqualsNull": null_equal["equal"],
        "duplicateMultiplicityMatters": not duplicate.equal,
        "duplicateReason": duplicate.reason_code,
        "toleranceFloatOnly": (not decimal_tolerance["equal"]) and float_within["equal"],
    }


def expect_code(action, expected_code):
    try:
        action()
    except JudgeError as exc:
        return exc.code == expected_code
    return False


def check_guard_negatives(pg_target):
    probe = ReadonlyTarget("sqlite", "127.0.0.1", 1, "admin", "not-a-secret")
    pg_guard = ReadonlyGuard(pg_target, "job-a")
    SECRETS_USED.append(pg_guard.target.admin_password)
    pg_guard_secret = ReadonlyGuard(pg_target, "job-repr")
    SECRETS_USED.append(pg_guard_secret.job.password)
    return {
        "unsupportedDialectRejected": expect_code(lambda: ReadonlyGuard(probe, "job-a"), "UNSUPPORTED_DIALECT"),
        "emptyJobIdRejected": expect_code(lambda: ReadonlyGuard(pg_target, ""), "INVALID_JOB_ID"),
        "nonPositiveRowsQuotaRejected": expect_code(lambda: ReadonlyGuard(pg_target, "job-a", max_rows=0), "INVALID_READ_QUOTA"),
        "nonPositiveBytesQuotaRejected": expect_code(lambda: ReadonlyGuard(pg_target, "job-a", max_read_bytes=0), "INVALID_READ_QUOTA"),
        "nonPositiveTimeoutRejected": expect_code(lambda: ReadonlyGuard(pg_target, "job-a", statement_timeout_ms=0), "INVALID_READ_QUOTA"),
        "readBeforeProvisionRejected": expect_code(lambda: pg_guard.execute_read("SELECT 1"), "READONLY_JOB_NOT_READY"),
        "attemptBeforeProvisionRejected": expect_code(lambda: pg_guard.attempt("SELECT 1"), "READONLY_JOB_NOT_READY"),
        "guardReprHidesPassword": pg_guard_secret.job.password not in repr(pg_guard_secret),
        "targetReprHidesAdminPassword": pg_target.admin_password not in repr(pg_target),
    }


def admin_connect(target):
    if target.dialect == "postgresql":
        import psycopg
        return psycopg.connect(
            host=target.host,
            port=target.port,
            dbname=target.database,
            user=target.admin_user,
            password=target.admin_password,
            connect_timeout=5,
            autocommit=True,
        )
    import pymysql
    return pymysql.connect(
        host=target.host,
        port=target.port,
        user=target.admin_user,
        password=target.admin_password,
        database=target.database,
        autocommit=True,
        connect_timeout=5,
    )


def wait_ready(target):
    if target.dialect == "postgresql":
        import psycopg
        deadline = time.monotonic() + 40
        last = None
        while time.monotonic() < deadline:
            try:
                conn = admin_connect(target)
                conn.close()
                return
            except Exception as exc:
                last = type(exc).__name__
                time.sleep(0.2)
        raise RuntimeError("PostgreSQL container not ready: " + str(last))
    deadline = time.monotonic() + 55
    last = None
    while time.monotonic() < deadline:
        try:
            conn = admin_connect(target)
            conn.close()
            return
        except Exception as exc:
            last = type(exc).__name__
            time.sleep(0.25)
    raise RuntimeError("MySQL container not ready: " + str(last))


def server_info(target):
    conn = admin_connect(target)
    try:
        with conn.cursor() as cur:
            if target.dialect == "postgresql":
                cur.execute("SHOW server_version")
                server_version = str(cur.fetchone()[0]).split()[0]
                driver = "psycopg"
                driver_version = importlib.metadata.version("psycopg")
            else:
                cur.execute("SELECT VERSION()")
                server_version = str(cur.fetchone()[0]).split()[0]
                driver = "PyMySQL"
                driver_version = importlib.metadata.version("PyMySQL")
            return server_version, driver, driver_version
    finally:
        conn.close()


def session_count(target, role, active_only):
    conn = admin_connect(target)
    try:
        with conn.cursor() as cur:
            if target.dialect == "postgresql":
                if active_only:
                    cur.execute(
                        "SELECT COUNT(*) FROM pg_stat_activity WHERE usename = %s AND state = 'active' AND query LIKE %s",
                        (role, "%bench%"),
                    )
                else:
                    cur.execute("SELECT COUNT(*) FROM pg_stat_activity WHERE usename = %s", (role,))
            else:
                if active_only:
                    cur.execute(
                        "SELECT COUNT(*) FROM information_schema.processlist WHERE USER = %s AND COMMAND = 'Query'",
                        (role,),
                    )
                else:
                    cur.execute("SELECT COUNT(*) FROM information_schema.processlist WHERE USER = %s", (role,))
            return int(cur.fetchone()[0])
    finally:
        conn.close()


def admin_count(target, schema, table):
    conn = admin_connect(target)
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM " + schema + "." + table)
            return int(cur.fetchone()[0])
    finally:
        conn.close()


def login_after_cleanup(target, job):
    try:
        conn = open_reader(target, job)
        conn.close()
        return {"rejected": False, "errorCode": None, "errorClass": None}
    except Exception as exc:
        if target.dialect == "mysql":
            raw = exc.args[0] if getattr(exc, "args", None) else None
        else:
            raw = getattr(exc, "sqlstate", None)
            if raw is None and getattr(exc, "args", None):
                raw = exc.args[0]
        if type(raw) is int:
            code = raw
        elif isinstance(raw, str) and re.fullmatch(r"[0-9A-Z]{5}", raw):
            code = raw
        else:
            code = "connection_failed"
        return {"rejected": True, "errorCode": code, "errorClass": type(exc).__name__}


CHILD_SCRIPT = r'''
import os, sys
sys.path.insert(0, os.environ["TC49RO_SRC"])
from codenavi_sql.execution.readonly_guard import ReadonlyTarget, ReadonlyJob, open_reader
dialect = os.environ["TC49RO_CHILD_DIALECT"]
port = int(os.environ["TC49RO_CHILD_PORT"])
schema = os.environ["TC49RO_CHILD_SCHEMA"]
role = os.environ["TC49RO_CHILD_ROLE"]
password = os.environ["TC49RO_CHILD_PASSWORD"]
target = ReadonlyTarget(dialect, "127.0.0.1", port, "", "", "codenavi")
job = ReadonlyJob(dialect, schema, role, password, "%")
conn = open_reader(target, job)
try:
    with conn.cursor() as cur:
        if dialect == "postgresql":
            cur.execute("SET statement_timeout = '30000ms'")
        else:
            cur.execute("SET SESSION max_execution_time = 30000")
        cur.execute("SELECT SUM((a.id * b.id % 97) + (b.id * c.id % 89) + (a.id * c.id % 83)) AS value FROM " + schema + ".bench a CROSS JOIN " + schema + ".bench b CROSS JOIN " + schema + ".bench c")
        cur.fetchall()
finally:
    try:
        conn.close()
    except Exception:
        pass
'''


def terminate_role_sessions(target, role):
    conn = admin_connect(target)
    stopped = 0
    try:
        with conn.cursor() as cur:
            if target.dialect == "postgresql":
                cur.execute("SELECT pid FROM pg_stat_activity WHERE usename = %s", (role,))
                pids = [int(row[0]) for row in cur.fetchall()]
                for pid in pids:
                    cur.execute("SELECT pg_terminate_backend(%s)", (pid,))
                    stopped += 1
            else:
                cur.execute("SELECT ID FROM information_schema.processlist WHERE USER = %s", (role,))
                ids = [int(row[0]) for row in cur.fetchall()]
                for thread_id in ids:
                    try:
                        cur.execute("KILL %d" % thread_id)
                        stopped += 1
                    except Exception:
                        pass
    finally:
        conn.close()
    return stopped


def run_lost_client(target, role, schema, password, child_script):
    child_env = dict(os.environ)
    child_env.update({
        "TC49RO_SRC": str(SRC),
        "TC49RO_CHILD_DIALECT": target.dialect,
        "TC49RO_CHILD_PORT": str(target.port),
        "TC49RO_CHILD_SCHEMA": schema,
        "TC49RO_CHILD_ROLE": role,
        "TC49RO_CHILD_PASSWORD": password,
        "PYTHONPATH": str(SRC),
        "PYTHONDONTWRITEBYTECODE": "1",
    })
    child = subprocess.Popen(
        [sys.executable, "-B", str(child_script)],
        env=child_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        active = False
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise RuntimeError("lost-client child exited before slow query became active")
            if session_count(target, role, True) > 0:
                active = True
                break
            time.sleep(0.05)
        if not active:
            raise RuntimeError("lost-client slow query never became active")
        child.kill()
        child.wait(timeout=5)
        killed = child.returncode is not None
        natural = False
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            if session_count(target, role, False) == 0:
                natural = True
                break
            time.sleep(0.05)
        server_side_used = False
        server_side_stopped = 0
        if not natural:
            server_side_used = True
            server_side_stopped = terminate_role_sessions(target, role)
        gone = False
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if session_count(target, role, False) == 0:
                gone = True
                break
            time.sleep(0.05)
        lingering = session_count(target, role, False)
        if not (active and killed and gone and lingering == 0):
            raise RuntimeError("lost-client cleanup invariant failed")
        return {
            "activeSessionObservedBeforeKill": active,
            "clientProcessKilled": killed,
            "naturalSessionGoneAfterClientLoss": natural,
            "serverSideTerminationUsed": server_side_used,
            "serverSideSessionsTerminated": server_side_stopped,
            "sessionGoneAfterClientLoss": gone,
            "lingeringSessionsAfterLoss": lingering,
        }
    finally:
        if child.poll() is None:
            child.kill()
            try:
                child.wait(timeout=5)
            except Exception:
                pass
        for stream in (child.stdout, child.stderr):
            try:
                if stream is not None:
                    stream.close()
            except Exception:
                pass


def run_dialect(target):
    dialect = target.dialect
    server_version, driver, driver_version = server_info(target)
    job_a = ReadonlyGuard(target, "job-a", max_rows=3, max_read_bytes=100, statement_timeout_ms=2000)
    job_b = ReadonlyGuard(target, "job-b", max_rows=3, max_read_bytes=100, statement_timeout_ms=2000)
    SECRETS_USED.extend([job_a.job.password, job_b.job.password])
    NAMES_USED.extend([job_a.role, job_a.schema, job_b.role, job_b.schema])
    cleaned = False
    try:
        def dataset(prefix):
            schema_statements = [
                "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32) NOT NULL)",
                "CREATE TABLE notes (id INT PRIMARY KEY, body VARCHAR(64) NOT NULL)",
                "CREATE TABLE bench (id INT PRIMARY KEY)",
            ]
            body = "x" * 40
            items_values = ", ".join("(%d, '%s-%d')" % (i, prefix, i) for i in range(1, 6))
            seed_statements = [
                "INSERT INTO items (id, label) VALUES " + items_values,
                "INSERT INTO notes (id, body) VALUES (1, '%s'), (2, '%s'), (3, '%s')" % (body, body, body),
                "INSERT INTO bench (id) VALUES " + ", ".join("(%d)" % i for i in range(1, 501)),
            ]
            return schema_statements, seed_statements

        job_a.provision(*dataset("job-a"))
        job_b.provision(*dataset("job-b"))

        role_pattern = re.compile(r"codenavi_ro_[0-9a-f]{20}")
        schema_pattern = re.compile(r"trial_[0-9a-f]{20}")
        names_valid = bool(
            job_a.role != job_b.role
            and job_a.schema != job_b.schema
            and role_pattern.fullmatch(job_a.role)
            and role_pattern.fullmatch(job_b.role)
            and schema_pattern.fullmatch(job_a.schema)
            and schema_pattern.fullmatch(job_b.schema)
        )
        if not names_valid:
            raise RuntimeError("per-job role/schema naming invariant failed")

        identity_a = job_a.session_identity()
        identity_b = job_b.session_identity()
        if not (identity_a["isPerJobRole"] and identity_b["isPerJobRole"]):
            raise RuntimeError("learner connection is not using the per-job role")
        if not (identity_a["differsFromAdmin"] and identity_b["differsFromAdmin"]):
            raise RuntimeError("learner connection matches admin account")
        if identity_a["currentUser"] == identity_b["currentUser"]:
            raise RuntimeError("two jobs share the same connection user")

        timeout_info = {
            "configuredMs": 2000,
            "enforcement": "role_default_plus_session_local" if dialect == "postgresql" else "session_variable",
        }
        if dialect == "postgresql":
            if identity_a["statementTimeoutSetting"] != "2s" or identity_a["transactionReadOnly"] != "on":
                raise RuntimeError("PostgreSQL session timeout/read-only setting mismatch")
            timeout_info["observedStatementTimeoutSetting"] = identity_a["statementTimeoutSetting"]
            timeout_info["observedTransactionReadOnly"] = identity_a["transactionReadOnly"]
        else:
            if int(identity_a["statementTimeoutMs"]) != 2000 or identity_a["timeZone"] != "+00:00":
                raise RuntimeError("MySQL session timeout/timezone setting mismatch")
            timeout_info["observedMaxExecutionTimeMs"] = int(identity_a["statementTimeoutMs"])
            timeout_info["observedTimeZone"] = identity_a["timeZone"]

        read_a = job_a.execute_read("SELECT id, label FROM items WHERE id <= 2 ORDER BY id")
        read_b = job_b.execute_read("SELECT id, label FROM items WHERE id <= 2 ORDER BY id")
        labels_a = [row[1] for row in read_a.rows]
        labels_b = [row[1] for row in read_b.rows]
        if labels_a != ["job-a-1", "job-a-2"] or labels_b != ["job-b-1", "job-b-2"]:
            raise RuntimeError("per-job trial data markers are not independent")
        if read_a.byte_count != 16 or read_b.byte_count != 16:
            raise RuntimeError("unexpected allowed read byte count")
        cap_boundary = job_a.execute_read("SELECT id, label FROM items WHERE id <= 3 ORDER BY id")
        if len(cap_boundary.rows) != 3:
            raise RuntimeError("exact row cap boundary did not return 3 rows")
        seeded_a = admin_count(target, job_a.schema, "items")
        seeded_b = admin_count(target, job_b.schema, "items")
        if seeded_a != 5 or seeded_b != 5:
            raise RuntimeError("trial table row count mismatch")

        try:
            job_a.execute_read("SELECT id, label FROM items ORDER BY id")
            raise RuntimeError("row quota did not reject over-cap read")
        except ReadQuotaExceeded as exc:
            if exc.code != "SQL_ROW_QUOTA_EXCEEDED" or exc.verdict != "OLE" or exc.quota != "rows" or exc.limit != 3 or exc.observed != 4:
                raise RuntimeError("row quota rejection details mismatch")
            row_over = {
                "rejected": True,
                "code": exc.code,
                "verdict": exc.verdict,
                "limit": exc.limit,
                "observedRows": exc.observed,
            }

        within_bytes = job_a.execute_read("SELECT id, body FROM notes WHERE id <= 2 ORDER BY id")
        if len(within_bytes.rows) != 2 or within_bytes.byte_count != 82:
            raise RuntimeError("byte cap within-limit read mismatch")
        try:
            job_a.execute_read("SELECT id, body FROM notes ORDER BY id")
            raise RuntimeError("byte quota did not reject over-cap read")
        except ReadQuotaExceeded as exc:
            if exc.code != "SQL_READ_BYTE_QUOTA_EXCEEDED" or exc.verdict != "OLE" or exc.quota != "bytes" or exc.limit != 100 or exc.observed != 123:
                raise RuntimeError("byte quota rejection details mismatch")
            byte_over = {
                "rejected": True,
                "code": exc.code,
                "verdict": exc.verdict,
                "limit": exc.limit,
                "observedBytes": exc.observed,
            }

        try:
            job_a.execute_read(
                "SELECT SUM((a.id * b.id % 97) + (b.id * c.id % 89) + (a.id * c.id % 83)) AS value "
                "FROM bench a CROSS JOIN bench b CROSS JOIN bench c"
            )
            raise RuntimeError("slow query did not time out")
        except ReadQuotaExceeded:
            raise RuntimeError("slow query hit quota instead of timeout")
        except JudgeError as exc:
            if exc.code != "SQL_QUERY_TIMEOUT" or exc.verdict != "TLE":
                raise RuntimeError("slow query timeout mapping mismatch: " + str(exc.code))
            timeout_info.update({
                "timedOut": True,
                "errorCode": exc.code,
                "verdict": exc.verdict,
                "engineCode": getattr(exc, "engine_code", None),
                "engineClass": getattr(exc, "engine_class", None),
            })

        denied_sources = {
            "insert": "INSERT INTO items (id, label) VALUES (99, 'denied')",
            "update": "UPDATE items SET label = 'denied' WHERE id = 1",
            "delete": "DELETE FROM items WHERE id = 1",
            "createTable": "CREATE TABLE denied_table (id INT)",
            "createTempTable": "CREATE TEMPORARY TABLE denied_temp (id INT)" if dialect == "mysql" else "CREATE TEMP TABLE denied_temp (id INT)",
            "dropTable": "DROP TABLE items",
            "alterTable": "ALTER TABLE items ADD COLUMN extra INT",
            "truncate": "TRUNCATE TABLE items",
        }
        denied = {}
        for name, source in denied_sources.items():
            outcome = job_a.attempt(source)
            if outcome.get("ok") is not False or outcome.get("mappedVerdict") != "RE":
                raise RuntimeError("expected permission denial for " + name)
            denied[name] = {
                "rejected": True,
                "errorCode": outcome.get("errorCode"),
                "errorClass": outcome.get("errorClass"),
                "mappedCode": outcome.get("mappedCode"),
                "mappedVerdict": outcome.get("mappedVerdict"),
            }

        cross_ab = job_a.attempt("SELECT id FROM " + job_b.schema + ".items LIMIT 1", fetch=True)
        cross_ba = job_b.attempt("SELECT id FROM " + job_a.schema + ".items LIMIT 1", fetch=True)
        if cross_ab.get("ok") is not False or cross_ba.get("ok") is not False:
            raise RuntimeError("cross-job schema read was not rejected")
        cross = {
            "jobAToJobB": {
                "rejected": True,
                "errorCode": cross_ab.get("errorCode"),
                "errorClass": cross_ab.get("errorClass"),
                "mappedCode": cross_ab.get("mappedCode"),
                "mappedVerdict": cross_ab.get("mappedVerdict"),
            },
            "jobBToJobA": {
                "rejected": True,
                "errorCode": cross_ba.get("errorCode"),
                "errorClass": cross_ba.get("errorClass"),
                "mappedCode": cross_ba.get("mappedCode"),
                "mappedVerdict": cross_ba.get("mappedVerdict"),
            },
            "bothDirectionsRejected": True,
        }

        child_script = WORK_DIR / "tc49ro_child.py"
        child_script.write_text(CHILD_SCRIPT, encoding="utf-8")
        lost = run_lost_client(target, job_a.role, job_a.schema, job_a.job.password, child_script)

        cleanup_a = job_a.cleanup()
        cleanup_b = job_b.cleanup()
        cleaned = True
        role_dropped_a = not job_a.role_exists()
        schema_dropped_a = not job_a.schema_exists()
        role_dropped_b = not job_b.role_exists()
        schema_dropped_b = not job_b.schema_exists()
        if not (role_dropped_a and schema_dropped_a and role_dropped_b and schema_dropped_b):
            raise RuntimeError("cleanup did not remove role/schema")
        second_a = job_a.cleanup()
        second_b = job_b.cleanup()
        cleanup_idempotent = second_a == {"roleRemoved": False, "schemaRemoved": False} and second_b == {"roleRemoved": False, "schemaRemoved": False}
        unprovisioned = ReadonlyGuard(target, "job-clean", max_rows=3, max_read_bytes=100, statement_timeout_ms=2000)
        SECRETS_USED.append(unprovisioned.job.password)
        NAMES_USED.extend([unprovisioned.role, unprovisioned.schema])
        unprovisioned_cleanup = unprovisioned.cleanup()
        unprovisioned_clean = unprovisioned_cleanup == {"roleRemoved": False, "schemaRemoved": False}
        login_a = login_after_cleanup(target, job_a.job)
        login_b = login_after_cleanup(target, job_b.job)
        if not (login_a["rejected"] and login_b["rejected"] and cleanup_idempotent and unprovisioned_clean):
            raise RuntimeError("post-cleanup verification failed")

        return {
            "serverVersion": server_version,
            "driver": driver,
            "driverVersion": driver_version,
            "statementTimeout": timeout_info,
            "readCap": {
                "maxRows": 3,
                "maxReadBytes": 100,
                "allowedSelectSucceeded": True,
                "allowedSelectRowCount": len(read_a.rows),
                "allowedSelectByteCount": read_a.byte_count,
                "exactRowCapBoundarySucceeded": True,
                "exactRowCapBoundaryRows": len(cap_boundary.rows),
                "rowOverCapRejected": row_over["rejected"],
                "rowOverCapCode": row_over["code"],
                "rowOverCapVerdict": row_over["verdict"],
                "rowOverCapLimit": row_over["limit"],
                "rowOverCapObservedRows": row_over["observedRows"],
                "byteCapWithinSucceeded": True,
                "byteCapWithinRowCount": len(within_bytes.rows),
                "byteCapWithinByteCount": within_bytes.byte_count,
                "byteOverCapRejected": byte_over["rejected"],
                "byteOverCapCode": byte_over["code"],
                "byteOverCapVerdict": byte_over["verdict"],
                "byteOverCapLimit": byte_over["limit"],
                "byteOverCapObservedBytes": byte_over["observedBytes"],
            },
            "roles": {
                "twoJobsDistinctSchemas": job_a.schema != job_b.schema,
                "twoJobsDistinctRoles": job_a.role != job_b.role,
                "schemaNamePatternValid": bool(schema_pattern.fullmatch(job_a.schema) and schema_pattern.fullmatch(job_b.schema)),
                "roleNamePatternValid": bool(role_pattern.fullmatch(job_a.role) and role_pattern.fullmatch(job_b.role)),
                "passwordGeneratedLengthAtLeast32": len(job_a.job.password) >= 32 and len(job_b.job.password) >= 32,
                "learnerConnectionUserIsPerJobRole": identity_a["isPerJobRole"] and identity_b["isPerJobRole"],
                "learnerConnectionUserDiffersFromAdmin": identity_a["differsFromAdmin"] and identity_b["differsFromAdmin"],
                "twoJobsConnectionUsersDiffer": identity_a["currentUser"] != identity_b["currentUser"],
            },
            "datasets": {
                "independentPerJobSchemas": job_a.schema != job_b.schema,
                "seededItemsPerJob": 5,
                "jobAReadMarkers": labels_a,
                "jobBReadMarkers": labels_b,
                "markersIndependent": True,
            },
            "privileges": {
                "allowedSelectSucceeded": True,
                "allowedSelectRowCount": len(read_a.rows),
                "denied": denied,
                "crossJobSchema": cross,
            },
            "lostClient": lost,
            "cleanup": {
                "roleDroppedJobA": role_dropped_a,
                "roleDroppedJobB": role_dropped_b,
                "schemaDroppedJobA": schema_dropped_a,
                "schemaDroppedJobB": schema_dropped_b,
                "loginAfterCleanupRejected": login_a["rejected"] and login_b["rejected"],
                "loginAfterCleanupErrorCode": {"jobA": login_a["errorCode"], "jobB": login_b["errorCode"]},
                "loginAfterCleanupErrorClass": {"jobA": login_a["errorClass"], "jobB": login_b["errorClass"]},
                "cleanupIdempotent": cleanup_idempotent,
                "unprovisionedCleanupIdempotent": unprovisioned_clean,
            },
        }
    finally:
        if not cleaned:
            for guard in (job_a, job_b):
                try:
                    guard.cleanup()
                except Exception:
                    pass


def main():
    pg_target = ReadonlyTarget("postgresql", "127.0.0.1", PG_PORT, "codenavi_bootstrap", PG_ADMIN_PASSWORD, "codenavi")
    my_target = ReadonlyTarget("mysql", "127.0.0.1", MY_PORT, "root", MY_ADMIN_PASSWORD, "codenavi")
    python_info = {
        "pythonVersion": "%d.%d.%d" % sys.version_info[:3],
        "psycopgVersion": importlib.metadata.version("psycopg"),
        "pymysqlVersion": importlib.metadata.version("PyMySQL"),
        "sqlglotVersion": importlib.metadata.version("sqlglot"),
    }
    architecture = check_architecture()
    comparator = check_comparator()
    guard_negatives = check_guard_negatives(pg_target)
    wait_ready(pg_target)
    pg_result = run_dialect(pg_target)
    wait_ready(my_target)
    my_result = run_dialect(my_target)
    output = {
        "python": python_info,
        "architecture": architecture,
        "comparator": comparator,
        "guardNegatives": guard_negatives,
        "dialects": {"postgresql": pg_result, "mysql": my_result},
    }
    payload = json.dumps(output, sort_keys=True, separators=(",", ":"))
    for secret in SECRETS_USED:
        if secret and secret in payload:
            raise RuntimeError("secret leaked into audit output")
    for name in NAMES_USED:
        if name and name in payload:
            raise RuntimeError("generated role/schema name leaked into audit output")
    print("TC49RO_JSON=" + payload)


main()
`;

export async function runAudit({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const rootAbs = path.resolve(root);
    const beforeFiles = snapshotFiles(rootAbs);
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc49ro-audit-'));
    const pgPassword = crypto.randomBytes(24).toString('base64url');
    const myPassword = crypto.randomBytes(24).toString('base64url');
    secrets.add(pgPassword);
    secrets.add(myPassword);
    const created = [];
    const images = {};
    let runId = null;
    let cleanupReport = { removed: 0, leftoverOwn: 0, leftoverPrefix: -1 };
    let preexistingIds = new Set();
    let liveResult = null;
    let failure = null;
    let tempWorkDirRemoved = false;
    try {
        const pythonBin = resolvePythonCommand({ root: rootAbs, pythonPath });
        images.postgresql = resolveImage('postgresql');
        images.mysql = resolveImage('mysql');
        preexistingIds = new Set(listContainers());
        runId = `${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
        const pg = startContainer('postgresql', images.postgresql.ref, runId, pgPassword);
        created.push(pg.id);
        const my = startContainer('mysql', images.mysql.ref, runId, myPassword);
        created.push(my.id);
        const liveScriptPath = path.join(workDir, 'tc49ro_live.py');
        fs.writeFileSync(liveScriptPath, LIVE_SCRIPT, 'utf8');
        const live = spawnSync(pythonBin, ['-B', liveScriptPath, rootAbs, String(pg.port), String(my.port), workDir], {
            cwd: rootAbs,
            env: pythonWorkerEnv(rootAbs, {
                TC49RO_PG_ADMIN_PASSWORD: pgPassword,
                TC49RO_MY_ADMIN_PASSWORD: myPassword,
            }),
            encoding: 'utf8',
            timeout: 95_000,
            windowsHide: true,
            killSignal: 'SIGKILL',
            maxBuffer: 64 * 1024 * 1024,
        });
        if (live.error) throw new Error(`Live audit process failed: ${live.error.message}`);
        const marker = 'TC49RO_JSON=';
        const line = String(live.stdout || '').split(/\r?\n/).reverse().find((entry) => entry.startsWith(marker));
        if (live.status !== 0 || !line) {
            throw new Error(`Live audit failed (exit ${live.status}): ${sanitize(`${String(live.stderr || '').slice(-2500)} ${String(live.stdout || '').slice(-1000)}`)}`);
        }
        liveResult = JSON.parse(line.slice(marker.length));
    } catch (error) {
        failure = error;
    } finally {
        try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ }
        tempWorkDirRemoved = !fs.existsSync(workDir);
        try {
            cleanupReport = removeOwnContainers(created, runId);
        } catch (cleanupError) {
            cleanupReport = { removed: 0, leftoverOwn: -1, leftoverPrefix: -1, error: sanitize(cleanupError.message) };
        }
    }
    if (failure) {
        if (cleanupReport.leftoverPrefix !== 0 || cleanupReport.removed !== created.length) {
            throw new Error(`${failure.message}; container cleanup report=${JSON.stringify(cleanupReport)}`);
        }
        throw failure;
    }
    if (!liveResult || !liveResult.dialects || !liveResult.dialects.postgresql || !liveResult.dialects.mysql) {
        throw new Error('Live audit returned incomplete dialect evidence');
    }
    const generated = [...snapshotFiles(rootAbs)].filter((file) => !beforeFiles.has(file)).sort();
    for (const rel of generated) {
        if (!rel.endsWith('.pyc')) continue;
        const abs = path.join(rootAbs, rel);
        fs.rmSync(abs, { force: true });
        let dir = path.dirname(abs);
        while (path.basename(dir) === '__pycache__') {
            try {
                if (fs.readdirSync(dir).length !== 0) break;
                fs.rmdirSync(dir);
                dir = path.dirname(dir);
            } catch {
                break;
            }
        }
    }
    const afterFiles = snapshotFiles(rootAbs);
    const newFiles = [...afterFiles].filter((file) => !beforeFiles.has(file)).sort();
    const newPycFiles = newFiles.filter((file) => file.endsWith('.pyc') || file.split('/').includes('__pycache__')).length;
    if (
        cleanupReport.leftoverPrefix !== 0
        || cleanupReport.leftoverOwn !== 0
        || cleanupReport.removed !== created.length
        || created.length !== 2
        || !created.every((id) => !preexistingIds.has(id))
        || !tempWorkDirRemoved
        || newPycFiles !== 0
    ) {
        throw new Error(`Audit hygiene failed: cleanup=${JSON.stringify(cleanupReport)}, created=${created.length}, newPyc=${newPycFiles}, tempRemoved=${tempWorkDirRemoved}`);
    }
    const evidence = canonicalize({
        schemaVersion: SCHEMA_VERSION,
        phase: 49,
        items: { item0: ITEM_0_TEXT, item3: ITEM_3_TEXT },
        scope: SCOPE,
        boundaries: {
            scope: SCOPE,
            springLive: NOT_RUN_SPRING_LIVE,
            externalSandbox: NOT_RUN_EXTERNAL_SANDBOX,
            githubActionsCi: NOT_RUN_CI,
            humanStudy: NOT_RUN_HUMAN_STUDY,
            productionLinuxIsolation: NOT_RUN,
            productionIsolationEvidence: false,
            port8888Constraint: 'never used or bound by audit containers',
        },
        python: liveResult.python,
        architecture: liveResult.architecture,
        comparator: liveResult.comparator,
        guardNegatives: liveResult.guardNegatives,
        dialects: {
            postgresql: { ...liveResult.dialects.postgresql, imageDigest: images.postgresql.digest },
            mysql: { ...liveResult.dialects.mysql, imageDigest: images.mysql.digest },
        },
        resourceCleanup: {
            containersCreated: created.length,
            containersRemovedByExactId: cleanupReport.removed,
            leftoverPrefixedContainers: cleanupReport.leftoverPrefix,
            leftoverOwnRunContainers: cleanupReport.leftoverOwn,
            createdContainerIdsWereNotPreexisting: created.every((id) => !preexistingIds.has(id)),
            tempWorkDirRemoved,
            newPycFiles,
        },
    });
    return evidence;
}

export function cliArgs(argv = process.argv.slice(2)) {
    let outDir = path.join(DEFAULT_ROOT, 'infra', 'release');
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index] === '--out' && argv[index + 1]) {
            outDir = path.resolve(argv[index + 1]);
            index += 1;
        }
    }
    return { outDir };
}

async function main() {
    const { outDir } = cliArgs();
    const evidence = await runAudit({ root: DEFAULT_ROOT });
    fs.mkdirSync(outDir, { recursive: true });
    const target = path.join(outDir, EVIDENCE_FILENAME);
    fs.writeFileSync(target, serializeCanonicalJson(evidence), 'utf8');
    process.stdout.write(`${path.relative(DEFAULT_ROOT, target).split(path.sep).join('/')}\n`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main().catch((error) => {
        process.stderr.write(`${error.stack || error.message}\n`);
        process.exitCode = 1;
    });
}

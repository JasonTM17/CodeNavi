#!/usr/bin/env node
/**
 * Phase 16 item 2 audit: Python SQL normalization/contracts/policy/comparator,
 * real PostgreSQL 17 and MySQL 8.4 drivers, result comparison and resource cleanup.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/python-sql-phase16-audit.mjs [--out <dir>]
 *   writes canonical LF JSON <dir>/python-sql-phase16-evidence-v1.json.
 *
 * Scope: clean source tree under `root`. Python processes always run with `-B`,
 * `PYTHONDONTWRITEBYTECODE=1` and an explicit `PYTHONPATH` pointing to this
 * tree's `workers/sql/src`. Disposable Docker containers are named with the
 * unique prefix `codenavi-tc16sql-<timestamp>`, published only on loopback
 * `127.0.0.1::<ephemeral>` (never port 8888), captured by exact container ID,
 * and removed by exact ID in `finally`. No timestamp, wall duration, random
 * port, container ID or host path is stored in canonical evidence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { lockedImageRef } from './lib/image-pins.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'python-sql-phase16-evidence-v1.json';
export const SCHEMA_VERSION = 'python-sql-phase16-evidence-v1';
export const ITEM_TEXT = 'Chuẩn hóa Python SQL, driver, so sánh kết quả, dọn tài nguyên.';
// Pinned engine images come from infra/docker/images.lock.json (SSOT for what this project
// ships); a literal here drifts from the lock without anything failing.
export const PINNED_POSTGRES_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');
export const PINNED_MYSQL_IMAGE = lockedImageRef('CODENAVI_MYSQL_IMAGE');
export const CONTAINER_NAME_PREFIX = 'codenavi-tc16sql-';
export const PORT_8888_FORBIDDEN = true;
export const EXTERNAL_SANDBOX_NOT_RUN = 'NOT_RUN_EXTERNAL_SANDBOX';
export const SPRING_LIVE_NOT_RUN = 'NOT_RUN_SPRING_LIVE';
export const CI_NOT_RUN = 'NOT_RUN_CI';
export const HUMAN_STUDY_NOT_RUN = 'NOT_RUN_HUMAN_STUDY';
export const G6_NOT_RUN = 'NOT_RUN';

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
    env.CODENAVI_CONTRACT_SCHEMA = path.join(root, 'packages', 'contracts', 'schema', 'protocol-v1.schema.json');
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
        const probe = spawnSync(candidate, ['-B', '-c', 'import sqlglot, psycopg, pymysql'], {
            cwd: root,
            env: pythonWorkerEnv(root),
            encoding: 'utf8',
            timeout: 20_000,
            windowsHide: true,
        });
        if (probe.status === 0) return candidate;
    }
    throw new Error('No Python interpreter with sqlglot + psycopg + pymysql found for SQL worker audit');
}

function childEnv(root, extra = {}) {
    return pythonWorkerEnv(root, extra);
}

function runPythonJson(pythonBin, root, workDir, label, scriptSource, scriptArgs, timeoutMs) {
    const scriptName = `${label}.py`;
    const scriptPath = path.join(workDir, scriptName);
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    const proc = spawnSync(pythonBin, ['-B', scriptPath, ...scriptArgs], {
        cwd: root,
        env: childEnv(root),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (proc.error) throw new Error(`Python probe ${label} spawn failed: ${proc.error.message}`);
    const marker = `${label.toUpperCase()}_JSON=`;
    const line = String(proc.stdout || '').split(/\r?\n/).reverse().find((entry) => entry.startsWith(marker));
    if (proc.status !== 0 || !line) {
        throw new Error(`Python probe ${label} failed (exit ${proc.status}): ${String(proc.stderr || '').slice(-2000)}\n${String(proc.stdout || '').slice(-1200)}`);
    }
    return JSON.parse(line.slice(marker.length));
}

const PYTHON_PROBE = String.raw`
import importlib.util, json, sys
out = {
    "pythonVersion": "%d.%d.%d" % sys.version_info[:3],
    "sqlglot": bool(importlib.util.find_spec("sqlglot")),
    "psycopg": bool(importlib.util.find_spec("psycopg")),
    "pymysql": bool(importlib.util.find_spec("pymysql")),
}
print("TC16_PROBE_JSON=" + json.dumps(out, sort_keys=True))
`;

const COMPARATOR_FIXTURE_SCRIPT = String.raw`
import json
from decimal import Decimal

from codenavi_sql.contracts.codec import collect, driver_cell
from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.contracts.payload import Column, Comparison, Limits, TieKey
from codenavi_sql.grading.comparator import compare

L = Limits()


def table(values, kind="integer", name="value"):
    return collect(
        (Column(name, kind),),
        [
            [{"type": "null"} if value is None else {"type": kind, "value": value if kind in {"text", "boolean"} else str(value)}]
            for value in values
        ],
        L,
    )


def equal(left, right, policy=None):
    return compare(left, right, policy or Comparison(), L).equal


def raises(fn, exc_types):
    try:
        fn()
    except exc_types:
        return True
    except Exception:
        return False
    return False


results = {}


def check(name, fn):
    results[name] = bool(fn())


check("null_not_text_literal", lambda: not equal(table([None], "text"), table(["NULL"], "text")))
check("null_not_zero", lambda: not equal(table([None]), table([0])))
check("null_not_false", lambda: not equal(table([None], "boolean"), table([False], "boolean")))
check("duplicate_counted", lambda: not equal(table([1, 1, 2]), table([1, 2, 2])))
check("bag_permutation_accepted", lambda: equal(table([1, 1, 2]), table([2, 1, 1])))
check("ordered_permutation_rejected", lambda: not equal(table([1, 2]), table([2, 1]), Comparison(mode="ordered")))
check("bigint_no_rounding", lambda: not equal(table([2 ** 60]), table([2 ** 60 + 1])))
check("decimal_scale_equivalent", lambda: equal(table(["1.0"], "decimal"), table(["1.00"], "decimal")))
check(
    "decimal_not_rounded",
    lambda: not equal(
        table(["1.000000000000000000000000000001"], "decimal"),
        table(["1.000000000000000000000000000002"], "decimal"),
    ),
)
check(
    "decimal_ignores_float_tolerance",
    lambda: not equal(
        table(["1.00"], "decimal"),
        table(["1.01"], "decimal"),
        Comparison(absolute_tolerance=Decimal("0.1")),
    ),
)
check(
    "float_absolute_tolerance_within",
    lambda: equal(table(["0.0"], "float"), table(["0.05"], "float"), Comparison(absolute_tolerance=Decimal("0.1"))),
)
check(
    "float_absolute_tolerance_outside",
    lambda: not equal(table(["0.0"], "float"), table(["0.11"], "float"), Comparison(absolute_tolerance=Decimal("0.1"))),
)
check(
    "float_relative_tolerance_within",
    lambda: equal(table(["1000"], "float"), table(["1000.01"], "float"), Comparison(relative_tolerance=Decimal("0.0001"))),
)
check(
    "tolerant_matching_not_greedy",
    lambda: equal(table(["0", "0.15"], "float"), table(["0.1", "-0.1"], "float"), Comparison(absolute_tolerance=Decimal("0.1"))),
)
check(
    "tolerant_matching_distinct_owners",
    lambda: not equal(table(["0.15", "0.15"], "float"), table(["0.1", "-0.1"], "float"), Comparison(absolute_tolerance=Decimal("0.1"))),
)
check("text_case_preserved", lambda: not equal(table(["a"], "text"), table(["A"], "text")))
check("text_leading_space_preserved", lambda: not equal(table(["a"], "text"), table([" a"], "text")))
check("text_trailing_space_preserved", lambda: not equal(table(["a"], "text"), table(["a "], "text")))
check("text_newline_preserved", lambda: not equal(table(["a"], "text"), table(["a\n"], "text")))
check("unicode_not_normalized", lambda: not equal(table(["é"], "text"), table(["e\u0301"], "text")))
check("signed_zero_equal", lambda: equal(table(["-0.0"], "float"), table(["0.0"], "float")))
check(
    "instant_offsets_compare_by_instant",
    lambda: equal(table(["2026-01-01T00:00:00+00:00"], "instant"), table(["2026-01-01T07:00:00+07:00"], "instant")),
)
check("local_timestamp_rejects_timezone", lambda: raises(lambda: table(["2026-01-01T00:00:00+00:00"], "timestamp"), JudgeError))
check("nonfinite_rejected", lambda: raises(lambda: [table([v], "float") for v in ("NaN", "Infinity", "-Infinity")], JudgeError))
check("driver_boolean_not_coerced_to_integer", lambda: raises(lambda: driver_cell(True, "integer"), JudgeError))


def _driver_decimal():
    cell = driver_cell(Decimal("10.500000"), "decimal")
    return cell == {"type": "decimal", "value": "10.500000"} and equal(table(["10.5"], "decimal"), table(["10.500000"], "decimal"))


check("driver_decimal_preserved", _driver_decimal)
check("alias_optional_by_default", lambda: equal(table([1], name="a"), table([1], name="b")))
check("alias_required_when_flag", lambda: not equal(table([1], name="a"), table([1], name="b"), Comparison(check_column_names=True)))
columns_dup = (Column("v", "integer"), Column("v", "integer"))
left_dup = collect(columns_dup, [[{"type": "integer", "value": "1"}, {"type": "integer", "value": "2"}]], L)
right_dup = collect(columns_dup, [[{"type": "integer", "value": "2"}, {"type": "integer", "value": "2"}]], L)
check("duplicate_aliases_preserved", lambda: not equal(left_dup, right_dup))
check("named_mapping_requires_unique_columns", lambda: raises(lambda: Comparison.parse({"matchColumnsByName": True}, columns_dup), ConfigurationError))

tie_columns = (Column("score", "integer"), Column("name", "text"))


def tie_rows(raw):
    return collect(
        tie_columns,
        [[{"type": "integer", "value": str(score)}, {"type": "text", "value": name}] for score, name in raw],
        L,
    )


tie_policy = Comparison(mode="ordered_with_ties", tie_keys=(TieKey(0, "desc", "last"),))
tie_expected = tie_rows([(2, "a"), (2, "b"), (1, "c")])
check("ties_inner_swap_accepted", lambda: equal(tie_expected, tie_rows([(2, "b"), (2, "a"), (1, "c")]), tie_policy))
check("ties_group_order_rejected", lambda: not equal(tie_expected, tie_rows([(1, "c"), (2, "a"), (2, "b")]), tie_policy))
check("ties_multiplicity_rejected", lambda: not equal(tie_expected, tie_rows([(2, "b"), (2, "b"), (1, "c")]), tie_policy))

empty_columns = (Column("a", "integer"), Column("b", "integer"))
empty_actual = collect(empty_columns, [], L)
check("empty_column_count_checked", lambda: compare(table([]), empty_actual, Comparison(), L).reason_code == "COLUMN_COUNT_MISMATCH")
check("empty_column_type_checked", lambda: not equal(table([]), table([], "text")))

out = {
    "total": len(results),
    "passed": sum(1 for value in results.values() if value),
    "failed": sum(1 for value in results.values() if not value),
    "allPassed": all(results.values()),
    "results": {key: results[key] for key in sorted(results)},
}
print("TC16_FIXTURES_JSON=" + json.dumps(out, sort_keys=True))
`;

const LIVE_DRIVER_SCRIPT = String.raw`
from __future__ import annotations

from contextlib import closing
from decimal import Decimal
import importlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import tempfile
import time

root = Path(sys.argv[1])
pg_img = sys.argv[2]
my_img = sys.argv[3]
name_base = sys.argv[4]

from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Comparison, Limits, SqlSpec
from codenavi_sql.execution.drivers.common import wait_ready
from codenavi_sql.execution.policy import validate_sql
from codenavi_sql.execution.slots import SlotConfig, preflight
from codenavi_sql.grading.comparator import compare


def docker(args, timeout=30, check=True):
    proc = subprocess.run(["docker", *args], text=True, capture_output=True, timeout=timeout)
    if check and proc.returncode != 0:
        raise RuntimeError(f"docker {args[0]} failed rc={proc.returncode}: {proc.stderr[-500:]}")
    return proc


def all_container_ids():
    out = docker(["ps", "-aq", "--no-trunc"], timeout=15).stdout
    return {line.strip() for line in out.splitlines() if line.strip()}


class DisposableSlot:
    """Docker-mode stand-in for codenavi_sql.execution.slots.Slot.

    The product drivers define the accepted slot contract: _connect() reads
    port, database and the admin credentials, and provision() also reads
    author_role/candidate_role. Exposing only tcp_port/password raised
    AttributeError inside wait_ready, which swallows it and burns the whole
    readiness deadline before reporting a misleading ENGINE_START_TIMEOUT.
    Mirror the real docker-backend Slot values exactly so the audited driver
    takes its supported path.
    """

    def __init__(self, dialect, cid, port):
        self.dialect = dialect
        self.container_id = cid
        self.tcp_port = port
        self.password = secrets.token_urlsafe(32)
        self.author_password = secrets.token_urlsafe(32)
        self.candidate_password = secrets.token_urlsafe(32)
        self.socket_path = Path("/nonexistent-tc16sql-socket")
        # Same fields and values Slot.__init__ assigns for the docker backend.
        self.host = "127.0.0.1"
        self.port = None
        self.database = "codenavi"
        self.admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
        self.admin_password = self.password
        self.author_role = "codenavi_author"
        self.candidate_role = "codenavi_candidate"
        self.preflight_ms = self.ready_ms = self.seed_ms = 0.0

    def was_oom_killed(self):
        out = docker(["inspect", "--format", "{{.State.OOMKilled}}", self.container_id], timeout=10, check=False)
        return out.returncode == 0 and out.stdout.strip() == "true"

    def terminate(self):
        docker(["kill", self.container_id], timeout=10, check=False)


def container_run_args(name, dialect, slot_id):
    container_port = 5432 if dialect == "postgresql" else 3306
    return [
        "run", "-d", "--name", name,
        "--label", "io.codenavi.tc16sql=python-sql-phase16",
        "--label", "io.codenavi.slot=" + slot_id,
        "--publish", f"127.0.0.1::{container_port}",
        "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges", "--pids-limit", "128",
        "--memory", str(512 * 1024 * 1024), "--memory-swap", str(512 * 1024 * 1024),
        "--cpus", "1", "--user", "999:999", "--log-driver", "none",
        "--tmpfs", "/tmp:rw,noexec,nosuid,size=67108864,mode=1777",
        "--ulimit", "nofile=256:256",
    ]


def start_container(dialect, image, name, baseline_ids, cleanup_state):
    slot_id = secrets.token_hex(16)
    existing = docker(["ps", "-a", "--filter", f"name=^/{name}$", "--format", "{{.ID}}"]).stdout.strip()
    if existing:
        raise RuntimeError("unique container name already exists")
    slot = DisposableSlot(dialect, "", None)
    common = container_run_args(name, dialect, slot_id)
    if dialect == "postgresql":
        common += [
            "--tmpfs", "/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0700",
            "--tmpfs", "/var/run/postgresql:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755",
            "--env", "POSTGRES_PASSWORD=" + slot.password,
            "--env", "POSTGRES_USER=codenavi_bootstrap",
            "--env", "POSTGRES_DB=codenavi",
            "--env", "POSTGRES_INITDB_ARGS=--auth-local=scram-sha-256 --auth-host=scram-sha-256",
            "--env", "PGDATA=/var/lib/postgresql/data",
        ]
        command = [
            "postgres", "-c", "listen_addresses=*", "-c", "port=5432",
            "-c", "max_parallel_workers_per_gather=0", "-c", "shared_buffers=64MB",
            "-c", "work_mem=4MB", "-c", "temp_file_limit=65536", "-c", "max_connections=12",
            "-c", "log_statement=none", "-c", "log_min_error_statement=panic",
            "-c", "log_min_messages=panic", "-c", "log_connections=off", "-c", "log_disconnections=off",
        ]
        container_port = 5432
    else:
        common += [
            "--tmpfs", "/var/lib/mysql:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0750",
            "--tmpfs", "/var/run/mysqld:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755",
            "--env", "MYSQL_ROOT_PASSWORD=" + slot.password,
            "--env", "MYSQL_DATABASE=codenavi",
        ]
        command = [
            "mysqld", "--port=3306", "--bind-address=0.0.0.0", "--mysqlx=0", "--skip-log-bin",
            "--local-infile=0", "--secure-file-priv=NULL", "--max-allowed-packet=16M",
            "--max-connections=12", "--innodb-buffer-pool-size=64M", "--performance-schema=OFF",
            "--tmp-table-size=16M", "--max-heap-table-size=16M", "--character-set-server=utf8mb4",
            "--collation-server=utf8mb4_0900_bin", "--default-time-zone=+00:00",
            "--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
            "--log-error-verbosity=1",
        ]
        container_port = 3306
    proc = docker(common + [image, *command], timeout=60)
    cid = proc.stdout.strip()
    try:
        if not re.fullmatch(r"[a-f0-9]{64}", cid):
            raise RuntimeError("invalid container id format")
        if cid in baseline_ids:
            raise RuntimeError("created container id was pre-existing")
        slot.container_id = cid
        cleanup_state["cid"] = cid
        cleanup_state["createdIdWasNotPreexisting"] = True
        cleanup_state["containerIdFormatValid"] = True
        port_out = docker(["port", cid, f"{container_port}/tcp"], timeout=10).stdout.strip()
        lines = port_out.splitlines()
        if len(lines) != 1:
            raise RuntimeError("expected single loopback port binding")
        host, port_text = lines[0].rsplit(":", 1)
        port = int(port_text)
        if host != "127.0.0.1" or port == 8888 or not (1024 <= port <= 65535):
            raise RuntimeError("container is not bound to allowed loopback ephemeral port")
        network_binding = json.loads(docker(["inspect", "--format", "{{json .NetworkSettings.Ports}}", cid], timeout=10).stdout)[f"{container_port}/tcp"][0]
        if network_binding.get("HostIp") != "127.0.0.1" or int(network_binding.get("HostPort", "0")) != port:
            raise RuntimeError("network port binding mismatch")
        host_bindings = json.loads(docker(["inspect", "--format", "{{json .HostConfig.PortBindings}}", cid], timeout=10).stdout).get(f"{container_port}/tcp") or []
        if any(binding.get("HostIp") != "127.0.0.1" for binding in host_bindings):
            raise RuntimeError("non-loopback host binding observed")
        slot.tcp_port = port
        cleanup_state["boundHostIsLoopbackOnly"] = True
        cleanup_state["portIsEphemeralNon8888"] = True
        return slot
    except Exception:
        docker(["rm", "--force", "--volumes", cid], timeout=30, check=False)
        cleanup_state["cid"] = None
        raise


def cleanup_container(cid, name):
    if cid:
        docker(["rm", "--force", "--volumes", cid], timeout=30, check=False)
    inspect_rc = docker(["inspect", cid], timeout=10, check=False).returncode if cid else 1
    remaining = docker(["ps", "-a", "--filter", f"name=^/{name}$", "--format", "{{.ID}}"], timeout=10).stdout.strip()
    return {
        "removedByExactId": inspect_rc != 0,
        "leftoverWithOwnName": 0 if not remaining else len(remaining.splitlines()),
    }


def run_dialect(dialect, image, name, baseline_ids):
    drv = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
    cleanup_state = {"cid": None, "containerIdFormatValid": False, "createdIdWasNotPreexisting": False, "boundHostIsLoopbackOnly": False, "portIsEphemeralNon8888": False}
    report = {"dialect": dialect, "ran": True, "image": image}
    slot = None
    try:
        slot = start_container(dialect, image, name, baseline_ids, cleanup_state)
        admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
        deadline = time.monotonic() + 60
        admin = wait_ready(lambda: drv._connect(slot, admin_user, slot.password), slot, deadline, threading.Event())
        admin.close()

        columns = [
            {"name": "id", "type": "integer", "nullable": False},
            {"name": "label", "type": "text", "nullable": True},
            {"name": "amount", "type": "decimal", "nullable": True},
        ]
        spec_dict = {
            "dialect": dialect,
            "tables": ["items"],
            "columns": columns,
            "comparison": {"mode": "bag"},
            "limits": {"query_ms": 2000, "prepare_ms": 20000},
        }
        spec = SqlSpec.parse(spec_dict)
        schema = "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32), amount DECIMAL(20,6))"
        seed = (
            "INSERT INTO items (id, label, amount) VALUES "
            "(1, 'dup', 10.500000), (2, 'dup', 10.500000), (3, 'Alpha', 1.234567), "
            "(4, 'alpha', 1.230000), (5, NULL, NULL), (6, 'Alpha', NULL)"
        )
        validate_sql(schema, dialect, ("items",), spec.limits, purpose="schema")
        validate_sql(seed, dialect, ("items",), spec.limits, purpose="seed")
        runtime = drv.provision(slot, spec, {"schema": [schema], "seed": [seed]}, threading.Event())
        report["serverVersion"] = runtime["serverVersion"]
        report["driver"] = "psycopg" if dialect == "postgresql" else "PyMySQL"
        report["driverVersion"] = runtime["driverVersion"]
        report["provisioned"] = True
        report["policyValidatedFixtures"] = True

        def query(sql):
            validate_sql(sql, dialect, ("items",), spec.limits)
            return drv.execute(slot, spec, sql, threading.Event())

        def wcell(kind, value=None):
            return {"type": "null"} if kind == "null" else {"type": kind, "value": str(value)}

        def expected_table(cols, rows):
            return parse_table({"columns": cols, "rows": rows}, spec.limits, oracle=True)

        all_cols = [
            {"name": "id", "type": "integer", "nullable": False},
            {"name": "label", "type": "text", "nullable": True},
            {"name": "amount", "type": "decimal", "nullable": True},
        ]
        expected_all = expected_table(all_cols, [
            [wcell("integer", 1), wcell("text", "dup"), wcell("decimal", "10.5")],
            [wcell("integer", 2), wcell("text", "dup"), wcell("decimal", "10.5")],
            [wcell("integer", 3), wcell("text", "Alpha"), wcell("decimal", "1.234567")],
            [wcell("integer", 4), wcell("text", "alpha"), wcell("decimal", "1.23")],
            [wcell("integer", 5), wcell("null"), wcell("null")],
            [wcell("integer", 6), wcell("text", "Alpha"), wcell("null")],
        ])
        actual_all = query("SELECT id, label, amount FROM items")
        cmp_all = compare(expected_all, actual_all, Comparison(), spec.limits)
        report["selectAllBagIncludingNullAndDuplicates"] = {"equal": cmp_all.equal, "reasonCode": cmp_all.reason_code, "rowCount": len(actual_all.rows)}

        label_amount_cols = [{"name": "label", "type": "text", "nullable": True}, {"name": "amount", "type": "decimal", "nullable": True}]
        expected_label_amount = expected_table(label_amount_cols, [
            [wcell("text", "dup"), wcell("decimal", "10.5")],
            [wcell("text", "dup"), wcell("decimal", "10.5")],
            [wcell("text", "Alpha"), wcell("decimal", "1.234567")],
            [wcell("text", "alpha"), wcell("decimal", "1.23")],
            [wcell("null"), wcell("null")],
            [wcell("text", "Alpha"), wcell("null")],
        ])
        actual_distinct = query("SELECT DISTINCT label, amount FROM items")
        cmp_distinct = compare(expected_label_amount, actual_distinct, Comparison(), spec.limits)
        report["distinctLosesDuplicateMultiplicity"] = {"equal": cmp_distinct.equal, "reasonCode": cmp_distinct.reason_code, "rowCount": len(actual_distinct.rows)}

        label_cols = [{"name": "label", "type": "text", "nullable": True}]
        actual_null = query("SELECT label FROM items WHERE id = 5")
        cmp_null_text = compare(expected_table(label_cols, [[wcell("text", "NULL")]]), actual_null, Comparison(), Limits())
        cmp_null_null = compare(expected_table(label_cols, [[wcell("null")]]), actual_null, Comparison(), Limits())
        report["nullNotTextLiteral"] = {"equalWithNullLiteral": cmp_null_null.equal, "equalWithTextNULL": cmp_null_text.equal}

        amount_cols = [{"name": "amount", "type": "decimal", "nullable": True}]
        actual_amount = query("SELECT amount FROM items WHERE id = 4")
        cmp_decimal = compare(expected_table(amount_cols, [[wcell("decimal", "1.23")]]), actual_amount, Comparison(), spec.limits)
        report["decimalScaleEquivalent"] = {"equal": cmp_decimal.equal, "reasonCode": cmp_decimal.reason_code}

        actual_cast = query("SELECT CAST(amount AS DECIMAL(20,2)) AS amount FROM items WHERE id = 3")
        cmp_cast = compare(expected_table(amount_cols, [[wcell("decimal", "1.234567")]]), actual_cast, Comparison(absolute_tolerance=Decimal("0.01")), spec.limits)
        report["decimalRoundingIgnoresTolerance"] = {"equal": cmp_cast.equal, "reasonCode": cmp_cast.reason_code}

        actual_case = query("SELECT label FROM items WHERE label = 'Alpha'")
        cmp_case = compare(expected_table(label_cols, [[wcell("text", "Alpha")], [wcell("text", "Alpha")]]), actual_case, Comparison(), spec.limits)
        report["caseSensitiveEquality"] = {"equal": cmp_case.equal, "reasonCode": cmp_case.reason_code, "rowCount": len(actual_case.rows)}

        actual_order = query("SELECT label FROM items WHERE label IN ('Alpha', 'alpha') ORDER BY label")
        labels_order = [row[0][1] for row in actual_order.rows]
        expected_order = ["alpha", "Alpha", "Alpha"] if dialect == "postgresql" else ["Alpha", "Alpha", "alpha"]
        other_order = ["Alpha", "Alpha", "alpha"] if dialect == "postgresql" else ["alpha", "Alpha", "Alpha"]
        cmp_order = compare(expected_table(label_cols, [[wcell("text", x)] for x in expected_order]), actual_order, Comparison(mode="ordered"), spec.limits)
        cmp_other = compare(expected_table(label_cols, [[wcell("text", x)] for x in other_order]), actual_order, Comparison(mode="ordered"), spec.limits)
        report["collationOrder"] = {"labels": labels_order, "matchesDialectExpected": cmp_order.equal, "crossDialectOrderRejected": not cmp_other.equal}

        cast_expr = "DOUBLE PRECISION" if dialect == "postgresql" else "DOUBLE"
        actual_float = query(f"SELECT CAST(0.3004 AS {cast_expr}) AS v")
        float_cols = [{"name": "v", "type": "float", "nullable": True}]
        cmp_tol = compare(expected_table(float_cols, [[wcell("float", "0.3000")]]), actual_float, Comparison(absolute_tolerance=Decimal("0.001")), spec.limits)
        cmp_tol_out = compare(expected_table(float_cols, [[wcell("float", "0.3020")]]), actual_float, Comparison(absolute_tolerance=Decimal("0.001")), spec.limits)
        report["floatTolerance"] = {"withinAccepted": cmp_tol.equal, "outsideRejected": not cmp_tol_out.equal}

        try:
            drv.execute(slot, spec, "SELECT FROM", threading.Event())
            syntax_error = None
        except JudgeError as exc:
            syntax_error = {"code": exc.code, "verdict": exc.verdict}
        report["syntaxErrorPath"] = syntax_error

        if dialect == "postgresql":
            with closing(drv._connect(slot, "codenavi_bootstrap", slot.password)) as admin_conn:
                report["databaseCollation"] = admin_conn.execute("SELECT datcollate FROM pg_database WHERE datname='codenavi'").fetchone()[0]
        else:
            with closing(drv._connect(slot, "root", slot.password)) as admin_conn:
                with closing(admin_conn.cursor()) as cur:
                    cur.execute("SELECT collation_name FROM information_schema.columns WHERE table_schema='codenavi' AND table_name='items' AND column_name='label'")
                    report["databaseCollation"] = cur.fetchone()[0]
        report["boundHost"] = "127.0.0.1"
        report["hostBindingLoopbackOnly"] = cleanup_state["boundHostIsLoopbackOnly"]
        report["hostPortRandomEphemeral"] = cleanup_state["portIsEphemeralNon8888"]
        report["port8888Used"] = False
        return report
    finally:
        if cleanup_state["cid"]:
            cleanup = cleanup_container(cleanup_state["cid"], name)
            cleanup_state["cid"] = None
        else:
            cleanup = {"removedByExactId": True, "leftoverWithOwnName": 0}
        report["cleanup"] = {
            "containerIdFormatValid": cleanup_state["containerIdFormatValid"],
            "createdIdWasNotPreexisting": cleanup_state["createdIdWasNotPreexisting"],
            "removedByExactId": cleanup["removedByExactId"],
            "leftoverWithOwnName": cleanup["leftoverWithOwnName"],
        }
        cleanup_state["report"] = report


cfg = SlotConfig(Path(tempfile.gettempdir()) / "codenavi-tc16sql-unused-slots", {"postgresql": pg_img, "mysql": my_img})
pre = {dialect: preflight(cfg, dialect) for dialect in ("postgresql", "mysql")}
preflight_report = {
    dialect: {
        "available": bool(pre[dialect].get("available")),
        "imageDigestPinned": pre[dialect].get("image") == (pg_img if dialect == "postgresql" else my_img),
        "nativeVerified": pre[dialect].get("nativeVerified") is True,
    }
    for dialect in ("postgresql", "mysql")
}

baseline_ids = all_container_ids()
dialects = {}
failures = []
for dialect, image in (("postgresql", pg_img), ("mysql", my_img)):
    name = f"{name_base}-{'pg' if dialect == 'postgresql' else 'mysql'}"
    try:
        report = run_dialect(dialect, image, name, baseline_ids)
        dialects[dialect] = report
        if not (report["cleanup"]["removedByExactId"] and report["cleanup"]["leftoverWithOwnName"] == 0):
            failures.append(dialect + ":cleanup")
    except Exception as exc:
        failures.append(f"{dialect}:{type(exc).__name__}")

leftover_prefixed = [
    line.strip()
    for line in docker(["ps", "-a", "--filter", "name=codenavi-tc16sql-", "--format", "{{.ID}}"], timeout=15).stdout.splitlines()
    if line.strip()
]
out = {
    "preflight": preflight_report,
    "dialects": dialects,
    "containersCreated": len(dialects),
    "containersRemovedByExactId": sum(1 for d in dialects.values() if d.get("cleanup", {}).get("removedByExactId")),
    "leftoverPrefixedContainers": len(leftover_prefixed),
    "failures": sorted(failures),
}
print("TC16_LIVE_JSON=" + json.dumps(out, sort_keys=True))
if failures or leftover_prefixed:
    raise SystemExit(1)
`;

function parseUnitOutput(combined, exitCode) {
    const normalized = combined.replace(/\r\n/g, '\n');
    const suites = new Map();
    // `unittest -v` writes `str(test) ... result`, but two real row shapes split
    // that tail away from the description line:
    //   1. a test docstring, because TextTestResult.getDescription joins
    //      `str(test)` and the docstring's first line with "\n";
    //   2. any library that logs to the same stream, which lands between
    //      unittest's " ... " and its result.
    // Both keep their result as a standalone status token on a later line, so
    // rows are parsed as bounded blocks instead of single matched lines.
    const STATUS_TOKENS = ['ok', 'skipped', 'FAIL', 'ERROR', 'expected failure', 'unexpected success'];
    const descriptionPattern = /^(test_\S+) \((test_[A-Za-z0-9_]+)\.[^)]*\)/;
    const inlineResult = /^(.+?) \.\.\. (.+)$/;
    const MAX_CONTINUATION_LINES = 20;
    const resultToken = (text) => {
        for (const token of STATUS_TOKENS) {
            if (new RegExp(`^${token}(?:\\s+'(?:[^']*)'|\\s+\\(.*\\))?$`).test(text)) return token;
        }
        return null;
    };
    const statusToken = (text) => {
        const inline = inlineResult.exec(text);
        if (inline) {
            const token = resultToken(inline[2].trim());
            if (token) return token;
        }
        return resultToken(text);
    };
    const recordRow = (moduleName, status) => {
        if (!suites.has(moduleName)) suites.set(moduleName, { module: moduleName, ran: 0, passed: 0, skipped: 0, failed: 0 });
        const row = suites.get(moduleName);
        row.ran += 1;
        if (status === 'ok' || status === 'expected failure') row.passed += 1;
        else if (status === 'skipped') row.skipped += 1;
        else row.failed += 1;
    };
    let pending = null;
    for (const rawLine of normalized.split('\n')) {
        const text = rawLine.trim();
        if (!text) continue;
        const description = descriptionPattern.exec(text);
        if (description) {
            if (pending) throw new Error(`Unable to parse Python unittest summary deterministically: ${description[1]} started before ${pending.testId} reported a status (${pending.module})`);
            const status = statusToken(text);
            if (status) recordRow(description[2], status);
            else pending = { module: description[2], testId: description[1], continuation: 0 };
            continue;
        }
        if (!pending) continue;
        const status = statusToken(text);
        if (status) {
            recordRow(pending.module, status);
            pending = null;
        } else if (++pending.continuation > MAX_CONTINUATION_LINES) {
            throw new Error(`Unable to parse Python unittest summary deterministically: no status within ${MAX_CONTINUATION_LINES} lines after ${pending.testId} (${pending.module})`);
        }
    }
    if (pending) throw new Error(`Unable to parse Python unittest summary deterministically: ${pending.testId} (${pending.module}) never reported a status`);
    const ranMatch = /Ran (\d+) tests? in /.exec(normalized);
    const ran = ranMatch ? Number(ranMatch[1]) : -1;
    const okMatch = /^OK(?: \(skipped=(\d+)\))?$/m.exec(normalized);
    const failedMatch = /^FAILED \(([^)]+)\)$/m.exec(normalized);
    let skipped = 0;
    let failed = 0;
    let errors = 0;
    let ok = false;
    if (okMatch) {
        ok = true;
        skipped = okMatch[1] ? Number(okMatch[1]) : 0;
    } else if (failedMatch) {
        const detail = failedMatch[1];
        const f = /failures=(\d+)/.exec(detail);
        const e = /errors=(\d+)/.exec(detail);
        const s = /skipped=(\d+)/.exec(detail);
        failed = f ? Number(f[1]) : 0;
        errors = e ? Number(e[1]) : 0;
        skipped = s ? Number(s[1]) : 0;
    }
    const suiteRows = [...suites.values()].sort((a, b) => a.module.localeCompare(b.module));
    const suiteRan = suiteRows.reduce((sum, row) => sum + row.ran, 0);
    const suitePassed = suiteRows.reduce((sum, row) => sum + row.passed, 0);
    const suiteSkipped = suiteRows.reduce((sum, row) => sum + row.skipped, 0);
    const suiteFailed = suiteRows.reduce((sum, row) => sum + row.failed, 0);
    if (ran < 0 || suiteRan !== ran || suiteSkipped !== skipped || suiteFailed !== failed + errors || suiteFailed !== 0) {
        const failureLines = normalized
            .split('\n')
            .filter((line) => /^(?:FAIL|ERROR):|^AssertionError|^\w*Error:/.test(line))
            .slice(0, 6)
            .join(' | ');
        throw new Error(`Unable to parse Python unittest summary deterministically (exit=${exitCode}, ran=${ran}, suiteRan=${suiteRan}, skipped=${skipped}/${suiteSkipped}, failed=${failed}/${errors}/${suiteFailed}) ${failureLines}`);
    }
    return {
        command: 'python -B -m unittest discover -s tests/sql -p "test_*.py"',
        exitCode,
        ran,
        passed: suitePassed,
        skipped,
        failed: 0,
        errors: 0,
        ok: ok && exitCode === 0 && suitePassed + skipped === ran,
        skippedScope: 'Docker opt-in integration classes gated by CODENAVI_SQL_*_DOCKER flags (unset by audit)',
        suites: suiteRows,
    };
}

function snapshotFiles(root) {
    const files = new Set();
    const skipDirs = new Set(['node_modules', '.venv']);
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

function listContainers(filterExpression) {
    const proc = spawnSync('docker', ['ps', '-aq', '--filter', filterExpression], {
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
    });
    if (proc.status !== 0) throw new Error(`docker ps filter failed: ${String(proc.stderr || '').slice(-400)}`);
    return String(proc.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export async function runAudit({ root = DEFAULT_ROOT, pythonPath, live = true } = {}) {
    if (!live) throw new Error('python-sql phase16 canonical audit requires live PostgreSQL/MySQL drivers');
    const rootAbs = path.resolve(root);
    const beforeFiles = snapshotFiles(rootAbs);
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc16sql-audit-'));
    let tempWorkDirRemoved = false;
    let probe;
    let unit;
    let fixtures;
    let liveResult;
    try {
        const pythonBin = resolvePythonCommand({ root: rootAbs, pythonPath });
        probe = runPythonJson(pythonBin, rootAbs, workDir, 'TC16_PROBE', PYTHON_PROBE, [], 20_000);
        unit = runUnitDiscovery(pythonBin, rootAbs);
        fixtures = runPythonJson(pythonBin, rootAbs, workDir, 'TC16_FIXTURES', COMPARATOR_FIXTURE_SCRIPT, [], 40_000);
        if (fixtures.failed !== 0 || fixtures.allPassed !== true) {
            const failedNames = Object.entries(fixtures.results).filter(([, value]) => !value).map(([key]) => key);
            throw new Error(`Comparator fixture checks failed: ${failedNames.join(', ')}`);
        }
        liveResult = runLiveDrivers(pythonBin, rootAbs, workDir, rootAbs);
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
        tempWorkDirRemoved = !fs.existsSync(workDir);
    }

    const leftover = listContainers(`name=${CONTAINER_NAME_PREFIX}`);
    // The committed policy.py parser child builds its own minimal env (without
    // PYTHONDONTWRITEBYTECODE), so Python may create new .pyc files under the
    // clean source tree even though every audit process uses -B and the env var.
    // Remove only .pyc files that did not exist before this audit, and their
    // newly created empty __pycache__ directories; pre-existing files stay.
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
    const cleanupSuites = ['test_execution_order', 'test_phase49_cleanup_edges', 'test_slots', 'test_sql_defect_regressions'];
    const unitByModule = new Map(unit.suites.map((row) => [row.module, row]));
    const cleanupUnitSuitesAllPass = cleanupSuites.every((module) => {
        const row = unitByModule.get(module);
        return Boolean(row) && row.failed === 0 && row.ran > 0;
    });
    const dialectSummaries = {};
    for (const dialect of ['postgresql', 'mysql']) {
        const report = liveResult.dialects[dialect];
        if (!report) throw new Error(`Live driver report missing dialect ${dialect}: ${liveResult.failures.join(', ')}`);
        dialectSummaries[dialect] = {
            ran: true,
            image: report.image,
            serverVersion: report.serverVersion,
            driver: report.driver,
            driverVersion: report.driverVersion,
            databaseCollation: report.databaseCollation,
            boundHost: report.boundHost,
            hostBindingLoopbackOnly: report.hostBindingLoopbackOnly,
            hostPortRandomEphemeral: report.hostPortRandomEphemeral,
            port8888Used: report.port8888Used,
            policyValidatedFixtures: report.policyValidatedFixtures,
            provisioned: report.provisioned,
            selectAllBagIncludingNullAndDuplicates: report.selectAllBagIncludingNullAndDuplicates,
            distinctLosesDuplicateMultiplicity: report.distinctLosesDuplicateMultiplicity,
            nullNotTextLiteral: report.nullNotTextLiteral,
            decimalScaleEquivalent: report.decimalScaleEquivalent,
            decimalRoundingIgnoresTolerance: report.decimalRoundingIgnoresTolerance,
            caseSensitiveEquality: report.caseSensitiveEquality,
            collationOrder: report.collationOrder,
            floatTolerance: report.floatTolerance,
            syntaxErrorPath: report.syntaxErrorPath,
            cleanup: report.cleanup,
        };
    }
    const evidence = canonicalize({
        schemaVersion: SCHEMA_VERSION,
        phase: 16,
        item: ITEM_TEXT,
        python: {
            interpreterProbe: probe,
            unitDiscovery: unit,
            comparatorFixtures: fixtures,
        },
        liveDrivers: {
            workerPreflight: liveResult.preflight,
            postgresql: dialectSummaries.postgresql,
            mysql: dialectSummaries.mysql,
        },
        resourceCleanup: {
            containersCreated: liveResult.containersCreated,
            containersRemovedByExactId: liveResult.containersRemovedByExactId,
            leftoverTc16SqlContainers: leftover.length,
            createdContainerIdsWereNotPreexisting: Boolean(
                dialectSummaries.postgresql.cleanup.createdIdWasNotPreexisting
                && dialectSummaries.mysql.cleanup.createdIdWasNotPreexisting,
            ),
            tempWorkDirRemoved,
            newPycFiles,
            newRepositoryFiles: newFiles.length,
            cleanupUnitSuites: cleanupSuites,
            cleanupUnitSuitesAllPass,
        },
        boundaries: {
            springLive: SPRING_LIVE_NOT_RUN,
            externalSandboxLinux: EXTERNAL_SANDBOX_NOT_RUN,
            githubActionsCi: CI_NOT_RUN,
            humanStudy: HUMAN_STUDY_NOT_RUN,
            g6Certification: G6_NOT_RUN,
            productionIsolationEvidence: false,
            liveDriverScope: 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_TCP_PINNED_IMAGES',
            port8888Constraint: 'never used or bound by audit containers',
        },
    });
    if (leftover.length !== 0 || newPycFiles !== 0 || newFiles.length !== 0) {
        throw new Error(`Audit hygiene failed: leftover=${leftover.length}, newFiles=${newFiles.length}, newPyc=${newPycFiles}`);
    }
    return evidence;
}

function runUnitDiscovery(pythonBin, root) {
    const proc = spawnSync(pythonBin, ['-B', '-m', 'unittest', 'discover', '-s', 'tests/sql', '-p', 'test_*.py', '-v'], {
        cwd: root,
        env: childEnv(root),
        encoding: 'utf8',
        timeout: 85_000,
        windowsHide: true,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (proc.error) throw new Error(`Python unit discovery spawn failed: ${proc.error.message}`);
    const combined = `${proc.stdout || ''}\n${proc.stderr || ''}`;
    const parsed = parseUnitOutput(combined, proc.status);
    if (!parsed.ok || proc.status !== 0) {
        throw new Error(`Python SQL unit discovery failed (exit ${proc.status}): ${combined.slice(-1800)}`);
    }
    return parsed;
}

function runLiveDrivers(pythonBin, root, workDir, rootAbs) {
    const baseName = `${CONTAINER_NAME_PREFIX}${Date.now()}`;
    let liveResult;
    try {
        liveResult = runPythonJson(pythonBin, rootAbs, workDir, 'TC16_LIVE', LIVE_DRIVER_SCRIPT, [rootAbs, PINNED_POSTGRES_IMAGE, PINNED_MYSQL_IMAGE, baseName], 95_000);
    } finally {
        // Defensive exact-ID cleanup for the unique prefix of this invocation only.
        const leftoverIds = listContainers(`name=${baseName}-`);
        for (const id of leftoverIds) {
            spawnSync('docker', ['rm', '--force', '--volumes', id], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
        }
    }
    if (liveResult.failures.length || liveResult.leftoverPrefixedContainers !== 0) {
        throw new Error(`Live driver audit failed: ${liveResult.failures.join(', ')}; leftover=${liveResult.leftoverPrefixedContainers}`);
    }
    for (const dialect of ['postgresql', 'mysql']) {
        const report = liveResult.dialects[dialect];
        const ok = report
            && report.port8888Used === false
            && report.hostBindingLoopbackOnly === true
            && report.hostPortRandomEphemeral === true
            && report.provisioned === true
            && report.selectAllBagIncludingNullAndDuplicates?.equal === true
            && report.selectAllBagIncludingNullAndDuplicates?.rowCount === 6
            && report.distinctLosesDuplicateMultiplicity?.equal === false
            && report.distinctLosesDuplicateMultiplicity?.reasonCode === 'ROW_COUNT_MISMATCH'
            && report.nullNotTextLiteral?.equalWithNullLiteral === true
            && report.nullNotTextLiteral?.equalWithTextNULL === false
            && report.decimalScaleEquivalent?.equal === true
            && report.decimalRoundingIgnoresTolerance?.equal === false
            && report.caseSensitiveEquality?.equal === true
            && report.collationOrder?.matchesDialectExpected === true
            && report.collationOrder?.crossDialectOrderRejected === true
            && report.floatTolerance?.withinAccepted === true
            && report.floatTolerance?.outsideRejected === true
            && report.syntaxErrorPath?.code === 'SQL_SYNTAX_ERROR'
            && report.syntaxErrorPath?.verdict === 'RE'
            && report.cleanup?.removedByExactId === true
            && report.cleanup?.leftoverWithOwnName === 0;
        if (!ok) throw new Error(`Live driver assertion failed for ${dialect}`);
    }
    return liveResult;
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

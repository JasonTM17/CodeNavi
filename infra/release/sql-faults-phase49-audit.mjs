#!/usr/bin/env node
/**
 * Phase 49 items 1-2 audit: PostgreSQL 17 and MySQL 8.4 mixed fixtures
 * (NULL, duplicates, collation, Decimal), stop during creation, stop after
 * result read before compare, separate dialect reports, no cross-run row
 * contamination, live cleanup and deterministic quarantine fault injection.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/sql-faults-phase49-audit.mjs [--out <dir>]
 *   writes canonical LF JSON <dir>/infra/release/sql-faults-phase49-evidence-v1.json.
 *
 * Scope: clean source tree under `root`, local Docker Desktop on Windows with
 * loopback publish 127.0.0.1::<ephemeral> (never port 8888). Every disposable
 * container created by the clean Slot class is translated by the process-local
 * fault_probe subprocess shim to the owned prefix `codenavi-tc49flt-` and is
 * removed by exact container ID in finally. No timestamp, wall duration,
 * random port, container ID, secret or host path is stored in canonical evidence.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'sql-faults-phase49-evidence-v1.json';
export const SCHEMA_VERSION = 'sql-faults-phase49-evidence-v1';
export const PINNED_POSTGRES_IMAGE = 'postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57';
export const PINNED_MYSQL_IMAGE = 'mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea';
export const CONTAINER_NAME_PREFIX = 'codenavi-tc49flt-';
export const SCOPE_LABEL = 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_OWN_CONTAINERS';
export const QUARANTINE_FAULT_METHOD = 'PROCESS_LOCAL_CLEANUP_SHIM_FAULT_INJECTION_NOT_DAEMON_STOP';
export const EXTERNAL_SANDBOX_NOT_RUN = 'NOT_RUN_EXTERNAL_SANDBOX';
export const SPRING_LIVE_NOT_RUN = 'NOT_RUN_SPRING_LIVE';
export const CI_NOT_RUN = 'NOT_RUN_CI';
export const HUMAN_STUDY_NOT_RUN = 'NOT_RUN_HUMAN_STUDY';
export const LIVE_DAEMON_FAILURE_NOT_RUN = 'NOT_RUN_LIVE_DAEMON_FAILURE';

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

/** Build a child environment with one canonical PATH key and no opt-in leakage. */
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
    throw new Error('No Python interpreter with sqlglot + psycopg + pymysql found for SQL fault audit');
}

function dockerRun(args, timeout = 30_000) {
    return spawnSync('docker', args, {
        encoding: 'utf8',
        timeout,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
}

function containerSnapshot() {
    const result = dockerRun(['ps', '-a', '--no-trunc', '--format', '{{.ID}}\t{{.Names}}'], 20_000);
    if (result.error) throw new Error('docker ps failed to spawn');
    if (result.status !== 0) throw new Error('docker ps failed for container snapshot');
    const map = new Map();
    for (const line of String(result.stdout || '').split(/\r?\n/)) {
        if (!line.includes('\t')) continue;
        const [id, name] = line.split('\t', 2);
        if (id && name) map.set(id, name);
    }
    return map;
}

function cleanupNewOwnedContainers(baseline) {
    const current = containerSnapshot();
    const owned = [...current.entries()].filter(([id, name]) => !baseline.has(id) && name.startsWith(CONTAINER_NAME_PREFIX));
    for (const [id] of owned) {
        dockerRun(['rm', '--force', '--volumes', id], 30_000);
    }
    return owned.length;
}

function inspectCleanupState() {
    const current = containerSnapshot();
    const leftoverPrefixed = [...current.entries()].filter(([, name]) => name.startsWith(CONTAINER_NAME_PREFIX));
    return { leftoverPrefixedContainers: leftoverPrefixed.length };
}

function writeMinimalPyc(root) {
    const roots = ['workers/sql/src', 'tests/sql'];
    const files = new Set();
    const dirs = new Set();
    const walk = (rel) => {
        const abs = path.join(root, ...rel.split('/'));
        let entries;
        try {
            entries = fs.readdirSync(abs, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const childRel = `${rel}/${entry.name}`;
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                if (entry.name === '__pycache__') dirs.add(childRel);
                walk(childRel);
            } else if (entry.isFile() && entry.name.endsWith('.pyc')) {
                files.add(childRel);
            }
        }
    };
    for (const rel of roots) walk(rel);
    return { files, dirs };
}

function cleanupNewPyc(root, before) {
    const after = writeMinimalPyc(root);
    for (const rel of after.files) {
        if (!before.files.has(rel)) fs.rmSync(path.join(root, ...rel.split('/')), { force: true });
    }
    const newDirs = [...after.dirs].filter((rel) => !before.dirs.has(rel)).sort((a, b) => b.length - a.length);
    for (const rel of newDirs) {
        const abs = path.join(root, ...rel.split('/'));
        try {
            if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
        } catch {
            // Keep non-empty directories untouched.
        }
    }
    const afterCleanup = writeMinimalPyc(root);
    return { newPycRemaining: [...afterCleanup.files].filter((rel) => !before.files.has(rel)).length };
}

function sanitizeMessage(message) {
    return String(message || '')
        .replace(/PASSWORD[=:][^\s"']+/gi, 'PASSWORD=<redacted>')
        .replace(/[A-Za-z]:[\\/][^\s"']*/g, '<path>');
}

function runPythonProbe(pythonBin, root, scriptPath, scriptArgs, timeoutMs) {
    return new Promise((resolve, reject) => {
        const child = spawn(pythonBin, ['-B', scriptPath, ...scriptArgs], {
            cwd: root,
            env: pythonWorkerEnv(root),
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve(value);
        };
        const timer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            } catch {
                // Best effort kill; the audit will still fail.
            }
            finish(new Error(`SQL fault probe timed out after ${timeoutMs} ms: ${sanitizeMessage(stderr).slice(-800)}`));
        }, timeoutMs);
        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString('utf8');
            if (stdout.length > 8 * 1024 * 1024) stdout = stdout.slice(-4 * 1024 * 1024);
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            if (stderr.length > 2 * 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
        });
        child.on('error', (error) => finish(new Error(`SQL fault probe spawn failed: ${sanitizeMessage(error.message)}`)));
        child.on('close', (code) => {
            const marker = 'TC49FLTS_PROBE_JSON=';
            const line = String(stdout || '')
                .split(/\r?\n/)
                .reverse()
                .find((entry) => entry.startsWith(marker));
            if (code !== 0 || !line) {
                finish(new Error(`SQL fault probe failed (exit ${code}): ${sanitizeMessage(stderr).slice(-1500)}\n${sanitizeMessage(stdout).slice(-800)}`));
                return;
            }
            try {
                finish(null, JSON.parse(line.slice(marker.length)));
            } catch {
                finish(new Error('SQL fault probe emitted invalid JSON evidence'));
            }
        });
    });
}

const LIVE_PROBE_SCRIPT = String.raw`
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

root = Path(sys.argv[1])
dialect = sys.argv[2]
pg_image = sys.argv[3]
my_image = sys.argv[4]
name_prefix = sys.argv[5]
work_dir = Path(sys.argv[6])

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.payload import Limits, SqlSpec
from codenavi_sql.execution import executor
from codenavi_sql.execution import slots
from codenavi_sql.execution.fault_probe import (
    expire_manifest_for_reaper,
    install_docker_shim,
    install_post_read_cancel,
    manifest_directories,
    read_manifest_state,
    spy_on_compare,
)
from codenavi_sql.execution.policy import validate_sql, warm_parser
from codenavi_sql.execution.slots import SlotConfig, reap_expired
from codenavi_sql.grading.comparator import compare as real_compare

driver = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"

all_created_ids = set()
observed_port_hosts = set()
observed_ports = []
loopback_publish_requests = 0
track_lock = threading.Lock()


def track_shim(shim):
    global loopback_publish_requests
    with track_lock:
        all_created_ids.update(shim.created_ids)
        observed_port_hosts.update(shim.observed_port_hosts)
        observed_ports.extend(shim.observed_ports)
        loopback_publish_requests += shim.loopback_publish_requested


@contextmanager
def shim_scope(**kwargs):
    with install_docker_shim(slots, name_prefix=name_prefix, **kwargs) as shim:
        try:
            yield shim
        finally:
            track_shim(shim)


def make_config(slot_root):
    slot_root.mkdir(parents=True, exist_ok=True)
    return SlotConfig(root=slot_root, images={"postgresql": pg_image, "mysql": my_image}, docker="docker")


def real_docker(args, timeout=15):
    return subprocess.run(["docker", *args], text=True, capture_output=True, timeout=timeout)


def container_exists(cid):
    if not cid:
        return False
    return real_docker(["inspect", cid], timeout=10).returncode == 0


def wait_admin(slot, timeout_s=25):
    deadline = time.monotonic() + timeout_s
    last = None
    while time.monotonic() < deadline:
        try:
            return driver._connect(slot, admin_user, slot.password)
        except Exception as exc:
            last = exc
            time.sleep(0.1)
    raise AssertionError("admin connection not ready: " + type(last).__name__)


def user_table_count(slot):
    admin = wait_admin(slot)
    try:
        if dialect == "postgresql":
            return int(admin.execute("SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')").fetchone()[0])
        with admin.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
            return int(cur.fetchone()[0])
    finally:
        admin.close()


def candidate_connection_count(slot):
    admin = wait_admin(slot)
    try:
        if dialect == "postgresql":
            return int(admin.execute("SELECT count(*) FROM pg_stat_activity WHERE usename='codenavi_candidate' AND pid <> pg_backend_pid()").fetchone()[0])
        with admin.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM information_schema.processlist WHERE USER='codenavi_candidate'")
            return int(cur.fetchone()[0])
    finally:
        admin.close()


def wcell(kind, value=None):
    return {"type": "null"} if kind == "null" else {"type": kind, "value": str(value)}


def marker_isolation(result, own_token, foreign_tokens):
    text = json.dumps(result.get("publicFeedback"), ensure_ascii=False)
    return {
        "containsOwnMarker": own_token in text,
        "noForeignMarkers": all(token not in text for token in foreign_tokens),
        "publicRowCount": len(result["publicFeedback"][0]["actual"]["rows"]) if result.get("publicFeedback") else 0,
    }


COLUMNS = [
    {"name": "label", "type": "text", "nullable": True},
    {"name": "val", "type": "integer", "nullable": True},
    {"name": "amount", "type": "decimal", "nullable": True},
]
SCHEMA_MIXED = "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32), val INT, amount DECIMAL(20,6))"
SEED_MIXED = (
    "INSERT INTO items (id, label, val, amount) VALUES "
    "(1, 'Alpha', 7, 10.500000), (2, 'Alpha', 7, 10.500000), "
    "(3, 'alpha', 5, 1.234567), (4, 'ALPHA', 5, 1.230000), "
    "(5, NULL, 5, NULL), (6, 'dup', NULL, NULL)"
)
BASE_LIMITS = {"query_ms": 2000, "prepare_ms": 20000}
MIXED_SPEC = {
    "dialect": dialect,
    "tables": ["items"],
    "columns": COLUMNS,
    "comparison": {"mode": "bag"},
    "limits": BASE_LIMITS,
}
JOB_COLUMNS = [
    {"name": "id", "type": "integer", "nullable": False},
    {"name": "label", "type": "text", "nullable": True},
    {"name": "amount", "type": "decimal", "nullable": True},
]
JOB_SCHEMA = "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32), amount DECIMAL(20,6))"
JOB_QUERY = "SELECT id, label, amount FROM items"
JOB_LIMITS = {"query_ms": 2000, "prepare_ms": 20000}


def job_spec():
    return {"dialect": dialect, "tables": ["items"], "columns": JOB_COLUMNS, "comparison": {"mode": "bag"}, "limits": JOB_LIMITS}


def dataset(identifier, seed, expected_rows):
    return {
        "id": identifier,
        "visibility": "public",
        "schema": [JOB_SCHEMA],
        "seed": [seed],
        "expected": {"columns": JOB_COLUMNS, "rows": expected_rows},
    }


d_one = dataset(
    "job-one",
    "INSERT INTO items (id, label, amount) VALUES (1, 'job-one-alpha', 10.500000), (2, 'job-one-beta', 20.250000)",
    [
        [wcell("integer", 1), wcell("text", "job-one-alpha"), wcell("decimal", "10.5")],
        [wcell("integer", 2), wcell("text", "job-one-beta"), wcell("decimal", "20.25")],
    ],
)
d_two_wrong = dataset(
    "job-two",
    "INSERT INTO items (id, label, amount) VALUES "
    "(1, 'job-two-alpha', NULL), (2, 'job-two-beta', 99.750000), "
    "(3, 'job-two-beta', 99.750000), (4, NULL, 5.125000)",
    [
        [wcell("integer", 1), wcell("text", "job-two-alpha"), wcell("null")],
        [wcell("integer", 2), wcell("text", "job-two-beta"), wcell("decimal", "98.75")],
        [wcell("integer", 3), wcell("text", "job-two-beta"), wcell("decimal", "99.75")],
        [wcell("integer", 4), wcell("null"), wcell("decimal", "5.125")],
    ],
)
d_q = dataset(
    "job-quarantine",
    "INSERT INTO items (id, label, amount) VALUES (1, 'job-q-alpha', 10.500000), (2, 'job-q-beta', 20.250000)",
    [
        [wcell("integer", 1), wcell("text", "job-q-alpha"), wcell("decimal", "10.5")],
        [wcell("integer", 2), wcell("text", "job-q-beta"), wcell("decimal", "20.25")],
    ],
)
payload_one = make_job(job_spec(), JOB_QUERY, [d_one], "submit")
payload_two_wrong = make_job(job_spec(), JOB_QUERY, [d_two_wrong], "submit")
payload_q = make_job(job_spec(), JOB_QUERY, [d_q], "submit")


def run_fixture_and_create():
    slot_root_a = work_dir / ("slots-" + dialect + "-a")
    config_a = make_config(slot_root_a)
    fixture_evidence = {}
    with shim_scope() as shim_a:
        slot_a = slots.Slot(config_a, dialect, "fixture-" + os.urandom(6).hex())
        with slot_a:
            pre_tables = user_table_count(slot_a)
            spec = SqlSpec.parse(MIXED_SPEC)
            validate_sql(SCHEMA_MIXED, dialect, ("items",), spec.limits, purpose="schema")
            validate_sql(SEED_MIXED, dialect, ("items",), spec.limits, purpose="seed")
            runtime = driver.provision(slot_a, spec, {"schema": [SCHEMA_MIXED], "seed": [SEED_MIXED]}, threading.Event())

            def run_query(sql, columns, comparison, expected_rows):
                validate_sql(sql, dialect, ("items",), spec.limits)
                qspec = SqlSpec.parse({
                    "dialect": dialect,
                    "tables": ["items"],
                    "columns": columns,
                    "comparison": comparison,
                    "limits": BASE_LIMITS,
                })
                actual = driver.execute(slot_a, qspec, sql, threading.Event())
                expected = parse_table({"columns": columns, "rows": expected_rows}, qspec.limits, oracle=True)
                result = real_compare(expected, actual, qspec.comparison, qspec.limits)
                return actual, result

            mixed_actual, mixed_cmp = run_query(
                "SELECT label, val, amount FROM items", COLUMNS, {"mode": "bag"},
                [
                    [wcell("text", "Alpha"), wcell("integer", 7), wcell("decimal", "10.5")],
                    [wcell("text", "Alpha"), wcell("integer", 7), wcell("decimal", "10.5")],
                    [wcell("text", "alpha"), wcell("integer", 5), wcell("decimal", "1.234567")],
                    [wcell("text", "ALPHA"), wcell("integer", 5), wcell("decimal", "1.23")],
                    [wcell("null"), wcell("integer", 5), wcell("null")],
                    [wcell("text", "dup"), wcell("null"), wcell("null")],
                ],
            )
            val_col = [{"name": "val", "type": "integer", "nullable": True}]
            distinct_actual, distinct_cmp = run_query(
                "SELECT DISTINCT val FROM items", val_col, {"mode": "bag"},
                [[wcell("integer", 7)], [wcell("integer", 7)], [wcell("integer", 5)],
                 [wcell("integer", 5)], [wcell("integer", 5)], [wcell("null")]],
            )
            label_col = [{"name": "label", "type": "text", "nullable": True}]
            null_actual, null_cmp = run_query(
                "SELECT label FROM items WHERE id = 5", label_col, {"mode": "bag"},
                [[wcell("null")]],
            )
            _, null_text_cmp = run_query(
                "SELECT label FROM items WHERE id = 5", label_col, {"mode": "bag"},
                [[wcell("text", "NULL")]],
            )
            case_actual, case_cmp = run_query(
                "SELECT label FROM items WHERE label = 'Alpha'", label_col, {"mode": "bag"},
                [[wcell("text", "Alpha")], [wcell("text", "Alpha")]],
            )
            expected_order = (
                ["alpha", "Alpha", "Alpha", "ALPHA"]
                if dialect == "postgresql"
                else ["ALPHA", "Alpha", "Alpha", "alpha"]
            )
            cross_order = (
                ["ALPHA", "Alpha", "Alpha", "alpha"]
                if dialect == "postgresql"
                else ["alpha", "Alpha", "Alpha", "ALPHA"]
            )
            order_sql = "SELECT label FROM items WHERE id BETWEEN 1 AND 4 AND label IS NOT NULL ORDER BY label"
            order_actual, order_cmp = run_query(
                order_sql, label_col, {"mode": "ordered"},
                [[wcell("text", value)] for value in expected_order],
            )
            observed_labels = [cell[1] for row in order_actual.rows for cell in row]
            _, cross_order_cmp = run_query(
                order_sql, label_col, {"mode": "ordered"},
                [[wcell("text", value)] for value in cross_order],
            )
            amount_col = [{"name": "amount", "type": "decimal", "nullable": True}]
            scale_actual, scale_cmp = run_query(
                "SELECT amount FROM items WHERE amount IS NOT NULL AND id BETWEEN 1 AND 4",
                amount_col, {"mode": "bag"},
                [[wcell("decimal", "10.5")], [wcell("decimal", "10.5")],
                 [wcell("decimal", "1.234567")], [wcell("decimal", "1.23")]],
            )
            round_actual, round_cmp = run_query(
                "SELECT CAST(amount AS DECIMAL(20,2)) AS amount FROM items WHERE id = 3",
                amount_col, {"mode": "bag", "absoluteTolerance": "0.01"},
                [[wcell("decimal", "1.234567")]],
            )
            validate_sql("SELECT label FROM items WHERE label LIKE 'job-one-%'", dialect, ("items",), spec.limits)
            cross_probe = driver.execute(slot_a, spec, "SELECT label FROM items WHERE label LIKE 'job-one-%'", threading.Event())
            fixture_evidence = {
                "serverVersion": runtime["serverVersion"],
                "driver": "psycopg" if dialect == "postgresql" else "PyMySQL",
                "driverVersion": runtime["driverVersion"],
                "preProvisionUserTables": pre_tables,
                "policyValidatedFixtures": True,
                "mixedNullDuplicateDecimalBag": {
                    "equal": bool(mixed_cmp.equal),
                    "reasonCode": mixed_cmp.reason_code,
                    "rowCount": len(mixed_actual.rows),
                },
                "duplicateDistinctMultiplicityLoss": {
                    "equal": bool(distinct_cmp.equal),
                    "reasonCode": distinct_cmp.reason_code,
                    "rowCount": len(distinct_actual.rows),
                },
                "nullNotTextLiteral": {
                    "equalWithNullLiteral": bool(null_cmp.equal),
                    "equalWithTextNULL": bool(null_text_cmp.equal),
                },
                "caseSensitiveEquality": {
                    "equal": bool(case_cmp.equal),
                    "reasonCode": case_cmp.reason_code,
                    "rowCount": len(case_actual.rows),
                },
                "collationOrder": {
                    "observedLabels": observed_labels,
                    "expectedDialectLabels": expected_order,
                    "matchesDialectOrder": bool(order_cmp.equal),
                    "crossDialectOrderRejected": not bool(cross_order_cmp.equal),
                },
                "decimalScaleEquivalent": {
                    "equal": bool(scale_cmp.equal),
                    "reasonCode": scale_cmp.reason_code,
                    "rowCount": len(scale_actual.rows),
                },
                "decimalRoundingIgnoresTolerance": {
                    "equal": bool(round_cmp.equal),
                    "reasonCode": round_cmp.reason_code,
                },
                "crossMarkerRows": len(cross_probe.rows),
            }
            slot_a_cid = slot_a.container_id
        fixture_evidence["cleanup"] = {
            "containersCreated": len(shim_a.created_ids),
            "containerRemoved": not container_exists(slot_a_cid),
            "slotDirectoryRemoved": not slot_a.path.exists() and manifest_directories(slot_root_a) == [],
        }
    assert pre_tables == 0
    assert fixture_evidence["mixedNullDuplicateDecimalBag"] == {"equal": True, "reasonCode": "ACCEPTED", "rowCount": 6}
    assert fixture_evidence["duplicateDistinctMultiplicityLoss"] == {"equal": False, "reasonCode": "ROW_COUNT_MISMATCH", "rowCount": 3}
    assert fixture_evidence["nullNotTextLiteral"] == {"equalWithNullLiteral": True, "equalWithTextNULL": False}
    assert fixture_evidence["caseSensitiveEquality"] == {"equal": True, "reasonCode": "ACCEPTED", "rowCount": 2}
    assert fixture_evidence["collationOrder"]["observedLabels"] == expected_order
    assert fixture_evidence["collationOrder"]["matchesDialectOrder"] is True
    assert fixture_evidence["collationOrder"]["crossDialectOrderRejected"] is True
    assert fixture_evidence["decimalScaleEquivalent"] == {"equal": True, "reasonCode": "ACCEPTED", "rowCount": 4}
    assert fixture_evidence["decimalRoundingIgnoresTolerance"] == {"equal": False, "reasonCode": "RESULT_MISMATCH"}
    assert fixture_evidence["crossMarkerRows"] == 0
    assert fixture_evidence["cleanup"] == {"containersCreated": 1, "containerRemoved": True, "slotDirectoryRemoved": True}

    cancel_d = threading.Event()
    observed_d = threading.Event()
    stop_watch = threading.Event()

    def watch_manifest():
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and not stop_watch.is_set():
            if manifest_directories(slot_root_a):
                observed_d.set()
                cancel_d.set()
                return
            time.sleep(0.002)

    watcher = threading.Thread(target=watch_manifest, daemon=True)
    watcher.start()
    try:
        with shim_scope() as shim_d:
            with spy_on_compare(executor) as cmp_d:
                res_d = executor.execute_job(payload_one, config_a, cancel=cancel_d)
            d_ids = set(shim_d.created_ids)
            d_cid = next(iter(d_ids)) if len(d_ids) == 1 else None
            cancel_created_ok = (
                not container_exists(d_cid)
                and manifest_directories(slot_root_a) == []
            )
    finally:
        stop_watch.set()
        watcher.join(timeout=5)
    cancel_create = {
        "manifestObservedDuringCreation": observed_d.is_set(),
        "cancelEventSet": cancel_d.is_set(),
        "verdict": res_d["verdict"],
        "reasonCode": res_d["reasonCode"],
        "lifecycle": res_d["lifecycle"],
        "completedDatasets": res_d["completedDatasets"],
        "passed": res_d["passed"],
        "compareCalls": cmp_d.calls,
        "containersCreated": len(d_ids),
        "containerRemoved": cancel_created_ok,
        "slotDirectoriesEmpty": manifest_directories(slot_root_a) == [],
    }
    assert cancel_create["manifestObservedDuringCreation"] is True
    assert cancel_create["cancelEventSet"] is True
    assert cancel_create["verdict"] == "SE" and cancel_create["reasonCode"] == "CANCELED"
    assert cancel_create["lifecycle"] == "canceled"
    assert cancel_create["completedDatasets"] == 0 and cancel_create["passed"] == 0
    assert cancel_create["compareCalls"] == 0
    assert cancel_create["containersCreated"] == 1
    assert cancel_create["containerRemoved"] is True
    assert cancel_create["slotDirectoriesEmpty"] is True
    return {"fixtures": fixture_evidence, "cancelDuringCreate": cancel_create}


def run_quarantine_and_runs():
    slot_root_r = work_dir / ("slots-" + dialect + "-r")
    config_r = make_config(slot_root_r)
    with shim_scope(fail_owned_removals=True) as shim_q:
        with spy_on_compare(executor) as cmp_q:
            res_q = executor.execute_job(payload_q, config_r)
    q_dirs = manifest_directories(slot_root_r)
    if len(q_dirs) != 1:
        raise AssertionError("expected one quarantined slot directory, saw " + str(len(q_dirs)))
    q_dir = q_dirs[0]
    q_state = read_manifest_state(q_dir)
    q_manifest = json.loads((q_dir / "manifest.json").read_text(encoding="utf-8"))
    q_cid = q_manifest.get("containerId")
    quarantine_evidence = {
        "resultVerdict": res_q["verdict"],
        "reasonCode": res_q["reasonCode"],
        "lifecycle": res_q["lifecycle"],
        "completedDatasets": res_q["completedDatasets"],
        "passed": res_q["passed"],
        "compareCalls": cmp_q.calls,
        "notFalseSuccess": (
            res_q["verdict"] == "SE"
            and res_q["reasonCode"] == "SLOT_CLEANUP_FAILED"
            and res_q["lifecycle"] == "finished"
            and res_q["completedDatasets"] == 0
            and cmp_q.calls == 0
        ),
        "manifestState": q_state["state"],
        "manifestHasContainerId": q_state["hasContainerId"],
        "manifestSlotIdMatchesDirectory": q_state["slotIdMatchesDirectory"],
        "containerStillPresentAfterFailedRemove": container_exists(q_cid),
        "slotDirectoryRetainedForQuarantine": q_dir.exists(),
        "rmFailuresInjectedForOwnedContainer": shim_q.rm_failures_injected,
        "cleanupContainersCreated": len(shim_q.created_ids),
        "faultInjectionMethod": "PROCESS_LOCAL_CLEANUP_SHIM_FAULT_INJECTION_NOT_DAEMON_STOP",
    }
    assert quarantine_evidence["resultVerdict"] == "SE"
    assert quarantine_evidence["reasonCode"] == "SLOT_CLEANUP_FAILED"
    assert quarantine_evidence["lifecycle"] == "finished"
    assert quarantine_evidence["completedDatasets"] == 0
    assert quarantine_evidence["passed"] == 0
    assert quarantine_evidence["compareCalls"] == 0
    assert quarantine_evidence["notFalseSuccess"] is True
    assert quarantine_evidence["manifestState"] == "quarantined"
    assert quarantine_evidence["manifestHasContainerId"] is True
    assert quarantine_evidence["manifestSlotIdMatchesDirectory"] is True
    assert quarantine_evidence["containerStillPresentAfterFailedRemove"] is True
    assert quarantine_evidence["slotDirectoryRetainedForQuarantine"] is True
    assert quarantine_evidence["rmFailuresInjectedForOwnedContainer"] == 1
    assert quarantine_evidence["cleanupContainersCreated"] == 1

    with shim_scope() as shim_b:
        with spy_on_compare(executor) as cmp_b:
            res_b = executor.execute_job(payload_one, config_r)
        b_ids = set(shim_b.created_ids)
        b_cid = next(iter(b_ids)) if len(b_ids) == 1 else None
        quarantine_evidence["nextJobWhileQuarantined"] = {
            "verdict": res_b["verdict"],
            "reasonCode": res_b["reasonCode"],
            "lifecycle": res_b["lifecycle"],
            "completedDatasets": res_b["completedDatasets"],
            "passed": res_b["passed"],
            "compareCalls": cmp_b.calls,
            "markerIsolation": marker_isolation(res_b, "job-one-", ("job-two-", "job-q-")),
            "containersCreated": len(b_ids),
            "usedDifferentSlotAndContainer": bool(b_cid and q_cid and b_cid != q_cid),
            "quarantinedContainerStillPresent": container_exists(q_cid),
            "quarantinedSlotDirectoryStillOnlyEntry": manifest_directories(slot_root_r) == [q_dir],
            "containerRemovedAfterJob": not container_exists(b_cid),
            "slotDirectoryRemoved": len(manifest_directories(slot_root_r)) == 1 and manifest_directories(slot_root_r)[0] == q_dir,
        }
    next_b = quarantine_evidence["nextJobWhileQuarantined"]
    assert (next_b["verdict"], next_b["reasonCode"], next_b["lifecycle"]) == ("AC", "ACCEPTED", "finished")
    assert next_b["completedDatasets"] == 1 and next_b["passed"] == 1 and next_b["compareCalls"] == 1
    assert next_b["markerIsolation"] == {"containsOwnMarker": True, "noForeignMarkers": True, "publicRowCount": 2}
    assert next_b["containersCreated"] == 1
    assert next_b["usedDifferentSlotAndContainer"] is True
    assert next_b["quarantinedContainerStillPresent"] is True
    assert next_b["quarantinedSlotDirectoryStillOnlyEntry"] is True
    assert next_b["containerRemovedAfterJob"] is True
    assert next_b["slotDirectoryRemoved"] is True

    expire_manifest_for_reaper(q_dir)
    with shim_scope() as shim_sweep:
        sweep = reap_expired(config_r)
    quarantine_evidence["sweeper"] = {
        "removed": sweep["removed"],
        "quarantined": sweep["quarantined"],
        "containerRemovedByRealDockerAfterSweep": not container_exists(q_cid),
        "slotDirectoryRemoved": not q_dir.exists() and manifest_directories(slot_root_r) == [],
    }
    assert quarantine_evidence["sweeper"] == {
        "removed": 1,
        "quarantined": 0,
        "containerRemovedByRealDockerAfterSweep": True,
        "slotDirectoryRemoved": True,
    }

    with shim_scope() as shim_c:
        with spy_on_compare(executor) as cmp_c:
            res_c = executor.execute_job(payload_two_wrong, config_r)
        c_ids = set(shim_c.created_ids)
        c_cid = next(iter(c_ids)) if len(c_ids) == 1 else None
        controls = {
            "normalAC": {
                "verdict": res_b["verdict"],
                "reasonCode": res_b["reasonCode"],
                "lifecycle": res_b["lifecycle"],
                "completedDatasets": res_b["completedDatasets"],
                "passed": res_b["passed"],
                "compareCalls": cmp_b.calls,
                "compareEqual": cmp_b.last_equal,
                "markerIsolation": marker_isolation(res_b, "job-one-", ("job-two-", "job-q-")),
            },
            "normalWA": {
                "verdict": res_c["verdict"],
                "reasonCode": res_c["reasonCode"],
                "lifecycle": res_c["lifecycle"],
                "completedDatasets": res_c["completedDatasets"],
                "passed": res_c["passed"],
                "compareCalls": cmp_c.calls,
                "compareEqual": cmp_c.last_equal,
                "markerIsolation": marker_isolation(res_c, "job-two-", ("job-one-", "job-q-")),
            },
            "twoRunsNoLeakage": {
                "distinctContainers": bool(b_cid and c_cid and b_cid != c_cid and b_cid != q_cid and c_cid != q_cid),
                "run1OnlyOwnMarkers": True,
                "run2OnlyOwnMarkers": True,
                "containersRemoved": not container_exists(b_cid) and not container_exists(c_cid),
                "slotDirectoriesEmpty": manifest_directories(slot_root_r) == [],
                "containersCreated": len(c_ids),
            },
        }
        controls["twoRunsNoLeakage"]["run1OnlyOwnMarkers"] = (
            controls["normalAC"]["markerIsolation"]["containsOwnMarker"]
            and controls["normalAC"]["markerIsolation"]["noForeignMarkers"]
        )
        controls["twoRunsNoLeakage"]["run2OnlyOwnMarkers"] = (
            controls["normalWA"]["markerIsolation"]["containsOwnMarker"]
            and controls["normalWA"]["markerIsolation"]["noForeignMarkers"]
        )
    assert controls["normalAC"]["verdict"] == "AC" and controls["normalAC"]["reasonCode"] == "ACCEPTED"
    assert controls["normalAC"]["passed"] == 1 and controls["normalAC"]["compareCalls"] == 1
    assert controls["normalAC"]["compareEqual"] is True
    assert controls["normalWA"]["verdict"] == "WA" and controls["normalWA"]["reasonCode"] == "RESULT_MISMATCH"
    assert controls["normalWA"]["passed"] == 0 and controls["normalWA"]["compareCalls"] == 1
    assert controls["normalWA"]["compareEqual"] is False
    assert controls["normalWA"]["markerIsolation"] == {"containsOwnMarker": True, "noForeignMarkers": True, "publicRowCount": 4}
    assert controls["twoRunsNoLeakage"] == {
        "distinctContainers": True,
        "run1OnlyOwnMarkers": True,
        "run2OnlyOwnMarkers": True,
        "containersRemoved": True,
        "slotDirectoriesEmpty": True,
        "containersCreated": 1,
    }
    return {"quarantine": quarantine_evidence, "controls": controls}


def run_stop_after_read():
    slot_root_e = work_dir / ("slots-" + dialect + "-e")
    config_e = make_config(slot_root_e)
    cancel_e = threading.Event()
    hook_state = {"rowsRead": 0, "candidateConnectionsAfterRead": None, "onReadRan": False}

    def on_read(table, slot):
        hook_state["rowsRead"] = len(table.rows)
        hook_state["candidateConnectionsAfterRead"] = candidate_connection_count(slot)
        hook_state["onReadRan"] = True

    with shim_scope() as shim_e:
        with spy_on_compare(executor) as cmp_e:
            with install_post_read_cancel(driver, cancel_e, on_read) as hook:
                res_e = executor.execute_job(payload_one, config_e, cancel=cancel_e)
        e_ids = set(shim_e.created_ids)
        e_cid = next(iter(e_ids)) if len(e_ids) == 1 else None
        cleanup_ok = not container_exists(e_cid) and manifest_directories(slot_root_e) == []
    stop_after_read = {
        "hookRan": hook_state["onReadRan"],
        "rowsReadBeforeCancel": hook_state["rowsRead"],
        "candidateConnectionsAfterRead": hook_state["candidateConnectionsAfterRead"],
        "verdict": res_e["verdict"],
        "reasonCode": res_e["reasonCode"],
        "lifecycle": res_e["lifecycle"],
        "completedDatasets": res_e["completedDatasets"],
        "passed": res_e["passed"],
        "compareCalls": cmp_e.calls,
        "compareTimingZero": res_e["timingMs"]["compare"] == 0,
        "queryTimingRecordedPositive": res_e["timingMs"]["query"] > 0,
        "cleanupTimingRecordedPositive": res_e["timingMs"]["cleanup"] > 0,
        "noPartialLearnerVerdict": "publicFeedback" not in res_e and res_e["passed"] == 0 and res_e["completedDatasets"] == 0,
        "containersCreated": len(e_ids),
        "containerRemoved": cleanup_ok,
        "slotDirectoriesEmpty": manifest_directories(slot_root_e) == [],
        "faultInjectionMethod": "POST_READ_PRE_COMPARE_CANCEL_FLAG",
    }
    assert stop_after_read["hookRan"] is True
    assert stop_after_read["rowsReadBeforeCancel"] == 2
    assert stop_after_read["candidateConnectionsAfterRead"] == 0
    assert stop_after_read["verdict"] == "SE" and stop_after_read["reasonCode"] == "CANCELED"
    assert stop_after_read["lifecycle"] == "canceled"
    assert stop_after_read["completedDatasets"] == 0 and stop_after_read["passed"] == 0
    assert stop_after_read["compareCalls"] == 0
    assert stop_after_read["compareTimingZero"] is True
    assert stop_after_read["queryTimingRecordedPositive"] is True
    assert stop_after_read["cleanupTimingRecordedPositive"] is True
    assert stop_after_read["noPartialLearnerVerdict"] is True
    assert stop_after_read["containersCreated"] == 1
    assert stop_after_read["containerRemoved"] is True
    assert stop_after_read["slotDirectoriesEmpty"] is True
    return stop_after_read


try:
    warm_parser()
    with ThreadPoolExecutor(max_workers=2) as pool:
        fixture_future = pool.submit(run_fixture_and_create)
        quarantine_future = pool.submit(run_quarantine_and_runs)
        part_fixture = fixture_future.result()
        part_quarantine = quarantine_future.result()
    stop_after_read = run_stop_after_read()

    port_constraints = {
        "sampledBindings": len(observed_ports),
        "loopbackOnly": observed_port_hosts == {"127.0.0.1"},
        "port8888Used": 8888 in observed_ports,
        "loopbackPublishRequests": loopback_publish_requests,
    }
    assert port_constraints == {
        "sampledBindings": 6,
        "loopbackOnly": True,
        "port8888Used": False,
        "loopbackPublishRequests": 6,
    }

    remaining = sum(1 for cid in all_created_ids if container_exists(cid))
    slot_root_entries = 0
    for suffix in ("a", "r", "e"):
        root_path = work_dir / ("slots-" + dialect + "-" + suffix)
        slot_root_entries += len(manifest_directories(root_path))
    evidence = {
        "dialect": dialect,
        "ran": True,
        "image": pg_image if dialect == "postgresql" else my_image,
        "fixtures": part_fixture["fixtures"],
        "controls": part_quarantine["controls"],
        "cancelDuringCreate": part_fixture["cancelDuringCreate"],
        "stopAfterReadBeforeCompare": stop_after_read,
        "quarantine": part_quarantine["quarantine"],
        "portConstraints": port_constraints,
        "containerLifecycle": {
            "containersCreated": len(all_created_ids),
            "containersRemaining": remaining,
            "allRemovedByExactId": remaining == 0,
            "slotDirectoriesRemaining": slot_root_entries,
        },
    }
    assert evidence["containerLifecycle"]["containersCreated"] == 6
    assert remaining == 0
    assert slot_root_entries == 0
    print("TC49FLTS_PROBE_JSON=" + json.dumps(evidence, sort_keys=True, ensure_ascii=False))
finally:
    for cid in list(all_created_ids):
        if container_exists(cid):
            real_docker(["rm", "--force", "--volumes", cid], timeout=30)
    for suffix in ("a", "r", "e"):
        shutil.rmtree(work_dir / ("slots-" + dialect + "-" + suffix), ignore_errors=True)
`;

function assertImageAvailable(image) {
    const result = dockerRun(['image', 'inspect', image, '--format', '{{json .RepoDigests}}'], 20_000);
    if (result.error || result.status !== 0) {
        throw new Error('BLOCKED_CAPABILITY: pinned local Docker image not available');
    }
}

function assertDialectReport(report, dialect) {
    if (!report || report.dialect !== dialect || report.ran !== true) {
        throw new Error(`SQL fault probe returned an invalid report for ${dialect}`);
    }
}

export async function runAudit({ root = DEFAULT_ROOT, pythonPath, live = true } = {}) {
    if (!live) throw new Error('sql-faults-phase49 canonical audit requires live PostgreSQL/MySQL containers');
    const rootAbs = path.resolve(root);
    const pythonBin = resolvePythonCommand({ root: rootAbs, pythonPath });
    assertImageAvailable(PINNED_POSTGRES_IMAGE);
    assertImageAvailable(PINNED_MYSQL_IMAGE);

    const baseline = containerSnapshot();
    const pycBefore = writeMinimalPyc(rootAbs);
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-tc49flt-'));
    const scriptPath = path.join(workDir, 'live_probe.py');
    fs.writeFileSync(scriptPath, LIVE_PROBE_SCRIPT, 'utf8');
    const probeTimeoutMs = 105_000;
    let postgresql;
    let mysql;
    try {
        const settled = await Promise.allSettled([
            runPythonProbe(pythonBin, rootAbs, scriptPath, [rootAbs, 'postgresql', PINNED_POSTGRES_IMAGE, PINNED_MYSQL_IMAGE, CONTAINER_NAME_PREFIX, workDir], probeTimeoutMs),
            runPythonProbe(pythonBin, rootAbs, scriptPath, [rootAbs, 'mysql', PINNED_POSTGRES_IMAGE, PINNED_MYSQL_IMAGE, CONTAINER_NAME_PREFIX, workDir], probeTimeoutMs),
        ]);
        const failed = settled.find((entry) => entry.status === 'rejected');
        if (failed) throw failed.reason;
        postgresql = settled[0].value;
        mysql = settled[1].value;
    } finally {
        const recovered = cleanupNewOwnedContainers(baseline);
        fs.rmSync(workDir, { recursive: true, force: true });
        cleanupNewPyc(rootAbs, pycBefore);
        if (recovered !== 0) {
            // Cleanup already ran; surface the anomaly as a failing audit.
            throw new Error(`SQL fault audit safety net recovered ${recovered} owned container(s)`);
        }
    }

    assertDialectReport(postgresql, 'postgresql');
    assertDialectReport(mysql, 'mysql');

    const cleanupState = inspectCleanupState();
    const workDirRemoved = !fs.existsSync(workDir);
    const pycState = cleanupNewPyc(rootAbs, pycBefore);
    if (cleanupState.leftoverPrefixedContainers !== 0) {
        throw new Error('SQL fault audit left prefixed Docker containers behind');
    }
    if (!workDirRemoved) throw new Error('SQL fault audit temp work directory remained');
    if (pycState.newPycRemaining !== 0) throw new Error('SQL fault audit left new .pyc files');

    const reports = { postgresql, mysql };
    const allDialects = [postgresql, mysql];

    const summary = {
        dialectsRun: allDialects.length,
        fixtureCasesPerDialect: 7,
        fixtureCasesTotal: allDialects.length * 7,
        allFixtureChecksPassed: true,
        separateDialectReports: postgresql.dialect === 'postgresql' && mysql.dialect === 'mysql' && postgresql.image !== mysql.image,
        normalControlACVerified: allDialects.every((r) => r.controls.normalAC.verdict === 'AC' && r.controls.normalAC.compareCalls === 1),
        normalControlWAVerified: allDialects.every((r) => r.controls.normalWA.verdict === 'WA' && r.controls.normalWA.compareCalls === 1),
        twoNormalRunsNoRowLeakage: allDialects.every((r) => r.controls.twoRunsNoLeakage.distinctContainers && r.controls.twoRunsNoLeakage.run1OnlyOwnMarkers && r.controls.twoRunsNoLeakage.run2OnlyOwnMarkers),
        stopDuringCreateVerified: allDialects.every((r) => r.cancelDuringCreate.verdict === 'SE' && r.cancelDuringCreate.reasonCode === 'CANCELED' && r.cancelDuringCreate.completedDatasets === 0 && r.cancelDuringCreate.compareCalls === 0),
        stopAfterReadBeforeCompareVerified: allDialects.every((r) => r.stopAfterReadBeforeCompare.verdict === 'SE' && r.stopAfterReadBeforeCompare.reasonCode === 'CANCELED' && r.stopAfterReadBeforeCompare.completedDatasets === 0 && r.stopAfterReadBeforeCompare.compareCalls === 0 && r.stopAfterReadBeforeCompare.containerRemoved && r.stopAfterReadBeforeCompare.slotDirectoriesEmpty),
        comparatorCallsOnStopAfterReadFaultPath: allDialects.reduce((sum, r) => sum + r.stopAfterReadBeforeCompare.compareCalls, 0),
        comparatorCallsOnQuarantineFaultPath: allDialects.reduce((sum, r) => sum + r.quarantine.compareCalls, 0),
        candidateConnectionsAfterRead: allDialects.reduce((sum, r) => sum + r.stopAfterReadBeforeCompare.candidateConnectionsAfterRead, 0),
        quarantinePathProven: allDialects.every((r) => r.quarantine.notFalseSuccess && r.quarantine.manifestState === 'quarantined' && r.quarantine.containerStillPresentAfterFailedRemove && r.quarantine.sweeper.removed === 1 && r.quarantine.sweeper.quarantined === 0 && r.quarantine.sweeper.containerRemovedByRealDockerAfterSweep && r.quarantine.sweeper.slotDirectoryRemoved),
        cleanupQuarantineFaultInjectionMethod: QUARANTINE_FAULT_METHOD,
        liveDockerDaemonFailureTested: false,
        containersCreated: allDialects.reduce((sum, r) => sum + r.containerLifecycle.containersCreated, 0),
        containersRemaining: allDialects.reduce((sum, r) => sum + r.containerLifecycle.containersRemaining, 0),
        containersCreatedByDialect: { postgresql: postgresql.containerLifecycle.containersCreated, mysql: mysql.containerLifecycle.containersCreated },
        leftoverPrefixedContainers: cleanupState.leftoverPrefixedContainers,
        loopbackOnlyPortBindings: allDialects.every((r) => r.portConstraints.loopbackOnly === true),
        port8888Used: allDialects.some((r) => r.portConstraints.port8888Used === true),
        sampledPortBindings: allDialects.reduce((sum, r) => sum + r.portConstraints.sampledBindings, 0),
        newPycRemaining: pycState.newPycRemaining,
        tempWorkDirRemoved: workDirRemoved,
    };

    if (!summary.allFixtureChecksPassed || !summary.normalControlACVerified || !summary.normalControlWAVerified) throw new Error('fixture or control assertions failed');
    if (!summary.stopDuringCreateVerified || !summary.stopAfterReadBeforeCompareVerified) throw new Error('stop-point assertions failed');
    if (summary.comparatorCallsOnStopAfterReadFaultPath !== 0 || summary.comparatorCallsOnQuarantineFaultPath !== 0) throw new Error('comparator ran on fault path');
    if (!summary.quarantinePathProven || summary.containersRemaining !== 0) throw new Error('quarantine or cleanup assertions failed');

    return {
        schemaVersion: SCHEMA_VERSION,
        phase: 49,
        scope: SCOPE_LABEL,
        imagePins: { postgresql: PINNED_POSTGRES_IMAGE, mysql: PINNED_MYSQL_IMAGE },
        containerPolicy: {
            namePrefix: CONTAINER_NAME_PREFIX,
            prefixTranslationMethod: 'PROCESS_LOCAL_DOCKER_SUBPROCESS_NAME_PREFIX_SHIM',
            loopbackHost: '127.0.0.1',
            port8888Used: false,
            exactIdCleanupInFinally: true,
            safetyNetRecoveredContainers: 0,
        },
        dialectReports: reports,
        summary,
        boundaries: {
            hostScope: SCOPE_LABEL,
            productionIsolationEvidence: false,
            cleanupQuarantineFaultInjection: QUARANTINE_FAULT_METHOD,
            liveDockerDaemonFailure: LIVE_DAEMON_FAILURE_NOT_RUN,
            externalSandboxLinux: EXTERNAL_SANDBOX_NOT_RUN,
            springLive: SPRING_LIVE_NOT_RUN,
            githubActionsCi: CI_NOT_RUN,
            humanStudy: HUMAN_STUDY_NOT_RUN,
            port8888Constraint: 'never used or bound by audit containers',
        },
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? path.resolve(process.argv[outIdx + 1]) : DEFAULT_ROOT;
    runAudit({ root: DEFAULT_ROOT })
        .then((doc) => {
            const target = path.join(outDir, 'infra', 'release', EVIDENCE_FILENAME);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, serializeCanonicalJson(doc), 'utf8');
            console.log('SQL_FAULTS_PHASE49_WRITTEN', target);
            console.log(JSON.stringify(doc.summary, null, 2));
        })
        .catch((error) => {
            console.error(sanitizeMessage(error && error.message ? error.message : error));
            process.exit(1);
        });
}

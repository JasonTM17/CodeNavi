"""Phase 49 / TC-49: single-use SQL job isolation on real PostgreSQL 17 and MySQL 8.4.

Default discovery (``npm run test:sql``) executes only pure fixture, policy and
report-format tests and skips the real-Docker suite. Opt-in execution:
``CODENAVI_SQL_TC49_DOCKER=1`` with isolated ``CODENAVI_SQL_SLOT_ROOT`` under OS temp.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import importlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

_SUPPORT = ROOT / "tests" / "support"
if str(_SUPPORT) not in sys.path:
    sys.path.insert(0, str(_SUPPORT))

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Comparison, Limits, SqlSpec
from codenavi_sql.execution import executor
from codenavi_sql.execution.policy import validate_sql, warm_parser
from codenavi_sql.execution.slots import (
    PINNED_IMAGE,
    SLOT_NAME,
    Slot,
    SlotConfig,
    preflight,
    reap_expired,
)
from codenavi_sql.grading.comparator import compare

from docker_image_lock import locked_image_digest

DOCKER_OPT_IN = os.environ.get("CODENAVI_SQL_TC49_DOCKER") == "1"
REPORT_JSON = ROOT / "artifacts" / "reports" / "phase-49-tc49-results.json"

# Policy-allowed CPU-heavy query (no pg_sleep, no temp-table group-by spill).
SLOW_SQL = (
    "SELECT SUM((a.value * b.value % 97) + (b.value * c.value % 89) + (a.value * c.value % 83)) AS value "
    "FROM numbers a CROSS JOIN numbers b CROSS JOIN numbers c"
)

SCHEMA_ITEMS = "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32), val INT, amount DECIMAL(20,6))"


def wcell(kind: str, value=None) -> dict:
    return {"type": "null"} if kind == "null" else {"type": kind, "value": str(value)}


def job1_fixture(dialect: str) -> tuple[dict, dict, str]:
    columns = [
        {"name": "id", "type": "integer", "nullable": False},
        {"name": "label", "type": "text", "nullable": True},
        {"name": "amount", "type": "decimal", "nullable": True},
    ]
    spec = {
        "dialect": dialect,
        "tables": ["items"],
        "columns": columns,
        "comparison": {"mode": "bag"},
        "limits": {"query_ms": 2000},
    }
    dataset = {
        "id": "job1-items",
        "visibility": "public",
        "schema": [SCHEMA_ITEMS],
        "seed": ["INSERT INTO items (id, label, val, amount) VALUES (1, 'job-one-x', 7, 10.500000), (2, 'job-one-y', 5, 20.250000)"],
        "expected": {
            "columns": columns,
            "rows": [
                [wcell("integer", 1), wcell("text", "job-one-x"), wcell("decimal", "10.5")],
                [wcell("integer", 2), wcell("text", "job-one-y"), wcell("decimal", "20.25")],
            ],
        },
    }
    return spec, dataset, "SELECT id, label, amount FROM items"


def job2_fixture(dialect: str) -> tuple[dict, dict, str]:
    spec, _, query = job1_fixture(dialect)
    dataset = {
        "id": "job2-items",
        "visibility": "public",
        "schema": [SCHEMA_ITEMS],
        "seed": [
            "INSERT INTO items (id, label, val, amount) VALUES "
            "(1, 'job-two-a', 9, NULL), (2, 'job-two-b', 5, 99.750000), "
            "(3, 'job-two-b', 5, 99.750000), (4, NULL, 5, 5.125000)"
        ],
        "expected": {
            "columns": job1_fixture(dialect)[0]["columns"],
            "rows": [
                [wcell("integer", 1), wcell("text", "job-two-a"), wcell("null")],
                [wcell("integer", 2), wcell("text", "job-two-b"), wcell("decimal", "99.75")],
                [wcell("integer", 3), wcell("text", "job-two-b"), wcell("decimal", "99.75")],
                [wcell("integer", 4), wcell("null"), wcell("decimal", "5.125")],
            ],
        },
    }
    return spec, dataset, query


def semantic_fixture(dialect: str) -> tuple[dict, dict]:
    spec, _, _ = job1_fixture(dialect)
    spec = {**spec, "columns": [{"name": "label", "type": "text", "nullable": True}]}
    dataset = {
        "id": "semantic-items",
        "visibility": "hidden",
        "schema": [SCHEMA_ITEMS],
        "seed": [
            "INSERT INTO items (id, label, val, amount) VALUES "
            "(1, 'Alpha', 7, 1.234567), (2, 'alpha', 5, 1.230000), "
            "(3, 'ALPHA', 5, 1.23), (4, 'Alpha', NULL, NULL), (5, NULL, 5, 2.500000)"
        ],
        "expected": {"columns": spec["columns"], "rows": [[wcell("text", "Alpha")]]},
    }
    return spec, dataset


def heavy_fixture(dialect: str, rows: int = 500) -> tuple[dict, dict]:
    columns = [{"name": "value", "type": "decimal", "nullable": True}]
    spec = {
        "dialect": dialect,
        "tables": ["numbers"],
        "columns": columns,
        "comparison": {"mode": "bag"},
        "limits": {"query_ms": 2000},
    }
    dataset = {
        "id": "heavy-numbers",
        "visibility": "hidden",
        "schema": ["CREATE TABLE numbers (value BIGINT)"],
        "seed": ["INSERT INTO numbers (value) VALUES " + ",".join(f"({i})" for i in range(rows))],
        "expected": {"columns": columns, "rows": [[wcell("decimal", "1")]]},
    }
    return spec, dataset


def validate_pinned_image(image: str) -> bool:
    return isinstance(image, str) and PINNED_IMAGE.fullmatch(image) is not None


def make_timing_entry(
    job_key: str,
    dialect: str,
    slot_id: str,
    verdict: str,
    reason_code: str,
    row_count: int,
    prepare_ms: float,
    query_ms: float,
    compare_ms: float,
    cleanup_ms: float,
    **extra,
) -> dict:
    entry = {
        "job": job_key,
        "dialect": dialect,
        "slotShortId": str(slot_id)[:12],
        "verdict": verdict,
        "reasonCode": reason_code,
        "rowCount": int(row_count),
        "prepareMs": round(max(0.0, float(prepare_ms)), 3),
        "queryMs": round(max(0.0, float(query_ms)), 3),
        "compareMs": round(max(0.0, float(compare_ms)), 3),
        "cleanupMs": round(max(0.0, float(cleanup_ms)), 3),
    }
    entry.update(extra)
    return entry


_SECRET_KEYS = {"password", "passwords", "leaseToken", "token", "authorization", "connectionString", "conninfo"}


def redact_for_report(value, secrets: tuple[str, ...] = ()):
    if isinstance(value, dict):
        return {k: ("<REDACTED>" if k in _SECRET_KEYS else redact_for_report(v, secrets)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact_for_report(v, secrets) for v in value]
    if isinstance(value, str):
        for secret in secrets:
            if secret and len(secret) >= 8 and secret in value:
                return "<REDACTED>"
        return value
    return value


def run_docker(args: list[str], timeout: float = 60, check: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", *args], text=True, capture_output=True, timeout=timeout, check=check)


class Tc49FixturePureTests(unittest.TestCase):
    """Runs unconditionally in default npm run test:sql without Docker."""

    def test_tc49_same_table_fixtures_have_distinct_contents_and_valid_contracts(self):
        for dialect in ("postgresql", "mysql"):
            s1, d1, q1 = job1_fixture(dialect)
            s2, d2, q2 = job2_fixture(dialect)
            self.assertEqual(s1["tables"], ["items"])
            self.assertEqual(s2["tables"], ["items"])
            self.assertNotEqual(d1["seed"], d2["seed"])
            self.assertNotEqual(d1["expected"]["rows"], d2["expected"]["rows"])
            for spec_dict, dataset, query in ((s1, d1, q1), (s2, d2, q2)):
                payload = make_job(spec_dict, query, [dataset], "submit")
                _, spec, _ = executor.parse_job(payload)
                self.assertEqual(spec.dialect, dialect)
                self.assertEqual(dataset["schema"][0], SCHEMA_ITEMS)
            # One cached reference query policy check per dialect (avoids spawning
            # dozens of parser subprocesses inside default npm run test:sql).
            self.assertIn("nodeCount", validate_sql(q1, dialect, ("items",), Limits()))
            self.assertIn("nodeCount", validate_sql(q2, dialect, ("items",), Limits()))
            self.assertEqual(len(d2["expected"]["rows"]), 4)
            flat_cells = [cell for row in d2["expected"]["rows"] for cell in row]
            self.assertIn(wcell("null"), flat_cells)
            ss, sd = semantic_fixture(dialect)
            parse_job = make_job(ss, "SELECT label FROM items", [sd], "submit")
            self.assertEqual(executor.parse_job(parse_job)[1].dialect, dialect)
            self.assertTrue(validate_pinned_image("postgres:17@sha256:" + "0" * 64))
            self.assertFalse(validate_pinned_image("postgres:17"))
            self.assertFalse(validate_pinned_image("mysql:8.4@sha256:short"))

    def test_tc49_policy_gates_idioms_and_slow_query_ast(self):
        limits = Limits()
        for dialect in ("postgresql", "mysql"):
            self.assertIn("nodeCount", validate_sql(SLOW_SQL, dialect, ("numbers",), limits))
            self.assertIn("nodeCount", validate_sql("SELECT COALESCE(label, 'N/A') AS label FROM items", dialect, ("items",), limits))
            if dialect == "mysql":
                self.assertIn("nodeCount", validate_sql("SELECT IFNULL(label, 'N/A') AS label FROM items", dialect, ("items",), limits))
            else:
                with self.assertRaises(JudgeError) as ifnull_err:
                    validate_sql("SELECT IFNULL(label, 'N/A') AS label FROM items", dialect, ("items",), limits)
                self.assertEqual(ifnull_err.exception.code, "SQL_FUNCTION_DIALECT_UNSUPPORTED")
                self.assertEqual(ifnull_err.exception.verdict, "RE")
            with self.assertRaises(JudgeError) as sleep_err:
                validate_sql("SELECT pg_sleep(1) FROM items", dialect, ("items",), limits)
            self.assertEqual(sleep_err.exception.code, "SQL_AST_NODE_NOT_ALLOWED")
            with self.assertRaises(JudgeError) as collate_err:
                validate_sql('SELECT label COLLATE "C" FROM items', dialect, ("items",), limits)
            self.assertEqual(collate_err.exception.code, "SQL_AST_NODE_NOT_ALLOWED")
            if dialect == "postgresql":
                with self.assertRaises(JudgeError) as div_err:
                    validate_sql("SELECT val DIV 2 AS v FROM items", dialect, ("items",), limits)
                self.assertEqual(div_err.exception.code, "SQL_SYNTAX_ERROR")
            else:
                self.assertIn("nodeCount", validate_sql("SELECT val DIV 2 AS v FROM items", dialect, ("items",), limits))

    def test_tc49_timing_schema_and_secret_redaction(self):
        entry = make_timing_entry("job1", "postgresql", "abcdef1234567890", "AC", "ACCEPTED", 2, 10.12345, 1.5, 0.04, 20.0)
        for key in ("prepareMs", "queryMs", "compareMs", "cleanupMs"):
            self.assertIn(key, entry)
            self.assertIsInstance(entry[key], float)
            self.assertGreaterEqual(entry[key], 0)
        self.assertEqual(entry["slotShortId"], "abcdef123456")
        secret = "super-secret-slot-password-123456"
        payload = {"password": secret, "note": "conn with " + secret, "nested": [{"leaseToken": secret}]}
        redacted = redact_for_report(payload, (secret,))
        serialized = json.dumps(redacted)
        self.assertNotIn(secret, serialized)
        self.assertIn("<REDACTED>", serialized)


@unittest.skipUnless(os.environ.get("CODENAVI_SQL_TC49_DOCKER") == "1", "TC-49 real Docker dialect slots opt-in")
class Tc49DockerIntegrationTests(unittest.TestCase):
    """Real Docker slots, native drivers, AST policy, timeouts and comparator."""

    @classmethod
    def setUpClass(cls):
        if os.environ.get("CODENAVI_SQL_TC49_DOCKER") != "1":
            raise unittest.SkipTest("TC-49 real Docker dialect slots opt-in")
        cls.owned_container_ids: set[str] = set()
        cls.owned_container_names: set[str] = set()
        cls.owned_mount_types: set[str] = set()
        cls.tear_down_recovered_leftovers = 0
        cls.owned_slot_paths: list[Path] = []
        cls.sensitive_values: list[str] = []
        cls.evidence = {
            "testCase": "TC-49",
            "mode": "real-docker-opt-in",
            "hostPlatform": f"{sys.platform} (os.name={os.name})",
            "startedAtEpoch": time.time(),
            "images": {},
            "jobs": {},
            "executorJobs": {},
            "scenarioA": {},
            "scenarioB": {},
            "scenarioC": {},
        }

        # Baseline of every pre-existing container/volume: never mutate outside owned IDs.
        cls.baseline_all = cls._container_map(all_containers=True)
        cls.baseline_running = cls._container_map(all_containers=False)
        cls.baseline_ids = set(cls.baseline_all)
        cls.baseline_volumes = set(filter(None, run_docker(["volume", "ls", "-q"]).stdout.splitlines()))
        managed = run_docker(["ps", "-a", "--filter", "label=io.codenavi.managed", "--format", "{{.Names}}"]).stdout.splitlines()
        cls.evidence["baseline"] = {
            "allContainers": len(cls.baseline_all),
            "runningContainers": len(cls.baseline_running),
            "preExistingManagedNames": sorted(managed),
            "volumes": len(cls.baseline_volumes),
        }

        pg_image = cls._resolve_postgres_image()
        my_image = cls._resolve_mysql_image()
        cls.images = {"postgresql": pg_image, "mysql": my_image}
        cls.evidence["images"] = dict(cls.images)

        cls.tmp = tempfile.TemporaryDirectory(prefix="codenavi-tc49-slot-root-")
        cls.slot_root = (Path(cls.tmp.name) / "slots").resolve()
        cls.old_env = {k: os.environ.get(k) for k in ("CODENAVI_SQL_SLOT_ROOT", "CODENAVI_POSTGRES_IMAGE", "CODENAVI_MYSQL_IMAGE")}
        os.environ["CODENAVI_SQL_SLOT_ROOT"] = str(cls.slot_root)
        cls.config = SlotConfig(cls.slot_root, dict(cls.images))
        warm_parser()
        for dialect in ("postgresql", "mysql"):
            validate_sql("SELECT 1 FROM items", dialect, ("items",), Limits())

        # Read-only background monitor: records exact container IDs created during this opt-in run.
        cls._monitor_stop = threading.Event()
        cls._monitor_thread = threading.Thread(target=cls._monitor_slots, daemon=True)
        cls._monitor_thread.start()

        unavailable = {}
        for dialect in ("postgresql", "mysql"):
            cap = preflight(cls.config, dialect)
            cls.evidence.setdefault("preflight", {})[dialect] = {k: cap.get(k) for k in ("available", "image", "reasonCode", "nativeVerified")}
            if not cap.get("available"):
                unavailable[dialect] = cap.get("reasonCode")
        if unavailable:
            raise AssertionError(f"BLOCKED_CAPABILITY preflight unavailable: {unavailable}")

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, "_monitor_stop"):
            cls._monitor_stop.set()
            cls._monitor_thread.join(timeout=5)
        cls._cleanup_owned_leftovers()
        cls._write_evidence()
        if hasattr(cls, "tmp"):
            cls.tmp.cleanup()
        if hasattr(cls, "old_env"):
            for key, old in cls.old_env.items():
                if old is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = old

    def tearDown(self):
        self._cleanup_owned_leftovers(count_as_recovery=True)
        self._write_evidence()

    @classmethod
    def _write_evidence(cls):
        if not DOCKER_OPT_IN or not hasattr(cls, "evidence"):
            return
        cls.evidence["finishedAtEpoch"] = time.time()
        secrets = tuple(cls.sensitive_values)
        clean = redact_for_report(cls.evidence, secrets)
        text = json.dumps(clean, ensure_ascii=False, indent=2, sort_keys=False)
        for secret in secrets:
            if secret:
                assert secret not in text, "slot credential leaked into evidence JSON"
        REPORT_JSON.parent.mkdir(parents=True, exist_ok=True)
        REPORT_JSON.write_text(text + "\n", encoding="utf-8")

    @classmethod
    def _container_map(cls, all_containers: bool) -> dict[str, str]:
        args = (
            ["ps", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"] if not all_containers
            else ["ps", "-a", "--no-trunc", "--format", "{{.ID}}\t{{.Names}}"]
        )
        mapping = {}
        for line in run_docker(args).stdout.splitlines():
            if "\t" in line:
                cid, name = line.split("\t", 1)
                mapping[cid] = name
        return mapping

    @classmethod
    def _monitor_slots(cls):
        pattern = re.compile(r"^codenavi-sql-[0-9a-f]{32}$")
        while not cls._monitor_stop.is_set():
            try:
                out = run_docker(["ps", "-a", "--no-trunc", "--filter", "label=io.codenavi.managed=sql-slot", "--format", "{{.ID}} {{.Names}}"], timeout=5).stdout
                for line in out.splitlines():
                    parts = line.split()
                    if len(parts) == 2 and pattern.match(parts[1]) and parts[0] not in cls.baseline_ids:
                        cls.owned_container_ids.add(parts[0])
                        cls.owned_container_names.add(parts[1])
            except Exception:
                pass
            cls._monitor_stop.wait(0.2)

    @classmethod
    def _cleanup_owned_leftovers(cls, *, count_as_recovery: bool = False):
        # Only exact container IDs created by this test run, never baseline IDs.
        owned = cls.owned_container_ids - cls.baseline_ids
        existing = {line.strip() for line in run_docker(["ps", "-aq", "--no-trunc"], timeout=10).stdout.splitlines() if line.strip()}
        remaining_cids = owned & existing
        root = getattr(cls, "slot_root", None)
        leftover_dirs = [p for p in root.iterdir() if p.is_dir()] if root is not None and root.exists() else []
        if count_as_recovery and (remaining_cids or leftover_dirs):
            cls.tear_down_recovered_leftovers += len(remaining_cids) + len(leftover_dirs)
        for cid in sorted(remaining_cids):
            run_docker(["rm", "--force", "--volumes", cid], timeout=20)
        for path in leftover_dirs:
            if not path.is_symlink() and SLOT_NAME.fullmatch(path.name):
                shutil.rmtree(path, ignore_errors=True)
        for path in getattr(cls, "owned_slot_paths", []):
            if path.parent == root and SLOT_NAME.fullmatch(path.name) and path.exists():
                shutil.rmtree(path, ignore_errors=True)

    @classmethod
    def _resolve_postgres_image(cls) -> str:
        env_image = os.environ.get("CODENAVI_POSTGRES_IMAGE", "")
        if validate_pinned_image(env_image):
            return env_image
        out = run_docker(["image", "inspect", "postgres:17", "--format", "{{json .RepoDigests}}"], timeout=15)
        if out.returncode == 0:
            digests = json.loads(out.stdout.strip())
            for ref in digests or []:
                if ref.startswith("postgres@sha256:") or ref.startswith("docker.io/library/postgres@sha256:"):
                    return "postgres:17@" + ref.split("@", 1)[1]
        raise AssertionError("BLOCKED_CAPABILITY postgres:17 local digest not found")

    @classmethod
    def _resolve_mysql_image(cls) -> str:
        env_image = os.environ.get("CODENAVI_MYSQL_IMAGE", "")
        if validate_pinned_image(env_image):
            return env_image
        known = locked_image_digest("CODENAVI_MYSQL_IMAGE")
        # Prefer live manifest index digest from buildx when reachable.
        digest = known
        inspect = run_docker(["buildx", "imagetools", "inspect", "mysql:8.4"], timeout=60)
        if inspect.returncode == 0:
            match = re.search(r"Digest:\s+(sha256:[0-9a-f]{64})", inspect.stdout)
            if match:
                digest = match.group(1)
        candidate = f"mysql:8.4@{digest}"
        local = run_docker(["image", "inspect", candidate], timeout=15)
        if local.returncode != 0:
            pull = run_docker(["pull", candidate], timeout=300)
            if pull.returncode != 0:
                raise AssertionError(f"BLOCKED_CAPABILITY mysql:8.4 digest pull failed: {pull.stderr.strip()[-400:]}")
        digests = json.loads(run_docker(["image", "inspect", candidate, "--format", "{{json .RepoDigests}}"], timeout=15).stdout)
        suffix = candidate.split("@", 1)[1]
        if not any(ref.endswith("@" + suffix) for ref in digests or []):
            raise AssertionError(f"BLOCKED_CAPABILITY mysql RepoDigests mismatch: {digests}")
        return candidate

    def _register_slot(self, slot: Slot):
        self.owned_slot_paths.append(slot.path)
        self.sensitive_values.extend([slot.password, slot.author_password, slot.candidate_password])
        if slot.container_id:
            self.owned_container_ids.add(slot.container_id)
            mounts_out = run_docker(["inspect", "--format", "{{json .Mounts}}", slot.container_id], timeout=10)
            if mounts_out.returncode == 0 and mounts_out.stdout.strip():
                for mount in json.loads(mounts_out.stdout):
                    self.owned_mount_types.add(mount.get("Type", "unknown"))

    @staticmethod
    def _connect_retry(drv, dialect: str, slot: Slot, timeout_s: float = 25):
        deadline = time.monotonic() + timeout_s
        user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
        last_error = None
        while time.monotonic() < deadline:
            try:
                return drv._connect(slot, user, slot.password)
            except Exception as exc:  # DB entrypoint still initializing
                last_error = exc
                time.sleep(0.1)
        raise AssertionError(f"admin connection did not become ready: {type(last_error).__name__}")

    @staticmethod
    def _user_table_count(dialect: str, admin) -> int:
        if dialect == "postgresql":
            return int(admin.execute("SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')").fetchone()[0])
        with admin.cursor() as cursor:
            cursor.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
            return int(cursor.fetchone()[0])

    def _assert_container_removed(self, container_id: str):
        self.assertNotIn(container_id, self.baseline_ids, "attempted to remove a pre-existing container")
        res = run_docker(["inspect", container_id], timeout=10)
        self.assertNotEqual(res.returncode, 0, f"container {container_id[:12]} still exists after cleanup")

    def _measured_pipeline(self, dialect: str, spec_dict: dict, dataset: dict, query: str, other_marker: str):
        """Runs real Slot -> provision -> driver.execute -> cleanup -> compare with phase timings."""
        drv = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
        spec = SqlSpec.parse(spec_dict)
        cancel = threading.Event()
        # AST policy gate on source and author fixtures (same contract as executor).
        validate_sql(query, dialect, spec.tables, spec.limits)
        for kind in ("schema", "seed"):
            for stmt in dataset[kind]:
                validate_sql(stmt, dialect, spec.tables, spec.limits, purpose=kind)

        slot = Slot(self.config, dialect, "tc49a" + os.urandom(8).hex()[:22])
        cleaned = False
        try:
            t_prep0 = time.perf_counter()
            slot.__enter__()
            self._register_slot(slot)
            t_started = time.perf_counter()
            self.assertNotEqual(slot.tcp_port, 8888)
            admin = self._connect_retry(drv, dialect, slot)
            try:
                pre_tables = self._user_table_count(dialect, admin)
            finally:
                admin.close()
            self.assertEqual(pre_tables, 0, "fresh slot already contained user tables before provisioning")
            t_prov0 = time.perf_counter()
            runtime = drv.provision(slot, spec, dataset, cancel)
            t_prov_done = time.perf_counter()
            container_start_ms = round((t_started - t_prep0) * 1000, 3)
            provision_ms = round((t_prov_done - t_prov0) * 1000, 3)
            prepare_ms = round((t_prov_done - t_prep0) * 1000, 3)

            t_q0 = time.perf_counter()
            actual = drv.execute(slot, spec, query, cancel)
            query_ms = round((time.perf_counter() - t_q0) * 1000, 3)

            # Cross-contamination probe: other job's marker rows must be physically absent.
            t_x0 = time.perf_counter()
            cross_table = drv.execute(slot, spec, "SELECT label FROM items WHERE label LIKE '" + other_marker + "'", cancel)
            cross_ms = round((time.perf_counter() - t_x0) * 1000, 3)
            self.assertEqual(cross_table.rows, ())

            # Cleanup precedes accepting comparison result (executor.py ordering).
            t_c0 = time.perf_counter()
            slot.cleanup()
            cleaned = True
            cleanup_ms = round((time.perf_counter() - t_c0) * 1000, 3)
            self.assertFalse(slot.path.exists(), "slot directory survived cleanup")
            self._assert_container_removed(slot.container_id)

            expected_table = parse_table(dataset["expected"], spec.limits, oracle=True)
            t_m0 = time.perf_counter()
            comparison = compare(expected_table, actual, spec.comparison, spec.limits)
            compare_ms = round((time.perf_counter() - t_m0) * 1000, 3)
            verdict = "AC" if comparison.equal else "WA"
            entry = make_timing_entry(
                dataset["id"], dialect, slot.id, verdict, comparison.reason_code, len(actual.rows),
                prepare_ms, query_ms, compare_ms, cleanup_ms,
                containerStartMs=container_start_ms,
                provisionMs=provision_ms,
                policyMsIncludedInPrepare=False,
                crossContaminationRows=len(cross_table.rows),
                crossProbeMs=cross_ms,
                preProvisionUserTables=pre_tables,
                containerId=slot.container_id,
                serverVersion=runtime["serverVersion"],
                imageDigest=self.config.images[dialect].split("@")[-1],
                pipeline="Slot + driver.provision + driver.execute + cleanup + comparator.compare",
            )
            return slot, entry, comparison
        finally:
            if not cleaned:
                slot.cleanup()

    def test_a_scenario_a_cross_job_isolation_and_no_dirty_reissue(self):
        scenario_a = self.evidence["scenarioA"]
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect, part="concurrent-execute-job"):
                spec1, ds1, q1 = job1_fixture(dialect)
                spec2, ds2, q2 = job2_fixture(dialect)
                p1 = make_job(spec1, q1, [ds1], "submit")
                p2 = make_job(spec2, q2, [ds2], "submit")
                before_containers = self._container_map(all_containers=True)
                t0 = time.perf_counter()
                with ThreadPoolExecutor(max_workers=2) as pool:
                    f1 = pool.submit(executor.execute_job, p1, self.config)
                    f2 = pool.submit(executor.execute_job, p2, self.config)
                    r1, r2 = f1.result(timeout=120), f2.result(timeout=120)
                concurrent_wall_ms = round((time.perf_counter() - t0) * 1000, 3)
                self.assertEqual(r1["verdict"], "AC", r1)
                self.assertEqual(r2["verdict"], "AC", r2)
                self.assertEqual(r1["reasonCode"], "ACCEPTED")
                self.assertEqual(r2["reasonCode"], "ACCEPTED")
                self.assertEqual(r1["completedDatasets"], 1)
                self.assertEqual(r2["completedDatasets"], 1)
                self.assertEqual(r1["runtime"]["dialect"], dialect)
                self.assertEqual(r2["runtime"]["dialect"], dialect)
                self.assertEqual(r1["runtime"]["imageDigest"], self.config.images[dialect].split("@")[-1])
                a1 = json.dumps(r1["publicFeedback"][0]["actual"]["rows"], ensure_ascii=False)
                a2 = json.dumps(r2["publicFeedback"][0]["actual"]["rows"], ensure_ascii=False)
                self.assertIn("job-one-x", a1)
                self.assertNotIn("job-two-", a1)
                self.assertIn("job-two-b", a2)
                self.assertNotIn("job-one-", a2)
                self.assertEqual(len(r1["publicFeedback"][0]["actual"]["rows"]), 2)
                self.assertEqual(len(r2["publicFeedback"][0]["actual"]["rows"]), 4)
                after_containers = self._container_map(all_containers=True)
                self.assertEqual(set(after_containers) - set(before_containers), set(), "concurrent execute_job left containers")

                self.evidence["executorJobs"][f"{dialect}/job1-concurrent"] = self._executor_summary(r1)
                self.evidence["executorJobs"][f"{dialect}/job2-concurrent"] = self._executor_summary(r2)

            with self.subTest(dialect=dialect, part="measured-pipeline-and-fresh-reissue"):
                slot1, e1, c1 = self._measured_pipeline(dialect, spec1, ds1, q1, "job-two-%")
                slot2, e2, c2 = self._measured_pipeline(dialect, spec2, ds2, q2, "job-one-%")
                self.assertTrue(c1.equal)
                self.assertTrue(c2.equal)
                self.assertEqual(e1["rowCount"], 2)
                self.assertEqual(e2["rowCount"], 4)
                # Fresh slot after Job1/Job2 must have a brand-new container ID and 0 prior user tables.
                self.assertNotEqual(slot1.id, slot2.id)
                self.assertNotEqual(slot1.container_id, slot2.container_id)
                self.evidence["jobs"][f"{dialect}/job1"] = e1
                self.evidence["jobs"][f"{dialect}/job2"] = e2
                scenario_a[dialect] = {
                    "concurrentExecuteJobWallMs": concurrent_wall_ms,
                    "job1SlotId": slot1.id[:12],
                    "job2SlotId": slot2.id[:12],
                    "distinctContainerIds": slot1.container_id != slot2.container_id,
                    "allSlotsCleanedUp": not slot1.path.exists() and not slot2.path.exists(),
                    "fourMainResultsVerified": True,
                }

    def _executor_summary(self, result: dict) -> dict:
        runtime = result.get("runtime") or {}
        return {
            "verdict": result["verdict"],
            "reasonCode": result["reasonCode"],
            "lifecycle": result["lifecycle"],
            "completedDatasets": result["completedDatasets"],
            "passed": result["passed"],
            "executorTimingMs": result["timingMs"],
            "dialect": runtime.get("dialect"),
            "serverVersion": runtime.get("serverVersion"),
            "imageDigest": runtime.get("imageDigest"),
            "publicRowCount": len(result["publicFeedback"][0]["actual"]["rows"]) if result.get("publicFeedback") else 0,
        }

    def test_b_scenario_b_cancel_timeout_and_recovery(self):
        scenario_b = self.evidence["scenarioB"]
        for dialect in ("postgresql", "mysql"):
            drv = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
            spec_dict, heavy_ds = heavy_fixture(dialect, rows=500)
            spec = SqlSpec.parse(spec_dict)
            validate_sql(SLOW_SQL, dialect, spec.tables, spec.limits)
            entry_info = {}

            # B1: cancel a real read confirmed in-flight via DB catalog views.
            slot = Slot(self.config, dialect, "tc49b" + os.urandom(8).hex()[:22])
            cleaned = False
            try:
                t_prep0 = time.perf_counter()
                slot.__enter__()
                self._register_slot(slot)
                drv.provision(slot, spec, heavy_ds, threading.Event())
                prepare_ms = round((time.perf_counter() - t_prep0) * 1000, 3)

                cancel = threading.Event()
                outcome = {}
                started_evt = threading.Event()

                def run_query():
                    t0 = time.perf_counter()
                    started_evt.set()
                    try:
                        rows = drv.execute(slot, spec, SLOW_SQL, cancel)
                        outcome["completed"] = len(rows.rows)
                    except JudgeError as exc:
                        outcome["code"] = exc.code
                        outcome["verdict"] = exc.verdict
                    except Exception as exc:
                        outcome["unexpected"] = type(exc).__name__
                    finally:
                        outcome["driverWallMs"] = round((time.perf_counter() - t0) * 1000, 3)

                th = threading.Thread(target=run_query)
                th.start()
                started_evt.wait(2)
                deadline = time.monotonic() + 4
                observed_active = False
                while time.monotonic() < deadline and th.is_alive() and not observed_active:
                    admin = self._connect_retry(drv, dialect, slot, timeout_s=2)
                    try:
                        if dialect == "postgresql":
                            count = admin.execute(
                                "SELECT count(*) FROM pg_stat_activity WHERE usename='codenavi_candidate' AND state='active' AND pid <> pg_backend_pid()"
                            ).fetchone()[0]
                        else:
                            with admin.cursor() as c:
                                c.execute("SELECT COUNT(*) FROM information_schema.processlist WHERE USER='codenavi_candidate' AND DB='codenavi' AND COMMAND='Query'")
                                count = c.fetchone()[0]
                        observed_active = int(count) >= 1
                    finally:
                        admin.close()
                    if not observed_active:
                        time.sleep(0.02)
                self.assertTrue(observed_active, f"{dialect}: slow SELECT was not observed in-flight in DB catalog")
                t_cancel = time.perf_counter()
                cancel.set()
                th.join(timeout=20)
                cancel_to_join_ms = round((time.perf_counter() - t_cancel) * 1000, 3)
                self.assertFalse(th.is_alive(), "cancelled driver thread did not exit")
                self.assertEqual(outcome.get("code"), "CANCELED", outcome)
                self.assertEqual(outcome.get("verdict"), "SE", outcome)
                self.assertNotIn("unexpected", outcome)

                # Watchdog terminate() (docker kill) stops the engine container on cancel.
                inspect = run_docker(["inspect", "--format", "{{json .State}}", slot.container_id], timeout=10)
                state = json.loads(inspect.stdout)
                self.assertFalse(state.get("Running"), "container still running after cancel watchdog")

                t_c0 = time.perf_counter()
                slot.cleanup()
                cleaned = True
                cleanup_ms = round((time.perf_counter() - t_c0) * 1000, 3)
                self.assertFalse(slot.path.exists())
                self._assert_container_removed(slot.container_id)
                self.evidence["jobs"][f"{dialect}/cancel-mid-read"] = make_timing_entry(
                    "cancel-mid-read", dialect, slot.id, "SE", "CANCELED", 0,
                    prepare_ms, outcome["driverWallMs"], 0.0, cleanup_ms,
                    lifecycle="canceled",
                    compareSkippedReason="cancelled query produced no Table; comparator not called (honest not-run)",
                    cancelToThreadJoinMs=cancel_to_join_ms,
                    observedInFlightInDb=True,
                    containerExitCode=state.get("ExitCode"),
                    containerRemoved=True,
                    slotDirectoryRemoved=True,
                    pipeline="validate_sql + driver.provision + driver.execute(cancel Event)",
                )
            finally:
                if not cleaned:
                    slot.cleanup()

            # B2: uncancelled timeout on a fresh slot after cancellation + timeout settings.
            t_slot = Slot(self.config, dialect, "tc49t" + os.urandom(8).hex()[:22])
            cleaned_t = False
            try:
                t_slot.__enter__()
                self._register_slot(t_slot)
                drv.provision(t_slot, spec, heavy_ds, threading.Event())
                timeout_meta = {}
                if dialect == "postgresql":
                    admin = self._connect_retry(drv, dialect, t_slot)
                    try:
                        row = admin.execute("SELECT rolconfig FROM pg_roles WHERE rolname = 'codenavi_candidate'").fetchone()
                        timeout_meta["candidateRoleConfig"] = list(row[0] or [])
                        self.assertIn("statement_timeout=2000ms", timeout_meta["candidateRoleConfig"])
                    finally:
                        admin.close()
                else:
                    conn = drv._connect(t_slot, "codenavi_candidate", t_slot.candidate_password)
                    try:
                        with conn.cursor() as cur:
                            cur.execute("SET SESSION max_execution_time = %s", (spec.limits.query_ms,))
                            cur.execute("SELECT @@SESSION.max_execution_time")
                            timeout_meta["maxExecutionTimeMs"] = cur.fetchone()[0]
                            self.assertEqual(timeout_meta["maxExecutionTimeMs"], spec.limits.query_ms)
                    finally:
                        conn.close()
                t0 = time.perf_counter()
                with self.assertRaises(JudgeError) as t_err:
                    drv.execute(t_slot, spec, SLOW_SQL, threading.Event())
                uncancelled_ms = round((time.perf_counter() - t0) * 1000, 3)
                self.assertEqual(t_err.exception.code, "SQL_QUERY_TIMEOUT")
                self.assertEqual(t_err.exception.verdict, "TLE")
                tc0 = time.perf_counter()
                t_slot.cleanup()
                cleaned_t = True
                t_cleanup_ms = round((time.perf_counter() - tc0) * 1000, 3)
                self._assert_container_removed(t_slot.container_id)
                entry_info["timeoutControl"] = {
                    "code": t_err.exception.code,
                    "verdict": t_err.exception.verdict,
                    "wallMs": uncancelled_ms,
                    "cleanupMs": t_cleanup_ms,
                    "freshSlotAfterCancel": t_slot.container_id != slot.container_id,
                    **timeout_meta,
                }
            finally:
                if not cleaned_t:
                    t_slot.cleanup()

            # B3: execute_job cancellation during slot creation/provisioning.
            cancel_p = threading.Event()
            prov_out = {}
            p_spec, p_ds, p_query = job1_fixture(dialect)
            payload = make_job(p_spec, p_query, [p_ds], "submit")

            def run_job_cancel():
                prov_out["result"] = executor.execute_job(payload, self.config, cancel_p)

            th_p = threading.Thread(target=run_job_cancel)
            th_p.start()
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline and not cancel_p.is_set():
                if self.slot_root.exists() and any(p.is_dir() and (p / "manifest.json").exists() for p in self.slot_root.iterdir()):
                    cancel_p.set()
                    break
                time.sleep(0.005)
            self.assertTrue(cancel_p.is_set(), "execute_job never entered Slot creation window")
            th_p.join(timeout=45)
            self.assertFalse(th_p.is_alive(), "execute_job cancel during creation did not finish")
            pr = prov_out["result"]
            self.assertEqual(pr["verdict"], "SE")
            self.assertEqual(pr["reasonCode"], "CANCELED")
            self.assertEqual(pr["lifecycle"], "canceled")
            self.assertEqual(pr["completedDatasets"], 0)
            self.assertEqual(pr["passed"], 0)
            entry_info["provisionCancel"] = {
                "verdict": pr["verdict"],
                "reasonCode": pr["reasonCode"],
                "lifecycle": pr["lifecycle"],
                "completedDatasets": pr["completedDatasets"],
                "executorTimingMs": pr["timingMs"],
            }

            # B4: abandoned/lost-client manifest reclaimed by real reap_expired.
            orphan = Slot(self.config, dialect, "tc49r" + os.urandom(8).hex()[:22])
            orphan.__enter__()
            self._register_slot(orphan)
            orphan.manifest["expiresAt"] = time.time() - 1
            orphan._write_manifest()
            reap_result = reap_expired(self.config)
            self.assertEqual(reap_result, {"removed": 1, "quarantined": 0})
            self.assertFalse(orphan.path.exists())
            self._assert_container_removed(orphan.container_id)
            entry_info["reapExpired"] = reap_result

            # B5: fresh control job after all cancellations/timeouts -> zero cross-contamination.
            c_spec, c_ds, c_query = job1_fixture(dialect)
            control = executor.execute_job(make_job(c_spec, c_query, [c_ds], "submit"), self.config)
            self.assertEqual(control["verdict"], "AC")
            self.assertEqual(control["reasonCode"], "ACCEPTED")
            self.assertEqual(control["runtime"]["dialect"], dialect)
            self.assertEqual(len(control["publicFeedback"][0]["actual"]["rows"]), 2)
            control_rows = json.dumps(control["publicFeedback"][0]["actual"]["rows"])
            self.assertNotIn("job-two-", control_rows)
            entry_info["controlAfterCancel"] = self._executor_summary(control)

            # Pre-set cancel before execute_job must allocate zero slots.
            pre_cancel = threading.Event()
            pre_cancel.set()
            p2_spec, p2_ds, p2_q = job2_fixture(dialect)
            pre_res = executor.execute_job(make_job(p2_spec, p2_q, [p2_ds], "submit"), self.config, pre_cancel)
            self.assertEqual((pre_res["verdict"], pre_res["reasonCode"], pre_res["lifecycle"]), ("SE", "CANCELED", "canceled"))
            self.assertEqual(pre_res["completedDatasets"], 0)
            self.assertEqual(list(self.slot_root.iterdir()) if self.slot_root.exists() else [], [])
            entry_info["preSetCancel"] = self._executor_summary(pre_res)
            scenario_b[dialect] = entry_info

    def test_c_scenario_c_dialect_semantic_fixtures(self):
        scenario_c = self.evidence["scenarioC"]
        for dialect in ("postgresql", "mysql"):
            spec_txt, ds_txt = semantic_fixture(dialect)
            ds_txt = {**ds_txt, "seed": [
                "INSERT INTO items (id, label, val, amount) VALUES "
                "(1, 'Alpha', 7, 1.234567), (2, 'alpha', 5, 1.230000), "
                "(3, 'ALPHA', 5, 1.23), (4, 'Alpha', NULL, NULL), (5, NULL, 5, 2.500000)"
            ]}
            results = {}

            # End-to-end execute_job cases (policy + fresh Slot + driver + cleanup + comparator).
            cases_e2e = [
                ("coalesce_null", "SELECT COALESCE(label, 'N/A') AS label FROM items WHERE id = 5",
                 [{"name": "label", "type": "text", "nullable": True}], {"mode": "bag"}, [[wcell("text", "N/A")]], ds_txt,
                 "AC"),
                ("ifnull_native_idiom", "SELECT IFNULL(label, 'N/A') AS label FROM items WHERE id = 5",
                 [{"name": "label", "type": "text", "nullable": True}], {"mode": "bag"}, [[wcell("text", "N/A")]], ds_txt,
                 "AC" if dialect == "mysql" else "RE"),
                ("integer_div_slash", "SELECT val / 2 AS v FROM items WHERE id = 1",
                 [{"name": "v", "type": "integer", "nullable": True}], {"mode": "bag"}, [[wcell("integer", 3)]], ds_txt,
                 "AC" if dialect == "postgresql" else "WA"),
                ("integer_div_keyword", "SELECT val DIV 2 AS v FROM items WHERE id = 1",
                 [{"name": "v", "type": "integer", "nullable": True}], {"mode": "bag"}, [[wcell("integer", 3)]], ds_txt,
                 "AC" if dialect == "mysql" else "RE"),
            ]
            for name, sql, cols, comp, rows, base_ds, expected_verdict in cases_e2e:
                spec = {**spec_txt, "columns": cols, "comparison": comp}
                dataset = {**base_ds, "id": f"c-{name}", "expected": {"columns": cols, "rows": rows}}
                res = executor.execute_job(make_job(spec, sql, [dataset], "submit"), self.config)
                self.assertEqual(res["verdict"], expected_verdict, f"{dialect}/{name}: {res['verdict']}/{res['reasonCode']}")
                self.assertEqual(res["runtime"]["dialect"] if res.get("runtime") else dialect, dialect)
                results[name] = {
                    "pipeline": "executor.execute_job",
                    "verdict": res["verdict"],
                    "reasonCode": res["reasonCode"],
                    "expectedVerdict": expected_verdict,
                    "completedDatasets": res["completedDatasets"],
                    "executorTimingMs": res["timingMs"],
                    "serverVersion": (res.get("runtime") or {}).get("serverVersion"),
                    "dialectNotSwitched": True,
                }
            self.assertEqual(results["ifnull_native_idiom"]["reasonCode"], "ACCEPTED" if dialect == "mysql" else "SQL_FUNCTION_DIALECT_UNSUPPORTED")
            self.assertEqual(results["ifnull_native_idiom"]["verdict"], "AC" if dialect == "mysql" else "RE")
            self.assertEqual(results["integer_div_keyword"]["reasonCode"], "ACCEPTED" if dialect == "mysql" else "SQL_SYNTAX_ERROR")

            # Detailed driver + policy + comparator checks sharing one provisioned real slot.
            drv = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
            slot = Slot(self.config, dialect, "tc49c" + os.urandom(8).hex()[:22])
            cleaned = False
            try:
                slot.__enter__()
                self._register_slot(slot)
                parsed_base = SqlSpec.parse({**spec_txt, "columns": [{"name": "val", "type": "integer", "nullable": True}]})
                ds_parsed = {"schema": ds_txt["schema"], "seed": ds_txt["seed"]}
                runtime = drv.provision(slot, parsed_base, ds_parsed, threading.Event())
                collation_info = {"serverVersion": runtime["serverVersion"]}

                def run_cmp(label_name, sql, columns, comp_dict, expected_rows):
                    validate_sql(sql, dialect, ("items",), parsed_base.limits)
                    exec_spec = SqlSpec.parse({**spec_txt, "columns": columns, "comparison": comp_dict})
                    actual = drv.execute(slot, exec_spec, sql, threading.Event())
                    expected_table = parse_table({"columns": columns, "rows": expected_rows}, exec_spec.limits, oracle=True)
                    cmp_res = compare(expected_table, actual, exec_spec.comparison, exec_spec.limits)
                    results[label_name] = {
                        "pipeline": "validate_sql + driver.execute + comparator.compare (shared provisioned slot)",
                        "equal": cmp_res.equal,
                        "reasonCode": cmp_res.reason_code,
                        "rowCount": len(actual.rows),
                        "observedSample": actual.preview(exec_spec.limits)["rows"],
                    }
                    return cmp_res, actual, exec_spec

                cmp_dup, _, _ = run_cmp(
                    "duplicate_and_null_bag", "SELECT val FROM items",
                    [{"name": "val", "type": "integer", "nullable": True}], {"mode": "bag"},
                    [[wcell("integer", 7)], [wcell("integer", 5)], [wcell("integer", 5)], [wcell("integer", 5)], [wcell("null")]],
                )
                self.assertTrue(cmp_dup.equal)
                cmp_distinct, _, _ = run_cmp(
                    "duplicate_distinct_multiplicity_loss", "SELECT DISTINCT val FROM items",
                    [{"name": "val", "type": "integer", "nullable": True}], {"mode": "bag"},
                    [[wcell("integer", 7)], [wcell("integer", 5)], [wcell("integer", 5)], [wcell("integer", 5)], [wcell("null")]],
                )
                self.assertFalse(cmp_distinct.equal)
                self.assertEqual(cmp_distinct.reason_code, "ROW_COUNT_MISMATCH")

                cmp_case, _, _ = run_cmp(
                    "case_sensitive_equality", "SELECT label FROM items WHERE label = 'Alpha'",
                    [{"name": "label", "type": "text", "nullable": True}], {"mode": "bag"},
                    [[wcell("text", "Alpha")], [wcell("text", "Alpha")]],
                )
                self.assertTrue(cmp_case.equal)

                order_expected = (
                    [[wcell("text", x)] for x in ("alpha", "Alpha", "Alpha", "ALPHA")]
                    if dialect == "postgresql"
                    else [[wcell("text", x)] for x in ("ALPHA", "Alpha", "Alpha", "alpha")]
                )
                cmp_order, _, _ = run_cmp(
                    "collation_order_by_label", "SELECT label FROM items WHERE label IS NOT NULL ORDER BY label",
                    [{"name": "label", "type": "text", "nullable": True}], {"mode": "ordered"},
                    order_expected,
                )
                self.assertTrue(cmp_order.equal)
                wrong_order = (
                    [[wcell("text", x)] for x in ("ALPHA", "Alpha", "Alpha", "alpha")]
                    if dialect == "postgresql"
                    else [[wcell("text", x)] for x in ("alpha", "Alpha", "Alpha", "ALPHA")]
                )
                cmp_wrong_order, _, _ = run_cmp(
                    "cross_dialect_collation_order_rejected", "SELECT label FROM items WHERE label IS NOT NULL ORDER BY label",
                    [{"name": "label", "type": "text", "nullable": True}], {"mode": "ordered"},
                    wrong_order,
                )
                self.assertFalse(cmp_wrong_order.equal)

                admin = self._connect_retry(drv, dialect, slot)
                try:
                    if dialect == "postgresql":
                        collation_info["pgDatabaseCollate"] = admin.execute("SELECT datcollate FROM pg_database WHERE datname='codenavi'").fetchone()[0]
                    else:
                        with admin.cursor() as cur:
                            cur.execute("SELECT collation_name FROM information_schema.columns WHERE table_schema='codenavi' AND table_name='items' AND column_name='label'")
                            collation_info["mysqlColumnCollation"] = cur.fetchone()[0]
                finally:
                    admin.close()

                cmp_dec, _, _ = run_cmp(
                    "decimal_scale_equivalence_and_null", "SELECT amount FROM items WHERE id BETWEEN 2 AND 4",
                    [{"name": "amount", "type": "decimal", "nullable": True}], {"mode": "bag"},
                    [[wcell("decimal", "1.23")], [wcell("decimal", "1.230000")], [wcell("null")]],
                )
                self.assertTrue(cmp_dec.equal)

                cmp_round, _, _ = run_cmp(
                    "decimal_rounding_ignores_float_tolerance", "SELECT CAST(amount AS DECIMAL(20,2)) AS amount FROM items WHERE id = 1",
                    [{"name": "amount", "type": "decimal", "nullable": True}], {"mode": "bag", "absoluteTolerance": "0.01"},
                    [[wcell("decimal", "1.234567")]],
                )
                self.assertFalse(cmp_round.equal)
                self.assertEqual(cmp_round.reason_code, "RESULT_MISMATCH")
                results["collationMetadata"] = collation_info
            finally:
                if not cleaned:
                    slot.cleanup()
            scenario_c[dialect] = results

    def test_z_docker_hygiene_no_leaks_and_preexisting_untouched(self):
        # Give monitor one interval to observe any late docker state, then verify.
        time.sleep(0.3)
        all_now = self._container_map(all_containers=True)
        running_now = self._container_map(all_containers=False)
        owned_remaining = [cid for cid in self.owned_container_ids if cid in all_now]
        self.assertEqual(owned_remaining, [], f"owned slot containers still present: {owned_remaining}")
        for cid, name in self.baseline_all.items():
            self.assertIn(cid, all_now, f"pre-existing container disappeared: {name}")
            self.assertEqual(all_now[cid], name)
        # Every container that was running at baseline must still be running.
        for cid in self.baseline_running:
            self.assertIn(cid, running_now, f"pre-existing running container stopped: {self.baseline_running[cid]}")
        # Slot data dirs are tmpfs-only: verify our owned containers never used Docker volumes.
        # Global volume set is shared with other sessions, so report external growth separately.
        self.assertNotIn("volume", self.owned_mount_types, "slot container used a persistent Docker volume")
        volumes_now = set(filter(None, run_docker(["volume", "ls", "-q"]).stdout.splitlines()))
        external_new_volumes = volumes_now - self.baseline_volumes
        leftovers = list(self.slot_root.iterdir()) if self.slot_root.exists() else []
        self.assertEqual(leftovers, [], f"slot root still has entries: {leftovers}")
        self.assertEqual(self.tear_down_recovered_leftovers, 0, "tearDown safety net had to clean leaked resources")

        self.evidence["hygiene"] = {
            "tearDownSafetyNetRecoveries": self.tear_down_recovered_leftovers,
            "ownedContainerMountTypes": sorted(self.owned_mount_types),
            "externalNewVolumesFromConcurrentSessions": len(external_new_volumes),
            "createdSlotContainerIdsObserved": len(self.owned_container_ids),
            "createdSlotContainersRemaining": len(owned_remaining),
            "baselineAllContainerCount": len(self.baseline_all),
            "currentAllContainerCount": len(all_now),
            "baselineRunningContainerCount": len(self.baseline_running),
            "preExistingRunningStillRunning": sum(1 for cid in self.baseline_running if cid in running_now),
            "preExistingContainersMissing": sum(1 for cid in self.baseline_all if cid not in all_now),
            "newVolumesRemaining": len(volumes_now - self.baseline_volumes),
            "slotRootEntriesRemaining": len(leftovers),
            "ownedContainerNames": sorted(self.owned_container_names),
            "preExistingContainerNames": sorted(self.baseline_all.values()),
        }


if __name__ == "__main__":
    unittest.main()

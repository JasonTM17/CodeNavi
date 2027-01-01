"""Regression tests for TC-49 follow-up SQL worker defects (brief 4 fixes).

Part A runs unconditionally without Docker (``npm run test:sql``).
Part B opts in via ``CODENAVI_SQL_FIX_DOCKER=1`` on real pinned engine slots.
"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import pymysql
import psycopg

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Limits, SqlSpec
from codenavi_sql.execution import executor
from codenavi_sql.execution.drivers import common, mysql as mysql_driver, postgresql as pg_driver
from codenavi_sql.execution.policy import validate_sql
from codenavi_sql.execution.slots import Slot, SlotConfig
import codenavi_sql.execution.slots as slots_module

_SUPPORT = ROOT / "tests" / "support"
if str(_SUPPORT) not in sys.path:
    sys.path.insert(0, str(_SUPPORT))

from docker_image_lock import locked_image_ref

# Derived from infra/docker/images.lock.json (never re-typed here).
PINNED_IMAGES = {
    "postgresql": locked_image_ref("CODENAVI_SQL_SANDBOX_PG_IMAGE"),
    "mysql": locked_image_ref("CODENAVI_SQL_SANDBOX_MYSQL_IMAGE"),
}

COLUMNS = [{"name": "label", "type": "text", "nullable": True}]
ITEMS_SCHEMA = "CREATE TABLE items (id INT PRIMARY KEY, label VARCHAR(32))"
ITEMS_SEED = "INSERT INTO items (id, label) VALUES (1, 'one'), (2, NULL)"


def _items_spec(dialect: str, columns: list[dict] | None = None, query_ms: int = 2000) -> dict:
    return {
        "dialect": dialect,
        "tables": ["items"],
        "columns": columns or COLUMNS,
        "comparison": {"mode": "bag"},
        "limits": {"query_ms": query_ms},
    }


def _items_dataset(dataset_id: str, visibility: str = "public", rows: list[list[dict]] | None = None) -> dict:
    return {
        "id": dataset_id,
        "visibility": visibility,
        "schema": [ITEMS_SCHEMA],
        "seed": [ITEMS_SEED],
        "expected": {"columns": COLUMNS, "rows": rows if rows is not None else [[{"type": "text", "value": "one"}], [{"type": "null"}]]},
    }


def _slot_container_ids() -> set[str]:
    out = subprocess.run(
        ["docker", "ps", "-aq", "--filter", "label=io.codenavi.managed=sql-slot"],
        text=True, capture_output=True, timeout=15, check=True,
    )
    return {line.strip() for line in out.stdout.splitlines() if line.strip()}


class SqlDefectPureRegressionTests(unittest.TestCase):
    """Pure unit regressions: must all run (0 skipped) in default discovery."""

    def test_ifnull_rejected_early_on_pg_allowed_on_mysql(self):
        sql = "SELECT IFNULL(label, 'N/A') AS label FROM items"
        with self.assertRaises(JudgeError) as caught:
            validate_sql(sql, "postgresql", ("items",), Limits())
        self.assertEqual(caught.exception.code, "SQL_FUNCTION_DIALECT_UNSUPPORTED")
        self.assertEqual(caught.exception.verdict, "RE")

        self.assertIn("nodeCount", validate_sql(sql, "mysql", ("items",), Limits()))
        for dialect in ("postgresql", "mysql"):
            self.assertIn("nodeCount", validate_sql("SELECT COALESCE(label, 'N/A') AS label FROM items", dialect, ("items",), Limits()))
        # String literal and quoted identifier mentioning IFNULL are not function calls.
        self.assertIn("nodeCount", validate_sql("SELECT 'IFNULL(label)' AS label FROM items", "postgresql", ("items",), Limits()))
        self.assertIn("nodeCount", validate_sql('SELECT "IFNULL" FROM items', "postgresql", ("items",), Limits()))
        with self.assertRaises(JudgeError) as mixed_case:
            validate_sql("SELECT IfNuLl(label, 'x') FROM items", "postgresql", ("items",), Limits())
        self.assertEqual(mixed_case.exception.code, "SQL_FUNCTION_DIALECT_UNSUPPORTED")
        self.assertEqual(mixed_case.exception.verdict, "RE")

    def test_guarded_timeout_code_defaults_and_provision_override(self):
        class FakeSlot:
            def __init__(self) -> None:
                self.terminated = 0

            def terminate(self) -> None:
                self.terminated += 1

        slot_default = FakeSlot()
        with self.assertRaises(JudgeError) as query_timeout:
            common.guarded(lambda: time.sleep(0.5), slot_default, threading.Event(), 100)
        self.assertEqual(query_timeout.exception.code, "SQL_QUERY_TIMEOUT")
        self.assertEqual(query_timeout.exception.verdict, "TLE")
        self.assertEqual(slot_default.terminated, 1)

        slot_fixture = FakeSlot()
        with self.assertRaises(JudgeError) as fixture_timeout:
            common.guarded(
                lambda: time.sleep(0.5), slot_fixture, threading.Event(), 100,
                timeout_code="FIXTURE_PREPARATION_TIMEOUT",
            )
        self.assertEqual(fixture_timeout.exception.code, "FIXTURE_PREPARATION_TIMEOUT")
        self.assertEqual(fixture_timeout.exception.verdict, "SE")
        self.assertEqual(slot_fixture.terminated, 1)

        slot_fast = FakeSlot()
        result = common.guarded(lambda: (time.sleep(0.01), "done")[1], slot_fast, threading.Event(), 500)
        self.assertEqual(result, "done")
        self.assertEqual(slot_fast.terminated, 0)

    def test_timing_ms_records_failed_query_and_cleanup_with_fake_driver_and_slot(self):
        columns = [{"name": "value", "type": "integer", "nullable": True}]
        spec = {"dialect": "postgresql", "tables": ["numbers"], "columns": columns, "comparison": {"mode": "bag"}, "limits": {}}
        dataset = {
            "id": "d1",
            "visibility": "hidden",
            "schema": ["CREATE TABLE numbers (value BIGINT)"],
            "seed": ["INSERT INTO numbers(value) VALUES (1)"],
            "expected": {"columns": columns, "rows": [[{"type": "integer", "value": "1"}]]},
        }
        payload = make_job(spec, "SELECT value FROM numbers", [dataset], "submit")
        config = SlotConfig(Path(tempfile.gettempdir()) / "unused-sql-defect-unit", {"postgresql": PINNED_IMAGES["postgresql"], "mysql": ""})

        class FakeSlot:
            def __init__(self, *_args) -> None:
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                time.sleep(0.015)
                return None

        failing_query_driver = type("FakeDriver", (), {})()
        failing_query_driver.provision = lambda *_a: (time.sleep(0.005), {"dialect": "postgresql"})[1]
        def raise_query(*_a):
            time.sleep(0.02)
            raise JudgeError("SQL_SYNTAX_ERROR", "RE")
        failing_query_driver.execute = raise_query

        with (
            patch.object(executor, "validate_sql", return_value={"nodeCount": 5}),
            patch.object(executor.importlib, "import_module", return_value=failing_query_driver),
            patch.object(executor, "Slot", FakeSlot),
        ):
            result = executor.execute_job(payload, config)
        self.assertEqual(result["verdict"], "RE")
        self.assertEqual(result["reasonCode"], "SQL_SYNTAX_ERROR")
        self.assertIn("cleanup", result["timingMs"])
        self.assertGreaterEqual(result["timingMs"]["query"], 10)
        self.assertGreaterEqual(result["timingMs"]["cleanup"], 10)
        self.assertGreaterEqual(result["timingMs"]["total"], result["timingMs"]["query"])
        self.assertEqual(result["timeMs"], result["timingMs"]["query"])

        failing_provision_driver = type("FakeProvisionDriver", (), {})()
        def raise_provision(*_a):
            time.sleep(0.02)
            raise JudgeError("FIXTURE_PREPARATION_TIMEOUT", "SE")
        failing_provision_driver.provision = raise_provision
        failing_provision_driver.execute = lambda *_a: self.fail("execute must not run when provision fails")

        with (
            patch.object(executor, "validate_sql", return_value={"nodeCount": 5}),
            patch.object(executor.importlib, "import_module", return_value=failing_provision_driver),
            patch.object(executor, "Slot", FakeSlot),
        ):
            result2 = executor.execute_job(payload, config)
        self.assertEqual(result2["verdict"], "SE", repr(result2))
        self.assertEqual(result2["reasonCode"], "FIXTURE_PREPARATION_TIMEOUT", repr(result2))
        self.assertGreaterEqual(result2["timingMs"]["prepare"], 10, repr(result2["timingMs"]))
        self.assertEqual(result2["timingMs"]["query"], 0)
        self.assertIn("cleanup", result2["timingMs"])
        self.assertGreaterEqual(result2["timingMs"]["cleanup"], 10)

    def test_slot_tmpfs_arg_uses_config_tmpfs_bytes(self):
        root = Path(tempfile.gettempdir()) / "unused-slot-tmpfs-unit"
        default_cfg = SlotConfig(root, dict(PINNED_IMAGES))
        self.assertEqual(default_cfg.tmpfs_bytes, 64 * 1024 * 1024)
        small_cfg = SlotConfig(root, dict(PINNED_IMAGES), tmpfs_bytes=16 * 1024 * 1024)
        self.assertEqual(small_cfg.tmpfs_bytes, 16 * 1024 * 1024)

        default_args = slots_module._base_create_args(default_cfg, "mysql", "a" * 32, "/tmp/sock", "/tmp/init")
        small_args = slots_module._base_create_args(small_cfg, "mysql", "a" * 32, "/tmp/sock", "/tmp/init")
        self.assertIn("/tmp:rw,noexec,nosuid,size=67108864,mode=1777", default_args)
        self.assertIn("/tmp:rw,noexec,nosuid,size=16777216,mode=1777", small_args)
        self.assertNotIn("/tmp:rw,noexec,nosuid,size=67108864,mode=1777", small_args)
        for flag in ("--read-only", "--cap-drop", "ALL", "no-new-privileges", "nofile=256:256"):
            self.assertIn(flag, small_args)

    def test_mysql_and_pg_system_resource_errors_map_to_se_unit(self):
        spec = SqlSpec.parse(_items_spec("mysql"))
        for raw_exc, expected_code in (
            (pymysql.MySQLError(28, "No space left on device"), "SQL_DISK_SPACE_EXHAUSTED"),
            (pymysql.MySQLError(24, "Too many open files"), "SQL_FILE_DESCRIPTOR_LIMIT"),
            (pymysql.MySQLError(3, "Error writing file '/tmp/MYfd=146' (OS errno 28 - No space left on device)"), "SQL_DISK_SPACE_EXHAUSTED"),
            (pymysql.MySQLError(1, "Can't create/write to file '/tmp/x' (OS errno 24 - Too many open files)"), "SQL_FILE_DESCRIPTOR_LIMIT"),
        ):
            fake_slot = type("FakeMysqlSlot", (), {"tcp_port": 12345, "candidate_password": "pw", "was_oom_killed": lambda self: False})()
            with (
                patch.object(mysql_driver, "guarded", side_effect=raw_exc),
            ):
                with self.assertRaises(JudgeError) as caught:
                    mysql_driver.execute(fake_slot, spec, "SELECT label FROM items", threading.Event())
            self.assertEqual(caught.exception.code, expected_code)
            self.assertEqual(caught.exception.verdict, "SE")
            self.assertNotIn("/tmp", str(caught.exception))

        pg_spec = SqlSpec.parse(_items_spec("postgresql"))
        fake_pg_slot = type("FakePgSlot", (), {"was_oom_killed": lambda self: False})()
        with patch.object(pg_driver, "guarded", side_effect=psycopg.errors.DiskFull("disk full")):
            with self.assertRaises(JudgeError) as pg_caught:
                pg_driver.execute(fake_pg_slot, pg_spec, "SELECT label FROM items", threading.Event())
        self.assertEqual(pg_caught.exception.code, "SQL_DISK_SPACE_EXHAUSTED")
        self.assertEqual(pg_caught.exception.verdict, "SE")

    def test_execute_job_rejects_empty_or_malformed_runtime_image_digest(self):
        columns = [{"name": "value", "type": "integer", "nullable": True}]
        spec = {"dialect": "postgresql", "tables": ["numbers"], "columns": columns, "comparison": {"mode": "bag"}, "limits": {}}
        dataset = {
            "id": "d1",
            "visibility": "hidden",
            "schema": ["CREATE TABLE numbers (value BIGINT)"],
            "seed": ["INSERT INTO numbers(value) VALUES (1)"],
            "expected": {"columns": columns, "rows": [[{"type": "integer", "value": "1"}]]},
        }
        config = SlotConfig(Path(tempfile.gettempdir()) / "unused-digest-unit", {"postgresql": PINNED_IMAGES["postgresql"], "mysql": ""})
        for bad_digest in ("", "sha256:short", "not-a-digest"):
            payload = make_job(spec, "SELECT value FROM numbers", [dataset], "submit")
            payload["runtimeImageDigest"] = bad_digest
            result = executor.execute_job(payload, config)
            self.assertEqual(result["verdict"], "SE")
            self.assertEqual(result["reasonCode"], "RUNTIME_DIGEST_MISMATCH")

    def test_deadline_timer_does_not_overwrite_finalized_ac_verdict(self):
        from codenavi_sql.contracts.codec import parse_table

        columns = [{"name": "value", "type": "integer", "nullable": True}]
        spec = {"dialect": "postgresql", "tables": ["numbers"], "columns": columns, "comparison": {"mode": "bag"}, "limits": {"total_ms": 50}}
        dataset = {
            "id": "d1",
            "visibility": "hidden",
            "schema": ["CREATE TABLE numbers (value BIGINT)"],
            "seed": ["INSERT INTO numbers(value) VALUES (1)"],
            "expected": {"columns": columns, "rows": [[{"type": "integer", "value": "1"}]]},
        }
        payload = make_job(spec, "SELECT value FROM numbers", [dataset], "submit")
        config = SlotConfig(Path(tempfile.gettempdir()) / "unused-deadline-unit", {"postgresql": PINNED_IMAGES["postgresql"], "mysql": ""})

        class FakeSlot:
            def __init__(self, *_args) -> None:
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

        fake_driver = type("FakeDriver", (), {})()
        fake_driver.provision = lambda *_a: {"dialect": "postgresql"}
        fake_driver.execute = lambda *_a: parse_table(dataset["expected"], Limits(), oracle=True)

        class FiringTimer:
            def __init__(self, _interval, fn):
                self._fn = fn
                self.daemon = False

            def start(self):
                pass

            def cancel(self):
                # Simulate timer callback racing right as execution finishes.
                self._fn()

        with (
            patch.object(executor, "validate_sql", return_value={"nodeCount": 5}),
            patch.object(executor.importlib, "import_module", return_value=fake_driver),
            patch.object(executor, "Slot", FakeSlot),
            patch.object(executor.threading, "Timer", FiringTimer),
        ):
            result = executor.execute_job(payload, config)
        self.assertEqual(result["verdict"], "AC")
        self.assertEqual(result["reasonCode"], "ACCEPTED")

    def test_readonly_guard_cleanup_terminates_active_readers_before_drop(self):
        from codenavi_sql.execution.readonly_guard import ReadonlyGuard, ReadonlyTarget

        class RecordingCursor:
            def __init__(self, log, responses):
                self.log = log
                self.responses = list(responses)

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, query, params=None):
                self.log.append(str(query))

            def fetchone(self):
                return self.responses.pop(0)

            def fetchall(self):
                return [(42,)]

        class RecordingConn:
            def __init__(self, log, responses):
                self.log = log
                self.responses = responses

            def cursor(self):
                return RecordingCursor(self.log, self.responses)

            def close(self):
                pass

        pg_log = []
        pg_guard = ReadonlyGuard(ReadonlyTarget("postgresql", "127.0.0.1", 5432, "admin", "pw", "codenavi"), "job-pg")
        with patch.object(pg_guard, "_admin_connection", return_value=RecordingConn(pg_log, [(True,), (True,)])):
            res = pg_guard.cleanup()
        self.assertEqual(res, {"roleRemoved": True, "schemaRemoved": True})
        term_idx = next(i for i, q in enumerate(pg_log) if "pg_terminate_backend" in q)
        drop_idx = next(i for i, q in enumerate(pg_log) if "DROP ROLE" in q)
        self.assertLess(term_idx, drop_idx)

        mysql_log = []
        mysql_guard = ReadonlyGuard(ReadonlyTarget("mysql", "127.0.0.1", 3306, "admin", "pw", "codenavi"), "job-my")
        with patch.object(mysql_guard, "_admin_connection", return_value=RecordingConn(mysql_log, [(1,), (1,)])):
            res_my = mysql_guard.cleanup()
        self.assertEqual(res_my, {"roleRemoved": True, "schemaRemoved": True})
        kill_indices = [i for i, q in enumerate(mysql_log) if q.startswith("KILL 42")]
        drop_user_idx = next(i for i, q in enumerate(mysql_log) if "DROP USER" in q)
        drop_db_idx = next(i for i, q in enumerate(mysql_log) if "DROP DATABASE" in q)
        self.assertEqual(len(kill_indices), 2)
        self.assertLess(kill_indices[0], drop_user_idx)
        self.assertLess(kill_indices[1], drop_db_idx)


@unittest.skipUnless(os.environ.get("CODENAVI_SQL_FIX_DOCKER") == "1", "SQL defect fix real Docker opt-in (CODENAVI_SQL_FIX_DOCKER=1)")
class SqlDefectDockerIntegrationTests(unittest.TestCase):
    """Real engine regressions on disposable slots (cleaned via context manager)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="codenavi-sql-fix-test-")
        cls.slot_root = (Path(cls.tmp.name) / "slots").resolve()
        cls.config = SlotConfig(cls.slot_root, dict(PINNED_IMAGES))
        cls.baseline_slots = _slot_container_ids()
        from codenavi_sql.execution.policy import warm_parser
        warm_parser()

    @classmethod
    def tearDownClass(cls):
        # Only reclaim containers created after our baseline that mount our private slot_root.
        for cid in sorted(_slot_container_ids() - cls.baseline_slots):
            out = subprocess.run(
                ["docker", "inspect", "--format", "{{json .Mounts}}", cid],
                text=True, capture_output=True, timeout=15,
            )
            if out.returncode == 0 and str(cls.slot_root).replace("/", "\\").lower() in out.stdout.replace("/", "\\").lower():
                subprocess.run(["docker", "rm", "--force", "--volumes", cid], capture_output=True, timeout=20)
        cls.tmp.cleanup()

    def test_mysql_tmpfs_exhaustion_maps_to_se_not_re(self):
        cfg = SlotConfig(self.slot_root, dict(PINNED_IMAGES), tmpfs_bytes=16 * 1024 * 1024)
        columns = [{"name": "value", "type": "integer", "nullable": True}]
        spec = SqlSpec.parse({
            "dialect": "mysql", "tables": ["numbers"], "columns": columns,
            "comparison": {"mode": "bag"}, "limits": {"query_ms": 2000},
        })
        dataset = {
            "schema": ["CREATE TABLE numbers (value BIGINT)"],
            "seed": ["INSERT INTO numbers (value) VALUES " + ",".join(f"({i})" for i in range(300))],
        }
        source = (
            "SELECT COUNT(*) AS value FROM numbers a CROSS JOIN numbers b "
            "CROSS JOIN numbers c CROSS JOIN numbers d "
            "WHERE a.value + b.value >= 0 AND (SELECT COUNT(*) FROM numbers e WHERE e.value <= d.value) >= 0"
        )
        with Slot(cfg, "mysql", "fixtmpfs" + os.urandom(9).hex()) as slot:
            mysql_driver.provision(slot, spec, dataset, threading.Event())
            t0 = time.monotonic()
            with self.assertRaises(JudgeError) as caught:
                mysql_driver.execute(slot, spec, source, threading.Event())
            elapsed_ms = (time.monotonic() - t0) * 1000
        self.assertEqual(caught.exception.verdict, "SE")
        self.assertNotEqual(caught.exception.verdict, "RE")
        self.assertEqual(caught.exception.code, "SQL_DISK_SPACE_EXHAUSTED")
        self.assertLess(elapsed_ms, 8000)

    def test_pg_ifnull_rejected_before_slot_creation(self):
        spec = _items_spec("postgresql")
        dataset = _items_dataset("pg-ifnull-pub", "public", [[{"type": "text", "value": "N/A"}], [{"type": "text", "value": "one"}]])
        # Order-agnostic bag oracle must list sorted-independent expected bag; use id=2 single row for exactness.
        dataset["seed"] = [ITEMS_SEED]
        payload = make_job(spec, "SELECT IFNULL(label, 'N/A') AS label FROM items WHERE id = 2", [dataset], "run")
        before_containers = _slot_container_ids()
        slot_calls = []
        real_slot = executor.Slot

        def spy_slot(*args, **kwargs):
            slot_calls.append((args, kwargs))
            return real_slot(*args, **kwargs)

        with patch.object(executor, "Slot", spy_slot):
            result = executor.execute_job(payload, self.config)
        self.assertEqual(result["verdict"], "RE")
        self.assertEqual(result["reasonCode"], "SQL_FUNCTION_DIALECT_UNSUPPORTED")
        self.assertEqual(result["completedDatasets"], 0)
        self.assertEqual(result["timingMs"]["prepare"], 0)
        self.assertEqual(slot_calls, [])
        self.assertEqual(_slot_container_ids(), before_containers)

    def test_coalesce_pg_and_ifnull_mysql_still_accepted(self):
        expected = [[{"type": "text", "value": "N/A"}]]
        for dialect, func in (("postgresql", "COALESCE"), ("mysql", "IFNULL")):
            spec = _items_spec(dialect)
            dataset = _items_dataset(f"ok-{dialect}", "public", expected)
            payload = make_job(spec, f"SELECT {func}(label, 'N/A') AS label FROM items WHERE id = 2", [dataset], "run")
            result = executor.execute_job(payload, self.config)
            self.assertEqual((result["verdict"], result["reasonCode"]), ("AC", "ACCEPTED"), f"{dialect}: {result}")


if __name__ == "__main__":
    unittest.main()

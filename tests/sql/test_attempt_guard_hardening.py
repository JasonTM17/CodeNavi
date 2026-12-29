"""Unit regressions for P06 SQL worker hardening (WRK-SQL-01..04)."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

import pymysql
import psycopg

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

from codenavi_sql.contracts.errors import ConfigurationError, JudgeError, OutputLimit
from codenavi_sql.contracts.payload import Limits, SqlSpec
from codenavi_sql.execution.drivers import mysql as mysql_driver, postgresql as pg_driver
from codenavi_sql.execution.policy import _inspect
from codenavi_sql.execution.readonly_guard import ReadonlyGuard, ReadonlyTarget
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.transport.attempt_guard import (
    MAX_ACTIVE_CANCEL_HOOKS,
    AttemptGuard,
    AttemptResourceCaps,
    active_backend_id,
    cancel_db_query,
    enforce_row_and_memory_caps,
    verify_slot_safety,
)

PINNED_PG = "postgres:17@sha256:" + "a" * 64


class AttemptGuardHardeningTests(unittest.TestCase):
    def test_cancel_db_query_uses_pg_cancel_backend_and_kill_query(self):
        executed = []

        class FakeCursor:
            def __init__(self, row=(True,)):
                self._row = row

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, sql, params=None):
                executed.append((sql, params))

            def fetchone(self):
                return self._row

        class FakeConn:
            def __init__(self, row=(True,)):
                self._row = row

            def cursor(self):
                return FakeCursor(self._row)

        self.assertTrue(cancel_db_query("postgresql", FakeConn((True,)), 4242))
        self.assertEqual(executed[-1], ("SELECT pg_cancel_backend(%s)", (4242,)))

        self.assertTrue(cancel_db_query("mysql", FakeConn(), 9001))
        self.assertEqual(executed[-1], ("KILL QUERY 9001", None))

        self.assertEqual(active_backend_id("postgresql", FakeConn((77,))), 77)
        self.assertEqual(executed[-1], ("SELECT pg_backend_pid()", None))
        self.assertEqual(active_backend_id("mysql", FakeConn((88,))), 88)
        self.assertEqual(executed[-1], ("SELECT CONNECTION_ID()", None))

        for bad_id in (0, -1, "42; DROP TABLE users", True):
            with self.assertRaises(ConfigurationError):
                cancel_db_query("postgresql", FakeConn(), bad_id)  # type: ignore[arg-type]
            with self.assertRaises(ConfigurationError):
                cancel_db_query("mysql", FakeConn(), bad_id)  # type: ignore[arg-type]

        class GoneMysqlCursor:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, *_args):
                raise pymysql.MySQLError(1094, "Unknown thread id: 9001")

        class GoneMysqlConn:
            def cursor(self):
                return GoneMysqlCursor()

        self.assertFalse(cancel_db_query("mysql", GoneMysqlConn(), 9001))

    def test_enforce_row_and_memory_caps_blocks_ole_and_mle(self):
        caps = AttemptResourceCaps(max_rows=10, max_bytes=1024, max_memory_bytes=512 * 1024 * 1024)
        enforce_row_and_memory_caps(10, 1024, caps, peak_memory_bytes=256 * 1024 * 1024)

        with self.assertRaises(OutputLimit) as row_err:
            enforce_row_and_memory_caps(11, 100, caps)
        self.assertEqual(row_err.exception.code, "SQL_ROW_QUOTA_EXCEEDED")
        self.assertEqual(row_err.exception.verdict, "OLE")

        with self.assertRaises(OutputLimit) as byte_err:
            enforce_row_and_memory_caps(1, 1025, caps)
        self.assertEqual(byte_err.exception.code, "SQL_READ_BYTE_QUOTA_EXCEEDED")
        self.assertEqual(byte_err.exception.verdict, "OLE")

        with self.assertRaises(JudgeError) as mem_err:
            enforce_row_and_memory_caps(1, 10, caps, peak_memory_bytes=caps.max_memory_bytes + 1)
        self.assertEqual(mem_err.exception.code, "SQL_MEMORY_LIMIT")
        self.assertEqual(mem_err.exception.verdict, "MLE")

        with self.assertRaises(JudgeError) as oom_err:
            enforce_row_and_memory_caps(1, 10, caps, oom_killed=True)
        self.assertEqual(oom_err.exception.code, "SQL_MEMORY_LIMIT")
        self.assertEqual(oom_err.exception.verdict, "MLE")

    def test_attempt_guard_cancel_hooks_are_bounded_and_trigger(self):
        with patch.dict(os.environ, {"CODENAVI_SQL_REDIS_PORT": ""}):
            guard = AttemptGuard()
        try:
            triggered = threading.Event()
            guard.register_cancel("k-active", triggered.set)
            self.assertTrue(guard.cancel("k-active"))
            self.assertTrue(triggered.is_set())
            guard.unregister_cancel("k-active")
            self.assertFalse(guard.cancel("k-active"))

            for idx in range(MAX_ACTIVE_CANCEL_HOOKS + 10):
                guard.register_cancel(f"k-{idx}", lambda: None)
            self.assertLessEqual(len(guard._cancel_hooks), MAX_ACTIVE_CANCEL_HOOKS)
        finally:
            guard.close()

    def test_verify_slot_safety_enforces_seccomp_and_root_hygiene(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            info = dict(OSType="linux", MemoryLimit=True, PidsLimit=True, CPUCfsQuota=True, SecurityOptions=["name=seccomp"])
            metadata = dict(RepoDigests=[PINNED_PG], Id="img-1")

            def probe(_cfg, args, **_kw):
                return type("Res", (), {"stdout": json.dumps(info if args[0] == "info" else [metadata])})()

            cfg = SlotConfig(root, {"postgresql": PINNED_PG})
            with patch("codenavi_sql.execution.slots._docker", side_effect=probe):
                self.assertTrue(verify_slot_safety(cfg, "postgresql", strict=True)["available"])
                info["SecurityOptions"] = ["name=seccomp,profile=unconfined"]
                with self.assertRaises(ConfigurationError) as sec_err:
                    verify_slot_safety(cfg, "postgresql", strict=True)
                self.assertEqual(sec_err.exception.code, "SECCOMP_REQUIRED")

        rel_cfg = SlotConfig(Path("relative/slots"), {"postgresql": PINNED_PG})
        with self.assertRaises(ConfigurationError) as root_err:
            verify_slot_safety(rel_cfg, "postgresql", strict=True)
        self.assertEqual(root_err.exception.code, "INVALID_SLOT_ROOT")


class ReadonlyEscapeAndSessionHardeningTests(unittest.TestCase):
    def test_policy_blocks_ddl_dml_copy_and_extension_escapes(self):
        escapes = {
            "postgresql": [
                "COPY orders TO STDOUT",
                "COPY orders FROM '/etc/passwd'",
                "COPY (SELECT 1) TO PROGRAM 'id'",
                "CREATE EXTENSION pgcrypto",
                "DO $$ BEGIN PERFORM 1; END $$",
                "INSERT INTO orders VALUES (1)",
                "UPDATE orders SET id = 2",
                "DELETE FROM orders",
                "DROP TABLE orders",
                "SELECT * FROM pg_read_file('/etc/passwd')",
            ],
            "mysql": [
                "LOAD DATA INFILE '/etc/passwd' INTO TABLE orders",
                "SELECT 1 INTO OUTFILE '/tmp/pwn.txt'",
                "SELECT * FROM orders INTO DUMPFILE '/tmp/pwn.bin'",
                "INSTALL PLUGIN evil SONAME 'evil.so'",
                "INSERT INTO orders VALUES (1)",
                "UPDATE orders SET id = 2",
                "DELETE FROM orders",
                "DROP TABLE orders",
                "SELECT LOAD_FILE('/etc/passwd')",
            ],
        }
        for dialect, queries in escapes.items():
            for query in queries:
                with self.subTest(dialect=dialect, query=query):
                    with self.assertRaises(JudgeError):
                        _inspect(query, dialect, ["orders"], Limits())

    def test_readonly_guard_provisions_default_tx_readonly_and_maps_mysql_1792(self):
        pg_log: list[str] = []

        class RecordingCursor:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, query, params=None):
                pg_log.append(str(query))

            def fetchall(self):
                return []

        class RecordingConn:
            def cursor(self):
                return RecordingCursor()

            def close(self):
                pass

        pg_guard = ReadonlyGuard(ReadonlyTarget("postgresql", "127.0.0.1", 5432, "admin", "pw", "codenavi"), "job-ro-pg")
        with patch.object(pg_guard, "_admin_connection", return_value=RecordingConn()):
            pg_guard.provision(["CREATE TABLE items (id INT)"])
        joined = "\n".join(pg_log)
        self.assertIn("default_transaction_read_only = on", joined)
        self.assertIn("REVOKE ALL ON SCHEMA public FROM PUBLIC", joined)

        with patch.object(pg_guard, "_job_connection", return_value=RecordingConn()):
            pg_log.clear()
            pg_guard.attempt("SELECT 1")
            self.assertTrue(any("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY" in q for q in pg_log))

        my_guard = ReadonlyGuard(ReadonlyTarget("mysql", "127.0.0.1", 3306, "admin", "pw", "codenavi"), "job-ro-my")
        my_guard._provisioned = True

        class ReadOnlyErrCursor:
            def __init__(self, log):
                self.log = log

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, query, params=None):
                self.log.append(str(query))
                if "DELETE" in str(query):
                    raise pymysql.MySQLError(1792, "Cannot execute statement in a READ ONLY transaction")

        my_log: list[str] = []

        class MyConn:
            def cursor(self):
                return ReadOnlyErrCursor(my_log)

            @property
            def open(self):
                return True

            def close(self):
                pass

        with patch.object(my_guard, "_job_connection", return_value=MyConn()):
            outcome = my_guard.attempt("DELETE FROM items")
        self.assertEqual(my_log[0], "SET SESSION TRANSACTION READ ONLY")
        self.assertFalse(outcome["ok"])
        self.assertEqual(outcome["mappedCode"], "SQL_PERMISSION_DENIED")
        self.assertEqual(outcome["mappedVerdict"], "RE")

    def test_drivers_map_pg_25006_and_mysql_1792_to_permission_denied(self):
        pg_spec = SqlSpec.parse({"dialect": "postgresql", "tables": ["items"], "columns": [{"name": "id", "type": "integer"}]})
        fake_pg_slot = type("FakePgSlot", (), {"was_oom_killed": lambda self: False})()
        with patch.object(pg_driver, "guarded", side_effect=psycopg.errors.ReadOnlySqlTransaction("read-only")):
            with self.assertRaises(JudgeError) as pg_err:
                pg_driver.execute(fake_pg_slot, pg_spec, "DELETE FROM items", threading.Event())
        self.assertEqual(pg_err.exception.code, "SQL_PERMISSION_DENIED")
        self.assertEqual(pg_err.exception.verdict, "RE")

        my_spec = SqlSpec.parse({"dialect": "mysql", "tables": ["items"], "columns": [{"name": "id", "type": "integer"}]})
        fake_my_slot = type("FakeMySlot", (), {"was_oom_killed": lambda self: False})()
        with patch.object(mysql_driver, "guarded", side_effect=pymysql.MySQLError(1792, "Cannot execute statement in a READ ONLY transaction")):
            with self.assertRaises(JudgeError) as my_err:
                mysql_driver.execute(fake_my_slot, my_spec, "DELETE FROM items", threading.Event())
        self.assertEqual(my_err.exception.code, "SQL_PERMISSION_DENIED")
        self.assertEqual(my_err.exception.verdict, "RE")


if __name__ == "__main__":
    unittest.main()

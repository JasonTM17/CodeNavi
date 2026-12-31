"""Phase 2 SQL hardening regressions: C12 cleanup, C13 policy, C14 drivers."""
from __future__ import annotations

from pathlib import Path
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

import pymysql

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

from codenavi_sql.certification.integration import job as make_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Limits, SqlSpec
from codenavi_sql.execution import executor, policy, reaper
from codenavi_sql.execution.drivers import mysql as mysql_driver, postgresql as pg_driver
from codenavi_sql.execution.readonly_dialect_provisioner import cleanup_mysql_ephemeral
from codenavi_sql.execution.readonly_guard import ReadonlyGuard, ReadonlyTarget
from codenavi_sql.execution.slots import EPHEMERAL_MODE, SandboxTarget, Slot, SlotConfig


def _ephemeral_config(root: Path, dialect: str = "mysql") -> SlotConfig:
    target = SandboxTarget("127.0.0.1", 1, "admin", "admin-secret")
    return SlotConfig(root, {"postgresql": "", "mysql": ""}, mode=EPHEMERAL_MODE, targets={dialect: target})


def _manifest(dialect: str, roles: tuple[str, str], database: str) -> dict:
    return {
        "slotId": "a" * 32,
        "dialect": dialect,
        "database": database,
        "authorRole": roles[0],
        "candidateRole": roles[1],
        "expiresAt": 0,
        "backend": EPHEMERAL_MODE,
    }


class _MysqlLogCursor:
    def __init__(self, log, *, kill_ids=(), kill_error=None, counts=(1, 1)):
        self.log = log
        self.kill_ids = list(kill_ids)
        self.kill_error = kill_error
        self._counts = list(counts)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, statement, params=None):
        rendered = str(statement)
        self.log.append(rendered)
        if rendered.startswith("KILL ") and self.kill_error is not None:
            raise self.kill_error
        return self

    def fetchall(self):
        return [(thread_id,) for thread_id in self.kill_ids]

    def fetchone(self):
        return (self._counts.pop(0),) if self._counts else (0,)


class _MysqlLogConnection:
    def __init__(self, cursor):
        self._cursor = cursor

    def cursor(self):
        return self._cursor

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class _PgLogCursor:
    def __init__(self, admin):
        self.admin = admin

    def fetchone(self):
        return (1,) if self.admin.role_live else None


class _PgLogAdmin:
    def __init__(self, log, *, role_live=True):
        self.log = log
        self.role_live = role_live

    def execute(self, query, params=None):
        rendered = query if isinstance(query, str) else query.as_string(None)
        if params is not None:
            rendered = f"{rendered} {params}"
        self.log.append(rendered)
        return _PgLogCursor(self)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class EphemeralCleanupC12Tests(unittest.TestCase):
    def test_slot_mysql_cleanup_kills_before_drop_and_drops_both_hosts_ignoring_1094(self):
        with tempfile.TemporaryDirectory() as tmp:
            slot = Slot(_ephemeral_config(Path(tmp), "mysql"), "mysql", "attempt-c12")
            log: list[str] = []
            cursor = _MysqlLogCursor(
                log, kill_ids=[7], kill_error=pymysql.err.ProgrammingError(1094, "Unknown thread id: 7"),
            )
            with mock.patch.object(Slot, "_admin_connection", lambda self, database=None: _MysqlLogConnection(cursor)):
                slot._drop_ephemeral()
            kill_index = log.index("KILL 7")
            drop_database = next(i for i, q in enumerate(log) if q.startswith("DROP DATABASE"))
            self.assertLess(kill_index, drop_database)
            self.assertIn("information_schema.processlist", next(q for q in log if q.startswith("SELECT id")))
            for role in (slot.author_role, slot.candidate_role):
                self.assertIn(f"DROP USER IF EXISTS '{role}'@'%'", log)
                self.assertIn(f"DROP USER IF EXISTS '{role}'@'localhost'", log)

    def test_mysql_cleanup_still_fails_on_non_1094_kill_errors(self):
        log: list[str] = []
        cursor = _MysqlLogCursor(
            log, kill_ids=[8], kill_error=pymysql.err.OperationalError(1205, "Lock wait timeout"),
        )
        with self.assertRaises(pymysql.err.OperationalError):
            cleanup_mysql_ephemeral(cursor, "codenavi_" + "a" * 32, ("cna_" + "b" * 24,))

    def test_reaper_mysql_kills_before_drop_and_drops_both_hosts_for_24_and_32_hex_roles(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = _ephemeral_config(Path(tmp), "mysql")
            database = "codenavi_" + "c" * 32
            roles = ("cna_" + "a" * 24, "cnc_" + "b" * 32)
            log: list[str] = []
            cursor = _MysqlLogCursor(
                log, kill_ids=[11], kill_error=pymysql.err.ProgrammingError(1094, "Unknown thread id: 11"),
            )
            with mock.patch("pymysql.connect", return_value=_MysqlLogConnection(cursor)):
                self.assertTrue(reaper._reap_ephemeral(config, _manifest("mysql", roles, database)))
            kill_index = log.index("KILL 11")
            drop_database = next(i for i, q in enumerate(log) if q.startswith("DROP DATABASE"))
            self.assertLess(kill_index, drop_database)
            for role in roles:
                self.assertIn(f"DROP USER IF EXISTS '{role}'@'%'", log)
                self.assertIn(f"DROP USER IF EXISTS '{role}'@'localhost'", log)

    def test_reaper_mysql_ignores_roles_that_do_not_match_the_role_regex(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = _ephemeral_config(Path(tmp), "mysql")
            database = "codenavi_" + "d" * 32
            roles = ("cna_short", "cnc_" + "e" * 32)
            log: list[str] = []
            cursor = _MysqlLogCursor(log)
            with mock.patch("pymysql.connect", return_value=_MysqlLogConnection(cursor)):
                self.assertTrue(reaper._reap_ephemeral(config, _manifest("mysql", roles, database)))
            self.assertNotIn("cna_short", "\n".join(log))
            self.assertIn(f"DROP USER IF EXISTS '{roles[1]}'@'localhost'", log)

    def test_reaper_pg_drops_owned_before_role_for_24_and_32_hex_roles(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = _ephemeral_config(Path(tmp), "postgresql")
            roles = ("cna_" + "d" * 24, "cnc_" + "e" * 32)
            log: list[str] = []
            admin = _PgLogAdmin(log, role_live=True)
            with mock.patch("psycopg.connect", return_value=admin):
                self.assertTrue(reaper._reap_ephemeral(config, _manifest("postgresql", roles, "codenavi_" + "f" * 32)))
            terminate = next(i for i, q in enumerate(log) if "pg_terminate_backend" in q)
            drop_database = next(i for i, q in enumerate(log) if "DROP DATABASE IF EXISTS" in q)
            self.assertLess(terminate, drop_database)
            self.assertEqual(sum("DROP OWNED BY" in q for q in log), 2)
            for role in roles:
                drop_owned = next(i for i, q in enumerate(log) if "DROP OWNED BY" in q and role in q)
                drop_role = next(i for i, q in enumerate(log) if "DROP ROLE IF EXISTS" in q and role in q)
                self.assertLess(drop_owned, drop_role)

    def test_reaper_pg_skips_drop_owned_when_the_role_already_vanished(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = _ephemeral_config(Path(tmp), "postgresql")
            roles = ("cna_" + "d" * 24, "cnc_" + "e" * 24)
            log: list[str] = []
            admin = _PgLogAdmin(log, role_live=False)
            with mock.patch("psycopg.connect", return_value=admin):
                self.assertTrue(reaper._reap_ephemeral(config, _manifest("postgresql", roles, "codenavi_" + "f" * 32)))
            joined = "\n".join(log)
            self.assertIn("pg_roles", joined)
            self.assertNotIn("DROP OWNED BY", joined)
            self.assertEqual(joined.count("DROP ROLE IF EXISTS"), 2)

    def test_readonly_mysql_cleanup_ignores_1094_and_drops_both_hosts(self):
        guard = ReadonlyGuard(ReadonlyTarget("mysql", "127.0.0.1", 3306, "admin", "pw", "codenavi"), "job-c12")
        log: list[str] = []
        cursor = _MysqlLogCursor(
            log, kill_ids=[5], kill_error=pymysql.err.ProgrammingError(1094, "Unknown thread id: 5"),
            counts=(1, 1),
        )
        connection = type("Conn", (), {"cursor": lambda self: cursor, "close": lambda self: None})()
        with mock.patch.object(guard, "_admin_connection", return_value=connection):
            result = guard.cleanup()
        self.assertEqual(result, {"roleRemoved": True, "schemaRemoved": True})
        kill_indices = [i for i, q in enumerate(log) if q == "KILL 5"]
        self.assertEqual(len(kill_indices), 2)
        drop_database = next(i for i, q in enumerate(log) if q.startswith("DROP DATABASE"))
        self.assertLess(kill_indices[1], drop_database)
        self.assertIn(f"DROP USER IF EXISTS '{guard.role}'@'%'", log)
        self.assertIn(f"DROP USER IF EXISTS '{guard.role}'@'localhost'", log)


class PolicyC13Tests(unittest.TestCase):
    def assertPolicyReject(self, query: str, dialect: str, tables=("orders",), code: str | None = None):
        with self.assertRaises(JudgeError) as caught:
            policy._inspect(query, dialect, list(tables), Limits())
        self.assertEqual(caught.exception.verdict, "RE")
        if code is not None:
            self.assertEqual(caught.exception.code, code)

    def test_raw_scanner_rejects_optimizer_hints_and_executable_comments(self):
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                for query in (
                    "SELECT DISTINCT /*+ MAX_EXECUTION_TIME(999999) */ 1 FROM orders",
                    "SELECT /*+*/ 1 FROM orders",
                    "SELECT /*!50000 1 */ FROM orders",
                    "SELECT /*! INTO OUTFILE '/tmp/x' */ 1 FROM orders",
                    "SELECT 1 /* ok */ /*+ late hint */ FROM orders",
                ):
                    self.assertPolicyReject(query, dialect, code="SQL_EXECUTABLE_COMMENT")

    def test_raw_scanner_ignores_comment_markers_inside_strings_and_comments(self):
        queries = [
            "SELECT '/*+ not a hint */' AS value FROM orders",
            "SELECT '/*! not executable */' AS value FROM orders",
            "SELECT 1 AS `/*+` FROM orders",
        ]
        for query in queries:
            with self.subTest(query=query):
                self.assertGreater(policy._inspect(query, "mysql", ["orders"], Limits())["nodeCount"], 0)
        pg_queries = [
            "SELECT '/*+ not a hint */' AS value FROM orders",
            "SELECT '/*! not executable */' AS value FROM orders",
            "SELECT 1 AS \"/*+\" FROM orders",
            "SELECT n -- /*+ inside line comment\nFROM orders",
        ]
        for query in pg_queries:
            with self.subTest(query=query):
                self.assertGreater(policy._inspect(query, "postgresql", ["orders"], Limits())["nodeCount"], 0)
        policy._reject_executable_comments("SELECT $$/*+ text $$", "postgresql")
        policy._reject_executable_comments("SELECT E'\\' /*+ text'", "postgresql")

    def test_pg_unquoted_table_identifiers_fold_to_lowercase(self):
        self.assertGreater(policy._inspect("SELECT * FROM TEAMS", "postgresql", ["teams"], Limits())["nodeCount"], 0)
        self.assertGreater(
            policy._inspect("SELECT t.id FROM TeAmS t", "postgresql", ["teams"], Limits())["nodeCount"], 0,
        )
        self.assertGreater(
            policy._inspect("WITH X AS (SELECT 1 AS n) SELECT * FROM x", "postgresql", ["orders"], Limits())["nodeCount"],
            0,
        )
        self.assertPolicyReject('SELECT * FROM "TEAMS"', "postgresql", tables=("teams",), code="SQL_TABLE_NOT_ALLOWED")
        self.assertPolicyReject("SELECT * FROM TEAMS", "mysql", tables=("teams",), code="SQL_TABLE_NOT_ALLOWED")

    def test_trailing_comment_after_semicolon_is_not_a_second_statement(self):
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                for query in (
                    "SELECT 1 FROM orders; -- ok",
                    "SELECT 1 FROM orders; /* ok */",
                    "SELECT 1 FROM orders; -- ok\n",
                ):
                    self.assertGreater(policy._inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0)
                self.assertPolicyReject(
                    "SELECT 1 FROM orders; SELECT 2 FROM orders; -- ok",
                    dialect, code="SQL_SINGLE_STATEMENT_REQUIRED",
                )

    def test_dpipe_allowed_only_outside_recursive_cte(self):
        self.assertGreater(
            policy._inspect("SELECT a || b FROM orders", "postgresql", ["orders"], Limits())["nodeCount"], 0,
        )
        self.assertGreater(
            policy._inspect("WITH x AS (SELECT 'a' AS s) SELECT s || s FROM x", "postgresql", ["orders"], Limits())["nodeCount"],
            0,
        )
        self.assertGreater(
            policy._inspect("SELECT a || b FROM orders", "mysql", ["orders"], Limits())["nodeCount"], 0,
        )
        self.assertPolicyReject(
            "WITH RECURSIVE t AS (SELECT 'a' AS s UNION ALL SELECT s || s FROM t WHERE LENGTH(s) < 10) SELECT s FROM t",
            "postgresql", code="SQL_RECURSIVE_CTE_STRING_AMPLIFICATION",
        )

    def test_nonexistent_ast_node_names_are_removed_and_trim_length_still_allowed(self):
        self.assertFalse({"CharacterLength", "LTrim", "RTrim"} & policy.QUERY_NODES)
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                for query in (
                    "SELECT LTRIM(a), RTRIM(a), TRIM(a), LENGTH(a), CHARACTER_LENGTH(a) FROM orders",
                ):
                    self.assertGreater(policy._inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0)


class _SlotStub:
    candidate_role = "candidate"
    candidate_password = "pw"

    def terminate(self):
        return None

    def was_oom_killed(self):
        return False


class _MysqlControlCursor:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.log.append(str(query))


class _MysqlFieldCursor:
    def __init__(self, log, fields, rows):
        self.log = log
        self._result = SimpleNamespace(fields=fields, unbuffered_active=False)
        self.rows = rows
        self.connection = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.log.append(str(query))

    def __iter__(self):
        return iter(self.rows)


class _MysqlDriverConnection:
    def __init__(self, log, fields, rows):
        self.log = log
        self.fields = fields
        self.rows = rows
        self.open = True

    def cursor(self, cursor_type=None):
        if cursor_type is None:
            return _MysqlControlCursor(self.log)
        return _MysqlFieldCursor(self.log, self.fields, self.rows)

    def close(self):
        self.open = False


def _sql_spec(dialect: str, columns: list[dict], comparison: dict | None = None, limits: dict | None = None) -> SqlSpec:
    return SqlSpec.parse({
        "dialect": dialect,
        "tables": ["orders"],
        "columns": columns,
        "comparison": comparison or {"mode": "bag"},
        "limits": limits or {"query_ms": 2000},
    })


class _PgControlCursor:
    def __init__(self, connection):
        self.connection = connection

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.connection.log.append(str(query))


class _PgStreamCursor:
    def __init__(self, connection):
        self.connection = connection
        self.itersize = 1
        self.description = connection.description

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, source, params=None):
        self.connection.executed.append(str(source))

    def __iter__(self):
        return iter(self.connection.rows)


class _PgDriverConnection:
    def __init__(self, description, rows):
        self.description = description
        self.rows = rows
        self.log: list[str] = []
        self.executed: list[str] = []
        self.stream = None
        self.autocommit = True

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def cursor(self, name=None, binary=False):
        if name is None:
            return _PgControlCursor(self)
        self.stream = _PgStreamCursor(self)
        return self.stream


class _ReadonlyControlCursor:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.log.append(str(query))


class _ReadonlyStreamCursor:
    def __init__(self, description, rows):
        self.description = description
        self.rows = rows
        self.itersize = 1

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, source):
        return None

    def __iter__(self):
        return iter(self.rows)


class _ReadonlyConnection:
    def __init__(self, description, rows):
        self.log: list[str] = []
        self.description = description
        self.rows = rows
        self.stream = None
        self.closed = False

    def cursor(self, name=None):
        if name is None:
            return _ReadonlyControlCursor(self.log)
        self.stream = _ReadonlyStreamCursor(self.description, self.rows)
        return self.stream

    def close(self):
        self.closed = True


class DriverC14Tests(unittest.TestCase):
    def test_mysql_boolean_mapping_uses_column_name_when_match_columns_by_name(self):
        spec = _sql_spec(
            "mysql",
            [{"name": "id", "type": "integer"}, {"name": "flag", "type": "boolean"}],
            {"mode": "bag", "matchColumnsByName": True},
        )
        fields = [
            SimpleNamespace(name="flag", type_code=mysql_driver.FIELD_TYPE.LONG, charsetnr=0),
            SimpleNamespace(name="id", type_code=mysql_driver.FIELD_TYPE.LONG, charsetnr=0),
        ]
        connection = _MysqlDriverConnection([], fields, [(1, 7)])
        with mock.patch.object(mysql_driver, "_connect", return_value=connection):
            table = mysql_driver.execute(_SlotStub(), spec, "SELECT flag, id FROM orders", threading.Event())
        self.assertEqual([(c.name, c.type) for c in table.columns], [("flag", "boolean"), ("id", "integer")])
        self.assertEqual(table.rows, ((("boolean", True), ("integer", 7)),))

    def test_mysql_boolean_mapping_stays_positional_without_match_columns_by_name(self):
        spec = _sql_spec(
            "mysql",
            [{"name": "id", "type": "integer"}, {"name": "flag", "type": "boolean"}],
        )
        fields = [
            SimpleNamespace(name="id", type_code=mysql_driver.FIELD_TYPE.LONG, charsetnr=0),
            SimpleNamespace(name="flag", type_code=mysql_driver.FIELD_TYPE.LONG, charsetnr=0),
        ]
        connection = _MysqlDriverConnection([], fields, [(7, 1)])
        with mock.patch.object(mysql_driver, "_connect", return_value=connection):
            table = mysql_driver.execute(_SlotStub(), spec, "SELECT id, flag FROM orders", threading.Event())
        self.assertEqual([(c.name, c.type) for c in table.columns], [("id", "integer"), ("flag", "boolean")])
        self.assertEqual(table.rows, ((("integer", 7), ("boolean", True)),))

    def test_mysql_field_type_null_maps_select_null_without_binary_charset_rejection(self):
        spec = _sql_spec("mysql", [{"name": "label", "type": "text"}])
        fields = [SimpleNamespace(name="label", type_code=mysql_driver.FIELD_TYPE.NULL, charsetnr=63)]
        connection = _MysqlDriverConnection([], fields, [(None,)])
        with mock.patch.object(mysql_driver, "_connect", return_value=connection):
            table = mysql_driver.execute(_SlotStub(), spec, "SELECT NULL AS label FROM orders", threading.Event())
        self.assertEqual([(c.name, c.type) for c in table.columns], [("label", "text")])
        self.assertEqual(table.rows, ((("null", None),),))

    def test_pg_unknown_oid_705_maps_select_null_and_sets_itersize(self):
        spec = _sql_spec("postgresql", [{"name": "label", "type": "text"}])
        connection = _PgDriverConnection([SimpleNamespace(name="label", type_code=705)], [(None,)])
        with mock.patch.object(pg_driver, "_connect", return_value=connection):
            table = pg_driver.execute(_SlotStub(), spec, "SELECT NULL AS label", threading.Event())
        self.assertEqual([(c.name, c.type) for c in table.columns], [("label", "text")])
        self.assertEqual(table.rows, ((("null", None),),))
        self.assertEqual(connection.stream.itersize, 256)
        self.assertNotIn("EXPLAIN", "\n".join(connection.log))

    def test_pg_driver_keeps_row_cap_with_batched_fetch(self):
        spec = _sql_spec(
            "postgresql", [{"name": "n", "type": "integer"}],
            limits={"query_ms": 2000, "max_rows": 1, "preview_rows": 1},
        )
        connection = _PgDriverConnection([SimpleNamespace(name="n", type_code=23)], [(1,), (2,)])
        with mock.patch.object(pg_driver, "_connect", return_value=connection):
            with self.assertRaises(JudgeError) as caught:
                pg_driver.execute(_SlotStub(), spec, "SELECT n FROM orders", threading.Event())
        self.assertEqual(caught.exception.verdict, "OLE")
        self.assertEqual(connection.stream.itersize, 256)

    def test_readonly_guard_uses_itersize_256_and_keeps_row_cap(self):
        guard = ReadonlyGuard(
            ReadonlyTarget("postgresql", "127.0.0.1", 5432, "admin", "pw", "codenavi"), "job-c14",
        )
        guard._provisioned = True
        description = [SimpleNamespace(name="n")]
        connection = _ReadonlyConnection(description, [(1,)])
        with mock.patch.object(guard, "_job_connection", return_value=connection):
            result = guard.execute_read("SELECT n FROM orders")
        self.assertEqual(result.columns, ("n",))
        self.assertEqual(result.rows, ((1,),))
        self.assertEqual(connection.stream.itersize, 256)

        limited = ReadonlyGuard(
            ReadonlyTarget("postgresql", "127.0.0.1", 5432, "admin", "pw", "codenavi"), "job-c14-cap",
            max_rows=1,
        )
        limited._provisioned = True
        too_many = _ReadonlyConnection(description, [(1,), (2,)])
        with mock.patch.object(limited, "_job_connection", return_value=too_many):
            with self.assertRaises(JudgeError):
                limited.execute_read("SELECT n FROM orders")
        self.assertEqual(too_many.stream.itersize, 256)


class ExecutorDeadlineC14Tests(unittest.TestCase):
    def _job_payload(self) -> dict:
        columns = [{"name": "value", "type": "integer", "nullable": True}]
        spec = {
            "dialect": "postgresql", "tables": ["numbers"], "columns": columns,
            "comparison": {"mode": "bag"}, "limits": {"total_ms": 50},
        }
        dataset = {
            "id": "d1", "visibility": "hidden",
            "schema": ["CREATE TABLE numbers (value BIGINT)"],
            "seed": ["INSERT INTO numbers(value) VALUES (1)"],
            "expected": {"columns": columns, "rows": [[{"type": "integer", "value": "1"}]]},
        }
        return make_job(spec, "SELECT value FROM numbers", [dataset], "submit")

    def _config(self) -> SlotConfig:
        return SlotConfig(
            Path(tempfile.gettempdir()) / "unused-c14-deadline-unit",
            {"postgresql": "postgres:17@sha256:" + "a" * 64, "mysql": ""},
        )

    def test_total_ms_expiry_during_learner_query_is_tle(self):
        timers = []

        class FiringTimer:
            def __init__(self, _interval, callback):
                timers.append(callback)
                self.daemon = False

            def start(self):
                pass

            def cancel(self):
                pass

        class FakeSlot:
            def __init__(self, *_args):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        class FiringDriver:
            @staticmethod
            def provision(*_args):
                return {"dialect": "postgresql"}

            @staticmethod
            def execute(*_args):
                timers[0]()
                raise JudgeError("CANCELED", "SE")

        with (
            mock.patch.object(executor, "validate_sql", return_value={"nodeCount": 5}),
            mock.patch.object(executor.importlib, "import_module", return_value=FiringDriver),
            mock.patch.object(executor, "Slot", FakeSlot),
            mock.patch.object(executor.threading, "Timer", FiringTimer),
        ):
            result = executor.execute_job(self._job_payload(), self._config())
        self.assertEqual(result["verdict"], "TLE")
        self.assertEqual(result["reasonCode"], "SUBMISSION_DEADLINE_EXCEEDED")
        self.assertEqual(result["lifecycle"], "finished")

    def test_total_ms_expiry_during_cleanup_stays_se(self):
        timers = []

        class FiringTimer:
            def __init__(self, _interval, callback):
                timers.append(callback)
                self.daemon = False

            def start(self):
                pass

            def cancel(self):
                pass

        class CleanupFiringSlot:
            def __init__(self, *_args):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                timers[0]()
                return False

        expected = parse_table(
            {"columns": [{"name": "value", "type": "integer", "nullable": True}],
             "rows": [[{"type": "integer", "value": "1"}]]},
            Limits(), oracle=True,
        )

        class SuccessDriver:
            @staticmethod
            def provision(*_args):
                return {"dialect": "postgresql"}

            @staticmethod
            def execute(*_args):
                return expected

        with (
            mock.patch.object(executor, "validate_sql", return_value={"nodeCount": 5}),
            mock.patch.object(executor.importlib, "import_module", return_value=SuccessDriver),
            mock.patch.object(executor, "Slot", CleanupFiringSlot),
            mock.patch.object(executor.threading, "Timer", FiringTimer),
        ):
            result = executor.execute_job(self._job_payload(), self._config())
        self.assertEqual(result["verdict"], "SE")
        self.assertEqual(result["reasonCode"], "SUBMISSION_DEADLINE_EXCEEDED")
        self.assertEqual(result["lifecycle"], "finished")


if __name__ == "__main__":
    unittest.main()

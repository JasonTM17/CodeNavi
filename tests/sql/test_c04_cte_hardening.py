"""C04 [RT-05] regressions: recursive CTE bombs and SQL ephemeral limits."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import threading
from types import SimpleNamespace
from unittest import mock
import unittest

ROOT = Path(__file__).resolve().parents[2]
SQL_SRC = ROOT / "workers" / "sql" / "src"
if str(SQL_SRC) not in sys.path:
    sys.path.insert(0, str(SQL_SRC))

from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.contracts.payload import Limits, SqlSpec
from codenavi_sql.execution import policy
from codenavi_sql.execution.drivers import mysql as mysql_driver, postgresql as pg_driver

BOM_QUERY = (
    "WITH RECURSIVE tree AS ("
    "SELECT part_id, CAST(1 AS DECIMAL(20,0)) AS mult, 0 AS depth FROM parts WHERE part_id = 1 "
    "UNION ALL "
    "SELECT e.child_id, CAST(t.mult * e.qty AS DECIMAL(20,0)), t.depth + 1 "
    "FROM tree t JOIN bom_edges e ON e.parent_id = t.part_id WHERE t.depth < 5) "
    "SELECT p_root.part_id AS root_id, CAST(SUM(t.mult * p.unit_cost) AS DECIMAL(20,2)) AS total_cost "
    "FROM parts p_root JOIN tree t ON 1 = 1 JOIN parts p ON p.part_id = t.part_id "
    "WHERE p_root.part_id = 1 GROUP BY p_root.part_id"
)
HIERARCHY_QUERY = (
    "WITH RECURSIVE chain AS ("
    "SELECT id, name, 0 AS depth FROM employees WHERE id=1 "
    "UNION ALL "
    "SELECT e.id, e.name, c.depth+1 FROM employees e JOIN chain c ON e.manager_id=c.id "
    "WHERE c.depth<3) "
    "SELECT id, name, depth FROM chain"
)
STRING_BOM_SELECT = "WITH RECURSIVE t AS (SELECT 'a' AS s UNION ALL SELECT {expr} FROM t WHERE LENGTH(s) < 100) SELECT s FROM t"


def _spec(dialect: str, query_ms: int = 2000) -> SqlSpec:
    return SqlSpec.parse({
        "dialect": dialect,
        "tables": ["orders"],
        "columns": [{"name": "n", "type": "integer"}],
        "comparison": {"mode": "bag"},
        "limits": {"query_ms": query_ms},
    })


class RecursiveCtePolicyTests(unittest.TestCase):
    def assertPolicyReject(self, query: str, dialect: str, tables=("orders",), code: str | None = None):
        with self.assertRaises(JudgeError) as caught:
            policy._inspect(query, dialect, list(tables), Limits())
        self.assertEqual(caught.exception.verdict, "RE")
        if code is not None:
            self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_linear_recursive_cte_reference_queries_stay_allowed(self):
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                self.assertGreater(policy._inspect(BOM_QUERY, dialect, ["parts", "bom_edges"], Limits())["nodeCount"], 0)
                self.assertGreater(policy._inspect(HIERARCHY_QUERY, dialect, ["employees"], Limits())["nodeCount"], 0)
                for query in (
                    "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t WHERE n < 10) SELECT n FROM t",
                    "WITH RECURSIVE t AS ((SELECT 1 AS n) UNION ALL (SELECT n + 1 FROM t WHERE n < 10)) SELECT n FROM t",
                    "WITH RECURSIVE t AS (SELECT 1 AS n UNION SELECT n + 1 FROM t WHERE n < 10) SELECT n FROM t",
                    "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM orders o JOIN t ON t.n = o.n WHERE t.n < 10) SELECT n FROM t",
                    "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t, orders o WHERE t.n < 10) SELECT n FROM t",
                ):
                    self.assertGreater(policy._inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0, query)

    def test_recursive_string_amplification_is_rejected(self):
        cases = [
            ("postgresql", "s || s"),
            ("postgresql", "CONCAT(s, s)"),
            ("mysql", "CONCAT(s, s)"),
            ("postgresql", "CONCAT_WS('', s, s)"),
            ("mysql", "CONCAT_WS('', s, s)"),
            ("postgresql", "REPLACE(s, 'a', 'aa')"),
            ("mysql", "REPLACE(s, 'a', 'aa')"),
            ("postgresql", "(SELECT CONCAT(s, s))"),
        ]
        for dialect, expression in cases:
            query = STRING_BOM_SELECT.format(expr=expression)
            with self.subTest(dialect=dialect, expression=expression):
                self.assertPolicyReject(query, dialect, code="SQL_RECURSIVE_CTE_STRING_AMPLIFICATION")

    def test_two_branch_and_non_linear_recursive_ctes_are_rejected(self):
        queries = [
            "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t WHERE n < 30 UNION ALL SELECT n + 1 FROM t WHERE n < 30) SELECT n FROM t",
            "WITH RECURSIVE t AS ((SELECT 1 AS n) UNION ALL (SELECT n + 1 FROM t WHERE n < 30) UNION ALL (SELECT n + 2 FROM t WHERE n < 30)) SELECT n FROM t",
            "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t a JOIN t b ON a.n = b.n) SELECT n FROM t",
            "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t a, t b) SELECT n FROM t",
            "WITH RECURSIVE t AS (SELECT n FROM t UNION ALL SELECT n + 1 FROM t WHERE n < 5) SELECT n FROM t",
        ]
        for dialect in ("postgresql", "mysql"):
            for query in queries:
                with self.subTest(dialect=dialect, query=query):
                    self.assertPolicyReject(query, dialect, code="SQL_RECURSIVE_CTE_NON_LINEAR")

    def test_multi_self_reference_in_recursive_branch_is_rejected(self):
        for query in (
            "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t a JOIN t b ON a.n = b.n) SELECT n FROM t",
            "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT (SELECT MAX(x) FROM t) FROM t) SELECT n FROM t",
        ):
            with self.subTest(query=query):
                self.assertPolicyReject(query, "postgresql", code="SQL_RECURSIVE_CTE_NON_LINEAR")

    def test_non_recursive_string_operations_and_dpipe_remain_allowed(self):
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                for query in (
                    "SELECT CONCAT(name, name) FROM orders",
                    "SELECT CONCAT_WS(',', name, name) FROM orders",
                    "SELECT REPLACE(name, 'a', 'b') FROM orders",
                ):
                    self.assertGreater(policy._inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0)
        for query in (
            "SELECT a || b FROM orders",
            "WITH x AS (SELECT 'a' AS s) SELECT s || s FROM x",
        ):
            self.assertGreater(policy._inspect(query, "postgresql", ["orders"], Limits())["nodeCount"], 0)

    def test_like_wildcard_limit(self):
        allowed_pattern = "%a%b%c%"
        rejected_pattern = "%a%b%c%d%"
        self.assertEqual(allowed_pattern.count("%"), policy.MAX_LIKE_WILDCARD_COUNT)
        self.assertGreater(rejected_pattern.count("%"), policy.MAX_LIKE_WILDCARD_COUNT)
        for dialect in ("postgresql", "mysql"):
            with self.subTest(dialect=dialect):
                for pattern in ("'orders'", "'%orders%'", f"'{allowed_pattern}'"):
                    query = f"SELECT n FROM orders WHERE name LIKE {pattern}"
                    self.assertGreater(policy._inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0)
                self.assertPolicyReject(
                    f"SELECT n FROM orders WHERE name LIKE '{rejected_pattern}'",
                    dialect, code="SQL_LIKE_WILDCARD_LIMIT",
                )
                self.assertPolicyReject(
                    "SELECT n FROM orders WHERE name LIKE other",
                    dialect, code="SQL_LIKE_WILDCARD_LIMIT",
                )
        self.assertGreater(policy._inspect("SELECT n FROM orders WHERE name ILIKE '%a%b%c%'", "postgresql", ["orders"], Limits())["nodeCount"], 0)
        self.assertPolicyReject("SELECT n FROM orders WHERE name ILIKE '%a%b%c%d%'", "postgresql", code="SQL_LIKE_WILDCARD_LIMIT")

    def test_child_process_reports_recursive_policy_rejection(self):
        with self.assertRaises(JudgeError) as caught:
            policy.validate_sql(
                STRING_BOM_SELECT.format(expr="s || s"), "postgresql", ("orders",), Limits(),
            )
        self.assertEqual(caught.exception.code, "SQL_RECURSIVE_CTE_STRING_AMPLIFICATION")
        self.assertEqual(caught.exception.verdict, "RE")


class _FakeSlot:
    def __init__(self):
        self.port = 5432
        self.tcp_port = None
        self.host = "127.0.0.1"
        self.database = "codenavi"
        self.admin_user = "admin"
        self.admin_password = "admin-password"
        self.author_role = "cn_a_0123456789abcdef01234567"
        self.candidate_role = "cn_c_0123456789abcdef01234567"
        self.author_password = "author-password"
        self.candidate_password = "candidate-password"
        self.socket_path = None
        self.seed_ms = 0

    def was_oom_killed(self):
        return False

    def terminate(self):
        return None


class _FakePgAdmin:
    def __init__(self):
        self.log = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None, **_kwargs):
        text = query if isinstance(query, str) else query.as_string(None)
        self.log.append(text)
        row = ("17.12",) if text.strip().upper().startswith("SHOW SERVER_VERSION") else None
        return SimpleNamespace(fetchone=lambda: row)


class _FakePgAuthor:
    def __init__(self):
        self.log = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, statement, prepare=False):
        self.log.append(str(statement))


class _FakePgControlCursor:
    def __init__(self, connection):
        self.connection = connection

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.connection.log.append(str(query))

    def fetchone(self):
        return self.connection.explain_row


class _FakePgStreamCursor:
    def __init__(self, connection):
        self.connection = connection
        self.itersize = 1
        self.description = [SimpleNamespace(name="n", type_code=23)]

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, source, params=None):
        self.connection.executed.append(str(source))

    def __iter__(self):
        return iter(self.connection.rows)


class _FakePgConnection:
    def __init__(self):
        self.autocommit = True
        self.log = []
        self.executed = []
        self.rows = [(1,)]
        self.explain_row = (json.dumps([{"Plan": {"Node Type": "Seq Scan", "Plan Rows": 1, "Total Cost": 1.0, "Plans": []}}]),)

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def cursor(self, name=None, binary=False):
        if name is None:
            return _FakePgControlCursor(self)
        return _FakePgStreamCursor(self)


class PostgresDriverC04Tests(unittest.TestCase):
    def test_provision_sets_role_work_mem_temp_limit_and_parallelism(self):
        slot = _FakeSlot()
        admin, author = _FakePgAdmin(), _FakePgAuthor()
        with mock.patch.object(pg_driver, "wait_ready", return_value=admin), \
             mock.patch.object(pg_driver, "_connect", return_value=author):
            result = pg_driver.provision(slot, _spec("postgresql"), {"schema": [], "seed": []}, threading.Event())
        self.assertEqual(result["serverVersion"], "17.12")
        joined = "\n".join(admin.log)
        for role in (slot.author_role, slot.candidate_role):
            self.assertIn(f'ALTER ROLE "{role}" SET work_mem = \'4MB\'', joined)
            self.assertIn(f'ALTER ROLE "{role}" SET temp_file_limit = \'32MB\'', joined)
            self.assertIn(f'ALTER ROLE "{role}" SET max_parallel_workers_per_gather = 0', joined)

    def _run_execute(self, source, explain_doc=None):
        connection = _FakePgConnection()
        if explain_doc is not None:
            connection.explain_row = (json.dumps(explain_doc),)
        with mock.patch.object(pg_driver, "_connect", return_value=connection):
            table = pg_driver.execute(_FakeSlot(), _spec("postgresql"), source, threading.Event())
        return table, connection

    def test_execute_sets_local_memory_and_skips_explain_outside_recursion(self):
        table, connection = self._run_execute("SELECT n FROM orders")
        self.assertEqual(len(table.rows), 1)
        joined = "\n".join(connection.log)
        self.assertIn("SET LOCAL work_mem = '4MB'", joined)
        self.assertIn("SET LOCAL max_parallel_workers_per_gather = 0", joined)
        self.assertNotIn("EXPLAIN", joined)
        self.assertEqual(connection.executed, ["SELECT n FROM orders"])

    def test_recursive_query_runs_explain_gate_and_accepts_safe_plan(self):
        source = "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t WHERE n < 5) SELECT n FROM t"
        explain = [{"Plan": {"Node Type": "Recursive Union", "Plan Rows": 100, "Total Cost": 250.0, "Plans": [
            {"Node Type": "CTE Scan", "Plan Rows": 10, "Total Cost": 2.0, "Plans": []},
        ]}}]
        _table, connection = self._run_execute(source, explain)
        self.assertTrue(any(line.startswith("EXPLAIN (FORMAT JSON) ") for line in connection.log))
        self.assertEqual(connection.executed, [source])

    def test_recursive_query_rejects_excessive_plan_rows_cost_and_malformed_plan(self):
        source = "WITH RECURSIVE t AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM t WHERE n < 5) SELECT n FROM t"
        cases = [
            [{"Plan": {"Node Type": "Recursive Union", "Plan Rows": pg_driver.POSTGRES_RECURSIVE_MAX_PLAN_ROWS + 1, "Total Cost": 1.0, "Plans": []}}],
            [{"Plan": {"Node Type": "Recursive Union", "Plan Rows": 1, "Total Cost": pg_driver.POSTGRES_RECURSIVE_MAX_PLAN_COST + 0.1, "Plans": []}}],
            [{"Plan": {"Node Type": "Recursive Union", "Plan Rows": 1, "Total Cost": 1.0, "Plans": [
                {"Node Type": "WorkTable Scan", "Plan Rows": pg_driver.POSTGRES_RECURSIVE_MAX_PLAN_ROWS + 1, "Total Cost": 1.0, "Plans": []},
            ]}}],
        ]
        for explain in cases:
            with self.subTest(explain=explain):
                with self.assertRaises(JudgeError) as caught:
                    self._run_execute(source, explain)
                self.assertEqual(caught.exception.code, "SQL_RECURSIVE_PLAN_LIMIT")
                self.assertEqual(caught.exception.verdict, "RE")
        connection = _FakePgConnection()
        connection.explain_row = ("not-json",)
        with mock.patch.object(pg_driver, "_connect", return_value=connection):
            with self.assertRaises(JudgeError) as caught:
                pg_driver.execute(_FakeSlot(), _spec("postgresql"), source, threading.Event())
        self.assertEqual(caught.exception.code, "SQL_RECURSIVE_PLAN_LIMIT")
        self.assertEqual(caught.exception.verdict, "RE")
        self.assertEqual(connection.executed, [])

    def test_non_recursive_plan_with_literal_keyword_is_not_gated_by_recursive_caps(self):
        source = "SELECT n FROM orders WHERE 'RECURSIVE' = 'RECURSIVE'"
        explain = [{"Plan": {"Node Type": "Seq Scan", "Plan Rows": 9_000_000, "Total Cost": 9_000_000.0, "Plans": []}}]
        _table, connection = self._run_execute(source, explain)
        joined = "\n".join(connection.log)
        self.assertIn("EXPLAIN (FORMAT JSON) ", joined)
        self.assertEqual(connection.executed, [source])


class _RecordingMyCursor:
    def __init__(self, log, fetch_one=None):
        self.log = log
        self._fetch_one = fetch_one

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        rendered = str(query)
        if params is not None:
            values = params if isinstance(params, tuple) else (params,)
            for value in values:
                rendered = rendered.replace("%s", str(value), 1)
        self.log.append(rendered)

    def fetchone(self):
        return self._fetch_one


class _FakeMyAdmin:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def cursor(self):
        return _RecordingMyCursor(self.log, fetch_one=("8.4.13",))


class _FakeMyAuthor:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def cursor(self):
        return _RecordingMyCursor(self.log)


class _FakeMyStreamCursor:
    def __init__(self, log, rows):
        self.log = log
        self.rows = rows
        self._result = SimpleNamespace(
            fields=[SimpleNamespace(name="n", type_code=mysql_driver.FIELD_TYPE.LONG, charsetnr=0)],
            unbuffered_active=False,
        )
        self.connection = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=None):
        self.log.append(str(query))

    def __iter__(self):
        return iter(self.rows)


class _FakeMyConnection:
    def __init__(self, log, rows=None):
        self.log = log
        self.rows = rows or [(1,)]
        self.open = True

    def cursor(self, cursor_type=None):
        if cursor_type is None:
            return _RecordingMyCursor(self.log)
        return _FakeMyStreamCursor(self.log, self.rows)

    def close(self):
        self.open = False


class MysqlDriverC04Tests(unittest.TestCase):
    def test_provision_applies_global_and_author_session_limits(self):
        log: list[str] = []
        slot = _FakeSlot()
        with mock.patch.object(mysql_driver, "wait_ready", return_value=_FakeMyAdmin(log)), \
             mock.patch.object(mysql_driver, "_connect", return_value=_FakeMyAuthor(log)), \
             mock.patch.object(mysql_driver, "version", return_value="1.2.4"):
            result = mysql_driver.provision(slot, _spec("mysql"), {"schema": [], "seed": []}, threading.Event())
        self.assertEqual(result["serverVersion"], "8.4.13")
        self.assertLessEqual(mysql_driver.MYSQL_CTE_MAX_RECURSION_DEPTH, 50)
        self.assertIn(f"SET GLOBAL max_allowed_packet = {mysql_driver.MYSQL_MAX_ALLOWED_PACKET}", log)
        self.assertIn(f"SET GLOBAL temptable_max_ram = {mysql_driver.MYSQL_TEMPTABLE_MAX_RAM}", log)
        self.assertIn(f"SET SESSION cte_max_recursion_depth = {mysql_driver.MYSQL_CTE_MAX_RECURSION_DEPTH}", log)
        self.assertIn(f"SET SESSION tmp_table_size = {mysql_driver.MYSQL_TMP_TABLE_SIZE}", log)
        self.assertIn(f"SET SESSION max_heap_table_size = {mysql_driver.MYSQL_MAX_HEAP_TABLE_SIZE}", log)
        self.assertIn("SET SESSION max_execution_time = 2000", log)

    def test_execute_applies_candidate_session_limits_before_query(self):
        log: list[str] = []
        connection = _FakeMyConnection(log)
        with mock.patch.object(mysql_driver, "_connect", return_value=connection):
            table = mysql_driver.execute(_FakeSlot(), _spec("mysql"), "SELECT n FROM orders", threading.Event())
        self.assertEqual(len(table.rows), 1)
        self.assertIn("SET SESSION cte_max_recursion_depth = 32", log)
        self.assertIn("SET SESSION tmp_table_size = 16777216", log)
        self.assertIn("SET SESSION max_heap_table_size = 16777216", log)
        self.assertIn("SET SESSION max_execution_time = 2000", log)
        self.assertIn("SET SESSION TRANSACTION READ ONLY", log)
        self.assertEqual(log[-1], "SELECT n FROM orders")


if __name__ == "__main__":
    unittest.main()

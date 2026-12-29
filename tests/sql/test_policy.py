from contextlib import contextmanager
from pathlib import Path
import subprocess
import sys
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'workers/sql/src'))
import codenavi_sql.execution.policy as policy
from codenavi_sql.execution.policy import _inspect, validate_sql
from codenavi_sql.contracts.payload import Limits
from codenavi_sql.contracts.errors import JudgeError


@contextmanager
def isolated_policy_state(*, warmed=False):
    with mock.patch.object(policy, "_PARSER_WARMED", warmed):
        with mock.patch.object(policy, "_VALIDATION_CACHE", policy.OrderedDict()):
            with mock.patch.object(policy, "_VALIDATION_CACHE_BYTES", 0):
                yield


def fake_subprocess(run):
    return SimpleNamespace(run=run, TimeoutExpired=subprocess.TimeoutExpired)


class PolicyTests(unittest.TestCase):
    def test_mysql_named_timezone_tables_are_outside_query_contract(self):
        with self.assertRaises(JudgeError):
            _inspect("SELECT CONVERT_TZ('2020-01-01', 'UTC', 'Asia/Tokyo')", "mysql", [], Limits())

    def test_read_queries(self):
        queries = [
            "SELECT id FROM orders WHERE amount > 0",
            "SELECT status, SUM(amount) FROM orders GROUP BY status HAVING COUNT(*) > 1",
            "WITH x AS (SELECT id FROM orders) SELECT id FROM x",
            "SELECT id, RANK() OVER (ORDER BY amount DESC) AS r FROM orders",
            "SELECT a.id FROM orders a JOIN orders b ON a.id = b.id",
            "SELECT ';DROP TABLE orders' AS text /* ; DELETE FROM orders */;",
            "SELECT id FROM orders UNION ALL SELECT id FROM orders",
            "SELECT id FROM orders WHERE EXISTS (SELECT 1 FROM orders b WHERE b.id=orders.id)",
            "SELECT CAST(amount AS DECIMAL(12,2)) FROM orders",
        ]
        for dialect in ["postgresql", "mysql"]:
            for query in queries:
                with self.subTest(dialect=dialect, query=query):
                    self.assertGreater(_inspect(query, dialect, ["orders"], Limits())["nodeCount"], 0)

    def test_forbidden_queries(self):
        queries = [
            "SELECT 1; SELECT 2",
            "WITH x AS (DELETE FROM orders RETURNING *) SELECT * FROM x",
            "SELECT * INTO temp_table FROM orders",
            "SELECT * FROM orders FOR UPDATE",
            "SELECT pg_read_file('/etc/passwd')",
            "SELECT set_config('statement_timeout','0',false)",
            "SELECT pg_sleep(10)",
            "SELECT SLEEP(10)",
            "SELECT LOAD_FILE('/etc/passwd')",
            "SELECT * FROM pg_catalog.pg_class",
            "SELECT * FROM mysql.user",
            "SELECT * FROM unauthorized",
            "SELECT CURRENT_TIMESTAMP",
            "BEGIN",
            "CREATE FUNCTION x() RETURNS int AS 'x' LANGUAGE C",
            "SELECT CAST(id AS evil_type) FROM orders",
            "WITH pg_authid AS (SELECT * FROM pg_authid) SELECT * FROM pg_authid",
            "SELECT @@version",
            "SELECT @x := 1",
        ]
        for dialect in ["postgresql", "mysql"]:
            for query in queries:
                with self.subTest(dialect=dialect, query=query):
                    with self.assertRaises(JudgeError):
                        _inspect(query, dialect, ["orders"], Limits())

    def test_mysql_executable_comment_rejected(self):
        with self.assertRaises(JudgeError):
            _inspect("SELECT 1 /*! INTO OUTFILE '/tmp/x' */", "mysql", ["orders"], Limits())

    def test_optimizer_hint_rejected(self):
        with self.assertRaises(JudgeError):
            _inspect("SELECT /*+ SET_VAR(max_execution_time=0) */ 1", "mysql", ["orders"], Limits())

    def test_node_limit(self):
        with self.assertRaises(JudgeError):
            _inspect("SELECT id+amount FROM orders", "postgresql", ["orders"], Limits(max_ast_nodes=3))

    def test_depth_limit(self):
        with self.assertRaises(JudgeError):
            _inspect("SELECT (((id+1)+2)+3) FROM orders", "postgresql", ["orders"], Limits(max_ast_depth=3))

    def test_source_limit_before_parse(self):
        with self.assertRaises(JudgeError) as err:
            validate_sql("SELECT '" + "x" * 100 + "'", "postgresql", ("orders",), Limits(max_source_bytes=10))
        self.assertEqual(err.exception.code, "SQL_SOURCE_LIMIT_EXCEEDED")

    def test_parser_subprocess(self):
        self.assertEqual(validate_sql("SELECT id FROM orders", "postgresql", ("orders",), Limits())["parserVersion"], "30.35.0")

    def test_parser_warmup_is_one_time_and_precedes_cold_child_launches(self):
        original_import = policy.importlib.import_module
        events = []

        def tracking_import(name):
            events.append(f"import:{name}")
            return original_import(name)

        def fake_run(*args, **kwargs):
            events.append(f"run:{kwargs['timeout']}")
            return subprocess.CompletedProcess(args[0], 0, stdout='{"nodeCount":1,"depth":1,"parserVersion":"test"}', stderr='')

        with isolated_policy_state(warmed=False), \
             mock.patch.object(policy, "importlib", SimpleNamespace(import_module=tracking_import)), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)):
            validate_sql("SELECT 1 AS warmup_a FROM orders", "postgresql", ("orders",), Limits())
            validate_sql("SELECT 2 AS warmup_b FROM orders", "postgresql", ("orders",), Limits())
            self.assertEqual([event.split(":", 1)[0] for event in events], ["import", "run", "run"])
            self.assertEqual(events[0], "import:sqlglot")
            self.assertEqual(len([event for event in events if event.startswith("import:")]), 1)

    def test_lazy_warmup_counts_toward_wall_deadline(self):
        clock = [100.0]
        calls = []

        def slow_import(name):
            self.assertEqual(name, "sqlglot")
            clock[0] += 5.0
            return SimpleNamespace()

        def fake_run(*args, **kwargs):
            calls.append(kwargs["timeout"])
            raise AssertionError("child must not launch after deadline")

        with isolated_policy_state(warmed=False), \
             mock.patch.object(policy, "importlib", SimpleNamespace(import_module=slow_import)), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)), \
             mock.patch.object(policy, "time", SimpleNamespace(monotonic=lambda: clock[0])):
            with self.assertRaises(JudgeError) as err:
                validate_sql("SELECT 1 AS slow_warmup FROM orders", "postgresql", ("orders",), Limits(parse_ms=1000))
            self.assertEqual(err.exception.code, "SQL_PARSER_TIMEOUT")
            self.assertEqual(calls, [])
            self.assertTrue(policy._PARSER_WARMED)

    def test_successful_warmup_time_is_subtracted_from_child_deadline(self):
        clock = [100.0]
        calls = []

        def slow_import(name):
            clock[0] += 1.0
            return SimpleNamespace()

        def fake_run(*args, **kwargs):
            calls.append(kwargs["timeout"])
            return subprocess.CompletedProcess(args[0], 0, stdout='{"nodeCount":1,"depth":1,"parserVersion":"test"}', stderr='')

        with isolated_policy_state(warmed=False), \
             mock.patch.object(policy, "importlib", SimpleNamespace(import_module=slow_import)), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)), \
             mock.patch.object(policy, "os", SimpleNamespace(name="posix", defpath=policy.os.defpath)), \
             mock.patch.object(policy, "time", SimpleNamespace(monotonic=lambda: clock[0])):
            validate_sql("SELECT 1 AS timed_warmup FROM orders", "postgresql", ("orders",), Limits(parse_ms=1000))
            self.assertEqual(len(calls), 1)
            self.assertAlmostEqual(calls[0], 0.75, places=9)

    def test_failed_warmup_is_reported_without_launching_child(self):
        calls = []

        def failing_import(name):
            raise ImportError("missing parser")

        def fake_run(*args, **kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args[0], 0, stdout='{}', stderr='')

        with isolated_policy_state(warmed=False), \
             mock.patch.object(policy, "importlib", SimpleNamespace(import_module=failing_import)), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)):
            with self.assertRaises(JudgeError) as err:
                validate_sql("SELECT 1 AS failed_warmup FROM orders", "postgresql", ("orders",), Limits())
            self.assertEqual(err.exception.code, "SQL_PARSER_ERROR")
            self.assertEqual(calls, [])
            self.assertFalse(policy._PARSER_WARMED)

    def test_parser_wall_deadline(self):
        with self.assertRaises(JudgeError) as err:
            validate_sql("SELECT id FROM orders", "postgresql", ("orders",), Limits(parse_ms=1))
        self.assertEqual(err.exception.code, "SQL_PARSER_TIMEOUT")

    def test_validation_cache_reuses_exact_parser_result_and_policy_rejection(self):
        original_run = policy.subprocess.run
        calls = []

        def counting_run(*args, **kwargs):
            calls.append(args)
            return original_run(*args, **kwargs)

        with isolated_policy_state(), \
             mock.patch.object(policy, "subprocess", fake_subprocess(counting_run)):
            query = "SELECT id AS cache_probe FROM orders"
            first = validate_sql(query, "postgresql", ("orders",), Limits())
            for _ in range(3):
                self.assertEqual(validate_sql(query, "postgresql", ("orders",), Limits()), first)
            self.assertEqual(len(calls), 1)

            invalid = "SELECT id AS cache_probe FROM orders; SELECT 2"
            for _ in range(2):
                with self.assertRaises(JudgeError) as err:
                    validate_sql(invalid, "postgresql", ("orders",), Limits())
                self.assertEqual(err.exception.code, "SQL_SINGLE_STATEMENT_REQUIRED")
            self.assertEqual(len(calls), 2)

    def test_validation_cache_is_bounded(self):
        def fake_run(*args, **kwargs):
            return subprocess.CompletedProcess(args[0], 0, stdout='{"nodeCount":1,"depth":1,"parserVersion":"test"}', stderr='')

        with isolated_policy_state(), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)):
            for index in range(policy.VALIDATION_CACHE_MAX_ENTRIES + 20):
                validate_sql(f"SELECT {index + 1} AS v FROM orders", "postgresql", ("orders",), Limits())
            self.assertLessEqual(len(policy._VALIDATION_CACHE), policy.VALIDATION_CACHE_MAX_ENTRIES)
            self.assertLessEqual(policy._VALIDATION_CACHE_BYTES, policy.VALIDATION_CACHE_MAX_BYTES)

    def test_parser_startup_allowance_is_bounded_by_platform_and_parse_budget(self):
        original_defpath = policy.os.defpath
        calls = []

        def fake_run(*args, **kwargs):
            calls.append(kwargs["timeout"])
            return subprocess.CompletedProcess(args[0], 0, stdout='{"nodeCount":1,"depth":1,"parserVersion":"test"}', stderr='')

        with isolated_policy_state(warmed=True), \
             mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)), \
             mock.patch.object(policy, "time", SimpleNamespace(monotonic=lambda: 0.0)):
            for os_name, parse_ms, expected in [("nt", 1000, 3.0), ("posix", 1000, 1.75), ("posix", 100, 0.1), ("nt", 100, 0.1)]:
                with self.subTest(os_name=os_name, parse_ms=parse_ms):
                    with mock.patch.object(policy, "os", SimpleNamespace(name=os_name, defpath=original_defpath)):
                        policy._VALIDATION_CACHE.clear()
                        policy._VALIDATION_CACHE_BYTES = 0
                        validate_sql(f"SELECT {parse_ms} AS startup_probe FROM orders", "postgresql", ("orders",), Limits(parse_ms=parse_ms))
                        self.assertEqual(calls[-1], expected)

    def test_windows_startup_timeout_retries_once_only_before_ready_marker(self):
        original_defpath = policy.os.defpath

        def run_case(os_name, parse_ms, outcomes):
            calls = []

            def fake_run(*args, **kwargs):
                calls.append(kwargs["timeout"])
                outcome = outcomes[len(calls) - 1]
                if isinstance(outcome, BaseException):
                    raise outcome
                return outcome

            with isolated_policy_state(warmed=True), \
                 mock.patch.object(policy, "os", SimpleNamespace(name=os_name, defpath=original_defpath)), \
                 mock.patch.object(policy, "subprocess", fake_subprocess(fake_run)), \
                 mock.patch.object(policy, "time", SimpleNamespace(monotonic=lambda: 0.0)):
                try:
                    result = validate_sql(f"SELECT 1 AS retry_{os_name}_{parse_ms} FROM orders", "postgresql", ("orders",), Limits(parse_ms=parse_ms))
                    return calls, result, None
                except JudgeError as exc:
                    return calls, None, exc.code

        ok = subprocess.CompletedProcess([], 0, stdout='{"nodeCount":1,"depth":1,"parserVersion":"test"}', stderr=f"{policy._CHILD_READY_MARKER}\n")

        # Windows transient startup stall (no ready marker) retries once and succeeds.
        calls, result, err = run_case("nt", 1000, [subprocess.TimeoutExpired("py", 3.0, stderr=""), ok])
        self.assertIsNone(err)
        self.assertEqual(result["nodeCount"], 1)
        self.assertEqual(calls, [3.0, 3.0])

        # Windows repeated startup stall stops after 2 total attempts (bounded).
        calls, result, err = run_case("nt", 1000, [
            subprocess.TimeoutExpired("py", 3.0, stderr=""),
            subprocess.TimeoutExpired("py", 3.0, stderr=b""),
        ])
        self.assertEqual(err, "SQL_PARSER_TIMEOUT")
        self.assertIsNone(result)
        self.assertEqual(calls, [3.0, 3.0])

        # Windows timeout AFTER ready marker (runaway AST parse) never retries (str or bytes stderr).
        for marker_stderr in (f"{policy._CHILD_READY_MARKER}\n", f"{policy._CHILD_READY_MARKER}\n".encode("utf-8")):
            calls, result, err = run_case("nt", 1000, [subprocess.TimeoutExpired("py", 3.0, stderr=marker_stderr)])
            self.assertEqual(err, "SQL_PARSER_TIMEOUT")
            self.assertIsNone(result)
            self.assertEqual(calls, [3.0])

        # POSIX and tight parse budgets (<500ms) never retry even without ready marker.
        for os_name, parse_ms, expected_timeout in [("posix", 1000, 1.75), ("nt", 100, 0.1)]:
            calls, result, err = run_case(os_name, parse_ms, [subprocess.TimeoutExpired("py", expected_timeout, stderr="")])
            self.assertEqual(err, "SQL_PARSER_TIMEOUT")
            self.assertIsNone(result)
            self.assertEqual(calls, [expected_timeout])

    def test_author_can_create_only_declared_table(self):
        _inspect("CREATE TABLE orders (id BIGINT, amount DECIMAL(12,2))", "postgresql", ["orders"], Limits(), "schema")
        with self.assertRaises(JudgeError):
            _inspect("CREATE TABLE canary (id INT)", "postgresql", ["orders"], Limits(), "schema")

    def test_author_seed_only_literals(self):
        _inspect("INSERT INTO orders (id, amount) VALUES (1, 1.25), (2, NULL)", "postgresql", ["orders"], Limits(), "seed")
        for query in ["INSERT INTO orders SELECT * FROM pg_authid", "INSERT INTO orders VALUES (pg_sleep(10))", "DELETE FROM orders"]:
            with self.assertRaises(JudgeError):
                _inspect(query, "postgresql", ["orders"], Limits(), "seed")

if __name__ == "__main__":
    unittest.main()

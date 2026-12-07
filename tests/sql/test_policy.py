from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'services/sql-worker/src'))
from codenavi_sql.policy import _inspect, validate_sql
from codenavi_sql.contracts import Limits
from codenavi_sql.errors import JudgeError

class PolicyTests(unittest.TestCase):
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

    def test_parser_wall_deadline(self):
        with self.assertRaises(JudgeError) as err:
            validate_sql("SELECT id FROM orders", "postgresql", ("orders",), Limits(parse_ms=1))
        self.assertEqual(err.exception.code, "SQL_PARSER_TIMEOUT")

    def test_author_fixture_validation_cache_reuses_identical_success(self):
        import codenavi_sql.policy as policy
        policy._validation_cache.clear()
        source = "INSERT INTO orders (id, amount) VALUES (1, 1.25)"
        with patch("subprocess.run", wraps=policy.subprocess.run) as run:
            validate_sql(source, "postgresql", ("orders",), Limits(), purpose="seed")
            validate_sql(source, "postgresql", ("orders",), Limits(), purpose="seed")
        self.assertEqual(run.call_count, 1)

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

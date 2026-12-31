"""Phase 52 regression: MySQL cleanup statements must survive PyMySQL mogrify.

`ReadonlyGuard.cleanup()` counts the generated role across both `mysql.user`
hosts before dropping it. PyMySQL formats every statement that carries
arguments through `query % escaped_args`, so the literal `%` host wildcard in
that template raised ``ProgrammingError: not enough arguments for format
string``. The host wildcard is now bound as a parameter, which also keeps the
role out of the SQL text.

No socket is opened here: PyMySQL's own `Cursor.mogrify` is reused on a
deferred connection, so this regression runs in CI without Docker.
"""
from __future__ import annotations

import unittest
from unittest.mock import patch

import pymysql
from pymysql.cursors import Cursor

from codenavi_sql.execution.readonly_guard import ReadonlyGuard, ReadonlyTarget

HOST_CLAUSE = "Host IN ('%', 'localhost')"


def _deferred_connection() -> pymysql.connections.Connection:
    """A PyMySQL connection object that never dials in."""
    conn = pymysql.connections.Connection(defer_connect=True, charset="utf8mb4")
    conn.server_status = 0
    return conn


class _MogrifyCursor(Cursor):
    """Bind arguments with the real PyMySQL formatter, record instead of send."""

    def __init__(self, connection, statements, counts, session_ids) -> None:
        super().__init__(connection)
        self.statements = statements
        self.counts = list(counts)
        self.session_ids = session_ids

    def execute(self, query, args=None):
        self.statements.append(self.mogrify(query, args))
        return 0

    def fetchone(self):
        return self.counts.pop(0)

    def fetchall(self):
        return list(self.session_ids)


class _FakeAdminConnection:
    def __init__(self, statements, counts, session_ids) -> None:
        self.statements = statements
        self.counts = counts
        self.session_ids = session_ids

    def cursor(self):
        return _MogrifyCursor(_deferred_connection(), self.statements, self.counts, self.session_ids)

    def close(self):
        return None


class MysqlCleanupMogrifyTests(unittest.TestCase):
    def test_presence_template_binds_host_wildcard_instead_of_formatting_it(self):
        from codenavi_sql.execution.readonly_dialect_provisioner import mysql_user_presence_sql

        role = "codenavi_ro_0123456789abcdef"
        statement, params = mysql_user_presence_sql(role)
        self.assertEqual(params, (role, "%", "localhost"))
        self.assertNotIn(role, statement)
        self.assertNotIn("%", statement.replace("%s", ""))
        formatted = Cursor(_deferred_connection()).mogrify(statement, params)
        self.assertEqual(
            formatted,
            f"SELECT COUNT(*) FROM mysql.user WHERE User = '{role}' AND {HOST_CLAUSE}",
        )

    def test_bound_host_values_keep_hostile_role_text_inside_the_literal(self):
        from codenavi_sql.execution.readonly_dialect_provisioner import mysql_user_presence_sql

        statement, _params = mysql_user_presence_sql("placeholder")
        formatted = Cursor(_deferred_connection()).mogrify(statement, ("x' OR 1=1", "%", "localhost"))
        self.assertIn("'x\\' OR 1=1'", formatted)
        self.assertIn(HOST_CLAUSE, formatted)

    def test_cleanup_mysql_runs_mogrify_safe_presence_lookup_and_drops_the_role(self):
        guard = ReadonlyGuard(ReadonlyTarget("mysql", "127.0.0.1", 3306, "admin", "pw", "codenavi"), "job-p52")
        statements: list[str] = []
        conn = _FakeAdminConnection(statements, [(1,), (0,)], [(42,)])
        with patch.object(guard, "_admin_connection", return_value=conn):
            result = guard.cleanup()
        self.assertEqual(result, {"roleRemoved": True, "schemaRemoved": False})
        self.assertEqual(
            statements[0],
            f"SELECT COUNT(*) FROM mysql.user WHERE User = '{guard.role}' AND {HOST_CLAUSE}",
        )
        self.assertIn(f"DROP USER IF EXISTS '{guard.role}'@'%'", statements)


if __name__ == "__main__":
    unittest.main()

"""Dual-dialect (PostgreSQL/MySQL) read-only role + trial schema provisioning helpers.

Owns `codenavi_ro_*` role and `trial_*` schema DDL, connection factories, error
mapping and idempotent drop/cleanup. `ReadonlyGuard` composes this mixin so the
public facade in readonly_guard.py stays unchanged.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import os
import re
import secrets
import threading
from typing import Any

from ..contracts.errors import JudgeError


IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,62}\Z")
DEFAULT_IDLE_TRANSACTION_TIMEOUT_MS = 3000
# Ephemeral slot identifiers recorded in ownership manifests. Role names accept
# both the current 24-hex forms and legacy 32-hex forms for safe upgrades.
EPHEMERAL_DATABASE = re.compile(r"codenavi_[a-f0-9]{32}\Z")
EPHEMERAL_ROLE = re.compile(r"cn[ac]_(?:[a-f0-9]{24}|[a-f0-9]{32})\Z")
MYSQL_USER_HOSTS = ("%", "localhost")


def _value_size(value: Any) -> int:
    if value is None:
        return 1
    if isinstance(value, (bytes, bytearray, memoryview)):
        return len(bytes(value))
    if isinstance(value, str):
        return len(value.encode("utf-8"))
    return len(str(value).encode("utf-8"))


def _validate_identifier(value: str) -> str:
    if not isinstance(value, str) or not IDENTIFIER.fullmatch(value):
        raise JudgeError("INVALID_READONLY_IDENTIFIER")
    return value


def _positive_int(value: Any, code: str = "INVALID_READ_QUOTA") -> int:
    if type(value) is not int or value <= 0:
        raise JudgeError(code)
    return value

def _pg_connect(target: ReadonlyTarget, user: str, password: str, *, autocommit: bool, connect_timeout: int = 5):
    import psycopg

    kwargs: dict[str, Any] = {
        "dbname": target.database,
        "user": user,
        "password": password,
        "connect_timeout": connect_timeout,
        "autocommit": autocommit,
    }
    if target.port is not None:
        kwargs["host"] = target.host or "127.0.0.1"
        kwargs["port"] = int(target.port)
    else:
        kwargs["host"] = target.host
    return psycopg.connect(**kwargs)

def _mysql_connect(target: ReadonlyTarget, user: str, password: str, *, connect_timeout: int = 5, read_timeout: int = 30, write_timeout: int = 30, database: str | None = None):
    import pymysql

    kw: dict[str, Any] = {
        "user": user,
        "password": password,
        "database": target.database if database is None else database,
        "charset": "utf8mb4",
        "collation": "utf8mb4_0900_bin",
        "autocommit": True,
        "connect_timeout": connect_timeout,
        "read_timeout": read_timeout,
        "write_timeout": write_timeout,
        "local_infile": False,
        "client_flag": 0,
    }
    if target.unix_socket:
        kw["unix_socket"] = target.unix_socket
    else:
        kw["host"] = target.host or "127.0.0.1"
        kw["port"] = int(target.port or 0)
    return pymysql.connect(**kw)

def _mysql_user_sql(job: ReadonlyJob) -> str:
    _validate_identifier(job.role)
    if job.user_host not in {"%", "localhost"}:
        raise JudgeError("INVALID_READONLY_HOST")
    return f"'{job.role}'@'{job.user_host}'"


def mysql_user_presence_sql(role: str) -> tuple[str, tuple[str, str, str]]:
    """Statement and parameters counting `role` across both `mysql.user` hosts.

    The `%` host wildcard is bound as a parameter, never written into the
    template: PyMySQL formats every statement that carries arguments through
    `query % escaped_args`, where a literal `%` is a format specifier and raises
    ProgrammingError ("not enough arguments for format string"). Binding also
    keeps the role out of the SQL text.
    """
    return (
        "SELECT COUNT(*) FROM mysql.user WHERE User = %s AND Host IN (%s, %s)",
        (role, "%", "localhost"),
    )


def pg_role_exists(admin, role: str) -> bool:
    """Report whether PostgreSQL still knows `role` (no implicit failure)."""
    row = admin.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone()
    return row is not None


def drop_pg_owned_by(admin, role: str) -> None:
    """Drop a role's owned objects only when the role still exists.

    PostgreSQL raises UndefinedObject for `DROP OWNED BY` on a role that a
    prior attempt, early unwind or standby reaper already removed, which would
    otherwise quarantine a healthy slot and overwrite a WA/CANCELED verdict with
    SE/SLOT_CLEANUP_FAILED.
    """
    if not pg_role_exists(admin, role):
        return
    import psycopg
    from psycopg import sql

    try:
        admin.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(role)))
    except psycopg.errors.UndefinedObject:
        # Lost the race with another cleanup between check and DROP.
        return


def cleanup_postgresql_ephemeral(admin, database: str, roles, *, drop_owned_by=None) -> None:
    """Terminate sessions, drop the ephemeral database, then drop owned roles."""
    if not isinstance(database, str) or not IDENTIFIER.fullmatch(database):
        raise JudgeError("INVALID_SLOT_DATABASE")
    from psycopg import sql

    admin.execute(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()",
        (database,),
    )
    admin.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(database)))
    owned_by = drop_owned_by or drop_pg_owned_by
    for role in roles:
        if not isinstance(role, str) or not IDENTIFIER.fullmatch(role):
            continue
        owned_by(admin, role)
        admin.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


def mysql_kill_sessions(cursor, *, database: str | None = None, user: str | None = None) -> None:
    """KILL matching MySQL sessions, tolerating 1094 (the session already ended)."""
    if database is None and user is None:
        return
    clauses = []
    params: list[Any] = []
    if user is not None:
        clauses.append("user = %s")
        params.append(user)
    if database is not None:
        clauses.append("db = %s")
        params.append(database)
    clauses.append("id <> connection_id()")
    cursor.execute("SELECT id FROM information_schema.processlist WHERE " + " AND ".join(clauses), tuple(params))
    for (conn_id,) in cursor.fetchall():
        try:
            thread_id = int(conn_id)
        except (TypeError, ValueError):
            continue
        try:
            cursor.execute(f"KILL {thread_id}")
        except Exception as exc:  # noqa: BLE001 - errno 1094 is the only tolerated race
            if getattr(exc, "args", ()) and exc.args[0] == 1094:
                continue
            raise


def drop_mysql_user(cursor, role: str, hosts=MYSQL_USER_HOSTS) -> None:
    if not isinstance(role, str) or not IDENTIFIER.fullmatch(role):
        raise JudgeError("INVALID_READONLY_IDENTIFIER")
    for host in hosts:
        if host not in MYSQL_USER_HOSTS:
            raise JudgeError("INVALID_READONLY_HOST")
        cursor.execute(f"DROP USER IF EXISTS '{role}'@'{host}'")


def drop_mysql_database(cursor, database: str) -> None:
    if not isinstance(database, str) or not IDENTIFIER.fullmatch(database):
        raise JudgeError("INVALID_READONLY_IDENTIFIER")
    cursor.execute(f"DROP DATABASE IF EXISTS `{database}`")


def cleanup_mysql_ephemeral(cursor, database: str, roles) -> None:
    """KILL database sessions, drop the database and remove both role hosts."""
    if not isinstance(database, str) or not IDENTIFIER.fullmatch(database):
        raise JudgeError("INVALID_SLOT_DATABASE")
    valid_roles = [role for role in roles if isinstance(role, str) and IDENTIFIER.fullmatch(role)]
    mysql_kill_sessions(cursor, database=database)
    drop_mysql_database(cursor, database)
    for role in valid_roles:
        drop_mysql_user(cursor, role)

def _with_engine_detail(mapped: JudgeError, exc: Exception, code: Any) -> JudgeError:
    mapped.engine_code = code
    mapped.engine_class = type(exc).__name__
    return mapped

def _map_postgresql_error(exc: Exception) -> JudgeError:
    sqlstate = getattr(exc, "sqlstate", None)
    if sqlstate == "57014":
        return JudgeError("SQL_QUERY_TIMEOUT", "TLE")
    if sqlstate in {"42501", "25006"}:
        return JudgeError("SQL_PERMISSION_DENIED", "RE")
    if sqlstate == "42601":
        return JudgeError("SQL_SYNTAX_ERROR", "RE")
    if sqlstate == "53100":
        return JudgeError("SQL_DISK_SPACE_EXHAUSTED", "SE")
    return JudgeError("SQL_EXECUTION_ERROR", "RE")

def _map_mysql_error(exc: Exception) -> JudgeError:
    args = getattr(exc, "args", ())
    number = args[0] if args else None
    detail = args[1] if len(args) > 1 and isinstance(args[1], str) else ""
    if number == 28 or "OS errno 28" in detail:
        return JudgeError("SQL_DISK_SPACE_EXHAUSTED", "SE")
    if number == 24 or "OS errno 24" in detail:
        return JudgeError("SQL_FILE_DESCRIPTOR_LIMIT", "SE")
    if number in {3024, 1317}:
        return JudgeError("SQL_QUERY_TIMEOUT", "TLE")
    if number in {1064, 1149}:
        return JudgeError("SQL_SYNTAX_ERROR", "RE")
    if number in {1044, 1045, 1142, 1143, 1227, 1290, 1370, 1792}:
        return JudgeError("SQL_PERMISSION_DENIED", "RE")
    return JudgeError("SQL_EXECUTION_ERROR", "RE")

class _DialectProvisioner:
    """Dialect-specific role/schema provisioning and idempotent cleanup."""
    def provision(self, schema_statements: list[str], seed_statements: list[str] | None = None, cancel: threading.Event | None = None) -> dict:
        """Create the per-job schema, load its trial data, then create/grant the read-only role."""
        if self._cleaned:
            raise JudgeError("READONLY_JOB_CLEANED")
        if self._provisioned:
            raise JudgeError("READONLY_JOB_ALREADY_PROVISIONED")
        schema_statements = list(schema_statements or [])
        seed_statements = list(seed_statements or [])
        if not schema_statements:
            raise JudgeError("INVALID_FIXTURE")
        self._check_cancel(cancel)
        if self.target.dialect == "postgresql":
            self._provision_postgresql(schema_statements, seed_statements, cancel)
        else:
            self._provision_mysql(schema_statements, seed_statements, cancel)
        self._provisioned = True
        return {"dialect": self.target.dialect, "schema": self.schema, "role": self.role, "statementTimeoutMs": self.statement_timeout_ms, "maxRows": self.max_rows, "maxReadBytes": self.max_read_bytes}

    def _provision_postgresql(self, schema_statements: list[str], seed_statements: list[str], cancel: threading.Event | None) -> None:
        from psycopg import sql as pgsql

        conn = self._admin_connection()
        try:
            with conn.cursor() as cursor:
                cursor.execute(pgsql.SQL("CREATE SCHEMA {}").format(pgsql.Identifier(self.schema)))
                cursor.execute(pgsql.SQL("SET search_path TO {}, pg_catalog").format(pgsql.Identifier(self.schema)))
                for statement in schema_statements + seed_statements:
                    self._check_cancel(cancel)
                    cursor.execute(statement)
                cursor.execute(pgsql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(pgsql.Identifier(self.target.database)))
                cursor.execute(pgsql.SQL("REVOKE CREATE, TEMP ON DATABASE {} FROM PUBLIC").format(pgsql.Identifier(self.target.database)))
                cursor.execute(pgsql.SQL("REVOKE ALL ON SCHEMA public FROM PUBLIC"))
                cursor.execute(pgsql.SQL("REVOKE ALL ON SCHEMA {} FROM PUBLIC").format(pgsql.Identifier(self.schema)))
                cursor.execute(pgsql.SQL("REVOKE ALL ON ALL TABLES IN SCHEMA {} FROM PUBLIC").format(pgsql.Identifier(self.schema)))
                cursor.execute(pgsql.SQL("REVOKE ALL ON ALL SEQUENCES IN SCHEMA {} FROM PUBLIC").format(pgsql.Identifier(self.schema)))
                cursor.execute(
                    pgsql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD {}").format(
                        pgsql.Identifier(self.role), pgsql.Literal(self.job.password)
                    )
                )
                cursor.execute(pgsql.SQL("ALTER ROLE {} SET search_path = {}, pg_catalog").format(pgsql.Identifier(self.role), pgsql.Identifier(self.schema)))
                cursor.execute(pgsql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("ALTER ROLE {} SET statement_timeout = {}").format(pgsql.Identifier(self.role), pgsql.Literal(f"{self.statement_timeout_ms}ms")))
                cursor.execute(pgsql.SQL("ALTER ROLE {} SET lock_timeout = {}").format(pgsql.Identifier(self.role), pgsql.Literal(f"{self.lock_timeout_ms}ms")))
                cursor.execute(
                    pgsql.SQL("ALTER ROLE {} SET idle_in_transaction_session_timeout = {}").format(
                        pgsql.Identifier(self.role), pgsql.Literal(f"{DEFAULT_IDLE_TRANSACTION_TIMEOUT_MS}ms")
                    )
                )
                cursor.execute(pgsql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(pgsql.Identifier(self.target.database), pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("REVOKE CREATE, TEMP ON DATABASE {} FROM {}").format(pgsql.Identifier(self.target.database), pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("REVOKE ALL ON SCHEMA public FROM {}").format(pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("GRANT USAGE ON SCHEMA {} TO {}").format(pgsql.Identifier(self.schema), pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA {} TO {}").format(pgsql.Identifier(self.schema), pgsql.Identifier(self.role)))
                cursor.execute(pgsql.SQL("REVOKE ALL ON ALL SEQUENCES IN SCHEMA {} FROM {}").format(pgsql.Identifier(self.schema), pgsql.Identifier(self.role)))
        finally:
            conn.close()

    def _provision_mysql(self, schema_statements: list[str], seed_statements: list[str], cancel: threading.Event | None) -> None:
        conn = self._admin_connection()
        try:
            with conn.cursor() as cursor:
                cursor.execute(
                    f"CREATE DATABASE `{self.schema}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin"
                )
                cursor.execute(f"USE `{self.schema}`")
                for statement in schema_statements + seed_statements:
                    self._check_cancel(cancel)
                    cursor.execute(statement)
                user_sql = _mysql_user_sql(self.job)
                cursor.execute(f"CREATE USER {user_sql.replace('%', '%%')} IDENTIFIED BY %s", (self.job.password,))
                cursor.execute(f"REVOKE ALL PRIVILEGES, GRANT OPTION FROM {user_sql}")
                cursor.execute(f"GRANT SELECT ON `{self.schema}`.* TO {user_sql}")
        finally:
            conn.close()

    def role_exists(self) -> bool:
        conn = self._admin_connection()
        try:
            with conn.cursor() as cursor:
                if self.target.dialect == "postgresql":
                    cursor.execute("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = %s)", (self.role,))
                    return bool(cursor.fetchone()[0])
                cursor.execute("SELECT COUNT(*) FROM mysql.user WHERE User = %s AND Host = %s", (self.role, self.job.user_host))
                return int(cursor.fetchone()[0]) > 0
        finally:
            conn.close()

    def schema_exists(self) -> bool:
        conn = self._admin_connection()
        try:
            with conn.cursor() as cursor:
                if self.target.dialect == "postgresql":
                    cursor.execute("SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname = %s)", (self.schema,))
                    return bool(cursor.fetchone()[0])
                cursor.execute("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s", (self.schema,))
                return int(cursor.fetchone()[0]) > 0
        finally:
            conn.close()

    def cleanup(self) -> dict:
        """Deterministically drop the generated role and schema; safe to call repeatedly."""
        if self.target.dialect == "postgresql":
            return self._cleanup_postgresql()
        return self._cleanup_mysql()

    def _cleanup_postgresql(self) -> dict:
        from psycopg import sql as pgsql

        conn = self._admin_connection()
        role_removed = False
        schema_removed = False
        try:
            with conn.cursor() as cursor:
                cursor.execute("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = %s)", (self.role,))
                if cursor.fetchone()[0]:
                    cursor.execute(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = %s AND pid <> pg_backend_pid()",
                        (self.role,),
                    )
                    cursor.execute(pgsql.SQL("DROP OWNED BY {}").format(pgsql.Identifier(self.role)))
                    cursor.execute(pgsql.SQL("DROP ROLE {}").format(pgsql.Identifier(self.role)))
                    role_removed = True
                cursor.execute("SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname = %s)", (self.schema,))
                if cursor.fetchone()[0]:
                    cursor.execute(pgsql.SQL("DROP SCHEMA {} CASCADE").format(pgsql.Identifier(self.schema)))
                    schema_removed = True
        finally:
            conn.close()
        self._cleaned = True
        return {"roleRemoved": role_removed, "schemaRemoved": schema_removed}

    def _cleanup_mysql(self) -> dict:
        conn = self._admin_connection()
        role_removed = False
        schema_removed = False
        try:
            with conn.cursor() as cursor:
                statement, params = mysql_user_presence_sql(self.role)
                cursor.execute(statement, params)
                if int(cursor.fetchone()[0]) > 0:
                    mysql_kill_sessions(cursor, user=self.role, database=self.schema)
                    drop_mysql_user(cursor, self.role)
                    role_removed = True
                cursor.execute("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s", (self.schema,))
                if int(cursor.fetchone()[0]) > 0:
                    mysql_kill_sessions(cursor, database=self.schema)
                    drop_mysql_database(cursor, self.schema)
                    schema_removed = True
        finally:
            conn.close()
        self._cleaned = True
        return {"roleRemoved": role_removed, "schemaRemoved": schema_removed}

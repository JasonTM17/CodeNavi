"""Per-job read-only SQL role, trial schema, read quota and deterministic cleanup.

This module complements the disposable slot profile: each job gets its own
schema/database, a generated read-only login scoped to that schema, a bounded
read helper with row/byte quota enforcement, and idempotent cleanup that drops
the generated role and schema. Generated passwords never appear in repr,
logs or exception messages.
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

SUPPORTED_DIALECTS = ("postgresql", "mysql")
IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,62}\Z")
ROLE_PREFIX = "codenavi_ro_"
SCHEMA_PREFIX = "trial_"
DIGEST_LENGTH = 20
DEFAULT_STATEMENT_TIMEOUT_MS = 2000
DEFAULT_LOCK_TIMEOUT_MS = 250
DEFAULT_IDLE_TRANSACTION_TIMEOUT_MS = 3000
DEFAULT_MAX_ROWS = 10_000
DEFAULT_MAX_READ_BYTES = 8 * 1024 * 1024


class ReadQuotaExceeded(JudgeError):
    """Explicit over-quota read error carrying the configured limit and observed value."""

    def __init__(self, quota: str, limit: int, observed: int) -> None:
        code = "SQL_ROW_QUOTA_EXCEEDED" if quota == "rows" else "SQL_READ_BYTE_QUOTA_EXCEEDED"
        super().__init__(code, "OLE")
        self.quota = quota
        self.limit = limit
        self.observed = observed


@dataclass(frozen=True)
class ReadonlyTarget:
    """Connection target for the slot-scoped admin account used only for provisioning."""

    dialect: str
    host: str | None
    port: int | None
    admin_user: str
    admin_password: str = field(repr=False)
    database: str = "codenavi"
    unix_socket: str | None = None

    @classmethod
    def from_slot(cls, slot: Any, dialect: str) -> "ReadonlyTarget":
        if dialect not in SUPPORTED_DIALECTS:
            raise JudgeError("UNSUPPORTED_DIALECT", "RE")
        if slot.tcp_port is not None:
            admin_user = "codenavi_bootstrap" if dialect == "postgresql" else "root"
            return cls(dialect, "127.0.0.1", int(slot.tcp_port), admin_user, slot.password, "codenavi")
        if dialect == "postgresql":
            return cls(dialect, str(slot.socket_path), None, "codenavi_bootstrap", slot.password, "codenavi")
        return cls(dialect, None, None, "root", slot.password, "codenavi", str(slot.socket_path / "mysql.sock"))


@dataclass(frozen=True)
class ReadonlyJob:
    """Generated per-job identity. The password is excluded from repr."""

    dialect: str
    schema: str
    role: str
    password: str = field(repr=False)
    user_host: str = "%"


@dataclass(frozen=True)
class ReadResult:
    columns: tuple[str, ...]
    rows: tuple[tuple[Any, ...], ...]
    byte_count: int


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


class ReadonlyGuard:
    """Owns one per-job read-only role/schema lifecycle for PostgreSQL or MySQL."""

    def __init__(
        self,
        target: ReadonlyTarget,
        job_id: str,
        *,
        statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS,
        lock_timeout_ms: int = DEFAULT_LOCK_TIMEOUT_MS,
        max_rows: int = DEFAULT_MAX_ROWS,
        max_read_bytes: int = DEFAULT_MAX_READ_BYTES,
        namespace: str | None = None,
    ) -> None:
        if not isinstance(target, ReadonlyTarget) or target.dialect not in SUPPORTED_DIALECTS:
            raise JudgeError("UNSUPPORTED_DIALECT", "RE")
        if not isinstance(job_id, str) or not job_id or len(job_id) > 128:
            raise JudgeError("INVALID_JOB_ID")
        _positive_int(statement_timeout_ms)
        _positive_int(lock_timeout_ms)
        _positive_int(max_rows)
        _positive_int(max_read_bytes)
        token = namespace if isinstance(namespace, str) and namespace else secrets.token_hex(8)
        digest = hashlib.sha256(
            f"codenavi-readonly-guard:{target.dialect}:{target.database}:{token}:{job_id}".encode("utf-8")
        ).hexdigest()[:DIGEST_LENGTH]
        self.target = target
        self.job_id = job_id
        self.statement_timeout_ms = statement_timeout_ms
        self.lock_timeout_ms = lock_timeout_ms
        self.max_rows = max_rows
        self.max_read_bytes = max_read_bytes
        schema = _validate_identifier(SCHEMA_PREFIX + digest)
        user_host = "%" if target.port is not None or not target.unix_socket else "localhost"
        role = _validate_identifier(ROLE_PREFIX + digest)
        self.job = ReadonlyJob(target.dialect, schema, role, secrets.token_urlsafe(32), user_host)
        self._provisioned = False
        self._cleaned = False

    def __repr__(self) -> str:
        return f"ReadonlyGuard(dialect={self.target.dialect!r}, schema={self.job.schema!r}, role={self.job.role!r})"

    @property
    def dialect(self) -> str:
        return self.target.dialect

    @property
    def schema(self) -> str:
        return self.job.schema

    @property
    def role(self) -> str:
        return self.job.role

    def _admin_connection(self):
        if self.target.dialect == "postgresql":
            return _pg_connect(self.target, self.target.admin_user, self.target.admin_password, autocommit=True)
        return _mysql_connect(self.target, self.target.admin_user, self.target.admin_password)

    def _job_connection(self, *, autocommit: bool):
        if self.target.dialect == "postgresql":
            return _pg_connect(self.target, self.job.role, self.job.password, autocommit=autocommit)
        return _mysql_connect(self.target, self.job.role, self.job.password, database=self.job.schema)

    def _check_cancel(self, cancel: threading.Event | None) -> None:
        if cancel is not None and cancel.is_set():
            raise JudgeError("CANCELED")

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

    def execute_read(
        self,
        source: str,
        *,
        max_rows: int | None = None,
        max_read_bytes: int | None = None,
        cancel: threading.Event | None = None,
    ) -> ReadResult:
        """Run one streaming read as the per-job role with row and byte quotas."""
        if not isinstance(source, str) or not source.strip():
            raise JudgeError("SQL_SYNTAX_ERROR", "RE")
        if self._cleaned:
            raise JudgeError("READONLY_JOB_CLEANED")
        if not self._provisioned:
            raise JudgeError("READONLY_JOB_NOT_READY")
        self._check_cancel(cancel)
        rows_limit = self.max_rows if max_rows is None else min(_positive_int(max_rows), self.max_rows)
        bytes_limit = self.max_read_bytes if max_read_bytes is None else min(_positive_int(max_read_bytes), self.max_read_bytes)
        if self.target.dialect == "postgresql":
            return self._execute_read_postgresql(source, rows_limit, bytes_limit, cancel=cancel)
        return self._execute_read_mysql(source, rows_limit, bytes_limit, cancel=cancel)

    def _execute_read_postgresql(
        self,
        source: str,
        rows_limit: int,
        bytes_limit: int,
        *,
        cancel: threading.Event | None = None,
    ) -> ReadResult:
        import psycopg
        from psycopg import sql as pgsql

        conn = self._job_connection(autocommit=False)
        try:
            with conn.cursor() as control:
                control.execute("SET TRANSACTION READ ONLY")
                control.execute(pgsql.SQL("SET LOCAL statement_timeout = {}").format(pgsql.Literal(f"{self.statement_timeout_ms}ms")))
                control.execute(pgsql.SQL("SET LOCAL lock_timeout = {}").format(pgsql.Literal(f"{self.lock_timeout_ms}ms")))
                control.execute(pgsql.SQL("SET LOCAL search_path TO {}, pg_catalog").format(pgsql.Identifier(self.schema)))
            rows: list[tuple[Any, ...]] = []
            total_bytes = 0
            observed_rows = 0
            with conn.cursor(name="codenavi_ro_result") as cursor:
                cursor.itersize = 1
                cursor.execute(source)
                description = cursor.description or ()
                if not description:
                    raise JudgeError("SQL_TABLE_RESULT_REQUIRED", "RE")
                columns = tuple(item.name for item in description)
                for raw_row in cursor:
                    self._check_cancel(cancel)
                    observed_rows += 1
                    if observed_rows > rows_limit:
                        raise ReadQuotaExceeded("rows", rows_limit, observed_rows)
                    total_bytes += sum(_value_size(value) for value in raw_row)
                    if total_bytes > bytes_limit:
                        raise ReadQuotaExceeded("bytes", bytes_limit, total_bytes)
                    rows.append(tuple(raw_row))
            return ReadResult(columns, tuple(rows), total_bytes)
        except JudgeError:
            raise
        except psycopg.Error as exc:
            raise _with_engine_detail(_map_postgresql_error(exc), exc, getattr(exc, "sqlstate", None)) from None
        finally:
            conn.close()

    def _execute_read_mysql(
        self,
        source: str,
        rows_limit: int,
        bytes_limit: int,
        *,
        cancel: threading.Event | None = None,
    ) -> ReadResult:
        import pymysql

        conn = self._job_connection(autocommit=True)
        cursor = None
        try:
            with conn.cursor() as control:
                control.execute("SET SESSION time_zone = '+00:00'")
                control.execute("SET SESSION max_execution_time = %s", (self.statement_timeout_ms,))
                control.execute("SET SESSION innodb_lock_wait_timeout = 1")
                control.execute("SET SESSION TRANSACTION READ ONLY")
                control.execute("START TRANSACTION READ ONLY")
            cursor = conn.cursor(pymysql.cursors.SSCursor)
            cursor.execute(source)
            fields = cursor._result.fields if cursor._result is not None else ()
            if not fields:
                raise JudgeError("SQL_TABLE_RESULT_REQUIRED", "RE")
            columns = tuple(field.name for field in fields)
            rows: list[tuple[Any, ...]] = []
            total_bytes = 0
            observed_rows = 0
            try:
                for raw_row in cursor:
                    self._check_cancel(cancel)
                    observed_rows += 1
                    if observed_rows > rows_limit:
                        raise ReadQuotaExceeded("rows", rows_limit, observed_rows)
                    total_bytes += sum(_value_size(value) for value in raw_row)
                    if total_bytes > bytes_limit:
                        raise ReadQuotaExceeded("bytes", bytes_limit, total_bytes)
                    rows.append(tuple(raw_row))
            except (ReadQuotaExceeded, JudgeError):
                if cursor._result is not None:
                    cursor._result.unbuffered_active = False
                try:
                    conn.close()
                except Exception:
                    pass
                raise
            return ReadResult(columns, tuple(rows), total_bytes)
        except JudgeError:
            raise
        except pymysql.MySQLError as exc:
            number = exc.args[0] if exc.args else None
            raise _with_engine_detail(_map_mysql_error(exc), exc, number) from None
        finally:
            if cursor is not None:
                try:
                    cursor.close()
                except Exception:
                    pass
            try:
                if conn.open:
                    conn.close()
            except Exception:
                pass

    def attempt(self, source: str, *, fetch: bool = False) -> dict:
        """Execute one statement as the per-job role and return only engine status/codes."""
        if not isinstance(source, str) or not source.strip():
            raise JudgeError("SQL_SYNTAX_ERROR", "RE")
        if self._cleaned:
            raise JudgeError("READONLY_JOB_CLEANED")
        if not self._provisioned:
            raise JudgeError("READONLY_JOB_NOT_READY")
        if self.target.dialect == "postgresql":
            import psycopg

            conn = self._job_connection(autocommit=True)
            try:
                with conn.cursor() as cursor:
                    cursor.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
                    cursor.execute(source)
                    row_count = len(cursor.fetchall()) if fetch and cursor.description else 0
                return {"ok": True, "rowCount": row_count}
            except psycopg.Error as exc:
                return {
                    "ok": False,
                    "engine": "postgresql",
                    "errorCode": getattr(exc, "sqlstate", None),
                    "errorClass": type(exc).__name__,
                    "mappedCode": _map_postgresql_error(exc).code,
                    "mappedVerdict": _map_postgresql_error(exc).verdict,
                }
            finally:
                conn.close()
        import pymysql

        conn = self._job_connection(autocommit=True)
        try:
            with conn.cursor() as cursor:
                cursor.execute("SET SESSION TRANSACTION READ ONLY")
                cursor.execute(source)
                row_count = len(cursor.fetchall()) if fetch and cursor.description else 0
            return {"ok": True, "rowCount": row_count}
        except pymysql.MySQLError as exc:
            number = exc.args[0] if exc.args else None
            mapped = _map_mysql_error(exc)
            return {
                "ok": False,
                "engine": "mysql",
                "errorCode": number,
                "errorClass": type(exc).__name__,
                "mappedCode": mapped.code,
                "mappedVerdict": mapped.verdict,
            }
        finally:
            try:
                if conn.open:
                    conn.close()
            except Exception:
                pass

    def session_identity(self) -> dict:
        """Return normalized session identity fields for the per-job connection."""
        if not self._provisioned or self._cleaned:
            raise JudgeError("READONLY_JOB_NOT_READY")
        if self.target.dialect == "postgresql":
            result = self.execute_read("SELECT current_user, session_user, current_setting('statement_timeout'), current_setting('transaction_read_only')")
            current_user, session_user, statement_timeout, read_only = result.rows[0]
            return {
                "currentUser": str(current_user),
                "sessionUser": str(session_user),
                "statementTimeoutSetting": str(statement_timeout),
                "transactionReadOnly": str(read_only),
                "isPerJobRole": str(current_user) == self.role and str(session_user) == self.role,
                "differsFromAdmin": str(current_user) != self.target.admin_user,
            }
        result = self.execute_read("SELECT CURRENT_USER(), USER(), @@SESSION.max_execution_time, @@SESSION.time_zone")
        current_user, login_user, max_execution_time, time_zone = result.rows[0]
        return {
            "currentUser": str(current_user),
            "sessionUser": str(login_user),
            "statementTimeoutMs": int(max_execution_time),
            "timeZone": str(time_zone),
            "isPerJobRole": str(current_user).split("@", 1)[0] == self.role and str(login_user).split("@", 1)[0] == self.role,
            "differsFromAdmin": str(current_user).split("@", 1)[0] != self.target.admin_user,
        }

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
                user_sql = _mysql_user_sql(self.job)
                cursor.execute("SELECT COUNT(*) FROM mysql.user WHERE User = %s AND Host = %s", (self.role, self.job.user_host))
                if int(cursor.fetchone()[0]) > 0:
                    cursor.execute(
                        "SELECT ID FROM information_schema.PROCESSLIST WHERE USER = %s AND DB = %s AND ID <> CONNECTION_ID()",
                        (self.role, self.schema),
                    )
                    for (conn_id,) in cursor.fetchall():
                        cursor.execute(f"KILL {int(conn_id)}")
                    cursor.execute(f"DROP USER IF EXISTS {user_sql}")
                    role_removed = True
                cursor.execute("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s", (self.schema,))
                if int(cursor.fetchone()[0]) > 0:
                    cursor.execute(
                        "SELECT ID FROM information_schema.PROCESSLIST WHERE DB = %s AND ID <> CONNECTION_ID()",
                        (self.schema,),
                    )
                    for (conn_id,) in cursor.fetchall():
                        cursor.execute(f"KILL {int(conn_id)}")
                    cursor.execute(f"DROP DATABASE IF EXISTS `{self.schema}`")
                    schema_removed = True
        finally:
            conn.close()
        self._cleaned = True
        return {"roleRemoved": role_removed, "schemaRemoved": schema_removed}


def open_reader(target: ReadonlyTarget, job: ReadonlyJob, *, statement_timeout_ms: int = DEFAULT_STATEMENT_TIMEOUT_MS):
    """Open a raw connection as the generated read-only job identity (for external probes)."""
    if target.dialect == "postgresql":
        return _pg_connect(target, job.role, job.password, autocommit=True)
    return _mysql_connect(target, job.role, job.password, database=job.schema)

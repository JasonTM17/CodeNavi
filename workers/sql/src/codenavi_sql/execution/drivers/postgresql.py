"""PostgreSQL native driver, restricted fixture author and nonowner candidate."""
from __future__ import annotations

import threading
import time

import psycopg
from psycopg import sql

from ...contracts.codec import collect, driver_cell, Table
from ...contracts.payload import Column, SqlSpec
from ...contracts.errors import JudgeError
from ..slots import Slot
from .common import final_socket_ready, guarded, wait_ready

TYPES = {16: "boolean", 20: "integer", 21: "integer", 23: "integer", 25: "text", 1042: "text", 1043: "text", 700: "float", 701: "float", 1700: "decimal", 1082: "date", 1114: "timestamp", 1184: "instant"}
SAFE_FUNCTIONS = "abs ceil ceiling floor round sum avg min max count rank row_number dense_rank lag lead ntile first_value last_value nth_value lower upper length char_length character_length substring btrim ltrim rtrim concat concat_ws date_trunc extract date_part int2 int4 int8 numeric float4 float8 text varchar bpchar date timestamp timestamptz".split()


def _connect(slot: Slot, user: str, password: str):
    if slot.port is None and slot.tcp_port is None and not final_socket_ready(slot, ".s.PGSQL.5432"):
        raise psycopg.OperationalError("database initialization is still in progress")
    if slot.port is not None:
        target = {"host": slot.host, "port": int(slot.port)}
    elif slot.tcp_port is not None:
        target = {"host": "127.0.0.1", "port": slot.tcp_port}
    else:
        target = {"host": str(slot.socket_path)}
    return psycopg.connect(**target, dbname=slot.database, user=user, password=password, connect_timeout=1, autocommit=True, application_name="codenavi-sql")


def provision(slot: Slot, spec: SqlSpec, dataset: dict, cancel: threading.Event) -> dict:
    deadline = time.monotonic() + spec.limits.prepare_ms/1000
    admin = wait_ready(lambda: _connect(slot, slot.admin_user, slot.admin_password), slot, deadline, cancel)
    author_role, candidate_role = slot.author_role, slot.candidate_role
    role_list = f"{author_role}, {candidate_role}"
    def prepare() -> dict:
        with admin:
            version = admin.execute("SHOW server_version").fetchone()[0]
            # Fixed trusted bootstrap; author source never uses this identity.
            admin.execute(sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD {}").format(sql.Identifier(author_role), sql.Literal(slot.author_password)))
            admin.execute(sql.SQL("CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION PASSWORD {}").format(sql.Identifier(candidate_role), sql.Literal(slot.candidate_password)))
            admin.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(sql.Identifier(slot.database)))
            admin.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}, {}").format(sql.Identifier(slot.database), sql.Identifier(author_role), sql.Identifier(candidate_role)))
            admin.execute("REVOKE ALL ON SCHEMA public FROM PUBLIC")
            admin.execute(sql.SQL("CREATE SCHEMA exercise AUTHORIZATION {}").format(sql.Identifier(author_role)))
            admin.execute(sql.SQL("GRANT USAGE ON SCHEMA exercise TO {}").format(sql.Identifier(candidate_role)))
            admin.execute("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_catalog FROM PUBLIC")
            admin.execute(
                sql.SQL(
                    """
                    DO $$
                    DECLARE
                        sig regprocedure;
                    BEGIN
                        FOR sig IN
                            SELECT p.oid::regprocedure
                            FROM pg_proc p
                            WHERE p.pronamespace = 'pg_catalog'::regnamespace
                              AND (
                                p.proname = ANY({})
                                OR p.oid IN (SELECT oprcode FROM pg_operator WHERE oprcode <> 0)
                                OR p.oid IN (SELECT amproc FROM pg_amproc WHERE amproc <> 0)
                                OR p.oid IN (SELECT castfunc FROM pg_cast WHERE castfunc <> 0)
                                OR p.oid IN (SELECT aggtransfn FROM pg_aggregate WHERE aggtransfn <> 0)
                                OR p.oid IN (SELECT aggfinalfn FROM pg_aggregate WHERE aggfinalfn <> 0)
                                OR p.oid IN (SELECT aggcombinefn FROM pg_aggregate WHERE aggcombinefn <> 0)
                              )
                        LOOP
                            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', sig, {});
                        END LOOP;
                    END $$;
                    """
                ).format(sql.Literal(SAFE_FUNCTIONS), sql.Literal(role_list))
            )
            for role in (author_role, candidate_role):
                admin.execute(sql.SQL("ALTER ROLE {} SET search_path = pg_catalog, exercise").format(sql.Identifier(role)))
                admin.execute(sql.SQL("ALTER ROLE {} SET timezone = 'UTC'").format(sql.Identifier(role)))
                admin.execute(sql.SQL("ALTER ROLE {} SET statement_timeout = {}").format(sql.Identifier(role), sql.Literal(str(spec.limits.query_ms)+"ms")))
                admin.execute(sql.SQL("ALTER ROLE {} SET lock_timeout = {}").format(sql.Identifier(role), sql.Literal(str(spec.limits.lock_ms)+"ms")))
                admin.execute(sql.SQL("ALTER ROLE {} SET idle_in_transaction_session_timeout = '3000ms'").format(sql.Identifier(role)))
            with _connect(slot, author_role, slot.author_password) as author:
                author.execute("SET search_path = exercise, pg_catalog")
                seed_start = time.perf_counter()
                for statement in dataset["schema"] + dataset["seed"]:
                    if cancel.is_set():
                        raise JudgeError("CANCELED")
                    author.execute(statement, prepare=True)
                slot.seed_ms = (time.perf_counter() - seed_start) * 1000
            admin.execute(sql.SQL("REVOKE CREATE, TEMP ON DATABASE {} FROM {}").format(sql.Identifier(slot.database), sql.Identifier(candidate_role)))
            admin.execute(sql.SQL("ALTER ROLE {} SET default_transaction_read_only = on").format(sql.Identifier(candidate_role)))
            admin.execute(sql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA exercise TO {}").format(sql.Identifier(candidate_role)))
            admin.execute(sql.SQL("REVOKE ALL ON ALL SEQUENCES IN SCHEMA exercise FROM PUBLIC, {}").format(sql.Identifier(candidate_role)))
            return {"dialect": "postgresql", "serverVersion": version, "driverVersion": psycopg.__version__}
    try:
        return guarded(prepare, slot, cancel, max(1, int((deadline-time.monotonic())*1000)), timeout_code="FIXTURE_PREPARATION_TIMEOUT")
    except psycopg.Error:
        raise JudgeError("FIXTURE_PREPARATION_FAILED") from None


def execute(slot: Slot, spec: SqlSpec, source: str, cancel: threading.Event) -> Table:
    def query() -> Table:
        with _connect(slot, slot.candidate_role, slot.candidate_password) as connection:
            connection.autocommit = False
            with connection.cursor() as control:
                control.execute("SET TRANSACTION READ ONLY")
                control.execute("SET LOCAL search_path = pg_catalog, exercise")
            # psycopg 3.3.9 ServerCursor uses force_extended=True and describes
            # the portal before fetch, preserving metadata for empty results.
            with connection.cursor(name="codenavi_result", binary=True) as cursor:
                cursor.itersize = 1
                cursor.execute(source)
                columns = []
                for description in cursor.description or ():
                    kind = TYPES.get(description.type_code)
                    if kind is None:
                        raise JudgeError("UNSUPPORTED_RESULT_TYPE", "RE")
                    columns.append(Column(description.name, kind))
                if not columns:
                    raise JudgeError("SQL_TABLE_RESULT_REQUIRED", "RE")
                rows = ([driver_cell(value, column.type) for value, column in zip(row, columns)] for row in cursor)
                return collect(tuple(columns), rows, spec.limits)
    try:
        return guarded(query, slot, cancel, spec.limits.query_ms)
    except psycopg.Error as exc:
        if exc.sqlstate == "57014":
            raise JudgeError("SQL_QUERY_TIMEOUT", "TLE") from None
        if exc.sqlstate == "42601":
            raise JudgeError("SQL_SYNTAX_ERROR", "RE") from None
        if exc.sqlstate in {"42501", "25006"}:
            raise JudgeError("SQL_PERMISSION_DENIED", "RE") from None
        if exc.sqlstate == "53100":
            raise JudgeError("SQL_DISK_SPACE_EXHAUSTED", "SE") from None
        if isinstance(exc, psycopg.OperationalError):
            if slot.was_oom_killed():
                raise JudgeError("SQL_MEMORY_LIMIT", "MLE") from None
            raise JudgeError("ENGINE_CONNECTION_FAILED") from None
        raise JudgeError("SQL_EXECUTION_ERROR", "RE") from None

"""Native MySQL streaming driver with MULTI_STATEMENTS and LOCAL_FILES disabled."""
from __future__ import annotations

import threading
import time
from importlib.metadata import version

import pymysql
from pymysql.constants import CLIENT, FIELD_TYPE

from ...contracts.codec import collect, driver_cell, Table
from ...contracts.payload import Column, SqlSpec, SEMANTIC_TYPES
from ...contracts.errors import JudgeError
from ..slots import Slot
from .common import declared_column, final_socket_ready, guarded, wait_ready

TYPES = {FIELD_TYPE.TINY: "integer", FIELD_TYPE.SHORT: "integer", FIELD_TYPE.LONG: "integer", FIELD_TYPE.INT24: "integer", FIELD_TYPE.LONGLONG: "integer", FIELD_TYPE.DECIMAL: "decimal", FIELD_TYPE.NEWDECIMAL: "decimal", FIELD_TYPE.FLOAT: "float", FIELD_TYPE.DOUBLE: "float", FIELD_TYPE.STRING: "text", FIELD_TYPE.VAR_STRING: "text", FIELD_TYPE.VARCHAR: "text", FIELD_TYPE.BLOB: "text", FIELD_TYPE.TINY_BLOB: "text", FIELD_TYPE.MEDIUM_BLOB: "text", FIELD_TYPE.LONG_BLOB: "text", FIELD_TYPE.DATE: "date", FIELD_TYPE.DATETIME: "timestamp", FIELD_TYPE.TIMESTAMP: "instant", FIELD_TYPE.NULL: "text"}
# Bounded per-session/global limits for disposable candidate servers. MySQL
# limits cte_max_recursion_depth to 1000 by default; 32 preserves normal
# curriculum recursion depth (< 10) while stopping runaway recursive CTEs.
MYSQL_CTE_MAX_RECURSION_DEPTH = 32
MYSQL_MAX_ALLOWED_PACKET = 8 * 1024 * 1024
MYSQL_TEMPTABLE_MAX_RAM = 32 * 1024 * 1024
MYSQL_TMP_TABLE_SIZE = 16 * 1024 * 1024
MYSQL_MAX_HEAP_TABLE_SIZE = 16 * 1024 * 1024


def _read_timeout_seconds(limit_ms: int) -> float:
    """Derive the socket read timeout from the approved job limit.

    A fixed 5s timeout silently converted an approved 8s query into a worker
    failure, so the read window must cover the whole granted budget plus one
    second of scheduling slack, while never dropping below 5s.
    """
    try:
        budget = max(1, int(limit_ms)) / 1000.0
    except (TypeError, ValueError):
        return 5.0
    return round(max(5.0, budget + 1.0), 3)


def _connect(slot: Slot, user: str, password: str, read_timeout: float = 5.0):
    if slot.port is None and slot.tcp_port is None and not final_socket_ready(slot, "mysql.sock"):
        raise pymysql.err.OperationalError(2003, "database initialization is still in progress")
    if slot.port is not None:
        target = {"host": slot.host, "port": int(slot.port)}
    elif slot.tcp_port is not None:
        target = {"host": "127.0.0.1", "port": slot.tcp_port}
    else:
        target = {"unix_socket": str(slot.socket_path / "mysql.sock")}
    connection = pymysql.connect(**target, user=user, password=password, database=slot.database, charset="utf8mb4", collation="utf8mb4_0900_bin", autocommit=True, connect_timeout=1, read_timeout=read_timeout, write_timeout=5, local_infile=False, client_flag=0)
    if connection.client_flag & (CLIENT.MULTI_STATEMENTS | CLIENT.LOCAL_FILES):
        connection.close()
        raise JudgeError("UNSAFE_DRIVER_FLAGS")
    return connection


def provision(slot: Slot, spec: SqlSpec, dataset: dict, cancel: threading.Event) -> dict:
    deadline = time.monotonic() + spec.limits.prepare_ms/1000
    read_timeout = _read_timeout_seconds(spec.limits.prepare_ms)
    admin = wait_ready(lambda: _connect(slot, slot.admin_user, slot.admin_password, read_timeout), slot, deadline, cancel)
    author_role, candidate_role = slot.author_role, slot.candidate_role
    def prepare() -> dict:
        foreign = slot.port is not None or slot.tcp_port is not None
        user_host = "%" if foreign else "localhost"
        param_host = "%%" if foreign else "localhost"
        with admin:
            with admin.cursor() as cursor:
                cursor.execute("SELECT VERSION()")
                server_version = cursor.fetchone()[0]
                # max_allowed_packet's session value is read-only and
                # temptable_max_ram is global-only; set both before any
                # candidate/author connection is opened on this disposable server.
                cursor.execute("SET GLOBAL max_allowed_packet = %s", (MYSQL_MAX_ALLOWED_PACKET,))
                cursor.execute("SET GLOBAL temptable_max_ram = %s", (MYSQL_TEMPTABLE_MAX_RAM,))
                cursor.execute(f"CREATE USER '{author_role}'@'{param_host}' IDENTIFIED BY %s", (slot.author_password,))
                cursor.execute(f"CREATE USER '{candidate_role}'@'{param_host}' IDENTIFIED BY %s", (slot.candidate_password,))
                cursor.execute(f"GRANT CREATE, INSERT, SELECT, REFERENCES ON `{slot.database}`.* TO '{author_role}'@'{user_host}'")
            with _connect(slot, author_role, slot.author_password, read_timeout) as author:
                with author.cursor() as cursor:
                    cursor.execute("SET SESSION cte_max_recursion_depth = %s", (MYSQL_CTE_MAX_RECURSION_DEPTH,))
                    cursor.execute("SET SESSION max_execution_time = %s", (spec.limits.query_ms,))
                    cursor.execute("SET SESSION innodb_lock_wait_timeout = 1")
                    cursor.execute("SET SESSION tmp_table_size = %s", (MYSQL_TMP_TABLE_SIZE,))
                    cursor.execute("SET SESSION max_heap_table_size = %s", (MYSQL_MAX_HEAP_TABLE_SIZE,))
                    seed_start = time.perf_counter()
                    for statement in dataset["schema"] + dataset["seed"]:
                        if cancel.is_set():
                            raise JudgeError("CANCELED")
                        cursor.execute(statement)
                    slot.seed_ms = (time.perf_counter() - seed_start) * 1000
            with admin.cursor() as cursor:
                cursor.execute(f"GRANT SELECT ON `{slot.database}`.* TO '{candidate_role}'@'{user_host}'")
            return {"dialect": "mysql", "serverVersion": server_version, "driverVersion": version("PyMySQL")}
    try:
        return guarded(prepare, slot, cancel, max(1, int((deadline-time.monotonic())*1000)), timeout_code="FIXTURE_PREPARATION_TIMEOUT")
    except pymysql.MySQLError:
        raise JudgeError("FIXTURE_PREPARATION_FAILED") from None


def execute(slot: Slot, spec: SqlSpec, source: str, cancel: threading.Event) -> Table:
    def query() -> Table:
        connection = _connect(slot, slot.candidate_role, slot.candidate_password, _read_timeout_seconds(spec.limits.query_ms))
        try:
            with connection.cursor() as control:
                control.execute("SET SESSION time_zone = '+00:00'")
                control.execute("SET SESSION cte_max_recursion_depth = %s", (MYSQL_CTE_MAX_RECURSION_DEPTH,))
                control.execute("SET SESSION max_execution_time = %s", (spec.limits.query_ms,))
                control.execute("SET SESSION innodb_lock_wait_timeout = 1")
                control.execute("SET SESSION tmp_table_size = %s", (MYSQL_TMP_TABLE_SIZE,))
                control.execute("SET SESSION max_heap_table_size = %s", (MYSQL_MAX_HEAP_TABLE_SIZE,))
                control.execute("SET SESSION TRANSACTION READ ONLY")
                control.execute("START TRANSACTION READ ONLY")
            with connection.cursor(pymysql.cursors.SSCursor) as cursor:
                cursor.execute(source)
                columns = []
                for index, field in enumerate(cursor._result.fields):
                    kind = TYPES.get(field.type_code)
                    declared = declared_column(spec, index, field.name)
                    if field.type_code == FIELD_TYPE.NULL:
                        kind = declared.type if declared is not None and declared.type in SEMANTIC_TYPES else "text"
                    elif kind is None or (kind == "text" and field.charsetnr == 63):
                        raise JudgeError("UNSUPPORTED_RESULT_TYPE", "RE")
                    # MySQL BOOLEAN is represented by integer physical types.
                    # Only an explicit semantic boolean column enables 0/1 mapping.
                    elif kind == "integer" and declared is not None and declared.type == "boolean":
                        kind = "boolean"
                    columns.append(Column(field.name, kind))
                if not columns:
                    raise JudgeError("SQL_TABLE_RESULT_REQUIRED", "RE")
                def mapped_rows():
                    for row in cursor:
                        converted = []
                        for value, column in zip(row, columns):
                            if value is not None and column.type == "boolean":
                                if type(value) is not int or value not in (0, 1):
                                    raise JudgeError("INVALID_BOOLEAN_VALUE", "RE")
                                value = bool(value)
                            converted.append(driver_cell(value, column.type))
                        yield converted
                rows = mapped_rows()
                try:
                    return collect(tuple(columns), rows, spec.limits)
                except JudgeError:
                    # SSCursor.close otherwise drains the unbounded remainder.
                    # Stop the actual server before closing an aborted stream.
                    slot.terminate()
                    if cursor._result is not None:
                        cursor._result.unbuffered_active = False
                    cursor.connection = None
                    connection.close()
                    raise
        finally:
            if connection.open:
                connection.close()
    try:
        return guarded(query, slot, cancel, spec.limits.query_ms)
    except pymysql.MySQLError as exc:
        number = exc.args[0] if exc.args else None
        detail = exc.args[1] if len(exc.args) > 1 and isinstance(exc.args[1], str) else ""
        if number == 28 or "OS errno 28" in detail:
            raise JudgeError("SQL_DISK_SPACE_EXHAUSTED", "SE") from None
        if number == 24 or "OS errno 24" in detail:
            raise JudgeError("SQL_FILE_DESCRIPTOR_LIMIT", "SE") from None
        if number in {3024, 1317}:
            raise JudgeError("SQL_QUERY_TIMEOUT", "TLE") from None
        if number in {1064, 1149}:
            raise JudgeError("SQL_SYNTAX_ERROR", "RE") from None
        if number in {1044, 1045, 1142, 1143, 1227, 1290, 1370, 1792}:
            raise JudgeError("SQL_PERMISSION_DENIED", "RE") from None
        if number in {2006, 2013, 2002, 2003}:
            if slot.was_oom_killed():
                raise JudgeError("SQL_MEMORY_LIMIT", "MLE") from None
            raise JudgeError("ENGINE_CONNECTION_FAILED") from None
        raise JudgeError("SQL_EXECUTION_ERROR", "RE") from None

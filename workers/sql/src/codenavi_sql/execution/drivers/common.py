from __future__ import annotations

import threading
import time
from typing import Callable, TypeVar

import psycopg
import pymysql

from ...contracts.errors import JudgeError
from ...contracts.payload import Column, SqlSpec
from ..slots import Slot

T = TypeVar("T")

# Only failures that a still-starting engine can legitimately produce are retried. Anything
# else - a programming error in a driver's connect path - must surface immediately instead of
# burning the whole prepare budget and then reporting ENGINE_START_TIMEOUT. That masking is
# exactly how a stale slot adapter hid an `AttributeError` for 4 x 20 s in
# linux-judge-parity-phase16 and looked like a slow engine start.
_TRANSIENT_STARTUP_ERRORS: tuple[type[BaseException], ...] = (
    OSError,  # includes ConnectionError/ConnectionRefusedError/TimeoutError and socket errors
    psycopg.OperationalError,
    pymysql.err.OperationalError,
)


def declared_column(spec: SqlSpec, index: int, name: str) -> Column | None:
    """Resolve the declared result column by name when configured, else position."""
    if spec.comparison.match_columns_by_name:
        for column in spec.columns:
            if column.name == name:
                return column
        return None
    return spec.columns[index] if index < len(spec.columns) else None


def final_socket_ready(slot: Slot, socket_name: str) -> bool:
    """Return true only for a socket created after the initdb completion marker."""
    try:
        marker = slot.socket_path / "init-complete"
        socket_file = slot.socket_path / socket_name
        return socket_file.stat().st_mtime_ns > marker.stat().st_mtime_ns
    except OSError:
        return False


def wait_ready(connect: Callable[[], T], slot: Slot, deadline: float, cancel: threading.Event) -> T:
    start = time.perf_counter()
    while time.monotonic() < deadline:
        if cancel.is_set():
            raise JudgeError("CANCELED")
        try:
            connection = connect()
            slot.ready_ms = (time.perf_counter() - start) * 1000
            return connection
        except _TRANSIENT_STARTUP_ERRORS:
            if cancel.wait(0.1):
                raise JudgeError("CANCELED") from None
    raise JudgeError("ENGINE_START_TIMEOUT")


def guarded(action: Callable[[], T], slot: Slot, cancel: threading.Event, milliseconds: int, *, timeout_code: str = "SQL_QUERY_TIMEOUT") -> T:
    """A watchdog kills the actual isolated engine, not only its waiting promise."""
    finished = threading.Event()
    reason: list[str] = []
    deadline = time.monotonic() + milliseconds / 1000
    def monitor() -> None:
        while not finished.wait(0.02):
            code = "CANCELED" if cancel.is_set() else timeout_code if time.monotonic() >= deadline else None
            if code:
                reason.append(code)
                try:
                    slot.terminate()
                except JudgeError:
                    reason[0] = "SLOT_TERMINATION_FAILED"
                return
    thread = threading.Thread(target=monitor, daemon=True)
    thread.start()
    try:
        if cancel.is_set():
            raise JudgeError("CANCELED")
        return action()
    except Exception:
        if reason:
            raise JudgeError(reason[0], "TLE" if reason[0] == "SQL_QUERY_TIMEOUT" else "SE") from None
        raise
    finally:
        finished.set()
        thread.join(timeout=12)
        if thread.is_alive():
            raise JudgeError("SLOT_TERMINATION_FAILED")
        if reason:
            raise JudgeError(reason[0], "TLE" if reason[0] == "SQL_QUERY_TIMEOUT" else "SE")

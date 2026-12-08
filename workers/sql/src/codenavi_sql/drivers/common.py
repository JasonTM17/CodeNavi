from __future__ import annotations

import threading
import time
from typing import Callable, TypeVar

from ..errors import JudgeError
from ..slots import Slot

T = TypeVar("T")


def wait_ready(connect: Callable[[], T], slot: Slot, deadline: float, cancel: threading.Event) -> T:
    while time.monotonic() < deadline:
        if cancel.is_set():
            raise JudgeError("CANCELED")
        try:
            return connect()
        except Exception:
            if cancel.wait(0.1):
                raise JudgeError("CANCELED") from None
    raise JudgeError("ENGINE_START_TIMEOUT")


def guarded(action: Callable[[], T], slot: Slot, cancel: threading.Event, milliseconds: int) -> T:
    """A watchdog kills the actual isolated engine, not only its waiting promise."""
    finished = threading.Event()
    reason: list[str] = []
    deadline = time.monotonic() + milliseconds / 1000
    def monitor() -> None:
        while not finished.wait(0.02):
            code = "CANCELED" if cancel.is_set() else "SQL_QUERY_TIMEOUT" if time.monotonic() >= deadline else None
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

"""Phase 16 regression: `wait_ready` must retry only what a starting engine can cause.

`wait_ready` (``codenavi_sql.execution.drivers.common``) polls a driver's connect callable
until the prepare deadline. It used to catch **every** exception and keep retrying, so a
programming error in the connect path - an `AttributeError` from a stale slot adapter, for
example - was retried for the whole prepare budget and then reported as
`ENGINE_START_TIMEOUT`. That is how `linux-judge-parity-phase16` spent 4 x 20 s of its 170 s
budget on a defect it could never have retried away.

Only transient startup failures are retried now: OS/socket errors and the drivers'
operational errors. Everything else surfaces immediately.

No engine is started here: the connect callable is a stub.
"""
from __future__ import annotations

import threading
import time
import types
import unittest

import psycopg
import pymysql

from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.execution.drivers.common import wait_ready


def _slot() -> types.SimpleNamespace:
    return types.SimpleNamespace(ready_ms=None)


class WaitReadyErrorClassTest(unittest.TestCase):
    def test_a_programming_error_surfaces_at_once_instead_of_the_deadline(self) -> None:
        cancel = threading.Event()
        started = time.perf_counter()

        def connect():
            raise AttributeError("'NetSlot' object has no attribute 'port'")

        with self.assertRaises(AttributeError) as caught:
            wait_ready(connect, _slot(), time.monotonic() + 5.0, cancel)
        elapsed = time.perf_counter() - started
        self.assertIn("has no attribute 'port'", str(caught.exception))
        self.assertLess(elapsed, 0.5, "a type/attribute error must not be retried until the deadline")

    def test_a_transient_operational_error_is_still_retried_until_the_engine_answers(self) -> None:
        cancel = threading.Event()
        attempts: list[int] = []

        def connect():
            attempts.append(1)
            if len(attempts) < 3:
                raise psycopg.OperationalError("database initialization is still in progress")
            return "connection"

        slot = _slot()
        result = wait_ready(connect, slot, time.monotonic() + 5.0, cancel)
        self.assertEqual(result, "connection")
        self.assertEqual(len(attempts), 3)
        self.assertIsNotNone(slot.ready_ms)

    def test_a_mysql_operational_error_is_retried_too(self) -> None:
        cancel = threading.Event()
        attempts: list[int] = []

        def connect():
            attempts.append(1)
            if len(attempts) < 2:
                raise pymysql.err.OperationalError(2003, "Can't connect to MySQL server")
            return "connection"

        result = wait_ready(connect, _slot(), time.monotonic() + 5.0, cancel)
        self.assertEqual(result, "connection")
        self.assertEqual(len(attempts), 2)

    def test_a_persistent_transient_error_still_reports_the_engine_timeout(self) -> None:
        cancel = threading.Event()

        def connect():
            raise psycopg.OperationalError("connection refused")

        with self.assertRaises(JudgeError) as caught:
            wait_ready(connect, _slot(), time.monotonic() + 0.3, cancel)
        self.assertEqual(getattr(caught.exception, "code", None), "ENGINE_START_TIMEOUT")

    def test_cancel_beats_a_transient_error(self) -> None:
        cancel = threading.Event()
        cancel.set()

        def connect():
            raise psycopg.OperationalError("connection refused")

        with self.assertRaises(JudgeError) as caught:
            wait_ready(connect, _slot(), time.monotonic() + 5.0, cancel)
        self.assertEqual(getattr(caught.exception, "code", None), "CANCELED")


if __name__ == "__main__":
    unittest.main()

"""A31 TC-100 bridge hardening: loopback-only provider URL and bounded dispatch.

The bridge is a local drill process, so its model stub must never be reachable
on a public host and its stdio loop must never spawn one thread per line.
"""
from __future__ import annotations

import io
import json
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from codenavi_tutor_index import tc100_bridge  # noqa: E402
from codenavi_tutor_index.tc100_bridge import (  # noqa: E402
    MAX_BRIDGE_CONCURRENCY,
    _run_stdio_server,
    validate_provider_url,
)


class ProviderUrlTest(unittest.TestCase):
    def test_loopback_provider_urls_are_accepted(self):
        for raw in ("http://127.0.0.1:8080/generate", "http://localhost:9100", "https://[::1]:443/stub"):
            self.assertEqual(validate_provider_url(raw), raw)

    def test_non_loopback_or_unsafe_provider_urls_are_rejected(self):
        for raw in (
            "",
            None,
            "file:///etc/passwd",
            "http://10.1.2.3:8080/generate",
            "http://generator.example.com/generate",
            "http://user:secret@127.0.0.1:8080/generate",
            "ftp://127.0.0.1/generate",
        ):
            with self.assertRaises(ValueError, msg=str(raw)):
                validate_provider_url(raw)


class _FakeStdout:
    def __init__(self) -> None:
        self.buffer = io.BytesIO()

    def write(self, data):  # noqa: ANN001
        self.buffer.write(data)
        return len(data)


class _FakeRollout:
    approvedConfigSnapshot = {"modelVersion": "tutor-model-synthetic-v1"}


class FakeSession:
    """Session double that records the peak number of concurrent handlers."""

    def __init__(self, _spec) -> None:  # noqa: ANN001
        self.st = {"rollout": _FakeRollout()}
        self.inflight = 0
        self.peak = 0
        self.served = 0
        self._lock = threading.Lock()

    def handle(self, req):  # noqa: ANN001
        with self._lock:
            self.inflight += 1
            self.peak = max(self.peak, self.inflight)
        try:
            time.sleep(0.05)
            return {"op": req.get("op")}
        finally:
            with self._lock:
                self.inflight -= 1
                self.served += 1


class StdioDispatchBoundTest(unittest.TestCase):
    def test_dispatch_never_exceeds_the_configured_concurrency(self):
        lines = b"".join(json.dumps({"id": index, "op": "ask"}).encode("utf-8") + b"\n" for index in range(20))
        captured: dict[str, FakeSession] = {}
        stdout = _FakeStdout()

        def factory(spec):  # noqa: ANN001
            captured["session"] = FakeSession(spec)
            return captured["session"]

        with patch.object(tc100_bridge, "BridgeSession", side_effect=factory), \
             patch.object(sys, "stdin", type("In", (), {"buffer": io.BytesIO(lines)})()), \
             patch.object(sys, "stdout", stdout):
            _run_stdio_server({"mode": "stdio-serve"})

        session = captured["session"]
        self.assertEqual(session.served, 20)
        self.assertLessEqual(session.peak, MAX_BRIDGE_CONCURRENCY, "dispatch must stay bounded")
        self.assertGreaterEqual(session.peak, 1)
        self.assertTrue(stdout.buffer.getvalue().endswith(b"\n"))


if __name__ == "__main__":
    unittest.main()

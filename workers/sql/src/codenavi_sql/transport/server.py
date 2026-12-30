"""Private authenticated execution RPC; Hydro remains the only business queue."""
from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import secrets
import threading
import time

from ..contracts.errors import JudgeError
from ..execution.executor import execute_job, parse_job
from ..execution.policy import warm_parser
from ..contracts.protocol import CONTRACT_VERSION, validate_identity
from ..execution.slots import SlotConfig, preflight, reap_expired
from .attempt_guard import AttemptGuard, AttemptResourceCaps

MAX_REQUEST_BYTES = 16*1024*1024
MAX_CANCEL_TOMBSTONES = 1024
CANCEL_TTL_SECONDS = 180  # max 120s execution + 60s bounded transport grace


def identity_key(identity: dict) -> str:
    # Do not store tokens in logs, filenames or health responses.
    return hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class WorkerServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 8

    def __init__(self, address: tuple[str, int], config: SlotConfig, token: str, slots: int = 2):
        if not isinstance(token, str) or len(token.encode()) < 32:
            raise ValueError("CODENAVI_SQL_TOKEN must contain at least 32 bytes")
        if not 1 <= slots <= 8:
            raise ValueError("slots must be 1..8")
        if os.getenv("CODENAVI_SQL_LOOKAHEAD") == "1" and (slots > 4 or address[0] != "127.0.0.1"):
            raise ValueError("SQL lookahead requires loopback and at most four worker slots")
        self.config = config
        self.token = token
        self.capacity = threading.BoundedSemaphore(slots)
        self.active: dict[str, threading.Event] = {}
        self.canceled: dict[str, float] = {}
        self.active_lock = threading.Lock()
        self.guard = AttemptGuard()
        super().__init__(address, Handler)

    def server_close(self):
        try:
            super().server_close()
        finally:
            self.guard.close()


class Handler(BaseHTTPRequestHandler):
    server: WorkerServer
    protocol_version = "HTTP/1.0"
    server_version = "CodeNaviSQL"

    def log_message(self, *_args) -> None:
        # Access paths, payloads and driver error text must not become logs.
        return

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(10)

    def _send(self, code: int, value: dict) -> None:
        data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            # Browser disconnection is NOT a cancellation signal.
            pass

    def _authorized(self) -> bool:
        received = self.headers.get("Authorization", "")
        if not secrets.compare_digest(received.encode("utf-8"), ("Bearer "+self.server.token).encode("utf-8")):
            self._send(401, {"error": "UNAUTHORIZED"})
            return False
        return True

    def do_GET(self) -> None:
        if not self._authorized():
            return
        if self.path != "/healthz":
            self._send(404, {"error": "NOT_FOUND"})
            return
        self._send(200, {"contractVersion": CONTRACT_VERSION, "status": "ok", "capabilities": {d: preflight(self.server.config, d) for d in ("postgresql", "mysql")}})

    def _body(self) -> dict:
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
            raise JudgeError("INVALID_CONTENT_LENGTH")
        try:
            length = int(self.headers["Content-Length"])
        except (KeyError, ValueError):
            raise JudgeError("INVALID_CONTENT_LENGTH") from None
        if not 0 < length <= MAX_REQUEST_BYTES:
            raise JudgeError("REQUEST_TOO_LARGE")
        data = self.rfile.read(length)
        if len(data) != length:
            raise JudgeError("TRUNCATED_REQUEST")
        try:
            def unique_pairs(pairs):
                result = {}
                for key, value in pairs:
                    if key in result:
                        raise ValueError("duplicate")
                    result[key] = value
                return result
            value = json.loads(data, object_pairs_hook=unique_pairs, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("constant")))
        except (ValueError, UnicodeError, RecursionError):
            raise JudgeError("INVALID_JSON") from None
        if not isinstance(value, dict):
            raise JudgeError("INVALID_JSON")
        return value

    def do_POST(self) -> None:
        if not self._authorized():
            return
        if self.path not in {"/v1/execute", "/v1/cancel"}:
            self._send(404, {"error": "NOT_FOUND"})
            return
        try:
            payload = self._body()
            if self.path == "/v1/cancel":
                if set(payload) != {"identity"}:
                    raise JudgeError("INVALID_CONTRACT")
                validate_identity(payload["identity"])
                key = identity_key(payload["identity"])
                with self.server.active_lock:
                    now = time.monotonic()
                    self.server.canceled = {k: expiry for k, expiry in self.server.canceled.items() if expiry > now}
                    if key not in self.server.canceled and len(self.server.canceled) >= MAX_CANCEL_TOMBSTONES:
                        self._send(429, {"error": "CANCEL_CAPACITY_EXCEEDED"})
                        return
                    self.server.canceled[key] = now + CANCEL_TTL_SECONDS
                    event = self.server.active.get(key)
                    if event:
                        event.set()
                self.server.guard.cancel(key)
                # A bounded tombstone acknowledges cancellation even when the
                # execute request is still in transport, parsing or admission.
                self._send(202, {"cancelRequested": True})
                return
            job, spec, _ = parse_job(payload)
            AttemptResourceCaps.from_spec_and_slot(spec, self.server.config)
            key = identity_key(job["identity"])
            with self.server.active_lock:
                if key in self.server.active:
                    self._send(409, {"error": "ATTEMPT_ALREADY_RUNNING"})
                    return
            if not self.server.capacity.acquire(blocking=False):
                self._send(429, {"error": "WORKER_CAPACITY_EXCEEDED"})
                return
            event = threading.Event()
            try:
                with self.server.active_lock:
                    if self.server.canceled.get(key, 0) > time.monotonic():
                        identity = dict(job["identity"])
                        identity["sequence"] += 1
                        self._send(200, {"contractVersion": CONTRACT_VERSION, "identity": identity,
                                        "lifecycle": "canceled", "verdict": "SE", "reasonCode": "CANCELED",
                                        "passed": 0, "total": len(job["datasets"]),
                                        "completedDatasets": 0, "totalDatasets": len(job["datasets"]),
                                        "timingMs": {"query": 0, "total": 0}})
                        return
                    if key in self.server.active:
                        self._send(409, {"error": "ATTEMPT_ALREADY_RUNNING"})
                        return
                    self.server.active[key] = event
                self.server.guard.register_cancel(key, event.set)
                try:
                    with self.server.guard.hold(key, spec.limits.total_ms + 60_000) as admitted:
                        if not admitted:
                            self._send(409, {"error": "ATTEMPT_ALREADY_RUNNING"})
                            return
                        result = execute_job(job, self.server.config, event)
                        self._send(200, result)
                finally:
                    self.server.guard.unregister_cancel(key)
                    with self.server.active_lock:
                        self.server.active.pop(key, None)
            finally:
                self.server.capacity.release()
        except JudgeError as exc:
            self._send(400, {"error": exc.code})
        except (TimeoutError, OSError):
            self._send(408, {"error": "REQUEST_READ_TIMEOUT"})
        except Exception:
            self._send(500, {"error": "WORKER_INTERNAL_ERROR"})


def serve(host: str, port: int, config: SlotConfig, token: str, slots: int = 2) -> None:
    # Expired manifest-only cleanup is explicit and can be repeated after crash.
    reap_expired(config)
    # Pay the pinned parser import at boot, not inside the first request deadline.
    warm_parser()
    with WorkerServer((host, port), config, token, slots) as server:
        server.serve_forever(poll_interval=0.5)

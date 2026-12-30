"""Attempt execution guard: Redis duplicate suppression, active query cancel, caps, and slot safety."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import os
import secrets
import sys
import threading
from typing import Any, Callable

from ..contracts.errors import ConfigurationError, JudgeError, OutputLimit
from ..contracts.payload import Limits, SqlSpec
from ..execution.slots import SlotConfig, preflight

_RELEASE = """
if redis.call('get', KEYS[1]) == ARGV[1] then
    return redis.call('del', KEYS[1])
end
return 0
"""

SUPPORTED_DIALECTS = ("postgresql", "mysql")
MAX_ACTIVE_CANCEL_HOOKS = 64


@dataclass(frozen=True)
class AttemptResourceCaps:
    """Bounded per-attempt execution ceilings for SQL rows, read bytes, and container memory."""

    max_rows: int = Limits.max_rows
    max_bytes: int = Limits.max_bytes
    max_memory_bytes: int = 512 * 1024 * 1024
    max_wall_ms: int = Limits.total_ms

    @classmethod
    def from_spec_and_slot(cls, spec: SqlSpec, config: SlotConfig) -> "AttemptResourceCaps":
        if config.memory_bytes <= 0 or config.pids <= 0 or config.disk_bytes <= 0:
            raise ConfigurationError("INVALID_SLOT_LIMITS")
        return cls(
            max_rows=min(spec.limits.max_rows, Limits.max_rows),
            max_bytes=min(spec.limits.max_bytes, Limits.max_bytes),
            max_memory_bytes=config.memory_bytes,
            max_wall_ms=min(spec.limits.total_ms, Limits.total_ms),
        )


def _positive_backend_id(backend_id: Any) -> int:
    if type(backend_id) is not int or backend_id <= 0:
        raise ConfigurationError("INVALID_BACKEND_ID")
    return backend_id


def active_backend_id(dialect: str, conn: Any) -> int:
    """Query the current database session backend/connection identifier."""
    if dialect not in SUPPORTED_DIALECTS:
        raise ConfigurationError("UNSUPPORTED_DIALECT")
    with conn.cursor() as cursor:
        cursor.execute("SELECT pg_backend_pid()" if dialect == "postgresql" else "SELECT CONNECTION_ID()")
        row = cursor.fetchone()
    if not row:
        raise JudgeError("SQL_EXECUTION_ERROR", "SE")
    return _positive_backend_id(int(row[0]))


def cancel_db_query(dialect: str, admin_conn: Any, backend_id: int) -> bool:
    """Cancel an active PostgreSQL or MySQL query using pg_cancel_backend or KILL QUERY."""
    if dialect not in SUPPORTED_DIALECTS:
        raise ConfigurationError("UNSUPPORTED_DIALECT")
    pid = _positive_backend_id(backend_id)
    with admin_conn.cursor() as cursor:
        if dialect == "postgresql":
            cursor.execute("SELECT pg_cancel_backend(%s)", (pid,))
            row = cursor.fetchone()
            return bool(row and row[0])
        try:
            cursor.execute(f"KILL QUERY {pid}")
            return True
        except Exception as exc:
            args = getattr(exc, "args", ())
            number = args[0] if args else None
            if number == 1094:  # ER_NO_SUCH_THREAD: query already finished
                return False
            raise


def enforce_row_and_memory_caps(
    row_count: int,
    byte_count: int,
    caps: AttemptResourceCaps,
    *,
    peak_memory_bytes: int | None = None,
    oom_killed: bool = False,
) -> None:
    """Enforce bounded row, read-byte, and container memory ceilings fail-closed."""
    if oom_killed or (peak_memory_bytes is not None and peak_memory_bytes > caps.max_memory_bytes):
        raise JudgeError("SQL_MEMORY_LIMIT", "MLE")
    if row_count > caps.max_rows:
        raise OutputLimit("SQL_ROW_QUOTA_EXCEEDED")
    if byte_count > caps.max_bytes:
        raise OutputLimit("SQL_READ_BYTE_QUOTA_EXCEEDED")


def verify_slot_safety(config: SlotConfig, dialect: str, *, strict: bool = False) -> dict:
    """Verify slot root hygiene, container limits, seccomp, and pinned image digest."""
    if dialect not in SUPPORTED_DIALECTS:
        raise ConfigurationError("UNSUPPORTED_DIALECT")
    if not config.root.is_absolute() or config.root.is_symlink():
        if strict:
            raise ConfigurationError("INVALID_SLOT_ROOT")
        return {"available": False, "reasonCode": "INVALID_SLOT_ROOT"}
    if config.memory_bytes <= 0 or config.pids <= 0 or config.disk_bytes <= 0:
        if strict:
            raise ConfigurationError("INVALID_SLOT_LIMITS")
        return {"available": False, "reasonCode": "INVALID_SLOT_LIMITS"}
    capability = preflight(config, dialect)
    if strict and not capability.get("available"):
        raise ConfigurationError(str(capability.get("reasonCode") or "CAPABILITY_UNAVAILABLE"))
    return capability


class AttemptGuard:
    def __init__(self):
        self.client = None
        self._cancel_hooks: dict[str, Callable[[], None]] = {}
        self._cancel_lock = threading.Lock()
        port = os.getenv("CODENAVI_SQL_REDIS_PORT")
        if not port:
            return
        password = os.getenv("CODENAVI_SQL_REDIS_PASSWORD")
        if not password or not port.isdecimal() or not 1 <= int(port) <= 65535:
            raise ValueError("Invalid local SQL Redis configuration")
        from redis import Redis, RedisError
        self.error = RedisError
        self.client = Redis(host="127.0.0.1", port=int(port), password=password,
                            socket_connect_timeout=0.2, socket_timeout=0.2,
                            retry_on_timeout=False, max_connections=16)

    def register_cancel(self, identity_digest: str, callback: Callable[[], None]) -> None:
        with self._cancel_lock:
            if identity_digest not in self._cancel_hooks and len(self._cancel_hooks) >= MAX_ACTIVE_CANCEL_HOOKS:
                oldest = next(iter(self._cancel_hooks))
                self._cancel_hooks.pop(oldest, None)
            self._cancel_hooks[identity_digest] = callback

    def unregister_cancel(self, identity_digest: str) -> None:
        with self._cancel_lock:
            self._cancel_hooks.pop(identity_digest, None)

    def cancel(self, identity_digest: str) -> bool:
        with self._cancel_lock:
            callback = self._cancel_hooks.get(identity_digest)
        if callback is None:
            return False
        callback()
        return True

    @contextmanager
    def hold(self, identity_digest: str, ttl_ms: int):
        if self.client is None:
            yield True
            return
        key = "cn:sql:active:v1:" + identity_digest
        owner = secrets.token_hex(24)
        try:
            acquired = self.client.set(key, owner, nx=True, px=ttl_ms)
        except self.error:
            # Never retry a possibly committed SET or delete an unknown owner.
            print("sql-redis: local duplicate check only", file=sys.stderr)
            yield True
            return
        if not acquired:
            yield False
            return
        try:
            yield True
        finally:
            try:
                self.client.eval(_RELEASE, 1, key, owner)
            except self.error:
                print("sql-redis: release deferred to TTL", file=sys.stderr)

    def close(self):
        with self._cancel_lock:
            self._cancel_hooks.clear()
        if self.client is not None:
            self.client.close()

"""Process-local fault probes for Phase 49 SQL fault-injection audits.

The helpers here wrap the clean ``workers/sql`` execution path without editing
tracked source files:

* a post-read/pre-compare hook around a driver's ``execute`` call;
* a comparator spy that counts invocations and keeps only equal/reason fields;
* a process-local Docker subprocess shim that can (a) translate the clean
  ``codenavi-sql-<slot>`` container name to the audit-owned
  ``codenavi-tc49flt-<slot>`` prefix and (b) inject a non-zero ``docker rm``
  result only for exact container IDs created by this shim instance;
* a manifest-expiry helper used to exercise the real ``reap_expired`` sweeper.

No host paths, credentials, container IDs or command environments are logged or
returned. Only deterministic counters, booleans and state names are exposed.
"""
from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import threading
from typing import Any, Callable

_CONTAINER_ID = re.compile(r"[a-f0-9]{64}\Z")
# A slot is created with `docker create` on a Unix socket, and with
# `docker run --detach` on Windows loopback TCP (`slots._base_create_args`).
# Both print the full container id on stdout, so both are creation verbs here;
# counting only `create` made every Windows-only invariant in the fault probe
# pass over an empty `created_ids` set.
_CREATE_VERBS = ("create", "run")
_SLOT_NAME = re.compile(r"[a-f0-9]{32}\Z")
_THREAD_STATE = threading.local()
_MODULE_STATES: dict[int, dict] = {}
_MODULE_STATES_LOCK = threading.Lock()
_COMPARE_STATES: dict[int, dict] = {}
_COMPARE_LOCK = threading.Lock()


class ComparatorSpy:
    """Delegates to the real comparator while counting calls."""

    def __init__(self, real_compare: Callable[..., Any]) -> None:
        self._real_compare = real_compare
        self.calls = 0
        self.last_equal: bool | None = None
        self.last_reason_code: str | None = None

    def __call__(self, expected: Any, actual: Any, policy: Any, limits: Any) -> Any:
        self.calls += 1
        result = self._real_compare(expected, actual, policy, limits)
        self.last_equal = bool(result.equal)
        self.last_reason_code = result.reason_code
        return result


class _CompareDispatcher:
    """Routes executor.compare to the active spy for the calling thread."""

    def __init__(self, real_compare: Callable[..., Any]) -> None:
        self.real_compare = real_compare

    def __call__(self, expected: Any, actual: Any, policy: Any, limits: Any) -> Any:
        spy = getattr(_THREAD_STATE, "compare_spy", None)
        if spy is not None:
            return spy(expected, actual, policy, limits)
        return self.real_compare(expected, actual, policy, limits)


@contextmanager
def spy_on_compare(executor_module: Any):
    """Thread-scoped compare spy; concurrent threads cannot see each other's calls."""
    key = id(executor_module)
    with _COMPARE_LOCK:
        state = _COMPARE_STATES.get(key)
        if state is None:
            real = executor_module.compare
            state = {"original": real, "count": 0, "dispatcher": _CompareDispatcher(real)}
            _COMPARE_STATES[key] = state
        state["count"] += 1
        executor_module.compare = state["dispatcher"]
        real_compare = state["dispatcher"].real_compare
    spy = ComparatorSpy(real_compare)
    previous = getattr(_THREAD_STATE, "compare_spy", None)
    _THREAD_STATE.compare_spy = spy
    try:
        yield spy
    finally:
        _THREAD_STATE.compare_spy = previous
        with _COMPARE_LOCK:
            state = _COMPARE_STATES.get(key)
            if state is not None:
                state["count"] -= 1
                if state["count"] <= 0:
                    executor_module.compare = state["original"]
                    _COMPARE_STATES.pop(key, None)


class PostReadCancelHook:
    """Runs the real driver, then fires the cancel event before returning the Table.

    The clean executor has already read the complete bounded Table from the
    driver at this point (the driver closed its connection before returning).
    The hook sets the cancel flag so the executor exits the slot, reaches its
    post-query cancel check, and raises CANCELED before calling compare.
    """

    def __init__(
        self,
        real_execute: Callable[..., Any],
        cancel_event: Any,
        on_read: Callable[[Any, Any], None] | None = None,
    ) -> None:
        self._real_execute = real_execute
        self._cancel_event = cancel_event
        self._on_read = on_read
        self.rows_read = 0

    def __call__(self, slot: Any, spec: Any, source: str, cancel: Any) -> Any:
        table = self._real_execute(slot, spec, source, cancel)
        self.rows_read = len(table.rows)
        if self._on_read is not None:
            self._on_read(table, slot)
        self._cancel_event.set()
        return table


@contextmanager
def install_post_read_cancel(driver_module: Any, cancel_event: Any, on_read: Callable[[Any, Any], None] | None = None):
    """Patch only ``driver_module.execute`` with PostReadCancelHook for the block."""
    original = driver_module.execute
    hook = PostReadCancelHook(original, cancel_event, on_read)
    driver_module.execute = hook
    try:
        yield hook
    finally:
        driver_module.execute = original


class _SubprocessDispatcher:
    """Routes slots.subprocess.run to the active shim for the calling thread."""

    def run(self, cmd: Any, *args: Any, **kwargs: Any):
        shim = getattr(_THREAD_STATE, "shim", None)
        if shim is not None:
            return shim.run(cmd, *args, **kwargs)
        return subprocess.run(cmd, *args, **kwargs)

    @property
    def TimeoutExpired(self):
        return subprocess.TimeoutExpired

    @property
    def CompletedProcess(self):
        return subprocess.CompletedProcess


class DockerSubprocessShim:
    """Process-local wrapper around the clean Slot subprocess boundary.

    Every non-injected command goes to the real Docker CLI. Name translation is
    applied only to the clean Slot-generated ``codenavi-sql-`` name token.
    Removal failure injection matches only exact container IDs created by this
    shim instance, so foreign containers can never be intercepted.
    """

    def __init__(self, *, name_prefix: str | None = None, fail_owned_removals: bool = False) -> None:
        self.name_prefix = name_prefix
        self.fail_owned_removals = fail_owned_removals
        self.created_ids: set[str] = set()
        self.create_attempts = 0
        self.rm_calls = 0
        self.rm_failures_injected = 0
        self.name_rewrites = 0
        self.translated_commands = 0
        self.observed_port_hosts: set[str] = set()
        self.observed_ports: list[int] = []
        self.loopback_publish_requested = 0

    def _rewrite(self, value: str) -> str:
        if self.name_prefix and "codenavi-sql-" in value:
            self.name_rewrites += 1
            return value.replace("codenavi-sql-", self.name_prefix)
        return value

    def run(self, cmd: Any, *args: Any, **kwargs: Any):
        original = list(cmd)
        if len(original) < 2 or not isinstance(original[0], str):
            return subprocess.run(cmd, *args, **kwargs)
        verb = original[1]
        arguments = original[2:]
        if verb == "rm":
            self.rm_calls += 1
            target = arguments[-1] if arguments else ""
            if self.fail_owned_removals and target in self.created_ids:
                self.rm_failures_injected += 1
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="injected docker rm failure for owned test container")
        rewritten = [original[0], verb]
        changed = False
        for value in arguments:
            if isinstance(value, str):
                new_value = self._rewrite(value)
                if new_value != value:
                    changed = True
                rewritten.append(new_value)
            else:
                rewritten.append(value)
        if changed:
            self.translated_commands += 1
        if verb in _CREATE_VERBS:
            self.create_attempts += 1
            for index, value in enumerate(arguments):
                if value == "--publish" and index + 1 < len(arguments) and isinstance(arguments[index + 1], str) and arguments[index + 1].startswith("127.0.0.1::"):
                    self.loopback_publish_requested += 1
        result = subprocess.run(rewritten, *args, **kwargs)
        if verb in _CREATE_VERBS and getattr(result, "returncode", 1) == 0:
            stdout = getattr(result, "stdout", "")
            if isinstance(stdout, bytes):
                stdout = stdout.decode("ascii", "ignore")
            cid = (stdout or "").strip()
            if _CONTAINER_ID.fullmatch(cid):
                self.created_ids.add(cid)
        if verb == "port" and getattr(result, "returncode", 1) == 0:
            stdout = getattr(result, "stdout", "")
            if isinstance(stdout, bytes):
                stdout = stdout.decode("ascii", "ignore")
            for line in (stdout or "").splitlines():
                line = line.strip()
                if ":" not in line:
                    continue
                host, port_text = line.rsplit(":", 1)
                self.observed_port_hosts.add(host)
                try:
                    self.observed_ports.append(int(port_text))
                except ValueError:
                    pass
        return result


@contextmanager
def install_docker_shim(slots_module: Any, *, name_prefix: str | None = None, fail_owned_removals: bool = False):
    """Install a thread-scoped process-local Docker shim around slots_module.

    Concurrent threads can each hold their own shim instance; slots_module gets
    one dispatcher that routes by thread identity and restores the original
    subprocess module when the last active shim exits.
    """
    shim = DockerSubprocessShim(name_prefix=name_prefix, fail_owned_removals=fail_owned_removals)
    key = id(slots_module)
    with _MODULE_STATES_LOCK:
        state = _MODULE_STATES.get(key)
        if state is None:
            state = {"original": slots_module.subprocess, "count": 0, "dispatcher": _SubprocessDispatcher()}
            _MODULE_STATES[key] = state
        state["count"] += 1
        slots_module.subprocess = state["dispatcher"]
    previous = getattr(_THREAD_STATE, "shim", None)
    _THREAD_STATE.shim = shim
    try:
        yield shim
    finally:
        _THREAD_STATE.shim = previous
        with _MODULE_STATES_LOCK:
            state = _MODULE_STATES.get(key)
            if state is not None:
                state["count"] -= 1
                if state["count"] <= 0:
                    slots_module.subprocess = state["original"]
                    _MODULE_STATES.pop(key, None)


def manifest_directories(root: Path) -> list[Path]:
    """Return sorted owned slot directories that currently hold a manifest."""
    root = Path(root)
    if not root.exists():
        return []
    found = []
    for path in root.iterdir():
        if path.is_symlink() or not path.is_dir() or not _SLOT_NAME.fullmatch(path.name):
            continue
        manifest = path / "manifest.json"
        if manifest.is_file() and not manifest.is_symlink():
            found.append(path)
    return sorted(found)


def read_manifest_state(slot_dir: Path) -> dict:
    """Read only non-secret manifest fields for assertions/evidence."""
    manifest = json.loads((Path(slot_dir) / "manifest.json").read_text(encoding="utf-8"))
    return {
        "state": manifest.get("state"),
        "hasContainerId": bool(manifest.get("containerId")),
        "dialect": manifest.get("dialect"),
        "slotIdMatchesDirectory": manifest.get("slotId") == Path(slot_dir).name,
    }


def expire_manifest_for_reaper(slot_dir: Path) -> dict:
    """Mark an owned test manifest expired so the real sweeper can reclaim it."""
    manifest_path = Path(slot_dir) / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["expiresAt"] = 1
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    manifest_path.chmod(0o600)
    return {"state": manifest.get("state"), "expired": True}

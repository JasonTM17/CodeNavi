"""Pull-mode SQL worker daemon (v3 ARCH-02 / ARCH-01).

The daemon never listens on a port and never touches the Docker socket: it
heartbeats, claims a job-v1 envelope, proves its lease to
``POST /internal/judging/v1/tasks/{taskId}/input`` to receive learner source,
executes against its own slot pool, and reports ``ResultEnvelopeV1``.

Reliability contract (A08):

* every bridge call that can fail transiently (429/503/5xx, URLError,
  TimeoutError) is retried with jittered exponential backoff instead of
  crashing the daemon after one blip;
* while a learner query runs, a background guard keeps the heartbeat and the
  lease alive and cancels the query through a ``threading.Event`` the moment
  the lease is lost;
* announced free slots drop to zero while an attempt is in flight;
* result delivery is retried, and only a non-retryable Spring answer
  (409 conflict/stale lease, 401 auth) drops the attempt;
* boot runs ``reap_expired()`` and ``warm_parser()`` before the first claim.

A SIGTERM performs a bounded drain: the in-flight attempt finishes and reports,
then the loop exits without claiming new work.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import random
import signal
import threading
import time
import urllib.error
from typing import Any, Callable

from ..contracts.errors import ConfigurationError
from ..contracts.payload import dataset_digest
from ..execution.executor import execute_job
from ..execution.policy import warm_parser
from ..execution.slots import SlotConfig, reap_expired
from .spring_bridge import (
    SpringBridgeError,
    SpringWorkerClient,
    SpringWorkerConfig,
    decode_attempt_id,
    map_sql_result_to_result_v1,
)

DEFAULT_CONTENT_ROOT = "content/problems"
INFRA_SE = {"verdict": "SE", "reasonCode": "SQL_WORKER_UNAVAILABLE", "timingMs": {"total": 0}}

# Bounded manifest memo so a published problem is hashed and decoded once, not
# re-walked across the whole content tree for every attempt.
MANIFEST_CACHE_LIMIT = 64
# Guard ticks are a third of the lease, never faster than a second.
MIN_GUARD_TICK_SECONDS = 1.0
# A renewed-but-unanswered lease may lose up to this many consecutive ticks
# before the in-flight query is cancelled as unrecoverable.
MAX_GUARD_FAILURES = 3


@dataclass(frozen=True)
class PullWorkerConfig:
    content_root: Path
    poll_seconds: float = 2.0
    lease_seconds: int = 60
    free_slots: int = 2
    health_file: Path = Path("/tmp/sql-worker-alive")
    # A standalone standby keeps retrying a transient claim/heartbeat failure
    # for this long before it exits for the orchestrator to restart it.
    retry_window_seconds: float = 120.0
    retry_base_seconds: float = 0.5
    retry_cap_seconds: float = 30.0

    @staticmethod
    def from_env() -> "PullWorkerConfig":
        raw_root = os.environ.get("CODENAVI_SQL_CONTENT_ROOT", DEFAULT_CONTENT_ROOT)
        return PullWorkerConfig(
            content_root=Path(raw_root),
            poll_seconds=float(os.environ.get("CODENAVI_SQL_POLL_SECONDS", "2")),
            lease_seconds=int(os.environ.get("CODENAVI_SQL_LEASE_SECONDS", "60")),
            free_slots=max(1, int(os.environ.get("CODENAVI_SQL_SLOTS", "2"))),
            health_file=Path(os.environ.get("CODENAVI_SQL_HEALTH_FILE", "/tmp/sql-worker-alive")),
            retry_window_seconds=float(os.environ.get("CODENAVI_SQL_RETRY_WINDOW_SECONDS", "120")),
        )


class ManifestLookupError(ConfigurationError):
    """The approved manifest digest is not present in the configured content root."""

    def __init__(self) -> None:
        super().__init__("MANIFEST_DIGEST_NOT_FOUND")


def find_manifest(content_root: Path, digest: str) -> dict[str, Any]:
    """Match a standalone manifest or Spring's revision with an external editorial."""
    if not isinstance(digest, str) or len(digest) != 64:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not content_root.is_dir():
        raise ConfigurationError("CONTENT_ROOT_MISSING")
    for path in sorted(content_root.rglob("manifest.json")):
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() == digest:
            return json.loads(raw.decode("utf-8"))
        # ContentSeedService.contentDigest normalizes only the editorial's line endings.
        editorial = path.with_name("editorial.md")
        if editorial.is_file():
            normalized = editorial.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if hashlib.sha256(raw + b"\n--editorial.md--\n" + normalized).hexdigest() == digest:
                manifest = json.loads(raw.decode("utf-8"))
                if "editorial" not in manifest:
                    return manifest
    raise ManifestLookupError()


class ManifestCache:
    """Bounded ``digest -> manifest`` memo in front of the digest-pinned tree.

    The lookup stays digest-verified (``find_manifest`` re-hashes the published
    bytes), so a cached entry can only ever be a manifest this worker already
    proved byte-identical to the digest Spring attached to the task.
    """

    def __init__(self, content_root: Path, limit: int = MANIFEST_CACHE_LIMIT) -> None:
        self._content_root = content_root
        self._limit = max(1, int(limit))
        self._lock = threading.Lock()
        self._entries: dict[str, dict[str, Any]] = {}
        self.hits = 0
        self.misses = 0

    def get(self, digest: str) -> dict[str, Any]:
        with self._lock:
            cached = self._entries.get(digest)
        if cached is not None:
            self.hits += 1
            return cached
        manifest = find_manifest(self._content_root, digest)
        self.misses += 1
        with self._lock:
            if len(self._entries) >= self._limit:
                self._entries.pop(next(iter(self._entries)))
            self._entries[digest] = manifest
        return manifest


def build_execution_job(job_v1: dict[str, Any], task_input: dict[str, Any], manifest: dict[str, Any]) -> dict[str, Any]:
    """Compose the legacy protocol-v1 execution job from a claimed job-v1 envelope.

    Identity values are derived deterministically from the job-v1 envelope so the
    executor's audit trail always correlates with `judging.tasks`.
    """
    dialect = job_v1["runtimeId"]
    purpose = job_v1["purpose"]
    testcases = manifest.get("testcases")
    if not isinstance(testcases, list):
        raise ConfigurationError("INVALID_MANIFEST")
    datasets = [
        {
            "id": case["id"],
            "visibility": "hidden" if case.get("hidden") else "public",
            "schema": case["input"][dialect]["schema"],
            "seed": case["input"][dialect]["seed"],
            "expected": case["expected"][dialect],
        }
        for case in testcases
        if purpose != "run" or not case.get("hidden")
    ]
    if not datasets:
        raise ConfigurationError("INVALID_DATASETS")
    return {
        "contractVersion": 1,
        "identity": {
            "recordId": job_v1["recordId"].replace("-", "")[:24],
            "domainId": job_v1["domainId"],
            "attemptId": job_v1["attemptId"],
            "generation": job_v1["generation"],
            "leaseToken": job_v1["leaseToken"],
            "sequence": job_v1["sequence"],
        },
        "purpose": purpose,
        "source": task_input["sourceCode"],
        "spec": manifest["sql"]["dialects"][dialect],
        "datasets": datasets,
        "testPackageDigest": dataset_digest(datasets),
    }


class PullWorker:
    """Sequential pull-mode loop with a bounded SIGTERM drain."""

    def __init__(
        self,
        client: SpringWorkerClient,
        slots: SlotConfig,
        config: PullWorkerConfig,
        execute: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        stop_event: threading.Event | None = None,
        jitter: Callable[[], float] | None = None,
    ) -> None:
        self._client = client
        self._slots = slots
        self._cfg = config
        self._execute = execute
        self._stop = stop_event or threading.Event()
        self._jitter = jitter or random.random
        self._manifests = ManifestCache(config.content_root)
        self._busy = False
        self.claims = 0
        self.executed = 0
        self.dropped = 0
        self.transient_failures = 0
        self.retry_sleeps = 0
        self.reaped: dict[str, Any] = {}
        self.last_failure: str | None = None
        self.fatal_reason: str | None = None

    def request_stop(self) -> None:
        """Ask the loop to finish the in-flight attempt and exit (SIGTERM drain)."""
        self._stop.set()

    def install_signal_handlers(self) -> None:
        def _handler(_signum: int, _frame: Any) -> None:
            self.request_stop()

        for name in ("SIGTERM", "SIGINT"):
            sig = getattr(signal, name, None)
            if sig is not None:
                try:
                    signal.signal(sig, _handler)
                except ValueError:  # not the main thread (tests)
                    pass

    # ------------------------------------------------------------------ reliability
    @staticmethod
    def _is_transient(exc: BaseException) -> bool:
        """Transient = worth retrying; a typed Spring refusal is never retried."""
        if isinstance(exc, SpringBridgeError):
            return exc.retryable
        if isinstance(exc, ConfigurationError):
            return False
        return isinstance(exc, (urllib.error.URLError, TimeoutError, ConnectionError, OSError))

    def _backoff_seconds(self, attempt: int) -> float:
        base = max(0.0, float(self._cfg.retry_base_seconds))
        cap = max(base, float(self._cfg.retry_cap_seconds))
        delay = min(cap, base * (2 ** min(attempt, 30)))
        return delay * (1.0 + max(0.0, min(1.0, self._jitter())))

    def _sleep_backoff(self, attempt: int) -> bool:
        """Sleep with jitter; returns False as soon as a stop is requested."""
        self.retry_sleeps += 1
        return not self._stop.wait(self._backoff_seconds(attempt))

    def _call(self, fn: Callable[[], Any], budget_seconds: float | None = None) -> tuple[bool, Any]:
        """Run ``fn`` retrying transient failures with jittered exponential backoff.

        ``budget_seconds`` caps the retry window (scheduling close to a lease
        deadline); ``None`` uses the configured standby window instead of
        retrying forever. Returns ``(ok, value)``; ``ok`` is False for a
        non-retryable failure, a spent budget or a requested stop.
        """
        attempt = 0
        started = time.monotonic()
        window = self._cfg.retry_window_seconds if budget_seconds is None else budget_seconds
        while True:
            try:
                return True, fn()
            except Exception as exc:  # noqa: BLE001 — classified before any re-raise
                self.last_failure = getattr(exc, "code", None) or type(exc).__name__
                if not self._is_transient(exc):
                    return False, None
                self.transient_failures += 1
                if self._stop.is_set():
                    return False, None
                if time.monotonic() - started >= window:
                    self.last_failure = "PULL_WORKER_RETRY_WINDOW_EXHAUSTED"
                    return False, None
                if not self._sleep_backoff(attempt):
                    return False, None
                attempt += 1

    def _free_slots(self) -> int:
        capacity = max(1, int(self._cfg.free_slots))
        return 0 if self._busy else capacity

    def _boot(self) -> None:
        """Boot hygiene: reclaim abandoned slots, then warm the pinned parser.

        A dead parser means no attempt can ever be judged, so ``warm_parser``
        fails the daemon closed instead of letting it claim work it cannot run.
        """
        try:
            self.reaped = reap_expired(self._slots)
        except Exception:  # noqa: BLE001 — janitor failure must never block boot
            self.reaped = {"removed": 0, "quarantined": 0, "error": True}
        warm_parser()

    # ------------------------------------------------------------------ loop
    def run(self, max_iterations: int | None = None) -> int:
        self._boot()
        iterations = 0
        while not self._stop.is_set():
            iterations += 1
            if max_iterations is not None and iterations > max_iterations:
                break
            self._write_health()
            ok, _ = self._call(lambda: self._client.heartbeat(self._free_slots()))
            if not ok:
                return self._standby_failed()
            ok, job = self._call(self._client.claim_job_v1)
            if not ok:
                return self._standby_failed()
            if job is None:
                if not self._wait():
                    break
                continue
            self.claims += 1
            self.handle(job)
        return self._exit_code()

    def _standby_failed(self) -> int:
        """A drained loop exits 0; a non-retryable standby failure exits 1."""
        if not self._stop.is_set():
            self.fatal_reason = self.last_failure or "PULL_WORKER_STANDBY_FAILED"
        return self._exit_code()

    def _exit_code(self) -> int:
        """0 for a clean drain, 1 when a non-retryable failure ended the daemon."""
        return 0 if self.fatal_reason is None else 1

    def _write_health(self) -> None:
        """Liveness marker for the container healthcheck: proof the loop is alive."""
        try:
            self._cfg.health_file.write_text(str(int(time.time())), encoding="utf-8")
        except OSError:
            pass

    def _wait(self) -> bool:
        """Wait for the poll interval, returning False when a stop was requested."""
        return not self._stop.wait(self._cfg.poll_seconds)

    def handle(self, job: dict[str, Any]) -> dict[str, Any] | None:
        decoded = decode_attempt_id(job["attemptId"])
        if decoded is None:
            return self._report(job, INFRA_SE)
        task_id, attempt = decoded
        lease_budget = max(1.0, float(self._cfg.lease_seconds) / 2)
        ok, _ = self._call(
            lambda: self._client.renew_lease(task_id, attempt, job["leaseToken"], self._cfg.lease_seconds),
            budget_seconds=lease_budget,
        )
        if not ok:
            # Lease lost: never execute or finalize learner data on a stale lease.
            self.dropped += 1
            return None
        ok, task_input = self._call(
            lambda: self._client.fetch_task_input(task_id, attempt, job["leaseToken"]),
            budget_seconds=lease_budget,
        )
        if not ok:
            self.dropped += 1
            return None
        if task_input.get("customInput") is not None:
            # SQL custom input is not part of the approved SQL contract.
            return self._report(job, INFRA_SE)
        cancel = threading.Event()
        guard = _LeaseGuard(self, task_id, attempt, job["leaseToken"], cancel)
        raw: dict[str, Any] = INFRA_SE
        self._busy = True
        guard.start()
        try:
            digest = job.get("manifestDigest") or task_input.get("manifestDigest") or ""
            manifest = self._manifests.get(digest)
            execution_job = build_execution_job(job, task_input, manifest)
            raw = self._compute(job_id=job["attemptId"], execution_job=execution_job, cancel=cancel)
            self.executed += 1
        except Exception:  # noqa: BLE001 — never leak driver/secrets to the caller
            raw = INFRA_SE
        finally:
            guard.stop()
            self._busy = False
        return self._report(job, raw)

    def _compute(self, *, job_id: str, execution_job: dict[str, Any], cancel: threading.Event) -> dict[str, Any]:
        """Execute the composed job, propagating the cancel event to the executor."""
        if self._execute is not None:
            return self._execute(execution_job)
        return execute_job(execution_job, self._slots, cancel)

    def _report(self, job: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any] | None:
        envelope = map_sql_result_to_result_v1(job, raw)
        budget = min(max(5.0, float(self._cfg.lease_seconds)), 30.0)
        ok, outcome = self._call(lambda: self._client.report_result_v1(envelope), budget_seconds=budget)
        if not ok:
            self.dropped += 1
            return None
        return outcome


class JudgeErrorReaper(Exception):
    """Sentinel: only used to keep boot hygiene from failing the whole daemon."""


class _LeaseGuard:
    """Background heartbeat + lease renewal for the duration of one attempt.

    Every tick announces zero free slots (the worker is busy) and extends the
    lease. A lost lease or an unrecoverable chain of transient failures sets the
    cancellation event so the running query stops instead of finishing work the
    worker no longer owns.
    """

    def __init__(self, worker: PullWorker, task_id: str, attempt: int, lease_hash: str, cancel: threading.Event) -> None:
        self._worker = worker
        self._task_id = task_id
        self._attempt = attempt
        self._lease_hash = lease_hash
        self._cancel = cancel
        lease = max(1, int(worker._cfg.lease_seconds))
        self.tick_seconds = max(MIN_GUARD_TICK_SECONDS, lease / 3)
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.heartbeats = 0
        self.renewals = 0
        self.failures = 0
        self.lease_lost = False

    def start(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="sql-lease-guard", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=self.tick_seconds + 5.0)

    def _loop(self) -> None:
        client = self._worker._client
        while not self._stop.wait(self.tick_seconds):
            try:
                client.heartbeat(0)
                self.heartbeats += 1
            except Exception as exc:  # noqa: BLE001 — classified below
                if self._record_failure(exc):
                    return
                continue
            try:
                client.renew_lease(self._task_id, self._attempt, self._lease_hash, int(self._worker._cfg.lease_seconds))
                self.renewals += 1
                self.failures = 0
            except Exception as exc:  # noqa: BLE001 — classified below
                if self._record_failure(exc):
                    return

    def _record_failure(self, exc: BaseException) -> bool:
        """Return True when the guard must stop and cancel the in-flight query."""
        transient = PullWorker._is_transient(exc)
        self.failures += 1
        self._worker.transient_failures += 1
        if not transient or self.failures >= MAX_GUARD_FAILURES:
            self.lease_lost = True
            self._cancel.set()
            return True
        return False


def build_client(spring_url: str, worker_id: str, capability: str, slots: int, token: str) -> SpringWorkerClient:
    return SpringWorkerClient(
        SpringWorkerConfig(
            base_url=spring_url,
            token=token,
            worker_id=worker_id,
            capability_key=capability,
            executor_version="sql-worker-v1",
            runtime_digest=os.environ.get("CODENAVI_SQL_RUNTIME_DIGEST", "sha256:unattested"),
            total_slots=max(1, slots),
        )
    )


def run_pull_worker(
    spring_url: str,
    worker_id: str,
    capability: str,
    slots: int,
    token: str,
    poll_seconds: float | None = None,
    stop_event: threading.Event | None = None,
    max_iterations: int | None = None,
) -> tuple[int, dict[str, Any]]:
    """CLI entry point for ``codenavi_sql.cli pull-worker``."""
    if not spring_url or not worker_id:
        raise ConfigurationError("PULL_WORKER_CONFIG_REQUIRED")
    base = PullWorkerConfig.from_env()
    cfg = PullWorkerConfig(
        content_root=base.content_root,
        poll_seconds=poll_seconds if poll_seconds is not None else base.poll_seconds,
        lease_seconds=base.lease_seconds,
        free_slots=max(1, slots),
        health_file=base.health_file,
        retry_window_seconds=base.retry_window_seconds,
        retry_base_seconds=base.retry_base_seconds,
        retry_cap_seconds=base.retry_cap_seconds,
    )
    worker = PullWorker(
        build_client(spring_url, worker_id, capability, slots, token),
        SlotConfig.from_env(),
        cfg,
        stop_event=stop_event,
    )
    worker.install_signal_handlers()
    started = time.monotonic()
    code = worker.run(max_iterations=max_iterations)
    summary = {
        "status": "stopped" if code == 0 else "failed",
        "claims": worker.claims,
        "executed": worker.executed,
        "dropped": worker.dropped,
        "transientFailures": worker.transient_failures,
        "retrySleeps": worker.retry_sleeps,
        "reaped": worker.reaped,
        "reasonCode": worker.fatal_reason,
        "elapsedMs": int((time.monotonic() - started) * 1000),
    }
    return code, summary

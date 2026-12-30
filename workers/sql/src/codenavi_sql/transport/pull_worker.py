"""Pull-mode SQL worker daemon (v3 ARCH-02 / ARCH-01).

The daemon never listens on a port and never touches the Docker socket: it
heartbeats, claims a job-v1 envelope, proves its lease to
``POST /internal/judging/v1/tasks/{taskId}/input`` to receive learner source,
executes against its own slot pool, and reports ``ResultEnvelopeV1``.

A SIGTERM performs a bounded drain: the in-flight attempt finishes and reports,
then the loop exits without claiming new work.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import signal
import threading
import time
from typing import Any, Callable

from ..contracts.errors import ConfigurationError
from ..contracts.payload import dataset_digest
from ..execution.executor import execute_job
from ..execution.slots import SlotConfig
from .spring_bridge import (
    SpringBridgeError,
    SpringWorkerClient,
    SpringWorkerConfig,
    decode_attempt_id,
    map_sql_result_to_result_v1,
)

DEFAULT_CONTENT_ROOT = "content/problems"
INFRA_SE = {"verdict": "SE", "reasonCode": "SQL_WORKER_UNAVAILABLE", "timingMs": {"total": 0}}


@dataclass(frozen=True)
class PullWorkerConfig:
    content_root: Path
    poll_seconds: float = 2.0
    lease_seconds: int = 60
    free_slots: int = 2
    health_file: Path = Path("/tmp/sql-worker-alive")

    @staticmethod
    def from_env() -> "PullWorkerConfig":
        raw_root = os.environ.get("CODENAVI_SQL_CONTENT_ROOT", DEFAULT_CONTENT_ROOT)
        return PullWorkerConfig(
            content_root=Path(raw_root),
            poll_seconds=float(os.environ.get("CODENAVI_SQL_POLL_SECONDS", "2")),
            lease_seconds=int(os.environ.get("CODENAVI_SQL_LEASE_SECONDS", "60")),
            free_slots=max(1, int(os.environ.get("CODENAVI_SQL_SLOTS", "2"))),
            health_file=Path(os.environ.get("CODENAVI_SQL_HEALTH_FILE", "/tmp/sql-worker-alive")),
        )


class ManifestLookupError(ConfigurationError):
    """The approved manifest digest is not present in the configured content root."""

    def __init__(self) -> None:
        super().__init__("MANIFEST_DIGEST_NOT_FOUND")


def find_manifest(content_root: Path, digest: str) -> dict[str, Any]:
    """Load the published manifest whose SHA-256 equals ``digest`` (fail-closed)."""
    if not isinstance(digest, str) or len(digest) != 64:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not content_root.is_dir():
        raise ConfigurationError("CONTENT_ROOT_MISSING")
    for path in sorted(content_root.rglob("manifest.json")):
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() == digest:
            return json.loads(raw.decode("utf-8"))
    raise ManifestLookupError()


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
    ) -> None:
        self._client = client
        self._slots = slots
        self._cfg = config
        self._execute = execute or (lambda job: execute_job(job, slots))
        self._stop = stop_event or threading.Event()
        self.claims = 0
        self.executed = 0
        self.dropped = 0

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

    def run(self, max_iterations: int | None = None) -> int:
        iterations = 0
        while not self._stop.is_set():
            iterations += 1
            if max_iterations is not None and iterations > max_iterations:
                break
            self._write_health()
            self._client.heartbeat(self._cfg.free_slots)
            job = self._client.claim_job_v1()
            if job is None:
                if not self._wait():
                    break
                continue
            self.claims += 1
            self.handle(job)
        return 0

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
        try:
            self._client.renew_lease(task_id, attempt, job["leaseToken"], self._cfg.lease_seconds)
        except SpringBridgeError:
            # Lease lost: never execute or finalize learner data on a stale lease.
            self.dropped += 1
            return None
        try:
            task_input = self._client.fetch_task_input(task_id, attempt, job["leaseToken"])
        except SpringBridgeError:
            self.dropped += 1
            return None
        if task_input.get("customInput") is not None:
            # SQL custom input is not part of the approved SQL contract.
            raw: dict[str, Any] = INFRA_SE
        else:
            try:
                digest = job.get("manifestDigest") or task_input.get("manifestDigest") or ""
                manifest = find_manifest(self._cfg.content_root, digest)
                raw = self._execute(build_execution_job(job, task_input, manifest))
                self.executed += 1
            except Exception:  # noqa: BLE001 — never leak driver/secrets to the caller
                raw = INFRA_SE
        try:
            return self._report(job, raw)
        except SpringBridgeError:
            self.dropped += 1
            return None

    def _report(self, job: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any] | None:
        return self._client.report_result_v1(map_sql_result_to_result_v1(job, raw))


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
        "status": "stopped",
        "claims": worker.claims,
        "executed": worker.executed,
        "dropped": worker.dropped,
        "elapsedMs": int((time.monotonic() - started) * 1000),
    }
    return code, summary

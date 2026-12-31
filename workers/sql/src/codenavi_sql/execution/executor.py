"""Bounded synchronous executor called only by the authenticated native adapter."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import importlib
import json
import os
import re
import secrets
import sys
import threading
import time
from typing import Any

from ..contracts.codec import parse_table, Table
from ..grading.comparator import compare
from ..contracts.payload import SqlSpec, dataset_digest, strict_keys, text
from ..contracts.errors import ConfigurationError, JudgeError
from .policy import validate_sql
from ..contracts.protocol import CONTRACT_VERSION, VERDICTS, validate_envelope
from .slots import Slot, SlotConfig

MAX_DATASETS = 64
MAX_FIXTURE_BYTES = 2 * 1024 * 1024


def parse_job(raw: Any) -> tuple[dict, SqlSpec, list[dict]]:
    job = strict_keys(raw, {"contractVersion", "identity", "purpose", "source", "spec", "datasets", "testPackageDigest", "problemRevisionId", "runtimeImageDigest"}, {"contractVersion", "identity", "purpose", "source", "spec", "datasets", "testPackageDigest"})
    validate_envelope(job)
    spec = SqlSpec.parse(job["spec"])
    text(job["source"], spec.limits.max_source_bytes)
    datasets = job["datasets"]
    if not isinstance(datasets, list) or not 1 <= len(datasets) <= MAX_DATASETS:
        raise ConfigurationError("INVALID_DATASETS")
    ids = set()
    for dataset in datasets:
        strict_keys(dataset, {"id", "visibility", "schema", "seed", "expected"}, {"id", "visibility", "schema", "seed", "expected"})
        text(dataset["id"], 128)
        if dataset["id"] in ids or not isinstance(dataset["visibility"], str) or dataset["visibility"] not in {"public", "hidden"}:
            raise ConfigurationError("INVALID_DATASET")
        ids.add(dataset["id"])
        if job["purpose"] == "run" and dataset["visibility"] != "public":
            raise ConfigurationError("RUN_HIDDEN_DATA_FORBIDDEN")
        size = 0
        for kind in ("schema", "seed"):
            statements = dataset[kind]
            if not isinstance(statements, list) or len(statements) > 128 or (kind == "schema" and not statements):
                raise ConfigurationError("INVALID_FIXTURE")
            for statement in statements:
                text(statement, spec.limits.max_source_bytes)
                size += len(statement.encode())
        if size > MAX_FIXTURE_BYTES:
            raise ConfigurationError("FIXTURE_LIMIT_EXCEEDED")
    digest = dataset_digest(datasets)
    if not isinstance(job["testPackageDigest"], str) or not secrets.compare_digest(digest, job["testPackageDigest"]):
        raise ConfigurationError("TEST_PACKAGE_DIGEST_MISMATCH")
    return job, spec, datasets


@contextmanager
def _timed_slot(config: SlotConfig, dialect: str, attempt_id: str, timing_ms: dict):
    slot = Slot(config, dialect, attempt_id)
    slot.__enter__()
    try:
        yield slot
    except BaseException:
        exc_info = sys.exc_info()
        t0 = time.perf_counter()
        try:
            slot.__exit__(*exc_info)
        finally:
            timing_ms["cleanup"] += round((time.perf_counter() - t0) * 1000, 3)
        raise
    else:
        t0 = time.perf_counter()
        try:
            slot.__exit__(None, None, None)
        finally:
            timing_ms["cleanup"] += round((time.perf_counter() - t0) * 1000, 3)


def execute_job(raw: dict, config: SlotConfig, cancel: threading.Event | None = None) -> dict:
    job, spec, datasets = parse_job(raw)
    cancel = cancel or threading.Event()
    identity = dict(job["identity"])
    identity["sequence"] += 1
    result = {"contractVersion": CONTRACT_VERSION, "identity": identity, "lifecycle": "finished", "verdict": "SE", "reasonCode": "INTERNAL_ERROR", "timingMs": {"parse": 0, "prepare": 0, "query": 0, "compare": 0, "cleanup": 0}, "completedDatasets": 0, "totalDatasets": len(datasets), "passed": 0, "total": len(datasets)}
    # Omit memoryKiB until a trustworthy peak measurement is available.
    started = time.perf_counter()
    deadline = started + spec.limits.total_ms / 1000
    deadline_exceeded = threading.Event()
    verdict_lock = threading.Lock()
    finalized = False
    current_phase = "parse"
    deadline_phase = None

    def expire() -> None:
        nonlocal deadline_phase
        with verdict_lock:
            if finalized:
                return
            deadline_phase = current_phase
            deadline_exceeded.set()
            cancel.set()

    deadline_timer = threading.Timer(spec.limits.total_ms / 1000, expire)
    deadline_timer.daemon = True
    deadline_timer.start()
    feedback = []
    profile = os.getenv("CODENAVI_SQL_PROFILE") == "1"
    resources = [] if profile and os.getenv("CODENAVI_SQL_RESOURCES") == "1" else None
    phases = {"preflight": 0.0, "container": 0.0, "ready": 0.0, "seed": 0.0}
    feedback_bytes = 0
    current_visibility = "hidden"
    try:
        if "runtimeImageDigest" in job:
            pinned_digest = config.images.get(spec.dialect, "").split("@")[-1]
            req_digest = job["runtimeImageDigest"]
            if (
                not isinstance(req_digest, str)
                or not re.fullmatch(r"sha256:[a-f0-9]{64}", req_digest)
                or req_digest != pinned_digest
            ):
                raise ConfigurationError("RUNTIME_DIGEST_MISMATCH")
        step = time.perf_counter()
        validate_sql(job["source"], spec.dialect, spec.tables, spec.limits)
        for dataset in datasets:
            for kind in ("schema", "seed"):
                for statement in dataset[kind]:
                    if cancel.is_set():
                        raise JudgeError("CANCELED")
                    if time.perf_counter() > deadline:
                        raise ConfigurationError("SUBMISSION_DEADLINE_EXCEEDED")
                    try:
                        validate_sql(statement, spec.dialect, spec.tables, spec.limits, purpose=kind)
                    except JudgeError:
                        raise ConfigurationError("AUTHOR_FIXTURE_POLICY_VIOLATION") from None
        result["timingMs"]["parse"] = round((time.perf_counter()-step)*1000, 3)
        current_phase = "prepare"
        driver = importlib.import_module("codenavi_sql.execution.drivers."+spec.dialect)

        def start_slot(stack):
            enter = time.perf_counter()
            slot = stack.enter_context(_timed_slot(config, spec.dialect, identity["attemptId"], result["timingMs"]))
            if profile:
                phases["preflight"] += slot.preflight_ms
                phases["container"] += (time.perf_counter() - enter) * 1000 - slot.preflight_ms
            return slot

        lookahead = os.getenv("CODENAVI_SQL_LOOKAHEAD") == "1"
        pending = None
        # Transfer exactly one disposable slot per dataset. WA, cancellation
        # and exceptions also unwind any unopened dataset before returning.
        with ExitStack() as standby:
            for index, dataset in enumerate(datasets):
                current_visibility = dataset["visibility"]
                if time.perf_counter() > deadline:
                    raise ConfigurationError("SUBMISSION_DEADLINE_EXCEEDED")
                if cancel.is_set():
                    raise JudgeError("CANCELED")
                expected = parse_table(dataset["expected"], spec.limits, oracle=True)
                if expected.columns != spec.columns:
                    raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
                with standby.pop_all() as active:
                    slot = pending if pending is not None else start_slot(active)
                    pending = None
                    if lookahead and index + 1 < len(datasets) and not cancel.is_set():
                        # Only start a clean DB. Never load data or run SQL out of order.
                        pending = start_slot(standby)
                    if cancel.is_set():
                        raise JudgeError("CANCELED")
                    step = time.perf_counter()
                    try:
                        runtime = driver.provision(slot, spec, dataset, cancel)
                    finally:
                        result["timingMs"]["prepare"] += round((time.perf_counter()-step)*1000, 3)
                        if profile:
                            phases["ready"] += slot.ready_ms
                            phases["seed"] += slot.seed_ms
                    step = time.perf_counter()
                    current_phase = "query"
                    try:
                        try:
                            actual: Table = driver.execute(slot, spec, job["source"], cancel)
                        finally:
                            current_phase = "cleanup"
                    finally:
                        result["timingMs"]["query"] += round((time.perf_counter()-step)*1000, 3)
                    # Cleanup is checked before accepting a dataset result.
                    if resources is not None:
                        probe = time.perf_counter()
                        resources.append(slot.usage())
                        phases["probe"] = phases.get("probe", 0) + (time.perf_counter() - probe) * 1000
                if cancel.is_set():
                    raise JudgeError("CANCELED")
                step = time.perf_counter()
                comparison = compare(expected, actual, spec.comparison, spec.limits)
                result["timingMs"]["compare"] += round((time.perf_counter()-step)*1000, 3)
                result["completedDatasets"] += 1
                result["runtime"] = {**runtime, "imageDigest": config.images[spec.dialect].split("@")[-1], "checkerVersion": "codenavi-sql-0.1.0"}
                if current_visibility == "public":
                    preview = {"datasetId": dataset["id"], "expected": expected.preview(spec.limits), "actual": actual.preview(spec.limits), "reasonCode": comparison.reason_code}
                    size = len(json.dumps(preview, ensure_ascii=False, separators=(",", ":")).encode())
                    if feedback_bytes + size <= spec.limits.max_feedback_bytes:
                        feedback.append(preview)
                        feedback_bytes += size
                    else:
                        result["publicFeedbackTruncated"] = True
                if comparison.equal:
                    result["passed"] += 1
                if not comparison.equal:
                    result.update(verdict="WA", reasonCode="RESULT_MISMATCH")
                    break
            else:
                result.update(verdict="AC", reasonCode="ACCEPTED")
    except JudgeError as exc:
        result.update(verdict=exc.verdict, reasonCode=exc.code)
        if exc.code == "CANCELED":
            result["lifecycle"] = "canceled"
        if job["purpose"] == "validate" and exc.verdict in {"RE", "TLE", "MLE", "OLE"}:
            result.update(verdict="SE", reasonCode="ORACLE_VALIDATION_FAILED")
    except Exception:
        # Never stringify driver/parser errors: they can contain hidden cells.
        result.update(verdict="SE", reasonCode="WORKER_INTERNAL_ERROR")
    with verdict_lock:
        # Both the active and speculative slots have unwound. A stop can
        # arrive during either cleanup, even after a mismatch was detected.
        if result["reasonCode"] != "SLOT_CLEANUP_FAILED":
            if deadline_exceeded.is_set() or time.perf_counter() >= deadline:
                # Budget exhaustion while the learner query itself was running
                # is a learner timeout (TLE), not an infrastructure failure.
                verdict = "TLE" if deadline_phase == "query" and job["purpose"] != "validate" else "SE"
                result.update(lifecycle="finished", verdict=verdict, reasonCode="SUBMISSION_DEADLINE_EXCEEDED")
            elif cancel.is_set():
                result.update(lifecycle="canceled", verdict="SE", reasonCode="CANCELED")
        finalized = True
    deadline_timer.cancel()
    if result["verdict"] not in VERDICTS:
        result.update(verdict="SE", reasonCode="UNSUPPORTED_WORKER_VERDICT")
    result["timingMs"]["total"] = round((time.perf_counter()-started)*1000, 3)
    result["timeMs"] = result["timingMs"]["query"]
    if profile and result["verdict"] == "AC":
        timing = result["timingMs"]
        phases["setup"] = timing["prepare"] - phases["ready"] - phases["seed"]
        phases.update({k: timing[k] for k in ("parse", "query", "compare", "cleanup", "total")})
        try:
            print(json.dumps({"sqlProfile": spec.dialect, "datasets": len(datasets),
                              **({"slots": resources} if resources is not None else {}),
                              "ms": {k: round(v, 3) for k, v in phases.items()}}), file=sys.stderr, flush=True)
        except (OSError, ValueError):
            pass  # A closed diagnostic stream cannot invalidate a completed grade.
    if feedback:
        result["publicFeedback"] = feedback
    return result

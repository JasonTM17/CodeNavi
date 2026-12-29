"""Bounded synchronous executor called only by the authenticated native adapter."""
from __future__ import annotations

from contextlib import contextmanager
import importlib
import json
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
        t0 = time.monotonic()
        try:
            slot.__exit__(*exc_info)
        finally:
            timing_ms["cleanup"] += round((time.monotonic() - t0) * 1000, 3)
        raise
    else:
        t0 = time.monotonic()
        try:
            slot.__exit__(None, None, None)
        finally:
            timing_ms["cleanup"] += round((time.monotonic() - t0) * 1000, 3)


def execute_job(raw: dict, config: SlotConfig, cancel: threading.Event | None = None) -> dict:
    job, spec, datasets = parse_job(raw)
    cancel = cancel or threading.Event()
    identity = dict(job["identity"])
    identity["sequence"] += 1
    result = {"contractVersion": CONTRACT_VERSION, "identity": identity, "lifecycle": "finished", "verdict": "SE", "reasonCode": "INTERNAL_ERROR", "timingMs": {"parse": 0, "prepare": 0, "query": 0, "compare": 0, "cleanup": 0}, "completedDatasets": 0, "totalDatasets": len(datasets), "passed": 0, "total": len(datasets)}
    # Omit memoryKiB until a trustworthy peak measurement is available.
    started = time.monotonic()
    deadline = started + spec.limits.total_ms / 1000
    deadline_exceeded = threading.Event()
    verdict_lock = threading.Lock()
    finalized = False

    def expire() -> None:
        with verdict_lock:
            if finalized:
                return
            deadline_exceeded.set()
            cancel.set()

    deadline_timer = threading.Timer(spec.limits.total_ms / 1000, expire)
    deadline_timer.daemon = True
    deadline_timer.start()
    feedback = []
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
        step = time.monotonic()
        validate_sql(job["source"], spec.dialect, spec.tables, spec.limits)
        for dataset in datasets:
            for kind in ("schema", "seed"):
                for statement in dataset[kind]:
                    if cancel.is_set():
                        raise JudgeError("CANCELED")
                    if time.monotonic() > deadline:
                        raise ConfigurationError("SUBMISSION_DEADLINE_EXCEEDED")
                    try:
                        validate_sql(statement, spec.dialect, spec.tables, spec.limits, purpose=kind)
                    except JudgeError:
                        raise ConfigurationError("AUTHOR_FIXTURE_POLICY_VIOLATION") from None
        result["timingMs"]["parse"] = round((time.monotonic()-step)*1000, 3)
        driver = importlib.import_module("codenavi_sql.execution.drivers."+spec.dialect)
        for dataset in datasets:
            current_visibility = dataset["visibility"]
            if time.monotonic() > deadline:
                raise ConfigurationError("SUBMISSION_DEADLINE_EXCEEDED")
            if cancel.is_set():
                raise JudgeError("CANCELED")
            expected = parse_table(dataset["expected"], spec.limits, oracle=True)
            if expected.columns != spec.columns:
                raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
            with _timed_slot(config, spec.dialect, identity["attemptId"], result["timingMs"]) as slot:
                step = time.monotonic()
                try:
                    runtime = driver.provision(slot, spec, dataset, cancel)
                finally:
                    result["timingMs"]["prepare"] += round((time.monotonic()-step)*1000, 3)
                step = time.monotonic()
                try:
                    actual: Table = driver.execute(slot, spec, job["source"], cancel)
                finally:
                    result["timingMs"]["query"] += round((time.monotonic()-step)*1000, 3)
                # Cleanup is checked before accepting a dataset result.
            if cancel.is_set():
                raise JudgeError("CANCELED")
            step = time.monotonic()
            comparison = compare(expected, actual, spec.comparison, spec.limits)
            result["timingMs"]["compare"] += round((time.monotonic()-step)*1000, 3)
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
        finalized = True
    deadline_timer.cancel()
    if deadline_exceeded.is_set() and result["verdict"] == "SE" and result["lifecycle"] != "canceled":
        result.update(lifecycle="finished", verdict="SE", reasonCode="SUBMISSION_DEADLINE_EXCEEDED")
    if result["verdict"] not in VERDICTS:
        result.update(verdict="SE", reasonCode="UNSUPPORTED_WORKER_VERDICT")
    result["timingMs"]["total"] = round((time.monotonic()-started)*1000, 3)
    result["timeMs"] = result["timingMs"]["query"]
    if feedback:
        result["publicFeedback"] = feedback
    return result

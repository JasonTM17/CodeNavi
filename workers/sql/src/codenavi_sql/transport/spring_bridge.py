"""Stdlib-only HTTP bridge connecting Python SQL workers to Spring's /internal/judging/v1/* endpoints."""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
import re
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request

from ..contracts.codec import CANONICAL_LIFECYCLES
from ..contracts.errors import ConfigurationError, JudgeError

SCHEMA_VERSION_V1 = "job-v1"
TOKEN_HEADER = "X-CodeNavi-Worker-Token"
MAX_SAFE_INT = 9_007_199_254_740_991
MAX_ENVELOPE_BYTES = 1_048_576

_JOB_REQUIRED = frozenset({
    "schemaVersion", "jobId", "recordId", "domainId", "attemptId",
    "generation", "leaseToken", "sequence", "mode", "purpose",
    "runtimeId", "revisionId",
})
_JOB_ALLOWED = _JOB_REQUIRED | {"pillar", "problemId", "priority", "traceparent", "deadlineAt", "limits", "manifestDigest"}

_RESULT_REQUIRED = frozenset({
    "schemaVersion", "jobId", "recordId", "attemptId", "generation",
    "leaseToken", "sequence", "verdict", "reasonCode", "infraErrorCode",
    "phaseTimingsMs",
})
_RESULT_ALLOWED = _RESULT_REQUIRED | {"domainId", "lifecycle", "timeMs", "memoryKiB", "passed", "total"}
_TIMING_PHASES = ("compile", "run", "check", "cleanup")
_TIMING_ALLOWED = frozenset(_TIMING_PHASES) | {"total"}
_LIMITS_REQUIRED = frozenset({
    "cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit",
    "fsizeBytes", "nofile", "network",
})
_LIMITS_ALLOWED = _LIMITS_REQUIRED | {"readonlyRootfs"}
_LIMITS_INT_KEYS = ("cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile")

_SQL_RUNTIMES = frozenset({"postgresql", "mysql"})
_VALID_PURPOSES = frozenset({"run", "submit"})
_VALID_PRIORITIES = frozenset({1, 5, 10, 50})
_VALID_VERDICTS = frozenset({"AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE"})
_INFRA_ERROR_CODES = frozenset({
    "SANDBOX_TIMEOUT",
    "CLEANUP_FAILED",
    "IMAGE_MISSING",
    "GOJUDGE_UNAVAILABLE",
    "SQL_WORKER_UNAVAILABLE",
    "CAPABILITY_UNAVAILABLE",
})


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never follow a 30x: the request carries the worker token.

    A misconfigured gateway, hostile DNS answer or compromised peer must not be
    able to replay ``X-CodeNavi-Worker-Token`` and a scored result envelope to
    another origin, so redirects surface as an HTTPError instead of a hop.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, D401
        return None


_POST_OPENER = urllib.request.build_opener(_NoRedirectHandler)

_REASON_TO_INFRA = {
    "SQL_WORKER_UNAVAILABLE": "SQL_WORKER_UNAVAILABLE",
    "DOCKER_UNAVAILABLE": "SQL_WORKER_UNAVAILABLE",
    "CONTAINER_CONTROL_ERROR": "SQL_WORKER_UNAVAILABLE",
    "CONTAINER_CONTROL_TIMEOUT": "SANDBOX_TIMEOUT",
    "ENGINE_START_TIMEOUT": "SQL_WORKER_UNAVAILABLE",
    "ENGINE_CONNECTION_FAILED": "SQL_WORKER_UNAVAILABLE",
    "SQL_PARSER_ERROR": "SQL_WORKER_UNAVAILABLE",
    "SQL_PARSER_RESOURCE_LIMIT": "SQL_WORKER_UNAVAILABLE",
    "WORKER_INTERNAL_ERROR": "SQL_WORKER_UNAVAILABLE",
    "SLOT_CLEANUP_FAILED": "CLEANUP_FAILED",
    "SLOT_TERMINATION_FAILED": "CLEANUP_FAILED",
    "CLEANUP_FAILED": "CLEANUP_FAILED",
    "SANDBOX_TIMEOUT": "SANDBOX_TIMEOUT",
    "SQL_QUERY_TIMEOUT": None,  # Learner query timeout stays TLE/SE without blaming worker infra
    "CANCELED": None,
    "IMAGE_MISSING": "IMAGE_MISSING",
    "ENGINE_DIGEST_REQUIRED": "IMAGE_MISSING",
    "ENGINE_DIGEST_MISMATCH": "IMAGE_MISSING",
    "RUNTIME_DIGEST_MISMATCH": "IMAGE_MISSING",
    "CAPABILITY_UNAVAILABLE": "CAPABILITY_UNAVAILABLE",
    "LINUX_RESOURCE_ISOLATION_REQUIRED": "CAPABILITY_UNAVAILABLE",
    "SECCOMP_REQUIRED": "CAPABILITY_UNAVAILABLE",
    "UNSAFE_DRIVER_FLAGS": "CAPABILITY_UNAVAILABLE",
    "GOJUDGE_UNAVAILABLE": "GOJUDGE_UNAVAILABLE",
    # Sandbox container / host-side failures only ever map onto the six codes
    # Spring's InternalJudgingWorkerController accepts (ALLOWED_INFRA_ERROR_CODES).
    "SANDBOX_UNAVAILABLE": "SQL_WORKER_UNAVAILABLE",
    "INVALID_SLOT_DATABASE": "SQL_WORKER_UNAVAILABLE",
    "INVALID_CONTAINER_ID": "SQL_WORKER_UNAVAILABLE",
    "SUBMISSION_DEADLINE_EXCEEDED": "SANDBOX_TIMEOUT",
    "FIXTURE_PREPARATION_TIMEOUT": "SANDBOX_TIMEOUT",
    "FIXTURE_PREPARATION_FAILED": "SQL_WORKER_UNAVAILABLE",
    "SQL_DISK_SPACE_EXHAUSTED": "SQL_WORKER_UNAVAILABLE",
    "SQL_FILE_DESCRIPTOR_LIMIT": "SQL_WORKER_UNAVAILABLE",
    "INVALID_FIXTURE": "SQL_WORKER_UNAVAILABLE",
    "ORACLE_COLUMN_CONTRACT_MISMATCH": "SQL_WORKER_UNAVAILABLE",
    "ORACLE_VALIDATION_FAILED": "SQL_WORKER_UNAVAILABLE",
    "AUTHOR_FIXTURE_POLICY_VIOLATION": "SQL_WORKER_UNAVAILABLE",
    "SOURCE_COMMIT_REQUIRED": "SQL_WORKER_UNAVAILABLE",
    "SOURCE_COMMIT_MISMATCH": "SQL_WORKER_UNAVAILABLE",
    "SOURCE_TREE_DIRTY": "SQL_WORKER_UNAVAILABLE",
    "SOURCE_TREE_CHANGED": "SQL_WORKER_UNAVAILABLE",
    "SOURCE_TREE_UNVERIFIED": "SQL_WORKER_UNAVAILABLE",
    "INVALID_READONLY_HOST": "SQL_WORKER_UNAVAILABLE",
    "INVALID_READONLY_IDENTIFIER": "SQL_WORKER_UNAVAILABLE",
    "READONLY_JOB_NOT_READY": "SQL_WORKER_UNAVAILABLE",
    "READONLY_JOB_ALREADY_PROVISIONED": "SQL_WORKER_UNAVAILABLE",
    "READONLY_JOB_CLEANED": "SQL_WORKER_UNAVAILABLE",
    "INTERNAL_ERROR": "SQL_WORKER_UNAVAILABLE",
    "INVALID_JOB_ID": "SQL_WORKER_UNAVAILABLE",
    "INVALID_CONTRACT": "SQL_WORKER_UNAVAILABLE",
    "UNSUPPORTED_DIALECT": "SQL_WORKER_UNAVAILABLE",
}

_RE_ID = re.compile(r"^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
_RE_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_RE_SPRING_ATTEMPT_ID = re.compile(r"^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-a([1-9][0-9]*)$")
_RE_DOMAIN = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")
_RE_TOKEN = re.compile(r"^[a-zA-Z0-9_-]+$")
_RE_REASON = re.compile(r"^[A-Z][A-Z0-9_]{0,79}$")
_RE_TRACEPARENT = re.compile(r"^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
_RE_DEADLINE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$")
_RE_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def _is_safe_int(value: Any, minimum: int = 0) -> bool:
    return type(value) is int and minimum <= value <= MAX_SAFE_INT


def _is_nonneg_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and 0.0 <= float(value) <= float(MAX_SAFE_INT)


def _round_ms(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return 0.0
    return round(max(0.0, float(value)), 3)


def validate_sql_job_v1(job: Any) -> dict[str, Any]:
    """Validate a claimed job-v1 envelope strictly for Python SQL execution."""
    if not isinstance(job, dict):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if set(job.keys()) - _JOB_ALLOWED:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if job.get("schemaVersion") != SCHEMA_VERSION_V1:
        raise ConfigurationError("ERR_UNSUPPORTED_VERSION")
    missing = _JOB_REQUIRED - set(job.keys())
    if missing:
        raise ConfigurationError("ERR_INVALID_GENERATION" if "generation" in missing else "ERR_MISSING_FIELD")
    if not isinstance(job["jobId"], str) or not _RE_ID.fullmatch(job["jobId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(job["recordId"], str) or not _RE_ID.fullmatch(job["recordId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(job["domainId"], str) or not (1 <= len(job["domainId"]) <= 160) or not _RE_DOMAIN.fullmatch(job["domainId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(job["attemptId"], str) or not (16 <= len(job["attemptId"]) <= 128) or not _RE_TOKEN.fullmatch(job["attemptId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not _is_safe_int(job["generation"], minimum=1):
        raise ConfigurationError("ERR_INVALID_GENERATION")
    if not isinstance(job["leaseToken"], str) or not (32 <= len(job["leaseToken"]) <= 256) or not _RE_TOKEN.fullmatch(job["leaseToken"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not _is_safe_int(job["sequence"], minimum=0):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if job["mode"] != "sql_query":
        raise ConfigurationError("ERR_UNKNOWN_MODE")
    if "pillar" in job and job["pillar"] != "sql":
        raise ConfigurationError("ERR_INVALID_FIELD")
    if job["purpose"] not in _VALID_PURPOSES:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if job["runtimeId"] not in _SQL_RUNTIMES:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(job["revisionId"], str) or not (1 <= len(job["revisionId"]) <= 128) or not _RE_TOKEN.fullmatch(job["revisionId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "problemId" in job and not _is_safe_int(job["problemId"], minimum=1):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "priority" in job and (type(job["priority"]) is not int or job["priority"] not in _VALID_PRIORITIES):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "traceparent" in job and (not isinstance(job["traceparent"], str) or not _RE_TRACEPARENT.fullmatch(job["traceparent"])):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "deadlineAt" in job and (not isinstance(job["deadlineAt"], str) or not _RE_DEADLINE.fullmatch(job["deadlineAt"])):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "manifestDigest" in job and (not isinstance(job["manifestDigest"], str) or not _RE_SHA256.fullmatch(job["manifestDigest"])):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "limits" in job:
        limits = job["limits"]
        if not isinstance(limits, dict):
            raise ConfigurationError("ERR_INVALID_FIELD")
        if set(limits.keys()) - _LIMITS_ALLOWED or _LIMITS_REQUIRED - set(limits.keys()):
            raise ConfigurationError("ERR_INVALID_FIELD")
        for key in _LIMITS_INT_KEYS:
            if not _is_safe_int(limits[key], minimum=1):
                raise ConfigurationError("ERR_INVALID_FIELD")
        if limits["network"] != "none":
            raise ConfigurationError("ERR_INVALID_FIELD")
        if "readonlyRootfs" in limits and type(limits["readonlyRootfs"]) is not bool:
            raise ConfigurationError("ERR_INVALID_FIELD")
    return job


def validate_result_v1(res: Any) -> dict[str, Any]:
    """Validate a ResultEnvelopeV1 payload before sending it to Spring Boot."""
    if not isinstance(res, dict):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if set(res.keys()) - _RESULT_ALLOWED:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if res.get("schemaVersion") != SCHEMA_VERSION_V1:
        raise ConfigurationError("ERR_UNSUPPORTED_VERSION")
    missing = _RESULT_REQUIRED - set(res.keys())
    if missing:
        raise ConfigurationError("ERR_INVALID_GENERATION" if "generation" in missing else "ERR_MISSING_FIELD")
    if not isinstance(res["jobId"], str) or not _RE_ID.fullmatch(res["jobId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(res["recordId"], str) or not _RE_ID.fullmatch(res["recordId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "domainId" in res and (not isinstance(res["domainId"], str) or not (1 <= len(res["domainId"]) <= 160) or not _RE_DOMAIN.fullmatch(res["domainId"])):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(res["attemptId"], str) or not (16 <= len(res["attemptId"]) <= 128) or not _RE_TOKEN.fullmatch(res["attemptId"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not _is_safe_int(res["generation"], minimum=1):
        raise ConfigurationError("ERR_INVALID_GENERATION")
    if not isinstance(res["leaseToken"], str) or not (32 <= len(res["leaseToken"]) <= 256) or not _RE_TOKEN.fullmatch(res["leaseToken"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not _is_safe_int(res["sequence"], minimum=0):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if res["verdict"] not in _VALID_VERDICTS:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if "lifecycle" in res and (not isinstance(res["lifecycle"], str) or res["lifecycle"] not in CANONICAL_LIFECYCLES):
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not isinstance(res["reasonCode"], str) or not _RE_REASON.fullmatch(res["reasonCode"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    infra = res["infraErrorCode"]
    if infra is not None:
        if not isinstance(infra, str) or infra not in _INFRA_ERROR_CODES:
            raise ConfigurationError("ERR_INVALID_FIELD")
        if res["verdict"] != "SE":
            raise ConfigurationError("ERR_INFRA_VERDICT_CONFLICT")
    timings = res["phaseTimingsMs"]
    if not isinstance(timings, dict) or set(timings.keys()) - _TIMING_ALLOWED or "total" not in timings:
        raise ConfigurationError("ERR_INVALID_FIELD")
    if not _is_nonneg_number(timings["total"]):
        raise ConfigurationError("ERR_INVALID_FIELD")
    total_ms = float(timings["total"])
    for phase in _TIMING_PHASES:
        if phase in timings:
            if not _is_nonneg_number(timings[phase]) or float(timings[phase]) > total_ms:
                raise ConfigurationError("ERR_INVALID_FIELD")
    for opt in ("timeMs", "memoryKiB"):
        if opt in res and not _is_nonneg_number(res[opt]):
            raise ConfigurationError("ERR_INVALID_FIELD")
    for opt in ("passed", "total"):
        if opt in res and not _is_safe_int(res[opt], minimum=0):
            raise ConfigurationError("ERR_INVALID_FIELD")
    return res


def map_sql_result_to_result_v1(job: dict[str, Any], sql_result: dict[str, Any]) -> dict[str, Any]:
    """Convert codenavi_sql executor output (protocol-v1 shape) into ResultEnvelopeV1."""
    validated_job = validate_sql_job_v1(job)
    verdict = str(sql_result.get("verdict") or "SE")
    raw_reason = str(sql_result.get("reasonCode") or ("ACCEPTED" if verdict == "AC" else "WORKER_FAILURE"))
    reason_code = raw_reason if _RE_REASON.fullmatch(raw_reason) else "WORKER_FAILURE"

    infra_error_code: str | None = None
    if verdict == "SE":
        infra_error_code = _REASON_TO_INFRA.get(reason_code)

    raw_timings = sql_result.get("timingMs") if isinstance(sql_result.get("timingMs"), dict) else {}
    phase_timings: dict[str, float] = {}
    if "query" in raw_timings:
        phase_timings["run"] = _round_ms(raw_timings["query"])
    if "run" in raw_timings:
        phase_timings["run"] = _round_ms(raw_timings["run"])
    if "compare" in raw_timings:
        phase_timings["check"] = _round_ms(raw_timings["compare"])
    if "check" in raw_timings:
        phase_timings["check"] = _round_ms(raw_timings["check"])
    if "cleanup" in raw_timings:
        phase_timings["cleanup"] = _round_ms(raw_timings["cleanup"])
    raw_total = _round_ms(raw_timings.get("total", 0.0))
    phase_timings["total"] = round(max([raw_total, *phase_timings.values()]), 3)

    envelope: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION_V1,
        "jobId": validated_job["jobId"],
        "recordId": validated_job["recordId"],
        "domainId": validated_job["domainId"],
        "attemptId": validated_job["attemptId"],
        "generation": validated_job["generation"],
        "leaseToken": validated_job["leaseToken"],
        "sequence": validated_job["sequence"] + 1,
        "verdict": verdict,
        "reasonCode": reason_code,
        "infraErrorCode": infra_error_code,  # explicitly serialized as null when non-infra
        "phaseTimingsMs": phase_timings,
    }
    if "lifecycle" in sql_result and sql_result["lifecycle"] is not None:
        lifecycle = sql_result["lifecycle"]
        if not isinstance(lifecycle, str) or lifecycle not in CANONICAL_LIFECYCLES:
            raise ConfigurationError("ERR_INVALID_FIELD")
        envelope["lifecycle"] = lifecycle
    if "run" in phase_timings:
        envelope["timeMs"] = phase_timings["run"]
    if type(sql_result.get("passed")) is int and sql_result["passed"] >= 0:
        envelope["passed"] = sql_result["passed"]
    if type(sql_result.get("total")) is int and sql_result["total"] >= 0:
        envelope["total"] = sql_result["total"]
    return validate_result_v1(envelope)


class SpringBridgeError(JudgeError):
    """Typed HTTP error returned by Spring Boot's /internal/judging/* bridge."""

    def __init__(self, code: str, http_status: int, *, retryable: bool | None = None) -> None:
        super().__init__(code, "SE")
        self.http_status = http_status
        self.retryable = (http_status in (429, 503)) if retryable is None else bool(retryable)


@dataclass(frozen=True)
class SpringWorkerConfig:
    base_url: str
    token: str
    worker_id: str
    capability_key: str
    executor_version: str
    runtime_digest: str
    profile_digest: str = "sha256:unattested"
    instance_id: str = ""
    total_slots: int = 1
    max_allowed_priority: int = 50
    lease_ttl_seconds: int = 30
    heartbeat_ttl_seconds: int = 30
    timeout_seconds: float = 10.0

    def __post_init__(self) -> None:
        parsed = urllib.parse.urlparse(self.base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("base_url must be an absolute http/https URL")
        if not self.token.strip():
            raise ValueError("token is required")
        if not self.worker_id.strip() or not self.capability_key.strip():
            raise ValueError("worker_id and capability_key are required")
        if self.total_slots < 1:
            raise ValueError("total_slots must be positive")


def _error_code_from_body(raw: bytes, default: str = "SPRING_BRIDGE_ERROR") -> str:
    try:
        parsed = json.loads(raw.decode("utf-8"))
        err = parsed.get("error") if isinstance(parsed, dict) else None
        if isinstance(err, dict) and isinstance(err.get("code"), str):
            return err["code"]
        if isinstance(err, str) and err:
            return err
    except (UnicodeDecodeError, ValueError):
        pass
    return default


def _raise_for_status(status: int, body: bytes) -> None:
    if status == 401:
        raise SpringBridgeError("WORKER_AUTH_FAILED", 401, retryable=False)
    if status == 429:
        raise SpringBridgeError(_error_code_from_body(body, "WORKER_CAPACITY_EXCEEDED"), 429, retryable=True)
    if status == 503:
        raise SpringBridgeError(_error_code_from_body(body, "SQL_WORKER_UNAVAILABLE"), 503, retryable=True)
    if status == 409:
        raise SpringBridgeError(_error_code_from_body(body, "ATTEMPT_CONFLICT"), 409, retryable=False)
    if status == 400:
        raise SpringBridgeError(_error_code_from_body(body, "BAD_REQUEST"), 400, retryable=False)
    if status != 200:
        raise SpringBridgeError(_error_code_from_body(body), status, retryable=500 <= status <= 599)


def _decode_json_object(body: bytes) -> dict[str, Any]:
    if not body or not body.strip():
        raise ConfigurationError("ERR_INVALID_FIELD")
    if len(body) > MAX_ENVELOPE_BYTES:
        raise ConfigurationError("ERR_PAYLOAD_TOO_LARGE")
    try:
        parsed = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ConfigurationError("ERR_INVALID_FIELD") from exc
    if not isinstance(parsed, dict):
        raise ConfigurationError("ERR_INVALID_FIELD")
    return parsed


def decode_attempt_id(attempt_id: str) -> tuple[str, int] | None:
    """Decode Spring's `<taskUuid>-a<attempt>` identifier."""
    if not isinstance(attempt_id, str):
        return None
    match = _RE_SPRING_ATTEMPT_ID.fullmatch(attempt_id)
    if not match:
        return None
    return match.group(1), int(match.group(2))


class SpringWorkerClient:
    """Thread-safe stdlib HTTP client for Spring Boot's job-v1 worker bridge."""

    def __init__(self, config: SpringWorkerConfig) -> None:
        self._cfg = config
        self._base = config.base_url.rstrip("/")
        self._instance_id = config.instance_id or config.worker_id

    def _post_json(self, path: str, payload: dict[str, Any]) -> tuple[int, bytes]:
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(raw) > MAX_ENVELOPE_BYTES:
            raise ConfigurationError("ERR_PAYLOAD_TOO_LARGE")
        req = urllib.request.Request(
            url=f"{self._base}{path}",
            data=raw,
            method="POST",
            headers={
                "Content-Type": "application/json",
                TOKEN_HEADER: self._cfg.token,
            },
        )
        try:
            with _POST_OPENER.open(req, timeout=self._cfg.timeout_seconds) as resp:
                return int(resp.status), resp.read(MAX_ENVELOPE_BYTES + 1)
        except urllib.error.HTTPError as exc:
            return int(exc.code), exc.read(MAX_ENVELOPE_BYTES + 1)

    def heartbeat(self, free_slots: int) -> dict[str, Any]:
        status, body = self._post_json(
            "/internal/judging/heartbeat",
            {
                "capabilityKey": self._cfg.capability_key,
                "instanceId": self._instance_id,
                "workerId": self._cfg.worker_id,
                "executorVersion": self._cfg.executor_version,
                "runtimeDigest": self._cfg.runtime_digest,
                "profileDigest": self._cfg.profile_digest,
                "freeSlots": max(0, int(free_slots)),
                "totalSlots": self._cfg.total_slots,
                "ttlSeconds": self._cfg.heartbeat_ttl_seconds,
            },
        )
        _raise_for_status(status, body)
        return _decode_json_object(body)

    def claim_job_v1(self) -> dict[str, Any] | None:
        status, body = self._post_json(
            "/internal/judging/v1/claim",
            {
                "workerId": self._cfg.worker_id,
                "capabilityKey": self._cfg.capability_key,
                "executorVersion": self._cfg.executor_version,
                "runtimeDigest": self._cfg.runtime_digest,
                "maxAllowedPriority": self._cfg.max_allowed_priority,
                "leaseTtlSeconds": self._cfg.lease_ttl_seconds,
            },
        )
        if status == 204:
            return None
        _raise_for_status(status, body)
        job = _decode_json_object(body)
        return validate_sql_job_v1(job)

    def renew_lease(self, task_id: str, attempt: int, lease_hash: str, extend_seconds: int = 30) -> dict[str, Any]:
        if not isinstance(task_id, str) or not _RE_UUID.fullmatch(task_id):
            raise ConfigurationError("ERR_INVALID_FIELD")
        if type(attempt) is not int or attempt < 1:
            raise ConfigurationError("ERR_INVALID_FIELD")
        if not isinstance(lease_hash, str) or not (32 <= len(lease_hash) <= 256) or not _RE_TOKEN.fullmatch(lease_hash):
            raise ConfigurationError("ERR_INVALID_FIELD")
        if type(extend_seconds) is not int or extend_seconds < 1:
            raise ConfigurationError("ERR_INVALID_FIELD")
        status, body = self._post_json(
            "/internal/judging/renew",
            {
                "taskId": task_id,
                "attempt": attempt,
                "leaseHash": lease_hash,
                "extendSeconds": extend_seconds,
            },
        )
        _raise_for_status(status, body)
        return _decode_json_object(body)

    def report_result_v1(self, result_v1: dict[str, Any]) -> dict[str, Any]:
        validated = validate_result_v1(result_v1)
        status, body = self._post_json("/internal/judging/v1/result", validated)
        _raise_for_status(status, body)
        return _decode_json_object(body)

    def fetch_task_input(self, task_id: str, attempt: int, lease_hash: str, worker_id: str | None = None) -> dict[str, Any]:
        """Read learner source/custom input for this exact lease (ARCH-01)."""
        if not isinstance(task_id, str) or not _RE_UUID.fullmatch(task_id):
            raise ConfigurationError("ERR_INVALID_FIELD")
        if type(attempt) is not int or attempt < 1:
            raise ConfigurationError("ERR_INVALID_FIELD")
        if not isinstance(lease_hash, str) or not (32 <= len(lease_hash) <= 256) or not _RE_TOKEN.fullmatch(lease_hash):
            raise ConfigurationError("ERR_INVALID_FIELD")
        status, body = self._post_json(
            f"/internal/judging/v1/tasks/{task_id}/input",
            {
                "workerId": worker_id or self._cfg.worker_id,
                "attempt": attempt,
                "leaseHash": lease_hash,
            },
        )
        _raise_for_status(status, body)
        if len(body) > MAX_ENVELOPE_BYTES + 262144:
            raise ConfigurationError("ERR_PAYLOAD_TOO_LARGE")
        try:
            parsed = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise ConfigurationError("ERR_INVALID_FIELD") from exc
        if not isinstance(parsed, dict):
            raise ConfigurationError("ERR_INVALID_FIELD")
        source = parsed.get("sourceCode")
        if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
            raise ConfigurationError("ERR_INVALID_FIELD")
        custom = parsed.get("customInput")
        if custom is not None and (not isinstance(custom, str) or len(custom.encode("utf-8")) > MAX_CUSTOM_INPUT_BYTES):
            raise ConfigurationError("ERR_INVALID_FIELD")
        digest = parsed.get("manifestDigest")
        if digest is not None and (not isinstance(digest, str) or not _RE_SHA256.fullmatch(digest)):
            raise ConfigurationError("ERR_INVALID_FIELD")
        return parsed

    def run_once(self, execute_fn: Callable[[dict[str, Any]], dict[str, Any]]) -> dict[str, Any] | None:
        """Claim one SQL job-v1 envelope, execute safely, and report ResultEnvelopeV1."""
        job = self.claim_job_v1()
        if job is None:
            return None
        try:
            raw_result = execute_fn(job)
            result_v1 = map_sql_result_to_result_v1(job, raw_result)
        except Exception:  # noqa: BLE001 — never leak driver/exception details to caller
            result_v1 = map_sql_result_to_result_v1(
                job,
                {"verdict": "SE", "reasonCode": "SQL_WORKER_UNAVAILABLE", "timingMs": {"total": 0}},
            )
        return self.report_result_v1(result_v1)


MAX_SOURCE_BYTES = 262144
MAX_CUSTOM_INPUT_BYTES = 65536

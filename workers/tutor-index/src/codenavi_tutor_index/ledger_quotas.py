"""Phase 93 (TC-93) execution gating, provider circuit breaker and tutor operations quotas.

Completes InMemoryCostLedger (accounting core in ledger_accounting.py) with
execute/observability and adds the tutor-only breaker + static fallback gate.
"""

from __future__ import annotations

import copy
import datetime as _datetime
from decimal import Decimal, InvalidOperation
import math
import re
import threading
import time
from typing import Any, Callable, Mapping

from .ledger_accounting import (
    DEFAULT_DAY,
    MONEY_QUANTUM,
    STATE_CANCELLED,
    STATE_RESERVED,
    STATE_SETTLED,
    STATE_UNKNOWN,
    THREE_CORE_STATES,
    _CODE_ENUM_RE,
    _CostLedgerAccounting,
    _f,
    _money,
    _safe_code,
    canonical_day,
)

class InMemoryCostLedger(_CostLedgerAccounting):
    """Thread-safe cost ledger: accounting core + execute/observability (Phase 93)."""
    def execute(
        self,
        requestId: str,
        *,
        estimateFn: Callable[[], Any] | None = None,
        estimatedMaxUsd: Any | None = None,
        providerCall: Callable[[], Mapping[str, Any]] | None = None,
        userScope: str = "default-user",
        day: str = DEFAULT_DAY,
        cancelBeforeSendFlag: bool = False,
        shouldCancelBeforeSend: Callable[[], bool] | None = None,
        timeoutMs: int | None = None,
    ) -> dict[str, Any]:
        """Estimate -> reserve -> (optional pre-send cancel) -> provider -> settle/unknown.

        Never calls provider when estimation fails, reservation fails, replay occurs,
        cancellation happens before send, or budget/rate limit rejects the request.
        """
        t0 = time.monotonic()
        if estimateFn is not None:
            try:
                est = estimateFn()
            except Exception:
                est = None
            if est is None:
                self.recordLatency((time.monotonic() - t0) * 1000, step="estimate", errorCode="ESTIMATION_FAILED")
                return {"requestId": str(requestId), "reserved": False, "providerCalled": False, "code": "ESTIMATION_FAILED", "needsReconcile": False, "providerCallCountDelta": 0}
        else:
            est = estimatedMaxUsd
        try:
            est_check = _money(est)
            if est_check <= 0:
                raise ValueError("non-positive estimate")
        except ValueError:
            self.recordLatency((time.monotonic() - t0) * 1000, step="estimate", errorCode="INVALID_COST_ESTIMATE")
            return {"requestId": str(requestId), "reserved": False, "providerCalled": False, "code": "INVALID_COST_ESTIMATE", "needsReconcile": False, "providerCallCountDelta": 0}

        self.recordLatency((time.monotonic() - t0) * 1000, step="estimate")
        t_reserve = time.monotonic()
        res = self.reserve(requestId, est_check, userScope=userScope, day=day)
        self.recordLatency((time.monotonic() - t_reserve) * 1000, step="reserve")
        if not res["reserved"] or res["idempotentReplay"] or res["state"] != STATE_RESERVED:
            return {**res, "providerCalled": False, "providerCallCountDelta": 0}

        cancelled = cancelBeforeSendFlag or (shouldCancelBeforeSend() if shouldCancelBeforeSend is not None else False)
        if cancelled:
            t_cancel = time.monotonic()
            cres = self.cancelBeforeSend(requestId)
            self.recordLatency((time.monotonic() - t_cancel) * 1000, step="cancel_before_send")
            return {**cres, "reserved": False, "providerCalled": False, "code": "CANCELLED_BEFORE_SEND", "needsReconcile": False, "providerCallCountDelta": 0}

        if providerCall is None:
            raise ValueError("providerCall required when sending to provider")

        with self._lock:
            entry = self._entries[str(requestId)]
            if entry["state"] != STATE_RESERVED:
                return {**self._snapshotLocked(entry), "providerCalled": False, "providerCallCountDelta": 0}
            entry["sentToProvider"] = True
            entry["providerCallCount"] += 1
            self.providerCallCount += 1

        t_provider = time.monotonic()
        try:
            out = providerCall()
            self.recordLatency((time.monotonic() - t_provider) * 1000, step="provider")
            if not isinstance(out, Mapping):
                raise ConnectionError("provider response lost before valid payload")
            usage = out.get("usage") if isinstance(out.get("usage"), Mapping) else {}
            actual = usage.get("actualUsd", out.get("actualUsd"))
            if actual is None:
                mres = self.markUnknown(requestId, "PROVIDER_USAGE_MISSING_AFTER_RESPONSE")
                return {**mres, "providerCalled": True, "status": STATE_UNKNOWN, "providerCallCountDelta": 1}
            t_settle = time.monotonic()
            sres = self.settle(
                requestId,
                actual,
                usage=usage,
                result=out.get("result", {k: v for k, v in out.items() if k != "usage"}),
                latencyMs=(time.monotonic() - t0) * 1000,
            )
            self.recordLatency((time.monotonic() - t_settle) * 1000, step="settle")
            return {**sres, "status": STATE_SETTLED, "providerCalled": True, "providerCallCountDelta": 1}
        except (TimeoutError, ConnectionError) as exc:
            self.recordLatency((time.monotonic() - t_provider) * 1000, step="provider", timeout=isinstance(exc, TimeoutError))
            code = "PROVIDER_TIMEOUT_AFTER_SEND" if isinstance(exc, TimeoutError) else "PROVIDER_CONNECTION_LOST_AFTER_SEND"
            mres = self.markUnknown(requestId, code, latencyMs=(time.monotonic() - t0) * 1000)
            return {
                **mres,
                "status": STATE_UNKNOWN,
                "providerCalled": True,
                "providerCallCountDelta": 1,
                "timeoutContractMs": timeoutMs,
                "shouldRetryProvider": False,
            }

    def observabilitySnapshot(self) -> dict[str, Any]:
        with self._lock:
            vals = sorted(self._latenciesMs)
            p95 = vals[max(0, math.ceil(0.95 * len(vals)) - 1)] if vals else 0.0
            step_p95 = {}
            for step, arr in sorted(self._stepLatenciesMs.items()):
                s = sorted(arr)
                step_p95[step] = s[max(0, math.ceil(0.95 * len(s)) - 1)] if s else 0.0
            spent = sum(b["spentUsd"] for b in self._budgets.values())
            reserved = sum(b["reservedUsd"] for b in self._budgets.values())
            unknown_holds = sum(
                (e["estimatedMaxUsd"] for e in self._entries.values() if e["state"] == STATE_UNKNOWN),
                Decimal("0.000000"),
            )
            return {
                "p95Ms": round(p95, 3),
                "stepP95Ms": {k: round(v, 3) for k, v in step_p95.items()},
                "timeoutCount": self._timeoutCount,
                "errorCounts": dict(self._errorCounts),
                "promptTokens": self._promptTokens,
                "completionTokens": self._completionTokens,
                "grantedCount": self.grantedCount,
                "providerCallCount": self.providerCallCount,
                "spentUsd": _f(spent),
                "reservedUsd": _f(reserved),
                "unknownHoldUsd": _f(unknown_holds),
                "alerts": copy.deepcopy(self.alerts),
                "alertCount": len(self.alerts),
                "reconciliationLedger": [
                    {
                        "requestId": e["requestId"],
                        "state": e["state"],
                        "estimatedMaxUsd": _f(e["estimatedMaxUsd"]),
                        "actualUsd": _f(e["actualUsd"]) if e["actualUsd"] is not None else None,
                        "providerCallCount": e["providerCallCount"],
                        "needsReconcile": e["state"] == STATE_UNKNOWN,
                    }
                    for e in self._entries.values()
                ],
            }

class ProviderCircuitBreaker:
    """Isolated circuit breaker for the tutor provider only (never grading)."""

    def __init__(self, failureThreshold: int = 3, cooldownMs: int = 30_000, clockMs: Callable[[], int] | None = None):
        if failureThreshold < 1 or cooldownMs < 0:
            raise ValueError("invalid breaker configuration")
        self.failureThreshold = int(failureThreshold)
        self.cooldownMs = int(cooldownMs)
        self._clockMs = clockMs or (lambda: int(time.monotonic() * 1000))
        self._lock = threading.Lock()
        self.state = "closed"
        self.consecutiveFailures = 0
        self.openedAtMs: int | None = None
        self.halfOpenInFlight = False
        self.probeCount = 0

    def try_acquire(self) -> dict[str, Any]:
        with self._lock:
            now = int(self._clockMs())
            if self.state == "open":
                if self.openedAtMs is not None and now - self.openedAtMs >= self.cooldownMs:
                    self.state = "half_open"
                    self.halfOpenInFlight = True
                    self.probeCount += 1
                    return {"allowed": True, "code": "HALF_OPEN_PROBE", "state": self.state, "probe": True}
                return {"allowed": False, "code": "CIRCUIT_OPEN", "state": self.state, "probe": False}
            if self.state == "half_open":
                if self.halfOpenInFlight:
                    return {"allowed": False, "code": "CIRCUIT_HALF_OPEN_BUSY", "state": self.state, "probe": False}
                self.halfOpenInFlight = True
                self.probeCount += 1
                return {"allowed": True, "code": "HALF_OPEN_PROBE", "state": self.state, "probe": True}
            return {"allowed": True, "code": "CLOSED_OK", "state": self.state, "probe": False}

    def allowRequest(self) -> bool:
        return bool(self.try_acquire()["allowed"])

    def recordSuccess(self) -> None:
        with self._lock:
            self.state = "closed"
            self.consecutiveFailures = 0
            self.openedAtMs = None
            self.halfOpenInFlight = False

    def recordFailure(self) -> None:
        with self._lock:
            if self.state == "half_open" or self.halfOpenInFlight:
                self.state = "open"
                self.openedAtMs = int(self._clockMs())
                self.halfOpenInFlight = False
                return
            self.consecutiveFailures += 1
            if self.consecutiveFailures >= self.failureThreshold:
                self.state = "open"
                self.openedAtMs = int(self._clockMs())

    def releaseUnusedProbe(self) -> None:
        """Release a half-open permit when budget/rate-limit rejected before calling provider."""
        with self._lock:
            if self.state == "half_open":
                self.halfOpenInFlight = False

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "state": self.state,
                "consecutiveFailures": self.consecutiveFailures,
                "openedAtMs": self.openedAtMs,
                "halfOpenInFlight": self.halfOpenInFlight,
                "probeCount": self.probeCount,
            }

CircuitBreaker = ProviderCircuitBreaker

STATIC_AUTHOR_HINTS: dict[str, str] = {
    "algorithm": "Hãy viết lại bất biến vòng lặp và tự chạy tay trên một mảng 3 phần tử có số âm trước khi sửa code.",
    "sql": "Hãy kiểm tra điều kiện lọc NULL và quan hệ một-nhiều bằng một bảng dữ liệu mẫu nhỏ tự đặt.",
    "patterns": "H\u00e3y x\u00e1c \u0111\u1ecbnh tr\u00e1ch nhi\u1ec7m thay \u0111\u1ed5i theo th\u1eddi gian r\u1ed3i v\u1ebd quan h\u1ec7 \u1ee7y nhi\u1ec7m tr\u01b0\u1edbc khi ch\u1ecdn m\u1eabu thi\u1ebft k\u1ebf.",
    "system-design": "Hãy tách rõ lưu lượng \u0111\u1ed3ng b\u1ed9 v\u00e0 b\u1ea5t \u0111\u1ed3ng b\u1ed9, sau \u0111\u00f3 \u01b0\u1edbc l\u01b0\u1ee3ng n\u00fat th\u1eaft v\u00e0 chi\u1ebfn l\u01b0\u1ee3c suy gi\u1ea3m.",
}

class LearningFlowRunner:
    """Deterministic baseline run/submit runner spy independent of AI provider state."""

    def __init__(self):
        self.runCalls = 0
        self.submitCalls = 0
        self.perPillar: dict[str, dict[str, int]] = {}
        self.scoreWriteCalls = 0

    def _slot(self, pillar: str) -> dict[str, int]:
        return self.perPillar.setdefault(pillar, {"run": 0, "submit": 0, "runOk": 0, "submitOk": 0})

    def run(self, pillar: str, problemId: str = "problem-baseline", code: str = "") -> dict[str, Any]:
        self.runCalls += 1
        s = self._slot(pillar)
        s["run"] += 1
        s["runOk"] += 1
        return {"ok": True, "runOk": True, "pillar": pillar, "problemId": problemId, "runIndex": s["run"], "providerUsed": False}

    def submit(self, pillar: str, problemId: str = "problem-baseline", code: str = "") -> dict[str, Any]:
        self.submitCalls += 1
        s = self._slot(pillar)
        s["submit"] += 1
        s["submitOk"] += 1
        return {"ok": True, "submitOk": True, "verdict": "accepted", "pillar": pillar, "problemId": problemId, "submissionIndex": s["submit"], "providerUsed": False}

class TutorOperationsService:
    """Tutor-only provider gate combining ledger, circuit breaker and static fallback."""

    def __init__(
        self,
        ledger: InMemoryCostLedger,
        circuitBreaker: ProviderCircuitBreaker | None = None,
        *,
        providerEnabled: bool = True,
        learningFlow: LearningFlowRunner | None = None,
    ):
        self.ledger = ledger
        self.breaker = circuitBreaker or ProviderCircuitBreaker()
        self.providerEnabled = bool(providerEnabled)
        self.learningFlow = learningFlow or LearningFlowRunner()
        self.providerCalls = 0

    def staticHintFallback(self, pillar: str, reasonCode: str) -> dict[str, Any]:
        hint = STATIC_AUTHOR_HINTS.get(pillar, STATIC_AUTHOR_HINTS["algorithm"])
        return {
            "status": "static_hint",
            "mode": "staticHint",
            "origin": "author_fallback",
            "staticHint": hint,
            "hintText": hint,
            "text": hint,
            "claims": [],
            "citations": [],
            "providerCalled": False,
            "fallbackReason": reasonCode,
            "code": reasonCode,
            "needsReconcile": False,
            "scoreWritePathTouched": False,
        }

    def askTutor(
        self,
        pillar: str,
        requestId: str,
        *,
        estimatedMaxUsd: Any,
        providerCall: Callable[[], Mapping[str, Any]],
        userScope: str = "learner-ops",
        day: str = DEFAULT_DAY,
        estimateFn: Callable[[], Any] | None = None,
    ) -> dict[str, Any]:
        if not self.providerEnabled:
            return self.staticHintFallback(pillar, "PROVIDER_DISABLED")
        permit = self.breaker.try_acquire()
        if not permit["allowed"]:
            return self.staticHintFallback(pillar, permit["code"])

        def _wrapped() -> Mapping[str, Any]:
            self.providerCalls += 1
            try:
                out = providerCall()
            except Exception:
                self.breaker.recordFailure()
                raise
            self.breaker.recordSuccess()
            return out

        result = self.ledger.execute(
            requestId,
            estimateFn=estimateFn,
            estimatedMaxUsd=estimatedMaxUsd,
            providerCall=_wrapped,
            userScope=userScope,
            day=day,
        )
        if not result.get("providerCalled"):
            self.breaker.releaseUnusedProbe()
            if result.get("code") in ("ESTIMATION_FAILED", "INVALID_COST_ESTIMATE"):
                fb = self.staticHintFallback(pillar, result["code"])
                fb["estimationFailed"] = True
                return fb
            out = dict(result)
            out.setdefault("providerCalled", False)
            return out

        if result.get("status") == STATE_SETTLED:
            return {
                "status": "hint",
                "origin": "provider",
                "mode": "ai_tutor",
                "providerCalled": True,
                "requestId": str(requestId),
                "ledgerState": STATE_SETTLED,
                "actualUsd": result.get("actualUsd"),
                "result": result.get("result"),
                "needsReconcile": False,
                "breakerState": self.breaker.state,
            }

        # unknown_pending_reconcile: never auto-retry; surface safe static hint alongside reconcile flag.
        fb = self.staticHintFallback(pillar, result.get("code", "UNKNOWN_PENDING_RECONCILE"))
        fb.update(
            {
                "status": STATE_UNKNOWN,
                "mode": "staticHint",
                "needsReconcile": True,
                "ledgerState": STATE_UNKNOWN,
                "requestId": str(requestId),
                "providerCalled": True,
                "shouldRetryProvider": False,
                "circuitBreakerState": self.breaker.snapshot(),
            }
        )
        return fb

    def submitLearningFlow(self, pillar: str, action: str = "submit", problemId: str = "problem-baseline", code: str = "") -> dict[str, Any]:
        if action == "run":
            return self.learningFlow.run(pillar, problemId=problemId, code=code)
        if action == "submit":
            return self.learningFlow.submit(pillar, problemId=problemId, code=code)
        raise ValueError("action must be 'run' or 'submit'")

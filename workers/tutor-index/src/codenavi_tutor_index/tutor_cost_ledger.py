"""Phase 93 (TC-93): daily cost caps, atomic reservations, usage settlement and incident ops.

Three ledger lifecycle states:
  reserved -> settled
  reserved -> unknown_pending_reconcile -> settled | cancelled (via reconcile only)

Budget invariant (in-memory and PostgreSQL NUMERIC(12,6)):
  occupied_usd = spent_usd + reserved_usd
  hold headroom = cap_usd - spent_usd - reserved_usd
  `unknown_pending_reconcile` keeps its `estimatedMaxUsd` hold inside `reserved_usd`
  (hold is NOT released on timeout) until `reconcile` settles actual usage or the
  provider explicitly confirms it never received the request.

Pure Python stdlib only at module import time. `psycopg` is imported lazily inside
PostgreSQL connection helpers so this module runs under Python 3.14 / 3.12 and `-S`.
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

STATE_RESERVED = "reserved"
STATE_SETTLED = "settled"
STATE_UNKNOWN = "unknown_pending_reconcile"
STATE_CANCELLED = "cancelled"
THREE_CORE_STATES = (STATE_RESERVED, STATE_SETTLED, STATE_UNKNOWN)

MONEY_QUANTUM = Decimal("0.000001")
DEFAULT_DAY = "2026-12-28"

_CODE_ENUM_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")


def _money(value: Any) -> Decimal:
    if isinstance(value, bool) or value is None:
        raise ValueError("COST_AMOUNT_INVALID")
    try:
        d = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError("COST_AMOUNT_INVALID") from None
    if not d.is_finite():
        raise ValueError("COST_AMOUNT_NOT_FINITE")
    return d.quantize(MONEY_QUANTUM)


def _f(d: Decimal) -> float:
    return float(d)


def _safe_code(value: Any, fallback: str = "PROVIDER_ERROR_REDACTED") -> str:
    candidate = str(value or "").upper()
    return candidate if _CODE_ENUM_RE.match(candidate) else fallback


def canonical_day(value: Any) -> str:
    if isinstance(value, _datetime.date):
        return value.isoformat()
    return str(value)[:10]


class InMemoryCostLedger:
    """Thread-safe cost ledger with per-day budget caps, idempotency and rate limits.

    Locking: one real `threading.RLock` serializes reservation, settlement, unknown
    transition, cancellation and reconciliation, mirroring a single atomic DB
    transaction. Budget key is `(scope_key, day)` where `scope_key` is `userScope`
    by default (`scopeBy='user'`) or `'global'` (`scopeBy='global'`). Rate limits are
    enforced separately per `(userScope, day)` and globally per `day`.
    """

    def __init__(
        self,
        dailyCapUsd: Any = 100,
        *,
        perTurnMaxUsd: Any | None = None,
        maxRequestsPerUserPerDay: int | None = None,
        maxRequestsGlobalPerDay: int | None = None,
        scopeBy: str = "user",
        clockSeconds: Callable[[], float] | None = None,
    ):
        if scopeBy not in ("user", "global"):
            raise ValueError("scopeBy must be 'user' or 'global'")
        self.dailyCapUsd = _money(dailyCapUsd)
        self.perTurnMaxUsd = _money(perTurnMaxUsd) if perTurnMaxUsd is not None else None
        self.maxRequestsPerUserPerDay = maxRequestsPerUserPerDay
        self.maxRequestsGlobalPerDay = maxRequestsGlobalPerDay
        self.scopeBy = scopeBy
        self._clockSeconds = clockSeconds or (lambda: 0.0)
        self._lock = threading.RLock()
        self._budgets: dict[tuple[str, str], dict[str, Decimal]] = {}
        self._entries: dict[str, dict[str, Any]] = {}
        self._userRate: dict[tuple[str, str], int] = {}
        self._globalRate: dict[str, int] = {}
        self.grantedCount = 0
        self.providerCallCount = 0
        self.alerts: list[dict[str, Any]] = []
        self._latenciesMs: list[float] = []
        self._stepLatenciesMs: dict[str, list[float]] = {}
        self._timeoutCount = 0
        self._errorCounts: dict[str, int] = {}
        self._promptTokens = 0
        self._completionTokens = 0

    # ---- internal helpers (caller holds self._lock unless noted) ----

    def _budgetKey(self, userScope: str, day: str) -> tuple[str, str]:
        scope_key = "global" if self.scopeBy == "global" else str(userScope)
        return (canonical_day(day), scope_key)

    def _ensureBudget(self, key: tuple[str, str]) -> dict[str, Decimal]:
        if key not in self._budgets:
            self._budgets[key] = {
                "capUsd": self.dailyCapUsd,
                "spentUsd": Decimal("0.000000"),
                "reservedUsd": Decimal("0.000000"),
            }
        return self._budgets[key]

    def _headroom(self, key: tuple[str, str]) -> Decimal:
        b = self._ensureBudget(key)
        return b["capUsd"] - b["spentUsd"] - b["reservedUsd"]

    def _snapshotLocked(self, entry: Mapping[str, Any]) -> dict[str, Any]:
        key = self._budgetKey(entry["userScope"], entry["day"])
        est = entry["estimatedMaxUsd"]
        state = entry["state"]
        hold = est if state in (STATE_RESERVED, STATE_UNKNOWN) else Decimal("0.000000")
        return {
            "requestId": entry["requestId"],
            "userScope": entry["userScope"],
            "day": entry["day"],
            "state": state,
            "status": state,
            "estimatedMaxUsd": _f(est),
            "actualUsd": _f(entry["actualUsd"]) if entry["actualUsd"] is not None else None,
            "reservedHoldUsd": _f(hold),
            "headroomUsd": _f(self._headroom(key)),
            "providerCallCount": entry["providerCallCount"],
            "sentToProvider": entry["sentToProvider"],
            "cancelledBeforeSend": entry["cancelledBeforeSend"],
            "needsReconcile": state == STATE_UNKNOWN,
            "reconciled": bool(entry.get("reconciled", False)),
            "errorCode": entry.get("errorCode"),
            "usage": copy.deepcopy(entry.get("usage")),
            "result": copy.deepcopy(entry.get("result")),
            "idempotentReplay": False,
            "shouldCallProvider": False,
            "autoRetryProvider": False,
        }

    def _recordRateRejection(self, code: str, requestId: str) -> dict[str, Any]:
        retry_after = max(1, int(86400 - (float(self._clockSeconds()) % 86400)))
        self.alerts.append({"code": code, "requestId": str(requestId), "retryAfterSeconds": retry_after})
        return {
            "requestId": str(requestId),
            "reserved": False,
            "granted": False,
            "idempotentReplay": False,
            "code": code,
            "reasonCode": code,
            "retryAfterSeconds": retry_after,
            "holdAddedUsd": 0.0,
            "shouldCallProvider": False,
            "needsReconcile": False,
        }

    # ---- public ledger API ----

    def setDailyBudget(self, capUsd: Any, userScope: str | None = None, day: str = DEFAULT_DAY) -> dict[str, Any]:
        with self._lock:
            scope = "global" if self.scopeBy == "global" else (userScope or "default-user")
            key = self._budgetKey(scope, day)
            b = self._ensureBudget(key)
            b["capUsd"] = _money(capUsd)
            return self.budgetSnapshot(userScope=scope, day=day)

    def budgetSnapshot(self, userScope: str = "default-user", day: str = DEFAULT_DAY) -> dict[str, Any]:
        with self._lock:
            key = self._budgetKey(userScope, day)
            b = self._ensureBudget(key)
            return {
                "budgetKey": list(key),
                "day": key[0],
                "scopeKey": key[1],
                "capUsd": _f(b["capUsd"]),
                "spentUsd": _f(b["spentUsd"]),
                "reservedUsd": _f(b["reservedUsd"]),
                "occupiedUsd": _f(b["spentUsd"] + b["reservedUsd"]),
                "headroomUsd": _f(b["capUsd"] - b["spentUsd"] - b["reservedUsd"]),
            }

    def reserve(
        self,
        requestId: str,
        estimatedMaxUsd: Any,
        userScope: str = "default-user",
        day: str = DEFAULT_DAY,
        metadata: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            req = str(requestId)
            if not req:
                raise ValueError("REQUEST_ID_REQUIRED")
            existing = self._entries.get(req)
            if existing is not None:
                snap = self._snapshotLocked(existing)
                snap["idempotentReplay"] = True
                snap["code"] = "IDEMPOTENT_REPLAY" if existing["state"] != STATE_CANCELLED else "REQUEST_ALREADY_CANCELLED"
                snap["reserved"] = existing["state"] in (STATE_RESERVED, STATE_SETTLED, STATE_UNKNOWN)
                snap["granted"] = existing["state"] != STATE_CANCELLED
                snap["holdAddedUsd"] = 0.0
                return snap

            try:
                est = _money(estimatedMaxUsd)
            except ValueError:
                est = Decimal("0")
            if est <= 0:
                return {
                    "requestId": req,
                    "reserved": False,
                    "granted": False,
                    "idempotentReplay": False,
                    "code": "INVALID_COST_ESTIMATE",
                    "reasonCode": "INVALID_COST_ESTIMATE",
                    "holdAddedUsd": 0.0,
                    "shouldCallProvider": False,
                    "needsReconcile": False,
                }

            if self.perTurnMaxUsd is not None and est > self.perTurnMaxUsd:
                self.alerts.append({"code": "TURN_LIMIT_EXCEEDED", "requestId": req, "estimatedMaxUsd": _f(est)})
                return {
                    "requestId": req,
                    "reserved": False,
                    "granted": False,
                    "idempotentReplay": False,
                    "code": "TURN_LIMIT_EXCEEDED",
                    "reasonCode": "TURN_LIMIT_EXCEEDED",
                    "holdAddedUsd": 0.0,
                    "shouldCallProvider": False,
                    "needsReconcile": False,
                }

            day_s = canonical_day(day)
            user_key = (str(userScope), day_s)
            global_used = self._globalRate.get(day_s, 0)
            user_used = self._userRate.get(user_key, 0)
            if self.maxRequestsPerUserPerDay is not None and user_used >= self.maxRequestsPerUserPerDay:
                return self._recordRateRejection("RATE_LIMITED", req)
            if self.maxRequestsGlobalPerDay is not None and global_used >= self.maxRequestsGlobalPerDay:
                return self._recordRateRejection("RATE_LIMITED", req)

            bkey = self._budgetKey(userScope, day_s)
            b = self._ensureBudget(bkey)
            headroom = b["capUsd"] - b["spentUsd"] - b["reservedUsd"]
            if b["spentUsd"] + b["reservedUsd"] + est > b["capUsd"]:
                code = "DAILY_BUDGET_EXHAUSTED" if headroom <= Decimal("0.000001") else "BUDGET_CAP_EXCEEDED"
                self.alerts.append({"code": code, "requestId": req, "estimatedMaxUsd": _f(est), "headroomUsd": _f(headroom)})
                return {
                    "requestId": req,
                    "reserved": False,
                    "granted": False,
                    "idempotentReplay": False,
                    "code": code,
                    "reasonCode": code,
                    "retryAfterSeconds": None,
                    "headroomUsd": _f(headroom),
                    "holdAddedUsd": 0.0,
                    "reservedUsd": _f(b["reservedUsd"]),
                    "spentUsd": _f(b["spentUsd"]),
                    "shouldCallProvider": False,
                    "needsReconcile": False,
                }

            b["reservedUsd"] += est
            self._userRate[user_key] = user_used + 1
            self._globalRate[day_s] = global_used + 1
            self.grantedCount += 1
            entry = {
                "requestId": req,
                "userScope": str(userScope),
                "day": day_s,
                "state": STATE_RESERVED,
                "estimatedMaxUsd": est,
                "actualUsd": None,
                "providerCallCount": 0,
                "sentToProvider": False,
                "cancelledBeforeSend": False,
                "reconciled": False,
                "errorCode": None,
                "usage": None,
                "result": None,
                "metadata": copy.deepcopy(dict(metadata or {})),
            }
            self._entries[req] = entry
            snap = self._snapshotLocked(entry)
            snap.update(
                {
                    "reserved": True,
                    "granted": True,
                    "idempotentReplay": False,
                    "code": "RESERVED",
                    "holdAddedUsd": _f(est),
                    "reservedUsd": _f(b["reservedUsd"]),
                    "spentUsd": _f(b["spentUsd"]),
                    "shouldCallProvider": True,
                }
            )
            return snap

    def get(self, requestId: str) -> dict[str, Any] | None:
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                return None
            snap = self._snapshotLocked(e)
            b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
            snap["reservedUsd"] = _f(b["reservedUsd"])
            snap["spentUsd"] = _f(b["spentUsd"])
            return snap

    def ledgerRows(self) -> list[dict[str, Any]]:
        with self._lock:
            return [self._snapshotLocked(e) for e in self._entries.values()]

    def cancelBeforeSend(self, requestId: str) -> dict[str, Any]:
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                raise KeyError("REQUEST_NOT_FOUND")
            if e["state"] == STATE_CANCELLED and e["cancelledBeforeSend"]:
                snap = self._snapshotLocked(e)
                snap.update({"cancelled": True, "idempotentReplay": True, "code": "ALREADY_CANCELLED_BEFORE_SEND"})
                return snap
            if e["state"] != STATE_RESERVED or e["sentToProvider"] or e["providerCallCount"] > 0:
                return {
                    "requestId": str(requestId),
                    "cancelled": False,
                    "code": "TOO_LATE_TO_CANCEL_BEFORE_SEND",
                    "state": e["state"],
                    "providerCallCount": e["providerCallCount"],
                    "needsReconcile": e["state"] == STATE_UNKNOWN,
                }
            b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
            b["reservedUsd"] -= e["estimatedMaxUsd"]
            e["state"] = STATE_CANCELLED
            e["cancelledBeforeSend"] = True
            snap = self._snapshotLocked(e)
            snap.update({"cancelled": True, "code": "CANCELLED_BEFORE_SEND", "idempotentReplay": False})
            return snap

    def _settleLocked(
        self,
        e: dict[str, Any],
        actualUsd: Any,
        *,
        usage: Mapping[str, Any] | None = None,
        result: Any = None,
        latencyMs: float | None = None,
    ) -> dict[str, Any]:
        actual = _money(actualUsd)
        if actual < 0:
            raise ValueError("ACTUAL_COST_NEGATIVE")
        est = e["estimatedMaxUsd"]
        b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
        b["reservedUsd"] -= est
        if b["reservedUsd"] < 0:
            b["reservedUsd"] = Decimal("0.000000")
        b["spentUsd"] += actual
        e["state"] = STATE_SETTLED
        e["actualUsd"] = actual
        if usage is not None:
            e["usage"] = copy.deepcopy(dict(usage))
            self._promptTokens += int(usage.get("promptTokens", 0) or 0)
            self._completionTokens += int(usage.get("completionTokens", 0) or 0)
        if result is not None:
            e["result"] = copy.deepcopy(result)
        if latencyMs is not None:
            self._recordLatencyLocked(float(latencyMs), step="request_total", timeout=False)
        snap = self._snapshotLocked(e)
        snap.update(
            {
                "settled": True,
                "code": "SETTLED",
                "releasedHoldUsd": _f(est),
                "freedHeadroomUsd": _f(est - actual),
                "reservedUsd": _f(b["reservedUsd"]),
                "spentUsd": _f(b["spentUsd"]),
                "overrunAlert": (b["spentUsd"] + b["reservedUsd"]) > b["capUsd"],
            }
        )
        if snap["overrunAlert"]:
            self.alerts.append({"code": "SETTLED_USAGE_EXCEEDS_DAILY_CAP", "requestId": e["requestId"]})
        return snap

    def settle(
        self,
        requestId: str,
        actualUsd: Any,
        usage: Mapping[str, Any] | None = None,
        result: Any = None,
        latencyMs: float | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                raise KeyError("REQUEST_NOT_FOUND")
            if e["state"] == STATE_SETTLED:
                if _money(actualUsd) != e["actualUsd"]:
                    raise ValueError("SETTLE_CONFLICT_AMOUNT")
                snap = self._snapshotLocked(e)
                b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
                snap.update({"settled": True, "idempotentReplay": True, "code": "ALREADY_SETTLED", "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"])})
                return snap
            if e["state"] != STATE_RESERVED:
                raise ValueError(f"INVALID_STATE_FOR_SETTLE:{e['state']}")
            return self._settleLocked(e, actualUsd, usage=usage, result=result, latencyMs=latencyMs)

    def markUnknown(self, requestId: str, errorCode: str = "PROVIDER_TIMEOUT_AFTER_SEND", latencyMs: float | None = None) -> dict[str, Any]:
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                raise KeyError("REQUEST_NOT_FOUND")
            code = _safe_code(errorCode, "PROVIDER_TIMEOUT_AFTER_SEND")
            if e["state"] == STATE_UNKNOWN:
                snap = self._snapshotLocked(e)
                b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
                snap.update({"code": "ALREADY_UNKNOWN_PENDING_RECONCILE", "idempotentReplay": True, "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"])})
                return snap
            if e["state"] != STATE_RESERVED:
                raise ValueError(f"INVALID_STATE_FOR_UNKNOWN:{e['state']}")
            # Hold stays inside budget.reservedUsd: budget is NOT freed while cost is unknown.
            e["state"] = STATE_UNKNOWN
            e["errorCode"] = code
            b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
            if latencyMs is not None:
                is_timeout = "TIMEOUT" in code
                self._recordLatencyLocked(float(latencyMs), step="request_total", timeout=is_timeout, errorCode=code)
            self._errorCounts[code] = self._errorCounts.get(code, 0) + 1
            self.alerts.append({"code": "UNKNOWN_PENDING_RECONCILE", "requestId": str(requestId), "holdUsd": _f(e["estimatedMaxUsd"])})
            snap = self._snapshotLocked(e)
            snap.update({"code": code, "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"]), "holdRetainedUsd": _f(e["estimatedMaxUsd"])})
            return snap

    def reconcileStatus(self, requestId: str) -> dict[str, Any]:
        """Caller poll endpoint: never calls provider and never releases an unknown hold."""
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                return {"requestId": str(requestId), "found": False, "needsReconcile": False, "code": "NOT_FOUND"}
            snap = self._snapshotLocked(e)
            snap["found"] = True
            snap["code"] = "RECONCILE_REQUIRED" if e["state"] == STATE_UNKNOWN else "LEDGER_STATUS"
            return snap

    # snake_case alias for ergonomics
    reconcile_status = reconcileStatus

    def reconcile(
        self,
        requestId: str,
        actualUsd: Any | None = None,
        failedConfirmedByProvider: bool = False,
        usage: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            e = self._entries.get(str(requestId))
            if e is None:
                raise KeyError("REQUEST_NOT_FOUND")
            b = self._ensureBudget(self._budgetKey(e["userScope"], e["day"]))
            if e["state"] == STATE_SETTLED:
                if actualUsd is not None and _money(actualUsd) != e["actualUsd"]:
                    raise ValueError("RECONCILE_CONFLICT_AMOUNT")
                snap = self._snapshotLocked(e)
                snap.update({"code": "RECONCILE_IDEMPOTENT_SETTLED", "idempotentReplay": True, "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"])})
                return snap
            if e["state"] == STATE_CANCELLED and failedConfirmedByProvider:
                snap = self._snapshotLocked(e)
                snap.update({"code": "RECONCILE_IDEMPOTENT_RELEASED", "idempotentReplay": True, "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"])})
                return snap

            if failedConfirmedByProvider:
                if e["state"] not in (STATE_UNKNOWN, STATE_RESERVED):
                    raise ValueError(f"INVALID_STATE_FOR_RECONCILE:{e['state']}")
                if e["state"] == STATE_RESERVED and e["sentToProvider"] and e["providerCallCount"] == 0:
                    raise ValueError("CANNOT_CONFIRM_NOT_RECEIVED_WITHOUT_PROVIDER_EVIDENCE")
                est = e["estimatedMaxUsd"]
                b["reservedUsd"] -= est
                if b["reservedUsd"] < 0:
                    b["reservedUsd"] = Decimal("0.000000")
                e["state"] = STATE_CANCELLED
                e["reconciled"] = True
                e["errorCode"] = "PROVIDER_CONFIRMED_NOT_RECEIVED"
                snap = self._snapshotLocked(e)
                snap.update({"code": "RECONCILED_PROVIDER_NOT_RECEIVED", "idempotentReplay": False, "releasedHoldUsd": _f(est), "reservedUsd": _f(b["reservedUsd"]), "spentUsd": _f(b["spentUsd"])})
                return snap

            if actualUsd is None:
                raise ValueError("RECONCILE_DECISION_REQUIRED")
            if e["state"] not in (STATE_UNKNOWN, STATE_RESERVED):
                raise ValueError(f"INVALID_STATE_FOR_RECONCILE:{e['state']}")
            snap = self._settleLocked(e, actualUsd, usage=usage)
            e["reconciled"] = True
            snap["reconciled"] = True
            snap["code"] = "RECONCILED_SETTLED"
            snap["idempotentReplay"] = False
            return snap

    def _recordLatencyLocked(self, latencyMs: float, step: str, timeout: bool, errorCode: str | None = None) -> None:
        self._latenciesMs.append(latencyMs)
        self._stepLatenciesMs.setdefault(step, []).append(latencyMs)
        if timeout:
            self._timeoutCount += 1

    def recordLatency(self, latencyMs: float, step: str = "total", timeout: bool = False, errorCode: str | None = None) -> None:
        with self._lock:
            self._recordLatencyLocked(float(latencyMs), step=step, timeout=timeout, errorCode=errorCode)
            if errorCode:
                c = _safe_code(errorCode)
                self._errorCounts[c] = self._errorCounts.get(c, 0) + 1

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


# ---------------------------------------------------------------------------
# PostgreSQL 17 atomic cost ledger SQL + repository (lazy psycopg import)
# ---------------------------------------------------------------------------

SQL_UPDATE_RESERVE = (
    "UPDATE tutor.daily_budgets SET reserved_usd = reserved_usd + %(est)s "
    "WHERE budget_day = %(day)s AND scope_key = %(scope)s "
    "AND spent_usd + reserved_usd + %(est)s <= cap_usd RETURNING *"
)

SQL_INSERT_USAGE_ON_CONFLICT = (
    "INSERT INTO tutor.usage_ledger "
    "(request_id, budget_day, scope_key, user_scope, estimated_max_usd, state) "
    "VALUES (%(req)s, %(day)s, %(scope)s, %(user_scope)s, %(est)s, 'reserved') "
    "ON CONFLICT (request_id) DO NOTHING"
)


def postgresStatements() -> dict[str, Any]:
    return {
        "createSchema": "CREATE SCHEMA IF NOT EXISTS tutor",
        "dailyBudgetsDdl": (
            "CREATE TABLE IF NOT EXISTS tutor.daily_budgets ("
            "budget_day DATE NOT NULL, "
            "scope_key TEXT NOT NULL, "
            "cap_usd NUMERIC(12,6) NOT NULL CHECK (cap_usd > 0), "
            "spent_usd NUMERIC(12,6) NOT NULL DEFAULT 0, "
            "reserved_usd NUMERIC(12,6) NOT NULL DEFAULT 0, "
            "updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), "
            "PRIMARY KEY (budget_day, scope_key), "
            "CONSTRAINT daily_budgets_nonnegative_chk CHECK (spent_usd >= 0 AND reserved_usd >= 0)"
            ")"
        ),
        "usageLedgerDdl": (
            "CREATE TABLE IF NOT EXISTS tutor.usage_ledger ("
            "ledger_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
            "request_id TEXT NOT NULL, "
            "budget_day DATE NOT NULL, "
            "scope_key TEXT NOT NULL, "
            "user_scope TEXT NOT NULL, "
            "estimated_max_usd NUMERIC(12,6) NOT NULL CHECK (estimated_max_usd > 0), "
            "actual_usd NUMERIC(12,6) CHECK (actual_usd >= 0), "
            "state TEXT NOT NULL CHECK (state IN ('reserved','settled','unknown_pending_reconcile','cancelled')), "
            "provider_sent BOOLEAN NOT NULL DEFAULT FALSE, "
            "provider_call_count INTEGER NOT NULL DEFAULT 0, "
            "usage_tokens INTEGER, "
            "error_code TEXT, "
            "created_at TIMESTAMPTZ NOT NULL DEFAULT now(), "
            "updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), "
            "settled_at TIMESTAMPTZ, "
            "CONSTRAINT usage_ledger_request_id_uk UNIQUE (request_id), "
            "CONSTRAINT usage_ledger_budget_fk FOREIGN KEY (budget_day, scope_key) REFERENCES tutor.daily_budgets (budget_day, scope_key)"
            ")"
        ),
        "reserveUpdate": SQL_UPDATE_RESERVE,
        "reserveInsert": SQL_INSERT_USAGE_ON_CONFLICT,
        "settleUsage": (
            "UPDATE tutor.usage_ledger SET state = 'settled', actual_usd = %(actual)s, "
            "usage_tokens = %(tokens)s, settled_at = now(), updated_at = now() "
            "WHERE request_id = %(req)s AND state = 'reserved' RETURNING *"
        ),
        "reconcileSettleUsage": (
            "UPDATE tutor.usage_ledger SET state = 'settled', actual_usd = %(actual)s, "
            "usage_tokens = %(tokens)s, settled_at = now(), updated_at = now(), error_code = NULL "
            "WHERE request_id = %(req)s AND state IN ('reserved','unknown_pending_reconcile') RETURNING *"
        ),
        "releaseHold": (
            "UPDATE tutor.daily_budgets SET reserved_usd = reserved_usd - %(est)s, updated_at = now() "
            "WHERE budget_day = %(day)s AND scope_key = %(scope)s RETURNING *"
        ),
        "settleBudget": (
            "UPDATE tutor.daily_budgets SET reserved_usd = reserved_usd - %(est)s, "
            "spent_usd = spent_usd + %(actual)s, updated_at = now() "
            "WHERE budget_day = %(day)s AND scope_key = %(scope)s RETURNING *"
        ),
    }


class PostgresCostLedgerRepository:
    """Atomic PostgreSQL 17 repository; psycopg imported lazily in _connect()."""

    def __init__(self, connectFactory: Callable[[bool], Any] | None = None, dsn: str | None = None):
        if connectFactory is None and dsn is None:
            raise ValueError("connectFactory or dsn is required")
        self._connectFactory = connectFactory
        self._dsn = dsn

    def _connect(self, autocommit: bool = False):
        return self._connectDict(autocommit)

    def openConnection(self):
        return self._connectDict(autocommit=False)

    def _connectDict(self, autocommit: bool = False):
        if self._connectFactory is not None:
            return self._connectFactory(autocommit)
        import psycopg  # lazy by design
        from psycopg.rows import dict_row

        return psycopg.connect(self._dsn, autocommit=autocommit, row_factory=dict_row, sslmode="disable")

    def initializeSchema(self) -> None:
        st = postgresStatements()
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute(st["createSchema"])
                cur.execute(st["dailyBudgetsDdl"])
                cur.execute(st["usageLedgerDdl"])
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    @staticmethod
    def _dayParam(day: str) -> _datetime.date:
        return _datetime.date.fromisoformat(canonical_day(day))

    @staticmethod
    def _rowPublic(row: Mapping[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for k, v in row.items():
            if k in ("budget_day",):
                out[k] = v.isoformat() if hasattr(v, "isoformat") else str(v)
            elif isinstance(v, Decimal):
                out[k] = v  # exact Decimal preserved for ledger money columns
            elif isinstance(v, (_datetime.datetime, _datetime.date)):
                out[k] = v.isoformat()
            else:
                out[k] = copy.deepcopy(v)
        if "estimated_max_usd" in out:
            out["day"] = out.get("budget_day")
            out["scopeKey"] = out.get("scope_key")
            out["estimatedMaxUsd"] = _f(out["estimated_max_usd"])
            out["actualUsd"] = _f(out["actual_usd"]) if out.get("actual_usd") is not None else None
            out["requestId"] = out["request_id"]
            out["needsReconcile"] = out["state"] == STATE_UNKNOWN
        return out

    @staticmethod
    def _budgetPublic(row: Mapping[str, Any]) -> dict[str, Any]:
        cap = row["cap_usd"]
        spent = row["spent_usd"]
        reserved = row["reserved_usd"]
        return {
            "budget_day": row["budget_day"].isoformat() if hasattr(row["budget_day"], "isoformat") else str(row["budget_day"]),
            "scope_key": row["scope_key"],
            "cap_usd": cap,
            "spent_usd": spent,
            "reserved_usd": reserved,
            "capUsd": _f(cap),
            "spentUsd": _f(spent),
            "reservedUsd": _f(reserved),
            "headroomUsd": _f(cap - spent - reserved),
        }

    def ensureBudget(self, day: str, scope: str, capUsd: Any) -> dict[str, Any]:
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO tutor.daily_budgets (budget_day, scope_key, cap_usd) VALUES (%(day)s, %(scope)s, %(cap)s) "
                    "ON CONFLICT (budget_day, scope_key) DO UPDATE SET cap_usd = EXCLUDED.cap_usd RETURNING *",
                    {"day": self._dayParam(day), "scope": str(scope), "cap": _money(capUsd)},
                )
                row = cur.fetchone()
            conn.commit()
            return self._budgetPublic(row)
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _selectBudget(self, cur: Any, day: str, scope: str) -> dict[str, Any] | None:
        cur.execute(
            "SELECT * FROM tutor.daily_budgets WHERE budget_day = %(day)s AND scope_key = %(scope)s",
            {"day": self._dayParam(day), "scope": str(scope)},
        )
        row = cur.fetchone()
        return self._budgetPublic(row) if row is not None else None

    def getBudget(self, day: str, scope: str) -> dict[str, Any] | None:
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                b = self._selectBudget(cur, day, scope)
            conn.rollback()
            return b
        finally:
            conn.close()

    def getLedgerRow(self, requestId: str) -> dict[str, Any] | None:
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT * FROM tutor.usage_ledger WHERE request_id = %(req)s", {"req": str(requestId)})
                row = cur.fetchone()
            conn.rollback()
            return self._rowPublic(row) if row is not None else None
        finally:
            conn.close()

    def countLedgerRows(self) -> int:
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) AS n FROM tutor.usage_ledger")
                r = cur.fetchone()
                n = int(r["n"] if isinstance(r, Mapping) else r[0])
            conn.rollback()
            return n
        finally:
            conn.close()

    def truncateAll(self) -> None:
        conn = self._connect(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute("TRUNCATE TABLE tutor.usage_ledger, tutor.daily_budgets")
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def reserve(self, requestId: str, estimatedMaxUsd: Any, day: str, scope: str, userScope: str | None = None, connection: Any = None) -> dict[str, Any]:
        est = _money(estimatedMaxUsd)
        if est <= 0:
            raise ValueError("COST_ESTIMATE_MUST_BE_POSITIVE")
        dparam = self._dayParam(day)
        scope = str(scope)
        user_scope = str(userScope if userScope is not None else scope)
        owned = connection is None
        conn = connection if connection is not None else self._connectDict(autocommit=False)
        try:
            with conn.cursor() as cur:
                # 1) Atomic budget predicate update in the SAME transaction.
                cur.execute(SQL_UPDATE_RESERVE, {"est": est, "day": dparam, "scope": scope})
                updated = cur.fetchone()
                if updated is None:
                    conn.rollback()
                    b = self._selectBudget(cur, day, scope)
                    conn.rollback()
                    code = "BUDGET_CAP_EXCEEDED"
                    if b is not None and Decimal(str(b["cap_usd"])) - Decimal(str(b["spent_usd"])) - Decimal(str(b["reserved_usd"])) <= Decimal("0.000001"):
                        code = "DAILY_BUDGET_EXHAUSTED"
                    return {
                        "reserved": False,
                        "granted": False,
                        "idempotentReplay": False,
                        "code": code,
                        "reasonCode": code,
                        "requestId": str(requestId),
                        "budget": b,
                        "budgetAfter": b,
                        "shouldCallProvider": False,
                    }

                # 2) Insert request row with UNIQUE conflict guard. Conflict => ROLLBACK budget bump!
                cur.execute(SQL_INSERT_USAGE_ON_CONFLICT, {"req": str(requestId), "day": dparam, "scope": scope, "user_scope": user_scope, "est": est})
                if cur.rowcount == 0:
                    conn.rollback()
                    cur.execute("SELECT * FROM tutor.usage_ledger WHERE request_id = %(req)s", {"req": str(requestId)})
                    existing_row = cur.fetchone()
                    b_after = self._selectBudget(cur, day, scope)
                    conn.rollback()
                    out = self._rowPublic(existing_row) if existing_row is not None else {}
                    out.update(
                        {
                            "reserved": out.get("state") in (STATE_RESERVED, STATE_SETTLED, STATE_UNKNOWN),
                            "granted": True,
                            "idempotentReplay": True,
                            "code": "IDEMPOTENT_REPLAY",
                            "budget": b_after,
                            "budgetAfterRollback": b_after,
                            "shouldCallProvider": False,
                            "rollbackUndidDuplicateBudgetBump": True,
                        }
                    )
                    return out

            conn.commit()
            with conn.cursor() as rcur:
                rcur.execute("SELECT * FROM tutor.usage_ledger WHERE request_id = %(req)s", {"req": str(requestId)})
                row_after = rcur.fetchone()
            b_now = self.getBudget(day, scope)
            return {
                **(self._rowPublic(row_after) if row_after is not None else {}),
                "reserved": True,
                "granted": True,
                "idempotentReplay": False,
                "code": "RESERVED",
                "budget": b_now,
                "budgetAfter": b_now,
                "shouldCallProvider": True,
            }
        except Exception:
            conn.rollback()
            raise
        finally:
            if owned:
                conn.close()

    def markProviderSent(self, requestId: str) -> dict[str, Any]:
        conn = self._connectDict(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE tutor.usage_ledger SET provider_sent = TRUE, provider_call_count = provider_call_count + 1, updated_at = now() "
                    "WHERE request_id = %(req)s AND state = 'reserved' RETURNING *",
                    {"req": str(requestId)},
                )
                row = cur.fetchone()
            conn.commit()
            if row is None:
                existing = self.getLedgerRow(requestId)
                if existing is None:
                    raise KeyError("REQUEST_NOT_FOUND")
                return {**existing, "idempotentReplay": True}
            return self._rowPublic(row)
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _finishSettleOrRelease(
        self,
        requestId: str,
        *,
        settleSql: str,
        actualUsd: Any | None,
        usageTokens: int | None,
        expectedPriorStates: tuple[str, ...],
        releaseOnly: bool,
        releaseCode: str,
    ) -> dict[str, Any]:
        st = postgresStatements()
        conn = self._connectDict(autocommit=False)
        try:
            actual = _money(actualUsd) if actualUsd is not None else None
            with conn.cursor() as cur:
                cur.execute(settleSql, {"req": str(requestId), "actual": actual, "tokens": usageTokens})
                row = cur.fetchone()
                if row is None:
                    conn.rollback()
                    existing = self.getLedgerRow(requestId)
                    if existing is None:
                        raise KeyError("REQUEST_NOT_FOUND")
                    if existing["state"] == STATE_SETTLED and not releaseOnly:
                        if actual is not None and _money(existing["actual_usd"]) != actual:
                            raise ValueError("SETTLE_CONFLICT_AMOUNT")
                        b = self.getBudget(existing["budget_day"], existing["scope_key"])
                        return {**existing, "idempotentReplay": True, "code": "ALREADY_SETTLED", "budget": b}
                    if existing["state"] == STATE_CANCELLED and releaseOnly:
                        b = self.getBudget(existing["budget_day"], existing["scope_key"])
                        return {**existing, "idempotentReplay": True, "code": releaseCode, "budget": b}
                    raise ValueError(f"INVALID_STATE_TRANSITION:{existing['state']}")

                est = row["estimated_max_usd"]
                day_s = row["budget_day"].isoformat() if hasattr(row["budget_day"], "isoformat") else str(row["budget_day"])
                scope = row["scope_key"]
                if releaseOnly:
                    cur.execute(st["releaseHold"], {"est": est, "day": row["budget_day"], "scope": scope})
                else:
                    cur.execute(st["settleBudget"], {"est": est, "actual": actual, "day": row["budget_day"], "scope": scope})
            conn.commit()
            b_after = self.getBudget(day_s, scope)
            out = self._rowPublic(row)
            out.update({"idempotentReplay": False, "code": releaseCode if releaseOnly else "SETTLED", "budget": b_after})
            return out
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def settle(self, requestId: str, actualUsd: Any, usageTokens: int | None = None) -> dict[str, Any]:
        return self._finishSettleOrRelease(
            requestId,
            settleSql=postgresStatements()["settleUsage"],
            actualUsd=actualUsd,
            usageTokens=usageTokens,
            expectedPriorStates=(STATE_RESERVED,),
            releaseOnly=False,
            releaseCode="SETTLED",
        )

    def markUnknown(self, requestId: str, errorCode: str = "PROVIDER_TIMEOUT_AFTER_SEND") -> dict[str, Any]:
        code = _safe_code(errorCode, "PROVIDER_TIMEOUT_AFTER_SEND")
        conn = self._connectDict(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE tutor.usage_ledger SET state = 'unknown_pending_reconcile', error_code = %(code)s, "
                    "provider_sent = TRUE, updated_at = now() WHERE request_id = %(req)s AND state = 'reserved' RETURNING *",
                    {"req": str(requestId), "code": code},
                )
                row = cur.fetchone()
            conn.commit()
            if row is None:
                existing = self.getLedgerRow(requestId)
                if existing is None:
                    raise KeyError("REQUEST_NOT_FOUND")
                if existing["state"] != STATE_UNKNOWN:
                    raise ValueError(f"INVALID_STATE_FOR_UNKNOWN:{existing['state']}")
                return {**existing, "idempotentReplay": True}
            return self._rowPublic(row)
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def reconcile(
        self,
        requestId: str,
        actualUsd: Any | None = None,
        failedConfirmedByProvider: bool = False,
        usageTokens: int | None = None,
    ) -> dict[str, Any]:
        if failedConfirmedByProvider:
            return self._finishSettleOrRelease(
                requestId,
                settleSql=(
                    "UPDATE tutor.usage_ledger SET state = 'cancelled', error_code = 'PROVIDER_CONFIRMED_NOT_RECEIVED', updated_at = now() "
                    "WHERE request_id = %(req)s AND state IN ('unknown_pending_reconcile','reserved') RETURNING *"
                ),
                actualUsd=None,
                usageTokens=None,
                expectedPriorStates=(STATE_UNKNOWN, STATE_RESERVED),
                releaseOnly=True,
                releaseCode="RECONCILED_PROVIDER_NOT_RECEIVED",
            )
        if actualUsd is None:
            raise ValueError("RECONCILE_DECISION_REQUIRED")
        return self._finishSettleOrRelease(
            requestId,
            settleSql=postgresStatements()["reconcileSettleUsage"],
            actualUsd=actualUsd,
            usageTokens=usageTokens,
            expectedPriorStates=(STATE_UNKNOWN, STATE_RESERVED),
            releaseOnly=False,
            releaseCode="RECONCILED_SETTLED",
        )

    def cancelBeforeSend(self, requestId: str) -> dict[str, Any]:
        conn = self._connectDict(autocommit=False)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE tutor.usage_ledger SET state = 'cancelled', error_code = 'CANCELLED_BEFORE_SEND', updated_at = now() "
                    "WHERE request_id = %(req)s AND state = 'reserved' AND provider_call_count = 0 AND provider_sent = FALSE RETURNING *",
                    {"req": str(requestId)},
                )
                row = cur.fetchone()
                if row is None:
                    conn.rollback()
                    existing = self.getLedgerRow(requestId)
                    return {"cancelled": False, "row": existing}
                cur.execute(postgresStatements()["releaseHold"], {"est": row["estimated_max_usd"], "day": row["budget_day"], "scope": row["scope_key"]})
            conn.commit()
            day_s = row["budget_day"].isoformat()
            return {"cancelled": True, "row": self._rowPublic(row), "budget": self.getBudget(day_s, row["scope_key"]), "code": "CANCELLED_BEFORE_SEND"}
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

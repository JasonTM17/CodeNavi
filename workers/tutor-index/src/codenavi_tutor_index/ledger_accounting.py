"""Phase 93 (TC-93) cost-ledger accounting core: daily caps, atomic reservations, settlement and reconciliation.

Budget invariant (in-memory and PostgreSQL NUMERIC(12,6)):
  occupied_usd = spent_usd + reserved_usd
  hold headroom = cap_usd - spent_usd - reserved_usd
`unknown_pending_reconcile` keeps its estimatedMaxUsd hold inside reserved_usd
until reconcile settles actual usage or the provider confirms it never sent.

The public InMemoryCostLedger is completed in ledger_quotas.py on top of
_CostLedgerAccounting; tutor_cost_ledger.py remains the single re-export facade.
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

class _CostLedgerAccounting:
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

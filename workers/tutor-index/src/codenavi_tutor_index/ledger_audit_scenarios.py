"""Phase 93 (TC-93) PostgreSQL 17 atomic cost-ledger SQL, statements and repository.

psycopg is imported lazily inside connection helpers so this module still runs
under a stdlib-only interpreter.
"""

from __future__ import annotations

import copy
import datetime as _datetime
from decimal import Decimal, InvalidOperation
import math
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
    _f,
    _money,
    _safe_code,
    canonical_day,
)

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

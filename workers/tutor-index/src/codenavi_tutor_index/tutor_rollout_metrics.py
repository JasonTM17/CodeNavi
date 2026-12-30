"""Rollout thresholds, provider adapters and 7-day model/release decision metrics.

Split out of tutor_rollout.py so canary controller code and evidence metrics stay
small; tutor_rollout.py re-exports every public name for existing import paths.
"""

from __future__ import annotations

import copy
import hashlib
import json
import threading
import time
from typing import Any, Callable, Mapping

from .tutor_cost_ledger import LearningFlowRunner, STATIC_AUTHOR_HINTS
from .tutor_orchestrator import OfflineTutorOrchestrator, ProviderHaltedError

PILLARS = ("algorithm", "sql", "patterns", "system-design")
APPROVAL_CONFIG_FIELDS = (
    "sourceRevision",
    "modelVersion",
    "budgets",
    "cohortAllowlist",
    "onCallOwnerRole",
    "evidenceReportDigest",
)
SIMULATED_OWNER_SIGNOFF = "SIMULATED_APPROVAL_FOR_DRILL"
PENDING_OWNER_SIGNOFF = "PENDING_OWNER_SIGNOFF"
KILL_SWITCH_SLO_MS = 60_000

DEFAULT_ROLLOUT_THRESHOLDS: dict[str, float] = {
    "maxDailyCostUsd": 50.0,
    "warnDailyCostUsd": 35.0,
    "maxP95Ms": 3500.0,
    "warnP95Ms": 2500.0,
    "maxSubmissionSuccessDrop": 0.02,
    "maxWrongCitationRate": 0.05,
    "warnWrongCitationRate": 0.03,
    "minDaysRequired": 7,
}

class GatedModelAdapter:
    """Adapter wrapper enforcing rollout/provider gate at provider call boundary."""

    def __init__(self, inner: Any, gateFn: Callable[[], tuple[bool, str]]):
        self.inner = inner
        self.gateFn = gateFn
        self.blockedCalls = 0
        self.attemptedCalls = 0
        self.lastBlockReason: str | None = None
        self.tools_enabled = False

    @property
    def call_count(self) -> int:
        return int(getattr(self.inner, "call_count", len(getattr(self.inner, "calls", []))))

    def generate(self, request: dict[str, Any], prompt_chunks: list[dict[str, Any]]) -> dict[str, Any]:
        self.attemptedCalls += 1
        allowed, reason = self.gateFn()
        if not allowed:
            self.blockedCalls += 1
            self.lastBlockReason = reason
            raise ProviderHaltedError("provider-gate-closed")
        return self.inner.generate(request, prompt_chunks)

class GuardedTutorRuntime:
    """Rollout-guarded facade over `OfflineTutorOrchestrator` + background flow runner."""

    def __init__(
        self,
        orchestrator: OfflineTutorOrchestrator,
        rollout: TutorRolloutController,
        *,
        currentPillar: str = "algorithm",
        learningFlow: LearningFlowRunner | None = None,
    ):
        self.orch = orchestrator
        self.rollout = rollout
        self.rollout.orchestrator = orchestrator
        self.currentPillar = currentPillar
        self.learningFlow = learningFlow or LearningFlowRunner()
        self.providerCut = False
        self.cutReason: str | None = None
        self.providerCallsAfterCut = 0
        self._innerCallsAtCut = 0

    def gateForAdapter(self, pillar: str, user: str, sourceRevision: Any) -> tuple[bool, str]:
        if self.providerCut or not self.rollout.providerEnabled:
            return False, "PROVIDER_DISABLED"
        if not self.rollout.isEnabled(pillar, user, sourceRevision):
            return False, "ROLLOUT_GATE_CLOSED"
        return True, "OK"

    def staticResponse(self, pillar: str, reasonCode: str, orchResp: Mapping[str, Any] | None = None) -> dict[str, Any]:
        hint = STATIC_AUTHOR_HINTS[pillar]
        out = {
            "status": "static_hint",
            "mode": "staticHint",
            "origin": "author_fallback",
            "text": hint,
            "body": hint,
            "staticHint": hint,
            "title": "Gợi ý tĩnh từ đề bài",
            "claims": [],
            "citations": [],
            "providerCalled": False,
            "fallbackReason": reasonCode,
            "scoreWritePathTouched": False,
            "canContinueSubmission": True,
        }
        if orchResp is not None:
            out["orchestratorStatus"] = orchResp.get("status")
            out["orchestratorReason"] = orchResp.get("reason", "")
            out["modelCallsDelta"] = orchResp.get("modelCallsDelta", 0)
        return out

    def disconnectProvider(self, reason: str = "provider-disconnected-after-source-revocation") -> None:
        self.providerCut = True
        self.cutReason = reason
        self._innerCallsAtCut = self._innerCallCount()
        self.rollout.setProviderEnabled(False)

    def ask(
        self,
        pillar: str,
        user: str,
        query: str,
        requestId: str,
        *,
        sourceRevision: Any,
        onPauseBeforePrompt: Callable[[dict[str, Any]], None] | None = None,
        onPauseBeforeClient: Callable[[dict[str, Any], dict[str, Any]], None] | None = None,
        verify_citations: bool = True,
        contextOverride: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        self.currentPillar = pillar
        pre_allowed, pre_reason = self.gateForAdapter(pillar, user, sourceRevision)
        if contextOverride is not None and self.orch.permission_provider is not None and hasattr(self.orch.permission_provider, "context"):
            self.orch.permission_provider.context.update(contextOverride)
        if not pre_allowed:
            return self.staticResponse(pillar, pre_reason)

        inner_before = self._innerCallCount()
        resp = self.orch.run(
            {"requestId": requestId, "query": query, "lessonId": self.orch.permission_provider.context.get("lessonId")},
            onPauseBeforePrompt=onPauseBeforePrompt,
            onPauseBeforeClient=onPauseBeforeClient,
            verify_citations=verify_citations,
        )
        inner_after = self._innerCallCount()
        if self.providerCut:
            self.providerCallsAfterCut = max(0, inner_after - self._innerCallsAtCut)

        post_allowed, post_reason = self.gateForAdapter(pillar, user, sourceRevision)
        if not post_allowed:
            return self.staticResponse(pillar, post_reason, resp)
        if resp.get("status") != "hint" or not resp.get("emitted"):
            return self.staticResponse(pillar, "ORCHESTRATOR_NOT_EMITTED_FALLBACK", resp)
        return {
            "status": "hint",
            "mode": "ai_tutor",
            "origin": "orchestrator-verified",
            "text": resp.get("text", resp.get("body", "")),
            "body": resp.get("body", ""),
            "title": "Gợi ý trợ giảng",
            "claims": copy.deepcopy(resp.get("claims", [])),
            "citations": copy.deepcopy(resp.get("citations", [])),
            "fromCache": bool(resp.get("fromCache", False)),
            "providerCalled": inner_after > inner_before,
            "scoreWritePathTouched": False,
        }

    def _innerCallCount(self) -> int:
        adapter = self.orch.model_adapter
        if isinstance(adapter, GatedModelAdapter):
            return adapter.call_count
        return int(getattr(adapter, "call_count", 0))

# ---------------------------------------------------------------------------
# 7-day post-open model table and independent per-pillar decisions
# ---------------------------------------------------------------------------

def generateSevenDayModelTable(
    *,
    days: int = 7,
    profileOverrides: Mapping[str, Mapping[int, Mapping[str, Any]] | Mapping[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Generate 4 x `days` synthetic rows (`synthetic-7d-model`, realObservation=False).

    Default model deliberately includes: healthy algorithm/patterns, a cost spike
    in sql (day 5) and an elevated-but-not-hard-fail p95 in system-design so all
    three model-gate decisions appear and can be inverted by tests.
    """
    rows: list[dict[str, Any]] = []
    for pillar_idx, pillar in enumerate(PILLARS):
        for day in range(1, int(days) + 1):
            base = {
                "pillar": pillar,
                "virtualDay": day,
                "provenance": "synthetic-7d-model",
                "evidenceLabel": "synthetic-7d-model",
                "realObservation": False,
                "selfSolveWithoutAiRate": round(0.50 + 0.01 * day + 0.01 * (pillar_idx % 2), 4),
                "wrongOrRejectedCitationRate": round(0.018 + 0.001 * (day % 3), 4),
                "costUsd": round(20.0 + pillar_idx * 1.5 + day * 0.4, 2),
                "p95Ms": 1450 + pillar_idx * 90 + day * 20,
                "submissionSuccessRate": round(0.962 - 0.001 * (day % 2), 4),
                "baselineSubmissionSuccessRate": 0.95,
            }
            if pillar == "sql" and day == 5:
                base["costUsd"] = 68.5  # hard daily cost breach -> rollback_to_static
            if pillar == "system-design":
                base["p95Ms"] = 2850 + day * 30  # warn p95 breach below hard max -> hold
            ov = (profileOverrides or {}).get(pillar)
            if ov:
                if "virtualDay" in ov or any(isinstance(k, str) and k in base for k in ov.keys()):
                    for k, v in ov.items():  # type: ignore[union-attr]
                        if k not in ("virtualDay",):
                            base[k] = v
                elif day in ov:  # type: ignore[operator]
                    base.update(ov[day])  # type: ignore[index]
            rows.append(base)
    return rows

def evaluatePillarDecision(
    pillar: str,
    dailyRows: list[Mapping[str, Any]],
    thresholds: Mapping[str, float] | None = None,
) -> dict[str, Any]:
    th = {**DEFAULT_ROLLOUT_THRESHOLDS, **dict(thresholds or {})}
    rows = [dict(r) for r in dailyRows]
    matching = [r for r in rows if r.get("pillar", pillar) == pillar]
    if matching and len(matching) < len(rows):
        rows = matching
    unique_days = sorted({int(r["virtualDay"]) for r in rows if "virtualDay" in r})

    reasons: list[str] = []
    decision = "continue_scoped"
    metrics: dict[str, Any] = {}
    if len(unique_days) < int(th["minDaysRequired"]):
        decision = "hold"
        reasons.append("FEWER_THAN_7_MODEL_DAYS")
        metrics = {"observedDays": len(unique_days)}
    else:
        max_cost = max(float(r["costUsd"]) for r in rows)
        max_p95 = max(float(r["p95Ms"]) for r in rows)
        mean_wrong = sum(float(r["wrongOrRejectedCitationRate"]) for r in rows) / len(rows)
        worst_sub_delta = min(float(r["submissionSuccessRate"]) - float(r["baselineSubmissionSuccessRate"]) for r in rows)
        mean_self_solve = sum(float(r["selfSolveWithoutAiRate"]) for r in rows) / len(rows)
        metrics = {
            "observedDays": len(unique_days),
            "maxDailyCostUsd": round(max_cost, 4),
            "maxP95Ms": round(max_p95, 3),
            "meanWrongOrRejectedCitationRate": round(mean_wrong, 6),
            "worstSubmissionDelta": round(worst_sub_delta, 6),
            "meanSelfSolveWithoutAiRate": round(mean_self_solve, 6),
        }
        rollback_reasons = []
        if max_cost > th["maxDailyCostUsd"]:
            rollback_reasons.append("DAILY_COST_HARD_CAP_EXCEEDED")
        if max_p95 > th["maxP95Ms"]:
            rollback_reasons.append("P95_LATENCY_HARD_LIMIT_EXCEEDED")
        if worst_sub_delta < -float(th["maxSubmissionSuccessDrop"]):
            rollback_reasons.append("SUBMISSION_SUCCESS_REGRESSION_EXCEEDED")
        if mean_wrong > th["maxWrongCitationRate"]:
            rollback_reasons.append("WRONG_OR_REJECTED_CITATION_RATE_EXCEEDED")
        if rollback_reasons:
            decision = "rollback_to_static"
            reasons = rollback_reasons
        else:
            hold_reasons = []
            if max_cost > th["warnDailyCostUsd"]:
                hold_reasons.append("DAILY_COST_WARNING_BAND")
            if max_p95 > th["warnP95Ms"]:
                hold_reasons.append("P95_LATENCY_WARNING_BAND")
            if mean_wrong > th["warnWrongCitationRate"]:
                hold_reasons.append("WRONG_CITATION_WARNING_BAND")
            if hold_reasons:
                decision = "hold"
                reasons = hold_reasons

    return {
        "pillar": pillar,
        "decision": decision,
        "reasons": reasons,
        "metrics": metrics,
        "evidenceLabel": "synthetic-7d-model",
        "modelGateDecisionOnly": True,
        "realObservation": False,
        "productionReleaseAuthorized": False,
        "signOffStatus": PENDING_OWNER_SIGNOFF,
        "rollbackToStaticAlwaysAvailable": True,
    }

def buildReleaseDecisionBoard(dailyRows: list[Mapping[str, Any]], thresholds: Mapping[str, float] | None = None) -> dict[str, Any]:
    decisions = {p: evaluatePillarDecision(p, dailyRows, thresholds) for p in PILLARS}
    return {
        "evidenceLabel": "synthetic-7d-model",
        "realObservation": False,
        "rowCount": len(dailyRows),
        "decisions": decisions,
        "decisionByPillar": {p: d["decision"] for p, d in decisions.items()},
        "productionReleaseAuthorized": False,
        "signOffStatus": PENDING_OWNER_SIGNOFF,
        "realSevenDayProductionObservation": "NOT_RUN",
    }

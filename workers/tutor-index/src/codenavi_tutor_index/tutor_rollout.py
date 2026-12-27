"""Phase 100 (TC-100): controlled tutor rollout, kill-switch and offline release drills.

Pure Python stdlib + existing pure modules (`tutor_orchestrator`, `tutor_cost_ledger`).
No network sockets, no LLM calls. Owner approval is explicitly simulated with
`ownerSignOff = 'SIMULATED_APPROVAL_FOR_DRILL'` and `productionReleaseAuthorized` is
always False for model outputs (real 7-day production observation and human
sign-offs are outside offline scope).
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


def canonicalJson(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def computeApprovedConfigDigest(config: Mapping[str, Any]) -> str:
    payload = {k: config[k] for k in APPROVAL_CONFIG_FIELDS}
    return hashlib.sha256(canonicalJson(payload).encode("utf-8")).hexdigest()


def buildApprovedRolloutConfig(
    *,
    sourceRevision: Any = "rag-source-rev-2026-12-28",
    modelVersion: str = "tutor-model-synthetic-v1",
    budgets: Mapping[str, Any] | None = None,
    cohortAllowlist: list[str] | None = None,
    onCallOwnerRole: str = "tutor-oncall-sre",
    evidenceReportDigest: str = "0" * 64,
) -> dict[str, Any]:
    b = {"dailyCapUsd": 100.0, "rolloutPercent": 0, **dict(budgets or {})}
    return {
        "sourceRevision": sourceRevision,
        "modelVersion": modelVersion,
        "budgets": b,
        "cohortAllowlist": list(cohortAllowlist if cohortAllowlist is not None else ["learner-cohort-a"]),
        "onCallOwnerRole": onCallOwnerRole,
        "evidenceReportDigest": evidenceReportDigest,
    }


def _expectedRevision(locked: Any, pillar: str) -> Any:
    if isinstance(locked, Mapping):
        return locked.get(pillar)
    return locked


class WorkerFlagCache:
    """Worker-local cached flag snapshot refreshed on virtual or wall TTL expiry."""

    def __init__(self, controller: "TutorRolloutController", workerId: str, ttlMs: int | None = None):
        self.controller = controller
        self.workerId = workerId
        self.ttlMs = int(controller.flagCacheTtlMs if ttlMs is None else ttlMs)
        self._state: dict[str, Any] = controller.snapshot()
        now_wall = time.monotonic() * 1000.0
        self._fetchedVirtualMs = self._state["virtualClockMs"]
        self._fetchedWallMs = now_wall
        self.refreshCount = 1

    def refresh(self) -> None:
        self._state = self.controller.snapshot()
        self._fetchedVirtualMs = self.controller.virtualClockMs
        self._fetchedWallMs = time.monotonic() * 1000.0
        self.refreshCount += 1

    def _maybeRefresh(self) -> None:
        v_age = self.controller.virtualClockMs - self._fetchedVirtualMs
        w_age = time.monotonic() * 1000.0 - self._fetchedWallMs
        if self.ttlMs <= 0 or v_age >= self.ttlMs or w_age >= self.ttlMs:
            self.refresh()

    def aiAvailable(self, pillar: str, user: str, sourceRevision: Any, configOverride: Mapping[str, Any] | None = None) -> bool:
        self._maybeRefresh()
        gate = self.controller._evaluateOnState(self._state, pillar, user, sourceRevision, configOverride=configOverride)
        return bool(gate["enabled"])


class TutorRolloutController:
    """Feature flags for 4 pillars bound to cohort, source revision and approved digest."""

    def __init__(
        self,
        approvedConfig: Mapping[str, Any],
        *,
        ownerSignOff: str = SIMULATED_OWNER_SIGNOFF,
        flagCacheTtlMs: int = 2000,
        initialFlags: Mapping[str, bool] | None = None,
        orchestrator: OfflineTutorOrchestrator | None = None,
    ):
        self.approvedConfigSnapshot = copy.deepcopy({k: approvedConfig[k] for k in APPROVAL_CONFIG_FIELDS})
        self.approvedConfigDigest = computeApprovedConfigDigest(self.approvedConfigSnapshot)
        self.workingConfig = copy.deepcopy(dict(approvedConfig))
        self.ownerSignOff = str(ownerSignOff)
        self.realOwnerSignOff = False
        self.productionReleaseAuthorized = False
        self.flagCacheTtlMs = int(flagCacheTtlMs)
        self.virtualClockMs = 0
        self.orchestrator = orchestrator
        self.providerEnabled = True
        self.revocationEpoch = 1
        self.revokedSourceIds: set[str] = set()
        self.killedScopes: set[str] = set()
        self.flags: dict[str, bool] = {p: bool((initialFlags or {}).get(p, False)) for p in PILLARS}
        self.tutorMode: dict[str, str] = {p: ("ai_tutor" if self.flags[p] else "static_hint") for p in PILLARS}
        self._lock = threading.RLock()
        self._stateVersion = 1
        self._state = self._buildStateLocked()
        self._workers: list[WorkerFlagCache] = []

    def _buildStateLocked(self) -> dict[str, Any]:
        return {
            "version": self._stateVersion,
            "flags": dict(self.flags),
            "providerEnabled": self.providerEnabled,
            "revocationEpoch": self.revocationEpoch,
            "revokedSourceIds": tuple(sorted(self.revokedSourceIds)),
            "killedScopes": tuple(sorted(self.killedScopes)),
            "tutorMode": dict(self.tutorMode),
            "sourceRevision": copy.deepcopy(self.approvedConfigSnapshot["sourceRevision"]),
            "cohortAllowlist": tuple(self.approvedConfigSnapshot["cohortAllowlist"]),
            "rolloutPercent": self.approvedConfigSnapshot["budgets"].get("rolloutPercent", 0),
            "virtualClockMs": self.virtualClockMs,
        }

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return copy.deepcopy(self._state)

    def registerWorker(self, workerId: str | None = None, ttlMs: int | None = None) -> WorkerFlagCache:
        with self._lock:
            w = WorkerFlagCache(self, workerId or f"worker-{len(self._workers) + 1}", ttlMs=ttlMs)
            self._workers.append(w)
            return w

    def advanceVirtualClock(self, ms: int) -> int:
        with self._lock:
            self.virtualClockMs += int(ms)
            return self.virtualClockMs

    def _cohortBucket(self, user: str) -> int:
        h = hashlib.sha256(f"rollout-cohort:{user}".encode("utf-8")).digest()
        return int.from_bytes(h[:4], "big") % 100

    def _evaluateOnState(
        self,
        state: Mapping[str, Any],
        pillar: str,
        user: str,
        sourceRevision: Any,
        *,
        configOverride: Mapping[str, Any] | None = None,
        digestOverride: str | None = None,
    ) -> dict[str, Any]:
        base = {"pillar": pillar, "configurationDrift": False}
        if pillar not in PILLARS:
            return {**base, "enabled": False, "reason": "UNKNOWN_PILLAR"}

        if digestOverride is not None:
            active_digest = digestOverride
        else:
            cfg = configOverride if configOverride is not None else self.workingConfig
            try:
                active_digest = computeApprovedConfigDigest(cfg)
            except KeyError:
                active_digest = "INVALID_CONFIG_SCHEMA"
        if active_digest != self.approvedConfigDigest:
            return {**base, "enabled": False, "configurationDrift": True, "reason": "CONFIGURATION_DRIFT"}

        if not state["flags"].get(pillar, False):
            reason = "KILL_SWITCH_ACTIVE" if (pillar in state["killedScopes"] or "all" in state["killedScopes"]) else "FLAG_DISABLED"
            return {**base, "enabled": False, "reason": reason}
        if "all" in state["killedScopes"]:
            return {**base, "enabled": False, "reason": "KILL_SWITCH_ACTIVE"}
        if not state["providerEnabled"]:
            return {**base, "enabled": False, "reason": "PROVIDER_DISABLED"}

        allow = set(state["cohortAllowlist"])
        pct = float(state.get("rolloutPercent", 0))
        if str(user) not in allow and self._cohortBucket(str(user)) >= pct:
            return {**base, "enabled": False, "reason": "COHORT_NOT_ELIGIBLE"}

        expected_rev = _expectedRevision(state["sourceRevision"], pillar)
        if str(sourceRevision) != str(expected_rev):
            return {**base, "enabled": False, "reason": "SOURCE_REVISION_MISMATCH"}

        return {**base, "enabled": True, "reason": "ENABLED", "revisionMatched": expected_rev}

    def evaluateGate(self, pillar: str, user: str, sourceRevision: Any, configOverride: Mapping[str, Any] | None = None, digestOverride: str | None = None) -> dict[str, Any]:
        return self._evaluateOnState(self.snapshot(), pillar, user, sourceRevision, configOverride=configOverride, digestOverride=digestOverride)

    def isEnabled(self, pillar: str, user: str, sourceRevision: Any, configOverride: Mapping[str, Any] | None = None, digestOverride: str | None = None) -> bool:
        return bool(self.evaluateGate(pillar, user, sourceRevision, configOverride=configOverride, digestOverride=digestOverride)["enabled"])

    def setPillarFlag(self, pillar: str, enabled: bool = True) -> None:
        if pillar not in PILLARS:
            raise ValueError("UNKNOWN_PILLAR")
        with self._lock:
            self.flags[pillar] = bool(enabled)
            if enabled:
                self.killedScopes.discard(pillar)
                self.killedScopes.discard("all")
            self.tutorMode[pillar] = "ai_tutor" if enabled else "static_hint"
            self._stateVersion += 1
            self._state = self._buildStateLocked()

    def openPillar(self, pillar: str) -> None:
        self.setPillarFlag(pillar, True)

    def setProviderEnabled(self, enabled: bool) -> None:
        with self._lock:
            self.providerEnabled = bool(enabled)
            self._stateVersion += 1
            self._state = self._buildStateLocked()

    def _purgeOrchestratorCache(self, orch: OfflineTutorOrchestrator | None) -> int:
        if orch is None:
            return 0
        removed = len(orch.cache)
        if removed:
            orch.cache.evict_all()
        return removed

    def killSwitch(
        self,
        pillars: Any,
        reason: str,
        *,
        orchestrator: OfflineTutorOrchestrator | None = None,
        cachePurgeScope: str = "all-or-listed",
    ) -> dict[str, Any]:
        """Atomically disable target pillars, purge tutor response cache, never touch scores."""
        if pillars == "all":
            targets = list(PILLARS)
            all_flag = True
        elif isinstance(pillars, str):
            targets = [pillars]
            all_flag = len(targets) == len(PILLARS)
        else:
            targets = list(dict.fromkeys(pillars))
            all_flag = set(targets) == set(PILLARS)
        for p in targets:
            if p not in PILLARS:
                raise ValueError(f"UNKNOWN_PILLAR:{p}")

        t_virtual = self.virtualClockMs
        t_wall_perf = time.perf_counter()
        with self._lock:
            for p in targets:
                self.flags[p] = False
                self.tutorMode[p] = "static_hint"
            if all_flag:
                self.killedScopes.add("all")
            for p in targets:
                self.killedScopes.add(p)
            self._stateVersion += 1
            self._state = self._buildStateLocked()

        # Tutor response cache is AI-only: evict all cached tutor answers so no
        # pre-kill answer (including revoked-source content) can be served.
        orch = orchestrator if orchestrator is not None else self.orchestrator
        purged = self._purgeOrchestratorCache(orch)
        return {
            "pillars": targets,
            "all": all_flag,
            "reason": str(reason),
            "killedAtVirtualMs": t_virtual,
            "killedAtWallPerf": t_wall_perf,
            "cachePurgeCount": purged,
            "cacheEntriesPurged": purged,
            "fallbackMode": "static_hint",
            "staticHintRestored": True,
            "scoreWritePathTouched": False,
            "stateVersion": self.snapshot()["version"],
        }

    def measureVirtualWorkerConvergenceMs(self, user: str, sourceRevision: Any, killedPillars: list[str]) -> int:
        """Measure virtual ms from a just-executed kill until all workers observe flags off.

        Workers hold their pre-kill cached snapshot at call time; advancing the virtual
        clock past `flagCacheTtlMs` expires local caches.
        """
        t0 = self.virtualClockMs
        step = max(1, self.flagCacheTtlMs)
        for _ in range(1000):
            all_off = True
            for w in self._workers:
                if any(self._evaluateOnState(w._state, p, user, sourceRevision)["enabled"] for p in killedPillars):
                    all_off = False
                    break
            if all_off:
                return int(self.virtualClockMs - t0)
            self.advanceVirtualClock(step)
            for w in self._workers:
                if self.virtualClockMs - w._fetchedVirtualMs >= self.flagCacheTtlMs:
                    w.refresh()
        return int(self.virtualClockMs - t0)

    def rollbackToStatic(self, pillar: str, *, orchestrator: OfflineTutorOrchestrator | None = None, user: str | None = None, sourceRevision: Any = None) -> dict[str, Any]:
        if pillar not in PILLARS:
            raise ValueError("UNKNOWN_PILLAR")
        res = self.killSwitch([pillar], "rollback-to-static", orchestrator=orchestrator)
        with self._lock:
            self.tutorMode[pillar] = "static_hint"
            self._stateVersion += 1
            self._state = self._buildStateLocked()
        prop_ms = self.measureVirtualWorkerConvergenceMs(user, sourceRevision, [pillar]) if (user is not None and sourceRevision is not None and self._workers) else 0
        res.update({"pillar": pillar, "mode": "static_hint", "rollbackToStatic": True, "propagationMs": prop_ms, "propagationUnder60s": prop_ms < KILL_SWITCH_SLO_MS})
        return res

    def revokeSource(
        self,
        sourceId: str,
        revision: int,
        *,
        store: Any = None,
        reason: str = "source-withdrawn",
        orchestrator: OfflineTutorOrchestrator | None = None,
        purgeCache: bool = True,
    ) -> dict[str, Any]:
        """Write real tombstone, bump revocation epoch and evict cache entries for source."""
        with self._lock:
            self.revocationEpoch += 1
            self.revokedSourceIds.add(str(sourceId))
            epoch = self.revocationEpoch

        ts = None
        if store is not None:
            ts = store.tombstone_store if hasattr(store, "tombstone_store") else store
        elif orchestrator is not None:
            ts = orchestrator.store.tombstone_store
        if ts is not None:
            ts.add_tombstone(str(sourceId), int(revision), int(epoch), str(reason))

        orch = orchestrator if orchestrator is not None else self.orchestrator
        purged = 0
        if orch is not None and purgeCache:
            for key in list(orch.cache.entries.keys()):
                entry = orch.cache.peek(key)
                refs = (entry or {}).get("_chunkRefs", [])
                if any(r.get("source_id") == str(sourceId) for r in refs):
                    orch.cache.evict(key)
                    purged += 1

        with self._lock:
            self._stateVersion += 1
            self._state = self._buildStateLocked()

        return {
            "sourceId": str(sourceId),
            "revision": int(revision),
            "revocationEpoch": int(epoch),
            "revokedCacheEntries": purged,
            "tombstoneRecorded": ts is not None,
            "tombstoneCount": len(ts.list_tombstones()) if ts is not None else 0,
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
        verify_citations: bool = False,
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

"""Tutor rollout canary controller, worker flag cache and kill-switch SLA.

Constants/adapters/decision metrics live in tutor_rollout_metrics.py and are
re-exported here so every existing `codenavi_tutor_index.tutor_rollout` import
path (including TC-93/TC-100 audits and the `-m` bridge) keeps working.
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
from .tutor_rollout_metrics import (
    APPROVAL_CONFIG_FIELDS,
    DEFAULT_ROLLOUT_THRESHOLDS,
    GatedModelAdapter,
    GuardedTutorRuntime,
    KILL_SWITCH_SLO_MS,
    PENDING_OWNER_SIGNOFF,
    PILLARS,
    SIMULATED_OWNER_SIGNOFF,
    buildReleaseDecisionBoard,
    evaluatePillarDecision,
    generateSevenDayModelTable,
)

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

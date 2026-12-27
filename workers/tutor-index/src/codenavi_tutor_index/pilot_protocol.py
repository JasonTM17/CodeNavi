"""Phase 94 (TC-94): pre-registered controlled pilot protocol and ITT statistics.

Pure Python stdlib only (runs on Python 3.14, 3.12 and `python -S`).
All tabular outputs carry `synthetic-protocol-fixture` (or explicit provenance)
labels. Illustrative 20-person arithmetic and synthetic protocol tables NEVER
authorize opening a real pilot: `decidePilotOpen` returns `keep_closed` unless
every real-staging evidence gate and human approval flag is explicitly supplied.
"""

from __future__ import annotations

import copy
from fractions import Fraction
import hashlib
import json
import math
from statistics import NormalDist
from typing import Any, Iterable, Mapping

PILLARS = ("algorithm", "sql", "patterns", "system-design")
DEFAULT_PROFICIENCIES = ("beginner", "intermediate", "advanced")
PROVENANCE_ILLUSTRATIVE = "illustrative-example-not-real-pilot"
PROVENANCE_SYNTHETIC = "synthetic-protocol-fixture"


def canonicalJson(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def canonicalSha256(value: Any) -> str:
    return hashlib.sha256(canonicalJson(value).encode("utf-8")).hexdigest()


def verifyHoldoutExclusion(transferProblemIds: Iterable[str], searchCorpusIds: Iterable[str]) -> dict[str, Any]:
    tset = {str(x) for x in transferProblemIds}
    cset = {str(x) for x in searchCorpusIds}
    overlap = sorted(tset & cset)
    return {
        "disjoint": len(overlap) == 0,
        "overlapCount": len(overlap),
        "overlapIds": overlap,
        "transferProblemCount": len(tset),
        "searchCorpusCount": len(cset),
    }


def computeIntentToTreat(
    nAssigned: int,
    nDropout: int,
    nSolvedWithoutAi: int,
    *,
    provenance: str = PROVENANCE_ILLUSTRATIVE,
    isRealSampleSize: bool | None = None,
) -> dict[str, Any]:
    """ITT rate = nSolvedWithoutAi / nAssigned (dropouts stay in denominator)."""
    for name, val in (("nAssigned", nAssigned), ("nDropout", nDropout), ("nSolvedWithoutAi", nSolvedWithoutAi)):
        if isinstance(val, bool) or not isinstance(val, int):
            raise ValueError(f"ITT_INPUT_MUST_BE_INT:{name}")
    if nAssigned <= 0:
        raise ValueError("ITT_N_ASSIGNED_MUST_BE_POSITIVE")
    if nDropout < 0 or nSolvedWithoutAi < 0:
        raise ValueError("ITT_COUNTS_MUST_BE_NONNEGATIVE")
    if nDropout > nAssigned:
        raise ValueError("ITT_DROPOUT_EXCEEDS_ASSIGNED")
    if nSolvedWithoutAi + nDropout > nAssigned:
        raise ValueError("ITT_SOLVED_PLUS_DROPOUT_EXCEEDS_ASSIGNED")

    frac = Fraction(nSolvedWithoutAi, nAssigned)
    per_proto_den = nAssigned - nDropout
    per_proto_rate = (nSolvedWithoutAi / per_proto_den) if per_proto_den else None
    real_flag = bool(isRealSampleSize) if isRealSampleSize is not None else (provenance == "real-staging-pilot")
    return {
        "rate": nSolvedWithoutAi / nAssigned,
        "rateFraction": f"{frac.numerator}/{frac.denominator}",
        "ratePercent": 100.0 * nSolvedWithoutAi / nAssigned,
        "numerator": nSolvedWithoutAi,
        "denominator": nAssigned,
        "nAssigned": nAssigned,
        "nDropout": nDropout,
        "nSolvedWithoutAi": nSolvedWithoutAi,
        "dropoutRate": nDropout / nAssigned,
        "perProtocolDenominatorNotUsed": per_proto_den,
        "perProtocolRateNotUsed": per_proto_rate,
        "perProtocolExcluded": True,
        "isRealSampleSize": real_flag,
        "sampleSizeProvenance": provenance,
        "provenance": provenance,
    }


# Snake_case alias
compute_intent_to_treat = computeIntentToTreat


def calculateTwoProportionSampleSize(
    pControl: float,
    minimumImprovement: float,
    alpha: float = 0.05,
    power: float = 0.8,
) -> dict[str, Any]:
    """Two-sided two-sample normal-approximation sample size (equal 1:1 allocation).

    Per arm:
      n_arm = [ z_{1-alpha/2}*sqrt(2*pbar*(1-pbar)) + z_power*sqrt(p1*(1-p1)+p2*(1-p2)) ]^2 / (p2-p1)^2
    `plannedSampleSize` is the total across both arms (2 * ceil(n_arm)).
    """
    p1 = float(pControl)
    delta = float(minimumImprovement)
    a = float(alpha)
    pw = float(power)
    if not (0.0 < p1 < 1.0):
        raise ValueError("SAMPLE_SIZE_BASELINE_RATE_OUT_OF_RANGE")
    if delta <= 0.0 or p1 + delta >= 1.0:
        raise ValueError("SAMPLE_SIZE_MDE_OUT_OF_RANGE")
    if not (0.0 < a < 1.0) or not (0.0 < pw < 1.0):
        raise ValueError("SAMPLE_SIZE_ALPHA_POWER_OUT_OF_RANGE")
    p2 = p1 + delta
    pbar = (p1 + p2) / 2.0
    nd = NormalDist()
    za = nd.inv_cdf(1.0 - a / 2.0)
    zb = nd.inv_cdf(pw)
    n_arm_real = ((za * math.sqrt(2.0 * pbar * (1.0 - pbar)) + zb * math.sqrt(p1 * (1.0 - p1) + p2 * (1.0 - p2))) ** 2) / (delta * delta)
    n_arm = math.ceil(n_arm_real)
    return {
        "perGroup": n_arm,
        "total": 2 * n_arm,
        "plannedSampleSize": 2 * n_arm,
        "plannedSampleSizePerArm": n_arm,
        "pControl": p1,
        "pTreatmentTarget": p2,
        "minimumImprovement": delta,
        "alpha": a,
        "alphaTwoSided": a,
        "power": pw,
        "sidedness": "two-sided",
        "method": "normal-approximation-two-independent-proportions-equal-1to1",
    }


def computePlannedSampleSize(pControl: float, minimumImprovement: float, alpha: float = 0.05, power: float = 0.8) -> int:
    return int(calculateTwoProportionSampleSize(pControl, minimumImprovement, alpha, power)["plannedSampleSize"])


def _validateStratification(strat: Any) -> dict[str, Any]:
    if not isinstance(strat, Mapping):
        raise ValueError("PREREG_STRATIFICATION_REQUIRED")
    pillars = list(strat.get("pillars") or list(strat.get("subjects") or []))
    levels = list(strat.get("proficiencyLevels") or strat.get("levels") or [])
    if set(pillars) != set(PILLARS):
        raise ValueError("PREREG_STRATIFICATION_PILLARS_INCOMPLETE")
    if not levels:
        raise ValueError("PREREG_STRATIFICATION_PROFICIENCY_EMPTY")
    return {"pillars": [p for p in PILLARS if p in pillars], "proficiencyLevels": [str(x) for x in levels]}


def preRegisterPilot(
    protocol: Mapping[str, Any],
    *,
    searchCorpusIds: Iterable[str] | None = None,
    transferProblemIds: Iterable[str] | None = None,
) -> dict[str, Any]:
    """Validate and freeze protocol by canonical JSON SHA-256 digest."""
    if not isinstance(protocol, Mapping):
        raise ValueError("PREREG_PROTOCOL_MUST_BE_OBJECT")
    p = copy.deepcopy(dict(protocol))
    endpoint = p.get("primaryEndpoint")
    if not isinstance(endpoint, str) or not endpoint.strip():
        raise ValueError("PREREG_PRIMARY_ENDPOINT_REQUIRED")
    mde = p.get("minimumImprovement")
    if isinstance(mde, bool) or not isinstance(mde, (int, float)) or not (0.0 < float(mde) < 1.0):
        raise ValueError("PREREG_MINIMUM_IMPROVEMENT_INVALID")
    alpha = p.get("alpha")
    if alpha != 0.05:
        raise ValueError("PREREG_ALPHA_MUST_BE_0_05_TWO_SIDED")
    power = p.get("power")
    if isinstance(power, bool) or not isinstance(power, (int, float)) or not (0.0 < float(power) < 1.0):
        raise ValueError("PREREG_POWER_INVALID")
    if float(power) != 0.8:
        raise ValueError("PREREG_POWER_MUST_BE_0_8")
    n_plan = p.get("plannedSampleSize")
    if isinstance(n_plan, bool) or not isinstance(n_plan, int) or n_plan <= 0:
        raise ValueError("PREREG_PLANNED_SAMPLE_SIZE_INVALID")
    stopping = p.get("stoppingRule")
    if not isinstance(stopping, Mapping) or not stopping.get("type"):
        raise ValueError("PREREG_STOPPING_RULE_REQUIRED")
    p["stratification"] = _validateStratification(p.get("stratification"))
    p["sidedness"] = "two-sided"

    t_ids = list(transferProblemIds if transferProblemIds is not None else p.pop("transferProblemIds", []))
    c_ids = list(searchCorpusIds if searchCorpusIds is not None else p.pop("searchCorpusProblemIds", []))
    holdout = verifyHoldoutExclusion(t_ids, c_ids) if (t_ids or c_ids) else copy.deepcopy(p.get("holdoutExclusion") or {})
    if not holdout:
        raise ValueError("PREREG_HOLDOUT_EXCLUSION_REQUIRED")
    if holdout.get("overlapCount", 0) != 0 or holdout.get("disjoint") is False:
        raise ValueError("HOLDOUT_TRANSFER_IDS_INTERSECT_SEARCH_CORPUS")
    p["holdoutExclusion"] = holdout

    digest = canonicalSha256(p)
    return {
        "protocol": p,
        "hash": digest,
        "preRegistrationHash": digest,
        "algorithm": "sha256-canonical-json-sort-keys-compact",
        "lockedFields": ["primaryEndpoint", "plannedSampleSize", "stoppingRule", "minimumImprovement", "alpha", "power", "stratification", "holdoutExclusion"],
    }


def verifyPreRegistration(protocolOrEnvelope: Mapping[str, Any], expectedHash: Any = None) -> dict[str, Any]:
    if expectedHash is None and isinstance(protocolOrEnvelope.get("protocol"), Mapping):
        env = protocolOrEnvelope
        protocol = env["protocol"]
        expected = env.get("preRegistrationHash") or env.get("hash")
    else:
        protocol = protocolOrEnvelope
        expected = expectedHash.get("hash") or expectedHash.get("preRegistrationHash") if isinstance(expectedHash, Mapping) else expectedHash
    actual = canonicalSha256(protocol)
    valid = bool(expected) and actual == expected
    return {
        "valid": valid,
        "code": "OK" if valid else "PREREGISTRATION_TAMPERED",
        "expectedHash": expected,
        "actualHash": actual,
    }


def buildDefaultPilotProtocol(
    *,
    pControl: float = 0.40,
    minimumImprovement: float = 0.15,
    alpha: float = 0.05,
    power: float = 0.8,
    stoppingRule: Mapping[str, Any] | None = None,
    transferProblemIds: Iterable[str] = (),
    searchCorpusIds: Iterable[str] = (),
) -> dict[str, Any]:
    size = calculateTwoProportionSampleSize(pControl, minimumImprovement, alpha, power)
    rule = copy.deepcopy(dict(stoppingRule)) if stoppingRule is not None else {
        "type": "singleLookAfterPlannedN",
        "interimLooks": 0,
        "alphaSpending": {"plannedLooks": [1], "alphaByLook": [alpha], "totalAlpha": alpha},
    }
    return {
        "protocolVersion": "tc94-prereg-v1",
        "primaryEndpoint": "selfSolvedWithoutAiOnTransferProblemsRate",
        "minimumImprovement": float(minimumImprovement),
        "alpha": float(alpha),
        "power": float(power),
        "plannedSampleSize": size["plannedSampleSize"],
        "plannedSampleSizePerArm": size["plannedSampleSizePerArm"],
        "sampleSizeFormula": size["method"],
        "baselineControlRateAssumption": float(pControl),
        "stoppingRule": rule,
        "stratification": {"pillars": list(PILLARS), "proficiencyLevels": list(DEFAULT_PROFICIENCIES)},
        "transferProblemIds": list(transferProblemIds),
        "searchCorpusProblemIds": list(searchCorpusIds),
    }


def assignGroup(uid: str, saltHash: str) -> str:
    """Stable per-person assignment: `treatment` (AI tutor) vs `control` (static hint)."""
    raw = hashlib.sha256(f"{saltHash}:{uid}".encode("utf-8")).digest()
    bucket = int.from_bytes(raw[:8], "big") % 10_000
    return "treatment" if bucket < 5_000 else "control"


def assignParticipant(uid: str, saltHash: str, pillar: str, proficiency: str) -> dict[str, Any]:
    if pillar not in PILLARS:
        raise ValueError("UNKNOWN_STRATIFICATION_PILLAR")
    group = assignGroup(uid, saltHash)
    return {
        "uid": str(uid),
        "group": group,
        "stratum": f"{pillar}:{proficiency}",
        "pillar": pillar,
        "proficiency": proficiency,
        "assignedMode": "ai_tutor" if group == "treatment" else "static_hint",
    }


def _checkProportionArgs(x: int, n: int) -> None:
    if isinstance(x, bool) or isinstance(n, bool) or not isinstance(x, int) or not isinstance(n, int):
        raise ValueError("CI_ARGS_MUST_BE_INT")
    if n <= 0 or x < 0 or x > n:
        raise ValueError("CI_ARGS_OUT_OF_RANGE")


def wilsonScoreInterval(numerator: int, denominator: int, confidence: float = 0.95) -> tuple[float, float]:
    _checkProportionArgs(numerator, denominator)
    nd = NormalDist()
    z = nd.inv_cdf(1.0 - (1.0 - float(confidence)) / 2.0)
    n = float(denominator)
    phat = numerator / n
    denom = 1.0 + z * z / n
    center = (phat + z * z / (2.0 * n)) / denom
    half = z * math.sqrt(phat * (1.0 - phat) / n + z * z / (4.0 * n * n)) / denom
    return (max(0.0, center - half), min(1.0, center + half))


wilsonInterval = wilsonScoreInterval


def newcombeDifferenceCI(
    xTreatment: int,
    nTreatment: int,
    xControl: int,
    nControl: int,
    confidence: float = 0.95,
) -> dict[str, Any]:
    """Newcombe hybrid score CI (method 10, no continuity correction) for p1 - p2."""
    _checkProportionArgs(xTreatment, nTreatment)
    _checkProportionArgs(xControl, nControl)
    p1 = xTreatment / nTreatment
    p2 = xControl / nControl
    l1, u1 = wilsonScoreInterval(xTreatment, nTreatment, confidence)
    l2, u2 = wilsonScoreInterval(xControl, nControl, confidence)
    diff = p1 - p2
    lo = diff - math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2)
    hi = diff + math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)
    lo_c = max(-1.0, lo)
    hi_c = min(1.0, hi)
    return {
        "difference": diff,
        "lo": lo_c,
        "hi": hi_c,
        "ci95": [lo_c, hi_c],
        "ciWidth": hi_c - lo_c,
        "wilsonTreatment": [l1, u1],
        "wilsonControl": [l2, u2],
        "method": "newcombe-hybrid-score-wilson",
    }


def computeSubjectDifferenceTable(
    pillarData: Mapping[str, Any],
    *,
    provenance: str = PROVENANCE_SYNTHETIC,
) -> dict[str, Any]:
    """Per-subject ITT difference table with Newcombe 95% CI and dropout rates."""
    rows: list[dict[str, Any]] = []
    by_pillar: dict[str, Any] = {}
    for pillar in PILLARS:
        if pillar not in pillarData:
            continue
        entry = pillarData[pillar]
        t_in = entry["treatment"]
        c_in = entry["control"]
        t_itt = computeIntentToTreat(t_in["nAssigned"], t_in["nDropout"], t_in["nSolvedWithoutAi"], provenance=provenance, isRealSampleSize=False)
        c_itt = computeIntentToTreat(c_in["nAssigned"], c_in["nDropout"], c_in["nSolvedWithoutAi"], provenance=provenance, isRealSampleSize=False)
        ci = newcombeDifferenceCI(t_itt["numerator"], t_itt["nAssigned"], c_itt["numerator"], c_itt["nAssigned"], 0.95)
        row = {
            "pillar": pillar,
            "evidenceLabel": provenance,
            "provenance": provenance,
            "isRealPilotResult": False,
            "rateTreatment": t_itt["rate"],
            "rateControl": c_itt["rate"],
            "rateDifference": ci["difference"],
            "ci95Low": ci["lo"],
            "ci95High": ci["hi"],
            "ci95": ci["ci95"],
            "ciMethod": ci["method"],
            "treatmentItt": t_itt,
            "controlItt": c_itt,
            "treatmentDropoutRate": t_itt["dropoutRate"],
            "controlDropoutRate": c_itt["dropoutRate"],
            "denominatorsAreAssignedTotals": True,
        }
        rows.append(row)
        by_pillar[pillar] = row
    decision = decidePilotOpen(by_pillar.get(PILLARS[0]) if by_pillar else {"isRealSampleSize": False})
    return {
        "evidenceLabel": provenance,
        "provenance": provenance,
        "isRealPilotResult": False,
        "ciLevel": 0.95,
        "ciMethod": "newcombe-hybrid-score-wilson",
        "rows": rows,
        "byPillar": by_pillar,
        "decision": decision,
    }


def decidePilotOpen(
    evidence: Mapping[str, Any] | None,
    *,
    plannedSampleSizePerArm: int | None = None,
    minimumImprovement: float | None = None,
    isStagingVerified: bool = False,
    dataProtectionApproval: bool = False,
    productOwnerConfirmed: bool = False,
) -> dict[str, Any]:
    """Gate for opening pilot. Fixture/synthetic inputs ALWAYS yield `keep_closed`."""
    ev = dict(evidence or {})
    reasons: list[str] = []
    real_sample = ev.get("isRealSampleSize") is True and ev.get("sampleSizeProvenance", ev.get("provenance")) == "real-staging-pilot"
    if not real_sample:
        reasons.append("INSUFFICIENT_REAL_SAMPLE_AND_NOT_STAGING")
    if not isStagingVerified:
        reasons.append("STAGING_NOT_VERIFIED")
    if not dataProtectionApproval:
        reasons.append("DATA_PROTECTION_APPROVAL_MISSING")
    if not productOwnerConfirmed:
        reasons.append("PRODUCT_OWNER_CONFIRMATION_MISSING")

    per_arm_n = ev.get("nAssignedPerArm")
    if plannedSampleSizePerArm is not None:
        if not per_arm_n or per_arm_n.get("treatment", 0) < plannedSampleSizePerArm or per_arm_n.get("control", 0) < plannedSampleSizePerArm:
            reasons.append("PLANNED_SAMPLE_SIZE_NOT_REACHED")
    ci_low = ev.get("ci95Low")
    if minimumImprovement is not None and (ci_low is None or ci_low < minimumImprovement):
        reasons.append("MINIMUM_IMPROVEMENT_CI_LOWER_BOUND_NOT_MET")

    if reasons:
        return {
            "decision": "keep_closed",
            "action": "keep_closed",
            "code": "OPEN_NOT_ALLOWED",
            "reasonCode": reasons[0],
            "reasons": reasons,
            "productionOpenAllowed": False,
            "isRealSampleSize": bool(real_sample),
        }
    return {
        "decision": "open_staging_pilot",
        "action": "open_staging_pilot",
        "code": "ALL_EXPLICIT_GATES_PASSED",
        "reasons": [],
        "productionOpenAllowed": False,
        "requiresHumanSignature": True,
    }


class PilotCohortModel:
    """Offline pilot session model: assignment, opt-out, erasure and mid-session AI kill."""

    def __init__(self, saltHash: str = "tc94-pilot-salt-v1", staticHint: str = "Gợi ý tĩnh: tự kiểm tra lại điều kiện cơ bản và một ví dụ phản biện."):
        self.saltHash = saltHash
        self.staticHint = staticHint
        self.assignments: dict[str, dict[str, Any]] = {}
        self.optedOut: set[str] = set()
        self.erasedUidHashes: set[str] = set()
        self.records: list[dict[str, Any]] = []
        self.deletionLedger: list[dict[str, Any]] = []
        self.aiDisabled = False
        self.disabledReason: str | None = None
        self.virtualClockMs = 0
        self.aiProviderCalls = 0
        self.staticHintCalls = 0
        self.runCalls = 0
        self.submitCalls = 0
        self.runOkCount = 0
        self.submitOkCount = 0
        self._seq = 0

    def _nextSeq(self) -> int:
        self._seq += 1
        self.virtualClockMs += 10
        return self._seq

    def enroll(self, uid: str, pillar: str, proficiency: str) -> dict[str, Any]:
        u = str(uid)
        if u not in self.assignments:
            self.assignments[u] = assignParticipant(u, self.saltHash, pillar, proficiency)
        return copy.deepcopy(self.assignments[u])

    def currentMode(self, uid: str) -> str:
        u = str(uid)
        if self.aiDisabled or u in self.optedOut or u not in self.assignments or self.assignments[u]["group"] == "control":
            return "static_hint"
        return "ai_tutor"

    def serveTurn(self, uid: str, text: str = "") -> dict[str, Any]:
        u = str(uid)
        mode = self.currentMode(u)
        seq = self._nextSeq()
        erased = any(self._uidHash(u) == h for h in self.erasedUidHashes)
        if mode == "ai_tutor":
            self.aiProviderCalls += 1
            if not erased:
                self.records.append({"seq": seq, "uid": u, "event": "tutor_turn", "mode": "ai_tutor", "group": self.assignments[u]["group"]})
            return {"mode": "ai_tutor", "origin": "simulated-tutor-model", "providerCalled": True, "text": "Gợi ý mô phỏng theo hướng Socratic (không phải LLM thật)."}
        self.staticHintCalls += 1
        if not erased:
            self.records.append({"seq": seq, "uid": u, "event": "static_hint_turn", "mode": "static_hint", "reason": "ai-disabled-mid-session" if self.aiDisabled else ("opted-out" if u in self.optedOut else "assignment-or-unenrolled")})
        return {"mode": "static_hint", "origin": "author_fallback", "providerCalled": False, "staticHint": self.staticHint, "hintText": self.staticHint}

    @staticmethod
    def _uidHash(uid: str) -> str:
        return hashlib.sha256(str(uid).encode("utf-8")).hexdigest()

    def optOut(self, uid: str) -> dict[str, Any]:
        u = str(uid)
        self.optedOut.add(u)
        if not self.aiDisabled:
            self.records.append({"seq": self._nextSeq(), "uid": u, "event": "opt_out", "mode": "static_hint"})
        return {"uid": u, "optedOut": True, "effectiveImmediately": True, "newMode": "static_hint"}

    def requestDeletion(self, uid: str) -> dict[str, Any]:
        u = str(uid)
        before = len(self.records)
        self.records = [r for r in self.records if r.get("uid") != u]
        removed = before - len(self.records)
        uh = self._uidHash(u)
        self.erasedUidHashes.add(uh)
        # Purge assignment personal link as well; keep aggregate assignment count via hash only.
        self.assignments.pop(u, None)
        self.optedOut.discard(u)
        entry = {
            "tombstoneSeq": len(self.deletionLedger) + 1,
            "uidHash": uh,
            "hashAlgorithm": "sha256",
            "removedRecordCount": removed,
            "tombstoneOnly": True,
        }
        self.deletionLedger.append(entry)
        return {"deleted": True, "removedRecordCount": removed, "uidHash": uh, "tombstoneOnly": True}

    def disableAiMidSession(self, reason: str = "drill-disable-ai-mid-session") -> dict[str, Any]:
        self.aiDisabled = True
        self.disabledReason = str(reason)
        ts = self.virtualClockMs
        return {"aiDisabled": True, "effectiveAtVirtualMs": ts, "reason": self.disabledReason, "allModesNow": "static_hint"}

    def runAndSubmitBaseline(self, uid: str, pillar: str = "algorithm") -> dict[str, Any]:
        r_ok = True
        s_ok = True
        self.runCalls += 1
        self.submitCalls += 1
        self.runOkCount += int(r_ok)
        self.submitOkCount += int(s_ok)
        return {"uid": str(uid), "pillar": pillar, "runOk": r_ok, "submitOk": s_ok, "providerCalled": False}

    def exportStore(self) -> dict[str, Any]:
        return {
            "records": copy.deepcopy(self.records),
            "deletionLedger": copy.deepcopy(self.deletionLedger),
            "optedOutUidHashes": sorted(self._uidHash(u) for u in self.optedOut),
            "assignmentCountRemaining": len(self.assignments),
            "aiDisabled": self.aiDisabled,
        }

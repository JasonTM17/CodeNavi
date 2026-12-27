"""TC-94 tests: pre-registration, ITT 60%, sample size, Newcombe CI, opt-out/erasure/drill.

Pure stdlib only; zero Docker/network and zero skipped tests.
"""

from __future__ import annotations

import copy
from fractions import Fraction
import json
import math
from pathlib import Path
import sys
import unittest

_TESTS = Path(__file__).resolve().parent
_SRC = _TESTS.parent / "src"
for _p in (str(_TESTS), str(_SRC)):
    if _p not in sys.path:
        sys.path.insert(0, str(_p))

from codenavi_tutor_index.pilot_protocol import (
    PILLARS,
    PROVENANCE_ILLUSTRATIVE,
    PROVENANCE_SYNTHETIC,
    PilotCohortModel,
    assignGroup,
    buildDefaultPilotProtocol,
    calculateTwoProportionSampleSize,
    canonicalSha256,
    computeIntentToTreat,
    computeSubjectDifferenceTable,
    decidePilotOpen,
    newcombeDifferenceCI,
    preRegisterPilot,
    verifyHoldoutExclusion,
    verifyPreRegistration,
    wilsonScoreInterval,
)


def _demo_pillar_data() -> dict:
    return {
        "algorithm": {
            "treatment": {"nAssigned": 120, "nDropout": 12, "nSolvedWithoutAi": 66},
            "control": {"nAssigned": 118, "nDropout": 10, "nSolvedWithoutAi": 47},
        },
        "sql": {
            "treatment": {"nAssigned": 100, "nDropout": 8, "nSolvedWithoutAi": 50},
            "control": {"nAssigned": 102, "nDropout": 11, "nSolvedWithoutAi": 46},
        },
        "patterns": {
            "treatment": {"nAssigned": 90, "nDropout": 9, "nSolvedWithoutAi": 40},
            "control": {"nAssigned": 91, "nDropout": 7, "nSolvedWithoutAi": 38},
        },
    }


class TestTc94IntentToTreatAndSampleSize(unittest.TestCase):
    def test_tc94_itt_20_3_12_exact_60_not_12_17_not_real_sample(self):
        itt = computeIntentToTreat(20, 3, 12)
        self.assertEqual(itt["rate"], 0.6)
        self.assertEqual(itt["ratePercent"], 60.0)
        self.assertEqual(Fraction(itt["rate"]).limit_denominator(), Fraction(3, 5))
        self.assertEqual(Fraction(itt["numerator"], itt["denominator"]), Fraction(3, 5))
        self.assertEqual(itt["denominator"], 20)
        self.assertEqual(itt["perProtocolDenominatorNotUsed"], 17)
        self.assertAlmostEqual(itt["perProtocolRateNotUsed"], 12 / 17, places=12)
        self.assertAlmostEqual(12 / 17, 0.7058823529411765, places=15)
        self.assertNotAlmostEqual(itt["rate"], 12 / 17, places=6)
        self.assertFalse(itt["isRealSampleSize"])
        self.assertEqual(itt["sampleSizeProvenance"], "illustrative-example-not-real-pilot")
        self.assertTrue(itt["perProtocolExcluded"])

    def test_tc94_itt_input_validation_errors(self):
        for args in [(0, 0, 0), (-1, 0, 0), (20, 21, 1), (20, 3, 18), (20, -1, 3), (20, 1, -2), (True, 1, 1), (20, 1.5, 2)]:
            with self.assertRaises(ValueError, msg=f"expected ValueError for {args}"):
                computeIntentToTreat(*args)
        # Boundary valid: all 20 dropout -> 0/20 = 0.
        z = computeIntentToTreat(20, 20, 0)
        self.assertEqual(z["rate"], 0.0)
        self.assertEqual(z["perProtocolDenominatorNotUsed"], 0)
        self.assertIsNone(z["perProtocolRateNotUsed"])

    def test_tc94_decide_pilot_open_keeps_closed_for_fixtures(self):
        itt = computeIntentToTreat(20, 3, 12)
        d = decidePilotOpen(itt, plannedSampleSizePerArm=10, minimumImprovement=0.05)
        self.assertEqual(d["decision"], "keep_closed")
        self.assertEqual(d["action"], "keep_closed")
        self.assertEqual(d["code"], "OPEN_NOT_ALLOWED")
        self.assertIn("INSUFFICIENT_REAL_SAMPLE_AND_NOT_STAGING", d["reasons"])
        self.assertFalse(d["productionOpenAllowed"])

        # Even flag spoofing on synthetic data cannot open pilot when gates are False.
        d2 = decidePilotOpen({**itt, "isRealSampleSize": False, "sampleSizeProvenance": PROVENANCE_SYNTHETIC}, isStagingVerified=False)
        self.assertEqual(d2["code"], "OPEN_NOT_ALLOWED")
        self.assertEqual(d2["decision"], "keep_closed")

    def test_tc94_sample_size_formula_values_and_monotonicity(self):
        mde_small = calculateTwoProportionSampleSize(0.40, 0.05, 0.05, 0.8)
        mde_mid = calculateTwoProportionSampleSize(0.40, 0.10, 0.05, 0.8)
        mde_large = calculateTwoProportionSampleSize(0.40, 0.20, 0.05, 0.8)
        self.assertLess(mde_large["plannedSampleSize"], mde_mid["plannedSampleSize"])
        self.assertLess(mde_mid["plannedSampleSize"], mde_small["plannedSampleSize"])
        self.assertEqual(mde_mid["total"], 2 * mde_mid["perGroup"])
        self.assertEqual(mde_mid["alpha"], 0.05)
        self.assertEqual(mde_mid["power"], 0.8)
        self.assertEqual(mde_mid["sidedness"], "two-sided")
        # More power -> larger sample.
        p90 = calculateTwoProportionSampleSize(0.40, 0.10, 0.05, 0.9)
        self.assertGreater(p90["plannedSampleSize"], mde_mid["plannedSampleSize"])
        for p_c, mde in [(0, 0.1), (1, 0.1), (0.4, 0), (0.95, 0.1), (0.4, 0.7)]:
            with self.assertRaises(ValueError):
                calculateTwoProportionSampleSize(p_c, mde)

    def test_tc94_pre_registration_hash_canonical_and_tamper_detection(self):
        raw = buildDefaultPilotProtocol(
            pControl=0.40,
            minimumImprovement=0.12,
            transferProblemIds=["transfer-p1", "transfer-p2"],
            searchCorpusIds=["lesson-p10", "lesson-p11"],
        )
        reg = preRegisterPilot(raw)
        self.assertEqual(reg["hash"], reg["preRegistrationHash"])
        self.assertEqual(len(reg["hash"]), 64)
        # Reordered JSON keys of the canonical registered protocol yield identical hash.
        proto = reg["protocol"]
        shuffled = dict(reversed(list(proto.items())))
        self.assertEqual(verifyPreRegistration(shuffled, reg["hash"])["code"], "OK")
        self.assertTrue(verifyPreRegistration(proto, reg["hash"])["valid"])
        self.assertTrue(verifyPreRegistration(reg)["valid"])

        for field, mutate in [
            ("primaryEndpoint", lambda v: "differentPrimaryEndpoint"),
            ("plannedSampleSize", lambda v: v + 50),
            ("stoppingRule", lambda v: {**v, "type": "unboundedPeeking"}),
        ]:
            tampered = copy.deepcopy(proto)
            tampered[field] = mutate(tampered[field])
            verdict = verifyPreRegistration(tampered, reg["hash"])
            self.assertFalse(verdict["valid"])
            self.assertEqual(verdict["code"], "PREREGISTRATION_TAMPERED")

    def test_tc94_prereg_rejects_holdout_overlap_and_alpha_spending_locked(self):
        overlap = buildDefaultPilotProtocol(transferProblemIds=["shared-p"], searchCorpusIds=["shared-p", "other"])
        with self.assertRaises(ValueError):
            preRegisterPilot(overlap)
        excl = verifyHoldoutExclusion(["t1", "t2"], ["c1", "c2"])
        self.assertTrue(excl["disjoint"] and excl["overlapCount"] == 0)

        bad_alpha = buildDefaultPilotProtocol()
        bad_alpha["alpha"] = 0.10
        with self.assertRaises(ValueError):
            preRegisterPilot(bad_alpha)
        bad_strat = buildDefaultPilotProtocol()
        bad_strat["stratification"]["pillars"] = ["algorithm"]
        with self.assertRaises(ValueError):
            preRegisterPilot(bad_strat)

        stop_rule = {"type": "alphaSpending", "maxInterimLooks": 1, "interimLooks": 1, "alphaByLook": [0.01, 0.049]}
        reg = preRegisterPilot(buildDefaultPilotProtocol(stoppingRule=stop_rule, transferProblemIds=["t1"], searchCorpusIds=["c1"]))
        self.assertTrue(verifyPreRegistration(reg)["valid"])
        reg["protocol"]["stoppingRule"]["alphaByLook"] = [0.04, 0.049]
        self.assertEqual(verifyPreRegistration(reg)["code"], "PREREGISTRATION_TAMPERED")


class TestTc94AssignmentAndIntervals(unittest.TestCase):
    def test_tc94_assign_group_deterministic_and_balanced_per_stratum(self):
        salt = "sha256:fixed-salt-test"
        u = "learner-stable-001"
        first = assignGroup(u, salt)
        for _ in range(50):
            self.assertEqual(assignGroup(u, salt), first)
        self.assertIn(first, ("treatment", "control"))

        levels = ("beginner", "intermediate", "advanced")
        total_t = total_n = 0
        for p in PILLARS:
            for lv in levels:
                t_count = 0
                n = 3000
                for i in range(n):
                    uid = f"{p}-{lv}-{i}"
                    self.assertEqual(assignGroup(uid, salt), assignGroup(uid, salt))
                    t_count += int(assignGroup(uid, salt) == "treatment")
                ratio = t_count / n
                self.assertLess(abs(ratio - 0.5), 0.05, f"stratum {p}/{lv} ratio {ratio}")
                total_t += t_count
                total_n += n
        self.assertLess(abs(total_t / total_n - 0.5), 0.05)

    def test_tc94_wilson_and_newcombe_ci_properties(self):
        # lo <= diff <= hi even at boundaries 0 and n.
        for x1, n1, x2, n2 in [(0, 50, 50, 50), (50, 50, 0, 50), (30, 100, 20, 100), (0, 10, 0, 10)]:
            ci = newcombeDifferenceCI(x1, n1, x2, n2)
            self.assertLessEqual(ci["lo"], ci["difference"])
            self.assertLessEqual(ci["difference"], ci["hi"])
            self.assertTrue(-1.0 <= ci["lo"] <= ci["hi"] <= 1.0)

        # Equal proportions -> CI contains 0.
        eq = newcombeDifferenceCI(25, 100, 25, 100)
        self.assertEqual(eq["difference"], 0.0)
        self.assertLess(eq["lo"], 0)
        self.assertGreater(eq["hi"], 0)

        # Width roughly halves (1/sqrt(4)) when n grows 4x at interior rates.
        ci1 = newcombeDifferenceCI(60, 200, 50, 200)
        ci4 = newcombeDifferenceCI(240, 800, 200, 800)
        ratio = ci4["ciWidth"] / ci1["ciWidth"]
        self.assertGreater(ratio, 0.43)
        self.assertLess(ratio, 0.57)
        l, u = wilsonScoreInterval(30, 100)
        self.assertLess(l, 0.30)
        self.assertGreater(u, 0.30)

    def test_tc94_subject_difference_table_itt_and_labels(self):
        table = computeSubjectDifferenceTable(_demo_pillar_data())
        self.assertEqual(table["evidenceLabel"], "synthetic-protocol-fixture")
        self.assertFalse(table["isRealPilotResult"])
        self.assertEqual(len(table["rows"]), 3)
        self.assertEqual(table["decision"]["code"], "OPEN_NOT_ALLOWED")
        for row in table["rows"]:
            t, c = row["treatmentItt"], row["controlItt"]
            self.assertEqual(row["rateTreatment"], t["nSolvedWithoutAi"] / t["nAssigned"])
            self.assertEqual(row["rateControl"], c["nSolvedWithoutAi"] / c["nAssigned"])
            self.assertAlmostEqual(row["rateDifference"], row["rateTreatment"] - row["rateControl"], places=15)
            self.assertLessEqual(row["ci95Low"], row["rateDifference"])
            self.assertLessEqual(row["rateDifference"], row["ci95High"])
            self.assertAlmostEqual(row["treatmentDropoutRate"], t["nDropout"] / t["nAssigned"], places=15)
            self.assertAlmostEqual(row["controlDropoutRate"], c["nDropout"] / c["nAssigned"], places=15)
            self.assertEqual(row["evidenceLabel"], "synthetic-protocol-fixture")
            self.assertTrue(row["denominatorsAreAssignedTotals"])


class TestTc94OptOutErasureAndDrill(unittest.TestCase):
    def _cohort(self, n: int = 60) -> tuple[PilotCohortModel, list[str]]:
        model = PilotCohortModel()
        uids = [f"learner-cohort-{i:03d}" for i in range(n)]
        for i, u in enumerate(uids):
            model.enroll(u, PILLARS[i % 4], ("beginner", "intermediate", "advanced")[i % 3])
        return model, uids

    def test_tc94_opt_out_immediately_switches_to_static_hint_mid_session(self):
        model, uids = self._cohort(60)
        treatment_uid = next(u for u in uids if model.assignments[u]["group"] == "treatment")
        before = model.serveTurn(treatment_uid)
        self.assertEqual(before["mode"], "ai_tutor")
        calls_before = model.aiProviderCalls
        out = model.optOut(treatment_uid)
        self.assertTrue(out["optedOut"] and out["effectiveImmediately"])
        for _ in range(5):
            after = model.serveTurn(treatment_uid)
            self.assertEqual(after["mode"], "static_hint")
            self.assertEqual(after["origin"], "author_fallback")
            self.assertFalse(after["providerCalled"])
        self.assertEqual(model.aiProviderCalls, calls_before)

    def test_tc94_request_deletion_removes_uid_records_and_hash_only_tombstone(self):
        model, uids = self._cohort(30)
        target = "USER-DELETE-ZZ9-UNIQUE"
        model.enroll(target, "algorithm", "beginner")
        for _ in range(4):
            model.serveTurn(target)
        model.optOut(target)
        model.serveTurn(target)
        raw_store_before = json.dumps(model.exportStore(), ensure_ascii=False)
        self.assertIn(target, raw_store_before)

        res = model.requestDeletion(target)
        self.assertTrue(res["deleted"] and res["tombstoneOnly"])
        self.assertGreater(res["removedRecordCount"], 0)
        exported = model.exportStore()
        self.assertFalse(any(r.get("uid") == target for r in exported["records"]))
        # Neither raw uid nor plaintext identifier appears anywhere in store/tombstones.
        self.assertNotIn(target, json.dumps(exported, ensure_ascii=False))
        for t in exported["deletionLedger"]:
            self.assertIn("uidHash", t)
            self.assertEqual(len(t["uidHash"]), 64)
            self.assertNotIn("uid", t)
        # Subsequent requests from erased subject never create fresh identifiable records.
        model.serveTurn(target)
        self.assertFalse(any(r.get("uid") == target for r in model.exportStore()["records"]))

    def test_tc94_disable_ai_mid_session_zero_provider_calls_after_cutoff_flow_continues(self):
        model, uids = self._cohort(80)
        for u in uids[:20]:
            model.serveTurn(u)
        calls_before = model.aiProviderCalls
        self.assertGreater(calls_before, 0)
        cut = model.disableAiMidSession("drill-provider-cut")
        self.assertTrue(cut["aiDisabled"])
        static_after = 0
        for i, u in enumerate(uids):
            for _ in range(3):
                out = model.serveTurn(u)
                self.assertEqual(out["mode"], "static_hint")
                self.assertFalse(out["providerCalled"])
                static_after += 1
            flow = model.runAndSubmitBaseline(u, PILLARS[i % 4])
            self.assertTrue(flow["runOk"] and flow["submitOk"])
        self.assertEqual(model.aiProviderCalls, calls_before, "0 AI provider calls after cutoff")
        self.assertEqual(static_after, 80 * 3)
        self.assertEqual(model.runOkCount, 80)
        self.assertEqual(model.submitOkCount, 80)

    def test_tc94_itt_denominator_keeps_original_assigned_after_dropout(self):
        # 20 assigned -> 3 opt-out/dropout, 12 solved without AI in no-AI check -> 60%.
        assigned_ids = [f"assigned-{i}" for i in range(20)]
        n_assigned_original = len(assigned_ids)
        dropout_ids = set(assigned_ids[:3])
        solved_ids = set(assigned_ids[3:15])  # 12 of remaining 17
        self.assertEqual(len(dropout_ids), 3)
        self.assertEqual(len(solved_ids), 12)
        itt = computeIntentToTreat(n_assigned_original, len(dropout_ids), len(solved_ids))
        self.assertEqual(itt["rate"], 0.6)
        self.assertNotAlmostEqual(itt["rate"], len(solved_ids) / (n_assigned_original - len(dropout_ids)), places=6)
        self.assertEqual(itt["sampleSizeProvenance"], PROVENANCE_ILLUSTRATIVE)


class TestTc94EvidenceFixture(unittest.TestCase):
    def test_deterministic_fixture_matches_live_prereg_and_itt(self):
        fx = json.loads((_TESTS.parent / "fixtures" / "tutor-ops-93-94-100-evidence.json").read_text(encoding="utf-8"))
        sec = fx["tc94"]
        self.assertEqual(sec["itt20Example"]["rate"], 0.6)
        self.assertEqual(sec["itt20Example"]["denominator"], 20)
        self.assertFalse(sec["itt20Example"]["isRealSampleSize"])
        reg = preRegisterPilot(sec["preRegistrationProtocol"])
        self.assertEqual(reg["hash"], sec["preRegistrationHash"])
        self.assertEqual(sec["decideOn20Example"]["code"], "OPEN_NOT_ALLOWED")
        sizes = [x["plannedSampleSize"] for x in sec["sampleSizeMonotonicMde"]]
        self.assertEqual(sizes, sorted(sizes))
        drill = sec["optOutDeletionMidSessionDrill"]
        self.assertEqual(drill["remainingVictimRecordsAfterDelete"], 0)
        self.assertEqual(drill["aiProviderCallsBeforeCut"], drill["aiProviderCallsAfterCutAnd40Turns"])


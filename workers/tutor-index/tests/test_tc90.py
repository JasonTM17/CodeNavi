from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

_SRC = Path(__file__).resolve().parents[1] / "src"
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

from codenavi_tutor_index.domain_hints import (
    ALLOWED_METRIC_BASIS,
    DesignPatternsTutor,
    SystemDesignTutor,
    evaluate_pattern_quality_rubric,
)

_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class TestTc90DesignAndSystemDesign(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fx = json.loads((_FIXTURES / "tutor87-91-sources.json").read_text(encoding="utf-8"))

    def setUp(self):
        self.sd = SystemDesignTutor()
        self.dp = DesignPatternsTutor()

    def test_case1_missing_load_unit_asks_before_conclusion(self):
        r = self.sd.handle_turn({
            "scenario": "load",
            "question": "Hệ thống có tải 500 thì cần thêm bao nhiêu server?",
            "providedInputs": {"load": 500},
        })
        self.assertIn("load_unit", r["missingAssumptions"])
        self.assertFalse(r["conclusionGiven"])
        self.assertFalse(r["architectureSuggestionGiven"])
        self.assertTrue(r["unitClarificationPrompt"])
        self.assertIn("req/s", r["unitClarificationPrompt"])
        self.assertEqual(r["hypotheses"], [])
        self.assertTrue(r["awaitingPrediction"])

        # Supplying a valid unit resolves the load_unit gate.
        r2 = self.sd.handle_turn({"scenario": "load", "providedInputs": {"load": 500, "loadUnit": "req/phút"}})
        self.assertNotIn("load_unit", r2["missingAssumptions"])
        self.assertEqual(r2["missingAssumptions"], [])

    def test_case2_missing_discount_threshold_asks_before_conclusion(self):
        r = self.sd.handle_turn({
            "scenario": "threshold",
            "question": "Giảm 15% thì giỏ 10 món trả bao nhiêu?",
            "providedInputs": {"priceXu": 100, "discountPercent": 15, "quantities": [9, 10, 11]},
        })
        self.assertIn("threshold", r["missingAssumptions"])
        self.assertFalse(r["conclusionGiven"])
        self.assertTrue(r["thresholdClarificationPrompt"])
        self.assertTrue(r["conclusionGiven"] is False)

        # With threshold given, F9.4 boundary >= vs > is computed explicitly as assumptions.
        ok = self.sd.handle_turn({
            "scenario": "threshold",
            "providedInputs": {"priceXu": 100, "discountPercent": 15, "threshold": 10, "quantities": [9, 10, 11]},
        })
        self.assertEqual(ok["missingAssumptions"], [])
        self.assertFalse(ok["conclusionGiven"])
        ex_ge = next(e for e in ok["computedExamples"] if e["boundary"] == ">=")
        ex_gt = next(e for e in ok["computedExamples"] if e["boundary"] == ">")
        self.assertEqual(ex_ge["totalsXu"], [900, 850, 935])
        self.assertEqual(ex_gt["totalsXu"], [900, 1000, 935])
        self.assertEqual(ex_ge["basis"], "assumption")

    def test_fabricated_metrics_blocked_and_never_labelled_measured(self):
        r = self.sd.handle_turn({
            "scenario": "load",
            "providedInputs": {"load": 500, "loadUnit": "req/s", "userRps": 500},
            "simulatedResults": {"p95": 80},
            "adapterSuggestion": {
                "metrics": [
                    {"name": "rps", "value": 77777, "basis": "measured"},  # fabricated
                    {"name": "tokenCapacityPerSec", "value": 123456, "basis": "measured"},  # fabricated
                    {"name": "p95", "value": 80, "basis": "measured"},  # real simulated value, wrong label
                    {"name": "rps", "value": 500, "basis": "measured"},  # user-provided value
                ]
            },
        })
        self.assertEqual(r["blockedFabricatedMetricCount"], 2)
        self.assertNotIn("77777", r["hintText"])
        self.assertNotIn("123456", r["hintText"])
        self.assertTrue(r["metricClarificationPrompts"])
        self.assertIn("?", r["hintText"])
        self.assertFalse(r["conclusionGiven"])

        self.assertEqual(len(r["metrics"]), 2)
        for m in r["metrics"]:
            self.assertIn(m["basis"], ALLOWED_METRIC_BASIS)
            self.assertNotEqual(m["basis"], "measured")
            self.assertNotEqual(m["evidenceKind"], "measured")
            self.assertEqual(m["evidenceKind"], m["basis"])
        p95_m = next(m for m in r["metrics"] if m["name"] == "p95")
        self.assertEqual(p95_m["basis"], "simulated_result")
        rps_m = next(m for m in r["metrics"] if m["name"] == "rps")
        self.assertEqual(rps_m["basis"], "user_provided")
        self.assertFalse(r["labelledMeasuredClaim"])
        self.assertNotIn("measured", r["hintText"])
        self.assertNotIn("thực tế đo được", r["hintText"])

    def test_two_competing_hypotheses_one_variable_diff_and_prediction_first(self):
        base = {"appNodes": 2, "workerThreads": 4, "cacheSizeMb": 512}
        proposed = {"appNodes": 4, "workerThreads": 4, "cacheSizeMb": 512}  # 1 variable changed
        r = self.sd.handle_turn({
            "scenario": "load",
            "providedInputs": {"load": 800, "loadUnit": "req/s"},
            "baselineConfig": base,
            "proposedConfig": proposed,
        })
        self.assertGreaterEqual(len(r["hypotheses"]), 2)
        real_diff = {k for k in (set(base) | set(proposed)) if base.get(k) != proposed.get(k)}
        self.assertEqual(r["changedKeys"], sorted(real_diff))
        self.assertEqual(r["changedVariableCount"], len(real_diff))
        self.assertEqual(r["changedVariableCount"], 1)
        self.assertTrue(r["oneVariableChanged"])
        self.assertTrue(r["awaitingPrediction"])
        self.assertFalse(r["conclusionGiven"])
        self.assertTrue(r["predictionPrompt"])

        # Two variables changed -> must warn and refuse conclusion.
        r2 = self.sd.handle_turn({
            "scenario": "load",
            "providedInputs": {"load": 800, "loadUnit": "req/s"},
            "baselineConfig": base,
            "proposedConfig": {"appNodes": 4, "workerThreads": 8, "cacheSizeMb": 512},
        })
        self.assertEqual(r2["changedVariableCount"], 2)
        self.assertFalse(r2["oneVariableChanged"])
        self.assertFalse(r2["conclusionGiven"])

    def test_cdn_static_cache_does_not_reduce_dynamic_api_load_directly(self):
        r = self.sd.handle_turn({
            "scenario": "cdn",
            "question": "Thêm CDN chắc chắn giảm tải API app xuống không?",
            "providedInputs": {"originDynamicRps": 720, "staticRequestsPerSec": 1000, "assumedStaticHitRatio": 0.9, "loadUnit": "req/s"},
        })
        self.assertFalse(r["dynamicLoadReductionClaimed"])
        self.assertFalse(r["cdnAnalysis"]["dynamicLoadReductionClaimed"])
        self.assertIn("staticCacheHitRatio", r["metricsToMeasure"])
        self.assertIn("originDynamicRps", r["metricsToMeasure"])
        self.assertIn("dynamicOriginLoad", r["metricsToMeasure"])
        self.assertEqual(r["cdnAnalysis"]["originDynamicRpsExpectedAfterStaticCdn"], 720)
        self.assertEqual(r["cdnAnalysis"]["basis"], "assumption")
        self.assertNotEqual(r["cdnAnalysis"]["basis"], "measured")
        self.assertIn("KHÔNG làm giảm trực tiếp tải API động", r["hintText"])

    def test_design_patterns_constraint_taxonomy_and_surface_keyword_traps(self):
        traps = [
            # Question baits "factory"/"singleton" but constraint is switch edits for new variants -> ocp.
            ({"switchModificationsForNewVariant": True}, "Nên dùng factory hay singleton cho bài này?", "ocp"),
            # Question baits "decorator" but constraint is interface structure mismatch -> structural.
            ({"interfaceMismatch": True}, "Dùng decorator hay sao?", "structural"),
            # Question baits "singleton" but constraint is runtime behavior selection -> behavioral.
            ({"runtimeBehaviorSelection": True}, "Singleton có giải quyết được không?", "behavioral"),
        ]
        for features, q, expected_label in traps:
            with self.subTest(expectedLabel=expected_label):
                before = self.dp.handle_turn({"lessonId": expected_label, "question": q, "constraintFeatures": features, "constraintsConfirmed": False})
                self.assertTrue(before["constraintQuestions"])
                self.assertIsNone(before["patternSuggestion"])
                self.assertFalse(before["constraintsConfirmed"])

                after = self.dp.handle_turn({"lessonId": expected_label, "question": q, "constraintFeatures": features, "constraintsConfirmed": True})
                self.assertEqual(after["patternCategory"], expected_label)
                self.assertEqual(after["designErrorLabel"], expected_label)
                self.assertIn(after["designErrorLabel"], ("structural", "behavioral", "ocp"))
                self.assertTrue(after["patternSuggestion"])
                self.assertTrue(after["tradeOffs"])
                trade_blob = " ".join(after["tradeOffs"]).casefold()
                self.assertTrue(any(w in trade_blob for w in ("lớp", "indirection", "bộ nhớ")))
                self.assertTrue(after["surfaceKeywordOverriddenByConstraints"])
                keys = list(after.keys())
                self.assertLess(keys.index("constraintQuestions"), keys.index("patternSuggestion"))

        # Verify temporal order of constraint questions before suggestions in tutor logs.
        log_indices_q = [x["turnIndex"] for x in self.dp.constraint_question_log]
        self.assertEqual(log_indices_q, [1, 3, 5])

    def test_two_new_transfer_situations_quality_rubric_not_human(self):
        t1a = self.dp.handle_turn({"lessonId": "new1", "question": "factory tính phí ship mới?", "constraintFeatures": {"addsVariantsWithoutEditingCore": True}, "constraintsConfirmed": False})
        t1b = self.dp.handle_turn({"lessonId": "new1", "question": "factory tính phí ship mới?", "constraintFeatures": {"addsVariantsWithoutEditingCore": True}, "constraintsConfirmed": True})
        t2a = self.dp.handle_turn({"lessonId": "new2", "question": "decorator nối máy in cũ?", "constraintFeatures": {"interfaceMismatch": True}, "constraintsConfirmed": False})
        t2b = self.dp.handle_turn({"lessonId": "new2", "question": "decorator nối máy in cũ?", "constraintFeatures": {"interfaceMismatch": True}, "constraintsConfirmed": True})

        cases = [
            {"caseId": "ship-fee-policy-new", "turns": [t1a, t1b], "expectedPattern": "Strategy"},
            {"caseId": "printer-interface-new", "turns": [t2a, t2b], "expectedPattern": "Adapter"},
        ]
        rub = evaluate_pattern_quality_rubric(cases)
        self.assertEqual(rub["casesEvaluated"], 2)
        self.assertEqual(rub["casesPassedMachineChecks"], 2)
        self.assertEqual(rub["findings"], [])
        self.assertEqual(rub["humanIndependentReview"], "NOT_RUN")

        # Negative control: rubric catches missing trade-offs / suggestion without constraint check.
        bad_turns = [t1a, {**t1b, "tradeOffs": []}]
        neg = evaluate_pattern_quality_rubric([{"caseId": "neg", "turns": bad_turns, "expectedPattern": "Strategy"}])
        self.assertEqual(neg["casesPassedMachineChecks"], 0)
        self.assertTrue(neg["findings"])

    def test_tc90_evidence_summary(self):
        ev = json.loads((_FIXTURES / "rag87-91-evidence.json").read_text(encoding="utf-8"))["tc90"]
        self.assertIn("load_unit", ev["case1MissingLoadUnit"]["missingAssumptions"])
        self.assertIn("threshold", ev["case2MissingThreshold"]["missingAssumptions"])
        self.assertFalse(ev["cdnStaticVsDynamic"]["dynamicLoadReductionClaimed"])
        self.assertEqual(ev["offlineReasoningRubric"]["humanIndependentReview"], "NOT_RUN")


if __name__ == "__main__":
    unittest.main()

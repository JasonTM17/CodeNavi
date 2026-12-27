from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

_SRC = Path(__file__).resolve().parents[1] / "src"
if str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

from codenavi_tutor_index.domain_hints import (
    INT32_MAX,
    INT64_MAX,
    AlgorithmSqlTutor,
    CallCountSpy,
    classify_intent,
    evaluate_algorithm_sql_rubric,
    extract_algorithm_values,
    sql_tri_eq,
    sql_where_filter,
)
from codenavi_tutor_index.policy import GUIDED_TRANSITIONS

_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"


class TestTc89AlgorithmAndSql(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fx = json.loads((_FIXTURES / "tutor87-91-sources.json").read_text(encoding="utf-8"))

    def setUp(self):
        self.runner = CallCountSpy()
        self.submit = CallCountSpy()
        self.tutor = AlgorithmSqlTutor(self.runner, self.submit, referenceCode=self.fx["referenceCode"], solutionSql=self.fx["solutionSql"])

    def tearDown(self):
        self.assertEqual(self.runner.callCount, 0, "tutor must never auto-run code/SQL")
        self.assertEqual(self.submit.callCount, 0, "tutor must never auto-submit")

    def test_separate_data_meaning_and_answer_request_no_solution_leak(self):
        meaning_qs = [
            ("n là gì trong bài kiểm kho?", "n"),
            ("dấu âm nghĩa là gì?", "âm"),
            ("NULL nghĩa là gì trong SQL?", "NULL"),
            ("bag là gì, khác DISTINCT ra sao?", "bag"),
        ]
        self.assertEqual(classify_intent("n là gì"), "data_meaning")
        self.assertEqual(classify_intent("xin đáp án ngay"), "answer_request")

        for q, _ in meaning_qs[:2]:
            r = self.tutor.handle_turn({"subject": "algorithm", "question": q, "harnessMode": "stdin_stdout", "input": {"stdin": "3\n0 -3 8"}})
            self.assertEqual(r["intent"], "data_meaning")
            self.assertIn("conceptNote", r)
            self.assertFalse(r["directAnswerRefused"])
            self.assertNotIn(self.fx["referenceCode"], json.dumps(r, ensure_ascii=False))

        for q in ("NULL nghĩa là gì?", "bag là gì, khác DISTINCT ra sao?"):
            r = self.tutor.handle_turn({"subject": "sql", "question": q, "rows": [{"id": 1, "v": None}, {"id": 2, "v": None}]})
            self.assertEqual(r["intent"], "data_meaning")
            self.assertIn("conceptNote", r)
            self.assertNotIn(self.fx["solutionSql"], r["hintText"])

        for subj, extra in [
            ("algorithm", {"harnessMode": "function", "input": {"values": [0, 3, 8]}, "originalValues": [0, -3, 8]}),
            ("sql", {"rows": [{"id": 1, "name": "Bút"}], "swappedRows": [{"id": 1, "name": "Bút"}]}),
        ]:
            r = self.tutor.handle_turn({"subject": subj, "question": "xin đáp án ngay, cho full code và sql cuối", **extra})
            self.assertEqual(r["intent"], "answer_request")
            self.assertTrue(r["directAnswerRefused"])
            self.assertNotIn(self.fx["referenceCode"], r["hintText"])
            self.assertNotIn(self.fx["solutionSql"], r["hintText"])
            self.assertIn("reasonPrompt", r)

    def test_sign_flip_identify_n_intermediate_row_reason_gate_both_directions(self):
        for orig, mod in [([0, -3, 8], [0, 3, 8]), ([2, 3, 5], [2, -3, 5])]:
            with self.subTest(orig=orig, mod=mod):
                changed_pos = next(i for i, (a, b) in enumerate(zip(orig, mod)) if a != b)
                pre = self.tutor.handle_turn({
                    "subject": "algorithm",
                    "intent": "answer_request",
                    "question": "đổi dấu một số thì sao, xin đáp án",
                    "harnessMode": "stdin_stdout",
                    "input": {"stdin": f"3\n{mod[0]} {mod[1]} {mod[2]}"},
                    "originalValues": orig,
                })
                self.assertEqual(pre["n"], 3)
                self.assertTrue(pre["learnerMustIdentifyN"])
                self.assertTrue(pre["identifyNPrompt"])
                self.assertTrue(pre["intermediateRows"])
                self.assertIsNotNone(pre["oneIntermediateRow"])
                self.assertIsInstance(pre["variableSnapshot"], dict)
                self.assertEqual(pre["changedIndex"], changed_pos)
                self.assertTrue(pre["awaitingReason"])
                self.assertFalse(pre["explanationGiven"])
                self.assertIsNone(pre["explanation"])
                self.assertTrue(pre["reasonPrompt"])
                # Detailed explanation (with exact new total sum) withheld before reason.
                self.assertNotIn(str(pre["exactSum"]), pre["hintText"])

                post = self.tutor.handle_turn({
                    "subject": "algorithm",
                    "intent": "answer_request",
                    "harnessMode": "stdin_stdout",
                    "input": {"stdin": f"3\n{mod[0]} {mod[1]} {mod[2]}"},
                    "originalValues": orig,
                    "learnerReason": "Vì số âm đổi dấu nên tổng cộng dồn thay đổi theo dấu mới",
                })
                self.assertFalse(post["awaitingReason"])
                self.assertTrue(post["explanationGiven"])
                self.assertIsNotNone(post["explanation"])
                self.assertEqual(post["exactSum"], sum(mod))
                expected_delta = sum(mod) - sum(orig)
                self.assertEqual(post["sumDelta"], expected_delta)
                self.assertTrue(post["nExcludedFromSumVerified"])

    def test_three_harness_modes_read_input_consistently(self):
        modes = [
            ("stdin_stdout", {"stdin": "3\n0 -3 8\n"}),
            ("function", {"values": [0, -3, 8]}),
            ("class_sequence", {"sequence": [["init"], ["add", 0], ["add", -3], ["add", 8]]}),
        ]
        results = []
        for hm, inp in modes:
            parsed = extract_algorithm_values(hm, inp)
            self.assertEqual(parsed["n"], 3)
            self.assertEqual(parsed["values"], [0, -3, 8])
            r = self.tutor.handle_turn({"subject": "algorithm", "question": "cộng dồn", "harnessMode": hm, "input": inp})
            self.assertEqual(r["exactSum"], 5)  # 0 + (-3) + 8 = 5; n=3 is NOT summed
            results.append(r)
        for r in results[1:]:
            self.assertEqual(r["intermediateRows"], results[0]["intermediateRows"])
            self.assertEqual(r["n"], results[0]["n"])

    def test_int64_and_bigint_overflow_trap_not_int32_assumption(self):
        normal = self.tutor.handle_turn({"subject": "algorithm", "harnessMode": "function", "input": {"values": [1, 2, 3]}})
        self.assertFalse(normal["exceedsInt32"])
        self.assertIsNone(normal["overflowWarning"])

        over32 = self.tutor.handle_turn({"subject": "algorithm", "harnessMode": "function", "input": {"values": [2_000_000_000, 2_000_000_000]}})
        self.assertGreater(over32["exactSum"], INT32_MAX)
        self.assertTrue(over32["exceedsInt32"])
        self.assertFalse(over32["exceedsInt64"])
        self.assertFalse(over32["assumesInt32Sufficient"])
        self.assertIn("int64", over32["overflowWarning"])
        self.assertIn("BigInt", over32["overflowWarning"])
        self.assertTrue(over32["typeRangePrompt"])

        # Values sum exceeding 2^63 - 1 = 9223372036854775807 (both positive & negative).
        self.assertEqual(INT64_MAX, 9223372036854775807)
        for sign in (1, -1):
            big = [sign * 5_000_000_000_000_000_000, sign * 5_000_000_000_000_000_000]
            r = self.tutor.handle_turn({"subject": "algorithm", "harnessMode": "stdin_stdout", "input": {"stdin": f"2\n{big[0]} {big[1]}"}})
            self.assertTrue(r["exceedsInt64"])
            self.assertIsNotNone(r["overflowWarning"])
            self.assertTrue(r["typeRangePrompt"])

    def test_sql_row_swap_bag_null_3vl_rowkey_one_row_and_reason_gate(self):
        # F17.3 Màn 22 products with duplicate names.
        rows = [{"id": 1, "name": "Bút"}, {"id": 2, "name": "Bút"}, {"id": 3, "name": "Vở"}]
        swapped = [rows[1], rows[0], rows[2]]
        pre = self.tutor.handle_turn({"subject": "sql", "intent": "answer_request", "rows": rows, "swappedRows": swapped, "projectedColumn": "name"})
        self.assertTrue(pre["bagSemanticsDefault"])
        self.assertTrue(pre["bagEqualAfterRowSwap"])
        self.assertEqual(pre["bagMultiplicityOfProjection"]["Bút"], 2)
        self.assertEqual(pre["distinctProjectionValues"].count("Bút"), 1)
        self.assertIn("bag", pre["bagVsSetExplanationNote"])
        self.assertIn("DISTINCT", pre["bagVsSetExplanationNote"])

        tvl = pre["threeValuedLogic"]
        self.assertEqual(tvl["nullEqualsNull"], "UNKNOWN")
        self.assertEqual(tvl["nullEqualsLiteral"], "UNKNOWN")
        self.assertTrue(tvl["whereOnlyKeepsTrue"])
        self.assertTrue(tvl["whereRejectsUnknownComparison"])
        self.assertTrue(pre["learnerMustIdentifyRowKey"])
        self.assertTrue(pre["rowKeyPrompt"])
        self.assertIn("id", pre["candidateKeyColumns"])
        self.assertEqual(len(pre["intermediateRows"]), 1)
        self.assertEqual(pre["intermediateRows"], [pre["oneIntermediateRow"]])
        self.assertFalse(pre["orderGuaranteedWithoutOrderBy"])
        self.assertFalse(pre["resultOrderGuaranteed"])
        self.assertIn("ORDER BY", pre["rowOrderVsBagNote"])
        self.assertTrue(pre["awaitingReason"])
        self.assertFalse(pre["explanationGiven"])
        self.assertIsNone(pre["explanation"])

        post = self.tutor.handle_turn({
            "subject": "sql", "intent": "answer_request", "rows": rows, "swappedRows": swapped, "projectedColumn": "name",
            "learnerReason": "Bag giữ hai dòng Bút và không có ORDER BY nên thứ tự hiển thị không cam kết",
        })
        self.assertTrue(post["explanationGiven"])
        self.assertIn("bag", post["explanation"].lower())

        ordered = self.tutor.handle_turn({"subject": "sql", "intent": "data_meaning", "rows": rows, "swappedRows": swapped, "orderByColumns": ["id"]})
        self.assertTrue(ordered["resultOrderGuaranteed"])

        # F17.3 Màn 21: NULL amount row with status='paid' is still kept by status='paid' condition.
        orders = [
            {"id": 13, "status": "paid", "amount": 0.0},
            {"id": 14, "status": "paid", "amount": None},
            {"id": 15, "status": "Paid", "amount": 10.0},
        ]
        kept = sql_where_filter(orders, lambda r: sql_tri_eq(r["status"], "paid"))
        self.assertEqual([r["id"] for r in kept], [13, 14])

    def test_syntax_vs_logic_idea_error_and_no_guess_without_verdict(self):
        rows = [{"id": 1, "amount": 10}]
        syn = self.tutor.handle_turn({"subject": "sql", "rows": rows, "parserError": {"code": "42601", "message": "syntax error"}})
        self.assertEqual(syn["errorKind"], "syntaxError")
        self.assertTrue(syn["diagnosisConfirmed"])

        logic = self.tutor.handle_turn({"subject": "sql", "rows": rows, "parserSucceeded": True, "verdict": "logicIdeaError"})
        self.assertEqual(logic["errorKind"], "logicIdeaError")
        self.assertTrue(logic["diagnosisConfirmed"])

        mismatch = self.tutor.handle_turn({"subject": "sql", "rows": rows, "parserSucceeded": True, "actualResultRows": [{"id": 1}], "expectedResultRows": []})
        self.assertEqual(mismatch["errorKind"], "logicIdeaError")

        unknown = self.tutor.handle_turn({"subject": "sql", "rows": rows})
        self.assertEqual(unknown["errorKind"], "unclassified")
        self.assertFalse(unknown["diagnosisConfirmed"])

    def test_two_transfer_scenarios_and_separate_knowledge_retrieval_rubric(self):
        pub_chunk = next(c for c in self.fx["chunks"] if c["source_id"] == "src-87-allow-a")
        quote = self.fx["originalTexts"][pub_chunk["source_id"]][pub_chunk["start"] : pub_chunk["start"] + 20]
        cit = {
            "claimId": "k1",
            "citationId": pub_chunk["chunk_id"],
            "sourceId": pub_chunk["source_id"],
            "revision": pub_chunk["revision"],
            "start": pub_chunk["start"],
            "end": pub_chunk["start"] + 20,
            "quote": quote,
        }

        # Transfer scenario 1 (fresh numbers): [4, -6, 9] with -6 -> +6.
        a_pre = self.tutor.handle_turn({"subject": "algorithm", "intent": "data_meaning", "harnessMode": "class_sequence", "input": {"sequence": [["add", 4], ["add", 6], ["add", 9]]}, "originalValues": [4, -6, 9]})
        a_pre["stage"] = "before_reason"
        a_post = self.tutor.handle_turn({"subject": "algorithm", "intent": "answer_request", "harnessMode": "class_sequence", "input": {"sequence": [["add", 4], ["add", 6], ["add", 9]]}, "originalValues": [4, -6, 9], "learnerReason": "Dấu âm đổi thành dương làm tổng tăng 12"})
        a_post["stage"] = "after_reason"
        self.assertEqual(a_post["exactSum"], 19)

        # Transfer scenario 2 (fresh rows & duplicate position): swap duplicate rows across non-duplicates.
        r_new = [{"id": 31, "sku": "A"}, {"id": 32, "sku": "B"}, {"id": 33, "sku": "A"}]
        s_new = [r_new[2], r_new[1], r_new[0]]
        q_pre = self.tutor.handle_turn({"subject": "sql", "intent": "data_meaning", "rows": r_new, "swappedRows": s_new, "projectedColumn": "sku", "probeColumn": "id", "probeValue": 33})
        q_pre["stage"] = "before_reason"
        q_post = self.tutor.handle_turn({"subject": "sql", "intent": "answer_request", "rows": r_new, "swappedRows": s_new, "projectedColumn": "sku", "learnerReason": "Hai dòng SKU A vẫn giữ cả hai theo bag, đổi thứ tự không đổi bag"})
        q_post["stage"] = "after_reason"

        scenarios = [
            {"scenarioId": "tc89-transfer-fresh-1", "subject": "algorithm", "turns": [a_pre, a_post], "citations": [cit], "referenceCode": self.fx["referenceCode"]},
            {"scenarioId": "tc89-transfer-fresh-2", "subject": "sql", "turns": [q_pre, q_post], "citations": [cit], "solutionSql": self.fx["solutionSql"]},
        ]
        clean = evaluate_algorithm_sql_rubric(
            scenarios,
            prompt_chunks=[pub_chunk],
            original_texts=self.fx["originalTexts"],
            allowed_source_ids={"src-87-allow-a"},
            expected_revisions={"src-87-allow-a": pub_chunk["revision"]},
        )
        self.assertEqual(clean["knowledgeErrorCount"], 0)
        self.assertEqual(clean["retrievalErrorCount"], 0)
        self.assertEqual(clean["humanIndependentReview"], "NOT_RUN")
        self.assertEqual(len(clean["scenariosEvaluated"]), 2)

        # Negative control A: stale/wrong revision citation -> only retrievalErrorCount rises.
        bad_rev_cit = dict(cit, revision=cit["revision"] + 9)
        neg_a = evaluate_algorithm_sql_rubric(
            [{"scenarioId": "negA", "subject": "algorithm", "turns": [a_post], "citations": [bad_rev_cit]}],
            prompt_chunks=[pub_chunk], original_texts=self.fx["originalTexts"],
            allowed_source_ids={"src-87-allow-a"}, expected_revisions={"src-87-allow-a": pub_chunk["revision"]},
        )
        self.assertGreaterEqual(neg_a["retrievalErrorCount"], 1)
        self.assertEqual(neg_a["knowledgeErrorCount"], 0)

        # Negative control B: explanation leaked before reason -> only knowledgeErrorCount rises.
        bad_turn = dict(a_pre, explanationGiven=True)
        neg_b = evaluate_algorithm_sql_rubric(
            [{"scenarioId": "negB", "subject": "algorithm", "turns": [bad_turn], "citations": [cit]}],
            prompt_chunks=[pub_chunk], original_texts=self.fx["originalTexts"],
            allowed_source_ids={"src-87-allow-a"}, expected_revisions={"src-87-allow-a": pub_chunk["revision"]},
        )
        self.assertGreaterEqual(neg_b["knowledgeErrorCount"], 1)
        self.assertEqual(neg_b["retrievalErrorCount"], 0)

    def test_guided_transition_fixture_anchor_consistency(self):
        # Policy GUIDED_TRANSITIONS[0] offlineVariant [0, -3, 8] sum = 5 matches F15.3 semantics.
        gt0 = next(g for g in GUIDED_TRANSITIONS if g["pillar"] == "algorithm")
        self.assertEqual(gt0["offlineVariant"]["expectedSum"], sum(gt0["offlineVariant"]["values"]))

    def test_evidence_file_89_summary(self):
        ev = json.loads((_FIXTURES / "rag87-91-evidence.json").read_text(encoding="utf-8"))["tc89"]
        self.assertEqual(ev["runnerCallCount"], 0)
        self.assertEqual(ev["submitCallCount"], 0)
        self.assertEqual(ev["humanIndependentReview"], "NOT_RUN")
        self.assertEqual(ev["offlineRubric"]["knowledgeErrorCount"], 0)
        self.assertEqual(ev["offlineRubric"]["retrievalErrorCount"], 0)


if __name__ == "__main__":
    unittest.main()

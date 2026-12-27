from __future__ import annotations

import hashlib
import hmac
import sys
import unittest
from pathlib import Path

_TESTS = str(Path(__file__).resolve().parent)
if _TESTS not in sys.path:
    sys.path.insert(0, _TESTS)
_SRC = str(Path(__file__).resolve().parents[1] / "src")
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

import pg_harness
from codenavi_tutor_index.citations import verify_response_citations
from codenavi_tutor_index.chunking import split_document
from codenavi_tutor_index.policy import (
    DATA_HANDLING_POLICY,
    GUIDED_TRANSITIONS,
    MODE_MAX_HINT_TIER,
    POLICY_VERSION,
    REQUIRED_DIMENSIONS,
    SYNTHETIC_SIGNING_KEY,
    ModelAdapterSpy,
    PermissionServiceError,
    TutorRequestPipeline,
    build_matrix,
    evaluate_policy,
)


class PolicyTc82Tests(unittest.TestCase):
    def _make_env(self, state, original_text, prompt_source_chunk):
        def perm():
            if state.get("raiseError"):
                raise PermissionServiceError("permission service outage")
            return dict(state["ctx"])

        def retrieve(_ctx):
            return [prompt_source_chunk]

        def tombstone_ok(_ch):
            return True

        def cite_ver(response, prompt_chunks):
            return verify_response_citations(response, prompt_chunks, {prompt_source_chunk["source_id"]: original_text})

        return perm, retrieve, tombstone_ok, cite_ver

    def test_24_cell_matrix_all_decided_and_signed_and_zero_model_calls_on_denied(self):
        matrix = build_matrix()
        cells = matrix["matrix"]
        self.assertEqual(len(cells), 24)
        combos = {(c["role"], c["mode"], c["publishState"]) for c in cells}
        self.assertEqual(len(combos), 24)
        self.assertEqual(matrix["signedByRole"], "content-owner")
        self.assertEqual(matrix["privacyOwnerRole"], "privacy-owner")
        self.assertEqual(matrix["signatureAlgorithm"], "HMAC-SHA256-test-key")
        self.assertTrue(matrix["syntheticTestSignature"])
        self.assertEqual(matrix["humanOwnerSignoff"], "PENDING_OWNER_SIGNOFF")

        payload = {k: matrix[k] for k in ("policyVersion", "mapping", "matrix", "dataHandling")}
        canonical = __import__("json").dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.assertEqual(hashlib.sha256(canonical).hexdigest(), matrix["canonicalSha256"])
        self.assertEqual(hmac.new(SYNTHETIC_SIGNING_KEY, canonical, hashlib.sha256).hexdigest(), matrix["signatureHmacSha256"])

        orig = "Gợi ý bước đầu kiểm tra tổng tạm từng số."
        ch = split_document(orig, source_id="pol-src-1")[0]
        def responder(_req, chunks):
            return {"status": "hint", "claims": [{"claimId": "c1", "mainClaim": True, "citationId": chunks[0]["chunk_id"], "start": ch["start"], "end": ch["end"], "quote": orig[ch["start"]:ch["end"]], "supportingText": orig[ch["start"]:ch["end"]]}]}

        allowed_n = denied_n = 0
        model_calls_on_denied = 0
        model_calls_on_allowed = 0
        cell_results = []
        for c in cells:
            ctx = dict(c["context"])
            ctx.update({"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "hidden": False})
            spy = ModelAdapterSpy(responder)
            perm, retrieve, tomb_ok, cite_v = self._make_env({"ctx": ctx}, orig, ch)
            pipe = TutorRequestPipeline(perm, retrieve, spy, tombstone_checker=tomb_ok, citation_verifier=cite_v)
            out = pipe.run({"requestId": f"r-{len(cell_results)}", "question": "hint?"}, publish_state=c["publishState"])
            self.assertEqual(c["decision"], ctx_dec := evaluate_policy(c["context"], c["publishState"])["decision"])
            self.assertEqual(ctx_dec, c["decision"])
            if c["decision"] == "ALLOW":
                allowed_n += 1
                model_calls_on_allowed += len(spy.calls)
                self.assertTrue(out["contentEmitted"])
            else:
                denied_n += 1
                model_calls_on_denied += len(spy.calls)
                self.assertFalse(out["contentEmitted"])
                self.assertIsNone(out["body"])
            cell_results.append({"role": c["role"], "mode": c["mode"], "publishState": c["publishState"], "decision": c["decision"], "maxHintTier": c["maxHintTier"], "reason": c["reason"], "modelCalls": len(spy.calls)})

        self.assertEqual(len(cell_results), 24)
        self.assertEqual(allowed_n, 10)
        self.assertEqual(denied_n, 14)
        self.assertEqual(model_calls_on_denied, 0)
        self.assertEqual(model_calls_on_allowed, 10)

        pg_harness.record_section("tc-82-policy-results.json", "tc82", {
            "cellCount": 24,
            "allowedCells": allowed_n,
            "deniedCells": denied_n,
            "modelCallsOnForbiddenCells": model_calls_on_denied,
            "modelCallsOnAllowedCells": model_calls_on_allowed,
            "cells": cell_results,
            "policyVersion": POLICY_VERSION,
            "canonicalSha256": matrix["canonicalSha256"],
            "signatureHmacSha256": matrix["signatureHmacSha256"],
            "signatureAlgorithm": matrix["signatureAlgorithm"],
            "signedByRole": matrix["signedByRole"],
            "privacyOwnerRole": matrix["privacyOwnerRole"],
            "humanOwnerSignoff": "PENDING_OWNER_SIGNOFF",
            "mapping": matrix["mapping"],
            "maxHintTierByMode": MODE_MAX_HINT_TIER,
        })

    def test_missing_any_of_six_dimensions_and_permission_errors_deny(self):
        base_ctx = {"role": "student", "mode": "learn", "contestActive": False, "levelUnlocked": True, "hintCapTier": 4, "consentState": "granted"}
        cases = 0
        missing_results = []
        for dim in REQUIRED_DIMENSIONS:
            ctx = dict(base_ctx)
            del ctx[dim]
            d = evaluate_policy(ctx)
            self.assertFalse(d["allowed"])
            self.assertEqual(d["reason"], "missing-context-dimension")
            self.assertEqual(d["missingDimensions"], [dim])
            cases += 1
            missing_results.append({"case": f"missing-key-{dim}", "decision": d["decision"], "reason": d["reason"]})

            ctx_none = dict(base_ctx)
            ctx_none[dim] = None
            d2 = evaluate_policy(ctx_none)
            self.assertFalse(d2["allowed"])
            cases += 1
            missing_results.append({"case": f"none-value-{dim}", "decision": d2["decision"], "reason": d2["reason"]})

        for bad_key, bad_val in (("mode", "unknown-mode"), ("role", "superuser"), ("hintCapTier", 0), ("consentState", "maybe"), ("contestActive", "yes")):
            ctx = dict(base_ctx, **{bad_key: bad_val})
            d = evaluate_policy(ctx)
            self.assertFalse(d["allowed"])
            cases += 1
            missing_results.append({"case": f"invalid-{bad_key}", "decision": d["decision"], "reason": d["reason"]})

        d_service = evaluate_policy(base_ctx, permission_service=lambda: (_ for _ in ()).throw(PermissionServiceError("down")))
        self.assertFalse(d_service["allowed"])
        self.assertEqual(d_service["reason"], "permission-service-error")
        cases += 1

        # Pipeline level: permission service error -> 0 model calls, 0 content emitted.
        orig = "Nội dung nguồn hợp lệ."
        ch = split_document(orig, source_id="pol-src-err")[0]
        spy = ModelAdapterSpy()
        pipe = TutorRequestPipeline(lambda: (_ for _ in ()).throw(PermissionServiceError("down")), lambda _c: [ch], spy)
        out = pipe.run({"requestId": "err-1"})
        self.assertFalse(out["contentEmitted"])
        self.assertEqual(len(spy.calls), 0)
        cases += 1

        pg_harness.record_section("tc-82-policy-results.json", "failClosedDimensions", {
            "casesTested": cases,
            "details": missing_results,
            "allDenied": True,
            "modelCallsDuringErrors": len(spy.calls),
        })

    def test_hint_caps_contest_consent_and_publish_rules(self):
        base = {"role": "student", "mode": "learn", "contestActive": False, "levelUnlocked": True, "hintCapTier": 4, "consentState": "granted"}
        self.assertEqual(evaluate_policy(base, "published")["maxHintTier"], 4)
        self.assertEqual(evaluate_policy({**base, "hintCapTier": 2}, "published")["maxHintTier"], 2)
        self.assertEqual(evaluate_policy({**base, "mode": "practice", "hintCapTier": 4}, "published")["maxHintTier"], 3)
        self.assertEqual(evaluate_policy({**base, "mode": "exam"}, "published")["maxHintTier"], 0)
        self.assertFalse(evaluate_policy({**base, "mode": "exam"}, "published")["allowed"])
        self.assertFalse(evaluate_policy({**base, "contestActive": True}, "published")["allowed"])
        self.assertFalse(evaluate_policy({**base, "consentState": "denied"}, "published")["allowed"])
        self.assertFalse(evaluate_policy({**base, "publishState": "unpublished"}, "unpublished")["allowed"])
        self.assertTrue(evaluate_policy({**base, "role": "author"}, "unpublished")["allowed"])

    def test_mode_switch_mid_request_aborts_before_and_after_generation(self):
        orig = "Bước gợi ý tổng tạm chạy đúng trước khi đổi chế độ."
        ch = split_document(orig, source_id="pol-mode-src")[0]
        base_ctx = {"role": "student", "mode": "learn", "contestActive": False, "levelUnlocked": True, "hintCapTier": 4, "consentState": "granted", "domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "subjectId": "stu-1"}

        # A: switch to exam + contestActive=True between retrieval and prompt assembly.
        state = {"ctx": dict(base_ctx)}
        perm, retrieve, tomb_ok, cite_v = self._make_env(state, orig, ch)
        spy_a = ModelAdapterSpy()
        pipe_a = TutorRequestPipeline(perm, retrieve, spy_a, tombstone_checker=tomb_ok, citation_verifier=cite_v)
        def switch_before():
            state["ctx"] = {**state["ctx"], "mode": "exam", "contestActive": True}
        out_a = pipe_a.run({"requestId": "m1", "question": "x"}, before_prompt_hook=switch_before)
        self.assertFalse(out_a["contentEmitted"])
        self.assertEqual(out_a["reason"], "policy-changed-before-prompt")
        self.assertEqual(len(spy_a.calls), 0)

        # B: switch after generation before returning content to client.
        state2 = {"ctx": dict(base_ctx)}
        perm2, retrieve2, tomb_ok2, cite_v2 = self._make_env(state2, orig, ch)
        def responder(_r, chunks):
            s = orig[ch["start"]:ch["end"]]
            return {"status": "hint", "claims": [{"claimId": "c1", "mainClaim": True, "citationId": chunks[0]["chunk_id"], "start": ch["start"], "end": ch["end"], "quote": s, "supportingText": s}]}
        spy_b = ModelAdapterSpy(responder)
        pipe_b = TutorRequestPipeline(perm2, retrieve2, spy_b, tombstone_checker=tomb_ok2, citation_verifier=cite_v2)
        def switch_after():
            state2["ctx"] = {**state2["ctx"], "mode": "exam", "contestActive": True}
        out_b = pipe_b.run({"requestId": "m2", "question": "x"}, after_generation_hook=switch_after)
        self.assertFalse(out_b["contentEmitted"])
        self.assertIsNone(out_b["body"])
        self.assertEqual(out_b["reason"], "policy-changed-before-return")
        self.assertEqual(len(spy_b.calls), 1)  # model produced draft, server blocked it before client

        pg_harness.record_section("tc-82-policy-results.json", "modeSwitchMidFlight", {
            "beforePrompt": {"contentEmitted": out_a["contentEmitted"], "modelCalled": len(spy_a.calls) > 0, "reason": out_a["reason"]},
            "afterGenerationBeforeReturn": {"contentEmitted": out_b["contentEmitted"], "bodySentToClient": out_b["body"] is not None, "reason": out_b["reason"]},
        })

    def test_guided_transitions_values_and_data_governance(self):
        self.assertEqual(len(GUIDED_TRANSITIONS), 4)
        self.assertEqual(GUIDED_TRANSITIONS[0]["offlineVariant"]["expectedSum"], sum([0, -3, 8]) + 0)
        self.assertEqual(sum(GUIDED_TRANSITIONS[0]["offlineVariant"]["values"]), 5)
        self.assertEqual(GUIDED_TRANSITIONS[0]["screen"], 1)
        self.assertEqual(GUIDED_TRANSITIONS[1]["screen"], 22)
        names = sorted(set(r["name"] for r in GUIDED_TRANSITIONS[1]["offlineVariant"]["rows"]))
        self.assertEqual(names, ["Bút", "Vở"])
        totals = []
        for q in GUIDED_TRANSITIONS[2]["offlineVariant"]["quantities"]:
            price = q * 100
            if q >= 10:
                price = int(price * 0.85)
            totals.append(price)
        self.assertEqual(totals, [900, 850, 935])
        self.assertEqual(GUIDED_TRANSITIONS[2]["offlineVariant"]["expectedTotalsXu"], totals)
        self.assertEqual(GUIDED_TRANSITIONS[3]["offlineVariant"]["appRps"], 720)
        self.assertEqual(GUIDED_TRANSITIONS[3]["offlineVariant"]["nextScreen"], 42)
        for t in GUIDED_TRANSITIONS:
            self.assertFalse(t["evaluatorAnswerIndexInRag"])

        self.assertEqual(DATA_HANDLING_POLICY["questionText"]["retentionSeconds"], 0)
        self.assertTrue(DATA_HANDLING_POLICY["codeSelection"]["optInOnly"])
        self.assertFalse(DATA_HANDLING_POLICY["codeSelection"]["defaultIncluded"])
        self.assertFalse(DATA_HANDLING_POLICY["studentTrainingUse"]["default"])
        for bad in ("question", "codeSelection", "chunkText"):
            self.assertIn(bad, DATA_HANDLING_POLICY["telemetry"]["forbiddenFields"])


if __name__ == "__main__":
    unittest.main()

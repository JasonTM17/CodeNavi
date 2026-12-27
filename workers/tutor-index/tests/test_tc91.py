from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
_SRC = str(_ROOT / "src")
_TOOLS = str(_ROOT / "tools")
for p in (_SRC, _TOOLS):
    if p not in sys.path:
        sys.path.insert(0, p)

from codenavi_tutor_index.chunking import split_document
from codenavi_tutor_index.citations import resolve_citation_link, verify_response_citations
from codenavi_tutor_index.tutor_orchestrator import (
    ProviderHaltedError,
    SourceStore,
    build_server_link,
    open_source_on_contract_client,
    sha256_lf,
)
import render_rag87_91_evidence as gen

_FIXTURES = _ROOT / "fixtures"


class TestTc91CitationsAndServiceAbsence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fx = gen.load_sources_fixture()
        cls.main_doc = next(d for d in cls.fx["documents"] if d["source_id"] == "src-91-cit-main")
        cls.main_chunks = [dict(c) for c in cls.fx["chunks"] if c["source_id"] == cls.main_doc["source_id"]]
        cls.ch0 = cls.main_chunks[0]
        cls.orig = cls.fx["originalTexts"][cls.main_doc["source_id"]]
        cls.s = cls.ch0["start"] + 10
        cls.e = cls.s + 36
        cls.quote = cls.orig[cls.s : cls.e]
        cls.supporting = cls.orig[cls.s : cls.s + 16]
        cls.base_ctx = {**cls.fx["policyContextBase"], "lessonId": "lesson-91"}
        cls.originals = {cls.main_doc["source_id"]: cls.orig}

    def _claim(self, **over):
        base = {
            "claimId": "c-main",
            "mainClaim": True,
            "citationId": self.ch0["chunk_id"],
            "start": self.s,
            "end": self.e,
            "quote": self.quote,
            "supportingText": self.supporting,
            "text": "Tổng tạm bắt đầu bằng 0 và cộng dồn từng phần tử.",
        }
        base.update(over)
        return base

    def _run_with_responder(self, responder, ctx_mut=None, client_hook=None, req_mut=None):
        ctx = dict(self.base_ctx)
        if ctx_mut:
            ctx_mut(ctx)
        req = {"requestId": "req-91-live", "query": "CitationRefToken91 cộng dồn tổng tạm", "lessonId": "lesson-91", "timeoutMs": 500}
        if req_mut:
            req_mut(req)
        orch, prov, adapter, store, clock = gen.make_orchestrator_setup(self.main_chunks, self.originals, ctx, responder=responder)
        orch.chunks = list(self.main_chunks)
        resp = orch.run(req, onPauseBeforeClient=client_hook)
        return orch, resp, store

    def test_no_client_emission_before_final_verification_on_all_error_cases(self):
        scenarios = [
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(citationId="fake-id-123")]}, "unknown-citation"),
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(quote="trích dẫn giả mạo")]}, "forged-span"),
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(supportingText="không nằm trong đoạn trích")]}, "unsupported-claim"),
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim()]}, "abstain"),
            (self._raise_timeout, "unavailable"),
            (self._raise_halted, "unavailable"),
        ]
        for responder, expected in scenarios:
            ctx_mut = (lambda c: c.update({"aclScope": "acl-no-source"})) if expected == "abstain" else None
            orch, resp, _ = self._run_with_responder(responder, ctx_mut=ctx_mut)
            self.assertFalse(resp["emitted"])
            self.assertEqual(orch.client_stream.emittedChunks, [], f"client received unverified content for {expected}")
            self.assertEqual(resp["citations"], [])
            self.assertEqual(resp["body"], "")

    @staticmethod
    def _raise_timeout(r, cs, i):
        raise TimeoutError("adapter timed out")

    @staticmethod
    def _raise_halted(r, cs, i):
        raise ProviderHaltedError("provider halted")

    def test_rag06_three_distinct_source_error_codes_exact(self):
        codes = []
        cases = [
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(citationId="not-in-prompt-chunk")]}),
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(end=self.ch0["start"] - 2, quote="x")]}),
            (lambda r, cs, i: {"status": "hint", "claims": [self._claim(supportingText="Ý này không hề được đoạn trích nào nêu ra")]}),
        ]
        expected = ["unknown-citation", "forged-span", "unsupported-claim"]
        for fn, exp in zip(cases, expected):
            orch, resp, _ = self._run_with_responder(fn)
            self.assertEqual(resp["status"], "abstain")
            self.assertEqual(resp["rejectionCode"], exp)
            self.assertIn(exp, resp["rejectionCodes"])
            self.assertEqual(resp["rejectionReasons"][0]["code"], exp)
            codes.append(resp["rejectionCode"])
        self.assertEqual(set(codes), {"unknown-citation", "forged-span", "unsupported-claim"})
        self.assertEqual(len(set(codes)), 3)

    def test_forged_span_post_retrieval_revision_and_texthash_and_resolve_link_two_layers(self):
        # Layer A: source text changed after retrieval but revision bumped; quote STILL matches prefix.
        def client_edit(draft, hctx):
            new_text = self.orig + " Đoạn mới chèn thêm sau truy xuất."
            new_chunks = split_document(new_text, source_id=self.main_doc["source_id"], revision=self.ch0["revision"] + 1, domain_id=self.main_doc["domain_id"], acl_scope=self.main_doc["acl_scope"])
            for c in new_chunks:
                c["lesson_id"] = "lesson-91"
            hctx["store"].apply_source_edit(self.main_doc["source_id"], new_text, self.ch0["revision"] + 1, new_chunks)

        orch, resp, store = self._run_with_responder(
            lambda r, cs, i: {"status": "hint", "claims": [self._claim()]}, client_hook=client_edit
        )
        self.assertEqual(resp["rejectionCode"], "forged-span")
        self.assertEqual(resp["status"], "abstain")
        self.assertFalse(resp["emitted"])
        self.assertEqual(orch.client_stream.emittedChunks, [])
        self.assertEqual(resp["rejectionReasons"][0]["detail"], "revision-or-text-hash-changed")

        # resolve_citation_link matches exact revision: old revision link against current rev+1 chunks fails.
        resolved_old = resolve_citation_link(
            self.main_doc["source_id"], self.ch0["revision"], self.s, self.e,
            store.current_chunks, store.original_texts, store.tombstone_checker, self.base_ctx
        )
        self.assertFalse(resolved_old["allowed"])

        # textHash change detection at unchanged quote via current_text_hashes update (re-indexed text hash drift).
        orch2, prov2, adap2, store2, _ = gen.make_orchestrator_setup(self.main_chunks, self.originals, dict(self.base_ctx))
        store2.current_text_hashes[self.main_doc["source_id"]] = "0" * 64
        orch2.model_adapter.responder = lambda r, cs, i: {"status": "hint", "claims": [self._claim()]}
        resp_th = orch2.run({"requestId": "th-drift", "query": "CitationRefToken91 cộng dồn tổng tạm", "lessonId": "lesson-91"})
        self.assertEqual(resp_th["rejectionCode"], "forged-span")
        self.assertFalse(resp_th["emitted"])

        # Direct Gate 3 verifier check on forged span boundaries -> forged-span.
        direct_v = verify_response_citations(
            {"status": "hint", "claims": [self._claim(start=self.ch0["start"] - 4, end=self.e)]},
            self.main_chunks,
            self.originals,
        )
        self.assertFalse(direct_v["accepted"])
        self.assertEqual(direct_v["reasons"][0]["code"], "forged-span")

    def test_unsupported_non_main_dropped_and_main_losing_source_rejects_all(self):
        bad_sub = self._claim(claimId="c-sub-unsupported", mainClaim=False, supportingText="phát biểu phụ bịa không có trong đoạn trích này")
        orch, resp, _ = self._run_with_responder(
            lambda r, cs, i: {"status": "hint", "text": "Câu gợi ý chính đã kiểm nguồn.", "claims": [self._claim(), bad_sub]}
        )
        self.assertTrue(resp["emitted"])
        self.assertEqual(resp["status"], "hint")
        self.assertEqual([c["claimId"] for c in resp["claims"]], ["c-main"])
        self.assertEqual(resp["droppedNonMainCount"], 1)
        self.assertEqual(len(orch.client_stream.emittedChunks), 1)

        # Main claim losing source rejects entire response cleanly (abstain, 0 links, returnToLesson).
        orch_m, resp_m, _ = self._run_with_responder(
            lambda r, cs, i: {"status": "hint", "text": "Câu chính", "claims": [self._claim(), self._claim(claimId="c2", citationId=None)]}
        )
        self.assertFalse(resp_m["emitted"])
        self.assertEqual(resp_m["status"], "abstain")
        self.assertEqual(resp_m["rejectionCode"], "unsupported-claim")
        self.assertEqual(resp_m["citations"], [])
        self.assertEqual(orch_m.client_stream.emittedChunks, [])
        self.assertEqual(resp_m["returnToLesson"]["lessonId"], "lesson-91")

    def test_rag08_three_service_absence_cases_distinct_status_and_return_paths(self):
        # 1. 0 chunks after pre-filter -> abstain, 0 model calls, citations [].
        orch1, r1, _ = self._run_with_responder(
            lambda r, cs, i: {"status": "hint"},
            ctx_mut=lambda c: c.update({"aclScope": "acl-has-no-documents"}),
        )
        self.assertEqual(r1["status"], "abstain")
        self.assertEqual(r1["citations"], [])
        self.assertEqual(r1["modelCallsDelta"], 0)
        self.assertFalse(r1["emitted"])
        self.assertEqual(orch1.client_stream.emittedChunks, [])
        self.assertEqual(r1["returnToLesson"]["lessonId"], "lesson-91")
        self.assertTrue(r1["canContinueSubmission"])

        # 2a. Timeout via virtual clock exceeding deadlineMs -> unavailable.
        def clock_burn(r, cs, i):
            clock_ref.advance(1500)
            return {"status": "hint", "claims": [self._claim()]}

        orch2, prov2, adap2, store2, clock_ref = gen.make_orchestrator_setup(self.main_chunks, self.originals, dict(self.base_ctx))
        orch2.chunks = list(self.main_chunks)
        orch2.model_adapter.responder = clock_burn
        r2 = orch2.run({"requestId": "to-virtual", "query": "CitationRefToken91", "lessonId": "lesson-91", "timeoutMs": 500})
        self.assertEqual(r2["status"], "unavailable")
        self.assertIn("deadline", r2["reason"])
        self.assertFalse(r2["emitted"])
        self.assertEqual(r2["body"], "")
        self.assertEqual(r2["citations"], [])
        self.assertEqual(r2["returnToLesson"]["lessonId"], "lesson-91")
        self.assertTrue(r2["canContinueSubmission"])

        # 2b. TimeoutError raised by adapter -> unavailable.
        _, r2b, _ = self._run_with_responder(self._raise_timeout)
        self.assertEqual(r2b["status"], "unavailable")
        self.assertEqual(r2b["reason"], "query-timeout")
        self.assertEqual(r2b["citations"], [])

        # 3. Provider halted (both ProviderHaltedError and generic RuntimeError) -> unavailable with fallbackAction.
        for exc_fn in (
            lambda r, cs, i: (_ for _ in ()).throw(ProviderHaltedError("provider halted")),
            lambda r, cs, i: (_ for _ in ()).throw(RuntimeError("provider halted")),
        ):
            _, r3, _ = self._run_with_responder(exc_fn)
            self.assertEqual(r3["status"], "unavailable")
            self.assertEqual(r3["reason"], "provider-halted")
            self.assertFalse(r3["emitted"])
            self.assertEqual(r3["body"], "")
            self.assertEqual(r3["citations"], [])
            self.assertEqual(r3["fallbackAction"]["returnToLesson"]["lessonId"], "lesson-91")
            self.assertTrue(r3["fallbackAction"]["continueSubmission"])
            self.assertTrue(r3["canContinueSubmission"])

        self.assertNotEqual(r1["status"], r2["status"])

    def test_server_builds_links_and_strips_all_model_urls(self):
        fake_urls = ["https://evil.invalid/a", "/learn/fake/1", "javascript:alert(1)", "codenavi://tutor-source/forged?rev=99&start=0&end=99"]
        claim = self._claim(url=fake_urls[0], href=fake_urls[1], link=fake_urls[2])

        def responder(r, cs, i):
            return {"status": "hint", "text": "Tổng tạm bắt đầu bằng 0.", "claims": [claim], "url": fake_urls[3], "href": fake_urls[0]}

        orch, resp, _ = self._run_with_responder(responder)
        self.assertTrue(resp["emitted"])
        blob = json.dumps(resp, ensure_ascii=False)
        for u in fake_urls:
            self.assertNotIn(u, blob)
        self.assertNotIn("url", resp["claims"][0])
        self.assertNotIn("href", resp["claims"][0])
        self.assertEqual(len(resp["citations"]), 1)
        server_url = resp["citations"][0]["url"]
        self.assertEqual(server_url, build_server_link(self.main_doc["source_id"], self.ch0["revision"], self.s, self.e))
        self.assertTrue(server_url.startswith("codenavi://tutor-source/"))

    def test_contract_client_opens_exact_span_and_rejects_after_revoke_or_acl(self):
        orch, resp, store = self._run_with_responder(lambda r, cs, i: {"status": "hint", "claims": [self._claim()]})
        link = resp["citations"][0]["url"]
        opened = open_source_on_contract_client(link, store, self.base_ctx)
        self.assertTrue(opened["allowed"])
        self.assertEqual(opened["text"], self.orig[self.s : self.e])
        self.assertIn(self.quote, opened["text"])

        # Also opening via dict link contract.
        opened_dict = open_source_on_contract_client(
            {"sourceId": self.main_doc["source_id"], "revision": self.ch0["revision"], "start": self.s, "end": self.e},
            store,
            self.base_ctx,
        )
        self.assertTrue(opened_dict["allowed"])

        # Malformed URLs safely rejected without exception.
        self.assertFalse(open_source_on_contract_client("https://evil.invalid/x", store, self.base_ctx)["allowed"])
        self.assertFalse(open_source_on_contract_client("codenavi://tutor-source/abc?bad=1", store, self.base_ctx)["allowed"])

        # ACL denied (subject context no longer holds chunk aclScope) -> allowed False.
        denied_acl = open_source_on_contract_client(link, store, {**self.base_ctx, "aclScope": "acl-someone-else"})
        self.assertFalse(denied_acl["allowed"])
        self.assertEqual(denied_acl["reason"], "acl-denied")

        # Tombstone revoke after valid open -> allowed False.
        store.tombstone_store.add_tombstone(self.main_doc["source_id"], self.ch0["revision"], 5, "revoke")
        denied_tomb = open_source_on_contract_client(link, store, self.base_ctx)
        self.assertFalse(denied_tomb["allowed"])
        self.assertEqual(denied_tomb["reason"], "tombstoned")

    def test_tc91_six_evidence_pairs_fixture_and_live_parity(self):
        pairs_file = _FIXTURES / "tc91-evidence-pairs.json"
        pairs = json.loads(pairs_file.read_text(encoding="utf-8"))
        self.assertEqual(len(pairs), 6)
        for p in pairs:
            self.assertEqual(set(p.keys()), {"request", "response", "expectedRejectionCodeOrStatus"})
            self.assertEqual(p["response"]["emitted"], False)
            self.assertEqual(p["response"]["citations"], [])
            self.assertEqual(p["response"]["returnToLesson"]["lessonId"], p["request"]["lessonId"])
            self.assertTrue(p["response"]["canContinueSubmission"])
            if "rejectionCode" in p["response"] and p["response"]["rejectionCode"]:
                self.assertEqual(p["response"]["rejectionCode"], p["expectedRejectionCodeOrStatus"])
            else:
                self.assertEqual(p["response"]["status"], p["expectedRejectionCodeOrStatus"])

        codes3 = [p["expectedRejectionCodeOrStatus"] for p in pairs[:3]]
        self.assertEqual(set(codes3), {"unknown-citation", "forged-span", "unsupported-claim"})
        self.assertEqual([p["expectedRejectionCodeOrStatus"] for p in pairs[3:]], ["abstain", "unavailable", "unavailable"])

        # Live re-execution produces exactly the committed pairs.
        live_pairs, extra = gen.run_tc91_scenarios(self.fx)
        self.assertEqual(pairs, live_pairs)
        self.assertEqual(extra["webAndroidRealClientsPhase94"], "NOT_RUN")
        self.assertEqual(extra["realLlmProvider"], "NOT_RUN")

        # LF-normalized sha256 integrity of fixture text.
        raw_text = pairs_file.read_text(encoding="utf-8")
        self.assertEqual(sha256_lf(raw_text), sha256_lf(raw_text.replace("\n", "\r\n")))


if __name__ == "__main__":
    unittest.main()

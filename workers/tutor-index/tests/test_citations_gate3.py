from __future__ import annotations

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
from codenavi_tutor_index.chunking import split_document
from codenavi_tutor_index.citations import verify_response_citations
from codenavi_tutor_index.indexing import InMemoryTombstoneStore
from codenavi_tutor_index.policy import ModelAdapterSpy, TutorRequestPipeline
from codenavi_tutor_index.retrieval import KeywordIndex


class CitationsAndOfflineGatesTests(unittest.TestCase):
    def setUp(self):
        self.orig_text = "Bước đầu lập tổng tạm bằng 0. Sau đó cộng lần lượt từng phần tử vào tổng tạm. Ghi nhớ kiểm tra dấu âm."
        self.chunk = split_document(self.orig_text, source_id="cit-src", revision=2)[0]
        s, e = self.chunk["start"], self.chunk["end"]
        self.quote = self.orig_text[s:e]
        self.originals = {self.chunk["source_id"]: self.orig_text}
        self.valid_response = {
            "status": "hint",
            "claims": [
                {"claimId": "c1", "mainClaim": True, "citationId": self.chunk["chunk_id"], "start": s, "end": s + 22, "quote": self.orig_text[s:s + 22], "supportingText": self.orig_text[s:s + 12]}
            ],
        }

    def test_gate3_accepts_valid_span_and_codepoint_slice(self):
        v = verify_response_citations(self.valid_response, [self.chunk], self.originals)
        self.assertTrue(v["accepted"])
        self.assertTrue(v["emitted"])
        self.assertEqual(v["reasons"], [])
        self.assertEqual(len(self.orig_text[self.valid_response["claims"][0]["start"]:self.valid_response["claims"][0]["end"]]), 22)

    def test_gate3_three_rejection_reasons_and_full_response_rejection(self):
        s, e = self.chunk["start"], self.chunk["end"]

        r_unknown = {
            "status": "hint",
            "claims": [{"claimId": "c1", "mainClaim": True, "citationId": "forged-chunk-id-not-in-prompt", "start": s, "end": s + 10, "quote": self.orig_text[s:s + 10]}],
        }
        v_unknown = verify_response_citations(r_unknown, [self.chunk], self.originals)
        self.assertFalse(v_unknown["accepted"])
        self.assertFalse(v_unknown["emitted"])
        self.assertEqual(v_unknown["reasons"][0]["code"], "unknown-citation")

        # Sub-case of unknown-citation: valid-looking chunk not admitted to this prompt.
        other_chunk = split_document("Đoạn khác không nằm trong prompt.", source_id="other-doc")[0]
        v_not_in_prompt = verify_response_citations(r_unknown, [other_chunk], self.originals)
        self.assertFalse(v_not_in_prompt["accepted"])
        self.assertEqual(v_not_in_prompt["reasons"][0]["code"], "unknown-citation")

        # Forged span: out of chunk bounds, and quote tampered.
        r_forged_bounds = {
            "status": "hint",
            "claims": [{"claimId": "c1", "mainClaim": True, "citationId": self.chunk["chunk_id"], "start": s - 5, "end": e + 10, "quote": self.orig_text[max(0, s - 5):e + 10]}],
        }
        v_fb = verify_response_citations(r_forged_bounds, [self.chunk], self.originals)
        self.assertFalse(v_fb["accepted"])
        self.assertEqual(v_fb["reasons"][0]["code"], "forged-span")

        r_forged_quote = {
            "status": "hint",
            "claims": [{"claimId": "c1", "mainClaim": True, "citationId": self.chunk["chunk_id"], "start": s, "end": s + 10, "quote": "đoạn trích bị sửa trái phép", "supportingText": "đoạn trích"}],
        }
        v_fq = verify_response_citations(r_forged_quote, [self.chunk], self.originals)
        self.assertFalse(v_fq["accepted"])
        self.assertEqual(v_fq["reasons"][0]["code"], "forged-span")

        # Unsupported main claim: cited span exists, but claim's supportingText is not in the span.
        r_unsupported = {
            "status": "hint",
            "claims": [{"claimId": "c1", "mainClaim": True, "citationId": self.chunk["chunk_id"], "start": s, "end": s + 25, "quote": self.orig_text[s:s + 25], "supportingText": "Đáp án cuối cùng luôn bằng 999999 đơn vị"}],
        }
        v_uns = verify_response_citations(r_unsupported, [self.chunk], self.originals)
        self.assertFalse(v_uns["accepted"])
        self.assertFalse(v_uns["emitted"])
        self.assertEqual(v_uns["reasons"][0]["code"], "unsupported-claim")

        # Main claim missing citation -> unsupported-claim and 100% rejection.
        r_no_cit = {
            "status": "hint",
            "claims": [{"claimId": "c1", "mainClaim": True, "citationId": None, "start": 0, "end": 5, "text": "không nguồn"}],
        }
        v_nc = verify_response_citations(r_no_cit, [self.chunk], self.originals)
        self.assertFalse(v_nc["accepted"])
        self.assertEqual(v_nc["reasons"][0]["code"], "unsupported-claim")

        # Mixed response (2 good claims + 1 unsupported main claim) -> reject ALL, emit nothing.
        mixed = {
            "status": "hint",
            "claims": [
                dict(self.valid_response["claims"][0], claimId="good-1"),
                dict(self.valid_response["claims"][0], claimId="good-2"),
                dict(r_unsupported["claims"][0], claimId="bad-main"),
            ],
        }
        v_mix = verify_response_citations(mixed, [self.chunk], self.originals)
        self.assertFalse(v_mix["accepted"])
        self.assertFalse(v_mix["emitted"])

        # Tombstone lookup exception during citation open -> fail closed.
        def broken_tomb(_ch):
            raise ConnectionError("tombstone store down")
        v_tomb_err = verify_response_citations(self.valid_response, [self.chunk], self.originals, tombstone_checker=broken_tomb)
        self.assertFalse(v_tomb_err["accepted"])
        self.assertEqual(v_tomb_err["reasons"][0]["code"], "unknown-citation")

        pg_harness.record_section("citations-rag06-offline-results.json", "citationsGate3Unit", {
            "validAccepted": True,
            "distinctRejectionCodesVerified": ["unknown-citation", "forged-span", "unsupported-claim"],
            "rejectionCodesRejectedCount": 3,
            "forgedBoundsRejected": True,
            "forgedQuoteRejected": True,
            "mainClaimMissingCitationRejected": True,
            "mixedBatchRejected100Percent": not v_mix["emitted"],
            "tombstoneFailureDuringCitationOpenFailsClosed": True,
        })

    def test_rag02_gate1_and_rag03_offline_pre_prompt_and_pre_return_revocation(self):
        ctx_base = {
            "role": "student", "mode": "learn", "contestActive": False, "levelUnlocked": True,
            "hintCapTier": 4, "consentState": "granted", "domainId": "codenavi-public",
            "aclScope": "public", "revocationEpoch": 0, "subjectId": "student-rag03",
        }

        # RAG-02 offline Gate 1 check: other-org chunk and private-scope chunk score high but filtered before prompt.
        pub_ch = split_document("Gợi ý tổng tạm chung cho học viên.", source_id="rag02-public", acl_scope="public")[0]
        org_ch = split_document("Gợi ý tổng tạm riêng bí mật tổ chức beta.", source_id="rag02-org", acl_scope="org-beta-private")[0]
        same_org_denied = split_document("Gợi ý tổng tạm tổ chức alpha bị từ chối.", source_id="rag02-alpha", acl_scope="org-alpha-private")[0]
        kidx = KeywordIndex([org_ch, pub_ch, same_org_denied])
        raw_top = kidx.rank("tổng tạm", filter_ctx=None, top_k=3)
        gate1_top = kidx.rank("tổng tạm", filter_ctx={"domainId": "codenavi-public", "aclScope": "public", "revocationEpoch": 0, "notHidden": True}, top_k=3)
        self.assertEqual(len(raw_top), 3)
        self.assertEqual([r["chunk_id"] for r in gate1_top], [pub_ch["chunk_id"]])

        # RAG-03 case 1: stop after search, revoke before prompt assembly -> model never receives chunk.
        store = InMemoryTombstoneStore()
        ch = dict(pub_ch)
        retrieved_flag = {"done": False}
        spy = ModelAdapterSpy()
        perm = lambda: dict(ctx_base)
        def retrieve(_ctx):
            retrieved_flag["done"] = True
            return [ch]
        def tomb_ok(c):
            from codenavi_tutor_index.indexing import is_chunk_revoked_by_rows
            return not is_chunk_revoked_by_rows(c["source_id"], c["revision"], store.list_tombstones())
        pipe1 = TutorRequestPipeline(perm, retrieve, spy, tombstone_checker=tomb_ok)
        def revoke_after_search():
            self.assertTrue(retrieved_flag["done"])
            store.add_tombstone(ch["source_id"], 1, 1, "revoke-after-search")
        out1 = pipe1.run({"requestId": "rag03-case1"}, before_prompt_hook=revoke_after_search)
        self.assertEqual(len(spy.calls), 0)
        self.assertEqual(out1["status"], "abstain")
        self.assertEqual(out1["body"]["claims"], [])

        # RAG-03 case 2: stop after generation, revoke before send -> 0 content to client, even on replay of requestId.
        store2 = InMemoryTombstoneStore()
        spy2 = ModelAdapterSpy()
        pipe2 = TutorRequestPipeline(perm, retrieve, spy2, tombstone_checker=tomb_ok if False else (lambda c: not __import__("codenavi_tutor_index.indexing", fromlist=["is_chunk_revoked_by_rows"]).is_chunk_revoked_by_rows(c["source_id"], c["revision"], store2.list_tombstones())))
        def revoke_after_gen():
            store2.add_tombstone(ch["source_id"], 1, 1, "revoke-after-generation")
        req2 = {"requestId": "rag03-case2-shared-id"}
        out2 = pipe2.run(req2, after_generation_hook=revoke_after_gen)
        self.assertFalse(out2["contentEmitted"])
        self.assertIsNone(out2["body"])
        self.assertEqual(out2["reason"], "revoked-before-return")
        model_calls_after_first = len(spy2.calls)
        self.assertEqual(model_calls_after_first, 1)
        # Replay same requestId after revocation must not emit content or call model again.
        out2_replay = pipe2.run(req2)
        self.assertEqual(len(spy2.calls), model_calls_after_first)
        if out2_replay["body"] is not None:
            self.assertEqual(out2_replay["body"]["claims"], [])
            self.assertEqual(out2_replay["body"]["sources"], [])

        pg_harness.record_section("citations-rag06-offline-results.json", "offlineRag02AndRag03Mechanics", {
            "scope": "pure Python Gate1/PDP/citation mechanics; full Spring lifecycle NOT_RUN until Phase 87",
            "rag02OtherOrgAndDeniedScopeExcludedByGate1": True,
            "rag03Case1RevokeAfterSearchBeforePrompt": {"modelCalls": len(spy.calls), "chunksSentToModel": 0},
            "rag03Case2RevokeAfterGenerationBeforeSend": {"contentEmitted": out2["contentEmitted"], "clientBodyNull": out2["body"] is None},
            "rag03ReplaySameRequestIdAfterRevocation": {"revokedContentSent": False, "claimsSent": 0 if out2_replay["body"] is None else len(out2_replay["body"]["claims"]), "additionalModelCalls": len(spy2.calls) - model_calls_after_first},
        })


if __name__ == "__main__":
    unittest.main()

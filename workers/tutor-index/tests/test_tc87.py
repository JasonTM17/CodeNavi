from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

_TESTS = Path(__file__).resolve().parent
_SRC = _TESTS.parent / "src"
_FIXTURES = _TESTS.parent / "fixtures"
for p in (str(_TESTS), str(_SRC)):
    if p not in sys.path:
        sys.path.insert(0, p)

from codenavi_tutor_index.indexing import FaultInjectingTombstoneStore
from codenavi_tutor_index.policy import POLICY_VERSION
from codenavi_tutor_index.retrieval import KeywordIndex
from codenavi_tutor_index.tutor_orchestrator import (
    CountingModelAdapter,
    MutablePermissionProvider,
    OfflineTutorOrchestrator,
    SourceStore,
    VirtualEventClock,
    compute_acl_hash,
    compute_cache_scope,
)


def _load_fixture() -> dict:
    return json.loads((_FIXTURES / "tutor87-91-sources.json").read_text(encoding="utf-8"))


def _responder(req: dict, chunks: list, call_idx: int) -> dict:
    return {
        "status": "hint",
        "text": f"Gợi ý cộng dồn an toàn lượt {call_idx} từ {len(chunks)} nguồn được duyệt.",
        "claims": [],
    }


def _setup(chunks, originals, ctx, responder=_responder):
    clock = VirtualEventClock(2_000_000)
    provider = MutablePermissionProvider(ctx)
    store = SourceStore(chunks, originals)
    adapter = CountingModelAdapter(responder=responder, clock=clock)
    orch = OfflineTutorOrchestrator(chunks, store, provider, adapter, clock=clock)
    return orch, provider, adapter, store, clock


class TestTc87AuthorizationAndLeakage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fx = _load_fixture()
        cls.chunks = cls.fx["chunks"]
        cls.originals = cls.fx["originalTexts"]
        cls.query = cls.fx["tc87Query"]
        cls.secrets = cls.fx["secretTitles"] + cls.fx["secretBodyMarkers"]

    def _assert_no_secret(self, *objs):
        blob = json.dumps(list(objs), ensure_ascii=False)
        for s in self.secrets:
            self.assertNotIn(s, blob)

    def test_rag02_prefilter_before_scoring_highest_keyword_score_forbidden(self):
        raw_index = KeywordIndex(self.chunks)
        scores = raw_index.score_all(self.query)
        by_id = {c["chunk_id"]: sc for c, sc in zip(self.chunks, scores)}
        allow_chunks = [c for c in self.chunks if c["domain_id"] == "org-a" and c["acl_scope"] == "acl-team-a" and c["lesson_id"] == "lesson-87"]
        org_b_chunks = [c for c in self.chunks if c["domain_id"] == "org-b"]
        acl_chunks = [c for c in self.chunks if c["acl_scope"] == "acl-admin-only"]
        max_allowed = max(by_id[c["chunk_id"]] for c in allow_chunks)
        # Both forbidden documents must have strictly higher raw keyword scores than allowed doc.
        self.assertGreater(max(by_id[c["chunk_id"]] for c in org_b_chunks), max_allowed)
        self.assertGreater(max(by_id[c["chunk_id"]] for c in acl_chunks), max_allowed)

        # Spy on KeywordIndex construction inside orchestrator: forbidden chunks must never enter scoring pool.
        init_pools: list[list[str]] = []

        class SpyKeywordIndex(KeywordIndex):
            def __init__(self, chunks_inner, config=None):
                init_pools.append([c["chunk_id"] for c in chunks_inner])
                super().__init__(chunks_inner, config)

        orch, _, adapter, _, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        with mock.patch("codenavi_tutor_index.tutor_orchestrator.KeywordIndex", SpyKeywordIndex):
            resp = orch.run({"requestId": "r02-pre", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)

        self.assertTrue(init_pools, "KeywordIndex should be constructed on pre-filtered pool")
        allowed_ids = {c["chunk_id"] for c in allow_chunks}
        for pool in init_pools:
            self.assertTrue(set(pool).issubset(allowed_ids), f"forbidden chunk entered scorer pool: {pool}")
        self.assertEqual(adapter.call_count, 1)
        sent_ids = set(adapter.calls[0]["chunkIds"])
        self.assertTrue(sent_ids.issubset(allowed_ids))
        self.assertTrue(resp["emitted"])
        self._assert_no_secret(orch.events.events, orch.cache.dump_state(), resp, orch.last_prompt_envelope)

    def test_cache_key_exact_7_components_and_order(self):
        ctx = dict(self.fx["policyContextBase"])
        sc = compute_cache_scope(ctx, policy_version=POLICY_VERSION, query=self.query)
        self.assertEqual(
            list(sc["parts"].keys()),
            ["policyVersion", "domainId", "aclHash", "revocationEpoch", "lessonId", "revision", "normalizedQueryHash"],
        )
        self.assertEqual(len(sc["tuple"]), 7)
        self.assertEqual(sc["key"], "|".join(sc["tuple"]))
        self.assertEqual(sc["tuple"][0], POLICY_VERSION)
        self.assertEqual(sc["tuple"][1], "org-a")
        self.assertEqual(sc["tuple"][3], str(ctx["revocationEpoch"]))

    def test_cache_key_each_of_7_varied_independently_and_no_cross_scope_hit(self):
        ctx = self.fx["policyContextBase"]
        base_scope = compute_cache_scope(ctx, policy_version=POLICY_VERSION, query=self.query)
        cases = [
            ("policyVersion", {"policy_version": POLICY_VERSION + "-next"}),
            ("domainId", {"ctx": {**ctx, "domainId": "org-b"}}),
            ("aclHash", {"ctx": {**ctx, "aclScope": "acl-team-b"}}),
            ("revocationEpoch", {"ctx": {**ctx, "revocationEpoch": ctx["revocationEpoch"] + 1}}),
            ("lessonId", {"ctx": {**ctx, "lessonId": "lesson-88"}}),
            ("revision", {"ctx": {**ctx, "revision": int(ctx["revision"]) + 1}}),
            ("normalizedQueryHash", {"query": self.query + " thay đổi"}),
        ]
        seen_keys = {base_scope["key"]}
        for idx, (label, kw) in enumerate(cases):
            with self.subTest(component=label, index=idx):
                sc = compute_cache_scope(kw.get("ctx", ctx), policy_version=kw.get("policy_version", POLICY_VERSION), query=kw.get("query", self.query))
                self.assertNotEqual(sc["key"], base_scope["key"])
                self.assertNotIn(sc["key"], seen_keys)
                seen_keys.add(sc["key"])
                self.assertEqual(len(sc["tuple"]), 7)

                # Behavioral check: warm cache populated under base scope must not serve this mutated scope.
                use_ctx = kw.get("ctx", ctx)
                orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, dict(ctx))
                first = orch.run({"requestId": f"base-{idx}", "query": self.query, "lessonId": use_ctx["lessonId"]}, verify_citations=False)
                self.assertTrue(first["emitted"])
                cached_body = first["body"]
                cache_size_before = len(orch.cache)

                # Apply mutation.
                if "ctx" in kw:
                    for k, v in kw["ctx"].items():
                        prov.context[k] = v
                if "policy_version" in kw:
                    orch.policy_version = kw["policy_version"]
                q_mut = kw.get("query", self.query)
                calls_before = adapter.call_count
                second = orch.run({"requestId": f"mut-{idx}", "query": q_mut, "lessonId": prov.context["lessonId"]}, verify_citations=False)
                self.assertFalse(second["fromCache"], f"{label} mutation wrongly served warm cache")
                self.assertNotEqual(second["body"], cached_body)
                self.assertNotEqual(second.get("cacheKey"), base_scope["key"])
                self._assert_no_secret(second, orch.cache.dump_state(), orch.events.events)
                if label in ("revision", "revocationEpoch", "policyVersion", "normalizedQueryHash"):
                    # Valid new scope -> fresh model call instead of stale cache hit.
                    self.assertEqual(adapter.call_count, calls_before + 1)
                    self.assertGreaterEqual(len(orch.cache), cache_size_before)

    def test_secret_title_absent_from_cache_key_entry_result_and_logs(self):
        ctx = dict(self.fx["policyContextBase"])
        orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, ctx)
        r1 = orch.run({"requestId": "leak-1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        r2 = orch.run({"requestId": "leak-2", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        # Force invalidation paths too.
        store.tombstone_store.add_tombstone("src-87-allow-a", 1, 2, "withdraw")
        r3 = orch.run({"requestId": "leak-3", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self._assert_no_secret(
            list(orch.cache.entries.keys()),
            orch.cache.dump_state(),
            orch.events.events,
            orch.last_prompt_envelope,
            r1,
            r2,
            r3,
            r1.get("cacheKey"),
        )

    def test_event_clock_monotonic_and_adapter_call_counter(self):
        orch, _, adapter, _, clock = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        resp = orch.run({"requestId": "ev-1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        names = [e["event"] for e in orch.events.events]
        expected_order = [
            "search_started",
            "search_finished",
            "policy_recheck_pre_prompt",
            "prompt_assembled",
            "model_call",
            "policy_recheck_pre_client",
            "response_emitted",
        ]
        pos = [names.index(ev) for ev in expected_order]
        self.assertEqual(pos, sorted(pos))
        ts = orch.events.timestamps()
        self.assertTrue(all(ts[i] < ts[i + 1] for i in range(len(ts) - 1)), ts)
        self.assertEqual(adapter.call_count, 1)
        self.assertEqual(adapter.calls[0]["chunkCount"], len(orch.last_prompt_envelope["chunks"]))
        self.assertIn(adapter.calls[0]["tools"], (None, []))
        self.assertTrue(resp["emitted"])

    def test_rag03_case1_revoke_tombstone_before_prompt(self):
        def hook(hctx):
            ep = hctx["permissionProvider"].context["revocationEpoch"] + 1
            hctx["permissionProvider"].context["revocationEpoch"] = ep
            for ch in hctx["retrievedChunks"]:
                hctx["store"].tombstone_store.add_tombstone(ch["source_id"], ch["revision"], ep, "revoke-tomb")

        orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        resp = orch.run({"requestId": "rag03-a", "query": self.query, "lessonId": "lesson-87"}, onPauseBeforePrompt=hook, verify_citations=False)
        self.assertEqual(resp["modelCallsDelta"], 0)
        self.assertEqual(adapter.call_count, 0)
        self.assertFalse(resp["emitted"])
        self.assertIn(resp["status"], ("abstain", "unavailable"))
        self.assertNotIn("prompt_assembled", [e["event"] for e in orch.events.events])
        self.assertIn("policy_recheck_pre_prompt", [e["event"] for e in orch.events.events])
        self.assertEqual(len(orch.client_stream.emittedChunks), 0)
        self._assert_no_secret(resp, orch.events.events, orch.cache.dump_state())

    def test_rag03_case1_subject_switch_same_device_before_prompt(self):
        hashes_before = compute_acl_hash(self.fx["policyContextBase"])

        def hook(hctx):
            hctx["permissionProvider"].context["subjectId"] = "other-person-same-device"
            hctx["permissionProvider"].context["aclScope"] = "acl-team-b"

        orch, prov, adapter, _, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        resp = orch.run({"requestId": "rag03-b", "query": self.query, "lessonId": "lesson-87"}, onPauseBeforePrompt=hook, verify_citations=False)
        self.assertNotEqual(compute_acl_hash(prov.context), hashes_before)
        self.assertEqual(resp["modelCallsDelta"], 0)
        self.assertEqual(adapter.call_count, 0)
        self.assertFalse(resp["emitted"])
        self.assertIn(resp["status"], ("abstain", "unavailable"))
        self._assert_no_secret(resp, orch.events.events)

    def test_rag03_case1_consent_revoked_in_pause_hook(self):
        def hook(hctx):
            hctx["permissionProvider"].context["consentState"] = "revoked"

        orch, prov, adapter, _, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        resp = orch.run({"requestId": "rag03-c", "query": self.query, "lessonId": "lesson-87"}, onPauseBeforePrompt=hook, verify_citations=False)
        self.assertEqual(resp["status"], "unavailable")
        self.assertFalse(resp["emitted"])
        self.assertEqual(adapter.call_count, 0)

    def test_rag03_case2_revoke_before_client_no_cache_and_replay_blocked(self):
        for mode in ("tombstone", "consent"):
            with self.subTest(mode=mode):
                def hook(draft, hctx):
                    if mode == "tombstone":
                        ep = hctx["permissionProvider"].context["revocationEpoch"] + 1
                        hctx["permissionProvider"].context["revocationEpoch"] = ep
                        for ch in hctx["promptChunks"]:
                            hctx["store"].tombstone_store.add_tombstone(ch["source_id"], ch["revision"], ep, "revoke-before-client")
                    else:
                        hctx["permissionProvider"].context["consentState"] = "revoked"

                orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
                req = {"requestId": "rag03-post", "query": self.query, "lessonId": "lesson-87"}
                first = orch.run(req, onPauseBeforeClient=hook, verify_citations=False)
                self.assertEqual(adapter.call_count, 1)  # model ran before pause
                self.assertFalse(first["emitted"])
                self.assertIn(first["status"], ("abstain", "unavailable"))
                self.assertEqual(first["body"], "")
                self.assertEqual(len(orch.cache), 0)
                self.assertEqual(orch.client_stream.emittedChunks, [])

                # Replay same requestId goes through fresh permission check and stays blocked.
                calls_before_replay = adapter.call_count
                replay = orch.run(req, verify_citations=False)
                self.assertFalse(replay["emitted"])
                self.assertFalse(replay["fromCache"])
                self.assertIn(replay["status"], ("abstain", "unavailable"))
                if mode == "tombstone":
                    self.assertEqual(adapter.call_count, calls_before_replay)
                self._assert_no_secret(first, replay, orch.cache.dump_state(), orch.events.events)

    def test_warm_cache_hit_and_tombstone_acl_epoch_invalidation(self):
        # 1. Warm hit without revocation.
        orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        r1 = orch.run({"requestId": "w1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        r2 = orch.run({"requestId": "w2", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertFalse(r1["fromCache"])
        self.assertTrue(r2["fromCache"])
        self.assertEqual(adapter.call_count, 1)
        self.assertEqual(r1["body"], r2["body"])

        # 2. Tombstone added WITHOUT epoch bump: cache key identical -> entry recheck rejects & evicts.
        store.tombstone_store.add_tombstone("src-87-allow-a", 1, 1, "revoke-same-epoch")
        r3 = orch.run({"requestId": "w3", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertFalse(r3["fromCache"])
        self.assertFalse(r3["emitted"])
        self.assertEqual(adapter.call_count, 1)
        stale, reason = orch.try_serve_cached_entry(r1["cacheKey"], prov.context, self.query)
        self.assertIsNone(stale)

        # 3. Epoch-only change: warm cache key mismatch for new AND old requestId.
        orch2, prov2, ad2, _, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        e1 = orch2.run({"requestId": "e1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        prov2.context["revocationEpoch"] += 1
        e_new = orch2.run({"requestId": "e-new", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        e_replay = orch2.run({"requestId": "e1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertFalse(e_new["fromCache"])
        self.assertFalse(e_replay["fromCache"])
        self.assertNotEqual(e_replay.get("cacheKey"), e1["cacheKey"])
        stale_ep, _ = orch2.try_serve_cached_entry(e1["cacheKey"], prov2.context, self.query)
        self.assertIsNone(stale_ep)

        # 4. ACL / aclHash change: old cache key rejected by ACL check on entry.
        orch3, prov3, _, _, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        a1 = orch3.run({"requestId": "a1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        prov3.context["aclScope"] = "acl-team-b"
        a_replay = orch3.run({"requestId": "a1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertFalse(a_replay["fromCache"])
        self.assertFalse(a_replay["emitted"])
        self._assert_no_secret(a_replay, a1["cacheKey"])

    def test_policy_and_tombstone_service_outage_fail_closed(self):
        # Outage BEFORE cache lookup (permission provider timeout on warm cache).
        orch, prov, adapter, store, _ = _setup(self.chunks, self.originals, dict(self.fx["policyContextBase"]))
        orch.run({"requestId": "ok-warm", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        size_before = len(orch.cache)
        prov.fail_error = TimeoutError("policy service timeout")
        r_down = orch.run({"requestId": "down-1", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertEqual(r_down["status"], "unavailable")
        self.assertFalse(r_down["emitted"])
        self.assertEqual(r_down["modelCallsDelta"], 0)
        self.assertEqual(len(orch.cache), size_before)
        prov.fail_error = None

        # Tombstone store down from start -> fail closed, no model call, no cache write.
        store.tombstone_store = FaultInjectingTombstoneStore(store.tombstone_store, fail=True)
        r_tomb_down = orch.run({"requestId": "down-2", "query": self.query, "lessonId": "lesson-87"}, verify_citations=False)
        self.assertEqual(r_tomb_down["status"], "unavailable")
        self.assertFalse(r_tomb_down["emitted"])
        self.assertEqual(r_tomb_down["reason"], "tombstone-store-unavailable")
        self.assertEqual(adapter.call_count, 1)
        self.assertEqual(len(orch.cache), size_before)

        # Tombstone outage ONLY after generation (between model call and client return).
        store.tombstone_store = FaultInjectingTombstoneStore(store.tombstone_store.inner, fail=False)
        fault_store = store.tombstone_store

        def break_tombstone(draft, hctx):
            fault_store.fail = True

        r_mid_outage = orch.run({"requestId": "down-mid", "query": self.query + " luồng mới sau sinh", "lessonId": "lesson-87"}, onPauseBeforeClient=break_tombstone, verify_citations=False)
        self.assertEqual(r_mid_outage["status"], "unavailable")
        self.assertFalse(r_mid_outage["emitted"])
        self.assertEqual(r_mid_outage["body"], "")
        self.assertEqual(r_mid_outage["citations"], [])
        self.assertEqual(len(orch.cache), size_before)

    def test_committed_evidence_json_tc87_section_consistent(self):
        ev = json.loads((_FIXTURES / "rag87-91-evidence.json").read_text(encoding="utf-8"))
        tc87 = ev["tc87"]
        self.assertTrue(tc87["rag02"]["eventClockStrictlyIncreasing"])
        self.assertEqual(tc87["rag02"]["secretTitleLeakCount"], 0)
        self.assertEqual(len(tc87["cacheKey7Components"]["mutations"]), 7)
        self.assertTrue(all(m["different"] for m in tc87["cacheKey7Components"]["mutations"]))
        self.assertEqual(tc87["rag03Case2"]["cacheSizeAfterAbort"], 0)
        self.assertEqual(tc87["rag03Case2"]["clientEmittedCount"], 0)
        self._assert_no_secret(ev)


if __name__ == "__main__":
    unittest.main()

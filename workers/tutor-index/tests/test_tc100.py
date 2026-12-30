"""TC-100 tests: rollout flags, kill-switch SLO, offline drills and 7-day model board.

Pure stdlib + pure project modules; zero Docker, zero network, zero skipped tests.
"""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
import sys
import threading
import time
import unittest

_TESTS = Path(__file__).resolve().parent
_SRC = _TESTS.parent / "src"
_FIXTURES = _TESTS.parent / "fixtures"
for _p in (str(_TESTS), str(_SRC)):
    if _p not in sys.path:
        sys.path.insert(0, str(_p))

from codenavi_tutor_index.tutor_orchestrator import (
    CountingModelAdapter,
    MutablePermissionProvider,
    OfflineTutorOrchestrator,
    SourceStore,
    VirtualEventClock,
)
from codenavi_tutor_index.tutor_rollout import (
    APPROVAL_CONFIG_FIELDS,
    DEFAULT_ROLLOUT_THRESHOLDS,
    KILL_SWITCH_SLO_MS,
    PILLARS,
    PENDING_OWNER_SIGNOFF,
    SIMULATED_OWNER_SIGNOFF,
    GuardedTutorRuntime,
    TutorRolloutController,
    buildApprovedRolloutConfig,
    buildReleaseDecisionBoard,
    computeApprovedConfigDigest,
    evaluatePillarDecision,
    generateSevenDayModelTable,
)

SOURCE_S_ID = "src-tc100-withdraw-s"
SOURCE_S_MARKER = "TC100_RETRACTED_SOURCE_S_CANARY_QZ741"
SOURCE_S_TITLE = "TC100_RETRACTED_SOURCE_S_TITLE_8K3M"
SOURCE_S_NEEDLES = (SOURCE_S_MARKER, SOURCE_S_TITLE, SOURCE_S_ID)


def _load_fixture() -> dict:
    return json.loads((_FIXTURES / "tutor87-91-sources.json").read_text(encoding="utf-8"))


def _default_approved_config(**kw) -> dict:
    params = dict(
        sourceRevision="rag-rev-tc100-v1",
        modelVersion="tutor-synthetic-model-v1",
        budgets={"dailyCapUsd": 100.0, "rolloutPercent": 0},
        cohortAllowlist=["learner-001", "learner-cohort-a", "learner-cohort-b"],
        onCallOwnerRole="tutor-oncall-role",
        evidenceReportDigest="a" * 64,
    )
    params.update(kw)
    return buildApprovedRolloutConfig(**params)


def _make_orchestrator_stack(responder=None, flags=None, rollout_cfg=None):
    fx = _load_fixture()
    chunks = [copy.deepcopy(c) for c in fx["chunks"]]
    originals = dict(fx["originalTexts"])
    a_chunk = next(c for c in chunks if c["source_id"] == "src-87-allow-a")
    s_text = f"ZQXWCALC cộng dồn tổng tạm phần tử. {SOURCE_S_MARKER} nội dung độc nhất của nguồn S sẽ bị thu hồi."
    s_chunk = dict(a_chunk)
    s_chunk.update(
        {
            "chunk_id": hashlib.sha256(s_text.encode("utf-8")).hexdigest(),
            "source_id": SOURCE_S_ID,
            "start": 0,
            "end": len(s_text),
            "content_norm": s_text,
            "text_hash": hashlib.sha256(s_text.encode("utf-8")).hexdigest(),
            "title": SOURCE_S_TITLE,
        }
    )
    originals[SOURCE_S_ID] = s_text
    # Keep S and safe A only in prefilter domain/lesson/acl scope; put S last with high lexical overlap.
    scoped_chunks = [a_chunk, s_chunk]
    for c in scoped_chunks:
        c["lesson_id"] = "lesson-87"

    ctx = dict(fx["policyContextBase"])
    provider = MutablePermissionProvider(ctx)
    store = SourceStore(scoped_chunks, originals)
    clock = VirtualEventClock(5_000_000)

    if responder is None:
        def responder(req, prompt_chunks, call_idx):
            has_s = any(c["source_id"] == SOURCE_S_ID for c in prompt_chunks)
            text = ("Gợi ý kèm dữ kiện từ nguồn S: " + SOURCE_S_MARKER) if has_s else "Gợi ý an toàn từ nguồn A được duyệt."
            return {"status": "hint", "text": text, "claims": []}

    cfg = rollout_cfg or _default_approved_config()
    rollout = TutorRolloutController(cfg, flagCacheTtlMs=2000, initialFlags=flags or {})
    inner_adapter = CountingModelAdapter(responder=responder, clock=clock)
    holder: dict = {}

    def gate_fn():
        guard = holder["guard"]
        p = guard.currentPillar
        return guard.gateForAdapter(p, ctx["subjectId"], cfg["sourceRevision"])

    from codenavi_tutor_index.tutor_rollout import GatedModelAdapter

    gated = GatedModelAdapter(inner_adapter, gate_fn)
    orch = OfflineTutorOrchestrator(scoped_chunks, store, provider, gated, clock=clock)
    guard = GuardedTutorRuntime(orch, rollout)
    holder["guard"] = guard
    return {
        "fx": fx,
        "rollout": rollout,
        "orch": orch,
        "store": store,
        "guard": guard,
        "gated": gated,
        "inner": inner_adapter,
        "provider": provider,
        "ctx": ctx,
        "chunks": scoped_chunks,
        "revision": cfg["sourceRevision"],
    }


def run_tc100_end_to_end_drill() -> dict:
    """Full TC-100 scenario executed against real OfflineTutorOrchestrator."""
    st = _make_orchestrator_stack(flags={"algorithm": True, "sql": True, "patterns": True, "system-design": True})
    guard = st["guard"]
    orch = st["orch"]
    rollout = st["rollout"]
    rev = st["revision"]
    user = st["ctx"]["subjectId"]
    query = st["fx"]["tc87Query"]

    # 1) Warm cache containing source S marker (proves cache genuinely holds S before revocation).
    warm1 = guard.ask("algorithm", user, query, "warm-s-1", sourceRevision=rev, verify_citations=False)
    warm2 = guard.ask("algorithm", user, "tổng tạm khởi tạo tổng bằng 0", "warm-s-2", sourceRevision=rev, verify_citations=False)
    cache_before_blob = json.dumps(orch.cache.dump_state(), ensure_ascii=False)
    warm_cache_size = len(orch.cache)
    warm_cache_had_s_marker = SOURCE_S_MARKER in cache_before_blob
    inner_calls_after_warm = st["inner"].call_count

    # 2) Start algorithm turn; inside onPauseBeforePrompt revoke S -> bump epoch -> killSwitch cache -> disconnect provider.
    hook_record: dict = {}

    def on_pause_before_prompt(hook_ctx):
        rev_res = rollout.revokeSource(SOURCE_S_ID, 1, store=st["store"], reason="source-withdrawn", orchestrator=orch, purgeCache=False)
        # Sync permission context revocationEpoch with real tombstone epoch.
        st["provider"].context["revocationEpoch"] = rev_res["revocationEpoch"]
        ks_res = rollout.killSwitch("algorithm", reason="source-revoked-mid-turn", orchestrator=orch)
        guard.disconnectProvider("provider-disconnected-after-source-revocation")
        hook_record.update({"revoke": rev_res, "killSwitch": ks_res})

    emitted_before_drill = len(orch.client_stream.emittedChunks)
    drill_resp = guard.ask(
        "algorithm",
        user,
        query + " diễn tập thu hồi giữa lượt",
        "drill-algorithm-mid-turn",
        sourceRevision=rev,
        onPauseBeforePrompt=on_pause_before_prompt,
        verify_citations=False,
    )
    emitted_after_drill = orch.client_stream.emittedChunks[emitted_before_drill:]
    inner_calls_after_drill = st["inner"].call_count
    provider_calls_during_drill_turn = inner_calls_after_drill - inner_calls_after_warm

    # 3) After S revoked and provider cut: all 4 pillars run/submit via baseline flow and static tutor fallback.
    pillar_flow = {}
    tutor_after_cut = {}
    inner_before_post = st["inner"].call_count
    for p in PILLARS:
        run_results = [guard.learningFlow.run(p, problemId=f"{p}-p1") for _ in range(10)]
        submit_results = [guard.learningFlow.submit(p, problemId=f"{p}-p1") for _ in range(10)]
        run_ok_count = sum(1 for r in run_results if r["runOk"] and r["ok"])
        submit_ok_count = sum(1 for r in submit_results if r["submitOk"] and r["ok"])
        t_out = guard.ask(p, user, query, f"post-cut-tutor-{p}", sourceRevision=rev)
        tutor_after_cut[p] = {
            "status": t_out["status"],
            "origin": t_out["origin"],
            "providerCalled": t_out["providerCalled"],
        }
        pillar_flow[p] = {
            "runCalls": len(run_results),
            "submitCalls": len(submit_results),
            "runOkCount": run_ok_count,
            "submitOkCount": submit_ok_count,
            "runSuccessRate": run_ok_count / len(run_results),
            "submitSuccessRate": submit_ok_count / len(submit_results),
        }
    inner_calls_post_cut = st["inner"].call_count - inner_before_post

    client_cache_json = json.dumps(
        {
            "clientResponse": drill_resp,
            "postCutTutorResponses": tutor_after_cut,
            "postDrillClientStreamEmissions": emitted_after_drill,
            "cacheStateAfterPurge": orch.cache.dump_state(),
            "lastPromptEnvelopeAfterHook": orch.last_prompt_envelope,
        },
        ensure_ascii=False,
    )
    leaked_strings = [n for n in SOURCE_S_NEEDLES if n in client_cache_json]
    leak_occurrences = sum(client_cache_json.count(n) for n in SOURCE_S_NEEDLES)
    tombstone_rows = st["store"].tombstone_store.list_tombstones()

    return {
        "warmCacheSize": warm_cache_size,
        "warmCacheHadSourceSMarker": warm_cache_had_s_marker,
        "tombstoneCount": len(tombstone_rows),
        "revocationEpochAfter": rollout.revocationEpoch,
        "killSwitchCachePurgeCount": hook_record["killSwitch"]["cachePurgeCount"],
        "killSwitchScoreWritePathTouched": hook_record["killSwitch"]["scoreWritePathTouched"],
        "providerCut": guard.providerCut,
        "drillResponse": drill_resp,
        "providerCallsDuringDrillTurnAfterCut": provider_calls_during_drill_turn,
        "gatedAdapterBlockedCalls": st["gated"].blockedCalls,
        "providerCallsAfterCutAcross4Pillars": inner_calls_post_cut,
        "providerCallsAfterCutField": guard.providerCallsAfterCut,
        "leakedStrings": leaked_strings,
        "leakedStringCount": len(leaked_strings),
        "leakOccurrences": leak_occurrences,
        "cacheSizeAfterPurge": len(orch.cache),
        "pillarFlow": pillar_flow,
        "tutorAfterCut": tutor_after_cut,
    }


class TestTc100FlagsAndConfigDigest(unittest.TestCase):
    def test_exact_four_pillar_flags_and_sql_only_open(self):
        self.assertEqual(set(PILLARS), {"algorithm", "sql", "patterns", "system-design"})
        cfg = _default_approved_config()
        ctl = TutorRolloutController(cfg, initialFlags={"sql": True})
        self.assertEqual(set(ctl.flags.keys()), set(PILLARS))
        rev = cfg["sourceRevision"]
        self.assertTrue(ctl.isEnabled("sql", "learner-cohort-a", rev))
        for other in ("algorithm", "patterns", "system-design"):
            self.assertFalse(ctl.isEnabled(other, "learner-cohort-a", rev))

    def test_cohort_allowlist_percent_bucket_and_source_revision_lock(self):
        cfg = _default_approved_config(cohortAllowlist=["allowed-u"], budgets={"dailyCapUsd": 100, "rolloutPercent": 40})
        ctl = TutorRolloutController(cfg, initialFlags={"algorithm": True})
        rev = cfg["sourceRevision"]
        self.assertTrue(ctl.isEnabled("algorithm", "allowed-u", rev))
        self.assertFalse(ctl.isEnabled("algorithm", "allowed-u", "wrong-revision"))
        # Stable bucket membership for 1000 users.
        first = [ctl.isEnabled("algorithm", f"u-{i}", rev) for i in range(1000)]
        second = [ctl.isEnabled("algorithm", f"u-{i}", rev) for i in range(1000)]
        self.assertEqual(first, second)
        ratio = sum(first) / len(first)
        self.assertGreater(ratio, 0.30)
        self.assertLess(ratio, 0.50)
        # Non-allowlist below percent enabled; above percent disabled.
        gate = ctl.evaluateGate("algorithm", "allowed-u", "wrong-revision")
        self.assertEqual(gate["code"] if "code" in gate else gate["reason"], "SOURCE_REVISION_MISMATCH")

    def test_approved_config_digest_six_fields_drift_lock(self):
        cfg = _default_approved_config()
        d0 = computeApprovedConfigDigest(cfg)
        self.assertEqual(set(cfg.keys()), set(APPROVAL_CONFIG_FIELDS))
        ctl = TutorRolloutController(cfg, initialFlags={"algorithm": True})
        rev = cfg["sourceRevision"]
        self.assertTrue(ctl.isEnabled("algorithm", "learner-cohort-a", rev))
        for field in APPROVAL_CONFIG_FIELDS:
            tampered = copy.deepcopy(cfg)
            if field == "budgets":
                tampered[field] = {**tampered[field], "dailyCapUsd": 999}
            elif field == "cohortAllowlist":
                tampered[field] = tampered[field] + ["intruder"]
            else:
                tampered[field] = f"{tampered[field]}-tampered"
            self.assertNotEqual(computeApprovedConfigDigest(tampered), d0)
            gate = ctl.evaluateGate("algorithm", "learner-cohort-a", rev, configOverride=tampered)
            self.assertFalse(gate["enabled"])
            self.assertTrue(gate["configurationDrift"])
            self.assertEqual(gate["reason"], "CONFIGURATION_DRIFT")
        # Mutating live workingConfig without updating approved digest also fails closed.
        ctl.workingConfig["modelVersion"] = "unapproved-model"
        self.assertFalse(ctl.isEnabled("algorithm", "learner-cohort-a", rev))
        self.assertFalse(ctl.workingConfig == ctl.approvedConfigSnapshot)
        # digestOverride mismatch rejected even if workingConfig restored.
        ctl.workingConfig = copy.deepcopy(cfg)
        self.assertTrue(ctl.isEnabled("algorithm", "learner-cohort-a", rev))
        self.assertFalse(ctl.isEnabled("algorithm", "learner-cohort-a", rev, digestOverride="0" * 64))

    def test_owner_signoff_explicitly_simulated_and_source_revision_per_pillar_map(self):
        rev_map = {p: f"rev-{p}-1" for p in PILLARS}
        cfg = _default_approved_config(sourceRevision=rev_map)
        ctl = TutorRolloutController(cfg, initialFlags={"sql": True})
        self.assertEqual(ctl.ownerSignOff, SIMULATED_OWNER_SIGNOFF)
        self.assertFalse(ctl.realOwnerSignOff)
        self.assertFalse(ctl.productionReleaseAuthorized)
        self.assertTrue(ctl.isEnabled("sql", "learner-cohort-a", "rev-sql-1"))
        self.assertFalse(ctl.isEnabled("sql", "learner-cohort-a", "rev-sql-2"))


class TestTc100KillSwitchAndPropagation(unittest.TestCase):
    def test_kill_switch_purges_cache_static_fallback_and_no_score_write(self):
        def grounded_responder(req, prompt_chunks, call_idx):
            ch = prompt_chunks[0]
            quote = ch["content_norm"]
            return {
                "status": "hint",
                "text": "Gợi ý có trích dẫn nguồn hợp lệ.",
                "claims": [
                    {
                        "claimId": "c1",
                        "mainClaim": True,
                        "text": "Gợi ý có trích dẫn nguồn hợp lệ.",
                        "citationId": ch["chunk_id"],
                        "start": ch["start"],
                        "end": ch["end"],
                        "quote": quote,
                        "supportingText": quote,
                    }
                ],
            }

        st = _make_orchestrator_stack(responder=grounded_responder, flags={"algorithm": True})
        guard = st["guard"]
        rev = st["revision"]
        user = st["ctx"]["subjectId"]
        warm = guard.ask("algorithm", user, st["fx"]["tc87Query"], "warm-kill", sourceRevision=rev)
        self.assertEqual(warm["status"], "hint")
        self.assertGreater(len(st["orch"].cache), 0)
        score_owner_log = [{"submissionId": "sub-before", "score": 100, "owner": "judging-core"}]
        snapshot_before = copy.deepcopy(score_owner_log)

        ks = st["rollout"].killSwitch("algorithm", reason="manual-kill", orchestrator=st["orch"])
        self.assertGreater(ks["cachePurgeCount"], 0)
        self.assertEqual(len(st["orch"].cache), 0)
        self.assertFalse(ks["scoreWritePathTouched"])
        self.assertEqual(score_owner_log, snapshot_before)

        # After kill, guarded tutor returns static hint without calling model provider.
        inner_before = st["inner"].call_count
        after = guard.ask("algorithm", user, st["fx"]["tc87Query"], "after-kill", sourceRevision=rev)
        self.assertEqual(after["origin"], "author_fallback")
        self.assertEqual(after["status"], "static_hint")
        self.assertFalse(after["providerCalled"])
        self.assertEqual(st["inner"].call_count, inner_before)

    def test_virtual_clock_worker_cache_propagation_under_60s(self):
        cfg = _default_approved_config()
        ctl = TutorRolloutController(cfg, flagCacheTtlMs=2000, initialFlags={p: True for p in PILLARS})
        workers = [ctl.registerWorker(f"w-{i}") for i in range(4)]
        rev = cfg["sourceRevision"]
        user = "learner-cohort-a"
        # Warm worker local caches while flags on.
        for w in workers:
            for p in PILLARS:
                self.assertTrue(w.aiAvailable(p, user, rev))
        ks = ctl.killSwitch("all", reason="global-drill-kill")
        self.assertTrue(ks["all"])
        prop_ms = ctl.measureVirtualWorkerConvergenceMs(user, rev, list(PILLARS))
        self.assertEqual(prop_ms, 2000)
        self.assertLess(prop_ms, KILL_SWITCH_SLO_MS)
        for w in workers:
            for p in PILLARS:
                self.assertFalse(w.aiAvailable(p, user, rev))

    def test_real_threads_wall_clock_kill_switch_propagation_under_60s(self):
        cfg = _default_approved_config()
        ctl = TutorRolloutController(cfg, flagCacheTtlMs=200, initialFlags={p: True for p in PILLARS})
        workers = [ctl.registerWorker(f"wall-w-{i}", ttlMs=200) for i in range(4)]
        rev = cfg["sourceRevision"]
        user = "learner-cohort-a"
        for w in workers:
            self.assertTrue(w.aiAvailable(PILLARS[int(w.workerId.split("-")[-1]) % 4], user, rev))

        barrier = threading.Barrier(4)
        stop_times_ms: list[float] = [0.0] * 4
        errors: list[Exception] = []
        t_origin = time.perf_counter()

        def poller(idx: int):
            try:
                p = PILLARS[idx]
                barrier.wait(timeout=5)
                while True:
                    if not workers[idx].aiAvailable(p, user, rev):
                        stop_times_ms[idx] = (time.perf_counter() - t_origin) * 1000.0
                        return
                    time.sleep(0.005)
            except Exception as exc:
                errors.append(exc)

        threads = [threading.Thread(target=poller, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        # Synchronize origin timestamp on main after barrier warmed; use perf_counter delta after kill.
        time.sleep(0.03)
        t_kill = time.perf_counter()
        t_origin = t_kill
        ctl.killSwitch("all", reason="wall-clock-drill-kill")
        for t in threads:
            t.join(timeout=10)
        self.assertFalse(errors)
        self.assertFalse(any(t.is_alive() for t in threads))
        wall_prop_ms = max(stop_times_ms)
        self.assertGreater(wall_prop_ms, 0)
        self.assertLess(wall_prop_ms, KILL_SWITCH_SLO_MS)
        TestTc100KillSwitchAndPropagation.lastMeasuredWallPropagationMs = round(wall_prop_ms, 3)

    def test_scoped_kill_switch_and_rollback_to_static_per_pillar(self):
        cfg = _default_approved_config()
        ctl = TutorRolloutController(cfg, flagCacheTtlMs=2000, initialFlags={p: True for p in PILLARS})
        rev = cfg["sourceRevision"]
        w = ctl.registerWorker("w-scope")
        user = "learner-cohort-a"
        for p in PILLARS:
            self.assertTrue(w.aiAvailable(p, user, rev))
        # Kill only sql: algorithm remains enabled for users.
        ks_sql = ctl.killSwitch(["sql"], reason="scoped-sql-incident")
        self.assertFalse(ks_sql["all"])
        self.assertFalse(ctl.isEnabled("sql", user, rev))
        self.assertTrue(ctl.isEnabled("algorithm", user, rev))

        rb = ctl.rollbackToStatic("algorithm", user=user, sourceRevision=rev)
        self.assertTrue(rb["rollbackToStatic"])
        self.assertEqual(rb["mode"], "static_hint")
        self.assertLess(rb["propagationMs"], KILL_SWITCH_SLO_MS)
        self.assertFalse(ctl.isEnabled("algorithm", user, rev))
        # patterns and system-design still unaffected until global cut.
        self.assertTrue(ctl.isEnabled("patterns", user, rev))
        rb_all = ctl.rollbackToStatic("patterns", user=user, sourceRevision=rev)
        self.assertTrue(rb_all["propagationUnder60s"])


class TestTc100EndToEndDrills(unittest.TestCase):
    def test_tc100_source_revoked_mid_turn_then_provider_cut_zero_leak_four_pillars_flow(self):
        r = run_tc100_end_to_end_drill()
        self.assertTrue(r["warmCacheHadSourceSMarker"])
        self.assertGreater(r["warmCacheSize"], 0)
        self.assertEqual(r["tombstoneCount"], 1)
        self.assertGreater(r["killSwitchCachePurgeCount"], 0)
        self.assertFalse(r["killSwitchScoreWritePathTouched"])
        self.assertTrue(r["providerCut"])
        self.assertEqual(r["leakedStringCount"], 0)
        self.assertEqual(r["leakOccurrences"], 0)
        self.assertEqual(r["cacheSizeAfterPurge"], 0)
        self.assertIn(r["drillResponse"]["status"], ("abstain", "static_hint", "unavailable"))
        self.assertEqual(r["drillResponse"]["origin"], "author_fallback")
        # Provider cut after hook: 0 provider calls during remaining drill turn and after cut.
        self.assertEqual(r["providerCallsDuringDrillTurnAfterCut"], 0)
        self.assertEqual(r["providerCallsAfterCutAcross4Pillars"], 0)
        self.assertEqual(r["gatedAdapterBlockedCalls"], 1)

        for p in PILLARS:
            flow = r["pillarFlow"][p]
            self.assertEqual(flow["runSuccessRate"], 1.0)
            self.assertEqual(flow["submitSuccessRate"], 1.0)
            self.assertEqual(r["tutorAfterCut"][p]["origin"], "author_fallback")
            self.assertFalse(r["tutorAfterCut"][p]["providerCalled"])

    def test_tc100_on_pause_before_client_revocation_blocks_model_draft_before_emit(self):
        st = _make_orchestrator_stack(flags={"algorithm": True})
        guard = st["guard"]
        orch = st["orch"]
        rollout = st["rollout"]
        rev = st["revision"]
        user = st["ctx"]["subjectId"]
        query = st["fx"]["tc87Query"]
        # Warm one cache entry first, emitted to client BEFORE drill begins.
        guard.ask("algorithm", user, query, "warm-before-client", sourceRevision=rev)
        emitted_before = len(orch.client_stream.emittedChunks)
        inner_before_turn = st["inner"].call_count

        def hook_after_generation(draft, hook_ctx):
            # Model draft echoes source S; source is revoked and provider cut before client emission.
            draft["text"] = f"Draft chứa {SOURCE_S_MARKER}"
            rollout.revokeSource(SOURCE_S_ID, 1, store=st["store"], orchestrator=orch)
            st["provider"].context["revocationEpoch"] = rollout.revocationEpoch
            rollout.killSwitch("algorithm", reason="revoked-before-client-hook", orchestrator=orch)
            guard.disconnectProvider()

        out = guard.ask(
            "algorithm",
            user,
            query + " sau khi model sinh nháp",
            "drill-onpause-client",
            sourceRevision=rev,
            onPauseBeforeClient=hook_after_generation,
            verify_citations=False,
        )
        post_stream = orch.client_stream.emittedChunks[emitted_before:]
        blob = json.dumps({"out": out, "postStream": post_stream, "cache": orch.cache.dump_state()}, ensure_ascii=False)
        for needle in SOURCE_S_NEEDLES:
            self.assertNotIn(needle, blob)
        self.assertEqual(out["origin"], "author_fallback")
        # Orchestrator internal reason was revoked-before-client or provider halt, and nothing leaked to stream.
        self.assertEqual(len(post_stream), 0)
        self.assertTrue(guard.providerCut)
        self.assertEqual(guard.providerCallsAfterCut, 0)
        # Model ran once BEFORE the mid-turn hook cut provider; after cut 0 additional calls.
        self.assertEqual(st["inner"].call_count - inner_before_turn, 1)
        self.assertGreater(rollout.revocationEpoch, 1)

    def test_fresh_orchestrator_after_source_revoke_never_retrieves_revoked_source(self):
        st1 = _make_orchestrator_stack(flags={"algorithm": True})
        rev_info = st1["rollout"].revokeSource(SOURCE_S_ID, 1, store=st1["store"], reason="owner-withdrawal")
        self.assertGreaterEqual(rev_info["tombstoneCount"], 1)
        # Build second orchestrator sharing real store/tombstone_store (new process simulation).
        st2 = _make_orchestrator_stack(flags={"algorithm": True})
        st2["store"].tombstone_store = st1["store"].tombstone_store
        ctx2 = dict(st1["ctx"])
        ctx2["revocationEpoch"] = rev_info["revocationEpoch"]
        provider2 = MutablePermissionProvider(ctx2)
        clock2 = VirtualEventClock(9_000_000)
        adapter2 = CountingModelAdapter(clock=clock2)
        orch2 = OfflineTutorOrchestrator(st2["chunks"], st2["store"], provider2, adapter2, clock=clock2)
        resp = orch2.run({"requestId": "fresh-1", "query": st1["fx"]["tc87Query"]}, verify_citations=False)
        self.assertEqual(adapter2.call_count, 1)
        sent_ids = adapter2.calls[0]["chunkIds"]
        s_ids = {c["chunk_id"] for c in st2["chunks"] if c["source_id"] == SOURCE_S_ID}
        self.assertFalse(set(sent_ids) & s_ids)
        self.assertNotIn(SOURCE_S_MARKER, json.dumps(resp, ensure_ascii=False))


class TestTc100SevenDayModelBoard(unittest.TestCase):
    def test_table_has_28_rows_7_per_pillar_with_labels_and_metrics(self):
        rows = generateSevenDayModelTable()
        self.assertEqual(len(rows), 28)
        self.assertEqual({r["pillar"] for r in rows}, set(PILLARS))
        for p in PILLARS:
            sub = [r for r in rows if r["pillar"] == p]
            self.assertEqual(len(sub), 7)
            self.assertEqual(sorted(r["virtualDay"] for r in sub), list(range(1, 8)))
        for r in rows:
            self.assertEqual(r["provenance"], "synthetic-7d-model")
            self.assertEqual(r["evidenceLabel"], "synthetic-7d-model")
            self.assertFalse(r["realObservation"])
            for k in ("selfSolveWithoutAiRate", "wrongOrRejectedCitationRate", "costUsd", "p95Ms", "submissionSuccessRate", "baselineSubmissionSuccessRate"):
                self.assertIn(k, r)
                self.assertIsInstance(r[k], (int, float))

    def test_default_board_decisions_independent_and_invertible(self):
        rows = generateSevenDayModelTable()
        board = buildReleaseDecisionBoard(rows)
        self.assertEqual(board["decisionByPillar"]["algorithm"], "continue_scoped")
        self.assertEqual(board["decisionByPillar"]["patterns"], "continue_scoped")
        self.assertEqual(board["decisionByPillar"]["sql"], "rollback_to_static")
        self.assertEqual(board["decisionByPillar"]["system-design"], "hold")
        self.assertFalse(board["productionReleaseAuthorized"])
        self.assertEqual(board["signOffStatus"], PENDING_OWNER_SIGNOFF)
        self.assertEqual(board["realSevenDayProductionObservation"], "NOT_RUN")

        # Invert data: pass sql rows under algorithm -> rollback; algorithm rows under sql -> continue.
        algo_rows = [r for r in rows if r["pillar"] == "algorithm"]
        sql_rows = [r for r in rows if r["pillar"] == "sql"]
        self.assertEqual(evaluatePillarDecision("algorithm", sql_rows)["decision"], "rollback_to_static")
        self.assertEqual(evaluatePillarDecision("sql", algo_rows)["decision"], "continue_scoped")
        self.assertEqual(evaluatePillarDecision("sql", sql_rows)["pillar"], "sql")

        # Flip system-design p95 down to healthy -> continue_scoped.
        fixed_sd = [{**r, "p95Ms": 1500} for r in rows if r["pillar"] == "system-design"]
        self.assertEqual(evaluatePillarDecision("system-design", fixed_sd)["decision"], "continue_scoped")
        # Flip algorithm single day cost above hard cap -> rollback_to_static.
        spike_algo = [dict(r, costUsd=(99.0 if r["virtualDay"] == 3 else r["costUsd"])) for r in algo_rows]
        self.assertEqual(evaluatePillarDecision("algorithm", spike_algo)["decision"], "rollback_to_static")

    def test_thresholds_submission_drop_citation_spike_and_short_window(self):
        rows = generateSevenDayModelTable()
        algo = [r for r in rows if r["pillar"] == "algorithm"]
        sub_drop = [dict(r, submissionSuccessRate=(0.85 if r["virtualDay"] == 6 else r["submissionSuccessRate"])) for r in algo]
        d_sub = evaluatePillarDecision("algorithm", sub_drop)
        self.assertEqual(d_sub["decision"], "rollback_to_static")
        self.assertIn("SUBMISSION_SUCCESS_REGRESSION_EXCEEDED", d_sub["reasons"])

        cite_spike = [dict(r, wrongOrRejectedCitationRate=0.09) for r in algo]
        self.assertEqual(evaluatePillarDecision("algorithm", cite_spike)["decision"], "rollback_to_static")

        short = algo[:5]
        d_short = evaluatePillarDecision("algorithm", short)
        self.assertEqual(d_short["decision"], "hold")
        self.assertIn("FEWER_THAN_7_MODEL_DAYS", d_short["reasons"])

        # Custom thresholds change decision for same unchanged data.
        strict_th = {**DEFAULT_ROLLOUT_THRESHOLDS, "warnP95Ms": 1400}
        self.assertEqual(evaluatePillarDecision("algorithm", algo, strict_th)["decision"], "hold")


class TestTc100EvidenceFixture(unittest.TestCase):
    def test_deterministic_fixture_matches_live_drill_and_board(self):
        fx = json.loads((_FIXTURES / "tutor-ops-93-94-100-evidence.json").read_text(encoding="utf-8"))
        sec = fx["tc100"]
        live_drill = run_tc100_end_to_end_drill()
        self.assertEqual(sec["tc100Drill"], live_drill)
        self.assertEqual(sec["tc100Drill"]["leakedStringCount"], 0)
        board = buildReleaseDecisionBoard(generateSevenDayModelTable())
        self.assertEqual(sec["sevenDayModelBoard"], board)
        self.assertEqual(sec["virtualKillSwitchPropagationMs"], 2000)


TestTc100KillSwitchAndPropagation.lastMeasuredWallPropagationMs = 0.0

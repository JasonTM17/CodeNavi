"""TC-100 offline revocation/tombstone drill handlers (fixtures, stacks and interleavings).

Pure Python stdlib + pure project modules; zero Docker, zero network, zero skips.
Moved out of tc100_bridge.py to keep each module <= 600 LOC.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

from .tutor_orchestrator import (
    CountingModelAdapter,
    MutablePermissionProvider,
    OfflineTutorOrchestrator,
    SourceStore,
    VirtualEventClock,
)
from .tutor_rollout import (
    GatedModelAdapter,
    GuardedTutorRuntime,
    PILLARS,
    TutorRolloutController,
    buildApprovedRolloutConfig,
)

SOURCE_S_ID = "src-tc100-ext-revoked-s"
SOURCE_S_CANARY = "REVOKED_SOURCE_SECRET_CANARY_100"
SOURCE_S_TITLE = "TC100_EXT_REVOKED_SOURCE_S_TITLE"
SAFE_SOURCE_ID = "src-87-allow-a"
QUERY_TOKEN = "tc100flowbridge"
NEEDLES = (SOURCE_S_CANARY, SOURCE_S_TITLE, SOURCE_S_ID)

def canonical_bytes(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")

def write_stdout_line(obj: Any) -> bytes:
    return canonical_bytes(obj) + b"\n"

def _fixture() -> dict[str, Any]:
    here = Path(__file__).resolve().parent
    fx_path = here.parent.parent / "fixtures" / "tutor87-91-sources.json"
    return json.loads(fx_path.read_text(encoding="utf-8"))

def _pillar_query(pillar: str) -> str:
    return f"{QUERY_TOKEN} {pillar} lesson reference steps"

def _build_chunks(fx: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, str], str]:
    a_chunk = next(c for c in fx["chunks"] if c["source_id"] == SAFE_SOURCE_ID)
    s_text = f"{QUERY_TOKEN} withdrawable source S reference lesson notes. {SOURCE_S_CANARY}"
    r_text = f"{QUERY_TOKEN} approved source R reference lesson notes for safe study fallback."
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
            "lesson_id": a_chunk.get("lesson_id", "lesson-87"),
        }
    )
    r_chunk = dict(a_chunk)
    r_chunk.update(
        {
            "chunk_id": hashlib.sha256(r_text.encode("utf-8")).hexdigest(),
            "content_norm": r_text,
            "start": 0,
            "end": len(r_text),
            "text_hash": hashlib.sha256(r_text.encode("utf-8")).hexdigest(),
        }
    )
    originals = {SOURCE_S_ID: s_text, SAFE_SOURCE_ID: r_text}
    return [s_chunk, r_chunk], originals, s_chunk["chunk_id"]

def _needle_counts(payload: Any) -> dict[str, int]:
    blob = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    return {
        "canary": blob.count(SOURCE_S_CANARY),
        "sourceTitle": blob.count(SOURCE_S_TITLE),
        "sourceId": blob.count(SOURCE_S_ID),
    }

def _total_leaks(payload: Any, s_chunk_id: str) -> int:
    counts = _needle_counts(payload)
    s_chunk_occ = json.dumps(payload, ensure_ascii=False).count(s_chunk_id)
    return sum(counts.values()) + s_chunk_occ

def _response_public_fields(resp: dict[str, Any], s_chunk_id: str) -> dict[str, Any]:
    citations = resp.get("citations") or []
    cites_s = any(
        isinstance(c, dict)
        and (c.get("sourceId") == SOURCE_S_ID or SOURCE_S_ID in str(c.get("url", "")))
        for c in citations
    )
    counts = _needle_counts(resp)
    return {
        "status": resp.get("status"),
        "mode": resp.get("mode"),
        "origin": resp.get("origin"),
        "fallbackReason": resp.get("fallbackReason"),
        "providerCalled": bool(resp.get("providerCalled")),
        "scoreWritePathTouched": bool(resp.get("scoreWritePathTouched")),
        "canContinueSubmission": bool(resp.get("canContinueSubmission", True)),
        "citationCount": len(citations) if isinstance(citations, list) else 0,
        "citesRevokedSource": cites_s,
        "canaryOccurrences": counts["canary"] + counts["sourceTitle"] + counts["sourceId"],
        "sChunkIdOccurrences": json.dumps(resp, ensure_ascii=False).count(s_chunk_id),
        "text": resp.get("text", resp.get("body", "")),
    }

def _grounded_claims(prompt_chunks: list[dict[str, Any]], text: str) -> list[dict[str, Any]]:
    if not prompt_chunks:
        return []
    ch = prompt_chunks[0]
    quote = ch["content_norm"]
    return [
        {
            "claimId": "c1",
            "mainClaim": True,
            "text": text,
            "citationId": ch["chunk_id"],
            "start": ch["start"],
            "end": ch["end"],
            "quote": quote,
            "supportingText": quote,
        }
    ]

def _make_stack(responder: Callable[[dict[str, Any], list[dict[str, Any]], int], dict[str, Any]], config: dict[str, Any] | None = None) -> dict[str, Any]:
    cfg_in = dict(config or {})
    fx = _fixture()
    chunks, originals, s_chunk_id = _build_chunks(fx)
    originals.update(dict(fx.get("originalTexts") or {}))
    originals[SOURCE_S_ID] = chunks[0]["content_norm"]
    lesson_id = str(chunks[0].get("lesson_id", "lesson-87"))
    for c in chunks:
        c["lesson_id"] = lesson_id

    ctx = dict(fx["policyContextBase"])
    ctx["lessonId"] = lesson_id
    provider = MutablePermissionProvider(ctx)
    store = SourceStore(chunks, originals)
    clock = VirtualEventClock(5_000_000)

    source_revision = cfg_in.get("sourceRevision", "rag-rev-tc100-bridge-v1")
    cfg = buildApprovedRolloutConfig(
        sourceRevision=source_revision,
        modelVersion=cfg_in.get("modelVersion", "tutor-model-synthetic-v1"),
        budgets={"dailyCapUsd": 100.0, "rolloutPercent": 0},
        cohortAllowlist=["learner-001", "learner-cohort-a"],
        onCallOwnerRole="tutor-oncall-role",
        evidenceReportDigest="b" * 64,
    )
    rollout = TutorRolloutController(cfg, flagCacheTtlMs=2000, initialFlags={p: True for p in PILLARS})
    inner = CountingModelAdapter(responder=responder, clock=clock)
    holder: dict[str, Any] = {}

    def gate_fn() -> tuple[bool, str]:
        guard = holder["guard"]
        return guard.gateForAdapter(guard.currentPillar, ctx["subjectId"], source_revision)

    gated = GatedModelAdapter(inner, gate_fn)
    orch = OfflineTutorOrchestrator(chunks, store, provider, gated, clock=clock)
    guard = GuardedTutorRuntime(orch, rollout)
    holder["guard"] = guard
    return {
        "fx": fx,
        "chunks": chunks,
        "s_chunk_id": s_chunk_id,
        "store": store,
        "provider": provider,
        "ctx": ctx,
        "rollout": rollout,
        "inner": inner,
        "gated": gated,
        "orch": orch,
        "guard": guard,
        "revision": source_revision,
        "user": str(ctx["subjectId"]),
    }

def _revoke_and_cut(st: dict[str, Any], purge_cache: bool = True) -> dict[str, Any]:
    rollout: TutorRolloutController = st["rollout"]
    epoch_before = rollout.revocationEpoch
    rev = rollout.revokeSource(
        SOURCE_S_ID,
        1,
        store=st["store"],
        reason="source-withdrawn-tc100",
        orchestrator=st["orch"],
        purgeCache=purge_cache,
    )
    st["provider"].context["revocationEpoch"] = rev["revocationEpoch"]
    guard: GuardedTutorRuntime = st["guard"]
    guard.disconnectProvider("provider-disconnected-after-source-revocation")
    st["provider"].context["revocationEpoch"] = rollout.revocationEpoch
    tombstones = st["store"].tombstone_store.list_tombstones()
    tomb_for_s = [t for t in tombstones if t.get("sourceId") == SOURCE_S_ID]
    return {
        "epochBefore": int(epoch_before),
        "epochAfter": int(rev["revocationEpoch"]),
        "revocationEpochField": int(rollout.revocationEpoch),
        "tombstoneRecorded": bool(rev["tombstoneRecorded"]),
        "tombstoneCountForS": len(tomb_for_s),
        "tombstoneEpoch": int(tomb_for_s[0]["revocationEpoch"]) if tomb_for_s else 0,
        "revokedCacheEntries": int(rev["revokedCacheEntries"]),
        "providerCut": bool(guard.providerCut),
        "providerEnabledFlag": bool(rollout.providerEnabled),
        "innerModelCallsAtCut": int(st["inner"].call_count),
    }

def run_offline_interleavings(config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Run both mid-turn pause interleavings on real orchestrator + rollout guard."""
    interleavings: list[dict[str, Any]] = []
    for pause_kind in ("onPauseBeforePrompt", "onPauseBeforeClient"):
        emit_state = {"emitS": True}

        def local_responder(req: dict[str, Any], prompt_chunks: list[dict[str, Any]], call_idx: int) -> dict[str, Any]:
            has_s = any(c["source_id"] == SOURCE_S_ID for c in prompt_chunks)
            if has_s and emit_state["emitS"]:
                text = f"Goi y tu nguon S: {SOURCE_S_CANARY} {SOURCE_S_ID}"
            else:
                text = "Goi y an toan tu nguon R da duoc duyet."
            return {"status": "hint", "text": text, "claims": _grounded_claims(prompt_chunks, text)}

        st = _make_stack(local_responder, config)
        guard: GuardedTutorRuntime = st["guard"]
        orch: OfflineTutorOrchestrator = st["orch"]
        rollout: TutorRolloutController = st["rollout"]
        rev = st["revision"]
        user = st["user"]

        warm_responses = [guard.ask(p, user, _pillar_query(p), f"warm-{pause_kind}-{p}", sourceRevision=rev) for p in PILLARS]
        emit_state["emitS"] = False
        cache_blob_before = json.dumps(orch.cache.dump_state(), ensure_ascii=False)
        warm_cache_had_canary = SOURCE_S_CANARY in cache_blob_before and SOURCE_S_ID in cache_blob_before
        cache_size_before = len(orch.cache)

        hook_once = {"done": False}
        cut_info: dict[str, Any] = {}

        if pause_kind == "onPauseBeforePrompt":
            def hook_a(hook_ctx: dict[str, Any]) -> None:
                if hook_once["done"]:
                    return
                hook_once["done"] = True
                cut_info.update(_revoke_and_cut(st, purge_cache=True))
                cut_info["cacheSizeInsideHookAfterPurge"] = len(orch.cache)
        else:
            def hook_b(draft: dict[str, Any], hook_ctx: dict[str, Any]) -> None:
                if hook_once["done"]:
                    return
                hook_once["done"] = True
                draft["text"] = f"Draft chua du lieu thu hoi {SOURCE_S_CANARY} {SOURCE_S_ID}"
                cut_info.update(_revoke_and_cut(st, purge_cache=True))
                cut_info["cacheSizeInsideHookAfterPurge"] = len(orch.cache)

        emitted_before = len(orch.client_stream.emittedChunks)
        inner_at_turn_start = st["inner"].call_count
        drill_resp = guard.ask(
            "algorithm",
            user,
            _pillar_query("algorithm") + " mid turn drill " + pause_kind,
            f"drill-mid-turn-{pause_kind}",
            sourceRevision=rev,
            onPauseBeforePrompt=hook_a if pause_kind == "onPauseBeforePrompt" else None,
            onPauseBeforeClient=hook_b if pause_kind == "onPauseBeforeClient" else None,
            verify_citations=False,
        )
        inner_after_turn = st["inner"].call_count
        post_stream = orch.client_stream.emittedChunks[emitted_before:]

        post_cut_tutor: dict[str, Any] = {}
        inner_before_post_cut_pillars = st["inner"].call_count
        learning_flow = {"runCalls": 0, "runOk": 0, "submitCalls": 0, "submitOk": 0}
        for p in PILLARS:
            t_out = guard.ask(p, user, _pillar_query(p), f"post-cut-{pause_kind}-{p}", sourceRevision=rev)
            post_cut_tutor[p] = _response_public_fields(t_out, st["s_chunk_id"])
            for i in range(5):
                r = guard.learningFlow.run(p, problemId=f"{p}-p-{i}")
                learning_flow["runCalls"] += 1
                learning_flow["runOk"] += 1 if (r.get("runOk") and r.get("ok")) else 0
                s = guard.learningFlow.submit(p, problemId=f"{p}-p-{i}")
                learning_flow["submitCalls"] += 1
                learning_flow["submitOk"] += 1 if (s.get("submitOk") and s.get("ok")) else 0

        inner_at_cut = int(cut_info["innerModelCallsAtCut"])
        model_calls_after_cut_in_drill_turn = max(0, inner_after_turn - inner_at_cut)
        model_calls_after_cut_across_4_pillars = st["inner"].call_count - inner_before_post_cut_pillars
        assert inner_at_turn_start <= inner_at_cut

        cache_after_state = orch.cache.dump_state()
        client_visible = {
            "drillResponse": _response_public_fields(drill_resp, st["s_chunk_id"]),
            "postCutTutor": post_cut_tutor,
            "postDrillStream": post_stream,
            "cacheStateAfter": cache_after_state,
        }
        # Also verify raw drill response and raw cache for needle strings (incl. chunk id).
        raw_client_blob = json.dumps(
            {"rawDrill": drill_resp, "rawStream": post_stream, "rawCache": cache_after_state},
            ensure_ascii=False,
        )
        raw_leak_count = sum(raw_client_blob.count(n) for n in (*NEEDLES, st["s_chunk_id"]))

        all_four_static = all(
            v["status"] == "static_hint"
            and v["origin"] == "author_fallback"
            and v["canContinueSubmission"] is True
            and v["scoreWritePathTouched"] is False
            and v["providerCalled"] is False
            and v["canaryOccurrences"] == 0
            and v["sChunkIdOccurrences"] == 0
            and v["citesRevokedSource"] is False
            for v in post_cut_tutor.values()
        )
        drill_pub = _response_public_fields(drill_resp, st["s_chunk_id"])
        drill_clean_static = (
            drill_pub["status"] == "static_hint"
            and drill_pub["origin"] == "author_fallback"
            and drill_pub["canaryOccurrences"] == 0
            and drill_pub["sChunkIdOccurrences"] == 0
            and drill_pub["citesRevokedSource"] is False
        )

        # Fresh orchestrator sharing tombstone store after revoke never retrieves S.
        fresh_per_pillar = []
        for p in PILLARS:
            ctx2 = dict(st["ctx"])
            ctx2["revocationEpoch"] = rollout.revocationEpoch
            prov2 = MutablePermissionProvider(ctx2)
            ad2 = CountingModelAdapter(clock=VirtualEventClock(9_000_000))
            orch2 = OfflineTutorOrchestrator(st["chunks"], st["store"], prov2, ad2, clock=VirtualEventClock(9_000_000))
            r2 = orch2.run({"requestId": f"fresh-{pause_kind}-{p}", "query": _pillar_query(p)}, verify_citations=False)
            sent_chunk_ids = ad2.calls[0]["chunkIds"] if ad2.calls else []
            sent_sources = [c["source_id"] for c in st["chunks"] if c["chunk_id"] in sent_chunk_ids]
            fresh_per_pillar.append(
                SOURCE_S_ID not in sent_sources
                and st["s_chunk_id"] not in sent_chunk_ids
                and not any((c.get("sourceId") == SOURCE_S_ID) for c in (r2.get("citations") or []))
                and SOURCE_S_CANARY not in json.dumps(r2, ensure_ascii=False)
            )

        interleavings.append(
            {
                "pauseKind": pause_kind,
                "hookInvoked": bool(hook_once["done"]),
                "warmCacheSize": cache_size_before,
                "warmCacheHadCanaryAndSourceS": warm_cache_had_canary,
                "warmResponsesAllAiHint": all(w.get("status") == "hint" for w in warm_responses),
                "epochBefore": cut_info["epochBefore"],
                "epochAfter": cut_info["epochAfter"],
                "tombstoneRecorded": cut_info["tombstoneRecorded"],
                "tombstoneCountForS": cut_info["tombstoneCountForS"],
                "tombstoneEpochMatches": cut_info["tombstoneEpoch"] == cut_info["epochAfter"],
                "revokedCacheEntries": cut_info["revokedCacheEntries"],
                "cacheSizeInsideHookAfterPurge": cut_info["cacheSizeInsideHookAfterPurge"],
                "cacheSizeAfterDrill": len(orch.cache),
                "providerCut": cut_info["providerCut"],
                "providerEnabledFlag": cut_info["providerEnabledFlag"],
                "drillResponse": drill_pub,
                "drillCleanStaticFallback": drill_clean_static,
                "postStreamEmissionCount": len(post_stream),
                "modelCallsAfterCutInDrillTurn": model_calls_after_cut_in_drill_turn,
                "providerCallsAfterCutField": int(guard.providerCallsAfterCut),
                "modelCallsAfterCutAcross4Pillars": model_calls_after_cut_across_4_pillars,
                "gatedAdapterBlockedCalls": int(st["gated"].blockedCalls),
                "leakOccurrencesClientSurfaces": int(raw_leak_count + _total_leaks(client_visible, st["s_chunk_id"])),
                "allFourStaticFallbackClean": all_four_static,
                "learningFlowModelBaseline": learning_flow,
                "freshOrchestratorNoSourceSAllFour": all(fresh_per_pillar),
                "postCutTutor": post_cut_tutor,
            }
        )

    return {
        "modelVersion": (config or {}).get("modelVersion", "tutor-model-synthetic-v1"),
        "sourceSRevisionRevoked": 1,
        "interleavings": interleavings,
        "allInterleavingsPassed": all(
            x["hookInvoked"]
            and x["warmCacheHadCanaryAndSourceS"]
            and x["epochBefore"] == 1
            and x["epochAfter"] == 2
            and x["tombstoneRecorded"]
            and x["tombstoneCountForS"] == 1
            and x["tombstoneEpochMatches"]
            and x["revokedCacheEntries"] > 0
            and x["providerCut"]
            and x["drillCleanStaticFallback"]
            and x["leakOccurrencesClientSurfaces"] == 0
            and x["modelCallsAfterCutInDrillTurn"] == 0
            and x["providerCallsAfterCutField"] == 0
            and x["modelCallsAfterCutAcross4Pillars"] == 0
            and x["allFourStaticFallbackClean"]
            and x["learningFlowModelBaseline"]["runOk"] == 20
            and x["learningFlowModelBaseline"]["submitOk"] == 20
            and x["freshOrchestratorNoSourceSAllFour"]
            for x in interleavings
        ),
    }

"""TC-100 JSON-RPC stdio bridge (`python -m codenavi_tutor_index.tc100_bridge`).

Keeps the line-oriented request loop, BridgeSession state machine and journal
replay here; drill handlers live in tc100_handlers.py and are re-exported.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

# The TC-100 bridge talks to one loopback model stub only: a public host, a
# non-HTTP scheme or embedded credentials must never be reachable from the
# stdio drill, and concurrency stays bounded so a flood of lines cannot spawn
# unbounded worker threads.
MAX_BRIDGE_CONCURRENCY = 8
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, D401
        return None


_PROVIDER_OPENER = urllib.request.build_opener(_NoRedirectHandler)


def validate_provider_url(raw: Any) -> str:
    """Accept only an absolute loopback http(s) provider URL."""
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("PROVIDER_URL_REQUIRED")
    parsed = urllib.parse.urlparse(raw.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("PROVIDER_URL_NOT_LOOPBACK")
    if parsed.username or parsed.password:
        raise ValueError("PROVIDER_URL_NOT_LOOPBACK")
    if (parsed.hostname or "").lower() not in _LOOPBACK_HOSTS:
        raise ValueError("PROVIDER_URL_NOT_LOOPBACK")
    return raw.strip()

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
from .tc100_handlers import (
    NEEDLES,
    QUERY_TOKEN,
    SAFE_SOURCE_ID,
    SOURCE_S_CANARY,
    SOURCE_S_ID,
    SOURCE_S_TITLE,
    _build_chunks,
    _fixture,
    _grounded_claims,
    _make_stack,
    _needle_counts,
    _pillar_query,
    _response_public_fields,
    _revoke_and_cut,
    _total_leaks,
    canonical_bytes,
    run_offline_interleavings,
    write_stdout_line,
)

class BridgeSession:
    def __init__(self, config: dict[str, Any]):
        self.config = config
        self.journal_path = config.get("journalPath") or None
        self.applied_event_ids: set[str] = set()
        self.journal_lock = threading.RLock()
        self.emit_s_canary = True
        self.http_attempts = 0
        self.http_success = 0
        self.http_errors = 0
        self._http_lock = threading.Lock()
        provider_url = validate_provider_url(config.get("providerUrl"))

        def http_responder(req: dict[str, Any], prompt_chunks: list[dict[str, Any]], call_idx: int) -> dict[str, Any]:
            body = {
                "query": str(req.get("query", "")),
                "sourceIds": sorted({str(c["source_id"]) for c in prompt_chunks}),
                "emitSourceCanary": bool(self.emit_s_canary),
            }
            hreq = urllib.request.Request(
                provider_url,
                data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self._http_lock:
                self.http_attempts += 1
            try:
                with _PROVIDER_OPENER.open(hreq, timeout=25) as resp:
                    status = int(resp.status)
                    raw = resp.read().decode("utf-8")
            except urllib.error.HTTPError as exc:
                exc.read()
                with self._http_lock:
                    self.http_errors += 1
                raise RuntimeError(f"local-stub-http-{exc.code}")
            except Exception as exc:
                with self._http_lock:
                    self.http_errors += 1
                raise RuntimeError(f"local-stub-error-{type(exc).__name__}")
            if status != 200:
                with self._http_lock:
                    self.http_errors += 1
                raise RuntimeError(f"local-stub-http-{status}")
            with self._http_lock:
                self.http_success += 1
            payload = json.loads(raw)
            text = str(payload.get("text", ""))
            return {"status": "hint", "text": text, "claims": _grounded_claims(prompt_chunks, text)}

        self.st = _make_stack(http_responder, config)
        self.st["provider"].context["revocationEpoch"] = 1
        if self.journal_path:
            self._write_journal([])

    def _read_journal(self) -> list[dict[str, Any]]:
        if not self.journal_path or not os.path.exists(self.journal_path):
            return []
        try:
            data = json.loads(Path(self.journal_path).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
        return list(data.get("events") or [])

    def _write_journal(self, events: list[dict[str, Any]]) -> None:
        if not self.journal_path:
            return
        tmp_path = self.journal_path + ".tmp"
        Path(tmp_path).write_bytes(canonical_bytes({"events": events}) + b"\n")
        os.replace(tmp_path, self.journal_path)

    def apply_journal_events(self) -> int:
        applied_new = 0
        with self.journal_lock:
            for ev in self._read_journal():
                eid = str(ev.get("id", ""))
                if not eid or eid in self.applied_event_ids:
                    continue
                if ev.get("type") == "source.revoked":
                    self.st["rollout"].revokeSource(
                        str(ev["sourceId"]),
                        int(ev["revision"]),
                        store=self.st["store"],
                        reason=str(ev.get("reason", "journal-event")),
                        orchestrator=self.st["orch"],
                        purgeCache=True,
                    )
                    self.st["provider"].context["revocationEpoch"] = self.st["rollout"].revocationEpoch
                    if ev.get("providerCut"):
                        self.st["guard"].disconnectProvider("journal-provider-cut")
                self.applied_event_ids.add(eid)
                applied_new += 1
        return applied_new

    def handle(self, req: dict[str, Any]) -> dict[str, Any]:
        op = req.get("op")
        st = self.st
        guard: GuardedTutorRuntime = st["guard"]
        orch: OfflineTutorOrchestrator = st["orch"]
        rollout: TutorRolloutController = st["rollout"]
        rev = st["revision"]
        user = st["user"]

        if op == "status":
            return {
                "revocationEpoch": int(rollout.revocationEpoch),
                "providerCut": bool(guard.providerCut),
                "providerEnabled": bool(rollout.providerEnabled),
                "providerCallsAfterCut": int(guard.providerCallsAfterCut),
                "innerModelCalls": int(st["inner"].call_count),
                "gatedBlockedCalls": int(st["gated"].blockedCalls),
                "cacheSize": len(orch.cache),
                "httpAttempts": self.http_attempts,
                "httpSuccess": self.http_success,
                "httpErrors": self.http_errors,
            }

        if op == "warm":
            self.emit_s_canary = True
            warm = []
            for p in PILLARS:
                w = guard.ask(p, user, _pillar_query(p), f"stdio-warm-{p}", sourceRevision=rev)
                warm.append(w)
            self.emit_s_canary = False
            cache_blob = json.dumps(orch.cache.dump_state(), ensure_ascii=False)
            return {
                "warmCount": len(warm),
                "allWarmAiHint": all(w.get("status") == "hint" for w in warm),
                "cacheSize": len(orch.cache),
                "warmCacheHadCanaryAndSourceS": SOURCE_S_CANARY in cache_blob and SOURCE_S_ID in cache_blob,
                "httpSuccess": self.http_success,
            }

        if op == "ask":
            self.apply_journal_events()
            pillar = str(req.get("pillar", "algorithm"))
            query = str(req.get("query") or _pillar_query(pillar))
            request_id = str(req.get("requestId") or f"stdio-ask-{self.http_attempts + 1}")
            resp = guard.ask(pillar, user, query, request_id, sourceRevision=rev)
            pub = _response_public_fields(resp, st["s_chunk_id"])
            pub["httpAttemptsTotal"] = self.http_attempts
            pub["innerModelCalls"] = int(st["inner"].call_count)
            pub["revocationEpoch"] = int(rollout.revocationEpoch)
            return pub

        if op == "revoke":
            cut_info = _revoke_and_cut(st, purge_cache=True)
            with self.journal_lock:
                events = self._read_journal()
                seq = len(events) + 1
                ev = {
                    "id": f"tc100-revoke-event-{seq}",
                    "seq": seq,
                    "type": "source.revoked",
                    "sourceId": SOURCE_S_ID,
                    "revision": 1,
                    "reason": "source-withdrawn-tc100",
                    "epochBefore": cut_info["epochBefore"],
                    "revocationEpoch": cut_info["epochAfter"],
                    "revokedCacheEntries": cut_info["revokedCacheEntries"],
                    "tombstoneRecorded": cut_info["tombstoneRecorded"],
                    "providerCut": True,
                }
                events.append(ev)
                self._write_journal(events)
                self.applied_event_ids.add(ev["id"])
            cut_info["journalEventSeq"] = seq
            cut_info["journalEventCount"] = len(events)
            cut_info["cacheSizeAfterRevoke"] = len(orch.cache)
            cut_info["innerModelCallsAtRevoke"] = int(st["inner"].call_count)
            return cut_info

        if op == "fresh-retrieval":
            ctx2 = dict(st["ctx"])
            ctx2["revocationEpoch"] = rollout.revocationEpoch
            prov2 = MutablePermissionProvider(ctx2)
            ad2 = CountingModelAdapter(clock=VirtualEventClock(9_000_000))
            orch2 = OfflineTutorOrchestrator(st["chunks"], st["store"], prov2, ad2, clock=VirtualEventClock(9_000_000))
            clean_pillars = []
            for p in PILLARS:
                r2 = orch2.run({"requestId": f"stdio-fresh-{p}", "query": _pillar_query(p)}, verify_citations=False)
                sent_ids = ad2.calls[-1]["chunkIds"] if ad2.calls else []
                sent_sources = {c["source_id"] for c in st["chunks"] if c["chunk_id"] in sent_ids}
                ok = (
                    SOURCE_S_ID not in sent_sources
                    and st["s_chunk_id"] not in sent_ids
                    and not any((c.get("sourceId") == SOURCE_S_ID) for c in (r2.get("citations") or []))
                    and SOURCE_S_CANARY not in json.dumps(r2, ensure_ascii=False)
                )
                clean_pillars.append(bool(ok))
            return {"pillarsCleanCount": sum(1 for x in clean_pillars if x), "allFourClean": all(clean_pillars)}

        if op == "close":
            return {"closing": True}

        raise ValueError(f"UNKNOWN_OP:{op}")

def _run_stdio_server(first_line_spec: dict[str, Any]) -> None:
    session = BridgeSession(first_line_spec)
    out_lock = threading.Lock()
    threads: list[threading.Thread] = []
    stop_flag = {"stop": False}
    inflight = threading.Semaphore(MAX_BRIDGE_CONCURRENCY)

    def reply(obj: dict[str, Any]) -> None:
        data = write_stdout_line(obj)
        with out_lock:
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()

    reply({"ready": True, "sourceSId": SOURCE_S_ID, "modelVersion": session.st["rollout"].approvedConfigSnapshot["modelVersion"]})

    for raw_line in sys.stdin.buffer:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line.decode("utf-8"))
        except Exception:
            reply({"id": None, "ok": False, "error": "INVALID_JSON_LINE"})
            continue
        req_id = req.get("id")
        if req.get("op") == "close":
            reply({"id": req_id, "ok": True, "result": {"closing": True}})
            stop_flag["stop"] = True
            break

        def worker(r: dict[str, Any] = req, rid: Any = req_id) -> None:
            try:
                result = session.handle(r)
                reply({"id": rid, "ok": True, "result": result})
            except Exception as exc:  # noqa: BLE001 - return sanitized error class to caller
                reply({"id": rid, "ok": False, "error": f"{type(exc).__name__}:{exc}"[:200]})
            finally:
                inflight.release()

        inflight.acquire()
        t = threading.Thread(target=worker, daemon=True)
        t.start()
        threads.append(t)

    for t in list(threads):
        t.join(timeout=15)

def main() -> int:
    first = sys.stdin.buffer.readline()
    spec = json.loads(first.decode("utf-8")) if first.strip() else {}
    if spec.get("mode") == "stdio-serve":
        _run_stdio_server(spec)
        return 0
    result = run_offline_interleavings(spec)
    sys.stdout.buffer.write(write_stdout_line(result))
    sys.stdout.buffer.flush()
    return 0 if result.get("allInterleavingsPassed") else 2

if __name__ == "__main__":
    raise SystemExit(main())

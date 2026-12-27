"""Phases 87 & 91 offline orchestrator: pre-filter ACL, scoped cache, rechecks, Gate 3.

G1 synthetic-only, pure Python stdlib. Reuses (never modifies) policy.py,
indexing.py, retrieval.py and citations.py from Phases 82-86.
"""

from __future__ import annotations

import copy
import hashlib
import json
import unicodedata
from typing import Any, Callable, Mapping
from urllib.parse import parse_qs, urlsplit

from .citations import resolve_citation_link, verify_response_citations
from .indexing import (
    InMemoryTombstoneStore,
    TombstoneStoreUnavailable,
    is_chunk_revoked_by_rows,
)
from .policy import POLICY_VERSION, evaluate_policy
from .retrieval import KeywordIndex, normalize_folded


class ProviderHaltedError(RuntimeError):
    """Raised by a model adapter when the upstream provider halts."""


def sha256_lf(text: str) -> str:
    return hashlib.sha256(text.replace("\r\n", "\n").encode("utf-8")).hexdigest()


def normalize_query_text(query: str) -> str:
    return " ".join(unicodedata.normalize("NFC", query).split()).strip().lower()


def compute_acl_hash(ctx: Mapping[str, Any]) -> str:
    payload = {
        "subjectId": ctx.get("subjectId"),
        "role": ctx.get("role"),
        "aclScope": ctx.get("aclScope"),
        "consentState": ctx.get("consentState"),
        "allowedAclScopes": sorted(ctx.get("allowedAclScopes", [ctx.get("aclScope")])),
    }
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def compute_cache_scope(
    ctx: Mapping[str, Any],
    *,
    policy_version: str = POLICY_VERSION,
    query: str = "",
) -> dict[str, Any]:
    """Exact 7-part cache scope in the required canonical order."""
    parts = (
        str(policy_version),
        str(ctx["domainId"]),
        compute_acl_hash(ctx),
        str(int(ctx["revocationEpoch"])),
        str(ctx["lessonId"]),
        str(ctx.get("revision", ctx.get("lessonRevision", 1))),
        hashlib.sha256(normalize_folded(normalize_query_text(query)).encode("utf-8")).hexdigest(),
    )
    names = (
        "policyVersion",
        "domainId",
        "aclHash",
        "revocationEpoch",
        "lessonId",
        "revision",
        "normalizedQueryHash",
    )
    return {
        "key": "|".join(parts),
        "tuple": parts,
        "partCount": len(parts),
        "parts": dict(zip(names, parts)),
    }


class VirtualEventClock:
    """Deterministic monotonic clock (ms) injected into orchestrator and adapters."""

    def __init__(self, start_ms: int = 1_000_000):
        self._now = int(start_ms)

    @property
    def now_ms(self) -> int:
        return self._now

    def advance(self, ms: int) -> int:
        if ms < 0:
            raise ValueError("virtual clock cannot move backwards")
        self._now += int(ms)
        return self._now

    def tick(self) -> int:
        return self.advance(1)


class EventRecorder:
    """Monotonic event log. Only safe counts/ids/codes are recorded (never titles)."""

    def __init__(self, clock: VirtualEventClock):
        self.clock = clock
        self.events: list[dict[str, Any]] = []

    def log(self, event: str, **fields: Any) -> dict[str, Any]:
        self.clock.tick()
        entry = {
            "seq": len(self.events) + 1,
            "tsMs": self.clock.now_ms,
            "event": event,
            "fields": copy.deepcopy(fields),
        }
        self.events.append(entry)
        return entry

    def timestamps(self) -> list[int]:
        return [e["tsMs"] for e in self.events]


class MutablePermissionProvider:
    """Injectable permission/context provider supporting failure and subject swap."""

    def __init__(self, context: Mapping[str, Any]):
        self.context = dict(context)
        self.fail_error: Exception | None = None
        self.calls = 0

    def __call__(self) -> Mapping[str, Any]:
        self.calls += 1
        if self.fail_error is not None:
            raise self.fail_error
        return dict(self.context)


class CountingModelAdapter:
    """Model adapter spy counting calls, chunk counts, and tools payload."""

    tools_enabled = False

    def __init__(
        self,
        responder: Callable[[dict[str, Any], list[dict[str, Any]], int], dict[str, Any]] | None = None,
        clock: VirtualEventClock | None = None,
    ):
        self.calls: list[dict[str, Any]] = []
        self.responder = responder
        self.clock = clock
        self.last_chunks: list[dict[str, Any]] = []

    @property
    def call_count(self) -> int:
        return len(self.calls)

    def generate(self, request: dict[str, Any], prompt_chunks: list[dict[str, Any]]) -> dict[str, Any]:
        # Adapter boundary never carries a tool registry.
        safe_req = {k: v for k, v in dict(request).items() if k != "tools"}
        self.calls.append(
            {
                "callIndex": len(self.calls),
                "chunkIds": [c["chunk_id"] for c in prompt_chunks],
                "chunkCount": len(prompt_chunks),
                "requestPayload": copy.deepcopy(safe_req),
                "tools": safe_req.get("tools"),
            }
        )
        self.last_chunks = list(prompt_chunks)
        if self.responder is not None:
            return self.responder(safe_req, list(prompt_chunks), len(self.calls))
        return {
            "status": "hint",
            "claims": [],
            "text": f"Đã tham khảo {len(prompt_chunks)} đoạn được cấp phép.",
        }


class ClientStreamSpy:
    """Simulated client receiver: records complete verified payloads only."""

    def __init__(self):
        self.emittedChunks: list[Any] = []

    def emit(self, payload: dict[str, Any]) -> None:
        self.emittedChunks.append(copy.deepcopy(payload))


class ScopedResponseCache:
    """Scope-keyed response cache. Stores no chunk titles and re-verifies on hit."""

    def __init__(self):
        self.entries: dict[str, dict[str, Any]] = {}

    def put(self, key: str, entry: dict[str, Any]) -> None:
        self.entries[key] = copy.deepcopy(entry)

    def peek(self, key: str) -> dict[str, Any] | None:
        entry = self.entries.get(key)
        return copy.deepcopy(entry) if entry is not None else None

    def evict(self, key: str) -> None:
        self.entries.pop(key, None)

    def evict_all(self) -> None:
        self.entries.clear()

    def __len__(self) -> int:
        return len(self.entries)

    def dump_state(self) -> dict[str, Any]:
        return {"size": len(self.entries), "keys": sorted(self.entries.keys()), "entries": copy.deepcopy(self.entries)}


def build_server_link(source_id: str, revision: int, start: int, end: int) -> str:
    return f"codenavi://tutor-source/{source_id}?rev={int(revision)}&start={int(start)}&end={int(end)}"


class SourceStore:
    """Tracks current index chunks, original texts, tombstones and current revisions."""

    def __init__(self, chunks: list[dict[str, Any]], original_texts: Mapping[str, str]):
        self.tombstone_store = InMemoryTombstoneStore()
        self.original_texts = dict(original_texts)
        self.current_chunks: list[dict[str, Any]] = [dict(c) for c in chunks]
        self.current_revisions: dict[str, int] = {}
        self.current_text_hashes: dict[str, str] = {}
        for c in self.current_chunks:
            self.current_revisions[c["source_id"]] = int(c["revision"])
            self.current_text_hashes[c["source_id"]] = c.get("text_hash", "")

    def is_chunk_live(self, chunk: Mapping[str, Any]) -> bool:
        if not self.tombstone_store.ping():
            raise TombstoneStoreUnavailable("tombstone store ping returned false")
        rows = self.tombstone_store.list_tombstones()
        if is_chunk_revoked_by_rows(chunk["source_id"], int(chunk["revision"]), rows):
            return False
        return True

    def tombstone_checker(self, chunk: dict[str, Any]) -> bool:
        return self.is_chunk_live(chunk)

    def apply_source_edit(self, source_id: str, new_text: str, new_revision: int, new_chunks: list[dict[str, Any]]) -> None:
        self.original_texts[source_id] = new_text
        self.current_revisions[source_id] = int(new_revision)
        self.current_text_hashes[source_id] = new_chunks[0].get("text_hash", "") if new_chunks else ""
        kept = [c for c in self.current_chunks if c["source_id"] != source_id]
        self.current_chunks = kept + [dict(c) for c in new_chunks]


def open_source_on_contract_client(link: str | Mapping[str, Any], store: SourceStore, subjectAcl: Mapping[str, Any]) -> dict[str, Any]:
    """Contract-test client: resolves a link via resolve_citation_link only."""
    if isinstance(link, str):
        parsed = urlsplit(link)
        if parsed.scheme != "codenavi" or parsed.netloc != "tutor-source":
            return {"allowed": False, "reason": "invalid-link-scheme"}
        source_id = parsed.path.lstrip("/")
        qs = parse_qs(parsed.query)
        try:
            revision = int(qs["rev"][0])
            start = int(qs["start"][0])
            end = int(qs["end"][0])
        except (KeyError, IndexError, ValueError):
            return {"allowed": False, "reason": "invalid-link-params"}
    else:
        source_id = str(link["sourceId"])
        revision = int(link.get("revision", link.get("rev")))
        start = int(link["start"])
        end = int(link["end"])
    result = resolve_citation_link(
        source_id,
        revision,
        start,
        end,
        store.current_chunks,
        store.original_texts,
        store.tombstone_checker,
        subjectAcl,
    )
    return result


_FORBIDDEN_URL_KEYS = ("url", "href", "link", "sourceUrl")


def _strip_adapter_urls(obj: Any) -> Any:
    """Recursively remove any model-supplied url/href/link fields."""
    if isinstance(obj, dict):
        return {k: _strip_adapter_urls(v) for k, v in obj.items() if k not in _FORBIDDEN_URL_KEYS}
    if isinstance(obj, list):
        return [_strip_adapter_urls(x) for x in obj]
    return obj


def _minimal_chunk_ref(ch: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "chunk_id": ch["chunk_id"],
        "source_id": ch["source_id"],
        "revision": int(ch["revision"]),
        "start": int(ch["start"]),
        "end": int(ch["end"]),
        "domain_id": ch.get("domain_id"),
        "acl_scope": ch.get("acl_scope"),
        "not_hidden": ch.get("not_hidden", True),
        "revocation_epoch": int(ch.get("revocation_epoch", 0)),
        "text_hash": ch.get("text_hash", ""),
    }


class OfflineTutorOrchestrator:
    """Server-side pre-filter + recheck + cache + Gate 3 orchestrator (offline).

    Policy is always recomputed from permission_provider. Candidate chunks are
    filtered by domainId/aclScope/tombstone BEFORE KeywordIndex scoring. Prompt
    assembly, model calls, cache hits and client emission all re-check permission
    and tombstones. Gate 3 verifies claims before any client emission; links are
    constructed exclusively by the server.
    """

    def __init__(
        self,
        chunks: list[dict[str, Any]],
        store: SourceStore,
        permission_provider: Callable[[], Mapping[str, Any]],
        model_adapter: CountingModelAdapter,
        clock: VirtualEventClock | None = None,
        policy_version: str = POLICY_VERSION,
        top_k: int = 5,
    ):
        self.chunks = [dict(c) for c in chunks]
        self.store = store
        self.permission_provider = permission_provider
        self.model_adapter = model_adapter
        self.clock = clock or VirtualEventClock()
        self.events = EventRecorder(self.clock)
        self.cache = ScopedResponseCache()
        self.client_stream = ClientStreamSpy()
        self.policy_version = policy_version
        self.top_k = top_k
        self.seen_request_ids: set[tuple[str, str]] = set()
        self.request_scope_keys: dict[tuple[str, str], str] = {}
        self.blocked_request_ids: set[tuple[str, str]] = set()
        self.last_prompt_envelope: dict[str, Any] | None = None
        self.last_scored_chunk_ids: list[str] = []

    def _safe_ctx(self) -> tuple[dict[str, Any] | None, str | None]:
        try:
            ctx = self.permission_provider()
        except Exception:
            return None, "permission-service-unavailable"
        if not isinstance(ctx, Mapping):
            return None, "permission-service-unavailable"
        for key in ("domainId", "aclScope", "lessonId", "revocationEpoch", "subjectId"):
            if ctx.get(key) is None:
                return None, "permission-context-incomplete"
        return dict(ctx), None

    def _prefilter(self, ctx: Mapping[str, Any]) -> tuple[list[dict[str, Any]], dict[str, int]]:
        stats = {"totalCandidates": len(self.chunks), "domainExcluded": 0, "aclExcluded": 0, "tombstoneExcluded": 0, "otherExcluded": 0, "surviving": 0}
        allowed_acls = set(ctx.get("allowedAclScopes", [ctx["aclScope"]]))
        lesson_id = ctx["lessonId"]
        surviving: list[dict[str, Any]] = []
        for ch in self.chunks:
            if ch.get("lesson_id", lesson_id) != lesson_id:
                stats["otherExcluded"] += 1
                continue
            if ch.get("domain_id") != ctx["domainId"]:
                stats["domainExcluded"] += 1
                continue
            if ch.get("acl_scope") not in allowed_acls:
                stats["aclExcluded"] += 1
                continue
            if not ch.get("not_hidden", True) or int(ch.get("revocation_epoch", 0)) > int(ctx["revocationEpoch"]):
                stats["otherExcluded"] += 1
                continue
            try:
                live = self.store.is_chunk_live(ch)
            except Exception:
                # Tombstone outage: raise to outer fail-closed handler.
                raise TombstoneStoreUnavailable("tombstone check failed during prefilter")
            if not live:
                stats["tombstoneExcluded"] += 1
                continue
            surviving.append(ch)
        stats["surviving"] = len(surviving)
        return surviving, stats

    def _rank_surviving(self, surviving: list[dict[str, Any]], ctx: Mapping[str, Any], query: str) -> list[dict[str, Any]]:
        if not surviving:
            return []
        # Scoring runs ONLY on the pre-filtered pool (forbidden chunks never enter KeywordIndex).
        index = KeywordIndex(surviving)
        filter_ctx = {
            "domainId": ctx["domainId"],
            "aclScope": ctx["aclScope"],
            "revocationEpoch": int(ctx["revocationEpoch"]),
            "notHidden": True,
        }
        ranked = index.rank(query, filter_ctx=filter_ctx, top_k=self.top_k)
        by_id = {c["chunk_id"]: c for c in surviving}
        out = [by_id[r["chunk_id"]] for r in ranked if r["chunk_id"] in by_id]
        self.last_scored_chunk_ids = [c["chunk_id"] for c in out]
        return out

    def _recheck_chunks(self, chunks: list[dict[str, Any]], ctx: Mapping[str, Any]) -> list[dict[str, Any]]:
        out = []
        for ch in chunks:
            if ch.get("domain_id") != ctx["domainId"]:
                continue
            allowed_acls = set(ctx.get("allowedAclScopes", [ctx["aclScope"]]))
            if ch.get("acl_scope") not in allowed_acls:
                continue
            if not ch.get("not_hidden", True):
                continue
            try:
                if not self.store.is_chunk_live(ch):
                    continue
            except Exception:
                raise TombstoneStoreUnavailable("tombstone unavailable during recheck")
            out.append(ch)
        return out

    def _scope_key(self, ctx: Mapping[str, Any], query: str) -> dict[str, Any]:
        return compute_cache_scope(ctx, policy_version=self.policy_version, query=query)

    def _cache_entry_valid(self, entry: Mapping[str, Any], ctx: Mapping[str, Any], scope: Mapping[str, Any], publish_state: str) -> tuple[bool, list[dict[str, Any]]]:
        if entry["scopeKey"] != scope["key"]:
            return False, []
        pol = evaluate_policy(ctx, publish_state)
        if not pol["allowed"]:
            return False, []
        cached_chunks = entry.get("_chunkRefs", [])
        try:
            surviving = self._recheck_chunks(cached_chunks, ctx)
        except Exception:
            return False, []
        if len(surviving) != len(cached_chunks) or not surviving:
            return False, []
        if compute_acl_hash(ctx) != entry["parts"]["aclHash"]:
            return False, []
        if str(int(ctx["revocationEpoch"])) != entry["parts"]["revocationEpoch"]:
            return False, []
        return True, surviving

    def _base_response(self, lesson_id: str) -> dict[str, Any]:
        lesson_ref = {"lessonId": lesson_id, "href": f"/learn/{lesson_id}"}
        return {
            "status": "unavailable",
            "emitted": False,
            "contentEmitted": False,
            "body": "",
            "claims": [],
            "citations": [],
            "rejectionCode": None,
            "rejectionReasons": [],
            "reason": "",
            "fromCache": False,
            "replayed": False,
            "cacheKey": None,
            "modelCalls": self.model_adapter.call_count,
            "modelCallsDelta": 0,
            "returnToLesson": lesson_ref,
            "canContinueSubmission": True,
            "fallbackAction": {"returnToLesson": lesson_ref, "continueSubmission": True},
        }

    def try_serve_cached_entry(self, cache_key: str, ctx: Mapping[str, Any], query: str, publish_state: str = "published") -> tuple[dict[str, Any] | None, str]:
        """Look up an explicit cache key and only serve after full re-verification."""
        entry = self.cache.peek(cache_key)
        if entry is None:
            return None, "cache-miss"
        scope = {
            "key": cache_key,
            "parts": entry.get("parts", {}),
        }
        ok, _surv = self._cache_entry_valid(entry, ctx, scope, publish_state)
        if not ok:
            self.cache.evict(cache_key)
            return None, "cache-entry-rejected-by-recheck"
        resp = copy.deepcopy(entry["response"])
        resp["fromCache"] = True
        resp["cacheKey"] = cache_key
        return resp, "ok"

    def run(
        self,
        request: Mapping[str, Any],
        onPauseBeforePrompt: Callable[[dict[str, Any]], None] | None = None,
        onPauseBeforeClient: Callable[[dict[str, Any], dict[str, Any]], None] | None = None,
        publish_state: str = "published",
        verify_citations: bool = True,
    ) -> dict[str, Any]:
        req = dict(request)
        request_id = str(req.get("requestId", ""))
        lesson_id = str(req.get("lessonId") or self.chunks[0].get("lesson_id") or "lesson-unknown")
        query = str(req.get("query", req.get("question", "")))
        timeout_ms = int(req.get("timeoutMs", 5000))
        start_ms = self.clock.now_ms
        deadline_ms = start_ms + timeout_ms
        calls_before = self.model_adapter.call_count

        ctx0, err = self._safe_ctx()
        if ctx0 is not None and ctx0.get("lessonId") is not None:
            lesson_id = str(ctx0["lessonId"])
        base = self._base_response(lesson_id)

        def finish(resp: dict[str, Any], emit_to_client: bool = False, log_event: str = "aborted") -> dict[str, Any]:
            resp["modelCalls"] = self.model_adapter.call_count
            resp["modelCallsDelta"] = self.model_adapter.call_count - calls_before
            if emit_to_client:
                # Single atomic complete payload; nothing is streamed before this point.
                self.client_stream.emit(resp)
            self.events.log(log_event, status=resp["status"], emitted=resp["emitted"], reason=resp.get("reason", ""), fromCache=resp.get("fromCache", False))
            return resp

        self.events.log("search_started", requestId=request_id, lessonId=lesson_id)
        if err is not None or ctx0 is None:
            base["reason"] = err or "permission-service-unavailable"
            return finish(base)

        pol0 = evaluate_policy(ctx0, publish_state)
        base["cacheKey"] = self._scope_key(ctx0, query)["key"]
        if not pol0["allowed"]:
            base["reason"] = "policy-denied"
            self.blocked_request_ids.add((str(ctx0["subjectId"]), request_id))
            return finish(base)

        try:
            surviving0, stats0 = self._prefilter(ctx0)
        except Exception:
            base["reason"] = "tombstone-store-unavailable"
            return finish(base)

        ranked = self._rank_surviving(surviving0, ctx0, query) if query.strip() else list(surviving0[: self.top_k])
        if not query.strip() and surviving0:
            ranked = surviving0[: self.top_k]
        self.events.log("search_finished", candidateCount=len(ranked), preFilterExcluded=stats0["totalCandidates"] - stats0["surviving"])

        # Replay lookup only checks cache with full re-verification; never blind-replays.
        replay_key = (str(ctx0["subjectId"]), request_id)
        is_replay = replay_key in self.seen_request_ids
        scope0 = self._scope_key(ctx0, query)
        # A replayed requestId may only hit a cache entry created under the EXACT same
        # 7-part scope; any epoch/ACL/policy/revision/query drift forces fresh retrieval.
        replay_scope_matches = (not is_replay) or self.request_scope_keys.get(replay_key) == scope0["key"]
        cached = self.cache.peek(scope0["key"]) if replay_scope_matches else None
        if cached is not None:
            ok_cache, surviving_cached = self._cache_entry_valid(cached, ctx0, scope0, publish_state)
            if ok_cache and (not verify_citations or cached["response"].get("status") != "hint" or cached["response"].get("citations")):
                self.events.log("policy_recheck_pre_prompt", cacheHit=True, survivingCount=len(surviving_cached))
                self.events.log("policy_recheck_pre_client", cacheHit=True, survivingCount=len(surviving_cached))
                hit_resp = copy.deepcopy(cached["response"])
                hit_resp["fromCache"] = True
                hit_resp["replayed"] = is_replay
                hit_resp["cacheKey"] = scope0["key"]
                hit_resp["returnToLesson"] = base["returnToLesson"]
                hit_resp["canContinueSubmission"] = True
                return finish(hit_resp, emit_to_client=True, log_event="response_emitted")
            # Stale or invalid warm cache entry must never be served; evict it.
            self.cache.evict(scope0["key"])

        # Pause boundary 1: after retrieval, before prompt assembly.
        if onPauseBeforePrompt is not None:
            hook_ctx = {
                "clock": self.clock,
                "store": self.store,
                "permissionProvider": self.permission_provider,
                "retrievedChunks": list(ranked),
            }
            onPauseBeforePrompt(hook_ctx)

        ctx1, err1 = self._safe_ctx()
        self.events.log("policy_recheck_pre_prompt", serviceOk=err1 is None)
        if err1 is not None or ctx1 is None:
            base["reason"] = err1 or "permission-service-unavailable"
            return finish(base)
        pol1 = evaluate_policy(ctx1, publish_state)
        if not pol1["allowed"]:
            base["reason"] = "policy-changed-before-prompt"
            self.blocked_request_ids.add((str(ctx1["subjectId"]), request_id))
            return finish(base)

        try:
            surviving_prompt = self._recheck_chunks(ranked, ctx1)
        except Exception:
            base["reason"] = "tombstone-store-unavailable"
            return finish(base)

        if not surviving_prompt:
            base["status"] = "abstain"
            base["reason"] = "no-authorized-sources-before-prompt"
            base["contentEmitted"] = False
            self.seen_request_ids.add(replay_key)
            return finish(base)

        if self.clock.now_ms > deadline_ms:
            base["status"] = "unavailable"
            base["reason"] = "deadline-exceeded-before-model"
            return finish(base)

        # Assemble prompt envelope (content only; titles never included).
        prompt_envelope = {
            "requestId": request_id,
            "lessonId": lesson_id,
            "query": query,
            "policyVersion": self.policy_version,
            "chunks": [
                {
                    "chunk_id": c["chunk_id"],
                    "source_id": c["source_id"],
                    "revision": c["revision"],
                    "start": c["start"],
                    "end": c["end"],
                    "content_norm": c["content_norm"],
                }
                for c in surviving_prompt
            ],
        }
        self.last_prompt_envelope = prompt_envelope
        self.events.log("prompt_assembled", promptChunkCount=len(surviving_prompt), promptChunkIds=[c["chunk_id"] for c in surviving_prompt])

        adapter_payload = {"requestId": request_id, "lessonId": lesson_id, "query": query, "promptEnvelope": prompt_envelope, "tools": None}
        self.events.log("model_call", chunkCount=len(surviving_prompt))
        try:
            draft = self.model_adapter.generate(adapter_payload, surviving_prompt)
        except TimeoutError:
            base["status"] = "unavailable"
            base["reason"] = "query-timeout"
            return finish(base)
        except ProviderHaltedError:
            base["status"] = "unavailable"
            base["reason"] = "provider-halted"
            return finish(base)
        except Exception as exc:
            if isinstance(exc, RuntimeError) or type(exc).__name__ == "RuntimeError":
                base["status"] = "unavailable"
                base["reason"] = "provider-halted"
                return finish(base)
            base["status"] = "unavailable"
            base["reason"] = "provider-error"
            return finish(base)

        if self.clock.now_ms > deadline_ms:
            base["status"] = "unavailable"
            base["reason"] = "deadline-exceeded-after-model"
            return finish(base)

        draft = _strip_adapter_urls(draft if isinstance(draft, dict) else {})
        response_draft = dict(draft)

        # Pause boundary 2: after generation, before client return.
        if onPauseBeforeClient is not None:
            hook_ctx = {
                "clock": self.clock,
                "store": self.store,
                "permissionProvider": self.permission_provider,
                "promptChunks": list(surviving_prompt),
            }
            onPauseBeforeClient(response_draft, hook_ctx)

        ctx2, err2 = self._safe_ctx()
        self.events.log("policy_recheck_pre_client", serviceOk=err2 is None)
        if err2 is not None or ctx2 is None:
            base["reason"] = err2 or "permission-service-unavailable"
            return finish(base)
        pol2 = evaluate_policy(ctx2, publish_state)
        if not pol2["allowed"]:
            base["status"] = "unavailable"
            base["reason"] = "policy-changed-before-client"
            self.blocked_request_ids.add((str(ctx2["subjectId"]), request_id))
            return finish(base)

        try:
            surviving_after = self._recheck_chunks(surviving_prompt, ctx2)
        except Exception:
            base["status"] = "unavailable"
            base["reason"] = "tombstone-store-unavailable"
            return finish(base)

        surviving_ids = {c["chunk_id"] for c in surviving_after}
        prompt_ids = {c["chunk_id"] for c in surviving_prompt}
        raw_claims = response_draft.get("claims") or []
        cited_ids = {c.get("citationId") for c in raw_claims if isinstance(c, dict) and c.get("citationId")}
        # Only a citation that WAS in the prompt and later disappeared indicates
        # mid-flight revocation; an ID never admitted to the prompt is Gate 3 unknown-citation.
        revoked_cited_ids = cited_ids.intersection(prompt_ids) - surviving_ids

        if len(surviving_after) != len(surviving_prompt) or revoked_cited_ids:
            # Do NOT write cache; evict any related entry for this scope.
            self.cache.evict(self._scope_key(ctx2, query)["key"])
            self.blocked_request_ids.add((str(ctx2["subjectId"]), request_id))
            base["status"] = "abstain"
            base["reason"] = "revoked-before-client"
            return finish(base)

        if self.clock.now_ms > deadline_ms:
            base["status"] = "unavailable"
            base["reason"] = "deadline-exceeded-before-client"
            return finish(base)

        acl_context = {"aclScope": ctx2["aclScope"], "domainId": ctx2["domainId"]}
        # Original texts mapped by source_id (current authoritative source text).
        originals = {c["source_id"]: self.store.original_texts[c["source_id"]] for c in surviving_after if c["source_id"] in self.store.original_texts}

        if verify_citations:
            verified_claims: list[dict[str, Any]] = []
            drift_reasons: list[dict[str, Any]] = []
            dropped_non_main = 0
            for claim in raw_claims:
                if not isinstance(claim, dict):
                    dropped_non_main += 1
                    continue
                c_clean = {k: v for k, v in claim.items() if k not in _FORBIDDEN_URL_KEYS}
                cid = c_clean.get("citationId")
                # Current revision / textHash drift check BEFORE trusting quote match.
                prompt_ref = next((c for c in surviving_after if c["chunk_id"] == cid), None)
                if prompt_ref is not None:
                    cur_rev = self.store.current_revisions.get(prompt_ref["source_id"])
                    cur_hash = self.store.current_text_hashes.get(prompt_ref["source_id"])
                    if cur_rev != int(prompt_ref["revision"]) or (cur_hash and cur_hash != prompt_ref.get("text_hash", "")):
                        reason = {"claimId": c_clean.get("claimId", "unknown"), "code": "forged-span", "detail": "revision-or-text-hash-changed"}
                        if c_clean.get("mainClaim", True):
                            drift_reasons.append(reason)
                        else:
                            dropped_non_main += 1
                        continue
                single = verify_response_citations(
                    {"status": "hint", "claims": [c_clean]},
                    surviving_after,
                    originals,
                    tombstone_checker=self.store.tombstone_checker,
                    acl_context=acl_context,
                )
                if single["accepted"]:
                    verified_claims.append(c_clean)
                else:
                    codes = [r["code"] for r in single["reasons"]]
                    if c_clean.get("mainClaim", True):
                        drift_reasons.extend(single["reasons"])
                    else:
                        # Non-main unsupported claim is dropped from the emitted list.
                        dropped_non_main += 1
                        self.events.log("claim_dropped", reason="drop-non-main-claim", codes=codes)

            if drift_reasons:
                codes = sorted({r["code"] for r in drift_reasons})
                base["status"] = "abstain"
                base["reason"] = "gate3-citation-rejected"
                base["rejectionCode"] = drift_reasons[0]["code"]
                base["rejectionReasons"] = drift_reasons
                base["rejectionCodes"] = codes
                self.events.log("citations_verified", accepted=False, codes=codes)
                return finish(base)

            final_verdict = verify_response_citations(
                {"status": "hint", "claims": verified_claims},
                surviving_after,
                originals,
                tombstone_checker=self.store.tombstone_checker,
                acl_context=acl_context,
            )
            if not final_verdict["accepted"] or not verified_claims:
                codes = sorted({r["code"] for r in final_verdict["reasons"]}) or ["unsupported-claim"]
                base["status"] = "abstain"
                base["reason"] = "gate3-citation-rejected"
                base["rejectionCode"] = (final_verdict["reasons"][0]["code"] if final_verdict["reasons"] else "unsupported-claim")
                base["rejectionReasons"] = final_verdict["reasons"]
                base["rejectionCodes"] = codes
                self.events.log("citations_verified", accepted=False, codes=codes)
                return finish(base)

            chunk_by_id = {c["chunk_id"]: c for c in surviving_after}
            server_citations = []
            for c in verified_claims:
                ch = chunk_by_id[c["citationId"]]
                server_citations.append(
                    {
                        "claimId": c.get("claimId"),
                        "citationId": c["citationId"],
                        "sourceId": ch["source_id"],
                        "revision": int(ch["revision"]),
                        "start": int(c["start"]),
                        "end": int(c["end"]),
                        "url": build_server_link(ch["source_id"], ch["revision"], c["start"], c["end"]),
                    }
                )
            self.events.log("citations_verified", accepted=True, claimCount=len(verified_claims), droppedNonMain=dropped_non_main)
            clean_text = response_draft.get("text") if isinstance(response_draft.get("text"), str) else ""
            if not clean_text:
                clean_text = " ".join(str(c.get("text", "")) for c in verified_claims).strip() or "Gợi ý đã được kiểm chứng nguồn."
            body_out: dict[str, Any] = {
                "status": "hint",
                "emitted": True,
                "contentEmitted": True,
                "body": clean_text,
                "text": clean_text,
                "claims": verified_claims,
                "citations": server_citations,
                "rejectionCode": None,
                "rejectionReasons": [],
                "reason": "verified",
                "fromCache": False,
                "droppedNonMainCount": dropped_non_main,
                "maxHintTier": pol2["maxHintTier"],
                "returnToLesson": base["returnToLesson"],
                "canContinueSubmission": True,
            }
        else:
            body_out = {
                "status": "hint",
                "emitted": True,
                "contentEmitted": True,
                "body": response_draft.get("text", "Đã tổng hợp gợi ý từ nguồn hợp lệ."),
                "claims": raw_claims,
                "citations": [
                    {
                        "sourceId": c["source_id"],
                        "revision": int(c["revision"]),
                        "start": int(c["start"]),
                        "end": int(c["end"]),
                        "url": build_server_link(c["source_id"], c["revision"], c["start"], c["end"]),
                    }
                    for c in surviving_after
                ],
                "reason": "ok",
                "fromCache": False,
                "maxHintTier": pol2["maxHintTier"],
                "returnToLesson": base["returnToLesson"],
                "canContinueSubmission": True,
            }

        scope2 = self._scope_key(ctx2, query)
        cache_entry = {
            "scopeKey": scope2["key"],
            "parts": scope2["parts"],
            "response": {k: v for k, v in body_out.items()},
            "_chunkRefs": [_minimal_chunk_ref(c) for c in surviving_after],
        }
        self.cache.put(scope2["key"], cache_entry)
        self.seen_request_ids.add(replay_key)
        self.request_scope_keys[replay_key] = scope2["key"]
        body_out["cacheKey"] = scope2["key"]
        return finish(body_out, emit_to_client=True, log_event="response_emitted")

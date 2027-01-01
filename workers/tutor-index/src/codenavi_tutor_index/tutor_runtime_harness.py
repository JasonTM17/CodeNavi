"""Offline tutor runtime harness: virtualization spies, scoped cache, permission providers,
source store and contract-link helpers shared by the orchestrator and TC-87/91/100 drills.

Pure Python stdlib only; no provider, network or database calls.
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
    validate_gate1,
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

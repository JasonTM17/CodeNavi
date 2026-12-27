"""Phase 83 Allowlist Projection Extractor + license/expiry/revocation gates.

Never blacklists a full manifest: constructs a brand-new dict containing ONLY
explicit allowlisted keys for approved source types, plus explicit provenance.
Also rejects derivatives whose lineage touches forbidden fields (lineage tracking).
"""

from __future__ import annotations

import copy
import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Mapping

# Approved source types -> exact allowlist of content keys under `manifest`.
APPROVED_SOURCE_FIELDS: dict[str, tuple[str, ...]] = {
    "theory": ("title", "body"),
    "public_statement": ("title", "statement"),
    "worked_public_example": ("title", "examplePrompt", "explanation"),
    "curated_hint": ("title", "hintText", "hintTier"),
}

HARD_FORBIDDEN_FIELDS = (
    "testcases",
    "testcases[hidden]",
    "referenceSolutions",
    "mutantSolutions",
    "hiddenWaves",
    "phaseCProbe",
    "editorial.solution",
    "editorialSolution",
    "privateAnswer",
    "gradingAnswer",
)

FORBIDDEN_SOURCE_TYPES = {
    "reference_solution": "referenceSolutions",
    "private_answer": "referenceSolutions",
    "editorial_solution": "editorial.solution",
    "hidden_testcase": "testcases[hidden]",
    "mutant_solution": "mutantSolutions",
    "hidden_wave": "hiddenWaves",
    "phase_c_probe": "phaseCProbe",
}

APPROVED_LICENSES = {"CC-BY-4.0", "CC-BY-SA-4.0", "MIT", "CodeNavi-Approved-Internal-1.0"}

PROVENANCE_KEYS = (
    "sourceId",
    "revision",
    "sourceType",
    "approvedBy",
    "license",
    "attribution",
    "owner",
    "domainId",
    "aclScope",
    "pillar",
    "locale",
    "expiresAt",
)


def parse_iso8601_utc(value: str) -> float:
    dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def _lineage_tags(source: Mapping[str, Any]) -> set[str]:
    tags: set[str] = set()
    for item in source.get("lineage") or []:
        tags.add(str(item))
    if source.get("derivedFrom") and isinstance(source.get("derivedFrom"), list):
        for item in source["derivedFrom"]:
            tags.add(str(item))
    if source.get("derivedFromForbidden"):
        tags.add("derivedFromForbidden")
    st = str(source.get("sourceType", ""))
    if st in FORBIDDEN_SOURCE_TYPES:
        tags.add(FORBIDDEN_SOURCE_TYPES[st])
    return tags


def _lineage_forbidden(tags: set[str]) -> bool:
    for tag in tags:
        if tag in HARD_FORBIDDEN_FIELDS or tag in FORBIDDEN_SOURCE_TYPES.values():
            return True
        if tag.startswith("referenceSolutions") or tag.startswith("testcases[hidden]") or tag.startswith("editorial.solution"):
            return True
    return False


def extract_allowed_projection(
    source: Mapping[str, Any],
    now_epoch: float,
    now_iso: str | None = None,
) -> dict[str, Any]:
    """Returns {'accepted': True, 'record': {...}} or {'accepted': False, 'reason': ..., 'detail': ...}."""
    stype = source.get("sourceType")
    if stype in FORBIDDEN_SOURCE_TYPES:
        return {"accepted": False, "reason": "forbidden-field", "detail": FORBIDDEN_SOURCE_TYPES[stype]}
    if stype not in APPROVED_SOURCE_FIELDS:
        return {"accepted": False, "reason": "unapproved-source-type", "detail": str(stype)}

    lineage = _lineage_tags(source)
    if _lineage_forbidden(lineage):
        return {"accepted": False, "reason": "lineage-derivative", "detail": sorted(lineage)}

    if source.get("revoked") is True or source.get("publishState") == "revoked":
        return {"accepted": False, "reason": "revoked-source", "detail": source.get("publishState")}
    if source.get("publishState") != "published":
        return {"accepted": False, "reason": "unpublished-draft", "detail": str(source.get("publishState"))}

    license_name = source.get("license")
    if license_name not in APPROVED_LICENSES:
        return {"accepted": False, "reason": "license-unapproved", "detail": str(license_name)}
    if not source.get("attribution") or not str(source.get("attribution")).strip():
        return {"accepted": False, "reason": "attribution-missing", "detail": ""}
    if not source.get("approvedBy"):
        return {"accepted": False, "reason": "reviewer-missing", "detail": ""}

    expires_at = source.get("expiresAt")
    if not expires_at:
        return {"accepted": False, "reason": "expiry-missing", "detail": ""}
    exp_epoch = parse_iso8601_utc(str(expires_at))
    # Strict expiry boundary: expires exactly when now >= expiresAt.
    if now_epoch >= exp_epoch:
        return {"accepted": False, "reason": "expired-license", "detail": str(expires_at)}
    if now_iso is not None and now_iso >= str(expires_at):
        return {"accepted": False, "reason": "expired-license", "detail": str(expires_at)}

    manifest = source.get("manifest")
    if not isinstance(manifest, Mapping):
        return {"accepted": False, "reason": "manifest-missing", "detail": ""}

    allowed_keys = APPROVED_SOURCE_FIELDS[stype]
    projected_fields: dict[str, Any] = {}
    for key in allowed_keys:
        if key not in manifest:
            return {"accepted": False, "reason": "approved-field-missing", "detail": key}
        # Deep-copy only the allowlisted scalar/simple values, never manifest.
        value = manifest[key]
        if isinstance(value, (dict, list)):
            return {"accepted": False, "reason": "approved-field-non-scalar", "detail": key}
        projected_fields[key] = copy.deepcopy(value)

    record: dict[str, Any] = {
        "sourceId": str(source["sourceId"]),
        "revision": int(source["revision"]),
        "sourceType": stype,
        "projectedFields": projected_fields,
        "provenance": {k: source[k] for k in PROVENANCE_KEYS if k != "sourceType"},
        "lineage": sorted(lineage | {stype}),
    }
    text_parts = []
    for k in allowed_keys:
        v = record["projectedFields"][k]
        if isinstance(v, str):
            text_parts.append(v)
    record["text"] = "\n\n".join(text_parts)
    return {"accepted": True, "record": record}


def collect_strings_and_keys(obj: Any) -> list[str]:
    out: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, Mapping):
            for k, v in node.items():
                out.append(str(k))
                walk(v)
        elif isinstance(node, (list, tuple)):
            for v in node:
                walk(v)
        elif isinstance(node, (str, int, float)):
            out.append(str(node))

    walk(obj)
    return out


class FakeEmbeddingAndIndexPipeline:
    """Deterministic stand-in counting every embedding call and index/cache write."""

    def __init__(self) -> None:
        self.embedding_calls: list[dict[str, Any]] = []
        self.index_records: list[dict[str, Any]] = []
        self.cache_entries: dict[str, Any] = {}
        self.rejections: list[dict[str, Any]] = []

    def ingest(self, source: Mapping[str, Any], now_epoch: float) -> dict[str, Any]:
        result = extract_allowed_projection(source, now_epoch)
        if not result["accepted"]:
            self.rejections.append({"sourceId": source.get("sourceId"), "reason": result["reason"], "detail": result.get("detail")})
            return result

        rec = result["record"]
        # Embedding adapter is invoked ONLY after projection + license + expiry pass.
        self.embedding_calls.append(
            {
                "sourceId": rec["sourceId"],
                "revision": rec["revision"],
                "inputText": rec["text"],
                "projectedFields": copy.deepcopy(rec["projectedFields"]),
                "provenance": copy.deepcopy(rec["provenance"]),
            }
        )
        digest = hashlib.sha256(rec["text"].encode("utf-8")).hexdigest()
        self.index_records.append(
            {
                "indexKey": f"{rec['sourceId']}|{rec['revision']}|{digest[:16]}",
                "sourceId": rec["sourceId"],
                "revision": rec["revision"],
                "text": rec["text"],
                "provenance": rec["provenance"],
                "projectedFields": rec["projectedFields"],
            }
        )
        cache_key = hashlib.sha256(
            json.dumps([rec["sourceId"], rec["revision"], digest], separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        self.cache_entries[cache_key] = {"sourceId": rec["sourceId"], "text": rec["text"], "provenance": rec["provenance"]}
        return result

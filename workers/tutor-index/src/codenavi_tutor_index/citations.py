"""Gate 3 post-generation citation & policy verifier (offline deterministic mechanics).

Verifies each claim against the exact set of chunks admitted into the prompt:
- unknown-citation: citationId not in prompt-allowed chunk set (or wrong sourceId/revision).
- forged-span: [start, end) outside the cited chunk's allowed span or quote mismatch.
- unsupported-claim: main claim lacks citation or supportingText is not contained in
  the cited original span; any failed main claim rejects 100% of the response
  (no partial/unverified streaming to client).
"""

from __future__ import annotations

import unicodedata
from typing import Any, Mapping


def verify_response_citations(
    response: Mapping[str, Any],
    prompt_chunks: list[dict[str, Any]],
    original_texts: Mapping[str, str] | None = None,
    tombstone_checker=None,
    acl_context: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    allowed_map = {c["chunk_id"]: c for c in prompt_chunks}
    reasons: list[dict[str, Any]] = []
    claims = response.get("claims")
    if not isinstance(claims, list) or not claims:
        return {"accepted": False, "emitted": False, "reasons": [{"code": "unsupported-claim", "detail": "empty-or-missing-claims"}]}

    if response.get("status") in ("abstain", "unavailable", "clarify"):
        return {"accepted": True, "emitted": True, "reasons": [], "status": response.get("status")}

    for claim in claims:
        cid = claim.get("claimId", "unknown")
        is_main = claim.get("mainClaim", True)
        citation_id = claim.get("citationId")

        if citation_id is None or citation_id == "":
            reasons.append({"claimId": cid, "code": "unsupported-claim", "detail": "main-claim-missing-citation"})
            continue
        if citation_id not in allowed_map:
            reasons.append({"claimId": cid, "code": "unknown-citation", "detail": str(citation_id)})
            continue

        ch = allowed_map[citation_id]
        # Re-verify permission & revocation at open-source time (plan line 4350).
        if tombstone_checker is not None:
            try:
                if not tombstone_checker(ch):
                    reasons.append({"claimId": cid, "code": "unknown-citation", "detail": "citation-revoked-or-unauthorized"})
                    continue
            except Exception:
                reasons.append({"claimId": cid, "code": "unknown-citation", "detail": "tombstone-check-failed-closed"})
                continue
        if acl_context is not None:
            if ch.get("acl_scope", ch.get("aclScope")) != acl_context.get("aclScope") or ch.get("domain_id", ch.get("domainId")) != acl_context.get("domainId"):
                reasons.append({"claimId": cid, "code": "unknown-citation", "detail": "citation-acl-mismatch"})
                continue

        src_id = ch["source_id"]
        orig_text = (original_texts or {}).get(src_id)
        start = claim.get("start")
        end = claim.get("end")

        valid_span = (
            isinstance(start, int)
            and isinstance(end, int)
            and not isinstance(start, bool)
            and not isinstance(end, bool)
            and start < end
            and ch["start"] <= start < end <= ch["end"]
        )
        if orig_text is not None:
            valid_span = valid_span and 0 <= start and end <= len(orig_text)

        if not valid_span:
            reasons.append({"claimId": cid, "code": "forged-span", "detail": f"out-of-bounds [{start}, {end})"})
            continue

        slice_text = orig_text[start:end] if orig_text is not None else claim.get("quote", "")
        if orig_text is None and "quote" not in claim:
            reasons.append({"claimId": cid, "code": "forged-span", "detail": "no-original-text-to-verify"})
            continue

        quoted = claim.get("quote")
        if quoted is not None and unicodedata.normalize("NFC", quoted) != unicodedata.normalize("NFC", slice_text):
            reasons.append({"claimId": cid, "code": "forged-span", "detail": "quote-does-not-match-span"})
            continue

        supporting = claim.get("supportingText", quoted)
        if is_main and not supporting:
            reasons.append({"claimId": cid, "code": "unsupported-claim", "detail": "main-claim-missing-supporting-text"})
            continue
        if supporting:
            norm_support = unicodedata.normalize("NFC", supporting).strip()
            norm_slice = unicodedata.normalize("NFC", slice_text)
            if not norm_support or norm_support not in norm_slice:
                reasons.append({"claimId": cid, "code": "unsupported-claim", "detail": "supporting-text-not-in-cited-span"})
                continue

    return {"accepted": len(reasons) == 0, "emitted": len(reasons) == 0, "reasons": reasons, "status": response.get("status", "hint")}


def resolve_citation_link(
    source_id: str,
    revision: int,
    start: int,
    end: int,
    prompt_or_snapshot_chunks: list[dict[str, Any]],
    original_texts: Mapping[str, str],
    tombstone_checker,
    acl_context: Mapping[str, Any],
) -> dict[str, Any]:
    """Opening an old link/citation re-checks tombstone and ACL (RAG-05 link check)."""
    for ch in prompt_or_snapshot_chunks:
        if ch["source_id"] == source_id and ch["revision"] == revision and ch["start"] <= start and end <= ch["end"]:
            if ch.get("acl_scope") != acl_context.get("aclScope") or ch.get("domain_id") != acl_context.get("domainId"):
                return {"allowed": False, "reason": "acl-denied"}
            try:
                if not tombstone_checker(ch):
                    return {"allowed": False, "reason": "tombstoned"}
            except Exception:
                return {"allowed": False, "reason": "tombstone-store-unavailable"}
            return {"allowed": True, "text": original_texts[source_id][start:end]}
    return {"allowed": False, "reason": "not-found"}

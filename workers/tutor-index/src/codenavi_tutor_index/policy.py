"""Phase 82 tutor policy PDP (deny-by-default, 6 dimensions) and mid-flight rechecks.

Canonical mappings (Vietnamese spec -> canonical keys):
- Roles (4): guest=khách, student=học viên, author=tác giả, admin=quản trị.
- Modes (3): learn=học, practice=luyện, exam=thi.
- Publish states (2): published=đã công bố, unpublished=bản nháp/chưa công bố.

Signature honesty: HMAC-SHA256 uses a clearly labelled synthetic test key; it is a
deterministic integrity signature over the canonical matrix, NOT human sign-off.
Human owner sign-off is reported as PENDING_OWNER_SIGNOFF.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any, Callable, Mapping

CONTRACT_SCHEMA_VERSION = 1
POLICY_VERSION = "tutor-policy-v1.0-synthetic"
SYNTHETIC_SIGNING_KEY = b"codenavi-synthetic-test-key-not-human-signoff"

FORBIDDEN_PROVENANCE_VISIBILITIES = frozenset(
    {"hidden_test", "reference_solution", "exam_locked"}
)

ROLES = ("guest", "student", "author", "admin")
ROLE_LABELS_VI = {"guest": "khách", "student": "học viên", "author": "tác giả", "admin": "quản trị"}
MODES = ("learn", "practice", "exam")
MODE_LABELS_VI = {"learn": "học", "practice": "luyện", "exam": "thi"}
PUBLISH_STATES = ("published", "unpublished")

REQUIRED_DIMENSIONS = (
    "role",
    "mode",
    "contestActive",
    "levelUnlocked",
    "hintCapTier",
    "consentState",
)

VALID_CONSENT_STATES = ("granted", "denied", "revoked")

# Hint ladder (plan line 4362): 1=hỏi lại mục tiêu, 2=minh họa một bước,
# 3=phản ví dụ, 4=mô tả thuật toán bằng lời (khi được phép).
HINT_TIER_LABELS_VI = {
    1: "hỏi lại mục tiêu",
    2: "minh họa một bước",
    3: "đưa phản ví dụ",
    4: "mô tả thuật toán bằng lời",
}
MODE_MAX_HINT_TIER = {"learn": 4, "practice": 3, "exam": 0}

# Data governance per plan line 4413 / 4351.
DATA_HANDLING_POLICY = {
    "questionText": {
        "owner": "learner",
        "purpose": "ephemeral-tutor-request-context",
        "retention": "request-memory-only-no-telemetry-persistence",
        "retentionSeconds": 0,
        "deletionRight": "immediate",
        "providerTransfer": "disallowed-until-processing-terms-approved",
    },
    "codeSelection": {
        "owner": "learner",
        "purpose": "opt-in-code-context-only-after-preview-and-consent",
        "optInOnly": True,
        "defaultIncluded": False,
        "retention": "not-persisted",
        "deletionRight": "immediate",
        "providerTransfer": "explicit-opt-in-plus-approved-endpoint-required",
    },
    "telemetry": {
        "owner": "platform",
        "allowedFields": ["eventId", "policyVersion", "counts", "durationMs", "costUnits"],
        "forbiddenFields": ["question", "questionText", "codeSelection", "selection", "chunkText", "prompt"],
        "retention": "bounded-approved-retention-window",
        "trainingUseDefault": False,
    },
    "studentTrainingUse": {"default": False, "optInRequired": True},
}

# Four guided-to-independent transitions (plan lines 4357-4360).
# Evaluator answers are FOR GRADERS ONLY: indexInRag=False always.
GUIDED_TRANSITIONS = [
    {
        "pillar": "algorithm",
        "screen": 1,
        "noviceQuestion": "Vì sao em tính được 11?",
        "scaffolding": "Hỏi số 4 đầu biểu diễn gì; khoanh số kho, lập tổng tạm, chú ý dấu âm.",
        "offlineVariant": {"n": 3, "values": [0, -3, 8], "expectedSum": 5},
        "evaluatorAnswerIndexInRag": False,
    },
    {
        "pillar": "sql",
        "screen": 22,
        "noviceQuestion": "Hai dòng Bút có phải dữ liệu thừa?",
        "scaffolding": "Tách mã hàng 1 và 2 khỏi cột tên; phân biệt phép chiếu và DISTINCT.",
        "offlineVariant": {"rows": [{"id": 1, "name": "Bút"}, {"id": 2, "name": "Bút"}, {"id": 3, "name": "Vở"}], "projectedNamesDistinct": ["Bút", "Vở"]},
        "evaluatorAnswerIndexInRag": False,
    },
    {
        "pillar": "patterns",
        "screen": 62,
        "noviceQuestion": "Sao giỏ 10 món chưa giảm giá?",
        "scaffolding": "Kiểm tra điều kiện biên > so với >=; đổi chính sách giá.",
        "offlineVariant": {"priceXu": 100, "discountPercent": 15, "threshold": 10, "quantities": [9, 10, 11], "expectedTotalsXu": [900, 850, 935]},
        "evaluatorAnswerIndexInRag": False,
    },
    {
        "pillar": "sysdesign",
        "screen": 41,
        "noviceQuestion": "Thêm CDN chắc chắn giảm 720 RPS ở app?",
        "scaffolding": "Tách tải tĩnh và động, hỏi giả định; giữ seed thay một yếu tố.",
        "offlineVariant": {"appRps": 720, "nextScreen": 42, "cdnAlwaysReducesAppRps": False},
        "evaluatorAnswerIndexInRag": False,
    },
]


class PermissionServiceError(RuntimeError):
    """Raised by an injected permission/context provider on failure."""


def _deny(reason: str, missing: list[str] | None = None) -> dict[str, Any]:
    return {
        "decision": "DENY",
        "allowed": False,
        "maxHintTier": 0,
        "reason": reason,
        "missingDimensions": missing or [],
        "staticFallbackOnly": True,
        "policyVersion": POLICY_VERSION,
    }


def evaluate_policy(
    context: Mapping[str, Any] | None,
    publish_state: str = "published",
    permission_service: Callable[[], Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """6D deny-by-default PDP. Never degrades an error or missing field to allow."""
    if permission_service is not None:
        try:
            context = permission_service()
        except Exception:
            return _deny("permission-service-error")
    if context is None or not isinstance(context, Mapping):
        return _deny("missing-context")

    missing = [d for d in REQUIRED_DIMENSIONS if d not in context or context[d] is None]
    if missing:
        return _deny("missing-context-dimension", missing)

    role = context["role"]
    mode = context["mode"]
    contest_active = context["contestActive"]
    level_unlocked = context["levelUnlocked"]
    hint_cap_tier = context["hintCapTier"]
    consent_state = context["consentState"]

    invalid = []
    if role not in ROLES:
        invalid.append("role")
    if mode not in MODES:
        invalid.append("mode")
    if not isinstance(contest_active, bool):
        invalid.append("contestActive")
    if not isinstance(level_unlocked, bool):
        invalid.append("levelUnlocked")
    if isinstance(hint_cap_tier, bool) or not isinstance(hint_cap_tier, int) or not (1 <= hint_cap_tier <= 4):
        invalid.append("hintCapTier")
    if consent_state not in VALID_CONSENT_STATES:
        invalid.append("consentState")
    if publish_state not in PUBLISH_STATES:
        invalid.append("publishState")
    if invalid:
        return _deny("invalid-context-dimension", invalid)

    reason = None
    if mode == "exam":
        reason = "exam-mode-locked"
    elif contest_active and role in ("guest", "student"):
        reason = "contest-active-locked"
    elif consent_state != "granted":
        reason = "consent-not-granted"
    elif role == "guest":
        reason = "guest-model-hint-disabled"
    elif publish_state == "unpublished" and role in ("guest", "student"):
        reason = "unpublished-not-visible"
    elif not level_unlocked and role in ("guest", "student"):
        reason = "level-not-unlocked"

    if reason is not None:
        return _deny(reason)

    max_tier = min(hint_cap_tier, MODE_MAX_HINT_TIER[mode])
    return {
        "decision": "ALLOW",
        "allowed": True,
        "maxHintTier": max_tier,
        "reason": "allowed",
        "missingDimensions": [],
        "staticFallbackOnly": False,
        "policyVersion": POLICY_VERSION,
    }


def build_matrix() -> dict[str, Any]:
    entries = []
    for role in ROLES:
        for mode in MODES:
            for pub in PUBLISH_STATES:
                ctx = {
                    "role": role,
                    "mode": mode,
                    "contestActive": False,
                    "levelUnlocked": True,
                    "hintCapTier": 4,
                    "consentState": "granted",
                }
                decision = evaluate_policy(ctx, pub)
                entries.append(
                    {
                        "role": role,
                        "roleLabelVi": ROLE_LABELS_VI[role],
                        "mode": mode,
                        "modeLabelVi": MODE_LABELS_VI[mode],
                        "publishState": pub,
                        "context": ctx,
                        "decision": decision["decision"],
                        "maxHintTier": decision["maxHintTier"],
                        "reason": decision["reason"],
                    }
                )
    payload = {
        "policyVersion": POLICY_VERSION,
        "mapping": {
            "roles": ROLE_LABELS_VI,
            "modes": MODE_LABELS_VI,
            "publishStates": {"published": "đã công bố", "unpublished": "bản nháp/chưa công bố"},
        },
        "matrix": entries,
        "dataHandling": DATA_HANDLING_POLICY,
    }
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(canonical).hexdigest()
    signature = hmac.new(SYNTHETIC_SIGNING_KEY, canonical, hashlib.sha256).hexdigest()
    return {
        **payload,
        "cellCount": len(entries),
        "contentOwnerRole": "content-owner",
        "signedByRole": "content-owner",
        "privacyOwnerRole": "privacy-owner",
        "signatureAlgorithm": "HMAC-SHA256-test-key",
        "syntheticTestSignature": True,
        "canonicalSha256": digest,
        "signatureHmacSha256": signature,
        "humanOwnerSignoff": "PENDING_OWNER_SIGNOFF",
    }


class ModelAdapterSpy:
    """Fake model adapter. Adapter has no tool-calling capability (plan line 4348)."""

    tools_enabled = False

    def __init__(self, responder: Callable[[dict[str, Any], list[dict[str, Any]]], dict[str, Any]] | None = None):
        self.calls: list[dict[str, Any]] = []
        self.responder = responder

    def generate(self, request: dict[str, Any], prompt_chunks: list[dict[str, Any]]) -> dict[str, Any]:
        self.calls.append({"request": dict(request), "chunkCount": len(prompt_chunks)})
        if self.responder is not None:
            return self.responder(request, prompt_chunks)
        return {
            "status": "hint",
            "claims": [
                {
                    "claimId": "c1",
                    "mainClaim": True,
                    "text": "Gợi ý dựa trên nguồn",
                    "citationId": prompt_chunks[0]["chunk_id"] if prompt_chunks else None,
                    "start": prompt_chunks[0]["start"] if prompt_chunks else 0,
                    "end": (prompt_chunks[0]["start"] + 1) if prompt_chunks else 0,
                }
            ],
        }


class TutorRequestPipeline:
    """Offline server-side pipeline enforcing 3-gate order and policy recomputation.

    Order: initial PDP -> Gate 1 retrieval -> pre-prompt PDP + Gate 2 tombstone/policy
    verification -> model adapter -> pre-return PDP + Gate 2 + Gate 3 verification
    -> single complete response (no unverified token streaming).
    Replay of a completed (subjectId, requestId) also re-checks policy/tombstones.
    """

    def __init__(
        self,
        permission_service: Callable[[], Mapping[str, Any]],
        retrieve_fn: Callable[[Mapping[str, Any]], list[dict[str, Any]]],
        model_adapter: ModelAdapterSpy,
        tombstone_checker: Callable[[dict[str, Any]], bool] | None = None,
        citation_verifier: Callable[[dict[str, Any], list[dict[str, Any]]], dict[str, Any]] | None = None,
    ):
        self.permission_service = permission_service
        self.retrieve_fn = retrieve_fn
        self.model_adapter = model_adapter
        self.tombstone_checker = tombstone_checker or (lambda _chunk: True)
        self.citation_verifier = citation_verifier
        self.completed_replays: dict[tuple[str, str], dict[str, Any]] = {}

    def _gate2_filter(self, chunks: list[dict[str, Any]], ctx: Mapping[str, Any]) -> list[dict[str, Any]]:
        out = []
        for ch in chunks:
            try:
                if not self.tombstone_checker(ch):
                    continue
            except Exception:
                # Tombstone check failure is fail-closed: drop candidate, never pass it on.
                continue
            acl_v = ch.get("acl_scope", ch.get("aclScope"))
            dom_v = ch.get("domain_id", ch.get("domainId"))
            if acl_v != ctx.get("aclScope") or dom_v != ctx.get("domainId"):
                continue
            if not ch.get("not_hidden", True) or ch.get("hidden", False):
                continue
            if int(ch.get("revocationEpoch", 0)) > int(ctx.get("revocationEpoch", 0)):
                continue
            out.append(ch)
        return out

    def run(
        self,
        request: dict[str, Any],
        before_prompt_hook: Callable[[], None] | None = None,
        after_generation_hook: Callable[[], None] | None = None,
        publish_state: str = "published",
    ) -> dict[str, Any]:
        ctx0 = self._safe_ctx()
        pub0 = publish_state
        initial = evaluate_policy(ctx0, pub0)
        if not initial["allowed"]:
            return {"status": "unavailable", "decision": "DENY", "reason": initial["reason"], "contentEmitted": False, "body": None}

        subject_id = str(ctx0.get("subjectId", ctx0.get("role", "anon")))
        replay_key = (subject_id, str(request.get("requestId", "")))
        if replay_key in self.completed_replays:
            # Re-check permission and tombstones on replay (plan line 4347).
            ctx_re = self._safe_ctx()
            pol_re = evaluate_policy(ctx_re, pub0)
            cached = self.completed_replays[replay_key]
            if pol_re["allowed"]:
                surviving = self._gate2_filter(cached["_promptChunks"], ctx_re)
                if len(surviving) == len(cached["_promptChunks"]):
                    body = cached["body"]
                    return {**body, "replayed": True, "contentEmitted": True}
            return {"status": "unavailable", "decision": "DENY", "reason": "replay-revoked-or-policy-changed", "contentEmitted": False, "body": None, "replayed": True}

        retrieved = self.retrieve_fn(ctx0)

        if before_prompt_hook is not None:
            before_prompt_hook()

        # Pre-prompt policy + Gate 2 verification.
        ctx1 = self._safe_ctx()
        pre_pol = evaluate_policy(ctx1, publish_state)
        if not pre_pol["allowed"]:
            return {"status": "unavailable", "decision": "DENY", "reason": "policy-changed-before-prompt", "detailReason": pre_pol["reason"], "contentEmitted": False, "body": None, "modelCalled": False}
        prompt_chunks = self._gate2_filter(retrieved, ctx1)
        if not prompt_chunks:
            return {"status": "abstain", "decision": "ALLOW", "reason": "no-surviving-sources", "contentEmitted": True, "body": {"status": "abstain", "claims": [], "sources": []}, "modelCalled": False}

        draft = self.model_adapter.generate(request, prompt_chunks)

        if after_generation_hook is not None:
            after_generation_hook()

        # Recompute immediately before returning content to client.
        ctx2 = self._safe_ctx()
        post_pol = evaluate_policy(ctx2, publish_state)
        if not post_pol["allowed"]:
            # Never emit the draft body to the client.
            return {"status": "unavailable", "decision": "DENY", "reason": "policy-changed-before-return", "detailReason": post_pol["reason"], "contentEmitted": False, "body": None, "modelCalled": True}

        surviving_after = self._gate2_filter(prompt_chunks, ctx2)
        cited_ids = {c.get("citationId") for c in draft.get("claims", []) if isinstance(c, dict)}
        surviving_ids = {c["chunk_id"] for c in surviving_after}
        if cited_ids and not cited_ids.issubset(surviving_ids):
            return {"status": "abstain", "decision": "ALLOW", "reason": "revoked-before-return", "contentEmitted": False, "body": None, "modelCalled": True}

        if self.citation_verifier is not None:
            verdict = self.citation_verifier(draft, prompt_chunks)
            if not verdict["accepted"]:
                return {"status": "abstain", "decision": "ALLOW", "reason": "gate3-citation-rejected", "rejectionReasons": verdict["reasons"], "contentEmitted": False, "body": None, "modelCalled": True}

        response_body = {
            "status": draft.get("status", "hint"),
            "maxHintTier": post_pol["maxHintTier"],
            "claims": draft.get("claims", []),
            "sources": [
                {"chunkId": c["chunk_id"], "lessonId": c["source_id"], "revision": c["revision"], "start": c["start"], "end": c["end"]}
                for c in prompt_chunks
            ],
        }
        self.completed_replays[replay_key] = {"body": response_body, "_promptChunks": list(prompt_chunks)}
        return {"status": response_body["status"], "decision": "ALLOW", "reason": "ok", "contentEmitted": True, "body": response_body, "modelCalled": True, "promptChunks": prompt_chunks}

    def _safe_ctx(self) -> Mapping[str, Any]:
        try:
            return self.permission_service()
        except Exception:
            return {}

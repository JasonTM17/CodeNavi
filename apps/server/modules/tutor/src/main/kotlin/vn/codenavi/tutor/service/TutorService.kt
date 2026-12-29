package vn.codenavi.tutor.service

import org.springframework.stereotype.Service
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorErasureTombstonePort
import vn.codenavi.tutor.api.TutorPolicyContextProvider
import vn.codenavi.tutor.domain.TutorContextPolicy
import vn.codenavi.tutor.domain.TutorSearchPolicy
import vn.codenavi.tutor.dto.TutorCapabilitiesResponse
import vn.codenavi.tutor.dto.TutorChunkDto
import vn.codenavi.tutor.dto.TutorConsentResponse
import vn.codenavi.tutor.dto.TutorConsentUpsertRequest
import vn.codenavi.tutor.dto.TutorPolicyDecisionDto
import vn.codenavi.tutor.dto.TutorPolicyEvaluateRequest
import vn.codenavi.tutor.dto.TutorPolicyEvaluateResponse
import vn.codenavi.tutor.dto.TutorPrivacyEraseRequest
import vn.codenavi.tutor.dto.TutorPrivacyEraseResponse
import vn.codenavi.tutor.dto.TutorSearchRequest
import vn.codenavi.tutor.dto.TutorSearchResponse
import java.time.Clock
import java.time.temporal.ChronoUnit

/**
 * Tutor read, policy and privacy slice:
 * - Authenticated Vietnamese lexical retrieval over the active approved snapshot.
 * - Server-derived 6D deny-by-default PDP (`TutorContextPolicy`) enforcing owner sign-off #6=B:
 *   production serves static approved hints only; external LLM dispatch is locked off (`false`).
 * - Field-level learner context erasure writing SHA-256 `subject_hash` tombstones to
 *   `platform.erasure_tombstones` and audit records to `tutor.erasure_runs`.
 */
@Service
class TutorService(
    private val tutorApi: TutorApi,
    private val policyContextProvider: TutorPolicyContextProvider? = null,
    private val erasureTombstonePort: TutorErasureTombstonePort? = null,
    private val clock: Clock = Clock.systemUTC(),
) {
    fun capabilities(): TutorCapabilitiesResponse = TutorCapabilitiesResponse(
        contractVersion = 1,
        retrieval = "lexical_vi",
        pillars = TutorSearchPolicy.PILLARS,
        maxLimit = TutorSearchPolicy.MAX_LIMIT,
        requiresAuthentication = true,
        productionStaticHintsOnly = true,
        llmDispatchAllowed = false,
    )

    fun search(principal: Principal, body: TutorSearchRequest): TutorSearchResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val input = TutorSearchPolicy.validate(body.pillar, body.query, body.exactToken, body.limit)
        policyContextProvider?.let { provider ->
            val role = TutorContextPolicy.canonicalRole(authenticated = true, principalRoles = principal.roles)
            val live = provider.resolve(principal, problemId = 0, mode = "practice", now = clock.instant())
            if (live.contestActive && (role == "guest" || role == "student")) {
                throw ForbiddenError("TUTOR_LOCKED_DURING_CONTEST")
            }
        }
        val scopes = TutorSearchPolicy.allowedAclScopes(principal)
        val hits = tutorApi.searchLexical(
            domainId = principal.domainId,
            pillar = input.pillar,
            allowedAclScopes = scopes,
            query = input.query,
            exactToken = input.exactToken,
            limit = input.limit,
        )
        return TutorSearchResponse(
            contractVersion = 1,
            pillar = input.pillar,
            count = hits.size,
            items = hits.map { hit ->
                TutorChunkDto(
                    chunkId = hit.chunkId,
                    sourceId = hit.sourceId,
                    revisionId = hit.revisionId,
                    content = hit.content,
                )
            },
        )
    }

    fun evaluatePolicy(principal: Principal?, body: TutorPolicyEvaluateRequest): TutorPolicyEvaluateResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val problemId = body.problemId ?: throw ValidationError("INVALID_PROBLEM_ID")
        if (problemId <= 0) throw ValidationError("INVALID_PROBLEM_ID")
        val mode = body.mode?.trim() ?: throw ValidationError("INVALID_MODE")
        if (mode !in TutorContextPolicy.MODES) throw ValidationError("INVALID_MODE")

        val provider = policyContextProvider
        val now = clock.instant()
        val role = TutorContextPolicy.canonicalRole(
            authenticated = principal != null,
            principalRoles = principal?.roles ?: emptySet(),
        )
        val turn = TutorContextPolicy.evaluateTurn(
            fetchContext = {
                if (principal == null || provider == null) {
                    null
                } else {
                    val live = provider.resolve(principal, problemId, mode, now)
                    TutorContextPolicy.ContextInput(
                        role = role,
                        mode = mode,
                        contestActive = live.contestActive,
                        levelUnlocked = live.levelUnlocked,
                        hintCapTier = live.hintCapTier,
                        consentState = live.consentState,
                        publishState = live.publishState,
                    )
                }
            },
            staticHintGenerator = { decision ->
                "STATIC_HINT_TIER_${decision.maxHintTier}"
            },
        )
        return TutorPolicyEvaluateResponse(
            stage = turn.stage,
            contentEmitted = turn.contentEmitted,
            modelCalls = turn.modelCalls,
            hintBody = turn.body,
            initial = turn.initialDecision.toDto(),
            prePrompt = turn.prePromptDecision?.toDto(),
            preReturn = turn.preReturnDecision?.toDto(),
            dataHandling = TutorContextPolicy.DATA_HANDLING_SUMMARY,
        )
    }

    fun upsertConsent(principal: Principal, body: TutorConsentUpsertRequest): TutorConsentResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val problemId = body.problemId ?: throw ValidationError("INVALID_PROBLEM_ID")
        if (problemId <= 0) throw ValidationError("INVALID_PROBLEM_ID")
        val consentState = body.consentState?.trim() ?: throw ValidationError("INVALID_CONSENT_STATE")
        if (consentState !in TutorContextPolicy.CONSENT_STATES) throw ValidationError("INVALID_CONSENT_STATE")
        val ttlDays = (body.ttlDays ?: 7).coerceIn(1, 90)
        val now = clock.instant()
        val expiresAt = now.plus(ttlDays.toLong(), ChronoUnit.DAYS)
        val stored = tutorApi.upsertLearnerContext(
            domainId = principal.domainId,
            uid = principal.uid,
            problemId = problemId,
            consentState = consentState,
            draftQuestion = body.draftQuestion?.take(MAX_DRAFT_QUESTION_CHARS),
            codeSelectionOptIn = if (consentState == "granted") body.codeSelectionOptIn?.take(MAX_CODE_SELECTION_CHARS) else null,
            expiresAt = expiresAt,
            now = now,
        )
        return TutorConsentResponse(
            domainId = stored.domainId,
            problemId = stored.problemId,
            consentState = stored.consentState,
            hasDraftQuestion = stored.hasDraftQuestion,
            hasCodeSelectionOptIn = stored.hasCodeSelectionOptIn,
        )
    }

    fun eraseLearnerData(principal: Principal, body: TutorPrivacyEraseRequest): TutorPrivacyEraseResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val targetUid = body.targetUid ?: principal.uid
        if (targetUid <= 0) throw ValidationError("INVALID_UID")
        if (targetUid != principal.uid && !principal.isStaff()) {
            throw ForbiddenError("PERMISSION_DENIED")
        }
        val reason = body.reason?.trim()?.ifEmpty { "learner-privacy-erasure" } ?: "learner-privacy-erasure"
        val tombstonePort = erasureTombstonePort ?: error("TutorErasureTombstonePort is not configured")
        val now = clock.instant()
        val subjectHash = CryptoDigest.sha256Hex("${principal.domainId}:$targetUid")
        val erasedRows = tutorApi.eraseLearnerContextFields(principal.domainId, targetUid, now)
        val tombstoneId = tombstonePort.recordErasureTombstone(
            domainId = principal.domainId,
            subjectHash = subjectHash,
            scope = ERASURE_SCOPE,
            erasedAt = now,
        )
        val runId = UuidV7.generate()
        tutorApi.recordErasureRun(
            runId = runId,
            domainId = principal.domainId,
            subjectHash = subjectHash,
            requestedByUid = principal.uid,
            erasedRowCount = erasedRows,
            tombstoneId = tombstoneId,
            reason = reason.take(200),
            executedAt = now,
        )
        return TutorPrivacyEraseResponse(
            runId = runId.toString(),
            domainId = principal.domainId,
            subjectHash = subjectHash,
            erasedRowCount = erasedRows,
            tombstoneId = tombstoneId,
            reason = reason.take(200),
            executedAt = now.toString(),
        )
    }

    private fun TutorContextPolicy.Decision.toDto(): TutorPolicyDecisionDto = TutorPolicyDecisionDto(
        decision = decision,
        allowed = allowed,
        maxHintTier = maxHintTier,
        reason = reason,
        missingDimensions = missingDimensions,
        staticFallbackOnly = staticFallbackOnly,
        productionStaticHintsOnly = productionStaticHintsOnly,
        llmDispatchAllowed = llmDispatchAllowed,
        policyVersion = policyVersion,
    )

    companion object {
        const val MAX_DRAFT_QUESTION_CHARS = 2_000
        const val MAX_CODE_SELECTION_CHARS = 8_000
        val ERASURE_SCOPE: List<String> = listOf("tutor.draft_question", "tutor.code_selection_opt_in", "tutor.consent_state")
    }
}

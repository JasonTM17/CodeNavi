package vn.codenavi.tutor.service

import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorErasureLockPort
import vn.codenavi.tutor.api.TutorErasureTombstonePort
import vn.codenavi.tutor.api.TutorKillSwitchPort
import vn.codenavi.tutor.api.TutorLlmClient
import vn.codenavi.tutor.api.TutorLlmRequest
import vn.codenavi.tutor.api.TutorPolicyContextProvider
import vn.codenavi.tutor.domain.TutorContextPolicy
import vn.codenavi.tutor.domain.TutorSafetyGates
import vn.codenavi.tutor.domain.TutorSearchPolicy
import vn.codenavi.tutor.dto.TutorAskRequest
import vn.codenavi.tutor.dto.TutorAskResponse
import vn.codenavi.tutor.dto.TutorCapabilitiesResponse
import vn.codenavi.tutor.dto.TutorChunkDto
import vn.codenavi.tutor.dto.TutorCitationDto
import vn.codenavi.tutor.dto.TutorConsentResponse
import vn.codenavi.tutor.dto.TutorConsentUpsertRequest
import vn.codenavi.tutor.dto.TutorPolicyDecisionDto
import vn.codenavi.tutor.dto.TutorPolicyEvaluateRequest
import vn.codenavi.tutor.dto.TutorPolicyEvaluateResponse
import vn.codenavi.tutor.dto.TutorPrivacyEraseRequest
import vn.codenavi.tutor.dto.TutorPrivacyEraseResponse
import vn.codenavi.tutor.dto.TutorSearchRequest
import vn.codenavi.tutor.dto.TutorSearchResponse
import vn.codenavi.tutor.dto.TutorUsageDto
import java.math.BigDecimal
import java.time.Clock
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.concurrent.ConcurrentHashMap

/**
 * Tutor read, policy, privacy, and DeepSeek RAG Socratic orchestration slice (6=A+DeepSeek).
 * Fails closed to static approved hints when `llmEnabled=false`, kill-switch is off,
 * DeepSeek API key is absent, budget is exhausted, or Gate 1/2/3 rejects output.
 */
@Service
class TutorService(
    private val tutorApi: TutorApi,
    private val policyContextProvider: TutorPolicyContextProvider? = null,
    private val erasureTombstonePort: TutorErasureTombstonePort? = null,
    private val erasureLockPort: TutorErasureLockPort? = null,
    private val llmClient: TutorLlmClient? = null,
    private val killSwitchPort: TutorKillSwitchPort? = null,
    private val clock: Clock = Clock.systemUTC(),
    private val dailyCapUsd: BigDecimal = DEFAULT_DAILY_CAP_USD,
    private val estimatedMaxRequestUsd: BigDecimal = DEFAULT_ESTIMATED_MAX_USD,
    private val maxOutputTokens: Int = DEFAULT_MAX_OUTPUT_TOKENS,
) {
    /**
     * Thread-safe registry of `(domainId, targetUid)` pairs whose erasure run is currently executing
     * (`BR-17`, `BR-18`). Entries are added before the destructive write and removed in a `finally`
     * block, so a crash mid-erasure cannot leave a permanently stuck flag.
     */
    private val inFlightErasures: MutableSet<String> = ConcurrentHashMap.newKeySet()

    private fun erasureKey(domainId: String, targetUid: Long): String = "$domainId:$targetUid"

    private fun erasureInProgress(domainId: String, targetUid: Long): Boolean =
        inFlightErasures.contains(erasureKey(domainId, targetUid))

    private fun runtimeLlmAllowed(): Boolean =
        llmClient?.isConfigured() == true && (killSwitchPort?.isEnabled() == true)

    fun capabilities(): TutorCapabilitiesResponse {
        val llmReady = runtimeLlmAllowed()
        return TutorCapabilitiesResponse(
            contractVersion = 1,
            retrieval = "lexical_vi",
            pillars = TutorSearchPolicy.PILLARS,
            maxLimit = TutorSearchPolicy.MAX_LIMIT,
            requiresAuthentication = true,
            productionStaticHintsOnly = !llmReady,
            llmDispatchAllowed = llmReady,
        )
    }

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

    fun ask(principal: Principal, body: TutorAskRequest): TutorAskResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val problemId = body.problemId ?: throw ValidationError("INVALID_PROBLEM_ID")
        if (problemId <= 0) throw ValidationError("INVALID_PROBLEM_ID")
        val pillar = body.pillar?.trim() ?: throw ValidationError("INVALID_PILLAR")
        if (pillar !in TutorSearchPolicy.PILLARS) throw ValidationError("INVALID_PILLAR")
        val mode = body.mode?.trim() ?: throw ValidationError("INVALID_MODE")
        if (mode !in TutorContextPolicy.MODES) throw ValidationError("INVALID_MODE")

        val now = clock.instant()
        val role = TutorContextPolicy.canonicalRole(authenticated = true, principalRoles = principal.roles)
        val live = policyContextProvider?.resolve(principal, problemId, mode, now)
        val context = live?.let {
            TutorContextPolicy.ContextInput(
                role = role,
                mode = mode,
                contestActive = it.contestActive,
                levelUnlocked = it.levelUnlocked,
                hintCapTier = body.hintTier?.coerceIn(1, it.hintCapTier) ?: it.hintCapTier,
                consentState = it.consentState,
                publishState = it.publishState,
            )
        }
        val llmReady = runtimeLlmAllowed()
        val gate1 = TutorSafetyGates.evaluatePreLlm(
            context = context,
            question = body.question,
            codeSelection = body.codeSelection,
            runtimeLlmEnabled = llmReady,
        )
        if (!gate1.allowed) {
            return TutorAskResponse(
                mode = "denied",
                answer = "",
                citations = emptyList(),
                hintTier = 0,
                policyReason = gate1.reason,
                modelCalls = 0,
                usage = TutorUsageDto(0, 0, "POLICY_DENIED"),
            )
        }

        val chunks = tutorApi.searchLexicalForProblem(
            domainId = principal.domainId,
            pillar = pillar,
            allowedAclScopes = TutorSearchPolicy.allowedAclScopes(principal),
            query = gate1.sanitizedQuestion.take(TutorSearchPolicy.MAX_QUERY_LENGTH),
            exactToken = null,
            limit = 5,
            problemId = problemId,
        )
        val maxTier = gate1.policyDecision.maxHintTier

        fun staticFallback(reason: String, providerCode: String, inputTokens: Int = 0, outputTokens: Int = 0, calls: Int = 0) =
            TutorAskResponse(
                mode = "static_fallback",
                answer = TutorSafetyGates.buildStaticFallbackAnswer(pillar, maxTier, chunks),
                citations = chunks.take(1).map {
                    TutorCitationDto(it.chunkId, it.sourceId, it.revisionId, it.content.trim().take(240))
                },
                hintTier = maxTier,
                policyReason = reason,
                modelCalls = calls,
                usage = TutorUsageDto(inputTokens, outputTokens, providerCode),
            )

        if (!gate1.llmAllowed || llmClient == null) {
            return staticFallback(reason = "llm-disabled-or-killswitch", providerCode = "STATIC_FALLBACK")
        }

        val dayKey: LocalDate = now.atZone(ZoneOffset.UTC).toLocalDate()
        val scopeKey = "domain:${principal.domainId}"
        val requestId = UuidV7.generate().toString()
        tutorApi.ensureDailyBudget(scopeKey, dayKey, dailyCapUsd, now)
        val reserved = tutorApi.reserveBudget(
            scopeKey = scopeKey,
            dayKey = dayKey,
            requestId = requestId,
            domainId = principal.domainId,
            uid = principal.uid,
            estimatedMaxUsd = estimatedMaxRequestUsd,
            now = now,
        )
        if (!reserved) {
            return staticFallback(reason = "daily-budget-exhausted", providerCode = "BUDGET_EXHAUSTED")
        }

        val prompt = TutorSafetyGates.buildGroundedSocraticPrompt(
            pillar = pillar,
            question = gate1.sanitizedQuestion,
            codeSelection = gate1.sanitizedCodeSelection,
            chunks = chunks,
            maxHintTier = maxTier,
        )
        val llmResult = llmClient.complete(
            TutorLlmRequest(
                systemPrompt = prompt.systemPrompt,
                userPrompt = prompt.userPrompt,
                maxTokens = maxOutputTokens,
                temperature = 0.2,
                requestId = requestId,
            ),
        )
        val finishNow = clock.instant()
        if (!llmResult.ok) {
            tutorApi.releaseBudget(scopeKey, dayKey, requestId, llmResult.providerCode, finishNow)
            return staticFallback(reason = "provider-fallback:${llmResult.providerCode}", providerCode = llmResult.providerCode, calls = 1)
        }

        val estimatedActual = estimateCostUsd(llmResult.inputTokens, llmResult.outputTokens)
        tutorApi.settleBudget(
            scopeKey = scopeKey,
            dayKey = dayKey,
            requestId = requestId,
            actualUsd = estimatedActual,
            inputTokens = llmResult.inputTokens,
            outputTokens = llmResult.outputTokens,
            providerCode = llmResult.providerCode,
            now = finishNow,
        )

        return when (val gate3 = TutorSafetyGates.verifyPostLlmResponse(llmResult.content, chunks)) {
            is TutorSafetyGates.Gate3Result.Verified -> TutorAskResponse(
                mode = "deepseek_rag",
                answer = gate3.answer,
                citations = gate3.citations.map { TutorCitationDto(it.chunkId, it.sourceId, it.revisionId, it.quote) },
                hintTier = maxTier,
                policyReason = "verified-deepseek-rag",
                modelCalls = 1,
                usage = TutorUsageDto(llmResult.inputTokens, llmResult.outputTokens, llmResult.providerCode),
            )
            is TutorSafetyGates.Gate3Result.FallbackRequired -> staticFallback(
                reason = "gate3-fallback:${gate3.reason}",
                providerCode = llmResult.providerCode,
                inputTokens = llmResult.inputTokens,
                outputTokens = llmResult.outputTokens,
                calls = 1,
            )
        }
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
                if (principal == null || provider == null) null
                else {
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
            staticHintGenerator = { decision -> "STATIC_HINT_TIER_${decision.maxHintTier}" },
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

    fun getConsent(principal: Principal, problemId: Int? = null): TutorConsentResponse {
        if (problemId != null && problemId <= 0) throw ValidationError("INVALID_PROBLEM_ID")
        val stored = if (problemId != null) {
            tutorApi.findLearnerContext(principal.domainId, principal.uid, problemId)
        } else {
            tutorApi.findLatestLearnerContext(principal.domainId, principal.uid)
        }
        if (stored == null) {
            return TutorConsentResponse(
                domainId = principal.domainId,
                problemId = problemId ?: 0,
                consentState = "denied",
                granted = false,
                policyVersion = TutorContextPolicy.POLICY_VERSION,
                updatedAt = null,
                erasureInProgress = erasureInProgress(principal.domainId, principal.uid),
                hasDraftQuestion = false,
                hasCodeSelectionOptIn = false,
            )
        }
        return TutorConsentResponse(
            domainId = stored.domainId,
            problemId = stored.problemId,
            consentState = stored.consentState,
            granted = stored.consentState == "granted",
            policyVersion = TutorContextPolicy.POLICY_VERSION,
            updatedAt = stored.updatedAt.toString(),
            erasureInProgress = erasureInProgress(principal.domainId, principal.uid),
            hasDraftQuestion = stored.hasDraftQuestion,
            hasCodeSelectionOptIn = stored.hasCodeSelectionOptIn,
        )
    }

    fun upsertConsent(principal: Principal, body: TutorConsentUpsertRequest): TutorConsentResponse {
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val problemId = body.problemId ?: throw ValidationError("INVALID_PROBLEM_ID")
        if (problemId <= 0) throw ValidationError("INVALID_PROBLEM_ID")
        val consentState = body.consentState?.trim() ?: throw ValidationError("INVALID_CONSENT_STATE")
        if (consentState !in TutorContextPolicy.CONSENT_STATES) throw ValidationError("INVALID_CONSENT_STATE")
        val ttlDays = (body.ttlDays ?: 7).coerceIn(1, 90)
        if (erasureInProgress(principal.domainId, principal.uid)) throw ConflictError("ERASURE_IN_PROGRESS")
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
            granted = stored.consentState == "granted",
            policyVersion = TutorContextPolicy.POLICY_VERSION,
            updatedAt = stored.updatedAt.toString(),
            erasureInProgress = false,
            hasDraftQuestion = stored.hasDraftQuestion,
            hasCodeSelectionOptIn = stored.hasCodeSelectionOptIn,
        )
    }

    /**
     * A21: the three writes (context fields, tombstone, erasure run) used to run in three
     * independent transactions, so a failure between them could leave data erased with no
     * tombstone (or a run row claiming rows that were never erased). They now share one
     * transaction, and a transaction-scoped advisory lock narrows the window to one erasure per
     * (domain, learner) across app instances, not just inside this JVM.
     */
    @Transactional
    fun eraseLearnerData(principal: Principal, body: TutorPrivacyEraseRequest): TutorPrivacyEraseResponse {        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val targetUid = body.targetUid ?: principal.uid
        if (targetUid <= 0) throw ValidationError("INVALID_UID")
        if (targetUid != principal.uid && !principal.isOperationalStaff()) {
            throw ForbiddenError("PERMISSION_DENIED")
        }
        val reason = body.reason?.trim()?.ifEmpty { "learner-privacy-erasure" } ?: "learner-privacy-erasure"
        val tombstonePort = erasureTombstonePort ?: error("TutorErasureTombstonePort is not configured")
        val now = clock.instant()
        val subjectHash = CryptoDigest.sha256Hex("${principal.domainId}:$targetUid")
        val erasureKey = erasureKey(principal.domainId, targetUid)
        if (!inFlightErasures.add(erasureKey)) throw ConflictError("ERASURE_IN_PROGRESS")
        try {
            // Cross-instance guard; must be taken inside the enclosing transaction so it is
            // released on commit/rollback rather than held by a pooled connection.
            erasureLockPort?.acquire(principal.domainId, targetUid)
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
        } finally {
            inFlightErasures.remove(erasureKey)
        }
    }

    private fun estimateCostUsd(inputTokens: Int, outputTokens: Int): BigDecimal {
        val inUsd = BigDecimal(inputTokens.coerceAtLeast(0)).multiply(BigDecimal("0.00000027"))
        val outUsd = BigDecimal(outputTokens.coerceAtLeast(0)).multiply(BigDecimal("0.00000110"))
        return inUsd.add(outUsd).min(estimatedMaxRequestUsd)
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
        const val DEFAULT_MAX_OUTPUT_TOKENS = 512
        val DEFAULT_DAILY_CAP_USD: BigDecimal = BigDecimal("5.00")
        val DEFAULT_ESTIMATED_MAX_USD: BigDecimal = BigDecimal("0.02")
        val ERASURE_SCOPE: List<String> = listOf("tutor.draft_question", "tutor.code_selection_opt_in", "tutor.consent_state")
    }
}

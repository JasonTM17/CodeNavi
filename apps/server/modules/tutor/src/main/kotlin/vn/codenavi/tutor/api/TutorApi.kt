package vn.codenavi.tutor.api

import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDate

data class TutorChunkHit(
    val chunkId: String,
    val sourceId: String,
    val revisionId: String,
    val content: String,
)

interface TutorApi {
    fun createActiveSnapshot(snapshotId: String, version: Long, checksumSha256: String, now: Instant)
    fun indexChunk(
        snapshotId: String,
        chunkId: String,
        sourceId: String,
        revisionId: String,
        domainId: String,
        pillar: String,
        aclScope: String,
        content: String,
        exactTokens: List<String>,
    )
    fun revokeSource(domainId: String, sourceId: String, revisionId: String, epoch: Long, reason: String, now: Instant)
    fun searchLexical(domainId: String, pillar: String, allowedAclScopes: List<String>, query: String, exactToken: String?, limit: Int): List<TutorChunkHit>

    /**
     * C08: ask-path retrieval scoped to the requested problem (and public/role/domain source
     * scopes only). The default preserves the legacy pillar-wide behaviour for test doubles.
     */
    fun searchLexicalForProblem(
        domainId: String,
        pillar: String,
        allowedAclScopes: List<String>,
        query: String,
        exactToken: String?,
        limit: Int,
        problemId: Int?,
    ): List<TutorChunkHit> = searchLexical(domainId, pillar, allowedAclScopes, query, exactToken, limit)
    fun ensureDailyBudget(scopeKey: String, dayKey: LocalDate, capUsd: BigDecimal, now: Instant)
    fun reserveBudget(scopeKey: String, dayKey: LocalDate, requestId: String, domainId: String, uid: Long, estimatedMaxUsd: BigDecimal, now: Instant): Boolean

    fun settleBudget(
        scopeKey: String,
        dayKey: LocalDate,
        requestId: String,
        actualUsd: BigDecimal,
        inputTokens: Int,
        outputTokens: Int,
        providerCode: String,
        now: Instant,
    ) {}

    fun releaseBudget(
        scopeKey: String,
        dayKey: LocalDate,
        requestId: String,
        providerCode: String,
        now: Instant,
    ) {}

    /** Fail-closed runtime kill-switch read: missing flag or error evaluates to false. */
    fun readRuntimeFlag(flagKey: String): Boolean = false

    fun setRuntimeFlag(flagKey: String, enabled: Boolean, reason: String, updatedBy: String, now: Instant) {}

    /**
     * Consent write path. Not supported for every variant: the persistence-backed repository owns it,
     * so the default fails loudly instead of reporting a consent state that was never stored.
     */
    fun upsertLearnerContext(
        domainId: String,
        uid: Long,
        problemId: Int,
        consentState: String,
        draftQuestion: String?,
        codeSelectionOptIn: String?,
        expiresAt: Instant?,
        now: Instant,
    ): TutorConsentRecord = throw UnsupportedOperationException(
        "TutorApi.upsertLearnerContext is not supported by this TutorApi variant; " +
            "wire the persistence-backed Postgres implementation",
    )

    fun findConsentState(domainId: String, uid: Long, problemId: Int): String? = null

    fun findLearnerContext(domainId: String, uid: Long, problemId: Int): TutorConsentRecord? = null

    fun findLatestLearnerContext(domainId: String, uid: Long): TutorConsentRecord? = null

    fun eraseLearnerContextFields(domainId: String, uid: Long, now: Instant): Int = 0

    fun recordErasureRun(
        runId: java.util.UUID,
        domainId: String,
        subjectHash: String,
        requestedByUid: Long,
        erasedRowCount: Int,
        tombstoneId: Long,
        reason: String,
        executedAt: Instant,
    ) {}
}

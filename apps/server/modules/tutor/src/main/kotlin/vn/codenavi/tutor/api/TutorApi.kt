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
    fun ensureDailyBudget(scopeKey: String, dayKey: LocalDate, capUsd: BigDecimal, now: Instant)
    fun reserveBudget(scopeKey: String, dayKey: LocalDate, requestId: String, domainId: String, uid: Long, estimatedMaxUsd: BigDecimal, now: Instant): Boolean
}

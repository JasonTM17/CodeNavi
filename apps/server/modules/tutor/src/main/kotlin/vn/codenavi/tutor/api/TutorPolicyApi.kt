package vn.codenavi.tutor.api

import vn.codenavi.platform.domain.Principal
import java.time.Instant
import java.util.UUID

data class TutorLiveContext(
    val contestActive: Boolean,
    val publishState: String?,
    val levelUnlocked: Boolean,
    val hintCapTier: Int,
    val consentState: String,
)

/**
 * Resolves live server-side authorization context for the Tutor PDP from Contest/Catalog/Game/Tutor
 * without adding compile-time module dependencies into `:modules:tutor`.
 */
fun interface TutorPolicyContextProvider {
    fun resolve(principal: Principal, problemId: Int, mode: String, now: Instant): TutorLiveContext
}

/**
 * Writes an irreversible SHA-256 subject erasure tombstone into `platform.erasure_tombstones`
 * from app wiring so `:modules:tutor` executes SQL only against `tutor.*`.
 */
fun interface TutorErasureTombstonePort {
    fun recordErasureTombstone(domainId: String, subjectHash: String, scope: List<String>, erasedAt: Instant): Long
}

data class TutorErasureResult(
    val runId: UUID,
    val domainId: String,
    val subjectHash: String,
    val erasedRowCount: Int,
    val tombstoneId: Long,
    val reason: String,
    val executedAt: Instant,
)

data class TutorConsentRecord(
    val domainId: String,
    val uid: Long,
    val problemId: Int,
    val consentState: String,
    val hasDraftQuestion: Boolean,
    val hasCodeSelectionOptIn: Boolean,
    val expiresAt: Instant?,
    val updatedAt: Instant,
)

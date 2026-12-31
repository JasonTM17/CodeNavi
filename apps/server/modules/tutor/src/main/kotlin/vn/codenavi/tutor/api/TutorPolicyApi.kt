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

/**
 * A21: cross-process erasure guard. `TutorService` only de-duplicates concurrent requests inside
 * one JVM; two app instances could otherwise run the same erasure twice. Implementations take a
 * transaction-scoped advisory lock (released on commit/rollback), so the second writer waits for
 * the first to finish instead of racing it.
 */
fun interface TutorErasureLockPort {
    fun acquire(domainId: String, uid: Long)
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

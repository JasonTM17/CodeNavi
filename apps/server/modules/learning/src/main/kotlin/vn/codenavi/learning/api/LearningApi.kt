package vn.codenavi.learning.api

import java.time.Instant
import java.util.UUID

sealed interface DraftSyncResult {
    data class Saved(
        val version: Long,
        val content: String,
        val updatedAt: Instant? = null,
    ) : DraftSyncResult

    data class Conflict(
        val serverVersion: Long,
        val serverContent: String,
        val clientCandidateContent: String,
        val deleted: Boolean,
        val updatedAt: Instant? = null,
    ) : DraftSyncResult
}

data class DraftSnapshot(
    val version: Long,
    val content: String,
    val deleted: Boolean,
    val updatedAt: Instant? = null,
)

data class PreferenceSnapshot(
    val version: Long,
    val settingsJson: String,
    val updatedAt: Instant? = null,
)

/**
 * Single-owner port for the `learning` schema (`learning.drafts`, `learning.preferences`).
 * Optimistic concurrency preserves both drafts on conflict and prevents stale offline edits
 * from resurrecting deleted drafts.
 */
interface LearningApi {
    fun getDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
    ): DraftSnapshot? = null

    fun syncDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        content: String,
        now: Instant,
    ): DraftSyncResult

    fun deleteDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        now: Instant,
    ): Boolean

    fun savePreferences(
        domainId: String,
        uid: Long,
        settingsJson: String,
        baseVersion: Long,
        now: Instant,
    ): Long?

    fun getPreferences(domainId: String, uid: Long): PreferenceSnapshot?
}

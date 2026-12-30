package vn.codenavi.learning.service

import vn.codenavi.learning.api.DraftSnapshot
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.api.LearningApi
import vn.codenavi.learning.api.PreferenceSnapshot
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.ValidationError
import java.time.Clock
import java.time.Instant
import java.util.UUID

/**
 * Use-case layer for learner drafts and account preferences.
 */
class LearningService(
    private val learningApi: LearningApi,
    private val clock: Clock = Clock.systemUTC(),
) {
    fun currentInstant(): Instant = clock.instant()

    fun getDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
    ): DraftSnapshot? {
        requireValidScope(domainId, uid)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        if (language.isBlank()) throw ValidationError("INVALID_LANGUAGE")
        return learningApi.getDraft(domainId, uid, problemId, language, revisionId)
    }

    fun syncDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        content: String,
        now: Instant,
    ): DraftSyncResult {
        requireValidScope(domainId, uid)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        if (language.isBlank()) throw ValidationError("INVALID_LANGUAGE")
        if (baseVersion < 0L) throw ValidationError("INVALID_BASE_VERSION")
        if (content.toByteArray(Charsets.UTF_8).size > MAX_PAYLOAD_BYTES) {
            throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }
        return learningApi.syncDraft(domainId, uid, problemId, language, revisionId, baseVersion, content, now)
    }

    fun deleteDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        now: Instant,
    ): Boolean {
        requireValidScope(domainId, uid)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        if (language.isBlank()) throw ValidationError("INVALID_LANGUAGE")
        if (baseVersion < 0L) throw ValidationError("INVALID_BASE_VERSION")
        return learningApi.deleteDraft(domainId, uid, problemId, language, revisionId, baseVersion, now)
    }

    fun savePreferences(
        domainId: String,
        uid: Long,
        settingsJson: String,
        baseVersion: Long,
        now: Instant,
    ): Long? {
        requireValidScope(domainId, uid)
        if (baseVersion < 0L) throw ValidationError("INVALID_BASE_VERSION")
        if (settingsJson.isBlank()) throw ValidationError("INVALID_PREFERENCES")
        if (settingsJson.toByteArray(Charsets.UTF_8).size > MAX_PAYLOAD_BYTES) {
            throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }
        return learningApi.savePreferences(domainId, uid, settingsJson, baseVersion, now)
    }

    fun getPreferences(domainId: String, uid: Long): PreferenceSnapshot? {
        requireValidScope(domainId, uid)
        return learningApi.getPreferences(domainId, uid)
    }

    private fun requireValidScope(domainId: String, uid: Long) {
        if (domainId.isBlank()) throw ValidationError("INVALID_DOMAIN_ID")
        if (uid < 1L) throw ValidationError("INVALID_USER_ID")
    }

    companion object {
        const val MAX_PAYLOAD_BYTES: Int = 256 * 1024
        val DEFAULT_REVISION_ID: UUID = UUID.fromString("00000000-0000-0000-0000-000000000000")
    }
}

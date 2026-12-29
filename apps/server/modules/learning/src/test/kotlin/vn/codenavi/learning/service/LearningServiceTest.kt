package vn.codenavi.learning.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.api.LearningApi
import vn.codenavi.learning.api.PreferenceSnapshot
import vn.codenavi.platform.domain.ValidationError
import java.time.Instant
import java.util.UUID

class LearningServiceTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val revId = UUID.fromString("01950000-0000-7000-8000-000000000010")

    private class InMemoryLearningApi : LearningApi {
        val drafts = mutableMapOf<String, Triple<Long, String, Boolean>>()
        val prefs = mutableMapOf<String, PreferenceSnapshot>()

        override fun syncDraft(
            domainId: String,
            uid: Long,
            problemId: Int,
            language: String,
            revisionId: UUID,
            baseVersion: Long,
            content: String,
            now: Instant,
        ): DraftSyncResult {
            val key = "$domainId:$uid:$problemId:$language:$revisionId"
            val current = drafts[key]
            if (current == null) {
                if (baseVersion != 0L) return DraftSyncResult.Conflict(0L, "", content, deleted = false)
                drafts[key] = Triple(1L, content, false)
                return DraftSyncResult.Saved(1L, content)
            }
            if (current.third) return DraftSyncResult.Conflict(current.first, "", content, deleted = true)
            if (current.first != baseVersion) return DraftSyncResult.Conflict(current.first, current.second, content, deleted = false)
            val next = current.first + 1
            drafts[key] = Triple(next, content, false)
            return DraftSyncResult.Saved(next, content)
        }

        override fun deleteDraft(
            domainId: String,
            uid: Long,
            problemId: Int,
            language: String,
            revisionId: UUID,
            baseVersion: Long,
            now: Instant,
        ): Boolean {
            val key = "$domainId:$uid:$problemId:$language:$revisionId"
            val current = drafts[key] ?: return false
            if (current.third || current.first != baseVersion) return false
            drafts[key] = Triple(current.first + 1, "", true)
            return true
        }

        override fun savePreferences(
            domainId: String,
            uid: Long,
            settingsJson: String,
            baseVersion: Long,
            now: Instant,
        ): Long? {
            val key = "$domainId:$uid"
            val current = prefs[key]
            if (current == null) {
                if (baseVersion != 0L) return null
                prefs[key] = PreferenceSnapshot(1L, settingsJson)
                return 1L
            }
            if (current.version != baseVersion) return null
            val next = current.version + 1
            prefs[key] = PreferenceSnapshot(next, settingsJson)
            return next
        }

        override fun getPreferences(domainId: String, uid: Long): PreferenceSnapshot? = prefs["$domainId:$uid"]
    }

    @Test
    fun `rejects invalid scope and negative baseVersion before delegating`() {
        val service = LearningService(InMemoryLearningApi())
        assertThatThrownBy { service.syncDraft(" ", 1L, 1, "cpp", revId, 0L, "x", now) }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { service.syncDraft("d", 0L, 1, "cpp", revId, 0L, "x", now) }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { service.syncDraft("d", 1L, 0, "cpp", revId, 0L, "x", now) }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { service.syncDraft("d", 1L, 1, " ", revId, 0L, "x", now) }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { service.syncDraft("d", 1L, 1, "cpp", revId, -1L, "x", now) }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { service.savePreferences("d", 1L, " ", 0L, now) }
            .isInstanceOf(ValidationError::class.java)
    }

    @Test
    fun `delegates draft lifecycle and preferences cleanly`() {
        val service = LearningService(InMemoryLearningApi())
        assertThat(service.syncDraft("d", 1L, 1, "cpp", revId, 0L, "v1", now)).isEqualTo(DraftSyncResult.Saved(1L, "v1"))
        assertThat(service.syncDraft("d", 1L, 1, "cpp", revId, 0L, "race", now))
            .isEqualTo(DraftSyncResult.Conflict(1L, "v1", "race", deleted = false))
        assertThat(service.deleteDraft("d", 1L, 1, "cpp", revId, 1L, now)).isTrue()
        assertThat(service.syncDraft("d", 1L, 1, "cpp", revId, 1L, "zombie", now))
            .isEqualTo(DraftSyncResult.Conflict(2L, "", "zombie", deleted = true))

        assertThat(service.savePreferences("d", 1L, """{"theme":"dark"}""", 0L, now)).isEqualTo(1L)
        assertThat(service.savePreferences("d", 1L, """{"theme":"stale"}""", 0L, now)).isNull()
        assertThat(service.getPreferences("d", 1L)).isEqualTo(PreferenceSnapshot(1L, """{"theme":"dark"}"""))
    }
}

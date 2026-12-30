package vn.codenavi.learning.controller

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.http.HttpStatus
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.learning.api.DraftSnapshot
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.api.LearningApi
import vn.codenavi.learning.api.PreferenceSnapshot
import vn.codenavi.learning.dto.DraftConflictResponse
import vn.codenavi.learning.dto.DraftDeletedResponse
import vn.codenavi.learning.dto.DraftSavedResponse
import vn.codenavi.learning.dto.PreferencesConflictResponse
import vn.codenavi.learning.dto.PreferencesHttpResponse
import vn.codenavi.learning.service.LearningService
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.http.RequestIdFilter
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class LearningControllerTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val mapper = ObjectMapper()
    private val learner = Principal("default", UUID.randomUUID(), 42L, "alice", setOf("learner"), "cookie")

    private class FakeLearningApi : LearningApi {
        val drafts = mutableMapOf<String, DraftSnapshot>()
        val prefs = mutableMapOf<String, PreferenceSnapshot>()

        private fun key(domainId: String, uid: Long, problemId: Int, language: String, revisionId: UUID) =
            "$domainId:$uid:$problemId:$language:$revisionId"

        override fun getDraft(domainId: String, uid: Long, problemId: Int, language: String, revisionId: UUID): DraftSnapshot? =
            drafts[key(domainId, uid, problemId, language, revisionId)]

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
            val k = key(domainId, uid, problemId, language, revisionId)
            val current = drafts[k]
            if (current == null) {
                if (baseVersion != 0L) return DraftSyncResult.Conflict(0L, "", content, deleted = false, updatedAt = null)
                drafts[k] = DraftSnapshot(1L, content, deleted = false, updatedAt = now)
                return DraftSyncResult.Saved(1L, content, updatedAt = now)
            }
            if (current.deleted) return DraftSyncResult.Conflict(current.version, "", content, deleted = true, updatedAt = current.updatedAt)
            if (current.version != baseVersion) {
                return DraftSyncResult.Conflict(current.version, current.content, content, deleted = false, updatedAt = current.updatedAt)
            }
            val next = current.version + 1L
            drafts[k] = DraftSnapshot(next, content, deleted = false, updatedAt = now)
            return DraftSyncResult.Saved(next, content, updatedAt = now)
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
            val k = key(domainId, uid, problemId, language, revisionId)
            val current = drafts[k] ?: return false
            if (current.deleted || current.version != baseVersion) return false
            drafts[k] = DraftSnapshot(current.version + 1L, "", deleted = true, updatedAt = now)
            return true
        }

        override fun savePreferences(domainId: String, uid: Long, settingsJson: String, baseVersion: Long, now: Instant): Long? {
            val k = "$domainId:$uid"
            val current = prefs[k]
            if (current == null) {
                if (baseVersion != 0L) return null
                prefs[k] = PreferenceSnapshot(1L, settingsJson, updatedAt = now)
                return 1L
            }
            if (current.version != baseVersion) return null
            val next = current.version + 1L
            prefs[k] = PreferenceSnapshot(next, settingsJson, updatedAt = now)
            return next
        }

        override fun getPreferences(domainId: String, uid: Long): PreferenceSnapshot? = prefs["$domainId:$uid"]
    }

    private fun authedRequest(reqId: String = "req-1"): MockHttpServletRequest =
        MockHttpServletRequest().apply {
            setAttribute("codenavi.principal", learner)
            setAttribute(RequestIdFilter.ATTR, reqId)
        }

    @Test
    fun `unauthenticated requests fail closed with 401 AUTHENTICATION_REQUIRED`() {
        val controller = LearningController(LearningService(FakeLearningApi(), clock), mapper)
        val req = MockHttpServletRequest()
        val res = MockHttpServletResponse()

        assertThatThrownBy { controller.getDraft(req, res, "algorithm", 1, null, null) }
            .isInstanceOf(UnauthorizedError::class.java)
        assertThatThrownBy { controller.putDraft(req, res, "algorithm", 1, null, null, """{"code":"x"}""".toByteArray()) }
            .isInstanceOf(UnauthorizedError::class.java)
        assertThatThrownBy { controller.deleteDraft(req, res, "algorithm", 1, null, null, 1L, null) }
            .isInstanceOf(UnauthorizedError::class.java)
        assertThatThrownBy { controller.getPreferences(req, res) }
            .isInstanceOf(UnauthorizedError::class.java)
        assertThatThrownBy { controller.putPreferences(req, res, """{"settings":{"theme":"dark"}}""".toByteArray()) }
            .isInstanceOf(UnauthorizedError::class.java)
    }

    @Test
    fun `draft CRUD enforces 256KB limit optimistic lock 409 conflict payload and prevents resurrection`() {
        val controller = LearningController(LearningService(FakeLearningApi(), clock), mapper)
        val res = MockHttpServletResponse()

        // Initially absent -> clean empty readback with no-store.
        val empty = controller.getDraft(authedRequest(), res, "algorithm", 10, null, null)
        assertThat(empty.exists).isFalse()
        assertThat(empty.version).isZero()
        assertThat(res.getHeader("Cache-Control")).isEqualTo("no-store")

        // Create v1.
        val created = controller.putDraft(
            authedRequest(),
            MockHttpServletResponse(),
            "algorithm",
            10,
            null,
            null,
            """{"content":"int main() {}","baseVersion":0}""".toByteArray(),
        )
        assertThat(created.statusCode).isEqualTo(HttpStatus.OK)
        val saved = created.body as DraftSavedResponse
        assertThat(saved.version).isEqualTo(1L)
        assertThat(saved.code).isEqualTo("int main() {}")
        assertThat(saved.updatedAt).isEqualTo(now.toString())

        // Read back v1.
        val fetched = controller.getDraft(authedRequest(), MockHttpServletResponse(), "algorithm", 10, null, null)
        assertThat(fetched.exists).isTrue()
        assertThat(fetched.version).isEqualTo(1L)
        assertThat(fetched.content).isEqualTo("int main() {}")

        // Stale write returns 409 with serverVersion, serverCode, updatedAt.
        val conflictResp = controller.putDraft(
            authedRequest("req-conflict"),
            MockHttpServletResponse(),
            "algorithm",
            10,
            null,
            null,
            """{"code":"stale-edit","baseVersion":0}""".toByteArray(),
        )
        assertThat(conflictResp.statusCode).isEqualTo(HttpStatus.CONFLICT)
        val conflict = conflictResp.body as DraftConflictResponse
        assertThat(conflict.error.code).isEqualTo("DRAFT_CONFLICT")
        assertThat(conflict.error.requestId).isEqualTo("req-conflict")
        assertThat(conflict.serverVersion).isEqualTo(1L)
        assertThat(conflict.serverCode).isEqualTo("int main() {}")
        assertThat(conflict.updatedAt).isEqualTo(now.toString())
        assertThat(conflict.deleted).isFalse()

        // Oversized payload > 256KB returns 413 PAYLOAD_TOO_LARGE.
        val oversized = ByteArray(LearningService.MAX_PAYLOAD_BYTES + 1) { 'a'.code.toByte() }
        assertThatThrownBy {
            controller.putDraft(authedRequest(), MockHttpServletResponse(), "algorithm", 10, null, null, oversized)
        }.isInstanceOf(PayloadTooLargeError::class.java)

        // Delete missing draft returns 404.
        assertThatThrownBy {
            controller.deleteDraft(authedRequest(), MockHttpServletResponse(), "algorithm", 999, null, null, 0L, null)
        }.isInstanceOf(NotFoundError::class.java)

        // Stale delete returns 409 with current server snapshot.
        val staleDel = controller.deleteDraft(authedRequest(), MockHttpServletResponse(), "algorithm", 10, null, null, 0L, null)
        assertThat(staleDel.statusCode).isEqualTo(HttpStatus.CONFLICT)
        assertThat((staleDel.body as DraftConflictResponse).serverVersion).isEqualTo(1L)

        // Matching delete succeeds with version 2.
        val deleted = controller.deleteDraft(authedRequest(), MockHttpServletResponse(), "algorithm", 10, null, null, 1L, null)
        assertThat(deleted.statusCode).isEqualTo(HttpStatus.OK)
        assertThat((deleted.body as DraftDeletedResponse).version).isEqualTo(2L)

        // Zombie write after delete returns 409 with deleted=true.
        val zombie = controller.putDraft(
            authedRequest(),
            MockHttpServletResponse(),
            "algorithm",
            10,
            null,
            null,
            """{"content":"zombie","baseVersion":1}""".toByteArray(),
        )
        assertThat(zombie.statusCode).isEqualTo(HttpStatus.CONFLICT)
        val zombieBody = zombie.body as DraftConflictResponse
        assertThat(zombieBody.deleted).isTrue()
        assertThat(zombieBody.serverVersion).isEqualTo(2L)
        assertThat(zombieBody.serverCode).isEmpty()
    }

    @Test
    fun `preferences GET and PUT enforce optimistic locking and 256KB limit`() {
        val controller = LearningController(LearningService(FakeLearningApi(), clock), mapper)

        val initial = controller.getPreferences(authedRequest(), MockHttpServletResponse())
        assertThat(initial.version).isZero()
        assertThat(initial.settings.size()).isZero()

        val saved = controller.putPreferences(
            authedRequest(),
            MockHttpServletResponse(),
            """{"baseVersion":0,"settings":{"theme":"dark","fontSize":14}}""".toByteArray(),
        )
        assertThat(saved.statusCode).isEqualTo(HttpStatus.OK)
        val savedBody = saved.body as PreferencesHttpResponse
        assertThat(savedBody.version).isEqualTo(1L)
        assertThat(savedBody.settings.get("theme").asText()).isEqualTo("dark")

        val conflict = controller.putPreferences(
            authedRequest("req-pref"),
            MockHttpServletResponse(),
            """{"baseVersion":0,"settings":{"theme":"light"}}""".toByteArray(),
        )
        assertThat(conflict.statusCode).isEqualTo(HttpStatus.CONFLICT)
        val conflictBody = conflict.body as PreferencesConflictResponse
        assertThat(conflictBody.error.code).isEqualTo("PREFERENCES_CONFLICT")
        assertThat(conflictBody.serverVersion).isEqualTo(1L)
        assertThat(conflictBody.serverSettings?.get("theme")?.asText()).isEqualTo("dark")
        assertThat(conflictBody.updatedAt).isEqualTo(now.toString())

        val oversized = ByteArray(LearningService.MAX_PAYLOAD_BYTES + 1) { 'x'.code.toByte() }
        assertThatThrownBy {
            controller.putPreferences(authedRequest(), MockHttpServletResponse(), oversized)
        }.isInstanceOf(PayloadTooLargeError::class.java)
    }
}

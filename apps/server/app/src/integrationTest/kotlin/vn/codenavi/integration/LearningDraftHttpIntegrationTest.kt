package vn.codenavi.integration

import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import java.time.Instant
import java.util.UUID

/**
 * Real Spring Boot + MockMvc + PostgreSQL 17 coverage for the offline draft HTTP surface
 * (`PUT`/`DELETE /codenavi/api/v1/learning/drafts/{track}/{problemId}`). The tombstone domain
 * semantics are already covered by
 * `OutboxAndLearningConcurrencyIntegrationTest.draft tombstone resurrects only for the tombstone
 * version and rejects stale base versions`; this test pins the wire contract those semantics
 * surface, per `packages/contracts/domain/business-rules-v1.json` (baseVersionMatches false ->
 * 409 `DRAFT_CONFLICT`, true -> 200): a delete bumps the version, a PUT against the version the
 * delete created resurrects the draft, and a PUT one version behind stays 409 without claiming
 * success.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class LearningDraftHttpIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var authService: AuthService
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var jdbc: JdbcClient

    @Test
    fun `draft tombstone over HTTP resurrects for the deleted version and rejects a stale base version`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-draft-$suffix"
        val learner = identityApi.createUser(domain, "draft-$suffix", "draft-$suffix", setOf("learner"), now)
        val sid = "sid-${UUID.randomUUID()}"
        identityApi.createSession(domain, learner.userId, learner.uid, sid, "cookie", 3600, now)
        val track = "algorithm"
        val problemId = 601
        val language = "cpp"
        val path = "/codenavi/api/v1/learning/drafts/$track/$problemId"

        fun csrf() = authService.csrfTokenFor(sid)

        fun putDraft(content: String, baseVersion: Long) = mockMvc.perform(
            put(path)
                .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", csrf()))
                .header("X-CodeNavi-CSRF", csrf())
                .param("language", language)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"content":"$content","baseVersion":$baseVersion}"""),
        )

        fun deleteDraft(baseVersion: Long) = mockMvc.perform(
            delete(path)
                .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", csrf()))
                .header("X-CodeNavi-CSRF", csrf())
                .param("language", language)
                .param("baseVersion", baseVersion.toString()),
        )

        fun getDraft() = mockMvc.perform(
            get(path)
                .cookie(Cookie("codenavi_sid", sid))
                .param("language", language),
        )

        fun storedDraft(): List<Any?> = jdbc.sql(
            """
            SELECT version, content, (deleted_at IS NOT NULL) AS deleted
            FROM learning.drafts
            WHERE domain_id = :domain AND uid = :uid AND problem_id = :problemId AND language = :language
            """.trimIndent(),
        )
            .param("domain", domain)
            .param("uid", learner.uid)
            .param("problemId", problemId)
            .param("language", language)
            .query { rs, _ -> listOf(rs.getLong("version"), rs.getString("content"), rs.getBoolean("deleted")) }
            .single()

        // Two authored edits so the delete lands on version 3 and the tombstone version is 3.
        putDraft("int v1() {}", 0L)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.version").value(1))
            .andExpect(jsonPath("$.content").value("int v1() {}"))
        putDraft("int v2() {}", 1L)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.version").value(2))
            .andExpect(jsonPath("$.content").value("int v2() {}"))

        // DELETE at the current version tombstones the row and reports the version it created.
        deleteDraft(2L)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.deleted").value(true))
            .andExpect(jsonPath("$.version").value(3))
        assertThat(storedDraft()).isEqualTo(listOf(3L, "", true))

        // The client observes that tombstone version over HTTP; it is what the resurrect PUT sends.
        getDraft()
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.exists").value(false))
            .andExpect(jsonPath("$.deleted").value(true))
            .andExpect(jsonPath("$.version").value(3))
            .andExpect(jsonPath("$.content").value(""))

        // PUT authored against the tombstone version (== current) resurrects it at version 4.
        putDraft("int revived() {}", 3L)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))
            .andExpect(jsonPath("$.version").value(4))
            .andExpect(jsonPath("$.content").value("int revived() {}"))
            .andExpect(jsonPath("$.code").value("int revived() {}"))
        assertThat(storedDraft()).isEqualTo(listOf(4L, "int revived() {}", false))

        // A stale offline edit one version behind (base 2, current 4) stays a 409 DRAFT_CONFLICT.
        val stale = putDraft("int stale() {}", 2L)
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("DRAFT_CONFLICT"))
            .andExpect(jsonPath("$.serverVersion").value(4))
            .andExpect(jsonPath("$.serverCode").value("int revived() {}"))
            .andExpect(jsonPath("$.deleted").value(false))
            // Must not claim success: no success envelope fields on the conflict body.
            .andExpect(jsonPath("$.ok").doesNotExist())
            .andExpect(jsonPath("$.version").doesNotExist())
            .andExpect(jsonPath("$.content").doesNotExist())
            .andReturn()
        assertThat(stale.response.contentAsString).doesNotContain("int stale() {}")

        // The rejected write left the revived draft untouched.
        getDraft()
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.exists").value(true))
            .andExpect(jsonPath("$.version").value(4))
            .andExpect(jsonPath("$.content").value("int revived() {}"))
            .andExpect(jsonPath("$.deleted").value(false))
        assertThat(storedDraft()).isEqualTo(listOf(4L, "int revived() {}", false))
    }
}

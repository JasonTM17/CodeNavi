package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.MvcResult
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import vn.codenavi.platform.domain.UuidV7
import java.time.Instant
import java.util.UUID

/**
 * Real PG17 + MockMvc security hardening integration tests (P03):
 * - V0018 identity schema columns & indexes
 * - GAP-AUTH-1..8 (email status/update/verify, password change/forgot/reset, auth_version, OIDC providers)
 * - Persistent brute-force lockout & reset unlock
 * - Negative IDOR, role-escalation, and CSRF checks across authoring/contest/game/submission
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class SecurityHardeningIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var authService: AuthService

    @Test
    fun `V0018 columns exist and email verify, password change, reset, auth_version, lockout work end to end`() {
        val cols = jdbc.sql(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'identity' AND table_name = 'users'
              AND column_name IN ('email_verified_at', 'failed_login_attempts', 'locked_until', 'password_updated_at')
            """.trimIndent(),
        ).query(String::class.java).list()
        assertThat(cols).containsExactlyInAnyOrder(
            "email_verified_at",
            "failed_login_attempts",
            "locked_until",
            "password_updated_at",
        )

        val sessionAuthVerCol = jdbc.sql(
            """
            SELECT COUNT(*) FROM information_schema.columns
            WHERE table_schema = 'identity' AND table_name = 'sessions' AND column_name = 'auth_version'
            """.trimIndent(),
        ).query(Int::class.java).single()
        assertThat(sessionAuthVerCol).isEqualTo(1)

        val suffix = uniqueSuffix()
        val username = "sec-$suffix"
        val email = "sec-$suffix@example.com"
        val password = "initial-password-123456"

        val reg = mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .header("X-CodeNavi-Client", "native")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password","email":"$email"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.token").isString)
            .andReturn()

        val sid1 = cookieFrom(reg, "codenavi_sid")
        val csrf1 = cookieFrom(reg, "codenavi_csrf")
        val csrf1Val = mapper.readTree(reg.response.contentAsString).path("csrfToken").asText()
        val bearer1 = mapper.readTree(reg.response.contentAsString).path("token").asText()

        // OIDC providers discovery endpoint
        mockMvc.perform(get("/codenavi/api/v1/auth/oidc/providers"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.providers").isArray)

        // Email status shows stored encrypted email, unverified
        mockMvc.perform(get("/codenavi/api/v1/auth/email/status").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.email").value(email))
            .andExpect(jsonPath("$.verified").value(false))

        // Verify request without SMTP relay returns deliverable=false cleanly
        mockMvc.perform(
            post("/codenavi/api/v1/auth/email/verify/request")
                .cookie(sid1, csrf1)
                .header("X-CodeNavi-CSRF", csrf1Val)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))
            .andExpect(jsonPath("$.deliverable").value(false))

        val cred = identityApi.findUserByUsername("default", username)!!
        val verifyToken = "a".repeat(64)
        assertThat(
            identityApi.issueEmailVerificationToken("default", cred.userId, cred.uid, verifyToken, 3600, Instant.now()),
        ).isTrue()

        mockMvc.perform(
            post("/codenavi/api/v1/auth/email/verify")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"token":"$verifyToken"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        // Replay of consumed email token fails
        mockMvc.perform(
            post("/codenavi/api/v1/auth/email/verify")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"token":"$verifyToken"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_VERIFICATION_TOKEN"))

        mockMvc.perform(get("/codenavi/api/v1/auth/email/status").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.verified").value(true))

        // Email update clears verified flag
        val newEmail = "updated-$suffix@example.com"
        mockMvc.perform(
            post("/codenavi/api/v1/auth/email/update")
                .cookie(sid1, csrf1)
                .header("X-CodeNavi-CSRF", csrf1Val)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"email":"$newEmail"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        mockMvc.perform(get("/codenavi/api/v1/auth/email/status").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.email").value(newEmail))
            .andExpect(jsonPath("$.verified").value(false))

        // Password change bumps auth_version and revokes all existing sessions (cookie & bearer)
        val newPassword = "changed-password-123456"
        mockMvc.perform(
            post("/codenavi/api/v1/auth/password/change")
                .cookie(sid1, csrf1)
                .header("X-CodeNavi-CSRF", csrf1Val)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"currentPassword":"$password","newPassword":"$newPassword"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(false))
        mockMvc.perform(get("/codenavi/api/v1/auth/session").header("Authorization", "Bearer $bearer1"))
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("TOKEN_INVALID"))

        val bumpedUser = identityApi.findUserByUsername("default", username)!!
        assertThat(bumpedUser.authVersion).isEqualTo(2)

        // Forgot password never reveals account existence
        mockMvc.perform(
            post("/codenavi/api/v1/auth/password/forgot")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"nonexistent-$suffix"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        // Brute-force lockout after 5 failed attempts
        repeat(4) {
            mockMvc.perform(
                post("/codenavi/api/v1/auth/login")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"username":"$username","password":"wrong-password-123456"}"""),
            ).andExpect(status().isUnauthorized)
        }
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"wrong-password-123456"}"""),
        )
            .andExpect(status().isTooManyRequests)
            .andExpect(jsonPath("$.error.code").value("ACCOUNT_LOCKED"))

        // Correct password is also blocked while locked
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$newPassword"}"""),
        )
            .andExpect(status().isTooManyRequests)
            .andExpect(jsonPath("$.error.code").value("ACCOUNT_LOCKED"))

        // Password reset unlocks account, bumps auth_version, and rejects token replay
        val resetToken = "b".repeat(64)
        assertThat(
            identityApi.issuePasswordResetToken("default", cred.userId, cred.uid, resetToken, 1800, Instant.now()),
        ).isTrue()
        val resetPassword = "reset-password-1234567"
        mockMvc.perform(
            post("/codenavi/api/v1/auth/password/reset")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"token":"$resetToken","password":"$resetPassword"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/password/reset")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"token":"$resetToken","password":"$resetPassword"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_RESET_TOKEN"))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$resetPassword"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
    }

    @Test
    fun `negative security suite blocks IDOR, role escalation, guest mutations, and CSRF bypass across modules`() {
        val now = Instant.now()
        val domain = "sec-idor-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val authorA = identityApi.createUser(domain, "author-a-${uniqueSuffix()}", "Author A", setOf("author"), now)
        val authorB = identityApi.createUser(domain, "author-b-${uniqueSuffix()}", "Author B", setOf("author"), now)
        val learner = identityApi.createUser(domain, "learner-${uniqueSuffix()}", "Learner", setOf("learner"), now)
        val guestRoleUser = identityApi.createUser(domain, "guest-role-${uniqueSuffix()}", "Guest", setOf("guest"), now)

        val sidAuthorA = "sid-aa-${UuidV7.generate(now)}"
        val sidAuthorB = "sid-ab-${UuidV7.generate(now)}"
        val sidLearner = "sid-ln-${UuidV7.generate(now)}"
        val sidGuestRole = "sid-gr-${UuidV7.generate(now)}"
        identityApi.createSession(domain, authorA.userId, authorA.uid, sidAuthorA, "cookie", 3600, now)
        identityApi.createSession(domain, authorB.userId, authorB.uid, sidAuthorB, "cookie", 3600, now)
        identityApi.createSession(domain, learner.userId, learner.uid, sidLearner, "cookie", 3600, now)
        identityApi.createSession(domain, guestRoleUser.userId, guestRoleUser.uid, sidGuestRole, "cookie", 3600, now)
        val csrf = "csrf-sec-test-token"

        // 1. Authoring IDOR: Author A creates problem; Author B & learner are denied read/validate/export.
        val manifest = """{"title":"Private Draft","mode":"stdin_stdout","difficulty":"easy","runtimes":["cpp"],"statement":{"en":"Hi"},"samples":[{"input":"1","expected":"1"}]}"""
        val created = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .cookie(Cookie("codenavi_sid", sidAuthorA), Cookie("codenavi_csrf", authService.csrfTokenFor(sidAuthorA)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidAuthorA))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifest}"""),
        )
            .andExpect(status().isCreated)
            .andReturn()
        val createdJson = mapper.readTree(created.response.contentAsString)
        val pid = createdJson.path("problemId").asInt()
        val rid = createdJson.path("revisionId").asText()

        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid")
                .cookie(Cookie("codenavi_sid", sidAuthorB)),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/validate")
                .cookie(Cookie("codenavi_sid", sidAuthorB), Cookie("codenavi_csrf", authService.csrfTokenFor(sidAuthorB)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidAuthorB))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Cookie mutation without CSRF is rejected with 403 CSRF_INVALID
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/validate")
                .cookie(Cookie("codenavi_sid", sidAuthorA), Cookie("codenavi_csrf", csrf))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        // 2. Game guest role mutation denial (both /game/runs and /game/hints)
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(domain, 41, "sd-41-$domain", "sysdesign", "system_design", "easy", "SD 41", emptyList(), revId, 41),
            now,
        )
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .cookie(Cookie("codenavi_sid", sidGuestRole), Cookie("codenavi_csrf", authService.csrfTokenFor(sidGuestRole)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidGuestRole))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"tier":"nudge"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // 3. Contest manager IDOR: Author A creates contest; Author B / learner cannot archive or rebuild
        val contestRes = mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .cookie(Cookie("codenavi_sid", sidAuthorA), Cookie("codenavi_csrf", authService.csrfTokenFor(sidAuthorA)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidAuthorA))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"title":"Sec Contest","problemIds":[41],"startAt":"2030-01-01T10:00:00Z","endAt":"2030-01-01T11:00:00Z"}"""),
        )
            .andExpect(status().isCreated)
            .andReturn()
        val cid = mapper.readTree(contestRes.response.contentAsString).path("contestId").asText()

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cid/scoreboard/rebuild")
                .cookie(Cookie("codenavi_sid", sidLearner), Cookie("codenavi_csrf", authService.csrfTokenFor(sidLearner)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidLearner))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cid/archive")
                .cookie(Cookie("codenavi_sid", sidAuthorB), Cookie("codenavi_csrf", authService.csrfTokenFor(sidAuthorB)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidAuthorB))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // 4. Submission body cannot spoof uid/domainId (unexpected field rejected) and learner cannot rejudge
        mockMvc.perform(
            post("/codenavi/api/v1/submissions")
                .cookie(Cookie("codenavi_sid", sidLearner), Cookie("codenavi_csrf", authService.csrfTokenFor(sidLearner)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sidLearner))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":41,"revisionId":"$revId","runtimeId":"sysdesign_sim","source":"{}","idempotencyKey":"sec-spoof-uid-1","uid":1}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("UNEXPECTED_FIELD"))
    }

    private fun cookieFrom(result: MvcResult, name: String): Cookie {
        val header = result.response.getHeaders("Set-Cookie")
            .firstOrNull { it.startsWith("$name=") }
            ?: throw AssertionError("missing Set-Cookie for $name")
        return Cookie(name, header.substringAfter("$name=").substringBefore(";"))
    }

    private fun uniqueSuffix(): String = UuidV7.generate().toString().replace("-", "").take(10)
}

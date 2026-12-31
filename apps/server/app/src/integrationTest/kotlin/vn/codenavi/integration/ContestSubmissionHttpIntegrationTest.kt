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
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.CreateContestCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import java.time.Instant
import java.util.UUID

/**
 * A13 regression: a contestant submits through `POST /codenavi/api/v1/contests/{cid}/submissions`,
 * the record carries `contest_id` so the scoreboard rebuild sees it, and the contest contract
 * (registration, running window, contest problem list) is enforced before judge admission.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class ContestSubmissionHttpIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var authService: AuthService
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var identity: IdentityApi
    @Autowired private lateinit var authoring: AuthoringApi
    @Autowired private lateinit var catalog: ProblemReadPort
    @Autowired private lateinit var contests: ContestApi

    @Test
    fun `contest entry is admitted with contest id and refused outside the contest contract`() {
        val now = Instant.now()
        val domain = "a13-${UUID.randomUUID()}"
        val digest = "a".repeat(64)
        val revision = authoring.createRevision(domain, 950, 0, digest, emptyMap(), now = now)
        listOf(950 to "contest-problem-950", 951 to "contest-problem-951").forEach { (pid, slug) ->
            catalog.upsertFromSeed(
                SeedProblemCommand(
                    domain, pid, slug, "algorithm", "stdin_stdout", "easy",
                    "Problem $pid", emptyList(), revision, pid,
                ),
                now,
            )
        }

        val runner = identity.createUser(domain, "runner", "runner", setOf("learner"), now)
        val outsider = identity.createUser(domain, "outsider", "outsider", setOf("learner"), now)
        val runnerSid = UUID.randomUUID().toString()
        val outsiderSid = UUID.randomUUID().toString()
        identity.createSession(domain, runner.userId, runner.uid, runnerSid, "cookie", 600, now)
        identity.createSession(domain, outsider.userId, outsider.uid, outsiderSid, "cookie", 600, now)

        fun contest(title: String, startAt: Instant, endAt: Instant) = contests.createContestWithRules(
            CreateContestCommand(
                domainId = domain,
                title = title,
                description = "",
                problemIds = listOf(950),
                startAt = startAt,
                freezeAt = null,
                endAt = endAt,
                penaltyMinutes = 20,
                createdByUid = runner.uid,
                now = now,
            ),
        )
        val live = contest("Round Live", now.minusSeconds(300), now.plusSeconds(3600))
        val ended = contest("Round Ended", now.minusSeconds(7200), now.minusSeconds(3600))
        contests.register(domain, live, runner.uid, now)
        contests.register(domain, ended, runner.uid, now)

        fun body(problemId: Int, revision: UUID) = mapper.writeValueAsString(
            mapOf(
                "problemId" to problemId,
                "revisionId" to revision.toString(),
                "runtimeId" to "cpp",
                "source" to "int main(){return 0;}",
                "idempotencyKey" to UUID.randomUUID().toString(),
            ),
        )

        fun postEntry(contestId: UUID, sid: String, payload: String) = post(
            "/codenavi/api/v1/contests/$contestId/submissions",
        )
            .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", authService.csrfTokenFor(sid)))
            .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sid))
            .contentType(MediaType.APPLICATION_JSON)
            .content(payload)

        val accepted = mockMvc.perform(postEntry(live, runnerSid, body(950, revision)))
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.contestId").value(live.toString()))
            .andReturn().response.contentAsString
        val recordId = UUID.fromString(mapper.readTree(accepted).path("recordId").asText())

        val storedContestId = jdbc.sql("SELECT contest_id FROM submission.records WHERE id = :id")
            .param("id", recordId)
            .query(UUID::class.java)
            .single()
        assertThat(storedContestId).isEqualTo(live)

        // Unregistered learner cannot enter.
        mockMvc.perform(postEntry(live, outsiderSid, body(950, revision)))
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CONTEST_NOT_REGISTERED"))

        // Problem outside the contest list is refused.
        mockMvc.perform(postEntry(live, runnerSid, body(951, revision)))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_NOT_IN_CONTEST"))

        // A contest whose window has ended accepts nothing.
        mockMvc.perform(postEntry(ended, runnerSid, body(950, revision)))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("CONTEST_NOT_RUNNING"))
    }
}

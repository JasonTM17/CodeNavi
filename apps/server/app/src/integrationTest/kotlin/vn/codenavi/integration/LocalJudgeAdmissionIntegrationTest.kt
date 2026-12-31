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
import org.springframework.test.context.ActiveProfiles
import org.springframework.test.context.TestPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.worker.InternalJudgingWorkerController
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import java.time.Instant
import java.util.UUID

@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@ActiveProfiles("local-judge")
@TestPropertySource(properties = ["codenavi.worker-token=integration-worker-token-local-judge"])
class LocalJudgeAdmissionIntegrationTest : Postgres17IntegrationSupport() {
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var authService: AuthService
    @Autowired private lateinit var mapper: ObjectMapper

    @Autowired private lateinit var jdbc: JdbcClient

    @Autowired private lateinit var authoring: AuthoringApi

    @Autowired private lateinit var catalog: ProblemReadPort

    @Autowired private lateinit var identity: IdentityApi

    @Autowired private lateinit var judging: JudgingApi


    @Test
    fun `local cancel rejects foreign sessions and fences pending and leased work against late results`() {
        val domain = "cancel-${UUID.randomUUID()}"
        val now = Instant.now()
        val revision = authoring.createRevision(domain, 902, 0, "d".repeat(64), emptyMap(), now = now)
        catalog.upsertFromSeed(
            SeedProblemCommand(domain, 902, "cancel-test", "algorithm", "stdin_stdout", "easy",
                "Cancellation", emptyList(), revision, 902), now,
        )
        fun session(name: String): String {
            val user = identity.createUser(domain, name, name, setOf("learner"), now)
            val sid = UUID.randomUUID().toString()
            identity.createSession(domain, user.userId, user.uid, sid, "cookie", 600, now)
            return sid
        }
        val owner = session("owner")
        val other = session("other")
        val csrf = UUID.randomUUID().toString()
        fun authenticated(path: String, sid: String) = post(path)
            .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", authService.csrfTokenFor(sid)))
            .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sid))
            .contentType(MediaType.APPLICATION_JSON)

        for (leased in listOf(false, true)) {
            val response = mvc.perform(authenticated("/codenavi/api/v1/submissions", owner)
                .content(mapper.writeValueAsString(mapOf(
                    "problemId" to 902, "revisionId" to revision, "runtimeId" to "javascript",
                    "source" to "console.log(1)", "idempotencyKey" to UUID.randomUUID().toString(),
                )))).andExpect(status().isAccepted).andReturn().response.contentAsString
            val record = UUID.fromString(mapper.readTree(response).path("recordId").asText())
            val path = "/codenavi/api/v1/submissions/$record/cancel"
            val task = jdbc.sql("SELECT id FROM judging.tasks WHERE record_id = :record")
                .param("record", record).query(UUID::class.java).single()
            jdbc.sql(
                """
                UPDATE judging.tasks SET status = 'cancelled'
                WHERE capability_key = 'stdin_stdout:javascript' AND status = 'pending' AND record_id <> :record
                """.trimIndent(),
            )
                .param("record", record)
                .update()
            val claim = if (leased) requireNotNull(judging.claimNextTask(
                "cancel-worker", "stdin_stdout:javascript", "go-runner-v1", "sha256:unattested", 50, 30, Instant.now(),
            )) else null
            if (claim != null) assertThat(claim.taskId).isEqualTo(task)
            mvc.perform(authenticated(path, other)).andExpect(status().isForbidden)
            mvc.perform(post(path).cookie(Cookie("codenavi_sid", owner), Cookie("codenavi_csrf", csrf)))
                .andExpect(status().isForbidden).andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))
            assertThat(judging.findTaskStatus(task)?.status).isEqualTo(if (leased) "leased" else "pending")
            mvc.perform(authenticated(path, owner)).andExpect(status().isOk)
                .andExpect(jsonPath("$.lifecycle").value("cancelled"))
                .andExpect(jsonPath("$.generation").value(2))
            assertThat(judging.findTaskStatus(task)?.status).isEqualTo("cancelled")
            assertThat(judging.findTaskStatus(task)?.leaseUntil).isNull()
            if (claim != null) {
                assertThat(jdbc.sql("SELECT outcome FROM judging.task_attempts WHERE task_id = :id AND finished_at IS NOT NULL")
                    .param("id", task).query(String::class.java).single()).isEqualTo("cancelled")
                assertThat(judging.finalizeTaskResult(FinalizeTaskResultCommand(
                    task, claim.attempt, claim.leaseHash, revision, "AC", null, null, emptyMap(), emptyMap(), Instant.now(),
                ))).isEqualTo(FinalizeOutcome.STALE_REJECTED)
            }
            mvc.perform(get("/codenavi/api/v1/submissions/$record").cookie(Cookie("codenavi_sid", owner)))
                .andExpect(status().isOk).andExpect(jsonPath("$.lifecycle").value("cancelled"))
        }
    }

    @Test
    fun `local HTTP run replays with one task and sends source and digest only on authenticated claim`() {
        val now = Instant.now()
        val domain = "local-judge-${UUID.randomUUID()}"
        val digest = "e".repeat(64)
        val revision = authoring.createRevision(domain, 901, 0, digest, emptyMap(), now = now)
        catalog.upsertFromSeed(
            SeedProblemCommand(domain, 901, "synthetic-run", "algorithm", "stdin_stdout", "easy",
                "Synthetic Run", emptyList(), revision, 901),
            now,
        )
        val learner = identity.createUser(domain, "test", "Test", setOf("learner"), now)
        val sid = UUID.randomUUID().toString()
        identity.createSession(domain, learner.userId, learner.uid, sid, "cookie", 600, now)

        val csrf = UUID.randomUUID().toString()
        val source = "console.log('worker-only-canary')"
        fun run(runtime: String, key: String) = mvc.perform(
            post("/codenavi/api/v1/submissions/runs")
                .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", authService.csrfTokenFor(sid)))
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsString(mapOf(
                    "problemId" to 901, "revisionId" to revision, "runtimeId" to runtime,
                    "source" to source, "idempotencyKey" to key,
                ))),
        )

        run("cpp", "unsupported-cpp")
            .andExpect(status().isServiceUnavailable)
            .andExpect(jsonPath("$.error.code").value("JUDGE_UNAVAILABLE"))
        assertThat(count("submission.records", domain)).isZero()

        val response = run("javascript", "local-run-key")
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.runKind").value("sample"))
            .andExpect(jsonPath("$.jobPayload").doesNotExist())
            .andReturn().response.contentAsString
        val recordId = mapper.readTree(response).path("recordId").asText()
        assertThat(response).doesNotContain("worker-only-canary", digest)
        run("javascript", "local-run-key")
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.recordId").value(recordId))
            .andExpect(jsonPath("$.replayed").value(true))
        assertThat(count("submission.records", domain)).isEqualTo(1)
        assertThat(count("judging.tasks", domain)).isEqualTo(1)
        assertThat(jdbc.sql("SELECT job_payload::text FROM judging.tasks WHERE domain_id = :domain")
            .param("domain", domain).query(String::class.java).single()).isEqualTo("{}")

        val claimRequest = """{"workerId":"test-go","capabilityKey":"stdin_stdout:javascript","executorVersion":"go-runner-v1","runtimeDigest":"sha256:unattested"}"""
        jdbc.sql(
            """
            UPDATE judging.tasks SET status = 'cancelled'
            WHERE capability_key = 'stdin_stdout:javascript' AND status = 'pending' AND record_id <> :record
            """.trimIndent(),
        )
            .param("record", UUID.fromString(recordId))
            .update()
        mvc.perform(post("/internal/judging/claim").contentType(MediaType.APPLICATION_JSON).content(claimRequest))
            .andExpect(status().isUnauthorized)
        val claim = mapper.readTree(mvc.perform(
            post("/internal/judging/claim")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, "integration-worker-token-local-judge")
                .contentType(MediaType.APPLICATION_JSON).content(claimRequest),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.recordId").value(recordId))
            .andExpect(jsonPath("$.priority").value(10))
            .andExpect(jsonPath("$.jobPayload.problemId").value(901))
            .andExpect(jsonPath("$.jobPayload.revisionId").value(revision.toString()))
            .andExpect(jsonPath("$.jobPayload.purpose").value("run"))
            .andExpect(jsonPath("$.jobPayload.source").value(source))
            .andExpect(jsonPath("$.jobPayload.manifestDigest").value(digest))
            .andReturn().response.contentAsString)
        mvc.perform(
            post("/internal/judging/result")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, "integration-worker-token-local-judge")
                .contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsString(mapOf(
                    "taskId" to claim.path("taskId").asText(), "attempt" to claim.path("attempt").asInt(),
                    "leaseHash" to claim.path("leaseHash").asText(), "revisionId" to revision,
                    "verdict" to "AC", "publicResult" to mapOf("passed" to 1),
                    "privateResult" to mapOf("private" to "private-canary"),
                ))),
        ).andExpect(status().isOk)

        val reload = mvc.perform(get("/codenavi/api/v1/submissions/$recordId").cookie(Cookie("codenavi_sid", sid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.lifecycle").value("finished"))
            .andExpect(jsonPath("$.verdict").value("AC"))
            // A15: the owner-scoped detail returns the learner's source; private results stay hidden.
            .andExpect(jsonPath("$.source").value(source))
            .andReturn().response.contentAsString
        assertThat(reload).doesNotContain("private-canary", "manifestDigest", "leaseHash")
    }

    private fun count(table: String, domain: String): Int =
        jdbc.sql("SELECT count(*) FROM $table WHERE domain_id = :domain")
            .param("domain", domain).query(Int::class.java).single()
}

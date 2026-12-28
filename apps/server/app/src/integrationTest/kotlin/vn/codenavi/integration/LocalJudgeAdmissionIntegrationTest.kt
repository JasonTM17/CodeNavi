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
import java.time.Instant
import java.util.UUID

@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@ActiveProfiles("local-judge")
@TestPropertySource(properties = ["codenavi.worker-token=integration-worker-token-local-judge"])
class LocalJudgeAdmissionIntegrationTest : Postgres17IntegrationSupport() {
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var authoring: AuthoringApi
    @Autowired private lateinit var catalog: ProblemReadPort
    @Autowired private lateinit var identity: IdentityApi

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
            post("/codenavi/api/v1/runs")
                .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", csrf))
                .header("X-CodeNavi-CSRF", csrf)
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
            .andReturn().response.contentAsString
        assertThat(reload).doesNotContain("worker-only-canary", "private-canary", "manifestDigest", "leaseHash")
    }

    private fun count(table: String, domain: String): Int =
        jdbc.sql("SELECT count(*) FROM $table WHERE domain_id = :domain")
            .param("domain", domain).query(Int::class.java).single()
}

package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.TestPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.worker.InternalJudgingWorkerController
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.time.Instant
import java.util.UUID

/**
 * Phase 16 live Spring worker handoff slice on real PostgreSQL 17 Testcontainers:
 * claim job payload, task status, cancel, idempotent result with infra error and timings, and
 * expired-lease requeue.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@TestPropertySource(properties = ["codenavi.worker-token=test-worker-secret-token-16h"])
class WorkerHandoffIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var jdbc: JdbcClient

    private val token = "test-worker-secret-token-16h"

    private fun postJson(path: String, body: String, withToken: Boolean = true) =
        post(path)
            .apply { if (withToken) header(InternalJudgingWorkerController.TOKEN_HEADER, token) }
            .contentType(MediaType.APPLICATION_JSON)
            .content(body)

    @Test
    fun `claim returns stored job payload, status reflects lease, cancel rejects late result`() {
        val now = Instant.now()
        val domain = "handoff-cancel-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val capKey = "stdin_stdout:cpp:$domain"
        val sub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-cancel", "code"),
            now,
        )
        val payload = mapOf(
            "mode" to "stdin_stdout",
            "pillar" to "algorithm",
            "runtimeId" to "cpp",
            "revisionId" to revId.toString(),
            "limits" to mapOf("wallMs" to 10000, "memoryLimitBytes" to 268435456),
        )
        val taskId = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, sub.recordId, 1, 5, capKey, "v1", "sha-1", payload, now),
        )

        mockMvc.perform(get("/internal/judging/tasks/$taskId")).andExpect(status().isUnauthorized)
        mockMvc.perform(postJson("/internal/judging/cancel", """{"taskId":"$taskId"}""", withToken = false))
            .andExpect(status().isUnauthorized)
        mockMvc.perform(post("/internal/judging/requeue")).andExpect(status().isUnauthorized)

        val claimRes = mockMvc.perform(
            postJson(
                "/internal/judging/claim",
                """{"workerId":"go-w1","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}""",
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.taskId").value(taskId.toString()))
            .andExpect(jsonPath("$.generation").value(1))
            .andExpect(jsonPath("$.jobPayload.mode").value("stdin_stdout"))
            .andExpect(jsonPath("$.jobPayload.runtimeId").value("cpp"))
            .andExpect(jsonPath("$.jobPayload.revisionId").value(revId.toString()))
            .andExpect(jsonPath("$.jobPayload.limits.wallMs").value(10000))
            .andReturn()
        val claim = mapper.readTree(claimRes.response.contentAsString)
        val attempt = claim.get("attempt").asInt()
        val leaseHash = claim.get("leaseHash").asText()
        assertThat(leaseHash).hasSize(64)

        mockMvc.perform(get("/internal/judging/tasks/$taskId").header(InternalJudgingWorkerController.TOKEN_HEADER, token))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("leased"))
            .andExpect(jsonPath("$.attempt").value(attempt))
            .andExpect(jsonPath("$.leaseUntil").isNotEmpty)
            .andExpect(jsonPath("$.jobPayload.revisionId").value(revId.toString()))

        mockMvc.perform(postJson("/internal/judging/cancel", """{"taskId":"$taskId"}"""))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("CANCELLED"))

        mockMvc.perform(get("/internal/judging/tasks/$taskId").header(InternalJudgingWorkerController.TOKEN_HEADER, token))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("cancelled"))
            .andExpect(jsonPath("$.leaseUntil").doesNotExist())

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"idempotencyKey":"late-after-cancel"}""",
            ),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_REJECTED"))
        assertThat(submissionApi.findPublicSummary(domain, 1L, sub.recordId)!!.lifecycle).isEqualTo("cancelled")

        mockMvc.perform(postJson("/internal/judging/cancel", """{"taskId":"$taskId"}"""))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("TASK_NOT_CANCELLABLE"))

        mockMvc.perform(get("/internal/judging/tasks/${UUID.randomUUID()}").header(InternalJudgingWorkerController.TOKEN_HEADER, token))
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("TASK_NOT_FOUND"))
    }

    @Test
    fun `result is idempotent with key and records infra error timings generation fencing`() {
        val now = Instant.now()
        val domain = "handoff-result-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val capKey = "stdin_stdout:cpp:$domain"
        val sub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-result", "code"),
            now,
        )
        val taskId = judgingApi.enqueueTask(EnqueueTaskCommand(domain, sub.recordId, 1, 5, capKey, "v1", "sha-1", mapOf("runtimeId" to "cpp"), now))
        val claim = mapper.readTree(
            mockMvc.perform(
                postJson(
                    "/internal/judging/claim",
                    """{"workerId":"go-w2","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}""",
                ),
            ).andExpect(status().isOk).andReturn().response.contentAsString,
        )
        val attempt = claim.get("attempt").asInt()
        val leaseHash = claim.get("leaseHash").asText()

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","idempotencyKey":"key-gen","generation":2}""",
            ),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("INVALID_GENERATION"))

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"WA","infraErrorCode":"SANDBOX_TIMEOUT","idempotencyKey":"key-bad"}""",
            ),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INFRA_VERDICT_CONFLICT"))

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","phaseTimingsMs":{"run":50,"total":10},"idempotencyKey":"key-timings"}""",
            ),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_PHASE_TIMINGS"))
        // A20: claiming a task moves its record lifecycle from queued to running.
        assertThat(submissionApi.findPublicSummary(domain, 2L, sub.recordId)!!.lifecycle).isEqualTo("running")

        val acceptedBody =
            """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"publicResult":{"passed":5,"total":5},"privateResult":{"case":"ok"},"idempotencyKey":"key-accept-1","generation":1,"phaseTimingsMs":{"compile":40,"run":70,"check":60,"cleanup":20,"total":190}}"""
        mockMvc.perform(postJson("/internal/judging/result", acceptedBody))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))
            .andExpect(jsonPath("$.idempotentReplay").value(false))

        val attemptRow = jdbc.sql(
            "SELECT outcome, compile_ms, run_ms, check_ms, cleanup_ms, infra_error_code FROM judging.task_attempts WHERE task_id = :id AND attempt_no = :attempt",
        ).param("id", taskId).param("attempt", attempt).query { rs, _ ->
            listOf(
                rs.getString("outcome"),
                rs.getObject("compile_ms")?.toString(),
                rs.getObject("run_ms")?.toString(),
                rs.getObject("check_ms")?.toString(),
                rs.getObject("cleanup_ms")?.toString(),
                rs.getString("infra_error_code"),
            )
        }.single()
        assertThat(attemptRow).containsExactly("completed", "40", "70", "60", "20", null)
        assertThat(submissionApi.findPublicSummary(domain, 2L, sub.recordId)!!.verdict).isEqualTo("AC")

        mockMvc.perform(postJson("/internal/judging/result", acceptedBody))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))
            .andExpect(jsonPath("$.idempotentReplay").value(true))
        val historyCount = jdbc.sql("SELECT COUNT(*) FROM submission.record_histories WHERE record_id = :id")
            .param("id", sub.recordId).query(Int::class.java).single()
        assertThat(historyCount).isEqualTo(1)
        assertThat(submissionApi.findPublicSummary(domain, 2L, sub.recordId)!!.generation).isEqualTo(2)

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"WA","score":0,"stars":0,"idempotencyKey":"key-accept-1","generation":1,"phaseTimingsMs":{"total":190}}""",
            ),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("RESULT_CONFLICT"))
        assertThat(submissionApi.findPublicSummary(domain, 2L, sub.recordId)!!.verdict).isEqualTo("AC")

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"publicResult":{"passed":5,"total":5},"privateResult":{"case":"ok"},"generation":1,"phaseTimingsMs":{"compile":40,"run":70,"check":60,"cleanup":20,"total":190}}""",
            ),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_REJECTED"))

        // Infrastructure error path: SE with allowed infraErrorCode is stored on the attempt.
        val seRev = UuidV7.generate(now)
        val seSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 3L, 1, null, seRev, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-se", "code"),
            now,
        )
        val seTask = judgingApi.enqueueTask(EnqueueTaskCommand(domain, seSub.recordId, 1, 5, capKey, "v1", "sha-1", emptyMap(), now))
        val seClaim = mapper.readTree(
            mockMvc.perform(
                postJson(
                    "/internal/judging/claim",
                    """{"workerId":"go-w2","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}""",
                ),
            ).andExpect(status().isOk).andReturn().response.contentAsString,
        )
        val seAttempt = seClaim.get("attempt").asInt()
        val seLease = seClaim.get("leaseHash").asText()
        val seBody =
            """{"taskId":"$seTask","attempt":$seAttempt,"leaseHash":"$seLease","revisionId":"$seRev","verdict":"SE","infraErrorCode":"SANDBOX_TIMEOUT","idempotencyKey":"key-se-1","generation":1,"phaseTimingsMs":{"run":20,"cleanup":5,"total":30}}"""
        mockMvc.perform(postJson("/internal/judging/result", seBody))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.idempotentReplay").value(false))
        mockMvc.perform(postJson("/internal/judging/result", seBody))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.idempotentReplay").value(true))
        val seAttemptRow = jdbc.sql(
            "SELECT outcome, infra_error_code FROM judging.task_attempts WHERE task_id = :id AND attempt_no = :attempt",
        ).param("id", seTask).param("attempt", seAttempt).query { rs, _ ->
            rs.getString("outcome") to rs.getString("infra_error_code")
        }.single()
        assertThat(seAttemptRow).isEqualTo("infra_error" to "SANDBOX_TIMEOUT")
        val seSummary = submissionApi.findPublicSummary(domain, 3L, seSub.recordId)!!
        // A20/C26a: a terminal infrastructure error ends failed_infra, never finished.
        assertThat(seSummary.lifecycle).isEqualTo("failed_infra")
        assertThat(seSummary.verdict).isEqualTo("SE")
    }

    @Test
    fun `requeue expired lease returns task to pending and dead letters maxed task`() {
        val now = Instant.now()
        val domain = "handoff-requeue-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val capKey = "stdin_stdout:cpp:$domain"
        val sub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 4L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-requeue", "code"),
            now,
        )
        val taskId = judgingApi.enqueueTask(EnqueueTaskCommand(domain, sub.recordId, 1, 5, capKey, "v1", "sha-1", mapOf("runtimeId" to "cpp"), now))
        val firstClaim = mapper.readTree(
            mockMvc.perform(
                postJson(
                    "/internal/judging/claim",
                    """{"workerId":"go-w3","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1","leaseTtlSeconds":1}""",
                ),
            ).andExpect(status().isOk).andReturn().response.contentAsString,
        )
        val firstAttempt = firstClaim.get("attempt").asInt()
        val firstLease = firstClaim.get("leaseHash").asText()

        val subDead = submissionApi.admit(
            AdmitSubmissionCommand(domain, 5L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-dead", "code"),
            now,
        )
        val deadCapKey = "stdin_stdout:cpp:$domain:dead"
        val deadTask = judgingApi.enqueueTask(EnqueueTaskCommand(domain, subDead.recordId, 1, 5, deadCapKey, "v1", "sha-1", emptyMap(), now))
        jdbc.sql("UPDATE judging.tasks SET max_attempts = 1 WHERE id = :id").param("id", deadTask).update()
        mockMvc.perform(
            postJson(
                "/internal/judging/claim",
                """{"workerId":"go-w4","capabilityKey":"$deadCapKey","executorVersion":"v1","runtimeDigest":"sha-1","leaseTtlSeconds":1}""",
            ),
        ).andExpect(status().isOk)

        Thread.sleep(1200)
        // The sweeper is global across the shared test database, so only assert that this
        // domain's expired tasks were included (their exact rows are verified below).
        mockMvc.perform(postJson("/internal/judging/requeue", "{}"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.requeued").value(org.hamcrest.Matchers.greaterThanOrEqualTo(1)))
            .andExpect(jsonPath("$.deadLettered").value(org.hamcrest.Matchers.greaterThanOrEqualTo(1)))

        mockMvc.perform(get("/internal/judging/tasks/$taskId").header(InternalJudgingWorkerController.TOKEN_HEADER, token))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("pending"))
            .andExpect(jsonPath("$.attempt").value(1))
        mockMvc.perform(get("/internal/judging/tasks/$deadTask").header(InternalJudgingWorkerController.TOKEN_HEADER, token))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("dead_letter"))
        val deadSummary = submissionApi.findPublicSummary(domain, 5L, subDead.recordId)!!
        assertThat(deadSummary.lifecycle).isEqualTo("failed_infra")
        assertThat(deadSummary.verdict).isEqualTo("SE")
        assertThat(deadSummary.score).isNull()
        assertThat(deadSummary.stars).isNull()
        val deadInfra = jdbc.sql("SELECT last_infra_error FROM judging.tasks WHERE id = :id")
            .param("id", deadTask).query(String::class.java).single()
        assertThat(deadInfra).isEqualTo("WORKER_LEASE_EXHAUSTED")

        val attemptOutcome = jdbc.sql(
            "SELECT outcome FROM judging.task_attempts WHERE task_id = :id AND attempt_no = :attempt",
        ).param("id", taskId).param("attempt", firstAttempt).query(String::class.java).single()
        assertThat(attemptOutcome).isEqualTo("lease_expired")

        val secondClaim = mapper.readTree(
            mockMvc.perform(
                postJson(
                    "/internal/judging/claim",
                    """{"workerId":"go-w3","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}""",
                ),
            ).andExpect(status().isOk).andReturn().response.contentAsString,
        )
        assertThat(secondClaim.get("taskId").asText()).isEqualTo(taskId.toString())
        assertThat(secondClaim.get("attempt").asInt()).isEqualTo(2)
        val secondLease = secondClaim.get("leaseHash").asText()
        assertThat(secondLease).isNotEqualTo(firstLease)

        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":$firstAttempt,"leaseHash":"$firstLease","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"idempotencyKey":"old-attempt"}""",
            ),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_REJECTED"))
        mockMvc.perform(
            postJson(
                "/internal/judging/result",
                """{"taskId":"$taskId","attempt":2,"leaseHash":"$secondLease","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"publicResult":{"passed":1},"idempotencyKey":"new-attempt","generation":1,"phaseTimingsMs":{"run":10,"total":10}}""",
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))

        mockMvc.perform(
            postJson(
                "/internal/judging/claim",
                """{"workerId":"go-w3","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}""",
            ),
        ).andExpect(status().isNoContent)
    }
}

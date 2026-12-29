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

@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@TestPropertySource(properties = ["codenavi.worker-token=test-worker-secret-token-v1"])
class WorkerJobV1BridgeIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var jdbc: JdbcClient

    private val token = "test-worker-secret-token-v1"

    private fun postJson(path: String, body: String, withToken: Boolean = true) =
        post(path)
            .apply { if (withToken) header(InternalJudgingWorkerController.TOKEN_HEADER, token) }
            .contentType(MediaType.APPLICATION_JSON)
            .content(body)

    @Test
    fun `v1 claim and result enforce strict job-v1 schema, idempotency, conflict, and infra SE rules on PostgreSQL 17`() {
        val now = Instant.now()
        val domain = "jobv1-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val capKey = "stdin_stdout:cpp:$domain"

        val sub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-v1-ac", "code"),
            now,
        )
        val payload = mapOf(
            "mode" to "stdin_stdout",
            "purpose" to "submit",
            "runtimeId" to "cpp",
            "revisionId" to revId.toString(),
            "limits" to mapOf(
                "cpuQuotaMs" to 2000,
                "wallMs" to 6000,
                "memoryLimitBytes" to 268435456,
                "pidsLimit" to 64,
                "fsizeBytes" to 8388608,
                "nofile" to 64,
                "network" to "none",
                "readonlyRootfs" to true,
            ),
        )
        val taskId = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, sub.recordId, 1, 5, capKey, "v1", "sha-v1", payload, now),
        )

        mockMvc.perform(postJson("/internal/judging/v1/claim", """{"workerId":"go-w1","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-v1"}""", withToken = false))
            .andExpect(status().isUnauthorized)

        val claimRes = mockMvc.perform(
            postJson(
                "/internal/judging/v1/claim",
                """{"workerId":"go-w1","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-v1"}""",
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.schemaVersion").value("job-v1"))
            .andExpect(jsonPath("$.jobId").value(taskId.toString()))
            .andExpect(jsonPath("$.recordId").value(sub.recordId.toString()))
            .andExpect(jsonPath("$.attemptId").value("$taskId-a1"))
            .andExpect(jsonPath("$.generation").value(1))
            .andExpect(jsonPath("$.sequence").value(1))
            .andExpect(jsonPath("$.mode").value("stdin_stdout"))
            .andExpect(jsonPath("$.pillar").value("algorithm"))
            .andExpect(jsonPath("$.purpose").value("submit"))
            .andExpect(jsonPath("$.runtimeId").value("cpp"))
            .andExpect(jsonPath("$.revisionId").value(revId.toString()))
            .andExpect(jsonPath("$.priority").value(5))
            .andExpect(jsonPath("$.limits.network").value("none"))
            .andReturn()

        val leaseToken = mapper.readTree(claimRes.response.contentAsString).get("leaseToken").asText()
        assertThat(leaseToken).hasSize(64)

        // Reject WA blaming learner for infra error
        val badInfraWa = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"${sub.recordId}","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"WA","reasonCode":"WRONG_ANSWER","infraErrorCode":"SANDBOX_TIMEOUT","phaseTimingsMs":{"total":20}}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", badInfraWa))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("ERR_INFRA_VERDICT_CONFLICT"))

        // Reject missing infraErrorCode key (job-v1 requires explicit null)
        val missingInfra = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"${sub.recordId}","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"AC","reasonCode":"ACCEPTED","phaseTimingsMs":{"total":20}}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", missingInfra))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("ERR_MISSING_FIELD"))

        // Reject additionalProperties violation
        val extraField = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"${sub.recordId}","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"AC","reasonCode":"ACCEPTED","infraErrorCode":null,"phaseTimingsMs":{"total":20},"extra":true}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", extraField))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("ERR_INVALID_FIELD"))

        // Accept valid AC result + explicit null infraErrorCode + idempotent replay + conflict
        val validAc = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"${sub.recordId}","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"AC","reasonCode":"ACCEPTED","infraErrorCode":null,"phaseTimingsMs":{"compile":30,"run":15,"total":50},"passed":4,"total":4}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", validAc))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))
            .andExpect(jsonPath("$.idempotentReplay").value(false))
        mockMvc.perform(postJson("/internal/judging/v1/result", validAc))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))
            .andExpect(jsonPath("$.idempotentReplay").value(true))

        val conflictWa = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"${sub.recordId}","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"WA","reasonCode":"WRONG_ANSWER","infraErrorCode":null,"phaseTimingsMs":{"total":50}}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", conflictWa))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("RESULT_CONFLICT"))

        val summary = submissionApi.findPublicSummary(domain, 1L, sub.recordId)!!
        assertThat(summary.lifecycle).isEqualTo("finished")
        assertThat(summary.verdict).isEqualTo("AC")

        // Verify valid SE + SANDBOX_TIMEOUT on second task
        val seSub = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "k-v1-se", "code"),
            now,
        )
        val seTask = judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, seSub.recordId, 1, 5, "$capKey:se", "v1", "sha-v1", payload, now),
        )
        val seClaim = mapper.readTree(
            mockMvc.perform(postJson("/internal/judging/v1/claim", """{"workerId":"go-w1","capabilityKey":"$capKey:se","executorVersion":"v1","runtimeDigest":"sha-v1"}"""))
                .andExpect(status().isOk).andReturn().response.contentAsString,
        )
        val seLease = seClaim.get("leaseToken").asText()
        val seResult = """{"schemaVersion":"job-v1","jobId":"$seTask","recordId":"${seSub.recordId}","attemptId":"$seTask-a1","generation":1,"leaseToken":"$seLease","sequence":2,"verdict":"SE","reasonCode":"SANDBOX_TIMEOUT","infraErrorCode":"SANDBOX_TIMEOUT","phaseTimingsMs":{"run":100,"total":100}}"""
        mockMvc.perform(postJson("/internal/judging/v1/result", seResult))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))
        val seInfra = jdbc.sql("SELECT infra_error_code FROM judging.task_attempts WHERE task_id = :id AND attempt_no = 1")
            .param("id", seTask).query(String::class.java).single()
        assertThat(seInfra).isEqualTo("SANDBOX_TIMEOUT")
        assertThat(submissionApi.findPublicSummary(domain, 2L, seSub.recordId)!!.verdict).isEqualTo("SE")
    }
}

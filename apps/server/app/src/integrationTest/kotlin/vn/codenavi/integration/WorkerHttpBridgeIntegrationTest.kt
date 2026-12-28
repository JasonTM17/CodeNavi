package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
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

/**
 * End-to-end integration test for the Spring Boot <-> Go/Python worker HTTP bridge
 * on real PostgreSQL 17 Testcontainers (Phase 16 & Phase 47).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@TestPropertySource(properties = ["codenavi.worker-token=test-worker-secret-token-47"])
class WorkerHttpBridgeIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi

    private val token = "test-worker-secret-token-47"

    @Test
    fun `rejects missing or wrong worker token with 401 WORKER_AUTH_FAILED`() {
        mockMvc.perform(
            post("/internal/judging/claim")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"workerId":"w1","capabilityKey":"algo:cpp","executorVersion":"v1","runtimeDigest":"sha-1"}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("WORKER_AUTH_FAILED"))

        mockMvc.perform(
            post("/internal/judging/claim")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, "wrong-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"workerId":"w1","capabilityKey":"algo:cpp","executorVersion":"v1","runtimeDigest":"sha-1"}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("WORKER_AUTH_FAILED"))
    }

    @Test
    fun `heartbeat claim renew result and stale replay work end to end on real PostgreSQL 17`() {
        val now = Instant.now()
        val domain = "bridge-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val capKey = "algo:cpp:$domain"

        // 1. Heartbeat records exact free/total slots in judging.executor_capabilities.
        mockMvc.perform(
            post("/internal/judging/heartbeat")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"capabilityKey":"$capKey","instanceId":"inst-1","workerId":"go-w1","executorVersion":"v1","runtimeDigest":"sha-1","profileDigest":"prof-1","freeSlots":2,"totalSlots":2,"ttlSeconds":60}""",
                ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.freeSlots").value(2))
            .andExpect(jsonPath("$.totalSlots").value(2))

        val caps = judgingApi.listLiveCapabilities(capKey, now)
        assertThat(caps).hasSize(1)
        assertThat(caps.single().freeSlots).isEqualTo(2)
        assertThat(caps.single().totalSlots).isEqualTo(2)

        // 2. Empty queue returns 204 No Content.
        mockMvc.perform(
            post("/internal/judging/claim")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"workerId":"go-w1","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}"""),
        )
            .andExpect(status().isNoContent)

        // 3. Enqueue priority-10 and priority-1 tasks; claim MUST return priority-1 first!
        val subLow = submissionApi.admit(
            AdmitSubmissionCommand(domain, 1L, 1, null, revId, "run", "sample", "algorithm", "stdin_stdout", "cpp", "br-10", "code"),
            now,
        )
        val subHigh = submissionApi.admit(
            AdmitSubmissionCommand(domain, 2L, 1, null, revId, "submit", null, "algorithm", "stdin_stdout", "cpp", "br-1", "code"),
            now,
        )
        judgingApi.enqueueTask(EnqueueTaskCommand(domain, subLow.recordId, 1, 10, capKey, "v1", "sha-1", emptyMap(), now))
        val highTaskId = judgingApi.enqueueTask(EnqueueTaskCommand(domain, subHigh.recordId, 1, 1, capKey, "v1", "sha-1", emptyMap(), now))

        val claimRes = mockMvc.perform(
            post("/internal/judging/claim")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"workerId":"go-w1","capabilityKey":"$capKey","executorVersion":"v1","runtimeDigest":"sha-1"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.taskId").value(highTaskId.toString()))
            .andExpect(jsonPath("$.priority").value(1))
            .andReturn()

        val claimedNode = mapper.readTree(claimRes.response.contentAsString)
        val attempt = claimedNode.get("attempt").asInt()
        val leaseHash = claimedNode.get("leaseHash").asText()

        // 4. Renew lease succeeds for owner.
        mockMvc.perform(
            post("/internal/judging/renew")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"taskId":"$highTaskId","attempt":$attempt,"leaseHash":"$leaseHash","extendSeconds":60}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.leaseUntil").exists())

        // 5. Submit result ACCEPTED, then replay returns 409 STALE_REJECTED.
        val resultBody = """{"taskId":"$highTaskId","attempt":$attempt,"leaseHash":"$leaseHash","revisionId":"$revId","verdict":"AC","score":100.00,"stars":3,"publicResult":{"passed":5},"privateResult":{"secret":"ok"}}"""
        mockMvc.perform(
            post("/internal/judging/result")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(resultBody),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))

        mockMvc.perform(
            post("/internal/judging/result")
                .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
                .contentType(MediaType.APPLICATION_JSON)
                .content(resultBody),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_REJECTED"))

        val done = submissionApi.findPublicSummary(domain, 2L, subHigh.recordId)!!
        assertThat(done.lifecycle).isEqualTo("finished")
        assertThat(done.verdict).isEqualTo("AC")
    }
}

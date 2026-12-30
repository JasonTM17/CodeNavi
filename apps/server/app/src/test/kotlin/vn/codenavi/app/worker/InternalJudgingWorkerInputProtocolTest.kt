package vn.codenavi.app.worker

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.beans.factory.ObjectProvider
import org.springframework.http.HttpStatus
import org.springframework.mock.web.MockHttpServletRequest
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.LeaseInputOutcome
import vn.codenavi.judging.api.LeasedTaskInput
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/**
 * V3-P1-T01 unit half: the lease-bound /input endpoint fails closed for every
 * unauthenticated / stale / foreign / expired proof and returns learner data
 * only for an exact live lease, always with `Cache-Control: no-store`.
 */
class InternalJudgingWorkerInputProtocolTest {
    private val token = "worker-token-unit-test-0123456789"
    private val clock = Clock.fixed(Instant.parse("2026-12-30T00:00:00Z"), ZoneOffset.UTC)
    private val taskId = UUID.fromString("01950000-0000-7000-8000-000000000401")
    private val recordId = UUID.fromString("01950000-0000-7000-8000-000000000402")
    private val lease = "a".repeat(64)
    private val digest = "b".repeat(64)

    private fun controller(api: JudgingApi): InternalJudgingWorkerController {
        @Suppress("UNCHECKED_CAST")
        val localJudge = mock(ObjectProvider::class.java) as ObjectProvider<LocalJudgeWorkflow>
        return InternalJudgingWorkerController(api, clock, localJudge, ObjectMapper(), token)
    }

    private fun request(withToken: Boolean): MockHttpServletRequest =
        MockHttpServletRequest("POST", "/internal/judging/v1/tasks/$taskId/input").apply {
            if (withToken) addHeader(InternalJudgingWorkerController.TOKEN_HEADER, token)
        }

    private fun okOutcome() = LeaseInputOutcome.Ok(
        LeasedTaskInput(
            taskId = taskId,
            recordId = recordId,
            generation = 1,
            leaseUntil = clock.instant().plusSeconds(30),
            sourceCode = "print(1)",
            customInput = "stdin-canary",
            manifestDigest = digest,
        ),
    )

    @Test
    fun `input endpoint requires the worker token before any lease lookup`() {
        val api = mock(JudgingApi::class.java)
        val response = controller(api).taskInputV1(request(false), taskId.toString(), TaskInputRequest("go-v3", 1, lease))
        assertThat(response.statusCode).isEqualTo(HttpStatus.UNAUTHORIZED)
        assertThat(response.body).isEqualTo(
            vn.codenavi.platform.http.ErrorEnvelope(vn.codenavi.platform.http.ErrorBody("WORKER_AUTH_FAILED", null)),
        )
    }

    @Test
    fun `input endpoint maps every lease rejection to an explicit fail-closed status`() {
        val api = mock(JudgingApi::class.java)
        val subject = controller(api)
        val now = clock.instant()

        `when`(api.readLeasedTaskInput(taskId, "missing", 1, lease, now)).thenReturn(LeaseInputOutcome.TaskNotFound)
        assertThat(subject.taskInputV1(request(true), taskId.toString(), TaskInputRequest("missing", 1, lease)).statusCode)
            .isEqualTo(HttpStatus.NOT_FOUND)

        `when`(api.readLeasedTaskInput(taskId, "foreign", 1, lease, now)).thenReturn(LeaseInputOutcome.StaleLease)
        val stale = subject.taskInputV1(request(true), taskId.toString(), TaskInputRequest("foreign", 1, lease))
        assertThat(stale.statusCode).isEqualTo(HttpStatus.CONFLICT)
        assertThat((stale.body as vn.codenavi.platform.http.ErrorEnvelope).error.code).isEqualTo("STALE_LEASE")

        `when`(api.readLeasedTaskInput(taskId, "go-v3", 2, lease, now)).thenReturn(LeaseInputOutcome.LeaseExpired)
        val expired = subject.taskInputV1(request(true), taskId.toString(), TaskInputRequest("go-v3", 2, lease))
        assertThat(expired.statusCode).isEqualTo(HttpStatus.CONFLICT)
        assertThat((expired.body as vn.codenavi.platform.http.ErrorEnvelope).error.code).isEqualTo("LEASE_EXPIRED")

        assertThat(subject.taskInputV1(request(true), "not-a-uuid", TaskInputRequest("go-v3", 1, lease)).statusCode)
            .isEqualTo(HttpStatus.BAD_REQUEST)
    }

    @Test
    fun `input endpoint returns the transient payload with no-store caching for a live lease`() {
        val api = mock(JudgingApi::class.java)
        `when`(api.readLeasedTaskInput(taskId, "go-v3", 1, lease, clock.instant())).thenReturn(okOutcome())

        val response = controller(api).taskInputV1(request(true), taskId.toString(), TaskInputRequest("go-v3", 1, lease))
        assertThat(response.statusCode).isEqualTo(HttpStatus.OK)
        assertThat(response.headers.getFirst("Cache-Control")).isEqualTo("no-store")
        @Suppress("UNCHECKED_CAST")
        val body = response.body as Map<String, Any?>
        assertThat(body["sourceCode"]).isEqualTo("print(1)")
        assertThat(body["customInput"]).isEqualTo("stdin-canary")
        assertThat(body["manifestDigest"]).isEqualTo(digest)
    }
}

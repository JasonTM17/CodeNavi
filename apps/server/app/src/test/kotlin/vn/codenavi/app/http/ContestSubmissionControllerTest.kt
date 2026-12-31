package vn.codenavi.app.http

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.mockito.Mockito.any
import org.mockito.Mockito.eq
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import org.springframework.mock.web.MockHttpServletRequest
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestEntryDecision
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.submission.dto.SubmissionAcceptedResponse
import vn.codenavi.submission.dto.SubmissionRequestDto
import vn.codenavi.submission.service.SubmissionService
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/**
 * A13 regression: contest entry is refused for a missing/foreign contest, a non-running window, an
 * unregistered learner and a problem outside the contest, and only an allowed entry reaches judge
 * admission with the contest id attached.
 */
class ContestSubmissionControllerTest {

    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val contestId: UUID = UUID.fromString("0192f1aa-0000-7000-8000-0000000000aa")
    private val learner = Principal("default", UUID.randomUUID(), 55L, "learner", setOf("learner"), "cookie")

    // Plain Mockito returns null for matcher calls; these helpers satisfy Kotlin's non-null params.
    private fun <T> eqNonNull(value: T): T = eq(value) ?: value
    private fun <T> anyNonNull(type: Class<T>, fallback: T): T = any(type) ?: fallback

    private fun request(principal: Principal? = learner): MockHttpServletRequest =
        MockHttpServletRequest("POST", "/codenavi/api/v1/contests/$contestId/submissions").apply {
            if (principal != null) setAttribute("codenavi.principal", principal)
            contentType = "application/json"
        }

    private fun body(problemId: Int): SubmissionRequestDto = SubmissionRequestDto().apply {
        this.problemId = problemId
        this.runtimeId = "cpp"
        this.source = "int main(){return 0;}"
        this.idempotencyKey = "contest-entry-1"
    }

    private fun controller(decision: ContestEntryDecision, submissionService: SubmissionService): ContestSubmissionController {
        val contestApi = mock(ContestApi::class.java)
        `when`(
            contestApi.checkEntry(
                eqNonNull("default"),
                eqNonNull(contestId),
                eqNonNull(55L),
                anyNonNull(Int::class.javaObjectType, 1),
                anyNonNull(Instant::class.java, now),
            ),
        ).thenReturn(decision)
        return ContestSubmissionController(contestApi, submissionService, clock)
    }

    @Test
    fun `allowed entry forwards the body and the contest id to judge admission`() {
        val accepted = SubmissionAcceptedResponse(
            recordId = UUID.randomUUID(),
            problemId = 1,
            revisionId = UUID.randomUUID(),
            purpose = "submit",
            pillar = "algorithm",
            mode = "stdin_stdout",
            runtimeId = "cpp",
            lifecycle = "queued",
            generation = 1,
            replayed = false,
            createdAt = now,
            contestId = contestId,
        )
        val submissionService = mock(SubmissionService::class.java)
        `when`(
            submissionService.submit(
                anyNonNull(Principal::class.java, learner),
                anyNonNull(SubmissionRequestDto::class.java, body(1)),
                eqNonNull("submit"),
                eqNonNull(contestId),
            ),
        ).thenReturn(accepted)

        val response = controller(ContestEntryDecision.Allowed, submissionService)
            .submit(request(), contestId.toString(), body(1))

        assertThat(response.recordId).isEqualTo(accepted.recordId)
        assertThat(response.contestId).isEqualTo(contestId)
    }

    @Test
    fun `decisions map to the documented status codes and never reach admission`() {
        val submissionService = mock(SubmissionService::class.java)

        assertThatThrownBy {
            controller(ContestEntryDecision.NotFound, submissionService).submit(request(), contestId.toString(), body(1))
        }.isInstanceOf(NotFoundError::class.java)

        assertThatThrownBy {
            controller(ContestEntryDecision.NotRunning, submissionService)
                .submit(request(), contestId.toString(), body(1))
        }.isInstanceOf(ConflictError::class.java)

        assertThatThrownBy {
            controller(ContestEntryDecision.NotRegistered, submissionService)
                .submit(request(), contestId.toString(), body(1))
        }.isInstanceOf(ForbiddenError::class.java)

        assertThatThrownBy {
            controller(ContestEntryDecision.ProblemNotInContest, submissionService)
                .submit(request(), contestId.toString(), body(1))
        }.isInstanceOf(ValidationError::class.java)

        verifyNoInteractions(submissionService)
    }

    @Test
    fun `anonymous and malformed requests are rejected before admission`() {
        val submissionService = mock(SubmissionService::class.java)
        val controller = controller(ContestEntryDecision.Allowed, submissionService)

        assertThatThrownBy { controller.submit(request(principal = null), contestId.toString(), body(1)) }
            .isInstanceOf(UnauthorizedError::class.java)

        assertThatThrownBy { controller.submit(request(), "not-a-uuid", body(1)) }
            .isInstanceOf(ValidationError::class.java)

        assertThatThrownBy { controller.submit(request(), contestId.toString(), null) }
            .isInstanceOf(ValidationError::class.java)

        verifyNoInteractions(submissionService)
    }
}

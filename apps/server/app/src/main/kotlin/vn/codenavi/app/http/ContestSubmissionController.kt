package vn.codenavi.app.http

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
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
import java.util.UUID

/**
 * A13: contest entry over HTTP. Previously a contestant had no server route at all: posting to
 * `/submissions` either rejected a `contestId` body field as `UNEXPECTED_FIELD` or admitted a
 * practice record with `contest_id = NULL`, so the contest scoreboard never saw the submission.
 *
 * The contest module owns the window/registration/membership rules ([ContestApi.checkEntry]) and the
 * submission module keeps owning judge admission; this controller only maps one decision to a status
 * code and forwards the original submission body unchanged.
 */
@RestController
class ContestSubmissionController(
    private val contestApi: ContestApi,
    private val submissionService: SubmissionService,
    private val clock: Clock,
) {
    @PostMapping("/codenavi/api/v1/contests/{cid}/submissions")
    @ResponseStatus(HttpStatus.ACCEPTED)
    fun submit(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestBody(required = false) body: SubmissionRequestDto?,
    ): SubmissionAcceptedResponse {
        val principal = request.getAttribute("codenavi.principal") as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        val problemId = body?.problemId?.takeIf { it > 0 } ?: throw ValidationError("PROBLEM_ID")
        val contestId = parseContestId(cid)

        when (contestApi.checkEntry(principal.domainId, contestId, principal.uid, problemId, clock.instant())) {
            ContestEntryDecision.Allowed -> Unit
            ContestEntryDecision.NotFound -> throw NotFoundError("CONTEST_NOT_FOUND")
            ContestEntryDecision.NotRunning -> throw ConflictError("CONTEST_NOT_RUNNING")
            ContestEntryDecision.NotRegistered -> throw ForbiddenError("CONTEST_NOT_REGISTERED")
            ContestEntryDecision.ProblemNotInContest -> throw ValidationError("PROBLEM_NOT_IN_CONTEST")
        }

        return submissionService.submit(principal, body, "submit", contestId)
    }

    private fun parseContestId(raw: String): UUID =
        runCatching { UUID.fromString(raw) }.getOrNull() ?: throw ValidationError("INVALID_CONTEST_ID")
}

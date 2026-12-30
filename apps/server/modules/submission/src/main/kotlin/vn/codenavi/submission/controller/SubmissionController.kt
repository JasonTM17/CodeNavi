package vn.codenavi.submission.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.dto.RejudgeRequestDto
import vn.codenavi.submission.dto.RejudgeResponseDto
import vn.codenavi.submission.dto.SubmissionAcceptedResponse
import vn.codenavi.submission.dto.SubmissionCancelResponse
import vn.codenavi.submission.dto.SubmissionRequestDto
import vn.codenavi.submission.service.SubmissionService
import java.util.UUID

@RestController
class SubmissionController(
    private val submissionService: SubmissionService,
) {
    @GetMapping("/codenavi/api/v1/submissions")
    fun listHistory(
        request: HttpServletRequest,
        @RequestParam(defaultValue = "20") limit: Int,
        @RequestParam(required = false) problemId: Int?,
        @RequestParam(required = false) page: Int?,
        @RequestParam(required = false) pageSize: Int?,
    ): Any {
        val principal = requirePrincipal(request)
        if (page != null) {
            return submissionService.listHistoryPage(principal, problemId, page, pageSize ?: limit)
        }
        return submissionService.listHistory(principal, limit, problemId)
    }

    @GetMapping("/codenavi/api/v1/submissions/{rid}")
    @ResponseStatus(HttpStatus.OK)
    fun getRecord(
        request: HttpServletRequest,
        @PathVariable rid: UUID,
    ): SubmissionSummaryView {
        return submissionService.getRecord(requirePrincipal(request), rid)
    }

    @PostMapping("/codenavi/api/v1/submissions")
    @ResponseStatus(HttpStatus.ACCEPTED)
    fun submit(
        request: HttpServletRequest,
        @RequestBody(required = false) body: SubmissionRequestDto?,
    ): SubmissionAcceptedResponse {
        return submissionService.submit(requirePrincipal(request), body, "submit")
    }

    @PostMapping(
        "/codenavi/api/v1/submissions/runs",
    )
    @ResponseStatus(HttpStatus.ACCEPTED)
    fun run(
        request: HttpServletRequest,
        @RequestBody(required = false) body: SubmissionRequestDto?,
    ): SubmissionAcceptedResponse {
        return submissionService.submit(requirePrincipal(request), body, "run")
    }

    @PostMapping("/codenavi/api/v1/submissions/{rid}/cancel")
    @ResponseStatus(HttpStatus.OK)
    fun cancel(
        request: HttpServletRequest,
        @PathVariable rid: UUID,
    ): SubmissionCancelResponse {
        return submissionService.cancel(requirePrincipal(request), rid)
    }

    @PostMapping("/codenavi/api/v1/admin/submissions/{rid}/rejudge")
    @ResponseStatus(HttpStatus.OK)
    fun rejudge(
        request: HttpServletRequest,
        @PathVariable rid: UUID,
        @RequestBody(required = false) body: RejudgeRequestDto?,
    ): RejudgeResponseDto {
        return submissionService.rejudge(requirePrincipal(request), rid, body)
    }

    private fun requirePrincipal(request: HttpServletRequest): Principal {
        return request.getAttribute("codenavi.principal") as? Principal ?: throw UnauthorizedError()
    }
}

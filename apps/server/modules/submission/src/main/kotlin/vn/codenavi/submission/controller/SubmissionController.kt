package vn.codenavi.submission.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionSummaryView
import java.util.UUID

@RestController
class SubmissionController(
    private val submissionApi: SubmissionApi,
) {
    @GetMapping("/codenavi/api/v1/submissions")
    fun listHistory(
        request: HttpServletRequest,
        @RequestParam(defaultValue = "20") limit: Int,
    ): List<SubmissionSummaryView> {
        val principal = request.getAttribute("codenavi.principal") as? Principal ?: throw UnauthorizedError()
        return submissionApi.listHistory(principal.domainId, principal.uid, limit)
    }

    @GetMapping("/codenavi/api/v1/submissions/{rid}")
    @ResponseStatus(HttpStatus.OK)
    fun getRecord(
        request: HttpServletRequest,
        @PathVariable rid: UUID,
    ): SubmissionSummaryView {
        val principal = request.getAttribute("codenavi.principal") as? Principal ?: throw UnauthorizedError()
        return submissionApi.findPublicSummary(principal.domainId, principal.uid, rid)
            ?: throw NotFoundError("RECORD_NOT_FOUND")
    }
}

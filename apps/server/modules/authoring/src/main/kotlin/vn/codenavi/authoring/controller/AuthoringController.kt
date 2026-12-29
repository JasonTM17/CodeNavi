package vn.codenavi.authoring.controller

import com.fasterxml.jackson.databind.JsonNode
import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.authoring.dto.CreateRevisionResponse
import vn.codenavi.authoring.dto.CreatedProblemResponse
import vn.codenavi.authoring.dto.PublicRevisionDto
import vn.codenavi.authoring.dto.RevisionActionResponse
import vn.codenavi.authoring.dto.RevisionListResponse
import vn.codenavi.authoring.dto.ReviewerRevisionResponse
import vn.codenavi.authoring.dto.ValidateRevisionResponse
import vn.codenavi.authoring.service.AuthoringService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.http.RequestIdFilter

@RestController
class AuthoringController(
    private val authoringService: AuthoringService,
) {
    @PostMapping("/codenavi/api/v1/authoring/problems")
    @ResponseStatus(HttpStatus.CREATED)
    fun createProblem(
        request: HttpServletRequest,
        @RequestBody(required = false) body: JsonNode?,
    ): CreatedProblemResponse = authoringService.createProblem(principal(request), body, requestId(request))

    @GetMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions")
    fun listRevisions(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @RequestParam(required = false) pageSize: String?,
        @RequestParam(required = false) cursor: String?,
    ): RevisionListResponse {
        return authoringService.listRevisions(principal(request), pid, pageSize, cursor)
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions")
    @ResponseStatus(HttpStatus.CREATED)
    fun createRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): CreateRevisionResponse = authoringService.createRevision(principal(request), pid, body, requestId(request))

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/import")
    @ResponseStatus(HttpStatus.CREATED)
    fun importRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): CreateRevisionResponse = authoringService.importRevision(principal(request), pid, body, requestId(request))

    @GetMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}")
    fun getRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestParam(required = false) reason: String?,
    ): Any {
        return authoringService.getRevision(principal(request), pid, rid, reason, requestId(request))
    }

    @GetMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/reviewer")
    fun getReviewerRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestParam(required = false) reason: String?,
    ): ReviewerRevisionResponse {
        return authoringService.getReviewerRevision(principal(request), pid, rid, reason, requestId(request))
    }

    @GetMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/preview")
    fun previewRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
    ): PublicRevisionDto = authoringService.previewRevision(principal(request), pid, rid)

    @GetMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/export")
    fun exportRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestParam(required = false) full: String?,
        @RequestParam(required = false) reason: String?,
    ): ResponseEntity<Any> {
        val payload = authoringService.exportRevision(principal(request), pid, rid, full, reason, requestId(request))
        return ResponseEntity.ok()
            .header("Content-Disposition", "attachment; filename=\"${payload.filename}\"")
            .body(payload.body)
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/validate")
    fun validateRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): ValidateRevisionResponse {
        return authoringService.validateRevision(principal(request), pid, rid, body, requestId(request))
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/review")
    fun reviewRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RevisionActionResponse {
        return authoringService.reviewRevision(principal(request), pid, rid, body, requestId(request))
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/publish")
    fun publishRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RevisionActionResponse {
        return authoringService.publishRevision(principal(request), pid, rid, body, requestId(request))
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/archive")
    fun archiveRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RevisionActionResponse {
        return authoringService.archiveRevision(principal(request), pid, rid, body, requestId(request))
    }

    @PostMapping("/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/restore")
    fun restoreRevision(
        request: HttpServletRequest,
        @PathVariable pid: String,
        @PathVariable rid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RevisionActionResponse {
        return authoringService.restoreRevision(principal(request), pid, rid, body, requestId(request))
    }

    private fun principal(request: HttpServletRequest): Principal? =
        request.getAttribute("codenavi.principal") as? Principal

    private fun requestId(request: HttpServletRequest): String? =
        request.getAttribute(RequestIdFilter.ATTR) as? String
}

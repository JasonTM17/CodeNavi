package vn.codenavi.catalog.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import java.time.Clock

data class SetBookmarkRequest(val bookmarked: Boolean = true)

@RestController
class CatalogController(
    private val catalogService: CatalogService,
    private val clock: Clock,
) {
    @GetMapping("/codenavi/api/v1/catalog/problems", "/codenavi/api/v1/problems")
    fun browse(
        request: HttpServletRequest,
        @RequestParam(required = false) afterSortKey: Int?,
        @RequestParam(required = false) afterDocId: Int?,
        @RequestParam(defaultValue = "20") limit: Int,
        @RequestParam(required = false) pillar: String?,
    ): CatalogPage {
        val domainId = (request.getAttribute("codenavi.principal") as? Principal)?.domainId ?: "default"
        return catalogService.browse(domainId, afterSortKey, afterDocId, limit, pillar)
    }

    @GetMapping("/codenavi/api/v1/catalog/problems/{problemId}", "/codenavi/api/v1/problems/{problemId}")
    fun detail(request: HttpServletRequest, @PathVariable problemId: Int): PublicProblemDetail {
        val domainId = (request.getAttribute("codenavi.principal") as? Principal)?.domainId ?: "default"
        return catalogService.getPublicDetail(domainId, problemId)
    }

    @PostMapping(
        "/codenavi/api/v1/catalog/problems/{problemId}/bookmark",
        "/codenavi/api/v1/problems/{problemId}/bookmark",
    )
    fun bookmark(
        request: HttpServletRequest,
        @PathVariable problemId: Int,
        @RequestBody body: SetBookmarkRequest,
    ): Map<String, Any> {
        val principal = request.getAttribute("codenavi.principal") as? Principal ?: throw UnauthorizedError()
        val state = catalogService.toggleBookmark(principal.domainId, problemId, principal.uid, body.bookmarked, clock.instant())
        return mapOf("problemId" to problemId, "bookmarked" to state)
    }
}

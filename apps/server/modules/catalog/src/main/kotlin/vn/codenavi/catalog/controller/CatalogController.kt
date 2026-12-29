package vn.codenavi.catalog.controller

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.dto.SetBookmarkRequest
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import java.security.MessageDigest
import java.time.Clock

@RestController
class CatalogController(
    private val catalogService: CatalogService,
    private val clock: Clock,
) {
    private val canonicalMapper: ObjectMapper = ObjectMapper()
        .findAndRegisterModules()
        .configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true)
        .configure(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS, false)

    @GetMapping("/codenavi/api/v1/catalog/problems", "/codenavi/api/v1/problems")
    fun browse(
        request: HttpServletRequest,
        @RequestParam(required = false) afterSortKey: Int?,
        @RequestParam(required = false) afterDocId: Int?,
        @RequestParam(defaultValue = "20") limit: Int,
        @RequestParam(required = false) pillar: String?,
    ): ResponseEntity<CatalogPage> {
        val domainId = (request.getAttribute("codenavi.principal") as? Principal)?.domainId ?: "default"
        val body = catalogService.browse(domainId, afterSortKey, afterDocId, limit, pillar)
        return cachedResponse(request, body)
    }

    @GetMapping("/codenavi/api/v1/catalog/problems/{problemId}", "/codenavi/api/v1/problems/{problemId}")
    fun detail(request: HttpServletRequest, @PathVariable problemId: Int): ResponseEntity<PublicProblemDetail> {
        val domainId = (request.getAttribute("codenavi.principal") as? Principal)?.domainId ?: "default"
        val body = catalogService.getPublicDetail(domainId, problemId)
        return cachedResponse(request, body)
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

    private fun <T> cachedResponse(request: HttpServletRequest, body: T): ResponseEntity<T> {
        val bytes = canonicalMapper.writeValueAsBytes(body)
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val hex = digest.joinToString("") { "%02x".format(it) }
        val etag = "\"$hex\""
        val headers = HttpHeaders().apply {
            set(HttpHeaders.CACHE_CONTROL, "private, max-age=30, stale-while-revalidate=60")
            set(HttpHeaders.VARY, "Cookie, Authorization")
            set(HttpHeaders.ETAG, etag)
        }
        val ifNoneMatch = request.getHeaders(HttpHeaders.IF_NONE_MATCH)?.toList()?.joinToString(",")
        if (ifNoneMatchMatches(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).headers(headers).build()
        }
        return ResponseEntity.ok().headers(headers).body(body)
    }

    private fun ifNoneMatchMatches(header: String?, etag: String): Boolean {
        if (header.isNullOrBlank()) return false
        val target = stripWeakPrefix(etag.trim())
        return header.split(",").any { raw ->
            val candidate = raw.trim()
            candidate == "*" || stripWeakPrefix(candidate) == target
        }
    }

    private fun stripWeakPrefix(tag: String): String =
        if (tag.startsWith("W/")) tag.substring(2) else tag
}

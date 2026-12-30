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
import vn.codenavi.catalog.api.PublicProblemRevision
import vn.codenavi.catalog.dto.SetBookmarkRequest
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import java.security.MessageDigest
import java.time.Clock
import java.util.UUID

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
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) pageSize: Int?,
        @RequestParam(required = false) page: Int?,
        @RequestParam(required = false) pillar: String?,
    ): ResponseEntity<CatalogPage> {
        val principal = request.getAttribute("codenavi.principal") as? Principal
        val domainId = principal?.domainId ?: "default"
        val viewerRole = viewerRoleOf(principal)
        val effectiveLimit = (limit ?: pageSize ?: 20).coerceIn(1, 100)
        val safePage = page?.takeIf { it >= 1 }
        val base = catalogService.browse(
            domainId = domainId,
            afterSortKey = afterSortKey,
            afterDocId = afterDocId,
            limit = effectiveLimit,
            pillar = pillar,
            viewerRole = viewerRole,
            page = safePage,
        )
        val body = if (principal != null && base.items.isNotEmpty()) {
            val bookmarkedIds = catalogService.listBookmarkedDocIds(domainId, principal.uid)
            if (bookmarkedIds.isNotEmpty()) {
                base.copy(items = base.items.map { item -> if (item.docId in bookmarkedIds) item.copy(bookmarked = true) else item })
            } else {
                base
            }
        } else {
            base
        }
        return cachedResponse(request, body)
    }

    @GetMapping("/codenavi/api/v1/catalog/problems/{problemId}", "/codenavi/api/v1/problems/{problemId}")
    fun detail(request: HttpServletRequest, @PathVariable problemId: Int): ResponseEntity<PublicProblemDetail> {
        val principal = request.getAttribute("codenavi.principal") as? Principal
        val domainId = principal?.domainId ?: "default"
        val viewerScope = if (principal == null) "public" else "user:${principal.uid}"
        val viewerRole = viewerRoleOf(principal)
        val base = catalogService.getPublicDetail(domainId, problemId, visibilityScope = viewerScope, viewerRole = viewerRole)
        val body = if (principal != null) {
            base.copy(bookmarked = catalogService.isBookmarked(domainId, problemId, principal.uid))
        } else {
            base
        }
        return cachedResponse(request, body)
    }

    /**
     * CDN/edge-cacheable immutable public problem revision endpoint.
     * Default-domain revisions are strictly public and immutable (1 year);
     * non-default tenant domains emit private immutable headers to prevent cross-tenant CDN caching.
     */
    @GetMapping(
        "/codenavi/api/v1/catalog/problems/{problemId}/revisions/{revisionId}",
        "/codenavi/api/v1/problems/{problemId}/revisions/{revisionId}",
    )
    fun immutableRevision(
        request: HttpServletRequest,
        @PathVariable problemId: Int,
        @PathVariable revisionId: String,
    ): ResponseEntity<PublicProblemRevision> {
        val principal = request.getAttribute("codenavi.principal") as? Principal
        val domainId = principal?.domainId ?: "default"
        val revUuid = try {
            UUID.fromString(revisionId)
        } catch (_: IllegalArgumentException) {
            throw NotFoundError("REVISION_NOT_FOUND")
        }
        val body = catalogService.getImmutablePublicRevision(domainId, problemId, revUuid, viewerRole = viewerRoleOf(principal))
        // Weak ETag (RFC 9110 §8.8.3.2) allows Tomcat/proxies to apply gzip/zstd compression
        // while still supporting conditional If-None-Match -> 304 Not Modified revalidation.
        val etag = "W/\"rev-${body.revisionId}-${body.contentDigest.take(16)}\""
        val isDefaultDomain = domainId == "default"
        val headers = HttpHeaders().apply {
            set(
                HttpHeaders.CACHE_CONTROL,
                if (isDefaultDomain) "public, max-age=31536000, immutable" else "private, max-age=31536000, immutable",
            )
            set(
                HttpHeaders.VARY,
                if (isDefaultDomain) "Accept-Encoding" else "Cookie, Authorization, Accept-Encoding",
            )
            set(HttpHeaders.ETAG, etag)
        }
        val ifNoneMatch = request.getHeaders(HttpHeaders.IF_NONE_MATCH)?.toList()?.joinToString(",")
        if (ifNoneMatchMatches(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).headers(headers).build()
        }
        return ResponseEntity.ok().headers(headers).body(body)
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
        // Weak ETag (RFC 9110 §8.8.3.2) allows Tomcat/proxies to apply gzip/zstd compression
        // while still supporting conditional If-None-Match -> 304 Not Modified revalidation.
        val etag = "W/\"$hex\""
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

    private fun viewerRoleOf(principal: Principal?): String =
        principal?.roles?.sorted()?.joinToString(",")?.ifBlank { "learner" } ?: "guest"

    private fun stripWeakPrefix(tag: String): String =
        if (tag.startsWith("W/")) tag.substring(2) else tag
}

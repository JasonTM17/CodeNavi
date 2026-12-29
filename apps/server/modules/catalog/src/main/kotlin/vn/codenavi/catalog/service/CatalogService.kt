package vn.codenavi.catalog.service

import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.platform.domain.NotFoundError
import java.time.Duration
import java.time.Instant

class CatalogService(
    private val problemReadPort: ProblemReadPort,
) {
    /**
     * Visibility-scoped caches keyed strictly by (domainId, scope, ...) so guest,
     * owner, and revoked-privilege reads can never reuse another scope's entry (TC-36).
     */
    private val browseCache = BoundedSingleFlightCache<String, CatalogPage>(
        maxSize = 512,
        ttl = Duration.ofSeconds(30),
    )
    private val detailCache = BoundedSingleFlightCache<String, PublicProblemDetail>(
        maxSize = 1024,
        ttl = Duration.ofSeconds(300),
    )

    fun browse(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?): CatalogPage {
        val safeLimit = limit.coerceIn(1, 100)
        val cacheKey = "$domainId|public|${pillar.orEmpty()}|$afterSortKey|$afterDocId|$safeLimit"
        return browseCache.get(cacheKey) {
            problemReadPort.listPublished(domainId, afterSortKey, afterDocId, safeLimit, pillar)
        }
    }

    fun getPublicDetail(domainId: String, docId: Int, visibilityScope: String = "public"): PublicProblemDetail {
        val cacheKey = "$domainId|$visibilityScope|$docId"
        return detailCache.get(cacheKey) {
            problemReadPort.findPublishedByDocId(domainId, docId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        }
    }

    fun invalidateDetailCache(domainId: String, docId: Int? = null) {
        browseCache.invalidate { it.startsWith("$domainId|") }
        if (docId == null) {
            detailCache.invalidate { it.startsWith("$domainId|") }
        } else {
            detailCache.invalidate { it.startsWith("$domainId|") && it.endsWith("|$docId") }
        }
    }

    fun toggleBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant): Boolean {
        if (!problemReadPort.isAccessible(domainId, docId, includeDrafts = false)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
        problemReadPort.setBookmark(domainId, docId, uid, bookmarked, now)
        return bookmarked
    }
}

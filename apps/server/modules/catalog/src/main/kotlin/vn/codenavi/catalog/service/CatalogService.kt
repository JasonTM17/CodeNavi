package vn.codenavi.catalog.service

import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.platform.domain.NotFoundError
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

class CatalogService(
    private val problemReadPort: ProblemReadPort,
) {
    /**
     * Visibility-scoped cache keyed strictly by (domainId, scope, docId) so guest,
     * owner, and revoked-privilege reads can never reuse another scope's entry (TC-36).
     */
    private val detailCache = ConcurrentHashMap<String, PublicProblemDetail>()

    fun browse(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?): CatalogPage {
        return problemReadPort.listPublished(domainId, afterSortKey, afterDocId, limit.coerceIn(1, 100), pillar)
    }

    fun getPublicDetail(domainId: String, docId: Int, visibilityScope: String = "public"): PublicProblemDetail {
        val cacheKey = "$domainId|$visibilityScope|$docId"
        detailCache[cacheKey]?.let { return it }
        val loaded = problemReadPort.findPublishedByDocId(domainId, docId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        detailCache[cacheKey] = loaded
        return loaded
    }

    fun invalidateDetailCache(domainId: String, docId: Int? = null) {
        if (docId == null) {
            detailCache.keys.removeIf { it.startsWith("$domainId|") }
        } else {
            detailCache.keys.removeIf { it.startsWith("$domainId|") && it.endsWith("|$docId") }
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

package vn.codenavi.catalog.service

import org.springframework.transaction.annotation.Transactional
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.CatalogSharedCachePort
import vn.codenavi.catalog.api.NoopCatalogSharedCache
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.PublicProblemRevision
import vn.codenavi.catalog.api.PublicRevisionReadPort
import vn.codenavi.platform.domain.NotFoundError
import java.time.Duration
import java.time.Instant
import java.util.UUID

open class CatalogService(
    private val problemReadPort: ProblemReadPort,
    private val publicRevisionReadPort: PublicRevisionReadPort = PublicRevisionReadPort { _, _, _ -> null },
    private val sharedCache: CatalogSharedCachePort = NoopCatalogSharedCache,
    private val maxCacheEntries: Int = DEFAULT_MAX_CACHE_ENTRIES,
) {
    /**
     * Visibility-scoped bounded LRU + TTL + single-flight caches keyed strictly by
     * `(domainId, viewerScope, viewerRole, revision)` with injective segment escaping
     * so guest, owner, and revoked-privilege reads can never collide or poison
     * another tenant/role/revision entry.
     */
    private val browseCache = BoundedSingleFlightCache<String, CatalogPage>(
        maxSize = 512,
        ttl = Duration.ofSeconds(30),
    )
    private val detailCache = BoundedSingleFlightCache<String, PublicProblemDetail>(
        maxSize = maxCacheEntries,
        ttl = Duration.ofSeconds(300),
    )
    private val revisionCache = BoundedSingleFlightCache<String, PublicProblemRevision>(
        maxSize = 2048,
        ttl = Duration.ofHours(6),
    )

    @Transactional(readOnly = true)
    open fun browse(
        domainId: String,
        afterSortKey: Int?,
        afterDocId: Int?,
        limit: Int,
        pillar: String?,
        viewerRole: String = "guest",
        revisionKey: String = "published",
    ): CatalogPage {
        val safeLimit = limit.coerceIn(1, 100)
        val dom = BoundedSingleFlightCache.escapeKeySegment(domainId)
        val role = BoundedSingleFlightCache.escapeKeySegment(viewerRole)
        val rev = BoundedSingleFlightCache.escapeKeySegment(revisionKey)
        val pil = BoundedSingleFlightCache.escapeKeySegment(pillar.orEmpty())
        val cacheKey = "$dom|public|$role|$rev|$pil|$afterSortKey|$afterDocId|$safeLimit"
        return browseCache.get(cacheKey) {
            problemReadPort.listPublished(domainId, afterSortKey, afterDocId, safeLimit, pillar)
        }
    }

    @Transactional(readOnly = true)
    open fun getPublicDetail(
        domainId: String,
        docId: Int,
        visibilityScope: String = "public",
        viewerRole: String = "guest",
        revisionKey: String = "active",
    ): PublicProblemDetail {
        val cacheKey = BoundedSingleFlightCache.isolatedKey(
            domainId = domainId,
            viewerScope = visibilityScope,
            viewerRole = viewerRole,
            revision = revisionKey,
            resourceId = docId.toString(),
        )
        return detailCache.get(cacheKey) {
            sharedCache.getDetail(cacheKey)?.let { return@get it }
            val loaded = problemReadPort.findPublishedByDocId(domainId, docId)
                ?: throw NotFoundError("PROBLEM_NOT_FOUND")
            sharedCache.putDetail(cacheKey, loaded)
            loaded
        }
    }

    @Transactional(readOnly = true)
    open fun getImmutablePublicRevision(
        domainId: String,
        docId: Int,
        revisionId: UUID,
        viewerRole: String = "guest",
    ): PublicProblemRevision {
        val dom = BoundedSingleFlightCache.escapeKeySegment(domainId)
        val role = BoundedSingleFlightCache.escapeKeySegment(viewerRole)
        val cacheKey = "$dom|$docId|$role:$revisionId"
        return revisionCache.get(cacheKey) {
            sharedCache.getRevision(cacheKey)?.let { return@get it }
            val loaded = publicRevisionReadPort.findPublicRevision(domainId, docId, revisionId)
                ?: throw NotFoundError("REVISION_NOT_FOUND")
            sharedCache.putRevision(cacheKey, loaded)
            loaded
        }
    }

    open fun invalidateDetailCache(domainId: String, docId: Int? = null) {
        val domPrefix = "${BoundedSingleFlightCache.escapeKeySegment(domainId)}|"
        browseCache.invalidate { it.startsWith(domPrefix) }
        if (docId == null) {
            detailCache.invalidate { it.startsWith(domPrefix) }
            revisionCache.invalidate { it.startsWith(domPrefix) }
        } else {
            detailCache.invalidate { it.startsWith(domPrefix) && it.endsWith("|$docId") }
            revisionCache.invalidate { it.startsWith("$domPrefix$docId|") }
        }
        sharedCache.invalidate(domainId, docId)
    }

    open fun toggleBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant): Boolean {
        if (!problemReadPort.isAccessible(domainId, docId, includeDrafts = false)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
        problemReadPort.setBookmark(domainId, docId, uid, bookmarked, now)
        return bookmarked
    }

    companion object {
        const val DEFAULT_MAX_CACHE_ENTRIES = 1_024
    }
}

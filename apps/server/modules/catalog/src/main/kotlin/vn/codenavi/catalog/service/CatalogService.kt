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
        page: Int? = null,
    ): CatalogPage {
        val safeLimit = limit.coerceIn(1, 100)
        val offset = if (afterSortKey == null && afterDocId == null && page != null && page > 1) {
            (page - 1) * safeLimit
        } else {
            0
        }
        val dom = BoundedSingleFlightCache.escapeKeySegment(domainId)
        val role = BoundedSingleFlightCache.escapeKeySegment(viewerRole)
        val rev = BoundedSingleFlightCache.escapeKeySegment(revisionKey)
        val pil = BoundedSingleFlightCache.escapeKeySegment(pillar.orEmpty())
        val cacheKey = "$dom|public|$role|$rev|$pil|$afterSortKey|$afterDocId|$safeLimit|$offset"
        return browseCache.get(cacheKey) {
            problemReadPort.listPublishedPage(domainId, afterSortKey, afterDocId, safeLimit, pillar, offset)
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
            val base = problemReadPort.findPublishedByDocId(domainId, docId)
                ?: throw NotFoundError("PROBLEM_NOT_FOUND")
            val rev = base.activeRevisionId?.let { revId ->
                publicRevisionReadPort.findPublicRevision(domainId, docId, revId)
            }
            val loaded = if (rev != null) {
                base.copy(
                    runtimes = rev.runtimes,
                    statement = rev.statement,
                    editorial = rev.editorial,
                    constraints = rev.constraints,
                    samples = rev.samples,
                    starterCode = rev.starterCode,
                    limits = rev.limits,
                    algorithm = rev.algorithm,
                    sqlSchema = rev.sqlSchema,
                    world = rev.world,
                    patternFamily = rev.patternFamily,
                    systemDesign = rev.systemDesign,
                    designPattern = rev.designPattern,
                    provenance = rev.provenance,
                )
            } else {
                base
            }
            sharedCache.putDetail(cacheKey, loaded)
            loaded
        }
    }

    @Transactional(readOnly = true)
    open fun isBookmarked(domainId: String, docId: Int, uid: Long): Boolean =
        problemReadPort.isBookmarked(domainId, docId, uid)

    @Transactional(readOnly = true)
    open fun listBookmarkedDocIds(domainId: String, uid: Long): Set<Int> =
        problemReadPort.listBookmarkedDocIds(domainId, uid)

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

    open fun invalidateDetailCache(
        domainId: String,
        docId: Int? = null,
    ) {
        invalidateLocalDetailCache(domainId, docId)
        // A22: the shared (Redis) purge happens exactly once, on the publisher that observed the
        // write. Remote instances only clear their L1 below, so a publication no longer triggers a
        // Redis SCAN per instance.
        sharedCache.invalidate(domainId, docId)
    }

    /** A22: L1-only invalidation, used by the PG NOTIFY fan-out on remote instances. */
    open fun invalidateLocalDetailCache(
        domainId: String,
        docId: Int? = null,
    ) {
        val domPrefix = "${BoundedSingleFlightCache.escapeKeySegment(domainId)}|"
        browseCache.invalidate { it.startsWith(domPrefix) }
        if (docId == null) {
            detailCache.invalidate { it.startsWith(domPrefix) }
            revisionCache.invalidate { it.startsWith(domPrefix) }
        } else {
            detailCache.invalidate { it.startsWith(domPrefix) && it.endsWith("|$docId") }
            revisionCache.invalidate { it.startsWith("$domPrefix$docId|") }
        }
    }

    /**
     * PROF-02: whole-L1 flush after a NOTIFY-stream reconnect. Publications made while this
     * instance was disconnected were broadcast to nobody and can never be replayed, so every
     * cached domain detail/revision/browse page must be treated as potentially stale.
     */
    open fun invalidateAllLocalDetailCache() {
        browseCache.invalidateAll()
        detailCache.invalidateAll()
        revisionCache.invalidateAll()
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

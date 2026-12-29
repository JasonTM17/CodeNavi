package vn.codenavi.catalog.api

import java.time.Instant
import java.util.UUID

data class ProblemCard(
    val docId: Int,
    val slug: String,
    val pillar: String,
    val mode: String,
    val difficulty: String,
    val title: String,
    val tags: List<String>,
    val sortKey: Int,
)

data class PublicProblemDetail(
    val docId: Int,
    val slug: String,
    val pillar: String,
    val mode: String,
    val difficulty: String,
    val title: String,
    val tags: List<String>,
    val activeRevisionId: UUID?,
)

/**
 * Immutable, public-only snapshot of a published or archived problem revision.
 * Safe to cache at CDN/edge when served on a default-domain immutable revision URL.
 */
data class PublicProblemRevision(
    val docId: Int,
    val revisionId: UUID,
    val contentDigest: String,
    val status: String,
    val title: String?,
    val mode: String?,
    val difficulty: String?,
    val tags: List<String>,
    val runtimes: List<String>,
    val statement: Any?,
    val constraints: String,
    val samples: List<Map<String, Any?>>,
    val starterCode: Map<String, String>,
    val limits: Any?,
    val algorithm: Any?,
    val sqlSchema: String?,
    val systemDesign: Any?,
    val designPattern: Any?,
)

fun interface PublicRevisionReadPort {
    fun findPublicRevision(domainId: String, docId: Int, revisionId: UUID): PublicProblemRevision?
}

/**
 * Optional L2 shared cache port (e.g., Redis/Lettuce in multi-node online builds).
 * Defaults to NoopCatalogSharedCache so single-node and offline builds stay self-contained.
 */
interface CatalogSharedCachePort {
    fun getDetail(key: String): PublicProblemDetail? = null
    fun putDetail(key: String, value: PublicProblemDetail) {}
    fun getRevision(key: String): PublicProblemRevision? = null
    fun putRevision(key: String, value: PublicProblemRevision) {}
    fun invalidate(domainId: String, docId: Int? = null) {}
}

object NoopCatalogSharedCache : CatalogSharedCachePort

data class CatalogPage(
    val items: List<ProblemCard>,
    val nextSortKey: Int?,
    val nextDocId: Int?,
)

data class SeedProblemCommand(
    val domainId: String,
    val docId: Int,
    val slug: String,
    val pillar: String,
    val mode: String,
    val difficulty: String,
    val title: String,
    val tags: List<String>,
    val activeRevisionId: UUID,
    val sortKey: Int,
    val visibility: String = "published",
    val metadata: Map<String, Any?> = emptyMap(),
)

interface ProblemReadPort {
    fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String? = null): CatalogPage
    fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail?
    fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean): Boolean
    fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant)
    fun isBookmarked(domainId: String, docId: Int, uid: Long): Boolean
    fun upsertFromSeed(command: SeedProblemCommand, now: Instant)
    fun listPublishedDocIds(domainId: String): Set<Int> = emptySet()
    fun updatePublicationState(
        domainId: String,
        docId: Int,
        activeRevisionId: UUID?,
        visibility: String,
        now: Instant,
    ): Int = 0
    fun upsertPublishedFromAuthoring(
        domainId: String,
        docId: Int,
        activeRevisionId: UUID,
        manifest: Map<String, Any?>,
        now: Instant,
    ): Int = updatePublicationState(domainId, docId, activeRevisionId, "published", now)
}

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
    fun updatePublicationState(
        domainId: String,
        docId: Int,
        activeRevisionId: UUID?,
        visibility: String,
        now: Instant,
    ): Int = 0
}

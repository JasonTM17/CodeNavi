package vn.codenavi.catalog.service

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.SeedProblemCommand
import java.time.Instant
import java.util.UUID

class CatalogServiceTest {
    private class CountingProblemReadPort : ProblemReadPort {
        val fetchCounts = mutableMapOf<Int, Int>()

        override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?) =
            CatalogPage(emptyList(), null, null)

        override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail? {
            fetchCounts[docId] = (fetchCounts[docId] ?: 0) + 1
            return PublicProblemDetail(
                docId = docId,
                slug = "p-$docId",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "Problem $docId",
                tags = emptyList(),
                activeRevisionId = UUID.randomUUID(),
            )
        }

        override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean) = true
        override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) = Unit
        override fun isBookmarked(domainId: String, docId: Int, uid: Long) = false
        override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) = Unit
    }

    @Test
    fun `detail cache is bounded LRU and keeps visibility scopes isolated`() {
        val port = CountingProblemReadPort()
        val service = CatalogService(port, maxCacheEntries = 2)

        service.getPublicDetail("default", 1, "public")
        service.getPublicDetail("default", 2, "public")
        // Touch 1 so 2 becomes least-recently-used.
        service.getPublicDetail("default", 1, "public")
        assertThat(port.fetchCounts[1]).isEqualTo(1)

        // Adding 3 evicts 2, keeping 1.
        service.getPublicDetail("default", 3, "public")
        service.getPublicDetail("default", 1, "public")
        service.getPublicDetail("default", 2, "public")
        assertThat(port.fetchCounts[1]).isEqualTo(1)
        assertThat(port.fetchCounts[2]).isEqualTo(2)

        // Separate visibility scope does not share cache entry.
        service.getPublicDetail("default", 2, "staff")
        assertThat(port.fetchCounts[2]).isEqualTo(3)
    }
}

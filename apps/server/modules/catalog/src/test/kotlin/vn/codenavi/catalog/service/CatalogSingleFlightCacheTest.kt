package vn.codenavi.catalog.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemCard
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.SeedProblemCommand
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class CatalogSingleFlightCacheTest {

    @Test
    fun `50 concurrent callers on same cold key invoke loader exactly once`() {
        val cache = BoundedSingleFlightCache<String, String>(
            maxSize = 64,
            ttl = Duration.ofSeconds(30),
        )
        val calls = AtomicInteger(0)
        val startGate = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(50)
        try {
            val futures = (1..50).map {
                pool.submit<String> {
                    startGate.await(5, TimeUnit.SECONDS)
                    cache.get("cold-key") {
                        calls.incrementAndGet()
                        Thread.sleep(50)
                        "loaded-value"
                    }
                }
            }
            startGate.countDown()
            val results = futures.map { it.get(10, TimeUnit.SECONDS) }
            assertThat(results).hasSize(50).allMatch { it == "loaded-value" }
            assertThat(calls.get()).isEqualTo(1)
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun `exceptions are never cached and subsequent call retries loader`() {
        val cache = BoundedSingleFlightCache<String, String>(
            maxSize = 64,
            ttl = Duration.ofSeconds(30),
        )
        val calls = AtomicInteger(0)

        assertThatThrownBy {
            cache.get("flaky") {
                calls.incrementAndGet()
                throw IllegalStateException("boom")
            }
        }.isInstanceOf(IllegalStateException::class.java)

        val value = cache.get("flaky") {
            calls.incrementAndGet()
            "recovered"
        }
        assertThat(value).isEqualTo("recovered")
        assertThat(calls.get()).isEqualTo(2)
    }

    @Test
    fun `ttl expiry reloads value`() {
        val nowNanos = AtomicLong(1_000_000_000L)
        val cache = BoundedSingleFlightCache<String, String>(
            maxSize = 64,
            ttl = Duration.ofSeconds(10),
            ticker = { nowNanos.get() },
        )
        val calls = AtomicInteger(0)

        assertThat(cache.get("k") { "v${calls.incrementAndGet()}" }).isEqualTo("v1")
        nowNanos.addAndGet(Duration.ofSeconds(5).toNanos())
        assertThat(cache.get("k") { "v${calls.incrementAndGet()}" }).isEqualTo("v1")
        nowNanos.addAndGet(Duration.ofSeconds(6).toNanos())
        assertThat(cache.get("k") { "v${calls.incrementAndGet()}" }).isEqualTo("v2")
        assertThat(calls.get()).isEqualTo(2)
    }

    @Test
    fun `lru eviction caps cache size`() {
        val cache = BoundedSingleFlightCache<String, Int>(
            maxSize = 3,
            ttl = Duration.ofSeconds(60),
        )
        cache.get("a") { 1 }
        cache.get("b") { 2 }
        cache.get("c") { 3 }
        // Touch "a" so "b" becomes least recently used.
        assertThat(cache.get("a") { 99 }).isEqualTo(1)
        cache.get("d") { 4 }

        assertThat(cache.size()).isEqualTo(3)
        val bCalls = AtomicInteger(0)
        assertThat(cache.get("b") { bCalls.incrementAndGet(); 20 }).isEqualTo(20)
        assertThat(bCalls.get()).isEqualTo(1)
    }

    @Test
    fun `invalidateDetailCache clears both browse and detail caches`() {
        val listCalls = AtomicInteger(0)
        val detailCalls = AtomicInteger(0)
        val port = object : ProblemReadPort {
            override fun listPublished(
                domainId: String,
                afterSortKey: Int?,
                afterDocId: Int?,
                limit: Int,
                pillar: String?,
            ): CatalogPage {
                val n = listCalls.incrementAndGet()
                return CatalogPage(
                    items = listOf(ProblemCard(1, "p-1", "algorithm", "stdin_stdout", "easy", "P$n", emptyList(), 1)),
                    nextSortKey = null,
                    nextDocId = null,
                )
            }

            override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail {
                val n = detailCalls.incrementAndGet()
                return PublicProblemDetail(docId, "p-$docId", "algorithm", "stdin_stdout", "easy", "Detail$n", emptyList(), UUID.randomUUID())
            }

            override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean): Boolean = true
            override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) {}
            override fun isBookmarked(domainId: String, docId: Int, uid: Long): Boolean = false
            override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) {}
        }
        val service = CatalogService(port)

        assertThat(service.browse("d1", null, null, 20, "algorithm").items.first().title).isEqualTo("P1")
        assertThat(service.browse("d1", null, null, 20, "algorithm").items.first().title).isEqualTo("P1")
        assertThat(service.getPublicDetail("d1", 1).title).isEqualTo("Detail1")
        assertThat(service.getPublicDetail("d1", 1).title).isEqualTo("Detail1")
        assertThat(listCalls.get()).isEqualTo(1)
        assertThat(detailCalls.get()).isEqualTo(1)

        service.invalidateDetailCache("d1", 1)

        assertThat(service.browse("d1", null, null, 20, "algorithm").items.first().title).isEqualTo("P2")
        assertThat(service.getPublicDetail("d1", 1).title).isEqualTo("Detail2")
        assertThat(listCalls.get()).isEqualTo(2)
        assertThat(detailCalls.get()).isEqualTo(2)
    }

    @Test
    fun `isolated cache keys prevent delimiter collision across domain, viewer role, and revision`() {
        val k1 = BoundedSingleFlightCache.isolatedKey("a|b", "public", "learner", "r1", "10")
        val k2 = BoundedSingleFlightCache.isolatedKey("a", "b|public", "learner", "r1", "10")
        val k3 = BoundedSingleFlightCache.isolatedKey("a|b", "public", "admin", "r1", "10")
        val k4 = BoundedSingleFlightCache.isolatedKey("a|b", "public", "learner", "r2", "10")

        assertThat(setOf(k1, k2, k3, k4)).hasSize(4)

        val calls = AtomicInteger(0)
        val port = object : ProblemReadPort {
            override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?) =
                CatalogPage(emptyList(), null, null)
            override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail {
                val n = calls.incrementAndGet()
                return PublicProblemDetail(docId, "p-$docId", "algorithm", "stdin_stdout", "easy", "$domainId-$n", emptyList(), UUID.randomUUID())
            }
            override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean) = true
            override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) {}
            override fun isBookmarked(domainId: String, docId: Int, uid: Long) = false
            override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) {}
        }
        val service = CatalogService(port)

        val guestDetail = service.getPublicDetail("d1", 5, "public", "guest", "rev-1")
        val authorDetail = service.getPublicDetail("d1", 5, "public", "author", "rev-1")
        val rev2Detail = service.getPublicDetail("d1", 5, "public", "guest", "rev-2")
        assertThat(guestDetail.title).isEqualTo("d1-1")
        assertThat(authorDetail.title).isEqualTo("d1-2")
        assertThat(rev2Detail.title).isEqualTo("d1-3")
        assertThat(calls.get()).isEqualTo(3)
    }
}

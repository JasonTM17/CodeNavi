package vn.codenavi.game.service

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.time.Instant

/**
 * A23 regression: the catalog-derived campaign manifest was rebuilt on every request (up to 20
 * sequential catalog page reads, no cache). The snapshot cache now performs one walk per domain
 * per TTL, expires it, and never grows past its entry cap.
 */
class ManifestSnapshotCacheTest {

    private val start = Instant.parse("2027-01-04T10:00:00Z")

    @Test
    fun `one load per domain inside the TTL`() {
        var now = start
        var loads = 0
        val cache = ManifestSnapshotCache<String>(ttlSeconds = 60, clock = { now })

        val first = cache.get("default") { loads++; "manifest-1" }
        now = start.plusSeconds(59)
        val second = cache.get("default") { loads++; "manifest-2" }

        assertThat(loads).isEqualTo(1)
        assertThat(first).isEqualTo("manifest-1")
        assertThat(second).isEqualTo("manifest-1")
    }

    @Test
    fun `the snapshot expires after the TTL`() {
        var now = start
        var loads = 0
        val cache = ManifestSnapshotCache<String>(ttlSeconds = 60, clock = { now })

        cache.get("default") { loads++; "old" }
        now = start.plusSeconds(60)
        val refreshed = cache.get("default") { loads++; "new" }

        assertThat(loads).isEqualTo(2)
        assertThat(refreshed).isEqualTo("new")
    }

    @Test
    fun `domains are cached independently`() {
        var loads = 0
        val cache = ManifestSnapshotCache<String>(ttlSeconds = 60, clock = { start })

        cache.get("a") { loads++; "a" }
        cache.get("b") { loads++; "b" }

        assertThat(loads).isEqualTo(2)
        assertThat(cache.size()).isEqualTo(2)
    }

    @Test
    fun `the entry cap bounds the map`() {
        val cache = ManifestSnapshotCache<String>(ttlSeconds = 60, maxEntries = 2, clock = { start })

        cache.get("a") { "a" }
        cache.get("b") { "b" }
        cache.get("c") { "c" }

        assertThat(cache.size()).isEqualTo(1)
        assertThat(cache.get("c") { "reloaded" }).isEqualTo("c")
    }
}

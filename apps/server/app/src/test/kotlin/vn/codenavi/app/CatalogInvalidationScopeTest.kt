package vn.codenavi.app

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.app.config.CatalogCacheInvalidationBus
import vn.codenavi.app.config.ReadWriteDataSourceConfig
import vn.codenavi.catalog.api.CatalogSharedCachePort
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.PublicProblemRevision
import vn.codenavi.catalog.service.CatalogService

/**
 * A22 regression: one publication must purge the shared (Redis) entry exactly once, on the publisher,
 * while the PG NOTIFY fan-out only clears remote L1 caches. Previously every instance re-ran the
 * Redis SCAN for the same event (an N+1 invalidation storm), and Flyway ran through PgBouncer.
 */
class CatalogInvalidationScopeTest {

    private class RecordingSharedCache : CatalogSharedCachePort {
        var invalidations = 0
        override fun invalidate(domainId: String, docId: Int?) {
            invalidations += 1
        }

        override fun getDetail(key: String): PublicProblemDetail? = null
        override fun putDetail(key: String, value: PublicProblemDetail) = Unit
        override fun getRevision(key: String): PublicProblemRevision? = null
        override fun putRevision(key: String, value: PublicProblemRevision) = Unit
    }

    private fun catalogService(shared: CatalogSharedCachePort): CatalogService {
        val problemReadPort = java.lang.reflect.Proxy.newProxyInstance(
            ProblemReadPort::class.java.classLoader,
            arrayOf(ProblemReadPort::class.java),
        ) { _, method, _ ->
            when (method.name) {
                "toString" -> "problem-read-stub"
                "hashCode" -> 0
                "equals" -> false
                else -> null
            }
        } as ProblemReadPort
        return CatalogService(problemReadPort, sharedCache = shared)
    }

    @Test
    fun `a NOTIFY fan-out clears only local caches, never the shared Redis entry`() {
        val shared = RecordingSharedCache()
        val catalogService = catalogService(shared)
        val bus = CatalogCacheInvalidationBus(
            jdbc = org.mockito.Mockito.mock(org.springframework.jdbc.core.simple.JdbcClient::class.java),
            catalogService = catalogService,
            objectMapper = ObjectMapper(),
            pgUrl = "jdbc:postgresql://db:5432/codenavi",
            pgUser = "codenavi_app",
            pgPassword = "",
            enabled = false,
        )

        bus.handlePayload("""{"domainId":"default","docId":7}""")
        assertThat(shared.invalidations).isZero()
    }

    @Test
    fun `the publishing instance still purges the shared entry once`() {
        val shared = RecordingSharedCache()
        val catalogService = catalogService(shared)
        catalogService.invalidateDetailCache("default", 7)
        catalogService.invalidateLocalDetailCache("default", 7)
        assertThat(shared.invalidations).isEqualTo(1)
    }

    @Test
    fun `Flyway prefers the direct URL and falls back to the API URL only when unset`() {
        assertThat(ReadWriteDataSourceConfig.resolveFlywayUrl("jdbc:postgresql://db:5432/codenavi", "jdbc:postgresql://db:6432/codenavi"))
            .isEqualTo("jdbc:postgresql://db:5432/codenavi")
        assertThat(ReadWriteDataSourceConfig.resolveFlywayUrl("  ", "jdbc:postgresql://db:6432/codenavi"))
            .isEqualTo("jdbc:postgresql://db:6432/codenavi")
    }
}

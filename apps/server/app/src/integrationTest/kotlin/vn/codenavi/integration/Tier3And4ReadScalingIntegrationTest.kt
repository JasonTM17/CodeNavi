package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.mock.web.MockFilterChain
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.test.context.ActiveProfiles
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.transaction.support.TransactionSynchronizationManager
import vn.codenavi.app.config.CatalogCacheInvalidationBus
import vn.codenavi.app.config.DataSourceTopology
import vn.codenavi.app.config.ReadWriteRoutingDataSource
import vn.codenavi.app.config.WriteRateLimitFilter
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.identity.api.IdentityApi
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

@SpringBootTest(
    classes = [vn.codenavi.app.CodeNaviServerApplication::class],
    properties = ["codenavi.cache.notify.enabled=false"],
)
@AutoConfigureMockMvc
@ActiveProfiles("test")
class Tier3And4ReadScalingIntegrationTest : Postgres17IntegrationSupport() {
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var authoring: AuthoringApi
    @Autowired private lateinit var catalog: ProblemReadPort
    @Autowired private lateinit var identity: IdentityApi
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var topology: DataSourceTopology

    @Test
    fun `immutable revision endpoint serves public immutable headers, strips private keys, isolates tenants and hides drafts`() {
        val now = Instant.now()
        val canary = "never-leak-cdn-canary-9988"
        val publicManifest = mapOf(
            "title" to "CDN Immutable Demo",
            "mode" to "system_design",
            "difficulty" to "easy",
            "tags" to listOf("cache"),
            "runtimes" to listOf("sysdesign_sim"),
            "statement" to mapOf("vi" to "Thiết kế hệ thống cache", "en" to "Design a cache"),
            "constraints" to "1 <= N <= 100",
            "limits" to mapOf("cpuMs" to 1000),
            "samples" to listOf(
                mapOf("input" to "a", "expected" to "b", "hidden" to false),
                mapOf("input" to canary, "expected" to canary, "hidden" to true),
            ),
            "starterCode" to mapOf("sysdesign_sim" to "{}"),
            "referenceSolutions" to mapOf("sysdesign_sim" to canary),
            "mutantSolutions" to mapOf("sysdesign_sim" to listOf(canary)),
            "testcases" to listOf(mapOf("input" to canary)),
            "systemDesign" to mapOf(
                "publicWaves" to listOf(mapOf("name" to "w1")),
                "hiddenWaves" to listOf(mapOf("name" to canary)),
                "hiddenFaults" to listOf(canary),
            ),
        )
        val docId = 99401
        val pubRev = authoring.createRevision("default", docId, 0, "a".repeat(64), publicManifest, status = "published", now = now)
        val draftRev = authoring.createRevision("default", docId, 0, "b".repeat(64), publicManifest, status = "draft", now = now)
        catalog.upsertFromSeed(
            SeedProblemCommand("default", docId, "cdn-demo-$docId", "sysdesign", "system_design", "easy", "CDN Demo", listOf("cache"), pubRev, docId),
            now,
        )

        val url = "/codenavi/api/v1/catalog/problems/$docId/revisions/$pubRev"
        val first = mvc.perform(get(url))
            .andExpect(status().isOk)
            .andExpect(header().string("Cache-Control", "public, max-age=31536000, immutable"))
            .andExpect(header().string("Vary", "Accept-Encoding"))
            .andExpect(header().exists("ETag"))
            .andReturn().response

        assertThat(first.contentAsString).doesNotContain(canary)
        assertThat(first.contentAsString).doesNotContain("hiddenWaves")
        assertThat(first.contentAsString).doesNotContain("referenceSolutions")
        assertThat(first.contentAsString).doesNotContain("mutantSolutions")
        assertThat(first.contentAsString).doesNotContain("testcases")
        assertThat(first.contentAsString).contains("publicWaves")

        val etag = first.getHeader("ETag")!!
        assertThat(etag).startsWith("W/\"").endsWith("\"")
        mvc.perform(get(url).header("If-None-Match", etag))
            .andExpect(status().isNotModified)

        // Matching strong-form variant of the same tag also yields 304 under weak comparison
        mvc.perform(get(url).header("If-None-Match", etag.removePrefix("W/")))
            .andExpect(status().isNotModified)

        // Draft and invalid revision IDs must return 404
        mvc.perform(get("/codenavi/api/v1/catalog/problems/$docId/revisions/$draftRev"))
            .andExpect(status().isNotFound)
        mvc.perform(get("/codenavi/api/v1/catalog/problems/$docId/revisions/not-a-uuid"))
            .andExpect(status().isNotFound)

        // Non-default tenant domain gets private immutable header and cannot read default revision
        val tenantDomain = "tenant-${UUID.randomUUID()}"
        val tenantUser = identity.createUser(tenantDomain, "tuser", "tuser", setOf("learner"), now)
        val tenantSid = UUID.randomUUID().toString()
        identity.createSession(tenantDomain, tenantUser.userId, tenantUser.uid, tenantSid, "cookie", 600, now)
        val tenantRev = authoring.createRevision(tenantDomain, docId, tenantUser.uid, "c".repeat(64), publicManifest, status = "published", now = now)

        mvc.perform(get(url).cookie(Cookie("codenavi_sid", tenantSid)))
            .andExpect(status().isNotFound)
        val tenantRes = mvc.perform(get("/codenavi/api/v1/catalog/problems/$docId/revisions/$tenantRev").cookie(Cookie("codenavi_sid", tenantSid)))
            .andExpect(status().isOk)
            .andExpect(header().string("Cache-Control", "private, max-age=31536000, immutable"))
            .andExpect(header().string("Vary", "Cookie, Authorization, Accept-Encoding"))
            .andReturn().response
        assertThat(tenantRes.contentAsString).doesNotContain(canary)
    }

    @Test
    fun `PostgreSQL LISTEN NOTIFY invalidates peer node L1 catalog cache across independent instances`() {
        val domain = "notify-${UUID.randomUUID()}"
        val docId = 99402
        val now = Instant.now()
        val rev1 = authoring.createRevision(domain, docId, 0, "1".repeat(64), emptyMap(), status = "published", now = now)
        val rev2 = authoring.createRevision(domain, docId, 0, "2".repeat(64), emptyMap(), status = "published", now = now)
        catalog.upsertFromSeed(
            SeedProblemCommand(domain, docId, "notify-$docId", "algorithm", "stdin_stdout", "easy", "Title v1", emptyList(), rev1, docId),
            now,
        )

        val node1 = CatalogService(catalog)
        val node2 = CatalogService(catalog)
        val channel = "codenavi_it_inv_${UUID.randomUUID().toString().replace("-", "").take(16)}"
        val bus1 = CatalogCacheInvalidationBus(
            jdbc, node1, mapper, postgres.jdbcUrl, postgres.username, postgres.password, channel = channel, enabled = false,
        )
        val bus2 = CatalogCacheInvalidationBus(
            jdbc, node2, mapper, postgres.jdbcUrl, postgres.username, postgres.password, channel = channel, enabled = true, reconnectDelayMs = 100L,
        )
        bus2.start()
        try {
            // Wait until peer LISTEN connection is live
            val connectDeadline = System.nanoTime() + 5_000_000_000L
            while (!bus2.isConnected() && System.nanoTime() < connectDeadline) {
                Thread.sleep(25)
            }
            assertThat(bus2.isConnected()).isTrue()

            // Warm both nodes' L1 caches with v1
            assertThat(node1.getPublicDetail(domain, docId).title).isEqualTo("Title v1")
            assertThat(node2.getPublicDetail(domain, docId).title).isEqualTo("Title v1")

            // Update DB directly + notify from node 1 (node 2 is NOT called directly)
            catalog.upsertFromSeed(
                SeedProblemCommand(domain, docId, "notify-$docId", "algorithm", "stdin_stdout", "easy", "Title v2", emptyList(), rev2, docId),
                now.plusSeconds(1),
            )
            bus1.publish(domain, docId)

            val deadline = System.nanoTime() + 5_000_000_000L
            var observedTitle = "Title v1"
            while (System.nanoTime() < deadline) {
                observedTitle = node2.getPublicDetail(domain, docId).title
                if (observedTitle == "Title v2") break
                Thread.sleep(50)
            }
            assertThat(observedTitle).isEqualTo("Title v2")
        } finally {
            bus2.stop()
        }
    }

    @Test
    fun `read-write routing selects replica only inside readOnly transactions and defaults cleanly to primary`() {
        assertThat(topology.readReplicaRoutingEnabled).isFalse()
        assertThat(topology.replicaPoolName).isNull()

        val routing = object : ReadWriteRoutingDataSource() {
            fun lookup(): Any = determineCurrentLookupKey()
        }
        val prev = TransactionSynchronizationManager.isCurrentTransactionReadOnly()
        try {
            TransactionSynchronizationManager.setCurrentTransactionReadOnly(false)
            assertThat(routing.lookup()).isEqualTo(ReadWriteRoutingDataSource.KEY_PRIMARY)
            TransactionSynchronizationManager.setCurrentTransactionReadOnly(true)
            assertThat(routing.lookup()).isEqualTo(ReadWriteRoutingDataSource.KEY_REPLICA)
        } finally {
            TransactionSynchronizationManager.setCurrentTransactionReadOnly(prev)
        }
    }

    @Test
    fun `write rate limiter returns 429 with Retry-After and leaves catalog GET traffic unthrottled`() {
        val fixedClock = Clock.fixed(Instant.parse("2026-12-29T10:00:05Z"), ZoneOffset.UTC)
        val filter = WriteRateLimitFilter(enabled = true, maxRequests = 2, windowSeconds = 60, clock = fixedClock, mapper = mapper)

        fun invoke(method: String, path: String, ip: String = "127.0.0.1"): MockHttpServletResponse {
            val req = MockHttpServletRequest(method, path).apply { remoteAddr = ip }
            val res = MockHttpServletResponse()
            filter.doFilter(req, res, MockFilterChain())
            return res
        }

        assertThat(invoke("POST", "/codenavi/api/v1/submissions").status).isEqualTo(200)
        assertThat(invoke("POST", "/codenavi/api/v1/submissions/runs").status).isEqualTo(200)
        val limited = invoke("POST", "/codenavi/api/v1/submissions")
        assertThat(limited.status).isEqualTo(429)
        assertThat(limited.getHeader("Retry-After")).isEqualTo("55")
        assertThat(limited.contentAsString).contains("RATE_LIMITED")
        assertThat(invoke("POST", "/codenavi/api/v1/submissions/runs").status).isEqualTo(429)

        // Phase 6 Step 6.3: the retired `POST /codenavi/api/v1/runs` alias no longer holds a rate-limit
        // bucket (a dead path must never stay inside the protected write set). The single surviving run
        // route is `/submissions/runs`, asserted protected above; the retired path is never throttled.
        assertThat(invoke("POST", "/codenavi/api/v1/runs").status).isEqualTo(200)

        // Different client IP and safe GET catalog traffic are not blocked
        assertThat(invoke("POST", "/codenavi/api/v1/submissions", ip = "127.0.0.2").status).isEqualTo(200)
        assertThat(invoke("GET", "/codenavi/api/v1/catalog/problems").status).isEqualTo(200)
    }
}

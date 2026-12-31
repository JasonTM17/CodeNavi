package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockFilterChain
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.config.PostgresRateLimitBucket
import vn.codenavi.app.config.SharedRateLimitBucket
import vn.codenavi.app.config.WriteRateLimitFilter
import java.sql.Timestamp
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

/**
 * ARCH-03 regression: the write limiter counted only inside one JVM, so a fleet of instances
 * multiplied the write budget. The PostgreSQL bucket (`platform.rate_limits`, V0012) is now the
 * shared budget: one statement per allowed request, primary-key-bounded prune, `429` +
 * `Retry-After` preserved, and fail open when the datastore is unavailable.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class SharedRateLimitBucketIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var sharedBucket: SharedRateLimitBucket
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var mapper: ObjectMapper

    private val clock = Clock.fixed(Instant.parse("2026-12-29T10:00:05Z"), ZoneOffset.UTC)
    private val windowStart = Instant.parse("2026-12-29T10:00:05Z").epochSecond / 60 * 60
    private val clientIp = "203.0.113.${(System.nanoTime() % 250).let { if (it < 0) it + 250 else it } + 1}"

    private fun instance(): WriteRateLimitFilter = WriteRateLimitFilter(
        enabled = true,
        maxRequests = 2,
        windowSeconds = 60,
        clock = clock,
        mapper = mapper,
        sharedBucket = sharedBucket,
    )

    private fun fire(filter: WriteRateLimitFilter, ip: String = clientIp): MockHttpServletResponse {
        val response = MockHttpServletResponse()
        val request = MockHttpServletRequest("POST", "/codenavi/api/v1/submissions").apply { remoteAddr = ip }
        filter.doFilter(request, response, MockFilterChain())
        return response
    }

    @Test
    fun `a fleet shares one platform rate_limits budget instead of one bucket per instance`() {
        val instanceA = instance()
        val instanceB = instance()

        assertThat(fire(instanceA).status).isEqualTo(200)
        assertThat(fire(instanceA).status).isEqualTo(200)
        val rejectedOnOtherInstance = fire(instanceB)
        assertThat(rejectedOnOtherInstance.status).isEqualTo(429)
        assertThat(rejectedOnOtherInstance.getHeader("Retry-After")).isEqualTo("55")
        assertThat(rejectedOnOtherInstance.contentAsString).contains("RATE_LIMITED")

        val key = "write:ip:$clientIp"
        val hits = jdbc.sql(
            "SELECT hits FROM platform.rate_limits WHERE bucket_key = :key AND window_start = :windowStart",
        )
            .param("key", key)
            .param("windowStart", Timestamp.from(Instant.ofEpochSecond(windowStart)))
            .query(Int::class.java)
            .optional()
            .orElse(null)
        assertThat(hits).`as`("three allowed requests, one row, one shared count").isEqualTo(3)

        jdbc.sql("DELETE FROM platform.rate_limits WHERE bucket_key = :key").param("key", key).update()
    }

    @Test
    fun `the shared bucket prunes expired windows in the same statement`() {
        val key = "write:ip:$clientIp"
        val staleWindow = Timestamp.from(Instant.ofEpochSecond(windowStart - 60))
        jdbc.sql(
            """
            INSERT INTO platform.rate_limits (bucket_key, window_start, hits, expires_at)
            VALUES (:key, :staleWindow, 99, :staleExpiresAt), (:key, :currentWindow, 4, :currentExpiresAt)
            ON CONFLICT (bucket_key, window_start) DO UPDATE SET hits = EXCLUDED.hits
            """.trimIndent(),
        )
            .param("key", key)
            .param("staleWindow", staleWindow)
            .param("staleExpiresAt", Timestamp.from(Instant.ofEpochSecond(windowStart)))
            .param("currentWindow", Timestamp.from(Instant.ofEpochSecond(windowStart)))
            .param("currentExpiresAt", Timestamp.from(Instant.ofEpochSecond(windowStart + 60)))
            .update()

        assertThat(sharedBucket.hit(key, windowStart, windowStart + 60)).isEqualTo(5)

        val remaining = jdbc.sql(
            "SELECT COUNT(*) FROM platform.rate_limits WHERE bucket_key = :key AND expires_at <= :windowStart",
        )
            .param("key", key)
            .param("windowStart", Timestamp.from(Instant.ofEpochSecond(windowStart)))
            .query(Int::class.java)
            .single()
        assertThat(remaining).`as`("expired windows are pruned by the upsert statement").isZero()

        jdbc.sql("DELETE FROM platform.rate_limits WHERE bucket_key = :key").param("key", key).update()
    }

    @Test
    fun `the existing role_api_public grant already covers every privilege the bucket statement needs`() {
        fun privilege(verb: String): Boolean = jdbc.sql(
            "SELECT has_table_privilege('role_api_public', 'platform.rate_limits', :verb)",
        )
            .param("verb", verb)
            .query(Boolean::class.java)
            .single()

        // No migration widens a flow role for the shared bucket: V0026 already grants the
        // shared-kernel API role SELECT (subquery/RETURNING), INSERT, UPDATE (upsert) and DELETE.
        assertThat(listOf("SELECT", "INSERT", "UPDATE", "DELETE").map(::privilege))
            .`as`("role_api_public on platform.rate_limits")
            .containsOnly(true)
    }

    @Test
    fun `an unavailable datastore fails open to the in-memory guard`() {
        val unreachable = PostgresRateLimitBucket(
            JdbcClient.create(
                DriverManagerDataSource("jdbc:postgresql://127.0.0.1:1/codenavi?connectTimeout=1", "nobody", "nothing"),
            ),
        )
        assertThat(unreachable.hit("write:ip:probe", windowStart, windowStart + 60))
            .`as`("unavailable bucket returns null instead of rejecting traffic")
            .isNull()

        val filter = WriteRateLimitFilter(
            enabled = true,
            maxRequests = 2,
            windowSeconds = 60,
            clock = clock,
            mapper = mapper,
            sharedBucket = unreachable,
        )
        assertThat(fire(filter, ip = "203.0.113.77").status).isEqualTo(200)
        assertThat(fire(filter, ip = "203.0.113.77").status).isEqualTo(200)
        // The local guard still enforces the per-instance budget.
        assertThat(fire(filter, ip = "203.0.113.77").status).isEqualTo(429)
    }
}

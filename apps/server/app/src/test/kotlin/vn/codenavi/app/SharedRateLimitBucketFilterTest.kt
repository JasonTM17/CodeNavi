package vn.codenavi.app

import jakarta.servlet.FilterChain
import jakarta.servlet.ServletRequest
import jakarta.servlet.ServletResponse
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.SharedRateLimitBucket
import vn.codenavi.app.config.WriteRateLimitFilter
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * ARCH-03 regression: the write limiter used to count only inside one JVM, so a fleet of
 * instances multiplied the effective budget. The shared bucket is consulted after the local
 * fast guard, its rejection keeps the exact `429` + `Retry-After` contract, and an unavailable
 * shared backend fails open to the local guard without paying the outage on every write.
 */
class SharedRateLimitBucketFilterTest {

    private class Chain : FilterChain {
        var invoked = 0
        override fun doFilter(request: ServletRequest?, response: ServletResponse?) {
            invoked += 1
        }
    }

    private class MutableClock(var current: Instant) : Clock() {
        override fun instant(): Instant = current
        override fun getZone(): ZoneId = ZoneOffset.UTC
        override fun withZone(zone: ZoneId): Clock = this
        override fun millis(): Long = current.toEpochMilli()
    }

    /** Stands in for the fleet: one shared counter visible to every instance. */
    private class FakeSharedBucket : SharedRateLimitBucket {
        val calls = mutableListOf<String>()
        val hits = ConcurrentHashMap<String, AtomicInteger>()
        var failure: RuntimeException? = null

        override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? {
            calls += "$bucketKey@$windowStartEpochSec"
            failure?.let { throw it }
            return hits.computeIfAbsent("$bucketKey@$windowStartEpochSec") { AtomicInteger(0) }
                .incrementAndGet()
        }
    }

    private val fixed = Instant.parse("2026-12-29T10:00:05Z")

    private fun filter(
        clock: Clock = Clock.fixed(fixed, ZoneOffset.UTC),
        maxRequests: Int = 2,
        bucket: SharedRateLimitBucket? = null,
    ): WriteRateLimitFilter = WriteRateLimitFilter(
        enabled = true,
        maxRequests = maxRequests,
        windowSeconds = 60,
        clock = clock,
        mapper = com.fasterxml.jackson.databind.ObjectMapper(),
        authMaxRequests = 2,
        sharedBucket = bucket,
    )

    private fun fire(
        filter: WriteRateLimitFilter,
        ip: String = "203.0.113.9",
        path: String = "/codenavi/api/v1/submissions",
    ): MockHttpServletResponse {
        val response = MockHttpServletResponse()
        filter.doFilter(MockHttpServletRequest("POST", path).apply { remoteAddr = ip }, response, Chain())
        return response
    }

    @Test
    fun `two instances share one budget through the shared bucket`() {
        val shared = FakeSharedBucket()
        val instanceA = filter(bucket = shared)
        val instanceB = filter(bucket = shared)

        assertThat(fire(instanceA).status).isEqualTo(200)
        assertThat(fire(instanceA).status).isEqualTo(200)
        // Instance B's own in-memory bucket is empty, so only the shared count can reject it.
        val rejected = fire(instanceB)
        assertThat(rejected.status).isEqualTo(429)
        assertThat(rejected.getHeader("Retry-After")).isEqualTo("55")
        assertThat(rejected.contentAsString).contains("RATE_LIMITED")
        assertThat(shared.calls).hasSize(3)

        // A different client keeps its own shared budget.
        assertThat(fire(instanceB, ip = "203.0.113.10").status).isEqualTo(200)
        // The local fast guard still rejects first, without another shared round trip.
        val limitedLocally = fire(instanceA)
        assertThat(limitedLocally.status).isEqualTo(429)
        assertThat(limitedLocally.getHeader("Retry-After")).isEqualTo("55")
        assertThat(shared.calls).hasSize(4)
    }

    @Test
    fun `unavailable shared backend fails open to the local guard and trips a bounded breaker`() {
        val shared = FakeSharedBucket().apply { failure = IllegalStateException("datastore down") }
        val clock = MutableClock(fixed)
        val filter = filter(clock = clock, maxRequests = 5, bucket = shared)

        // Every request is allowed: the shared budget is unavailable, not exceeded.
        repeat(5) { assertThat(fire(filter).status).isEqualTo(200) }
        // Threshold failures trip the breaker; the next writes no longer pay the datastore.
        assertThat(shared.calls).hasSize(3)

        repeat(3) { assertThat(fire(filter, ip = "203.0.113.11").status).isEqualTo(200) }
        assertThat(shared.calls).hasSize(3)

        // After the cooldown the filter probes the backend again.
        clock.current = fixed.plusSeconds(10)
        assertThat(fire(filter, ip = "203.0.113.12").status).isEqualTo(200)
        assertThat(shared.calls).hasSize(4)
    }

    @Test
    fun `shared bucket below the limit keeps the request flowing`() {
        val shared = FakeSharedBucket()
        val filter = filter(maxRequests = 4, bucket = shared)
        repeat(4) { assertThat(fire(filter).status).isEqualTo(200) }
        assertThat(shared.calls).hasSize(4)
        // Fifth request is rejected by the local guard before the shared budget is consulted.
        assertThat(fire(filter).status).isEqualTo(429)
        assertThat(shared.calls).hasSize(4)
    }
}

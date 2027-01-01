package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockFilterChain
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import org.testcontainers.containers.GenericContainer
import org.testcontainers.utility.DockerImageName
import vn.codenavi.app.config.CompositeRateLimitBucket
import vn.codenavi.app.config.RedisEndpoint
import vn.codenavi.app.config.RedisRateLimitBucket
import vn.codenavi.app.config.SharedRateLimitBucket
import vn.codenavi.app.config.WriteRateLimitFilter
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * ARCH-03: the Lua semantics that [vn.codenavi.app.RedisRateLimitBucketTest]'s fake cannot prove,
 * measured against a real Redis 7 (`redis:7-alpine`, the image the compose `redis` profile ships).
 *
 * What is measured here, with no fake in the path:
 *
 * 1. **No lost updates.** 8 independent RESP connections × 100 calls each, started on a barrier,
 *    land exactly on 800: every returned count is distinct and the observed set is exactly
 *    1..800. A read-then-write implementation (or a client that raced between commands) would
 *    produce duplicate or missing values here.
 * 2. **The count is the decision.** `<= limit` flows; `> limit` is the existing `429` +
 *    `Retry-After` contract, asserted through real `WriteRateLimitFilter` instances standing in
 *    for two replicas with empty local buckets.
 * 3. **The window is bounded.** The key carries a `PTTL` (so Redis memory cannot grow by one
 *    budgeted key per window forever), the key really disappears when the deadline passes, and the
 *    same key starts again from 1 — the analogue of the PostgreSQL bucket's expired-row prune.
 * 4. **The shipped SHA is a real SHA.** `SCRIPT EXISTS <SCRIPT_SHA>` reports the cached body, so
 *    the production `EVALSHA` is genuinely a one-round-trip hit rather than a silent `NOSCRIPT`.
 */
class RedisRateLimitBucketIntegrationTest {

    /**
     * A window that is open right now: `PEXPIREAT` with a deadline in the past drops the key and
     * restarts the count at 1 (the documented expired-window branch), so any measurement of the
     * *open* window must use a real future deadline, not a fixed calendar constant.
     */
    private val windowStart = Instant.now().epochSecond
    private val expiresAt = windowStart + 600

    /** The clock the filter instances use, derived from the wall clock for the same reason. */
    private val filterNow: Instant = Instant.now()
    private val filterWindowStart: Long = filterNow.epochSecond / 60 * 60

    private fun bucket(container: GenericContainer<*> = redis, readTimeoutMs: Int = 2_000) =
        RedisRateLimitBucket(
            endpoint = RedisEndpoint(container.host, container.getMappedPort(REDIS_PORT), null, 0),
            connectTimeoutMs = 1_000,
            readTimeoutMs = readTimeoutMs,
        )

    @Test
    fun `8 connections x 100 concurrent increments land exactly on 800`() {
        val clients = List(8) { bucket() }
        val observed = CopyOnWriteArrayList<Int>()
        val barrier = CyclicBarrier(clients.size)
        val pool = Executors.newFixedThreadPool(clients.size)
        val key = "write:ip:concurrency-${System.nanoTime()}"
        try {
            val futures = clients.map { client ->
                pool.submit {
                    barrier.await(10, TimeUnit.SECONDS)
                    repeat(100) {
                        val hits = client.hit(key, windowStart, expiresAt)
                        checkNotNull(hits) { "a healthy Redis must return a decision" }
                        observed.add(hits)
                    }
                }
            }
            futures.forEach { it.get(60, TimeUnit.SECONDS) }

            assertThat(observed).`as`("8 clients x 100 calls").hasSize(800)
            assertThat(observed.toSet())
                .`as`("every count is distinct: no lost update, no gap, no replayed INCR")
                .hasSize(800)
                .containsExactlyInAnyOrderElementsOf((1..800).toList())

            // Independent of what the clients think: Redis itself holds 800 for the window key.
            Probe(redis).use { probe ->
                assertThat(probe.get("codenavi:ratelimit:v1:$key|$windowStart")).isEqualTo("800")
            }
        } finally {
            pool.shutdownNow()
            clients.forEach { it.close() }
        }
    }

    @Test
    fun `the counter denies the call after the limit across two replicas`() {
        val ip = "deny-${System.nanoTime()}"
        bucket().use { first ->
            bucket().use { second ->
                val replicaA = filter(first, limit = 5)
                val replicaB = filter(second, limit = 5)

                repeat(4) { assertThat(fire(replicaA, ip).status).isEqualTo(200) }
                assertThat(fire(replicaA, ip).status).`as`("fifth hit is the last one inside the budget").isEqualTo(200)
                // Replica B never saw a local hit; only the shared Redis counter can reject this.
                val rejected = fire(replicaB, ip)
                assertThat(rejected.status).isEqualTo(429)
                // `Retry-After` is the remainder of the current wall-clock window, so it is bounded
                // by the window rather than a fixed number in this test.
                assertThat(rejected.getHeader("Retry-After")?.toLong()).isBetween(1L, 60L)
                assertThat(rejected.contentAsString).contains("RATE_LIMITED")

                Probe(redis).use { probe ->
                    val redisKey = "codenavi:ratelimit:v1:write:ip:$ip|$filterWindowStart"
                    assertThat(probe.get(redisKey))
                        .`as`("one shared counter for the fleet: five allowed writes plus one denied")
                        .isEqualTo("6")
                }
            }
        }
    }

    @Test
    fun `the key carries a window deadline, expires, and the next window starts at zero`() {
        val key = "write:ip:ttl-${System.nanoTime()}"
        // A dedicated short window: deadline is an absolute wall-clock instant.
        val deadlineSec = Instant.now().epochSecond + 3
        bucket().use { limiter ->
            assertThat(limiter.hit(key, windowStart, deadlineSec)).isEqualTo(1)

            Probe(redis).use { probe ->
                val redisKey = "codenavi:ratelimit:v1:$key|$windowStart"
                val ttl = probe.pttl(redisKey)
                assertThat(ttl).`as`("PTTL is set, so the budgeted key cannot outlive its window")
                    .isBetween(1L, 3_000L)
                assertThat(probe.exists(redisKey)).`as`("key exists while the window is open").isEqualTo(1L)

                Thread.sleep(deadlineSec * 1_000L - System.currentTimeMillis() + 500L)

                assertThat(probe.exists(redisKey)).`as`("Redis dropped the key at its deadline").isZero()
                assertThat(probe.pttl(redisKey)).`as`("no TTL on a key that is gone").isEqualTo(-2L)
            }

            // Same window key, deadline already past: Redis restarts the count at 1 exactly as the
            // PostgreSQL bucket prunes an expired row and inserts a fresh one.
            assertThat(limiter.hit(key, windowStart, Instant.now().epochSecond + 60)).isEqualTo(1)
            assertThat(limiter.hit(key, windowStart, Instant.now().epochSecond + 60)).isEqualTo(2)
        }
    }

    @Test
    fun `the shipped script sha is really cached on the server`() {
        val key = "write:ip:sha-${System.nanoTime()}"
        bucket().use { limiter ->
            assertThat(limiter.hit(key, windowStart, expiresAt)).isEqualTo(1)
            Probe(redis).use { probe ->
                assertThat(probe.scriptExists(RedisRateLimitBucket.SCRIPT_SHA))
                    .`as`("EVALSHA hit the real server-side cache, so a decision is one round trip")
                    .isEqualTo(1L)
            }
        }
    }

    private fun filter(primary: SharedRateLimitBucket, limit: Int): WriteRateLimitFilter =
        WriteRateLimitFilter(
            enabled = true,
            maxRequests = limit,
            windowSeconds = 60,
            clock = Clock.fixed(filterNow, ZoneOffset.UTC),
            mapper = com.fasterxml.jackson.databind.ObjectMapper(),
            sharedBucket = CompositeRateLimitBucket(primary = primary, fallback = UnavailablePostgres),
        )
    private fun fire(filter: WriteRateLimitFilter, ip: String): MockHttpServletResponse {
        val response = MockHttpServletResponse()
        val request = MockHttpServletRequest("POST", "/codenavi/api/v1/submissions").apply { remoteAddr = ip }
        filter.doFilter(request, response, MockFilterChain())
        return response
    }

    /** The durable fallback must not mask a Redis decision in these measurements. */
    private object UnavailablePostgres : SharedRateLimitBucket {
        override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? = null
    }

    /** Minimal RESP2 probe so the assertions above read Redis itself, not the client under test. */
    private class Probe(container: GenericContainer<*>) : AutoCloseable {
        private val socket = Socket().apply {
            soTimeout = 2_000
            connect(InetSocketAddress(container.host, container.getMappedPort(REDIS_PORT)), 1_000)
        }
        private val inp = BufferedInputStream(socket.getInputStream())
        private val out = BufferedOutputStream(socket.getOutputStream())

        fun get(key: String): String? = command("GET", key) as? String

        fun pttl(key: String): Long = command("PTTL", key) as? Long ?: -9L

        fun exists(key: String): Long = command("EXISTS", key) as? Long ?: -9L

        /** `SCRIPT EXISTS` answers an integer *array*, so the probe parses every RESP reply kind. */
        fun scriptExists(sha: String): Long =
            (command("SCRIPT", "EXISTS", sha) as? List<*>)?.firstOrNull()?.toString()?.toLong() ?: -9L

        private fun command(vararg args: String): Any? {
            out.write("*${args.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
            for (arg in args) {
                val bytes = arg.toByteArray(StandardCharsets.UTF_8)
                out.write("$${bytes.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
                out.write(bytes)
                out.write("\r\n".toByteArray(StandardCharsets.US_ASCII))
            }
            out.flush()
            return reply()
        }

        private fun reply(): Any? = when (val prefix = inp.read().toChar()) {
            '+' -> readLine()
            ':' -> readLine().toLong()
            '$' -> readLine().toInt().let { len ->
                if (len < 0) {
                    null
                } else {
                    val bytes = inp.readNBytes(len)
                    inp.read()
                    inp.read()
                    String(bytes, StandardCharsets.UTF_8)
                }
            }
            '*' -> readLine().toInt().let { count -> if (count < 0) null else List(count) { reply() } }
            else -> throw IllegalStateException("unexpected RESP prefix '$prefix' from the probe")
        }

        private fun readLine(): String {
            val buf = ByteArrayOutputStream()
            while (true) {
                val b = inp.read()
                if (b < 0 || b == '\r'.code) {
                    if (b == '\r'.code) inp.read()
                    break
                }
                buf.write(b)
            }
            return buf.toString(StandardCharsets.UTF_8)
        }

        override fun close() {
            runCatching { socket.close() }
        }
    }

    private companion object {
        private const val REDIS_PORT = 6379

        /** Same family and tag as `infra/docker/compose.yaml`; started once for the class. */
        @JvmStatic
        val redis: GenericContainer<*> = GenericContainer<Nothing>(
            DockerImageName.parse("redis:7-alpine"),
        ).apply {
            withExposedPorts(REDIS_PORT)
            start()
        }
    }
}

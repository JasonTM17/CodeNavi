package vn.codenavi.app

import jakarta.servlet.FilterChain
import jakarta.servlet.ServletRequest
import jakarta.servlet.ServletResponse
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.CompositeRateLimitBucket
import vn.codenavi.app.config.RedisEndpoint
import vn.codenavi.app.config.RedisRateLimitBucket
import vn.codenavi.app.config.SharedRateLimitBucket
import vn.codenavi.app.config.WriteRateLimitFilter
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * ARCH-03: the Redis primary is a *protocol* client plus one server-side script. These tests use an
 * in-process fake RESP server, so they prove exactly four things and nothing more:
 *
 * 1. the command shape (`EVALSHA <sha1> 1 <key> <deadline-millis>`), the local SHA-1 and the
 *    `(bucketKey, windowStart)` key composition,
 * 2. `NOSCRIPT` costs one `EVAL` and the next decision is back to a single `EVALSHA`,
 * 3. any other error reply, or an unreachable endpoint, never rejects traffic: the decision falls
 *    over to the durable PostgreSQL bucket, and only when that is also gone does the filter's
 *    bounded circuit breaker fail open,
 * 4. the returned count is the decision: `<= limit` flows, `> limit` is the existing `429` +
 *    `Retry-After` contract.
 *
 * The fake answers a fixed *Kotlin* counter, so it cannot prove Lua semantics (atomicity under
 * concurrency, or that `PEXPIREAT` really bounds the key). That is
 * [vn.codenavi.integration.RedisRateLimitBucketIntegrationTest]'s job, against a real Redis 7.
 */
class RedisRateLimitBucketTest {

    private val windowStart = 1_700_000_060L
    private val expiresAt = windowStart + 60
    private val bucketKey = "write:ip:203.0.113.9"

    private fun bucket(port: Int, connectTimeoutMs: Int = 200, readTimeoutMs: Int = 200) =
        RedisRateLimitBucket(
            endpoint = RedisEndpoint("127.0.0.1", port, null, 0),
            connectTimeoutMs = connectTimeoutMs,
            readTimeoutMs = readTimeoutMs,
        )

    private fun hitOnce(bucket: SharedRateLimitBucket, key: String = bucketKey): Int? =
        bucket.hit(key, windowStart, expiresAt)

    /** A second, independent JDK digest of the shipped script text. */
    private fun sha1Of(text: String): String = MessageDigest.getInstance("SHA-1")
        .digest(text.toByteArray(StandardCharsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

    @Test
    fun `evalsha answers a decision in a single round trip with the composed window key`() {
        val fake = FakeRateLimitRespServer(scriptPreloaded = true)
        fake.start()
        try {
            bucket(fake.port).use { limiter ->
                assertThat(hitOnce(limiter)).`as`("first hit in the window").isEqualTo(1)
                assertThat(hitOnce(limiter)).isEqualTo(2)
                assertThat(hitOnce(limiter)).isEqualTo(3)
            }

            // One command per decision: no SCRIPT LOAD, no read-then-write pair to race on.
            assertThat(fake.commands).hasSize(3)
            assertThat(fake.commands.map { it.first() }).containsOnly("EVALSHA")
            val args = fake.commands.first()
            assertThat(args).hasSize(5)
            assertThat(args[1]).`as`("sha1 of the shipped script").isEqualTo(sha1Of(RedisRateLimitBucket.SCRIPT))
            assertThat(args[2]).`as`("exactly one key").isEqualTo("1")
            assertThat(args[3]).isEqualTo("codenavi:ratelimit:v1:$bucketKey|$windowStart")
            assertThat(args[4]).`as`("absolute window deadline in millis").isEqualTo("${expiresAt * 1000L}")
        } finally {
            fake.close()
        }
    }

    @Test
    fun `the local sha1 matches an independent jdk computation of the shipped script`() {
        // A wrong local SHA would silently turn every decision into a NOSCRIPT + EVAL pair instead
        // of one round trip, so this is asserted rather than assumed.
        assertThat(RedisRateLimitBucket.SCRIPT_SHA).isEqualTo(sha1Of(RedisRateLimitBucket.SCRIPT))
    }

    @Test
    fun `noscript costs one eval and the next decision is back to evalsha`() {
        val fake = FakeRateLimitRespServer(scriptPreloaded = false)
        fake.start()
        try {
            bucket(fake.port).use { limiter ->
                assertThat(hitOnce(limiter)).`as`("cold script cache still decides").isEqualTo(1)
                assertThat(hitOnce(limiter)).`as`("warm cache, single round trip").isEqualTo(2)
                assertThat(hitOnce(limiter)).isEqualTo(3)
            }

            assertThat(fake.commands.map { it.first() })
                .`as`("EVALSHA miss, EVAL recovery, EVALSHA afterwards")
                .containsExactly("EVALSHA", "EVAL", "EVALSHA", "EVALSHA")
            assertThat(fake.commands[1][1]).`as`("EVAL carries the shipped script verbatim")
                .isEqualTo(RedisRateLimitBucket.SCRIPT)
            // EVAL compiles the same body, so the locally computed SHA stays valid from then on.
            assertThat(fake.commands[2][1]).isEqualTo(fake.commands[0][1])
        } finally {
            fake.close()
        }
    }

    @Test
    fun `a non noscript error reply is fail over and never retried`() {
        val fake = FakeRateLimitRespServer(scriptPreloaded = true).apply {
            errorReply = "ERR max number of clients reached"
        }
        fake.start()
        try {
            bucket(fake.port).use { limiter ->
                assertThat(hitOnce(limiter)).`as`("an error reply is not a decision").isNull()
            }
            // One attempt, no retry: a possibly-executed INCR must not be replayed.
            assertThat(fake.commands).hasSize(1)
        } finally {
            fake.close()
        }
    }

    @Test
    fun `an unreachable endpoint is fail over instead of a silent allow`() {
        val closedPort = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        bucket(closedPort, connectTimeoutMs = 150, readTimeoutMs = 150).use { limiter ->
            assertThat(hitOnce(limiter)).`as`("no transport, no decision").isNull()
        }
    }

    @Test
    fun `a key that could break the RESP frame or the budget is refused without a round trip`() {
        val fake = FakeRateLimitRespServer(scriptPreloaded = true)
        fake.start()
        try {
            bucket(fake.port).use { limiter ->
                assertThat(limiter.hit("write:ip:1.2.3.4\r\nEVALSHA", windowStart, expiresAt)).isNull()
                assertThat(limiter.hit("write:ip:" + "x".repeat(600), windowStart, expiresAt)).isNull()
            }
            assertThat(fake.commands).isEmpty()
        } finally {
            fake.close()
        }
    }

    @Test
    fun `redis decides while it can and postgresql is never asked`() {
        val redis = CountingBucket(startAt = 5)
        val postgres = CountingBucket()
        val composite = CompositeRateLimitBucket(primary = redis, fallback = postgres)

        assertThat(hitOnce(composite)).isEqualTo(6)
        assertThat(redis.calls.get()).isEqualTo(1)
        assertThat(postgres.calls.get()).`as`("the durable fallback stays idle").isZero()
    }

    @Test
    fun `a redis outage still enforces the shared budget through the postgresql fallback`() {
        val redisDown: SharedRateLimitBucket = SharedRateLimitBucket { _, _, _ -> null }
        val postgres = CountingBucket()
        val composite = CompositeRateLimitBucket(primary = redisDown, fallback = postgres)

        // The fleet budget is still shared: the fallback, not the local guard, is what decides.
        assertThat(hitOnce(composite)).isEqualTo(1)
        assertThat(hitOnce(composite)).isEqualTo(2)
        assertThat(hitOnce(composite)).`as`("third request exceeds the shared limit of 2").isEqualTo(3)
        assertThat(postgres.calls.get()).isEqualTo(3)
    }

    @Test
    fun `a primary that breaks its own fail open contract cannot silence the fallback`() {
        val throwing: SharedRateLimitBucket = SharedRateLimitBucket { _, _, _ ->
            throw IllegalStateException("contract violation")
        }
        val composite = CompositeRateLimitBucket(primary = throwing, fallback = CountingBucket(startAt = 41))
        assertThat(hitOnce(composite)).isEqualTo(42)
    }

    @Test
    fun `when both shared backends are gone the filter fails open and trips its breaker`() {
        val probe = CountingBucket().apply { unavailable = true }
        val composite = CompositeRateLimitBucket(primary = probe, fallback = probe)
        val clock = MutableClock(Instant.parse("2026-12-29T10:00:05Z"))
        val limiter = WriteRateLimitFilter(
            enabled = true,
            maxRequests = 5,
            windowSeconds = 60,
            clock = clock,
            mapper = com.fasterxml.jackson.databind.ObjectMapper(),
            sharedBucket = composite,
        )

        repeat(5) {
            assertThat(fire(limiter).status).`as`("shared budget undecidable: local guard decides").isEqualTo(200)
        }
        // 3 failed decisions trip the bounded breaker; the composite is then skipped per write.
        assertThat(probe.calls.get()).`as`("primary plus fallback attempts before the breaker opened").isEqualTo(6)

        repeat(3) { assertThat(fire(limiter, ip = "203.0.113.10").status).isEqualTo(200) }
        assertThat(probe.calls.get()).isEqualTo(6)

        clock.current = clock.current.plusSeconds(10)
        assertThat(fire(limiter, ip = "203.0.113.11").status).isEqualTo(200)
        assertThat(probe.calls.get()).`as`("one composite probe after the cooldown").isEqualTo(8)
    }

    @Test
    fun `the redis decision keeps the 429 and Retry-After contract across two replicas`() {
        val fake = FakeRateLimitRespServer(scriptPreloaded = true)
        fake.start()
        val second = bucket(fake.port)
        try {
            bucket(fake.port).use { first ->
                val replicaA = filter(primary = first, limit = 2)
                val replicaB = filter(primary = second, limit = 2)

                assertThat(fire(replicaA).status).isEqualTo(200)
                assertThat(fire(replicaA).status).isEqualTo(200)
                // Replica B's local bucket is empty, so only the Redis counter can reject it.
                val rejected = fire(replicaB)
                assertThat(rejected.status).isEqualTo(429)
                assertThat(rejected.getHeader("Retry-After")).isEqualTo("55")
                assertThat(rejected.contentAsString).contains("RATE_LIMITED")
            }
        } finally {
            second.close()
            fake.close()
        }
    }

    private fun filter(primary: SharedRateLimitBucket, limit: Int): WriteRateLimitFilter =
        WriteRateLimitFilter(
            enabled = true,
            maxRequests = limit,
            windowSeconds = 60,
            clock = Clock.fixed(Instant.parse("2026-12-29T10:00:05Z"), ZoneOffset.UTC),
            mapper = com.fasterxml.jackson.databind.ObjectMapper(),
            sharedBucket = CompositeRateLimitBucket(primary = primary, fallback = CountingBucket()),
        )

    private class Chain : FilterChain {
        override fun doFilter(request: ServletRequest?, response: ServletResponse?) = Unit
    }

    private fun fire(
        filter: WriteRateLimitFilter,
        ip: String = "203.0.113.9",
    ): MockHttpServletResponse {
        val response = MockHttpServletResponse()
        filter.doFilter(
            MockHttpServletRequest("POST", "/codenavi/api/v1/submissions").apply { remoteAddr = ip },
            response,
            Chain(),
        )
        return response
    }

    private class MutableClock(var current: Instant) : Clock() {
        override fun instant(): Instant = current
        override fun getZone(): ZoneId = ZoneOffset.UTC
        override fun withZone(zone: ZoneId): Clock = this
        override fun millis(): Long = current.toEpochMilli()
    }

    /** Stands in for a shared counter; `unavailable` models a backend that cannot answer. */
    private class CountingBucket(private val startAt: Int = 0) : SharedRateLimitBucket {
        val calls = AtomicInteger(0)
        var unavailable = false
        private val hits = ConcurrentHashMap<String, AtomicLong>()

        override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? {
            calls.incrementAndGet()
            if (unavailable) return null
            val key = "$bucketKey|$windowStartEpochSec"
            val next = hits.computeIfAbsent(key) { AtomicLong(startAt.toLong()) }.incrementAndGet()
            return next.toInt()
        }
    }

    /**
     * In-process RESP2 server with the exact subset the limiter speaks. It counts hits per key in
     * Kotlin, so it validates the client, not the script.
     */
    private class FakeRateLimitRespServer(
        private val scriptPreloaded: Boolean,
    ) : AutoCloseable {
        private val server = ServerSocket(0, 4, InetAddress.getLoopbackAddress())
        private val running = AtomicBoolean(true)
        private val hits = ConcurrentHashMap<String, Long>()
        private val loadedSha = AtomicBoolean(scriptPreloaded)
        val commands = CopyOnWriteArrayList<List<String>>()
        var errorReply: String? = null
        val port: Int get() = server.localPort

        fun start() {
            Thread({
                while (running.get()) {
                    val client = try {
                        server.accept()
                    } catch (_: Exception) {
                        break
                    }
                    Thread { handleClient(client) }.apply { isDaemon = true }.start()
                }
            }, "fake-rate-limit-resp").apply { isDaemon = true }.start()
        }

        private fun handleClient(client: java.net.Socket) {
            client.use { s ->
                val inp = BufferedInputStream(s.getInputStream())
                val out = BufferedOutputStream(s.getOutputStream())
                while (running.get()) {
                    val cmd = try {
                        readCommand(inp) ?: break
                    } catch (_: Exception) {
                        break
                    }
                    commands.add(cmd)
                    val error = errorReply
                    if (error != null) {
                        writeError(out, error)
                    } else {
                        when (cmd[0].uppercase()) {
                            "EVALSHA" -> if (!loadedSha.get()) {
                                writeError(out, "NOSCRIPT No matching script. Please use EVAL.")
                            } else {
                                writeInt(out, increment(cmd[3]))
                            }
                            // Redis caches whatever body EVAL receives, so later EVALSHA hits.
                            "EVAL" -> {
                                loadedSha.set(true)
                                writeInt(out, increment(cmd[3]))
                            }
                            else -> writeError(out, "ERR unknown command")
                        }
                    }
                }
            }
        }

        private fun increment(key: String): Long =
            hits.compute(key) { _, prev -> (prev ?: 0L) + 1L } ?: 1L

        private fun readCommand(inp: BufferedInputStream): List<String>? {
            val first = inp.read()
            if (first < 0) return null
            if (first.toChar() != '*') return null
            val argc = readLine(inp).toInt()
            val args = ArrayList<String>(argc)
            repeat(argc) {
                val dollar = inp.read()
                if (dollar.toChar() != '$') return null
                val len = readLine(inp).toInt()
                val bytes = inp.readNBytes(len)
                inp.read() // \r
                inp.read() // \n
                args.add(String(bytes, StandardCharsets.UTF_8))
            }
            return args
        }

        private fun readLine(inp: BufferedInputStream): String {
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

        private fun writeError(out: BufferedOutputStream, msg: String) {
            out.write("-$msg\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
        }

        private fun writeInt(out: BufferedOutputStream, v: Long) {
            out.write(":$v\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
        }

        override fun close() {
            running.set(false)
            runCatching { server.close() }
        }
    }
}

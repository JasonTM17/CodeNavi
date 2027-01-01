package vn.codenavi.app.config

import org.slf4j.LoggerFactory
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/**
 * ARCH-03 primary: Redis fleet bucket for [WriteRateLimitFilter].
 *
 * One atomic Lua script per decision: the count increment and the window expiry happen inside the
 * same server-side evaluation, so no pair of replicas can interleave read and write. The client
 * speaks the repo's existing zero-dependency RESP2 dialect (see [RedisCatalogSharedCache]) rather
 * than pulling a Lettuce/spring-data-redis artifact into the build, lockfile and SBOM for a single
 * call site.
 *
 * Window semantics deliberately mirror [PostgresRateLimitBucket] on `platform.rate_limits`:
 * the key is scoped to `(bucketKey, windowStart)` like the table's primary key, `hits` increments
 * by one per allowed request, and the expiry is refreshed to the same window end the PostgreSQL
 * upsert writes into `expires_at`. When the deadline has already passed (clock skew, stale window)
 * Redis drops the key and the next `INCR` restarts at 1 — the exact analogue of the PostgreSQL
 * bucket pruning an expired row and inserting a fresh one.
 *
 * Unavailable Redis: return `null` (fail over, never reject). The composition in
 * [CompositeRateLimitBucket] then asks the durable PostgreSQL bucket, and only if that is also
 * unavailable does [WriteRateLimitFilter]'s bounded circuit breaker open and fail open to the
 * in-memory guard.
 */
class RedisRateLimitBucket(
    private val endpoint: RedisEndpoint,
    private val keyPrefix: String = DEFAULT_KEY_PREFIX,
    private val connectTimeoutMs: Int = 500,
    private val readTimeoutMs: Int = 500,
) : SharedRateLimitBucket, AutoCloseable {
    private val logger = LoggerFactory.getLogger(RedisRateLimitBucket::class.java)
    private val connection = RespConnection(endpoint, connectTimeoutMs, readTimeoutMs)
    private val lastWarnAtMs = AtomicLong(0)

    override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? {
        if (!isSafeBucketKey(bucketKey)) return null
        val redisKey = "$keyPrefix$bucketKey|$windowStartEpochSec"
        // PEXPIREAT takes an absolute deadline in milliseconds, so every replica of the fleet
        // converges on the same window boundary regardless of when each one joined it.
        val expiresAtMillis = (expiresAtEpochSec * 1000L).toString()
        return try {
            increment(redisKey, expiresAtMillis)
        } catch (ex: Exception) {
            recordFailure(ex)
            null
        }
    }

    private fun increment(redisKey: String, expiresAtMillis: String): Int? = try {
        count(connection.command("EVALSHA", SCRIPT_SHA, "1", redisKey, expiresAtMillis))
    } catch (ex: RespErrorException) {
        if (!ex.isNoScript) throw ex
        // A restarted, replicated or `SCRIPT FLUSH`ed Redis no longer holds the body. `EVAL`
        // compiles the identical script (same SHA-1), so this costs one extra round trip only
        // until the cache is warm and every later decision is a single `EVALSHA`.
        count(connection.command("EVAL", SCRIPT, "1", redisKey, expiresAtMillis))
    }

    private fun count(reply: Any?): Int? {
        val hits = reply as? Long ?: return null
        return if (hits > Int.MAX_VALUE) Int.MAX_VALUE else hits.toInt()
    }

    override fun close() {
        connection.close()
    }

    private fun recordFailure(ex: Exception) {
        val now = System.currentTimeMillis()
        val prev = lastWarnAtMs.get()
        if (now - prev >= WARN_COOLDOWN_MS && lastWarnAtMs.compareAndSet(prev, now)) {
            // C27: log only the exception class, never a message that can carry keys or credentials.
            logger.warn("Redis rate-limit bucket failed over to the PostgreSQL bucket: {}", ex.javaClass.simpleName)
        }
    }

    companion object {
        const val DEFAULT_KEY_PREFIX = "codenavi:ratelimit:v1:"
        private const val WARN_COOLDOWN_MS = 10_000L
        private const val MAX_BUCKET_KEY_LENGTH = 512

        /**
         * Fixed-window counter, matching the `platform.rate_limits` upsert rather than the slotted
         * sliding window the phase-02 note names: the shared budget must stay identical whichever
         * backend answers, and the PostgreSQL bucket the filter already ships is a fixed window.
         *
         * `PEXPIREAT` is refreshed on every hit for the same reason the PostgreSQL upsert writes
         * `expires_at = EXCLUDED.expires_at` on every hit: the deadline is a pure function of the
         * window, so refreshing it is idempotent and it self-heals a key that somehow lost its TTL.
         * Without it, one budgeted key per `(bucketKey, windowStart)` would accumulate forever.
         */
        val SCRIPT: String = """
            local hits = redis.call('INCR', KEYS[1])
            redis.call('PEXPIREAT', KEYS[1], ARGV[1])
            return hits
        """.trimIndent()

        /** Local SHA-1 so the hot path needs no `SCRIPT LOAD` round trip at startup. */
        val SCRIPT_SHA: String = MessageDigest.getInstance("SHA-1")
            .digest(SCRIPT.toByteArray(StandardCharsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte) }

        /** Same key hygiene as the catalog L2 cache: no CR/LF/NUL may reach the RESP encoder. */
        internal fun isSafeBucketKey(key: String): Boolean =
            key.isNotEmpty() &&
                key.length <= MAX_BUCKET_KEY_LENGTH &&
                key.none { it == '\r' || it == '\n' || it == '\u0000' }
    }
}

/**
 * ARCH-03 composition: Redis is the primary shared decision, PostgreSQL stays the durable
 * cross-replica fallback, and the filter keeps its in-memory guard as the last line.
 *
 * `hit` returns `null` only when both shared backends decline to answer, which is what opens the
 * filter's bounded circuit breaker and fails open. A Redis outage therefore does not reject
 * traffic and does not cost the fleet its shared budget: PostgreSQL simply answers instead.
 */
class CompositeRateLimitBucket(
    private val primary: SharedRateLimitBucket,
    private val fallback: SharedRateLimitBucket,
) : SharedRateLimitBucket, AutoCloseable {

    override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? {
        val primaryHits = try {
            primary.hit(bucketKey, windowStartEpochSec, expiresAtEpochSec)
        } catch (_: RuntimeException) {
            // Defence in depth: a primary that breaks its own fail-open contract must not be able
            // to silence the durable fallback.
            null
        }
        if (primaryHits != null) return primaryHits
        return try {
            fallback.hit(bucketKey, windowStartEpochSec, expiresAtEpochSec)
        } catch (_: RuntimeException) {
            null
        }
    }

    /** Spring infers `close` as the destroy method for this bean, releasing the Redis socket. */
    override fun close() {
        (primary as? AutoCloseable)?.let { runCatching { it.close() } }
    }
}

/** RESP error reply (`-...`): a protocol-level refusal, never a transport failure. */
internal class RespErrorException(message: String) : RuntimeException(message) {
    val isNoScript: Boolean get() = message?.startsWith("NOSCRIPT") == true
}

/**
 * Minimal RESP2 command channel for the rate-limit bucket, following the repo's hand-rolled
 * client (`RedisCatalogSharedCache`): one socket guarded by a monitor, AUTH/SELECT on connect,
 * and every reply kind the limiter needs.
 *
 * It deliberately does **not** retry a broken connection the way the cache client does. An `INCR`
 * that may already have executed is not idempotent, so a lost reply must fall over to the durable
 * PostgreSQL bucket instead of risking a phantom increment; the socket is dropped so the next
 * request reconnects cleanly.
 */
internal class RespConnection(
    private val endpoint: RedisEndpoint,
    private val connectTimeoutMs: Int,
    private val readTimeoutMs: Int,
) : AutoCloseable {
    private val lock = Any()

    private var socket: Socket? = null
    private var input: BufferedInputStream? = null
    private var output: BufferedOutputStream? = null

    fun command(vararg args: String): Any? = synchronized(lock) {
        try {
            commandLocked(*args)
        } catch (ex: IOException) {
            closeLocked()
            throw ex
        }
    }

    override fun close() {
        synchronized(lock) { closeLocked() }
    }

    private fun commandLocked(vararg args: String): Any? {
        ensureConnectedLocked()
        val out = output ?: throw IOException("Redis output stream unavailable")
        val inp = input ?: throw IOException("Redis input stream unavailable")
        writeCommand(out, args)
        return readReply(inp)
    }

    private fun ensureConnectedLocked() {
        val current = socket
        if (current != null && !current.isClosed && current.isConnected) return
        closeLocked()
        val s = Socket()
        s.tcpNoDelay = true
        s.soTimeout = readTimeoutMs
        s.connect(InetSocketAddress(endpoint.host, endpoint.port), connectTimeoutMs)
        val inp = BufferedInputStream(s.getInputStream())
        val out = BufferedOutputStream(s.getOutputStream())
        socket = s
        input = inp
        output = out
        if (!endpoint.password.isNullOrEmpty()) {
            writeCommand(out, arrayOf("AUTH", endpoint.password))
            readReply(inp)
        }
        if (endpoint.database != 0) {
            writeCommand(out, arrayOf("SELECT", endpoint.database.toString()))
            readReply(inp)
        }
    }

    private fun closeLocked() {
        runCatching { socket?.close() }
        socket = null
        input = null
        output = null
    }

    private fun writeCommand(out: BufferedOutputStream, args: Array<out String>) {
        out.write("*${args.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
        for (arg in args) {
            val bytes = arg.toByteArray(StandardCharsets.UTF_8)
            out.write("$${bytes.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.write(bytes)
            out.write(CRLF)
        }
        out.flush()
    }

    private fun readReply(inp: BufferedInputStream): Any? {
        val prefix = inp.read()
        if (prefix < 0) throw IOException("Unexpected EOF from Redis")
        return when (prefix.toChar()) {
            '+' -> readLine(inp)
            '-' -> throw RespErrorException(readLine(inp))
            ':' -> readLine(inp).toLong()
            '$' -> {
                val len = readLine(inp).toInt()
                if (len < 0) {
                    null
                } else {
                    if (len > MAX_BULK_BYTES) throw IOException("Redis bulk string exceeds $MAX_BULK_BYTES bytes")
                    val bytes = inp.readNBytes(len)
                    if (bytes.size != len) throw IOException("Truncated Redis bulk string")
                    val cr = inp.read()
                    val lf = inp.read()
                    if (cr != '\r'.code || lf != '\n'.code) throw IOException("Malformed Redis bulk terminator")
                    String(bytes, StandardCharsets.UTF_8)
                }
            }
            '*' -> {
                val count = readLine(inp).toInt()
                if (count < 0) {
                    null
                } else {
                    if (count > MAX_ARRAY_ITEMS) throw IOException("Redis array exceeds $MAX_ARRAY_ITEMS items")
                    List(count) { readReply(inp) }
                }
            }
            else -> throw IOException("Unsupported RESP prefix: ${prefix.toChar()}")
        }
    }

    private fun readLine(inp: BufferedInputStream): String {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = inp.read()
            if (b < 0) throw IOException("Unexpected EOF reading RESP line")
            if (buf.size() >= MAX_LINE_BYTES) throw IOException("Redis RESP line exceeds $MAX_LINE_BYTES bytes")
            if (b == '\r'.code) {
                val next = inp.read()
                if (next == '\n'.code) break
                buf.write(b)
                if (next >= 0) buf.write(next) else break
            } else {
                buf.write(b)
            }
        }
        return buf.toString(StandardCharsets.UTF_8)
    }

    private companion object {
        private const val MAX_LINE_BYTES = 64 * 1024
        private const val MAX_BULK_BYTES = 8 * 1024 * 1024
        private const val MAX_ARRAY_ITEMS = 10_000
        private val CRLF = byteArrayOf('\r'.code.toByte(), '\n'.code.toByte())
    }
}

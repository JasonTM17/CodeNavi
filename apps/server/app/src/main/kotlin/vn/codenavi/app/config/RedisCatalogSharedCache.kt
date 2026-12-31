package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import org.slf4j.LoggerFactory
import vn.codenavi.catalog.api.CatalogSharedCachePort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.PublicProblemRevision
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.atomic.AtomicLong

data class RedisCacheStats(
    val hits: Long,
    val misses: Long,
    val writes: Long,
    val invalidations: Long,
    val errors: Long,
)

data class RedisEndpoint(
    val host: String,
    val port: Int,
    val password: String?,
    val database: Int,
) {
    companion object {
        fun parse(rawUrl: String): RedisEndpoint {
            val uri = URI(rawUrl.trim())
            require(uri.scheme == "redis") { "Only redis:// scheme is supported for CODENAVI_REDIS_URL" }
            val host = uri.host?.takeIf { it.isNotBlank() && '\r' !in it && '\n' !in it }
                ?: throw IllegalArgumentException("Missing or invalid host in CODENAVI_REDIS_URL")
            val port = if (uri.port > 0) uri.port else 6379
            val rawPass = uri.rawUserInfo
                ?.substringAfter(':', missingDelimiterValue = "")
                ?.takeIf { it.isNotEmpty() }
            val password = rawPass?.let { java.net.URLDecoder.decode(it, StandardCharsets.UTF_8) }
                ?.also { require('\r' !in it && '\n' !in it) { "Invalid characters in Redis password" } }
            val dbSegment = uri.path?.trim('/')?.takeIf { it.isNotEmpty() }
            val database = dbSegment?.toIntOrNull()
                ?.takeIf { it >= 0 }
                ?: if (dbSegment == null) 0 else throw IllegalArgumentException("Invalid Redis DB index: $dbSegment")
            return RedisEndpoint(host, port, password, database)
        }
    }
}

/**
 * Zero-dependency RESP2 Redis 7 L2 shared cache implementing [CatalogSharedCachePort].
 *
 * Strictly non-authoritative (ADR 0019): every I/O or protocol error fails open so
 * callers fall back cleanly to L1 [vn.codenavi.catalog.service.BoundedSingleFlightCache]
 * and authoritative PostgreSQL 17. Uses bounded `SCAN` + `DEL` (never `KEYS *`).
 */
class RedisCatalogSharedCache(
    private val endpoint: RedisEndpoint,
    private val objectMapper: ObjectMapper,
    private val keyPrefix: String = DEFAULT_KEY_PREFIX,
    private val detailTtl: Duration = Duration.ofSeconds(300),
    private val revisionTtl: Duration = Duration.ofHours(6),
    private val connectTimeoutMs: Int = 500,
    private val readTimeoutMs: Int = 500,
) : CatalogSharedCachePort, AutoCloseable {
    private val log = LoggerFactory.getLogger(javaClass)
    private val lock = Any()
    private val hits = AtomicLong(0)
    private val misses = AtomicLong(0)
    private val writes = AtomicLong(0)
    private val invalidations = AtomicLong(0)
    private val errors = AtomicLong(0)
    private val lastWarnAtMs = AtomicLong(0)

    private var socket: Socket? = null
    private var input: BufferedInputStream? = null
    private var output: BufferedOutputStream? = null

    fun stats(): RedisCacheStats = RedisCacheStats(
        hits = hits.get(),
        misses = misses.get(),
        writes = writes.get(),
        invalidations = invalidations.get(),
        errors = errors.get(),
    )

    fun ping(): Boolean = try {
        val reply = executeCommand("PING")
        reply == "PONG"
    } catch (ex: Exception) {
        recordError("PING", ex)
        false
    }

    override fun getDetail(key: String): PublicProblemDetail? {
        if (!isSafeCacheKey(key)) return null
        return readJson(detailKey(key), PublicProblemDetail::class.java)
    }

    override fun putDetail(key: String, value: PublicProblemDetail) {
        if (!isSafeCacheKey(key)) return
        writeJson(detailKey(key), value, detailTtl)
    }

    override fun getRevision(key: String): PublicProblemRevision? {
        if (!isSafeCacheKey(key)) return null
        return readJson(revisionKey(key), PublicProblemRevision::class.java)
    }

    override fun putRevision(key: String, value: PublicProblemRevision) {
        if (!isSafeCacheKey(key)) return
        writeJson(revisionKey(key), value, revisionTtl)
    }

    private fun isSafeCacheKey(key: String): Boolean =
        key.isNotEmpty() && key.length <= 512 && key.none { it == '\r' || it == '\n' || it == '\u0000' }

    override fun invalidate(domainId: String, docId: Int?) {
        val escapedDomain = escapeGlob(domainId)
        val patterns = if (docId == null) {
            listOf("${keyPrefix}detail:$escapedDomain|*", "${keyPrefix}rev:$escapedDomain|*")
        } else {
            listOf("${keyPrefix}detail:$escapedDomain|*|$docId", "${keyPrefix}rev:$escapedDomain|$docId|*")
        }
        try {
            var deleted = 0L
            for (pattern in patterns) {
                deleted += scanAndDelete(pattern)
            }
            if (deleted > 0L) {
                invalidations.addAndGet(deleted)
            }
        } catch (ex: Exception) {
            recordError("INVALIDATE", ex)
        }
    }

    override fun close() {
        synchronized(lock) {
            closeLocked()
        }
    }

    private fun detailKey(key: String): String = "${keyPrefix}detail:$key"

    private fun revisionKey(key: String): String = "${keyPrefix}rev:$key"

    private fun <T> readJson(redisKey: String, type: Class<T>): T? = try {
        val raw = executeCommand("GET", redisKey) as? String
        if (raw == null) {
            misses.incrementAndGet()
            null
        } else {
            val decoded = objectMapper.readValue(raw, type)
            hits.incrementAndGet()
            decoded
        }
    } catch (ex: Exception) {
        recordError("GET", ex)
        null
    }

    private fun writeJson(redisKey: String, value: Any, ttl: Duration) {
        val ttlSeconds = ttl.seconds.coerceAtLeast(1L).toString()
        try {
            val json = objectMapper.writeValueAsString(value)
            executeCommand("SET", redisKey, json, "EX", ttlSeconds)
            writes.incrementAndGet()
        } catch (ex: Exception) {
            recordError("SET", ex)
        }
    }

    private fun scanAndDelete(pattern: String): Long = synchronized(lock) {
        var cursor = "0"
        var deleted = 0L
        var iterations = 0
        do {
            val reply = executeCommandLocked("SCAN", cursor, "MATCH", pattern, "COUNT", "200")
            val list = reply as? List<*> ?: break
            if (list.size < 2) break
            cursor = list[0]?.toString() ?: "0"
            val keys = (list[1] as? List<*>)?.mapNotNull { it?.toString() }.orEmpty()
            if (keys.isNotEmpty()) {
                val removed = executeCommandLocked("DEL", *keys.toTypedArray()) as? Long ?: 0L
                deleted += removed
            }
            iterations += 1
        } while (cursor != "0" && iterations < MAX_SCAN_ITERATIONS)
        deleted
    }

    private fun executeCommand(vararg args: String): Any? = synchronized(lock) {
        try {
            executeCommandLocked(*args)
        } catch (first: IOException) {
            closeLocked()
            executeCommandLocked(*args)
        }
    }

    private fun executeCommandLocked(vararg args: String): Any? {
        ensureConnectedLocked()
        val out = output ?: throw IOException("Redis output stream unavailable")
        val inp = input ?: throw IOException("Redis input stream unavailable")
        writeRespCommand(out, args)
        return readResp(inp)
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
            writeRespCommand(out, arrayOf("AUTH", endpoint.password))
            readResp(inp)
        }
        if (endpoint.database != 0) {
            writeRespCommand(out, arrayOf("SELECT", endpoint.database.toString()))
            readResp(inp)
        }
    }

    private fun closeLocked() {
        runCatching { socket?.close() }
        socket = null
        input = null
        output = null
    }

    private fun recordError(op: String, ex: Exception) {
        errors.incrementAndGet()
        val now = System.currentTimeMillis()
        val prev = lastWarnAtMs.get()
        if (now - prev >= WARN_COOLDOWN_MS && lastWarnAtMs.compareAndSet(prev, now)) {
            // C27: log only the exception class, never raw messages that can include payloads/credentials.
            log.warn("Redis L2 cache {} failed open (falling back to PostgreSQL 17): {}", op, ex.javaClass.simpleName)
        }
    }

    private fun writeRespCommand(out: BufferedOutputStream, args: Array<out String>) {
        val header = "*${args.size}\r\n".toByteArray(StandardCharsets.US_ASCII)
        out.write(header)
        for (arg in args) {
            val bytes = arg.toByteArray(StandardCharsets.UTF_8)
            out.write("$${bytes.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.write(bytes)
            out.write(CRLF)
        }
        out.flush()
    }

    private fun readResp(inp: BufferedInputStream): Any? {
        val prefix = inp.read()
        if (prefix < 0) throw IOException("Unexpected EOF from Redis")
        return when (prefix.toChar()) {
            '+' -> readLine(inp)
            '-' -> throw IOException("Redis error: ${readLine(inp)}")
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
                    List(count) { readResp(inp) }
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

    companion object {
        const val DEFAULT_KEY_PREFIX = "codenavi:catalog:v1:"
        private const val WARN_COOLDOWN_MS = 10_000L
        private const val MAX_SCAN_ITERATIONS = 500
        private const val MAX_LINE_BYTES = 64 * 1024
        private const val MAX_BULK_BYTES = 8 * 1024 * 1024
        private const val MAX_ARRAY_ITEMS = 10_000
        private val CRLF = byteArrayOf('\r'.code.toByte(), '\n'.code.toByte())

        fun escapeGlob(raw: String): String = buildString(raw.length) {
            for (ch in raw) {
                when (ch) {
                    '\\', '*', '?', '[', ']' -> {
                        append('\\')
                        append(ch)
                    }
                    else -> append(ch)
                }
            }
        }
    }
}

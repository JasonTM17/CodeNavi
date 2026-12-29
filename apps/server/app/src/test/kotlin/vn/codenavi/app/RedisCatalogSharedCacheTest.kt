package vn.codenavi.app

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import vn.codenavi.app.config.RedisCatalogSharedCache
import vn.codenavi.app.config.RedisEndpoint
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.PublicProblemRevision
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

class RedisCatalogSharedCacheTest {
    private val mapper: ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    private fun sampleDetail(docId: Int = 101, revisionId: UUID = UUID.randomUUID()): PublicProblemDetail =
        PublicProblemDetail(
            docId = docId,
            slug = "two-sum",
            pillar = "algorithms",
            mode = "stdin_stdout",
            difficulty = "easy",
            title = "Two Sum",
            tags = listOf("array", "hash"),
            activeRevisionId = revisionId,
        )

    private fun sampleRevision(docId: Int = 101, revisionId: UUID = UUID.randomUUID()): PublicProblemRevision =
        PublicProblemRevision(
            docId = docId,
            revisionId = revisionId,
            contentDigest = "sha256:0123456789abcdef",
            status = "published",
            title = "Two Sum",
            mode = "stdin_stdout",
            difficulty = "easy",
            tags = listOf("array"),
            runtimes = listOf("python3", "java"),
            statement = "Return indices",
            constraints = "1 <= n <= 10^5",
            samples = listOf(mapOf("input" to "2 7", "output" to "0 1")),
            starterCode = mapOf("python3" to "def solve():\n    pass\n"),
            limits = mapOf("timeMs" to 1000, "memoryMiB" to 256),
            algorithm = null,
            sqlSchema = null,
            systemDesign = null,
            designPattern = null,
        )

    @Test
    fun `parses redis URI with optional password and db index`() {
        val basic = RedisEndpoint.parse("redis://127.0.0.1:6379")
        assertEquals("127.0.0.1", basic.host)
        assertEquals(6379, basic.port)
        assertNull(basic.password)
        assertEquals(0, basic.database)

        val full = RedisEndpoint.parse("redis://:s3cr3t@redis-cache:6380/2")
        assertEquals("redis-cache", full.host)
        assertEquals(6380, full.port)
        assertEquals("s3cr3t", full.password)
        assertEquals(2, full.database)
    }

    @Test
    fun `detail and revision round-trip with hits, misses, auth, and select`() {
        val fake = FakeRespServer(expectedPassword = "pw", expectedDb = 1)
        fake.start()
        try {
            val cache = RedisCatalogSharedCache(
                endpoint = RedisEndpoint("127.0.0.1", fake.port, "pw", 1),
                objectMapper = mapper,
                detailTtl = Duration.ofSeconds(120),
                revisionTtl = Duration.ofSeconds(600),
            )
            cache.use {
                assertTrue(it.ping())
                assertNull(it.getDetail("default|public|101"))

                val revId = UUID.randomUUID()
                val detail = sampleDetail(101, revId)
                val rev = sampleRevision(101, revId)
                it.putDetail("default|public|101", detail)
                it.putRevision("default|101|$revId", rev)

                assertEquals(detail, it.getDetail("default|public|101"))
                assertEquals(rev, it.getRevision("default|101|$revId"))

                val stats = it.stats()
                assertEquals(2L, stats.hits)
                assertEquals(1L, stats.misses)
                assertEquals(2L, stats.writes)
                assertEquals(0L, stats.errors)
            }
        } finally {
            fake.close()
        }
    }

    @Test
    fun `invalidate uses SCAN and DEL without KEYS command and keeps other docs`() {
        val fake = FakeRespServer()
        fake.start()
        try {
            val cache = RedisCatalogSharedCache(
                endpoint = RedisEndpoint("127.0.0.1", fake.port, null, 0),
                objectMapper = mapper,
            )
            cache.use {
                val r1 = UUID.randomUUID()
                val r2 = UUID.randomUUID()
                it.putDetail("default|public|101", sampleDetail(101, r1))
                it.putDetail("default|public|202", sampleDetail(202, r2))
                it.putRevision("default|101|$r1", sampleRevision(101, r1))
                it.putRevision("default|202|$r2", sampleRevision(202, r2))

                it.invalidate("default", 101)

                assertNull(it.getDetail("default|public|101"))
                assertNull(it.getRevision("default|101|$r1"))
                assertEquals(202, it.getDetail("default|public|202")?.docId)
                assertEquals(202, it.getRevision("default|202|$r2")?.docId)
                assertFalse(fake.commands.contains("KEYS"))
                assertTrue(fake.commands.contains("SCAN"))
                assertTrue(fake.commands.contains("DEL"))
                assertEquals(2L, it.stats().invalidations)
            }
        } finally {
            fake.close()
        }
    }

    @Test
    fun `fails open when Redis endpoint is unreachable`() {
        val closedPort = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        val cache = RedisCatalogSharedCache(
            endpoint = RedisEndpoint("127.0.0.1", closedPort, null, 0),
            objectMapper = mapper,
            connectTimeoutMs = 150,
            readTimeoutMs = 150,
        )
        cache.use {
            assertFalse(it.ping())
            assertNull(it.getDetail("default|public|101"))
            it.putDetail("default|public|101", sampleDetail(101))
            it.invalidate("default", 101)
            assertTrue(it.stats().errors >= 4L)
        }
    }

    @Test
    fun `escapes glob metacharacters in domainId`() {
        assertEquals("dom\\*\\?\\[a\\]\\\\1", RedisCatalogSharedCache.escapeGlob("dom*?[a]\\1"))
    }

    private class FakeRespServer(
        private val expectedPassword: String? = null,
        private val expectedDb: Int = 0,
    ) : AutoCloseable {
        private val server = ServerSocket(0, 4, InetAddress.getLoopbackAddress())
        private val running = AtomicBoolean(true)
        private val store = ConcurrentHashMap<String, String>()
        val commands = CopyOnWriteArrayList<String>()
        val port: Int get() = server.localPort
        private lateinit var acceptThread: Thread

        fun start() {
            acceptThread = Thread({
                while (running.get()) {
                    val client = try {
                        server.accept()
                    } catch (_: Exception) {
                        break
                    }
                    Thread { handleClient(client) }.apply { isDaemon = true }.start()
                }
            }, "fake-resp-server").apply { isDaemon = true }
            acceptThread.start()
        }

        private fun handleClient(client: java.net.Socket) {
            client.use { s ->
                val inp = BufferedInputStream(s.getInputStream())
                val out = BufferedOutputStream(s.getOutputStream())
                var authed = expectedPassword == null
                var selectedDb = 0
                while (running.get()) {
                    val cmd = try {
                        readCommand(inp) ?: break
                    } catch (_: Exception) {
                        break
                    }
                    val op = cmd[0].uppercase()
                    commands.add(op)
                    when (op) {
                        "AUTH" -> {
                            if (cmd.getOrNull(1) == expectedPassword) {
                                authed = true
                                writeSimple(out, "OK")
                            } else {
                                writeError(out, "ERR invalid password")
                            }
                        }
                        "SELECT" -> {
                            selectedDb = cmd.getOrNull(1)?.toIntOrNull() ?: -1
                            if (authed && selectedDb == expectedDb) {
                                writeSimple(out, "OK")
                            } else {
                                writeError(out, "ERR invalid db")
                            }
                        }
                        "PING" -> if (authed) writeSimple(out, "PONG") else writeError(out, "NOAUTH")
                        "GET" -> if (!authed) writeError(out, "NOAUTH") else writeBulk(out, store[cmd[1]])
                        "SET" -> if (!authed) writeError(out, "NOAUTH") else {
                            store[cmd[1]] = cmd[2]
                            writeSimple(out, "OK")
                        }
                        "DEL" -> if (!authed) writeError(out, "NOAUTH") else {
                            var removed = 0L
                            for (k in cmd.drop(1)) if (store.remove(k) != null) removed += 1L
                            writeInt(out, removed)
                        }
                        "SCAN" -> if (!authed) writeError(out, "NOAUTH") else {
                            val matchIdx = cmd.indexOf("MATCH")
                            val pattern = if (matchIdx >= 0) cmd.getOrNull(matchIdx + 1) ?: "*" else "*"
                            val regex = globToRegex(pattern)
                            val matched = store.keys.filter { regex.matches(it) }.sorted()
                            out.write("*2\r\n".toByteArray(StandardCharsets.US_ASCII))
                            writeBulkRaw(out, "0")
                            out.write("*${matched.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
                            for (k in matched) writeBulkRaw(out, k)
                            out.flush()
                        }
                        else -> writeError(out, "ERR unknown command")
                    }
                }
            }
        }

        private fun globToRegex(glob: String): Regex {
            val sb = StringBuilder("^")
            var i = 0
            while (i < glob.length) {
                val c = glob[i]
                when {
                    c == '\\' && i + 1 < glob.length -> {
                        sb.append(Regex.escape(glob[i + 1].toString()))
                        i += 1
                    }
                    c == '*' -> sb.append(".*")
                    c == '?' -> sb.append('.')
                    else -> sb.append(Regex.escape(c.toString()))
                }
                i += 1
            }
            sb.append('$')
            return Regex(sb.toString())
        }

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

        private fun writeSimple(out: BufferedOutputStream, msg: String) {
            out.write("+$msg\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
        }

        private fun writeError(out: BufferedOutputStream, msg: String) {
            out.write("-$msg\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
        }

        private fun writeInt(out: BufferedOutputStream, v: Long) {
            out.write(":$v\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.flush()
        }

        private fun writeBulk(out: BufferedOutputStream, value: String?) {
            if (value == null) {
                out.write("$-1\r\n".toByteArray(StandardCharsets.US_ASCII))
                out.flush()
            } else {
                writeBulkRaw(out, value)
                out.flush()
            }
        }

        private fun writeBulkRaw(out: BufferedOutputStream, value: String) {
            val bytes = value.toByteArray(StandardCharsets.UTF_8)
            out.write("$${bytes.size}\r\n".toByteArray(StandardCharsets.US_ASCII))
            out.write(bytes)
            out.write("\r\n".toByteArray(StandardCharsets.US_ASCII))
        }

        override fun close() {
            running.set(false)
            runCatching { server.close() }
        }
    }
}

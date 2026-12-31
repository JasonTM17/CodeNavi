package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import org.postgresql.PGConnection
import org.slf4j.LoggerFactory
import org.springframework.context.SmartLifecycle
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.service.CatalogService
import java.sql.DriverManager
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Cross-instance L1 cache invalidation over PostgreSQL LISTEN/NOTIFY.
 * Uses a dedicated unpooled direct PostgreSQL JDBC connection outside HikariCP and
 * outside PgBouncer transaction pooling (:6432) so session-scoped LISTEN state
 * stays reliable and never consumes hot API pool slots.
 */
class CatalogCacheInvalidationBus(
    private val jdbc: JdbcClient,
    private val catalogService: CatalogService,
    private val objectMapper: ObjectMapper,
    private val pgUrl: String,
    private val pgUser: String,
    private val pgPassword: String,
    private val channel: String = DEFAULT_CHANNEL,
    private val enabled: Boolean = false,
    private val reconnectDelayMs: Long = 1000L,
) : SmartLifecycle {
    private val log = LoggerFactory.getLogger(javaClass)
    private val running = AtomicBoolean(false)
    private val connected = AtomicBoolean(false)
    @Volatile
    private var worker: Thread? = null

    init {
        require(CHANNEL_PATTERN.matches(channel)) { "Invalid PostgreSQL NOTIFY channel name" }
        if (enabled) {
            require(!isPgBouncerPortUrl(pgUrl)) {
                "LISTEN/NOTIFY requires a direct PostgreSQL URL (cannot use PgBouncer port :$PGBOUNCER_PORT)"
            }
        }
    }

    /** Publishes a fail-open invalidation event for all subscribed Spring instances. */
    fun publish(domainId: String, docId: Int?) {
        val payload = objectMapper.writeValueAsString(
            buildMap {
                put("domainId", domainId)
                if (docId != null) put("docId", docId)
            },
        )
        try {
            jdbc.sql("SELECT pg_notify(:channel, :payload)")
                .param("channel", channel)
                .param("payload", payload)
                .query(String::class.java)
                .optional()
        } catch (ex: Exception) {
            log.warn("pg_notify cache invalidation failed channel={} domain={} docId={}", channel, domainId, docId, ex)
        }
    }

    fun isConnected(): Boolean = connected.get()

    override fun start() {
        if (!enabled || !running.compareAndSet(false, true)) return
        require(!isPgBouncerPortUrl(pgUrl)) {
            "LISTEN/NOTIFY requires a direct PostgreSQL URL (cannot use PgBouncer port :$PGBOUNCER_PORT)"
        }
        val thread = Thread(::listenLoop, "codenavi-pg-notify-listener").apply {
            isDaemon = true
        }
        worker = thread
        thread.start()
    }

    override fun stop() {
        if (!running.compareAndSet(true, false)) return
        worker?.interrupt()
        worker?.join(2000)
        worker = null
        connected.set(false)
    }

    override fun isRunning(): Boolean = running.get()

    override fun isAutoStartup(): Boolean = enabled

    private fun listenLoop() {
        var backoffMs = reconnectDelayMs.coerceAtLeast(100L)
        while (running.get() && !Thread.currentThread().isInterrupted) {
            try {
                DriverManager.getConnection(pgUrl, pgUser, pgPassword).use { conn ->
                    conn.autoCommit = true
                    conn.createStatement().use { stmt ->
                        stmt.execute("LISTEN $channel")
                    }
                    val pgConn = conn.unwrap(PGConnection::class.java)
                    connected.set(true)
                    backoffMs = reconnectDelayMs.coerceAtLeast(100L)
                    while (running.get() && !Thread.currentThread().isInterrupted && !conn.isClosed) {
                        val notifications = pgConn.getNotifications(500) ?: emptyArray()
                        for (notification in notifications) {
                            handlePayload(notification.parameter)
                        }
                    }
                }
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } catch (ex: Exception) {
                connected.set(false)
                if (running.get()) {
                    log.warn("LISTEN {} disconnected; reconnecting in {}ms", channel, backoffMs, ex)
                    try {
                        Thread.sleep(backoffMs)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                    }
                    backoffMs = (backoffMs * 2).coerceAtMost(MAX_BACKOFF_MS)
                }
            } finally {
                connected.set(false)
            }
        }
    }

    internal fun handlePayload(raw: String?) {
        if (raw.isNullOrBlank()) return
        try {
            val node = objectMapper.readTree(raw)
            val domainId = node.path("domainId").takeIf { it.isTextual }?.asText()?.takeIf { it.isNotBlank() } ?: return
            val docId = node.path("docId").takeIf { it.isIntegralNumber }?.asInt()
            // A22: the publishing instance already purged the shared (Redis) entry; a NOTIFY fan-out
            // only clears this instance's L1, so one publication is one Redis SCAN, not N.
            catalogService.invalidateLocalDetailCache(domainId, docId)
        } catch (ex: Exception) {
            log.warn("Ignoring malformed cache invalidation notification payload", ex)
        }
    }

    companion object {
        const val DEFAULT_CHANNEL = "codenavi_cache_invalidate"
        private const val PGBOUNCER_PORT = 6432
        private const val DIRECT_PG_PORT = 5432
        private const val MAX_BACKOFF_MS = 10_000L
        private val CHANNEL_PATTERN = Regex("^[a-z_][a-z0-9_]{0,62}$")
        private val PGBOUNCER_PORT_REGEX = Regex(""":$PGBOUNCER_PORT(?=[/?#]|$)""")

        fun isPgBouncerPortUrl(url: String): Boolean =
            PGBOUNCER_PORT_REGEX.containsMatchIn(url.trim())

        fun resolveDirectPgUrl(explicitDirectUrl: String, fallbackPgUrl: String): String {
            val trimmedDirect = explicitDirectUrl.trim()
            if (trimmedDirect.isNotEmpty()) return trimmedDirect
            val trimmedFallback = fallbackPgUrl.trim()
            return PGBOUNCER_PORT_REGEX.replace(trimmedFallback, ":$DIRECT_PG_PORT")
        }
    }
}

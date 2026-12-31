package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import io.micrometer.core.instrument.Counter
import io.micrometer.core.instrument.Gauge
import io.micrometer.core.instrument.MeterRegistry
import org.postgresql.PGConnection
import org.slf4j.LoggerFactory
import org.springframework.boot.actuate.health.Health
import org.springframework.boot.actuate.health.Status
import org.springframework.context.SmartLifecycle
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.service.CatalogService
import java.sql.Connection
import java.sql.DriverManager
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Cross-instance L1 cache invalidation over PostgreSQL LISTEN/NOTIFY.
 * Uses a dedicated unpooled direct PostgreSQL JDBC connection outside HikariCP and
 * outside PgBouncer transaction pooling (:6432) so session-scoped LISTEN state
 * stays reliable and never consumes hot API pool slots.
 *
 * PROF-02 observability & recovery contract:
 *  * a NOTIFY delivered while the listener is disconnected is lost forever, so every
 *    successful *re*-connection flushes the whole local L1 tier once before the first
 *    notification is read — otherwise a stale detail/revision survives until TTL expiry;
 *  * `codenavi_cache_listener_connected` / `codenavi_cache_listener_reconnects` /
 *    `codenavi_cache_listener_notifications` expose the listener state to Actuator and
 *    Prometheus, and [health] feeds the `/actuator/health` aggregate.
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
    private val meterRegistry: MeterRegistry? = null,
    private val sessionFactory: NotifySessionFactory = JdbcNotifySessionFactory,
) : SmartLifecycle {
    private val log = LoggerFactory.getLogger(javaClass)
    private val running = AtomicBoolean(false)
    private val connected = AtomicBoolean(false)
    private val reconnects = AtomicLong(0L)
    private val notifications = AtomicLong(0L)
    private val reconnectCounter: Counter? = meterRegistry?.let {
        Counter.builder("codenavi_cache_listener_reconnects")
            .description("Successful PG LISTEN re-connections after a lost session.")
            .register(it)
    }
    private val notificationCounter: Counter? = meterRegistry?.let {
        Counter.builder("codenavi_cache_listener_notifications")
            .description("Invitation payloads handled from the PG NOTIFY channel.")
            .register(it)
    }

    @Volatile
    private var worker: Thread? = null

    init {
        require(CHANNEL_PATTERN.matches(channel)) { "Invalid PostgreSQL NOTIFY channel name" }
        if (enabled) {
            require(!isPgBouncerPortUrl(pgUrl)) {
                "LISTEN/NOTIFY requires a direct PostgreSQL URL (cannot use PgBouncer port :$PGBOUNCER_PORT)"
            }
        }
        meterRegistry?.let { registry ->
            Gauge.builder("codenavi_cache_listener_connected", connected) { if (it.get()) 1.0 else 0.0 }
                .description("1 when the PG LISTEN session is attached, 0 while reconnecting.")
                .register(registry)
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

    /** Actuator health: UP while attached (or intentionally disabled), DOWN while reconnecting. */
    fun health(): Health = when {
        !enabled -> Health.up().withDetail("state", "disabled").build()
        connected.get() -> Health.up().withDetail("channel", channel).build()
        else -> Health.status(Status.DOWN)
            .withDetail("channel", channel)
            .withDetail("reconnects", reconnects.get())
            .build()
    }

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
            val attachEpoch = reconnects.get()
            try {
                sessionFactory.open(pgUrl, pgUser, pgPassword, channel).run(
                    onConnected = {
                        markConnected()
                        // Reset the retry delay on a live attach: otherwise a long outage
                        // leaves the listener waiting MAX_BACKOFF_MS on every later drop.
                        backoffMs = reconnectDelayMs.coerceAtLeast(100L)
                    },
                    onNotification = { payload -> handlePayload(payload) },
                )
                connected.set(false)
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
            if (running.get() && reconnects.get() == attachEpoch) {
                // A short-lived session that never attached should not spin: back off once.
                try {
                    Thread.sleep(backoffMs)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
                backoffMs = (backoffMs * 2).coerceAtMost(MAX_BACKOFF_MS)
            }
        }
    }

    /**
     * Marks the LISTEN session attached. Every attach after the first one is a reconnect:
     * NOTIFY payloads published while we were away can never be replayed, so the local L1
     * tier is flushed exactly once before serving any further notification.
     */
    internal fun markConnected() {
        val alreadyConnected = connected.getAndSet(true)
        if (alreadyConnected) return
        val total = reconnects.updateAndGet { current ->
            current + if (hasAttachedOnce) 1L else 0L
        }
        if (hasAttachedOnce) {
            reconnectCounter?.increment()
            catalogService.invalidateAllLocalDetailCache()
            log.info("LISTEN {} re-connected; local L1 cache flushed (reconnects={})", channel, total)
        }
        hasAttachedOnce = true
    }

    @Volatile
    private var hasAttachedOnce = false

    internal fun handlePayload(raw: String?) {
        if (raw.isNullOrBlank()) return
        try {
            val node = objectMapper.readTree(raw)
            val domainId = node.path("domainId").takeIf { it.isTextual }?.asText()?.takeIf { it.isNotBlank() } ?: return
            val docId = node.path("docId").takeIf { it.isIntegralNumber }?.asInt()
            // A22: the publishing instance already purged the shared (Redis) entry; a NOTIFY fan-out
            // only clears this instance's L1, so one publication is one Redis SCAN, not N.
            catalogService.invalidateLocalDetailCache(domainId, docId)
            notifications.incrementAndGet()
            notificationCounter?.increment()
        } catch (ex: Exception) {
            log.warn("Ignoring malformed cache invalidation notification payload", ex)
        }
    }

    /** How many successful re-attachments happened (diagnostics/tests). */
    internal fun reconnectCount(): Long = reconnects.get()

    /** How many well-formed NOTIFY payloads were handled (diagnostics/tests). */
    internal fun notificationCount(): Long = notifications.get()

    /** A blocking LISTEN session; [onConnected] fires once per successful attach. */
    fun interface NotifySession {
        fun run(onConnected: () -> Unit, onNotification: (String?) -> Unit)
    }

    /** Seam that lets tests drive attach/drop cycles without a live PostgreSQL. */
    fun interface NotifySessionFactory {
        fun open(url: String, user: String, password: String, channel: String): NotifySession
    }

    internal companion object {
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

/** Default production session: a dedicated unpooled direct JDBC `LISTEN` connection. */
internal object JdbcNotifySessionFactory : CatalogCacheInvalidationBus.NotifySessionFactory {
    override fun open(
        url: String,
        user: String,
        password: String,
        channel: String,
    ): CatalogCacheInvalidationBus.NotifySession = CatalogCacheInvalidationBus.NotifySession { onConnected, onNotification ->
        DriverManager.getConnection(url, user, password).use { conn: Connection ->
            conn.autoCommit = true
            conn.createStatement().use { stmt -> stmt.execute("LISTEN $channel") }
            onConnected()
            val pgConn = conn.unwrap(PGConnection::class.java)
            while (!conn.isClosed && !Thread.currentThread().isInterrupted) {
                val batch = pgConn.getNotifications(500) ?: emptyArray()
                for (notification in batch) onNotification(notification.parameter)
            }
        }
    }
}

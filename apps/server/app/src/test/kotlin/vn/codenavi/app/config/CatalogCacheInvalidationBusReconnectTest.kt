package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.springframework.boot.actuate.health.Status
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.service.CatalogService
import java.io.IOException
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * PROF-02 regression: a NOTIFY published while the listener is disconnected is lost forever.
 * The listener must therefore flush the whole local L1 tier on every *re*-connection (never on
 * the first attach), keep Actuator health truthful, and count reconnects/notifications.
 */
class CatalogCacheInvalidationBusReconnectTest {

    private val catalogService: CatalogService = mock(CatalogService::class.java)
    private val sessionFactory = ScriptedSessionFactory()
    private val bus = CatalogCacheInvalidationBus(
        jdbc = mock(JdbcClient::class.java),
        catalogService = catalogService,
        objectMapper = ObjectMapper(),
        pgUrl = "jdbc:postgresql://postgres-primary:5432/codenavi",
        pgUser = "codenavi_app",
        pgPassword = "",
        channel = "codenavi_cache_invalidate",
        enabled = true,
        reconnectDelayMs = 100L,
        meterRegistry = null,
        sessionFactory = sessionFactory,
    )

    @AfterEach
    fun tearDown() {
        bus.stop()
    }

    @Test
    fun `reconnect flushes the local L1 tier exactly once and health follows the session`() {
        assertThat(bus.health().status).isEqualTo(Status.DOWN)

        bus.start()
        awaitUntil("first LISTEN attach") { bus.isConnected() }
        assertThat(bus.health().status).isEqualTo(Status.UP)
        verify(catalogService, timeout(0).times(0)).invalidateAllLocalDetailCache()

        // Drop the first session: the reconnect path must flush before it serves notifications.
        sessionFactory.dropFirstSession()
        awaitUntil("reconnect") { bus.reconnectCount() == 1L }
        verify(catalogService, timeout(2_000).times(1)).invalidateAllLocalDetailCache()
        assertThat(bus.notificationCount()).isZero()

        sessionFactory.releaseNotifications()
        awaitUntil("notifications handled") { bus.notificationCount() == 2L }
        verify(catalogService, timeout(2_000).times(1))
            .invalidateLocalDetailCache("default", 7)
        verify(catalogService, timeout(2_000).times(1))
            .invalidateLocalDetailCache("tenant-b", null)

        assertThat(bus.health().status).isEqualTo(Status.UP)
        assertThat(bus.health().details["channel"]).isEqualTo("codenavi_cache_invalidate")
    }

    @Test
    fun `disabled listener reports UP with an explicit disabled state and handles no payloads`() {
        val disabled = CatalogCacheInvalidationBus(
            jdbc = mock(JdbcClient::class.java),
            catalogService = catalogService,
            objectMapper = ObjectMapper(),
            pgUrl = "jdbc:postgresql://postgres-primary:5432/codenavi",
            pgUser = "codenavi_app",
            pgPassword = "",
            enabled = false,
            sessionFactory = sessionFactory,
        )
        disabled.start()
        assertThat(disabled.isRunning()).isFalse()
        assertThat(disabled.health().status).isEqualTo(Status.UP)
        assertThat(disabled.health().details["state"]).isEqualTo("disabled")
        assertThat(sessionFactory.attempts()).isZero()
        assertThat(disabled.notificationCount()).isZero()
    }

    private fun awaitUntil(label: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(10)
        }
        throw AssertionError("Timed out waiting for $label (connected=${bus.isConnected()}, reconnects=${bus.reconnectCount()}, notifications=${bus.notificationCount()})")
    }

    private class ScriptedSessionFactory : CatalogCacheInvalidationBus.NotifySessionFactory {
        private val attempts = java.util.concurrent.atomic.AtomicInteger(0)
        private val dropFirst = CountDownLatch(1)
        private val notifications = LinkedBlockingQueue<Unit>(1)

        fun attempts(): Int = attempts.get()

        fun dropFirstSession() {
            dropFirst.countDown()
        }

        fun releaseNotifications() {
            notifications.offer(Unit)
        }

        override fun open(
            url: String,
            user: String,
            password: String,
            channel: String,
        ): CatalogCacheInvalidationBus.NotifySession = CatalogCacheInvalidationBus.NotifySession { onConnected, onNotification ->
            when (attempts.incrementAndGet()) {
                1 -> {
                    onConnected()
                    dropFirst.await(5, TimeUnit.SECONDS)
                    throw IOException("simulated PG LISTEN session loss")
                }
                else -> {
                    onConnected()
                    notifications.take()
                    onNotification("""{"domainId":"default","docId":7}""")
                    onNotification("""{"domainId":"tenant-b"}""")
                    // Stay attached until the bus is stopped (stop() interrupts this thread).
                    CountDownLatch(1).await(30, TimeUnit.SECONDS)
                }
            }
        }
    }
}

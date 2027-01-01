package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.web.server.LocalServerPort
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.config.WriteRateLimitFilter
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant

/** The auth budget this suite pins; never inherited from the drifting document default (60). */
internal const val AUTH_LIMIT = 3

/** The fixed window the limiter divides the wall clock into. */
internal const val WINDOW_SECONDS = 60L

/** A test that starts with less headroom than this would race the window rollover. */
private const val WINDOW_HEADROOM_SECONDS = 15L

/**
 * Protected anonymous write path with the *auth* budget (`AUTH_PROTECTED_PATHS`), so no
 * principal is needed. The body is deliberately incomplete: `RegisterRequest.fromBody` rejects
 * it with `400 INVALID_BODY` before any account is created, while the limiter still counts
 * the write — an allowed write answers `400`, an over-budget write answers `429`.
 */
internal const val AUTH_PROBE_PATH = "/codenavi/api/v1/auth/register"

private const val INVALID_REGISTER_BODY = """{"username":"a19-probe"}"""

/**
 * The direct peer address of a loopback client. With `server.forward-headers-strategy: native`
 * **honouring** the forwarded header this address never keys a bucket; when the header is
 * ignored it is the only address that does. `127.0.0.1` (not `localhost`) is used so the peer
 * address is deterministic instead of racing IPv4/IPv6 name resolution.
 */
internal const val LOOPBACK_PEER = "127.0.0.1"

/**
 * Drives the real server (real Tomcat, real PostgreSQL 17, real HTTP) over the loopback
 * interface with an attacker-controlled `X-Forwarded-For`, and reads the durable
 * `platform.rate_limits` bucket rows the limiter actually used.
 *
 * A19 regression harness: the assertions live in
 * [RateLimitForwardedClientIpIntegrationTest] (trusted proxy) and
 * [RateLimitUntrustedProxyIntegrationTest] (untrusted peer).
 */
abstract class RateLimitProxyHttpSupport : Postgres17IntegrationSupport() {

    @LocalServerPort
    private var port: Int = 0

    @Autowired
    private lateinit var jdbc: JdbcClient

    @Autowired
    private lateinit var mapper: ObjectMapper

    private val client: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(5))
        .build()

    /**
     * One anonymous write as the learner whose address would be [forwardedFor] if the edge
     * proxy is trusted. `X-Forwarded-Proto` is part of the Caddy surface, so it travels too.
     */
    protected fun postAsForwardedClient(forwardedFor: String): HttpResponse<String> =
        client.send(
            HttpRequest.newBuilder(URI.create("http://$LOOPBACK_PEER:$port$AUTH_PROBE_PATH"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json")
                .header("X-Forwarded-For", forwardedFor)
                .header("X-Forwarded-Proto", "https")
                .POST(HttpRequest.BodyPublishers.ofString(INVALID_REGISTER_BODY))
                .build(),
            HttpResponse.BodyHandlers.ofString(),
        )

    /**
     * Spends the whole [AUTH_LIMIT] budget for [forwardedFor] and returns the first rejected
     * response. Every counted write must reach the controller (`400 INVALID_BODY`), so a
     * `429` here would mean the limiter rejected traffic it should have let through.
     */
    protected fun exhaustBudget(forwardedFor: String): HttpResponse<String> {
        repeat(AUTH_LIMIT) { index ->
            val counted = postAsForwardedClient(forwardedFor)
            assertThat(counted.statusCode())
                .describedAs(
                    "counted write %s of %s for %s must pass the limiter and reach the controller" +
                        " (a 429 here means the bucket is not keyed by the forwarded client address)",
                    index + 1,
                    AUTH_LIMIT,
                    forwardedFor,
                )
                .isEqualTo(400)
        }
        return postAsForwardedClient(forwardedFor)
    }

    /** The shared-bucket row for [bucketKey] in the window the limiter used, or `null`. */
    protected fun bucketHits(bucketKey: String, windowStartEpochSec: Long): Int? =
        jdbc.sql(
            "SELECT hits FROM platform.rate_limits WHERE bucket_key = :key AND window_start = :windowStart",
        )
            .param("key", bucketKey)
            .param("windowStart", Timestamp.from(Instant.ofEpochSecond(windowStartEpochSec)))
            .query(Int::class.java)
            .optional()
            .orElse(null)

    /** Removes the durable rows this suite's probes may have created, keyed by learner address. */
    protected fun purgeBuckets(vararg forwardedFor: String) {
        val keys = forwardedFor.map { authIpKey(it) }
        jdbc.sql("DELETE FROM platform.rate_limits WHERE bucket_key IN (:keys)")
            .param("keys", keys)
            .update()
    }

    /** The bucket key [WriteRateLimitFilter] derives for an anonymous auth write from [address]. */
    protected fun authIpKey(address: String): String = "auth:ip:$address"

    /** The fixed-window start the limiter computes from the same UTC wall clock. */
    protected fun currentWindowStart(): Long = Instant.now().epochSecond / WINDOW_SECONDS * WINDOW_SECONDS

    /**
     * The limiter rounds the wall clock down to a [WINDOW_SECONDS] window, so a test that
     * starts in the last seconds of a window would observe the bucket reset halfway through.
     * Waiting for the next window keeps the observation deterministic instead of flaky.
     */
    protected fun awaitFreshWindow() {
        val secondsLeft = WINDOW_SECONDS - (Instant.now().epochSecond % WINDOW_SECONDS)
        if (secondsLeft < WINDOW_HEADROOM_SECONDS) Thread.sleep((secondsLeft + 1) * 1000)
    }

    protected fun errorCode(response: HttpResponse<String>): String =
        mapper.readTree(response.body()).path("error").path("code").asText()
}

package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.boot.test.context.SpringBootTest
import vn.codenavi.app.CodeNaviServerApplication

/**
 * A19 negative case: `X-Forwarded-For` is believed **only** when the direct peer is one of
 * `server.tomcat.remoteip.internal-proxies`. A real non-loopback peer is not reachable from
 * this host, so the decisive allowlist semantics are pinned by narrowing that allowlist to a
 * single address this test never connects from: the loopback peer is then an untrusted client,
 * and a spoofed header must not create or escape a bucket.
 *
 * This is the case that matters for abuse: an attacker who talks to the origin directly (or
 * through a proxy the origin does not trust) must not be able to rotate
 * `X-Forwarded-For` for a fresh quota on every request.
 */
@SpringBootTest(
    classes = [CodeNaviServerApplication::class],
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = [
        "codenavi.rate-limit.auth-max-requests=$AUTH_LIMIT",
        "codenavi.rate-limit.window-seconds=$WINDOW_SECONDS",
        // Same knob production ships, narrowed to one TEST-NET-2 address (RFC 5737) that this
        // test never connects from. The pattern is anchored and of fixed length, so it cannot
        // match the loopback peer `127.0.0.1`, which therefore is NOT a trusted proxy here.
        "server.tomcat.remoteip.internal-proxies=^198.51.100.254$",
    ],
)
class RateLimitUntrustedProxyIntegrationTest : RateLimitProxyHttpSupport() {

    @Test
    fun `a spoofed X-Forwarded-For from an untrusted peer is ignored`() {
        awaitFreshWindow()
        val spoofedA = "203.0.113.7"
        val spoofedB = "203.0.113.8"
        purgeBuckets(spoofedA, spoofedB, LOOPBACK_PEER)
        val windowStart = currentWindowStart()

        val rejected = exhaustBudget(spoofedA)
        assertThat(rejected.statusCode())
            .describedAs("the peer's own address still fills the real bucket")
            .isEqualTo(429)

        // Decisive: had the header been honoured, this different forwarded address would start
        // with a full budget and answer 400. It shares the loopback bucket, so it is 429.
        val rotatedHeader = postAsForwardedClient(spoofedB)
        assertThat(rotatedHeader.statusCode())
            .describedAs("rotating X-Forwarded-For must not buy a fresh quota from an untrusted peer")
            .isEqualTo(429)
        assertThat(errorCode(rotatedHeader)).isEqualTo("RATE_LIMITED")
        assertThat(currentWindowStart())
            .describedAs("the fixed window must not roll over during the observation")
            .isEqualTo(windowStart)

        // The forwarded addresses own no durable row at all: only the real peer does.
        assertThat(bucketHits(authIpKey(spoofedA), windowStart))
            .describedAs("no bucket was keyed by the first spoofed address")
            .isNull()
        assertThat(bucketHits(authIpKey(spoofedB), windowStart))
            .describedAs("no bucket was keyed by the rotated spoofed address")
            .isNull()
        assertThat(bucketHits(authIpKey(LOOPBACK_PEER), windowStart))
            .describedAs("every counted write landed in the direct peer's bucket")
            .isEqualTo(AUTH_LIMIT)
    }
}

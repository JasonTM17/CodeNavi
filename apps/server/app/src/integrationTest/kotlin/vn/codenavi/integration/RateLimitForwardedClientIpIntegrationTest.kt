package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.boot.test.context.SpringBootTest
import vn.codenavi.app.CodeNaviServerApplication

/**
 * A19 end to end **behind the reverse proxy**, on the real client address Tomcat resolves:
 * boot the real server (`server.forward-headers-strategy: native` plus the
 * `server.tomcat.remoteip` allowlist from `application.yml`), send HTTP with an
 * `X-Forwarded-For` that a trusted edge proxy would set, and show that
 *
 * 1. two learners behind one proxy never share an auth quota (different forwarded address,
 *    different bucket),
 * 2. the `429` is still the repo contract (`Retry-After` + `ErrorEnvelope`),
 * 3. the bucket key really is the forwarded client address — proven at the durable layer
 *    (`platform.rate_limits`), not only inferred from the status code.
 *
 * The direct peer here is loopback, which the shipped allowlist trusts (`127.0.0.1`); the
 * untrusted-peer case is pinned by [RateLimitUntrustedProxyIntegrationTest].
 *
 * Learner addresses are RFC 5737 documentation addresses (`203.0.113.0/24`) because that is
 * what a forwarded learner looks like to the origin in production: a public address outside
 * `internal-proxies`.
 *
 * NOTE: this class observes a real defect in `application.yml` (see the lane report): the
 * `internal-proxies` default is written with YAML-escaped double backslashes, so Tomcat compiles
 * a pattern that matches no address at all, never trusts the peer, and the buckets collapse onto
 * the proxy address. Until that one line loses its double escaping these assertions fail — they
 * are the oracle for the intended behaviour, not a description of today's behaviour.
 */
@SpringBootTest(
    classes = [CodeNaviServerApplication::class],
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    // Pin the budget and the window instead of inheriting the document defaults (60 / 60s),
    // so the arithmetic below can never silently drift with a config change.
    properties = [
        "codenavi.rate-limit.auth-max-requests=$AUTH_LIMIT",
        "codenavi.rate-limit.window-seconds=$WINDOW_SECONDS",
    ],
)
class RateLimitForwardedClientIpIntegrationTest : RateLimitProxyHttpSupport() {

    @Test
    fun `two learners behind one trusted proxy get separate auth budgets`() {
        awaitFreshWindow()
        val learnerA = "203.0.113.10"
        val learnerB = "203.0.113.20"
        purgeBuckets(learnerA, learnerB, LOOPBACK_PEER)
        val windowStart = currentWindowStart()

        val rejected = exhaustBudget(learnerA)
        assertThat(rejected.statusCode())
            .describedAs("learner %s past its %s-write auth budget", learnerA, AUTH_LIMIT)
            .isEqualTo(429)

        // Only X-Forwarded-For differs. If the limiter keyed on the proxy peer instead of the
        // forwarded client, learner B would inherit learner A's spent bucket and also be 429.
        val otherLearner = postAsForwardedClient(learnerB)
        assertThat(otherLearner.statusCode())
            .describedAs("learner %s is unaffected by learner %s exhausting its quota", learnerB, learnerA)
            .isNotEqualTo(429)
            .isEqualTo(400)
        assertThat(currentWindowStart())
            .describedAs("the fixed window must not roll over during the observation")
            .isEqualTo(windowStart)

        // The durable layer names the offending behaviour when the assertion above trips.
        assertThat(bucketHits(authIpKey(LOOPBACK_PEER), windowStart))
            .describedAs("the proxy peer must own no bucket while its forwarded clients do")
            .isNull()
    }

    @Test
    fun `the 429 keeps Retry-After and the repo error envelope`() {
        awaitFreshWindow()
        val learner = "203.0.113.30"
        purgeBuckets(learner)

        val rejected = exhaustBudget(learner)
        assertThat(rejected.statusCode()).isEqualTo(429)

        val retryAfter = rejected.headers().firstValue("Retry-After")
        assertThat(retryAfter)
            .describedAs("a limited client must be told when to retry")
            .isPresent
        assertThat(retryAfter.get().toLong())
            .describedAs("Retry-After stays inside the %s second window", WINDOW_SECONDS)
            .isBetween(1L, WINDOW_SECONDS)

        assertThat(rejected.headers().firstValue("Content-Type"))
            .describedAs("429 is JSON, not an empty response")
            .hasValueSatisfying { assertThat(it).startsWith("application/json") }
        assertThat(rejected.headers().firstValue("Cache-Control"))
            .hasValueSatisfying { assertThat(it).contains("no-store") }

        val envelope = rejected.body()
        assertThat(envelope).describedAs("429 carries the shared error envelope").isNotBlank()
        assertThat(errorCode(rejected)).isEqualTo("RATE_LIMITED")
        val requestId = rejected.headers().firstValue("X-Request-Id").orElse("")
        assertThat(requestId).describedAs("the limiter runs after RequestIdFilter").isNotBlank()
        assertThat(envelope)
            .describedAs("the envelope request id is the one RequestIdFilter assigned")
            .contains(requestId)
    }

    @Test
    fun `the durable bucket row is keyed by the forwarded client address`() {
        awaitFreshWindow()
        val learnerA = "203.0.113.40"
        val learnerB = "203.0.113.50"
        purgeBuckets(learnerA, learnerB, LOOPBACK_PEER)
        val windowStart = currentWindowStart()

        val rejected = exhaustBudget(learnerA)
        assertThat(rejected.statusCode()).isEqualTo(429)
        assertThat(postAsForwardedClient(learnerB).statusCode())
            .describedAs("the second learner keeps a bucket of its own")
            .isEqualTo(400)
        assertThat(currentWindowStart())
            .describedAs("the fixed window must not roll over during the observation")
            .isEqualTo(windowStart)

        // The shared budget only counts writes the local guard allowed: AUTH_LIMIT for learner A
        // (the rejected one is stopped before the shared bucket) and one for learner B.
        assertThat(bucketHits(authIpKey(learnerA), windowStart))
            .describedAs("platform.rate_limits row for the first learner's forwarded address")
            .isEqualTo(AUTH_LIMIT)
        assertThat(bucketHits(authIpKey(learnerB), windowStart))
            .describedAs("platform.rate_limits row for the second learner's forwarded address")
            .isEqualTo(1)
        assertThat(bucketHits(authIpKey(LOOPBACK_PEER), windowStart))
            .describedAs("the proxy peer address must never own a bucket when the proxy is trusted")
            .isNull()
    }
}

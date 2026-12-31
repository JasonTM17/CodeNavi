package dev.codenavi.app.feature.catalog

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A32 regression: the web app links a problem as `/codenavi/problems/{id}` (and legacy
 * `/problems/{id}`); the Android parser only knew `/problem/{id}` and dropped every real link.
 */
class SpringAppLinkPathTest {
    private val host = "problems.android.test"
    private val allowed = setOf(host)

    @Test
    fun canonicalSpringWebPathsResolveToTheProblemRoute() {
        assertEquals(
            DeepLinkTarget.Problem(42),
            DeepLinkParser.parse("https://$host/codenavi/problems/42", "default", allowed),
        )
        assertEquals(
            DeepLinkTarget.Problem(42),
            DeepLinkParser.parse("https://$host/problems/42", "default", allowed),
        )
        assertEquals(
            DeepLinkTarget.Problem(42),
            DeepLinkParser.parse("https://$host/problem/42", "default", allowed),
        )
    }

    @Test
    fun malformedSpringWebPathsStillFailClosed() {
        for (raw in listOf(
            "https://$host/codenavi/problems",
            "https://$host/codenavi/problems/",
            "https://$host/codenavi/problems/0",
            "https://$host/codenavi/problems/-1",
            "https://$host/codenavi/problems/42/step",
            "https://$host/codenavi/problems/42?domainId=default",
            "https://$host/other/problems/42",
            "https://$host/codenavi/problems/42/../43",
            "https://$host/codenavi/problems/%2e%2e",
        )) {
            assertNull("Expected null for $raw", DeepLinkParser.parse(raw, "default", allowed))
        }
    }

    @Test
    fun unrelatedHostsStayRejectedForTheCanonicalPath() {
        assertNull(DeepLinkParser.parse("https://evil.test/codenavi/problems/42", "default", allowed))
    }
}

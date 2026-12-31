package dev.codenavi.app.core.network

import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * A17 regression: the Android client must never call the non-existent `POST /oauth/token`.
 * Spring 3.4.5 exposes no native refresh endpoint, so a Bearer session that receives `401`
 * forces re-authentication instead of an invented refresh grant.
 */
class SpringRefreshContractTest {
    @Test
    fun refreshTokensNeverPostsTheRemovedOauthTokenEndpoint() = runBlocking {
        val server = MockWebServer()
        // A "successful" refresh body proves the old code path would have consumed it.
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody("""{"access_token":"rotated","refresh_token":"rotated-refresh"}"""),
        )
        server.start()
        try {
            val client = OkHttpApiClient(server.url("/").toString().trimEnd('/'))
            try {
                client.refreshTokens("refresh-token-1")
                fail("Spring exposes no refresh endpoint; refresh must fail closed")
            } catch (e: ApiException) {
                assertEquals("REAUTH_REQUIRED", e.code)
                assertEquals(401, e.httpStatus)
            }
            assertEquals("no request may be sent to a missing endpoint", 0, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun sessionManagerRefreshEscalatesToReauthenticationInsteadOfAnOauthCall() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) =
                MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/json")
                    .setBody("""{"access_token":"rotated","refresh_token":"rotated-refresh"}""")
        }
        server.start()
        try {
            val client = OkHttpApiClient(server.url("/").toString().trimEnd('/'))
            val tokens = InMemoryTokenStore()
            val manager = SessionManager(
                apiClient = client,
                tokenStore = tokens,
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )
            manager.login("account-1", tokens = TokenBundle("access-1", "refresh-1"))

            try {
                manager.refreshSession(failedAccessToken = "access-1")
                fail("refresh must escalate to re-authentication")
            } catch (e: dev.codenavi.app.core.session.SessionStaleException) {
                assertTrue("SessionStaleException signals an unusable session", e.message != null)
            }
            assertEquals(0, server.requestCount)
            // The stale access token stays untouched; no invented token replaces it.
            assertEquals("access-1", tokens.getTokens("account-1")?.accessToken)
        } finally {
            server.shutdown()
        }
    }
}

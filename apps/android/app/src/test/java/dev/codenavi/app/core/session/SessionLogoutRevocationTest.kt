package dev.codenavi.app.core.session

import dev.codenavi.app.core.network.InMemoryCookieJar
import dev.codenavi.app.core.network.OkHttpApiClient
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.testing.FakeApiClient
import java.util.Collections
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A27 regression: `SessionManager.logout()` must revoke the server session with the Bearer token
 * that was still valid before the generation bump, and must always clear the local transport
 * (cookie jar + CSRF token) even though the session state is dropped afterwards.
 */
class SessionLogoutRevocationTest {
    private fun sessionManager(api: FakeApiClient) = SessionManager(
        apiClient = api,
        tokenStore = InMemoryTokenStore(),
        workCanceller = WorkCanceller { },
        cacheCleaner = CacheCleaner { },
    )

    @Test
    fun logoutRevokesTheServerSessionWithThePreviousBearerToken() = runBlocking {
        val api = FakeApiClient()
        val manager = sessionManager(api)
        val auth = api.login("an", "password-an")
        manager.login(auth.accountId, auth.domainId, auth.toTokenBundle())

        manager.logout()

        assertEquals("exactly one server revocation attempt", 1, api.authGateway.logoutCalls.get())
        assertEquals(listOf<String?>(auth.bearerToken), api.authGateway.loggedOutTokens.toList())
        assertNull(manager.currentSession)
    }

    @Test
    fun productionTransportPostsLogoutAndClearsCookiesAndCsrfAfterSessionManagerLogout() = runBlocking {
        val server = MockWebServer()
        val calls = Collections.synchronizedList(mutableListOf<String>())
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                calls.add("${request.method} ${request.path}")
                return when {
                    request.path == "/codenavi/api/v1/auth/login" -> MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "application/json")
                        .setHeader("Set-Cookie", "codenavi_sid=cookie-sid-1; Path=/; HttpOnly")
                        .setHeader("Set-Cookie", "codenavi_csrf=cookie-csrf-1; Path=/")
                        .setBody(
                            """{"ok":true,"authenticated":true,"domainId":"default","uid":7,""" +
                                """"user":{"id":7,"name":"An"},"csrfToken":"cookie-csrf-1",""" +
                                """"permissions":{"author":false,"publish":false,"rejudge":false},""" +
                                """"token":"codenavi-api.${"a".repeat(64)}"}""",
                        )
                    request.path == "/codenavi/api/v1/auth/logout" -> MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "application/json")
                        .setBody("""{"ok":true}""")
                    else -> MockResponse().setResponseCode(404).setBody("""{"error":{"code":"ROUTE_NOT_FOUND"}}""")
                }
            }
        }
        server.start()
        try {
            val baseUrl = server.url("/").toString().trimEnd('/')
            val jar = InMemoryCookieJar()
            val client = OkHttpApiClient(baseUrl, cookieJar = jar)
            val manager = SessionManager(
                apiClient = client,
                tokenStore = InMemoryTokenStore(),
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )

            val auth = client.login("an", "password-an")
            manager.login(auth.accountId, auth.domainId, auth.toTokenBundle())
            manager.logout()

            assertTrue(
                "logout must be sent to the canonical Spring endpoint",
                calls.contains("POST /codenavi/api/v1/auth/logout"),
            )
            assertNull("local cookie jar must be cleared", jar.cookieValue("codenavi_sid"))
            assertNull("local csrf cookie must be cleared", jar.cookieValue("codenavi_csrf"))
            val recorded = mutableListOf<RecordedRequest>()
            repeat(server.requestCount) { recorded.add(server.takeRequest()) }
            val logout = recorded.first { it.path == "/codenavi/api/v1/auth/logout" }
            assertEquals("Bearer ${auth.bearerToken}", logout.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun logoutStillClearsLocalStateWhenServerRevocationFails() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/codenavi/api/v1/auth/login" -> MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/json")
                    .setHeader("Set-Cookie", "codenavi_sid=cookie-sid-2; Path=/; HttpOnly")
                    .setBody(
                        """{"ok":true,"domainId":"default","user":{"id":8,"name":"Bình"},""" +
                            """"csrfToken":"cookie-csrf-2",""" +
                            """"permissions":{"author":false,"publish":false,"rejudge":false},""" +
                            """"token":"codenavi-api.${"b".repeat(64)}"}""",
                    )
                else -> MockResponse().setResponseCode(503).setBody("""{"error":{"code":"JUDGE_PAUSED"}}""")
            }
        }
        server.start()
        try {
            val jar = InMemoryCookieJar()
            val client = OkHttpApiClient(server.url("/").toString().trimEnd('/'), cookieJar = jar)
            val tokens = InMemoryTokenStore()
            val manager = SessionManager(
                apiClient = client,
                tokenStore = tokens,
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )
            val auth = client.login("binh", "password-binh")
            manager.login(auth.accountId, auth.domainId, auth.toTokenBundle())

            manager.logout()

            assertNull(jar.cookieValue("codenavi_sid"))
            assertNull(tokens.getTokens(auth.accountId))
            assertNull(manager.currentSession)
        } finally {
            server.shutdown()
        }
    }
}

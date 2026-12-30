package dev.codenavi.app.core.network

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Wave 2 Android hardening (`R3` DI wiring): `AppContainer` builds exactly one [CanonicalHttpTransport]
 * and hands it to both [OkHttpApiClient] and [OkHttpLearningAndTutorClient]. This pins the behaviour
 * that wiring depends on, at the transport level (no Android container, no live backend):
 *  - one bound Bearer provider authenticates catalog/session calls and learning/tutor calls alike;
 *  - one cookie jar plus one CSRF memory serves cookie-mode unsafe writes on both clients.
 */
class SharedCanonicalTransportWiringTest {
    private val sessionBody =
        """{"domainId":"default","csrfToken":"csrf-shared-1",""" +
            """"permissions":{"author":false,"publish":false,"rejudge":false},"user":{"id":7,"name":"An"}}"""

    private val draftBody =
        """{"exists":true,"track":"algorithm","problemId":42,"language":"cpp",""" +
            """"revisionId":"5f0c1a52-0000-4000-8000-000000000042",""" +
            """"version":3,"content":"print(42)","code":"print(42)","deleted":false,""" +
            """"updatedAt":"2026-12-30T04:05:06.789Z"}"""

    private val savedBody =
        """{"ok":true,"track":"algorithm","problemId":42,"language":"algorithm",""" +
            """"revisionId":"5f0c1a52-0000-4000-8000-000000000042",""" +
            """"version":3,"content":"print(42)","code":"print(42)","updatedAt":"2026-12-30T04:05:06.789Z"}"""

    private fun startServer(): MockWebServer = MockWebServer().apply { start() }

    private fun json(body: String): MockResponse = MockResponse()
        .setResponseCode(200)
        .setHeader("Content-Type", "application/json; charset=utf-8")
        .setHeader("X-Request-Id", "req-wiring-0001")
        .setBody(body)

    @Test
    fun oneBoundBearerProviderAuthenticatesApiAndLearningClients() = runBlocking {
        val server = startServer()
        try {
            val transport = CanonicalHttpTransport("http://${server.hostName}:${server.port}")
            val token = "codenavi-api." + "b".repeat(64)
            transport.bindSessionTokenProvider { token }
            val apiClient = OkHttpApiClient(transport)
            val learningClient = OkHttpLearningAndTutorClient(transport)

            server.enqueue(json(sessionBody))
            server.enqueue(json(draftBody))
            apiClient.getSession(null)
            learningClient.getDraft("algorithm", 42, language = "cpp")

            val sessionRequest: RecordedRequest = server.takeRequest()
            val draftRequest: RecordedRequest = server.takeRequest()
            assertEquals("/codenavi/api/v1/auth/session", sessionRequest.path)
            assertEquals("/codenavi/api/v1/learning/drafts/algorithm/42?language=cpp", draftRequest.path)
            // Same transport resolves the same Bearer for both surfaces...
            assertEquals("Bearer $token", sessionRequest.getHeader("Authorization"))
            assertEquals("Bearer $token", draftRequest.getHeader("Authorization"))
            // ...and Bearer requests never carry cookie-mode CSRF/Origin headers.
            assertNull(sessionRequest.getHeader("X-CodeNavi-CSRF"))
            assertNull(draftRequest.getHeader("X-CodeNavi-CSRF"))
            assertEquals("android/1", draftRequest.getHeader("X-CodeNavi-Client"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun oneCookieModeCsrfTokenServesUnsafeWritesFromBothClients() = runBlocking {
        val server = startServer()
        try {
            val transport = CanonicalHttpTransport("http://${server.hostName}:${server.port}")
            transport.bindSessionTokenProvider { null }
            val apiClient = OkHttpApiClient(transport)
            val learningClient = OkHttpLearningAndTutorClient(transport)

            server.enqueue(json(sessionBody))
            val session = apiClient.getSession(null)
            assertEquals("csrf-shared-1", session.csrfToken)
            val sessionRequest: RecordedRequest = server.takeRequest()
            assertEquals("/codenavi/api/v1/auth/session", sessionRequest.path)

            server.enqueue(json(savedBody))
            learningClient.putDraft("algorithm", 42, content = "print(42)", baseVersion = 2L)
            val writeRequest: RecordedRequest = server.takeRequest()
            assertTrue(writeRequest.path!!.startsWith("/codenavi/api/v1/learning/drafts/algorithm/42"))
            // CSRF memory populated by the session call is applied by the learning write too.
            assertEquals("csrf-shared-1", writeRequest.getHeader("X-CodeNavi-CSRF"))
            assertEquals("http://${server.hostName}:${server.port}", writeRequest.getHeader("Origin"))
            assertNull(writeRequest.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }
}

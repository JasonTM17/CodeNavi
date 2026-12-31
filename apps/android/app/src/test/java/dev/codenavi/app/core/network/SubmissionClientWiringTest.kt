package dev.codenavi.app.core.network

import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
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
 * A17 vertical wiring: the production submission client must speak the real Spring routes
 * (`POST /submissions`, `GET /submissions?page&pageSize&problemId`) with the session Bearer token.
 */
class SubmissionClientWiringTest {
    private val revisionId = "019b1000-0000-7000-8000-000000000001"
    private val recordId = "019b2000-0000-7000-8000-000000000002"
    private val token = "codenavi-api." + "a".repeat(64)

    @Test
    fun submitPostsCanonicalBodyWithBearerAndDecodesSpringAdmission() = runBlocking {
        val requests = mutableListOf<RecordedRequest>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests.add(request)
                return MockResponse()
                    .setResponseCode(202)
                    .setHeader("Content-Type", "application/json")
                    .setBody(
                        """{"recordId":"$recordId","problemId":9002,"revisionId":"$revisionId",""" +
                            """"purpose":"submit","runKind":null,"pillar":"algorithm",""" +
                            """"mode":"stdin_stdout","runtimeId":"python","lifecycle":"queued",""" +
                            """"verdict":null,"score":null,"stars":null,"generation":1,""" +
                            """"sequence":1,"replayed":false,"createdAt":"2026-12-30T04:05:06.789Z"}""",
                    )
            }
        }
        server.start()
        try {
            val transport = CanonicalHttpTransport(server.url("/").toString().trimEnd('/'))
            val sessionManager = SessionManager(
                apiClient = OkHttpApiClient(transport),
                tokenStore = InMemoryTokenStore(),
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )
            sessionManager.login("account-1", tokens = TokenBundle(token, token))
            val client = OkHttpSubmissionClient(transport)

            val accepted = client.submit(
                problemId = 9002,
                revisionId = revisionId,
                runtimeId = "python",
                source = "print(42)",
                idempotencyKey = "idem-key-0001",
            )

            assertEquals(recordId, accepted.recordId)
            assertEquals("queued", accepted.lifecycle)
            assertNull(accepted.verdict)
            val request = requests.single()
            assertEquals("POST", request.method)
            assertEquals("/codenavi/api/v1/submissions", request.path)
            assertEquals("Bearer $token", request.getHeader("Authorization"))
            assertEquals("android/1", request.getHeader("X-CodeNavi-Client"))
            assertNull("Bearer requests never send a CSRF header", request.getHeader("X-CodeNavi-CSRF"))
            val body = request.body.readUtf8()
            assertTrue(body.contains("\"problemId\":9002"))
            assertTrue(body.contains("\"revisionId\":\"$revisionId\""))
            assertTrue(body.contains("\"runtimeId\":\"python\""))
            assertTrue(body.contains("\"idempotencyKey\":\"idem-key-0001\""))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun historyGetsCanonicalPagedQueryWithProblemFilterAndBearer() = runBlocking {
        val requests = mutableListOf<RecordedRequest>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests.add(request)
                return MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/json")
                    .setBody(
                        """{"items":[{"recordId":"$recordId","pid":9002,"problemId":9002,""" +
                            """"purpose":"submit","pillar":"algorithm","runtimeId":"python",""" +
                            """"lifecycle":"finished","verdict":"AC","score":1.0,"stars":3,""" +
                            """"generation":1,"createdAt":"2026-12-30T04:05:06.789Z",""" +
                            """"revisionId":"$revisionId","sequence":1,"timeMs":12.5,"memoryKiB":1024}],""" +
                            """"page":1,"pageSize":20,"total":1,"hasMore":false}""",
                    )
            }
        }
        server.start()
        try {
            val transport = CanonicalHttpTransport(server.url("/").toString().trimEnd('/'))
            val sessionManager = SessionManager(
                apiClient = OkHttpApiClient(transport),
                tokenStore = InMemoryTokenStore(),
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )
            sessionManager.login("account-1", tokens = TokenBundle(token, token))
            val client = OkHttpSubmissionClient(transport)

            val history = client.history(problemId = 9002, page = 1, pageSize = 20)

            assertEquals(1, history.items.size)
            assertEquals("AC", history.items[0].verdict?.wire)
            assertEquals(3, history.items[0].stars)
            assertEquals(12, history.items[0].timeMs)
            val request = requests.single()
            assertEquals("GET", request.method)
            assertEquals("/codenavi/api/v1/submissions", request.requestUrl!!.encodedPath)
            val query = request.requestUrl!!.queryParameterNames.associateWith { request.requestUrl!!.queryParameter(it) }
            assertEquals("1", query["page"])
            assertEquals("20", query["pageSize"])
            assertEquals("9002", query["problemId"])
            assertEquals("Bearer $token", request.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }
}

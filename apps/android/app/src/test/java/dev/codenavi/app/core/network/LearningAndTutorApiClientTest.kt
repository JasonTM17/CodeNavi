package dev.codenavi.app.core.network

import dev.codenavi.app.testing.TestPaths
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Track D Step A — canonical Learning + Tutor HTTP surface (`MockWebServer`, no live backend).
 *
 * Locks the wire contract from `packages/contracts/schema/http-error-v1.schema.json`
 * (`draftConflict409`, `payloadTooLarge413`, `rateLimited429`) and `tutor-rag-v1.schema.json`
 * (`static_fallback` when DeepSeek is OFF), plus a repository hygiene scan that fails the suite when a
 * Android main source file exceeds 600 lines or any `apps/android` file references the retired backend package.
 */
class LearningAndTutorApiClientTest {
    private fun startServer(): MockWebServer = MockWebServer().apply { start() }

    private fun json(body: String, status: Int = 200): MockResponse = MockResponse()
        .setResponseCode(status)
        .setHeader("Content-Type", "application/json; charset=utf-8")
        .setHeader("X-Request-Id", "req-0001-android")
        .setBody(body)

    private val savedBody =
        """{"ok":true,"track":"algorithm","problemId":42,"language":"algorithm","revisionId":"5f0c1a52-0000-4000-8000-000000000042",""" +
            """"version":3,"content":"print(42)","code":"print(42)","updatedAt":"2026-12-30T04:05:06.789Z"}"""

    private val deletedBody =
        """{"ok":true,"deleted":true,"track":"algorithm","problemId":42,"language":"algorithm",""" +
            """"revisionId":"5f0c1a52-0000-4000-8000-000000000042","version":4}"""

    private val conflictTombstoneBody =
        """{"error":{"code":"DRAFT_CONFLICT","message":"server draft was deleted"},""" +
            """"serverVersion":4,"serverCode":"","updatedAt":null,"deleted":true}"""

    private val conflictActiveBody =
        """{"error":{"code":"DRAFT_CONFLICT"},"serverVersion":7,"serverCode":"print(7)",""" +
            """"updatedAt":"2026-12-30T04:07:08.900Z","deleted":false}"""

    private val consentBody =
        """{"domainId":"school","problemId":42,"consentState":"granted","granted":true,""" +
            """"policyVersion":"tutor-context-v1","updatedAt":"2026-12-30T04:09:00Z","erasureInProgress":false,""" +
            """"hasDraftQuestion":true,"hasCodeSelectionOptIn":false}"""

    @Test
    fun getDraftUsesCanonicalPathQueryAndDecodesServerSnapshot() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(
                json(
                    """{"exists":true,"track":"algorithm","problemId":42,"language":"cpp","revisionId":"5f0c1a52-0000-4000-8000-000000000042",""" +
                        """"version":2,"content":"int main(){}","code":"int main(){}","deleted":false,""" +
                        """"updatedAt":"2026-12-30T04:01:02.003Z"}""",
                ),
            )
            val result = client.getDraft("algorithm", 42, language = "cpp", revisionId = "5f0c1a52-0000-4000-8000-000000000042")

            assertTrue(result is RemoteDraftResult.Found)
            val draft = (result as RemoteDraftResult.Found).draft
            assertEquals(2L, draft.version)
            assertEquals("int main(){}", draft.content)
            assertFalse(draft.deleted)

            val request = server.takeRequest()
            assertEquals("GET", request.method)
            assertEquals(
                "/codenavi/api/v1/learning/drafts/algorithm/42",
                request.path!!.substringBefore('?'),
            )
            assertTrue(request.path!!.contains("language=cpp"))
            assertTrue(request.path!!.contains("revisionId=5f0c1a52-0000-4000-8000-000000000042"))
            assertEquals("android/1", request.getHeader("X-CodeNavi-Client"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun putDraftReturnsSavedSnapshotOn200AndSendsOptimisticBaseVersion() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(json(savedBody))
            val outcome = client.putDraft("algorithm", 42, content = "print(42)", baseVersion = 2L)

            assertTrue(outcome is DraftMutationOutcome.Saved)
            assertEquals(3L, (outcome as DraftMutationOutcome.Saved).draft.version)

            val request = server.takeRequest()
            assertEquals("PUT", request.method)
            assertEquals("/codenavi/api/v1/learning/drafts/algorithm/42", request.path)
            val body = request.body.readUtf8()
            assertTrue(body.contains("\"content\":\"print(42)\""))
            assertTrue(body.contains("\"baseVersion\":2"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun putDraftReturnsDraftConflictTombstoneWithDeletedTrueAndNullUpdatedAt() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(json(conflictTombstoneBody, status = 409))
            val outcome = client.putDraft("algorithm", 42, content = "print(42)", baseVersion = 1L)

            assertTrue(outcome is DraftMutationOutcome.Conflict409)
            val conflict = (outcome as DraftMutationOutcome.Conflict409).conflict
            assertEquals("DRAFT_CONFLICT", conflict.code)
            assertEquals(4L, conflict.serverVersion)
            assertTrue(conflict.deleted)
            assertNull(conflict.updatedAt)
            assertEquals("", conflict.serverCode)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun putDraftKeepsBothCopiesWhenConflictBodyCarriesLiveServerCode() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(json(conflictActiveBody, status = 409))
            val outcome = client.putDraft("algorithm", 42, content = "print(1)", baseVersion = 3L)

            assertTrue(outcome is DraftMutationOutcome.Conflict409)
            val conflict = (outcome as DraftMutationOutcome.Conflict409).conflict
            assertEquals(7L, conflict.serverVersion)
            assertEquals("print(7)", conflict.serverCode)
            assertFalse(conflict.deleted)
            assertEquals("2026-12-30T04:07:08.900Z", conflict.updatedAt)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun putDraftMapsPayloadTooLarge413AndPreservesRetryAfterOn429() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(
                json("""{"status":413,"code":"PAYLOAD_TOO_LARGE","maxPayloadBytes":262144}""", status = 413),
            )
            server.enqueue(
                MockResponse()
                    .setResponseCode(429)
                    .setHeader("Content-Type", "application/json")
                    .setHeader("Retry-After", "5")
                    .setBody("""{"error":{"code":"RATE_LIMITED","requestId":"req-0002-android"}}"""),
            )

            val tooLarge = client.putDraft("algorithm", 42, content = "x", baseVersion = 0L)
            assertTrue(tooLarge is DraftMutationOutcome.PayloadTooLarge413)
            assertEquals(262144, (tooLarge as DraftMutationOutcome.PayloadTooLarge413).maxPayloadBytes)

            val limited = client.putDraft("algorithm", 42, content = "x", baseVersion = 0L)
            assertTrue(limited is DraftMutationOutcome.RateLimited429)
            assertEquals(5L, (limited as DraftMutationOutcome.RateLimited429).retryAfterSeconds)
            assertEquals("5", limited.retryAfterHeader)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun deleteDraftConfirmsTombstoneAndMapsConflictWithoutThrowing() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(json(deletedBody))
            server.enqueue(json(conflictTombstoneBody, status = 409))

            val deleted = client.deleteDraft("algorithm", 42, baseVersion = 3L)
            assertTrue(deleted is DraftMutationOutcome.Deleted)
            val deletedDto = (deleted as DraftMutationOutcome.Deleted).draft
            assertEquals(4L, deletedDto.version)
            assertTrue(deletedDto.deleted)

            val request = server.takeRequest()
            assertEquals("DELETE", request.method)
            assertEquals("/codenavi/api/v1/learning/drafts/algorithm/42", request.path!!.substringBefore('?'))
            assertTrue(request.path!!.contains("baseVersion=3"))

            val conflicted = client.deleteDraft("algorithm", 42, baseVersion = 3L)
            assertTrue(conflicted is DraftMutationOutcome.Conflict409)
            assertEquals(4L, (conflicted as DraftMutationOutcome.Conflict409).conflict.serverVersion)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun getTutorConsentReadsBackNoStoreConsentAndNeverCachesTheResponse() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            fun noStoreConsent(): MockResponse = MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setHeader("Cache-Control", "no-store")
                .setBody(consentBody)
            server.enqueue(noStoreConsent())
            server.enqueue(noStoreConsent())

            val first = client.getTutorConsent(problemId = 42)
            assertEquals("school", first.domainId)
            assertEquals("granted", first.consentState)
            assertTrue(first.granted)
            assertFalse(first.erasureInProgress)
            assertTrue(first.hasDraftQuestion)

            val request = server.takeRequest()
            assertEquals("GET", request.method)
            assertEquals("/codenavi/api/v1/tutor/privacy/consent", request.path!!.substringBefore('?'))
            assertTrue(request.path!!.contains("problemId=42"))

            // No-store session JSON must never be served from a client cache: a second read hits the server again.
            val second = client.getTutorConsent(problemId = 42)
            assertEquals(first.consentState, second.consentState)
            assertEquals("two consent reads must both reach the server (no client cache)", 2, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun askTutorDecodesStaticFallbackAnswerWithCitationsAndNoModelCall() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            server.enqueue(
                json(
                    """{"contractVersion":1,"mode":"static_fallback","answer":"Dùng mảng cộng dồn để tính tổng tiền tố.",""" +
                        """"citations":[{"chunkId":"b7c1d2e3f405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",""" +
                        """"sourceId":"editorial-42","revisionId":"5f0c1a52-0000-4000-8000-000000000042",""" +
                        """"quote":"Prefix sum giữ tổng tiền tố trong O(n)."}],""" +
                        """"hintTier":2,"policyReason":"llm-disabled-static-fallback","modelCalls":0,""" +
                        """"usage":{"inputTokens":0,"outputTokens":0,"providerCode":"static_fallback"}}""",
                ),
            )
            val answer = client.askTutor(problemId = 42, question = "Làm sao tối ưu tổng đoạn?", mode = "learn")

            assertEquals(1, answer.contractVersion)
            assertEquals("static_fallback", answer.mode)
            assertEquals(0, answer.modelCalls)
            assertEquals(2, answer.hintTier)
            assertEquals(1, answer.citations.size)
            assertEquals("editorial-42", answer.citations[0].sourceId)
            assertTrue(answer.answer.isNotBlank())

            val request: RecordedRequest = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/codenavi/api/v1/tutor/ask", request.path)
            val body = request.body.readUtf8()
            assertTrue(body.contains("\"mode\":\"learn\""))
            assertTrue(body.contains("\"pillar\":\"algorithm\""))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun bearerSessionAddsAuthorizationAndNeverSendsCsrfHeader() = runBlocking {
        val server = startServer()
        try {
            val client = OkHttpLearningAndTutorClient("http://${server.hostName}:${server.port}")
            val token = "codenavi-api." + "a".repeat(64)
            client.bindSessionTokenProvider { token }
            server.enqueue(json(savedBody))
            val outcome = client.putDraft("algorithm", 42, content = "print(42)", baseVersion = 2L)
            assertTrue(outcome is DraftMutationOutcome.Saved)

            val request = server.takeRequest()
            assertEquals("Bearer $token", request.getHeader("Authorization"))
            assertNull(request.getHeader("X-CodeNavi-CSRF"))
            assertNull(request.getHeader("Origin"))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun mainKotlinSourcesStayWithinSixHundredLinesAndNeverReferenceRetiredBackendPackage() {
        val androidRoot = File(TestPaths.moduleDir.parentFile!!.path)
        assertTrue("apps/android must exist at ${androidRoot.path}", androidRoot.isDirectory)
        val forbiddenPackage = listOf("apps", "api").joinToString("/")
        val kotlinSources = androidRoot
            .walkTopDown()
            .onEnter { it.name != "build" && it.name != ".gradle" }
            .filter { it.isFile && it.extension == "kt" }
            .toList()
        assertTrue("expected Android Kotlin sources under ${androidRoot.path}", kotlinSources.isNotEmpty())

        val offenders = kotlinSources.filter { it.path.replace('\\', '/').contains("/src/main/") }
            .map { it to it.readLines().size }
            .filter { (_, lines) -> lines > MAIN_SOURCE_LINE_BUDGET }
        assertTrue(
            "Main .kt files must stay <= $MAIN_SOURCE_LINE_BUDGET lines (OVL2-07): " +
                offenders.joinToString(", ") { (file, lines) -> "${file.name}=$lines" },
            offenders.isEmpty(),
        )

        val legacyReferences = kotlinSources.filter { file -> file.readText(Charsets.UTF_8).contains(forbiddenPackage) }
        assertTrue(
            "0 references to the retired '$forbiddenPackage' package are allowed under apps/android: " +
                legacyReferences.joinToString(", ") { it.path },
            legacyReferences.isEmpty(),
        )
    }

    private companion object {
        /** `OVL2-07` hard budget; the phase target is <= 520 lines per file. */
        const val MAIN_SOURCE_LINE_BUDGET = 600
    }
}

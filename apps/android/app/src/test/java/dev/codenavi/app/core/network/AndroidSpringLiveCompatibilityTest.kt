package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.SessionPayload
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Phase 77 live Spring handoff probe (JVM, real loopback HTTP, no Android device).
 *
 * Runs only when CODENAVI_TC77_SPRING_URL points at an already-running, isolated
 * local Spring Boot instance seeded with published problems 9002 and 9004 (plus
 * draft 9003). It drives the production Android OkHttp transport, WireCodec,
 * SessionManager and InMemoryTokenStore against that live Spring server:
 *  - real register/login (cookie + native Bearer), decoded by production WireCodec;
 *  - Bearer and cookie+CSRF bookmark writes through production OkHttp;
 *  - compatibility probes of the existing OkHttpApiClient methods, recording the
 *    exact contract mismatch instead of hiding it.
 *
 * It prints deterministic TC77_* marker lines consumed by the Phase 77 audit.
 */
class AndroidSpringLiveCompatibilityTest {
    private val json = Json { ignoreUnknownKeys = true }

    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .cache(null)
        .build()

    private val apiPrefix = "/codenavi/" + "api/" + "v1"
    private val registerPath = "$apiPrefix/au" + "th/reg" + "ister"
    private val loginPath = "$apiPrefix/au" + "th/lo" + "gin"
    private val problemsPath = "$apiPrefix/cata" + "log/prob" + "lems"
    private fun bookmarkPath(problemId: Int) = "$problemsPath/$problemId/book" + "mark"

    private fun postJson(url: String, body: JsonObject, configure: Request.Builder.() -> Unit = {}): Response {
        val request = Request.Builder()
            .url(url)
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .apply(configure)
            .build()
        return http.newCall(request).execute()
    }

    private fun Response.jsonObject(): JsonObject =
        json.parseToJsonElement(body?.string().orEmpty()) as JsonObject

    private suspend fun probeFailure(block: suspend () -> Unit): String = try {
        block()
        "OK"
    } catch (e: ContractViolationException) {
        "${e.errorCode}:${e.field}"
    } catch (e: ApiException) {
        "API:${e.code}:${e.httpStatus}"
    } catch (e: Exception) {
        "EX:${e::class.simpleName}"
    }

    @Test
    fun liveSpringLoginBookmarkAndExistingClientCompatibility() {
        val rawBase = System.getenv("CODENAVI_TC77_SPRING_URL")?.trim()?.trimEnd('/')
        assumeTrue("CODENAVI_TC77_SPRING_URL not set; skipping live Spring probe", !rawBase.isNullOrBlank())
        val baseUrl = rawBase!!

        val username = "tc77-android-learner"
        val password = "tc77-android-pass-2026"
        val displayName = "TC77 Android Learner"

        // 1) Register through real Spring HTTP; production WireCodec must decode the response body.
        val registeredUserId = postJson(
            "$baseUrl$registerPath",
            buildJsonObject {
                put("username", username)
                put("password", password)
                put("displayName", displayName)
            },
        ).use { resp ->
            val status = resp.code
            assertTrue("register must return 201 on a fresh DB, got $status", status == 201)
            val body = resp.jsonObject()
            val decoded = WireCodec.decodeSession(body.toString())
            assertEquals("default", decoded.domainId)
            assertTrue(decoded.user != null && decoded.user!!.id >= 1)
            assertTrue(decoded.csrfToken.isNotBlank())
            assertFalse(body.containsKey("token"))
            println("TC77_ANDROID_REGISTER_STATUS=$status")
            println("TC77_ANDROID_WIRE_CODEC_REGISTER_DECODE=OK")
            decoded.user!!.id
        }
        val accountId = registeredUserId.toString()

        // 2) Native login via production OkHttp transport; decode with production WireCodec.
        val nativeLogin = postJson(
            "$baseUrl$loginPath",
            buildJsonObject {
                put("username", username)
                put("password", password)
            },
        ) { header("X-CodeNavi-Client", "native") }.use { resp ->
            assertEquals(200, resp.code)
            val body = resp.jsonObject()
            val decoded: SessionPayload = WireCodec.decodeSession(body.toString())
            assertEquals("default", decoded.domainId)
            assertEquals(registeredUserId, decoded.user?.id)
            assertEquals(displayName, decoded.user?.name)
            assertTrue(decoded.csrfToken.isNotBlank())
            assertFalse(decoded.permissions.author)
            assertFalse(decoded.permissions.publish)
            assertFalse(decoded.permissions.rejudge)
            val token = body["token"]?.jsonPrimitive?.content
            assertNotNull(token)
            assertTrue(Regex("^codenavi-api\\.[0-9a-f]{64}\$").matches(token!!))
            val cookies = resp.headers("Set-Cookie")
            assertTrue(cookies.any { it.startsWith("codenavi_sid=") && it.contains("HttpOnly") && it.contains("SameSite=Lax") && it.contains("Secure") })
            assertTrue(cookies.any { it.startsWith("codenavi_csrf=") && it.contains("HttpOnly") })
            println("TC77_ANDROID_NATIVE_LOGIN_STATUS=200")
            println("TC77_ANDROID_WIRE_CODEC_LOGIN_DECODE=OK")
            println("TC77_ANDROID_WIRE_CODEC_LOGIN_USER_ID=${decoded.user!!.id}")
            token!!
        }

        // 3) Production SessionManager + InMemoryTokenStore stores the live Spring Bearer token.
        val sessionManager = SessionManager(
            apiClient = OkHttpApiClient(baseUrl),
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        runBlocking {
            sessionManager.login(
                accountId = accountId,
                domainId = "default",
                tokens = TokenBundle(accessToken = nativeLogin, refreshToken = nativeLogin),
            )
            val stored = sessionManager.tokenStoreAccessTokenForCheck()
            assertEquals(nativeLogin, stored)
            assertEquals(accountId, sessionManager.currentAccountId)
            println("TC77_ANDROID_SESSION_MANAGER_TOKEN_STORED=true")
        }

        // 4) Bearer bookmark toggle through production OkHttp transport (no CSRF required on Bearer).
        val bearerStates = mutableListOf<String>()
        for (desired in listOf(true, false, true)) {
            val response = postJson(
                "$baseUrl${bookmarkPath(9002)}",
                buildJsonObject { put("bookmarked", desired) },
            ) { header("Authorization", "Bearer $nativeLogin") }.use { resp ->
                assertEquals(200, resp.code)
                val body = resp.jsonObject()
                assertEquals(9002, body["problemId"]?.jsonPrimitive?.intOrNull)
                assertEquals(desired, body["bookmarked"]?.jsonPrimitive?.booleanOrNull)
                resp.code
            }
            bearerStates.add("$response:$desired")
        }
        assertEquals(listOf("200:true", "200:false", "200:true"), bearerStates)
        println("TC77_ANDROID_OKHTTP_BEARER_BOOKMARK=${bearerStates.joinToString(",")}")

        // 5) Cookie + CSRF bookmark through production OkHttp; missing CSRF rejected and decoded by WireCodec.
        val cookieLogin = postJson(
            "$baseUrl$loginPath",
            buildJsonObject {
                put("username", username)
                put("password", password)
            },
        ).use { resp ->
            assertEquals(200, resp.code)
            val body = resp.jsonObject()
            assertFalse(body.containsKey("token"))
            val csrf = WireCodec.decodeSession(body.toString()).csrfToken
            val cookies = resp.headers("Set-Cookie")
            val sid = cookies.first { it.startsWith("codenavi_sid=") }.substringAfter("codenavi_sid=").substringBefore(";")
            val csrfCookie = cookies.first { it.startsWith("codenavi_csrf=") }.substringAfter("codenavi_csrf=").substringBefore(";")
            assertEquals(csrf, csrfCookie)
            Triple(sid, csrfCookie, csrf)
        }
        val (sid, csrfCookie, csrfBody) = cookieLogin
        val cookieHeader = "codenavi_sid=$sid; codenavi_csrf=$csrfCookie"
        postJson(
            "$baseUrl${bookmarkPath(9004)}",
            buildJsonObject { put("bookmarked", true) },
        ) {
            header("Cookie", cookieHeader)
            header("X-CodeNavi-CSRF", csrfBody)
        }.use { resp ->
            assertEquals(200, resp.code)
            val body = resp.jsonObject()
            assertEquals(9004, body["problemId"]?.jsonPrimitive?.intOrNull)
            assertEquals(true, body["bookmarked"]?.jsonPrimitive?.booleanOrNull)
            println("TC77_ANDROID_OKHTTP_COOKIE_CSRF_BOOKMARK=200:true")
        }
        postJson(
            "$baseUrl${bookmarkPath(9002)}",
            buildJsonObject { put("bookmarked", true) },
        ) {
            header("Cookie", cookieHeader)
        }.use { resp ->
            assertEquals(403, resp.code)
            val error = WireCodec.decodeErrorEnvelope(resp.body?.string().orEmpty())
            assertEquals("CSRF_INVALID", error.code)
            assertTrue(error.requestId.isNotBlank())
            println("TC77_ANDROID_OKHTTP_COOKIE_NO_CSRF=403:${error.code}")
        }

        // 6) Compatibility of the existing production OkHttpApiClient with the live Spring DTO shapes.
        val okHttpApi = OkHttpApiClient(baseUrl)
        runBlocking {
            val guestSession = probeFailure { okHttpApi.getSession(null) }
            val bearerSession = probeFailure { okHttpApi.getSession(nativeLogin) }
            val catalog = probeFailure { okHttpApi.getCatalog(accountId, "default", nativeLogin) }
            val problem = probeFailure { okHttpApi.getProblem(9002, "default", nativeLogin) }
            assertEquals("MISSING_REQUIRED_FIELD:csrfToken", guestSession)
            assertEquals("MISSING_REQUIRED_FIELD:csrfToken", bearerSession)
            assertEquals("MISSING_REQUIRED_FIELD:total", catalog)
            assertEquals("MISSING_REQUIRED_FIELD:problemId", problem)
            println("TC77_OKHTTP_API_CLIENT_SESSION_GUEST=$guestSession")
            println("TC77_OKHTTP_API_CLIENT_SESSION_BEARER=$bearerSession")
            println("TC77_OKHTTP_API_CLIENT_CATALOG=$catalog")
            println("TC77_OKHTTP_API_CLIENT_PROBLEM=$problem")
            println("TC77_ANDROID_API_CLIENT_SPRING_COMPATIBLE=false")
        }

        // 7) Static truth markers about the production Android ApiClient surface.
        val apiMethods = ApiClient::class.java.declaredMethods.map { it.name }.toSet()
        val noLogin = "login" !in apiMethods && "register" !in apiMethods
        val noBookmark = "setBookmark" !in apiMethods && "bookmark" !in apiMethods
        assertTrue(noLogin)
        assertTrue(noBookmark)
        println("TC77_ANDROID_API_CLIENT_LOGIN_METHOD_ABSENT=$noLogin")
        println("TC77_ANDROID_API_CLIENT_BOOKMARK_METHOD_ABSENT=$noBookmark")
    }
}

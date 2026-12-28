package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Phase 77 live Spring handoff probe (JVM, real loopback HTTP, no Android device).
 *
 * Runs only when CODENAVI_TC77_SPRING_URL points at an already-running, isolated local Spring
 * Boot instance seeded with published problems 9002 and 9004 (plus draft 9003). It drives the
 * production [OkHttpApiClient], [SessionManager], [InMemoryTokenStore] and [SpringCompatCodec]
 * (no raw OkHttp calls) against that live Spring server:
 *  - production register/login/logout and session checks (guest, Bearer via auto-attached token,
 *    cookie session via CookieJar);
 *  - catalog/problem dual-contract decoding (Spring docId/card/detail shapes);
 *  - Bearer bookmark toggles, cookie+CSRF bookmark, missing-CSRF 403 rejection, logout revocation;
 *  - static surface checks that [ApiClient] exposes the production auth/bookmark methods.
 *
 * It prints deterministic TC77_* marker lines consumed by the Phase 77 audit.
 */
class AndroidSpringLiveCompatibilityTest {
    private val nativeTokenRegex = Regex("^codenavi-api\\.[0-9a-f]{64}\$")
    private val uuidRegex = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\$")

    private suspend fun expectApiError(expectedCode: String, expectedStatus: Int, block: suspend () -> Unit) {
        try {
            block()
            throw AssertionError("Expected ApiException $expectedCode:$expectedStatus but call succeeded")
        } catch (e: ApiException) {
            assertEquals(expectedCode, e.code)
            assertEquals(expectedStatus, e.httpStatus)
        }
    }

    @Test
    fun liveSpringLoginBookmarkAndExistingClientCompatibility() {
        val rawBase = System.getenv("CODENAVI_TC77_SPRING_URL")?.trim()?.trimEnd('/')
        assumeTrue("CODENAVI_TC77_SPRING_URL not set; skipping live Spring probe", !rawBase.isNullOrBlank())
        val baseUrl = rawBase!!

        val username = "tc77-android-learner"
        val password = "tc77-android-pass-2026"
        val displayName = "TC77 Android Learner"
        val wrongPassword = "tc77-wrong-pass-2026"

        val expectedApiMethods = setOf(
            "getCatalog", "getProblem", "getSession", "refreshTokens",
            "register", "login", "logout", "setBookmark",
        )
        val exposedMethods = ApiClient::class.java.methods.map { it.name }.toSet()
        assertTrue("ApiClient must expose all production methods", exposedMethods.containsAll(expectedApiMethods))
        val methodCount = expectedApiMethods.count { it in exposedMethods }
        assertEquals(8, methodCount)
        println("TC77_ANDROID_API_CLIENT_METHOD_COUNT=$methodCount")
        println("TC77_ANDROID_API_CLIENT_LOGIN_METHOD_PRESENT=${"login" in exposedMethods && "register" in exposedMethods}")
        println("TC77_ANDROID_API_CLIENT_BOOKMARK_METHOD_PRESENT=${"setBookmark" in exposedMethods}")

        runBlocking {
            // 1) Guest session through production client: Spring omits csrfToken and serializes domainId:null.
            val guestSession = OkHttpApiClient(baseUrl).getSession(null)
            assertNull(guestSession.accountId)
            assertFalse(guestSession.authenticated)
            assertEquals("default", guestSession.domainId)
            assertEquals("", guestSession.csrfToken)
            assertFalse(guestSession.permissions.author)
            assertFalse(guestSession.permissions.publish)
            assertFalse(guestSession.permissions.rejudge)
            println("TC77_ANDROID_API_CLIENT_SESSION_GUEST=OK")

            // 2) Production register with native header -> 201 + native Bearer + cookies + csrfToken.
            val apiJar = InMemoryCookieJar()
            val apiClient = OkHttpApiClient(baseUrl, cookieJar = apiJar)
            val register = apiClient.register(username, password, displayName)
            assertEquals(201, register.httpStatus)
            assertTrue(register.authenticated)
            assertEquals("default", register.domainId)
            assertTrue(register.accountId.toInt() >= 1)
            assertEquals(username, register.username)
            assertEquals(displayName, register.displayName)
            assertEquals(listOf("learner"), register.roles)
            assertTrue(register.csrfToken.isNotBlank())
            assertFalse(register.permissions.author)
            assertFalse(register.permissions.publish)
            assertFalse(register.permissions.rejudge)
            val registerToken = register.bearerToken
            assertNotNull("Spring native register must issue Bearer token", registerToken)
            assertTrue(nativeTokenRegex.matches(registerToken!!))
            assertTrue(apiJar.cookieValue("codenavi_sid").orEmpty().isNotBlank())
            assertEquals(register.csrfToken, apiJar.cookieValue("codenavi_csrf"))
            val accountId = register.accountId
            println("TC77_ANDROID_API_CLIENT_REGISTER=201")
            println("TC77_ANDROID_API_CLIENT_REGISTER_DECODE=OK")
            println("TC77_ANDROID_API_CLIENT_REGISTER_TOKEN_FORMAT=OK")
            println("TC77_ANDROID_API_CLIENT_REGISTER_USER_ID=$accountId")

            // 3) Production login (native Bearer) + wrong-password error mapping.
            val login = apiClient.login(username, password)
            assertEquals(200, login.httpStatus)
            assertTrue(login.authenticated)
            assertEquals("default", login.domainId)
            assertEquals(accountId, login.accountId)
            assertEquals(username, login.username)
            assertEquals(displayName, login.displayName)
            assertTrue(login.csrfToken.isNotBlank())
            assertFalse(login.permissions.author)
            assertNotNull(login.bearerToken)
            val loginToken = login.bearerToken!!
            assertTrue(nativeTokenRegex.matches(loginToken))
            println("TC77_ANDROID_API_CLIENT_LOGIN=200")
            println("TC77_ANDROID_API_CLIENT_LOGIN_DECODE=OK")

            expectApiError("INVALID_CREDENTIALS", 401) {
                apiClient.login(username, wrongPassword)
            }
            println("TC77_ANDROID_API_CLIENT_LOGIN_WRONG_PASSWORD=401:INVALID_CREDENTIALS")

            // 4) SessionManager stores the live Spring Bearer token and auto-attaches it to clients.
            val tokenStore = InMemoryTokenStore()
            val sessionManager = SessionManager(
                apiClient = apiClient,
                tokenStore = tokenStore,
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )
            sessionManager.login(
                accountId = login.accountId,
                domainId = login.domainId,
                tokens = login.toTokenBundle(),
            )
            assertEquals(loginToken, tokenStore.getTokens(login.accountId)?.accessToken)
            assertEquals(loginToken, sessionManager.tokenStoreAccessTokenForCheck())
            assertEquals(login.accountId, sessionManager.currentAccountId)
            println("TC77_ANDROID_SESSION_MANAGER_TOKEN_STORED=true")

            val bearerSession = apiClient.getSession(null)
            assertEquals(login.accountId, bearerSession.accountId)
            assertEquals("default", bearerSession.domainId)
            assertEquals(displayName, bearerSession.username)
            assertEquals("", bearerSession.csrfToken)
            assertTrue(bearerSession.authenticated)
            assertFalse(bearerSession.permissions.author)
            println("TC77_ANDROID_API_CLIENT_SESSION_BEARER=OK")
            println("TC77_ANDROID_API_CLIENT_SESSION_BEARER_USER_ID=${bearerSession.accountId}")

            // 5) Production catalog mapping from Spring ProblemCard (docId -> problemId, fallbacks).
            val catalog = apiClient.getCatalog(login.accountId, login.domainId, accessToken = null)
            assertEquals(2, catalog.size)
            assertEquals(listOf(9002, 9004), catalog.map { it.problemId })
            assertEquals("TC77 Problem A", catalog[0].title)
            assertEquals(ProblemMode.StdinStdout, catalog[0].mode)
            assertEquals("easy", catalog[0].difficulty)
            assertEquals("spring-doc-9002", catalog[0].revisionId)
            assertNull(catalog[0].bestStars)
            assertFalse(catalog[0].bookmarked)
            assertEquals("TC77 Second A", catalog[1].title)
            assertEquals("medium", catalog[1].difficulty)
            assertEquals("spring-doc-9004", catalog[1].revisionId)
            println("TC77_ANDROID_API_CLIENT_CATALOG=OK:${catalog.size}")
            println("TC77_ANDROID_API_CLIENT_CATALOG_IDS=${catalog.joinToString(",") { it.problemId.toString() }}")

            // 6) Production problem detail mapping from Spring PublicProblemDetail (activeRevisionId).
            val problem = apiClient.getProblem(9002, "default", accessToken = null)
            assertEquals(9002, problem.summary.problemId)
            assertEquals("TC77 Problem A", problem.summary.title)
            assertEquals(ProblemMode.StdinStdout, problem.summary.mode)
            assertEquals("easy", problem.summary.difficulty)
            assertEquals("default", problem.domainId)
            assertEquals("", problem.statement)
            assertTrue(problem.published)
            assertTrue(problem.summary.revisionId.isNotBlank())
            assertTrue(uuidRegex.matches(problem.summary.revisionId))
            assertTrue(problem.summary.revisionId != "spring-doc-9002")
            println("TC77_ANDROID_API_CLIENT_PROBLEM=OK:9002")

            expectApiError("PROBLEM_NOT_FOUND", 404) {
                apiClient.getProblem(9003, "default", accessToken = null)
            }
            println("TC77_ANDROID_API_CLIENT_PROBLEM_DRAFT=404:PROBLEM_NOT_FOUND")

            // 7) Bearer bookmark toggle through production client with auto-attached SessionManager token.
            val bearerStates = mutableListOf<String>()
            for (desired in listOf(true, false, true)) {
                val result = apiClient.setBookmark(9002, desired, accessToken = null)
                assertEquals(9002, result.problemId)
                assertEquals(desired, result.bookmarked)
                assertEquals(200, result.httpStatus)
                bearerStates.add("${result.httpStatus}:${result.bookmarked}")
            }
            assertEquals(listOf("200:true", "200:false", "200:true"), bearerStates)
            println("TC77_ANDROID_API_CLIENT_BEARER_BOOKMARK=${bearerStates.joinToString(",")}")

            // 8) Cookie session + CSRF bookmark through production CookieJar transport (no Bearer).
            val cookieJar = InMemoryCookieJar()
            val cookieApi = OkHttpApiClient(baseUrl, cookieJar = cookieJar)
            val cookieLogin = cookieApi.login(username, password)
            assertEquals(200, cookieLogin.httpStatus)
            assertTrue(cookieLogin.csrfToken.isNotBlank())
            assertNotNull(cookieLogin.bearerToken)
            assertTrue(cookieJar.cookieValue("codenavi_sid").orEmpty().isNotBlank())
            assertEquals(cookieLogin.csrfToken, cookieJar.cookieValue("codenavi_csrf"))
            val cookieSession = cookieApi.getSession(null)
            assertEquals(login.accountId, cookieSession.accountId)
            assertEquals("default", cookieSession.domainId)
            assertEquals(displayName, cookieSession.username)
            assertEquals(cookieLogin.csrfToken, cookieSession.csrfToken)
            assertTrue(cookieSession.authenticated)
            println("TC77_ANDROID_API_CLIENT_SESSION_COOKIE=OK")

            val cookieBookmark = cookieApi.setBookmark(9004, true, accessToken = null)
            assertEquals(9004, cookieBookmark.problemId)
            assertTrue(cookieBookmark.bookmarked)
            assertEquals(200, cookieBookmark.httpStatus)
            println("TC77_ANDROID_API_CLIENT_COOKIE_CSRF_BOOKMARK=200:${cookieBookmark.bookmarked}")

            // Same cookies but a client with no remembered CSRF token -> Spring rejects 403 CSRF_INVALID.
            val noCsrfApi = OkHttpApiClient(baseUrl, cookieJar = cookieJar)
            expectApiError("CSRF_INVALID", 403) {
                noCsrfApi.setBookmark(9002, true, accessToken = null)
            }
            println("TC77_ANDROID_API_CLIENT_COOKIE_NO_CSRF=403:CSRF_INVALID")

            // 9) Bearer logout revokes the live session and clears local jar; SessionManager clears tokens.
            assertTrue(apiClient.logout(accessToken = null))
            assertNull(apiJar.cookieValue("codenavi_sid"))
            println("TC77_ANDROID_API_CLIENT_LOGOUT=true")
            expectApiError("TOKEN_INVALID", 401) {
                apiClient.getSession(loginToken)
            }
            println("TC77_ANDROID_API_CLIENT_SESSION_AFTER_LOGOUT=401:TOKEN_INVALID")

            sessionManager.logout()
            assertNull(tokenStore.getTokens(login.accountId))
            assertNull(sessionManager.currentSession)
            assertNull(sessionManager.tokenStoreAccessTokenForCheck())
            println("TC77_ANDROID_SESSION_MANAGER_LOGOUT_CLEARED=true")

            // 10) Cookie+CSRF logout through production client and guest confirmation.
            assertTrue(cookieApi.logout(accessToken = null))
            assertNull(cookieJar.cookieValue("codenavi_sid"))
            println("TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT=true")
            val afterCookieLogout = cookieApi.getSession(null)
            assertNull(afterCookieLogout.accountId)
            assertFalse(afterCookieLogout.authenticated)
            assertEquals("", afterCookieLogout.csrfToken)
            println("TC77_ANDROID_API_CLIENT_COOKIE_LOGOUT_GUEST=OK")

            println("TC77_ANDROID_API_CLIENT_SPRING_COMPATIBLE=true")
        }
    }
}

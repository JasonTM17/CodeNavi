package dev.codenavi.app.core.network

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import java.net.InetSocketAddress
import java.util.Collections
import kotlinx.coroutines.runBlocking
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SpringCompatDualContractTest {
    private data class RecordedRequest(
        val method: String,
        val path: String,
        val query: String?,
        val headers: Map<String, String>,
        val body: String,
    )

    private fun expectContractError(expectedCode: String, expectedField: String?, block: () -> Unit) {
        try {
            block()
            fail("Expected $expectedCode at $expectedField but succeeded")
        } catch (e: ContractViolationException) {
            assertEquals(expectedCode, e.errorCode)
            assertEquals(expectedField, e.field)
        }
    }

    private fun startServer(): HttpServer {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        assertTrue("ephemeral port must never be 8888", server.address.port != 8888)
        return server
    }

    private fun HttpExchange.record(): RecordedRequest {
        val body = requestBody.readAllBytes().toString(Charsets.UTF_8)
        val flatHeaders = HashMap<String, String>()
        for ((key, values) in requestHeaders.entries) {
            flatHeaders[key.lowercase()] = values.joinToString(",")
        }
        val req = RecordedRequest(
            method = requestMethod,
            path = requestURI.path,
            query = requestURI.query,
            headers = flatHeaders,
            body = body,
        )
        return req
    }

    private fun HttpExchange.sendJson(status: Int, body: String, extraHeaders: List<Pair<String, String>> = emptyList()) {
        responseHeaders.set("Content-Type", "application/json; charset=utf-8")
        for ((name, value) in extraHeaders) responseHeaders.add(name, value)
        val bytes = body.toByteArray(Charsets.UTF_8)
        sendResponseHeaders(status, bytes.size.toLong())
        responseBody.use { it.write(bytes) }
    }

    @Test
    fun strictMobileV1DecodersRemainStrictWhileSpringCompatBridgeAcceptsSpringShapes() {
        val springBearerSession =
            """{"authenticated":true,"domainId":"default","uid":2,"username":"an","roles":["learner"],"user":{"id":2,"name":"An"},"permissions":{"author":false,"publish":false,"rejudge":false}}"""
        expectContractError("MISSING_REQUIRED_FIELD", "csrfToken") {
            WireCodec.decodeSession(springBearerSession)
        }
        val springPage =
            """{"items":[{"docId":9002,"slug":"a","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"A","tags":[],"sortKey":9002}],"nextDocId":null,"nextSortKey":null}"""
        expectContractError("MISSING_REQUIRED_FIELD", "total") {
            WireCodec.decodeCatalogPage(springPage)
        }
        val springCard =
            """{"docId":9002,"slug":"a","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"A","tags":[],"sortKey":9002}"""
        expectContractError("MISSING_REQUIRED_FIELD", "problemId") {
            WireCodec.decodeProblemSummary(springCard)
        }
        expectContractError("MISSING_REQUIRED_FIELD", "problemId") {
            WireCodec.decodeProblemDetail(springPage)
        }

        // Spring guest session: csrfToken absent, domainId null, user null.
        val guest = SpringCompatCodec.decodeDualSession(
            """{"authenticated":false,"domainId":null,"permissions":{"author":false,"publish":false,"rejudge":false},"roles":[],"uid":null,"user":null,"username":null}""",
        )
        assertNull(guest.user)
        assertEquals("default", guest.domainId)
        assertEquals("", guest.csrfToken)
        assertFalse(guest.permissions.author)

        // Spring Bearer session: csrfToken absent, authenticated user/permissions present.
        val bearer = SpringCompatCodec.decodeDualSession(springBearerSession)
        assertEquals(2, bearer.user?.id)
        assertEquals("An", bearer.user?.name)
        assertEquals("", bearer.csrfToken)

        // Spring cookie session keeps its csrfToken; Node-shaped session still decodes.
        val cookie = SpringCompatCodec.decodeDualSession(
            """{"authenticated":true,"domainId":"school","uid":3,"user":{"id":3,"name":"Bình"},"csrfToken":"csrf-cookie-3","permissions":{"author":true,"publish":false,"rejudge":false}}""",
        )
        assertEquals("school", cookie.domainId)
        assertEquals("csrf-cookie-3", cookie.csrfToken)
        assertTrue(cookie.permissions.author)
        val node = SpringCompatCodec.decodeDualSession(
            """{"domainId":"default","csrfToken":"csrf-node-1","permissions":{"author":false,"publish":false,"rejudge":false},"user":null}""",
        )
        assertEquals("csrf-node-1", node.csrfToken)

        // Required values stay strict in compat mode.
        expectContractError("MISSING_REQUIRED_FIELD", "user") {
            SpringCompatCodec.decodeDualSession(
                """{"domainId":"default","permissions":{"author":false,"publish":false,"rejudge":false}}""",
            )
        }
        expectContractError("MISSING_REQUIRED_FIELD", "permissions") {
            SpringCompatCodec.decodeDualSession("""{"domainId":"default","user":null}""")
        }
        expectContractError("INVALID_FIELD_TYPE", "id") {
            SpringCompatCodec.decodeDualSession(
                """{"domainId":"default","user":{"id":"u-1","name":"An"},"permissions":{"author":false,"publish":false,"rejudge":false}}""",
            )
        }
        expectContractError("INVALID_FIELD_TYPE", "csrfToken") {
            SpringCompatCodec.decodeDualSession(
                """{"domainId":"default","csrfToken":null,"user":null,"permissions":{"author":false,"publish":false,"rejudge":false}}""",
            )
        }
    }

    @Test
    fun springCatalogAndDetailCompatMappingAndNodeMissingTotalFallback() {
        val springPage =
            """{"items":[{"docId":9002,"slug":"a","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"Bài A","tags":["x"],"sortKey":9002},{"docId":9004,"slug":"b","pillar":"algorithm","mode":"distributed_batch","difficulty":"medium","title":"Bài B","tags":[],"sortKey":9004}],"nextDocId":null,"nextSortKey":null}"""
        val (items, meta) = SpringCompatCodec.decodeDualCatalogPage(springPage)
        assertEquals(2, items.size)
        assertEquals(2, meta.first)
        assertEquals(1, meta.second)
        assertEquals(2, meta.third)
        assertEquals(9002, items[0].problemId)
        assertEquals("spring-doc-9002", items[0].revisionId)
        assertNull(items[0].bestStars)
        assertFalse(items[0].bookmarked)
        assertEquals("Bài A", items[0].title)
        assertEquals(ProblemMode.StdinStdout, items[0].mode)
        assertEquals(ProblemMode.Unknown, items[1].mode)
        assertEquals("distributed_batch", items[1].modeRaw)
        assertTrue(items[1].enumDegraded)

        val activeRevision = "019b1000-0000-7000-8000-000000000001"
        val springDetail =
            """{"docId":9002,"slug":"a","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"Bài A","tags":[],"activeRevisionId":"$activeRevision"}"""
        val detail = SpringCompatCodec.decodeDualProblemDetail(springDetail, domainId = "school")
        assertEquals(9002, detail.summary.problemId)
        assertEquals(activeRevision, detail.summary.revisionId)
        assertEquals("", detail.statement)
        assertTrue(detail.published)
        assertEquals("school", detail.domainId)

        val nullRevisionDetail =
            """{"docId":9004,"slug":"b","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"Bài B","tags":[],"activeRevisionId":null}"""
        assertEquals("spring-doc-9004", SpringCompatCodec.decodeDualProblemDetail(nullRevisionDetail).summary.revisionId)

        val nodePageWithoutTotal =
            """{"items":[{"problemId":1,"title":"Bài 1","mode":"stdin_stdout","difficulty":"easy","revisionId":"rev-1","bestStars":null,"bookmarked":false}],"page":1,"pageSize":100}"""
        expectContractError("MISSING_REQUIRED_FIELD", "total") {
            WireCodec.decodeCatalogPage(nodePageWithoutTotal)
        }
        val (nodeItems, nodeMeta) = SpringCompatCodec.decodeDualCatalogPage(nodePageWithoutTotal)
        assertEquals(1, nodeItems.size)
        assertEquals(1, nodeMeta.first)
        assertEquals(1, nodeMeta.second)
        assertEquals(100, nodeMeta.third)

        val nodeDetail =
            """{"problemId":1,"title":"Bài 1","mode":"stdin_stdout","difficulty":"easy","revisionId":"rev-1","bestStars":null,"bookmarked":false,"statement":{"vi":"Đề tiếng Việt","en":"English statement"},"published":true}"""
        val decodedNodeDetail = SpringCompatCodec.decodeDualProblemDetail(nodeDetail)
        assertEquals(1, decodedNodeDetail.summary.problemId)
        assertEquals("Đề tiếng Việt", decodedNodeDetail.statement)
        assertEquals("rev-1", decodedNodeDetail.summary.revisionId)

        expectContractError("MISSING_REQUIRED_FIELD", "docId") {
            SpringCompatCodec.decodeDualCatalogPage(
                """{"items":[{"slug":"a","title":"A","mode":"stdin_stdout","difficulty":"easy"}],"nextDocId":null,"nextSortKey":null}""",
            )
        }
        expectContractError("INVALID_FIELD_TYPE", "title") {
            SpringCompatCodec.decodeDualCatalogPage(
                """{"items":[{"docId":9002,"title":null,"mode":"stdin_stdout","difficulty":"easy"}],"nextDocId":null,"nextSortKey":null}""",
            )
        }
    }

    @Test
    fun authSessionAndBookmarkDecodersSupportSpringAndNodeShapes() {
        val springAuth =
            """{"ok":true,"authenticated":true,"domainId":"default","uid":2,"username":"learner","roles":["learner"],"user":{"id":2,"name":"Học viên"},"csrfToken":"csrf-token-1","permissions":{"author":false,"publish":false,"rejudge":false},"session":{"domainId":"default","uid":2,"username":"learner","displayName":"Học viên","roles":["learner"]},"token":"codenavi-api.${"a".repeat(64)}"}"""
        val auth = SpringCompatCodec.decodeAuthSession(springAuth, httpStatus = 201)
        assertEquals(201, auth.httpStatus)
        assertTrue(auth.authenticated)
        assertEquals("default", auth.domainId)
        assertEquals("2", auth.accountId)
        assertEquals("learner", auth.username)
        assertEquals("Học viên", auth.displayName)
        assertEquals(listOf("learner"), auth.roles)
        assertEquals("csrf-token-1", auth.csrfToken)
        assertEquals("codenavi-api.${"a".repeat(64)}", auth.bearerToken)
        assertFalse(auth.permissions.author)

        val nodeAuth = """{"ok":true,"user":{"id":1,"name":"Học viên Node"},"csrfToken":"csrf-node-2"}"""
        val node = SpringCompatCodec.decodeAuthSession(nodeAuth, httpStatus = 200)
        assertEquals(200, node.httpStatus)
        assertEquals("default", node.domainId)
        assertEquals("1", node.accountId)
        assertNull(node.username)
        assertEquals("Học viên Node", node.displayName)
        assertNull(node.bearerToken)
        assertEquals("", node.roles.joinToString(","))
        assertFalse(node.permissions.publish)

        expectContractError("AUTH_NOT_OK", "ok") {
            SpringCompatCodec.decodeAuthSession("""{"ok":false,"user":{"id":1,"name":"X"},"csrfToken":"c"}""", 200)
        }
        expectContractError("MISSING_REQUIRED_FIELD", "csrfToken") {
            SpringCompatCodec.decodeAuthSession("""{"ok":true,"user":{"id":1,"name":"X"}}""", 200)
        }
        expectContractError("INVALID_FIELD_TYPE", "token") {
            SpringCompatCodec.decodeAuthSession(
                """{"ok":true,"user":{"id":1,"name":"X"},"csrfToken":"c","token":123}""",
                200,
            )
        }

        val bookmark = SpringCompatCodec.decodeBookmarkResult("""{"problemId":9002,"bookmarked":true}""", 200)
        assertEquals(BookmarkResult(9002, true, 200), bookmark)
        expectContractError("MISSING_REQUIRED_FIELD", "bookmarked") {
            SpringCompatCodec.decodeBookmarkResult("""{"problemId":9002}""", 200)
        }
        assertTrue(SpringCompatCodec.decodeOkResponse("""{"ok":true}"""))
        assertFalse(SpringCompatCodec.decodeOkResponse("""{"ok":false}"""))
    }

    @Test
    fun productionOkHttpApiClientSpeaksNodeCookieCsrfContractAgainstLocalStub() = runBlocking {
        val requests = Collections.synchronizedList(mutableListOf<RecordedRequest>())
        val server = startServer()
        server.createContext("/codenavi/api/v1/auth/login") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"ok":true,"user":{"id":7,"name":"An"},"csrfToken":"csrf-node-123"}""",
                listOf("Set-Cookie" to "codenavi_sid=node-sid-1; Path=/; HttpOnly"),
            )
        }
        server.createContext("/codenavi/api/v1/auth/session") { exchange ->
            requests.add(exchange.record())
            val cookie = exchange.requestHeaders.getFirst("Cookie").orEmpty()
            if (cookie.contains("codenavi_sid=node-sid-1")) {
                exchange.sendJson(
                    200,
                    """{"domainId":"default","csrfToken":"csrf-node-123","user":{"id":7,"name":"An"},"permissions":{"author":false,"publish":false,"rejudge":false}}""",
                )
            } else {
                exchange.sendJson(
                    200,
                    """{"domainId":"default","csrfToken":"csrf-node-guest","user":null,"permissions":{"author":false,"publish":false,"rejudge":false}}""",
                )
            }
        }
        server.createContext("/codenavi/api/v1/catalog/problems/10/bookmark") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(200, """{"problemId":10,"bookmarked":true}""")
        }
        server.createContext("/codenavi/api/v1/catalog/problems/10") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"problemId":10,"title":"Bài 10","mode":"stdin_stdout","difficulty":"easy","revisionId":"rev-10","bestStars":null,"bookmarked":true,"statement":{"vi":"Đề 10","en":"Statement 10"},"published":true}""",
            )
        }
        server.createContext("/codenavi/api/v1/catalog/problems") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"items":[{"problemId":1,"title":"Bài 1","mode":"stdin_stdout","difficulty":"easy","revisionId":"rev-1","bestStars":null,"bookmarked":false}],"total":1,"page":1,"pageSize":100}""",
            )
        }
        server.createContext("/codenavi/api/v1/auth/logout") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"ok":true}""",
                listOf("Set-Cookie" to "codenavi_sid=; Path=/; Max-Age=0"),
            )
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val client = OkHttpApiClient(baseUrl)

            val login = client.login("an", "password-an")
            assertEquals(200, login.httpStatus)
            assertTrue(login.authenticated)
            assertEquals("default", login.domainId)
            assertEquals("7", login.accountId)
            assertNull(login.username)
            assertEquals("An", login.displayName)
            assertEquals("csrf-node-123", login.csrfToken)
            assertNull(login.bearerToken)
            assertFalse(login.permissions.author)

            val session = client.getSession(null)
            assertEquals("7", session.accountId)
            assertEquals("default", session.domainId)
            assertEquals("csrf-node-123", session.csrfToken)
            assertTrue(session.authenticated)

            val catalog = client.getCatalog("7", "default", null)
            assertEquals(1, catalog.size)
            assertEquals(1, catalog[0].problemId)
            assertEquals("Bài 1", catalog[0].title)

            val detail = client.getProblem(10, "default", null)
            assertEquals(10, detail.summary.problemId)
            assertEquals("Đề 10", detail.statement)
            assertEquals("rev-10", detail.summary.revisionId)
            assertTrue(detail.summary.bookmarked)
            assertTrue(detail.published)

            val bookmark = client.setBookmark(10, true, null)
            assertEquals(BookmarkResult(10, true, 200), bookmark)

            assertTrue(client.logout())
            val afterLogout = client.getSession(null)
            assertNull(afterLogout.accountId)
            assertFalse(afterLogout.authenticated)
            assertEquals("csrf-node-guest", afterLogout.csrfToken)

            val loginReq = requests.first { it.method == "POST" && it.path.endsWith("/login") }
            assertEquals("""{"username":"an","password":"password-an"}""", loginReq.body)
            assertEquals("native", loginReq.headers["x-codenavi-client"])
            assertTrue(loginReq.headers["content-type"].orEmpty().startsWith("application/json"))

            val sessionReq = requests.first { it.method == "GET" && it.path.endsWith("/codenavi/api/v1/auth/session") }
            assertTrue(sessionReq.headers["cookie"].orEmpty().contains("codenavi_sid=node-sid-1"))
            assertNull(sessionReq.headers["authorization"])

            val catalogReq = requests.first { it.method == "GET" && it.path.endsWith("/catalog/problems") }
            val query = catalogReq.query.orEmpty()
            assertTrue(query.contains("page=1"))
            assertTrue(query.contains("pageSize=100"))
            assertTrue(query.contains("limit=100"))
            assertNull(catalogReq.headers["authorization"])

            val bookmarkReq = requests.first { it.method == "POST" && it.path.endsWith("/bookmark") }
            assertEquals("csrf-node-123", bookmarkReq.headers["x-codenavi-csrf"])
            assertEquals(baseUrl, bookmarkReq.headers["origin"])
            assertTrue(bookmarkReq.headers["cookie"].orEmpty().contains("codenavi_sid=node-sid-1"))
            assertEquals("""{"bookmarked":true}""", bookmarkReq.body)
            assertTrue(bookmarkReq.headers["content-type"].orEmpty().startsWith("application/json"))
            assertNull(bookmarkReq.headers["authorization"])

            val logoutReq = requests.first { it.method == "POST" && it.path.endsWith("/logout") }
            assertEquals("csrf-node-123", logoutReq.headers["x-codenavi-csrf"])
            assertEquals(baseUrl, logoutReq.headers["origin"])
            assertTrue(logoutReq.headers["cookie"].orEmpty().contains("codenavi_sid=node-sid-1"))
            assertEquals("{}", logoutReq.body)
            assertTrue(logoutReq.headers["content-type"].orEmpty().startsWith("application/json"))

            val afterLogoutSession = requests.last { it.method == "GET" && it.path.endsWith("/codenavi/api/v1/auth/session") }
            assertFalse(afterLogoutSession.headers["cookie"].orEmpty().contains("codenavi_sid=node-sid-1"))
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun productionOkHttpApiClientAutoAttachesBearerFromSessionManagerTokenStore() = runBlocking {
        val requests = Collections.synchronizedList(mutableListOf<RecordedRequest>())
        val token = "codenavi-api." + "a".repeat(64)
        val server = startServer()
        server.createContext("/codenavi/api/v1/auth/login") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"ok":true,"authenticated":true,"domainId":"school","uid":9,"username":"binh","roles":["author"],"user":{"id":9,"name":"Bình"},"csrfToken":"csrf-spring-123","permissions":{"author":true,"publish":true,"rejudge":false},"session":{"domainId":"school","uid":9,"username":"binh","displayName":"Bình","roles":["author"]},"token":"$token"}""",
            )
        }
        server.createContext("/codenavi/api/v1/auth/session") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"authenticated":true,"domainId":"school","uid":9,"username":"binh","roles":["author"],"user":{"id":9,"name":"Bình"},"permissions":{"author":true,"publish":true,"rejudge":false},"session":{"domainId":"school","uid":9,"username":"binh","displayName":"Bình","roles":["author"]}}""",
            )
        }
        server.createContext("/codenavi/api/v1/catalog/problems/42/bookmark") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(200, """{"problemId":42,"bookmarked":true}""")
        }
        server.createContext("/codenavi/api/v1/catalog/problems") { exchange ->
            requests.add(exchange.record())
            exchange.sendJson(
                200,
                """{"items":[{"docId":42,"slug":"s-42","pillar":"algorithm","mode":"stdin_stdout","difficulty":"easy","title":"Bài 42","tags":[],"sortKey":42}],"nextDocId":null,"nextSortKey":null}""",
            )
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val client = OkHttpApiClient(baseUrl)
            val tokenStore = InMemoryTokenStore()
            val sessionManager = SessionManager(
                apiClient = client,
                tokenStore = tokenStore,
                workCanceller = WorkCanceller { },
                cacheCleaner = CacheCleaner { },
            )

            val auth = client.login("binh", "password-binh")
            assertEquals(200, auth.httpStatus)
            assertEquals("school", auth.domainId)
            assertEquals("9", auth.accountId)
            assertEquals("Bình", auth.displayName)
            assertEquals(listOf("author"), auth.roles)
            assertEquals("csrf-spring-123", auth.csrfToken)
            assertEquals(token, auth.bearerToken)
            assertTrue(auth.permissions.author)
            assertTrue(auth.permissions.publish)
            assertFalse(auth.permissions.rejudge)

            sessionManager.login(auth.accountId, auth.domainId, auth.toTokenBundle())
            assertEquals(token, tokenStore.getTokens("9")?.accessToken)
            assertEquals(token, sessionManager.tokenStoreAccessTokenForCheck())

            val catalog = client.getCatalog("9", "school", null)
            assertEquals(1, catalog.size)
            assertEquals(42, catalog[0].problemId)
            assertEquals("spring-doc-42", catalog[0].revisionId)
            assertEquals("Bài 42", catalog[0].title)
            assertEquals(ProblemMode.StdinStdout, catalog[0].mode)
            assertNull(catalog[0].bestStars)
            assertFalse(catalog[0].bookmarked)

            val session = client.getSession(null)
            assertEquals("9", session.accountId)
            assertEquals("school", session.domainId)
            assertEquals("", session.csrfToken)
            assertEquals("Bình", session.username)
            assertTrue(session.permissions.author)
            assertTrue(session.permissions.publish)
            assertFalse(session.permissions.rejudge)
            assertTrue(session.authenticated)

            val bookmark = client.setBookmark(42, true, null)
            assertEquals(BookmarkResult(42, true, 200), bookmark)

            val loginReq = requests.first { it.method == "POST" && it.path.endsWith("/login") }
            assertEquals("""{"username":"binh","password":"password-binh"}""", loginReq.body)
            val catalogReq = requests.first { it.method == "GET" && it.path.endsWith("/catalog/problems") }
            assertEquals("Bearer $token", catalogReq.headers["authorization"])
            assertNull(catalogReq.headers["x-codenavi-csrf"])
            val sessionReq = requests.first { it.method == "GET" && it.path.endsWith("/codenavi/api/v1/auth/session") }
            assertEquals("Bearer $token", sessionReq.headers["authorization"])
            val bookmarkReq = requests.first { it.method == "POST" && it.path.endsWith("/bookmark") }
            assertEquals("Bearer $token", bookmarkReq.headers["authorization"])
            assertNull(bookmarkReq.headers["x-codenavi-csrf"])
            assertEquals("""{"bookmarked":true}""", bookmarkReq.body)

            sessionManager.logout()
            assertNull(tokenStore.getTokens("9"))
            assertNull(sessionManager.tokenStoreAccessTokenForCheck())
            val catalogAfterLogout = client.getCatalog("9", "school", null)
            assertEquals(1, catalogAfterLogout.size)
            val catalogAfterLogoutReq = requests.last { it.method == "GET" && it.path.endsWith("/catalog/problems") }
            assertNull(catalogAfterLogoutReq.headers["authorization"])
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun fakeApiClientImplementsExtendedSurfaceAndCookieJarHonorsSecureLoopbackRules() = runBlocking {
        val fake = FakeApiClient()
        val registered = fake.register("newuser", "password-123", "New User")
        assertEquals(201, registered.httpStatus)
        assertEquals("newuser", registered.username)
        assertEquals("New User", registered.displayName)
        assertEquals(1, fake.authGateway.registerCalls.get())
        val loggedIn = fake.login("newuser", "password-123")
        assertEquals(200, loggedIn.httpStatus)
        assertEquals(1, fake.authGateway.loginCalls.get())
        val bookmark = fake.setBookmark(5, true, loggedIn.bearerToken)
        assertEquals(BookmarkResult(5, true, 200), bookmark)
        assertTrue(fake.authGateway.bookmarkStates.getValue(5))
        assertEquals(1, fake.authGateway.bookmarkCalls.get())
        assertTrue(fake.logout(loggedIn.bearerToken))
        assertEquals(1, fake.authGateway.logoutCalls.get())

        val jar = InMemoryCookieJar()
        val loopbackUrl = "http://127.0.0.1:18080/codenavi/api/v1/auth/session".toHttpUrl()
        val secureCookie = Cookie.parse(loopbackUrl, "codenavi_sid=abc; Path=/; HttpOnly; Secure")
            ?: throw AssertionError("test cookie must parse")
        jar.saveFromResponse(loopbackUrl, listOf(secureCookie))
        assertEquals("abc", jar.cookieValue("codenavi_sid"))
        assertEquals(1, jar.loadForRequest(loopbackUrl).size)

        val nonLoopbackHttp = "http://example.test/codenavi/api/v1/auth/session".toHttpUrl()
        val nonLoopbackHttps = "https://example.test/codenavi/api/v1/auth/session".toHttpUrl()
        val externalSecure = Cookie.parse(nonLoopbackHttps, "ext=v; Path=/; Secure")
            ?: throw AssertionError("external test cookie must parse")
        jar.saveFromResponse(nonLoopbackHttps, listOf(externalSecure))
        assertFalse(jar.loadForRequest(nonLoopbackHttp).any { it.name == "ext" })
        assertTrue(jar.loadForRequest(nonLoopbackHttps).any { it.name == "ext" })
        jar.clear()
        assertNull(jar.cookieValue("codenavi_sid"))
        assertTrue(jar.loadForRequest(loopbackUrl).isEmpty())
    }
}

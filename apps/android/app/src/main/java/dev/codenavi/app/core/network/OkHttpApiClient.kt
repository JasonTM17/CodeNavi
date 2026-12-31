package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemSummary
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Production OkHttp transport for both the locked mobile-v1 (Node) contract and the Spring
 * Boot projections. Session JSON responses carry Cache-Control: no-store (policy §3.7), so HTTP
 * caching is disabled and tokens are attached per request.
 *
 * Auth transport choice (see [CanonicalHttpTransport]):
 *  - Native Android uses the Spring Bearer token (`X-CodeNavi-Client: native` -> `codenavi-api.<sid>`)
 *    stored by SessionManager/TokenStore and resolved through [SessionTokenBinding] when a caller
 *    passes a null token. Bearer requests need no CSRF header.
 *  - Cookie sessions (Node always, Spring web/cookie mode) are supported through [InMemoryCookieJar]
 *    plus the double-submit `X-CodeNavi-CSRF` header and same-origin `Origin` header on unsafe requests.
 *  - Cookie jar state and stored CSRF token are cleared on logout and never persisted to disk.
 */
class OkHttpApiClient(
    private val transport: CanonicalHttpTransport,
) : ApiClient, SessionTokenBinding {
    constructor(
        baseUrl: String,
        client: OkHttpClient? = null,
        cookieJar: CookieJar = InMemoryCookieJar(),
    ) : this(CanonicalHttpTransport(baseUrl, client, cookieJar))

    private val jsonMedia = "application/json".toMediaType()

    override fun bindSessionTokenProvider(provider: suspend () -> String?) {
        transport.bindSessionTokenProvider(provider)
    }

    override suspend fun getCatalog(accountId: String, domainId: String, accessToken: String?): List<ProblemSummary> {
        val bearer = transport.resolveBearer(accessToken)
        val items = mutableListOf<ProblemSummary>()
        val seenCursors = mutableSetOf<Pair<Int, Int>>()
        var afterSortKey: Int? = null
        var afterDocId: Int? = null
        var pagesFetched = 0
        while (pagesFetched < MAX_CATALOG_PAGES) {
            pagesFetched += 1
            val query = buildString {
                append("page=1&pageSize=100&limit=100")
                if (afterSortKey != null && afterDocId != null) {
                    append("&afterSortKey=$afterSortKey&afterDocId=$afterDocId")
                }
            }
            val url = "${transport.origin}/codenavi/api/v1/catalog/problems?$query"
            val req = Request.Builder().url(url).get()
                .header("X-CodeNavi-Client", "android/1")
                .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
                .build()
            val resp = transport.execute(req)
            transport.throwIfHttpError(resp)
            val page = SpringCompatCodec.decodeDualCatalogPageWithCursor(resp.body)
            items.addAll(page.items)
            val nextSortKey = page.nextSortKey
            val nextDocId = page.nextDocId
            if (nextSortKey == null || nextDocId == null || page.items.isEmpty()) break
            if (!seenCursors.add(nextSortKey to nextDocId)) break
            afterSortKey = nextSortKey
            afterDocId = nextDocId
        }
        return items
    }

    private companion object {
        const val MAX_CATALOG_PAGES = 1_000
    }

    override suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail {
        require(problemId > 0) { "problemId must be positive" }
        val bearer = transport.resolveBearer(accessToken)
        val req = Request.Builder().url("${transport.origin}/codenavi/api/v1/catalog/problems/$problemId").get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .build()
        val resp = transport.execute(req)
        transport.throwIfHttpError(resp)
        return SpringCompatCodec.decodeDualProblemDetail(resp.body, domainId = domainId)
    }

    override suspend fun getSession(accessToken: String?): SessionCheck {
        val bearer = transport.resolveBearer(accessToken)
        val req = Request.Builder().url("${transport.origin}/codenavi/api/v1/auth/session").get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .build()
        val resp = transport.execute(req)
        transport.throwIfHttpError(resp)
        val session = SpringCompatCodec.decodeDualSession(resp.body)
        transport.rememberCsrf(session.csrfToken)
        transport.rememberCsrfFromJar()
        return SessionCheck(
            accountId = session.user?.id?.toString(),
            domainId = session.domainId,
            username = session.user?.name,
            csrfToken = session.csrfToken,
            permissions = session.permissions,
            authenticated = session.user != null,
        )
    }

    override suspend fun refreshTokens(refreshToken: String): TokenBundle {
        // Spring exposes no native refresh grant: the OAuth token exchange is not routed. Never
        // invent an absent contract — a 401 Bearer session escalates to interactive re-authentication.
        throw ApiException("REAUTH_REQUIRED", 401)
    }

    override suspend fun register(username: String, password: String, displayName: String?): AuthSession {
        val body: JsonObject = buildJsonObject {
            put("username", username)
            put("password", password)
            if (!displayName.isNullOrBlank()) put("displayName", displayName)
        }
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1/auth/register")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "native")
        transport.applyCookieAuthHeaders(builder, bearer = null)
        val resp = transport.execute(builder.build())
        transport.throwIfHttpError(resp)
        val auth = SpringCompatCodec.decodeAuthSession(resp.body, httpStatus = resp.status)
        transport.rememberCsrf(auth.csrfToken)
        transport.rememberCsrfFromJar()
        return auth
    }

    override suspend fun login(username: String, password: String): AuthSession {
        val body: JsonObject = buildJsonObject {
            put("username", username)
            put("password", password)
        }
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1/auth/login")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "native")
        transport.applyCookieAuthHeaders(builder, bearer = null)
        val resp = transport.execute(builder.build())
        transport.throwIfHttpError(resp)
        val auth = SpringCompatCodec.decodeAuthSession(resp.body, httpStatus = resp.status)
        transport.rememberCsrf(auth.csrfToken)
        transport.rememberCsrfFromJar()
        return auth
    }

    override suspend fun logout(accessToken: String?): Boolean {
        val bearer = transport.resolveBearer(accessToken)
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1/auth/logout")
            .post("{}".toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        transport.applyCookieAuthHeaders(builder, bearer)
        try {
            val resp = transport.execute(builder.build())
            transport.throwIfHttpError(resp)
            val ok = SpringCompatCodec.decodeOkResponse(resp.body)
            if (!ok) throw ApiException("LOGOUT_FAILED", 502, requestId = resp.requestId)
            return true
        } finally {
            // Always drop client cookies/CSRF token even if remote logout fails (offline/401/5xx).
            transport.clearLocalSessionState()
        }
    }

    override suspend fun setBookmark(problemId: Int, bookmarked: Boolean, accessToken: String?): BookmarkResult {
        require(problemId > 0) { "problemId must be positive" }
        val bearer = transport.resolveBearer(accessToken)
        val body: JsonObject = buildJsonObject {
            put("bookmarked", bookmarked)
        }
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1/catalog/problems/$problemId/bookmark")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        transport.applyCookieAuthHeaders(builder, bearer)
        val resp = transport.execute(builder.build())
        transport.throwIfHttpError(resp)
        return SpringCompatCodec.decodeBookmarkResult(resp.body, httpStatus = resp.status)
    }
}

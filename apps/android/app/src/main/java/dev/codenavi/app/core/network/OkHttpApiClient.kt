package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemSummary
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/**
 * Production OkHttp transport for both the locked mobile-v1 (Node) contract and the Spring
 * Boot projections. Session JSON responses carry Cache-Control: no-store (policy §3.7), so HTTP
 * caching is disabled and tokens are attached per request.
 *
 * Auth transport choice:
 *  - Native Android uses the Spring Bearer token (`X-CodeNavi-Client: native` -> `codenavi-api.<sid>`)
 *    stored by SessionManager/TokenStore and resolved through [SessionTokenBinding] when a caller
 *    passes a null token. Bearer requests need no CSRF header.
 *  - Cookie sessions (Node always, Spring web/cookie mode) are supported through [InMemoryCookieJar]
 *    plus the double-submit `X-CodeNavi-CSRF` header and same-origin `Origin` header on unsafe requests.
 *  - Cookie jar state and stored CSRF token are cleared on logout and never persisted to disk.
 */
class OkHttpApiClient(
    private val baseUrl: String,
    client: OkHttpClient? = null,
    private val cookieJar: CookieJar = InMemoryCookieJar(),
) : ApiClient, SessionTokenBinding {
    private val json = Json { ignoreUnknownKeys = true }
    private val jsonMedia = "application/json".toMediaType()
    private val httpClient: OkHttpClient = (client ?: OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .cache(null)
        .build()
    ).newBuilder()
        .cookieJar(cookieJar)
        .build()

    @Volatile
    private var csrfToken: String? = null

    @Volatile
    private var tokenProvider: (suspend () -> String?)? = null

    override fun bindSessionTokenProvider(provider: suspend () -> String?) {
        tokenProvider = provider
    }

    private class RawResponse(val status: Int, val body: String, val requestId: String?)

    private suspend fun execute(request: Request): RawResponse = suspendCancellableCoroutine { cont ->
        val call = httpClient.newCall(request)
        cont.invokeOnCancellation { call.cancel() }
        // Async enqueue avoids NetworkOnMainThreadException when callers run on Dispatchers.Main.
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (!cont.isActive || cont.isCancelled) return
                    cont.resumeWithException(ApiException("NETWORK_OFFLINE", 0, cause = e))
                }

                override fun onResponse(call: Call, response: Response) {
                    response.use { resp ->
                        try {
                            val bodyText = resp.body?.string().orEmpty()
                            if (!cont.isActive) return
                            val rid = resp.header("X-Request-Id")
                            cont.resume(RawResponse(resp.code, bodyText, rid))
                        } catch (e: IOException) {
                            if (!cont.isActive || cont.isCancelled) return
                            cont.resumeWithException(ApiException("NETWORK_OFFLINE", 0, cause = e))
                        } catch (e: Exception) {
                            if (!cont.isCancelled) cont.resumeWithException(e)
                        }
                    }
                }
            },
        )
    }

    private fun throwIfHttpError(response: RawResponse) {
        if (response.status in 200..299) return
        val code = try {
            WireCodec.decodeErrorEnvelope(response.body).code
        } catch (_: Exception) {
            when (response.status) {
                401 -> "AUTHENTICATION_REQUIRED"
                403 -> "PERMISSION_DENIED"
                404 -> "ROUTE_NOT_FOUND"
                else -> "HTTP_${response.status}"
            }
        }
        throw ApiException(code = code, httpStatus = response.status, requestId = response.requestId)
    }

    private suspend fun resolveBearer(accessToken: String?): String? {
        if (!accessToken.isNullOrBlank()) return accessToken
        return tokenProvider?.invoke()?.takeIf { it.isNotBlank() }
    }

    private fun rememberCsrf(token: String?) {
        if (!token.isNullOrBlank()) csrfToken = token
    }

    private fun rememberCsrfFromJar() {
        val fromJar = (cookieJar as? InMemoryCookieJar)?.cookieValue("codenavi_csrf")
        if (!fromJar.isNullOrBlank()) csrfToken = fromJar
    }

    private fun applyCookieAuthHeaders(builder: Request.Builder, bearer: String?) {
        if (bearer == null) {
            csrfToken?.takeIf { it.isNotBlank() }?.let { builder.header("X-CodeNavi-CSRF", it) }
            builder.header("Origin", baseUrl.trimEnd('/'))
        }
    }

    private fun clearLocalSessionState() {
        csrfToken = null
        (cookieJar as? InMemoryCookieJar)?.clear()
    }

    override suspend fun getCatalog(accountId: String, domainId: String, accessToken: String?): List<ProblemSummary> {
        val bearer = resolveBearer(accessToken)
        val url = "$baseUrl/codenavi/api/v1/catalog/problems?page=1&pageSize=100&limit=100"
        val req = Request.Builder().url(url).get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        return SpringCompatCodec.decodeDualCatalogPage(resp.body).first
    }

    override suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail {
        require(problemId > 0) { "problemId must be positive" }
        val bearer = resolveBearer(accessToken)
        val req = Request.Builder().url("$baseUrl/codenavi/api/v1/catalog/problems/$problemId").get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        return SpringCompatCodec.decodeDualProblemDetail(resp.body, domainId = domainId)
    }

    override suspend fun getSession(accessToken: String?): SessionCheck {
        val bearer = resolveBearer(accessToken)
        val req = Request.Builder().url("$baseUrl/codenavi/api/v1/auth/session").get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (bearer != null) header("Authorization", "Bearer $bearer") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        val session = SpringCompatCodec.decodeDualSession(resp.body)
        rememberCsrf(session.csrfToken)
        rememberCsrfFromJar()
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
        val body: JsonObject = buildJsonObject {
            put("refreshToken", refreshToken)
        }
        val req = Request.Builder()
            .url("$baseUrl/oauth/token")
            .post(body.toString().toRequestBody(jsonMedia))
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        val parsed = json.parseToJsonElement(resp.body) as JsonObject
        val access = (parsed["access_token"] as? JsonPrimitive)?.content
            ?: throw ApiException("TOKEN_REFRESH_FAILED", 502)
        val refresh = (parsed["refresh_token"] as? JsonPrimitive)?.content
            ?: refreshToken
        return TokenBundle(accessToken = access, refreshToken = refresh)
    }

    override suspend fun register(username: String, password: String, displayName: String?): AuthSession {
        val body: JsonObject = buildJsonObject {
            put("username", username)
            put("password", password)
            if (!displayName.isNullOrBlank()) put("displayName", displayName)
        }
        val builder = Request.Builder()
            .url("$baseUrl/codenavi/api/v1/auth/register")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "native")
        applyCookieAuthHeaders(builder, bearer = null)
        val resp = execute(builder.build())
        throwIfHttpError(resp)
        val auth = SpringCompatCodec.decodeAuthSession(resp.body, httpStatus = resp.status)
        rememberCsrf(auth.csrfToken)
        rememberCsrfFromJar()
        return auth
    }

    override suspend fun login(username: String, password: String): AuthSession {
        val body: JsonObject = buildJsonObject {
            put("username", username)
            put("password", password)
        }
        val builder = Request.Builder()
            .url("$baseUrl/codenavi/api/v1/auth/login")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "native")
        applyCookieAuthHeaders(builder, bearer = null)
        val resp = execute(builder.build())
        throwIfHttpError(resp)
        val auth = SpringCompatCodec.decodeAuthSession(resp.body, httpStatus = resp.status)
        rememberCsrf(auth.csrfToken)
        rememberCsrfFromJar()
        return auth
    }

    override suspend fun logout(accessToken: String?): Boolean {
        val bearer = resolveBearer(accessToken)
        val builder = Request.Builder()
            .url("$baseUrl/codenavi/api/v1/auth/logout")
            .post("{}".toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        applyCookieAuthHeaders(builder, bearer)
        try {
            val resp = execute(builder.build())
            throwIfHttpError(resp)
            val ok = SpringCompatCodec.decodeOkResponse(resp.body)
            if (!ok) throw ApiException("LOGOUT_FAILED", 502, requestId = resp.requestId)
            return true
        } finally {
            // Always drop client cookies/CSRF token even if remote logout fails (offline/401/5xx).
            clearLocalSessionState()
        }
    }

    override suspend fun setBookmark(problemId: Int, bookmarked: Boolean, accessToken: String?): BookmarkResult {
        require(problemId > 0) { "problemId must be positive" }
        val bearer = resolveBearer(accessToken)
        val body: JsonObject = buildJsonObject {
            put("bookmarked", bookmarked)
        }
        val builder = Request.Builder()
            .url("$baseUrl/codenavi/api/v1/catalog/problems/$problemId/bookmark")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        applyCookieAuthHeaders(builder, bearer)
        val resp = execute(builder.build())
        throwIfHttpError(resp)
        return SpringCompatCodec.decodeBookmarkResult(resp.body, httpStatus = resp.status)
    }
}

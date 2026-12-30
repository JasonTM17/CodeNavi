package dev.codenavi.app.core.network

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** Status, body text and the headers canonical clients must preserve (`X-Request-Id`, `Retry-After`). */
class RawHttpResponse(
    val status: Int,
    val body: String,
    val requestId: String?,
    val retryAfterHeader: String? = null,
)

/**
 * Single OkHttp transport for the canonical `codenavi/api/v1` surface shared by [OkHttpApiClient] and
 * [OkHttpLearningAndTutorClient]: in-memory cookies, double-submit `X-CodeNavi-CSRF`, same-origin
 * `Origin` on unsafe requests, Bearer resolution through [SessionTokenBinding] and HTTP error
 * mapping to [ApiException]. Session secrets stay in memory only and are cleared on logout (ADR 0017).
 */
class CanonicalHttpTransport(
    private val baseUrl: String,
    client: OkHttpClient? = null,
    private val cookieJar: CookieJar = InMemoryCookieJar(),
) {
    private val httpClient: OkHttpClient = (client ?: OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .cache(null)
        .build()
    ).newBuilder()
        .cookieJar(cookieJar)
        .build()

    /** Same-origin header value: the deployment origin without a trailing slash. */
    val origin: String get() = baseUrl.trimEnd('/')

    @Volatile
    private var csrfToken: String? = null

    @Volatile
    private var tokenProvider: (suspend () -> String?)? = null

    fun bindSessionTokenProvider(provider: suspend () -> String?) {
        tokenProvider = provider
    }

    suspend fun execute(request: Request): RawHttpResponse = suspendCancellableCoroutine { cont ->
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
                            cont.resume(
                                RawHttpResponse(
                                    status = resp.code,
                                    body = bodyText,
                                    requestId = resp.header("X-Request-Id"),
                                    retryAfterHeader = resp.header("Retry-After"),
                                ),
                            )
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

    /** Maps a non-2xx response to [ApiException], preferring the canonical `error.code` envelope. */
    fun throwIfHttpError(response: RawHttpResponse) {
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

    suspend fun resolveBearer(accessToken: String?): String? {
        if (!accessToken.isNullOrBlank()) return accessToken
        return tokenProvider?.invoke()?.takeIf { it.isNotBlank() }
    }

    fun rememberCsrf(token: String?) {
        if (!token.isNullOrBlank()) csrfToken = token
    }

    fun rememberCsrfFromJar() {
        val fromJar = (cookieJar as? InMemoryCookieJar)?.cookieValue("codenavi_csrf")
        if (!fromJar.isNullOrBlank()) csrfToken = fromJar
    }

    /**
     * Cookie-mode unsafe requests need the double-submit CSRF header and a same-origin `Origin`.
     * Bearer requests need neither, so nothing is added when [bearer] is present.
     */
    fun applyCookieAuthHeaders(builder: Request.Builder, bearer: String?) {
        if (bearer == null) {
            csrfToken?.takeIf { it.isNotBlank() }?.let { builder.header("X-CodeNavi-CSRF", it) }
            builder.header("Origin", origin)
        }
    }

    fun clearLocalSessionState() {
        csrfToken = null
        (cookieJar as? InMemoryCookieJar)?.clear()
    }
}

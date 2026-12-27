package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemSummary
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Production OkHttp transport: session JSON responses carry Cache-Control: no-store (policy §3.7),
 * so HTTP cache is disabled and account token is attached per request. Coroutine cancellation
 * cancels the underlying OkHttp Call via Call.cancel().
 */
class OkHttpApiClient(
    private val baseUrl: String,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .cache(null)
        .build(),
) : ApiClient {
    private val json = Json { ignoreUnknownKeys = true }

    private class RawResponse(val status: Int, val body: String, val requestId: String?)

    private suspend fun execute(request: Request): RawResponse = suspendCancellableCoroutine { cont ->
        val call = client.newCall(request)
        cont.invokeOnCancellation { call.cancel() }
        try {
            call.execute().use { resp ->
                val bodyText = resp.body?.string().orEmpty()
                if (!cont.isActive) return@suspendCancellableCoroutine
                val rid = resp.header("X-Request-Id")
                cont.resume(RawResponse(resp.code, bodyText, rid))
            }
        } catch (e: IOException) {
            if (!cont.isActive) return@suspendCancellableCoroutine
            if (cont.isCancelled) return@suspendCancellableCoroutine
            cont.resumeWithException(ApiException("NETWORK_OFFLINE", 0, cause = e))
        } catch (e: Exception) {
            if (!cont.isCancelled) cont.resumeWithException(e)
        }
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

    override suspend fun getCatalog(accountId: String, domainId: String, accessToken: String?): List<ProblemSummary> {
        val url = "$baseUrl/codenavi/api/v1/catalog/problems?page=1&pageSize=100"
        val req = Request.Builder().url(url).get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (accessToken != null) header("Authorization", "Bearer $accessToken") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        return WireCodec.decodeProblemPage(resp.body)
    }

    override suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail {
        require(problemId > 0) { "problemId must be positive" }
        val req = Request.Builder().url("$baseUrl/codenavi/api/v1/catalog/problems/$problemId").get()
            .header("X-CodeNavi-Client", "android/1")
            .apply { if (accessToken != null) header("Authorization", "Bearer $accessToken") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        val summary = WireCodec.decodeProblemSummary(resp.body)
        return ProblemDetail(summary = summary, statement = "", domainId = domainId)
    }

    override suspend fun getSession(accessToken: String?): SessionCheck {
        val req = Request.Builder().url("$baseUrl/codenavi/api/v1/auth/session").get()
            .apply { if (accessToken != null) header("Authorization", "Bearer $accessToken") }
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        val session = WireCodec.decodeSession(resp.body)
        return SessionCheck(accountId = session.user?.id, domainId = "default")
    }

    override suspend fun refreshTokens(refreshToken: String): TokenBundle {
        val body: JsonObject = buildJsonObject {
            put("refreshToken", refreshToken)
        }
        val req = Request.Builder()
            .url("$baseUrl/oauth/token")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        val resp = execute(req)
        throwIfHttpError(resp)
        val parsed = json.parseToJsonElement(resp.body) as JsonObject
        val access = (parsed["access_token"] as? kotlinx.serialization.json.JsonPrimitive)?.content
            ?: throw ApiException("TOKEN_REFRESH_FAILED", 502)
        val refresh = (parsed["refresh_token"] as? kotlinx.serialization.json.JsonPrimitive)?.content
            ?: refreshToken
        return TokenBundle(accessToken = access, refreshToken = refresh)
    }
}

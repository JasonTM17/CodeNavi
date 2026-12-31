package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Production submission transport on the shared [CanonicalHttpTransport], so Bearer/cookie+CSRF
 * handling is identical to catalog and auth calls. Spring replies `202 SubmissionAcceptedResponse`
 * for admission and `SubmissionSummaryView` rows (array or paged envelope) for history.
 */
class OkHttpSubmissionClient(
    private val transport: CanonicalHttpTransport,
) : SubmissionClient {
    private val jsonMedia = "application/json".toMediaType()

    override suspend fun submit(
        problemId: Int,
        revisionId: String,
        runtimeId: String,
        source: String,
        idempotencyKey: String,
        purpose: String,
    ): SubmissionAcceptedDto {
        require(problemId > 0) { "problemId must be positive" }
        require(runtimeId in WireCodec.knownRuntimeIds) { "runtimeId must be a known runtime" }
        require(idempotencyKey.isNotBlank()) { "idempotencyKey must not be blank" }
        val path = if (purpose == "run") "/submissions/runs" else "/submissions"
        val body: JsonObject = buildJsonObject {
            put("problemId", problemId)
            put("revisionId", revisionId)
            put("runtimeId", runtimeId)
            put("source", source)
            put("idempotencyKey", idempotencyKey)
        }
        val bearer = transport.resolveBearer(null)
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1$path")
            .post(body.toString().toRequestBody(jsonMedia))
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        transport.applyCookieAuthHeaders(builder, bearer)
        val resp = transport.execute(builder.build())
        transport.throwIfHttpError(resp)
        return SpringCompatCodec.decodeDualSubmissionAccepted(resp.body, httpStatus = resp.status)
    }

    override suspend fun history(problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryDto {
        require(page >= 1) { "page must be >= 1" }
        require(pageSize in 1..100) { "pageSize must be in 1..100" }
        val query = buildList {
            add("page=$page")
            add("pageSize=$pageSize")
            if (problemId != null) {
                require(problemId > 0) { "problemId must be positive" }
                add("problemId=$problemId")
            }
        }.joinToString("&")
        val bearer = transport.resolveBearer(null)
        val builder = Request.Builder()
            .url("${transport.origin}/codenavi/api/v1/submissions?$query")
            .get()
            .header("X-CodeNavi-Client", "android/1")
        if (bearer != null) builder.header("Authorization", "Bearer $bearer")
        val resp = transport.execute(builder.build())
        transport.throwIfHttpError(resp)
        return SpringCompatCodec.decodeDualSubmissionHistory(resp.body)
    }
}

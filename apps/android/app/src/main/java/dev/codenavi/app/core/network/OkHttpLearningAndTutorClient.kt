package dev.codenavi.app.core.network

import kotlinx.serialization.json.JsonElement
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** `http-error-v1.schema.json` `payloadTooLarge413.maxPayloadBytes` (256 KiB draft cap). */
const val MAX_DRAFT_PAYLOAD_BYTES: Int = 262144

/** Result of `GET /codenavi/api/v1/learning/drafts/{track}/{problemId}`. */
sealed interface RemoteDraftResult {
    /** `exists=true`: the account owns a live draft for this key. */
    data class Found(val draft: TutorAndLearningWireCodec.RemoteDraftDto) : RemoteDraftResult

    /** `exists=false`: no draft yet, or the server tombstone already deleted it. */
    data class Missing(val draft: TutorAndLearningWireCodec.RemoteDraftDto) : RemoteDraftResult
}

/** Result of `PUT`/`DELETE /codenavi/api/v1/learning/drafts/{track}/{problemId}`. */
sealed interface DraftMutationOutcome {
    data class Saved(val draft: TutorAndLearningWireCodec.DraftSavedDto) : DraftMutationOutcome
    data class Deleted(val draft: TutorAndLearningWireCodec.DraftDeletedDto) : DraftMutationOutcome
    data class Conflict409(val conflict: TutorAndLearningWireCodec.DraftConflictDto) : DraftMutationOutcome
    data class RateLimited429(val retryAfterSeconds: Long?, val retryAfterHeader: String?) : DraftMutationOutcome
    data class PayloadTooLarge413(val maxPayloadBytes: Int = MAX_DRAFT_PAYLOAD_BYTES) : DraftMutationOutcome
}

/** Result of `PUT /codenavi/api/v1/learning/preferences`. */
sealed interface PreferencesMutationOutcome {
    data class Saved(val preferences: TutorAndLearningWireCodec.PreferencesDto) : PreferencesMutationOutcome
    data class Conflict409(val conflict: TutorAndLearningWireCodec.PreferencesConflictDto) : PreferencesMutationOutcome
    data class PayloadTooLarge413(val maxPayloadBytes: Int = MAX_DRAFT_PAYLOAD_BYTES) : PreferencesMutationOutcome
}

/**
 * Canonical Learning + Tutor HTTP client (learning drafts/preferences and tutor consent/ask routes).
 *
 * Shares one [CanonicalHttpTransport] with [OkHttpApiClient] so Bearer tokens, the in-memory cookie
 * jar, the double-submit `X-CodeNavi-CSRF` header and same-origin `Origin` behave identically on every
 * canonical surface. Draft writes are optimistic-lock aware: `409 DRAFT_CONFLICT` is returned as data
 * (never thrown) so recovery can keep both copies, and `429`/`503` preserve `Retry-After` for backoff.
 */
class OkHttpLearningAndTutorClient(
    private val transport: CanonicalHttpTransport,
) : SessionTokenBinding {
    constructor(
        baseUrl: String,
        client: OkHttpClient? = null,
        cookieJar: CookieJar = InMemoryCookieJar(),
    ) : this(CanonicalHttpTransport(baseUrl, client, cookieJar))

    private val jsonMedia = "application/json".toMediaType()

    override fun bindSessionTokenProvider(provider: suspend () -> String?) {
        transport.bindSessionTokenProvider(provider)
    }

    suspend fun getDraft(
        track: String,
        problemId: Int,
        language: String? = null,
        revisionId: String? = null,
    ): RemoteDraftResult {
        val request = authorized(Request.Builder().url(draftUrl(track, problemId, language, revisionId).toString()).get())
        val resp = transport.execute(request)
        transport.throwIfHttpError(resp)
        val draft = TutorAndLearningWireCodec.decodeDraftResponse(resp.body)
        return if (draft.exists) RemoteDraftResult.Found(draft) else RemoteDraftResult.Missing(draft)
    }

    suspend fun putDraft(
        track: String,
        problemId: Int,
        content: String,
        baseVersion: Long,
        language: String? = null,
        revisionId: String? = null,
    ): DraftMutationOutcome {
        val body = TutorAndLearningWireCodec.draftMutationBody(content, baseVersion, language, revisionId)
        val request = authorized(
            Request.Builder()
                .url(draftUrl(track, problemId, language, revisionId).toString())
                .put(body.toString().toRequestBody(jsonMedia)),
        )
        val resp = transport.execute(request)
        return when {
            resp.status in 200..299 -> DraftMutationOutcome.Saved(TutorAndLearningWireCodec.decodeDraftSaved(resp.body))
            resp.status == 409 -> DraftMutationOutcome.Conflict409(TutorAndLearningWireCodec.decodeDraftConflict409(resp.body))
            resp.status == 413 -> DraftMutationOutcome.PayloadTooLarge413()
            resp.status == 429 || resp.status == 503 -> DraftMutationOutcome.RateLimited429(
                retryAfterSeconds = TutorAndLearningWireCodec.decodeRetryAfterSeconds(resp.retryAfterHeader),
                retryAfterHeader = resp.retryAfterHeader,
            )
            else -> {
                transport.throwIfHttpError(resp)
                throw ApiException("HTTP_${resp.status}", resp.status, requestId = resp.requestId)
            }
        }
    }

    suspend fun deleteDraft(
        track: String,
        problemId: Int,
        baseVersion: Long? = null,
        language: String? = null,
        revisionId: String? = null,
    ): DraftMutationOutcome {
        val request = authorized(
            Request.Builder()
                .url(draftUrl(track, problemId, language, revisionId, baseVersion).toString())
                .delete(),
        )
        val resp = transport.execute(request)
        return when {
            resp.status in 200..299 -> DraftMutationOutcome.Deleted(TutorAndLearningWireCodec.decodeDraftDeleted(resp.body))
            resp.status == 409 -> DraftMutationOutcome.Conflict409(TutorAndLearningWireCodec.decodeDraftConflict409(resp.body))
            resp.status == 413 -> DraftMutationOutcome.PayloadTooLarge413()
            resp.status == 429 || resp.status == 503 -> DraftMutationOutcome.RateLimited429(
                retryAfterSeconds = TutorAndLearningWireCodec.decodeRetryAfterSeconds(resp.retryAfterHeader),
                retryAfterHeader = resp.retryAfterHeader,
            )
            else -> {
                transport.throwIfHttpError(resp)
                throw ApiException("HTTP_${resp.status}", resp.status, requestId = resp.requestId)
            }
        }
    }

    suspend fun getPreferences(): TutorAndLearningWireCodec.PreferencesDto {
        val request = authorized(Request.Builder().url(endpoint(PREFERENCES_PATH).toString()).get())
        val resp = transport.execute(request)
        transport.throwIfHttpError(resp)
        return TutorAndLearningWireCodec.decodePreferences(resp.body)
    }

    suspend fun putPreferences(settings: JsonElement, baseVersion: Long): PreferencesMutationOutcome {
        val body = TutorAndLearningWireCodec.preferencesBody(settings, baseVersion)
        val request = authorized(
            Request.Builder().url(endpoint(PREFERENCES_PATH).toString()).put(body.toString().toRequestBody(jsonMedia)),
        )
        val resp = transport.execute(request)
        return when {
            resp.status in 200..299 ->
                PreferencesMutationOutcome.Saved(TutorAndLearningWireCodec.decodePreferences(resp.body))
            resp.status == 409 ->
                PreferencesMutationOutcome.Conflict409(TutorAndLearningWireCodec.decodePreferencesConflict409(resp.body))
            resp.status == 413 -> PreferencesMutationOutcome.PayloadTooLarge413()
            else -> {
                transport.throwIfHttpError(resp)
                throw ApiException("HTTP_${resp.status}", resp.status, requestId = resp.requestId)
            }
        }
    }

    suspend fun getTutorConsent(problemId: Int? = null): TutorAndLearningWireCodec.TutorConsentDto {
        val params = if (problemId != null) listOf("problemId" to problemId.toString()) else emptyList()
        val request = authorized(Request.Builder().url(endpoint(TUTOR_CONSENT_PATH, params).toString()).get())
        val resp = transport.execute(request)
        transport.throwIfHttpError(resp)
        return TutorAndLearningWireCodec.decodeTutorConsent(resp.body)
    }

    suspend fun upsertTutorConsent(
        problemId: Int,
        consentState: String,
        ttlDays: Int = 7,
    ): TutorAndLearningWireCodec.TutorConsentDto {
        val body = TutorAndLearningWireCodec.tutorConsentBody(problemId, consentState, ttlDays)
        val request = authorized(
            Request.Builder().url(endpoint(TUTOR_CONSENT_PATH).toString()).post(body.toString().toRequestBody(jsonMedia)),
        )
        val resp = transport.execute(request)
        transport.throwIfHttpError(resp)
        return TutorAndLearningWireCodec.decodeTutorConsent(resp.body)
    }

    /**
     * `POST /codenavi/api/v1/tutor/ask`. `mode` must be a `tutor-rag-v1.schema.json` mode
     * (`learn|practice|exam`); answers come back as `deepseek_rag`, `static_fallback` (DeepSeek OFF)
     * or `denied` policy outcomes.
     */
    suspend fun askTutor(
        problemId: Int,
        question: String,
        pillar: String = "algorithm",
        mode: String = "learn",
    ): TutorAndLearningWireCodec.TutorAskDto {
        require(problemId > 0) { "problemId must be positive" }
        require(question.isNotBlank()) { "question must not be blank" }
        val body = TutorAndLearningWireCodec.tutorAskBody(problemId, pillar, mode, question)
        val request = authorized(
            Request.Builder().url(endpoint(TUTOR_ASK_PATH).toString()).post(body.toString().toRequestBody(jsonMedia)),
        )
        val resp = transport.execute(request)
        transport.throwIfHttpError(resp)
        return TutorAndLearningWireCodec.decodeTutorAsk(resp.body)
    }

    /**
     * Attaches the canonical client marker, then either the Bearer token (native mode) or the
     * cookie-mode CSRF header plus same-origin `Origin`. Unsafe methods must never send the CSRF
     * header without a resolved cookie session, so the decision is deferred to the transport.
     */
    private suspend fun authorized(builder: Request.Builder): Request {
        builder.header("X-CodeNavi-Client", "android/1")
        val bearer = transport.resolveBearer(null)
        if (bearer != null) builder.header(BEARER_HEADER, "Bearer $bearer")
        transport.applyCookieAuthHeaders(builder, bearer)
        return builder.build()
    }

    private fun draftUrl(
        track: String,
        problemId: Int,
        language: String?,
        revisionId: String?,
        baseVersion: Long? = null,
    ): HttpUrl {
        val params = buildList {
            if (!language.isNullOrBlank()) add("language" to language)
            if (!revisionId.isNullOrBlank()) add("revisionId" to revisionId)
            if (baseVersion != null) add("baseVersion" to baseVersion.toString())
        }
        return endpoint("$DRAFTS_PATH/$track/$problemId", params)
    }

    private fun endpoint(path: String, params: List<Pair<String, String>> = emptyList()): HttpUrl {
        val builder = "${transport.origin}$path".toHttpUrl().newBuilder()
        for ((name, value) in params) builder.addQueryParameter(name, value)
        return builder.build()
    }

    companion object {
        /** Canonical Bearer header name shared with [OkHttpApiClient]. */
        const val BEARER_HEADER: String = "Authorization"

        private const val LEARNING_BASE = "/codenavi/api/v1/learning"
        private const val DRAFTS_PATH = "$LEARNING_BASE/drafts"
        private const val PREFERENCES_PATH = "$LEARNING_BASE/preferences"
        private const val TUTOR_CONSENT_PATH = "/codenavi/api/v1/tutor/privacy/consent"
        private const val TUTOR_ASK_PATH = "/codenavi/api/v1/tutor/ask"
    }
}

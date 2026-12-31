package dev.codenavi.app.core.network

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Canonical Learning (`/codenavi/api/v1/learning/{drafts,preferences}`, Phase 1 `LearningController`)
 * and Tutor (`/codenavi/api/v1/tutor/{privacy/consent,ask}`, `tutor-rag-v1.schema.json`) wire codecs.
 *
 * Strictness mirrors [WireCodec]: required keys are checked first in schema `required` order, then
 * values are typed in sorted property order. `updatedAt` accepts `date-time` or `null` exactly as
 * `http-error-v1.schema.json` `draftConflict409` allows (deleted tombstones carry `updatedAt: null`).
 * `chunkId` is treated as an opaque server identity because the live index may return UUID or hash ids.
 */
object TutorAndLearningWireCodec {
    /** `DraftHttpResponse` (`GET /learning/drafts/{track}/{problemId}`); `exists=false` covers tombstones. */
    data class RemoteDraftDto(
        val exists: Boolean,
        val track: String,
        val problemId: Int,
        val language: String,
        val revisionId: String,
        val version: Long,
        val content: String,
        val deleted: Boolean,
        val updatedAt: String?,
    )

    /** `DraftSavedResponse` (`200` on `PUT`). */
    data class DraftSavedDto(
        val ok: Boolean,
        val track: String,
        val problemId: Int,
        val language: String,
        val revisionId: String,
        val version: Long,
        val content: String,
        val updatedAt: String?,
    )

    /** `DraftDeletedResponse` (`200` on `DELETE`). */
    data class DraftDeletedDto(
        val ok: Boolean,
        val deleted: Boolean,
        val track: String,
        val problemId: Int,
        val language: String,
        val revisionId: String,
        val version: Long,
    )

    /** `http-error-v1.schema.json` `draftConflict409` (`409` optimistic-lock snapshot). */
    data class DraftConflictDto(
        val code: String,
        val serverVersion: Long,
        val serverCode: String,
        val updatedAt: String?,
        val deleted: Boolean,
    )

    /** `PreferencesHttpResponse` (`GET`/`PUT /learning/preferences`). */
    data class PreferencesDto(
        val ok: Boolean,
        val version: Long,
        val settings: JsonElement,
        val updatedAt: String?,
    )

    /** `PreferencesConflictResponse` (`409` on `PUT /learning/preferences`). */
    data class PreferencesConflictDto(
        val code: String,
        val serverVersion: Long,
        val settings: JsonElement?,
        val updatedAt: String?,
    )

    /** `tutor-rag-v1.schema.json` `citation`. */
    data class TutorCitationDto(
        val chunkId: String,
        val sourceId: String,
        val revisionId: String,
        val quote: String,
    )

    /** `tutor-rag-v1.schema.json` `tutorUsage`. */
    data class TutorUsageDto(
        val inputTokens: Int,
        val outputTokens: Int,
        val providerCode: String,
    )

    /** `TutorConsentResponse` (`GET`/`POST /tutor/privacy/consent`). */
    data class TutorConsentDto(
        val domainId: String,
        val problemId: Int,
        val consentState: String,
        val granted: Boolean,
        val policyVersion: String,
        val updatedAt: String?,
        val erasureInProgress: Boolean,
        val hasDraftQuestion: Boolean,
        val hasCodeSelectionOptIn: Boolean,
    )

    /** `tutor-rag-v1.schema.json` `tutorAskResponse`; `static_fallback` is the DeepSeek-OFF mode. */
    data class TutorAskDto(
        val contractVersion: Int,
        val mode: String,
        val answer: String,
        val citations: List<TutorCitationDto>,
        val hintTier: Int,
        val policyReason: String,
        val modelCalls: Int,
        val usage: TutorUsageDto,
    )

    /** Closed tutor answer modes; `static_fallback` never performs a model call. */
    val tutorAnswerModes: Set<String> = setOf("deepseek_rag", "static_fallback", "denied")

    private fun updatedAtOrNull(el: JsonElement?, field: String = "updatedAt"): String? {
        // Spring withholds `updatedAt` entirely for tombstones/first-write consent rows
        // (`@JsonInclude(NON_NULL)`), and the schema allows JSON null for the same field.
        if (el == null || el is JsonNull) return null
        val value = WireCodec.readStringNonNull(el, field)
        if (!WireCodec.isoOffsetRegex.matches(value)) throw ContractViolationException("INVALID_INSTANT", field)
        return value
    }

    private fun deletedFlag(obj: JsonObject): Boolean =
        if (obj.containsKey("deleted")) WireCodec.readBooleanNonNull(obj["deleted"], "deleted") else false

    fun decodeDraftResponse(text: String): RemoteDraftDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(
            obj,
            listOf("exists", "track", "problemId", "language", "revisionId", "version", "content", "code", "deleted", "updatedAt"),
        )
        return RemoteDraftDto(
            exists = WireCodec.readBooleanNonNull(obj["exists"], "exists"),
            track = WireCodec.readStringNonNull(obj["track"], "track", minLength = 1),
            problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1),
            language = WireCodec.readStringNonNull(obj["language"], "language", minLength = 1),
            revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1),
            version = WireCodec.readLongNonNull(obj["version"], "version"),
            content = WireCodec.readStringNonNull(obj["content"], "content"),
            deleted = WireCodec.readBooleanNonNull(obj["deleted"], "deleted"),
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
        )
    }

    fun decodeDraftSaved(text: String): DraftSavedDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(
            obj,
            listOf("ok", "track", "problemId", "language", "revisionId", "version", "content", "code", "updatedAt"),
        )
        return DraftSavedDto(
            ok = WireCodec.readBooleanNonNull(obj["ok"], "ok"),
            track = WireCodec.readStringNonNull(obj["track"], "track", minLength = 1),
            problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1),
            language = WireCodec.readStringNonNull(obj["language"], "language", minLength = 1),
            revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1),
            version = WireCodec.readLongNonNull(obj["version"], "version"),
            content = WireCodec.readStringNonNull(obj["content"], "content"),
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
        )
    }

    fun decodeDraftDeleted(text: String): DraftDeletedDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("ok", "deleted", "track", "problemId", "language", "revisionId", "version"))
        return DraftDeletedDto(
            ok = WireCodec.readBooleanNonNull(obj["ok"], "ok"),
            deleted = WireCodec.readBooleanNonNull(obj["deleted"], "deleted"),
            track = WireCodec.readStringNonNull(obj["track"], "track", minLength = 1),
            problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1),
            language = WireCodec.readStringNonNull(obj["language"], "language", minLength = 1),
            revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1),
            version = WireCodec.readLongNonNull(obj["version"], "version"),
        )
    }

    /** `draftConflict409`: `error.code` is the closed `DRAFT_CONFLICT` value, `updatedAt` may be `null`. */
    fun decodeDraftConflict409(text: String): DraftConflictDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("error", "serverVersion", "updatedAt"))
        val errObj = obj["error"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "error")
        WireCodec.checkRequiredInOrder(errObj, listOf("code"))
        val code = WireCodec.readStringNonNull(errObj["code"], "code")
        if (code != "DRAFT_CONFLICT") throw ContractViolationException("UNKNOWN_ENUM_VALUE", "error.code")
        val serverVersion = WireCodec.readLongNonNull(obj["serverVersion"], "serverVersion")
        val serverCode = if (obj.containsKey("serverCode")) WireCodec.readStringNonNull(obj["serverCode"], "serverCode") else ""
        return DraftConflictDto(
            code = code,
            serverVersion = serverVersion,
            serverCode = serverCode,
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
            deleted = deletedFlag(obj),
        )
    }

    fun decodePreferences(text: String): PreferencesDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("ok", "version", "settings", "updatedAt"))
        val settings = obj["settings"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "settings")
        return PreferencesDto(
            ok = WireCodec.readBooleanNonNull(obj["ok"], "ok"),
            version = WireCodec.readLongNonNull(obj["version"], "version"),
            settings = settings,
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
        )
    }

    fun decodePreferencesConflict409(text: String): PreferencesConflictDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("error", "serverVersion"))
        val errObj = obj["error"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "error")
        val code = WireCodec.readStringNonNull(errObj["code"], "code")
        val settingsEl = obj["serverSettings"]
        val settings = when {
            settingsEl == null || settingsEl is JsonNull -> null
            settingsEl is JsonObject -> settingsEl
            else -> throw ContractViolationException("INVALID_FIELD_TYPE", "serverSettings")
        }
        return PreferencesConflictDto(
            code = code,
            serverVersion = WireCodec.readLongNonNull(obj["serverVersion"], "serverVersion"),
            settings = settings,
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
        )
    }

    fun decodeTutorConsent(text: String): TutorConsentDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        // `updatedAt` is an optional-nullable Spring field; the tenant-wide consent row
        // (`problemId = 0`) is a first-class state, not a missing problem.
        WireCodec.checkRequiredInOrder(
            obj,
            listOf(
                "domainId", "problemId", "consentState", "granted", "policyVersion",
                "erasureInProgress", "hasDraftQuestion", "hasCodeSelectionOptIn",
            ),
        )
        return TutorConsentDto(
            domainId = WireCodec.readStringNonNull(obj["domainId"], "domainId", minLength = 1),
            problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 0),
            consentState = WireCodec.readStringNonNull(obj["consentState"], "consentState", minLength = 1),
            granted = WireCodec.readBooleanNonNull(obj["granted"], "granted"),
            policyVersion = WireCodec.readStringNonNull(obj["policyVersion"], "policyVersion", minLength = 1),
            updatedAt = updatedAtOrNull(obj["updatedAt"]),
            erasureInProgress = WireCodec.readBooleanNonNull(obj["erasureInProgress"], "erasureInProgress"),
            hasDraftQuestion = WireCodec.readBooleanNonNull(obj["hasDraftQuestion"], "hasDraftQuestion"),
            hasCodeSelectionOptIn = WireCodec.readBooleanNonNull(obj["hasCodeSelectionOptIn"], "hasCodeSelectionOptIn"),
        )
    }

    fun decodeTutorAsk(text: String): TutorAskDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(
            obj,
            listOf("contractVersion", "mode", "answer", "citations", "hintTier", "policyReason", "modelCalls", "usage"),
        )
        val contractVersion = WireCodec.readIntNonNull(obj["contractVersion"], "contractVersion", min = 1, max = 1)
        val mode = WireCodec.readStringNonNull(obj["mode"], "mode")
        if (mode !in tutorAnswerModes) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "mode")
        val answer = WireCodec.readStringNonNull(obj["answer"], "answer")
        val citationsEl = obj["citations"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "citations")
        val citations = citationsEl.map { decodeTutorCitation(it) }
        val hintTier = WireCodec.readIntNonNull(obj["hintTier"], "hintTier", min = 0, max = 4)
        val policyReason = WireCodec.readStringNonNull(obj["policyReason"], "policyReason")
        val modelCalls = WireCodec.readIntNonNull(obj["modelCalls"], "modelCalls", min = 0, max = 1)
        val usageEl = obj["usage"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "usage")
        return TutorAskDto(
            contractVersion = contractVersion,
            mode = mode,
            answer = answer,
            citations = citations,
            hintTier = hintTier,
            policyReason = policyReason,
            modelCalls = modelCalls,
            usage = decodeTutorUsage(usageEl),
        )
    }

    private fun decodeTutorCitation(element: JsonElement): TutorCitationDto {
        val obj = element as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "citations")
        WireCodec.checkRequiredInOrder(obj, listOf("chunkId", "sourceId", "revisionId", "quote"))
        val quote = WireCodec.readStringNonNull(obj["quote"], "quote")
        if (quote.toByteArray(Charsets.UTF_8).size > 600) throw ContractViolationException("INVALID_STRING_LENGTH", "quote")
        return TutorCitationDto(
            chunkId = WireCodec.readStringNonNull(obj["chunkId"], "chunkId", minLength = 1),
            sourceId = WireCodec.readStringNonNull(obj["sourceId"], "sourceId", minLength = 1),
            revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1),
            quote = quote,
        )
    }

    private fun decodeTutorUsage(obj: JsonObject): TutorUsageDto {
        WireCodec.checkRequiredInOrder(obj, listOf("inputTokens", "outputTokens", "providerCode"))
        return TutorUsageDto(
            inputTokens = WireCodec.readIntNonNull(obj["inputTokens"], "inputTokens", min = 0),
            outputTokens = WireCodec.readIntNonNull(obj["outputTokens"], "outputTokens", min = 0),
            providerCode = WireCodec.readStringNonNull(obj["providerCode"], "providerCode", minLength = 1),
        )
    }

    /** `PUT`/`DELETE /learning/drafts` request body (`code` and `baseVersion` are read by the server). */
    fun draftMutationBody(
        content: String,
        baseVersion: Long,
        language: String? = null,
        revisionId: String? = null,
    ): JsonObject = buildJsonObject {
        put("content", content)
        put("baseVersion", baseVersion)
        if (!language.isNullOrBlank()) put("language", language)
        if (!revisionId.isNullOrBlank()) put("revisionId", revisionId)
    }

    fun preferencesBody(settings: JsonElement, baseVersion: Long): JsonObject = buildJsonObject {
        put("settings", settings)
        put("baseVersion", baseVersion)
    }

    fun tutorConsentBody(problemId: Int, consentState: String, ttlDays: Int): JsonObject = buildJsonObject {
        put("problemId", problemId)
        put("consentState", consentState)
        put("ttlDays", ttlDays)
    }

    fun tutorAskBody(problemId: Int, pillar: String, mode: String, question: String): JsonObject = buildJsonObject {
        put("problemId", problemId)
        put("pillar", pillar)
        put("mode", mode)
        put("question", question)
    }

    /**
     * RFC 9110 `Retry-After`: delay-seconds is authoritative; an HTTP-date header is preserved raw
     * and reported as `null` seconds so callers can fall back to a conservative default backoff.
     */
    fun decodeRetryAfterSeconds(header: String?): Long? {
        val raw = header?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (!Regex("^(0|[1-9][0-9]*)\$").matches(raw)) return null
        return raw.toLongOrNull()?.takeIf { it in 0L..86_400L }
    }
}

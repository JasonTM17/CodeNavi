package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.BoundaryCodecDto
import dev.codenavi.app.core.model.CursorPageDto
import dev.codenavi.app.core.model.GameHintDto
import dev.codenavi.app.core.model.GameHintRequestDto
import dev.codenavi.app.core.model.GameLevelDto
import dev.codenavi.app.core.model.GameMapDto
import dev.codenavi.app.core.model.GameRunQuota
import dev.codenavi.app.core.model.GameRunRequestDto
import dev.codenavi.app.core.model.HistoryPageDto
import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.ProtocolLock
import dev.codenavi.app.core.model.RevisionCursorPosition
import dev.codenavi.app.core.model.RevisionPageQuery
import dev.codenavi.app.core.model.SessionPayload
import dev.codenavi.app.core.model.SessionPermissions
import dev.codenavi.app.core.model.SessionUser
import dev.codenavi.app.core.model.SubmissionLifecycle
import dev.codenavi.app.core.model.SubmissionRecordDto
import dev.codenavi.app.core.model.SubmissionRequestDto
import dev.codenavi.app.core.model.Verdict
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class ContractViolationException(
    val errorCode: String,
    val field: String? = null,
) : Exception(if (field != null) "Contract violation $errorCode at $field" else "Contract violation $errorCode")

/**
 * Strict wire codecs aligned with Phase 09 `codenavi-v1` lock and `mobile-v1` fixtures.
 *
 * Two-pass validation mirrors the locked Stage-A rules (`docs/api-contract-lock-v1.md` §4):
 * Pass 1 checks required key presence in schema `required` order (key presence, never truthiness);
 * Pass 2 validates values in sorted property-name order. Non-object schema roots reject `INVALID_BODY_SHAPE`.
 * Never globally strips nulls: `user:null`, `bestStars:null`, `nextCursor:null` and `verdict:null` stay explicit.
 */
object WireCodec {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = true
        isLenient = false
    }

    internal val jsonIntegerRegex = Regex("^-?(?:0|[1-9][0-9]*)\$")
    private val int64Regex = Regex("^-?(?:0|[1-9][0-9]*)\$")
    internal val isoOffsetRegex = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})\$")
    internal val isoMillisZRegex = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z\$")
    internal val uuidLowerRegex = Regex("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\$")
    internal val recordIdPattern = Regex("^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\$")
    private val codePattern = Regex("^[A-Z0-9_]{1,64}\$")
    private val requestIdPattern = Regex("^[A-Za-z0-9._-]{8,64}\$")
    internal val tokenPattern = Regex("^[A-Za-z0-9_-]+\$")
    internal val pageSizeStringRegex = Regex("^[1-9][0-9]{0,2}\$")
    internal val base64UrlTokenRegex = Regex("^[A-Za-z0-9_-]+\$")
    internal val utcMillisFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    private val minInt64: BigInteger = BigInteger("-9223372036854775808")
    private val maxInt64: BigInteger = BigInteger("9223372036854775807")
    internal const val MAX_SAFE_JSON_INTEGER: Long = 9007199254740991L
    internal const val REVISION_CURSOR_MAX_BYTES = 1024
    internal const val MAX_INPUT_BYTES = 65536
    internal const val MAX_SOURCE_BYTES = 262144

    val knownRuntimeIds: Set<String> = ProtocolLock.RUNTIME_SET

    fun decodeRuntimeIdFailClosed(raw: String): String {
        if (raw !in knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        return raw
    }

    internal fun parseJson(text: String): JsonElement = try {
        json.parseToJsonElement(text)
    } catch (_: Exception) {
        throw ContractViolationException("INVALID_JSON", "")
    }

    internal fun requireObjectRoot(element: JsonElement): JsonObject =
        element as? JsonObject ?: throw ContractViolationException("INVALID_BODY_SHAPE", null)

    internal fun requirePresence(obj: JsonObject, key: String) {
        if (!obj.containsKey(key)) throw ContractViolationException("MISSING_REQUIRED_FIELD", key)
    }

    internal fun checkRequiredInOrder(obj: JsonObject, required: List<String>) {
        for (key in required) requirePresence(obj, key)
    }

    internal fun readStringNonNull(el: JsonElement?, field: String, minLength: Int = 0): String {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || !prim.isString || prim.content.length < minLength) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return prim.content
    }

    internal fun readIntNonNull(
        el: JsonElement?,
        field: String,
        min: Long = 0L,
        max: Long = Int.MAX_VALUE.toLong(),
    ): Int {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || !jsonIntegerRegex.matches(prim.content)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        val value = prim.content.toLongOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", field)
        if (value < min || value > max || value !in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return value.toInt()
    }

    internal fun readLongNonNull(el: JsonElement?, field: String, min: Long = 0L): Long {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || !jsonIntegerRegex.matches(prim.content)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        val value = prim.content.toLongOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", field)
        if (value < min) throw ContractViolationException("INVALID_FIELD_TYPE", field)
        return value
    }

    internal fun readBooleanNonNull(el: JsonElement?, field: String): Boolean {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || (prim.content != "true" && prim.content != "false")) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return prim.content.toBooleanStrict()
    }

    internal fun readStringOrNull(el: JsonElement?, field: String, minLength: Int = 0): String? {
        if (el is JsonNull) return null
        return readStringNonNull(el, field, minLength)
    }

    // ------------------------------------------------------------------
    // HTTP int64 decimal-string codec
    // ------------------------------------------------------------------

    /**
     * Standalone HTTP int64 codec (`boundary-codecs.json` `int64Vectors`): non-string tokens (including
     * bare numbers, booleans and JSON null) reject `INT64_STRING_REQUIRED`. Returns canonical decimal string.
     */
    fun decodeHttpInt64(element: JsonElement, field: String = "value"): String {
        val prim = element as? JsonPrimitive
        if (prim == null || !prim.isString) throw ContractViolationException("INT64_STRING_REQUIRED", field)
        val s = prim.content
        if (s == "-0" || !int64Regex.matches(s)) throw ContractViolationException("INVALID_INT64_ENCODING", field)
        val bi = try {
            BigInteger(s)
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_INT64_ENCODING", field)
        }
        if (bi < minInt64 || bi > maxInt64) throw ContractViolationException("INT64_OUT_OF_RANGE", field)
        return bi.toString()
    }

    fun decodeHttpInt64(rawTokenJson: String): String = decodeHttpInt64(parseJson(rawTokenJson), "value")

    data class ErrorEnvelope(
        val code: String,
        val requestId: String,
        val retryable: Boolean? = null,
        val hasRetryable: Boolean = false,
        val recoveryAction: String? = null,
        val hasRecovery: Boolean = false,
    ) {
        fun toContractData(): JsonObject = buildJsonObject {
            put("error", buildJsonObject {
                put("code", code)
                put("requestId", requestId)
            })
            if (hasRecovery) put("recovery", buildJsonObject { put("action", recoveryAction ?: "") })
            if (hasRetryable) put("retryable", retryable == true)
        }
    }

    fun decodeErrorEnvelope(text: String): ErrorEnvelope = decodeErrorEnvelopeElement(parseJson(text))

    fun decodeErrorEnvelopeElement(element: JsonElement): ErrorEnvelope {
        val obj = requireObjectRoot(element)
        requirePresence(obj, "error")

        val errObj = obj["error"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "error")
        checkRequiredInOrder(errObj, listOf("code", "requestId"))
        val code = readStringNonNull(errObj["code"], "code")
        if (!code.matches(codePattern)) throw ContractViolationException("INVALID_FIELD_TYPE", "code")
        val requestId = readStringNonNull(errObj["requestId"], "requestId")
        if (!requestId.matches(requestIdPattern)) throw ContractViolationException("INVALID_FIELD_TYPE", "requestId")

        var recoveryAction: String? = null
        var hasRecovery = false
        if (obj.containsKey("recovery")) {
            val recObj = obj["recovery"] as? JsonObject
                ?: throw ContractViolationException("INVALID_FIELD_TYPE", "recovery")
            requirePresence(recObj, "action")
            recoveryAction = readStringNonNull(recObj["action"], "action", minLength = 1)
            hasRecovery = true
        }
        var retryable: Boolean? = null
        var hasRetryable = false
        if (obj.containsKey("retryable")) {
            retryable = readBooleanNonNull(obj["retryable"], "retryable")
            hasRetryable = true
        }
        return ErrorEnvelope(
            code = code,
            requestId = requestId,
            retryable = retryable,
            hasRetryable = hasRetryable,
            recoveryAction = recoveryAction,
            hasRecovery = hasRecovery,
        )
    }

    // ------------------------------------------------------------------
    // Public facade delegates — signatures frozen by the mobile-v1 fixture corpus.
    // Implementations live in CatalogAndSessionWireCodec, SubmissionWireCodec,
    // PaginationAndGameWireCodec and TutorAndLearningWireCodec.
    // ------------------------------------------------------------------

    fun decodeBoundaryCodec(text: String): BoundaryCodecDto = decodeBoundaryCodec(parseJson(text))

    fun decodeBoundaryCodec(element: JsonElement): BoundaryCodecDto =
        SubmissionWireCodec.decodeBoundaryCodec(element)

    fun boundaryCodecToData(dto: BoundaryCodecDto): JsonObject = SubmissionWireCodec.boundaryCodecToData(dto)

    fun decodeProblemSummary(text: String): ProblemSummary = decodeProblemSummary(parseJson(text))

    fun decodeProblemSummary(element: JsonElement): ProblemSummary =
        CatalogAndSessionWireCodec.decodeProblemSummary(element)

    fun problemSummaryToData(s: ProblemSummary): JsonObject = CatalogAndSessionWireCodec.problemSummaryToData(s)

    fun decodeProblemPage(text: String): List<ProblemSummary> = decodeCatalogPage(text).first

    fun decodeCatalogPage(text: String): Pair<List<ProblemSummary>, Triple<Int, Int, Int>> =
        CatalogAndSessionWireCodec.decodeCatalogPage(text)

    fun decodeProblemDetail(text: String, domainId: String = "default"): ProblemDetail =
        CatalogAndSessionWireCodec.decodeProblemDetail(text, domainId)

    fun decodeSession(text: String): SessionPayload = decodeSessionElement(parseJson(text))

    fun decodeSessionElement(element: JsonElement): SessionPayload =
        CatalogAndSessionWireCodec.decodeSessionElement(element)

    fun sessionPayloadToData(s: SessionPayload): JsonObject = CatalogAndSessionWireCodec.sessionPayloadToData(s)

    fun parseSubmissionRequest(input: JsonObject): SubmissionRequestDto = SubmissionWireCodec.parseSubmissionRequest(input)

    fun submissionRequestToBody(dto: SubmissionRequestDto): JsonObject = SubmissionWireCodec.submissionRequestToBody(dto)

    fun submissionRequestToParsed(dto: SubmissionRequestDto): JsonObject = submissionRequestToBody(dto)

    fun decodeSubmissionRecord(text: String): SubmissionRecordDto = decodeSubmissionRecord(parseJson(text))

    fun decodeSubmissionRecord(element: JsonElement): SubmissionRecordDto =
        SubmissionWireCodec.decodeSubmissionRecord(element)

    fun decodeGameRunAccepted(text: String): SubmissionRecordDto = SubmissionWireCodec.decodeGameRunAccepted(text)

    fun decodeSubmissionAccepted(text: String, httpStatus: Int = 202): SubmissionRecordDto =
        SubmissionWireCodec.decodeSubmissionAccepted(text, httpStatus)

    fun decodeSubmissionAccepted(element: JsonElement, httpStatus: Int = 202): SubmissionRecordDto =
        SubmissionWireCodec.decodeSubmissionAccepted(element, httpStatus)

    fun decodeHistoryPage(text: String): HistoryPageDto<SubmissionRecordDto> = SubmissionWireCodec.decodeHistoryPage(text)

    fun <T> decodeCursorPage(text: String, itemDecoder: (JsonElement) -> T): CursorPageDto<T> =
        PaginationAndGameWireCodec.decodeCursorPage(text, itemDecoder)

    fun parseRevisionPage(domainId: String, problemId: Int, options: JsonObject): RevisionPageQuery =
        PaginationAndGameWireCodec.parseRevisionPage(domainId, problemId, options)

    fun revisionPageCursor(domainId: String, problemId: Int, createdAtIso: String, revisionId: String): String =
        PaginationAndGameWireCodec.revisionPageCursor(domainId, problemId, createdAtIso, revisionId)

    fun decodeGameMap(text: String): GameMapDto = PaginationAndGameWireCodec.decodeGameMap(text)

    fun decodeGameHintResponse(text: String): GameHintDto = PaginationAndGameWireCodec.decodeGameHintResponse(text)

    fun parseGameHintRequest(input: JsonObject): GameHintRequestDto = PaginationAndGameWireCodec.parseGameHintRequest(input)

    fun gameHintRequestBody(dto: GameHintRequestDto): JsonObject = PaginationAndGameWireCodec.gameHintRequestBody(dto)

    fun parseGameRunRequest(input: JsonObject): GameRunRequestDto = PaginationAndGameWireCodec.parseGameRunRequest(input)

    fun gameRunRequestBody(dto: GameRunRequestDto): JsonObject = PaginationAndGameWireCodec.gameRunRequestBody(dto)

    /** `http-error-v1.schema.json` `draftConflict409` snapshot (`deleted` plus nullable `updatedAt`). */
    fun decodeDraftConflict409(text: String): TutorAndLearningWireCodec.DraftConflictDto =
        TutorAndLearningWireCodec.decodeDraftConflict409(text)

    // ------------------------------------------------------------------
    // Canonical JSON (sorted object keys, compact) used by cursor & input size rules
    // ------------------------------------------------------------------

    fun canonicalJson(element: JsonElement): String = when (element) {
        is JsonNull -> "null"
        is JsonObject -> element.keys.sorted().joinToString(prefix = "{", postfix = "}", separator = ",") { key ->
            JsonPrimitive(key).toString() + ":" + canonicalJson(element[key] ?: JsonNull)
        }
        is JsonArray -> element.joinToString(prefix = "[", postfix = "]", separator = ",") { canonicalJson(it) }
        is JsonPrimitive -> if (element.isString) JsonPrimitive(element.content).toString() else element.content
    }
}

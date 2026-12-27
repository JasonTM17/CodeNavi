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

    private val jsonIntegerRegex = Regex("^-?(?:0|[1-9][0-9]*)\$")
    private val int64Regex = Regex("^-?(?:0|[1-9][0-9]*)\$")
    private val isoOffsetRegex = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})\$")
    private val isoMillisZRegex = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z\$")
    private val uuidLowerRegex = Regex("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\$")
    private val recordIdPattern = Regex("^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\$")
    private val codePattern = Regex("^[A-Z0-9_]{1,64}\$")
    private val requestIdPattern = Regex("^[A-Za-z0-9._-]{8,64}\$")
    private val tokenPattern = Regex("^[A-Za-z0-9_-]+\$")
    private val pageSizeStringRegex = Regex("^[1-9][0-9]{0,2}\$")
    private val base64UrlTokenRegex = Regex("^[A-Za-z0-9_-]+\$")
    private val utcMillisFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    private val minInt64: BigInteger = BigInteger("-9223372036854775808")
    private val maxInt64: BigInteger = BigInteger("9223372036854775807")
    private const val MAX_SAFE_JSON_INTEGER: Long = 9007199254740991L
    private const val REVISION_CURSOR_MAX_BYTES = 1024
    private const val MAX_INPUT_BYTES = 65536
    private const val MAX_SOURCE_BYTES = 262144

    val knownRuntimeIds: Set<String> = ProtocolLock.RUNTIME_SET

    fun decodeRuntimeIdFailClosed(raw: String): String {
        if (raw !in knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        return raw
    }

    private fun parseJson(text: String): JsonElement = try {
        json.parseToJsonElement(text)
    } catch (_: Exception) {
        throw ContractViolationException("INVALID_JSON", "")
    }

    private fun requireObjectRoot(element: JsonElement): JsonObject =
        element as? JsonObject ?: throw ContractViolationException("INVALID_BODY_SHAPE", null)

    private fun requirePresence(obj: JsonObject, key: String) {
        if (!obj.containsKey(key)) throw ContractViolationException("MISSING_REQUIRED_FIELD", key)
    }

    private fun checkRequiredInOrder(obj: JsonObject, required: List<String>) {
        for (key in required) requirePresence(obj, key)
    }

    private fun readStringNonNull(el: JsonElement?, field: String, minLength: Int = 0): String {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || !prim.isString || prim.content.length < minLength) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return prim.content
    }

    private fun readIntNonNull(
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

    private fun readLongNonNull(el: JsonElement?, field: String, min: Long = 0L): Long {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || !jsonIntegerRegex.matches(prim.content)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        val value = prim.content.toLongOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", field)
        if (value < min) throw ContractViolationException("INVALID_FIELD_TYPE", field)
        return value
    }

    private fun readBooleanNonNull(el: JsonElement?, field: String): Boolean {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || (prim.content != "true" && prim.content != "false")) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return prim.content.toBooleanStrict()
    }

    private fun readStringOrNull(el: JsonElement?, field: String, minLength: Int = 0): String? {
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

    // ------------------------------------------------------------------
    // BoundaryCodec (43 fixture vectors)
    // ------------------------------------------------------------------

    fun decodeBoundaryCodec(text: String): BoundaryCodecDto = decodeBoundaryCodec(parseJson(text))

    fun decodeBoundaryCodec(element: JsonElement): BoundaryCodecDto {
        val obj = requireObjectRoot(element)
        checkRequiredInOrder(obj, listOf("value", "sampleValue", "label", "locale", "createdAt", "verdict"))

        // Pass 2 in sorted property order: createdAt, label, locale, sampleValue, value, verdict.
        val createdAtRaw = readStringNonNull(obj["createdAt"], "createdAt")
        if (!isoOffsetRegex.matches(createdAtRaw)) throw ContractViolationException("INVALID_INSTANT", "createdAt")
        val createdAtEpochMs = try {
            OffsetDateTime.parse(createdAtRaw, DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant().toEpochMilli()
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_INSTANT", "createdAt")
        }

        val label = readStringNonNull(obj["label"], "label")
        val labelBytes = label.toByteArray(StandardCharsets.UTF_8).size
        if (labelBytes < 1 || labelBytes > 64) throw ContractViolationException("INVALID_STRING_LENGTH", "label")

        val localeRaw = readStringNonNull(obj["locale"], "locale")
        val locale = if (localeRaw == "vi" || localeRaw == "en") localeRaw else "vi"
        val localeFallback = locale != localeRaw

        val svEl = obj["sampleValue"]
        val svPrim = svEl as? JsonPrimitive
        val sampleDouble = if (svEl !is JsonNull && svPrim != null && !svPrim.isString) svPrim.content.toDoubleOrNull() else null
        if (sampleDouble == null || !sampleDouble.isFinite()) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "sampleValue")
        }
        val bits = java.lang.Double.doubleToRawLongBits(sampleDouble)
        val sampleValueBitsHex = java.lang.Long.toHexString(bits).padStart(16, '0')
        val isNegativeZero = sampleValueBitsHex == "8000000000000000"

        val valueEl = obj["value"]
        if (valueEl == null || valueEl is JsonNull) throw ContractViolationException("INVALID_FIELD_TYPE", "value")
        val value = decodeHttpInt64(valueEl, "value")

        val verdict = decodeClosedNullableVerdict(obj["verdict"], "verdict")

        return BoundaryCodecDto(
            value = value,
            createdAtEpochMs = createdAtEpochMs,
            label = label,
            locale = locale,
            localeFallback = localeFallback,
            sampleValueBitsHex = sampleValueBitsHex,
            isNegativeZero = isNegativeZero,
            verdict = verdict,
        )
    }

    fun boundaryCodecToData(dto: BoundaryCodecDto): JsonObject = buildJsonObject {
        put("createdAt", dto.createdAtEpochMs)
        put("isNegativeZero", dto.isNegativeZero)
        put("label", dto.label)
        put("locale", dto.locale)
        put("localeFallback", dto.localeFallback)
        put("sampleValue", dto.sampleValueBitsHex)
        put("value", dto.value)
        put("verdict", dto.verdict?.let { JsonPrimitive(it.wire) } ?: JsonNull)
    }

    private fun decodeClosedNullableVerdict(el: JsonElement?, field: String): Verdict? {
        if (el is JsonNull) return null
        val prim = el as? JsonPrimitive
        if (prim == null || !prim.isString) throw ContractViolationException("INVALID_FIELD_TYPE", field)
        return Verdict.fromWire(prim.content) ?: throw ContractViolationException("UNKNOWN_ENUM_VALUE", field)
    }

    // ------------------------------------------------------------------
    // ProblemSummary (24 fixture cases + TC-22) and CatalogPage
    // ------------------------------------------------------------------

    fun decodeProblemSummary(text: String): ProblemSummary = decodeProblemSummary(parseJson(text))

    fun decodeProblemSummary(element: JsonElement): ProblemSummary {
        val obj = requireObjectRoot(element)
        checkRequiredInOrder(obj, listOf("problemId", "title", "mode", "difficulty", "revisionId", "bestStars", "bookmarked"))

        // Pass 2 sorted: bestStars, bookmarked, difficulty, mode, problemId, reviewNote, revisionId, runtimeId, title.
        val bestStarsEl = obj["bestStars"]
        val bestStars: Int? = if (bestStarsEl is JsonNull) null else readIntNonNull(bestStarsEl, "bestStars", min = 0)
        val bookmarked = readBooleanNonNull(obj["bookmarked"], "bookmarked")
        val difficulty = readStringNonNull(obj["difficulty"], "difficulty", minLength = 1)
        val modeRaw = readStringNonNull(obj["mode"], "mode")
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        val problemId = readIntNonNull(obj["problemId"], "problemId", min = 1)

        var reviewNote: String? = null
        var hasReviewNote = false
        if (obj.containsKey("reviewNote")) {
            reviewNote = readStringNonNull(obj["reviewNote"], "reviewNote")
            hasReviewNote = true
        }

        val revisionId = readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        if (obj.containsKey("runtimeId")) {
            // x-validated-only + x-enum-mode: security-fail-closed — validated, never added to output data.
            decodeRuntimeIdFailClosed(readStringNonNull(obj["runtimeId"], "runtimeId"))
        }
        val title = readStringNonNull(obj["title"], "title", minLength = 1)

        return ProblemSummary(
            problemId = problemId,
            title = title,
            mode = mode,
            modeRaw = modeRaw,
            enumDegraded = mode == ProblemMode.Unknown,
            difficulty = difficulty,
            difficultyRaw = difficulty,
            revisionId = revisionId,
            bestStars = bestStars,
            bookmarked = bookmarked,
            reviewNote = reviewNote,
            hasReviewNote = hasReviewNote,
        )
    }

    fun problemSummaryToData(s: ProblemSummary): JsonObject = buildJsonObject {
        put("bestStars", s.bestStars?.let { JsonPrimitive(it) } ?: JsonNull)
        put("bookmarked", s.bookmarked)
        put("difficulty", s.difficulty)
        put("mode", s.mode.wire)
        if (s.enumDegraded) {
            put("modeRaw", s.modeRaw)
            put("enumDegraded", true)
        }
        put("problemId", s.problemId)
        if (s.hasReviewNote) put("reviewNote", s.reviewNote ?: "")
        put("revisionId", s.revisionId)
        put("title", s.title)
    }

    fun decodeProblemPage(text: String): List<ProblemSummary> = decodeCatalogPage(text).first

    fun decodeCatalogPage(text: String): Pair<List<ProblemSummary>, Triple<Int, Int, Int>> {
        val obj = requireObjectRoot(parseJson(text))
        checkRequiredInOrder(obj, listOf("items", "total", "page", "pageSize"))
        val total = readIntNonNull(obj["total"], "total", min = 0, max = MAX_SAFE_JSON_INTEGER)
        val page = readIntNonNull(obj["page"], "page", min = 1, max = 100000)
        val pageSize = readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        val itemsEl = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        val items = itemsEl.map { decodeProblemSummary(it) }
        return items to Triple(total, page, pageSize)
    }

    fun decodeProblemDetail(text: String, domainId: String = "default"): ProblemDetail {
        val obj = requireObjectRoot(parseJson(text))
        val summary = decodeProblemSummary(obj)
        val statementEl = obj["statement"]
        val statement = when {
            statementEl is JsonObject -> {
                val vi = (statementEl["vi"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val en = (statementEl["en"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                vi ?: en.orEmpty()
            }
            statementEl is JsonPrimitive && statementEl.isString -> statementEl.content
            else -> ""
        }
        val published = if (obj.containsKey("published")) readBooleanNonNull(obj["published"], "published") else true
        return ProblemDetail(summary = summary, statement = statement, domainId = domainId, published = published)
    }

    // ------------------------------------------------------------------
    // SessionPayload and ErrorEnvelope (session-error-cases.json)
    // ------------------------------------------------------------------

    fun decodeSession(text: String): SessionPayload = decodeSessionElement(parseJson(text))

    fun decodeSessionElement(element: JsonElement): SessionPayload {
        val obj = requireObjectRoot(element)
        checkRequiredInOrder(obj, listOf("domainId", "csrfToken", "user", "permissions"))

        // Pass 2 sorted: csrfToken, devLocal, domainId, permissions, role, user.
        val csrfToken = readStringNonNull(obj["csrfToken"], "csrfToken", minLength = 1)
        var devLocal: Boolean? = null
        var hasDevLocal = false
        if (obj.containsKey("devLocal")) {
            devLocal = readBooleanNonNull(obj["devLocal"], "devLocal")
            hasDevLocal = true
        }
        val domainId = readStringNonNull(obj["domainId"], "domainId", minLength = 1)
        val permObj = obj["permissions"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "permissions")
        val permissions = decodeSessionPermissions(permObj)
        var role: String? = null
        var hasRole = false
        if (obj.containsKey("role")) {
            role = readStringNonNull(obj["role"], "role")
            hasRole = true
        }
        val userEl = obj["user"]
        val user: SessionUser? = when {
            userEl is JsonNull -> null
            userEl is JsonObject -> decodeSessionUser(userEl)
            else -> throw ContractViolationException("INVALID_FIELD_TYPE", "user")
        }
        return SessionPayload(
            domainId = domainId,
            csrfToken = csrfToken,
            user = user,
            permissions = permissions,
            role = role,
            hasRole = hasRole,
            devLocal = devLocal,
            hasDevLocal = hasDevLocal,
        )
    }

    private fun decodeSessionPermissions(obj: JsonObject): SessionPermissions {
        checkRequiredInOrder(obj, listOf("author", "publish", "rejudge"))
        return SessionPermissions(
            author = readBooleanNonNull(obj["author"], "author"),
            publish = readBooleanNonNull(obj["publish"], "publish"),
            rejudge = readBooleanNonNull(obj["rejudge"], "rejudge"),
        )
    }

    private fun decodeSessionUser(obj: JsonObject): SessionUser {
        checkRequiredInOrder(obj, listOf("id", "name"))
        val id = readIntNonNull(obj["id"], "id", min = 1)
        val name = readStringNonNull(obj["name"], "name", minLength = 1)
        return SessionUser(id = id, name = name)
    }

    fun sessionPayloadToData(s: SessionPayload): JsonObject = buildJsonObject {
        put("csrfToken", s.csrfToken)
        if (s.hasDevLocal) put("devLocal", s.devLocal == true)
        put("domainId", s.domainId)
        put("permissions", buildJsonObject {
            put("author", s.permissions.author)
            put("publish", s.permissions.publish)
            put("rejudge", s.permissions.rejudge)
        })
        if (s.hasRole) put("role", s.role ?: "")
        put("user", s.user?.let { u -> buildJsonObject { put("id", u.id); put("name", u.name) } } ?: JsonNull)
    }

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
    // SubmissionRequest / RunRequest (parseSubmissionRequest) — 15 cases
    // ------------------------------------------------------------------

    fun parseSubmissionRequest(input: JsonObject): SubmissionRequestDto {
        val allowed = setOf("problemId", "revisionId", "runtimeId", "source", "idempotencyKey", "input")
        for (key in input.keys) {
            if (key !in allowed) throw ContractViolationException("UNEXPECTED_FIELD", "submission.$key")
        }
        val problemId = parseRequestInteger(input["problemId"], "problemId", min = 1)
        val revisionId = parseRequestString(
            input["revisionId"], "revisionId", maxBytes = 128, pattern = tokenPattern, minLength = 1,
        )
        val runtimeEl = input["runtimeId"]
        val runtimePrim = runtimeEl as? JsonPrimitive
        if (runtimeEl is JsonNull || runtimePrim == null || !runtimePrim.isString || runtimePrim.content !in knownRuntimeIds) {
            throw ContractViolationException("UNKNOWN_RUNTIME", "runtimeId")
        }
        val runtimeId = runtimePrim.content
        val source = parseRequestString(input["source"], "source", maxBytes = MAX_SOURCE_BYTES, pattern = null, minLength = 1)
        val idempotencyKey = parseRequestString(
            input["idempotencyKey"], "idempotencyKey", maxBytes = 128, pattern = tokenPattern, minLength = 8,
        )
        var canonicalInput: JsonElement? = null
        var hasInput = false
        if (input.containsKey("input")) {
            hasInput = true
            val raw = canonicalJson(input["input"] ?: JsonNull)
            if (raw.toByteArray(StandardCharsets.UTF_8).size > MAX_INPUT_BYTES) {
                throw ContractViolationException("INPUT_TOO_LARGE", "input")
            }
            canonicalInput = parseJson(raw)
        }
        return SubmissionRequestDto(
            problemId = problemId,
            revisionId = revisionId,
            runtimeId = runtimeId,
            source = source,
            idempotencyKey = idempotencyKey,
            input = canonicalInput,
            hasInput = hasInput,
        )
    }

    private fun parseRequestInteger(el: JsonElement?, field: String, min: Long): Int {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || !jsonIntegerRegex.matches(prim.content)) {
            throw ContractViolationException("INVALID_INTEGER", field)
        }
        val value = prim.content.toLongOrNull() ?: throw ContractViolationException("INVALID_INTEGER", field)
        if (value < min || value > MAX_SAFE_JSON_INTEGER || value > Int.MAX_VALUE) {
            throw ContractViolationException("INVALID_INTEGER", field)
        }
        return value.toInt()
    }

    private fun parseRequestString(
        el: JsonElement?,
        field: String,
        maxBytes: Int,
        pattern: Regex?,
        minLength: Int,
    ): String {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || !prim.isString) throw ContractViolationException("INVALID_STRING", field)
        val s = prim.content
        if (s.length < minLength || s.toByteArray(StandardCharsets.UTF_8).size > maxBytes ||
            (pattern != null && !pattern.matches(s))
        ) {
            throw ContractViolationException("INVALID_STRING", field)
        }
        return s
    }

    fun submissionRequestToBody(dto: SubmissionRequestDto): JsonObject = buildJsonObject {
        put("problemId", dto.problemId)
        put("revisionId", dto.revisionId)
        put("runtimeId", dto.runtimeId)
        put("source", dto.source)
        put("idempotencyKey", dto.idempotencyKey)
        if (dto.hasInput) put("input", dto.input ?: JsonNull)
    }

    fun submissionRequestToParsed(dto: SubmissionRequestDto): JsonObject = submissionRequestToBody(dto)

    // ------------------------------------------------------------------
    // SubmissionRecord / SubmissionAccepted / HistoryPage / CursorPage
    // ------------------------------------------------------------------

    private val submissionRecordRequired = listOf(
        "recordId", "problemId", "revisionId", "runtimeId", "mode", "purpose", "lifecycle",
        "generation", "sequence", "verdict", "reasonCode", "timeMs", "memoryKiB", "createdAt", "updatedAt", "cleanupPending",
    )

    fun decodeSubmissionRecord(text: String): SubmissionRecordDto = decodeSubmissionRecord(parseJson(text))

    fun decodeSubmissionRecord(element: JsonElement): SubmissionRecordDto {
        val obj = requireObjectRoot(element)
        checkRequiredInOrder(obj, submissionRecordRequired)
        return readSubmissionRecordFields(obj, includeQuota = false)
    }

    fun decodeGameRunAccepted(text: String): SubmissionRecordDto {
        val obj = requireObjectRoot(parseJson(text))
        checkRequiredInOrder(obj, submissionRecordRequired + "quota")
        return readSubmissionRecordFields(obj, includeQuota = true)
    }

    private fun readSubmissionRecordFields(obj: JsonObject, includeQuota: Boolean): SubmissionRecordDto {
        val recordId = readStringNonNull(obj["recordId"], "recordId")
        if (recordId.length !in 24..36 || !recordIdPattern.matches(recordId)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "recordId")
        }
        val problemId = readIntNonNull(obj["problemId"], "problemId", min = 1, max = MAX_SAFE_JSON_INTEGER)
        val revisionId = readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        val runtimeId = readStringNonNull(obj["runtimeId"], "runtimeId")
        if (runtimeId !in knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        val modeRaw = readStringNonNull(obj["mode"], "mode")
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        val purpose = readStringNonNull(obj["purpose"], "purpose")
        if (purpose !in setOf("run", "submit")) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "purpose")
        val lifecycleRaw = readStringNonNull(obj["lifecycle"], "lifecycle")
        val lifecycle = SubmissionLifecycle.fromWireOrUnknown(lifecycleRaw)
        val generation = readIntNonNull(obj["generation"], "generation", min = 0, max = MAX_SAFE_JSON_INTEGER)
        val sequence = readIntNonNull(obj["sequence"], "sequence", min = 0, max = MAX_SAFE_JSON_INTEGER)
        val verdict = decodeClosedNullableVerdict(obj["verdict"], "verdict")
        val reasonCode = readStringOrNull(obj["reasonCode"], "reasonCode")
        val timeMs = readLongNonNull(obj["timeMs"], "timeMs", min = 0)
        val memoryKiB = readLongNonNull(obj["memoryKiB"], "memoryKiB", min = 0)
        val createdAt = readStringNonNull(obj["createdAt"], "createdAt")
        val updatedAt = readStringNonNull(obj["updatedAt"], "updatedAt")
        val cleanupPending = readBooleanNonNull(obj["cleanupPending"], "cleanupPending")

        val source = if (obj.containsKey("source")) readStringOrNull(obj["source"], "source") else null
        var runKind: String? = null
        if (obj.containsKey("runKind")) {
            runKind = readStringNonNull(obj["runKind"], "runKind")
            if (runKind !in setOf("samples", "custom")) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runKind")
        }
        var receiptToken: String? = null
        var hasReceiptToken = false
        if (obj.containsKey("receiptToken")) {
            receiptToken = readStringNonNull(obj["receiptToken"], "receiptToken", minLength = 10)
            hasReceiptToken = true
        }
        var idempotencyReplay: String? = null
        if (obj.containsKey("idempotencyReplay")) {
            idempotencyReplay = readStringNonNull(obj["idempotencyReplay"], "idempotencyReplay")
            if (idempotencyReplay != "receipt-after-key-expiry") {
                throw ContractViolationException("UNKNOWN_ENUM_VALUE", "idempotencyReplay")
            }
        }
        val quota = if (includeQuota || obj.containsKey("quota")) decodeGameRunQuota(obj["quota"]) else null

        return SubmissionRecordDto(
            recordId = recordId,
            problemId = problemId,
            revisionId = revisionId,
            runtimeId = runtimeId,
            mode = mode,
            modeRaw = modeRaw,
            enumDegraded = mode == ProblemMode.Unknown,
            purpose = purpose,
            lifecycle = lifecycle,
            lifecycleRaw = lifecycleRaw,
            generation = generation,
            sequence = sequence,
            verdict = verdict,
            reasonCode = reasonCode,
            timeMs = timeMs,
            memoryKiB = memoryKiB,
            createdAt = createdAt,
            updatedAt = updatedAt,
            cleanupPending = cleanupPending,
            source = source,
            runKind = runKind,
            receiptToken = receiptToken,
            hasReceiptToken = hasReceiptToken,
            idempotencyReplay = idempotencyReplay,
            quota = quota,
        )
    }

    private fun decodeGameRunQuota(el: JsonElement?): GameRunQuota {
        val obj = el as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "quota")
        checkRequiredInOrder(obj, listOf("runsUsed", "limit"))
        val runsUsed = readIntNonNull(obj["runsUsed"], "runsUsed", min = 0)
        val limit = readIntNonNull(obj["limit"], "limit", min = 1)
        val counted = if (obj.containsKey("counted")) readBooleanNonNull(obj["counted"], "counted") else null
        return GameRunQuota(runsUsed = runsUsed, limit = limit, counted = counted)
    }

    /**
     * Decodes a `202` admission response. 202 is NEVER an assertion of `AC` (`x-acceptance-means-verdict-ac: false`):
     * verdict must be a closed 8-enum value or null and `AC` on initial HTTP 202 rejects fail-closed.
     */
    fun decodeSubmissionAccepted(text: String, httpStatus: Int = 202): SubmissionRecordDto =
        decodeSubmissionAccepted(parseJson(text), httpStatus)

    fun decodeSubmissionAccepted(element: JsonElement, httpStatus: Int = 202): SubmissionRecordDto {
        val record = decodeSubmissionRecord(element)
        if (httpStatus == 202 && record.verdict == Verdict.Accepted) {
            throw ContractViolationException("ADMISSION_VERDICT_AC_FORBIDDEN", "verdict")
        }
        return record
    }

    fun decodeHistoryPage(text: String): HistoryPageDto<SubmissionRecordDto> {
        val obj = requireObjectRoot(parseJson(text))
        checkRequiredInOrder(obj, listOf("items", "total", "page", "pageSize"))
        val total = readIntNonNull(obj["total"], "total", min = 0, max = MAX_SAFE_JSON_INTEGER)
        val page = readIntNonNull(obj["page"], "page", min = 1, max = MAX_SAFE_JSON_INTEGER)
        val pageSize = readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = MAX_SAFE_JSON_INTEGER)
        val arr = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        return HistoryPageDto(items = arr.map { decodeSubmissionRecord(it) }, total = total, page = page, pageSize = pageSize)
    }

    fun <T> decodeCursorPage(text: String, itemDecoder: (JsonElement) -> T): CursorPageDto<T> {
        val obj = requireObjectRoot(parseJson(text))
        checkRequiredInOrder(obj, listOf("items", "pageSize", "hasMore", "nextCursor"))
        val pageSize = readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        val hasMore = readBooleanNonNull(obj["hasMore"], "hasMore")
        val nextCursor = readStringOrNull(obj["nextCursor"], "nextCursor", minLength = 1)
        if ((hasMore && nextCursor == null) || (!hasMore && nextCursor != null)) {
            throw ContractViolationException("INVALID_CURSOR_PAGE_INVARIANT", "nextCursor")
        }
        val arr = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        return CursorPageDto(items = arr.map(itemDecoder), pageSize = pageSize, hasMore = hasMore, nextCursor = nextCursor)
    }

    // ------------------------------------------------------------------
    // Revision keyset cursor & parseRevisionPage (pagination-cases.json)
    // ------------------------------------------------------------------

    fun parseRevisionPage(domainId: String, problemId: Int, options: JsonObject): RevisionPageQuery {
        val pageSize = if (!options.containsKey("pageSize")) {
            20
        } else {
            val el = options["pageSize"]
            val prim = el as? JsonPrimitive
            when {
                el is JsonNull || prim == null -> throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                prim.isString -> {
                    if (!pageSizeStringRegex.matches(prim.content)) {
                        throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                    }
                    prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                }
                else -> {
                    if (!jsonIntegerRegex.matches(prim.content)) {
                        throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                    }
                    prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                }
            }.also { size ->
                if (size !in 1..100) throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
            }
        }

        if (!options.containsKey("cursor")) return RevisionPageQuery(pageSize = pageSize, before = null)
        val cursorEl = options["cursor"]
        val cursorPrim = cursorEl as? JsonPrimitive
        if (cursorEl is JsonNull || cursorPrim == null || !cursorPrim.isString) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        val token = cursorPrim.content
        if (token.isEmpty() || token.length > REVISION_CURSOR_MAX_BYTES || !base64UrlTokenRegex.matches(token)) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }

        val position = try {
            decodeCanonicalCursorToken(token)
        } catch (cve: ContractViolationException) {
            throw cve
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        if (position.domainId != domainId || position.problemId != problemId) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        return RevisionPageQuery(
            pageSize = pageSize,
            before = RevisionCursorPosition(createdAtIso = position.createdAtIso, revisionId = position.revisionId),
        )
    }

    private data class CursorPayload(val domainId: String, val problemId: Int, val createdAtIso: String, val revisionId: String)

    private fun decodeCanonicalCursorToken(token: String): CursorPayload {
        val padded = token + "=".repeat((4 - token.length % 4) % 4)
        val bytes = Base64.getUrlDecoder().decode(padded)
        val text = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes)).toString()
        val parsed = parseJson(text)
        val reencoded = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(canonicalJson(parsed).toByteArray(StandardCharsets.UTF_8))
        if (reencoded != token) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")

        val obj = parsed as? JsonObject ?: throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        if (obj.size != 5) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val vEl = obj["v"]
        if (vEl !is JsonPrimitive || vEl.isString || vEl.content != "1") {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        val domainId = readStringNonNull(obj["domainId"], "domainId")
        val problemId = readIntNonNull(obj["problemId"], "problemId", min = 1)
        val revisionId = readStringNonNull(obj["revisionId"], "revisionId")
        if (!uuidLowerRegex.matches(revisionId)) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val createdAt = readStringNonNull(obj["createdAt"], "createdAt")
        if (!isoMillisZRegex.matches(createdAt)) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val instant = try {
            Instant.parse(createdAt)
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        if (utcMillisFormatter.format(instant) != createdAt) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        return CursorPayload(domainId, problemId, createdAt, revisionId)
    }

    fun revisionPageCursor(domainId: String, problemId: Int, createdAtIso: String, revisionId: String): String {
        val payload = buildJsonObject {
            put("v", 1)
            put("domainId", domainId)
            put("problemId", problemId)
            put("createdAt", createdAtIso)
            put("revisionId", revisionId)
        }
        val bytes = canonicalJson(payload).toByteArray(StandardCharsets.UTF_8)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    // ------------------------------------------------------------------
    // Game DTOs — levelId string on map/hint response vs integer on hint/run request
    // ------------------------------------------------------------------

    fun decodeGameMap(text: String): GameMapDto {
        val obj = requireObjectRoot(parseJson(text))
        val arr = obj["levels"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "levels")
        val levels = arr.map { item ->
            val o = item as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "levels")
            val levelId = if (o.containsKey("levelId")) readStringNonNull(o["levelId"], "levelId") else null
            val title = if (o.containsKey("title")) readStringNonNull(o["title"], "title") else null
            val difficulty = if (o.containsKey("difficulty")) readStringNonNull(o["difficulty"], "difficulty") else null
            GameLevelDto(levelId = levelId, title = title, difficulty = difficulty)
        }
        return GameMapDto(levels = levels)
    }

    fun decodeGameHintResponse(text: String): GameHintDto {
        val obj = requireObjectRoot(parseJson(text))
        val levelId = if (obj.containsKey("levelId")) readStringNonNull(obj["levelId"], "levelId") else null
        val capped = if (obj.containsKey("capped")) readBooleanNonNull(obj["capped"], "capped") else null
        val opened = if (obj.containsKey("opened")) readBooleanNonNull(obj["opened"], "opened") else null
        val stars = if (obj.containsKey("stars")) readIntNonNull(obj["stars"], "stars", min = 0) else null
        val tiers = if (obj.containsKey("tiers")) {
            val arr = obj["tiers"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "tiers")
            arr.map { readStringNonNull(it, "tiers") }
        } else {
            null
        }
        val totalStars = if (obj.containsKey("totalStars")) readIntNonNull(obj["totalStars"], "totalStars", min = 0) else null
        return GameHintDto(levelId = levelId, capped = capped, opened = opened, stars = stars, tiers = tiers, totalStars = totalStars)
    }

    fun parseGameHintRequest(input: JsonObject): GameHintRequestDto {
        val allowed = setOf("levelId", "tier")
        for (key in input.keys) if (key !in allowed) throw ContractViolationException("UNEXPECTED_FIELD", key)
        requirePresence(input, "levelId")
        requirePresence(input, "tier")
        val levelId = parseLevelIdRequestInteger(input["levelId"])
        val tier = readStringNonNull(input["tier"], "tier")
        if (tier !in setOf("nudge", "diagram", "solution")) throw ContractViolationException("INVALID_HINT_TIER", "tier")
        return GameHintRequestDto(levelId = levelId, tier = tier)
    }

    fun gameHintRequestBody(dto: GameHintRequestDto): JsonObject {
        if (dto.levelId < 1) throw ContractViolationException("INVALID_PROBLEM_ID", "levelId")
        if (dto.tier !in setOf("nudge", "diagram", "solution")) throw ContractViolationException("INVALID_HINT_TIER", "tier")
        return buildJsonObject {
            put("levelId", dto.levelId)
            put("tier", dto.tier)
        }
    }

    private fun parseLevelIdRequestInteger(el: JsonElement?): Int {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || !jsonIntegerRegex.matches(prim.content)) {
            // Server live code on string levelId copied verbatim from /game/map: 400 INVALID_PROBLEM_ID.
            throw ContractViolationException("INVALID_PROBLEM_ID", "levelId")
        }
        val v = prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_PROBLEM_ID", "levelId")
        if (v < 1) throw ContractViolationException("INVALID_PROBLEM_ID", "levelId")
        return v
    }

    fun parseGameRunRequest(input: JsonObject): GameRunRequestDto {
        val allowed = setOf("levelId", "revisionId", "runtimeId", "topology", "idempotencyKey")
        for (key in input.keys) if (key !in allowed) throw ContractViolationException("UNEXPECTED_FIELD", key)
        val levelId = parseLevelIdRequestInteger(input["levelId"])
        val topologyEl = input["topology"] as? JsonPrimitive
        if (topologyEl == null || !topologyEl.isString || topologyEl.content.isEmpty() ||
            topologyEl.content.length > MAX_SOURCE_BYTES ||
            topologyEl.content.toByteArray(StandardCharsets.UTF_8).size > MAX_SOURCE_BYTES
        ) {
            throw ContractViolationException("INVALID_STRING", "topology")
        }
        val revisionId = parseRequestString(input["revisionId"], "revisionId", maxBytes = 128, pattern = tokenPattern, minLength = 1)
        val runtimeEl = input["runtimeId"] as? JsonPrimitive
        if (runtimeEl == null || !runtimeEl.isString || runtimeEl.content !in knownRuntimeIds) {
            throw ContractViolationException("UNKNOWN_RUNTIME", "runtimeId")
        }
        val idemKey = parseRequestString(input["idempotencyKey"], "idempotencyKey", maxBytes = 128, pattern = tokenPattern, minLength = 8)
        return GameRunRequestDto(
            levelId = levelId,
            revisionId = revisionId,
            runtimeId = runtimeEl.content,
            topology = topologyEl.content,
            idempotencyKey = idemKey,
        )
    }

    fun gameRunRequestBody(dto: GameRunRequestDto): JsonObject = buildJsonObject {
        put("levelId", dto.levelId)
        put("revisionId", dto.revisionId)
        put("runtimeId", dto.runtimeId)
        put("topology", dto.topology)
        put("idempotencyKey", dto.idempotencyKey)
    }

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

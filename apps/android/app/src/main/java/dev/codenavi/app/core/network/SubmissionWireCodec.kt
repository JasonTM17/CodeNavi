package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.BoundaryCodecDto
import dev.codenavi.app.core.model.GameRunQuota
import dev.codenavi.app.core.model.HistoryPageDto
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.SubmissionLifecycle
import dev.codenavi.app.core.model.SubmissionRecordDto
import dev.codenavi.app.core.model.SubmissionRequestDto
import dev.codenavi.app.core.model.Verdict
import java.nio.charset.StandardCharsets
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Boundary-codec, submission-request and submission-record codecs (`boundary-codecs.json`,
 * `submission-cases.json`, `history-cases.json`). Request parsing rejects unexpected fields and
 * oversize `source`/`input` payloads before any transport call.
 */
internal object SubmissionWireCodec {
    // ------------------------------------------------------------------
    // BoundaryCodec (43 fixture vectors)
    // ------------------------------------------------------------------

    fun decodeBoundaryCodec(text: String): BoundaryCodecDto = decodeBoundaryCodec(WireCodec.parseJson(text))

    fun decodeBoundaryCodec(element: JsonElement): BoundaryCodecDto {
        val obj = WireCodec.requireObjectRoot(element)
        WireCodec.checkRequiredInOrder(obj, listOf("value", "sampleValue", "label", "locale", "createdAt", "verdict"))

        // Pass 2 in sorted property order: createdAt, label, locale, sampleValue, value, verdict.
        val createdAtRaw = WireCodec.readStringNonNull(obj["createdAt"], "createdAt")
        if (!WireCodec.isoOffsetRegex.matches(createdAtRaw)) throw ContractViolationException("INVALID_INSTANT", "createdAt")
        val createdAtEpochMs = try {
            OffsetDateTime.parse(createdAtRaw, DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant().toEpochMilli()
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_INSTANT", "createdAt")
        }

        val label = WireCodec.readStringNonNull(obj["label"], "label")
        val labelBytes = label.toByteArray(StandardCharsets.UTF_8).size
        if (labelBytes < 1 || labelBytes > 64) throw ContractViolationException("INVALID_STRING_LENGTH", "label")

        val localeRaw = WireCodec.readStringNonNull(obj["locale"], "locale")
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
        val value = WireCodec.decodeHttpInt64(valueEl, "value")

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
    // SubmissionRequest / RunRequest (parseSubmissionRequest) — 15 cases
    // ------------------------------------------------------------------

    fun parseSubmissionRequest(input: JsonObject): SubmissionRequestDto {
        val allowed = setOf("problemId", "revisionId", "runtimeId", "source", "idempotencyKey", "input")
        for (key in input.keys) {
            if (key !in allowed) throw ContractViolationException("UNEXPECTED_FIELD", "submission.$key")
        }
        val problemId = parseRequestInteger(input["problemId"], "problemId", min = 1)
        val revisionId = parseRequestString(
            input["revisionId"], "revisionId", maxBytes = 128, pattern = WireCodec.tokenPattern, minLength = 1,
        )
        val runtimeEl = input["runtimeId"]
        val runtimePrim = runtimeEl as? JsonPrimitive
        if (runtimeEl is JsonNull || runtimePrim == null || !runtimePrim.isString || runtimePrim.content !in WireCodec.knownRuntimeIds) {
            throw ContractViolationException("UNKNOWN_RUNTIME", "runtimeId")
        }
        val runtimeId = runtimePrim.content
        val source = parseRequestString(input["source"], "source", maxBytes = WireCodec.MAX_SOURCE_BYTES, pattern = null, minLength = 1)
        val idempotencyKey = parseRequestString(
            input["idempotencyKey"], "idempotencyKey", maxBytes = 128, pattern = WireCodec.tokenPattern, minLength = 8,
        )
        var canonicalInput: JsonElement? = null
        var hasInput = false
        if (input.containsKey("input")) {
            hasInput = true
            val raw = WireCodec.canonicalJson(input["input"] ?: JsonNull)
            if (raw.toByteArray(StandardCharsets.UTF_8).size > WireCodec.MAX_INPUT_BYTES) {
                throw ContractViolationException("INPUT_TOO_LARGE", "input")
            }
            canonicalInput = WireCodec.parseJson(raw)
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
        if (el is JsonNull || prim == null || prim.isString || !WireCodec.jsonIntegerRegex.matches(prim.content)) {
            throw ContractViolationException("INVALID_INTEGER", field)
        }
        val value = prim.content.toLongOrNull() ?: throw ContractViolationException("INVALID_INTEGER", field)
        if (value < min || value > WireCodec.MAX_SAFE_JSON_INTEGER || value > Int.MAX_VALUE) {
            throw ContractViolationException("INVALID_INTEGER", field)
        }
        return value.toInt()
    }

    internal fun parseRequestString(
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

    fun decodeSubmissionRecord(text: String): SubmissionRecordDto = decodeSubmissionRecord(WireCodec.parseJson(text))

    fun decodeSubmissionRecord(element: JsonElement): SubmissionRecordDto {
        val obj = WireCodec.requireObjectRoot(element)
        WireCodec.checkRequiredInOrder(obj, submissionRecordRequired)
        return readSubmissionRecordFields(obj, includeQuota = false)
    }

    fun decodeGameRunAccepted(text: String): SubmissionRecordDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, submissionRecordRequired + "quota")
        return readSubmissionRecordFields(obj, includeQuota = true)
    }

    private fun readSubmissionRecordFields(obj: JsonObject, includeQuota: Boolean): SubmissionRecordDto {
        val recordId = WireCodec.readStringNonNull(obj["recordId"], "recordId")
        if (recordId.length !in 24..36 || !WireCodec.recordIdPattern.matches(recordId)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "recordId")
        }
        val problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        val runtimeId = WireCodec.readStringNonNull(obj["runtimeId"], "runtimeId")
        if (runtimeId !in WireCodec.knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        val modeRaw = WireCodec.readStringNonNull(obj["mode"], "mode")
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        val purpose = WireCodec.readStringNonNull(obj["purpose"], "purpose")
        if (purpose !in setOf("run", "submit")) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "purpose")
        val lifecycleRaw = WireCodec.readStringNonNull(obj["lifecycle"], "lifecycle")
        val lifecycle = SubmissionLifecycle.fromWireOrUnknown(lifecycleRaw)
        val generation = WireCodec.readIntNonNull(obj["generation"], "generation", min = 0, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val sequence = WireCodec.readIntNonNull(obj["sequence"], "sequence", min = 0, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val verdict = decodeClosedNullableVerdict(obj["verdict"], "verdict")
        val reasonCode = WireCodec.readStringOrNull(obj["reasonCode"], "reasonCode")
        val timeMs = WireCodec.readLongNonNull(obj["timeMs"], "timeMs", min = 0)
        val memoryKiB = WireCodec.readLongNonNull(obj["memoryKiB"], "memoryKiB", min = 0)
        val createdAt = WireCodec.readStringNonNull(obj["createdAt"], "createdAt")
        val updatedAt = WireCodec.readStringNonNull(obj["updatedAt"], "updatedAt")
        val cleanupPending = WireCodec.readBooleanNonNull(obj["cleanupPending"], "cleanupPending")

        val source = if (obj.containsKey("source")) WireCodec.readStringOrNull(obj["source"], "source") else null
        var runKind: String? = null
        if (obj.containsKey("runKind")) {
            runKind = WireCodec.readStringNonNull(obj["runKind"], "runKind")
            // Spring records `sample` for sample runs; the locked Node projection says `samples`.
            if (runKind !in setOf("samples", "sample", "custom")) {
                throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runKind")
            }
        }
        var receiptToken: String? = null
        var hasReceiptToken = false
        if (obj.containsKey("receiptToken")) {
            receiptToken = WireCodec.readStringNonNull(obj["receiptToken"], "receiptToken", minLength = 10)
            hasReceiptToken = true
        }
        var idempotencyReplay: String? = null
        if (obj.containsKey("idempotencyReplay")) {
            idempotencyReplay = WireCodec.readStringNonNull(obj["idempotencyReplay"], "idempotencyReplay")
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
        WireCodec.checkRequiredInOrder(obj, listOf("runsUsed", "limit"))
        val runsUsed = WireCodec.readIntNonNull(obj["runsUsed"], "runsUsed", min = 0)
        val limit = WireCodec.readIntNonNull(obj["limit"], "limit", min = 1)
        val counted = if (obj.containsKey("counted")) WireCodec.readBooleanNonNull(obj["counted"], "counted") else null
        return GameRunQuota(runsUsed = runsUsed, limit = limit, counted = counted)
    }

    /**
     * Decodes a `202` admission response. 202 is NEVER an assertion of `AC` (`x-acceptance-means-verdict-ac: false`):
     * verdict must be a closed 8-enum value or null and `AC` on initial HTTP 202 rejects fail-closed.
     */
    fun decodeSubmissionAccepted(text: String, httpStatus: Int = 202): SubmissionRecordDto =
        decodeSubmissionAccepted(WireCodec.parseJson(text), httpStatus)

    fun decodeSubmissionAccepted(element: JsonElement, httpStatus: Int = 202): SubmissionRecordDto {
        val record = decodeSubmissionRecord(element)
        if (httpStatus == 202 && record.verdict == Verdict.Accepted) {
            throw ContractViolationException("ADMISSION_VERDICT_AC_FORBIDDEN", "verdict")
        }
        return record
    }

    fun decodeHistoryPage(text: String): HistoryPageDto<SubmissionRecordDto> {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("items", "total", "page", "pageSize"))
        val total = WireCodec.readIntNonNull(obj["total"], "total", min = 0, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val page = WireCodec.readIntNonNull(obj["page"], "page", min = 1, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val pageSize = WireCodec.readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val arr = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        return HistoryPageDto(items = arr.map { decodeSubmissionRecord(it) }, total = total, page = page, pageSize = pageSize)
    }
}

package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto
import dev.codenavi.app.core.model.SubmissionHistoryItemDto
import dev.codenavi.app.core.model.SubmissionRecordDto
import dev.codenavi.app.core.model.Verdict
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Spring submission surface bridge (`SubmissionAcceptedResponse`, `SubmissionSummaryView` and
 * `SubmissionHistoryPage`). Split out of [SpringCompatCodec] to keep every production `.kt` file
 * inside the 600-line gate while sharing the same tolerant-reader helpers.
 */
internal object SpringSubmissionCompatCodec {
    private val springLifecycleWireValues = setOf(
        "queued", "running", "finished", "cancelled", "canceled", "failed_infra",
    )
    private val springRunKindWireValues = setOf("sample", "samples", "custom")

    /** Spring summary rows carry `pid`; the locked mobile-v1 record only carries `problemId`. */
    private fun isSpringSubmissionShape(obj: JsonObject): Boolean = obj.containsKey("pid")

    /**
     * Spring admission responses (`SubmissionAcceptedResponse`) have no `pid`, but they do carry
     * `replayed`/`pillar` and omit the locked `updatedAt`/`cleanupPending` keys.
     */
    private fun isSpringAcceptedShape(obj: JsonObject): Boolean =
        isSpringSubmissionShape(obj) || obj.containsKey("replayed") || obj.containsKey("pillar") ||
            (!obj.containsKey("updatedAt") && !obj.containsKey("cleanupPending"))

    private fun canonicalSpringLifecycle(raw: String): String = if (raw == "cancelled") "canceled" else raw

    private fun readVerdictOrNull(el: JsonElement?, field: String = "verdict"): Verdict? {
        if (el == null || el is JsonNull) return null
        val prim = el as? JsonPrimitive
        if (prim == null || !prim.isString) throw ContractViolationException("INVALID_FIELD_TYPE", field)
        return Verdict.fromWire(prim.content) ?: throw ContractViolationException("UNKNOWN_ENUM_VALUE", field)
    }

    private fun readTimestamp(el: JsonElement?, field: String): String {
        val value = SpringCompatCodec.readStringNonNull(el, field)
        if (!WireCodec.isoOffsetRegex.matches(value)) throw ContractViolationException("INVALID_INSTANT", field)
        return value
    }

    private fun readSpringLifecycle(el: JsonElement?): String {
        val raw = SpringCompatCodec.readStringNonNull(el, "lifecycle")
        if (raw !in springLifecycleWireValues) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "lifecycle")
        return canonicalSpringLifecycle(raw)
    }

    private fun readSpringRunKind(obj: JsonObject): String? {
        if (!obj.containsKey("runKind") || obj["runKind"] is JsonNull) return null
        val raw = SpringCompatCodec.readStringNonNull(obj["runKind"], "runKind")
        if (raw !in springRunKindWireValues) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runKind")
        return raw
    }

    private fun readSpringRecordId(obj: JsonObject): String {
        val recordId = SpringCompatCodec.readStringNonNull(obj["recordId"], "recordId")
        if (!WireCodec.recordIdPattern.matches(recordId)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "recordId")
        }
        return recordId
    }

    /** Spring serializes `pid` and the derived `problemId` getter; both must agree when present. */
    private fun readSpringProblemId(obj: JsonObject): Int {
        val aliasEl = obj["problemId"]
        val pidEl = obj["pid"]
        val alias = if (aliasEl == null || aliasEl is JsonNull) {
            null
        } else {
            SpringCompatCodec.readIntNonNull(aliasEl, "problemId", min = 1)
        }
        val pid = if (pidEl == null || pidEl is JsonNull) {
            null
        } else {
            SpringCompatCodec.readIntNonNull(pidEl, "pid", min = 1)
        }
        return when {
            alias != null && pid != null ->
                if (alias == pid) alias else throw ContractViolationException("CONTRACT_MISMATCH", "problemId")
            alias != null -> alias
            pid != null -> pid
            else -> throw ContractViolationException("MISSING_REQUIRED_FIELD", "problemId")
        }
    }

    /**
     * Decodes either the locked mobile-v1 `SubmissionAccepted` or Spring
     * `SubmissionAcceptedResponse`. Spring still forbids `AC` on a 202 admission response.
     */
    fun decodeDualSubmissionAccepted(text: String, httpStatus: Int = 202): SubmissionAcceptedDto {
        val element = SpringCompatCodec.parseJson(text)
        val obj = SpringCompatCodec.requireObject(element)
        if (isSpringAcceptedShape(obj)) return decodeSpringSubmissionAccepted(obj, httpStatus)
        return SubmissionWireCodec.decodeSubmissionAccepted(element, httpStatus).toAcceptedDto()
    }

    private fun decodeSpringSubmissionAccepted(obj: JsonObject, httpStatus: Int): SubmissionAcceptedDto {
        SpringCompatCodec.requirePresence(obj, "recordId")
        SpringCompatCodec.requirePresence(obj, "purpose")
        SpringCompatCodec.requirePresence(obj, "mode")
        SpringCompatCodec.requirePresence(obj, "runtimeId")
        SpringCompatCodec.requirePresence(obj, "lifecycle")
        SpringCompatCodec.requirePresence(obj, "generation")
        SpringCompatCodec.requirePresence(obj, "replayed")
        SpringCompatCodec.requirePresence(obj, "createdAt")
        val recordId = readSpringRecordId(obj)
        val problemId = readSpringProblemId(obj)
        val revisionId = SpringCompatCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        if (!WireCodec.uuidLowerRegex.matches(revisionId)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "revisionId")
        }
        val purpose = SpringCompatCodec.readStringNonNull(obj["purpose"], "purpose")
        if (purpose !in setOf("run", "submit")) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "purpose")
        val modeRaw = SpringCompatCodec.readStringNonNull(obj["mode"], "mode")
        val runtimeId = SpringCompatCodec.readStringNonNull(obj["runtimeId"], "runtimeId")
        if (runtimeId !in WireCodec.knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        val lifecycle = readSpringLifecycle(obj["lifecycle"])
        val verdict = readVerdictOrNull(obj["verdict"])
        if (httpStatus == 202 && verdict == Verdict.Accepted) {
            throw ContractViolationException("ADMISSION_VERDICT_AC_FORBIDDEN", "verdict")
        }
        return SubmissionAcceptedDto(
            recordId = recordId,
            problemId = problemId,
            revisionId = revisionId,
            purpose = purpose,
            runKind = readSpringRunKind(obj),
            mode = modeRaw,
            runtimeId = runtimeId,
            lifecycle = lifecycle,
            verdict = verdict,
            generation = SpringCompatCodec.readIntNonNull(
                obj["generation"], "generation", min = 0,
                max = SpringCompatCodec.MAX_SAFE_JSON_INTEGER,
            ),
            sequence = if (obj.containsKey("sequence")) {
                SpringCompatCodec.readIntNonNull(
                    obj["sequence"], "sequence", min = 0,
                    max = SpringCompatCodec.MAX_SAFE_JSON_INTEGER,
                )
            } else {
                1
            },
            replayed = SpringCompatCodec.readBooleanNonNull(obj["replayed"], "replayed"),
            createdAt = readTimestamp(obj["createdAt"], "createdAt"),
        )
    }

    private fun SubmissionRecordDto.toAcceptedDto() = SubmissionAcceptedDto(
        recordId = recordId,
        problemId = problemId,
        revisionId = revisionId,
        purpose = purpose,
        runKind = runKind,
        mode = modeRaw,
        runtimeId = runtimeId,
        lifecycle = lifecycleRaw,
        verdict = verdict,
        generation = generation,
        sequence = sequence,
        replayed = false,
        createdAt = createdAt,
    )

    /**
     * Decodes the Spring history surface: the non-paged `GET /submissions` array and the paged
     * `SubmissionHistoryPage`, while still routing locked mobile-v1 pages through [SubmissionWireCodec].
     */
    fun decodeDualSubmissionHistory(text: String): SubmissionHistoryDto {
        val element = SpringCompatCodec.parseJson(text)
        if (element is JsonArray) {
            val items = element.map { decodeSpringHistoryItem(SpringCompatCodec.requireObject(it)) }
            return SubmissionHistoryDto(
                items = items,
                page = 1,
                pageSize = items.size.coerceIn(1, 100),
                total = items.size,
                hasMore = false,
            )
        }
        val obj = SpringCompatCodec.requireObject(element)
        SpringCompatCodec.requirePresence(obj, "items")
        val itemsEl = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        val springShape = obj.containsKey("hasMore") || !obj.containsKey("total") ||
            (itemsEl.firstOrNull()?.let { it is JsonObject && isSpringSubmissionShape(it) } == true)
        if (!springShape) {
            val page = SubmissionWireCodec.decodeHistoryPage(text)
            return SubmissionHistoryDto(
                items = page.items.map { it.toHistoryItemDto() },
                page = page.page,
                pageSize = page.pageSize,
                total = page.total,
                hasMore = page.total > page.page * page.pageSize,
            )
        }
        val items = itemsEl.map { decodeSpringHistoryItem(SpringCompatCodec.requireObject(it)) }
        val page = if (obj.containsKey("page")) SpringCompatCodec.readIntNonNull(obj["page"], "page", min = 1) else 1
        val pageSize = if (obj.containsKey("pageSize")) {
            SpringCompatCodec.readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        } else {
            items.size.coerceIn(1, 100)
        }
        val total = if (obj.containsKey("total")) {
            SpringCompatCodec.readIntNonNull(
                obj["total"], "total", min = 0,
                max = SpringCompatCodec.MAX_SAFE_JSON_INTEGER,
            )
        } else {
            items.size
        }
        val hasMore = if (obj.containsKey("hasMore")) {
            SpringCompatCodec.readBooleanNonNull(obj["hasMore"], "hasMore")
        } else {
            total > page * pageSize
        }
        return SubmissionHistoryDto(items = items, page = page, pageSize = pageSize, total = total, hasMore = hasMore)
    }

    private fun decodeSpringHistoryItem(obj: JsonObject): SubmissionHistoryItemDto {
        SpringCompatCodec.requirePresence(obj, "recordId")
        SpringCompatCodec.requirePresence(obj, "purpose")
        SpringCompatCodec.requirePresence(obj, "lifecycle")
        SpringCompatCodec.requirePresence(obj, "generation")
        SpringCompatCodec.requirePresence(obj, "createdAt")
        val recordId = readSpringRecordId(obj)
        val problemId = readSpringProblemId(obj)
        val purpose = SpringCompatCodec.readStringNonNull(obj["purpose"], "purpose")
        if (purpose !in setOf("run", "submit")) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "purpose")
        val lifecycle = readSpringLifecycle(obj["lifecycle"])
        val revisionId = if (!obj.containsKey("revisionId") || obj["revisionId"] is JsonNull) {
            null
        } else {
            SpringCompatCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        }
        val reasonCode = if (!obj.containsKey("reasonCode") || obj["reasonCode"] is JsonNull) {
            null
        } else {
            SpringCompatCodec.readStringNonNull(obj["reasonCode"], "reasonCode")
        }
        return SubmissionHistoryItemDto(
            recordId = recordId,
            problemId = problemId,
            purpose = purpose,
            lifecycle = lifecycle,
            verdict = readVerdictOrNull(obj["verdict"]),
            score = readDecimalOrNull(obj["score"]),
            stars = if (!obj.containsKey("stars") || obj["stars"] is JsonNull) {
                null
            } else {
                SpringCompatCodec.readIntNonNull(obj["stars"], "stars", min = 0)
            },
            generation = SpringCompatCodec.readIntNonNull(
                obj["generation"], "generation", min = 0,
                max = SpringCompatCodec.MAX_SAFE_JSON_INTEGER,
            ),
            sequence = if (obj.containsKey("sequence")) {
                SpringCompatCodec.readIntNonNull(
                    obj["sequence"], "sequence", min = 0,
                    max = SpringCompatCodec.MAX_SAFE_JSON_INTEGER,
                )
            } else {
                1
            },
            runKind = readSpringRunKind(obj),
            revisionId = revisionId,
            reasonCode = reasonCode,
            timeMs = readSpringTimeMs(obj["timeMs"]),
            createdAt = readTimestamp(obj["createdAt"], "createdAt"),
        )
    }

    /** Spring serializes `score` (`BigDecimal`) as a JSON number; keep the exact decimal text. */
    private fun readDecimalOrNull(el: JsonElement?): String? {
        if (el == null || el is JsonNull) return null
        val prim = el as? JsonPrimitive ?: throw ContractViolationException("INVALID_FIELD_TYPE", "score")
        if (prim.isString || prim.content.toDoubleOrNull() == null) {
            throw ContractViolationException("INVALID_FIELD_TYPE", "score")
        }
        return prim.content
    }

    /** Spring serializes `timeMs` as a Double (`0.0`); the app keeps whole milliseconds. */
    private fun readSpringTimeMs(el: JsonElement?): Long {
        val prim = el as? JsonPrimitive
        if (el == null || el is JsonNull || prim == null || prim.isString) {
            return 0L
        }
        val value = prim.content.toDoubleOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", "timeMs")
        if (!value.isFinite() || value < 0.0) throw ContractViolationException("INVALID_FIELD_TYPE", "timeMs")
        return value.toLong()
    }

    private fun SubmissionRecordDto.toHistoryItemDto() = SubmissionHistoryItemDto(
        recordId = recordId,
        problemId = problemId,
        purpose = purpose,
        lifecycle = lifecycleRaw,
        verdict = verdict,
        score = null,
        stars = null,
        generation = generation,
        sequence = sequence,
        runKind = runKind,
        revisionId = revisionId,
        reasonCode = reasonCode,
        timeMs = timeMs,
        createdAt = createdAt,
    )
}

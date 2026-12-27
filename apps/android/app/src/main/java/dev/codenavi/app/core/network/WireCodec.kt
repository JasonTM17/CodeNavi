package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.DifficultyFilter
import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.SessionUser
import dev.codenavi.app.core.model.SessionWire
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class ContractViolationException(
    val errorCode: String,
    val field: String,
) : Exception("Contract violation $errorCode at $field")

object WireCodec {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = true
        isLenient = false
    }
    private val integerRegex = Regex("^(0|[1-9][0-9]*)$")
    private val codePattern = Regex("^[A-Z0-9_]{1,64}$")
    private val requestIdPattern = Regex("^[A-Za-z0-9._-]{8,64}$")

    private val knownRuntimeIds = setOf(
        "cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim",
    )

    fun decodeRuntimeIdFailClosed(raw: String): String {
        if (raw !in knownRuntimeIds) throw ContractViolationException("UNKNOWN_ENUM_VALUE", "runtimeId")
        return raw
    }

    private fun parseObject(text: String): JsonObject {
        val element = try {
            json.parseToJsonElement(text)
        } catch (e: Exception) {
            throw ContractViolationException("INVALID_JSON", "")
        }
        return element as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "root")
    }

    private fun requireKey(obj: JsonObject, key: String) {
        if (!obj.containsKey(key)) throw ContractViolationException("MISSING_REQUIRED_FIELD", key)
    }

    private fun readString(obj: JsonObject, key: String): String {
        requireKey(obj, key)
        val el = obj[key] ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        val prim = el as? JsonPrimitive ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        if (!prim.isString) throw ContractViolationException("INVALID_FIELD_TYPE", key)
        return prim.content
    }

    private fun readInt(obj: JsonObject, key: String, minValue: Int): Int {
        requireKey(obj, key)
        val el = obj[key] ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        val prim = el as? JsonPrimitive ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        if (prim.isString || !prim.content.matches(integerRegex)) {
            throw ContractViolationException("INVALID_FIELD_TYPE", key)
        }
        val value = prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        if (value < minValue) throw ContractViolationException("INVALID_FIELD_TYPE", key)
        return value
    }

    private fun readBoolean(obj: JsonObject, key: String): Boolean {
        requireKey(obj, key)
        val el = obj[key] ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        val prim = el as? JsonPrimitive ?: throw ContractViolationException("INVALID_FIELD_TYPE", key)
        if (prim.isString || (prim.content != "true" && prim.content != "false")) {
            throw ContractViolationException("INVALID_FIELD_TYPE", key)
        }
        return prim.content.toBooleanStrict()
    }

    fun decodeProblemSummary(element: JsonElement): ProblemSummary {
        val obj = element as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "problem")
        val problemId = readInt(obj, "problemId", minValue = 1)
        val title = readString(obj, "title")
        val modeRaw = readString(obj, "mode")
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        val difficultyRaw = readString(obj, "difficulty")
        val difficulty = DifficultyFilter.normalizeOrUnknown(difficultyRaw)
        val revisionId = readString(obj, "revisionId")
        // bestStars is required-nullable: key must exist, explicit null is valid, absent is an error.
        val bestStarsEl = obj["bestStars"] ?: throw ContractViolationException("MISSING_REQUIRED_FIELD", "bestStars")
        val bestStars: Int? = when {
            bestStarsEl is JsonNull -> null
            else -> {
                val prim = bestStarsEl as? JsonPrimitive ?: throw ContractViolationException("INVALID_FIELD_TYPE", "bestStars")
                if (prim.isString || !prim.content.matches(integerRegex)) {
                    throw ContractViolationException("INVALID_FIELD_TYPE", "bestStars")
                }
                prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_FIELD_TYPE", "bestStars")
            }
        }
        val bookmarked = readBoolean(obj, "bookmarked")

        // reviewNote is optional-nonnullable: absent is valid and stays absent; explicit null is INVALID_FIELD_TYPE.
        var reviewNote: String? = null
        var hasReviewNote = false
        if (obj.containsKey("reviewNote")) {
            val el = obj["reviewNote"]
            val prim = el as? JsonPrimitive
            if (el is JsonNull || prim == null || !prim.isString) {
                throw ContractViolationException("INVALID_FIELD_TYPE", "reviewNote")
            }
            reviewNote = prim.content
            hasReviewNote = true
        }

        return ProblemSummary(
            problemId = problemId,
            title = title,
            mode = mode,
            modeRaw = modeRaw,
            enumDegraded = mode == ProblemMode.Unknown,
            difficulty = difficulty,
            difficultyRaw = difficultyRaw,
            revisionId = revisionId,
            bestStars = bestStars,
            bookmarked = bookmarked,
            reviewNote = reviewNote,
            hasReviewNote = hasReviewNote,
        )
    }

    fun decodeProblemSummary(text: String): ProblemSummary = decodeProblemSummary(parseObject(text))

    fun decodeProblemPage(text: String): List<ProblemSummary> {
        val obj = parseObject(text)
        val itemsEl = obj["items"] ?: throw ContractViolationException("MISSING_REQUIRED_FIELD", "items")
        val items = itemsEl as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        readInt(obj, "total", minValue = 0)
        return items.map { decodeProblemSummary(it) }
    }

    fun decodeSession(text: String): SessionWire {
        val obj = parseObject(text)
        // user is required-nullable per Phase 22: absent key is contract error, explicit null is guest.
        requireKey(obj, "user")
        val userEl = obj["user"]
        val user: SessionUser? = when {
            userEl is JsonNull -> null
            userEl is JsonObject -> SessionUser(id = readString(userEl, "id"), name = readString(userEl, "name"))
            else -> throw ContractViolationException("INVALID_FIELD_TYPE", "user")
        }
        val csrf = if (obj.containsKey("csrfToken")) {
            val prim = obj["csrfToken"] as? JsonPrimitive
            if (prim != null && prim.isString) prim.content else null
        } else null
        return SessionWire(user = user, csrfToken = csrf)
    }

    data class ErrorEnvelope(val code: String, val requestId: String)

    fun decodeErrorEnvelope(text: String): ErrorEnvelope {
        val obj = parseObject(text)
        val errObj = obj["error"] as? JsonObject ?: throw ContractViolationException("INVALID_ERROR_ENVELOPE", "error")
        val code = readString(errObj, "code")
        val requestId = readString(errObj, "requestId")
        if (!code.matches(codePattern) || !requestId.matches(requestIdPattern)) {
            throw ContractViolationException("INVALID_ERROR_ENVELOPE", "error")
        }
        return ErrorEnvelope(code = code, requestId = requestId)
    }
}

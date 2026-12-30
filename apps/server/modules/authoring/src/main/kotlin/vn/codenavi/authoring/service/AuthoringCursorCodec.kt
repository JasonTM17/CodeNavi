package vn.codenavi.authoring.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import vn.codenavi.authoring.api.RevisionRecord
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.Base64
import java.util.UUID

/**
 * Cursor encoding/decoding, pagination and RBAC predicate helpers for [AuthoringService] (`OVL2-07`).
 * Stateless: it holds no repository, cache or request state.
 */
internal class AuthoringCursorCodec(
    private val objectMapper: ObjectMapper,
) {

    internal fun isReviewerOnly(principal: Principal): Boolean =
        principal.hasRole("reviewer") && !canAuthor(principal)

    internal fun canAuthor(principal: Principal): Boolean =
        isAdmin(principal) || principal.hasRole("author") || principal.hasRole("publisher")

    internal fun isAdmin(principal: Principal): Boolean =
        principal.hasRole("admin") || principal.hasRole("staff")

    internal fun actorRole(principal: Principal): String =
        ROLE_PRIORITY.firstOrNull { principal.hasRole(it) } ?: principal.roles.firstOrNull() ?: "unknown"
    internal fun parseProblemId(raw: String): Int {
        val value = raw.toIntOrNull()
        if (value == null || value < 1) throw ValidationError("INVALID_PROBLEM_ID")
        return value
    }

    internal fun parseRevisionId(raw: String): UUID {
        return try {
            UUID.fromString(raw)
        } catch (_: IllegalArgumentException) {
            throw ValidationError("INVALID_REVISION_ID")
        }
    }

    internal fun parsePageSize(raw: String?): Int {
        if (raw == null) return DEFAULT_PAGE_SIZE
        if (!POSITIVE_INT_PATTERN.matches(raw)) throw ValidationError("INVALID_PAGE_SIZE")
        val value = raw.toIntOrNull() ?: throw ValidationError("INVALID_PAGE_SIZE")
        if (value < 1 || value > MAX_PAGE_SIZE) throw ValidationError("INVALID_PAGE_SIZE")
        return value
    }

    internal fun parseRevisionCursor(raw: String?, domainId: String, problemId: Int): Pair<Instant, UUID>? {
        if (raw == null) return null
        if (raw.isEmpty() || raw.length > MAX_CURSOR_LENGTH || !CURSOR_PATTERN.matches(raw)) {
            throw ValidationError("INVALID_REVISION_CURSOR")
        }
        return try {
            val decoded = String(Base64.getUrlDecoder().decode(raw), StandardCharsets.UTF_8)
            val node = objectMapper.readTree(decoded)
            if (!node.isObject || node.path("v").asInt(-1) != 1) throw ValidationError("INVALID_REVISION_CURSOR")
            if (node.path("domainId").asText() != domainId || node.path("problemId").asInt(-1) != problemId) {
                throw ValidationError("INVALID_REVISION_CURSOR")
            }
            val createdAt = Instant.parse(node.path("createdAt").asText())
            val revisionId = UUID.fromString(node.path("revisionId").asText())
            createdAt to revisionId
        } catch (ex: ValidationError) {
            throw ex
        } catch (_: Exception) {
            throw ValidationError("INVALID_REVISION_CURSOR")
        }
    }

    internal fun encodeRevisionCursor(domainId: String, problemId: Int, revision: RevisionRecord): String {
        val payload = linkedMapOf<String, Any>(
            "v" to 1,
            "domainId" to domainId,
            "problemId" to problemId,
            "createdAt" to revision.createdAt.toString(),
            "revisionId" to revision.id.toString(),
        )
        val json = objectMapper.writeValueAsString(payload)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(StandardCharsets.UTF_8))
    }
    internal data class RevisionActionOptions(
        val expectedVersion: Long?,
        val reason: String?,
    )

    internal data class ReviewOptions(
        val decision: String,
        val reason: String?,
    )

    internal fun parseReviewOptions(body: JsonNode?): ReviewOptions {
        if (body == null || body.isNull) return ReviewOptions("approve", null)
        if (!body.isObject) throw ValidationError("INVALID_JSON")
        val names = body.fieldNames().asSequence().toList()
        if (names.any { it != "decision" && it != "reason" }) throw ValidationError("UNEXPECTED_FIELD")
        val decision = if (body.has("decision") && !body.get("decision").isNull) {
            val node = body.get("decision")
            if (!node.isTextual) throw ValidationError("INVALID_REVIEW_DECISION")
            val normalized = node.asText().trim().lowercase()
            if (normalized !in REVIEW_DECISIONS) throw ValidationError("INVALID_REVIEW_DECISION")
            normalized
        } else {
            "approve"
        }
        val reason = if (body.has("reason") && !body.get("reason").isNull) {
            val node = body.get("reason")
            if (!node.isTextual) throw ValidationError("INVALID_REASON")
            sanitizeReason(node.asText())
        } else {
            null
        }
        return ReviewOptions(decision, reason)
    }

    internal fun parseActionOptions(body: JsonNode?, allowExpectedVersion: Boolean): RevisionActionOptions {
        if (body == null || body.isNull) return RevisionActionOptions(null, null)
        if (!body.isObject) throw ValidationError("INVALID_JSON")
        var expectedVersion: Long? = null
        if (allowExpectedVersion && body.has("expectedVersion")) {
            val node = body.get("expectedVersion")
            if (!node.isIntegralNumber || !node.canConvertToLong() || node.asLong() < 0) {
                throw ValidationError("INVALID_EXPECTED_VERSION")
            }
            expectedVersion = node.asLong()
        }
        var reason: String? = null
        if (body.has("reason")) {
            val node = body.get("reason")
            if (!node.isTextual) throw ValidationError("INVALID_REASON")
            reason = sanitizeReason(node.asText())
        }
        return RevisionActionOptions(expectedVersion, reason)
    }

    internal fun sanitizeReason(raw: String?): String? {
        if (raw == null) return null
        val cleaned = raw
            .replace(CONTROL_CHARS, " ")
            .replace(WHITESPACE, " ")
            .trim()
        if (cleaned.isEmpty()) return null
        if (cleaned.length > MAX_REASON_LENGTH) throw ValidationError("INVALID_REASON")
        return cleaned
    }

    internal fun sanitizeRequestId(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        return if (REQUEST_ID_PATTERN.matches(trimmed)) trimmed else null
    }

    companion object {
        private const val DEFAULT_PAGE_SIZE = 20
        private const val MAX_PAGE_SIZE = 100
        private const val MAX_REASON_LENGTH = 200
        private const val MAX_CURSOR_LENGTH = 1024
        private val REVIEW_DECISIONS = setOf("approve", "reject")
        private val ROLE_PRIORITY = listOf("admin", "staff", "publisher", "author", "reviewer", "judge", "learner")
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]{0,8}$")
        private val CURSOR_PATTERN = Regex("^[A-Za-z0-9_-]+$")
        private val REQUEST_ID_PATTERN = Regex("^[A-Za-z0-9._-]{8,64}$")
        private val CONTROL_CHARS = Regex("[\\u0000-\\u001f\\u007f]+")
        private val WHITESPACE = Regex("\\s+")
    }
}

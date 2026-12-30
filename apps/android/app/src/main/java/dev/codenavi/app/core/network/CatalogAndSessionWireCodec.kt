package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.SessionPayload
import dev.codenavi.app.core.model.SessionPermissions
import dev.codenavi.app.core.model.SessionUser
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Catalog and session codecs (PR #37 4-pillar `ProblemSummary`/`CatalogPage`/`ProblemDetail`) plus
 * `SessionPayload` (`session-error-cases.json`). Validation bodies live here so the public
 * [WireCodec] facade keeps frozen signatures while staying within the module size budget.
 */
internal object CatalogAndSessionWireCodec {
    // ------------------------------------------------------------------
    // ProblemSummary (24 fixture cases + TC-22) and CatalogPage
    // ------------------------------------------------------------------

    fun decodeProblemSummary(text: String): ProblemSummary = decodeProblemSummary(WireCodec.parseJson(text))

    fun decodeProblemSummary(element: JsonElement): ProblemSummary {
        val obj = WireCodec.requireObjectRoot(element)
        WireCodec.checkRequiredInOrder(obj, listOf("problemId", "title", "mode", "difficulty", "revisionId", "bestStars", "bookmarked"))

        // Pass 2 sorted: bestStars, bookmarked, difficulty, mode, problemId, reviewNote, revisionId, runtimeId, title.
        val bestStarsEl = obj["bestStars"]
        val bestStars: Int? = if (bestStarsEl is JsonNull) null else WireCodec.readIntNonNull(bestStarsEl, "bestStars", min = 0)
        val bookmarked = WireCodec.readBooleanNonNull(obj["bookmarked"], "bookmarked")
        val difficulty = WireCodec.readStringNonNull(obj["difficulty"], "difficulty", minLength = 1)
        val modeRaw = WireCodec.readStringNonNull(obj["mode"], "mode")
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        val problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1)

        var reviewNote: String? = null
        var hasReviewNote = false
        if (obj.containsKey("reviewNote")) {
            reviewNote = WireCodec.readStringNonNull(obj["reviewNote"], "reviewNote")
            hasReviewNote = true
        }

        val revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId", minLength = 1)
        if (obj.containsKey("runtimeId")) {
            // x-validated-only + x-enum-mode: security-fail-closed — validated, never added to output data.
            WireCodec.decodeRuntimeIdFailClosed(WireCodec.readStringNonNull(obj["runtimeId"], "runtimeId"))
        }
        val title = WireCodec.readStringNonNull(obj["title"], "title", minLength = 1)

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
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("items", "total", "page", "pageSize"))
        val total = WireCodec.readIntNonNull(obj["total"], "total", min = 0, max = WireCodec.MAX_SAFE_JSON_INTEGER)
        val page = WireCodec.readIntNonNull(obj["page"], "page", min = 1, max = 100000)
        val pageSize = WireCodec.readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        val itemsEl = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        val items = itemsEl.map { decodeProblemSummary(it) }
        return items to Triple(total, page, pageSize)
    }

    fun decodeProblemDetail(text: String, domainId: String = "default"): ProblemDetail {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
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
        val published = if (obj.containsKey("published")) WireCodec.readBooleanNonNull(obj["published"], "published") else true
        return ProblemDetail(summary = summary, statement = statement, domainId = domainId, published = published)
    }

    // ------------------------------------------------------------------
    // SessionPayload and ErrorEnvelope (session-error-cases.json)
    // ------------------------------------------------------------------

    fun decodeSession(text: String): SessionPayload = decodeSessionElement(WireCodec.parseJson(text))

    fun decodeSessionElement(element: JsonElement): SessionPayload {
        val obj = WireCodec.requireObjectRoot(element)
        WireCodec.checkRequiredInOrder(obj, listOf("domainId", "csrfToken", "user", "permissions"))

        // Pass 2 sorted: csrfToken, devLocal, domainId, permissions, role, user.
        val csrfToken = WireCodec.readStringNonNull(obj["csrfToken"], "csrfToken", minLength = 1)
        var devLocal: Boolean? = null
        var hasDevLocal = false
        if (obj.containsKey("devLocal")) {
            devLocal = WireCodec.readBooleanNonNull(obj["devLocal"], "devLocal")
            hasDevLocal = true
        }
        val domainId = WireCodec.readStringNonNull(obj["domainId"], "domainId", minLength = 1)
        val permObj = obj["permissions"] as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "permissions")
        val permissions = decodeSessionPermissions(permObj)
        var role: String? = null
        var hasRole = false
        if (obj.containsKey("role")) {
            role = WireCodec.readStringNonNull(obj["role"], "role")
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
        WireCodec.checkRequiredInOrder(obj, listOf("author", "publish", "rejudge"))
        return SessionPermissions(
            author = WireCodec.readBooleanNonNull(obj["author"], "author"),
            publish = WireCodec.readBooleanNonNull(obj["publish"], "publish"),
            rejudge = WireCodec.readBooleanNonNull(obj["rejudge"], "rejudge"),
        )
    }

    private fun decodeSessionUser(obj: JsonObject): SessionUser {
        WireCodec.checkRequiredInOrder(obj, listOf("id", "name"))
        val id = WireCodec.readIntNonNull(obj["id"], "id", min = 1)
        val name = WireCodec.readStringNonNull(obj["name"], "name", minLength = 1)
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
}

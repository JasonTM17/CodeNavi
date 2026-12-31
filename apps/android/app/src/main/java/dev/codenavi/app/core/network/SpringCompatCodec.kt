package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.SessionPayload
import dev.codenavi.app.core.model.SessionPermissions
import dev.codenavi.app.core.model.SessionUser
import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Dual-contract bridge for the production Android transport.
 *
 * `WireCodec` stays the strict, fixture-locked mobile-v1 (Node) decoder: required keys,
 * null-vs-absent semantics and error codes are unchanged. Spring returns a different
 * wire projection (docId vs problemId, no total/page/pageSize on catalog pages, missing
 * csrfToken on guest/Bearer sessions, optional native token on auth responses), so the
 * transport uses these tolerant adapters that:
 *  - preserve strictness for contract-required values that are present (wrong types fail closed);
 *  - accept Spring's documented omissions with deterministic fallbacks;
 *  - still decode Node-shaped payloads through the strict `WireCodec` functions.
 */
object SpringCompatCodec {
    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = true
        isLenient = false
    }

    private val jsonIntegerRegex = Regex("^-?(?:0|[1-9][0-9]*)\$")
    internal const val MAX_SAFE_JSON_INTEGER: Long = 9007199254740991L
    private const val SPRING_REVISION_FALLBACK_PREFIX = "spring-doc-"

    internal fun parseJson(text: String): JsonElement = try {
        json.parseToJsonElement(text)
    } catch (_: Exception) {
        throw ContractViolationException("INVALID_JSON", "")
    }

    internal fun requireObject(element: JsonElement): JsonObject =
        element as? JsonObject ?: throw ContractViolationException("INVALID_BODY_SHAPE", null)

    internal fun requirePresence(obj: JsonObject, key: String) {
        if (!obj.containsKey(key)) throw ContractViolationException("MISSING_REQUIRED_FIELD", key)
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

    internal fun readBooleanNonNull(el: JsonElement?, field: String): Boolean {
        val prim = el as? JsonPrimitive
        if (el is JsonNull || prim == null || prim.isString || (prim.content != "true" && prim.content != "false")) {
            throw ContractViolationException("INVALID_FIELD_TYPE", field)
        }
        return prim.content.toBooleanStrict()
    }

    private fun readStringOrNull(el: JsonElement?, field: String): String? {
        if (el is JsonNull) return null
        return readStringNonNull(el, field)
    }

    private fun decodePermissions(obj: JsonObject): SessionPermissions {
        val permObj = obj["permissions"] as? JsonObject
            ?: throw ContractViolationException("INVALID_FIELD_TYPE", "permissions")
        requirePresence(permObj, "author")
        requirePresence(permObj, "publish")
        requirePresence(permObj, "rejudge")
        return SessionPermissions(
            author = readBooleanNonNull(permObj["author"], "author"),
            publish = readBooleanNonNull(permObj["publish"], "publish"),
            rejudge = readBooleanNonNull(permObj["rejudge"], "rejudge"),
        )
    }

    private fun decodeSessionUser(obj: JsonObject): SessionUser {
        requirePresence(obj, "id")
        requirePresence(obj, "name")
        return SessionUser(
            id = readIntNonNull(obj["id"], "id", min = 1),
            name = readStringNonNull(obj["name"], "name", minLength = 1),
        )
    }

    private fun springRevisionId(obj: JsonObject, docId: Int): String {
        if (obj.containsKey("activeRevisionId")) {
            val el = obj["activeRevisionId"]
            if (el is JsonNull) return "$SPRING_REVISION_FALLBACK_PREFIX$docId"
            return readStringNonNull(el, "activeRevisionId", minLength = 1)
        }
        return "$SPRING_REVISION_FALLBACK_PREFIX$docId"
    }

    /** Maps Spring `ProblemCard`/`PublicProblemDetail` (docId-keyed) into the locked ProblemSummary DTO. */
    private fun decodeSpringProblemSummary(obj: JsonObject): ProblemSummary {
        requirePresence(obj, "docId")
        requirePresence(obj, "title")
        requirePresence(obj, "mode")
        requirePresence(obj, "difficulty")
        val docId = readIntNonNull(obj["docId"], "docId", min = 1)
        val title = readStringNonNull(obj["title"], "title", minLength = 1)
        val modeRaw = readStringNonNull(obj["mode"], "mode")
        val difficulty = readStringNonNull(obj["difficulty"], "difficulty", minLength = 1)
        val revisionId = springRevisionId(obj, docId)
        val bestStars = if (obj.containsKey("bestStars")) {
            if (obj["bestStars"] is JsonNull) null else readIntNonNull(obj["bestStars"], "bestStars", min = 0)
        } else {
            null
        }
        val bookmarked = if (obj.containsKey("bookmarked")) {
            readBooleanNonNull(obj["bookmarked"], "bookmarked")
        } else {
            false
        }
        var reviewNote: String? = null
        var hasReviewNote = false
        if (obj.containsKey("reviewNote")) {
            reviewNote = readStringNonNull(obj["reviewNote"], "reviewNote")
            hasReviewNote = true
        }
        if (obj.containsKey("runtimeId")) {
            WireCodec.decodeRuntimeIdFailClosed(readStringNonNull(obj["runtimeId"], "runtimeId"))
        }
        val mode = ProblemMode.fromWireOrUnknown(modeRaw)
        return ProblemSummary(
            problemId = docId,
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

    // Spring markers win over the derived `problemId`/`revisionId` getter aliases that
    // `ProblemCard`/`PublicProblemDetail` always serialize alongside `docId`/`activeRevisionId`.
    private fun isSpringProblemShape(obj: JsonObject): Boolean =
        obj.containsKey("docId") || obj.containsKey("activeRevisionId") || obj.containsKey("pillar") ||
            obj.containsKey("sortKey") || obj.containsKey("slug") || obj.containsKey("tags")

    private fun decodeProblemItem(element: JsonElement): ProblemSummary {
        val obj = requireObject(element)
        return if (isSpringProblemShape(obj)) {
            decodeSpringProblemSummary(obj)
        } else {
            WireCodec.decodeProblemSummary(obj)
        }
    }

    data class DecodedCatalogPage(
        val items: List<ProblemSummary>,
        val total: Int,
        val page: Int,
        val pageSize: Int,
        val nextSortKey: Int?,
        val nextDocId: Int?,
    )

    /**
     * Decodes either the locked Node catalog page (`items,total,page,pageSize`) or the Spring
     * `CatalogPage` (`items,nextDocId,nextSortKey`). In compat mode an absent `total` defaults to
     * `items.size`, absent `page` to 1 and absent `pageSize` to the non-empty item count (capped 1..100).
     */
    fun decodeDualCatalogPage(text: String): Pair<List<ProblemSummary>, Triple<Int, Int, Int>> {
        val decoded = decodeDualCatalogPageWithCursor(text)
        return decoded.items to Triple(decoded.total, decoded.page, decoded.pageSize)
    }

    /** Cursor-aware variant used by [OkHttpApiClient.getCatalog] to walk past the 100-item page cap. */
    fun decodeDualCatalogPageWithCursor(text: String): DecodedCatalogPage {
        val obj = requireObject(parseJson(text))
        requirePresence(obj, "items")
        val itemsEl = obj["items"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "items")
        val items = itemsEl.map { decodeProblemItem(it) }
        val total = if (obj.containsKey("total")) {
            readIntNonNull(obj["total"], "total", min = 0, max = MAX_SAFE_JSON_INTEGER)
        } else {
            items.size
        }
        val page = if (obj.containsKey("page")) {
            readIntNonNull(obj["page"], "page", min = 1, max = 100000)
        } else {
            1
        }
        val pageSize = if (obj.containsKey("pageSize")) {
            readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        } else {
            items.size.coerceIn(1, 100)
        }
        val nextSortKey = if (obj.containsKey("nextSortKey") && obj["nextSortKey"] !is JsonNull) {
            readIntNonNull(
                obj["nextSortKey"],
                "nextSortKey",
                min = Int.MIN_VALUE.toLong(),
                max = Int.MAX_VALUE.toLong(),
            )
        } else {
            null
        }
        val nextDocId = if (obj.containsKey("nextDocId") && obj["nextDocId"] !is JsonNull) {
            readIntNonNull(obj["nextDocId"], "nextDocId", min = 1)
        } else {
            null
        }
        return DecodedCatalogPage(
            items = items,
            total = total,
            page = page,
            pageSize = pageSize,
            nextSortKey = nextSortKey,
            nextDocId = nextDocId,
        )
    }

    private fun decodeStatement(obj: JsonObject): String {
        if (!obj.containsKey("statement")) return ""
        val statementEl = obj["statement"]
        return when {
            statementEl is JsonObject -> {
                val vi = (statementEl["vi"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val en = (statementEl["en"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                vi ?: en.orEmpty()
            }
            statementEl is JsonPrimitive && statementEl.isString -> statementEl.content
            else -> ""
        }
    }

    /** Decodes Node `ProblemSummary/ProblemDetail` strictly via WireCodec, or Spring `PublicProblemDetail`. */
    fun decodeDualProblemDetail(text: String, domainId: String = "default"): ProblemDetail {
        val obj = requireObject(parseJson(text))
        if (isSpringProblemShape(obj)) {
            val summary = decodeSpringProblemSummary(obj)
            val published = if (obj.containsKey("published")) readBooleanNonNull(obj["published"], "published") else true
            return ProblemDetail(
                summary = summary,
                statement = decodeStatement(obj),
                domainId = domainId,
                published = published,
            )
        }
        return WireCodec.decodeProblemDetail(text, domainId = domainId)
    }

    /**
     * Decodes Node SessionPayload and Spring SessionResponse. Spring omits `csrfToken` for guest and
     * Bearer sessions and serializes guest `domainId` as null; those two values receive deterministic
     * fallbacks (empty csrfToken, defaultDomainId). `user` and `permissions` remain required keys.
     */
    fun decodeDualSession(text: String, defaultDomainId: String = "default"): SessionPayload {
        val obj = requireObject(parseJson(text))
        requirePresence(obj, "permissions")
        requirePresence(obj, "user")
        val csrfToken = if (obj.containsKey("csrfToken")) {
            readStringNonNull(obj["csrfToken"], "csrfToken", minLength = 1)
        } else {
            ""
        }
        val domainId = if (!obj.containsKey("domainId") || obj["domainId"] is JsonNull) {
            defaultDomainId
        } else {
            readStringNonNull(obj["domainId"], "domainId", minLength = 1)
        }
        val permissions = decodePermissions(obj)
        val userEl = obj["user"]
        val user: SessionUser? = when {
            userEl is JsonNull -> null
            userEl is JsonObject -> decodeSessionUser(userEl)
            else -> throw ContractViolationException("INVALID_FIELD_TYPE", "user")
        }
        var role: String? = null
        var hasRole = false
        if (obj.containsKey("role")) {
            role = readStringNonNull(obj["role"], "role")
            hasRole = true
        }
        var devLocal: Boolean? = null
        var hasDevLocal = false
        if (obj.containsKey("devLocal")) {
            devLocal = readBooleanNonNull(obj["devLocal"], "devLocal")
            hasDevLocal = true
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

    /**
     * Decodes Spring `AuthSessionResponse` (register/login) and Node `reissuedSessionDto`.
     * Node omits `domainId`/`permissions`/`username`/`token`; Spring includes them and adds `token`
     * only on native opt-in. `ok`, `user`, and `csrfToken` stay required.
     */
    fun decodeAuthSession(text: String, httpStatus: Int): AuthSession {
        val obj = requireObject(parseJson(text))
        requirePresence(obj, "ok")
        requirePresence(obj, "user")
        requirePresence(obj, "csrfToken")
        val ok = readBooleanNonNull(obj["ok"], "ok")
        if (!ok) throw ContractViolationException("AUTH_NOT_OK", "ok")
        val userObj = obj["user"] as? JsonObject
            ?: throw ContractViolationException("INVALID_FIELD_TYPE", "user")
        val user = decodeSessionUser(userObj)
        val csrfToken = readStringNonNull(obj["csrfToken"], "csrfToken", minLength = 1)
        val authenticated = if (obj.containsKey("authenticated")) {
            readBooleanNonNull(obj["authenticated"], "authenticated")
        } else {
            true
        }
        val domainId = if (!obj.containsKey("domainId") || obj["domainId"] is JsonNull) {
            "default"
        } else {
            readStringNonNull(obj["domainId"], "domainId", minLength = 1)
        }
        val username = if (!obj.containsKey("username")) null else readStringOrNull(obj["username"], "username")
        val roles = if (!obj.containsKey("roles") || obj["roles"] is JsonNull) {
            emptyList()
        } else {
            val arr = obj["roles"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "roles")
            arr.map { readStringNonNull(it, "roles") }
        }
        val permissions = if (!obj.containsKey("permissions") || obj["permissions"] is JsonNull) {
            SessionPermissions(author = false, publish = false, rejudge = false)
        } else {
            decodePermissions(obj)
        }
        val bearerToken = if (!obj.containsKey("token") || obj["token"] is JsonNull) {
            null
        } else {
            readStringNonNull(obj["token"], "token", minLength = 1)
        }
        return AuthSession(
            authenticated = authenticated,
            domainId = domainId,
            accountId = user.id.toString(),
            username = username,
            displayName = user.name,
            roles = roles,
            permissions = permissions,
            csrfToken = csrfToken,
            bearerToken = bearerToken,
            httpStatus = httpStatus,
        )
    }

    fun decodeBookmarkResult(text: String, httpStatus: Int): BookmarkResult {
        val obj = requireObject(parseJson(text))
        requirePresence(obj, "problemId")
        requirePresence(obj, "bookmarked")
        return BookmarkResult(
            problemId = readIntNonNull(obj["problemId"], "problemId", min = 1),
            bookmarked = readBooleanNonNull(obj["bookmarked"], "bookmarked"),
            httpStatus = httpStatus,
        )
    }

    fun decodeOkResponse(text: String): Boolean {
        val obj = requireObject(parseJson(text))
        requirePresence(obj, "ok")
        return readBooleanNonNull(obj["ok"], "ok")
    }

    /** Decodes locked mobile-v1 `SubmissionAccepted` or Spring `SubmissionAcceptedResponse`. */
    fun decodeDualSubmissionAccepted(text: String, httpStatus: Int = 202): SubmissionAcceptedDto =
        SpringSubmissionCompatCodec.decodeDualSubmissionAccepted(text, httpStatus)

    /** Decodes locked mobile-v1 history pages or Spring `SubmissionSummaryView` rows. */
    fun decodeDualSubmissionHistory(text: String): SubmissionHistoryDto =
        SpringSubmissionCompatCodec.decodeDualSubmissionHistory(text)
}

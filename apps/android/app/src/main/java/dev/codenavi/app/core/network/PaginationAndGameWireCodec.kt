package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.CursorPageDto
import dev.codenavi.app.core.model.GameHintDto
import dev.codenavi.app.core.model.GameHintRequestDto
import dev.codenavi.app.core.model.GameLevelDto
import dev.codenavi.app.core.model.GameMapDto
import dev.codenavi.app.core.model.GameRunRequestDto
import dev.codenavi.app.core.model.RevisionCursorPosition
import dev.codenavi.app.core.model.RevisionPageQuery
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Cursor pagination (canonical base64url keyset tokens, `pagination-cases.json`) and the four-game
 * DTOs where `levelId` is a string on map/hint responses but an integer on hint/run requests.
 */
internal object PaginationAndGameWireCodec {
    fun <T> decodeCursorPage(text: String, itemDecoder: (JsonElement) -> T): CursorPageDto<T> {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        WireCodec.checkRequiredInOrder(obj, listOf("items", "pageSize", "hasMore", "nextCursor"))
        val pageSize = WireCodec.readIntNonNull(obj["pageSize"], "pageSize", min = 1, max = 100)
        val hasMore = WireCodec.readBooleanNonNull(obj["hasMore"], "hasMore")
        val nextCursor = WireCodec.readStringOrNull(obj["nextCursor"], "nextCursor", minLength = 1)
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
                    if (!WireCodec.pageSizeStringRegex.matches(prim.content)) {
                        throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                    }
                    prim.content.toIntOrNull() ?: throw ContractViolationException("INVALID_PAGE_SIZE", "pageSize")
                }
                else -> {
                    if (!WireCodec.jsonIntegerRegex.matches(prim.content)) {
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
        if (token.isEmpty() || token.length > WireCodec.REVISION_CURSOR_MAX_BYTES || !WireCodec.base64UrlTokenRegex.matches(token)) {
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
        val parsed = WireCodec.parseJson(text)
        val reencoded = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(WireCodec.canonicalJson(parsed).toByteArray(StandardCharsets.UTF_8))
        if (reencoded != token) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")

        val obj = parsed as? JsonObject ?: throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        if (obj.size != 5) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val vEl = obj["v"]
        if (vEl !is JsonPrimitive || vEl.isString || vEl.content != "1") {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        val domainId = WireCodec.readStringNonNull(obj["domainId"], "domainId")
        val problemId = WireCodec.readIntNonNull(obj["problemId"], "problemId", min = 1)
        val revisionId = WireCodec.readStringNonNull(obj["revisionId"], "revisionId")
        if (!WireCodec.uuidLowerRegex.matches(revisionId)) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val createdAt = WireCodec.readStringNonNull(obj["createdAt"], "createdAt")
        if (!WireCodec.isoMillisZRegex.matches(createdAt)) throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        val instant = try {
            Instant.parse(createdAt)
        } catch (_: Exception) {
            throw ContractViolationException("INVALID_REVISION_CURSOR", "cursor")
        }
        if (WireCodec.utcMillisFormatter.format(instant) != createdAt) {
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
        val bytes = WireCodec.canonicalJson(payload).toByteArray(StandardCharsets.UTF_8)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    // ------------------------------------------------------------------
    // Game DTOs — levelId string on map/hint response vs integer on hint/run request
    // ------------------------------------------------------------------

    fun decodeGameMap(text: String): GameMapDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        val arr = obj["levels"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "levels")
        val levels = arr.map { item ->
            val o = item as? JsonObject ?: throw ContractViolationException("INVALID_FIELD_TYPE", "levels")
            val levelId = if (o.containsKey("levelId")) WireCodec.readStringOrNull(o["levelId"], "levelId") else null
            // Spring `GameLevelDto` declares `title`/`difficulty` nullable and Jackson always emits them.
            val title = if (o.containsKey("title")) WireCodec.readStringOrNull(o["title"], "title") else null
            val difficulty = if (o.containsKey("difficulty")) WireCodec.readStringOrNull(o["difficulty"], "difficulty") else null
            GameLevelDto(levelId = levelId, title = title, difficulty = difficulty)
        }
        return GameMapDto(levels = levels)
    }

    fun decodeGameHintResponse(text: String): GameHintDto {
        val obj = WireCodec.requireObjectRoot(WireCodec.parseJson(text))
        val levelId = if (obj.containsKey("levelId")) WireCodec.readStringNonNull(obj["levelId"], "levelId") else null
        val capped = if (obj.containsKey("capped")) WireCodec.readBooleanNonNull(obj["capped"], "capped") else null
        val opened = if (obj.containsKey("opened")) WireCodec.readBooleanNonNull(obj["opened"], "opened") else null
        val stars = if (obj.containsKey("stars")) WireCodec.readIntNonNull(obj["stars"], "stars", min = 0) else null
        val tiers = if (obj.containsKey("tiers")) {
            val arr = obj["tiers"] as? JsonArray ?: throw ContractViolationException("INVALID_FIELD_TYPE", "tiers")
            arr.map { WireCodec.readStringNonNull(it, "tiers") }
        } else {
            null
        }
        val totalStars = if (obj.containsKey("totalStars")) WireCodec.readIntNonNull(obj["totalStars"], "totalStars", min = 0) else null
        return GameHintDto(levelId = levelId, capped = capped, opened = opened, stars = stars, tiers = tiers, totalStars = totalStars)
    }

    fun parseGameHintRequest(input: JsonObject): GameHintRequestDto {
        val allowed = setOf("levelId", "tier")
        for (key in input.keys) if (key !in allowed) throw ContractViolationException("UNEXPECTED_FIELD", key)
        WireCodec.requirePresence(input, "levelId")
        WireCodec.requirePresence(input, "tier")
        val levelId = parseLevelIdRequestInteger(input["levelId"])
        val tier = WireCodec.readStringNonNull(input["tier"], "tier")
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
        if (el is JsonNull || prim == null || prim.isString || !WireCodec.jsonIntegerRegex.matches(prim.content)) {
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
            topologyEl.content.length > WireCodec.MAX_SOURCE_BYTES ||
            topologyEl.content.toByteArray(StandardCharsets.UTF_8).size > WireCodec.MAX_SOURCE_BYTES
        ) {
            throw ContractViolationException("INVALID_STRING", "topology")
        }
        val revisionId = SubmissionWireCodec.parseRequestString(input["revisionId"], "revisionId", maxBytes = 128, pattern = WireCodec.tokenPattern, minLength = 1)
        val runtimeEl = input["runtimeId"] as? JsonPrimitive
        if (runtimeEl == null || !runtimeEl.isString || runtimeEl.content !in WireCodec.knownRuntimeIds) {
            throw ContractViolationException("UNKNOWN_RUNTIME", "runtimeId")
        }
        val idemKey = SubmissionWireCodec.parseRequestString(input["idempotencyKey"], "idempotencyKey", maxBytes = 128, pattern = WireCodec.tokenPattern, minLength = 8)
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
}

package vn.codenavi.learning.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.dto.DraftConflictResponse
import vn.codenavi.learning.dto.DraftDeletedResponse
import vn.codenavi.learning.dto.DraftHttpResponse
import vn.codenavi.learning.dto.DraftSavedResponse
import vn.codenavi.learning.dto.PreferencesConflictResponse
import vn.codenavi.learning.dto.PreferencesHttpResponse
import vn.codenavi.learning.service.LearningService
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.RequestIdFilter
import java.util.UUID

/**
 * Canonical HTTP CRUD surface for learner drafts and preferences (`learning` schema).
 * Enforces session authentication (plus CSRF via SecurityConfig on unsafe methods),
 * 256KB payload cap (`413`), and optimistic-lock conflict snapshots (`409`).
 */
@RestController
@RequestMapping("/codenavi/api/v1/learning")
class LearningController(
    private val learningService: LearningService,
    private val objectMapper: ObjectMapper,
) {
    @GetMapping("/drafts/{track}/{problemId}")
    fun getDraft(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @PathVariable track: String,
        @PathVariable problemId: Int,
        @RequestParam(required = false) language: String?,
        @RequestParam(required = false) revisionId: String?,
    ): DraftHttpResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        val normalizedTrack = validateTrack(track)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        val resolvedLang = resolveLanguage(language, normalizedTrack)
        val resolvedRev = parseRevisionId(revisionId)
        val snapshot = learningService.getDraft(principal.domainId, principal.uid, problemId, resolvedLang, resolvedRev)
        if (snapshot == null || snapshot.deleted) {
            return DraftHttpResponse(
                exists = false,
                track = normalizedTrack,
                problemId = problemId,
                language = resolvedLang,
                revisionId = resolvedRev.toString(),
                version = snapshot?.version ?: 0L,
                content = "",
                code = "",
                deleted = snapshot?.deleted ?: false,
                updatedAt = snapshot?.updatedAt?.toString(),
            )
        }
        return DraftHttpResponse(
            exists = true,
            track = normalizedTrack,
            problemId = problemId,
            language = resolvedLang,
            revisionId = resolvedRev.toString(),
            version = snapshot.version,
            content = snapshot.content,
            code = snapshot.content,
            deleted = false,
            updatedAt = snapshot.updatedAt?.toString(),
        )
    }

    @PutMapping("/drafts/{track}/{problemId}")
    fun putDraft(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @PathVariable track: String,
        @PathVariable problemId: Int,
        @RequestParam(required = false) language: String?,
        @RequestParam(required = false) revisionId: String?,
        @RequestBody(required = false) rawBody: ByteArray?,
    ): ResponseEntity<Any> {
        noStore(response)
        val principal = requirePrincipal(request)
        checkPayloadSize(request, rawBody)
        val normalizedTrack = validateTrack(track)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        val node = requireJsonObject(rawBody)
        val contentNode = node.get("content") ?: node.get("code")
        if (contentNode == null || !contentNode.isTextual) {
            throw ValidationError("INVALID_DRAFT_CONTENT")
        }
        val content = contentNode.textValue()
        val resolvedLang = resolveLanguage(readOptionalString(node, "language") ?: language, normalizedTrack)
        val resolvedRev = parseRevisionId(readOptionalString(node, "revisionId") ?: revisionId)
        val baseVersion = readBaseVersion(node, null)
        val now = learningService.currentInstant()
        return when (
            val result = learningService.syncDraft(
                domainId = principal.domainId,
                uid = principal.uid,
                problemId = problemId,
                language = resolvedLang,
                revisionId = resolvedRev,
                baseVersion = baseVersion,
                content = content,
                now = now,
            )
        ) {
            is DraftSyncResult.Saved -> ResponseEntity.ok(
                DraftSavedResponse(
                    track = normalizedTrack,
                    problemId = problemId,
                    language = resolvedLang,
                    revisionId = resolvedRev.toString(),
                    version = result.version,
                    content = result.content,
                    code = result.content,
                    updatedAt = (result.updatedAt ?: now).toString(),
                ),
            )
            is DraftSyncResult.Conflict -> {
                val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
                ResponseEntity.status(HttpStatus.CONFLICT).body(
                    DraftConflictResponse(
                        error = ErrorBody("DRAFT_CONFLICT", reqId),
                        serverVersion = result.serverVersion,
                        serverCode = if (result.deleted) "" else result.serverContent,
                        updatedAt = result.updatedAt?.toString(),
                        deleted = result.deleted,
                    ),
                )
            }
        }
    }

    @DeleteMapping("/drafts/{track}/{problemId}")
    fun deleteDraft(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @PathVariable track: String,
        @PathVariable problemId: Int,
        @RequestParam(required = false) language: String?,
        @RequestParam(required = false) revisionId: String?,
        @RequestParam(required = false) baseVersion: Long?,
        @RequestBody(required = false) rawBody: ByteArray?,
    ): ResponseEntity<Any> {
        noStore(response)
        val principal = requirePrincipal(request)
        checkPayloadSize(request, rawBody)
        val normalizedTrack = validateTrack(track)
        if (problemId < 1) throw ValidationError("INVALID_PROBLEM_ID")
        val node = parseJsonObject(rawBody, required = false)
        val resolvedLang = resolveLanguage(readOptionalString(node, "language") ?: language, normalizedTrack)
        val resolvedRev = parseRevisionId(readOptionalString(node, "revisionId") ?: revisionId)
        val resolvedVersion = readBaseVersion(node, baseVersion)
        val now = learningService.currentInstant()
        val deleted = learningService.deleteDraft(
            domainId = principal.domainId,
            uid = principal.uid,
            problemId = problemId,
            language = resolvedLang,
            revisionId = resolvedRev,
            baseVersion = resolvedVersion,
            now = now,
        )
        if (deleted) {
            return ResponseEntity.ok(
                DraftDeletedResponse(
                    track = normalizedTrack,
                    problemId = problemId,
                    language = resolvedLang,
                    revisionId = resolvedRev.toString(),
                    version = resolvedVersion + 1L,
                ),
            )
        }
        val current = learningService.getDraft(principal.domainId, principal.uid, problemId, resolvedLang, resolvedRev)
            ?: throw NotFoundError("DRAFT_NOT_FOUND")
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(HttpStatus.CONFLICT).body(
            DraftConflictResponse(
                error = ErrorBody("DRAFT_CONFLICT", reqId),
                serverVersion = current.version,
                serverCode = if (current.deleted) "" else current.content,
                updatedAt = current.updatedAt?.toString(),
                deleted = current.deleted,
            ),
        )
    }

    @GetMapping("/preferences")
    fun getPreferences(
        request: HttpServletRequest,
        response: HttpServletResponse,
    ): PreferencesHttpResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        val snapshot = learningService.getPreferences(principal.domainId, principal.uid)
        val settingsNode = if (snapshot == null) {
            objectMapper.createObjectNode()
        } else {
            objectMapper.readTree(snapshot.settingsJson)
        }
        return PreferencesHttpResponse(
            version = snapshot?.version ?: 0L,
            settings = settingsNode,
            updatedAt = snapshot?.updatedAt?.toString(),
        )
    }

    @PutMapping("/preferences")
    fun putPreferences(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) rawBody: ByteArray?,
    ): ResponseEntity<Any> {
        noStore(response)
        val principal = requirePrincipal(request)
        checkPayloadSize(request, rawBody)
        val node = requireJsonObject(rawBody)
        val settingsNode = when {
            node.has("settings") -> node.get("settings")
            node.has("settingsJson") -> {
                val raw = node.get("settingsJson")
                if (!raw.isTextual) throw ValidationError("INVALID_PREFERENCES")
                try {
                    objectMapper.readTree(raw.textValue())
                } catch (_: Exception) {
                    throw ValidationError("INVALID_PREFERENCES")
                }
            }
            else -> throw ValidationError("INVALID_PREFERENCES")
        }
        if (settingsNode == null || !settingsNode.isObject) {
            throw ValidationError("INVALID_PREFERENCES")
        }
        val baseVersion = readBaseVersion(node, null)
        val serialized = objectMapper.writeValueAsString(settingsNode)
        val now = learningService.currentInstant()
        val newVersion = learningService.savePreferences(principal.domainId, principal.uid, serialized, baseVersion, now)
        if (newVersion != null) {
            return ResponseEntity.ok(
                PreferencesHttpResponse(
                    version = newVersion,
                    settings = settingsNode,
                    updatedAt = now.toString(),
                ),
            )
        }
        val current = learningService.getPreferences(principal.domainId, principal.uid)
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        val serverSettings = current?.let { runCatching { objectMapper.readTree(it.settingsJson) }.getOrNull() }
        return ResponseEntity.status(HttpStatus.CONFLICT).body(
            PreferencesConflictResponse(
                error = ErrorBody("PREFERENCES_CONFLICT", reqId),
                serverVersion = current?.version ?: 0L,
                serverSettings = serverSettings,
                updatedAt = current?.updatedAt?.toString(),
            ),
        )
    }

    private fun requirePrincipal(request: HttpServletRequest): Principal =
        request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")

    private fun checkPayloadSize(request: HttpServletRequest, rawBody: ByteArray?) {
        val contentLength = request.contentLengthLong
        if (contentLength > LearningService.MAX_PAYLOAD_BYTES) {
            throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }
        if (rawBody != null && rawBody.size > LearningService.MAX_PAYLOAD_BYTES) {
            throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }
    }

    private fun validateTrack(track: String): String {
        val normalized = track.trim().lowercase()
        if (!TRACK_PATTERN.matches(normalized)) throw ValidationError("INVALID_TRACK")
        return normalized
    }

    private fun resolveLanguage(raw: String?, track: String): String {
        val candidate = raw?.trim()?.lowercase()?.ifEmpty { null } ?: track
        if (!LANGUAGE_PATTERN.matches(candidate)) throw ValidationError("INVALID_LANGUAGE")
        return candidate
    }

    private fun parseRevisionId(raw: String?): UUID {
        if (raw.isNullOrBlank()) return LearningService.DEFAULT_REVISION_ID
        return try {
            UUID.fromString(raw.trim())
        } catch (_: IllegalArgumentException) {
            throw ValidationError("INVALID_REVISION_ID")
        }
    }

    /**
     * Required-body variant of [parseJsonObject]: the caller gets an object body or 400
     * `INVALID_JSON`, so no call site dereferences a nullable result.
     */
    private fun requireJsonObject(rawBody: ByteArray?): JsonNode =
        parseJsonObject(rawBody, required = true) ?: throw ValidationError("INVALID_JSON")

    private fun parseJsonObject(rawBody: ByteArray?, required: Boolean): JsonNode? {
        if (rawBody == null || rawBody.isEmpty()) {
            if (required) throw ValidationError("INVALID_JSON")
            return null
        }
        val parsed = try {
            objectMapper.readTree(rawBody)
        } catch (_: Exception) {
            throw ValidationError("INVALID_JSON")
        }
        if (parsed == null || !parsed.isObject) {
            throw ValidationError("INVALID_JSON")
        }
        return parsed
    }

    private fun readOptionalString(node: JsonNode?, field: String): String? {
        if (node == null || !node.has(field) || node.get(field).isNull) return null
        val value = node.get(field)
        if (!value.isTextual) throw ValidationError("INVALID_INPUT")
        return value.textValue()
    }

    private fun readBaseVersion(node: JsonNode?, queryFallback: Long?): Long {
        if (node != null && node.has("baseVersion") && !node.get("baseVersion").isNull) {
            val v = node.get("baseVersion")
            if (!v.isIntegralNumber) throw ValidationError("INVALID_BASE_VERSION")
            val parsed = v.longValue()
            if (parsed < 0L) throw ValidationError("INVALID_BASE_VERSION")
            return parsed
        }
        val fallback = queryFallback ?: 0L
        if (fallback < 0L) throw ValidationError("INVALID_BASE_VERSION")
        return fallback
    }

    private fun noStore(response: HttpServletResponse) {
        response.setHeader("Cache-Control", "no-store")
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
        private val TRACK_PATTERN = Regex("^[a-z][a-z0-9_-]{0,31}$")
        private val LANGUAGE_PATTERN = Regex("^[a-z][a-z0-9_+#.-]{0,31}$")
    }
}

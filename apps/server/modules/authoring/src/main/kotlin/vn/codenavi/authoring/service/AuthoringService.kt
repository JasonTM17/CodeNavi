package vn.codenavi.authoring.service

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.stereotype.Service
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.api.PublicationState
import vn.codenavi.authoring.api.RevisionRecord
import vn.codenavi.authoring.dto.CreateRevisionResponse
import vn.codenavi.authoring.dto.CreatedProblemResponse
import vn.codenavi.authoring.dto.PublicRevisionDto
import vn.codenavi.authoring.dto.RevisionActionResponse
import vn.codenavi.authoring.dto.RevisionDetailResponse
import vn.codenavi.authoring.dto.RevisionExportPayload
import vn.codenavi.authoring.dto.RevisionListResponse
import vn.codenavi.authoring.dto.RevisionSummaryDto
import vn.codenavi.authoring.dto.ReviewerRevisionResponse
import vn.codenavi.authoring.dto.ValidateRevisionResponse
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.time.Clock
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.zip.ZipInputStream

/**
 * Authoring use cases: problem/revision creation, lifecycle transitions (validate, publish,
 * archive, restore), public preview/export projections and audited private reads.
 *
 * Controller stays transport-only; persistence + audit writes for mutations live behind
 * [AuthoringApi] so the revision/publication lifecycle is transactional.
 */
@Service
class AuthoringService(
    private val authoringApi: AuthoringApi,
    private val auditPort: AuditPort,
    private val clock: Clock,
    private val objectMapper: ObjectMapper,
) {
    private val manifestType = object : TypeReference<Map<String, Any?>>() {}

    fun createProblem(principal: Principal?, body: JsonNode?, requestId: String?): CreatedProblemResponse {
        val p = requireAuthor(principal)
        val manifest = parseManifest(singleField(body, "manifest"))
        val digest = digestManifest(manifest)
        val created = authoringApi.createProblemDraft(
            domainId = p.domainId,
            authorUid = p.uid,
            actorRole = actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = sanitizeRequestId(requestId),
            now = clock.instant(),
        )
        return CreatedProblemResponse(created.problemId, created.revisionId, created.digest, created.status)
    }

    fun createRevision(
        principal: Principal?,
        problemIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): CreateRevisionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val manifest = parseManifest(singleField(body, "manifest"))
        val digest = digestManifest(manifest)
        val created = authoringApi.createDraftRevision(
            domainId = p.domainId,
            problemId = problemId,
            authorUid = p.uid,
            actorRole = actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = sanitizeRequestId(requestId),
            now = clock.instant(),
        )
        return CreateRevisionResponse(created.revisionId, created.digest, created.status)
    }

    fun importRevision(
        principal: Principal?,
        problemIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): CreateRevisionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val manifestNode = parseImportBody(body)
        val manifest = parseManifest(manifestNode)
        val digest = digestManifest(manifest)
        val created = authoringApi.createDraftRevision(
            domainId = p.domainId,
            problemId = problemId,
            authorUid = p.uid,
            actorRole = actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = sanitizeRequestId(requestId),
            now = clock.instant(),
        )
        return CreateRevisionResponse(created.revisionId, created.digest, created.status)
    }

    fun listRevisions(
        principal: Principal?,
        problemIdRaw: String,
        pageSizeRaw: String?,
        cursorRaw: String?,
    ): RevisionListResponse {
        val problemId = parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val pageSize = parsePageSize(pageSizeRaw)
        val cursor = parseRevisionCursor(cursorRaw, p.domainId, problemId)
        val rows = authoringApi.listRevisions(
            domainId = p.domainId,
            problemId = problemId,
            limit = pageSize + 1,
            beforeCreatedAt = cursor?.first,
            beforeId = cursor?.second,
        )
        val hasMore = rows.size > pageSize
        val page = rows.take(pageSize)
        val nextCursor = if (hasMore && page.isNotEmpty()) encodeRevisionCursor(p.domainId, problemId, page.last()) else null
        val publicationVersion = authoringApi.findPublication(p.domainId, problemId)?.controlEpoch ?: 0L
        return RevisionListResponse(
            items = page.map { revision ->
                RevisionSummaryDto(
                    revisionId = revision.id,
                    status = revision.status,
                    digest = revision.contentDigest,
                    createdAt = revision.createdAt,
                    createdBy = revision.authorUid,
                    validatedAt = revision.validatedAt,
                )
            },
            pageSize = pageSize,
            hasMore = hasMore,
            nextCursor = nextCursor,
            publicationVersion = publicationVersion,
        )
    }

    fun getRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        reasonRaw: String?,
        requestId: String?,
    ): Any {
        val problemId = parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val revision = authoringApi.findRevision(p.domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        val now = clock.instant()
        auditPort.append(
            AuditEntryCommand(
                domainId = p.domainId,
                actorUid = p.uid,
                actorRole = actorRole(p),
                action = "revision.private-read",
                targetType = "revision",
                targetId = revisionId.toString(),
                requestId = sanitizeRequestId(requestId),
                reason = sanitizeReason(reasonRaw),
                metadata = mapOf("problemId" to problemId),
            ),
            now,
        )
        val publication = authoringApi.findPublication(p.domainId, problemId)
        val publicationVersion = publication?.controlEpoch ?: 0L
        if (isReviewerOnly(p)) {
            return toReviewerRevisionResponse(revision, problemId, publication)
        }
        return RevisionDetailResponse(
            revisionId = revision.id,
            status = revision.status,
            digest = revision.contentDigest,
            manifest = revision.manifest,
            publicationVersion = publicationVersion,
        )
    }

    fun getReviewerRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        reasonRaw: String?,
        requestId: String?,
    ): ReviewerRevisionResponse {
        val problemId = parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val revision = authoringApi.findRevision(p.domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        auditPort.append(
            AuditEntryCommand(
                domainId = p.domainId,
                actorUid = p.uid,
                actorRole = actorRole(p),
                action = "revision.private-read",
                targetType = "revision",
                targetId = revisionId.toString(),
                requestId = sanitizeRequestId(requestId),
                reason = sanitizeReason(reasonRaw),
                metadata = mapOf("problemId" to problemId),
            ),
            clock.instant(),
        )
        val publication = authoringApi.findPublication(p.domainId, problemId)
        return toReviewerRevisionResponse(revision, problemId, publication)
    }

    fun reviewRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): RevisionActionResponse {
        val p = requireReviewerOrAdmin(principal)
        val problemId = parseProblemId(problemIdRaw)
        authoringApi.problemOwnerUid(p.domainId, problemId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        val revisionId = parseRevisionId(revisionIdRaw)
        val options = parseReviewOptions(body)
        val result = authoringApi.reviewRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            decision = options.decision,
            actorUid = p.uid,
            actorRole = actorRole(p),
            requestId = sanitizeRequestId(requestId),
            reason = options.reason,
            now = clock.instant(),
        )
        return RevisionActionResponse(result.revisionId, result.status, result.publicationVersion)
    }

    private fun toReviewerRevisionResponse(
        revision: RevisionRecord,
        problemId: Int,
        publication: PublicationState?,
    ): ReviewerRevisionResponse {
        val publicationVersion = publication?.controlEpoch ?: 0L
        val publishedAt = if (publication != null && publication.activeRevisionId == revision.id) {
            publication.publishedAt
        } else {
            null
        }
        val updatedAt = revision.validatedAt ?: publishedAt ?: revision.createdAt
        return ReviewerRevisionResponse(
            revisionId = revision.id,
            status = revision.status,
            digest = revision.contentDigest,
            publicationVersion = publicationVersion,
            createdAt = revision.createdAt,
            updatedAt = updatedAt,
            publishedAt = publishedAt,
            preview = publicProjection(revision, problemId),
        )
    }

    fun previewRevision(principal: Principal?, problemIdRaw: String, revisionIdRaw: String): PublicRevisionDto {
        val problemId = parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revision = requireRevision(p.domainId, problemId, parseRevisionId(revisionIdRaw))
        return publicProjection(revision, problemId)
    }

    fun exportRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        fullRaw: String?,
        reasonRaw: String?,
        requestId: String?,
    ): RevisionExportPayload {
        val problemId = parseProblemId(problemIdRaw)
        val full = fullRaw == "true"
        val p = if (full) {
            requireAuthor(principal).also { authorizeProblem(it, problemId) }
        } else {
            authorizeAuthorOrReviewerRead(principal, problemId)
        }
        val revision = requireRevision(p.domainId, problemId, parseRevisionId(revisionIdRaw))
        if (full) {
            auditPort.append(
                AuditEntryCommand(
                    domainId = p.domainId,
                    actorUid = p.uid,
                    actorRole = actorRole(p),
                    action = "revision.full-export",
                    targetType = "revision",
                    targetId = revision.id.toString(),
                    requestId = sanitizeRequestId(requestId),
                    reason = sanitizeReason(reasonRaw),
                    metadata = mapOf("problemId" to problemId),
                ),
                clock.instant(),
            )
        }
        val body: Any = if (full) mapOf("manifest" to revision.manifest) else publicProjection(revision, problemId)
        val filename = "codenavi-$problemId-${if (full) "judge" else "public"}.json"
        return RevisionExportPayload(body = body, filename = filename)
    }

    fun validateRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): ValidateRevisionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val options = parseActionOptions(body, allowExpectedVersion = false)
        requireRevision(p.domainId, problemId, revisionId)
        val result = authoringApi.validateRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            actorUid = p.uid,
            actorRole = actorRole(p),
            requestId = sanitizeRequestId(requestId),
            reason = options.reason,
            now = clock.instant(),
        )
        val validated = authoringApi.findRevision(p.domainId, problemId, revisionId)
        val runtimes = (validated?.manifest?.get("runtimes") as? List<*>)
            ?.mapNotNull { it as? String }
            ?: emptyList()
        return ValidateRevisionResponse(result.revisionId, result.status, runtimes)
    }

    fun publishRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): RevisionActionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val options = parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.publishRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = actorRole(p),
            requestId = sanitizeRequestId(requestId),
            reason = options.reason ?: "",
            now = clock.instant(),
        )
        return RevisionActionResponse(result.activeRevisionId, "published", result.controlEpoch)
    }

    fun archiveRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): RevisionActionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val options = parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.archiveRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = actorRole(p),
            requestId = sanitizeRequestId(requestId),
            reason = options.reason,
            now = clock.instant(),
        )
        return RevisionActionResponse(result.revisionId, result.status, result.publicationVersion)
    }

    fun restoreRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        body: JsonNode?,
        requestId: String?,
    ): RevisionActionResponse {
        val p = requireAuthor(principal)
        val problemId = parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = parseRevisionId(revisionIdRaw)
        val options = parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.restoreRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = actorRole(p),
            requestId = sanitizeRequestId(requestId),
            reason = options.reason,
            now = clock.instant(),
        )
        return RevisionActionResponse(result.revisionId, result.status, result.publicationVersion)
    }

    private fun requireRevision(domainId: String, problemId: Int, revisionId: UUID): RevisionRecord =
        authoringApi.findRevision(domainId, problemId, revisionId) ?: throw NotFoundError("REVISION_NOT_FOUND")

    private fun authorizeProblem(principal: Principal, problemId: Int) {
        val ownerUid = authoringApi.problemOwnerUid(principal.domainId, problemId)
            ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        if (!isAdmin(principal) && ownerUid != principal.uid) throw ForbiddenError("PERMISSION_DENIED")
    }

    private fun authorizeAuthorOrReviewerRead(principal: Principal?, problemId: Int): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (isReviewerOnly(p)) {
            authoringApi.problemOwnerUid(p.domainId, problemId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
            return p
        }
        if (!canAuthor(p)) throw ForbiddenError("PERMISSION_DENIED")
        authorizeProblem(p, problemId)
        return p
    }

    private fun requireAuthor(principal: Principal?): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!canAuthor(p)) throw ForbiddenError("PERMISSION_DENIED")
        return p
    }

    private fun requireReviewerOrAdmin(principal: Principal?): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!isAdmin(p) && !p.hasRole("reviewer")) throw ForbiddenError("PERMISSION_DENIED")
        return p
    }

    private fun isReviewerOnly(principal: Principal): Boolean =
        principal.hasRole("reviewer") && !canAuthor(principal)

    private fun canAuthor(principal: Principal): Boolean =
        isAdmin(principal) || principal.hasRole("author") || principal.hasRole("publisher")

    private fun isAdmin(principal: Principal): Boolean =
        principal.hasRole("admin") || principal.hasRole("staff")

    private fun actorRole(principal: Principal): String =
        ROLE_PRIORITY.firstOrNull { principal.hasRole(it) } ?: principal.roles.firstOrNull() ?: "unknown"

    private fun parseProblemId(raw: String): Int {
        val value = raw.toIntOrNull()
        if (value == null || value < 1) throw ValidationError("INVALID_PROBLEM_ID")
        return value
    }

    private fun parseRevisionId(raw: String): UUID {
        return try {
            UUID.fromString(raw)
        } catch (_: IllegalArgumentException) {
            throw ValidationError("INVALID_REVISION_ID")
        }
    }

    private fun parsePageSize(raw: String?): Int {
        if (raw == null) return DEFAULT_PAGE_SIZE
        if (!POSITIVE_INT_PATTERN.matches(raw)) throw ValidationError("INVALID_PAGE_SIZE")
        val value = raw.toIntOrNull() ?: throw ValidationError("INVALID_PAGE_SIZE")
        if (value < 1 || value > MAX_PAGE_SIZE) throw ValidationError("INVALID_PAGE_SIZE")
        return value
    }

    private fun parseRevisionCursor(raw: String?, domainId: String, problemId: Int): Pair<Instant, UUID>? {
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

    private fun encodeRevisionCursor(domainId: String, problemId: Int, revision: RevisionRecord): String {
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

    private fun singleField(body: JsonNode?, field: String): JsonNode {
        val obj = requireObjectBody(body)
        val names = obj.fieldNames().asSequence().toList()
        if (names.any { it != field }) throw ValidationError("UNEXPECTED_FIELD")
        if (!obj.has(field)) throw ValidationError("INVALID_MANIFEST")
        return obj.get(field)
    }

    private fun requireObjectBody(body: JsonNode?): JsonNode {
        if (body == null || !body.isObject) throw ValidationError("INVALID_JSON")
        return body
    }

    private fun parseImportBody(body: JsonNode?): JsonNode {
        val obj = requireObjectBody(body)
        val names = obj.fieldNames().asSequence().toList()
        if (names.size == 1 && names[0] == "manifest") return obj.get("manifest")
        if (names.size == 1 && names[0] == "archiveBase64" && obj.get("archiveBase64").isTextual) {
            return readManifestZip(obj.get("archiveBase64").asText())
        }
        throw ValidationError("INVALID_IMPORT")
    }

    private fun readManifestZip(base64: String): JsonNode {
        val maxEncodedLength = ((MAX_ARCHIVE_BYTES * 4) + 2) / 3 + 4
        if (base64.length > maxEncodedLength || !BASE64_PATTERN.matches(base64)) {
            throw ValidationError("INVALID_ARCHIVE_SIZE")
        }
        val bytes = try {
            Base64.getDecoder().decode(base64)
        } catch (_: IllegalArgumentException) {
            throw ValidationError("INVALID_IMPORT")
        }
        if (bytes.size > MAX_ARCHIVE_BYTES) throw ValidationError("INVALID_ARCHIVE_SIZE")
        try {
            ZipInputStream(ByteArrayInputStream(bytes)).use { zip ->
                var entry = zip.nextEntry
                var entryCount = 0
                var totalDecompressed = 0L
                val maxEntries = 64
                val maxTotalBytes = 16L * 1024L * 1024L
                val skipBuffer = ByteArray(8192)
                while (entry != null) {
                    entryCount += 1
                    if (entryCount > maxEntries) throw ValidationError("INVALID_ARCHIVE_SIZE")
                    val entryName = entry.name.replace('\\', '/')
                    if (entryName.startsWith("/") || entryName.split('/').any { it == ".." }) {
                        throw ValidationError("INVALID_IMPORT")
                    }
                    if (!entry.isDirectory && entryName.substringAfterLast('/') == "manifest.json") {
                        val out = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        var total = 0
                        while (true) {
                            val read = zip.read(buffer)
                            if (read < 0) break
                            total += read
                            totalDecompressed += read
                            if (total > MAX_MANIFEST_BYTES || totalDecompressed > maxTotalBytes) {
                                throw ValidationError("INVALID_ARCHIVE_SIZE")
                            }
                            out.write(buffer, 0, read)
                        }
                        return objectMapper.readTree(out.toByteArray().toString(StandardCharsets.UTF_8))
                            ?: throw ValidationError("INVALID_IMPORT")
                    }
                    // Bound bytes drained across non-manifest entries to prevent zip-bomb CPU/stream amplification.
                    if (!entry.isDirectory) {
                        while (true) {
                            val skipped = zip.read(skipBuffer)
                            if (skipped < 0) break
                            totalDecompressed += skipped
                            if (totalDecompressed > maxTotalBytes) throw ValidationError("INVALID_ARCHIVE_SIZE")
                        }
                    }
                    entry = zip.nextEntry
                }
            }
        } catch (ex: ValidationError) {
            throw ex
        } catch (_: Exception) {
            throw ValidationError("INVALID_IMPORT")
        }
        throw ValidationError("INVALID_IMPORT")
    }

    private fun parseManifest(node: JsonNode?): Map<String, Any?> {
        if (node == null || !node.isObject) throw ValidationError("INVALID_MANIFEST")
        val manifest: Map<String, Any?> = try {
            objectMapper.convertValue(node, manifestType)
        } catch (_: Exception) {
            throw ValidationError("INVALID_MANIFEST")
        }
        val canonical = try {
            CanonicalJson.canonicalizeObject(manifest)
        } catch (ex: DomainError) {
            throw ex
        } catch (_: Exception) {
            throw ValidationError("INVALID_MANIFEST")
        }
        if (canonical.toByteArray(StandardCharsets.UTF_8).size > MAX_MANIFEST_BYTES) {
            throw ValidationError("MANIFEST_TOO_LARGE")
        }
        val title = manifest["title"]
        if (title != null && (title !is String || title.isBlank() || title.length > 300)) {
            throw ValidationError("INVALID_TITLE")
        }
        val mode = manifest["mode"]
        if (mode != null && (mode !is String || mode.isBlank() || mode.length > 64)) {
            throw ValidationError("INVALID_MODE")
        }
        val statement = manifest["statement"]
        if (statement != null) {
            if (statement !is Map<*, *>) throw ValidationError("INVALID_STATEMENT")
            if (statement.keys.any { it != "vi" && it != "en" }) throw ValidationError("INVALID_LOCALE")
            if (statement.values.any { it !is String }) throw ValidationError("INVALID_STATEMENT")
        }
        val difficulty = manifest["difficulty"]
        if (difficulty != null && (difficulty !is String || difficulty !in DIFFICULTIES)) {
            throw ValidationError("INVALID_DIFFICULTY")
        }
        val tags = manifest["tags"]
        if (tags != null && (tags !is List<*> || tags.size > 20 || tags.any { it !is String || it.length > 50 })) {
            throw ValidationError("INVALID_TAGS")
        }
        val testcases = manifest["testcases"]
        if (testcases != null) {
            if (testcases !is List<*>) throw ValidationError("INVALID_TESTCASE")
            for (item in testcases) {
                val tc = item as? Map<*, *> ?: throw ValidationError("INVALID_TESTCASE")
                if (tc["id"] !is String || tc["hidden"] !is Boolean || !tc.containsKey("input") || !tc.containsKey("expected")) {
                    throw ValidationError("INVALID_TESTCASE")
                }
            }
        }
        val samples = manifest["samples"]
        if (samples != null) {
            if (samples !is List<*>) throw ValidationError("INVALID_SAMPLE")
            for (item in samples) {
                val sample = item as? Map<*, *> ?: throw ValidationError("INVALID_SAMPLE")
                if (!sample.containsKey("input") || !sample.containsKey("expected")) {
                    throw ValidationError("INVALID_SAMPLE")
                }
            }
        }
        return manifest
    }

    private fun digestManifest(manifest: Map<String, Any?>): String =
        CryptoDigest.sha256Hex(CanonicalJson.canonicalizeObject(manifest))

    private data class RevisionActionOptions(
        val expectedVersion: Long?,
        val reason: String?,
    )

    private data class ReviewOptions(
        val decision: String,
        val reason: String?,
    )

    private fun parseReviewOptions(body: JsonNode?): ReviewOptions {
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

    private fun parseActionOptions(body: JsonNode?, allowExpectedVersion: Boolean): RevisionActionOptions {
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

    private fun sanitizeReason(raw: String?): String? {
        if (raw == null) return null
        val cleaned = raw
            .replace(CONTROL_CHARS, " ")
            .replace(WHITESPACE, " ")
            .trim()
        if (cleaned.isEmpty()) return null
        if (cleaned.length > MAX_REASON_LENGTH) throw ValidationError("INVALID_REASON")
        return cleaned
    }

    private fun sanitizeRequestId(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        return if (REQUEST_ID_PATTERN.matches(trimmed)) trimmed else null
    }

    private fun publicProjection(revision: RevisionRecord, problemId: Int): PublicRevisionDto {
        val manifest = revision.manifest
        val statement = (manifest["statement"] as? Map<*, *>)
            ?.entries
            ?.filter { (it.key == "vi" || it.key == "en") && it.value is String }
            ?.associate { it.key.toString() to it.value as String }
            ?: emptyMap()
        val editorial = (manifest["editorial"] as? Map<*, *>)
            ?.entries
            ?.filter { (it.key == "vi" || it.key == "en") && it.value is String && (it.value as String).length <= 16384 }
            ?.associate { it.key.toString() to it.value as String }
            ?.takeIf { it.isNotEmpty() }
        val runtimes = (manifest["runtimes"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val tags = (manifest["tags"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val samples = (manifest["samples"] as? List<*>)
            ?.mapNotNull { item ->
                val sample = item as? Map<*, *> ?: return@mapNotNull null
                if (sample["hidden"] == true) return@mapNotNull null
                val out = linkedMapOf<String, Any?>()
                out["input"] = sanitizePublicValue(sample["input"], emptySet())
                out["expected"] = sanitizePublicValue(sample["expected"], emptySet())
                (sample["explanation"] as? String)?.let { out["explanation"] = it }
                out
            }
            ?: emptyList()
        val starterCode = runtimes.mapNotNull { runtime ->
            val code = (manifest["starterCode"] as? Map<*, *>)?.get(runtime) as? String
            if (code != null) runtime to code else null
        }.toMap()
        val mode = manifest["mode"] as? String
        val limits = manifest["limits"]?.let { sanitizePublicValue(it, emptySet()) }
        val provenance = (manifest["provenance"] as? Map<*, *>)?.let { prov ->
            val out = linkedMapOf<String, Any?>()
            for (key in listOf("author", "license", "origin")) {
                (prov[key] as? String)?.let { out[key] = it }
            }
            if (out.isEmpty()) null else out
        }
        val algorithm = manifest["algorithm"]?.let { sanitizePublicValue(it, emptySet()) }
        val systemDesign = if (mode == "system_design") {
            manifest["systemDesign"]?.let { sanitizePublicValue(it, SYSTEM_DESIGN_BLOCKED) }
        } else {
            null
        }
        val designPattern = if (mode == "design_pattern") {
            manifest["designPattern"]?.let { sanitizePublicValue(it, DESIGN_PATTERN_BLOCKED) }
        } else {
            null
        }
        val sqlSchema = ((manifest["sql"] as? Map<*, *>)?.get("publicSchema") as? String)
        val world = ((manifest["systemDesign"] as? Map<*, *>)?.get("world") as? String)
        val patternFamily = ((manifest["designPattern"] as? Map<*, *>)?.get("patternFamily") as? String)

        return PublicRevisionDto(
            problemId = problemId,
            revisionId = revision.id,
            title = manifest["title"] as? String,
            statement = statement,
            editorial = editorial,
            mode = mode,
            runtimes = runtimes,
            tags = tags,
            difficulty = manifest["difficulty"] as? String,
            constraints = manifest["constraints"] as? String ?: "",
            samples = samples,
            starterCode = starterCode,
            limits = limits,
            provenance = provenance,
            algorithm = algorithm,
            sqlSchema = sqlSchema,
            world = world,
            patternFamily = patternFamily,
            systemDesign = systemDesign,
            designPattern = designPattern,
        )
    }

    private fun sanitizePublicValue(value: Any?, blockedKeys: Set<String>): Any? {
        return when (value) {
            is Map<*, *> -> {
                val out = linkedMapOf<String, Any?>()
                for ((rawKey, rawChild) in value) {
                    val key = rawKey?.toString() ?: continue
                    val lower = key.lowercase()
                    if (lower.startsWith("hidden") || key in blockedKeys) continue
                    if (key == "faultSchedule" && rawChild is Map<*, *> && rawChild["hidden"] == true) continue
                    out[key] = sanitizePublicValue(rawChild, blockedKeys)
                }
                out
            }
            is List<*> -> value
                .filterNot { it is Map<*, *> && it["hidden"] == true }
                .map { sanitizePublicValue(it, blockedKeys) }
            else -> value
        }
    }

    companion object {
        private const val DEFAULT_PAGE_SIZE = 20
        private const val MAX_PAGE_SIZE = 100
        private const val MAX_REASON_LENGTH = 200
        private const val MAX_CURSOR_LENGTH = 1024
        private const val MAX_MANIFEST_BYTES = 2 * 1024 * 1024
        private const val MAX_ARCHIVE_BYTES = 8 * 1024 * 1024
        private val DIFFICULTIES = setOf("easy", "medium", "hard")
        private val REVIEW_DECISIONS = setOf("approve", "reject")
        private val ROLE_PRIORITY = listOf("admin", "staff", "publisher", "author", "reviewer", "judge", "learner")
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]{0,8}$")
        private val CURSOR_PATTERN = Regex("^[A-Za-z0-9_-]+$")
        private val BASE64_PATTERN = Regex("^[A-Za-z0-9+/]*={0,2}$")
        private val REQUEST_ID_PATTERN = Regex("^[A-Za-z0-9._-]{8,64}$")
        private val CONTROL_CHARS = Regex("[\\u0000-\\u001f\\u007f]+")
        private val WHITESPACE = Regex("\\s+")
        private val SYSTEM_DESIGN_BLOCKED = setOf(
            "hiddenWaves", "hiddenFaultSchedules", "hiddenFaultSchedule", "hiddenFaults",
        )
        private val DESIGN_PATTERN_BLOCKED = setOf(
            "probeHarness", "probeHarnesses", "harness", "hiddenHarness", "testVectors", "hiddenTestVectors",
            "vectors", "probes", "hiddenProbes", "ocpProbeHarness", "ocpProbeHarnesses", "ocpProbes",
            "expected", "reference", "oracle", "testcases", "cases",
        )
    }
}

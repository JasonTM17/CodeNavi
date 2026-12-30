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
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import java.time.Clock
import java.util.UUID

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

    private val manifestCodec = AuthoringManifestCodec(objectMapper)
    private val cursorCodec = AuthoringCursorCodec(objectMapper)
    private val manifestType = object : TypeReference<Map<String, Any?>>() {}

    fun createProblem(principal: Principal?, body: JsonNode?, requestId: String?): CreatedProblemResponse {
        val p = requireAuthor(principal)
        val manifest = manifestCodec.parseManifest(manifestCodec.singleField(body, "manifest"))
        val digest = manifestCodec.digestManifest(manifest)
        val created = authoringApi.createProblemDraft(
            domainId = p.domainId,
            authorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val manifest = manifestCodec.parseManifest(manifestCodec.singleField(body, "manifest"))
        val digest = manifestCodec.digestManifest(manifest)
        val created = authoringApi.createDraftRevision(
            domainId = p.domainId,
            problemId = problemId,
            authorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val manifestNode = manifestCodec.parseImportBody(body)
        val manifest = manifestCodec.parseManifest(manifestNode)
        val digest = manifestCodec.digestManifest(manifest)
        val created = authoringApi.createDraftRevision(
            domainId = p.domainId,
            problemId = problemId,
            authorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            contentDigest = digest,
            manifest = manifest,
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val pageSize = cursorCodec.parsePageSize(pageSizeRaw)
        val cursor = cursorCodec.parseRevisionCursor(cursorRaw, p.domainId, problemId)
        val rows = authoringApi.listRevisions(
            domainId = p.domainId,
            problemId = problemId,
            limit = pageSize + 1,
            beforeCreatedAt = cursor?.first,
            beforeId = cursor?.second,
        )
        val hasMore = rows.size > pageSize
        val page = rows.take(pageSize)
        val nextCursor = if (hasMore && page.isNotEmpty()) cursorCodec.encodeRevisionCursor(p.domainId, problemId, page.last()) else null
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val revision = authoringApi.findRevision(p.domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        val now = clock.instant()
        auditPort.append(
            AuditEntryCommand(
                domainId = p.domainId,
                actorUid = p.uid,
                actorRole = cursorCodec.actorRole(p),
                action = "revision.private-read",
                targetType = "revision",
                targetId = revisionId.toString(),
                requestId = cursorCodec.sanitizeRequestId(requestId),
                reason = cursorCodec.sanitizeReason(reasonRaw),
                metadata = mapOf("problemId" to problemId),
            ),
            now,
        )
        val publication = authoringApi.findPublication(p.domainId, problemId)
        val publicationVersion = publication?.controlEpoch ?: 0L
        if (cursorCodec.isReviewerOnly(p)) {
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val revision = authoringApi.findRevision(p.domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        auditPort.append(
            AuditEntryCommand(
                domainId = p.domainId,
                actorUid = p.uid,
                actorRole = cursorCodec.actorRole(p),
                action = "revision.private-read",
                targetType = "revision",
                targetId = revisionId.toString(),
                requestId = cursorCodec.sanitizeRequestId(requestId),
                reason = cursorCodec.sanitizeReason(reasonRaw),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authoringApi.problemOwnerUid(p.domainId, problemId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val options = cursorCodec.parseReviewOptions(body)
        val result = authoringApi.reviewRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            decision = options.decision,
            actorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
            preview = manifestCodec.publicProjection(revision, problemId),
        )
    }

    fun previewRevision(principal: Principal?, problemIdRaw: String, revisionIdRaw: String): PublicRevisionDto {
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        val p = authorizeAuthorOrReviewerRead(principal, problemId)
        val revision = requireRevision(p.domainId, problemId, cursorCodec.parseRevisionId(revisionIdRaw))
        return manifestCodec.publicProjection(revision, problemId)
    }

    fun exportRevision(
        principal: Principal?,
        problemIdRaw: String,
        revisionIdRaw: String,
        fullRaw: String?,
        reasonRaw: String?,
        requestId: String?,
    ): RevisionExportPayload {
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        val full = fullRaw == "true"
        val p = if (full) {
            requireAuthor(principal).also { authorizeProblem(it, problemId) }
        } else {
            authorizeAuthorOrReviewerRead(principal, problemId)
        }
        val revision = requireRevision(p.domainId, problemId, cursorCodec.parseRevisionId(revisionIdRaw))
        if (full) {
            auditPort.append(
                AuditEntryCommand(
                    domainId = p.domainId,
                    actorUid = p.uid,
                    actorRole = cursorCodec.actorRole(p),
                    action = "revision.full-export",
                    targetType = "revision",
                    targetId = revision.id.toString(),
                    requestId = cursorCodec.sanitizeRequestId(requestId),
                    reason = cursorCodec.sanitizeReason(reasonRaw),
                    metadata = mapOf("problemId" to problemId),
                ),
                clock.instant(),
            )
        }
        val body: Any = if (full) mapOf("manifest" to revision.manifest) else manifestCodec.publicProjection(revision, problemId)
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val options = cursorCodec.parseActionOptions(body, allowExpectedVersion = false)
        requireRevision(p.domainId, problemId, revisionId)
        val result = authoringApi.validateRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            actorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val options = cursorCodec.parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.publishRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val options = cursorCodec.parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.archiveRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        val problemId = cursorCodec.parseProblemId(problemIdRaw)
        authorizeProblem(p, problemId)
        val revisionId = cursorCodec.parseRevisionId(revisionIdRaw)
        val options = cursorCodec.parseActionOptions(body, allowExpectedVersion = true)
        val result = authoringApi.restoreRevision(
            domainId = p.domainId,
            problemId = problemId,
            revisionId = revisionId,
            expectedEpoch = options.expectedVersion,
            actorUid = p.uid,
            actorRole = cursorCodec.actorRole(p),
            requestId = cursorCodec.sanitizeRequestId(requestId),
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
        if (!cursorCodec.isAdmin(principal) && ownerUid != principal.uid) throw ForbiddenError("PERMISSION_DENIED")
    }

    private fun authorizeAuthorOrReviewerRead(principal: Principal?, problemId: Int): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (cursorCodec.isReviewerOnly(p)) {
            authoringApi.problemOwnerUid(p.domainId, problemId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
            return p
        }
        if (!cursorCodec.canAuthor(p)) throw ForbiddenError("PERMISSION_DENIED")
        authorizeProblem(p, problemId)
        return p
    }

    private fun requireAuthor(principal: Principal?): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!cursorCodec.canAuthor(p)) throw ForbiddenError("PERMISSION_DENIED")
        return p
    }

    private fun requireReviewerOrAdmin(principal: Principal?): Principal {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!cursorCodec.isAdmin(p) && !p.hasRole("reviewer")) throw ForbiddenError("PERMISSION_DENIED")
        return p
    }







}
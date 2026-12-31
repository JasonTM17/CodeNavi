package vn.codenavi.submission.service

import com.fasterxml.jackson.databind.JsonNode
import org.springframework.beans.factory.ObjectProvider
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionDispatch
import vn.codenavi.submission.api.SubmissionHistoryPage
import vn.codenavi.submission.api.SubmissionRuntimePolicy
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.dto.RejudgeRequestDto
import vn.codenavi.submission.dto.RejudgeResponseDto
import vn.codenavi.submission.dto.SubmissionAcceptedResponse
import vn.codenavi.submission.dto.SubmissionCancelResponse
import vn.codenavi.submission.dto.SubmissionRequestDto
import java.time.Clock
import java.time.Instant
import java.util.UUID

/**
 * Submission use cases: authenticated admission, cancellation and staff rejudge.
 *
 * The service owns request validation and authorization; persistence, idempotency
 * receipts and generation fences remain in [SubmissionApi]. Domain and numeric
 * user identity always come from the server-resolved [Principal], never the body.
 */
@Service
class SubmissionService(
    private val submissionApi: SubmissionApi,
    private val problemReadPort: ProblemReadPort,
    private val clock: Clock,
    private val dispatch: ObjectProvider<SubmissionDispatch>,
    private val auditPort: AuditPort? = null,
    private val authoringApi: AuthoringApi? = null,
) {
    private fun requireRevisionOwned(domainId: String, problemId: Int, revisionId: UUID) {
        if (authoringApi != null && authoringApi.findRevision(domainId, problemId, revisionId) == null) {
            throw NotFoundError("REVISION_NOT_FOUND")
        }
    }
    fun listHistory(principal: Principal, limit: Int, problemId: Int? = null): List<SubmissionSummaryView> {
        if (problemId != null && problemId <= 0) throw ValidationError("PROBLEM_ID")
        return submissionApi.listHistory(principal.domainId, principal.uid, limit, problemId)
    }

    fun listHistoryPage(principal: Principal, problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryPage {
        if (problemId != null && problemId <= 0) throw ValidationError("PROBLEM_ID")
        return submissionApi.listHistoryPage(principal.domainId, principal.uid, problemId, page, pageSize)
    }

    fun getRecord(principal: Principal, recordId: UUID): SubmissionSummaryView {
        return submissionApi.findPublicDetail(principal.domainId, principal.uid, recordId)
            ?: throw NotFoundError("RECORD_NOT_FOUND")
    }

    @Transactional
    fun submit(
        principal: Principal,
        request: SubmissionRequestDto?,
        purpose: String,
        /** A13: set only by the contest entry endpoint; never trusted from the JSON body. */
        contestId: UUID? = null,
    ): SubmissionAcceptedResponse {
        requireSubmitPermission(principal)
        if (purpose != "submit" && purpose != "run") throw ValidationError("INVALID_PURPOSE")
        if (request == null) throw ValidationError("INVALID_BODY")
        if (request.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")

        val problemId = request.problemId?.takeIf { it > 0 } ?: throw ValidationError("PROBLEM_ID")
        val source = requireSource(request.source)
        val idempotencyKey = requireIdempotencyKey(request.idempotencyKey)
        val runtimeId = requireRuntime(request.runtimeId)
        // LBUG-02: custom input is a run-only capability; submit rejects it with 422
        // (unprocessable) instead of the generic 400, so clients can distinguish it.
        if (purpose != "run" && request.inputPresent) throw DomainError("CUSTOM_INPUT_FORBIDDEN_ON_SUBMIT", 422)

        val problem = problemReadPort.findPublishedByDocId(principal.domainId, problemId)
            ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        requireMode(request.mode, problem)
        requireModeRuntimePair(problem.mode, runtimeId)

        val revisionId = resolveSubmitRevision(request.revisionId, problem)
        val customInput = if (purpose == "run") normalizeRunInput(request, problem) else null
        val runKind = if (purpose == "run") {
            if (customInput == null) "sample" else "custom"
        } else {
            null
        }

        val now = clock.instant()
        val command = AdmitSubmissionCommand(
            domainId = principal.domainId,
            uid = principal.uid,
            pid = problemId,
            contestId = contestId,
            revisionId = revisionId,
            purpose = purpose,
            runKind = runKind,
            pillar = problem.pillar,
            mode = problem.mode,
            runtimeId = runtimeId,
            idempotencyKey = idempotencyKey,
            sourceCode = source,
            customInput = customInput,
        )
        val accepted = submissionApi.admit(command, now)
        if (!accepted.replayed) dispatch.ifAvailable { it.enqueue(command, accepted, now) }

        val summary = submissionApi.findPublicSummary(principal.domainId, principal.uid, accepted.recordId)
        return SubmissionAcceptedResponse(
            recordId = accepted.recordId,
            problemId = summary?.pid ?: accepted.pid,
            revisionId = summary?.revisionId ?: revisionId,
            purpose = summary?.purpose ?: purpose,
            runKind = runKind,
            pillar = summary?.pillar ?: problem.pillar,
            mode = problem.mode,
            runtimeId = summary?.runtimeId ?: runtimeId,
            lifecycle = summary?.lifecycle ?: accepted.lifecycle,
            verdict = summary?.verdict,
            score = summary?.score,
            stars = summary?.stars,
            generation = summary?.generation ?: accepted.generation,
            sequence = summary?.sequence ?: 1,
            replayed = accepted.replayed,
            createdAt = summary?.createdAt ?: now,
            contestId = contestId,
        )
    }

    @Transactional
    fun cancel(principal: Principal, recordId: UUID): SubmissionCancelResponse {
        val domainId = principal.domainId
        val owned = submissionApi.findPublicSummary(domainId, principal.uid, recordId)
        val summary = if (owned != null) {
            owned
        } else if (submissionApi.existsById(domainId, recordId)) {
            if (!canRejudge(principal)) throw ForbiddenError("PERMISSION_DENIED")
            submissionApi.findSummaryById(domainId, recordId) ?: throw NotFoundError("RECORD_NOT_FOUND")
        } else {
            throw NotFoundError("RECORD_NOT_FOUND")
        }

        val now = clock.instant()
        // Keep the same lock order as worker finalization: task before record.
        dispatch.ifAvailable { it.cancelTask(domainId, recordId, summary.generation, now) }
        val cancelled = submissionApi.cancelRecord(domainId, recordId, now, summary.generation)
        if (!cancelled) {
            if (!submissionApi.existsById(domainId, recordId)) throw NotFoundError("RECORD_NOT_FOUND")
            throw ConflictError("RECORD_NOT_CANCELLABLE")
        }
        val after = submissionApi.findSummaryById(domainId, recordId)
        return SubmissionCancelResponse(
            recordId = recordId,
            problemId = after?.pid ?: summary.pid,
            lifecycle = after?.lifecycle ?: "cancelled",
            generation = after?.generation ?: (summary.generation + 1),
            sequence = after?.sequence ?: (summary.sequence + 1),
            cancelled = true,
        )
    }

    @Transactional
    fun rejudge(
        principal: Principal,
        recordId: UUID,
        request: RejudgeRequestDto?,
    ): RejudgeResponseDto {
        if (!canRejudge(principal)) throw ForbiddenError("PERMISSION_DENIED")
        val body = request ?: RejudgeRequestDto()
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val now = clock.instant()

        val problemId = body.problemId
        if (problemId != null) {
            return createRejudgeBatch(principal, recordId, problemId, body, now)
        }
        if (body.targetRevisionIdPresent || body.reason != null) {
            throw ValidationError("INVALID_BODY")
        }

        val summary = submissionApi.findSummaryById(principal.domainId, recordId)
            ?: throw NotFoundError("RECORD_NOT_FOUND")
        // C26a: rejudge is a submit-only operation; run/rejudge rows are not re-judgeable.
        if (summary.purpose != "submit") {
            throw ConflictError("REJUDGE_SUBMIT_ONLY")
        }
        if (summary.lifecycle !in TERMINAL_LIFECYCLES) {
            throw ConflictError("ATTEMPT_STILL_ACTIVE")
        }
        val targetRevisionId = if (body.revisionIdPresent) {
            parseCanonicalRevisionId(body.revisionId)
        } else {
            summary.revisionId ?: throw ConflictError("REVISION_UNAVAILABLE")
        }
        requireRevisionOwned(principal.domainId, summary.pid, targetRevisionId)
        val rejudgeSource = submissionApi.findJudgeInputForRejudge(principal.domainId, recordId, summary.generation)
        val judgeInput = rejudgeSource?.input
            ?: submissionApi.findJudgeInput(principal.domainId, recordId, summary.generation)
            ?: throw ConflictError("PAYLOAD_UNAVAILABLE")
        val ownerUid = rejudgeSource?.uid ?: principal.uid
        val generation = submissionApi.prepareRejudge(
            principal.domainId,
            recordId,
            targetRevisionId,
            summary.generation,
            now,
        ) ?: throw ConflictError("ATTEMPT_CONFLICT")
        val mode = judgeInput.mode
        val command = AdmitSubmissionCommand(
            domainId = principal.domainId,
            uid = ownerUid,
            pid = summary.pid,
            contestId = null,
            revisionId = targetRevisionId,
            purpose = "rejudge",
            runKind = null,
            pillar = summary.pillar,
            mode = mode,
            runtimeId = summary.runtimeId,
            idempotencyKey = "rejudge-$recordId-g$generation",
            sourceCode = judgeInput.source,
            customInput = judgeInput.customInput,
        )
        val accepted = vn.codenavi.submission.api.AcceptedSubmission(
            recordId = recordId,
            domainId = principal.domainId,
            uid = ownerUid,
            pid = summary.pid,
            generation = generation,
            lifecycle = "queued",
            replayed = false,
        )
        dispatch.ifAvailable { it.enqueue(command, accepted, now) }
        appendRejudgeAudit(
            principal = principal,
            recordId = recordId,
            problemId = summary.pid,
            targetRevisionId = targetRevisionId,
            generation = generation,
            now = now,
        )
        return RejudgeResponseDto(
            recordId = recordId,
            problemId = summary.pid,
            targetRevisionId = targetRevisionId,
            lifecycle = "queued",
            generation = generation,
            status = "queued",
        )
    }

    private fun createRejudgeBatch(
        principal: Principal,
        recordId: UUID,
        problemId: Int,
        body: RejudgeRequestDto,
        now: Instant,
    ): RejudgeResponseDto {
        if (problemId <= 0) throw ValidationError("PROBLEM_ID")
        val summary = submissionApi.findSummaryById(principal.domainId, recordId)
            ?: throw NotFoundError("RECORD_NOT_FOUND")
        if (summary.pid != problemId) throw ValidationError("PROBLEM_MISMATCH")

        val targetNode = when {
            body.targetRevisionIdPresent -> body.targetRevisionId
            body.revisionIdPresent -> body.revisionId
            else -> null
        }
        val targetRevisionId = parseCanonicalRevisionId(targetNode)
        val reason = body.reason?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw ValidationError("REASON_REQUIRED")
        if (reason.length > 500) throw ValidationError("REASON_TOO_LONG")

        requireRevisionOwned(principal.domainId, problemId, targetRevisionId)
        val batchId = submissionApi.createRejudgeBatch(
            principal.domainId,
            problemId,
            targetRevisionId,
            principal.uid,
            reason,
            now,
        )
        auditPort?.append(
            AuditEntryCommand(
                domainId = principal.domainId,
                actorUid = principal.uid,
                actorRole = actorRole(principal),
                action = "submission.rejudge.batch",
                targetType = "submission_record",
                targetId = recordId.toString(),
                metadata = mapOf(
                    "batchId" to batchId.toString(),
                    "problemId" to problemId,
                    "targetRevisionId" to targetRevisionId.toString(),
                ),
            ),
            now,
        )
        return RejudgeResponseDto(
            batchId = batchId,
            problemId = problemId,
            targetRevisionId = targetRevisionId,
            status = "queued",
        )
    }

    private fun appendRejudgeAudit(
        principal: Principal,
        recordId: UUID,
        problemId: Int,
        targetRevisionId: UUID,
        generation: Int,
        now: Instant,
    ) {
        auditPort?.append(
            AuditEntryCommand(
                domainId = principal.domainId,
                actorUid = principal.uid,
                actorRole = actorRole(principal),
                action = "submission.rejudge",
                targetType = "submission_record",
                targetId = recordId.toString(),
                metadata = mapOf(
                    "problemId" to problemId,
                    "targetRevisionId" to targetRevisionId.toString(),
                    "generation" to generation,
                ),
            ),
            now,
        )
    }

    private fun actorRole(principal: Principal): String =
        ROLE_PRIORITY.firstOrNull { principal.hasRole(it) } ?: principal.roles.firstOrNull() ?: "unknown"

    private fun requireSubmitPermission(principal: Principal) {
        if (principal.roles.none { it in SUBMIT_ROLES }) {
            throw ForbiddenError("PERMISSION_DENIED")
        }
    }

    private fun canRejudge(principal: Principal): Boolean {
        return principal.isOperationalStaff() || principal.isJudge() || principal.hasRole("rejudge")
    }

    private fun requireSource(raw: String?): String {
        if (raw == null || raw.isEmpty()) throw ValidationError("INVALID_STRING")
        if (utf8Bytes(raw) > MAX_SOURCE_BYTES) throw DomainError("SOURCE_TOO_LARGE", 413)
        return raw
    }

    private fun requireIdempotencyKey(raw: String?): String {
        if (raw == null || raw.length !in IDEMPOTENCY_KEY_MIN..IDEMPOTENCY_KEY_MAX ||
            !IDEMPOTENCY_KEY_PATTERN.matches(raw)
        ) {
            throw ValidationError("INVALID_STRING")
        }
        return raw
    }

    private fun requireRuntime(raw: String?): String {
        if (raw == null || raw.isEmpty() || raw.length > 64 || raw !in SubmissionRuntimePolicy.KNOWN_RUNTIMES) {
            throw ValidationError("UNKNOWN_RUNTIME")
        }
        return raw
    }

    private fun requireMode(requestedMode: String?, problem: PublicProblemDetail) {
        if (requestedMode == null) return
        if (requestedMode.isEmpty() || requestedMode != problem.mode) {
            throw ValidationError("RUNTIME_MODE_MISMATCH")
        }
    }

    private fun requireModeRuntimePair(mode: String, runtimeId: String) {
        if (mode !in SubmissionRuntimePolicy.MODE_RUNTIMES) throw ValidationError("UNKNOWN_MODE")
        if (!SubmissionRuntimePolicy.isAllowed(mode, runtimeId)) throw ValidationError("RUNTIME_MODE_MISMATCH")
    }

    private fun resolveSubmitRevision(raw: String?, problem: PublicProblemDetail): UUID {
        val activeRevisionId = problem.activeRevisionId ?: throw ConflictError("REVISION_CHANGED")
        if (raw == null) return activeRevisionId
        if (raw.isEmpty() || raw.length > 128 || !REVISION_TOKEN_PATTERN.matches(raw)) {
            throw ValidationError("INVALID_STRING")
        }
        val parsed = parseUuidOrNull(raw) ?: throw ConflictError("REVISION_CHANGED")
        if (parsed != activeRevisionId) throw ConflictError("REVISION_CHANGED")
        return parsed
    }

    private fun normalizeRunInput(request: SubmissionRequestDto, problem: PublicProblemDetail): String? {
        if (!request.inputPresent) return null
        val node = request.input
        if (node == null || node.isNull) throw ValidationError("INVALID_INPUT")
        if (problem.mode == "sql_query") throw ValidationError("SQL_CUSTOM_INPUT_UNSUPPORTED")
        if (problem.mode !in ALGORITHM_MODES) throw ValidationError("CUSTOM_INPUT_UNSUPPORTED")
        val value = if (node.isTextual) node.textValue() else CanonicalJson.canonicalize(node.toString())
        if (utf8Bytes(value) > MAX_CUSTOM_INPUT_BYTES) throw ValidationError("INPUT_TOO_LARGE")
        return value
    }

    private fun parseCanonicalRevisionId(node: JsonNode?): UUID {
        if (node == null || node.isNull || !node.isTextual) {
            throw ValidationError("INVALID_REVISION_ID")
        }
        val raw = node.textValue()
        if (!REVISION_UUID_PATTERN.matches(raw)) throw ValidationError("INVALID_REVISION_ID")
        return UUID.fromString(raw)
    }

    private fun parseUuidOrNull(raw: String): UUID? {
        return try {
            UUID.fromString(raw)
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    private fun utf8Bytes(value: String): Int = value.toByteArray(Charsets.UTF_8).size

    companion object {
        private const val MAX_SOURCE_BYTES = 262_144
        private const val MAX_CUSTOM_INPUT_BYTES = 65_536
        private const val IDEMPOTENCY_KEY_MIN = 8
        private const val IDEMPOTENCY_KEY_MAX = 128

        private val IDEMPOTENCY_KEY_PATTERN = Regex("^[a-zA-Z0-9_-]+$")
        private val REVISION_TOKEN_PATTERN = Regex("^[a-zA-Z0-9_-]+$")
        private val REVISION_UUID_PATTERN =
            Regex("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")

        private val TERMINAL_LIFECYCLES = setOf("finished", "cancelled", "failed_infra")
        private val SUBMIT_ROLES = setOf("learner", "author", "admin", "staff", "judge")

        private val ALGORITHM_MODES = SubmissionRuntimePolicy.ALGORITHM_MODES
        private val ROLE_PRIORITY = listOf("admin", "staff", "publisher", "author", "judge", "learner")
    }
}

package vn.codenavi.submission.api

import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

data class AdmitSubmissionCommand(
    val domainId: String,
    val uid: Long,
    val pid: Int,
    val contestId: UUID? = null,
    val revisionId: UUID,
    val purpose: String, // run | submit | rejudge
    val runKind: String? = null,
    val pillar: String,
    val mode: String,
    val runtimeId: String,
    val idempotencyKey: String,
    val sourceCode: String,
    val customInput: String? = null,
    val manifestSnapshot: Map<String, Any?>? = null,
    val traceId: String? = null,
    val perUserActiveCap: Int = 5,
    val domainActiveCap: Int = 500,
)

data class AcceptedSubmission(
    val recordId: UUID,
    val domainId: String,
    val uid: Long,
    val pid: Int,
    val generation: Int,
    val lifecycle: String,
    val replayed: Boolean,
)

/** Worker-only input, read after a claim for this record generation. */
data class SubmissionJudgeInput(
    val problemId: Int,
    val revisionId: UUID,
    val mode: String,
    val runtimeId: String,
    val purpose: String,
    val source: String,
    val customInput: String?,
)

/** Dispatch participates in the same transaction as admission and cancellation. */
interface SubmissionDispatch {
    fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant)
    fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant)
}

data class FinalizeRecordCommand(
    val domainId: String,
    val recordId: UUID,
    val expectedGeneration: Int,
    val revisionId: UUID,
    val verdict: String,
    val score: BigDecimal?,
    val stars: Int?,
    val publicResult: Map<String, Any?>,
    val privateResult: Map<String, Any?>,
    val now: Instant,
)

data class FinalizedRecordResult(
    val revisionId: UUID,
    val verdict: String,
    val score: BigDecimal?,
    val stars: Int?,
    val publicResult: Map<String, Any?>,
    val privateResult: Map<String, Any?>,
)

data class SubmissionSummaryView(
    val recordId: UUID,
    val pid: Int,
    val purpose: String,
    val pillar: String,
    val runtimeId: String,
    val lifecycle: String,
    val verdict: String?,
    val score: BigDecimal?,
    val stars: Int?,
    val generation: Int,
    val createdAt: Instant,
    val revisionId: UUID? = null,
)

/**
 * Pure post-commit domain event published when a contest submit record is finalized or queued for rejudge.
 * Consumers run strictly after transaction commit via @TransactionalEventListener(AFTER_COMMIT).
 */
data class ContestSubmissionChangedEvent(
    val domainId: String,
    val contestId: UUID,
    val recordId: UUID,
    val occurredAt: Instant,
)

interface SubmissionApi {
    fun admit(command: AdmitSubmissionCommand, now: Instant): AcceptedSubmission
    fun findJudgeInput(domainId: String, recordId: UUID, generation: Int): SubmissionJudgeInput? = null
    fun finalizeRecord(command: FinalizeRecordCommand): Boolean
    fun cancelRecord(domainId: String, recordId: UUID, now: Instant, generation: Int): Boolean = false
    fun prepareRejudge(domainId: String, recordId: UUID, newRevisionId: UUID, now: Instant): Int? = null
    fun existsById(domainId: String, recordId: UUID): Boolean
    fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView>
    fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView?
    fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? = null
    fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? = null
    fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant): Int
    fun createRejudgeBatch(domainId: String, problemId: Int, targetRevId: UUID, requestedBy: Long, reason: String, now: Instant): UUID
}

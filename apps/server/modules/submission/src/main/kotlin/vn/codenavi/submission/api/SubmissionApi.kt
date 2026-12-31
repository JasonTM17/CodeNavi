package vn.codenavi.submission.api

import com.fasterxml.jackson.annotation.JsonInclude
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
    /** C20: pre-assigned id so the game hold can reference the future record before admission. */
    val recordId: UUID? = null,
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
    /** Non-null for a terminal infrastructure fault; the record then ends `failed_infra`, never `finished`. */
    val infraErrorCode: String? = null,
)

data class FinalizedRecordResult(
    val revisionId: UUID,
    val verdict: String,
    val score: BigDecimal?,
    val stars: Int?,
    val publicResult: Map<String, Any?>,
    val privateResult: Map<String, Any?>,
)

/**
 * Public submission projection.
 *
 * Required-nullable keys (`verdict`, `score`, `stars`, `revisionId`, `reasonCode`) are always
 * serialized (JSON `null` when unknown) because the locked wire model and the Android
 * `SubmissionRecord` decoder require the key to be present; a class-level
 * `@JsonInclude(NON_NULL)` would strip them (see `docs/api-contract-lock-v1.md` §3.2 and
 * `apps/android/.../SubmissionWireCodec.kt` `checkRequiredInOrder`).
 * Only the additive Spring extensions (`runKind`, `executionStatus`, `runOutput`) are omitted
 * when absent, so this stays additive for clients written against the pre-B04 payload.
 * `timeMs`/`memoryKiB` default to 0 (never null), matching the projection defaults.
 */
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
    val sequence: Int = 1,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val runKind: String? = null,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val executionStatus: String? = null,
    val reasonCode: String? = null,
    val timeMs: Double = 0.0,
    val memoryKiB: Long = 0,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val runOutput: Map<String, Any?>? = null,
    /**
     * A15: the executable mode that produced this record (`stdin_stdout`, `sql_query`,
     * `system_design`, `design_pattern`, ...). Additive and omitted when unknown so clients
     * written against the pre-B04 payload keep working.
     */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val mode: String? = null,
    /**
     * A15: the learner's own source, populated only by the owner-scoped detail read and only
     * while `submission.record_payloads.source_code` has not been erased. Never on list reads.
     */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val source: String? = null,
    /** A15: public SQL preview table (`record_results.public_result.preview`). */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val preview: Map<String, Any?>? = null,
    /** A15: sanitized System Design simulation preview (`public_result.systemDesignPreview`). */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val systemDesignPreview: Map<String, Any?>? = null,
    /** A15: sanitized Design Pattern preview (`public_result.designPatternPreview`). */
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val designPatternPreview: Map<String, Any?>? = null,
) {
    val problemId: Int get() = pid
}

data class SubmissionHistoryPage(
    val items: List<SubmissionSummaryView>,
    val page: Int,
    val pageSize: Int,
    val total: Long,
    val hasMore: Boolean,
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

/** Narrow projection of one finished contest submit record (uses idx_records_contest_scoreboard). */
data class ContestSubmissionRecord(
    val id: UUID,
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val score: BigDecimal?,
    val createdAt: Instant,
)

/** Narrow projection of one finished submit record for the practice leaderboard. */
data class PracticeSubmissionRecord(
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val createdAt: Instant,
)

/**
 * A14: one pre-aggregated practice standing row produced by bounded SQL (`GROUP BY uid` +
 * `dense_rank` + `LIMIT`), never by loading the whole finished-submit history into the JVM.
 */
data class PracticeStandingRow(
    val rank: Int,
    val uid: Long,
    val solved: Int,
    val submissions: Int,
    val accepted: Int,
    val acceptanceRate: Double,
    val lastActivityAt: Instant,
)

/** Narrow projection of a learner's accepted best stars per pillar/problem for game progression. */
data class ProblemBestStars(
    val pillar: String,
    val pid: Int,
    val bestStars: Int,
)

/** Narrow projection of a learner's best accepted stars in a time window for the weekly board. */
data class WeeklySubmissionStars(
    val uid: Long,
    val pid: Int,
    val bestStars: Int,
)

/** Read-only query ports owned by the submission module so downstream modules never query submission.records directly. */
interface ContestRecordReadPort {
    fun listContestRecords(domainId: String, contestId: UUID): List<ContestSubmissionRecord>

    /** A13: exact finished-submit count for the contest, so the scoreboard footer needs no row scan. */
    fun countFinishedContestRecords(domainId: String, contestId: UUID): Long =
        listContestRecords(domainId, contestId).size.toLong()
}

interface LeaderboardRecordReadPort {
    fun listFinishedSubmits(domainId: String): List<PracticeSubmissionRecord>

    /**
     * A14: bounded, pre-aggregated practice standings over problems published in this domain.
     * Only the top `limit` rows ever leave PostgreSQL; callers must not fall back to
     * `listFinishedSubmits` for a public leaderboard read.
     */
    fun practiceStandings(
        domainId: String,
        publishedProblemIds: Collection<Int>,
        limit: Int,
    ): List<PracticeStandingRow> = emptyList()

    /** A14: projection counter without materializing any record row. */
    fun countFinishedSubmits(domainId: String, publishedProblemIds: Collection<Int>): Long = 0L
}

interface GameRecordReadPort {
    fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int>
    fun bestStarsByPillarAndProblem(domainId: String, uid: Long): List<ProblemBestStars>
    fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklySubmissionStars>
}

interface SubmissionCountReadPort {
    fun countUserRecords(domainId: String, uid: Long): Int
}

/** Shared mode-to-runtime compatibility map used by both submission and game admission. */
object SubmissionRuntimePolicy {
    val ALGORITHM_MODES: Set<String> = setOf("stdin_stdout", "function", "class_sequence")
    val MODE_RUNTIMES: Map<String, Set<String>> = mapOf(
        "stdin_stdout" to setOf("cpp", "python", "java", "javascript"),
        "function" to setOf("cpp", "python", "java", "javascript"),
        "class_sequence" to setOf("cpp", "python", "java", "javascript"),
        "sql_query" to setOf("postgresql", "mysql"),
        "system_design" to setOf("sysdesign_sim"),
        "design_pattern" to setOf("cpp", "python", "java", "javascript"),
    )
    val KNOWN_RUNTIMES: Set<String> = MODE_RUNTIMES.values.flatten().toSet()

    fun isAllowed(mode: String, runtimeId: String): Boolean {
        val allowed = MODE_RUNTIMES[mode] ?: return false
        return runtimeId in allowed
    }
}

/** Owner-attributed judge input for rejudging a terminal submission whose payload has not been erased. */
data class RejudgeSourceInput(
    val uid: Long,
    val input: SubmissionJudgeInput,
)

interface SubmissionApi {
    fun admit(command: AdmitSubmissionCommand, now: Instant): AcceptedSubmission
    fun findJudgeInput(domainId: String, recordId: UUID, generation: Int): SubmissionJudgeInput? = null
    fun findJudgeInputForRejudge(domainId: String, recordId: UUID, generation: Int): RejudgeSourceInput? = null
    fun finalizeRecord(command: FinalizeRecordCommand): Boolean
    /**
     * A20: marks a dispatched record `running` when a worker actually claims the task, so the
     * lifecycle reflects real execution (the queue caps count `queued`+`running` alike).
     */
    fun markRunning(domainId: String, recordId: UUID, generation: Int, now: Instant): Boolean = false
    fun cancelRecord(domainId: String, recordId: UUID, now: Instant, generation: Int): Boolean = false
    fun prepareRejudge(domainId: String, recordId: UUID, newRevisionId: UUID, now: Instant): Int? = null
    fun prepareRejudge(domainId: String, recordId: UUID, newRevisionId: UUID, expectedGeneration: Int, now: Instant): Int? =
        prepareRejudge(domainId, recordId, newRevisionId, now)
    fun existsById(domainId: String, recordId: UUID): Boolean
    /**
     * S5 erasure of the transient learner input: atomically NULLs
     * `submission.record_payloads.custom_input` for exactly one record. Returns
     * the number of rows scrubbed (0 when the column is already NULL or absent).
     */
    fun scrubCustomInput(domainId: String, recordId: UUID): Int = 0
    fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView>
    fun listHistory(domainId: String, uid: Long, limit: Int, problemId: Int?): List<SubmissionSummaryView> =
        listHistory(domainId, uid, limit).let { rows ->
            if (problemId == null) rows else rows.filter { it.pid == problemId }
        }
    fun listHistoryPage(domainId: String, uid: Long, problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryPage {
        val safePage = page.coerceAtLeast(1)
        val safeSize = pageSize.coerceIn(1, 100)
        val all = listHistory(domainId, uid, safeSize, problemId)
        return SubmissionHistoryPage(
            items = all,
            page = safePage,
            pageSize = safeSize,
            total = all.size.toLong(),
            hasMore = false,
        )
    }
    fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView?
    fun findPublicDetail(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? =
        findPublicSummary(domainId, uid, recordId)
    fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? = null
    fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? = null
    fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant): Int
    fun createRejudgeBatch(domainId: String, problemId: Int, targetRevId: UUID, requestedBy: Long, reason: String, now: Instant): UUID
}

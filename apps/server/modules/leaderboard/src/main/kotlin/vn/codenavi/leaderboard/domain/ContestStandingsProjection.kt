package vn.codenavi.leaderboard.domain

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Duration
import java.time.Instant
import java.util.UUID

data class ContestProjectionSpec(
    val contestId: UUID,
    val startAt: Instant,
    val freezeAt: Instant?,
    val endAt: Instant,
    val problemIds: List<Int>,
    val penaltyMinutes: Int,
    val scoringMode: String = "acm",
)

data class ContestRegistrationInput(
    val uid: Long,
    val joinedAt: Instant,
)

data class ContestRecordInput(
    val recordId: UUID,
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val score: BigDecimal?,
    val createdAt: Instant,
    val purpose: String = "submit",
    val lifecycle: String = "finished",
)

data class ProjectedStanding(
    val rank: Int,
    val uid: Long,
    val solvedCount: Int,
    val totalScore: BigDecimal,
    val penaltySec: Long,
    val lastAcAt: Instant?,
    val attempts: Int,
    val detail: Map<String, Any?>,
)

/**
 * Pure deterministic contest standings projector mirroring the shared golden vectors
 * (`packages/contracts/domain/golden-vectors-v1.json`, `leaderboard.acmStandingsVector` and
 * `leaderboard.oiStandingsVector`). Zero Spring, SQL, or JDBC imports.
 *
 * ACM tie-break order: solved_count DESC, penalty_sec ASC, last_ac_at ASC NULLS LAST, uid ASC.
 * OI tie-break order (explicitly gated): total_score DESC, solved_count DESC, penalty_sec ASC, last_ac_at ASC NULLS LAST, uid ASC.
 */
object ContestStandingsProjection {
    private val PENALTY_VERDICTS = setOf("WA", "RE", "TLE", "MLE", "OLE")
    private val DEFAULT_AC_SCORE = BigDecimal("100.00")

    fun selectVisibleRecords(
        spec: ContestProjectionSpec,
        records: List<ContestRecordInput>,
        cutoffAt: Instant,
    ): List<ContestRecordInput> {
        val problemSet = spec.problemIds.toSet()
        return records
            .filter { record ->
                record.purpose == "submit" &&
                    record.lifecycle == "finished" &&
                    record.pid in problemSet &&
                    !record.createdAt.isBefore(spec.startAt) &&
                    record.createdAt.isBefore(spec.endAt) &&
                    record.createdAt.isBefore(cutoffAt)
            }
            .sortedWith(compareBy<ContestRecordInput>({ it.createdAt }, { it.recordId.toString() }))
    }

    fun compute(
        spec: ContestProjectionSpec,
        registrations: List<ContestRegistrationInput>,
        records: List<ContestRecordInput>,
        cutoffAt: Instant,
    ): List<ProjectedStanding> {
        val visible = selectVisibleRecords(spec, records, cutoffAt)
        val problemSet = spec.problemIds.toSet()

        class CellAccumulator {
            var attempts: Int = 0
            var nonScoring: Int = 0
            var solved: Boolean = false
            var penaltyMinutes: Long = 0L
            var acceptedAt: Instant? = null
            var bestScore: BigDecimal = BigDecimal.ZERO
        }

        class RowAccumulator(val uid: Long, val joinedAt: Instant) {
            var solvedCount: Int = 0
            var penaltyMinutes: Long = 0L
            var attempts: Int = 0
            var lastAcAt: Instant? = null
            val problems = linkedMapOf<Int, CellAccumulator>()
        }

        val rowsByUid = linkedMapOf<Long, RowAccumulator>()
        for (reg in registrations) {
            if (!reg.joinedAt.isBefore(spec.endAt)) continue
            val existing = rowsByUid[reg.uid]
            if (existing == null || reg.joinedAt.isBefore(existing.joinedAt)) {
                rowsByUid[reg.uid] = RowAccumulator(reg.uid, reg.joinedAt)
            }
        }

        val oiMode = spec.scoringMode == "oi"
        for (record in visible) {
            if (record.pid !in problemSet) continue
            val row = rowsByUid[record.uid] ?: continue
            if (record.createdAt.isBefore(row.joinedAt)) continue
            val cell = row.problems.getOrPut(record.pid) { CellAccumulator() }
            // ACM locks a problem after its first AC; OI allows later submissions to improve
            // the best score (partial AC -> higher AC / full null-score AC -> 100.00).
            if (!oiMode && cell.solved) continue

            val scorable = record.verdict != "CE" && record.verdict != "SE"
            if (scorable && record.score != null && record.score > cell.bestScore) {
                cell.bestScore = record.score
            }

            when (record.verdict) {
                "AC" -> {
                    val acceptedScore = if (scorable) record.score ?: DEFAULT_AC_SCORE else DEFAULT_AC_SCORE
                    if (acceptedScore > cell.bestScore) cell.bestScore = acceptedScore
                    if (!cell.solved) {
                        cell.attempts += 1
                        cell.solved = true
                        cell.acceptedAt = record.createdAt
                        val elapsedMinutes = Duration.between(spec.startAt, record.createdAt).toMillis() / 60_000L
                        cell.penaltyMinutes = elapsedMinutes + (cell.attempts - 1).toLong() * spec.penaltyMinutes.toLong()
                        row.solvedCount += 1
                        row.penaltyMinutes += cell.penaltyMinutes
                        row.attempts += 1
                        val previousLast = row.lastAcAt
                        if (previousLast == null || record.createdAt.isAfter(previousLast)) {
                            row.lastAcAt = record.createdAt
                        }
                    }
                }
                in PENALTY_VERDICTS -> {
                    if (!cell.solved) {
                        cell.attempts += 1
                        row.attempts += 1
                    }
                }
                else -> {
                    cell.nonScoring += 1
                }
            }
        }
        val comparator = if (oiMode) {
            compareByDescending<Pair<RowAccumulator, BigDecimal>> { it.second }
                .thenByDescending { it.first.solvedCount }
                .thenBy { it.first.penaltyMinutes }
                .thenBy(nullsLast()) { it.first.lastAcAt }
                .thenBy { it.first.uid }
        } else {
            compareByDescending<Pair<RowAccumulator, BigDecimal>> { it.first.solvedCount }
                .thenBy { it.first.penaltyMinutes }
                .thenBy(nullsLast()) { it.first.lastAcAt }
                .thenBy { it.first.uid }
        }

        val scored = rowsByUid.values.map { row ->
            val totalScore = row.problems.values
                .fold(BigDecimal.ZERO) { acc, cell -> acc.add(cell.bestScore) }
                .setScale(2, RoundingMode.HALF_UP)
            row to totalScore
        }.sortedWith(comparator)

        var previousKey: String? = null
        var previousRank = 0
        return scored.mapIndexed { index, (row, totalScore) ->
            val key = if (oiMode) {
                "${totalScore.stripTrailingZeros().toPlainString()}:${row.solvedCount}:${row.penaltyMinutes}"
            } else {
                "${row.solvedCount}:${row.penaltyMinutes}"
            }
            val rank = if (key == previousKey) previousRank else index + 1
            previousKey = key
            previousRank = rank

            val problemsDetail = linkedMapOf<String, Map<String, Any?>>()
            for (pid in spec.problemIds) {
                val cell = row.problems[pid]
                problemsDetail[pid.toString()] = linkedMapOf(
                    "attempts" to (cell?.attempts ?: 0),
                    "nonScoring" to (cell?.nonScoring ?: 0),
                    "solved" to (cell?.solved ?: false),
                    "penaltyMinutes" to (cell?.penaltyMinutes ?: 0L),
                    "acceptedAt" to cell?.acceptedAt?.toString(),
                )
            }
            val detail = linkedMapOf<String, Any?>(
                "attempts" to row.attempts,
                "lastAcceptedAt" to row.lastAcAt?.toString(),
                "problems" to problemsDetail,
            )
            ProjectedStanding(
                rank = rank,
                uid = row.uid,
                solvedCount = row.solvedCount,
                totalScore = totalScore,
                penaltySec = row.penaltyMinutes * 60L,
                lastAcAt = row.lastAcAt,
                attempts = row.attempts,
                detail = detail,
            )
        }
    }
}

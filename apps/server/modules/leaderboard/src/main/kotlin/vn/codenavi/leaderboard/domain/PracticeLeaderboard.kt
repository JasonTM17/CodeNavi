package vn.codenavi.leaderboard.domain

import java.time.Instant
import kotlin.math.floor
import kotlin.math.round

data class PracticeInput(
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val createdAt: Instant,
)

data class PracticeRow(
    val rank: Int,
    val uid: Long,
    val displayName: String?,
    val solved: Int,
    val submissions: Int,
    val accepted: Int,
    val acceptanceRate: Double,
    val lastActivityAt: Instant,
)

data class PracticeBoard(
    val generatedAt: Instant,
    val rows: List<PracticeRow>,
)

/**
 * Pure practice leaderboard reducer mirroring the shared golden vectors
 * (`packages/contracts/domain/golden-vectors-v1.json` `leaderboard.penaltyVerdicts` /
 * `nonScoringVerdicts`) and its limit-only DTO: max(1, min(100, floor(Number(raw)))) || 50.
 * No Spring or JDBC types.
 */
object PracticeLeaderboard {
    const val DEFAULT_LIMIT = 50
    const val MAX_LIMIT = 100

    fun limitFrom(raw: String?): Int {
        if (raw == null) return DEFAULT_LIMIT
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return DEFAULT_LIMIT
        val number = trimmed.toDoubleOrNull() ?: return DEFAULT_LIMIT
        if (number.isNaN() || number == 0.0) return DEFAULT_LIMIT
        val floored = floor(number)
        if (floored == 0.0) return DEFAULT_LIMIT
        return floored.coerceIn(1.0, MAX_LIMIT.toDouble()).toInt()
    }

    fun compute(records: List<PracticeInput>, displayNames: Map<Long, String>, now: Instant): PracticeBoard {
        data class Accumulator(
            val uid: Long,
            val solvedPids: MutableSet<Int>,
            var submissions: Int,
            var accepted: Int,
            var lastActivityAt: Instant?,
        )
        val byUid = linkedMapOf<Long, Accumulator>()
        for (record in records) {
            val row = byUid.getOrPut(record.uid) {
                Accumulator(record.uid, linkedSetOf(), 0, 0, null)
            }
            row.submissions += 1
            if (record.verdict == "AC") {
                row.accepted += 1
                row.solvedPids.add(record.pid)
            }
            val previous = row.lastActivityAt
            if (previous == null || record.createdAt.isAfter(previous)) row.lastActivityAt = record.createdAt
        }
        data class Unranked(
            val uid: Long,
            val displayName: String?,
            val solved: Int,
            val submissions: Int,
            val accepted: Int,
            val acceptanceRate: Double,
            val lastActivityAt: Instant,
        )
        val sorted = byUid.values.map { row ->
            val rate = if (row.submissions > 0) {
                round(row.accepted.toDouble() / row.submissions * 1000.0) / 10.0
            } else {
                0.0
            }
            Unranked(
                uid = row.uid,
                displayName = displayNames[row.uid]?.takeIf { it.isNotBlank() },
                solved = row.solvedPids.size,
                submissions = row.submissions,
                accepted = row.accepted,
                acceptanceRate = rate,
                lastActivityAt = row.lastActivityAt ?: now,
            )
        }.sortedWith(
            compareByDescending<Unranked> { it.solved }
                .thenBy { it.submissions }
                .thenBy { it.lastActivityAt }
                .thenBy { it.uid },
        )
        var previousKey: String? = null
        var previousRank = 0
        val rows = sorted.mapIndexed { index, row ->
            val key = "${row.solved}:${row.submissions}"
            val rank = if (key == previousKey) previousRank else index + 1
            previousKey = key
            previousRank = rank
            PracticeRow(
                rank = rank,
                uid = row.uid,
                displayName = row.displayName,
                solved = row.solved,
                submissions = row.submissions,
                accepted = row.accepted,
                acceptanceRate = row.acceptanceRate,
                lastActivityAt = row.lastActivityAt,
            )
        }
        return PracticeBoard(generatedAt = now, rows = rows)
    }
}

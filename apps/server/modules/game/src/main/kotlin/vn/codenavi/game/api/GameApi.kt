package vn.codenavi.game.api

import java.time.Instant
import java.time.LocalDate
import java.util.UUID

data class WeeklyStandingRow(
    val uid: Long,
    val weeklyScore: Int,
    val clearedLevels: Int,
)

data class RunHoldRow(
    val domainId: String,
    val uid: Long,
    val dayKey: LocalDate,
    val levelId: String,
    val designDigest: String,
    val refs: Int,
    val settled: Boolean,
    val recordId: UUID?,
)

data class RebuiltProgression(
    val domainId: String,
    val uid: Long,
    val totalStars: Int,
    val starsByPillar: Map<String, Int>,
    val clearedByPillar: Map<String, Set<Int>>,
)

interface GameApi {
    fun reserveRun(domainId: String, uid: Long, levelId: String, designDigest: String, dailyLimit: Int, now: Instant): RunHoldRow
    fun reserveRunAuthorized(
        domainId: String,
        uid: Long,
        problemDocId: Int,
        levelId: String,
        designDigest: String,
        dailyLimit: Int,
        includeDrafts: Boolean,
        now: Instant,
    ): RunHoldRow
    fun commitRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, recordId: UUID, now: Instant)
    fun sweepAbandonedHolds(cutoff: Instant, limit: Int = 200): Int
    fun unlockHint(domainId: String, uid: Long, problemDocId: Int, levelId: String, tier: Int, includeDrafts: Boolean, now: Instant): Boolean
    fun weeklyBoard(domainId: String, bossPids: List<Int>, limit: Int, now: Instant): List<WeeklyStandingRow>
    fun rebuildProgression(domainId: String, uid: Long): RebuiltProgression
}

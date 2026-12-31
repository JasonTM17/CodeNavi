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

/** A12: Tutor authorization context resolved from real campaign progression and hint unlocks. */
data class TutorProgressionContext(
    val levelUnlocked: Boolean,
    val hintCapTier: Int,
)

/** One unlocked hint tier row (tier is the stored SMALLINT 1..5 encoding of nudge/diagram/solution). */
data class GameHintRow(
    val levelId: String,
    val tier: Int,
    val unlockedAt: Instant,
)

/** Best accepted-submission stars for one (uid, pid) inside the Vietnam ISO week window. */
data class WeeklyBestRow(
    val uid: Long,
    val pid: Int,
    val bestStars: Int,
)

interface GameApi {
    fun reserveRun(
        domainId: String,
        uid: Long,
        levelId: String,
        designDigest: String,
        dailyLimit: Int,
        now: Instant,
        recordId: UUID? = null,
    ): RunHoldRow
    fun commitRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, recordId: UUID, now: Instant)
    fun sweepAbandonedHolds(cutoff: Instant, limit: Int = 200): Int
    fun unlockHint(domainId: String, uid: Long, levelId: String, tier: Int, now: Instant): Boolean
    fun findSolutionHintLevelIds(domainId: String, uid: Long): Set<String>
    fun findSolutionHintLevelIdsBatch(domainId: String, uids: Collection<Long>): Map<Long, Set<String>> =
        uids.distinct().associateWith { findSolutionHintLevelIds(domainId, it) }

    /** Releases one in-flight budget holder (compensation when admission fails); settled units are never removed. */
    fun releaseRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, now: Instant): Boolean

    /** Number of distinct budget rows consumed on the given Vietnam day (settled and in-flight). */
    fun countRunsOnDay(domainId: String, uid: Long, dayKey: LocalDate): Int

    /** All hint unlocks for a learner, used to project effective stars without N+1 queries. */
    fun hintUnlocksFor(domainId: String, uid: Long): List<GameHintRow>
}

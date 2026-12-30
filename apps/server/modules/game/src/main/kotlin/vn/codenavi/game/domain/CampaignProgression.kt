package vn.codenavi.game.domain

import vn.codenavi.platform.domain.VietnamTime
import java.time.Instant
import java.time.temporal.IsoFields
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * Pure campaign progression policy mirroring the shared cross-stack golden vectors
 * (`packages/contracts/domain/golden-vectors-v1.json`, `progression` block): title ranks,
 * effective stars with the solution-hint cap, world unlock ratios, badges, map position and weekly board.
 * No Spring, SQL, JDBC or servlet types are referenced here.
 */
object CampaignProgression {
    data class TitleRank(val id: String, val minStars: Int)

    data class RankProgress(
        val rankId: String,
        val currentMinStars: Int,
        val nextRankId: String?,
        val nextRankMinStars: Int?,
        val starsToNextRank: Int,
    )

    data class WorldTotals(
        val earned: Int,
        val possible: Int,
        val cleared: Int,
        val levels: Int,
    )

    data class MapPosition(
        val levelId: String?,
        val worldId: String?,
        val chapterId: String?,
        val last: Boolean,
    )

    data class Badge(
        val kind: String,
        val worldId: String? = null,
        val topic: String? = null,
        val tier: String? = null,
    )

    data class WeeklyBestInput(val uid: Long, val pid: Int, val stars: Int)

    data class WeeklyEntry(
        val uid: Long,
        val points: Int,
        val clearedLevels: Int,
        val bossClears: Int,
        val rank: Int,
    )

    data class WeeklyBoard(
        val weekKey: String,
        val totalPlayers: Int,
        val entries: List<WeeklyEntry>,
        val viewer: WeeklyEntry?,
    )

    val HINT_TIERS: List<String> = listOf("nudge", "diagram", "solution")
    const val SOLUTION_TIER = "solution"
    const val SOLUTION_TIER_STAR_CAP = 1
    const val WORLD_UNLOCK_RATIO = 0.7
    const val WEEKLY_POINTS_PER_STAR = 1
    const val WEEKLY_POINTS_BOSS_BONUS = 2

    private val TITLE_RANKS = listOf(
        TitleRank("bronze", 0),
        TitleRank("silver", 20),
        TitleRank("gold", 45),
        TitleRank("platinum", 75),
        TitleRank("diamond", 110),
        TitleRank("master", 150),
        TitleRank("grandmaster", 185),
    )

    private val WORLD_BADGE_TIERS = listOf(
        "bronze" to 0.25,
        "silver" to 0.5,
        "gold" to 0.75,
        "legend" to 0.9,
    )

    fun hintTierInt(name: String): Int? = when (name) {
        "nudge" -> 1
        "diagram" -> 2
        "solution" -> 3
        else -> null
    }

    fun hintTierName(tier: Int): String? = when (tier) {
        1 -> "nudge"
        2 -> "diagram"
        in 3..5 -> "solution"
        else -> null
    }

    fun titleRankOf(totalStars: Int): TitleRank {
        var rank = TITLE_RANKS[0]
        for (candidate in TITLE_RANKS) if (totalStars >= candidate.minStars) rank = candidate
        return rank
    }

    fun rankProgressOf(totalStars: Int): RankProgress {
        val stars = if (totalStars > 0) totalStars else 0
        val rank = titleRankOf(stars)
        val index = TITLE_RANKS.indexOfFirst { it.id == rank.id }
        val next = TITLE_RANKS.getOrNull(index + 1)
        return RankProgress(
            rankId = rank.id,
            currentMinStars = rank.minStars,
            nextRankId = next?.id,
            nextRankMinStars = next?.minStars,
            starsToNextRank = if (next != null) max(0, next.minStars - stars) else 0,
        )
    }

    fun effectiveStars(cap: Int, engineStars: Int, solutionUnlocked: Boolean): Int {
        val stars = max(0, min(3, engineStars))
        return if (solutionUnlocked) min(stars, cap) else stars
    }

    fun solutionHintStarCapOf(manifest: CampaignManifest): Int {
        val cap = manifest.rules.solutionHintStarCap
        return if (cap in 0..3) cap else SOLUTION_TIER_STAR_CAP
    }

    fun dailyRunQuotaOf(manifest: CampaignManifest): Int {
        val quota = manifest.rules.dailyRunQuota
        return if (quota >= 1) quota else 100
    }

    fun worldUnlockRatioOf(manifest: CampaignManifest): Double {
        val ratio = manifest.rules.worldUnlockStarRatio
        return if (ratio > 0.0 && ratio <= 1.0) ratio else WORLD_UNLOCK_RATIO
    }

    fun weekKeyOf(now: Instant): String {
        val date = VietnamTime.dayKeyOf(now)
        val year = date.get(IsoFields.WEEK_BASED_YEAR)
        val week = date.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)
        return "%d-W%02d".format(year, week)
    }

    fun worldTotals(manifest: CampaignManifest, effectiveByLevel: Map<String, Int>): Map<String, WorldTotals> {
        val totals = linkedMapOf<String, WorldTotals>()
        for (level in manifest.levels) {
            val current = totals[level.worldId] ?: WorldTotals(0, 0, 0, 0)
            val awarded = effectiveByLevel[level.levelId] ?: 0
            totals[level.worldId] = WorldTotals(
                earned = current.earned + awarded,
                possible = current.possible + 3,
                cleared = current.cleared + if (awarded > 0) 1 else 0,
                levels = current.levels + 1,
            )
        }
        return totals
    }

    fun worldUnlocked(manifest: CampaignManifest, effectiveByLevel: Map<String, Int>, worldId: String): Boolean {
        val index = manifest.worlds.indexOfFirst { it.id == worldId }
        if (index <= 0) return true
        val target = manifest.worlds[index]
        val totals = worldTotals(manifest, effectiveByLevel)
        var earned = 0
        var possible = 0
        for (prior in manifest.worlds.subList(0, index)) {
            if (target.pillar != null && prior.pillar != null && prior.pillar != target.pillar) continue
            earned += totals[prior.id]?.earned ?: 0
            possible += prior.maxStars.takeIf { it > 0 } ?: totals[prior.id]?.possible ?: 0
        }
        if (possible == 0) return true
        return earned >= ceil(possible * worldUnlockRatioOf(manifest))
    }

    /**
     * A world opens once the threshold is met and never re-locks. Because a solution hint is the only
     * thing that can reduce effective stars, checking both the capped and uncapped projections keeps
     * every previously unlocked world open.
     */
    fun unlockedWorldIds(
        manifest: CampaignManifest,
        effectiveByLevel: Map<String, Int>,
        uncappedByLevel: Map<String, Int>,
    ): Set<String> {
        val unlocked = linkedSetOf<String>()
        for (world in manifest.worlds) {
            if (worldUnlocked(manifest, effectiveByLevel, world.id) || worldUnlocked(manifest, uncappedByLevel, world.id)) {
                unlocked.add(world.id)
            }
        }
        return unlocked
    }

    fun mapPosition(manifest: CampaignManifest, clearedLevelIds: Set<String>): MapPosition {
        for (level in manifest.levels) {
            if (level.levelId !in clearedLevelIds) {
                return MapPosition(level.levelId, level.worldId, level.chapterId, last = false)
            }
        }
        val last = manifest.levels.lastOrNull()
        return MapPosition(levelId = last?.levelId, worldId = null, chapterId = null, last = true)
    }

    fun badgesOf(
        manifest: CampaignManifest,
        totals: Map<String, WorldTotals>,
        effectiveByLevel: Map<String, Int>,
    ): List<Badge> {
        val badges = mutableListOf<Badge>()
        val bossClearedWorlds = linkedSetOf<String>()
        for (world in manifest.worlds) {
            val earned = totals[world.id]?.earned ?: 0
            val max = if (world.maxStars > 0) world.maxStars else totals[world.id]?.possible ?: 0
            if (max > 0) {
                for ((tier, ratio) in WORLD_BADGE_TIERS) {
                    if (earned >= ceil(max * ratio)) {
                        badges.add(Badge(kind = "world", worldId = world.id, tier = tier))
                    }
                }
            }
            val bosses = manifest.levels.filter { it.worldId == world.id && it.isBoss }
            if (bosses.isNotEmpty() && bosses.all { (effectiveByLevel[it.levelId] ?: 0) > 0 }) {
                bossClearedWorlds.add(world.id)
            }
        }
        for (worldId in bossClearedWorlds) {
            badges.add(Badge(kind = "boss", worldId = worldId))
        }
        val topicCounts = linkedMapOf<String, Int>()
        for (level in manifest.levels) {
            val awarded = effectiveByLevel[level.levelId] ?: 0
            if (awarded <= 0) continue
            for (topic in level.topics.distinct()) {
                if (topic.isNotEmpty()) topicCounts[topic] = (topicCounts[topic] ?: 0) + 1
            }
        }
        for ((topic, count) in topicCounts) {
            if (count >= 5) {
                badges.add(Badge(kind = "topic", topic = topic, tier = if (count >= 15) "gold" else "bronze"))
            }
        }
        return badges
    }

    fun weeklyBoardOf(
        manifest: CampaignManifest,
        rows: List<WeeklyBestInput>,
        weekKey: String,
        limit: Int,
        viewerUid: Long?,
    ): WeeklyBoard {
        val campaignPids = manifest.levels.mapNotNull { it.levelId.toIntOrNull() }.toSet()
        val bossPids = manifest.levels.filter { it.isBoss }.mapNotNull { it.levelId.toIntOrNull() }.toSet()
        val bestByUid = linkedMapOf<Long, MutableMap<Int, Int>>()
        for (row in rows) {
            if (row.pid !in campaignPids || row.stars <= 0) continue
            val perLevel = bestByUid.getOrPut(row.uid) { linkedMapOf() }
            val previous = perLevel[row.pid] ?: 0
            if (row.stars > previous) perLevel[row.pid] = row.stars
        }
        data class Scored(val uid: Long, val points: Int, val clearedLevels: Int, val bossClears: Int)
        val scored = bestByUid.mapNotNull { (uid, levels) ->
            var points = 0
            var bossClears = 0
            for ((pid, stars) in levels) {
                val isBoss = pid in bossPids
                points += stars * WEEKLY_POINTS_PER_STAR + if (isBoss) WEEKLY_POINTS_BOSS_BONUS else 0
                if (isBoss) bossClears += 1
            }
            if (points <= 0) null else Scored(uid, points, levels.size, bossClears)
        }.sortedWith(compareByDescending<Scored> { it.points }.thenBy { it.uid })

        val ranked = ArrayList<WeeklyEntry>(scored.size)
        var previousPoints = Int.MIN_VALUE
        var previousRank = 0
        for ((index, entry) in scored.withIndex()) {
            val rank = if (index > 0 && entry.points == previousPoints) previousRank else index + 1
            previousPoints = entry.points
            previousRank = rank
            ranked.add(WeeklyEntry(entry.uid, entry.points, entry.clearedLevels, entry.bossClears, rank))
        }
        val safeLimit = limit.coerceIn(1, 1000)
        val viewer = if (viewerUid == null) null else ranked.firstOrNull { it.uid == viewerUid }
        return WeeklyBoard(
            weekKey = weekKey,
            totalPlayers = ranked.size,
            entries = ranked.take(safeLimit),
            viewer = viewer,
        )
    }
}

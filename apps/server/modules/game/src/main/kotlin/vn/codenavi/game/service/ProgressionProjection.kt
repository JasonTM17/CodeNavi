package vn.codenavi.game.service

import vn.codenavi.game.api.GameApi
import vn.codenavi.game.api.GameHintRow
import vn.codenavi.game.api.RebuiltProgression
import vn.codenavi.game.domain.CampaignLevel
import vn.codenavi.game.domain.CampaignManifest
import vn.codenavi.game.domain.CampaignProgression
import vn.codenavi.game.dto.GameLevelDto
import vn.codenavi.game.dto.GameMapPositionDto
import vn.codenavi.game.dto.GameWorldDto
import vn.codenavi.submission.api.GameRecordReadPort
import vn.codenavi.submission.api.ProblemBestStars

/** Per-learner campaign projection: effective/engine stars, hint tiers, world totals and unlocks. */
internal data class ProgressionSnapshot(
    val hintRows: List<GameHintRow>,
    val effectiveByLevel: Map<String, Int>,
    val hintTiersByLevel: Map<String, List<String>>,
    val engineByLevel: Map<String, Int>,
    val totals: Map<String, CampaignProgression.WorldTotals>,
    val unlocked: Set<String>,
    val clearedLevels: Set<String>,
)

/** LBUG-05: both projections of the same one-pass read. */
internal data class ProgressionPass(
    val snapshot: ProgressionSnapshot,
    val rebuilt: RebuiltProgression,
)

/**
 * LBUG-05: the campaign snapshot and the pillar/total progression are two views of the same
 * learner state. Reading them separately cost four port reads per profile request
 * (`bestStarsByProblem` + `hintUnlocksFor` + `bestStarsByPillarAndProblem` +
 * `findSolutionHintLevelIds`); [pass] derives both from one best-stars read and one hint read
 * while keeping each projection's exact semantics.
 */
internal class ProgressionProjection(
    private val gameApi: GameApi,
    private val gameRecordReadPort: GameRecordReadPort,
) {
    fun pass(domainId: String, uid: Long, manifest: CampaignManifest): ProgressionPass {
        val rows = gameRecordReadPort.bestStarsByPillarAndProblem(domainId, uid)
        val hintRows = gameApi.hintUnlocksFor(domainId, uid)
        // `bestStarsByProblem` aggregated `MAX(stars) GROUP BY pid`; rows are keyed (pillar, pid),
        // so the per-pid maximum is rebuilt here without a second read.
        val bestByPid = linkedMapOf<Int, Int>()
        for (row in rows) {
            val previous = bestByPid[row.pid]
            bestByPid[row.pid] = if (previous == null || row.bestStars > previous) row.bestStars else previous
        }
        return ProgressionPass(
            snapshot = snapshotFrom(manifest, hintRows, bestByPid),
            rebuilt = rebuildFrom(rows, solutionHintLevelIds(hintRows), manifest, domainId, uid),
        )
    }

    fun snapshot(domainId: String, uid: Long, manifest: CampaignManifest): ProgressionSnapshot =
        snapshotFrom(
            manifest = manifest,
            hintRows = gameApi.hintUnlocksFor(domainId, uid),
            bestByPid = gameRecordReadPort.bestStarsByProblem(domainId, uid),
        )

    fun rebuild(domainId: String, uid: Long, manifest: CampaignManifest): RebuiltProgression =
        rebuildFrom(
            rows = gameRecordReadPort.bestStarsByPillarAndProblem(domainId, uid),
            solutionHintLevels = gameApi.findSolutionHintLevelIds(domainId, uid),
            manifest = manifest,
            domainId = domainId,
            uid = uid,
        )

    fun empty(manifest: CampaignManifest): ProgressionSnapshot {
        val effective = manifest.levels.associate { it.levelId to 0 }
        return ProgressionSnapshot(
            hintRows = emptyList(),
            effectiveByLevel = effective,
            hintTiersByLevel = manifest.levels.associate { it.levelId to emptyList() },
            engineByLevel = effective,
            totals = CampaignProgression.worldTotals(manifest, effective),
            unlocked = CampaignProgression.unlockedWorldIds(manifest, effective, effective),
            clearedLevels = emptySet(),
        )
    }

    fun hintRowsFor(rows: List<GameHintRow>, levelId: String): List<GameHintRow> {
        val alias = "lvl-$levelId"
        return rows.filter { it.levelId == levelId || it.levelId == alias }
    }

    private fun snapshotFrom(
        manifest: CampaignManifest,
        hintRows: List<GameHintRow>,
        bestByPid: Map<Int, Int>,
    ): ProgressionSnapshot {
        val cap = CampaignProgression.solutionHintStarCapOf(manifest)
        val effective = linkedMapOf<String, Int>()
        val engine = linkedMapOf<String, Int>()
        val tiersByLevel = linkedMapOf<String, List<String>>()
        for (level in manifest.levels) {
            val pid = level.levelId.toIntOrNull()
            val rawStars = if (pid != null) bestByPid[pid] ?: 0 else 0
            val engineStars = rawStars.coerceIn(0, 3)
            val rows = hintRowsFor(hintRows, level.levelId)
            val solutionUnlocked = rows.any { it.tier >= SOLUTION_HINT_TIER }
            val tierNames = rows.mapNotNull { CampaignProgression.hintTierName(it.tier) }
                .distinct()
                .sortedBy { CampaignProgression.HINT_TIERS.indexOf(it) }
            tiersByLevel[level.levelId] = tierNames
            engine[level.levelId] = engineStars
            effective[level.levelId] = CampaignProgression.effectiveStars(cap, engineStars, solutionUnlocked)
        }
        val totals = CampaignProgression.worldTotals(manifest, effective)
        return ProgressionSnapshot(
            hintRows = hintRows,
            effectiveByLevel = effective,
            hintTiersByLevel = tiersByLevel,
            engineByLevel = engine,
            totals = totals,
            unlocked = CampaignProgression.unlockedWorldIds(manifest, effective, engine),
            clearedLevels = effective.filterValues { it > 0 }.keys,
        )
    }

    /** Same predicate as `GameApi.findSolutionHintLevelIds` (`tier >= 3`), derived from the read rows. */
    private fun solutionHintLevelIds(hintRows: List<GameHintRow>): Set<String> {
        val out = linkedSetOf<String>()
        for (row in hintRows) if (row.tier >= SOLUTION_HINT_TIER) out += row.levelId
        return out
    }

    private fun rebuildFrom(
        rows: List<ProblemBestStars>,
        solutionHintLevels: Set<String>,
        manifest: CampaignManifest,
        domainId: String,
        uid: Long,
    ): RebuiltProgression {
        val cap = CampaignProgression.solutionHintStarCapOf(manifest)
        val starsByPillar = linkedMapOf<String, Int>()
        val clearedByPillar = linkedMapOf<String, MutableSet<Int>>()
        var totalStars = 0
        for (row in rows) {
            val solutionUnlocked = row.pid.toString() in solutionHintLevels || "lvl-${row.pid}" in solutionHintLevels
            val effective = CampaignProgression.effectiveStars(cap, row.bestStars, solutionUnlocked)
            starsByPillar[row.pillar] = (starsByPillar[row.pillar] ?: 0) + effective
            clearedByPillar.getOrPut(row.pillar) { linkedSetOf() }.add(row.pid)
            totalStars += effective
        }
        return RebuiltProgression(
            domainId = domainId,
            uid = uid,
            totalStars = totalStars,
            starsByPillar = starsByPillar,
            clearedByPillar = clearedByPillar,
        )
    }

    private companion object {
        /** `GameApi.findSolutionHintLevelIds` stores the solution tier as SMALLINT >= 3. */
        const val SOLUTION_HINT_TIER = 3
    }
}

internal fun worldDtos(manifest: CampaignManifest, snapshot: ProgressionSnapshot): List<GameWorldDto> =
    manifest.worlds.map { world ->
        val totals = snapshot.totals[world.id]
        GameWorldDto(
            id = world.id,
            title = world.title,
            pillar = world.pillar,
            maxStars = world.maxStars,
            earned = totals?.earned ?: 0,
            cleared = totals?.cleared ?: 0,
            levels = totals?.levels ?: 0,
            unlocked = world.id in snapshot.unlocked,
        )
    }

internal fun toLevelDto(level: CampaignLevel, snapshot: ProgressionSnapshot): GameLevelDto = GameLevelDto(
    levelId = level.levelId,
    worldId = level.worldId,
    chapterId = level.chapterId,
    isBoss = level.isBoss,
    pillar = level.pillar,
    title = level.title,
    difficulty = level.difficulty,
    topics = level.topics,
    hintTiers = snapshot.hintTiersByLevel[level.levelId] ?: emptyList(),
    engineStars = snapshot.engineByLevel[level.levelId] ?: 0,
    worldUnlocked = level.worldId in snapshot.unlocked,
    stars = snapshot.effectiveByLevel[level.levelId] ?: 0,
)

internal fun toPositionDto(position: CampaignProgression.MapPosition): GameMapPositionDto = GameMapPositionDto(
    levelId = position.levelId,
    worldId = position.worldId,
    chapterId = position.chapterId,
    last = position.last,
)

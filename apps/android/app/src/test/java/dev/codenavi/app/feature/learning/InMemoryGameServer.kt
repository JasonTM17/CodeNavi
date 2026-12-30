package dev.codenavi.app.feature.learning

/**
 * Test-only in-memory [GameServer] with a replay-safe derived projection (distinct IDs, no double
 * reward). Production wiring uses a canonical HTTP adapter instead (Phase 6 ARCH-07).
 */
class InMemoryGameServer(private val catalog: CampaignCatalog) : GameServer {
    private val completionsById: LinkedHashMap<String, CompletionRecord> = linkedMapOf()
    private var version: Long = 1L
    private var lastPositionLevelId: String = catalog.targetLevelFor(GameSubject.ALGORITHM).levelId

    override fun submitCompletion(record: CompletionRecord) {
        val beforeSignature = projectionSignature()
        val prior = completionsById[record.completionId]
        if (prior == null) {
            completionsById[record.completionId] = record
            lastPositionLevelId = record.levelId
        }
        if (projectionSignature() != beforeSignature) version += 1L
    }

    override fun recordHintOpened(levelId: String, tier: String) {
        val beforeSignature = projectionSignature()
        val key = "hint:$levelId:$tier"
        val existing = completionsById[key]
        if (existing == null) {
            completionsById[key] = CompletionRecord(
                completionId = key,
                levelId = levelId,
                stars = 0,
                hintTiers = listOf(tier),
                rewardId = "hint-only-$levelId-$tier",
            )
        }
        if (projectionSignature() != beforeSignature) version += 1L
    }

    private fun nonHintRecords(): List<CompletionRecord> = completionsById.values.filter { !it.completionId.startsWith("hint:") }

    private fun projectionSignature(): String {
        val levels = nonHintRecords().map { it.levelId }.distinct().sorted()
        val hints = completionsById.values.filter { it.completionId.startsWith("hint:") }
            .map { "${it.levelId}:${it.hintTiers.sorted().joinToString(",")}" }.sorted()
        val stars = nonHintRecords().groupBy { it.levelId }.mapValues { (_, list) -> list.maxOf { it.stars } }.toSortedMap()
        return "$version|$levels|$hints|$stars"
    }

    override fun projection(): GameServerProjection {
        val completions = nonHintRecords()
        val completedLevels = completions.map { it.levelId }.distinct()
        val bestStars = completions.groupBy { it.levelId }
            .mapValues { (_, list) -> list.maxOf { catalog.effectiveStars(it.stars, it.hintTiers) } }
        val hintsByLevel = mutableMapOf<String, MutableList<String>>()
        for (rec in completionsById.values) {
            for (tier in rec.hintTiers) {
                val list = hintsByLevel.getOrPut(rec.levelId) { mutableListOf() }
                if (tier !in list) list.add(tier)
            }
        }
        val rewardIds = completions.map { it.rewardId }.toSet()
        val totalStars = bestStars.values.sum()
        val badges = completedLevels.sorted().map { "badge-clear-$it" }
        return GameServerProjection(
            version = version,
            completedLevelIds = completedLevels,
            completionIds = completions.map { it.completionId }.toSet(),
            rewardIds = rewardIds,
            bestStarsByLevel = bestStars,
            hintTiersByLevel = hintsByLevel.mapValues { it.value.toList() },
            badges = badges,
            rankProgressStars = totalStars,
            positionLevelId = lastPositionLevelId,
        )
    }

    /** Endpoint-equivalent projections for lobby map, profile and weekly sync. */
    override fun getMap(): Map<String, Any> = mapOf(
        "levels" to catalog.levels.map { level ->
            mapOf(
                "levelId" to level.levelId,
                "pillar" to level.pillar,
                "worldId" to level.worldId,
                "worldUnlocked" to catalog.isWorldUnlocked(
                    level.worldId,
                    projection().bestStarsByLevel,
                    projection().hintTiersByLevel,
                    catalog.initialWorldUnlocks(),
                ),
            )
        },
    )

    override fun getProfile(): Map<String, Any?> {
        val p = projection()
        return mapOf(
            "badges" to p.badges,
            "rankProgress" to mapOf("stars" to p.rankProgressStars, "rankId" to "bronze"),
            "position" to mapOf("levelId" to p.positionLevelId),
            "totalStars" to p.rankProgressStars,
        )
    }

    override fun getWeekly(): Map<String, Any> = mapOf(
        "totalStarsEarned" to projection().rankProgressStars,
        "entries" to emptyList<Map<String, Any>>(),
    )
}

package vn.codenavi.game.domain

data class CampaignRules(
    val worldUnlockStarRatio: Double = 0.7,
    val dailyRunQuota: Int = 100,
    val solutionHintStarCap: Int = 1,
    val timezone: String = "Asia/Ho_Chi_Minh",
)

data class CampaignWorld(
    val id: String,
    val pillar: String?,
    val title: String,
    val maxStars: Int,
)

data class CampaignLevel(
    val levelId: String,
    val worldId: String,
    val chapterId: String,
    val isBoss: Boolean,
    val pillar: String,
    val title: String?,
    val difficulty: String?,
    val topics: List<String>,
)

data class CampaignManifest(
    val rules: CampaignRules = CampaignRules(),
    val worlds: List<CampaignWorld> = emptyList(),
    val levels: List<CampaignLevel> = emptyList(),
)

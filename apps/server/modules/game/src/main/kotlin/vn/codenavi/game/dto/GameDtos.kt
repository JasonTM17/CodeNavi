package vn.codenavi.game.dto

import com.fasterxml.jackson.annotation.JsonAnySetter
import com.fasterxml.jackson.annotation.JsonIgnore
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/**
 * Canonical Node GameRunRequest fields (levelId, topology, revisionId, runtimeId, idempotencyKey)
 * plus the compact Spring alias (problemId, designDigest). Unknown fields are captured so the
 * service can reject them with UNEXPECTED_FIELD instead of silently ignoring them.
 */
class GameRunRequest(
    val levelId: Int? = null,
    val problemId: Int? = null,
    val topology: String? = null,
    val designDigest: String? = null,
    val revisionId: String? = null,
    val runtimeId: String? = null,
    val idempotencyKey: String? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

class GameHintRequest(
    val levelId: Int? = null,
    val problemId: Int? = null,
    val tier: String? = null,
) {
    @get:JsonIgnore
    val unexpectedFields: MutableSet<String> = linkedSetOf()

    @JsonAnySetter
    fun captureUnexpectedField(name: String, value: Any?) {
        if (name.isNotBlank()) unexpectedFields.add(name)
    }
}

data class GameQuotaDto(
    val counted: Boolean,
    val runsUsed: Int,
    val limit: Int,
)

data class GameRunResponse(
    val recordId: UUID,
    val pid: Int,
    val purpose: String = "submit",
    val generation: Int,
    val lifecycle: String,
    val replayed: Boolean,
    val levelId: String,
    val designDigest: String,
    val dayKey: String,
    val quota: GameQuotaDto,
)

data class GameHintResponse(
    val opened: Boolean,
    val tiers: List<String>,
    val capped: Boolean,
    val levelId: String,
    val stars: Int,
    val totalStars: Int,
)

data class GameRankProgressDto(
    val rankId: String,
    val currentMinStars: Int,
    val nextRankId: String?,
    val nextRankMinStars: Int?,
    val starsToNextRank: Int,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class GameMapPositionDto(
    val levelId: String?,
    val worldId: String?,
    val chapterId: String?,
    val last: Boolean,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class GameBadgeDto(
    val kind: String,
    val worldId: String? = null,
    val topic: String? = null,
    val tier: String? = null,
)

data class GameWorldDto(
    val id: String,
    val title: String,
    val pillar: String?,
    val maxStars: Int,
    val earned: Int,
    val cleared: Int,
    val levels: Int,
    val unlocked: Boolean,
)

data class GameLevelDto(
    val levelId: String,
    val worldId: String,
    val chapterId: String,
    val isBoss: Boolean,
    val pillar: String,
    val title: String?,
    val difficulty: String?,
    val topics: List<String>,
    val hintTiers: List<String>,
    val engineStars: Int,
    val worldUnlocked: Boolean,
    val stars: Int,
)

data class GameMapResponse(
    val rank: String,
    val totalStars: Int,
    val position: GameMapPositionDto,
    val worlds: List<GameWorldDto>,
    val levels: List<GameLevelDto>,
)

data class GameProfileResponse(
    val signedIn: Boolean = true,
    val uid: Long,
    val totalStars: Int,
    val starsByPillar: Map<String, Int>,
    val clearedByPillar: Map<String, List<Int>>,
    val rank: String,
    val rankProgress: GameRankProgressDto,
    val position: GameMapPositionDto,
    val weekKey: String,
    val badges: List<GameBadgeDto>,
    val runsUsed: Int,
    val runLimit: Int,
    val worlds: List<GameWorldDto>,
)

data class GameWeekWindowDto(
    val start: Instant,
    val end: Instant,
)

data class GameWeeklyEntryDto(
    val uid: Long,
    val displayName: String?,
    val points: Int,
    val clearedLevels: Int,
    val bossClears: Int,
    val rank: Int,
    val isMe: Boolean,
)

data class GameWeeklyResponse(
    val weekKey: String,
    val window: GameWeekWindowDto,
    val totalPlayers: Int,
    val entries: List<GameWeeklyEntryDto>,
    val viewer: GameWeeklyEntryDto?,
)

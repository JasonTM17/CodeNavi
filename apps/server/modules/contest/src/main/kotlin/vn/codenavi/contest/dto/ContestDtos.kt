package vn.codenavi.contest.dto

import com.fasterxml.jackson.annotation.JsonInclude
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ContestResponse(
    val contestId: UUID,
    val slug: String,
    val title: String,
    val description: String,
    val problemIds: List<Int>,
    val startAt: String,
    val endAt: String,
    val freezeAt: String? = null,
    val penaltyMinutes: Int,
    val scoring: String = "acm",
    val status: String,
    val state: String,
    val phase: String,
    val serverNow: String,
    val participantCount: Int = 0,
    val registered: Boolean = false,
    val canManage: Boolean = false,
    val createdAt: Instant,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ContestListResponse(
    val items: List<ContestResponse>,
    val total: Int,
    val page: Int? = null,
    val limit: Int? = null,
    val hasMore: Boolean? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class RegisterResponse(
    val contestId: UUID,
    val registered: Boolean,
    val joinedAt: String,
    val participantCount: Int,
    val serverNow: String,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ArchiveContestResponse(
    val contestId: UUID,
    val status: String,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ScoreboardRowDto(
    val rank: Int,
    val uid: Long,
    val solved: Int,
    val solvedCount: Int,
    val penaltyMinutes: Long,
    val penaltySec: Long,
    val totalScore: BigDecimal,
    val attempts: Int? = null,
    val lastAcceptedAt: String? = null,
    val problems: Map<String, Any?>? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ScoreboardProjectionDto(
    val mode: String,
    val source: String,
    val replaySafe: Boolean,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ScoreboardResponse(
    val contestId: UUID,
    val scoring: String = "acm",
    val generatedAt: String,
    val serverNow: String,
    val frozen: Boolean,
    val cutoffAt: String,
    val participantCount: Int,
    val total: Int,
    val rows: List<ScoreboardRowDto>,
    val page: Int? = null,
    val limit: Int? = null,
    val hasMore: Boolean? = null,
    val freezeVersion: String,
    val projection: ScoreboardProjectionDto,
)

data class ScoreboardHttpResult(
    val body: ScoreboardResponse,
    val etag: String,
    val cacheControl: String,
)

data class RebuildStandingsResponse(
    val contestId: UUID,
    val publicFrozenCount: Int,
    val staffLiveCount: Int,
    val publicFrozenEpoch: Long,
    val staffLiveEpoch: Long,
    val rebuiltAt: String,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ClarificationDto(
    val id: UUID,
    val contestId: UUID,
    val uid: Long,
    val kind: String,
    val body: String,
    val visibility: String,
    val answer: String? = null,
    val createdAt: String,
    val answeredAt: String? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ClarificationListResponse(
    val items: List<ClarificationDto>,
    val canManage: Boolean,
    val canAsk: Boolean,
)

data class ContestInput(
    val title: String,
    val description: String,
    val problemIds: List<Int>,
    val startAt: Instant,
    val freezeAt: Instant?,
    val endAt: Instant,
    val penaltyMinutes: Int,
    val scoring: String = "acm",
)

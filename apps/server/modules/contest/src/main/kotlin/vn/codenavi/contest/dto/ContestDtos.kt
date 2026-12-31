package vn.codenavi.contest.dto

import com.fasterxml.jackson.annotation.JsonInclude
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ContestProblemDto(
    val problemId: Int,
    val title: String,
    val available: Boolean,
)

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
    /**
     * A13: hydrated `{problemId,title,available}` list for single-contest reads. Additive: list
     * responses keep sending `problemIds` only and omit this field, so older clients never see an
     * unexpected shape and newer clients no longer crash on `detail.problems.map(...)`.
     */
    val problems: List<ContestProblemDto>? = null,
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
    /**
     * A13: the exact number of finished contest submit records the projection was built from.
     * Additive and omitted when the implementation cannot count them, so clients render the
     * "recomputed from N submissions" footnote from the same payload as the rows.
     */
    val authoritativeRecords: Int? = null,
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
    /**
     * A13: staff attribution. `answeredBy` is the resolved display name when the identity port
     * knows it, `answeredByUid` is the raw staff uid. Both are additive and omitted for
     * unanswered clarifications, so older clients keep rendering exactly as before.
     */
    val answeredBy: String? = null,
    val answeredByUid: Long? = null,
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

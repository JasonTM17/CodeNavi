package vn.codenavi.leaderboard.dto

import java.time.Instant

data class LeaderboardProjectionDto(
    val authoritativeRecords: Int,
    val replaySafe: Boolean = true,
    val source: String = "finished-public-submit-records",
)

data class LeaderboardRowDto(
    val rank: Int,
    val uid: Long,
    val displayName: String?,
    val solved: Int,
    val submissions: Int,
    val accepted: Int,
    val acceptanceRate: Double,
    val lastActivityAt: Instant,
)

data class LeaderboardResponse(
    val generatedAt: Instant,
    val total: Int,
    val items: List<LeaderboardRowDto>,
    val projection: LeaderboardProjectionDto,
)

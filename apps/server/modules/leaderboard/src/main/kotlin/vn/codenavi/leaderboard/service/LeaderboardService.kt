package vn.codenavi.leaderboard.service

import org.springframework.stereotype.Service
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.domain.PracticeInput
import vn.codenavi.leaderboard.domain.PracticeLeaderboard
import vn.codenavi.leaderboard.dto.LeaderboardProjectionDto
import vn.codenavi.leaderboard.dto.LeaderboardResponse
import vn.codenavi.leaderboard.dto.LeaderboardRowDto
import java.time.Clock

@Service
class LeaderboardService(
    private val leaderboardApi: LeaderboardApi,
    private val clock: Clock,
) {
    fun practice(domainId: String, limitRaw: String?): LeaderboardResponse {
        val limit = PracticeLeaderboard.limitFrom(limitRaw)
        val records = leaderboardApi.listPracticeRecords(domainId)
        val inputs = records.map { PracticeInput(it.uid, it.pid, it.verdict, it.createdAt) }
        val names = leaderboardApi.profileDisplayNames(domainId, inputs.map { it.uid }.distinct())
        val now = clock.instant()
        val board = PracticeLeaderboard.compute(inputs, names, now)
        return LeaderboardResponse(
            generatedAt = board.generatedAt,
            total = board.rows.size,
            items = board.rows.take(limit).map { row ->
                LeaderboardRowDto(
                    rank = row.rank,
                    uid = row.uid,
                    displayName = row.displayName,
                    solved = row.solved,
                    submissions = row.submissions,
                    accepted = row.accepted,
                    acceptanceRate = row.acceptanceRate,
                    lastActivityAt = row.lastActivityAt,
                )
            },
            projection = LeaderboardProjectionDto(authoritativeRecords = records.size),
        )
    }
}

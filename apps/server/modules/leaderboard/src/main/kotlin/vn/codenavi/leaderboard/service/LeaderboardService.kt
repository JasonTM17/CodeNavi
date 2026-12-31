package vn.codenavi.leaderboard.service

import org.springframework.stereotype.Service
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeBoardSnapshot
import vn.codenavi.leaderboard.domain.PracticeInput
import vn.codenavi.leaderboard.domain.PracticeLeaderboard
import vn.codenavi.leaderboard.dto.LeaderboardProjectionDto
import vn.codenavi.leaderboard.dto.LeaderboardResponse
import vn.codenavi.leaderboard.dto.LeaderboardRowDto
import java.time.Clock
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

@Service
class LeaderboardService(
    private val leaderboardApi: LeaderboardApi,
    private val clock: Clock,
) {
    private data class CachedBoard(val snapshot: PracticeBoardSnapshot, val validUntil: Instant)

    // A14: a very short TTL keeps the public board from re-running the aggregate on every hit while
    // staying fresh enough for `generatedAt`. The cached value is at most MAX_LIMIT pre-aggregated
    // rows, never the raw history.
    private val cache = ConcurrentHashMap<String, CachedBoard>()

    fun practice(domainId: String, limitRaw: String?): LeaderboardResponse {
        val limit = PracticeLeaderboard.limitFrom(limitRaw)
        val now = clock.instant()
        val snapshot = cachedBoard(domainId, now)
        if (snapshot != null) return fromSnapshot(domainId, snapshot, limit, now)

        // Implementations without the bounded aggregate (test fakes, alternative ports) keep the
        // legacy reducer; production always takes the SQL path above.
        val records = leaderboardApi.listPracticeRecords(domainId)
        val inputs = records.map { PracticeInput(it.uid, it.pid, it.verdict, it.createdAt) }
        val names = leaderboardApi.profileDisplayNames(domainId, inputs.map { it.uid }.distinct())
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

    private fun cachedBoard(domainId: String, now: Instant): PracticeBoardSnapshot? {
        val cached = cache[domainId]
        if (cached != null && now.isBefore(cached.validUntil)) return cached.snapshot
        val fresh = leaderboardApi.practiceBoard(domainId, PracticeLeaderboard.MAX_LIMIT) ?: return null
        if (cache.size >= MAX_CACHED_DOMAINS) cache.clear()
        cache[domainId] = CachedBoard(fresh, now.plusSeconds(CACHE_TTL_SECONDS))
        return fresh
    }

    private fun fromSnapshot(
        domainId: String,
        snapshot: PracticeBoardSnapshot,
        limit: Int,
        now: Instant,
    ): LeaderboardResponse {
        val rows = snapshot.entries.take(limit)
        val names = leaderboardApi.profileDisplayNames(domainId, rows.map { it.uid })
        return LeaderboardResponse(
            generatedAt = now,
            total = snapshot.entries.size,
            items = rows.map { row ->
                LeaderboardRowDto(
                    rank = row.rank,
                    uid = row.uid,
                    displayName = names[row.uid]?.takeIf { it.isNotBlank() },
                    solved = row.solved,
                    submissions = row.submissions,
                    accepted = row.accepted,
                    acceptanceRate = row.acceptanceRate,
                    lastActivityAt = row.lastActivityAt,
                )
            },
            projection = LeaderboardProjectionDto(
                // Wire field is Int; clamp so an extreme history cannot wrap into a negative counter.
                authoritativeRecords = snapshot.authoritativeRecords
                    .coerceAtMost(Int.MAX_VALUE.toLong())
                    .toInt(),
            ),
        )
    }

    private companion object {
        const val CACHE_TTL_SECONDS = 15L
        const val MAX_CACHED_DOMAINS = 1024
    }
}

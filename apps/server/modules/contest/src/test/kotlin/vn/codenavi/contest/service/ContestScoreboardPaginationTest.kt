package vn.codenavi.contest.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.platform.domain.ValidationError
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/**
 * A23 regression: the public scoreboard used to fetch exactly 500 standings rows and report the
 * fetched size as the participant count, so row 501+ could never be served and `hasMore` lied.
 * The read window is now derived from the requested page and the participant count comes from a
 * SQL COUNT, with a documented hard ceiling that fails loudly instead of truncating silently.
 */
class ContestScoreboardPaginationTest {

    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val contestId: UUID = UUID.fromString("018f6f3a-0000-7000-8000-000000000001")
    private val totalStandings = 600

    private fun row(index: Int) = StandingRow(
        uid = index.toLong(),
        solvedCount = 1,
        totalScore = BigDecimal.ONE,
        penaltySec = index.toLong(),
        viewScope = "staff_live",
        lastAcAt = null,
        detail = emptyMap(),
    )

    private fun contest() = ContestRecord(
        id = contestId,
        domainId = "default",
        slug = "round-big",
        title = "Round Big",
        status = "public",
        startAt = now.minusSeconds(3600),
        freezeAt = null,
        endAt = now.plusSeconds(3600),
        description = "",
        problemIds = listOf(1),
        penaltyMinutes = 20,
        createdByUid = 1L,
        createdAt = now.minusSeconds(7200),
        updatedAt = now,
    )

    private fun service(limitRespecting: Boolean = true): ContestScoreboardService {
        val contestApi = object : ContestApi {
            override fun createContest(
                domainId: String,
                slug: String,
                title: String,
                startAt: Instant,
                freezeAt: Instant?,
                endAt: Instant,
                now: Instant,
            ): UUID = error("unused")

            override fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean = true

            override fun findContest(domainId: String, contestId: UUID): ContestRecord? =
                contest().takeIf { it.id == contestId }
        }
        val leaderboardApi = object : LeaderboardApi {
            override fun upsertStanding(
                domainId: String,
                contestId: UUID,
                viewScope: String,
                uid: Long,
                solvedCount: Int,
                totalScore: BigDecimal,
                penaltySec: Long,
                lastAcAt: Instant?,
                epoch: Long,
                now: Instant,
            ) = Unit

            override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> =
                (1..totalStandings).map { row(it) }.let { if (!limitRespecting) it else it.take(limit) }

            override fun getStandings(
                domainId: String,
                contestId: UUID,
                viewScope: String,
                limit: Int,
                scoringMode: String,
            ): List<StandingRow> = getStandings(domainId, contestId, viewScope, limit)

            override fun contestStandingCount(domainId: String, contestId: UUID, viewScope: String): Long =
                totalStandings.toLong()

            override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> = emptyList()

            override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
        }
        val auditPort = object : AuditPort {
            override fun append(command: AuditEntryCommand, now: Instant): AuditEventView = AuditEventView(
                id = UUID.randomUUID(),
                domainId = command.domainId,
                actorUid = command.actorUid,
                actorRole = command.actorRole,
                action = command.action,
                targetType = command.targetType,
                targetId = command.targetId,
                requestId = command.requestId,
                reason = command.reason,
                prevHash = null,
                entryHash = "0".repeat(64),
                createdAt = now,
            )

            override fun listRecent(domainId: String, limit: Int): List<AuditEventView> = emptyList()
        }
        val port = object : vn.codenavi.leaderboard.api.ContestStandingsPort {
            override fun project(
                request: vn.codenavi.leaderboard.api.ContestProjectionRequest,
                registrations: List<vn.codenavi.leaderboard.api.ContestRegistrationEntry>,
                records: List<vn.codenavi.leaderboard.api.ContestRecordEntry>,
                cutoffAt: Instant,
            ) = emptyList<vn.codenavi.leaderboard.api.ProjectedStandingEntry>()
        }
        return ContestScoreboardService(contestApi, leaderboardApi, port, auditPort, clock)
    }

    @Test
    fun `page six reaches rows past the old 500 row cap`() {
        val response = service().scoreboard(null, contestId.toString(), null, "6", "100")
        assertThat(response.rows).hasSize(100)
        assertThat(response.rows.first().uid).isEqualTo(501L)
        assertThat(response.rows.last().uid).isEqualTo(600L)
        // 600 of 600 rows consumed: the last page, so no page follows.
        assertThat(response.hasMore).isFalse()
    }

    @Test
    fun `an earlier page still reports that more rows follow`() {
        val response = service().scoreboard(null, contestId.toString(), null, "5", "100")
        assertThat(response.rows.first().uid).isEqualTo(401L)
        assertThat(response.rows.last().uid).isEqualTo(500L)
        assertThat(response.hasMore).isTrue()
    }

    @Test
    fun `participant count is the standing count, not the truncated window`() {
        val response = service().scoreboard(null, contestId.toString(), null, null, null)
        assertThat(response.rows).hasSize(500)
        assertThat(response.total).isEqualTo(totalStandings)
        assertThat(response.participantCount).isEqualTo(totalStandings)
    }

    @Test
    fun `a page at or beyond the hard ceiling is refused instead of answered with a lie`() {
        assertThatThrownBy { service().scoreboard(null, contestId.toString(), null, "51", "100") }
            .isInstanceOf(ValidationError::class.java)
            .hasMessageContaining("PAGE_OUT_OF_RANGE")
    }

    @Test
    fun `a huge page number cannot overflow into the first page`() {
        assertThatThrownBy { service().scoreboard(null, contestId.toString(), null, "999999999", "100") }
            .isInstanceOf(ValidationError::class.java)
            .hasMessageContaining("PAGE_OUT_OF_RANGE")
    }
}

package vn.codenavi.contest.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.leaderboard.api.ContestProjectionRequest
import vn.codenavi.leaderboard.api.ContestRecordEntry
import vn.codenavi.leaderboard.api.ContestRegistrationEntry
import vn.codenavi.leaderboard.api.ContestStandingsPort
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class ContestServiceTest {
    private val now = Instant.parse("2027-01-04T10:00:00Z")
    private val draftId = UUID.fromString("01943000-0000-7000-8000-0000000000d1")
    private val draft = ContestRecord(
        id = draftId,
        domainId = "default",
        slug = "draft-round",
        title = "Draft Round",
        status = "draft",
        startAt = now.plusSeconds(3600),
        freezeAt = null,
        endAt = now.plusSeconds(7200),
        description = "",
        problemIds = listOf(1),
        penaltyMinutes = 20,
        createdByUid = 42L,
        createdAt = now,
        updatedAt = now,
    )

    private val contestApi = object : ContestApi {
        override fun createContest(domainId: String, slug: String, title: String, startAt: Instant, freezeAt: Instant?, endAt: Instant, now: Instant): UUID = error("unused")
        override fun register(domainId: String, contestId: UUID, uid: Long, now: Instant) = true
        override fun findContest(domainId: String, contestId: UUID): ContestRecord? = if (contestId == draftId) draft else null
    }

    private val leaderboardApi = object : LeaderboardApi {
        override fun upsertStanding(domainId: String, contestId: UUID, viewScope: String, uid: Long, solvedCount: Int, totalScore: BigDecimal, penaltySec: Long, lastAcAt: Instant?, epoch: Long, now: Instant) = Unit
        override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> = emptyList()
        override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> = emptyList()
        override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
    }

    private val standingsPort = object : ContestStandingsPort {
        override fun project(
            request: ContestProjectionRequest,
            registrations: List<ContestRegistrationEntry>,
            records: List<ContestRecordEntry>,
            cutoffAt: Instant,
        ) = emptyList<vn.codenavi.leaderboard.api.ProjectedStandingEntry>()
    }

    private val auditPort = object : AuditPort {
        override fun append(command: AuditEntryCommand, now: Instant): AuditEventView = error("unused")
        override fun listRecent(domainId: String, limit: Int): List<AuditEventView> = emptyList()
    }

    private val service = ContestService(
        contestApi,
        leaderboardApi,
        standingsPort,
        auditPort,
        Clock.fixed(now, ZoneOffset.UTC),
        ContestScoreboardService(contestApi, leaderboardApi, standingsPort, auditPort, Clock.fixed(now, ZoneOffset.UTC)),
    )

    @Test
    fun `draft contest is hidden from guests and non-managers, visible to owner and staff`() {
        val rival = Principal("default", UUID.randomUUID(), 99L, "rival", setOf("learner"), "cookie")
        val owner = Principal("default", UUID.randomUUID(), 42L, "owner", setOf("author"), "cookie")
        val admin = Principal("default", UUID.randomUUID(), 1L, "admin", setOf("admin"), "cookie")

        assertThatThrownBy { service.getContest(null, draftId.toString()) }
            .isInstanceOf(NotFoundError::class.java)
        assertThatThrownBy { service.getContest(rival, draftId.toString()) }
            .isInstanceOf(NotFoundError::class.java)

        assertThat(service.getContest(owner, draftId.toString()).status).isEqualTo("draft")
        assertThat(service.getContest(admin, draftId.toString()).status).isEqualTo("draft")
    }
}

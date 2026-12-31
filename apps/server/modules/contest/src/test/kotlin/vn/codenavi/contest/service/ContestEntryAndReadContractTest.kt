package vn.codenavi.contest.service

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestClarification
import vn.codenavi.contest.api.ContestEntryDecision
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.leaderboard.api.ContestProjectionRequest
import vn.codenavi.leaderboard.api.ContestRecordEntry
import vn.codenavi.leaderboard.api.ContestRegistrationEntry
import vn.codenavi.leaderboard.api.ContestStandingsPort
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/**
 * A13 regression: the contest read contract now carries hydrated `problems` (title + availability),
 * `ClarificationDto.answeredBy` and `ScoreboardProjectionDto.authoritativeRecords`, and the entry
 * decision rejects a non-running contest, an unregistered learner and a foreign problem.
 */
class ContestEntryAndReadContractTest {

    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val contestId: UUID = UuidV7.generate(now)
    private val learner = Principal("default", UUID.randomUUID(), 55L, "learner", setOf("learner"), "cookie")
    private val manager = Principal("default", UUID.randomUUID(), 1L, "admin", setOf("admin"), "cookie")

    private fun record(
        status: String = "published",
        problemIds: List<Int> = listOf(1, 2),
        startAt: Instant = now.minusSeconds(600),
        endAt: Instant = now.plusSeconds(3600),
    ) = ContestRecord(
        id = contestId,
        domainId = "default",
        slug = "round-1",
        title = "Round 1",
        status = status,
        startAt = startAt,
        freezeAt = null,
        endAt = endAt,
        description = "",
        problemIds = problemIds,
        penaltyMinutes = 20,
        createdByUid = 1L,
        createdAt = now.minusSeconds(7200),
        updatedAt = now,
    )

    private fun api(
        contest: ContestRecord? = record(),
        registered: Boolean = true,
        clarifications: List<ContestClarification> = emptyList(),
    ) = object : ContestApi {
        override fun createContest(
            domainId: String,
            slug: String,
            title: String,
            startAt: Instant,
            freezeAt: Instant?,
            endAt: Instant,
            now: Instant,
        ): UUID = error("unused")

        override fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean = registered

        override fun findContest(domainId: String, contestId: UUID): ContestRecord? =
            contest?.takeIf { it.id == contestId }

        override fun findRegistration(domainId: String, contestId: UUID, uid: Long): Instant? =
            if (registered) now.minusSeconds(300) else null

        override fun listClarifications(domainId: String, contestId: UUID): List<ContestClarification> = clarifications
    }

    private val leaderboardApi = object : LeaderboardApi {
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
            emptyList()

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

    private val problemReadPort = object : ProblemReadPort {
        override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?): vn.codenavi.catalog.api.CatalogPage =
            vn.codenavi.catalog.api.CatalogPage(emptyList(), null, null)

        override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail? =
            if (docId == 1) {
                PublicProblemDetail(
                    docId = 1,
                    slug = "two-sum",
                    pillar = "algorithm",
                    mode = "stdin_stdout",
                    difficulty = "easy",
                    title = "Two Sum",
                    tags = emptyList(),
                    activeRevisionId = UuidV7.generate(now),
                )
            } else {
                null
            }

        override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean): Boolean = docId == 1

        override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) = Unit

        override fun isBookmarked(domainId: String, docId: Int, uid: Long): Boolean = false

        override fun upsertFromSeed(command: vn.codenavi.catalog.api.SeedProblemCommand, now: Instant) = Unit
    }

    private val identityApi: IdentityApi = java.lang.reflect.Proxy.newProxyInstance(
        IdentityApi::class.java.classLoader,
        arrayOf(IdentityApi::class.java),
    ) { _, method, _ ->
        when (method.name) {
            "findDisplayNamesByUids" -> mapOf(77L to "staff-member")
            "toString" -> "identity-stub"
            "hashCode" -> 0
            "equals" -> false
            else -> null
        }
    } as IdentityApi

    private fun service(
        contestApi: ContestApi = api(),
        clarifications: List<ContestClarification> = emptyList(),
    ): ContestService {
        val scoreboard = ContestScoreboardService(contestApi, leaderboardApi, standingsPort, auditPort, clock)
        return ContestService(
            contestApi,
            leaderboardApi,
            standingsPort,
            auditPort,
            clock,
            scoreboard,
            problemReadPort,
            identityApi,
        )
    }

    @Test
    fun `contest detail hydrates problem titles and availability`() {
        val detail = service().getContest(learner, contestId.toString())
        assertThat(detail.problems).isNotNull()
        assertThat(detail.problems!!.map { it.problemId }).containsExactly(1, 2)
        assertThat(detail.problems!![0].title).isEqualTo("Two Sum")
        assertThat(detail.problems!![0].available).isTrue()
        assertThat(detail.problems!![1].available).isFalse()
        // `problemIds` stays for older clients.
        assertThat(detail.problemIds).containsExactly(1, 2)
    }

    @Test
    fun `clarification exposes a printable staff attribution`() {
        val clarification = ContestClarification(
            id = UuidV7.generate(now),
            domainId = "default",
            contestId = contestId,
            uid = 55L,
            visibility = "public",
            question = "Is the input sorted?",
            answer = "No.",
            createdAt = now.minusSeconds(120),
            answeredAt = now.minusSeconds(60),
            answeredByUid = 77L,
        )
        val list = service(api(clarifications = listOf(clarification))).listClarifications(learner, contestId.toString())
        assertThat(list.items).hasSize(1)
        assertThat(list.items[0].answeredBy).isEqualTo("staff-member")
        assertThat(list.items[0].answeredByUid).isEqualTo(77L)
    }

    @Test
    fun `entry is allowed only for a running, registered contestant on a listed problem`() {
        val api = api()
        assertThat(api.checkEntry("default", contestId, 55L, 1, now)).isEqualTo(ContestEntryDecision.Allowed)
        assertThat(api.checkEntry("default", contestId, 55L, 99, now)).isEqualTo(ContestEntryDecision.ProblemNotInContest)
        assertThat(api.checkEntry("default", UuidV7.generate(now), 55L, 1, now)).isEqualTo(ContestEntryDecision.NotFound)
    }

    @Test
    fun `entry is refused before the window and for an unregistered learner`() {
        val upcoming = api(contest = record(startAt = now.plusSeconds(600), endAt = now.plusSeconds(3600)))
        assertThat(upcoming.checkEntry("default", contestId, 55L, 1, now)).isEqualTo(ContestEntryDecision.NotRunning)
        val unregistered = api(registered = false)
        assertThat(unregistered.checkEntry("default", contestId, 55L, 1, now)).isEqualTo(ContestEntryDecision.NotRegistered)
        val archived = api(contest = record(status = "archived"))
        assertThat(archived.checkEntry("default", contestId, 55L, 1, now)).isEqualTo(ContestEntryDecision.NotFound)
    }
}

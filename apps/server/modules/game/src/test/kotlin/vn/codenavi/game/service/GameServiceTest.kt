package vn.codenavi.game.service

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.support.StaticListableBeanFactory
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicProblemDetail
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.api.GameHintRow
import vn.codenavi.game.api.RunHoldRow
import vn.codenavi.game.domain.CampaignLevel
import vn.codenavi.game.domain.CampaignManifest
import vn.codenavi.game.domain.CampaignRules
import vn.codenavi.game.domain.CampaignWorld
import vn.codenavi.game.dto.GameRunRequest
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.SessionRecord
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.GameRecordReadPort
import vn.codenavi.submission.api.ProblemBestStars
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionDispatch
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.api.WeeklySubmissionStars
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID

class GameServiceTest {
    private val now = Instant.parse("2027-01-04T10:00:00Z")
    private val activeRev = UUID.fromString("01943000-0000-7000-8000-0000000000aa")
    private val staleRev = UUID.fromString("01943000-0000-7000-8000-0000000000bb")
    private val recordId = UUID.fromString("01943000-0000-7000-8000-0000000000cc")
    private val learner = Principal("default", UUID.randomUUID(), 7L, "learner", setOf("learner"), "cookie")

    private fun fixture(replayed: Boolean = false): Pair<GameService, MutableList<AcceptedSubmission>> {
        val dispatched = mutableListOf<AcceptedSubmission>()
        val dispatch = object : SubmissionDispatch {
            override fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant) {
                dispatched += accepted
            }
            override fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant) = Unit
        }
        val factory = StaticListableBeanFactory().apply { addBean("dispatch", dispatch) }

        val gameApi = object : GameApi {
            override fun reserveRun(domainId: String, uid: Long, levelId: String, designDigest: String, dailyLimit: Int, now: Instant, recordId: UUID?) =
                RunHoldRow(domainId, uid, LocalDate.of(2027, 1, 4), levelId, designDigest, 1, false, recordId)
            override fun commitRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, recordId: UUID, now: Instant) = Unit
            override fun sweepAbandonedHolds(cutoff: Instant, limit: Int) = 0
            override fun unlockHint(domainId: String, uid: Long, levelId: String, tier: Int, now: Instant) = true
            override fun findSolutionHintLevelIds(domainId: String, uid: Long) = setOf("41")
            override fun releaseRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, now: Instant) = true
            override fun countRunsOnDay(domainId: String, uid: Long, dayKey: LocalDate) = 1
            override fun hintUnlocksFor(domainId: String, uid: Long): List<GameHintRow> = emptyList()
        }
        val problemReadPort = object : ProblemReadPort {
            override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?) = CatalogPage(emptyList(), null, null)
            override fun findPublishedByDocId(domainId: String, docId: Int) = PublicProblemDetail(
                docId = 41, slug = "sd-41", pillar = "sysdesign", mode = "system_design",
                difficulty = "easy", title = "SD 41", tags = emptyList(), activeRevisionId = activeRev,
            )
            override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean) = true
            override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) = Unit
            override fun isBookmarked(domainId: String, docId: Int, uid: Long) = false
            override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) = Unit
        }
        val submissionApi = object : SubmissionApi {
            override fun admit(command: AdmitSubmissionCommand, now: Instant) =
                AcceptedSubmission(recordId, command.domainId, command.uid, command.pid, 1, "queued", replayed)
            override fun finalizeRecord(command: FinalizeRecordCommand) = false
            override fun existsById(domainId: String, recordId: UUID) = true
            override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> = emptyList()
            override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = null
            override fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant) = 0
            override fun createRejudgeBatch(domainId: String, problemId: Int, targetRevId: UUID, requestedBy: Long, reason: String, now: Instant): UUID = error("unused")
        }
        val gameRecordReadPort = object : GameRecordReadPort {
            override fun bestStarsByProblem(domainId: String, uid: Long) = mapOf(41 to 3)
            override fun bestStarsByPillarAndProblem(domainId: String, uid: Long) = listOf(ProblemBestStars("sysdesign", 41, 3))
            override fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant) =
                listOf(WeeklySubmissionStars(7L, 41, 3))
        }
        val identityApi = object : IdentityApi {
            override fun createUser(domainId: String, username: String, displayName: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
            override fun createSession(domainId: String, userId: UUID, uid: Long, rawSessionId: String, authMethod: String, ttlSeconds: Long, now: Instant): String = error("unused")
            override fun findValidSessionPrincipal(rawSessionId: String, now: Instant): Principal? = null
            override fun revokeSession(rawSessionId: String) = Unit
            override fun storeOidcState(domainId: String, rawState: String, nonceHash: String, redirectPath: String, ttlSeconds: Long, now: Instant) = Unit
            override fun consumeOidcState(domainId: String, rawState: String, now: Instant) = false
            override fun sweepExpiredOidcStates(now: Instant, batchSize: Int) = 0
            override fun createUserWithPassword(domainId: String, username: String, displayName: String, passwordHash: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
            override fun findUserByUsername(domainId: String, username: String): UserCredentialRecord? = null
            override fun findUserNameById(domainId: String, userId: UUID): String? = null
            override fun findDisplayNamesByUids(domainId: String, uids: List<Long>) = mapOf(7L to "Identity Name")
            override fun findUserRoles(domainId: String, userId: UUID): Set<String>? = null
            override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? = null
        }
        val leaderboardApi = object : LeaderboardApi {
            override fun upsertStanding(domainId: String, contestId: UUID, viewScope: String, uid: Long, solvedCount: Int, totalScore: java.math.BigDecimal, penaltySec: Long, lastAcAt: Instant?, epoch: Long, now: Instant) = Unit
            override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> = emptyList()
            override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> = emptyList()
            override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
            override fun findProfileDisplayNameOverrides(domainId: String, uids: List<Long>) = mapOf(7L to "Profile Name")
        }
        val manifest = CampaignManifest(
            rules = CampaignRules(solutionHintStarCap = 1),
            worlds = listOf(CampaignWorld("w1", "system_design", "W1", 3)),
            levels = listOf(CampaignLevel("41", "w1", "c1", false, "system_design", "SD 41", "easy", emptyList())),
        )
        val manifestProvider = CampaignManifestProvider(ObjectMapper()).apply {
            val field = CampaignManifestProvider::class.java.getDeclaredField("cached")
            field.isAccessible = true
            field.set(this, manifest)
        }
        val service = GameService(
            gameApi = gameApi,
            problemReadPort = problemReadPort,
            submissionApi = submissionApi,
            gameRecordReadPort = gameRecordReadPort,
            identityApi = identityApi,
            leaderboardApi = leaderboardApi,
            dispatch = factory.getBeanProvider(SubmissionDispatch::class.java),
            manifestProvider = manifestProvider,
            objectMapper = ObjectMapper(),
            clock = Clock.fixed(now, ZoneOffset.UTC),
        )
        return service to dispatched
    }

    @Test
    fun `reserveRun dispatches fresh admission, skips replay, and validates revision and runtime pair`() {
        val (freshService, freshDispatched) = fixture(replayed = false)
        freshService.reserveRun(
            learner,
            GameRunRequest(
                levelId = 41,
                problemId = 41,
                topology = "{}",
                revisionId = activeRev.toString(),
                runtimeId = "sysdesign_sim",
                idempotencyKey = "game-key-0001",
            ),
        )
        assertThat(freshDispatched).hasSize(1)

        val (replayService, replayDispatched) = fixture(replayed = true)
        replayService.reserveRun(
            learner,
            GameRunRequest(
                levelId = 41,
                problemId = 41,
                topology = "{}",
                revisionId = activeRev.toString(),
                runtimeId = "sysdesign_sim",
                idempotencyKey = "game-key-0001",
            ),
        )
        assertThat(replayDispatched).isEmpty()

        assertThatThrownBy {
            freshService.reserveRun(
                learner,
                GameRunRequest(
                    levelId = 41,
                    problemId = 41,
                    topology = "{}",
                    revisionId = staleRev.toString(),
                    runtimeId = "sysdesign_sim",
                    idempotencyKey = "game-key-0002",
                ),
            )
        }.isInstanceOf(ConflictError::class.java)

        assertThatThrownBy {
            freshService.reserveRun(
                learner,
                GameRunRequest(
                    levelId = 41,
                    problemId = 41,
                    topology = "{}",
                    revisionId = activeRev.toString(),
                    runtimeId = "postgresql",
                    idempotencyKey = "game-key-0003",
                ),
            )
        }.isInstanceOf(ValidationError::class.java)
    }

    @Test
    fun `reserveRun requires topology and rejects a mismatched design digest`() {
        val (service, _) = fixture()
        assertThatThrownBy {
            service.reserveRun(learner, GameRunRequest(levelId = 41, problemId = 41))
        }.isInstanceOf(ValidationError::class.java)
        assertThatThrownBy {
            service.reserveRun(
                learner,
                GameRunRequest(
                    levelId = 41,
                    problemId = 41,
                    topology = "{}",
                    designDigest = "a".repeat(64),
                    revisionId = activeRev.toString(),
                    runtimeId = "sysdesign_sim",
                    idempotencyKey = "game-key-0004",
                ),
            )
        }.isInstanceOf(ValidationError::class.java)
    }

    @Test
    fun `weekly board applies solution hint 1-star cap and profile display name override`() {
        val (service, _) = fixture()
        val board = service.weekly(learner)
        assertThat(board.entries).hasSize(1)
        assertThat(board.entries.single().points).isEqualTo(1)
        assertThat(board.entries.single().displayName).isEqualTo("Profile Name")
    }
}

package vn.codenavi.game.service

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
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
import vn.codenavi.platform.domain.Principal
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

/**
 * LBUG-05 regression: `profile` used to read the progression snapshot and then rebuild the
 * progression from scratch, so one request issued four port reads (best stars twice, hint
 * unlocks twice) instead of one pass. The single-pass projection must keep the exact same
 * JSON payload; the pinned fixture below is captured from the pre-fix response.
 */
class GameProfileProjectionTest {
    private val now = Instant.parse("2027-01-04T10:00:00Z")
    private val learner = Principal("default", UUID.randomUUID(), 7L, "learner", setOf("learner"), "cookie")

    private fun projectionJson(): String {
        val reads = mutableListOf<String>()

        val dispatch = object : SubmissionDispatch {
            override fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant) = Unit
            override fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant) = Unit
        }
        val factory = StaticListableBeanFactory().apply { addBean("dispatch", dispatch) }

        val gameApi = object : GameApi {
            override fun reserveRun(
                domainId: String,
                uid: Long,
                levelId: String,
                designDigest: String,
                dailyLimit: Int,
                now: Instant,
                recordId: UUID?,
            ) = RunHoldRow(domainId, uid, LocalDate.of(2027, 1, 4), levelId, designDigest, 1, false, recordId)
            override fun commitRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, recordId: UUID, now: Instant) = Unit
            override fun sweepAbandonedHolds(cutoff: Instant, limit: Int) = 0
            override fun unlockHint(domainId: String, uid: Long, levelId: String, tier: Int, now: Instant) = false
            override fun findSolutionHintLevelIds(domainId: String, uid: Long): Set<String> {
                reads += "findSolutionHintLevelIds"
                return setOf("41")
            }
            override fun releaseRunHold(domainId: String, uid: Long, dayKey: LocalDate, levelId: String, designDigest: String, now: Instant) = true
            override fun countRunsOnDay(domainId: String, uid: Long, dayKey: LocalDate): Int {
                reads += "countRunsOnDay"
                return 2
            }
            override fun hintUnlocksFor(domainId: String, uid: Long): List<GameHintRow> {
                reads += "hintUnlocksFor"
                return listOf(
                    GameHintRow("41", 3, now),
                    GameHintRow("lvl-7", 2, now),
                )
            }
        }
        val problemReadPort = object : ProblemReadPort {
            override fun listPublished(domainId: String, afterSortKey: Int?, afterDocId: Int?, limit: Int, pillar: String?) =
                CatalogPage(emptyList(), null, null)
            override fun findPublishedByDocId(domainId: String, docId: Int): PublicProblemDetail? = null
            override fun isAccessible(domainId: String, docId: Int, includeDrafts: Boolean) = true
            override fun setBookmark(domainId: String, docId: Int, uid: Long, bookmarked: Boolean, now: Instant) = Unit
            override fun isBookmarked(domainId: String, docId: Int, uid: Long) = false
            override fun upsertFromSeed(command: SeedProblemCommand, now: Instant) = Unit
        }
        val submissionApi = object : SubmissionApi {
            override fun admit(command: AdmitSubmissionCommand, now: Instant) =
                AcceptedSubmission(UUID.randomUUID(), command.domainId, command.uid, command.pid, 1, "queued", false)
            override fun finalizeRecord(command: FinalizeRecordCommand) = false
            override fun existsById(domainId: String, recordId: UUID) = true
            override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> = emptyList()
            override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = null
            override fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant) = 0
            override fun createRejudgeBatch(domainId: String, problemId: Int, targetRevId: UUID, requestedBy: Long, reason: String, now: Instant): UUID = error("unused")
        }
        val gameRecordReadPort = object : GameRecordReadPort {
            override fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int> {
                reads += "bestStarsByProblem"
                return mapOf(41 to 3, 7 to 2, 77 to 3)
            }
            override fun bestStarsByPillarAndProblem(domainId: String, uid: Long): List<ProblemBestStars> {
                reads += "bestStarsByPillarAndProblem"
                return listOf(
                    ProblemBestStars("sysdesign", 41, 3),
                    ProblemBestStars("algorithm", 7, 2),
                    // 77 is not a campaign level: the legacy rebuild still counted it.
                    ProblemBestStars("algorithm", 77, 3),
                )
            }
            override fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklySubmissionStars> = emptyList()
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
            override fun findDisplayNamesByUids(domainId: String, uids: List<Long>) = emptyMap<Long, String>()
            override fun findUserRoles(domainId: String, userId: UUID): Set<String>? = null
            override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? = null
        }
        val leaderboardApi = object : LeaderboardApi {
            override fun upsertStanding(domainId: String, contestId: UUID, viewScope: String, uid: Long, solvedCount: Int, totalScore: java.math.BigDecimal, penaltySec: Long, lastAcAt: Instant?, epoch: Long, now: Instant) = Unit
            override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> = emptyList()
            override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> = emptyList()
            override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
            override fun findProfileDisplayNameOverrides(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
        }
        val manifest = CampaignManifest(
            rules = CampaignRules(solutionHintStarCap = 1),
            worlds = listOf(
                CampaignWorld("w1", "system_design", "World 1", 3),
                CampaignWorld("w2", "algorithm", "World 2", 6),
            ),
            levels = listOf(
                CampaignLevel("41", "w1", "c1", false, "system_design", "SD 41", "easy", listOf("graphs")),
                CampaignLevel("7", "w2", "c2", false, "algorithm", "Algo 7", "medium", listOf("arrays")),
                CampaignLevel("99", "w2", "c2", true, "algorithm", "Algo 99", "hard", emptyList()),
            ),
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
        val response = service.profile(learner)
        val json = ObjectMapper().writeValueAsString(response)
        assertThat(reads)
            .`as`("one profile request must read the progression exactly once")
            .containsExactly("bestStarsByPillarAndProblem", "hintUnlocksFor", "countRunsOnDay")
        return json
    }

    @Test
    fun `profile projects the campaign in one pass and keeps the pinned payload`() {
        val json = projectionJson()
        assertThat(json).isEqualTo(PINNED_PROFILE_JSON)
    }

    companion object {
        /** Captured from the pre-fix snapshot-then-rebuild implementation (LBUG-05 red run). */
        private const val PINNED_PROFILE_JSON =
            """{"signedIn":true,"uid":7,"totalStars":6,"starsByPillar":{"sysdesign":1,"algorithm":5},"clearedByPillar":{"sysdesign":[41],"algorithm":[7,77]},"rank":"bronze","rankProgress":{"rankId":"bronze","currentMinStars":0,"nextRankId":"silver","nextRankMinStars":20,"starsToNextRank":14},"position":{"levelId":"99","worldId":"w2","chapterId":"c2","last":false},"weekKey":"2027-W01","badges":[{"kind":"world","worldId":"w1","tier":"bronze"},{"kind":"world","worldId":"w2","tier":"bronze"}],"runsUsed":2,"runLimit":100,"worlds":[{"id":"w1","title":"World 1","pillar":"system_design","maxStars":3,"earned":1,"cleared":1,"levels":1,"unlocked":true},{"id":"w2","title":"World 2","pillar":"algorithm","maxStars":6,"earned":2,"cleared":1,"levels":2,"unlocked":true}]}"""
    }
}

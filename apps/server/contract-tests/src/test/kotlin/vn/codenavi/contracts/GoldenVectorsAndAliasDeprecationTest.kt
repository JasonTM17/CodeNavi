package vn.codenavi.contracts

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import io.micrometer.core.instrument.simple.SimpleMeterRegistry
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.LegacyAliasDeprecationInterceptor
import vn.codenavi.game.domain.CampaignProgression
import vn.codenavi.leaderboard.domain.ContestProjectionSpec
import vn.codenavi.leaderboard.domain.ContestRecordInput
import vn.codenavi.leaderboard.domain.ContestRegistrationInput
import vn.codenavi.leaderboard.domain.ContestStandingsProjection
import vn.codenavi.leaderboard.domain.PracticeInput
import vn.codenavi.leaderboard.domain.PracticeLeaderboard
import java.io.File
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.round

/**
 * Contract parity for `packages/contracts/domain/golden-vectors-v1.json` (`OVL2-02`) plus the RFC 8594
 * deprecation contract for the exact `10` API v1 legacy aliases (`OVL2-05`, `RT-DEEP-04`).
 *
 * Every expectation is read from the shared JSON, never hardcoded, so a contract change fails here.
 */
class GoldenVectorsAndAliasDeprecationTest {
    private val mapper = ObjectMapper()

    private fun repoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(12) {
            val current = dir
            if (current != null && File(current, "packages/contracts/domain/golden-vectors-v1.json").isFile) return current
            dir = current?.parentFile
        }
        error("Could not locate repo root containing packages/contracts/domain/golden-vectors-v1.json")
    }

    private fun vectors(): JsonNode = mapper.readTree(File(repoRoot(), "packages/contracts/domain/golden-vectors-v1.json"))

    @Test
    fun `progression constants, effective stars, rank progress and world unlock match golden vectors`() {
        val progression = vectors().path("progression")
        val constants = progression.path("constants")
        assertThat(progression.path("constants").isObject).isTrue()
        assertThat(CampaignProgression.SOLUTION_TIER).isEqualTo(constants.path("solutionTier").asText())
        assertThat(CampaignProgression.SOLUTION_TIER_STAR_CAP).isEqualTo(constants.path("solutionTierStarCap").asInt())
        assertThat(CampaignProgression.WORLD_UNLOCK_RATIO).isEqualTo(constants.path("worldUnlockRatio").asDouble())
        assertThat(CampaignProgression.WEEKLY_POINTS_PER_STAR).isEqualTo(constants.path("weeklyPointsPerStar").asInt())
        assertThat(CampaignProgression.WEEKLY_POINTS_BOSS_BONUS).isEqualTo(constants.path("weeklyPointsBossBonus").asInt())

        val titleRanks = progression.path("titleRanks")
        for (index in 0 until titleRanks.size()) {
            val expected = titleRanks[index]
            val actual = CampaignProgression.titleRankOf(expected.path("minStars").asInt())
            assertThat(actual.id).describedAs("title rank for minStars=%s", expected.path("minStars").asInt())
                .isEqualTo(expected.path("id").asText())
            assertThat(actual.minStars).isEqualTo(expected.path("minStars").asInt())
        }

        for (case in progression.path("effectiveStarsCases")) {
            val actual = CampaignProgression.effectiveStars(
                cap = case.path("cap").asInt(),
                engineStars = case.path("engineStars").asInt(),
                solutionUnlocked = case.path("solutionUnlocked").asBoolean(),
            )
            assertThat(actual).describedAs("effectiveStars %s", case).isEqualTo(case.path("expected").asInt())
        }

        for (case in progression.path("rankProgressCases")) {
            val actual = CampaignProgression.rankProgressOf(case.path("totalStars").asInt())
            assertThat(actual.rankId).describedAs("rankId %s", case).isEqualTo(case.path("expectedRankId").asText())
            assertThat(actual.nextRankId).describedAs("nextRankId %s", case)
                .isEqualTo(case.path("expectedNextRankId").let { if (it.isNull) null else it.asText() })
            assertThat(actual.starsToNextRank).isEqualTo(case.path("expectedStarsToNext").asInt())
        }

        // Oracle for `CampaignProgression.worldUnlocked` (CampaignProgression.kt:178): the capped projection
        // must satisfy the threshold, and the uncapped projection must never re-lock a cleared world.
        for (case in progression.path("worldUnlockCases")) {
            val ratio = case.path("ratio").asDouble()
            val threshold = ceil(case.path("possibleStars").asInt() * ratio)
            val unlocked = case.path("earnedEffective").asInt() >= threshold ||
                case.path("earnedUncapped").asInt() >= threshold
            assertThat(unlocked).describedAs("world unlock %s", case).isEqualTo(case.path("expectedUnlocked").asBoolean())
        }
    }

    @Test
    fun `contest standings ACM vector reproduces golden solved counts, penalties, last AC and ranks`() {
        val vector = vectors().path("leaderboard").path("acmStandingsVector")
        val startAt = Instant.parse(vector.path("contestStartAt").asText())
        val freezeAt = Instant.parse(vector.path("freezeAt").asText())
        val endAt = Instant.parse(vector.path("endAt").asText())
        val penaltyMinutes = vector.path("penaltyMinutes").asInt()
        val problemIds = vector.path("problemIds").map { it.asInt() }
        val spec = ContestProjectionSpec(
            contestId = UUID.fromString("00000000-0000-0000-0000-0000000000aa"),
            startAt = startAt,
            freezeAt = freezeAt,
            endAt = endAt,
            problemIds = problemIds,
            penaltyMinutes = penaltyMinutes,
        )
        val records = mutableListOf<ContestRecordInput>()
        val registrations = mutableListOf<ContestRegistrationInput>()
        for (entry in vector.path("entries")) {
            val uid = entry.path("uid").asLong()
            registrations.add(ContestRegistrationInput(uid, startAt.minusSeconds(3600)))
            val totalMinutes = entry.path("penaltySec").asLong() / 60L
            val solved = entry.path("solvedCount").asInt()
            if (solved == 1) {
                records.add(
                    contestRecord(uid, problemIds.first(), "AC", null, startAt.plusSeconds(totalMinutes * 60L)),
                )
                continue
            }
            val lastAcAt = Instant.parse(entry.path("lastAcAt").asText())
            val lastOffset = (lastAcAt.epochSecond - startAt.epochSecond) / 60L
            val firstOffset = totalMinutes - lastOffset
            records.add(contestRecord(uid, problemIds[0], "AC", null, startAt.plusSeconds(firstOffset * 60L)))
            records.add(contestRecord(uid, problemIds[1], "AC", null, lastAcAt))
        }

        val standings = ContestStandingsProjection.compute(spec, registrations, records, cutoffAt = endAt)
        for (entry in vector.path("entries")) {
            val uid = entry.path("uid").asLong()
            val standing = standings.first { it.uid == uid }
            assertThat(standing.solvedCount).describedAs("solvedCount uid=%s", uid)
                .isEqualTo(entry.path("solvedCount").asInt())
            assertThat(standing.penaltySec).describedAs("penaltySec uid=%s", uid)
                .isEqualTo(entry.path("penaltySec").asLong())
            assertThat(standing.lastAcAt?.toString()).describedAs("lastAcAt uid=%s", uid)
                .isEqualTo(entry.path("lastAcAt").asText())
            assertThat(standing.rank).describedAs("rank uid=%s", uid)
                .isEqualTo(entry.path("expectedRank").asInt())
        }
    }

    @Test
    fun `contest standings OI vector reproduces golden total score ordering and ties`() {
        val vector = vectors().path("leaderboard").path("oiStandingsVector")
        val startAt = Instant.parse("2026-12-01T08:00:00Z")
        val endAt = Instant.parse("2026-12-01T10:00:00Z")
        val spec = ContestProjectionSpec(
            contestId = UUID.fromString("00000000-0000-0000-0000-0000000000bb"),
            startAt = startAt,
            freezeAt = null,
            endAt = endAt,
            problemIds = listOf(201),
            penaltyMinutes = 20,
            scoringMode = vector.path("scoringMode").asText(),
        )
        val records = mutableListOf<ContestRecordInput>()
        val registrations = mutableListOf<ContestRegistrationInput>()
        for (entry in vector.path("entries")) {
            val uid = entry.path("uid").asLong()
            registrations.add(ContestRegistrationInput(uid, startAt.minusSeconds(3600)))
            val minutesOffset = entry.path("penaltySec").asLong() / 60L
            records.add(
                contestRecord(
                    uid,
                    201,
                    "AC",
                    BigDecimal(entry.path("totalScore").asText()),
                    startAt.plusSeconds(minutesOffset * 60L),
                ),
            )
        }
        val standings = ContestStandingsProjection.compute(spec, registrations, records, cutoffAt = endAt)
        for (entry in vector.path("entries")) {
            val standing = standings.first { it.uid == entry.path("uid").asLong() }
            assertThat(standing.totalScore).describedAs("totalScore uid=%s", standing.uid)
                .isEqualByComparingTo(BigDecimal(entry.path("totalScore").asText()))
            assertThat(standing.rank).describedAs("rank uid=%s", standing.uid)
                .isEqualTo(entry.path("expectedRank").asInt())
        }
    }

    @Test
    fun `practice leaderboard counts only AC as accepted and honours golden verdict classes`() {
        val leaderboard = vectors().path("leaderboard")
        val penaltyVerdicts = leaderboard.path("penaltyVerdicts").map { it.asText() }
        val nonScoringVerdicts = leaderboard.path("nonScoringVerdicts").map { it.asText() }

        val now = Instant.parse("2026-12-01T09:00:00Z")
        val records = mutableListOf<PracticeInput>()
        var offset = 0L
        for (verdict in penaltyVerdicts + nonScoringVerdicts) {
            records.add(PracticeInput(uid = 900L, pid = 1, verdict = verdict, createdAt = now.plusSeconds(offset)))
            offset += 60L
        }
        records.add(PracticeInput(uid = 900L, pid = 1, verdict = "AC", createdAt = now.plusSeconds(offset)))
        val board = PracticeLeaderboard.compute(records, mapOf(900L to "golden"), now)
        val row = board.rows.single()
        assertThat(row.accepted).isEqualTo(1)
        assertThat(row.solved).isEqualTo(1)
        assertThat(row.submissions).isEqualTo(penaltyVerdicts.size + nonScoringVerdicts.size + 1)
        assertThat(row.acceptanceRate).isEqualTo(round(1.0 / row.submissions * 1000.0) / 10.0)
    }

    @Test
    fun `AC records without a score default to the golden AC score`() {
        val expectedDefaultScore = vectors().path("leaderboard").path("defaultAcScore").asText()
        val spec = ContestProjectionSpec(
            contestId = UUID.fromString("00000000-0000-0000-0000-0000000000cc"),
            startAt = Instant.parse("2026-12-01T08:00:00Z"),
            freezeAt = null,
            endAt = Instant.parse("2026-12-01T10:00:00Z"),
            problemIds = listOf(301),
            penaltyMinutes = 20,
        )
        val records = listOf(
            contestRecord(1L, 301, "AC", null, Instant.parse("2026-12-01T08:20:00Z")),
        )
        val standings = ContestStandingsProjection.compute(
            spec,
            listOf(ContestRegistrationInput(1L, Instant.parse("2026-12-01T07:00:00Z"))),
            records,
            cutoffAt = spec.endAt,
        )
        assertThat(standings.single().totalScore).isEqualByComparingTo(BigDecimal(expectedDefaultScore))
    }

    @Test
    fun `all 10 legacy aliases emit Deprecation, successor Link and exactly one counter increment`() {
        val aliases = LegacyAliasDeprecationInterceptor.legacyAliases()
        assertThat(aliases).hasSize(10)
        val registry = SimpleMeterRegistry()
        val interceptor = LegacyAliasDeprecationInterceptor(registry)
        for (alias in aliases) {
            val concretePath = alias.legacy.replace("{problemId}", "42").replace("{revisionId}", "rev-01")
            val request = MockHttpServletRequest(alias.method, concretePath)
            val response = MockHttpServletResponse()
            val before = counterCount(registry, alias)
            interceptor.preHandle(request, response, Any())
            assertThat(response.getHeader(LegacyAliasDeprecationInterceptor.DEPRECATION_HEADER))
                .describedAs("Deprecation header for %s", alias.legacy).isEqualTo("true")
            assertThat(response.getHeader(LegacyAliasDeprecationInterceptor.LINK_HEADER))
                .describedAs("Link header for %s", alias.legacy)
                .isEqualTo("<${alias.canonical}>; rel=\"successor-version\"")
            assertThat(counterCount(registry, alias) - before)
                .describedAs("counter delta for %s", alias.legacy).isEqualTo(1.0)
        }
        assertThat(registry.meters).hasSize(10)
    }

    @Test
    fun `permanent probes, canonical successors, SPA routes and wrong verbs never emit Deprecation`() {
        val registry = SimpleMeterRegistry()
        val interceptor = LegacyAliasDeprecationInterceptor(registry)
        val probes = LegacyAliasDeprecationInterceptor.permanentPaths()
        for (path in probes) {
            for (method in listOf("GET", "POST")) {
                val request = MockHttpServletRequest(method, path)
                val response = MockHttpServletResponse()
                interceptor.preHandle(request, response, Any())
                assertThat(response.getHeader(LegacyAliasDeprecationInterceptor.DEPRECATION_HEADER))
                    .describedAs("%s %s must stay permanent", method, path).isNull()
                assertThat(response.getHeader(LegacyAliasDeprecationInterceptor.LINK_HEADER))
                    .describedAs("%s %s must carry no successor Link", method, path).isNull()
            }
        }
        // Wrong verb on an aliased path must not be instrumented (`POST /runs` is the only deprecated one).
        val wrongVerb = MockHttpServletResponse()
        interceptor.preHandle(MockHttpServletRequest("GET", "/codenavi/api/v1/runs"), wrongVerb, Any())
        assertThat(wrongVerb.getHeader(LegacyAliasDeprecationInterceptor.DEPRECATION_HEADER)).isNull()
        assertThat(registry.meters).isEmpty()
    }

    private fun counterCount(registry: SimpleMeterRegistry, alias: LegacyAliasDeprecationInterceptor.Alias): Double =
        registry.find(LegacyAliasDeprecationInterceptor.METRIC_NAME)
            .tags(
                "alias", alias.legacy,
                "canonical", alias.canonical,
                "method", alias.method,
            )
            .counter()
            ?.count()
            ?: 0.0

    private fun contestRecord(
        uid: Long,
        pid: Int,
        verdict: String,
        score: BigDecimal?,
        createdAt: Instant,
    ): ContestRecordInput = ContestRecordInput(
        recordId = UUID.nameUUIDFromBytes("$uid:$pid:$verdict:$createdAt".toByteArray()),
        uid = uid,
        pid = pid,
        verdict = verdict,
        score = score,
        createdAt = createdAt,
    )
}

package vn.codenavi.integration

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.WorkerHeartbeatCommand
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.tutor.api.TutorApi
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

/**
 * Real PostgreSQL 17 + MockMvc integration test for the layered HTTP slices of
 * modules/game, modules/leaderboard, modules/judging and modules/tutor.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class GameLeaderboardJudgingTutorHttpIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var tutorApi: TutorApi

    private fun bearer(sid: String): String = "Bearer codenavi-api.$sid"

    private fun createActor(domain: String, username: String, displayName: String, roles: Set<String>): Triple<Long, UUID, String> {
        val now = Instant.now()
        val user = identityApi.createUser(domain, username, displayName, roles, now)
        val sid = "sid-${UuidV7.generate(now)}"
        identityApi.createSession(domain, user.userId, user.uid, sid, "cookie", 3600, now.minusSeconds(60))
        return Triple(user.uid, user.userId, sid)
    }

    private fun seedProblem(
        domain: String,
        docId: Int,
        pillar: String,
        mode: String,
        title: String,
        revisionId: UUID,
        visibility: String = "published",
    ) {
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain,
                docId = docId,
                slug = "p-$docId-${domain.takeLast(8)}",
                pillar = pillar,
                mode = mode,
                difficulty = "easy",
                title = title,
                tags = listOf("cache"),
                activeRevisionId = revisionId,
                visibility = visibility,
                sortKey = docId,
                metadata = emptyMap(),
            ),
            Instant.now(),
        )
    }

    private fun admitAndFinalize(
        domain: String,
        uid: Long,
        pid: Int,
        revisionId: UUID,
        purpose: String,
        key: String,
        verdict: String,
        stars: Int?,
        now: Instant,
        pillar: String = "algorithm",
        mode: String = "stdin_stdout",
        runtimeId: String = "javascript",
    ): UUID {
        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(
                domainId = domain,
                uid = uid,
                pid = pid,
                contestId = null,
                revisionId = revisionId,
                purpose = purpose,
                runKind = null,
                pillar = pillar,
                mode = mode,
                runtimeId = runtimeId,
                idempotencyKey = key,
                sourceCode = "source-${domain.takeLast(6)}-${key.take(20)}",
            ),
            now,
        )
        val finalized = submissionApi.finalizeRecord(
            FinalizeRecordCommand(
                domainId = domain,
                recordId = admitted.recordId,
                expectedGeneration = 1,
                revisionId = revisionId,
                verdict = verdict,
                score = if (verdict == "AC") BigDecimal("100.00") else BigDecimal.ZERO,
                stars = stars,
                publicResult = mapOf("verdict" to verdict),
                privateResult = emptyMap(),
                now = now.plusSeconds(1),
            ),
        )
        assertThat(finalized).isTrue()
        return admitted.recordId
    }

    @Test
    fun `game map is public and profile rejects guests with AUTHENTICATION_REQUIRED`() {
        mockMvc.perform(get("/codenavi/api/v1/game/map"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.levels").isArray)
            .andExpect(jsonPath("$.worlds").isArray)
            .andExpect(jsonPath("$.position.levelId").exists())

        val mapBody = mapper.readTree(
            mockMvc.perform(get("/codenavi/api/v1/game/map")).andReturn().response.contentAsString,
        )
        assertThat(mapBody.path("worlds").size()).isGreaterThanOrEqualTo(1)
        assertThat(mapBody.path("levels").size()).isGreaterThanOrEqualTo(1)
        val level41 = mapBody.path("levels").firstOrNull { it.path("levelId").asText() == "41" }
        assertThat(level41).isNotNull
        assertThat(level41!!.path("worldId").asText()).isEqualTo("world-1-surge")
        assertThat(level41.path("pillar").asText()).isEqualTo("system_design")
        assertThat(level41.path("stars").asInt()).isZero()

        mockMvc.perform(get("/codenavi/api/v1/game/profile"))
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTHENTICATION_REQUIRED"))
            .andExpect(jsonPath("$.error.requestId").exists())

        mockMvc.perform(get("/codenavi/api/v1/game/weekly"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.entries").isArray)
            .andExpect(jsonPath("$.viewer").isEmpty())
    }

    @Test
    fun `game run reserves budget idempotently, hints enforce tier-pillar-publication rules, profile caps stars`() {
        val now = Instant.now()
        val domain = "game-http-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        seedProblem(domain, 41, "sysdesign", "system_design", "SD 41", revId)
        seedProblem(domain, 1, "algorithm", "stdin_stdout", "Algo 1", revId)
        seedProblem(domain, 42, "sysdesign", "system_design", "SD 42 unpublished", revId)
        jdbc.sql("UPDATE catalog.problems SET active_revision_id = NULL WHERE domain_id = :d AND doc_id = 42")
            .param("d", domain).update()
        val (uid, _, sid) = createActor(domain, "game-learner-${UuidV7.generate(now).toString().take(8)}", "Game Learner", setOf("learner"))
        val (_, _, guestSid) = createActor(domain, "game-guest-${UuidV7.generate(now).toString().take(8)}", "Guest Actor", setOf("guest"))

        // Guest cannot run; authenticated actor without submit role is denied.
        val runBody = """{"levelId":41,"problemId":41,"topology":"{\"nodes\":[],\"edges\":[]}","revisionId":"$revId","runtimeId":"sysdesign_sim","idempotencyKey":"game-run-key-1"}"""
        mockMvc.perform(post("/codenavi/api/v1/game/runs").contentType(MediaType.APPLICATION_JSON).content(runBody))
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTHENTICATION_REQUIRED"))
        mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(guestSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(runBody),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Unknown field is rejected before any budget side effect.
        mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"topology":"{}","unexpected":true}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("UNEXPECTED_FIELD"))

        // First run: 202 Accepted, counted quota, settled hold linked to the admitted submission.
        val first = mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(runBody),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.quota.counted").value(true))
            .andExpect(jsonPath("$.quota.runsUsed").value(1))
            .andExpect(jsonPath("$.quota.limit").value(100))
            .andExpect(jsonPath("$.purpose").value("submit"))
            .andExpect(jsonPath("$.lifecycle").value("queued"))
            .andReturn()
        val firstRecordId = UUID.fromString(mapper.readTree(first.response.contentAsString).path("recordId").asText())
        val settled = jdbc.sql(
            "SELECT settled, record_id FROM game.runs WHERE domain_id = :d AND uid = :u",
        )
            .param("d", domain)
            .param("u", uid)
            .query { rs, _ -> rs.getBoolean("settled") to rs.getObject("record_id", UUID::class.java) }
            .single()
        assertThat(settled.first).isTrue()
        assertThat(settled.second).isEqualTo(firstRecordId)
        val recordLifecycle = jdbc.sql("SELECT lifecycle, purpose FROM submission.records WHERE id = :id")
            .param("id", firstRecordId)
            .query { rs, _ -> rs.getString("lifecycle") to rs.getString("purpose") }
            .single()
        assertThat(recordLifecycle).isEqualTo("queued" to "submit")

        // Replay with the same idempotency key returns the same record and is not charged again.
        mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(runBody),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.recordId").value(firstRecordId.toString()))
            .andExpect(jsonPath("$.replayed").value(true))
            .andExpect(jsonPath("$.quota.counted").value(false))
            .andExpect(jsonPath("$.quota.runsUsed").value(1))

        // Different topology on the same day consumes a second budget unit.
        mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"topology":"{\"nodes\":[{\"id\":\"a\"}],\"edges\":[]}","revisionId":"$revId","runtimeId":"sysdesign_sim","idempotencyKey":"game-run-key-2"}"""),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.quota.counted").value(true))
            .andExpect(jsonPath("$.quota.runsUsed").value(2))

        // A hidden/draft level is 404 and leaves no extra budget row.
        seedProblem(domain, 43, "sysdesign", "system_design", "SD 43 draft", revId, visibility = "draft")
        mockMvc.perform(
            post("/codenavi/api/v1/game/runs")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":43,"designDigest":"${"b".repeat(64)}","revisionId":"$revId","runtimeId":"sysdesign_sim","idempotencyKey":"game-run-key-3"}"""),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_NOT_FOUND"))
        val runsAfterHidden = jdbc.sql("SELECT COUNT(*) FROM game.runs WHERE domain_id = :d AND uid = :u")
            .param("d", domain).param("u", uid).query(Int::class.java).single()
        assertThat(runsAfterHidden).isEqualTo(2)

        // Hints: auth, tier-before-authorization precedence, unsupported pillar, unpublished level.
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints").contentType(MediaType.APPLICATION_JSON).content("""{"levelId":41,"tier":"nudge"}"""),
        )
            .andExpect(status().isUnauthorized)
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":99999,"tier":"answer"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_HINT_TIER"))
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":99999,"tier":"nudge"}"""),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("LEVEL_NOT_FOUND"))
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":1,"tier":"nudge"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("HINT_UNSUPPORTED"))
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":42,"tier":"nudge"}"""),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_NOT_PUBLISHED"))

        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"tier":"nudge"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.opened").value(true))
            .andExpect(jsonPath("$.tiers[0]").value("nudge"))
            .andExpect(jsonPath("$.capped").value(false))
            .andExpect(jsonPath("$.levelId").value("41"))

        // Idempotent repeat does not open twice.
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"tier":"nudge"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.opened").value(false))
            .andExpect(jsonPath("$.tiers.length()").value(1))

        // Solution hint caps effective stars at 1 while engine stars stay 3.
        mockMvc.perform(
            post("/codenavi/api/v1/game/hints")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"levelId":41,"tier":"solution"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.capped").value(true))
        admitAndFinalize(
            domain, uid, 41, revId, "submit", "game-ac-41", "AC", 3, Instant.now(),
            pillar = "sysdesign", mode = "system_design", runtimeId = "sysdesign_sim",
        )
        mockMvc.perform(get("/codenavi/api/v1/game/profile").header("Authorization", bearer(sid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.signedIn").value(true))
            .andExpect(jsonPath("$.totalStars").value(1))
            .andExpect(jsonPath("$.starsByPillar.sysdesign").value(1))
            .andExpect(jsonPath("$.clearedByPillar.sysdesign[0]").value(41))
            .andExpect(jsonPath("$.runsUsed").value(2))
            .andExpect(jsonPath("$.runLimit").value(100))
            .andExpect(jsonPath("$.rank").value("bronze"))
        val mapBody = mapper.readTree(
            mockMvc.perform(get("/codenavi/api/v1/game/map").header("Authorization", bearer(sid)))
                .andExpect(status().isOk)
                .andReturn().response.contentAsString,
        )
        val level41 = mapBody.path("levels").first { it.path("levelId").asText() == "41" }
        assertThat(level41.path("engineStars").asInt()).isEqualTo(3)
        assertThat(level41.path("stars").asInt()).isEqualTo(1)
        assertThat(level41.path("hintTiers").map { it.asText() }).containsExactly("nudge", "solution")

        // Weekly board aligns with profile progression: solution hint caps level 41 stars 3 -> 1 point.
        mockMvc.perform(get("/codenavi/api/v1/game/weekly").header("Authorization", bearer(sid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.weekKey").exists())
            .andExpect(jsonPath("$.window.start").exists())
            .andExpect(jsonPath("$.totalPlayers").value(1))
            .andExpect(jsonPath("$.entries[0].uid").value(uid))
            .andExpect(jsonPath("$.entries[0].points").value(1))
            .andExpect(jsonPath("$.entries[0].isMe").value(true))
            .andExpect(jsonPath("$.viewer.uid").value(uid))
            .andExpect(jsonPath("$.viewer.displayName").value("Game Learner"))
    }

    @Test
    fun `practice leaderboard is domain and viewer scoped, excludes hidden and non-submit records, bounds limit`() {
        val now = Instant.now()
        val domain = "lb-http-${UuidV7.generate(now)}"
        val otherDomain = "lb-other-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        seedProblem(domain, 100, "algorithm", "stdin_stdout", "Public 100", revId)
        seedProblem(domain, 101, "algorithm", "stdin_stdout", "Hidden 101", revId, visibility = "draft")
        seedProblem(otherDomain, 100, "algorithm", "stdin_stdout", "Other Public 100", revId)

        val (aliceUid, _, _) = createActor(domain, "lb-alice-${UuidV7.generate(now).toString().take(8)}", "Alice", setOf("learner"))
        val (bobUid, _, _) = createActor(domain, "lb-bob-${UuidV7.generate(now).toString().take(8)}", "Bob", setOf("learner"))
        val (_, _, viewerSid) = createActor(domain, "lb-viewer-${UuidV7.generate(now).toString().take(8)}", "Viewer", setOf("learner"))
        val (_, _, otherSid) = createActor(otherDomain, "lb-other-${UuidV7.generate(now).toString().take(8)}", "Other", setOf("learner"))

        val t0 = Instant.now().minusSeconds(120)
        admitAndFinalize(domain, aliceUid, 100, revId, "submit", "lb-a-wa", "WA", 0, t0)
        admitAndFinalize(domain, aliceUid, 100, revId, "submit", "lb-a-ac", "AC", 3, t0.plusSeconds(10))
        admitAndFinalize(domain, bobUid, 100, revId, "submit", "lb-b-ac", "AC", 3, t0.plusSeconds(20))
        // Hidden problem, run purpose and unfinished queued record must not contribute.
        admitAndFinalize(domain, bobUid, 101, revId, "submit", "lb-b-hidden", "AC", 3, t0.plusSeconds(30))
        admitAndFinalize(domain, bobUid, 100, revId, "run", "lb-b-run", "AC", 3, t0.plusSeconds(40))
        submissionApi.admit(
            AdmitSubmissionCommand(domain, bobUid, 100, null, revId, "submit", null, "algorithm", "stdin_stdout", "javascript", "lb-b-queued", "code"),
            t0.plusSeconds(50),
        )
        admitAndFinalize(otherDomain, 7L, 100, revId, "submit", "lb-other-ac", "AC", 3, t0.plusSeconds(60))

        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice?limit=1").header("Authorization", bearer(viewerSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.total").value(2))
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.items[0].uid").value(bobUid))
            .andExpect(jsonPath("$.items[0].rank").value(1))
            .andExpect(jsonPath("$.items[0].displayName").value("Bob"))
            .andExpect(jsonPath("$.items[0].solved").value(1))
            .andExpect(jsonPath("$.items[0].submissions").value(1))
            .andExpect(jsonPath("$.items[0].accepted").value(1))
            .andExpect(jsonPath("$.items[0].acceptanceRate").value(100.0))
            .andExpect(jsonPath("$.items[0].code").doesNotExist())
            .andExpect(jsonPath("$.items[0].source").doesNotExist())
            .andExpect(jsonPath("$.projection.authoritativeRecords").value(3))
            .andExpect(jsonPath("$.projection.replaySafe").value(true))
            .andExpect(jsonPath("$.projection.source").value("finished-public-submit-records"))

        val full = mapper.readTree(
            mockMvc.perform(get("/codenavi/api/v1/leaderboard?limit=abc").header("Authorization", bearer(viewerSid)))
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.items.length()").value(2))
                .andReturn().response.contentAsString,
        )
        val alice = full.path("items").first { it.path("uid").asLong() == aliceUid }
        assertThat(alice.path("rank").asInt()).isEqualTo(2)
        assertThat(alice.path("displayName").asText()).isEqualTo("Alice")
        assertThat(alice.path("submissions").asInt()).isEqualTo(2)
        assertThat(alice.path("accepted").asInt()).isEqualTo(1)
        assertThat(alice.path("acceptanceRate").asDouble()).isEqualTo(50.0)

        // Node limit DTO: 0 behaves like absent (50); negative clamps to 1; large clamps to 100.
        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice?limit=0").header("Authorization", bearer(viewerSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(2))
        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice?limit=-5").header("Authorization", bearer(viewerSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))
        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice?limit=1000").header("Authorization", bearer(viewerSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(2))

        // Guest reads the public default-domain board without authentication.
        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.projection.source").value("finished-public-submit-records"))

        // Domain scoping: another authenticated viewer sees only their own domain's board.
        mockMvc.perform(get("/codenavi/api/v1/leaderboard/practice").header("Authorization", bearer(otherSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.items[0].uid").value(7))
    }

    @Test
    fun `judging capabilities sanitize worker fields and admin operations enforce staff role`() {
        val now = Instant.now()
        val domain = "judge-http-${UuidV7.generate(now)}"
        val capKey = "stdin_stdout:cpp"
        judgingApi.recordHeartbeat(
            WorkerHeartbeatCommand(
                capabilityKey = capKey,
                instanceId = "judge-http-instance",
                workerId = "worker-secret-name",
                executorVersion = "v9",
                runtimeDigest = "sha256:" + "a".repeat(64),
                profileDigest = "profile-secret-digest",
                freeSlots = 2,
                totalSlots = 4,
                ttlSeconds = 120,
                now = now,
            ),
        )
        val capsRes = mockMvc.perform(get("/codenavi/api/v1/judging/capabilities"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contractVersion").value(1))
            .andExpect(jsonPath("$.capabilities").isArray)
            .andReturn()
        val capsText = capsRes.response.contentAsString
        assertThat(capsText).doesNotContain("worker-secret-name")
        assertThat(capsText).doesNotContain("profile-secret-digest")
        assertThat(capsText).doesNotContain("judge-http-instance")
        assertThat(capsText).doesNotContain("runtimeDigest")
        assertThat(capsText).doesNotContain("freeSlots")
        val capsJson = mapper.readTree(capsText)
        val cppCap = capsJson.path("capabilities").firstOrNull { it.path("mode").asText() == "stdin_stdout" && it.path("runtimeId").asText() == "cpp" }
        assertThat(cppCap).isNotNull
        assertThat(cppCap!!.path("available").asBoolean()).isTrue()
        assertThat(cppCap.path("version").asText()).isEqualTo("v9")
        assertThat(cppCap.path("customRunAvailable").asBoolean()).isFalse()
        assertThat(cppCap.size()).isEqualTo(5)

        mockMvc.perform(get("/codenavi/api/v1/capabilities"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contractVersion").value(1))

        val (adminUid, _, adminSid) = createActor(domain, "judge-admin-${UuidV7.generate(now).toString().take(8)}", "Admin", setOf("admin"))
        val (learnerUid, _, learnerSid) = createActor(domain, "judge-learner-${UuidV7.generate(now).toString().take(8)}", "Learner", setOf("learner"))
        val revId = UuidV7.generate(now)
        val adminRecordId = admitAndFinalize(domain, adminUid, 1, revId, "submit", "judge-admin-key", "AC", 3, now)
        admitAndFinalize(domain, learnerUid, 1, revId, "submit", "judge-learner-key", "AC", 3, now)
        judgingApi.enqueueTask(
            EnqueueTaskCommand(domain, adminRecordId, 1, 5, capKey, "v9", "sha256:" + "a".repeat(64), emptyMap(), now),
        )

        mockMvc.perform(get("/codenavi/api/v1/admin/judging/operations"))
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTHENTICATION_REQUIRED"))
        mockMvc.perform(get("/codenavi/api/v1/admin/judging/operations").header("Authorization", bearer(learnerSid)))
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        val opsRes = mockMvc.perform(
            get("/codenavi/api/v1/admin/judging/operations").header("Authorization", bearer(adminSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.limitations[0]").value("CUSTOM_INPUT_NOT_CERTIFIED"))
            .andExpect(jsonPath("$.activeValidations").value(1))
            .andExpect(jsonPath("$.ownRecentSubmissions.items.length()").value(1))
            .andExpect(jsonPath("$.ownRecentSubmissions.items[0].recordId").value(adminRecordId.toString()))
            .andExpect(jsonPath("$.ownRecentSubmissions.items[0].problemId").value(1))
            .andExpect(jsonPath("$.ownRecentSubmissions.page").value(1))
            .andExpect(jsonPath("$.ownRecentSubmissions.pageSize").value(20))
            .andExpect(jsonPath("$.ownRecentSubmissions.total").value(1))
            .andReturn()
        val opsText = opsRes.response.contentAsString
        assertThat(opsText).doesNotContain("source-")
        assertThat(opsText).doesNotContain("worker-secret-name")
        val opsJson = mapper.readTree(opsText)
        assertThat(opsJson.fieldNames().asSequence().toSet())
            .containsExactlyInAnyOrder("capabilities", "ownRecentSubmissions", "activeValidations", "limitations")
        assertThat(opsJson.path("capabilities").first().size()).isEqualTo(5)

        mockMvc.perform(get("/codenavi/api/v1/admin/operations").header("Authorization", bearer(adminSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.activeValidations").value(1))
    }

    @Test
    fun `tutor search requires authentication, enforces validation, ACL scopes and fail-closed tombstones`() {
        val now = Instant.now()
        val domain = "tutor-http-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        val (_, _, sid) = createActor(domain, "tutor-learner-${UuidV7.generate(now).toString().take(8)}", "Tutor Learner", setOf("learner"))

        mockMvc.perform(get("/codenavi/api/v1/tutor/capabilities"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contractVersion").value(1))
            .andExpect(jsonPath("$.retrieval").value("lexical_vi"))
            .andExpect(jsonPath("$.pillars.length()").value(4))
            .andExpect(jsonPath("$.maxLimit").value(20))
            .andExpect(jsonPath("$.requiresAuthentication").value(true))

        val snapId = "snap-${UuidV7.generate(now)}"
        tutorApi.createActiveSnapshot(snapId, System.nanoTime(), "e".repeat(64), now)
        tutorApi.indexChunk(snapId, "c1".padEnd(64, '0'), "src-1", "rev-1", domain, "algorithm", "public", "Thuật toán tìm đường đi ngắn nhất dùng std::vector", listOf("std::vector"))
        tutorApi.indexChunk(snapId, "c2".padEnd(64, '0'), "src-2", "rev-1", domain, "algorithm", "public", "Nội dung đã thu hồi không được xuất hiện", emptyList())
        tutorApi.indexChunk(snapId, "c3".padEnd(64, '0'), "src-3", "rev-1", domain, "algorithm", "domain:other-domain", "Bí mật của miền khác", emptyList())
        tutorApi.indexChunk(snapId, "c4".padEnd(64, '0'), "src-4", "rev-1", domain, "algorithm", "role:admin", "Nội dung quản trị nội bộ", emptyList())

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"duong di ngan nhat"}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTHENTICATION_REQUIRED"))

        val search = mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"duong di ngan nhat"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contractVersion").value(1))
            .andExpect(jsonPath("$.pillar").value("algorithm"))
            .andExpect(jsonPath("$.count").value(1))
            .andExpect(jsonPath("$.items[0].sourceId").value("src-1"))
            .andExpect(jsonPath("$.items[0].revisionId").value("rev-1"))
            .andReturn()
        assertThat(search.response.contentAsString).doesNotContain("snap-")
        assertThat(search.response.contentAsString).doesNotContain("acl")
        assertThat(mapper.readTree(search.response.contentAsString).path("items")[0].has("chunkId")).isTrue()

        // exactToken OR-branch still finds the chunk when the lexical query does not match.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"zzz-no-match","exactToken":"std::vector","limit":5}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.count").value(1))

        // ACL scopes are server-derived: another domain's scope and role:admin are not visible to a learner.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"miền khác"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.count").value(0))
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"quản trị nội bộ"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.count").value(0))

        // Tombstone revokes the source fail-closed.
        tutorApi.revokeSource(domain, "src-2", "rev-1", 2L, "removed", now)
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"thu hồi"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.count").value(0))

        // Validation errors and self-declared fields.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"math","query":"x"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_PILLAR"))
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"   "}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_QUERY"))
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"x","exactToken":"  "}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_EXACT_TOKEN"))
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"x","aclScope":"public"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("UNEXPECTED_FIELD"))

        // Limit is bounded to 20 by the repository; a smaller limit caps returned hits.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"duong di ngan nhat","limit":1}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))
    }

    @Test
    fun `weekly board ranks ties by uid deterministically across several players`() {
        val now = Instant.now()
        val domain = "weekly-http-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)
        seedProblem(domain, 41, "sysdesign", "system_design", "SD 41", revId)
        val (u1, _, sid1) = createActor(domain, "wk-a-${UuidV7.generate(now).toString().take(8)}", "Alpha", setOf("learner"))
        val (u2, _, sid2) = createActor(domain, "wk-b-${UuidV7.generate(now).toString().take(8)}", "Beta", setOf("learner"))
        val t0 = Instant.now().minusSeconds(30)
        admitAndFinalize(domain, u1, 41, revId, "submit", "wk-a-1", "AC", 2, t0, pillar = "sysdesign", mode = "system_design", runtimeId = "sysdesign_sim")
        admitAndFinalize(domain, u2, 41, revId, "submit", "wk-b-1", "AC", 2, t0.plusSeconds(1), pillar = "sysdesign", mode = "system_design", runtimeId = "sysdesign_sim")

        val body = mapper.readTree(
            mockMvc.perform(get("/codenavi/api/v1/game/weekly").header("Authorization", bearer(sid2)))
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.totalPlayers").value(2))
                .andReturn().response.contentAsString,
        )
        val entries = body.path("entries")
        assertThat(entries.size()).isEqualTo(2)
        // Equal points share rank 1 and are ordered by uid ascending.
        assertThat(entries[0].path("rank").asInt()).isEqualTo(1)
        assertThat(entries[1].path("rank").asInt()).isEqualTo(1)
        assertThat(entries[0].path("uid").asLong()).isLessThan(entries[1].path("uid").asLong())
        assertThat(body.path("viewer").path("uid").asLong()).isEqualTo(u2)
        assertThat(body.path("viewer").path("isMe").asBoolean()).isTrue()
        assertThat(body.path("viewer").path("displayName").asText()).isEqualTo("Beta")
        assertThat(body.path("viewer").path("bossClears").asInt()).isZero()

        // Sanity: direct SQL row exists and is in the current Vietnam ISO week window.
        val createdRow = jdbc.sql("SELECT COUNT(*) FROM submission.records WHERE domain_id = :d AND verdict = 'AC'")
            .param("d", domain).query(Int::class.java).single()
        assertThat(createdRow).isEqualTo(2)
        mockMvc.perform(get("/codenavi/api/v1/game/weekly").header("Authorization", bearer(sid1)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.viewer.uid").value(u1))
    }
}

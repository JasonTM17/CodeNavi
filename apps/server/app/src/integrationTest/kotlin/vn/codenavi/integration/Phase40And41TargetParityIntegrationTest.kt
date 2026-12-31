package vn.codenavi.integration

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.HttpHeaders
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.transaction.event.TransactionPhase
import org.springframework.transaction.event.TransactionalEventListener
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.api.PublicationChangedEvent
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * PG17 integration tests verifying Phase 40 (standings projection, post-endAt unfreeze,
 * ETag/304/Cache-Control/Vary/Content-Disposition, ACM vs OI ordering, rejudge rebuild)
 * and Phase 41 (reviewer role, nullable active_revision_id archive/hide, post-commit events).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@Import(Phase40And41TargetParityIntegrationTest.MutableClockAndEventConfig::class)
class Phase40And41TargetParityIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var objectMapper: ObjectMapper
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var judgingApi: JudgingApi
    @Autowired private lateinit var leaderboardApi: LeaderboardApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var authoringApi: AuthoringApi
    @Autowired private lateinit var catalogService: CatalogService
    @Autowired private lateinit var mutableClock: MutableClock
    @Autowired private lateinit var publicationEvents: PublicationEventRecorder

    private fun bearer(sid: String): String = "Bearer codenavi-api.$sid"

    private fun isoMillis(instant: Instant): String = ISO_MILLIS.format(instant)

    private fun json(raw: String): JsonNode = objectMapper.readTree(raw)

    private fun createSession(
        domain: String,
        label: String,
        roles: Set<String>,
        now: Instant,
    ): Pair<CreatedUser, String> {
        val suffix = UuidV7.generate(now).toString().take(8)
        val user = identityApi.createUser(domain, "$label-$suffix", label, roles, now)
        val sid = "sid-$label-${UuidV7.generate(now)}"
        identityApi.createSession(domain, user.userId, user.uid, sid, "oidc", 7200, now)
        return user to sid
    }

    private fun admitAndFinalizeContestSubmit(
        domain: String,
        uid: Long,
        pid: Int,
        contestId: UUID,
        revisionId: UUID,
        key: String,
        verdict: String,
        score: BigDecimal?,
        submittedAt: Instant,
        finishedAt: Instant,
    ): UUID {
        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(
                domainId = domain,
                uid = uid,
                pid = pid,
                contestId = contestId,
                revisionId = revisionId,
                purpose = "submit",
                pillar = "algorithm",
                mode = "stdin_stdout",
                runtimeId = "cpp",
                idempotencyKey = key,
                sourceCode = "int main(){return 0;}",
            ),
            submittedAt,
        )
        val taskId = judgingApi.enqueueTask(
            EnqueueTaskCommand(
                domainId = domain,
                recordId = admitted.recordId,
                generation = admitted.generation,
                priority = 1,
                capabilityKey = "stdin_stdout:cpp:$domain",
                executorVersion = "go-runner-v1",
                runtimeDigest = "sha256:test",
                jobPayload = emptyMap(),
                now = submittedAt,
            ),
        )
        val claimed = judgingApi.claimNextTask(
            workerId = "w-p40",
            capabilityKey = "stdin_stdout:cpp:$domain",
            executorVersion = "go-runner-v1",
            runtimeDigest = "sha256:test",
            maxAllowedPriority = 50,
            leaseTtlSeconds = 60,
            now = finishedAt,
        )!!
        assertThat(claimed.taskId).isEqualTo(taskId)
        val outcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = claimed.taskId,
                attempt = claimed.attempt,
                leaseHash = claimed.leaseHash,
                revisionId = revisionId,
                verdict = verdict,
                score = score,
                stars = if (verdict == "AC") 3 else 0,
                publicResult = mapOf("verdict" to verdict),
                privateResult = emptyMap(),
                now = finishedAt,
            ),
        )
        assertThat(outcome).isEqualTo(FinalizeOutcome.ACCEPTED)
        return admitted.recordId
    }

    @Test
    fun `Phase 40 auto-projects on finalize and rejudge, unfreezes after endAt, enforces ETag 304 headers and ACM tie-break`() {
        val start = Instant.parse("2027-02-01T10:00:00Z")
        val freeze = Instant.parse("2027-02-01T10:30:00Z")
        val end = Instant.parse("2027-02-01T11:00:00Z")
        val domain = "default"
        mutableClock.set(start)

        val (admin, adminSid) = createSession(domain, "p40-admin", setOf("admin"), start)
        val (u1, u1Sid) = createSession(domain, "p40-u1", setOf("learner"), start)
        val (u2, u2Sid) = createSession(domain, "p40-u2", setOf("learner"), start)
        // C26a: rejudge validates targetRevisionId ownership through authoring.revisions.
        val revId = authoringApi.createRevision(domain, 1, 0, "a".repeat(64), emptyMap(), now = start)

        val createRes = mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"title":"Phase40 AutoProj","problemIds":[1,2],"startAt":"${isoMillis(start)}","freezeAt":"${isoMillis(freeze)}","endAt":"${isoMillis(end)}","penaltyMinutes":20}""",
                ),
        )
            .andExpect(status().isCreated)
            .andReturn()
        val cidStr = json(createRes.response.contentAsString).path("contestId").asText()
        val cid = UUID.fromString(cidStr)

        // Register both learners at contest start.
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cidStr/register")
                .header("Authorization", bearer(u1Sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cidStr/register")
                .header("Authorization", bearer(u2Sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        // 1. Pre-freeze AC for u1 (score 50), plus a WA with higher partial score 90 for u2 (ACM still ranks u1 first!).
        admitAndFinalizeContestSubmit(
            domain, u1.uid, 1, cid, revId, "p40-u1-p1-ac", "AC", BigDecimal("50.00"),
            start.plusSeconds(600), start.plusSeconds(605),
        )
        admitAndFinalizeContestSubmit(
            domain, u2.uid, 1, cid, revId, "p40-u2-p1-wa", "WA", BigDecimal("90.00"),
            start.plusSeconds(120), start.plusSeconds(125),
        )

        // 2. Frozen-window AC for u2 on both problems (10:35 & 10:40).
        val u2FrozenRecord = admitAndFinalizeContestSubmit(
            domain, u2.uid, 1, cid, revId, "p40-u2-p1-ac", "AC", BigDecimal("100.00"),
            freeze.plusSeconds(300), freeze.plusSeconds(305),
        )
        admitAndFinalizeContestSubmit(
            domain, u2.uid, 2, cid, revId, "p40-u2-p2-ac", "AC", BigDecimal("100.00"),
            freeze.plusSeconds(600), freeze.plusSeconds(605),
        )
        // Late submission at endAt must never count even after unfreeze.
        admitAndFinalizeContestSubmit(
            domain, u1.uid, 2, cid, revId, "p40-u1-p2-late", "AC", BigDecimal("100.00"),
            end, end.plusSeconds(5),
        )

        // 3. During FROZEN window [freezeAt, endAt): public read sees public_frozen (u1 first with 1 solved; u2 has 0).
        mutableClock.set(freeze.plusSeconds(660))
        val frozenRes1 = mockMvc.perform(get("/codenavi/api/v1/contests/$cidStr/scoreboard"))
            .andExpect(status().isOk)
            .andExpect(header().string(HttpHeaders.VARY, "Cookie, Authorization"))
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-cache"))
            .andExpect(header().doesNotExist(HttpHeaders.CONTENT_DISPOSITION))
            .andExpect(jsonPath("$.frozen").value(true))
            .andExpect(jsonPath("$.projection.mode").value("public_frozen"))
            .andExpect(jsonPath("$.rows[0].uid").value(u1.uid))
            .andExpect(jsonPath("$.rows[0].solvedCount").value(1))
            .andExpect(jsonPath("$.rows[1].uid").value(u2.uid))
            .andExpect(jsonPath("$.rows[1].solvedCount").value(0))
            .andReturn()
        val frozenEtag1 = frozenRes1.response.getHeader(HttpHeaders.ETAG)!!
        assertThat(frozenEtag1).startsWith("\"").endsWith("\"")

        // Advance clock inside frozen window -> generatedAt/serverNow differ, but ETag MUST stay identical and return 304!
        mutableClock.set(freeze.plusSeconds(690))
        mockMvc.perform(
            get("/codenavi/api/v1/contests/$cidStr/scoreboard")
                .header(HttpHeaders.IF_NONE_MATCH, frozenEtag1),
        )
            .andExpect(status().isNotModified)
            .andExpect(header().string(HttpHeaders.ETAG, frozenEtag1))
            .andExpect(header().string(HttpHeaders.VARY, "Cookie, Authorization"))
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-cache"))

        // Weak If-None-Match comparison also matches.
        mockMvc.perform(
            get("/codenavi/api/v1/contests/$cidStr/scoreboard")
                .header(HttpHeaders.IF_NONE_MATCH, "W/$frozenEtag1"),
        ).andExpect(status().isNotModified)

        // Export adds Content-Disposition attachment header.
        mockMvc.perform(get("/codenavi/api/v1/contests/$cidStr/scoreboard/export"))
            .andExpect(status().isOk)
            .andExpect(header().string(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"codenavi-contest-$cidStr-scoreboard.json\""))
            .andExpect(header().string(HttpHeaders.VARY, "Cookie, Authorization"))
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-cache"))

        // Staff full=true returns private, no-store and live standings (u2 leads with 2 solved); unauthorized cannot probe 304.
        mockMvc.perform(
            get("/codenavi/api/v1/contests/$cidStr/scoreboard")
                .param("full", "true")
                .header(HttpHeaders.IF_NONE_MATCH, "*"),
        ).andExpect(status().isUnauthorized)
        mockMvc.perform(
            get("/codenavi/api/v1/contests/$cidStr/scoreboard")
                .header("Authorization", bearer(u1Sid))
                .param("full", "true")
                .header(HttpHeaders.IF_NONE_MATCH, "*"),
        ).andExpect(status().isForbidden)

        mockMvc.perform(
            get("/codenavi/api/v1/contests/$cidStr/scoreboard")
                .header("Authorization", bearer(adminSid))
                .param("full", "true"),
        )
            .andExpect(status().isOk)
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-store"))
            .andExpect(header().string(HttpHeaders.VARY, "Cookie, Authorization"))
            .andExpect(jsonPath("$.frozen").value(false))
            .andExpect(jsonPath("$.projection.mode").value("staff_live"))
            .andExpect(jsonPath("$.rows[0].uid").value(u2.uid))
            .andExpect(jsonPath("$.rows[0].solvedCount").value(2))

        // 4. After endAt, public read MUST unfreeze automatically (staff_live, frozen=false, late >= endAt still excluded!).
        mutableClock.set(end.plusSeconds(1))
        val unfrozenRes = mockMvc.perform(get("/codenavi/api/v1/contests/$cidStr/scoreboard"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.frozen").value(false))
            .andExpect(jsonPath("$.cutoffAt").value(isoMillis(end)))
            .andExpect(jsonPath("$.projection.mode").value("staff_live"))
            .andExpect(jsonPath("$.rows[0].uid").value(u2.uid))
            .andExpect(jsonPath("$.rows[0].solvedCount").value(2))
            .andExpect(jsonPath("$.rows[1].uid").value(u1.uid))
            .andExpect(jsonPath("$.rows[1].solvedCount").value(1))
            .andReturn()
        val unfrozenEtag = unfrozenRes.response.getHeader(HttpHeaders.ETAG)!!
        assertThat(unfrozenEtag).isNotEqualTo(frozenEtag1)

        // 5. Rejudge u2's problem 1 AC -> WA: prepareRejudge immediately drops it via AFTER_COMMIT rebuild,
        //    then re-finalizing as WA leaves u2 with 1 solved (problem 2 only).
        mockMvc.perform(
            post("/codenavi/api/v1/admin/submissions/$u2FrozenRecord/rejudge")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        val enqueuedRejudge = jdbc.sql(
            """
            SELECT id, executor_version, runtime_digest
            FROM judging.tasks
            WHERE domain_id = :domainId AND record_id = :recordId AND generation = 3
            """.trimIndent(),
        )
            .param("domainId", domain)
            .param("recordId", u2FrozenRecord)
            .query { rs, _ ->
                Triple(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("executor_version"),
                    rs.getString("runtime_digest"),
                )
            }
            .single()
        // The HTTP dispatcher enqueues on the shared global capability; drop leftover pending
        // tasks from earlier tests so this claim deterministically picks the new rejudge task.
        jdbc.sql(
            """
            UPDATE judging.tasks SET status = 'cancelled'
            WHERE capability_key = 'stdin_stdout:cpp' AND status = 'pending' AND id <> :id
            """.trimIndent(),
        )
            .param("id", enqueuedRejudge.first)
            .update()
        val rejudgeClaim = judgingApi.claimNextTask(
            "w-p40",
            "stdin_stdout:cpp",
            enqueuedRejudge.second,
            enqueuedRejudge.third,
            50,
            60,
            end.plusSeconds(3),
        )!!
        assertThat(rejudgeClaim.taskId).isEqualTo(enqueuedRejudge.first)
        judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = rejudgeClaim.taskId,
                attempt = rejudgeClaim.attempt,
                leaseHash = rejudgeClaim.leaseHash,
                revisionId = revId,
                verdict = "WA",
                score = BigDecimal("0.00"),
                stars = 0,
                publicResult = mapOf("verdict" to "WA"),
                privateResult = emptyMap(),
                now = end.plusSeconds(4),
            ),
        )

        mockMvc.perform(get("/codenavi/api/v1/contests/$cidStr/scoreboard"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.rows[0].uid").value(u1.uid))
            .andExpect(jsonPath("$.rows[0].solvedCount").value(1))
            .andExpect(jsonPath("$.rows[1].uid").value(u2.uid))
            .andExpect(jsonPath("$.rows[1].solvedCount").value(1))

        // 6. Admin rebuild endpoint auth gates and idempotence.
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cidStr/scoreboard/rebuild")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isUnauthorized)
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cidStr/scoreboard/rebuild")
                .header("Authorization", bearer(u1Sid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isForbidden)
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$cidStr/scoreboard/rebuild")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contestId").value(cidStr))
            .andExpect(jsonPath("$.publicFrozenCount").value(2))
            .andExpect(jsonPath("$.staffLiveCount").value(2))

        // Verify OI scoring mode gate via rules.scoring="oi".
        jdbc.sql(
            """UPDATE contest.contests SET rules = jsonb_set(rules, '{scoring}', '"oi"'::jsonb) WHERE domain_id = :d AND id = :id""",
        ).param("d", domain).param("id", cid).update()
        val oiStandings = leaderboardApi.getStandings(domain, cid, "staff_live", 10, "oi")
        assertThat(oiStandings.first().uid).isEqualTo(u2.uid) // u2 score 100.00 > u1 score 50.00
        assertThat(admin.uid).isGreaterThan(0L)
    }

    @Test
    fun `Phase 41 enforces reviewer role, clears active_revision_id and hides catalog on archive, emits post-commit events`() {
        val now = Instant.parse("2027-02-02T09:00:00Z")
        mutableClock.set(now)
        val domain = "p41-${UuidV7.generate(now)}"
        val (_, authorSid) = createSession(domain, "p41-author", setOf("author"), now)
        val (reviewer, reviewerSid) = createSession(domain, "p41-reviewer", setOf("reviewer"), now)
        val (_, adminSid) = createSession(domain, "p41-admin", setOf("admin"), now)

        // Confirm Flyway V0015 made authoring.publications.active_revision_id nullable.
        val isNullable = jdbc.sql(
            """
            SELECT is_nullable FROM information_schema.columns
            WHERE table_schema = 'authoring' AND table_name = 'publications' AND column_name = 'active_revision_id'
            """.trimIndent(),
        ).query(String::class.java).single()
        assertThat(isNullable).isEqualTo("YES")

        val manifest = """
            {
              "title":"Phase41 Problem",
              "mode":"stdin_stdout",
              "difficulty":"easy",
              "runtimes":["cpp"],
              "tags":["graph"],
              "statement":{"vi":"Đề bài.","en":"Statement."},
              "samples":[{"input":"1\n","expected":"1\n"}],
              "starterCode":{"cpp":"int main(){}"},
              "referenceSolutions":{"cpp":"SECRET_REF_P41"},
              "mutantSolutions":{"cpp":["SECRET_MUT_P41"]},
              "testcases":[{"id":"t1","hidden":true,"input":"2\n","expected":"2\n"}],
              "hiddenNote":"SECRET_HIDDEN_P41"
            }
        """.trimIndent()

        publicationEvents.clear()
        val created = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifest}"""),
        ).andExpect(status().isCreated).andReturn()
        val pid = json(created.response.contentAsString).path("problemId").asInt()
        val rid1 = json(created.response.contentAsString).path("revisionId").asText()

        // Reviewer can read list/preview/public-export/metadata of hidden draft problem, with NO manifest and NO secrets.
        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions")
                .header("Authorization", bearer(reviewerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))

        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/preview")
                .header("Authorization", bearer(reviewerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.title").value("Phase41 Problem"))

        val revExport = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/export")
                .header("Authorization", bearer(reviewerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(header().string(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"codenavi-$pid-public.json\""))
            .andReturn()
        assertThat(revExport.response.contentAsString).doesNotContain("SECRET_REF_P41", "SECRET_MUT_P41", "SECRET_HIDDEN_P41")

        val reviewerDetail = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1")
                .header("Authorization", bearer(reviewerSid))
                .param("reason", "editorial check"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.revisionId").value(rid1))
            .andExpect(jsonPath("$.manifest").doesNotExist())
            .andExpect(jsonPath("$.preview.title").value("Phase41 Problem"))
            .andExpect(jsonPath("$.createdAt").exists())
            .andExpect(jsonPath("$.updatedAt").exists())
            .andReturn()
        assertThat(reviewerDetail.response.contentAsString).doesNotContain("SECRET_REF_P41", "SECRET_MUT_P41", "SECRET_HIDDEN_P41")

        // Reviewer is rejected with 403 on full export and every mutating route.
        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/export")
                .header("Authorization", bearer(reviewerSid))
                .param("full", "true"),
        ).andExpect(status().isForbidden)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(reviewerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifest}"""),
        ).andExpect(status().isForbidden)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions")
                .header("Authorization", bearer(reviewerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifest}"""),
        ).andExpect(status().isForbidden)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/import")
                .header("Authorization", bearer(reviewerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifest}"""),
        ).andExpect(status().isForbidden)
        for (action in listOf("validate", "publish", "archive", "restore")) {
            mockMvc.perform(
                post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/$action")
                    .header("Authorization", bearer(reviewerSid))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{}"),
            ).andExpect(status().isForbidden)
        }

        // Seed matching catalog row so publish/archive visibility toggling + cache invalidation are verified end-to-end.
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain,
                docId = pid,
                slug = "p41-$pid",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "Phase41 Problem",
                tags = listOf("graph"),
                activeRevisionId = UUID.fromString(rid1),
                sortKey = pid,
                visibility = "draft",
            ),
            now,
        )

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/validate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        // Publish emits post-commit event and exposes catalog row.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/publish")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p41-pub-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":0,"reason":"launch"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.publicationVersion").value(1))

        assertThat(problemReadPort.findPublishedByDocId(domain, pid)).isNotNull
        // Populate CatalogService detail cache so we can verify post-commit archive invalidates it.
        assertThat(catalogService.getPublicDetail(domain, pid).docId).isEqualTo(pid)
        assertThat(publicationEvents.eventsFor(domain, pid).map { it.status }).containsExactly("published")

        // Stale expectedVersion rolls back with PUBLICATION_EPOCH_CONFLICT and emits NO event.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/archive")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":0,"reason":"stale"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("PUBLICATION_EPOCH_CONFLICT"))
        assertThat(publicationEvents.eventsFor(domain, pid)).hasSize(1)

        // Archiving the active revision clears authoring.publications.active_revision_id and hides catalog.problems.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/archive")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p41-arc-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":1,"reason":"retire"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("archived"))
            .andExpect(jsonPath("$.publicationVersion").value(2))

        val activePtr = jdbc.sql(
            "SELECT active_revision_id FROM authoring.publications WHERE domain_id = :d AND problem_id = :p",
        ).param("d", domain).param("p", pid).query(UUID::class.java).optional().orElse(null)
        assertThat(activePtr).isNull()

        val visibility = jdbc.sql(
            "SELECT visibility FROM catalog.problems WHERE domain_id = :d AND doc_id = :p",
        ).param("d", domain).param("p", pid).query(String::class.java).single()
        assertThat(visibility).isEqualTo("archived")
        assertThat(problemReadPort.findPublishedByDocId(domain, pid)).isNull()
        assertThatThrownBy { catalogService.getPublicDetail(domain, pid) }
            .isInstanceOf(NotFoundError::class.java)
        assertThat(problemReadPort.isAccessible(domain, pid, includeDrafts = false)).isFalse()

        // A23: restore re-enters as draft, emits a post-commit event, and does not re-expose the catalog row.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/restore")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":2,"reason":"restore"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("draft"))
            .andExpect(jsonPath("$.publicationVersion").value(3))
        assertThat(problemReadPort.findPublishedByDocId(domain, pid)).isNull()

        // Re-validate the restored draft before it can be published again.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/validate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("validated"))

        // Re-publishing after archive restores pointer and catalog visibility.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/publish")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":3,"reason":"relaunch"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.publicationVersion").value(4))
        assertThat(problemReadPort.findPublishedByDocId(domain, pid)?.activeRevisionId).isEqualTo(UUID.fromString(rid1))

        assertThat(publicationEvents.eventsFor(domain, pid).map { it.status })
            .containsExactly("published", "archived", "draft", "published")

        // Audit trail records reviewer's read with actorRole="reviewer".
        val auditRes = mockMvc.perform(
            get("/codenavi/api/v1/admin/audit/logs")
                .header("Authorization", bearer(adminSid))
                .param("limit", "50"),
        ).andExpect(status().isOk).andReturn()
        val reviewerRead = json(auditRes.response.contentAsString).path("items")
            .firstOrNull { it.path("uid").asLong() == reviewer.uid && it.path("action").asText() == "revision.private-read" }
        assertThat(reviewerRead).isNotNull
    }

    class MutableClock(@Volatile private var current: Instant) : Clock() {
        fun set(instant: Instant) {
            current = instant
        }

        override fun getZone(): ZoneId = ZoneOffset.UTC
        override fun withZone(zone: ZoneId): Clock = this
        override fun instant(): Instant = current
    }

    class PublicationEventRecorder {
        private val events = CopyOnWriteArrayList<PublicationChangedEvent>()

        @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
        fun onEvent(event: PublicationChangedEvent) {
            events.add(event)
        }

        fun clear() = events.clear()

        fun eventsFor(domainId: String, problemId: Int): List<PublicationChangedEvent> =
            events.filter { it.domainId == domainId && it.problemId == problemId }
    }

    @TestConfiguration
    open class MutableClockAndEventConfig {
        @Bean
        @Primary
        open fun mutableClock(): MutableClock = MutableClock(Instant.parse("2027-02-01T10:00:00Z"))

        @Bean
        open fun publicationEventRecorder(): PublicationEventRecorder = PublicationEventRecorder()
    }

    companion object {
        private val ISO_MILLIS: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    }
}

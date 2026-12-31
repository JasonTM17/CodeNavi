package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.CreateContestCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.UuidV7
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

/**
 * Real PostgreSQL 17 + Spring MockMvc integration test for Phase 82:
 * - Server-derived 6D Tutor Policy PDP wired to live Identity, Catalog, and Contest state.
 * - Client-spoofed policy dimensions rejected as UNEXPECTED_FIELD.
 * - Owner sign-off #6=B enforced: static approved hints only, llmDispatchAllowed=false.
 * - Active contest locks learner tutor policy and lexical search while staff retains access.
 * - Field-level erasure removes draft/codeSelection, revokes consent, writes platform.erasure_tombstones
 *   and tutor.erasure_runs without touching unrelated learners.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class Phase82TutorPolicyAndErasureIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var contestApi: ContestApi

    private fun bearer(sid: String): String = "Bearer codenavi-api.$sid"

    private fun createActor(domain: String, username: String, roles: Set<String>): Pair<Long, String> {
        val now = Instant.now()
        val user = identityApi.createUser(domain, username, username, roles, now)
        val sid = "p82-${UuidV7.generate(now)}"
        identityApi.createSession(domain, user.userId, user.uid, sid, "cookie", 3600, now.minusSeconds(60))
        return user.uid to sid
    }

    @Test
    fun `policy endpoint derives context from live session catalog and contest state and blocks spoofing`() {
        val domain = "p82-policy-${UUID.randomUUID().toString().take(8)}"
        val now = Instant.now()
        val (studentUid, studentSid) = createActor(domain, "student1", setOf("learner"))
        val (_, authorSid) = createActor(domain, "author1", setOf("author"))
        val (_, adminSid) = createActor(domain, "admin1", setOf("admin"))

        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain,
                docId = 8201,
                slug = "p82-published",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "Published Problem",
                tags = listOf("algo"),
                activeRevisionId = UUID.randomUUID(),
                sortKey = 8201,
                visibility = "published",
            ),
            now,
        )

        // Guest denied fail-closed (0 model calls, static only).
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"learn"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contentEmitted").value(false))
            .andExpect(jsonPath("$.modelCalls").value(0))
            .andExpect(jsonPath("$.initial.decision").value("DENY"))
            .andExpect(jsonPath("$.initial.llmDispatchAllowed").value(false))

        // Spoofed role/contestActive/llmDispatchAllowed rejected 400 UNEXPECTED_FIELD.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"learn","role":"admin","llmDispatchAllowed":true}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("UNEXPECTED_FIELD"))

        // A12: absent consent fails closed; grant explicit opt-in consent for the actors
        // before asserting allowed turns (real Game progression caps hints at tier 1 until opened).
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"learn"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contentEmitted").value(false))
            .andExpect(jsonPath("$.initial.reason").value("consent-not-granted"))
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"consentState":"granted"}"""),
        ).andExpect(status().isOk)
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8299,"consentState":"granted"}"""),
        ).andExpect(status().isOk)
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8299,"consentState":"granted"}"""),
        ).andExpect(status().isOk)
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"consentState":"granted"}"""),
        ).andExpect(status().isOk)

        // Student learn on published problem allowed with static hint only (6=B).
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"learn"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.contentEmitted").value(true))
            .andExpect(jsonPath("$.hintBody").value("STATIC_HINT_TIER_1"))
            .andExpect(jsonPath("$.modelCalls").value(0))
            .andExpect(jsonPath("$.initial.productionStaticHintsOnly").value(true))
            .andExpect(jsonPath("$.initial.llmDispatchAllowed").value(false))

        // Unpublished problem (8299 not seeded): student denied, author allowed.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8299,"mode":"learn"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.initial.decision").value("DENY"))
            .andExpect(jsonPath("$.initial.reason").value("unpublished-not-visible"))

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8299,"mode":"learn"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.initial.decision").value("ALLOW"))

        // Exam mode locked for everyone including admin.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"exam"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.initial.decision").value("DENY"))
            .andExpect(jsonPath("$.initial.reason").value("exam-mode-locked"))

        // Active contest locks a registered student on policy AND lexical search, while admin stays allowed.
        val activeContestId = contestApi.createContestWithRules(
            CreateContestCommand(
                domainId = domain,
                title = "Phase 82 Active Contest",
                description = "Live contest lock test",
                problemIds = listOf(8201),
                startAt = now.minus(5, ChronoUnit.MINUTES),
                freezeAt = null,
                endAt = now.plus(30, ChronoUnit.MINUTES),
                penaltyMinutes = 20,
                createdByUid = studentUid,
                now = now,
            ),
        )
        contestApi.register(domain, activeContestId, studentUid, now)

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"practice"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.initial.decision").value("DENY"))
            .andExpect(jsonPath("$.initial.reason").value("contest-active-locked"))

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/search")
                .header("Authorization", bearer(studentSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"pillar":"algorithm","query":"bfs"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("TUTOR_LOCKED_DURING_CONTEST"))

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/policy/evaluate")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":8201,"mode":"practice"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.initial.decision").value("ALLOW"))
            // A12: hint cap is the learner's real opened tier (base tier 1), not a hardcoded 4.
            .andExpect(jsonPath("$.initial.maxHintTier").value(1))
    }

    @Test
    fun `field level erasure deletes learner draft and code selection writes tombstone and keeps other learner intact`() {
        val domain = "p82-erase-${UUID.randomUUID().toString().take(8)}"
        val (u1, s1) = createActor(domain, "alice", setOf("learner"))
        val (u2, s2) = createActor(domain, "bob", setOf("learner"))

        // Alice and Bob both store opt-in tutor context records.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(s1))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":1,"consentState":"granted","draftQuestion":"Why O(n)?","codeSelectionOptIn":"return x + 1"}"""),
        ).andExpect(status().isOk)

        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/consent")
                .header("Authorization", bearer(s2))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"problemId":1,"consentState":"granted","draftQuestion":"Keep Bob intact","codeSelectionOptIn":"let y = 2"}"""),
        ).andExpect(status().isOk)

        // Alice cannot erase Bob's data.
        mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/erase")
                .header("Authorization", bearer(s1))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"targetUid":$u2}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Alice erases her own tutor context fields.
        val eraseBody = mockMvc.perform(
            post("/codenavi/api/v1/tutor/privacy/erase")
                .header("Authorization", bearer(s1))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"reason":"user-requested-deletion"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.erasedRowCount").value(1))
            .andExpect(jsonPath("$.subjectHash").value(CryptoDigest.sha256Hex("$domain:$u1")))
            .andReturn().response.contentAsString
        val json = mapper.readTree(eraseBody)
        val tombstoneId = json.get("tombstoneId").asLong()
        assertThat(tombstoneId).isGreaterThan(0L)

        // Verify Alice's fields are NULLed & consent revoked; Bob is untouched.
        val aliceRow = jdbc.sql(
            "SELECT consent_state, draft_question, code_selection_opt_in, erased_at FROM tutor.learner_context_records WHERE domain_id = :d AND uid = :u",
        ).param("d", domain).param("u", u1).query { rs, _ ->
            mapOf(
                "consent" to rs.getString("consent_state"),
                "draft" to rs.getString("draft_question"),
                "code" to rs.getString("code_selection_opt_in"),
                "erasedAt" to rs.getTimestamp("erased_at"),
            )
        }.single()
        assertThat(aliceRow["consent"]).isEqualTo("revoked")
        assertThat(aliceRow["draft"]).isNull()
        assertThat(aliceRow["code"]).isNull()
        assertThat(aliceRow["erasedAt"]).isNotNull()

        val bobDraft = jdbc.sql(
            "SELECT draft_question FROM tutor.learner_context_records WHERE domain_id = :d AND uid = :u",
        ).param("d", domain).param("u", u2).query(String::class.java).single()
        assertThat(bobDraft).isEqualTo("Keep Bob intact")

        // Verify tombstone + audit run exist.
        val tombCount = jdbc.sql(
            "SELECT COUNT(*) FROM platform.erasure_tombstones WHERE id = :id AND domain_id = :d AND subject_hash = :h",
        ).param("id", tombstoneId).param("d", domain).param("h", CryptoDigest.sha256Hex("$domain:$u1"))
            .query(Long::class.java).single()
        assertThat(tombCount).isEqualTo(1L)

        val runCount = jdbc.sql(
            "SELECT COUNT(*) FROM tutor.erasure_runs WHERE domain_id = :d AND tombstone_id = :id AND erased_row_count = 1",
        ).param("d", domain).param("id", tombstoneId).query(Long::class.java).single()
        assertThat(runCount).isEqualTo(1L)
    }
}

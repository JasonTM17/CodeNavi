package vn.codenavi.integration

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.hamcrest.Matchers.nullValue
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
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Real Spring Boot + MockMvc + PostgreSQL 17 integration coverage for the
 * submission HTTP surface: authenticated cookie+CSRF admission, idempotent
 * replay/conflict, sample/custom runs, ownership and staff cancellation,
 * staff rejudge and private-field-safe detail reads.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class SubmissionHttpIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var authService: AuthService
    @Autowired private lateinit var jdbc: JdbcClient

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Autowired private lateinit var identityApi: IdentityApi

    @Autowired private lateinit var problemReadPort: ProblemReadPort

    @Autowired private lateinit var submissionApi: SubmissionApi

    @Autowired private lateinit var authoringApi: AuthoringApi

    @Test
    fun `submit replay conflict validation and sample or custom runs are durable over HTTP`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-sub-$suffix"
        val revId = authoringApi.createRevision(domain, 501, 0, "1".repeat(64), emptyMap(), now = now)
        seedProblem(domain, 501, revId, now)
        val learner = createUser(domain, "learner-$suffix", setOf("learner"), now)
        val sid = newSession(domain, learner, "cookie", now)
        val csrf = "csrf-$suffix"

        val source = "int main(){return 0;}"
        val submitBody = submitJson(501, revId, "cpp", source, "http-submit-key-1")

        val first = postWithCookie("/codenavi/api/v1/submissions", sid, csrf, submitBody)
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.problemId").value(501))
            .andExpect(jsonPath("$.purpose").value("submit"))
            .andExpect(jsonPath("$.lifecycle").value("queued"))
            .andExpect(jsonPath("$.verdict").doesNotExist())
            .andExpect(jsonPath("$.sequence").value(1))
            .andExpect(jsonPath("$.replayed").value(false))
            .andReturn()
        val recordId = UUID.fromString(json(first.response.contentAsString).path("recordId").asText())

        assertThat(count("submission.records", domain)).isEqualTo(1)
        assertThat(count("submission.operations", domain)).isEqualTo(1)
        assertThat(count("submission.outbox_events", domain)).isEqualTo(1)
        val storedSource = jdbc.sql("SELECT source_code FROM submission.record_payloads WHERE record_id = :rid")
            .param("rid", recordId)
            .query(String::class.java)
            .single()
        assertThat(storedSource).isEqualTo(source)

        // Exact replay returns the same record, same receipt and no extra rows.
        postWithCookie("/codenavi/api/v1/submissions", sid, csrf, submitBody)
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.recordId").value(recordId.toString()))
            .andExpect(jsonPath("$.lifecycle").value("queued"))
            .andExpect(jsonPath("$.replayed").value(true))
        assertThat(count("submission.records", domain)).isEqualTo(1)
        assertThat(count("submission.operations", domain)).isEqualTo(1)
        assertThat(count("submission.outbox_events", domain)).isEqualTo(1)

        // Same key with changed source is a conflict and leaves the ledger untouched.
        postWithCookie(
            "/codenavi/api/v1/submissions",
            sid,
            csrf,
            submitJson(501, revId, "cpp", "int main(){return 1;}", "http-submit-key-1"),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("IDEMPOTENCY_CONFLICT"))
        assertThat(count("submission.records", domain)).isEqualTo(1)

        // CSRF is enforced for cookie-auth unsafe requests.
        mockMvc.perform(
            post("/codenavi/api/v1/submissions")
                .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", csrf))
                .contentType(MediaType.APPLICATION_JSON)
                .content(submitBody),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        // Unauthenticated, malformed and unknown-problem requests are rejected.
        mockMvc.perform(
            post("/codenavi/api/v1/submissions")
                .contentType(MediaType.APPLICATION_JSON)
                .content(submitBody),
        )
            .andExpect(status().isUnauthorized)

        postWithCookie(
            "/codenavi/api/v1/submissions",
            sid,
            csrf,
            """{"problemId":501,"revisionId":"$revId","runtimeId":"cpp","idempotencyKey":"http-bad-key-1"}""",
        )
            .andExpect(status().isBadRequest)

        postWithCookie(
            "/codenavi/api/v1/submissions",
            sid,
            csrf,
            submitJson(999_999, revId, "cpp", source, "http-unknown-problem-key"),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_NOT_FOUND"))

        // Sample run records purpose=run and run_kind=sample.
        postWithCookie(
            "/codenavi/api/v1/submissions/runs",
            sid,
            csrf,
            submitJson(501, revId, "python", "print(2 + 2)", "http-run-key-1"),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.purpose").value("run"))
            .andExpect(jsonPath("$.runKind").value("sample"))
            .andExpect(jsonPath("$.lifecycle").value("queued"))
        val sampleRunId = jdbc.sql(
            "SELECT id FROM submission.records WHERE domain_id = :d AND purpose = 'run' AND run_kind = 'sample'",
        )
            .param("d", domain)
            .query(UUID::class.java)
            .single()
        assertThat(
            jdbc.sql("SELECT custom_input FROM submission.record_payloads WHERE record_id = :rid")
                .param("rid", sampleRunId)
                .query(String::class.java)
                .optional()
                .orElse(null),
        ).isNull()

        // Custom run stores canonical custom input without creating a graded submission.
        postWithCookie(
            "/codenavi/api/v1/submissions/runs",
            sid,
            csrf,
            submitJson(
                501, revId, "python", "print(input())", "http-run-custom-key",
                extra = mapOf("input" to "1 2\n"),
            ),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.purpose").value("run"))
            .andExpect(jsonPath("$.runKind").value("custom"))
        val customRunId = jdbc.sql(
            "SELECT id FROM submission.records WHERE domain_id = :d AND purpose = 'run' AND run_kind = 'custom'",
        )
            .param("d", domain)
            .query(UUID::class.java)
            .single()
        val customInput = jdbc.sql("SELECT custom_input FROM submission.record_payloads WHERE record_id = :rid")
            .param("rid", customRunId)
            .query(String::class.java)
            .single()
        assertThat(customInput).isEqualTo("1 2\n")
    }

    @Test
    fun `cancel enforces ownership and generation fences while rejudge enforces staff roles`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-action-$suffix"
        // C26a: rejudge validates targetRevisionId ownership through authoring.revisions.
        val revId = authoringApi.createRevision(domain, 502, 0, "2".repeat(64), emptyMap(), now = now)
        val rev2 = authoringApi.createRevision(domain, 502, 0, "3".repeat(64), emptyMap(), now = now.plusSeconds(5))
        seedProblem(domain, 502, revId, now)

        val owner = createUser(domain, "owner-$suffix", setOf("learner"), now)
        val other = createUser(domain, "other-$suffix", setOf("learner"), now)
        val admin = createUser(domain, "admin-$suffix", setOf("admin"), now)
        val ownerSid = newSession(domain, owner, "cookie", now)
        val otherSid = newSession(domain, other, "cookie", now)
        val adminSid = newSession(domain, admin, "cookie", now)
        val csrf = "csrf-$suffix"

        val rec1 = admit(domain, ownerSid, csrf, 502, revId, "http-cancel-key-1")
        val rec2 = admit(domain, ownerSid, csrf, 502, revId, "http-cancel-key-2")

        // Another learner cannot cancel or rejudge someone else's record.
        postWithCookie("/codenavi/api/v1/submissions/$rec1/cancel", otherSid, csrf, null)
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))
        postWithCookie(
            "/codenavi/api/v1/admin/submissions/$rec1/rejudge",
            otherSid,
            csrf,
            """{"revisionId":"$revId"}""",
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Guest cannot cancel.
        mockMvc.perform(post("/codenavi/api/v1/submissions/$rec1/cancel"))
            .andExpect(status().isUnauthorized)

        // Owner cancels once; repeat cancel is a 409, not a silent success.
        postWithCookie("/codenavi/api/v1/submissions/$rec1/cancel", ownerSid, csrf, null)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.recordId").value(rec1.toString()))
            .andExpect(jsonPath("$.lifecycle").value("cancelled"))
            .andExpect(jsonPath("$.generation").value(2))
            .andExpect(jsonPath("$.sequence").value(2))
            .andExpect(jsonPath("$.cancelled").value(true))
        assertThat(recordLifecycle(rec1)).isEqualTo("cancelled")
        postWithCookie("/codenavi/api/v1/submissions/$rec1/cancel", ownerSid, csrf, null)
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("RECORD_NOT_CANCELLABLE"))

        // Admin rejudges the terminal record onto a new revision.
        postWithCookie(
            "/codenavi/api/v1/admin/submissions/$rec1/rejudge",
            adminSid,
            csrf,
            """{"revisionId":"$rev2"}""",
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.recordId").value(rec1.toString()))
            .andExpect(jsonPath("$.lifecycle").value("queued"))
            .andExpect(jsonPath("$.generation").value(3))
            .andExpect(jsonPath("$.targetRevisionId").value(rev2.toString()))
            .andExpect(jsonPath("$.status").value("queued"))
        assertThat(recordLifecycle(rec1)).isEqualTo("queued")
        val rejudgedRevision = jdbc.sql(
            "SELECT revision_id, verdict, score, stars FROM submission.records WHERE id = :rid",
        )
            .param("rid", rec1)
            .query { rs, _ ->
                listOf(
                    rs.getObject("revision_id", UUID::class.java),
                    rs.getString("verdict"),
                    rs.getBigDecimal("score"),
                    rs.getObject("stars"),
                )
            }
            .single()
        assertThat(rejudgedRevision[0]).isEqualTo(rev2)
        assertThat(rejudgedRevision[1]).isNull()
        assertThat(rejudgedRevision[2]).isNull()
        assertThat(rejudgedRevision[3]).isNull()

        // Rejudging an active queued attempt is rejected by lifecycle fence.
        postWithCookie(
            "/codenavi/api/v1/admin/submissions/$rec1/rejudge",
            adminSid,
            csrf,
            "{}",
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("ATTEMPT_STILL_ACTIVE"))

        // Staff cancellation is allowed for another owner's record.
        postWithCookie("/codenavi/api/v1/submissions/$rec2/cancel", adminSid, csrf, null)
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.lifecycle").value("cancelled"))
            .andExpect(jsonPath("$.generation").value(2))

        // Batch rejudge creates a durable rejudge_batches row anchored on the record's problem.
        postWithCookie(
            "/codenavi/api/v1/admin/submissions/$rec2/rejudge",
            adminSid,
            csrf,
            """{"problemId":502,"targetRevisionId":"$revId","reason":"rejudge after checker fix"}""",
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.batchId").exists())
            .andExpect(jsonPath("$.problemId").value(502))
            .andExpect(jsonPath("$.status").value("queued"))
        val batchCount = jdbc.sql(
            "SELECT COUNT(*) FROM submission.rejudge_batches WHERE domain_id = :d AND problem_id = 502 AND requested_by = :uid",
        )
            .param("d", domain)
            .param("uid", admin.uid)
            .query(Int::class.java)
            .single()
        assertThat(batchCount).isEqualTo(1)
    }

    @Test
    fun `record detail is owner scoped and never exposes private judge results`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-detail-$suffix"
        val revId = authoringApi.createRevision(domain, 503, 0, "4".repeat(64), emptyMap(), now = now)
        seedProblem(domain, 503, revId, now)
        val owner = createUser(domain, "detail-owner-$suffix", setOf("learner"), now)
        val other = createUser(domain, "detail-other-$suffix", setOf("learner"), now)
        val ownerSid = newSession(domain, owner, "cookie", now)
        val otherSid = newSession(domain, other, "cookie", now)
        val csrf = "csrf-$suffix"

        val recordId = admit(domain, ownerSid, csrf, 503, revId, "http-detail-key-1")
        val finalized = submissionApi.finalizeRecord(
            FinalizeRecordCommand(
                domainId = domain,
                recordId = recordId,
                expectedGeneration = 1,
                revisionId = revId,
                verdict = "AC",
                score = BigDecimal("100.00"),
                stars = 3,
                publicResult = mapOf("verdict" to "AC", "passed" to 2, "total" to 2),
                privateResult = mapOf("secret" to "hidden-case-42", "expected" to "PRIVATE-EXPECTED"),
                now = now.plusSeconds(1),
            ),
        )
        assertThat(finalized).isTrue()
        val privateStored = jdbc.sql(
            "SELECT private_result::text FROM submission.record_private_results WHERE record_id = :rid",
        )
            .param("rid", recordId)
            .query(String::class.java)
            .single()
        assertThat(privateStored).contains("hidden-case-42")

        val ownerDetail = mockMvc.perform(
            get("/codenavi/api/v1/submissions/$recordId").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.recordId").value(recordId.toString()))
            .andExpect(jsonPath("$.lifecycle").value("finished"))
            .andExpect(jsonPath("$.verdict").value("AC"))
            .andExpect(jsonPath("$.score").value(100.00))
            .andExpect(jsonPath("$.stars").value(3))
            .andExpect(jsonPath("$.revisionId").value(revId.toString()))
            .andExpect(jsonPath("$.privateResult").doesNotExist())
            .andExpect(jsonPath("$.private_result").doesNotExist())
            .andExpect(jsonPath("$.sourceCode").doesNotExist())
            // A15: owner-scoped detail exposes the learner's own source while it is not erased.
            .andExpect(jsonPath("$.source").value("int main(){return 0;}"))
            .andReturn()
        val ownerBody = ownerDetail.response.contentAsString
        assertThat(ownerBody).doesNotContain("hidden-case-42")
        assertThat(ownerBody).doesNotContain("PRIVATE-EXPECTED")
        assertThat(ownerBody).doesNotContain("privateResult")
        assertThat(ownerBody).doesNotContain("private_result")

        // Other learners cannot read someone else's record.
        mockMvc.perform(
            get("/codenavi/api/v1/submissions/$recordId").cookie(Cookie("codenavi_sid", otherSid)),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("RECORD_NOT_FOUND"))

        // History is owner-scoped and keeps the same private-free projection.
        val history = mockMvc.perform(
            get("/codenavi/api/v1/submissions").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$[0].recordId").value(recordId.toString()))
            .andExpect(jsonPath("$[0].problemId").value(503))
            .andExpect(jsonPath("$[0].sequence").value(2))
            .andExpect(jsonPath("$[0].lifecycle").value("finished"))
            .andReturn()
        assertThat(history.response.contentAsString).doesNotContain("hidden-case-42")
        assertThat(history.response.contentAsString).doesNotContain("privateResult")
    }

    /**
     * Phase 04 A15: `GET /submissions/{rid}` reports the record's own `mode` and the pillar previews
     * the judge already sanitized into `public_result`, and it hands the learner's `source` to the
     * role that owns the record only. Three records in three different modes prove those fields are
     * read per record instead of being echoed from one default; a fellow learner and an `admin`
     * role both receive the product's own `RECORD_NOT_FOUND` instead of the source.
     */
    @Test
    fun `record detail reports its own mode and pillar previews to the owning role only`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-a15-$suffix"
        val owner = createUser(domain, "a15-owner-$suffix", setOf("learner"), now)
        val other = createUser(domain, "a15-other-$suffix", setOf("learner"), now)
        val admin = createUser(domain, "a15-admin-$suffix", setOf("admin"), now)
        val ownerSid = newSession(domain, owner, "cookie", now)
        val otherSid = newSession(domain, other, "cookie", now)
        val adminSid = newSession(domain, admin, "cookie", now)
        val csrf = "csrf-$suffix"
        val privateCanary = "a15-hidden-canary-$suffix"

        fun admitAndFinalize(
            docId: Int,
            pillar: String,
            mode: String,
            runtimeId: String,
            source: String,
            publicResult: Map<String, Any?>,
        ): UUID {
            val revId = authoringApi.createRevision(
                domain,
                docId,
                0,
                docId.toString().padStart(64, '0'),
                emptyMap(),
                now = now,
            )
            problemReadPort.upsertFromSeed(
                SeedProblemCommand(
                    domainId = domain,
                    docId = docId,
                    slug = "http-a15-$docId",
                    pillar = pillar,
                    mode = mode,
                    difficulty = "medium",
                    title = "A15 $mode",
                    tags = listOf("a15"),
                    activeRevisionId = revId,
                    visibility = "published",
                    sortKey = docId,
                    metadata = mapOf("privateField" to "not-exposed"),
                ),
                now,
            )
            val accepted = postWithCookie(
                "/codenavi/api/v1/submissions",
                ownerSid,
                csrf,
                submitJson(docId, revId, runtimeId, source, "http-a15-$docId", mapOf("mode" to mode)),
            )
                .andExpect(status().isAccepted)
                .andExpect(jsonPath("$.mode").value(mode))
                .andReturn()
            val recordId = UUID.fromString(json(accepted.response.contentAsString).path("recordId").asText())
            assertThat(
                submissionApi.finalizeRecord(
                    FinalizeRecordCommand(
                        domainId = domain,
                        recordId = recordId,
                        expectedGeneration = 1,
                        revisionId = revId,
                        verdict = "AC",
                        score = BigDecimal("100.00"),
                        stars = 3,
                        publicResult = publicResult + mapOf("verdict" to "AC"),
                        privateResult = mapOf("hidden" to privateCanary),
                        now = now.plusSeconds(1),
                    ),
                ),
            ).isTrue()
            return recordId
        }

        val sqlSource = "SELECT 1 AS id;"
        val sqlRecord = admitAndFinalize(
            docId = 512,
            pillar = "sql",
            mode = "sql_query",
            runtimeId = "postgresql",
            source = sqlSource,
            publicResult = mapOf(
                "reasonCode" to "SQL_QUERY_EXECUTED",
                "preview" to mapOf(
                    "columns" to listOf(mapOf("name" to "id")),
                    "rows" to listOf(listOf(mapOf("value" to "1"))),
                    "truncated" to false,
                ),
            ),
        )
        val sysDesignSource = """{"components":["api","db"],"edges":[["api","db"]]}"""
        val sysDesignRecord = admitAndFinalize(
            docId = 513,
            pillar = "sysdesign",
            mode = "system_design",
            runtimeId = "sysdesign_sim",
            source = sysDesignSource,
            publicResult = mapOf(
                "reasonCode" to "ALL_WAVES_PASSED",
                "systemDesignPreview" to mapOf(
                    "sloMet" to true,
                    "bottleneckNodeId" to "api",
                    "waves" to listOf("public-wave-1"),
                ),
            ),
        )
        val patternSource = "class Order { fun strategy() {} }"
        val patternRecord = admitAndFinalize(
            docId = 514,
            pillar = "patterns",
            mode = "design_pattern",
            runtimeId = "cpp",
            source = patternSource,
            publicResult = mapOf(
                "reasonCode" to "ALL_PATTERN_CHECKS_PASSED",
                "designPatternPreview" to mapOf("pattern" to "strategy", "verdict" to "AC", "checks" to 4),
            ),
        )

        // The owner sees each record's own mode, its own pillar preview and its own source.
        val sqlDetail = mockMvc.perform(
            get("/codenavi/api/v1/submissions/$sqlRecord").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.mode").value("sql_query"))
            .andExpect(jsonPath("$.pillar").value("sql"))
            .andExpect(jsonPath("$.source").value(sqlSource))
            .andExpect(jsonPath("$.preview.columns[0].name").value("id"))
            .andExpect(jsonPath("$.preview.rows[0][0].value").value("1"))
            .andExpect(jsonPath("$.preview.truncated").value(false))
            .andExpect(jsonPath("$.systemDesignPreview").doesNotExist())
            .andExpect(jsonPath("$.designPatternPreview").doesNotExist())
            .andReturn()
        assertThat(sqlDetail.response.contentAsString).doesNotContain(privateCanary)

        mockMvc.perform(
            get("/codenavi/api/v1/submissions/$sysDesignRecord").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.mode").value("system_design"))
            .andExpect(jsonPath("$.pillar").value("sysdesign"))
            .andExpect(jsonPath("$.source").value(sysDesignSource))
            .andExpect(jsonPath("$.systemDesignPreview.sloMet").value(true))
            .andExpect(jsonPath("$.systemDesignPreview.bottleneckNodeId").value("api"))
            .andExpect(jsonPath("$.systemDesignPreview.waves[0]").value("public-wave-1"))
            .andExpect(jsonPath("$.preview").doesNotExist())

        mockMvc.perform(
            get("/codenavi/api/v1/submissions/$patternRecord").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.mode").value("design_pattern"))
            .andExpect(jsonPath("$.pillar").value("patterns"))
            .andExpect(jsonPath("$.source").value(patternSource))
            .andExpect(jsonPath("$.designPatternPreview.pattern").value("strategy"))
            .andExpect(jsonPath("$.designPatternPreview.verdict").value("AC"))

        // A fellow learner and a staff role get the product's own not-found error, never the source.
        for (sid in listOf(otherSid, adminSid)) {
            val denied = mockMvc.perform(
                get("/codenavi/api/v1/submissions/$sqlRecord").cookie(Cookie("codenavi_sid", sid)),
            )
                .andExpect(status().isNotFound)
                .andExpect(jsonPath("$.error.code").value("RECORD_NOT_FOUND"))
                .andExpect(jsonPath("$.source").doesNotExist())
                .andReturn()
            assertThat(denied.response.contentAsString).doesNotContain(sqlSource)
        }

        // Only the owner-scoped detail read carries `source` and the previews; history never does.
        val history = mockMvc.perform(
            get("/codenavi/api/v1/submissions").cookie(Cookie("codenavi_sid", ownerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$[0].source").doesNotExist())
            .andExpect(jsonPath("$[0].preview").doesNotExist())
            .andExpect(jsonPath("$[0].systemDesignPreview").doesNotExist())
            .andReturn()
        assertThat(history.response.contentAsString).doesNotContain(privateCanary)
    }

    @Test
    fun `B01 B03 B04 history filters problemId before limit paginates deterministically and bounds custom run detail`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-b03-$suffix"
        val rev1 = authoringApi.createRevision(domain, 601, 0, "5".repeat(64), emptyMap(), now = now)
        val rev2 = authoringApi.createRevision(domain, 602, 0, "6".repeat(64), emptyMap(), now = now.plusMillis(1))
        seedProblem(domain, 601, rev1, now)
        seedProblem(domain, 602, rev2, now)

        val userA = createUser(domain, "b03-a-$suffix", setOf("learner"), now)
        val userB = createUser(domain, "b03-b-$suffix", setOf("learner"), now)
        val sidA = newSession(domain, userA, "cookie", now)
        val sidB = newSession(domain, userB, "cookie", now)
        val csrf = "csrf-$suffix"

        // Create 1 active queued record for problem 601, then 22 finished records for problem 602
        // plus 2 records for userB, and force equal timestamps on two records to verify stable tie-breaking.
        val target601 = admit(domain, sidA, csrf, 601, rev1, "b03-target-601")
        val finalized602 = mutableListOf<UUID>()
        for (i in 1..22) {
            val rid = admit(domain, sidA, csrf, 602, rev2, "b03-p602-$i")
            assertThat(
                submissionApi.finalizeRecord(
                    FinalizeRecordCommand(
                        domainId = domain,
                        recordId = rid,
                        expectedGeneration = 1,
                        revisionId = rev2,
                        verdict = "AC",
                        score = BigDecimal("100.00"),
                        stars = 3,
                        publicResult = mapOf("reasonCode" to "ALL_PASSED", "timeMs" to 12.5, "memoryKiB" to 2048),
                        privateResult = mapOf("hidden" to "secret-602-$i"),
                        now = now.plusSeconds(i.toLong()),
                    ),
                ),
            ).isTrue()
            finalized602 += rid
        }
        // User B records on problem 601 must never leak into User A's history.
        admit(domain, sidB, csrf, 601, rev1, "b03-userb-1")
        admit(domain, sidB, csrf, 602, rev2, "b03-userb-2")

        // Re-measured fixture size (ledger claim "25 bản ghi xen kẽ"): 25 rows total, A=23, B=2.
        assertThat(
            jdbc.sql("SELECT COUNT(*) FROM submission.records WHERE domain_id = :d")
                .param("d", domain).query(Long::class.java).single(),
        ).isEqualTo(25)
        assertThat(
            jdbc.sql("SELECT COUNT(*) FROM submission.records WHERE domain_id = :d AND uid = :uid")
                .param("d", domain).param("uid", userA.uid).query(Long::class.java).single(),
        ).isEqualTo(23)
        assertThat(
            jdbc.sql("SELECT COUNT(*) FROM submission.records WHERE domain_id = :d AND uid = :uid")
                .param("d", domain).param("uid", userB.uid).query(Long::class.java).single(),
        ).isEqualTo(2)

        // Equal created_at on two problem-602 rows tests deterministic (created_at DESC, id DESC) ordering.
        val sameTs = Timestamp.from(now.plusSeconds(100))
        jdbc.sql("UPDATE submission.records SET created_at = :ts WHERE id IN (:id1, :id2)")
            .param("ts", sameTs)
            .param("id1", finalized602[0])
            .param("id2", finalized602[1])
            .update()

        // B03: Problem 601 sits outside the global top-20 page, yet filtering by problemId=601 finds it directly.
        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=601").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].recordId").value(target601.toString()))
            .andExpect(jsonPath("$[0].problemId").value(601))
            .andExpect(jsonPath("$[0].pid").value(601))
            .andExpect(jsonPath("$[0].lifecycle").value("queued"))
            .andExpect(jsonPath("$[0].sequence").value(1))
            // Required-nullable keys stay present as JSON null (lock §3.2 / Android SubmissionRecord decoder).
            .andExpect(jsonPath("$[0].verdict").value(nullValue(String::class.java)))
            .andExpect(jsonPath("$[0].reasonCode").value(nullValue(String::class.java)))
            .andExpect(jsonPath("$[0].timeMs").value(0.0))
            .andExpect(jsonPath("$[0].memoryKiB").value(0))
            .andExpect(jsonPath("$[0].runOutput").doesNotExist())

        // B03: Paginated history returns accurate total, page, pageSize, hasMore and deterministic tie ordering.
        val page1 = mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=1&pageSize=10").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(10))
            .andExpect(jsonPath("$.page").value(1))
            .andExpect(jsonPath("$.pageSize").value(10))
            .andExpect(jsonPath("$.total").value(22))
            .andExpect(jsonPath("$.hasMore").value(true))
            .andReturn()
        val page1Again = mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=1&pageSize=10").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andReturn()
        assertThat(page1.response.contentAsString).isEqualTo(page1Again.response.contentAsString)

        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=3&pageSize=10").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(2))
            .andExpect(jsonPath("$.total").value(22))
            .andExpect(jsonPath("$.hasMore").value(false))

        // B03 pagination is clamped, never rejected (api-contract-lock-v1 §3.2 clamp rule).
        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=0&pageSize=0").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.page").value(1))
            .andExpect(jsonPath("$.pageSize").value(1))
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.total").value(22))
            .andExpect(jsonPath("$.hasMore").value(true))
        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=1&pageSize=5000").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.pageSize").value(100))
            .andExpect(jsonPath("$.items.length()").value(22))
            .andExpect(jsonPath("$.hasMore").value(false))
        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=602&page=1000000000&pageSize=100").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.page").value(1000000000))
            .andExpect(jsonPath("$.items.length()").value(0))
            .andExpect(jsonPath("$.total").value(22))
            .andExpect(jsonPath("$.hasMore").value(false))

        // B03 invalid problemId is a 400, and never a leaky 403 body.
        mockMvc.perform(
            get("/codenavi/api/v1/submissions?problemId=0").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_ID"))

        // B04: a graded submit detail carries reasonCode/timeMs/memoryKiB but NEVER runOutput.
        val gradedDetail = mockMvc.perform(
            get("/codenavi/api/v1/submissions/${finalized602[0]}").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.purpose").value("submit"))
            .andExpect(jsonPath("$.lifecycle").value("finished"))
            .andExpect(jsonPath("$.verdict").value("AC"))
            .andExpect(jsonPath("$.score").value(100.00))
            .andExpect(jsonPath("$.stars").value(3))
            .andExpect(jsonPath("$.reasonCode").value("ALL_PASSED"))
            .andExpect(jsonPath("$.timeMs").value(12.5))
            .andExpect(jsonPath("$.memoryKiB").value(2048))
            .andExpect(jsonPath("$.runOutput").doesNotExist())
            .andExpect(jsonPath("$.runKind").doesNotExist())
            .andReturn()
        assertThat(gradedDetail.response.contentAsString).doesNotContain("secret-602")
        assertThat(gradedDetail.response.contentAsString).doesNotContain("privateResult")

        // B04: Custom run detail returns bounded stdout, executionStatus=completed, verdict=null, no score/stars.
        val customRes = postWithCookie(
            "/codenavi/api/v1/submissions/runs",
            sidA,
            csrf,
            submitJson(601, rev1, "python", "print('A' * 20000)", "b04-custom-run-1", extra = mapOf("input" to "hello\n")),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.runKind").value("custom"))
            .andExpect(jsonPath("$.sequence").value(1))
            .andReturn()
        val customId = UUID.fromString(json(customRes.response.contentAsString).path("recordId").asText())

        assertThat(
            submissionApi.finalizeRecord(
                FinalizeRecordCommand(
                    domainId = domain,
                    recordId = customId,
                    expectedGeneration = 1,
                    revisionId = rev1,
                    verdict = "AC",
                    score = null,
                    stars = null,
                    publicResult = mapOf(
                        "reasonCode" to "CUSTOM_RUN_EXECUTED",
                        "stdout" to "A".repeat(20_000),
                        "stderr" to "",
                        "exitCode" to 0,
                        "timedOut" to false,
                        "timeMs" to 8.5,
                        "memoryKiB" to 1024,
                    ),
                    privateResult = mapOf("internal" to "must-never-leak"),
                    now = now.plusSeconds(200),
                ),
            ),
        ).isTrue()

        val customDetail = mockMvc.perform(
            get("/codenavi/api/v1/submissions/$customId").cookie(Cookie("codenavi_sid", sidA)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.recordId").value(customId.toString()))
            .andExpect(jsonPath("$.problemId").value(601))
            .andExpect(jsonPath("$.purpose").value("run"))
            .andExpect(jsonPath("$.runKind").value("custom"))
            .andExpect(jsonPath("$.lifecycle").value("finished"))
            .andExpect(jsonPath("$.executionStatus").value("completed"))
            // Lock §3.2: completed custom Run keeps `verdict: null` present (never AC, never stripped).
            .andExpect(jsonPath("$.verdict").value(nullValue(String::class.java)))
            .andExpect(jsonPath("$.score").value(nullValue(BigDecimal::class.java)))
            .andExpect(jsonPath("$.stars").value(nullValue(Int::class.javaObjectType)))
            .andExpect(jsonPath("$.reasonCode").value("CUSTOM_RUN_EXECUTED"))
            .andExpect(jsonPath("$.timeMs").value(8.5))
            .andExpect(jsonPath("$.memoryKiB").value(1024))
            .andExpect(jsonPath("$.sequence").value(2))
            .andExpect(jsonPath("$.runOutput.stdout.truncated").value(true))
            .andExpect(jsonPath("$.runOutput.stdout.bytes").value(20000))
            .andExpect(jsonPath("$.runOutput.exitCode").value(0))
            .andExpect(jsonPath("$.runOutput.timedOut").value(false))
            // A15: owner-scoped detail exposes the learner's own source; the erased custom input does not.
            .andExpect(jsonPath("$.source").value("print('A' * 20000)"))
            .andExpect(jsonPath("$.sourceCode").doesNotExist())
            .andExpect(jsonPath("$.customInput").doesNotExist())
            .andExpect(jsonPath("$.privateResult").doesNotExist())
            .andReturn()
        assertThat(customDetail.response.contentAsString).doesNotContain("must-never-leak")
        // runOutput must never carry source code or the erased custom input.
        val customRunOutput = json(customDetail.response.contentAsString).path("runOutput").toString()
        assertThat(customRunOutput).doesNotContain("print('A' * 20000)")
        assertThat(customRunOutput).doesNotContain("hello")
        assertThat(customDetail.response.contentAsString).doesNotContain("hello")
        assertThat(json(customDetail.response.contentAsString).path("runOutput").path("stdout").path("text").asText().length)
            .isEqualTo(16_384)

        // B04 negative auth: User B cannot read User A's custom run or output.
        mockMvc.perform(
            get("/codenavi/api/v1/submissions/$customId").cookie(Cookie("codenavi_sid", sidB)),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("RECORD_NOT_FOUND"))
    }

    private fun seedProblem(domain: String, docId: Int, revId: UUID, now: Instant) {
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domain,
                docId = docId,
                slug = "http-problem-$docId",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "HTTP Problem $docId",
                tags = listOf("http"),
                activeRevisionId = revId,
                visibility = "published",
                sortKey = docId,
                metadata = mapOf("privateField" to "not-exposed"),
            ),
            now,
        )
    }

    private fun createUser(domain: String, username: String, roles: Set<String>, now: Instant): CreatedUser {
        return identityApi.createUser(domain, username, username, roles, now)
    }

    private fun newSession(domain: String, user: CreatedUser, method: String, now: Instant): String {
        val sid = "sid-${UUID.randomUUID()}"
        identityApi.createSession(domain, user.userId, user.uid, sid, method, 3600, now)
        return sid
    }

    private fun submitJson(
        problemId: Int,
        revisionId: UUID,
        runtimeId: String,
        source: String,
        idempotencyKey: String,
        extra: Map<String, Any?> = emptyMap(),
    ): String {
        return objectMapper.writeValueAsString(
            linkedMapOf(
                "problemId" to problemId,
                "revisionId" to revisionId.toString(),
                "runtimeId" to runtimeId,
                "source" to source,
                "idempotencyKey" to idempotencyKey,
            ) + extra,
        )
    }

    private fun postWithCookie(
        path: String,
        sid: String,
        csrf: String,
        body: String?,
    ): org.springframework.test.web.servlet.ResultActions {
        val builder = post(path)
            .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", authService.csrfTokenFor(sid)))
            .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sid))
        if (body != null) {
            builder.contentType(MediaType.APPLICATION_JSON).content(body)
        }
        return mockMvc.perform(builder)
    }

    private fun admit(domain: String, sid: String, csrf: String, problemId: Int, revId: UUID, key: String): UUID {
        val result = postWithCookie(
            "/codenavi/api/v1/submissions",
            sid,
            csrf,
            submitJson(problemId, revId, "cpp", "int main(){return 0;}", key),
        )
            .andExpect(status().isAccepted)
            .andReturn()
        return UUID.fromString(json(result.response.contentAsString).path("recordId").asText())
    }

    private fun json(raw: String): JsonNode = objectMapper.readTree(raw)

    private fun count(table: String, domain: String): Int {
        return jdbc.sql("SELECT COUNT(*) FROM $table WHERE domain_id = :d")
            .param("d", domain)
            .query(Int::class.java)
            .single()
    }

    private fun recordLifecycle(recordId: UUID): String {
        return jdbc.sql("SELECT lifecycle FROM submission.records WHERE id = :rid")
            .param("rid", recordId)
            .query(String::class.java)
            .single()
    }
}

package vn.codenavi.integration

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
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
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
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
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var objectMapper: ObjectMapper
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var submissionApi: SubmissionApi

    @Test
    fun `submit replay conflict validation and sample or custom runs are durable over HTTP`() {
        val now = Instant.now()
        val suffix = UUID.randomUUID().toString()
        val domain = "http-sub-$suffix"
        val revId = UuidV7.generate(now)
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
        val revId = UuidV7.generate(now)
        val rev2 = UuidV7.generate(now.plusSeconds(5))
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
        val revId = UuidV7.generate(now)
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
            .andExpect(jsonPath("$.source").doesNotExist())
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
            .andExpect(jsonPath("$[0].lifecycle").value("finished"))
            .andReturn()
        assertThat(history.response.contentAsString).doesNotContain("hidden-case-42")
        assertThat(history.response.contentAsString).doesNotContain("privateResult")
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
            .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", csrf))
            .header("X-CodeNavi-CSRF", csrf)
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

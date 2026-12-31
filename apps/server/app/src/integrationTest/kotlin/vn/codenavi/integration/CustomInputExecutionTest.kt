package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.TestPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.worker.InternalJudgingWorkerController
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import java.time.Instant
import java.util.UUID

/**
 * V3-P1-T01/T02 on PostgreSQL 17 through the production dispatcher (no local-judge
 * profile): the claim envelope carries only the manifest digest, learner input is
 * served by the lease-bound /input endpoint, submit rejects custom input with 422,
 * and a terminal `run` scrubs `record_payloads.custom_input` (S5 erasure).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@TestPropertySource(properties = ["codenavi.worker-token=test-worker-secret-token-v1"])
class CustomInputExecutionTest : Postgres17IntegrationSupport() {
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var authoring: AuthoringApi
    @Autowired private lateinit var catalog: ProblemReadPort
    @Autowired private lateinit var identity: IdentityApi
    @Autowired private lateinit var authService: AuthService

    private val token = "test-worker-secret-token-v1"
    private val source = "process.stdin.on('data', d => console.log('OUT:' + d.toString().trim()))"
    private val customInput = "v3-phase1-canary\n"

    private fun postJson(path: String, body: String) = post(path)
        .header(InternalJudgingWorkerController.TOKEN_HEADER, token)
        .contentType(MediaType.APPLICATION_JSON)
        .content(body)

    @Test
    fun `custom input is run-only, served inside the lease, and erased when the run finishes`() {
        val now = Instant.now()
        val domain = "v3p1-${UUID.randomUUID()}"
        val digest = "c".repeat(64)
        val revision = authoring.createRevision(domain, 903, 0, digest, emptyMap(), now = now)
        catalog.upsertFromSeed(
            SeedProblemCommand(
                domain, 903, "v3-custom-input", "algorithm", "stdin_stdout", "easy",
                "Custom input", emptyList(), revision, 903,
            ),
            now,
        )
        val learner = identity.createUser(domain, "v3", "V3", setOf("learner"), now)
        val sid = UUID.randomUUID().toString()
        identity.createSession(domain, learner.userId, learner.uid, sid, "cookie", 600, now)
        // A19: the CSRF token is bound to this raw session id, not an arbitrary UUID.
        val csrf = authService.csrfTokenFor(sid)
        fun authenticated(path: String) = post(path)
            .cookie(Cookie("codenavi_sid", sid), Cookie("codenavi_csrf", authService.csrfTokenFor(sid)))
            .header("X-CodeNavi-CSRF", authService.csrfTokenFor(sid))
            .contentType(MediaType.APPLICATION_JSON)

        // LBUG-02: submit + custom input is unprocessable (422), never stored.
        mvc.perform(
            authenticated("/codenavi/api/v1/submissions").content(
                mapper.writeValueAsString(
                    mapOf(
                        "problemId" to 903, "revisionId" to revision, "runtimeId" to "javascript",
                        "source" to source, "input" to customInput, "idempotencyKey" to UUID.randomUUID().toString(),
                    ),
                ),
            ),
        )
            .andExpect(status().isUnprocessableEntity)
            .andExpect(jsonPath("$.error.code").value("CUSTOM_INPUT_FORBIDDEN_ON_SUBMIT"))

        // LBUG-02: the same input is accepted as a `run`.
        val accepted = mvc.perform(
            authenticated("/codenavi/api/v1/submissions/runs").content(
                mapper.writeValueAsString(
                    mapOf(
                        "problemId" to 903, "revisionId" to revision, "runtimeId" to "javascript",
                        "source" to source, "input" to customInput, "idempotencyKey" to "v3-run-custom",
                    ),
                ),
            ),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.runKind").value("custom"))
            .andReturn().response.contentAsString
        val recordId = UUID.fromString(mapper.readTree(accepted).path("recordId").asText())

        // ARCH-01: job_payload never carries learner data; it carries manifestDigest.
        val taskRow = jdbc.sql("SELECT id, job_payload::text AS payload, manifest_digest FROM judging.tasks WHERE record_id = :record")
            .param("record", recordId)
            .query { rs, _ -> Triple(rs.getObject("id", UUID::class.java), rs.getString("payload"), rs.getString("manifest_digest")) }
            .single()
        assertThat(taskRow.second).doesNotContain("v3-phase1-canary", "sourceCode", "customInput")
        assertThat(taskRow.third.trim()).isEqualTo(digest)

        // The production dispatcher uses the shared global capability; drop leftover pending
        // tasks from other tests so this claim deterministically picks the record under test.
        jdbc.sql(
            """
            UPDATE judging.tasks SET status = 'cancelled'
            WHERE capability_key = 'stdin_stdout:javascript' AND status = 'pending' AND record_id <> :record
            """.trimIndent(),
        )
            .param("record", recordId)
            .update()
        val claim = mapper.readTree(
            mvc.perform(postJson("/internal/judging/v1/claim", """{"workerId":"go-v3","capabilityKey":"stdin_stdout:javascript","executorVersion":"go-runner-v1","runtimeDigest":"sha256:unattested"}"""))
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.manifestDigest").value(digest))
                .andReturn().response.contentAsString,
        )
        assertThat(claim.has("sourceCode")).isFalse()
        assertThat(claim.has("customInput")).isFalse()
        val lease = claim.get("leaseToken").asText()

        val inputBody = """{"workerId":"go-v3","attempt":1,"leaseHash":"$lease"}"""
        mvc.perform(postJson("/internal/judging/v1/tasks/${taskRow.first}/input", inputBody))
            .andExpect(status().isOk)
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(jsonPath("$.sourceCode").value(source))
            .andExpect(jsonPath("$.customInput").value(customInput))
            .andExpect(jsonPath("$.manifestDigest").value(digest))

        mvc.perform(postJson("/internal/judging/v1/tasks/${taskRow.first}/input", """{"workerId":"foreign","attempt":1,"leaseHash":"$lease"}"""))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_LEASE"))
        mvc.perform(postJson("/internal/judging/v1/tasks/${taskRow.first}/input", """{"workerId":"go-v3","attempt":1,"leaseHash":"${"0".repeat(64)}"}"""))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("STALE_LEASE"))
        mvc.perform(postJson("/internal/judging/v1/tasks/${UUID.randomUUID()}/input", inputBody))
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("TASK_NOT_FOUND"))

        // An expired lease is refused before any learner byte is returned.
        jdbc.sql("UPDATE judging.tasks SET lease_until = :expired WHERE id = :id")
            .param("expired", java.sql.Timestamp.from(now.minusSeconds(5)))
            .param("id", taskRow.first)
            .update()
        mvc.perform(postJson("/internal/judging/v1/tasks/${taskRow.first}/input", inputBody))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("LEASE_EXPIRED"))

        // Restore a valid lease so the worker can report the run result.
        jdbc.sql("UPDATE judging.tasks SET lease_until = :live WHERE id = :id")
            .param("live", java.sql.Timestamp.from(now.plusSeconds(120)))
            .param("id", taskRow.first)
            .update()

        val result = """{"schemaVersion":"job-v1","jobId":"${taskRow.first}","recordId":"$recordId","attemptId":"${taskRow.first}-a1","generation":1,"leaseToken":"$lease","sequence":2,"verdict":"AC","reasonCode":"CUSTOM_RUN_EXECUTED","infraErrorCode":null,"phaseTimingsMs":{"run":12,"total":12}}"""
        mvc.perform(postJson("/internal/judging/v1/result", result))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.outcome").value("ACCEPTED"))

        // S5: a terminal run keeps no learner input at rest.
        val scrubbed = jdbc.sql("SELECT custom_input IS NULL AS scrubbed FROM submission.record_payloads WHERE record_id = :record")
            .param("record", recordId)
            .query(Boolean::class.java)
            .single()
        assertThat(scrubbed).isTrue()

        // LBUG-02: a custom run never awards score or stars.
        val record = jdbc.sql("SELECT verdict, score IS NULL AS no_score, stars IS NULL AS no_stars FROM submission.records WHERE id = :record")
            .param("record", recordId)
            .query { rs, _ -> Triple(rs.getString("verdict"), rs.getBoolean("no_score"), rs.getBoolean("no_stars")) }
            .single()
        assertThat(record.first).isEqualTo("AC")
        assertThat(record.second).isTrue()
        assertThat(record.third).isTrue()
    }
}

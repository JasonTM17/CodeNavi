package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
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
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.worker.InternalCertificationController
import vn.codenavi.app.worker.InternalJudgingWorkerController

@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
@TestPropertySource(
    properties = [
        "codenavi.worker-token=worker-token-dossier-52-test-value",
        "codenavi.attestation-token=external-attest-token-dossier-52-only",
    ],
)
class CertificationDossierIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var jdbc: JdbcClient

    private val workerToken = "worker-token-dossier-52-test-value"
    private val attestToken = "external-attest-token-dossier-52-only"

    private fun postJson(path: String, body: String, headerName: String? = null, headerValue: String? = null) =
        post(path)
            .apply { if (headerName != null && headerValue != null) header(headerName, headerValue) }
            .contentType(MediaType.APPLICATION_JSON)
            .content(body)

    @Test
    fun `blocks self-attestation, detects 1-for-1 ID swap, disqualifies skipped or infra or revoked profiles`() {
        val digestA = "sha256:manifest-a-0001"
        val digestB = "sha256:manifest-b-0002"
        val profile = "sha256:profile-linux-v1"
        val evidence = "a".repeat(64)
        val keyA = "algorithm:1:1:cpp:$digestA"
        val keyB = "sql:80:1:postgresql:$digestB"
        val keySwap = "sql:99:1:mysql:$digestB"

        // Worker token MUST NOT attest its own profile (zero self-attestation).
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/attestations",
                """{"profileDigest":"$profile","capabilityKey":"stdin_stdout:cpp","executorVersion":"v1","runtimeDigest":"sha256:rt1","attestationSource":"self"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("ATTESTATION_AUTH_FAILED"))

        // Passing worker token inside the attestation header must also fail.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/attestations",
                """{"profileDigest":"$profile","capabilityKey":"stdin_stdout:cpp","executorVersion":"v1","runtimeDigest":"sha256:rt1","attestationSource":"self"}""",
                InternalCertificationController.ATTESTATION_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("ATTESTATION_AUTH_FAILED"))

        // Worker records evidence for unattested profile -> stored, NOT certified.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/records",
                """{"certKey":"$keyA","pillar":"algorithm","problemId":1,"contractVersion":1,"runtimeId":"cpp","manifestDigest":"$digestA","profileDigest":"$profile","positiveOk":true,"negativeOk":true,"leakGuardOk":true,"perfOk":true,"skipped":false,"evidenceSha256":"$evidence"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        ).andExpect(status().isOk)

        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/dossier",
                """{"expectedKeys":["$keyA"]}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.certifiedCount").value(0))
            .andExpect(jsonPath("$.allCertified").value(false))
            .andExpect(jsonPath("$.uncertifiedReasons['$keyA'][0]").value("PROFILE_NOT_ATTESTED"))

        // External attestation authority attests profile -> keyA promotes to certified.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/attestations",
                """{"profileDigest":"$profile","capabilityKey":"stdin_stdout:cpp","executorVersion":"v1","runtimeDigest":"sha256:rt1","attestationSource":"ci-attestor"}""",
                InternalCertificationController.ATTESTATION_HEADER,
                attestToken,
            ),
        ).andExpect(status().isOk)

        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/dossier",
                """{"expectedKeys":["$keyA"]}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.certifiedCount").value(1))
            .andExpect(jsonPath("$.allCertified").value(true))

        // Record a swapped ID while expectedKeys still asks for keyB -> same count (2), caught by symmetric diff.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/records",
                """{"certKey":"$keySwap","pillar":"sql","problemId":99,"contractVersion":1,"runtimeId":"mysql","manifestDigest":"$digestB","profileDigest":"$profile","positiveOk":true,"negativeOk":true,"leakGuardOk":true,"perfOk":true,"skipped":false,"evidenceSha256":"$evidence"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        ).andExpect(status().isOk)

        val swapRes = mapper.readTree(
            mockMvc.perform(
                postJson(
                    "/internal/judging/certifications/dossier",
                    """{"expectedKeys":["$keyA","$keyB"]}""",
                    InternalJudgingWorkerController.TOKEN_HEADER,
                    workerToken,
                ),
            )
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.allCertified").value(false))
                .andReturn().response.contentAsString,
        )
        assertThat(swapRes.path("missingKeys").map { it.asText() }).containsExactly(keyB)
        assertThat(swapRes.path("unexpectedKeys").map { it.asText() }).containsExactly(keySwap)

        // Skipped and infraErrorCode records must never count as certified.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/records",
                """{"certKey":"$keyB","pillar":"sql","problemId":80,"contractVersion":1,"runtimeId":"postgresql","manifestDigest":"$digestB","profileDigest":"$profile","positiveOk":true,"negativeOk":true,"leakGuardOk":true,"perfOk":true,"skipped":true,"infraErrorCode":"SQL_WORKER_UNAVAILABLE","evidenceSha256":"$evidence"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        ).andExpect(status().isOk)

        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/dossier",
                """{"expectedKeys":["$keyB"],"pillar":"sql"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.certifiedCount").value(0))
            .andExpect(jsonPath("$.uncertifiedReasons['$keyB'][0]").value("SKIPPED_OR_NOT_RUN"))
            .andExpect(jsonPath("$.uncertifiedReasons['$keyB'][1]").value("INFRA_ERROR_PRESENT"))

        // Revoking the profile immediately disqualifies keyA without deleting history.
        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/attestations/revoke",
                """{"profileDigest":"$profile","reason":"cve-rotation"}""",
                InternalCertificationController.ATTESTATION_HEADER,
                attestToken,
            ),
        ).andExpect(status().isOk)

        mockMvc.perform(
            postJson(
                "/internal/judging/certifications/dossier",
                """{"expectedKeys":["$keyA"],"pillar":"algorithm"}""",
                InternalJudgingWorkerController.TOKEN_HEADER,
                workerToken,
            ),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.certifiedCount").value(0))
            .andExpect(jsonPath("$.uncertifiedReasons['$keyA'][0]").value("PROFILE_NOT_ATTESTED"))

        // Verify PostgreSQL least-privilege grant: role_judging_rw cannot INSERT into certification_attestations.
        val canInsertAttest = jdbc.sql(
            "SELECT has_table_privilege('role_judging_rw', 'judging.certification_attestations', 'INSERT')",
        ).query(Boolean::class.java).single()
        val canSelectAttest = jdbc.sql(
            "SELECT has_table_privilege('role_judging_rw', 'judging.certification_attestations', 'SELECT')",
        ).query(Boolean::class.java).single()
        assertThat(canInsertAttest).isFalse()
        assertThat(canSelectAttest).isTrue()
    }
}

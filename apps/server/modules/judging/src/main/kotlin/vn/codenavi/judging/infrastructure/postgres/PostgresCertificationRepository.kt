package vn.codenavi.judging.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.CertificationAttestation
import vn.codenavi.judging.api.CertificationParityEvaluator
import vn.codenavi.judging.api.CertificationParityReport
import vn.codenavi.judging.api.CertificationRecord
import vn.codenavi.judging.api.UpsertAttestationCommand
import java.sql.Timestamp
import java.time.Instant

class PostgresCertificationRepository(
    private val jdbc: JdbcClient,
) : CertificationApi {

    override fun upsertAttestation(command: UpsertAttestationCommand) {
        jdbc.sql(
            """
            INSERT INTO judging.certification_attestations (
                profile_digest, capability_key, executor_version, runtime_digest,
                attestation_source, attested_at, revoked_at, revoked_reason
            ) VALUES (
                :profileDigest, :capabilityKey, :executorVersion, :runtimeDigest,
                :attestationSource, :attestedAt, NULL, NULL
            )
            ON CONFLICT (profile_digest) DO UPDATE SET
                capability_key = EXCLUDED.capability_key,
                executor_version = EXCLUDED.executor_version,
                runtime_digest = EXCLUDED.runtime_digest,
                attestation_source = EXCLUDED.attestation_source,
                attested_at = EXCLUDED.attested_at,
                revoked_at = NULL,
                revoked_reason = NULL
            """.trimIndent(),
        )
            .param("profileDigest", command.profileDigest)
            .param("capabilityKey", command.capabilityKey)
            .param("executorVersion", command.executorVersion)
            .param("runtimeDigest", command.runtimeDigest)
            .param("attestationSource", command.attestationSource)
            .param("attestedAt", Timestamp.from(command.attestedAt))
            .update()
    }

    override fun revokeAttestation(profileDigest: String, reason: String, revokedAt: Instant): Boolean {
        val updated = jdbc.sql(
            """
            UPDATE judging.certification_attestations
            SET revoked_at = :revokedAt, revoked_reason = :reason
            WHERE profile_digest = :profileDigest AND revoked_at IS NULL
            """.trimIndent(),
        )
            .param("profileDigest", profileDigest)
            .param("reason", reason)
            .param("revokedAt", Timestamp.from(revokedAt))
            .update()
        return updated == 1
    }

    override fun listActiveAttestedProfiles(): Set<String> =
        jdbc.sql("SELECT profile_digest FROM judging.certification_attestations WHERE revoked_at IS NULL")
            .query(String::class.java)
            .list()
            .toSet()

    override fun listActiveAttestations(): List<CertificationAttestation> =
        jdbc.sql(
            """
            SELECT profile_digest, capability_key, executor_version, runtime_digest,
                   attestation_source, attested_at, revoked_at, revoked_reason
            FROM judging.certification_attestations
            WHERE revoked_at IS NULL
            ORDER BY attested_at DESC, profile_digest ASC
            """.trimIndent(),
        )
            .query { rs, _ ->
                CertificationAttestation(
                    profileDigest = rs.getString("profile_digest"),
                    capabilityKey = rs.getString("capability_key"),
                    executorVersion = rs.getString("executor_version"),
                    runtimeDigest = rs.getString("runtime_digest"),
                    attestationSource = rs.getString("attestation_source"),
                    attestedAt = rs.getTimestamp("attested_at").toInstant(),
                    revokedAt = rs.getTimestamp("revoked_at")?.toInstant(),
                    revokedReason = rs.getString("revoked_reason"),
                )
            }
            .list()

    override fun recordCertification(record: CertificationRecord) {
        jdbc.sql(
            """
            INSERT INTO judging.certification_records (
                cert_key, pillar, problem_id, contract_version, runtime_id,
                manifest_digest, profile_digest, positive_ok, negative_ok,
                leak_guard_ok, perf_ok, skipped, infra_error_code,
                evidence_sha256, recorded_at
            ) VALUES (
                :certKey, :pillar, :problemId, :contractVersion, :runtimeId,
                :manifestDigest, :profileDigest, :positiveOk, :negativeOk,
                :leakGuardOk, :perfOk, :skipped, :infraErrorCode,
                :evidenceSha256, :recordedAt
            )
            ON CONFLICT (cert_key) DO UPDATE SET
                pillar = EXCLUDED.pillar,
                problem_id = EXCLUDED.problem_id,
                contract_version = EXCLUDED.contract_version,
                runtime_id = EXCLUDED.runtime_id,
                manifest_digest = EXCLUDED.manifest_digest,
                profile_digest = EXCLUDED.profile_digest,
                positive_ok = EXCLUDED.positive_ok,
                negative_ok = EXCLUDED.negative_ok,
                leak_guard_ok = EXCLUDED.leak_guard_ok,
                perf_ok = EXCLUDED.perf_ok,
                skipped = EXCLUDED.skipped,
                infra_error_code = EXCLUDED.infra_error_code,
                evidence_sha256 = EXCLUDED.evidence_sha256,
                recorded_at = EXCLUDED.recorded_at
            """.trimIndent(),
        )
            .param("certKey", record.certKey)
            .param("pillar", record.pillar)
            .param("problemId", record.problemId)
            .param("contractVersion", record.contractVersion)
            .param("runtimeId", record.runtimeId)
            .param("manifestDigest", record.manifestDigest)
            .param("profileDigest", record.profileDigest)
            .param("positiveOk", record.positiveOk)
            .param("negativeOk", record.negativeOk)
            .param("leakGuardOk", record.leakGuardOk)
            .param("perfOk", record.perfOk)
            .param("skipped", record.skipped)
            .param("infraErrorCode", record.infraErrorCode)
            .param("evidenceSha256", record.evidenceSha256)
            .param("recordedAt", Timestamp.from(record.recordedAt))
            .update()
    }

    override fun listCertificationRecords(pillar: String?): List<CertificationRecord> {
        val spec = if (pillar == null) {
            jdbc.sql(
                """
                SELECT cert_key, pillar, problem_id, contract_version, runtime_id,
                       manifest_digest, profile_digest, positive_ok, negative_ok,
                       leak_guard_ok, perf_ok, skipped, infra_error_code,
                       evidence_sha256, recorded_at
                FROM judging.certification_records
                ORDER BY cert_key ASC
                """.trimIndent(),
            )
        } else {
            jdbc.sql(
                """
                SELECT cert_key, pillar, problem_id, contract_version, runtime_id,
                       manifest_digest, profile_digest, positive_ok, negative_ok,
                       leak_guard_ok, perf_ok, skipped, infra_error_code,
                       evidence_sha256, recorded_at
                FROM judging.certification_records
                WHERE pillar = :pillar
                ORDER BY cert_key ASC
                """.trimIndent(),
            ).param("pillar", pillar)
        }
        return spec.query { rs, _ ->
            CertificationRecord(
                certKey = rs.getString("cert_key"),
                pillar = rs.getString("pillar"),
                problemId = rs.getInt("problem_id"),
                contractVersion = rs.getInt("contract_version"),
                runtimeId = rs.getString("runtime_id"),
                manifestDigest = rs.getString("manifest_digest"),
                profileDigest = rs.getString("profile_digest"),
                positiveOk = rs.getBoolean("positive_ok"),
                negativeOk = rs.getBoolean("negative_ok"),
                leakGuardOk = rs.getBoolean("leak_guard_ok"),
                perfOk = rs.getBoolean("perf_ok"),
                skipped = rs.getBoolean("skipped"),
                infraErrorCode = rs.getString("infra_error_code"),
                evidenceSha256 = rs.getString("evidence_sha256"),
                recordedAt = rs.getTimestamp("recorded_at").toInstant(),
            )
        }.list()
    }

    override fun evaluateParity(expectedKeys: Set<String>, pillar: String?): CertificationParityReport =
        CertificationParityEvaluator.evaluate(
            expectedKeys = expectedKeys,
            records = listCertificationRecords(pillar),
            activeAttestedProfiles = listActiveAttestedProfiles(),
        )
}

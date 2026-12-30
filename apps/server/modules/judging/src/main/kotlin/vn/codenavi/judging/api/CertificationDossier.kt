package vn.codenavi.judging.api

import java.time.Instant

data class CertificationAttestation(
    val profileDigest: String,
    val capabilityKey: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val attestationSource: String,
    val attestedAt: Instant,
    val revokedAt: Instant? = null,
    val revokedReason: String? = null,
) {
    val isActive: Boolean get() = revokedAt == null
}

data class UpsertAttestationCommand(
    val profileDigest: String,
    val capabilityKey: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val attestationSource: String,
    val attestedAt: Instant,
)

data class CertificationRecord(
    val certKey: String,
    val pillar: String,
    val problemId: Int,
    val contractVersion: Int,
    val runtimeId: String,
    val manifestDigest: String,
    val profileDigest: String,
    val positiveOk: Boolean,
    val negativeOk: Boolean,
    val leakGuardOk: Boolean,
    val perfOk: Boolean,
    val skipped: Boolean,
    val infraErrorCode: String?,
    val evidenceSha256: String,
    val recordedAt: Instant,
)

data class CertificationParityReport(
    val expectedCount: Int,
    val certifiedCount: Int,
    val missingKeys: List<String>,
    val unexpectedKeys: List<String>,
    val duplicateKeys: List<String>,
    val uncertifiedReasons: Map<String, List<String>>,
    val allCertified: Boolean,
)

/**
 * Pure Phase 52 key-set parity evaluator enforcing:
 * - symmetric difference (detects 1-for-1 ID swaps that keep total count unchanged),
 * - duplicate-key rejection,
 * - skipped / infraErrorCode / positive / negative / leak-guard / perf disqualifiers,
 * - external attestation allowlist (zero self-attestation).
 */
object CertificationParityEvaluator {
    private val HEX_64 = Regex("^[0-9a-f]{64}$")
    private val ALLOWED_PILLARS = setOf("algorithm", "sql", "system_design", "design_pattern")

    fun isValidEvidenceSha256(value: String): Boolean = HEX_64.matches(value)
    fun isAllowedPillar(value: String): Boolean = value in ALLOWED_PILLARS

    fun evaluate(
        expectedKeys: Set<String>,
        records: List<CertificationRecord>,
        activeAttestedProfiles: Set<String>,
    ): CertificationParityReport {
        val grouped = records.groupBy { it.certKey }
        val duplicateKeys = grouped.filterValues { it.size > 1 }.keys.sorted()
        val observedKeys = grouped.keys
        val missingKeys = (expectedKeys - observedKeys).sorted()
        val unexpectedKeys = (observedKeys - expectedKeys).sorted()

        val uncertifiedReasons = linkedMapOf<String, List<String>>()
        var certifiedCount = 0

        for (key in expectedKeys.sorted()) {
            val entries = grouped[key] ?: continue
            if (entries.size > 1) {
                uncertifiedReasons[key] = listOf("DUPLICATE_KEY")
                continue
            }
            val rec = entries.single()
            val reasons = mutableListOf<String>()
            if (rec.skipped) reasons.add("SKIPPED_OR_NOT_RUN")
            if (!rec.infraErrorCode.isNullOrBlank()) reasons.add("INFRA_ERROR_PRESENT")
            if (!rec.positiveOk) reasons.add("POSITIVE_CHECK_FAILED")
            if (!rec.negativeOk) reasons.add("NEGATIVE_CHECK_FAILED")
            if (!rec.leakGuardOk) reasons.add("LEAK_GUARD_FAILED")
            if (!rec.perfOk) reasons.add("PERF_CHECK_FAILED")
            if (rec.profileDigest !in activeAttestedProfiles) reasons.add("PROFILE_NOT_ATTESTED")

            if (reasons.isEmpty()) {
                certifiedCount++
            } else {
                uncertifiedReasons[key] = reasons
            }
        }

        val allCertified = expectedKeys.isNotEmpty() &&
            missingKeys.isEmpty() &&
            unexpectedKeys.isEmpty() &&
            duplicateKeys.isEmpty() &&
            uncertifiedReasons.isEmpty() &&
            certifiedCount == expectedKeys.size

        return CertificationParityReport(
            expectedCount = expectedKeys.size,
            certifiedCount = certifiedCount,
            missingKeys = missingKeys,
            unexpectedKeys = unexpectedKeys,
            duplicateKeys = duplicateKeys,
            uncertifiedReasons = uncertifiedReasons,
            allCertified = allCertified,
        )
    }
}

interface CertificationApi {
    fun upsertAttestation(command: UpsertAttestationCommand)
    fun revokeAttestation(profileDigest: String, reason: String, revokedAt: Instant): Boolean
    fun listActiveAttestedProfiles(): Set<String>
    fun listActiveAttestations(): List<CertificationAttestation> = emptyList()
    fun recordCertification(record: CertificationRecord)
    fun listCertificationRecords(pillar: String? = null): List<CertificationRecord>
    fun evaluateParity(expectedKeys: Set<String>, pillar: String? = null): CertificationParityReport
}

package vn.codenavi.app.worker

import jakarta.servlet.http.HttpServletRequest
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.CertificationParityEvaluator
import vn.codenavi.judging.api.CertificationRecord
import vn.codenavi.judging.api.UpsertAttestationCommand
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.time.Clock

data class AttestationRequest(
    val profileDigest: String,
    val capabilityKey: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val attestationSource: String,
)

data class RevokeAttestationRequest(
    val profileDigest: String,
    val reason: String,
)

data class CertificationRecordRequest(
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
    val skipped: Boolean = false,
    val infraErrorCode: String? = null,
    val evidenceSha256: String,
)

data class DossierRequest(
    val expectedKeys: List<String>,
    val pillar: String? = null,
)

/**
 * Phase 52 certification dossier endpoints enforcing strict token separation:
 * - Attestation allowlist writes/revocations require `X-CodeNavi-Attestation-Token`
 *   (fails closed when blank or equal to `codenavi.worker-token` to prevent self-attestation).
 * - Worker evidence submissions accept `X-CodeNavi-Worker-Token` or the attestation token,
 *   and never attest their own `profileDigest`.
 */
@RestController
@RequestMapping("/internal/judging/certifications")
class InternalCertificationController(
    private val certificationApi: CertificationApi,
    private val clock: Clock,
    @Value("\${codenavi.worker-token:}")
    private val workerToken: String,
    @Value("\${codenavi.attestation-token:}")
    private val attestationToken: String,
) {
    private fun error(request: HttpServletRequest, status: HttpStatus, code: String): ResponseEntity<Any> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(status).body(ErrorEnvelope(ErrorBody(code, reqId)))
    }

    private fun validAttestationToken(supplied: String?): Boolean {
        if (supplied.isNullOrBlank() || attestationToken.isBlank()) return false
        if (workerToken.isNotBlank() && CryptoDigest.constantTimeEquals(attestationToken, workerToken)) return false
        return CryptoDigest.constantTimeEquals(supplied, attestationToken)
    }

    private fun validWorkerToken(supplied: String?): Boolean {
        if (supplied.isNullOrBlank() || workerToken.isBlank()) return false
        return CryptoDigest.constantTimeEquals(supplied, workerToken)
    }

    @PostMapping("/attestations")
    fun upsertAttestation(request: HttpServletRequest, @RequestBody body: AttestationRequest): ResponseEntity<Any> {
        if (!validAttestationToken(request.getHeader(ATTESTATION_HEADER))) {
            return error(request, HttpStatus.UNAUTHORIZED, "ATTESTATION_AUTH_FAILED")
        }
        val profileDigest = body.profileDigest.trim()
        val capabilityKey = body.capabilityKey.trim()
        val executorVersion = body.executorVersion.trim()
        val runtimeDigest = body.runtimeDigest.trim()
        val attestationSource = body.attestationSource.trim()
        if (profileDigest.length !in 8..200 || capabilityKey.isEmpty() ||
            executorVersion.isEmpty() || runtimeDigest.isEmpty() || attestationSource.isEmpty()
        ) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_ATTESTATION")
        }
        certificationApi.upsertAttestation(
            UpsertAttestationCommand(
                profileDigest = profileDigest,
                capabilityKey = capabilityKey,
                executorVersion = executorVersion,
                runtimeDigest = runtimeDigest,
                attestationSource = attestationSource,
                attestedAt = clock.instant(),
            ),
        )
        return ResponseEntity.ok(mapOf("ok" to true, "profileDigest" to profileDigest))
    }

    @PostMapping("/attestations/revoke")
    fun revokeAttestation(request: HttpServletRequest, @RequestBody body: RevokeAttestationRequest): ResponseEntity<Any> {
        if (!validAttestationToken(request.getHeader(ATTESTATION_HEADER))) {
            return error(request, HttpStatus.UNAUTHORIZED, "ATTESTATION_AUTH_FAILED")
        }
        if (body.profileDigest.isBlank() || body.reason.isBlank()) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_ATTESTATION")
        }
        val revoked = certificationApi.revokeAttestation(body.profileDigest.trim(), body.reason.trim(), clock.instant())
        if (!revoked) return error(request, HttpStatus.NOT_FOUND, "ATTESTATION_NOT_FOUND")
        return ResponseEntity.ok(mapOf("ok" to true, "revoked" to true))
    }

    @PostMapping("/records")
    fun recordCertification(
        request: HttpServletRequest,
        @RequestBody body: CertificationRecordRequest,
    ): ResponseEntity<Any> {
        val hasWorker = validWorkerToken(request.getHeader(InternalJudgingWorkerController.TOKEN_HEADER))
        val hasAttest = validAttestationToken(request.getHeader(ATTESTATION_HEADER))
        if (!hasWorker && !hasAttest) {
            return error(request, HttpStatus.UNAUTHORIZED, "WORKER_AUTH_FAILED")
        }
        val certKey = body.certKey.trim()
        val pillar = body.pillar.trim()
        val runtimeId = body.runtimeId.trim()
        val manifestDigest = body.manifestDigest.trim()
        val profileDigest = body.profileDigest.trim()
        val evidenceSha256 = body.evidenceSha256.trim()
        if (certKey.length !in 12..512 || !CertificationParityEvaluator.isAllowedPillar(pillar) ||
            body.problemId < 1 || body.contractVersion < 1 || runtimeId.isEmpty() ||
            manifestDigest.length !in 8..200 || profileDigest.length !in 8..200 ||
            !CertificationParityEvaluator.isValidEvidenceSha256(evidenceSha256)
        ) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_CERTIFICATION_RECORD")
        }
        val infra = body.infraErrorCode?.trim()?.takeIf { it.isNotEmpty() }
        certificationApi.recordCertification(
            CertificationRecord(
                certKey = certKey,
                pillar = pillar,
                problemId = body.problemId,
                contractVersion = body.contractVersion,
                runtimeId = runtimeId,
                manifestDigest = manifestDigest,
                profileDigest = profileDigest,
                positiveOk = body.positiveOk,
                negativeOk = body.negativeOk,
                leakGuardOk = body.leakGuardOk,
                perfOk = body.perfOk,
                skipped = body.skipped,
                infraErrorCode = infra,
                evidenceSha256 = evidenceSha256,
                recordedAt = clock.instant(),
            ),
        )
        return ResponseEntity.ok(mapOf("ok" to true, "certKey" to certKey))
    }

    @PostMapping("/dossier")
    fun dossier(request: HttpServletRequest, @RequestBody body: DossierRequest): ResponseEntity<Any> {
        val hasWorker = validWorkerToken(request.getHeader(InternalJudgingWorkerController.TOKEN_HEADER))
        val hasAttest = validAttestationToken(request.getHeader(ATTESTATION_HEADER))
        if (!hasWorker && !hasAttest) {
            return error(request, HttpStatus.UNAUTHORIZED, "WORKER_AUTH_FAILED")
        }
        val pillar = body.pillar?.trim()?.takeIf { it.isNotEmpty() }
        if (pillar != null && !CertificationParityEvaluator.isAllowedPillar(pillar)) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_PILLAR")
        }
        val expected = body.expectedKeys.map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        return ResponseEntity.ok(certificationApi.evaluateParity(expected, pillar))
    }

    companion object {
        const val ATTESTATION_HEADER = "X-CodeNavi-Attestation-Token"
    }
}

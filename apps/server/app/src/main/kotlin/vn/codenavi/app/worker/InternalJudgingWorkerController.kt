package vn.codenavi.app.worker

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import org.springframework.beans.factory.ObjectProvider
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JobV1EnvelopeAdapter
import vn.codenavi.judging.api.JobV1ValidationResult
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.LeaseInputOutcome
import vn.codenavi.judging.api.WorkerHeartbeatCommand
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.math.BigDecimal
import java.time.Clock
import java.util.UUID

data class HeartbeatRequest(
    val capabilityKey: String,
    val instanceId: String,
    val workerId: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val profileDigest: String,
    val freeSlots: Int,
    val totalSlots: Int,
    val ttlSeconds: Long = 30,
)

data class ClaimRequest(
    val workerId: String,
    val capabilityKey: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val maxAllowedPriority: Int = 50,
    val leaseTtlSeconds: Long = 30,
)

data class RenewRequest(
    val taskId: UUID,
    val attempt: Int,
    val leaseHash: String,
    val extendSeconds: Long = 30,
)

data class CancelRequest(
    val taskId: UUID,
)

data class TaskInputRequest(
    val workerId: String,
    val attempt: Int,
    val leaseHash: String,
)

data class ResultRequest(
    val taskId: UUID,
    val attempt: Int,
    val leaseHash: String,
    val revisionId: UUID,
    val verdict: String,
    val score: BigDecimal? = null,
    val stars: Int? = null,
    val publicResult: Map<String, Any?> = emptyMap(),
    val privateResult: Map<String, Any?> = emptyMap(),
    val idempotencyKey: String? = null,
    val generation: Int? = null,
    val infraErrorCode: String? = null,
    val phaseTimingsMs: Map<String, Any?>? = null,
)

/**
 * Internal worker protocol HTTP bridge connecting Go/Python runner daemons to the
 * single-owner PostgreSQL 17 judging queue (`judging.tasks` + `judging.executor_capabilities`).
 * Every endpoint requires constant-time verified `X-CodeNavi-Worker-Token`.
 */
@RestController
@RequestMapping("/internal/judging")
class InternalJudgingWorkerController(
    private val judgingApi: JudgingApi,
    private val clock: Clock,
    private val localJudge: ObjectProvider<LocalJudgeWorkflow>,
    private val objectMapper: ObjectMapper,
    @Value("\${codenavi.worker-token:}")
    private val expectedToken: String,
) {
    private fun unauthorizedIfInvalid(request: HttpServletRequest): ResponseEntity<Any>? {
        val supplied = request.getHeader(TOKEN_HEADER)
        if (supplied.isNullOrBlank() || expectedToken.isBlank() ||
            !CryptoDigest.constantTimeEquals(supplied, expectedToken)
        ) {
            return error(request, HttpStatus.UNAUTHORIZED, "WORKER_AUTH_FAILED")
        }
        return null
    }

    private fun error(request: HttpServletRequest, status: HttpStatus, code: String): ResponseEntity<Any> {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return ResponseEntity.status(status).body(ErrorEnvelope(ErrorBody(code, reqId)))
    }

    @PostMapping("/heartbeat")
    fun heartbeat(request: HttpServletRequest, @RequestBody body: HeartbeatRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        judgingApi.recordHeartbeat(
            WorkerHeartbeatCommand(
                capabilityKey = body.capabilityKey,
                instanceId = body.instanceId,
                workerId = body.workerId,
                executorVersion = body.executorVersion,
                runtimeDigest = body.runtimeDigest,
                profileDigest = body.profileDigest,
                freeSlots = body.freeSlots,
                totalSlots = body.totalSlots,
                ttlSeconds = body.ttlSeconds,
                now = clock.instant(),
            ),
        )
        return ResponseEntity.ok(mapOf("ok" to true, "freeSlots" to body.freeSlots, "totalSlots" to body.totalSlots))
    }

    @PostMapping("/claim")
    fun claim(request: HttpServletRequest, @RequestBody body: ClaimRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val claimed: ClaimedTask? = judgingApi.claimNextTask(
            workerId = body.workerId,
            capabilityKey = body.capabilityKey,
            executorVersion = body.executorVersion,
            runtimeDigest = body.runtimeDigest,
            maxAllowedPriority = body.maxAllowedPriority,
            leaseTtlSeconds = body.leaseTtlSeconds,
            now = clock.instant(),
        )
        if (claimed == null) return ResponseEntity.noContent().build()
        val local = localJudge.ifAvailable ?: return ResponseEntity.ok(claimed)
        val payload = local.payloadFor(claimed)
        if (payload == null) {
            judgingApi.cancelTask(claimed.taskId, clock.instant())
            return ResponseEntity.noContent().build()
        }
        return ResponseEntity.ok(LocalWorkerClaim(claimed, payload))
    }

    @PostMapping("/renew")
    fun renew(request: HttpServletRequest, @RequestBody body: RenewRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val extended = judgingApi.renewLease(
            taskId = body.taskId,
            attempt = body.attempt,
            leaseHash = body.leaseHash,
            extendSeconds = body.extendSeconds,
            now = clock.instant(),
        )
        return if (extended == null) {
            error(request, HttpStatus.CONFLICT, "LEASE_EXPIRED")
        } else {
            ResponseEntity.ok(mapOf("leaseUntil" to extended.toString()))
        }
    }

    @PostMapping("/cancel")
    fun cancel(request: HttpServletRequest, @RequestBody body: CancelRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val cancelled = judgingApi.cancelTask(body.taskId, clock.instant())
        if (!cancelled) {
            return if (judgingApi.findTaskStatus(body.taskId) == null) {
                error(request, HttpStatus.NOT_FOUND, "TASK_NOT_FOUND")
            } else {
                error(request, HttpStatus.CONFLICT, "TASK_NOT_CANCELLABLE")
            }
        }
        return ResponseEntity.ok(mapOf("outcome" to "CANCELLED", "taskId" to body.taskId.toString()))
    }

    // ARCH-01: lease-bound learner input. `judging.tasks.job_payload` never carries
    // sourceCode/customInput; a worker proves workerId+attempt+leaseHash inside the
    // lease window and gets the transient payload with no-store caching.
    @PostMapping("/v1/tasks/{taskId}/input")
    fun taskInputV1(
        request: HttpServletRequest,
        @PathVariable taskId: String,
        @RequestBody body: TaskInputRequest,
    ): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val parsed = try {
            UUID.fromString(taskId)
        } catch (_: IllegalArgumentException) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_TASK_ID")
        }
        return when (
            val outcome = judgingApi.readLeasedTaskInput(
                taskId = parsed,
                workerId = body.workerId,
                attempt = body.attempt,
                leaseHash = body.leaseHash,
                now = clock.instant(),
            )
        ) {
            is LeaseInputOutcome.TaskNotFound -> error(request, HttpStatus.NOT_FOUND, "TASK_NOT_FOUND")
            is LeaseInputOutcome.StaleLease -> error(request, HttpStatus.CONFLICT, "STALE_LEASE")
            is LeaseInputOutcome.LeaseExpired -> error(request, HttpStatus.CONFLICT, "LEASE_EXPIRED")
            is LeaseInputOutcome.Ok -> ResponseEntity.ok()
                .header("Cache-Control", "no-store")
                .body(
                    mapOf(
                        "sourceCode" to outcome.input.sourceCode,
                        "customInput" to outcome.input.customInput,
                        "manifestDigest" to outcome.input.manifestDigest,
                    ),
                )
        }
    }

    @GetMapping("/tasks/{taskId}")
    fun status(request: HttpServletRequest, @PathVariable taskId: String): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val parsed = try {
            UUID.fromString(taskId)
        } catch (_: IllegalArgumentException) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_TASK_ID")
        }
        val view = judgingApi.findTaskStatus(parsed)
            ?: return error(request, HttpStatus.NOT_FOUND, "TASK_NOT_FOUND")
        return ResponseEntity.ok(view)
    }

    @PostMapping("/requeue")
    fun requeue(request: HttpServletRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val summary = judgingApi.requeueExpiredTasks(clock.instant())
        return ResponseEntity.ok(
            mapOf("requeued" to summary.requeued, "deadLettered" to summary.deadLettered),
        )
    }

    @PostMapping("/v1/claim")
    fun claimV1(request: HttpServletRequest, @RequestBody body: ClaimRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val claimed: ClaimedTask? = judgingApi.claimNextTask(
            workerId = body.workerId,
            capabilityKey = body.capabilityKey,
            executorVersion = body.executorVersion,
            runtimeDigest = body.runtimeDigest,
            maxAllowedPriority = body.maxAllowedPriority,
            leaseTtlSeconds = body.leaseTtlSeconds,
            now = clock.instant(),
        )
        if (claimed == null) return ResponseEntity.noContent().build()
        val envelope = when (val res = JobV1EnvelopeAdapter.toJobEnvelopeV1(claimed)) {
            is JobV1ValidationResult.Ok -> res.value
            is JobV1ValidationResult.Err -> {
                // A10: never leak the just-acquired lease. The persisted payload cannot be
                // converted into job-v1, so the task is dead-lettered and the record fails
                // closed instead of waiting out the TTL and re-leasing forever.
                judgingApi.abandonUnusableTask(claimed.taskId, res.code, clock.instant())
                return error(request, HttpStatus.CONFLICT, res.code)
            }
        }
        return ResponseEntity.ok(JobV1WireCodec.encodeJob(objectMapper, envelope))
    }

    @PostMapping("/v1/result")
    fun resultV1(request: HttpServletRequest, @RequestBody rawBody: String): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val resultEnvelope = when (val parsed = JobV1WireCodec.decodeAndValidateResult(objectMapper, rawBody)) {
            is JobV1ValidationResult.Ok -> parsed.value
            is JobV1ValidationResult.Err -> {
                val status = if (parsed.code == JobV1EnvelopeAdapter.ERR_PAYLOAD_TOO_LARGE) {
                    HttpStatus.PAYLOAD_TOO_LARGE
                } else {
                    HttpStatus.BAD_REQUEST
                }
                return error(request, status, parsed.code)
            }
        }
        // A20: the Idempotency-Key is transport metadata, so it is validated before any lookup; a
        // malformed header must be 400 even when the envelope is otherwise unusable.
        val rawHeaderKey = request.getHeader("Idempotency-Key")
        val headerKey = rawHeaderKey?.trim()
        if (headerKey != null && (headerKey.isEmpty() || headerKey.length > MAX_IDEMPOTENCY_KEY_LENGTH)) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_IDEMPOTENCY_KEY")
        }
        val decodedAttempt = JobV1EnvelopeAdapter.decodeAttemptId(resultEnvelope.attemptId)
            ?: return error(request, HttpStatus.BAD_REQUEST, JobV1EnvelopeAdapter.ERR_INVALID_FIELD)
        val taskStatus = judgingApi.findTaskStatus(decodedAttempt.taskId)
            ?: return error(request, HttpStatus.NOT_FOUND, "TASK_NOT_FOUND")
        // A11: a result envelope may only finalize the exact record/domain the task owns.
        JobV1EnvelopeAdapter.ownershipError(
            resultEnvelope,
            expectedRecordId = taskStatus.recordId,
            expectedDomainId = taskStatus.domainId,
        )?.let { code -> return error(request, HttpStatus.CONFLICT, code) }
        val rawRev = taskStatus.jobPayload["revisionId"] as? String
            ?: return error(request, HttpStatus.CONFLICT, "INVALID_JOB_ENVELOPE")
        val revisionId = runCatching { UUID.fromString(rawRev) }.getOrNull()
            ?: return error(request, HttpStatus.CONFLICT, "INVALID_JOB_ENVELOPE")
        val purpose = taskStatus.jobPayload["purpose"] as? String
        val cmd = when (
            val mapped = JobV1EnvelopeAdapter.toFinalizeCommand(
                result = resultEnvelope,
                revisionId = revisionId,
                now = clock.instant(),
                idempotencyKeyOverride = headerKey,
            )
        ) {
            is JobV1ValidationResult.Ok ->
                // LBUG-02: runs report execution results only and never award score/stars.
                if (purpose == "run") mapped.value.copy(score = null, stars = null) else mapped.value
            is JobV1ValidationResult.Err -> return error(request, HttpStatus.BAD_REQUEST, mapped.code)
        }
        val outcome = judgingApi.finalizeTaskResult(cmd)
        return when (outcome) {
            FinalizeOutcome.ACCEPTED -> ResponseEntity.ok(mapOf("outcome" to "ACCEPTED", "idempotentReplay" to false))
            FinalizeOutcome.IDEMPOTENT_REPLAY ->
                ResponseEntity.ok(mapOf("outcome" to "ACCEPTED", "idempotentReplay" to true))
            FinalizeOutcome.RESULT_CONFLICT -> error(request, HttpStatus.CONFLICT, "RESULT_CONFLICT")
            FinalizeOutcome.INVALID_GENERATION -> error(request, HttpStatus.CONFLICT, "INVALID_GENERATION")
            FinalizeOutcome.STALE_REJECTED -> error(request, HttpStatus.CONFLICT, "STALE_REJECTED")
        }
    }

    @PostMapping("/result")
    fun result(request: HttpServletRequest, @RequestBody body: ResultRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }

        val idempotencyKey = body.idempotencyKey?.trim()
        if (idempotencyKey != null && (idempotencyKey.isEmpty() || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH)) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_IDEMPOTENCY_KEY")
        }
        val verdict = body.verdict.trim().uppercase()
        if (verdict !in ALLOWED_VERDICTS) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_RESULT")
        }
        if (body.generation != null && body.generation < 1) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_GENERATION")
        }
        if (body.stars != null && body.stars !in 0..3) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_RESULT")
        }
        if (body.score != null && !body.score.toDouble().isFinite()) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_RESULT")
        }
        if (!allNumbersFinite(body.publicResult) || !allNumbersFinite(body.privateResult)) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_RESULT")
        }
        val infraErrorCode = body.infraErrorCode?.trim()?.takeIf { it.isNotEmpty() }
        if (infraErrorCode != null) {
            if (verdict != "SE") {
                return error(request, HttpStatus.BAD_REQUEST, "INFRA_VERDICT_CONFLICT")
            }
            if (infraErrorCode !in ALLOWED_INFRA_ERROR_CODES) {
                return error(request, HttpStatus.BAD_REQUEST, "INVALID_INFRA_ERROR_CODE")
            }
        }
        if (body.phaseTimingsMs != null && !validPhaseTimings(body.phaseTimingsMs)) {
            return error(request, HttpStatus.BAD_REQUEST, "INVALID_PHASE_TIMINGS")
        }

        val outcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = body.taskId,
                attempt = body.attempt,
                leaseHash = body.leaseHash,
                revisionId = body.revisionId,
                verdict = verdict,
                score = body.score,
                stars = body.stars,
                publicResult = body.publicResult,
                privateResult = body.privateResult,
                now = clock.instant(),
                idempotencyKey = idempotencyKey,
                generation = body.generation,
                infraErrorCode = infraErrorCode,
                phaseTimingsMs = body.phaseTimingsMs,
            ),
        )
        return when (outcome) {
            FinalizeOutcome.ACCEPTED -> ResponseEntity.ok(mapOf("outcome" to "ACCEPTED", "idempotentReplay" to false))
            FinalizeOutcome.IDEMPOTENT_REPLAY ->
                ResponseEntity.ok(mapOf("outcome" to "ACCEPTED", "idempotentReplay" to true))
            FinalizeOutcome.RESULT_CONFLICT -> error(request, HttpStatus.CONFLICT, "RESULT_CONFLICT")
            FinalizeOutcome.INVALID_GENERATION -> error(request, HttpStatus.CONFLICT, "INVALID_GENERATION")
            FinalizeOutcome.STALE_REJECTED -> error(request, HttpStatus.CONFLICT, "STALE_REJECTED")
        }
    }

    private fun validPhaseTimings(timings: Map<String, Any?>): Boolean {
        if (timings.keys.any { it !in TIMING_KEYS }) return false
        val total = timings["total"]?.let(::nonNegativeFinite) ?: return false
        for (key in TIMING_PHASES) {
            if (!timings.containsKey(key)) continue
            val value = timings[key]?.let(::nonNegativeFinite) ?: return false
            if (value > total) return false
        }
        return true
    }

    private fun nonNegativeFinite(raw: Any?): Double? {
        val value = (raw as? Number)?.toDouble() ?: return null
        if (!value.isFinite() || value < 0.0) return null
        return value
    }

    private fun allNumbersFinite(raw: Any?): Boolean = when (raw) {
        null -> true
        is Double -> raw.isFinite()
        is Float -> raw.isFinite()
        is Number -> raw.toDouble().isFinite()
        is Map<*, *> -> raw.values.all(::allNumbersFinite)
        is Iterable<*> -> raw.all(::allNumbersFinite)
        else -> true
    }

    companion object {
        const val TOKEN_HEADER = "X-CodeNavi-Worker-Token"
        private const val MAX_IDEMPOTENCY_KEY_LENGTH = 128

        private val ALLOWED_VERDICTS = setOf("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE")
        private val ALLOWED_INFRA_ERROR_CODES = setOf(
            "SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
            "GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE",
        )
        private val TIMING_KEYS = setOf("compile", "run", "check", "cleanup", "total")
        private val TIMING_PHASES = listOf("compile", "run", "check", "cleanup")
    }
}

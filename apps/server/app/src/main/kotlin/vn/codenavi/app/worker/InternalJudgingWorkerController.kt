package vn.codenavi.app.worker

import jakarta.servlet.http.HttpServletRequest
import org.springframework.beans.factory.ObjectProvider
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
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
    @Value("\${codenavi.worker-token:dev-worker-token-change-me}")
    private val expectedToken: String,
) {
    private fun unauthorizedIfInvalid(request: HttpServletRequest): ResponseEntity<Any>? {
        val supplied = request.getHeader(TOKEN_HEADER)
        if (supplied.isNullOrBlank() || expectedToken.isBlank() ||
            !CryptoDigest.constantTimeEquals(supplied, expectedToken)
        ) {
            val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                .body(ErrorEnvelope(ErrorBody("WORKER_AUTH_FAILED", reqId)))
        }
        return null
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
            val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
            ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorEnvelope(ErrorBody("LEASE_EXPIRED", reqId)))
        } else {
            ResponseEntity.ok(mapOf("leaseUntil" to extended.toString()))
        }
    }

    @PostMapping("/result")
    fun result(request: HttpServletRequest, @RequestBody body: ResultRequest): ResponseEntity<Any> {
        unauthorizedIfInvalid(request)?.let { return it }
        val outcome = judgingApi.finalizeTaskResult(
            FinalizeTaskResultCommand(
                taskId = body.taskId,
                attempt = body.attempt,
                leaseHash = body.leaseHash,
                revisionId = body.revisionId,
                verdict = body.verdict,
                score = body.score,
                stars = body.stars,
                publicResult = body.publicResult,
                privateResult = body.privateResult,
                now = clock.instant(),
            ),
        )
        return if (outcome == FinalizeOutcome.ACCEPTED) {
            ResponseEntity.ok(mapOf("outcome" to "ACCEPTED"))
        } else {
            val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
            ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorEnvelope(ErrorBody("STALE_REJECTED", reqId)))
        }
    }

    companion object {
        const val TOKEN_HEADER = "X-CodeNavi-Worker-Token"
    }
}

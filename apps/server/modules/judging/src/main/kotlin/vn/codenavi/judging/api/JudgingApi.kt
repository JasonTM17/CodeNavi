package vn.codenavi.judging.api

import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

data class EnqueueTaskCommand(
    val domainId: String,
    val recordId: UUID,
    val generation: Int,
    val priority: Int, // 1=contest, 5=practice/game, 10=run, 50=rejudge
    val capabilityKey: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val jobPayload: Map<String, Any?>,
    val now: Instant,
    /** Approved content manifest SHA-256 (64 lowercase hex) or null when unknown. */
    val manifestDigest: String? = null,
)

data class ClaimedTask(
    val taskId: UUID,
    val domainId: String,
    val recordId: UUID,
    val generation: Int,
    val attempt: Int,
    val priority: Int,
    val leaseHash: String,
    val leaseUntil: Instant,
    val jobPayload: Map<String, Any?> = emptyMap(),
    val manifestDigest: String? = null,
)

/**
 * Outcome of a lease-proof input read. `source` / `customInput` are returned only
 * for [Ok]; every other variant is an explicit fail-closed rejection.
 */
sealed interface LeaseInputOutcome {
    data class Ok(val input: LeasedTaskInput) : LeaseInputOutcome
    data object TaskNotFound : LeaseInputOutcome
    data object StaleLease : LeaseInputOutcome
    data object LeaseExpired : LeaseInputOutcome
}

/** Transient worker-only payload served inside a valid lease window. */
data class LeasedTaskInput(
    val taskId: UUID,
    val recordId: UUID,
    val generation: Int,
    val leaseUntil: Instant,
    val sourceCode: String,
    val customInput: String?,
    val manifestDigest: String?,
)

data class FinalizeTaskResultCommand(
    val taskId: UUID,
    val attempt: Int,
    val leaseHash: String,
    val revisionId: UUID,
    val verdict: String,
    val score: BigDecimal?,
    val stars: Int?,
    val publicResult: Map<String, Any?>,
    val privateResult: Map<String, Any?>,
    val now: Instant,
    val idempotencyKey: String? = null,
    val generation: Int? = null,
    val infraErrorCode: String? = null,
    val phaseTimingsMs: Map<String, Any?>? = null,
)

enum class FinalizeOutcome { ACCEPTED, IDEMPOTENT_REPLAY, RESULT_CONFLICT, INVALID_GENERATION, STALE_REJECTED }

/**
 * A10: a task enqueued while no live executor heartbeat existed is persisted with this
 * placeholder digest. Any worker advertising the same `capability_key` may adopt it and
 * stamps its own attested `executor_version`/`runtime_digest` on claim, so a cold start or
 * a worker rolling upgrade never orphans the task behind a dead digest.
 */
object JudgingAttestation {
    const val UNATTESTED_RUNTIME_DIGEST = "sha256:unattested"
}

data class TaskStatusView(
    val taskId: UUID,
    val domainId: String,
    val recordId: UUID,
    val generation: Int,
    val attempt: Int,
    val priority: Int,
    val status: String,
    val maxAttempts: Int,
    val leaseUntil: Instant?,
    val jobPayload: Map<String, Any?>,
)

data class RequeueSummary(
    val requeued: Int,
    val deadLettered: Int,
)

data class WorkerHeartbeatCommand(
    val capabilityKey: String,
    val instanceId: String,
    val workerId: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val profileDigest: String,
    val freeSlots: Int,
    val totalSlots: Int,
    val ttlSeconds: Long,
    val now: Instant,
)

data class LiveCapability(
    val capabilityKey: String,
    val instanceId: String,
    val workerId: String,
    val executorVersion: String,
    val runtimeDigest: String,
    val freeSlots: Int,
    val totalSlots: Int,
    val expiresAt: Instant,
    val profileDigest: String = "",
)

interface JudgingApi {
    fun enqueueTask(command: EnqueueTaskCommand): UUID

    /** Claims due work or replaces an expired lease for this worker's exact runtime profile. */
    fun claimNextTask(
        workerId: String,
        capabilityKey: String,
        executorVersion: String,
        runtimeDigest: String,
        maxAllowedPriority: Int,
        leaseTtlSeconds: Long,
        now: Instant,
    ): ClaimedTask?

    fun renewLease(taskId: UUID, attempt: Int, leaseHash: String, extendSeconds: Long, now: Instant): Instant?
    fun reclaimExpiredLease(taskId: UUID, newWorkerId: String, leaseTtlSeconds: Long, now: Instant): ClaimedTask?
    fun cancelTask(taskId: UUID, now: Instant): Boolean
    /**
     * A10: releases a claim whose envelope cannot be executed (`/v1/claim` returned an
     * error). The task is dead-lettered with [reasonCode] and the record fails closed with
     * `SE` instead of staying `leased` until the lease TTL expires.
     */
    fun abandonUnusableTask(taskId: UUID, reasonCode: String, now: Instant): Boolean = cancelTask(taskId, now)
    /** Fence a dispatched task while the calling submission transaction cancels the record. */
    fun cancelDispatchedTask(domainId: String, recordId: UUID, generation: Int, now: Instant)
    fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome
    /**
     * Lease-authenticated read of learner payload for this exact attempt. Returns
     * [LeaseInputOutcome.Ok] only when status = 'leased', the worker/attempt/lease
     * hash all match and `lease_until > now`.
     */
    fun readLeasedTaskInput(
        taskId: UUID,
        workerId: String,
        attempt: Int,
        leaseHash: String,
        now: Instant,
    ): LeaseInputOutcome = LeaseInputOutcome.TaskNotFound
    fun findTaskStatus(taskId: UUID): TaskStatusView?
    fun requeueExpiredTasks(now: Instant): RequeueSummary
    fun recordHeartbeat(command: WorkerHeartbeatCommand)
    fun listLiveCapabilities(capabilityKey: String, now: Instant): List<LiveCapability>

    /** All non-expired executor capability registrations across every capability key. */
    fun listAllLiveCapabilities(now: Instant): List<LiveCapability>

    /** Pending plus leased judging tasks in this domain (active queue pressure indicator). */
    fun countActiveTasks(domainId: String): Int
}

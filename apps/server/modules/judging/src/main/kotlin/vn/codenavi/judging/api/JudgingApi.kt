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
)

enum class FinalizeOutcome { ACCEPTED, STALE_REJECTED }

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
    fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome
    fun recordHeartbeat(command: WorkerHeartbeatCommand)
    fun listLiveCapabilities(capabilityKey: String, now: Instant): List<LiveCapability>

    /** All non-expired executor capability registrations across every capability key. */
    fun listAllLiveCapabilities(now: Instant): List<LiveCapability>

    /** Pending plus leased judging tasks in this domain (active queue pressure indicator). */
    fun countActiveTasks(domainId: String): Int

    /** Total submission records owned by one user in this domain. */
    fun countUserRecords(domainId: String, uid: Long): Int
}

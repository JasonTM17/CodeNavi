package vn.codenavi.judging.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.LiveCapability
import vn.codenavi.judging.api.WorkerHeartbeatCommand
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresJudgingRepository(
    private val jdbc: JdbcClient,
    private val submissionApi: SubmissionApi,
    private val objectMapper: ObjectMapper,
) : JudgingApi {

    override fun enqueueTask(command: EnqueueTaskCommand): UUID {
        require(command.priority in setOf(1, 5, 10, 50)) {
            "Invalid OJ task priority: ${command.priority}. Allowed: 1, 5, 10, 50"
        }
        val taskId = UuidV7.generate(command.now)
        val payloadJson = objectMapper.writeValueAsString(command.jobPayload)
        jdbc.sql(
            """
            INSERT INTO judging.tasks (
                id, domain_id, record_id, generation, attempt, status, priority,
                capability_key, executor_version, runtime_digest, job_payload,
                available_at, created_at, updated_at
            ) VALUES (
                :id, :domainId, :recordId, :generation, 0, 'pending', :priority,
                :capKey, :execVer, :rtDigest, :payload::jsonb,
                :now, :now, :now
            )
            """.trimIndent(),
        )
            .param("id", taskId)
            .param("domainId", command.domainId)
            .param("recordId", command.recordId)
            .param("generation", command.generation)
            .param("priority", command.priority)
            .param("capKey", command.capabilityKey)
            .param("execVer", command.executorVersion)
            .param("rtDigest", command.runtimeDigest)
            .param("payload", payloadJson)
            .param("now", Timestamp.from(command.now))
            .update()
        return taskId
    }

    @Transactional
    override fun claimNextTask(
        workerId: String,
        capabilityKey: String,
        executorVersion: String,
        runtimeDigest: String,
        maxAllowedPriority: Int,
        leaseTtlSeconds: Long,
        now: java.time.Instant,
    ): ClaimedTask? {
        require(workerId.isNotBlank() && leaseTtlSeconds > 0) { "A worker and a positive lease TTL are required" }
        val leaseHash = CryptoDigest.sha256Hex("$workerId|$now|${UuidV7.generate(now)}")
        val leaseUntil = now.plusSeconds(leaseTtlSeconds)

        retireExhaustedLeases(capabilityKey, executorVersion, runtimeDigest, maxAllowedPriority, now)

        val transition = jdbc.sql(
            """
            WITH next_task AS (
                SELECT id, status
                FROM judging.tasks
                WHERE ((status = 'pending' AND available_at <= :now)
                    OR (status = 'leased' AND lease_until <= :now))
                  AND attempt < max_attempts
                  AND priority <= :maxPriority
                  AND capability_key = :capKey
                  AND executor_version = :execVer
                  AND runtime_digest = :rtDigest
                ORDER BY priority ASC, available_at ASC, created_at ASC, id ASC
                FOR UPDATE SKIP LOCKED
                LIMIT 1
            )
            UPDATE judging.tasks t
            SET status = 'leased',
                attempt = t.attempt + 1,
                lease_owner = :workerId,
                lease_hash = :leaseHash,
                lease_until = :leaseUntil,
                updated_at = :now
            FROM next_task
            WHERE t.id = next_task.id
            RETURNING t.id, t.domain_id, t.record_id, t.generation, t.attempt, t.priority, t.lease_hash, t.lease_until,
                      next_task.status AS previous_status
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("maxPriority", maxAllowedPriority)
            .param("capKey", capabilityKey)
            .param("execVer", executorVersion)
            .param("rtDigest", runtimeDigest)
            .param("workerId", workerId)
            .param("leaseHash", leaseHash)
            .param("leaseUntil", Timestamp.from(leaseUntil))
            .query { rs, _ ->
                ClaimTransition(mapClaimedTask(rs), rs.getString("previous_status") == "leased")
            }
            .optional()
            .orElse(null) ?: return null

        val claimed = transition.claimed
        if (transition.recovered) closeExpiredAttempt(claimed.taskId, claimed.attempt - 1, now)
        startAttempt(claimed, workerId, now)
        return claimed
    }

    private data class ClaimTransition(val claimed: ClaimedTask, val recovered: Boolean)

    private data class ExhaustedLease(
        val taskId: UUID,
        val domainId: String,
        val recordId: UUID,
        val generation: Int,
        val attempt: Int,
    )

    private fun retireExhaustedLeases(
        capabilityKey: String,
        executorVersion: String,
        runtimeDigest: String,
        maxAllowedPriority: Int,
        now: Instant,
    ) {
        val exhausted = jdbc.sql(
            """
            WITH exhausted AS (
                SELECT id
                FROM judging.tasks
                WHERE status = 'leased' AND lease_until <= :now AND attempt >= max_attempts
                  AND capability_key = :capKey AND executor_version = :execVer AND runtime_digest = :rtDigest
                  AND priority <= :maxPriority
                ORDER BY lease_until, id
                FOR UPDATE SKIP LOCKED
                LIMIT 16
            )
            UPDATE judging.tasks t
            SET status = 'dead_letter', lease_owner = NULL, lease_hash = NULL, lease_until = NULL,
                last_infra_error = 'WORKER_LEASE_EXHAUSTED', updated_at = :now
            FROM exhausted
            WHERE t.id = exhausted.id
            RETURNING t.id, t.domain_id, t.record_id, t.generation, t.attempt
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("capKey", capabilityKey)
            .param("execVer", executorVersion)
            .param("rtDigest", runtimeDigest)
            .param("maxPriority", maxAllowedPriority)
            .query { rs, _ ->
                ExhaustedLease(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("domain_id"),
                    rs.getObject("record_id", UUID::class.java),
                    rs.getInt("generation"),
                    rs.getInt("attempt"),
                )
            }
            .list()

        for (task in exhausted) {
            closeExpiredAttempt(task.taskId, task.attempt, now)
            val summary = submissionApi.findSummaryById(task.domainId, task.recordId) ?: continue
            val revisionId = summary.revisionId ?: continue
            if (summary.generation != task.generation) continue
            // The submission port preserves its generation fence for the terminal system error.
            submissionApi.finalizeRecord(
                FinalizeRecordCommand(
                    domainId = task.domainId,
                    recordId = task.recordId,
                    expectedGeneration = task.generation,
                    revisionId = revisionId,
                    verdict = "SE",
                    score = null,
                    stars = null,
                    publicResult = mapOf("reasonCode" to "WORKER_LEASE_EXHAUSTED"),
                    privateResult = emptyMap(),
                    now = now,
                ),
            )
        }
    }

    private fun closeExpiredAttempt(taskId: UUID, attempt: Int, now: Instant) {
        jdbc.sql(
            """
            UPDATE judging.task_attempts
            SET finished_at = :now, outcome = 'lease_expired'
            WHERE task_id = :taskId AND attempt_no = :attempt AND finished_at IS NULL
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("taskId", taskId)
            .param("attempt", attempt)
            .update()
    }

    private fun startAttempt(claimed: ClaimedTask, workerId: String, now: Instant) {
        jdbc.sql(
            """
            INSERT INTO judging.task_attempts (id, task_id, attempt_no, worker_id, lease_hash, started_at)
            VALUES (:id, :taskId, :attemptNo, :workerId, :leaseHash, :now)
            """.trimIndent(),
        )
            .param("id", UuidV7.generate(now))
            .param("taskId", claimed.taskId)
            .param("attemptNo", claimed.attempt)
            .param("workerId", workerId)
            .param("leaseHash", claimed.leaseHash)
            .param("now", Timestamp.from(now))
            .update()
    }

    @Transactional
    override fun renewLease(taskId: UUID, attempt: Int, leaseHash: String, extendSeconds: Long, now: java.time.Instant): java.time.Instant? {
        require(extendSeconds > 0) { "extendSeconds must be positive" }
        val newUntil = now.plusSeconds(extendSeconds)
        return jdbc.sql(
            """
            UPDATE judging.tasks
            SET lease_until = :newUntil, updated_at = :now
            WHERE id = :taskId
              AND status = 'leased'
              AND attempt = :attempt
              AND lease_hash = :leaseHash
              AND lease_until > :now
            RETURNING lease_until
            """.trimIndent(),
        )
            .param("newUntil", Timestamp.from(newUntil))
            .param("now", Timestamp.from(now))
            .param("taskId", taskId)
            .param("attempt", attempt)
            .param("leaseHash", leaseHash)
            .query { rs, _ -> rs.getTimestamp("lease_until").toInstant() }
            .optional()
            .orElse(null)
    }

    @Transactional
    override fun reclaimExpiredLease(taskId: UUID, newWorkerId: String, leaseTtlSeconds: Long, now: java.time.Instant): ClaimedTask? {
        require(newWorkerId.isNotBlank() && leaseTtlSeconds > 0) { "workerId and positive leaseTtlSeconds required" }
        val newLeaseHash = CryptoDigest.sha256Hex("$newWorkerId|$now|reclaim|${UuidV7.generate(now)}")
        val newLeaseUntil = now.plusSeconds(leaseTtlSeconds)

        val previousAttempt = jdbc.sql(
            """
            SELECT attempt
            FROM judging.tasks
            WHERE id = :taskId
              AND status = 'leased'
              AND lease_until <= :now
              AND attempt < max_attempts
            FOR UPDATE
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .param("now", Timestamp.from(now))
            .query(Int::class.java)
            .optional()
            .orElse(null) ?: return null

        closeExpiredAttempt(taskId, previousAttempt, now)

        val claimed = jdbc.sql(
            """
            UPDATE judging.tasks
            SET attempt = attempt + 1,
                lease_owner = :workerId,
                lease_hash = :leaseHash,
                lease_until = :leaseUntil,
                updated_at = :now
            WHERE id = :taskId
            RETURNING id, domain_id, record_id, generation, attempt, priority, lease_hash, lease_until
            """.trimIndent(),
        )
            .param("workerId", newWorkerId)
            .param("leaseHash", newLeaseHash)
            .param("leaseUntil", Timestamp.from(newLeaseUntil))
            .param("now", Timestamp.from(now))
            .param("taskId", taskId)
            .query { rs, _ -> mapClaimedTask(rs) }
            .single()

        startAttempt(claimed, newWorkerId, now)
        return claimed
    }

    private fun mapClaimedTask(rs: ResultSet) = ClaimedTask(
        taskId = rs.getObject("id", UUID::class.java),
        domainId = rs.getString("domain_id"),
        recordId = rs.getObject("record_id", UUID::class.java),
        generation = rs.getInt("generation"),
        attempt = rs.getInt("attempt"),
        priority = rs.getInt("priority"),
        leaseHash = rs.getString("lease_hash").trim(),
        leaseUntil = rs.getTimestamp("lease_until").toInstant(),
    )

    @Transactional
    override fun cancelTask(taskId: UUID, now: java.time.Instant): Boolean {
        val row = jdbc.sql(
            """
            SELECT domain_id, record_id, status, attempt
            FROM judging.tasks
            WHERE id = :taskId AND status IN ('pending', 'leased')
            FOR UPDATE
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .query { rs, _ -> Triple(rs.getString("domain_id"), rs.getObject("record_id", UUID::class.java), rs.getInt("attempt")) }
            .optional()
            .orElse(null) ?: return false

        jdbc.sql(
            """
            UPDATE judging.tasks
            SET status = 'cancelled', lease_owner = NULL, lease_hash = NULL, lease_until = NULL, updated_at = :now
            WHERE id = :taskId
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("taskId", taskId)
            .update()

        if (row.third > 0) {
            jdbc.sql(
                """
                UPDATE judging.task_attempts
                SET finished_at = :now, outcome = 'cancelled'
                WHERE task_id = :taskId AND attempt_no = :attemptNo AND finished_at IS NULL
                """.trimIndent(),
            )
                .param("now", Timestamp.from(now))
                .param("taskId", taskId)
                .param("attemptNo", row.third)
                .update()
        }

        submissionApi.cancelRecord(row.first, row.second, now)
        return true
    }

    /**
     * Single-Owner Lease Finalize Coordinator (fixes ADR 0015 v2 #2).
     * Lease ownership lives strictly on judging.tasks; submission.records only checks generation/lifecycle.
     */
    @Transactional
    override fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome {
        val taskInfo = jdbc.sql(
            """
            SELECT domain_id, record_id, generation
            FROM judging.tasks
            WHERE id = :taskId
              AND status = 'leased'
              AND attempt = :attempt
              AND lease_hash = :leaseHash
              AND lease_until > :now
            FOR UPDATE
            """.trimIndent(),
        )
            .param("now", Timestamp.from(command.now))
            .param("taskId", command.taskId)
            .param("attempt", command.attempt)
            .param("leaseHash", command.leaseHash)
            .query { rs, _ ->
                Triple(
                    rs.getString("domain_id"),
                    rs.getObject("record_id", UUID::class.java),
                    rs.getInt("generation"),
                )
            }
            .optional()
            .orElse(null)

        if (taskInfo == null) {
            return FinalizeOutcome.STALE_REJECTED
        }

        val finalized = submissionApi.finalizeRecord(
            FinalizeRecordCommand(
                domainId = taskInfo.first,
                recordId = taskInfo.second,
                expectedGeneration = taskInfo.third,
                revisionId = command.revisionId,
                verdict = command.verdict,
                score = command.score,
                stars = command.stars,
                publicResult = command.publicResult,
                privateResult = command.privateResult,
                now = command.now,
            ),
        )
        // The task row remains locked until the record and its attempt commit together.
        // A superseded record cannot be completed by this generation again.
        val retired = jdbc.sql(
            """
            UPDATE judging.tasks
            SET status = :status, lease_owner = NULL, lease_hash = NULL,
                lease_until = NULL, updated_at = :now
            WHERE id = :taskId
            """.trimIndent(),
        )
            .param("status", if (finalized) "completed" else "cancelled")
            .param("now", Timestamp.from(command.now))
            .param("taskId", command.taskId)
            .update()
        check(retired == 1) { "Missing locked judging task" }

        val closed = jdbc.sql(
            """
            UPDATE judging.task_attempts
            SET finished_at = :now, outcome = :outcome
            WHERE task_id = :taskId AND attempt_no = :attemptNo AND finished_at IS NULL
            """.trimIndent(),
        )
            .param("now", Timestamp.from(command.now))
            .param("taskId", command.taskId)
            .param("attemptNo", command.attempt)
            .param("outcome", if (finalized) "completed" else "stale_rejected")
            .update()

        check(closed == 1) { "Expected one active judging attempt" }
        return if (finalized) FinalizeOutcome.ACCEPTED else FinalizeOutcome.STALE_REJECTED
    }

    override fun recordHeartbeat(command: WorkerHeartbeatCommand) {
        require(command.totalSlots >= 0 && command.freeSlots in 0..command.totalSlots) {
            "Invalid worker slot counts: free=${command.freeSlots}, total=${command.totalSlots}"
        }
        require(command.ttlSeconds > 0) { "ttlSeconds must be positive" }
        val expiresAt = command.now.plusSeconds(command.ttlSeconds)
        jdbc.sql(
            """
            INSERT INTO judging.executor_capabilities (
                capability_key, instance_id, worker_id, executor_version, runtime_digest,
                profile_digest, free_slots, total_slots, heartbeat_at, expires_at
            ) VALUES (
                :capKey, :instanceId, :workerId, :execVer, :rtDigest,
                :profileDigest, :freeSlots, :totalSlots, :now, :expiresAt
            )
            ON CONFLICT (capability_key, instance_id) DO UPDATE
            SET worker_id = EXCLUDED.worker_id,
                executor_version = EXCLUDED.executor_version,
                runtime_digest = EXCLUDED.runtime_digest,
                profile_digest = EXCLUDED.profile_digest,
                free_slots = EXCLUDED.free_slots,
                total_slots = EXCLUDED.total_slots,
                heartbeat_at = EXCLUDED.heartbeat_at,
                expires_at = EXCLUDED.expires_at
            """.trimIndent(),
        )
            .param("capKey", command.capabilityKey)
            .param("instanceId", command.instanceId)
            .param("workerId", command.workerId)
            .param("execVer", command.executorVersion)
            .param("rtDigest", command.runtimeDigest)
            .param("profileDigest", command.profileDigest)
            .param("freeSlots", command.freeSlots)
            .param("totalSlots", command.totalSlots)
            .param("now", Timestamp.from(command.now))
            .param("expiresAt", Timestamp.from(expiresAt))
            .update()
    }

    override fun listLiveCapabilities(capabilityKey: String, now: java.time.Instant): List<LiveCapability> {
        return jdbc.sql(
            """
            SELECT capability_key, instance_id, worker_id, executor_version, runtime_digest,
                   free_slots, total_slots, expires_at
            FROM judging.executor_capabilities
            WHERE capability_key = :capKey AND expires_at > :now
            ORDER BY free_slots DESC, instance_id ASC
            """.trimIndent(),
        )
            .param("capKey", capabilityKey)
            .param("now", Timestamp.from(now))
            .query { rs, _ -> mapLiveCapability(rs) }
            .list()
    }

    override fun listAllLiveCapabilities(now: java.time.Instant): List<LiveCapability> {
        return jdbc.sql(
            """
            SELECT capability_key, instance_id, worker_id, executor_version, runtime_digest,
                   free_slots, total_slots, expires_at
            FROM judging.executor_capabilities
            WHERE expires_at > :now
            ORDER BY capability_key ASC, free_slots DESC, instance_id ASC
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .query { rs, _ -> mapLiveCapability(rs) }
            .list()
    }

    override fun countActiveTasks(domainId: String): Int {
        return jdbc.sql(
            """
            SELECT COUNT(*) FROM judging.tasks
            WHERE domain_id = :domainId AND status IN ('pending', 'leased')
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query(Int::class.java)
            .single()
    }

    override fun countUserRecords(domainId: String, uid: Long): Int {
        return jdbc.sql(
            "SELECT COUNT(*) FROM submission.records WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(Int::class.java)
            .single()
    }

    private fun mapLiveCapability(rs: java.sql.ResultSet): LiveCapability = LiveCapability(
        capabilityKey = rs.getString("capability_key"),
        instanceId = rs.getString("instance_id"),
        workerId = rs.getString("worker_id"),
        executorVersion = rs.getString("executor_version"),
        runtimeDigest = rs.getString("runtime_digest"),
        freeSlots = rs.getInt("free_slots"),
        totalSlots = rs.getInt("total_slots"),
        expiresAt = rs.getTimestamp("expires_at").toInstant(),
    )
}

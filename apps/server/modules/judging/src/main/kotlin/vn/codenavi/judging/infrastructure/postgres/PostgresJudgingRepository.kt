package vn.codenavi.judging.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.JudgingAttestation
import vn.codenavi.judging.api.LeaseInputOutcome
import vn.codenavi.judging.api.LiveCapability
import vn.codenavi.judging.api.RequeueSummary
import vn.codenavi.judging.api.TaskStatusView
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
    private val results = PostgresJudgingResultAndWorkerSupport(jdbc, submissionApi, objectMapper)


    override fun enqueueTask(command: EnqueueTaskCommand): UUID {
        require(command.priority in setOf(1, 5, 10, 50)) {
            "Invalid OJ task priority: ${command.priority}. Allowed: 1, 5, 10, 50"
        }
        val taskId = UuidV7.generate(command.now)
        val payloadJson = objectMapper.writeValueAsString(command.jobPayload)
        val manifestDigest = command.manifestDigest?.trim()?.takeIf { SHA256_HEX.matches(it) }
        jdbc.sql(
            """
            INSERT INTO judging.tasks (
                id, domain_id, record_id, generation, attempt, status, priority,
                capability_key, executor_version, runtime_digest, job_payload,
                manifest_digest, available_at, created_at, updated_at
            ) VALUES (
                :id, :domainId, :recordId, :generation, 0, 'pending', :priority,
                :capKey, :execVer, :rtDigest, :payload::jsonb,
                :manifestDigest, :now, :now, :now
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
            .param("manifestDigest", manifestDigest)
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
                  AND (
                      (executor_version = :execVer AND runtime_digest = :rtDigest)
                      OR runtime_digest = :unattestedDigest
                  )
                ORDER BY priority ASC, available_at ASC, created_at ASC, id ASC
                FOR UPDATE SKIP LOCKED
                LIMIT 1
            )
            UPDATE judging.tasks t
            SET status = 'leased',
                attempt = t.attempt + 1,
                executor_version = :execVer,
                runtime_digest = :rtDigest,
                lease_owner = :workerId,
                lease_hash = :leaseHash,
                lease_until = :leaseUntil,
                updated_at = :now
            FROM next_task
            WHERE t.id = next_task.id
            RETURNING t.id, t.domain_id, t.record_id, t.generation, t.attempt, t.priority, t.lease_hash, t.lease_until,
                      t.manifest_digest, t.job_payload::text AS job_payload, next_task.status AS previous_status
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("maxPriority", maxAllowedPriority)
            .param("capKey", capabilityKey)
            .param("execVer", executorVersion)
            .param("rtDigest", runtimeDigest)
            .param("unattestedDigest", JudgingAttestation.UNATTESTED_RUNTIME_DIGEST)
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
        // A20: the record lifecycle mirrors real execution, not just admission.
        submissionApi.markRunning(claimed.domainId, claimed.recordId, claimed.generation, now)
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
                  AND priority <= :maxPriority
                  AND capability_key = :capKey
                  AND (
                      (executor_version = :execVer AND runtime_digest = :rtDigest)
                      OR runtime_digest = :unattestedDigest
                  )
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
            .param("unattestedDigest", JudgingAttestation.UNATTESTED_RUNTIME_DIGEST)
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
            finalizeExhaustedRecord(task.domainId, task.recordId, task.generation, now)
            // A20/S5: a dead-lettered task is terminal, so learner custom input is erased.
            submissionApi.scrubCustomInput(task.domainId, task.recordId)
        }
    }

    private fun finalizeExhaustedRecord(domainId: String, recordId: UUID, generation: Int, now: Instant) {
        val summary = submissionApi.findSummaryById(domainId, recordId) ?: return
        val revisionId = summary.revisionId ?: return
        if (summary.generation != generation) return
        // The submission port preserves its generation fence for the terminal system error.
        submissionApi.finalizeRecord(
            FinalizeRecordCommand(
                domainId = domainId,
                recordId = recordId,
                expectedGeneration = generation,
                revisionId = revisionId,
                verdict = "SE",
                score = null,
                stars = null,
                publicResult = mapOf("reasonCode" to "WORKER_LEASE_EXHAUSTED"),
                privateResult = emptyMap(),
                now = now,
                infraErrorCode = "WORKER_LEASE_EXHAUSTED",
            ),
        )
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
            RETURNING id, domain_id, record_id, generation, attempt, priority, lease_hash, lease_until,
                      manifest_digest, job_payload::text AS job_payload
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
        jobPayload = results.parsePayload(rs.getString("job_payload")),
        manifestDigest = rs.getString("manifest_digest")?.trim()?.takeIf { SHA256_HEX.matches(it) },
    )

    @Transactional
    override fun cancelDispatchedTask(domainId: String, recordId: UUID, generation: Int, now: Instant) {
        val taskId = jdbc.sql(
            """
            SELECT id FROM judging.tasks
            WHERE domain_id = :domainId AND record_id = :recordId AND generation = :generation
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("recordId", recordId)
            .param("generation", generation)
            .query(UUID::class.java).optional().orElse(null) ?: return
        cancelLockedTask(taskId, now, cancelRecord = false)
    }

    @Transactional
    override fun cancelTask(taskId: UUID, now: java.time.Instant): Boolean {
        return cancelLockedTask(taskId, now, cancelRecord = true)
    }

    private fun cancelLockedTask(taskId: UUID, now: Instant, cancelRecord: Boolean): Boolean {
        data class Target(val domainId: String, val recordId: UUID, val attempt: Int, val generation: Int)
        val row = jdbc.sql(
            """
            SELECT domain_id, record_id, generation, attempt
            FROM judging.tasks
            WHERE id = :taskId AND status IN ('pending', 'leased')
            FOR UPDATE
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .query { rs, _ ->
                Target(rs.getString("domain_id"), rs.getObject("record_id", UUID::class.java),
                    rs.getInt("attempt"), rs.getInt("generation"))
            }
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

        if (row.attempt > 0) {
            jdbc.sql(
                """
                UPDATE judging.task_attempts
                SET finished_at = :now, outcome = 'cancelled'
                WHERE task_id = :taskId AND attempt_no = :attemptNo AND finished_at IS NULL
                """.trimIndent(),
            )
                .param("now", Timestamp.from(now))
                .param("taskId", taskId)
                .param("attemptNo", row.attempt)
                .update()
        }

        if (cancelRecord) submissionApi.cancelRecord(row.domainId, row.recordId, now, row.generation)
        // S5: a cancelled task never keeps learner custom input at rest.
        submissionApi.scrubCustomInput(row.domainId, row.recordId)
        return true
    }

    /**
     * A10: a claim whose persisted envelope cannot be converted into a job-v1 envelope is
     * unusable. Dead-letter it (never leave it `leased` until the TTL) and fail the learner
     * record closed with `SE`, erasing custom input at the same time (S5).
     */
    @Transactional
    override fun abandonUnusableTask(taskId: UUID, reasonCode: String, now: Instant): Boolean {
        data class Target(val domainId: String, val recordId: UUID, val attempt: Int, val generation: Int)
        val row = jdbc.sql(
            """
            SELECT domain_id, record_id, generation, attempt
            FROM judging.tasks
            WHERE id = :taskId AND status IN ('pending', 'leased')
            FOR UPDATE
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .query { rs, _ ->
                Target(
                    rs.getString("domain_id"),
                    rs.getObject("record_id", UUID::class.java),
                    rs.getInt("attempt"),
                    rs.getInt("generation"),
                )
            }
            .optional()
            .orElse(null) ?: return false

        jdbc.sql(
            """
            UPDATE judging.tasks
            SET status = 'dead_letter', lease_owner = NULL, lease_hash = NULL, lease_until = NULL,
                last_infra_error = :reasonCode, updated_at = :now
            WHERE id = :taskId
            """.trimIndent(),
        )
            .param("reasonCode", reasonCode)
            .param("now", Timestamp.from(now))
            .param("taskId", taskId)
            .update()

        if (row.attempt > 0) closeExpiredAttempt(taskId, row.attempt, now)
        finalizeExhaustedRecord(row.domainId, row.recordId, row.generation, now)
        submissionApi.scrubCustomInput(row.domainId, row.recordId)
        return true
    }



    @Transactional
    override fun requeueExpiredTasks(now: java.time.Instant): RequeueSummary {
        val expired = jdbc.sql(
            """
            SELECT id, domain_id, record_id, generation, attempt, max_attempts
            FROM judging.tasks
            WHERE status = 'leased'
              AND lease_until IS NOT NULL
              AND lease_until <= :now
            ORDER BY lease_until ASC, id ASC
            FOR UPDATE SKIP LOCKED
            LIMIT :batchSize
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("batchSize", REQUEUE_BATCH_SIZE)
            .query { rs, _ ->
                RequeueRow(
                    taskId = rs.getObject("id", UUID::class.java),
                    domainId = rs.getString("domain_id"),
                    recordId = rs.getObject("record_id", UUID::class.java),
                    generation = rs.getInt("generation"),
                    attempt = rs.getInt("attempt"),
                    maxAttempts = rs.getInt("max_attempts"),
                )
            }
            .list()

        var requeued = 0
        var deadLettered = 0
        for (row in expired) {
            if (row.attempt > 0) {
                jdbc.sql(
                    """
                    UPDATE judging.task_attempts
                    SET finished_at = :now, outcome = 'lease_expired'
                    WHERE task_id = :taskId AND attempt_no = :attemptNo AND finished_at IS NULL
                    """.trimIndent(),
                )
                    .param("now", Timestamp.from(now))
                    .param("taskId", row.taskId)
                    .param("attemptNo", row.attempt)
                    .update()
            }
            if (row.attempt < row.maxAttempts) {
                val updated = jdbc.sql(
                    """
                    UPDATE judging.tasks
                    SET status = 'pending', lease_owner = NULL, lease_hash = NULL,
                        lease_until = NULL, available_at = :now, updated_at = :now
                    WHERE id = :taskId AND status = 'leased'
                    """.trimIndent(),
                )
                    .param("now", Timestamp.from(now))
                    .param("taskId", row.taskId)
                    .update()
                if (updated == 1) requeued += 1
            } else {
                val updated = jdbc.sql(
                    """
                    UPDATE judging.tasks
                    SET status = 'dead_letter', lease_owner = NULL, lease_hash = NULL,
                        lease_until = NULL, last_infra_error = 'WORKER_LEASE_EXHAUSTED', updated_at = :now
                    WHERE id = :taskId AND status = 'leased'
                    """.trimIndent(),
                )
                    .param("now", Timestamp.from(now))
                    .param("taskId", row.taskId)
                    .update()
                if (updated == 1) {
                    deadLettered += 1
                    finalizeExhaustedRecord(row.domainId, row.recordId, row.generation, now)
                    // S5: dead-letter is terminal, so learner custom input is erased.
                    submissionApi.scrubCustomInput(row.domainId, row.recordId)
                }
            }
        }
        return RequeueSummary(requeued = requeued, deadLettered = deadLettered)
    }






    private data class RequeueRow(
        val taskId: UUID,
        val domainId: String,
        val recordId: UUID,
        val generation: Int,
        val attempt: Int,
        val maxAttempts: Int,
    )

    @Transactional
    override fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome = results.finalizeTaskResult(command)

    override fun findTaskStatus(taskId: UUID): TaskStatusView? = results.findTaskStatus(taskId)

    override fun readLeasedTaskInput(
        taskId: UUID,
        workerId: String,
        attempt: Int,
        leaseHash: String,
        now: Instant,
    ): LeaseInputOutcome = results.leaseTaskInput(taskId, workerId, attempt, leaseHash, now)

    override fun recordHeartbeat(command: WorkerHeartbeatCommand) = results.recordHeartbeat(command)

    override fun listLiveCapabilities(capabilityKey: String, now: java.time.Instant): List<LiveCapability> = results.listLiveCapabilities(capabilityKey, now)

    override fun listAllLiveCapabilities(now: java.time.Instant): List<LiveCapability> = results.listAllLiveCapabilities(now)

    override fun countActiveTasks(domainId: String): Int = results.countActiveTasks(domainId)

    companion object {
        private val SHA256_HEX = Regex("^[0-9a-f]{64}$")
        /** A20: bound one sweeper pass so a large backlog never holds locks unboundedly. */
        private const val REQUEUE_BATCH_SIZE = 100
    }
}

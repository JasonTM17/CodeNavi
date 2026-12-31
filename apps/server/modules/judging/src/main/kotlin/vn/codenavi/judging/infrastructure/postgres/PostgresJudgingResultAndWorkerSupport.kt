package vn.codenavi.judging.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.LeaseInputOutcome
import vn.codenavi.judging.api.LeasedTaskInput
import vn.codenavi.judging.api.LiveCapability
import vn.codenavi.judging.api.TaskStatusView
import vn.codenavi.judging.api.WorkerHeartbeatCommand
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.SubmissionApi
import java.math.BigDecimal
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Cohesive SQL collaborator extracted from the owning repository (`OVL2-07`). Stateless: it is
 * constructed once by the owning repository singleton with the same Spring-managed `JdbcClient`, so
 * every call runs inside the already-active thread-bound transaction. All `@Transactional` boundaries
 * stay on the repository bean overrides.
 */
internal class PostgresJudgingResultAndWorkerSupport(
    private val jdbc: JdbcClient,
    private val submissionApi: SubmissionApi,
    private val objectMapper: ObjectMapper,
) {
    companion object {
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private val EMAIL_RANDOM = java.security.SecureRandom()
        private val SHA256_HEX = Regex("^[0-9a-f]{64}$")
    }

    fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome {
        require(command.stars == null || command.stars in 0..3) {
            "stars must be in 0..3, got ${command.stars}"
        }
        val taskRow = jdbc.sql(
            """
            SELECT domain_id, record_id, generation, attempt, status, lease_hash, lease_until
            FROM judging.tasks
            WHERE id = :taskId
            FOR UPDATE
            """.trimIndent(),
        )
            .param("taskId", command.taskId)
            .query { rs, _ ->
                TaskRow(
                    domainId = rs.getString("domain_id"),
                    recordId = rs.getObject("record_id", UUID::class.java),
                    generation = rs.getInt("generation"),
                    attempt = rs.getInt("attempt"),
                    status = rs.getString("status"),
                    leaseHash = rs.getString("lease_hash")?.trim(),
                    leaseUntil = rs.getTimestamp("lease_until")?.toInstant(),
                )
            }
            .optional()
            .orElse(null) ?: return FinalizeOutcome.STALE_REJECTED

        val idempotencyKey = command.idempotencyKey?.trim()?.takeIf { it.isNotEmpty() }
        val requestedInfra = command.infraErrorCode?.trim()?.takeIf { it.isNotEmpty() }
        if (taskRow.status == "completed" && taskRow.attempt == command.attempt && idempotencyKey != null) {
            if (command.generation != null && command.generation != taskRow.generation) {
                return FinalizeOutcome.RESULT_CONFLICT
            }
            val attemptRow = jdbc.sql(
                """
                SELECT idempotency_key, lease_hash, infra_error_code, compile_ms, run_ms, check_ms, cleanup_ms
                FROM judging.task_attempts
                WHERE task_id = :taskId AND attempt_no = :attemptNo
                """.trimIndent(),
            )
                .param("taskId", command.taskId)
                .param("attemptNo", command.attempt)
                .query { rs, _ ->
                    StoredAttemptOutcome(
                        idempotencyKey = rs.getString("idempotency_key")?.trim()?.takeIf { it.isNotEmpty() },
                        leaseHash = rs.getString("lease_hash")?.trim(),
                        infraErrorCode = rs.getString("infra_error_code"),
                        compileMs = rs.getObject("compile_ms")?.let { (it as Number).toInt() },
                        runMs = rs.getObject("run_ms")?.let { (it as Number).toInt() },
                        checkMs = rs.getObject("check_ms")?.let { (it as Number).toInt() },
                        cleanupMs = rs.getObject("cleanup_ms")?.let { (it as Number).toInt() },
                    )
                }
                .optional()
                .orElse(null)
            // C17: a replay must prove the same idempotency key and the same trimmed CHAR(64)
            // lease hash of the original attempt; a NULL key (pre-V0021) is never replayable.
            if (attemptRow == null || attemptRow.idempotencyKey == null) {
                return FinalizeOutcome.RESULT_CONFLICT
            }
            if (!CryptoDigest.constantTimeEquals(attemptRow.idempotencyKey, idempotencyKey ?: "")) {
                return FinalizeOutcome.RESULT_CONFLICT
            }
            val commandLease = command.leaseHash.trim()
            if (attemptRow.leaseHash == null || !CryptoDigest.constantTimeEquals(attemptRow.leaseHash, commandLease)) {
                return FinalizeOutcome.STALE_REJECTED
            }
            val requestedTimings = timingColumns(command.phaseTimingsMs)
            val persisted = submissionApi.findFinalizedResult(taskRow.domainId, taskRow.recordId, taskRow.generation + 1)
            val timingsMatch = if (command.phaseTimingsMs == null) {
                true
            } else {
                attemptRow.compileMs == requestedTimings[0] &&
                    attemptRow.runMs == requestedTimings[1] &&
                    attemptRow.checkMs == requestedTimings[2] &&
                    attemptRow.cleanupMs == requestedTimings[3]
            }
            val matches = persisted != null &&
                persisted.revisionId == command.revisionId &&
                persisted.verdict == command.verdict &&
                scoresEqual(persisted.score, command.score) &&
                persisted.stars == command.stars &&
                canonicalEqual(persisted.publicResult, command.publicResult) &&
                canonicalEqual(persisted.privateResult, command.privateResult) &&
                attemptRow.infraErrorCode == requestedInfra &&
                timingsMatch
            return if (matches) FinalizeOutcome.IDEMPOTENT_REPLAY else FinalizeOutcome.RESULT_CONFLICT
        }

        val commandLease = command.leaseHash.trim()
        if (taskRow.status != "leased" || taskRow.attempt != command.attempt ||
            taskRow.leaseHash == null || !CryptoDigest.constantTimeEquals(taskRow.leaseHash, commandLease) ||
            taskRow.leaseUntil == null || !taskRow.leaseUntil.isAfter(command.now)
        ) {
            return FinalizeOutcome.STALE_REJECTED
        }
        if (command.generation != null && command.generation != taskRow.generation) {
            return FinalizeOutcome.INVALID_GENERATION
        }

        val finalized = submissionApi.finalizeRecord(
            FinalizeRecordCommand(
                domainId = taskRow.domainId,
                recordId = taskRow.recordId,
                expectedGeneration = taskRow.generation,
                revisionId = command.revisionId,
                verdict = command.verdict,
                score = command.score,
                stars = command.stars,
                publicResult = command.publicResult,
                privateResult = command.privateResult,
                now = command.now,
                infraErrorCode = requestedInfra,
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

        val timings = timingColumns(command.phaseTimingsMs)
        val attemptOutcome = when {
            !finalized -> "stale_rejected"
            requestedInfra != null -> "infra_error"
            else -> "completed"
        }
        val closed = jdbc.sql(
            """
            UPDATE judging.task_attempts
            SET finished_at = :now,
                outcome = :outcome,
                compile_ms = :compileMs,
                run_ms = :runMs,
                check_ms = :checkMs,
                cleanup_ms = :cleanupMs,
                infra_error_code = :infraCode,
                idempotency_key = :idempotencyKey
            WHERE task_id = :taskId AND attempt_no = :attemptNo AND finished_at IS NULL
            """.trimIndent(),
        )
            .param("now", Timestamp.from(command.now))
            .param("taskId", command.taskId)
            .param("attemptNo", command.attempt)
            .param("outcome", attemptOutcome)
            .param("compileMs", timings[0])
            .param("runMs", timings[1])
            .param("checkMs", timings[2])
            .param("cleanupMs", timings[3])
            .param("infraCode", if (finalized) requestedInfra else null)
            .param("idempotencyKey", idempotencyKey)
            .update()

        check(closed == 1) { "Expected one active judging attempt" }
        // S5: a terminal task never keeps learner custom input at rest. `submit`
        // rows never carry custom_input, so this is a no-op for them.
        if (finalized) {
            submissionApi.scrubCustomInput(taskRow.domainId, taskRow.recordId)
        }
        return if (finalized) FinalizeOutcome.ACCEPTED else FinalizeOutcome.STALE_REJECTED
    }

    fun leaseTaskInput(
        taskId: UUID,
        workerId: String,
        attempt: Int,
        leaseHash: String,
        now: Instant,
    ): LeaseInputOutcome {
        if (workerId.isBlank() || attempt < 1 || leaseHash.isBlank()) return LeaseInputOutcome.StaleLease
        val row = jdbc.sql(
            """
            SELECT domain_id, record_id, generation, status, attempt, lease_owner, lease_hash, lease_until, manifest_digest
            FROM judging.tasks
            WHERE id = :taskId
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .query { rs, _ ->
                LeaseRow(
                    domainId = rs.getString("domain_id"),
                    recordId = rs.getObject("record_id", UUID::class.java),
                    generation = rs.getInt("generation"),
                    status = rs.getString("status"),
                    attempt = rs.getInt("attempt"),
                    leaseOwner = rs.getString("lease_owner")?.trim(),
                    leaseHash = rs.getString("lease_hash")?.trim(),
                    leaseUntil = rs.getTimestamp("lease_until")?.toInstant(),
                    manifestDigest = rs.getString("manifest_digest")?.trim()?.takeIf { SHA256_HEX.matches(it) },
                )
            }
            .optional()
            .orElse(null) ?: return LeaseInputOutcome.TaskNotFound

        if (row.status != "leased" || row.attempt != attempt ||
            row.leaseHash == null || !CryptoDigest.constantTimeEquals(row.leaseHash, leaseHash) ||
            row.leaseOwner == null || !CryptoDigest.constantTimeEquals(row.leaseOwner, workerId)
        ) {
            return LeaseInputOutcome.StaleLease
        }
        val leaseUntil = row.leaseUntil ?: return LeaseInputOutcome.LeaseExpired
        if (!leaseUntil.isAfter(now)) return LeaseInputOutcome.LeaseExpired

        val payload = submissionApi.findJudgeInput(row.domainId, row.recordId, row.generation)
            ?: return LeaseInputOutcome.StaleLease
        return LeaseInputOutcome.Ok(
            LeasedTaskInput(
                taskId = taskId,
                recordId = row.recordId,
                generation = row.generation,
                leaseUntil = leaseUntil,
                sourceCode = payload.source,
                customInput = payload.customInput,
                manifestDigest = row.manifestDigest,
            ),
        )
    }

    fun findTaskStatus(taskId: UUID): TaskStatusView? {
        return jdbc.sql(
            """
            SELECT id, domain_id, record_id, generation, attempt, priority, status, max_attempts,
                   lease_until, job_payload::text AS job_payload
            FROM judging.tasks
            WHERE id = :taskId
            """.trimIndent(),
        )
            .param("taskId", taskId)
            .query { rs, _ ->
                TaskStatusView(
                    taskId = rs.getObject("id", UUID::class.java),
                    domainId = rs.getString("domain_id"),
                    recordId = rs.getObject("record_id", UUID::class.java),
                    generation = rs.getInt("generation"),
                    attempt = rs.getInt("attempt"),
                    priority = rs.getInt("priority"),
                    status = rs.getString("status"),
                    maxAttempts = rs.getInt("max_attempts"),
                    leaseUntil = rs.getTimestamp("lease_until")?.toInstant(),
                    jobPayload = parsePayload(rs.getString("job_payload")),
                )
            }
            .optional()
            .orElse(null)
    }

    fun recordHeartbeat(command: WorkerHeartbeatCommand) {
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

    fun listLiveCapabilities(capabilityKey: String, now: java.time.Instant): List<LiveCapability> {
        return jdbc.sql(
            """
            SELECT capability_key, instance_id, worker_id, executor_version, runtime_digest,
                   profile_digest, free_slots, total_slots, expires_at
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

    fun listAllLiveCapabilities(now: java.time.Instant): List<LiveCapability> {
        return jdbc.sql(
            """
            SELECT capability_key, instance_id, worker_id, executor_version, runtime_digest,
                   profile_digest, free_slots, total_slots, expires_at
            FROM judging.executor_capabilities
            WHERE expires_at > :now
            ORDER BY capability_key ASC, free_slots DESC, instance_id ASC
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .query { rs, _ -> mapLiveCapability(rs) }
            .list()
    }

    fun countActiveTasks(domainId: String): Int {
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

    internal fun parsePayload(raw: String?): Map<String, Any?> {
        if (raw.isNullOrBlank()) return emptyMap()
        return objectMapper.readValue(raw, object : TypeReference<Map<String, Any?>>() {})
    }

    internal fun scoresEqual(left: BigDecimal?, right: BigDecimal?): Boolean = when {
        left == null && right == null -> true
        left == null || right == null -> false
        else -> left.compareTo(right) == 0
    }

    internal fun canonicalEqual(left: Map<String, Any?>, right: Map<String, Any?>): Boolean {
        return try {
            CanonicalJson.canonicalizeObject(left) == CanonicalJson.canonicalizeObject(right)
        } catch (_: Exception) {
            false
        }
    }

    internal fun timingColumns(timings: Map<String, Any?>?): List<Int?> {
        if (timings == null) return listOf(null, null, null, null)
        fun valueOf(key: String): Int? {
            val raw = timings[key] ?: return null
            val num = (raw as? Number)?.toDouble()
                ?: throw IllegalArgumentException("Invalid timing value for $key")
            require(num.isFinite() && num >= 0.0 && num <= Int.MAX_VALUE.toDouble()) {
                "Timing $key out of Int range: $num"
            }
            return num.toInt()
        }
        return listOf(valueOf("compile"), valueOf("run"), valueOf("check"), valueOf("cleanup"))
    }
    private data class StoredAttemptOutcome(
        val idempotencyKey: String?,
        val leaseHash: String?,
        val infraErrorCode: String?,
        val compileMs: Int?,
        val runMs: Int?,
        val checkMs: Int?,
        val cleanupMs: Int?,
    )
    private data class TaskRow(
        val domainId: String,
        val recordId: UUID,
        val generation: Int,
        val attempt: Int,
        val status: String,
        val leaseHash: String?,
        val leaseUntil: java.time.Instant?,
    )

    private data class LeaseRow(
        val domainId: String,
        val recordId: UUID,
        val generation: Int,
        val status: String,
        val attempt: Int,
        val leaseOwner: String?,
        val leaseHash: String?,
        val leaseUntil: Instant?,
        val manifestDigest: String?,
    )

    internal fun mapLiveCapability(rs: java.sql.ResultSet): LiveCapability = LiveCapability(
        capabilityKey = rs.getString("capability_key"),
        instanceId = rs.getString("instance_id"),
        workerId = rs.getString("worker_id"),
        executorVersion = rs.getString("executor_version"),
        runtimeDigest = rs.getString("runtime_digest"),
        freeSlots = rs.getInt("free_slots"),
        totalSlots = rs.getInt("total_slots"),
        expiresAt = rs.getTimestamp("expires_at").toInstant(),
        profileDigest = rs.getString("profile_digest"),
    )

}

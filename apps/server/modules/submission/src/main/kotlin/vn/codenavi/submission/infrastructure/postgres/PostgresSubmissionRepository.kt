package vn.codenavi.submission.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.context.ApplicationEventPublisher
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.RateLimitedError
import vn.codenavi.platform.domain.ServiceUnavailableError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.AdvisoryLocks
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.ContestRecordReadPort
import vn.codenavi.submission.api.ContestSubmissionChangedEvent
import vn.codenavi.submission.api.ContestSubmissionRecord
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.FinalizedRecordResult
import vn.codenavi.submission.api.GameRecordReadPort
import vn.codenavi.submission.api.LeaderboardRecordReadPort
import vn.codenavi.submission.api.PracticeStandingRow
import vn.codenavi.submission.api.PracticeSubmissionRecord
import vn.codenavi.submission.api.ProblemBestStars
import vn.codenavi.submission.api.RejudgeSourceInput
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionCountReadPort
import vn.codenavi.submission.api.SubmissionHistoryPage
import vn.codenavi.submission.api.SubmissionJudgeInput
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.api.WeeklySubmissionStars
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresSubmissionRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
    private val eventPublisher: ApplicationEventPublisher? = null,
) : SubmissionApi, ContestRecordReadPort, LeaderboardRecordReadPort, GameRecordReadPort, SubmissionCountReadPort {
    private val queries = PostgresSubmissionQuerySupport(jdbc, objectMapper)


    @Transactional
    override fun admit(command: AdmitSubmissionCommand, now: Instant): AcceptedSubmission {
        // Tier-1 per-user advisory lock (transaction-scoped, PgBouncer-safe).
        AdvisoryLocks.lockInTransaction(jdbc, "admission:u:${command.domainId}:${command.uid}")

        val keyHash = CryptoDigest.sha256Hex(command.idempotencyKey)
        val fingerprint = CryptoDigest.sha256Hex(
            CanonicalJson.canonicalizeObject(
                mapOf(
                    "domainId" to command.domainId,
                    "uid" to command.uid,
                    "pid" to command.pid,
                    "contestId" to command.contestId?.toString(),
                    "revisionId" to command.revisionId.toString(),
                    "purpose" to command.purpose,
                    "runKind" to command.runKind,
                    "runtimeId" to command.runtimeId,
                    "sourceCode" to command.sourceCode,
                    "customInput" to command.customInput,
                ),
            ),
        )

        // Check existing idempotency receipt BEFORE quota checks so valid retries always replay cleanly.
        val existing = jdbc.sql(
            """
            SELECT fingerprint_sha256, record_id
            FROM submission.operations
            WHERE domain_id = :domainId AND uid = :uid AND purpose = :purpose AND key_hash = :keyHash
            """.trimIndent(),
        )
            .param("domainId", command.domainId)
            .param("uid", command.uid)
            .param("purpose", command.purpose)
            .param("keyHash", keyHash)
            .query { rs, _ ->
                rs.getString("fingerprint_sha256").trim() to rs.getObject("record_id", UUID::class.java)
            }
            .optional()
            .orElse(null)

        if (existing != null) {
            if (!CryptoDigest.constantTimeEquals(existing.first, fingerprint)) {
                throw ConflictError("IDEMPOTENCY_CONFLICT")
            }
            val replay = jdbc.sql(
                """
                SELECT pid, generation, lifecycle
                FROM submission.records
                WHERE id = :recordId AND domain_id = :domainId AND uid = :uid
                """.trimIndent(),
            )
                .param("recordId", existing.second)
                .param("domainId", command.domainId)
                .param("uid", command.uid)
                .query { rs, _ ->
                    Triple(
                        rs.getInt("pid"),
                        rs.getInt("generation"),
                        rs.getString("lifecycle"),
                    )
                }
                .optional()
                .orElse(null)
            return AcceptedSubmission(
                recordId = existing.second,
                domainId = command.domainId,
                uid = command.uid,
                pid = replay?.first ?: command.pid,
                generation = replay?.second ?: 1,
                lifecycle = replay?.third ?: "queued",
                replayed = true,
            )
        }

        // Tier-2 domain active queue cap.
        val domainActive = jdbc.sql(
            "SELECT COUNT(*) FROM submission.records WHERE domain_id = :domainId AND lifecycle IN ('queued', 'running')",
        )
            .param("domainId", command.domainId)
            .query(Int::class.java)
            .single()
        if (domainActive >= command.domainActiveCap) {
            throw ServiceUnavailableError("QUEUE_SATURATED")
        }

        val userActive = jdbc.sql(
            "SELECT COUNT(*) FROM submission.records WHERE domain_id = :domainId AND uid = :uid AND lifecycle IN ('queued', 'running')",
        )
            .param("domainId", command.domainId)
            .param("uid", command.uid)
            .query(Int::class.java)
            .single()
        if (userActive >= command.perUserActiveCap) {
            throw RateLimitedError("ACTIVE_SUBMISSION_LIMIT")
        }

        val recordId = command.recordId ?: UuidV7.generate(now)
        val opId = UuidV7.generate(now)
        val eventId = UuidV7.generate(now)
        val sourceSha = CryptoDigest.sha256Hex(command.sourceCode)
        val manifestJson = command.manifestSnapshot?.let { objectMapper.writeValueAsString(it) }

        // Vertical split: lean core record row (zero BLOB, zero lease columns).
        jdbc.sql(
            """
            INSERT INTO submission.records (
                id, domain_id, uid, pid, contest_id, revision_id, purpose, run_kind, pillar, mode,
                runtime_id, lifecycle, generation, sequence, created_at
            ) VALUES (
                :id, :domainId, :uid, :pid, :contestId, :revisionId, :purpose, :runKind, :pillar, :mode,
                :runtimeId, 'queued', 1, 1, :now
            )
            """.trimIndent(),
        )
            .param("id", recordId)
            .param("domainId", command.domainId)
            .param("uid", command.uid)
            .param("pid", command.pid)
            .param("contestId", command.contestId)
            .param("revisionId", command.revisionId)
            .param("purpose", command.purpose)
            .param("runKind", command.runKind)
            .param("pillar", command.pillar)
            .param("mode", command.mode)
            .param("runtimeId", command.runtimeId)
            .param("now", Timestamp.from(now))
            .update()

        // Write-once payload table (0 UPDATE bloat, clean S5 erasure).
        jdbc.sql(
            """
            INSERT INTO submission.record_payloads (
                record_id, source_code, source_sha256, custom_input, manifest_snapshot
            ) VALUES (
                :recordId, :sourceCode, :sourceSha, :customInput, :manifest::jsonb
            )
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("sourceCode", command.sourceCode)
            .param("sourceSha", sourceSha)
            .param("customInput", command.customInput)
            .param("manifest", manifestJson)
            .update()

        // Unique idempotency receipt.
        jdbc.sql(
            """
            INSERT INTO submission.operations (
                id, domain_id, uid, purpose, key_hash, fingerprint_sha256, record_id, created_at
            ) VALUES (
                :id, :domainId, :uid, :purpose, :keyHash, :fingerprint, :recordId, :now
            )
            """.trimIndent(),
        )
            .param("id", opId)
            .param("domainId", command.domainId)
            .param("uid", command.uid)
            .param("purpose", command.purpose)
            .param("keyHash", keyHash)
            .param("fingerprint", fingerprint)
            .param("recordId", recordId)
            .param("now", Timestamp.from(now))
            .update()

        val eventPayload = objectMapper.writeValueAsString(
            mapOf(
                "recordId" to recordId.toString(),
                "pid" to command.pid,
                "purpose" to command.purpose,
                "runtimeId" to command.runtimeId,
            ),
        )
        jdbc.sql(
            """
            INSERT INTO submission.outbox_events (
                event_id, event_type, schema_version, domain_id, aggregate_id, generation,
                correlation_id, payload, created_at
            ) VALUES (
                :eventId, 'submission.accepted', 1, :domainId, :aggregateId, 1,
                :correlationId, :payload::jsonb, :now
            )
            """.trimIndent(),
        )
            .param("eventId", eventId)
            .param("domainId", command.domainId)
            .param("aggregateId", recordId)
            .param("correlationId", command.traceId)
            .param("payload", eventPayload)
            .param("now", Timestamp.from(now))
            .update()

        return AcceptedSubmission(
            recordId = recordId,
            domainId = command.domainId,
            uid = command.uid,
            pid = command.pid,
            generation = 1,
            lifecycle = "queued",
            replayed = false,
        )
    }


    @Transactional
    override fun finalizeRecord(command: FinalizeRecordCommand): Boolean {
        val terminalLifecycle = if (command.infraErrorCode != null) "failed_infra" else "finished"
        val updatedRow = jdbc.sql(
            """
            UPDATE submission.records
            SET lifecycle = :lifecycle,
                verdict = :verdict,
                score = :score,
                stars = :stars,
                generation = generation + 1,
                sequence = sequence + 1,
                finished_at = :now
            WHERE id = :recordId
              AND domain_id = :domainId
              AND generation = :expectedGen
              AND lifecycle IN ('queued', 'running')
            RETURNING generation, contest_id, purpose
            """.trimIndent(),
        )
            .param("lifecycle", terminalLifecycle)
            .param("verdict", command.verdict)
            .param("score", command.score)
            .param("stars", command.stars)
            .param("now", Timestamp.from(command.now))
            .param("recordId", command.recordId)
            .param("domainId", command.domainId)
            .param("expectedGen", command.expectedGeneration)
            .query { rs, _ ->
                UpdatedRecord(
                    generation = rs.getInt("generation"),
                    contestId = rs.getObject("contest_id", UUID::class.java),
                    purpose = rs.getString("purpose"),
                )
            }
            .optional()
            .orElse(null) ?: return false

        val nextGen = updatedRow.generation
        val contestId = updatedRow.contestId
        val purpose = updatedRow.purpose

        val pubJson = objectMapper.writeValueAsString(command.publicResult)
        val privJson = objectMapper.writeValueAsString(command.privateResult)

        jdbc.sql(
            """
            INSERT INTO submission.record_results (record_id, generation, public_result, recorded_at)
            VALUES (:recordId, :gen, :pub::jsonb, :now)
            ON CONFLICT (record_id, generation) DO NOTHING
            """.trimIndent(),
        )
            .param("recordId", command.recordId)
            .param("gen", nextGen)
            .param("pub", pubJson)
            .param("now", Timestamp.from(command.now))
            .update()

        jdbc.sql(
            """
            INSERT INTO submission.record_private_results (record_id, generation, private_result, recorded_at)
            VALUES (:recordId, :gen, :priv::jsonb, :now)
            ON CONFLICT (record_id, generation) DO NOTHING
            """.trimIndent(),
        )
            .param("recordId", command.recordId)
            .param("gen", nextGen)
            .param("priv", privJson)
            .param("now", Timestamp.from(command.now))
            .update()

        jdbc.sql(
            """
            INSERT INTO submission.record_histories (
                record_id, generation, revision_id, lifecycle, verdict, score, stars, recorded_at
            ) VALUES (
                :recordId, :gen, :revId, :lifecycle, :verdict, :score, :stars, :now
            )
            ON CONFLICT (record_id, generation) DO NOTHING
            """.trimIndent(),
        )
            .param("recordId", command.recordId)
            .param("gen", nextGen)
            .param("revId", command.revisionId)
            .param("lifecycle", terminalLifecycle)
            .param("verdict", command.verdict)
            .param("score", command.score)
            .param("stars", command.stars)
            .param("now", Timestamp.from(command.now))
            .update()

        if (purpose == "submit" && contestId != null) {
            eventPublisher?.publishEvent(
                ContestSubmissionChangedEvent(
                    domainId = command.domainId,
                    contestId = contestId,
                    recordId = command.recordId,
                    occurredAt = command.now,
                ),
            )
        }

        return true
    }

    @Transactional
    override fun markRunning(domainId: String, recordId: UUID, generation: Int, now: Instant): Boolean =
        jdbc.sql(
            """
            UPDATE submission.records
            SET lifecycle = 'running', sequence = sequence + 1
            WHERE id = :recordId
              AND domain_id = :domainId
              AND generation = :generation
              AND lifecycle = 'queued'
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("domainId", domainId)
            .param("generation", generation)
            .update() == 1

    @Transactional
    override fun cancelRecord(domainId: String, recordId: UUID, now: Instant, generation: Int): Boolean {
        val updated = jdbc.sql(
            """
            UPDATE submission.records
            SET lifecycle = 'cancelled',
                generation = generation + 1,
                sequence = sequence + 1,
                finished_at = :now
            WHERE id = :recordId
              AND domain_id = :domainId
              AND generation = :generation
              AND lifecycle IN ('queued', 'running')
            """.trimIndent(),
        )
            .param("generation", generation)
            .param("now", Timestamp.from(now))
            .param("recordId", recordId)
            .param("domainId", domainId)
            .update()
        return updated == 1
    }

    @Transactional
    override fun prepareRejudge(domainId: String, recordId: UUID, newRevisionId: UUID, now: Instant): Int? =
        prepareRejudgeInternal(domainId, recordId, newRevisionId, expectedGeneration = null, now = now)

    @Transactional
    override fun prepareRejudge(
        domainId: String,
        recordId: UUID,
        newRevisionId: UUID,
        expectedGeneration: Int,
        now: Instant,
    ): Int? = prepareRejudgeInternal(domainId, recordId, newRevisionId, expectedGeneration = expectedGeneration, now = now)

    private fun prepareRejudgeInternal(
        domainId: String,
        recordId: UUID,
        newRevisionId: UUID,
        expectedGeneration: Int?,
        now: Instant,
    ): Int? {
        val genPredicate = if (expectedGeneration != null) "AND generation = :expectedGen" else ""
        val stmt = jdbc.sql(
            """
            UPDATE submission.records
            SET lifecycle = 'queued',
                revision_id = :revId,
                generation = generation + 1,
                sequence = sequence + 1,
                verdict = NULL,
                score = NULL,
                stars = NULL,
                finished_at = NULL
            WHERE id = :recordId
              AND domain_id = :domainId
              AND lifecycle IN ('finished', 'cancelled', 'failed_infra')
              $genPredicate
            RETURNING generation, contest_id, purpose
            """.trimIndent(),
        )
            .param("revId", newRevisionId)
            .param("recordId", recordId)
            .param("domainId", domainId)
        val bound = if (expectedGeneration != null) stmt.param("expectedGen", expectedGeneration) else stmt
        val updatedRow = bound
            .query { rs, _ ->
                UpdatedRecord(
                    generation = rs.getInt("generation"),
                    contestId = rs.getObject("contest_id", UUID::class.java),
                    purpose = rs.getString("purpose"),
                )
            }
            .optional()
            .orElse(null) ?: return null

        val contestId = updatedRow.contestId
        if (updatedRow.purpose == "submit" && contestId != null) {
            eventPublisher?.publishEvent(
                ContestSubmissionChangedEvent(
                    domainId = domainId,
                    contestId = contestId,
                    recordId = recordId,
                    occurredAt = now,
                ),
            )
        }
        return updatedRow.generation
    }



    @Transactional
    override fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant): Int {
        val erased = jdbc.sql(
            """
            UPDATE submission.record_payloads p
            SET source_code = NULL,
                custom_input = NULL,
                manifest_snapshot = NULL,
                erased_at = :now
            FROM submission.records r
            WHERE p.record_id = r.id
              AND r.domain_id = :domainId
              AND r.uid = :uid
              AND p.erased_at IS NULL
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .update()

        jdbc.sql(
            """
            INSERT INTO platform.erasure_tombstones (domain_id, subject_hash, scope, erased_at, applied_to_pg)
            VALUES (:domainId, :subjectHash, ARRAY['submission_payloads']::TEXT[], :now, :now)
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("subjectHash", subjectHash)
            .param("now", Timestamp.from(now))
            .update()

        return erased
    }

    override fun createRejudgeBatch(
        domainId: String,
        problemId: Int,
        targetRevId: UUID,
        requestedBy: Long,
        reason: String,
        now: Instant,
    ): UUID {
        val batchId = UuidV7.generate(now)
        jdbc.sql(
            """
            INSERT INTO submission.rejudge_batches (
                id, domain_id, problem_id, target_rev_id, requested_by, reason, status, created_at
            ) VALUES (
                :id, :domainId, :problemId, :targetRevId, :requestedBy, :reason, 'queued', :now
            )
            """.trimIndent(),
        )
            .param("id", batchId)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("targetRevId", targetRevId)
            .param("requestedBy", requestedBy)
            .param("reason", reason)
            .param("now", Timestamp.from(now))
            .update()
        return batchId
    }


    private data class UpdatedRecord(
        val generation: Int,
        val contestId: UUID?,
        val purpose: String,
    )
    override fun findJudgeInput(domainId: String, recordId: UUID, generation: Int): SubmissionJudgeInput? = queries.findJudgeInput(domainId, recordId, generation)

    override fun findJudgeInputForRejudge(domainId: String, recordId: UUID, generation: Int): RejudgeSourceInput? = queries.findJudgeInputForRejudge(domainId, recordId, generation)

    @Transactional
    override fun scrubCustomInput(domainId: String, recordId: UUID): Int = jdbc.sql(
        """
        UPDATE submission.record_payloads p
        SET custom_input = NULL
        FROM submission.records r
        WHERE p.record_id = r.id
          AND r.domain_id = :domainId
          AND r.id = :recordId
          AND p.custom_input IS NOT NULL
        """.trimIndent(),
    )
        .param("domainId", domainId)
        .param("recordId", recordId)
        .update()

    override fun existsById(domainId: String, recordId: UUID): Boolean = queries.existsById(domainId, recordId)

    override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> = queries.listHistory(domainId, uid, limit)

    override fun listHistory(domainId: String, uid: Long, limit: Int, problemId: Int?): List<SubmissionSummaryView> =
        queries.listHistory(domainId, uid, limit, problemId)

    override fun listHistoryPage(domainId: String, uid: Long, problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryPage =
        queries.listHistoryPage(domainId, uid, problemId, page, pageSize)

    override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = queries.findPublicSummary(domainId, uid, recordId)

    override fun findPublicDetail(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = queries.findPublicDetail(domainId, uid, recordId)

    override fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? = queries.findSummaryById(domainId, recordId)

    override fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? = queries.findFinalizedResult(domainId, recordId, generation)

    override fun listContestRecords(domainId: String, contestId: UUID): List<ContestSubmissionRecord> = queries.listContestRecords(domainId, contestId)

    override fun countFinishedContestRecords(domainId: String, contestId: UUID): Long =
        queries.countFinishedContestRecords(domainId, contestId)

    override fun practiceStandings(
        domainId: String,
        publishedProblemIds: Collection<Int>,
        limit: Int,
    ): List<PracticeStandingRow> = queries.practiceStandings(domainId, publishedProblemIds, limit)

    override fun countFinishedSubmits(domainId: String, publishedProblemIds: Collection<Int>): Long =
        queries.countFinishedSubmits(domainId, publishedProblemIds)

    override fun listFinishedSubmits(domainId: String): List<PracticeSubmissionRecord> = queries.listFinishedSubmits(domainId)

    override fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int> = queries.bestStarsByProblem(domainId, uid)

    override fun bestStarsByPillarAndProblem(domainId: String, uid: Long): List<ProblemBestStars> = queries.bestStarsByPillarAndProblem(domainId, uid)

    override fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklySubmissionStars> = queries.weeklyBestStars(domainId, weekStart, weekEnd)

    override fun countUserRecords(domainId: String, uid: Long): Int = queries.countUserRecords(domainId, uid)

}

package vn.codenavi.submission.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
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
import vn.codenavi.submission.api.PracticeSubmissionRecord
import vn.codenavi.submission.api.ProblemBestStars
import vn.codenavi.submission.api.RejudgeSourceInput
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionCountReadPort
import vn.codenavi.submission.api.SubmissionJudgeInput
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.api.WeeklySubmissionStars
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresSubmissionRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
    private val eventPublisher: ApplicationEventPublisher? = null,
) : SubmissionApi, ContestRecordReadPort, LeaderboardRecordReadPort, GameRecordReadPort, SubmissionCountReadPort {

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

        val recordId = UuidV7.generate(now)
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

    override fun findJudgeInput(domainId: String, recordId: UUID, generation: Int): SubmissionJudgeInput? =
        jdbc.sql(
            """
            SELECT r.pid, r.revision_id, r.mode, r.runtime_id, r.purpose, p.source_code, p.custom_input
            FROM submission.records r
            JOIN submission.record_payloads p ON p.record_id = r.id
            WHERE r.id = :recordId AND r.domain_id = :domainId AND r.generation = :generation
              AND r.lifecycle IN ('queued', 'running') AND p.source_code IS NOT NULL
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("domainId", domainId)
            .param("generation", generation)
            .query { rs, _ ->
                SubmissionJudgeInput(
                    problemId = rs.getInt("pid"),
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                    mode = rs.getString("mode"),
                    runtimeId = rs.getString("runtime_id"),
                    purpose = rs.getString("purpose"),
                    source = rs.getString("source_code"),
                    customInput = rs.getString("custom_input"),
                )
            }
            .optional()
            .orElse(null)

    override fun findJudgeInputForRejudge(domainId: String, recordId: UUID, generation: Int): RejudgeSourceInput? =
        jdbc.sql(
            """
            SELECT r.uid, r.pid, r.revision_id, r.mode, r.runtime_id, r.purpose, p.source_code, p.custom_input
            FROM submission.records r
            JOIN submission.record_payloads p ON p.record_id = r.id
            WHERE r.id = :recordId AND r.domain_id = :domainId AND r.generation = :generation
              AND r.lifecycle IN ('finished', 'cancelled', 'failed_infra')
              AND p.erased_at IS NULL AND p.source_code IS NOT NULL
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("domainId", domainId)
            .param("generation", generation)
            .query { rs, _ ->
                RejudgeSourceInput(
                    uid = rs.getLong("uid"),
                    input = SubmissionJudgeInput(
                        problemId = rs.getInt("pid"),
                        revisionId = rs.getObject("revision_id", UUID::class.java),
                        mode = rs.getString("mode"),
                        runtimeId = rs.getString("runtime_id"),
                        purpose = rs.getString("purpose"),
                        source = rs.getString("source_code"),
                        customInput = rs.getString("custom_input"),
                    ),
                )
            }
            .optional()
            .orElse(null)

    @Transactional
    override fun finalizeRecord(command: FinalizeRecordCommand): Boolean {
        val updatedRow = jdbc.sql(
            """
            UPDATE submission.records
            SET lifecycle = 'finished',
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
                :recordId, :gen, :revId, 'finished', :verdict, :score, :stars, :now
            )
            ON CONFLICT (record_id, generation) DO NOTHING
            """.trimIndent(),
        )
            .param("recordId", command.recordId)
            .param("gen", nextGen)
            .param("revId", command.revisionId)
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

    override fun existsById(domainId: String, recordId: UUID): Boolean {
        return jdbc.sql("SELECT EXISTS(SELECT 1 FROM submission.records WHERE domain_id = :domainId AND id = :id)")
            .param("domainId", domainId)
            .param("id", recordId)
            .query(Boolean::class.java)
            .single()
    }

    override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> {
        val safeLimit = limit.coerceIn(1, 100)
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND uid = :uid
            ORDER BY created_at DESC, id DESC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("limit", safeLimit)
            .query { rs, _ ->
                SubmissionSummaryView(
                    recordId = rs.getObject("id", UUID::class.java),
                    pid = rs.getInt("pid"),
                    purpose = rs.getString("purpose"),
                    pillar = rs.getString("pillar"),
                    runtimeId = rs.getString("runtime_id"),
                    lifecycle = rs.getString("lifecycle"),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    stars = rs.getObject("stars")?.let { (it as Number).toInt() },
                    generation = rs.getInt("generation"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                )
            }
            .list()
    }

    override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND uid = :uid AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("id", recordId)
            .query { rs, _ -> mapSummary(rs) }
            .optional()
            .orElse(null)
    }

    override fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", recordId)
            .query { rs, _ -> mapSummary(rs) }
            .optional()
            .orElse(null)
    }

    override fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? {
        return jdbc.sql(
            """
            SELECT h.revision_id, h.verdict, h.score, h.stars,
                   r.public_result::text AS public_json,
                   p.private_result::text AS private_json
            FROM submission.record_histories h
            JOIN submission.records rec ON rec.id = h.record_id AND rec.domain_id = :domainId
            JOIN submission.record_results r ON r.record_id = h.record_id AND r.generation = h.generation
            JOIN submission.record_private_results p ON p.record_id = h.record_id AND p.generation = h.generation
            WHERE h.record_id = :recordId
              AND h.generation = :generation
              AND h.lifecycle = 'finished'
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("recordId", recordId)
            .param("generation", generation)
            .query { rs, _ ->
                FinalizedRecordResult(
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    stars = rs.getObject("stars")?.let { (it as Number).toInt() },
                    publicResult = parseJsonObject(rs.getString("public_json")),
                    privateResult = parseJsonObject(rs.getString("private_json")),
                )
            }
            .optional()
            .orElse(null)
    }

    private fun parseJsonObject(json: String?): Map<String, Any?> {
        if (json.isNullOrBlank()) return emptyMap()
        return objectMapper.readValue(json, object : TypeReference<Map<String, Any?>>() {})
    }

    private fun mapSummary(rs: ResultSet): SubmissionSummaryView {
        return SubmissionSummaryView(
            recordId = rs.getObject("id", UUID::class.java),
            pid = rs.getInt("pid"),
            purpose = rs.getString("purpose"),
            pillar = rs.getString("pillar"),
            runtimeId = rs.getString("runtime_id"),
            lifecycle = rs.getString("lifecycle"),
            verdict = rs.getString("verdict"),
            score = rs.getBigDecimal("score"),
            stars = rs.getObject("stars")?.let { (it as Number).toInt() },
            generation = rs.getInt("generation"),
            createdAt = rs.getTimestamp("created_at").toInstant(),
            revisionId = rs.getObject("revision_id", UUID::class.java),
        )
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

    override fun listContestRecords(domainId: String, contestId: UUID): List<ContestSubmissionRecord> {
        return jdbc.sql(
            """
            SELECT id, uid, pid, verdict, score, created_at
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND contest_id = :contestId
              AND lifecycle = 'finished'
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query { rs, _ ->
                ContestSubmissionRecord(
                    id = rs.getObject("id", UUID::class.java),
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                )
            }
            .list()
    }

    override fun listFinishedSubmits(domainId: String): List<PracticeSubmissionRecord> {
        return jdbc.sql(
            """
            SELECT uid, pid, verdict, created_at
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND lifecycle = 'finished'
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query { rs, _ ->
                PracticeSubmissionRecord(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    verdict = rs.getString("verdict"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                )
            }
            .list()
    }

    override fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int> {
        val out = linkedMapOf<Int, Int>()
        jdbc.sql(
            """
            SELECT pid, MAX(COALESCE(stars, 0))::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
            GROUP BY pid
            ORDER BY pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> rs.getInt("pid") to rs.getInt("best_stars") }
            .list()
            .forEach { (pid, stars) -> out[pid] = stars }
        return out
    }

    override fun bestStarsByPillarAndProblem(domainId: String, uid: Long): List<ProblemBestStars> {
        return jdbc.sql(
            """
            SELECT pillar, pid, MAX(COALESCE(stars, 0))::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
            GROUP BY pillar, pid
            ORDER BY pillar ASC, pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ ->
                ProblemBestStars(
                    pillar = rs.getString("pillar"),
                    pid = rs.getInt("pid"),
                    bestStars = rs.getInt("best_stars"),
                )
            }
            .list()
    }

    override fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklySubmissionStars> {
        return jdbc.sql(
            """
            SELECT uid, pid, MAX(stars)::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
              AND created_at >= :weekStart
              AND created_at < :weekEnd
              AND stars > 0
            GROUP BY uid, pid
            ORDER BY uid ASC, pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("weekStart", Timestamp.from(weekStart))
            .param("weekEnd", Timestamp.from(weekEnd))
            .query { rs, _ ->
                WeeklySubmissionStars(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    bestStars = rs.getInt("best_stars"),
                )
            }
            .list()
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

    private data class UpdatedRecord(
        val generation: Int,
        val contestId: UUID?,
        val purpose: String,
    )
}

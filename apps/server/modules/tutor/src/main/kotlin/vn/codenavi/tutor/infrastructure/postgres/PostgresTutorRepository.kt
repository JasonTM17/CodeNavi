package vn.codenavi.tutor.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorChunkHit
import vn.codenavi.tutor.api.TutorConsentRecord
import java.math.BigDecimal
import java.sql.Date
import java.sql.Timestamp
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

open class PostgresTutorRepository(
    private val jdbc: JdbcClient,
) : TutorApi {

    @Transactional
    override fun createActiveSnapshot(snapshotId: String, version: Long, checksumSha256: String, now: Instant) {
        jdbc.sql("UPDATE tutor.index_snapshots SET status = 'retired' WHERE status = 'active'").update()
        jdbc.sql(
            """
            INSERT INTO tutor.index_snapshots (snapshot_id, version, status, checksum_sha256, published_at, created_at)
            VALUES (:id, :version, 'active', :checksum, :now, :now)
            """.trimIndent(),
        )
            .param("id", snapshotId)
            .param("version", version)
            .param("checksum", checksumSha256)
            .param("now", Timestamp.from(now))
            .update()
    }

    override fun indexChunk(
        snapshotId: String,
        chunkId: String,
        sourceId: String,
        revisionId: String,
        domainId: String,
        pillar: String,
        aclScope: String,
        content: String,
        exactTokens: List<String>,
    ) {
        jdbc.sql(
            """
            INSERT INTO tutor.chunks (
                snapshot_id, chunk_id, source_id, revision_id, domain_id, pillar,
                acl_scope, codepoint_start, codepoint_end, content, exact_tokens
            ) VALUES (
                :snapshotId, :chunkId, :sourceId, :revisionId, :domainId, :pillar,
                :aclScope, 0, :endCp, :content, :exactTokens
            )
            ON CONFLICT (snapshot_id, chunk_id) DO NOTHING
            """.trimIndent(),
        )
            .param("snapshotId", snapshotId)
            .param("chunkId", chunkId)
            .param("sourceId", sourceId)
            .param("revisionId", revisionId)
            .param("domainId", domainId)
            .param("pillar", pillar)
            .param("aclScope", aclScope)
            .param("endCp", content.codePointCount(0, content.length))
            .param("content", content)
            .param("exactTokens", exactTokens.toTypedArray())
            .update()
    }

    override fun revokeSource(domainId: String, sourceId: String, revisionId: String, epoch: Long, reason: String, now: Instant) {
        jdbc.sql(
            """
            INSERT INTO tutor.tombstones (domain_id, source_id, revision_id, revoked_epoch, revoked_at, reason)
            VALUES (:domainId, :sourceId, :revisionId, :epoch, :now, :reason)
            ON CONFLICT (domain_id, source_id, revision_id) DO UPDATE
            SET revoked_epoch = GREATEST(tutor.tombstones.revoked_epoch, EXCLUDED.revoked_epoch),
                revoked_at = EXCLUDED.revoked_at
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("sourceId", sourceId)
            .param("revisionId", revisionId)
            .param("epoch", epoch)
            .param("now", Timestamp.from(now))
            .param("reason", reason)
            .update()
    }

    /**
     * Dual Vietnamese lexical retrieval (diacritic + accent-folded + exact_tokens) with fail-closed tombstone gate.
     */
    override fun searchLexical(
        domainId: String,
        pillar: String,
        allowedAclScopes: List<String>,
        query: String,
        exactToken: String?,
        limit: Int,
    ): List<TutorChunkHit> = searchLexicalInternal(domainId, pillar, allowedAclScopes, query, exactToken, limit, null)

    override fun searchLexicalForProblem(
        domainId: String,
        pillar: String,
        allowedAclScopes: List<String>,
        query: String,
        exactToken: String?,
        limit: Int,
        problemId: Int?,
    ): List<TutorChunkHit> = searchLexicalInternal(domainId, pillar, allowedAclScopes, query, exactToken, limit, problemId)

    private fun searchLexicalInternal(
        domainId: String,
        pillar: String,
        allowedAclScopes: List<String>,
        query: String,
        exactToken: String?,
        limit: Int,
        problemId: Int?,
    ): List<TutorChunkHit> {
        val problemScoped = problemId != null && problemId > 0
        val sql = buildString {
            append(
                """
                SELECT c.chunk_id, c.source_id, c.revision_id, c.content
                FROM tutor.chunks c
                JOIN tutor.index_snapshots s ON s.snapshot_id = c.snapshot_id AND s.status = 'active'
                WHERE c.domain_id = :domainId
                  AND c.pillar = :pillar
                  AND c.acl_scope = ANY(:aclScopes::TEXT[])
                  AND COALESCE(c.provenance_visibility, 'public_statement') NOT IN ('hidden_test', 'reference_solution', 'exam_locked')
                  AND NOT EXISTS (
                      SELECT 1 FROM tutor.tombstones t
                      WHERE t.domain_id = c.domain_id
                        AND t.source_id = c.source_id
                        AND t.revision_id = c.revision_id
                  )
                """.trimIndent(),
            )
            if (problemScoped) {
                append(
                    """

                  AND (
                      c.acl_scope = 'public'
                      OR c.acl_scope = ('domain:' || :domainId)
                      OR c.acl_scope = ('problem:' || :problemId::TEXT)
                      OR c.source_id IN (
                          :problemId::TEXT,
                          ('problem:' || :problemId::TEXT),
                          ('problem-' || :problemId::TEXT),
                          ('prob-' || :problemId::TEXT)
                      )
                      OR c.acl_scope LIKE 'role:%'
                  )
                    """.trimIndent(),
                )
            }
            append(
                """
                  AND (
                      c.tsv_diacritic @@ plainto_tsquery('simple', :query)
                      OR c.tsv_folded @@ plainto_tsquery('simple', platform.immutable_unaccent(lower(:query)))
                """.trimIndent(),
            )
            if (exactToken != null) append(" OR c.exact_tokens @> ARRAY[:exactToken]::TEXT[]")
            append(
                """
                 )
                ORDER BY GREATEST(
                    ts_rank_cd(c.tsv_diacritic, plainto_tsquery('simple', :query)),
                    ts_rank_cd(c.tsv_folded, plainto_tsquery('simple', platform.immutable_unaccent(lower(:query))))
                ) DESC, c.chunk_id ASC
                LIMIT :limit
                """.trimIndent(),
            )
        }
        var spec = jdbc.sql(sql)
            .param("domainId", domainId)
            .param("pillar", pillar)
            .param("aclScopes", allowedAclScopes.toTypedArray())
            .param("query", query)
            .param("limit", limit.coerceIn(1, 20))
        if (problemScoped) spec = spec.param("problemId", problemId)
        if (exactToken != null) spec = spec.param("exactToken", exactToken)
        return spec.query { rs, _ ->
            TutorChunkHit(
                chunkId = rs.getString("chunk_id").trim(),
                sourceId = rs.getString("source_id"),
                revisionId = rs.getString("revision_id"),
                content = rs.getString("content"),
            )
        }.list()
    }

    override fun ensureDailyBudget(scopeKey: String, dayKey: LocalDate, capUsd: BigDecimal, now: Instant) {
        jdbc.sql(
            """
            INSERT INTO tutor.daily_budgets (scope_key, day_key, cap_usd, reserved_usd, spent_usd, updated_at)
            VALUES (:scopeKey, :dayKey, :cap, 0, 0, :now)
            ON CONFLICT (scope_key, day_key) DO NOTHING
            """.trimIndent(),
        )
            .param("scopeKey", scopeKey)
            .param("dayKey", Date.valueOf(dayKey))
            .param("cap", capUsd)
            .param("now", Timestamp.from(now))
            .update()
    }

    @Transactional
    override fun reserveBudget(
        scopeKey: String,
        dayKey: LocalDate,
        requestId: String,
        domainId: String,
        uid: Long,
        estimatedMaxUsd: BigDecimal,
        now: Instant,
    ): Boolean {
        require(estimatedMaxUsd > BigDecimal.ZERO) {
            "estimatedMaxUsd must be strictly positive, got $estimatedMaxUsd"
        }
        val insertedLedger = jdbc.sql(
            """
            INSERT INTO tutor.usage_ledger (
                request_id, domain_id, uid, day_key, status, estimated_max_usd, created_at, updated_at
            ) VALUES (
                :requestId, :domainId, :uid, :dayKey, 'reserved', :est, :now, :now
            )
            ON CONFLICT (request_id) DO NOTHING
            """.trimIndent(),
        )
            .param("requestId", requestId)
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("est", estimatedMaxUsd)
            .param("now", Timestamp.from(now))
            .update()

        if (insertedLedger == 0) {
            return false // Duplicate requestId — never double-reserve
        }

        val updated = jdbc.sql(
            """
            UPDATE tutor.daily_budgets
            SET reserved_usd = reserved_usd + :est, updated_at = :now
            WHERE scope_key = :scopeKey
              AND day_key = :dayKey
              AND spent_usd + reserved_usd + :est <= cap_usd
            """.trimIndent(),
        )
            .param("est", estimatedMaxUsd)
            .param("now", Timestamp.from(now))
            .param("scopeKey", scopeKey)
            .param("dayKey", Date.valueOf(dayKey))
            .update()

        if (updated == 0) {
            jdbc.sql("UPDATE tutor.usage_ledger SET status = 'released', updated_at = :now WHERE request_id = :requestId")
                .param("now", Timestamp.from(now))
                .param("requestId", requestId)
                .update()
            return false
        }
        return true
    }

    override fun upsertLearnerContext(
        domainId: String,
        uid: Long,
        problemId: Int,
        consentState: String,
        draftQuestion: String?,
        codeSelectionOptIn: String?,
        expiresAt: Instant?,
        now: Instant,
    ): TutorConsentRecord {
        jdbc.sql(
            """
            INSERT INTO tutor.learner_context_records (
                domain_id, uid, problem_id, consent_state, draft_question, code_selection_opt_in,
                expires_at, erased_at, updated_at
            ) VALUES (
                :domainId, :uid, :problemId, :consentState, :draftQuestion, :codeSelection,
                :expiresAt, NULL, :now
            )
            ON CONFLICT (domain_id, uid, problem_id) DO UPDATE
            SET consent_state = EXCLUDED.consent_state,
                draft_question = EXCLUDED.draft_question,
                code_selection_opt_in = EXCLUDED.code_selection_opt_in,
                expires_at = EXCLUDED.expires_at,
                erased_at = NULL,
                updated_at = EXCLUDED.updated_at
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("consentState", consentState)
            .param("draftQuestion", draftQuestion)
            .param("codeSelection", codeSelectionOptIn)
            .param("expiresAt", expiresAt?.let { Timestamp.from(it) })
            .param("now", Timestamp.from(now))
            .update()
        return TutorConsentRecord(
            domainId = domainId,
            uid = uid,
            problemId = problemId,
            consentState = consentState,
            hasDraftQuestion = draftQuestion != null,
            hasCodeSelectionOptIn = codeSelectionOptIn != null,
            expiresAt = expiresAt,
            updatedAt = now,
        )
    }

    override fun findConsentState(domainId: String, uid: Long, problemId: Int): String? =
        jdbc.sql(
            """
            SELECT consent_state FROM tutor.learner_context_records
            WHERE domain_id = :domainId AND uid = :uid AND problem_id = :problemId
              AND (expires_at IS NULL OR expires_at > now())
              AND erased_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .query(String::class.java)
            .optional()
            .orElse(null)

    override fun findLearnerContext(domainId: String, uid: Long, problemId: Int): TutorConsentRecord? =
        jdbc.sql(
            """
            SELECT domain_id, uid, problem_id, consent_state,
                   (draft_question IS NOT NULL) AS has_draft_question,
                   (code_selection_opt_in IS NOT NULL) AS has_code_selection_opt_in,
                   expires_at, updated_at
            FROM tutor.learner_context_records
            WHERE domain_id = :domainId AND uid = :uid AND problem_id = :problemId
              AND (expires_at IS NULL OR expires_at > now())
              AND erased_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .query { rs, _ ->
                TutorConsentRecord(
                    domainId = rs.getString("domain_id"),
                    uid = rs.getLong("uid"),
                    problemId = rs.getInt("problem_id"),
                    consentState = rs.getString("consent_state"),
                    hasDraftQuestion = rs.getBoolean("has_draft_question"),
                    hasCodeSelectionOptIn = rs.getBoolean("has_code_selection_opt_in"),
                    expiresAt = rs.getTimestamp("expires_at")?.toInstant(),
                    updatedAt = rs.getTimestamp("updated_at").toInstant(),
                )
            }
            .optional()
            .orElse(null)

    override fun findLatestLearnerContext(domainId: String, uid: Long): TutorConsentRecord? =
        jdbc.sql(
            """
            SELECT domain_id, uid, problem_id, consent_state,
                   (draft_question IS NOT NULL) AS has_draft_question,
                   (code_selection_opt_in IS NOT NULL) AS has_code_selection_opt_in,
                   expires_at, updated_at
            FROM tutor.learner_context_records
            WHERE domain_id = :domainId AND uid = :uid
              AND (expires_at IS NULL OR expires_at > now())
              AND erased_at IS NULL
            ORDER BY updated_at DESC
            LIMIT 1
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ ->
                TutorConsentRecord(
                    domainId = rs.getString("domain_id"),
                    uid = rs.getLong("uid"),
                    problemId = rs.getInt("problem_id"),
                    consentState = rs.getString("consent_state"),
                    hasDraftQuestion = rs.getBoolean("has_draft_question"),
                    hasCodeSelectionOptIn = rs.getBoolean("has_code_selection_opt_in"),
                    expiresAt = rs.getTimestamp("expires_at")?.toInstant(),
                    updatedAt = rs.getTimestamp("updated_at").toInstant(),
                )
            }
            .optional()
            .orElse(null)

    @Transactional
    override fun eraseLearnerContextFields(domainId: String, uid: Long, now: Instant): Int =
        jdbc.sql(
            """
            UPDATE tutor.learner_context_records
            SET consent_state = 'revoked',
                draft_question = NULL,
                code_selection_opt_in = NULL,
                expires_at = :now,
                erased_at = :now,
                updated_at = :now
            WHERE domain_id = :domainId AND uid = :uid
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("now", Timestamp.from(now))
            .update()

    override fun recordErasureRun(
        runId: UUID,
        domainId: String,
        subjectHash: String,
        requestedByUid: Long,
        erasedRowCount: Int,
        tombstoneId: Long,
        reason: String,
        executedAt: Instant,
    ) {
        jdbc.sql(
            """
            INSERT INTO tutor.erasure_runs (
                run_id, domain_id, subject_hash, requested_by_uid, erased_row_count,
                tombstone_id, reason, executed_at
            ) VALUES (
                :runId, :domainId, :subjectHash, :requestedByUid, :erasedRowCount,
                :tombstoneId, :reason, :executedAt
            )
            """.trimIndent(),
        )
            .param("runId", runId)
            .param("domainId", domainId)
            .param("subjectHash", subjectHash)
            .param("requestedByUid", requestedByUid)
            .param("erasedRowCount", erasedRowCount)
            .param("tombstoneId", tombstoneId)
            .param("reason", reason)
            .param("executedAt", Timestamp.from(executedAt))
            .update()
    }

    @Transactional
    override fun settleBudget(
        scopeKey: String,
        dayKey: LocalDate,
        requestId: String,
        actualUsd: BigDecimal,
        inputTokens: Int,
        outputTokens: Int,
        providerCode: String,
        now: Instant,
    ) {
        val reserved = jdbc.sql(
            """
            SELECT estimated_max_usd FROM tutor.usage_ledger
            WHERE request_id = :requestId AND status = 'reserved'
            FOR UPDATE
            """.trimIndent(),
        )
            .param("requestId", requestId)
            .query(BigDecimal::class.java)
            .optional()
            .orElse(null) ?: return
        val safeActual = actualUsd.max(BigDecimal.ZERO)
        jdbc.sql(
            """
            UPDATE tutor.usage_ledger
            SET status = 'settled',
                actual_usd = :actualUsd,
                input_tokens = :inputTokens,
                output_tokens = :outputTokens,
                provider_code = :providerCode,
                updated_at = :now
            WHERE request_id = :requestId
            """.trimIndent(),
        )
            .param("actualUsd", safeActual)
            .param("inputTokens", inputTokens.coerceAtLeast(0))
            .param("outputTokens", outputTokens.coerceAtLeast(0))
            .param("providerCode", providerCode.take(64))
            .param("now", Timestamp.from(now))
            .param("requestId", requestId)
            .update()
        jdbc.sql(
            """
            UPDATE tutor.daily_budgets
            SET reserved_usd = GREATEST(0, reserved_usd - :reserved),
                spent_usd = spent_usd + :actualUsd,
                updated_at = :now
            WHERE scope_key = :scopeKey AND day_key = :dayKey
            """.trimIndent(),
        )
            .param("reserved", reserved)
            .param("actualUsd", safeActual)
            .param("now", Timestamp.from(now))
            .param("scopeKey", scopeKey)
            .param("dayKey", Date.valueOf(dayKey))
            .update()
    }

    @Transactional
    override fun releaseBudget(
        scopeKey: String,
        dayKey: LocalDate,
        requestId: String,
        providerCode: String,
        now: Instant,
    ) {
        val reserved = jdbc.sql(
            """
            SELECT estimated_max_usd FROM tutor.usage_ledger
            WHERE request_id = :requestId AND status = 'reserved'
            FOR UPDATE
            """.trimIndent(),
        )
            .param("requestId", requestId)
            .query(BigDecimal::class.java)
            .optional()
            .orElse(null) ?: return
        jdbc.sql(
            """
            UPDATE tutor.usage_ledger
            SET status = 'released',
                provider_code = :providerCode,
                updated_at = :now
            WHERE request_id = :requestId
            """.trimIndent(),
        )
            .param("providerCode", providerCode.take(64))
            .param("now", Timestamp.from(now))
            .param("requestId", requestId)
            .update()
        jdbc.sql(
            """
            UPDATE tutor.daily_budgets
            SET reserved_usd = GREATEST(0, reserved_usd - :reserved),
                updated_at = :now
            WHERE scope_key = :scopeKey AND day_key = :dayKey
            """.trimIndent(),
        )
            .param("reserved", reserved)
            .param("now", Timestamp.from(now))
            .param("scopeKey", scopeKey)
            .param("dayKey", Date.valueOf(dayKey))
            .update()
    }

    override fun readRuntimeFlag(flagKey: String): Boolean =
        jdbc.sql("SELECT enabled FROM tutor.runtime_flags WHERE flag_key = :flagKey")
            .param("flagKey", flagKey)
            .query(Boolean::class.java)
            .optional()
            .orElse(false)

    override fun setRuntimeFlag(flagKey: String, enabled: Boolean, reason: String, updatedBy: String, now: Instant) {
        jdbc.sql(
            """
            INSERT INTO tutor.runtime_flags (flag_key, enabled, reason, updated_by, updated_at)
            VALUES (:flagKey, :enabled, :reason, :updatedBy, :now)
            ON CONFLICT (flag_key) DO UPDATE
            SET enabled = EXCLUDED.enabled,
                reason = EXCLUDED.reason,
                updated_by = EXCLUDED.updated_by,
                updated_at = EXCLUDED.updated_at
            """.trimIndent(),
        )
            .param("flagKey", flagKey)
            .param("enabled", enabled)
            .param("reason", reason.take(500))
            .param("updatedBy", updatedBy.take(120))
            .param("now", Timestamp.from(now))
            .update()
    }
}

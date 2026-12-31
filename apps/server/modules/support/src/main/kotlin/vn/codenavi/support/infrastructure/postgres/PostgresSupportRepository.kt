package vn.codenavi.support.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.support.api.SupportApi
import vn.codenavi.support.api.SupportTicketView
import vn.codenavi.support.domain.TicketStatusPolicy
import vn.codenavi.support.domain.TicketSummaryPolicy
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Single-schema PostgreSQL 17 adapter for `support.tickets`.
 */
open class PostgresSupportRepository(
    private val jdbc: JdbcClient,
) : SupportApi {

    @Transactional
    override fun createTicket(
        domainId: String,
        uid: Long,
        idempotencyKey: String,
        category: String,
        problemId: Int?,
        recordId: UUID?,
        summary: String,
        now: Instant,
        revisionId: UUID?,
    ): SupportTicketView {
        val id = UuidV7.generate(now)
        val safeSummary = TicketSummaryPolicy.truncateSummary(summary)
        val inserted = jdbc.sql(
            """
            INSERT INTO support.tickets (
                id, domain_id, uid, idempotency_key, category, status,
                problem_id, revision_id, record_id, summary, created_at, updated_at
            ) VALUES (
                :id, :domainId, :uid, :key, :category, 'open',
                :problemId, :revisionId, :recordId, :summary, :now, :now
            )
            ON CONFLICT (domain_id, uid, idempotency_key) DO NOTHING
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("uid", uid)
            .param("key", idempotencyKey)
            .param("category", category)
            .param("problemId", problemId)
            .param("revisionId", revisionId)
            .param("recordId", recordId)
            .param("summary", safeSummary)
            .param("now", Timestamp.from(now))
            .update()

        if (inserted == 1) {
            return SupportTicketView(
                id = id,
                domainId = domainId,
                uid = uid,
                category = category,
                status = "open",
                problemId = problemId,
                summary = safeSummary,
                createdAt = now,
                revisionId = revisionId,
                recordId = recordId,
                resolutionNote = null,
                internalNote = null,
                updatedAt = now,
            )
        }
        return jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, revision_id, record_id,
                   summary, resolution_note, internal_note, created_at, updated_at
            FROM support.tickets
            WHERE domain_id = :domainId AND uid = :uid AND idempotency_key = :key
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("key", idempotencyKey)
            .query { rs, _ -> mapRow(rs) }
            .single()
    }

    override fun getTicket(domainId: String, ticketId: UUID, viewerUid: Long, isStaff: Boolean): SupportTicketView {
        val row = jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, revision_id, record_id,
                   summary, resolution_note, internal_note, created_at, updated_at
            FROM support.tickets
            WHERE domain_id = :domainId AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", ticketId)
            .query { rs, _ -> mapRow(rs) }
            .optional()
            .orElse(null) ?: throw NotFoundError("TICKET_NOT_FOUND")
        if (!isStaff && row.uid != viewerUid) throw NotFoundError("TICKET_NOT_FOUND")
        return row
    }

    override fun listTickets(
        domainId: String,
        viewerUid: Long,
        isStaff: Boolean,
        status: String?,
        limit: Int,
    ): List<SupportTicketView> {
        val safeLimit = limit.coerceIn(1, 100)
        val sql = buildString {
            append(
                """
                SELECT id, domain_id, uid, category, status, problem_id, revision_id, record_id,
                       summary, resolution_note, internal_note, created_at, updated_at
                FROM support.tickets
                WHERE domain_id = :domainId
                """.trimIndent(),
            )
            if (!isStaff) append(" AND uid = :viewerUid")
            if (status != null) append(" AND status = :status")
            append(" ORDER BY created_at DESC, id DESC LIMIT :limit")
        }
        var spec = jdbc.sql(sql)
            .param("domainId", domainId)
            .param("limit", safeLimit)
        if (!isStaff) spec = spec.param("viewerUid", viewerUid)
        if (status != null) spec = spec.param("status", status)
        return spec.query { rs, _ -> mapRow(rs) }.list()
    }

    @Transactional
    override fun updateTicketStatus(
        domainId: String,
        ticketId: UUID,
        status: String,
        resolutionNote: String?,
        internalNote: String?,
        revisionId: UUID?,
        now: Instant,
    ): SupportTicketView {
        val current = jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, revision_id, record_id,
                   summary, resolution_note, internal_note, created_at, updated_at
            FROM support.tickets
            WHERE domain_id = :domainId AND id = :id
            FOR UPDATE
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", ticketId)
            .query { rs, _ -> mapRow(rs) }
            .optional()
            .orElse(null) ?: throw NotFoundError("TICKET_NOT_FOUND")

        if (!TicketStatusPolicy.isAllowedTransition(current.status, status)) {
            throw ConflictError("INVALID_TICKET_TRANSITION")
        }
        val safeNote = resolutionNote?.let {
            TicketSummaryPolicy.truncateSummary(it, TicketStatusPolicy.MAX_RESOLUTION_NOTE_CODE_POINTS)
        }
        val safeInternal = internalNote?.let {
            TicketSummaryPolicy.truncateSummary(it, TicketStatusPolicy.MAX_INTERNAL_NOTE_CODE_POINTS)
        }
        return jdbc.sql(
            """
            UPDATE support.tickets
            SET status = :status,
                resolution_note = COALESCE(:resolutionNote, resolution_note),
                internal_note = COALESCE(:internalNote, internal_note),
                revision_id = COALESCE(:revisionId, revision_id),
                updated_at = :now
            WHERE domain_id = :domainId AND id = :id
            RETURNING id, domain_id, uid, category, status, problem_id, revision_id, record_id,
                      summary, resolution_note, internal_note, created_at, updated_at
            """.trimIndent(),
        )
            .param("status", status)
            .param("resolutionNote", safeNote)
            .param("internalNote", safeInternal)
            .param("revisionId", revisionId)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("id", ticketId)
            .query { rs, _ -> mapRow(rs) }
            .single()
    }

    private fun mapRow(rs: ResultSet): SupportTicketView = SupportTicketView(
        id = rs.getObject("id", UUID::class.java),
        domainId = rs.getString("domain_id"),
        uid = rs.getLong("uid"),
        category = rs.getString("category"),
        status = rs.getString("status"),
        problemId = rs.getObject("problem_id")?.let { (it as Number).toInt() },
        summary = rs.getString("summary"),
        createdAt = rs.getTimestamp("created_at").toInstant(),
        revisionId = rs.getObject("revision_id", UUID::class.java),
        recordId = rs.getObject("record_id", UUID::class.java),
        resolutionNote = rs.getString("resolution_note"),
        internalNote = rs.getString("internal_note"),
        updatedAt = rs.getTimestamp("updated_at").toInstant(),
    )
}

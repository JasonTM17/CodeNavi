package vn.codenavi.support.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.support.api.SupportApi
import vn.codenavi.support.api.SupportTicketView
import vn.codenavi.support.domain.TicketSummaryPolicy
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
    ): SupportTicketView {
        val id = UuidV7.generate(now)
        val safeSummary = TicketSummaryPolicy.truncateSummary(summary)
        val inserted = jdbc.sql(
            """
            INSERT INTO support.tickets (
                id, domain_id, uid, idempotency_key, category, status, problem_id, record_id, summary, created_at, updated_at
            ) VALUES (
                :id, :domainId, :uid, :key, :category, 'open', :problemId, :recordId, :summary, :now, :now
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
            .param("recordId", recordId)
            .param("summary", safeSummary)
            .param("now", Timestamp.from(now))
            .update()

        if (inserted == 1) {
            return SupportTicketView(id, domainId, uid, category, "open", problemId, safeSummary, now)
        }
        return jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, summary, created_at
            FROM support.tickets
            WHERE domain_id = :domainId AND uid = :uid AND idempotency_key = :key
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("key", idempotencyKey)
            .query { rs, _ ->
                SupportTicketView(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("domain_id"),
                    rs.getLong("uid"),
                    rs.getString("category"),
                    rs.getString("status"),
                    rs.getObject("problem_id")?.let { (it as Number).toInt() },
                    rs.getString("summary"),
                    rs.getTimestamp("created_at").toInstant(),
                )
            }
            .single()
    }

    override fun getTicket(domainId: String, ticketId: UUID, viewerUid: Long, isStaff: Boolean): SupportTicketView {
        val row = jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, summary, created_at
            FROM support.tickets
            WHERE domain_id = :domainId AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", ticketId)
            .query { rs, _ ->
                SupportTicketView(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("domain_id"),
                    rs.getLong("uid"),
                    rs.getString("category"),
                    rs.getString("status"),
                    rs.getObject("problem_id")?.let { (it as Number).toInt() },
                    rs.getString("summary"),
                    rs.getTimestamp("created_at").toInstant(),
                )
            }
            .optional()
            .orElse(null) ?: throw NotFoundError("TICKET_NOT_FOUND")
        if (!isStaff && row.uid != viewerUid) throw NotFoundError("TICKET_NOT_FOUND")
        return row
    }
}

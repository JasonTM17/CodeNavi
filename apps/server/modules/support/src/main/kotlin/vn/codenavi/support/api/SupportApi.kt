package vn.codenavi.support.api

import java.time.Instant
import java.util.UUID

data class SupportTicketView(
    val id: UUID,
    val domainId: String,
    val uid: Long,
    val category: String,
    val status: String,
    val problemId: Int?,
    val summary: String,
    val createdAt: Instant,
)

/**
 * Single-owner port for the `support` schema (`support.tickets`).
 */
interface SupportApi {
    fun createTicket(
        domainId: String,
        uid: Long,
        idempotencyKey: String,
        category: String,
        problemId: Int?,
        recordId: UUID?,
        summary: String,
        now: Instant,
    ): SupportTicketView

    fun getTicket(
        domainId: String,
        ticketId: UUID,
        viewerUid: Long,
        isStaff: Boolean,
    ): SupportTicketView
}

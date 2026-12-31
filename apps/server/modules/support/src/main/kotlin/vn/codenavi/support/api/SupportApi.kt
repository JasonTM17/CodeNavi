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
    val revisionId: UUID? = null,
    val recordId: UUID? = null,
    val resolutionNote: String? = null,
    val internalNote: String? = null,
    val updatedAt: Instant = createdAt,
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
        revisionId: UUID? = null,
    ): SupportTicketView

    fun getTicket(
        domainId: String,
        ticketId: UUID,
        viewerUid: Long,
        isStaff: Boolean,
    ): SupportTicketView

    fun listTickets(
        domainId: String,
        viewerUid: Long,
        isStaff: Boolean,
        status: String? = null,
        limit: Int = 50,
    ): List<SupportTicketView> = emptyList()

    fun updateTicketStatus(
        domainId: String,
        ticketId: UUID,
        status: String,
        resolutionNote: String?,
        revisionId: UUID?,
        now: Instant,
    ): SupportTicketView = updateTicketStatus(domainId, ticketId, status, resolutionNote, null, revisionId, now)

    fun updateTicketStatus(
        domainId: String,
        ticketId: UUID,
        status: String,
        resolutionNote: String?,
        internalNote: String?,
        revisionId: UUID?,
        now: Instant,
    ): SupportTicketView = updateTicketStatus(domainId, ticketId, status, resolutionNote, revisionId, now)
}

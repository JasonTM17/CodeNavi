package vn.codenavi.support.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.platform.domain.Principal
import vn.codenavi.support.dto.CreateTicketRequest
import vn.codenavi.support.dto.SupportTicketListResponse
import vn.codenavi.support.dto.SupportTicketResponse
import vn.codenavi.support.dto.UpdateTicketStatusRequest
import vn.codenavi.support.service.SupportService

@RestController
class SupportController(
    private val supportService: SupportService,
) {
    @PostMapping("/codenavi/api/v1/support/tickets")
    @ResponseStatus(HttpStatus.CREATED)
    fun createTicket(
        request: HttpServletRequest,
        @RequestBody(required = false) body: CreateTicketRequest?,
    ): SupportTicketResponse = supportService.createTicket(principal(request), body)

    @GetMapping("/codenavi/api/v1/support/tickets")
    fun listTickets(
        request: HttpServletRequest,
        @RequestParam(required = false) status: String?,
        @RequestParam(required = false) limit: String?,
    ): SupportTicketListResponse = supportService.listTickets(principal(request), status, limit)

    @GetMapping("/codenavi/api/v1/support/tickets/{ticketId}")
    fun getTicket(
        request: HttpServletRequest,
        @PathVariable ticketId: String,
    ): SupportTicketResponse = supportService.getTicket(principal(request), ticketId)

    @PostMapping("/codenavi/api/v1/support/tickets/{ticketId}/status")
    fun updateTicketStatus(
        request: HttpServletRequest,
        @PathVariable ticketId: String,
        @RequestBody(required = false) body: UpdateTicketStatusRequest?,
    ): SupportTicketResponse = supportService.updateTicketStatus(principal(request), ticketId, body)

    private fun principal(request: HttpServletRequest): Principal? =
        request.getAttribute("codenavi.principal") as? Principal
}

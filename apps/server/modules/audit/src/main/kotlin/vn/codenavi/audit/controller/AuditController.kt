package vn.codenavi.audit.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.audit.dto.AuditListResponse
import vn.codenavi.audit.service.AuditService
import vn.codenavi.platform.domain.Principal

@RestController
class AuditController(
    private val auditService: AuditService,
) {
    @GetMapping("/codenavi/api/v1/admin/audit", "/codenavi/api/v1/admin/audit/logs")
    fun listRecent(
        request: HttpServletRequest,
        @RequestParam(required = false) action: String?,
        @RequestParam(required = false) uid: String?,
        @RequestParam(required = false) limit: String?,
    ): AuditListResponse {
        val principal = request.getAttribute("codenavi.principal") as? Principal
        return auditService.listRecent(principal, action, uid, limit)
    }
}

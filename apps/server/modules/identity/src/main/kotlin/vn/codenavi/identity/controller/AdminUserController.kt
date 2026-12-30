package vn.codenavi.identity.controller

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.identity.dto.AdminUserListResponse
import vn.codenavi.identity.dto.AdminUserStatusResponse
import vn.codenavi.identity.dto.ParsedAdminUserStatusRequest
import vn.codenavi.identity.service.AdminUserService
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.platform.http.RequestIdFilter

@RestController
@RequestMapping("/codenavi/api/v1/admin/users")
class AdminUserController(
    private val adminUserService: AdminUserService,
    private val objectMapper: ObjectMapper = ObjectMapper(),
) {
    @GetMapping
    fun listUsers(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestParam(required = false) limit: String?,
    ): AdminUserListResponse {
        noStore(response)
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
        return adminUserService.listUsers(principal, limit)
    }

    @PostMapping("/{uid}/status")
    fun setUserStatus(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @PathVariable uid: Long,
        @RequestBody(required = false) rawBody: ByteArray?,
    ): AdminUserStatusResponse {
        noStore(response)
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
        if (request.contentLengthLong > AdminUserService.MAX_STATUS_BODY_BYTES ||
            (rawBody != null && rawBody.size > AdminUserService.MAX_STATUS_BODY_BYTES)
        ) {
            throw PayloadTooLargeError("PAYLOAD_TOO_LARGE")
        }
        val bodyNode = if (rawBody == null || rawBody.isEmpty()) {
            throw ValidationError("INVALID_JSON")
        } else {
            try {
                objectMapper.readTree(rawBody)
            } catch (_: Exception) {
                throw ValidationError("INVALID_JSON")
            }
        }
        val dto = ParsedAdminUserStatusRequest.fromBody(bodyNode)
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        return adminUserService.setUserStatus(principal, uid, dto, reqId)
    }

    private fun noStore(response: HttpServletResponse) {
        response.setHeader("Cache-Control", "no-store")
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

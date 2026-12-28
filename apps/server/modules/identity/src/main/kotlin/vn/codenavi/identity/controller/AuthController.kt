package vn.codenavi.identity.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.Principal

data class SessionResponse(
    val authenticated: Boolean,
    val domainId: String?,
    val uid: Long?,
    val username: String?,
    val roles: Set<String>,
)

@RestController
class AuthController(
    private val identityApi: IdentityApi,
) {
    @GetMapping("/codenavi/api/v1/auth/session", "/codenavi/api/v1/session")
    fun session(request: HttpServletRequest): SessionResponse {
        val principal = request.getAttribute("codenavi.principal") as? Principal
        return if (principal == null) {
            SessionResponse(false, null, null, null, emptySet())
        } else {
            SessionResponse(true, principal.domainId, principal.uid, principal.username, principal.roles)
        }
    }

    @PostMapping("/codenavi/api/v1/auth/logout")
    fun logout(request: HttpServletRequest): Map<String, Boolean> {
        val sid = request.cookies?.firstOrNull { it.name == "codenavi_sid" }?.value
        if (!sid.isNullOrBlank()) {
            identityApi.revokeSession(sid)
        }
        return mapOf("ok" to true)
    }
}

package vn.codenavi.identity.controller

import com.fasterxml.jackson.databind.JsonNode
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.dto.AuthSessionResponse
import vn.codenavi.identity.dto.LoginRequest
import vn.codenavi.identity.dto.OkResponse
import vn.codenavi.identity.dto.RegisterRequest
import vn.codenavi.identity.dto.SessionInfoDto
import vn.codenavi.identity.dto.SessionResponse
import vn.codenavi.identity.dto.SessionUserDto
import vn.codenavi.identity.service.AuthService
import vn.codenavi.identity.service.IssuedSession
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.Principal

@RestController
class AuthController(
    identityApi: IdentityApi,
    private val authService: AuthService = AuthService(identityApi),
    private val domainResolver: AuthDomainResolver = AuthDomainResolver { AuthService.DEFAULT_DOMAIN_ID },
) {
    @GetMapping("/codenavi/api/v1/auth/session")
    fun session(request: HttpServletRequest, response: HttpServletResponse): SessionResponse {
        noStore(response)
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
        val sid = request.cookies?.firstOrNull { it.name == AuthService.SESSION_COOKIE }?.value
        return authService.inspectSession(principal, sid)
    }

    @PostMapping("/codenavi/api/v1/auth/register")
    fun register(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): ResponseEntity<AuthSessionResponse> {
        noStore(response)
        if (request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal != null) {
            throw ConflictError("ALREADY_AUTHENTICATED")
        }
        val dto = RegisterRequest.fromBody(body)
        val domainId = domainResolver.resolveDomainId(request)
        val issued = authService.register(domainId, dto, isNativeHeader(request))
        applySessionCookies(response, issued)
        return ResponseEntity.status(HttpStatus.CREATED).body(toResponse(issued))
    }

    @PostMapping("/codenavi/api/v1/auth/login")
    fun login(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): ResponseEntity<AuthSessionResponse> {
        noStore(response)
        val dto = LoginRequest.fromBody(body)
        val nativeRequested = dto.nativeHint || isNativeHeader(request)
        val sid = request.cookies?.firstOrNull { it.name == AuthService.SESSION_COOKIE }?.value
        val domainId = domainResolver.resolveDomainId(request)
        val issued = authService.login(domainId, dto, sid, nativeRequested)
        applySessionCookies(response, issued)
        return ResponseEntity.ok(toResponse(issued))
    }

    @PostMapping("/codenavi/api/v1/auth/logout")
    fun logout(request: HttpServletRequest, response: HttpServletResponse): OkResponse {
        noStore(response)
        val sid = request.cookies?.firstOrNull { it.name == AuthService.SESSION_COOKIE }?.value
        authService.logout(sid, request.getHeader("Authorization"))
        response.addHeader("Set-Cookie", authService.clearSessionCookieHeader())
        response.addHeader("Set-Cookie", authService.clearCsrfCookieHeader())
        return OkResponse(true)
    }

    private fun toResponse(issued: IssuedSession): AuthSessionResponse {
        return AuthSessionResponse(
            ok = true,
            authenticated = true,
            domainId = issued.domainId,
            uid = issued.uid,
            username = issued.username,
            roles = issued.roles,
            user = SessionUserDto(id = issued.uid, name = issued.displayName),
            csrfToken = issued.csrfToken,
            permissions = authService.permissionsFor(issued.roles),
            session = SessionInfoDto(
                domainId = issued.domainId,
                uid = issued.uid,
                username = issued.username,
                displayName = issued.displayName,
                roles = issued.roles,
            ),
            token = issued.bearerToken,
        )
    }

    private fun applySessionCookies(response: HttpServletResponse, issued: IssuedSession) {
        response.addHeader("Set-Cookie", authService.sessionCookieHeader(issued.rawSessionId))
        response.addHeader("Set-Cookie", authService.csrfCookieHeader(issued.csrfToken))
    }

    private fun isNativeHeader(request: HttpServletRequest): Boolean {
        val client = request.getHeader(NATIVE_CLIENT_HEADER)?.trim()?.lowercase()
        val native = request.getHeader(NATIVE_HEADER)?.trim()?.lowercase()
        return client == "native" || native == "true" || native == "1"
    }

    private fun noStore(response: HttpServletResponse) {
        response.setHeader("Cache-Control", "no-store")
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
        private const val NATIVE_CLIENT_HEADER = "X-CodeNavi-Client"
        private const val NATIVE_HEADER = "X-CodeNavi-Native"
    }
}

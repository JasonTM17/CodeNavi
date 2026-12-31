package vn.codenavi.identity.controller

import com.fasterxml.jackson.databind.JsonNode
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.dto.DeliverableResponse
import vn.codenavi.identity.dto.EmailStatusResponse
import vn.codenavi.identity.dto.EmailUpdateRequest
import vn.codenavi.identity.dto.EmailVerifyRequest
import vn.codenavi.identity.dto.OidcProvidersResponse
import vn.codenavi.identity.dto.OkResponse
import vn.codenavi.identity.dto.PasswordChangeRequest
import vn.codenavi.identity.dto.PasswordForgotRequest
import vn.codenavi.identity.dto.PasswordResetRequest
import vn.codenavi.identity.service.AuthService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError

@RestController
class AccountLifecycleController(
    identityApi: IdentityApi,
    private val authService: AuthService = AuthService(identityApi),
    private val domainResolver: AuthDomainResolver = AuthDomainResolver { AuthService.DEFAULT_DOMAIN_ID },
) {
    @PostMapping("/codenavi/api/v1/auth/password/change")
    fun changePassword(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): OkResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        val dto = PasswordChangeRequest.fromBody(body)
        authService.changePassword(principal, dto)
        clearSessionCookies(response)
        return OkResponse(true)
    }

    @PostMapping("/codenavi/api/v1/auth/password/forgot")
    fun forgotPassword(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): OkResponse {
        noStore(response)
        val dto = PasswordForgotRequest.fromBody(body)
        authService.requestPasswordReset(domainResolver.resolveDomainId(request), dto)
        return OkResponse(true)
    }

    @PostMapping("/codenavi/api/v1/auth/password/reset")
    fun resetPassword(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): OkResponse {
        noStore(response)
        val dto = PasswordResetRequest.fromBody(body)
        authService.resetPassword(domainResolver.resolveDomainId(request), dto)
        clearSessionCookies(response)
        return OkResponse(true)
    }

    @GetMapping("/codenavi/api/v1/auth/email/status")
    fun emailStatus(request: HttpServletRequest, response: HttpServletResponse): EmailStatusResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        val status = authService.getEmailStatus(principal)
        return EmailStatusResponse(email = status.email, verified = status.verified)
    }

    @PostMapping("/codenavi/api/v1/auth/email/update")
    fun updateEmail(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): OkResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        val dto = EmailUpdateRequest.fromBody(body)
        authService.updateEmail(principal, dto)
        return OkResponse(true)
    }

    @PostMapping("/codenavi/api/v1/auth/email/verify/request")
    fun requestEmailVerify(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): DeliverableResponse {
        noStore(response)
        val principal = requirePrincipal(request)
        if (!body.isNullOrEmpty()) throw ValidationError("INVALID_BODY")
        val deliverable = authService.requestEmailVerification(principal)
        return DeliverableResponse(ok = true, deliverable = deliverable)
    }

    @PostMapping("/codenavi/api/v1/auth/email/verify")
    fun verifyEmail(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestBody(required = false) body: Map<String, JsonNode>?,
    ): OkResponse {
        noStore(response)
        val dto = EmailVerifyRequest.fromBody(body)
        authService.verifyEmail(domainResolver.resolveDomainId(request), dto)
        return OkResponse(true)
    }

    @GetMapping("/codenavi/api/v1/auth/oidc/providers")
    fun oidcProviders(response: HttpServletResponse): OidcProvidersResponse {
        noStore(response)
        return OidcProvidersResponse(providers = authService.listOidcProviders())
    }

    private fun requirePrincipal(request: HttpServletRequest): Principal =
        request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")

    private fun clearSessionCookies(response: HttpServletResponse) {
        response.addHeader("Set-Cookie", authService.clearSessionCookieHeader())
        response.addHeader("Set-Cookie", authService.clearCsrfCookieHeader())
    }

    private fun noStore(response: HttpServletResponse) {
        response.setHeader("Cache-Control", "no-store")
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

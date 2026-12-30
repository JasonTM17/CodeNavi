package vn.codenavi.tutor.controller

import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.tutor.dto.TutorAskRequest
import vn.codenavi.tutor.dto.TutorAskResponse
import vn.codenavi.tutor.dto.TutorCapabilitiesResponse
import vn.codenavi.tutor.dto.TutorConsentResponse
import vn.codenavi.tutor.dto.TutorConsentUpsertRequest
import vn.codenavi.tutor.dto.TutorPolicyEvaluateRequest
import vn.codenavi.tutor.dto.TutorPolicyEvaluateResponse
import vn.codenavi.tutor.dto.TutorPrivacyEraseRequest
import vn.codenavi.tutor.dto.TutorPrivacyEraseResponse
import vn.codenavi.tutor.dto.TutorSearchRequest
import vn.codenavi.tutor.dto.TutorSearchResponse
import vn.codenavi.tutor.service.TutorService

@RestController
@RequestMapping("/codenavi/api/v1/tutor")
class TutorController(
    private val tutorService: TutorService,
) {
    @GetMapping("/capabilities")
    fun capabilities(): TutorCapabilitiesResponse = tutorService.capabilities()

    @PostMapping("/ask")
    fun ask(request: HttpServletRequest, @RequestBody body: TutorAskRequest): TutorAskResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.ask(principal, body)
    }

    @PostMapping("/search")
    fun search(request: HttpServletRequest, @RequestBody body: TutorSearchRequest): TutorSearchResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.search(principal, body)
    }

    @PostMapping("/policy/evaluate")
    fun evaluatePolicy(
        request: HttpServletRequest,
        @RequestBody body: TutorPolicyEvaluateRequest,
    ): TutorPolicyEvaluateResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
        return tutorService.evaluatePolicy(principal, body)
    }

    @GetMapping("/privacy/consent")
    fun getConsent(
        request: HttpServletRequest,
        response: HttpServletResponse,
        @RequestParam(required = false) problemId: Int?,
    ): TutorConsentResponse {
        response.setHeader("Cache-Control", "no-store")
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.getConsent(principal, problemId)
    }

    @PostMapping("/privacy/consent")
    fun upsertConsent(
        request: HttpServletRequest,
        @RequestBody body: TutorConsentUpsertRequest,
    ): TutorConsentResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.upsertConsent(principal, body)
    }

    @PostMapping("/privacy/erase")
    fun erasePrivacyData(
        request: HttpServletRequest,
        @RequestBody body: TutorPrivacyEraseRequest,
    ): TutorPrivacyEraseResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.eraseLearnerData(principal, body)
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

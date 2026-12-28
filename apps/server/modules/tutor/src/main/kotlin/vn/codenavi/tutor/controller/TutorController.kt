package vn.codenavi.tutor.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.tutor.dto.TutorCapabilitiesResponse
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

    @PostMapping("/search")
    fun search(request: HttpServletRequest, @RequestBody body: TutorSearchRequest): TutorSearchResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return tutorService.search(principal, body)
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

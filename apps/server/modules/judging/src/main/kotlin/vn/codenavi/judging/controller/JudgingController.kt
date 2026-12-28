package vn.codenavi.judging.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.judging.dto.CapabilitiesResponse
import vn.codenavi.judging.dto.OperationsOverviewResponse
import vn.codenavi.judging.service.JudgingService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError

@RestController
class JudgingController(
    private val judgingService: JudgingService,
) {
    @GetMapping("/codenavi/api/v1/judging/capabilities", "/codenavi/api/v1/capabilities")
    fun capabilities(): CapabilitiesResponse = judgingService.capabilities()

    @GetMapping("/codenavi/api/v1/admin/judging/operations", "/codenavi/api/v1/admin/operations")
    fun operations(request: HttpServletRequest): OperationsOverviewResponse {
        val principal = request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal
            ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        return judgingService.operations(principal)
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

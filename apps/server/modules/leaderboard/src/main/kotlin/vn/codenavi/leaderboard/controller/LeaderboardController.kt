package vn.codenavi.leaderboard.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.leaderboard.dto.LeaderboardResponse
import vn.codenavi.leaderboard.service.LeaderboardService
import vn.codenavi.platform.domain.Principal

@RestController
class LeaderboardController(
    private val leaderboardService: LeaderboardService,
) {
    @GetMapping("/codenavi/api/v1/leaderboard", "/codenavi/api/v1/leaderboard/practice")
    fun practice(
        request: HttpServletRequest,
        @RequestParam(required = false) limit: String?,
    ): LeaderboardResponse {
        val domainId = (request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal)?.domainId ?: DEFAULT_DOMAIN
        return leaderboardService.practice(domainId, limit)
    }

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
        private const val DEFAULT_DOMAIN = "default"
    }
}

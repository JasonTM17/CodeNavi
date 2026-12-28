package vn.codenavi.game.controller

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.game.dto.GameHintRequest
import vn.codenavi.game.dto.GameHintResponse
import vn.codenavi.game.dto.GameMapResponse
import vn.codenavi.game.dto.GameProfileResponse
import vn.codenavi.game.dto.GameRunRequest
import vn.codenavi.game.dto.GameRunResponse
import vn.codenavi.game.dto.GameWeeklyResponse
import vn.codenavi.game.service.GameService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError

@RestController
@RequestMapping("/codenavi/api/v1/game")
class GameController(
    private val gameService: GameService,
) {
    @GetMapping("/profile")
    fun profile(request: HttpServletRequest): GameProfileResponse {
        val principal = requirePrincipal(request)
        return gameService.profile(principal)
    }

    @GetMapping("/map")
    fun map(request: HttpServletRequest): GameMapResponse = gameService.map(principalOrNull(request))

    @GetMapping("/weekly")
    fun weekly(request: HttpServletRequest): GameWeeklyResponse = gameService.weekly(principalOrNull(request))

    @PostMapping("/runs")
    @ResponseStatus(HttpStatus.ACCEPTED)
    fun reserveRun(request: HttpServletRequest, @RequestBody body: GameRunRequest): GameRunResponse {
        val principal = requirePrincipal(request)
        return gameService.reserveRun(principal, body)
    }

    @PostMapping("/hints")
    fun unlockHint(request: HttpServletRequest, @RequestBody body: GameHintRequest): GameHintResponse {
        val principal = requirePrincipal(request)
        return gameService.unlockHint(principal, body)
    }

    private fun requirePrincipal(request: HttpServletRequest): Principal =
        principalOrNull(request) ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")

    private fun principalOrNull(request: HttpServletRequest): Principal? =
        request.getAttribute(PRINCIPAL_ATTRIBUTE) as? Principal

    companion object {
        private const val PRINCIPAL_ATTRIBUTE = "codenavi.principal"
    }
}

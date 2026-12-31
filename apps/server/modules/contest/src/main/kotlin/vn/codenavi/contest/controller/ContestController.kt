package vn.codenavi.contest.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.ResponseStatus
import org.springframework.web.bind.annotation.RestController
import vn.codenavi.contest.dto.ArchiveContestResponse
import vn.codenavi.contest.dto.ClarificationDto
import vn.codenavi.contest.dto.ClarificationListResponse
import vn.codenavi.contest.dto.ContestListResponse
import vn.codenavi.contest.dto.ContestResponse
import vn.codenavi.contest.dto.RebuildStandingsResponse
import vn.codenavi.contest.dto.RegisterResponse
import vn.codenavi.contest.dto.ScoreboardResponse
import vn.codenavi.contest.service.ContestService
import vn.codenavi.platform.domain.Principal
import java.security.MessageDigest

@RestController
class ContestController(
    private val contestService: ContestService,
) {
    private val canonicalMapper: ObjectMapper = ObjectMapper()
        .findAndRegisterModules()
        .configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true)
        .configure(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS, false)

    @GetMapping("/codenavi/api/v1/contests")
    fun listContests(
        request: HttpServletRequest,
        @RequestParam(required = false) page: String?,
        @RequestParam(required = false) limit: String?,
    ): ResponseEntity<ContestListResponse> =
        cachedResponse(request, contestService.listContests(principal(request), page, limit))

    @PostMapping("/codenavi/api/v1/contests")
    @ResponseStatus(HttpStatus.CREATED)
    fun createContest(
        request: HttpServletRequest,
        @RequestBody(required = false) body: JsonNode?,
    ): ContestResponse = contestService.createContest(principal(request), body)

    @GetMapping("/codenavi/api/v1/contests/{cid}")
    fun getContest(
        request: HttpServletRequest,
        @PathVariable cid: String,
    ): ResponseEntity<ContestResponse> =
        cachedResponse(request, contestService.getContest(principal(request), cid))

    @PostMapping("/codenavi/api/v1/contests/{cid}/register")
    fun register(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RegisterResponse = contestService.register(principal(request), cid, body)

    @PostMapping("/codenavi/api/v1/contests/{cid}/archive")
    fun archive(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): ArchiveContestResponse = contestService.archive(principal(request), cid, body)

    @GetMapping("/codenavi/api/v1/contests/{cid}/scoreboard")
    fun scoreboard(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestParam(required = false) full: String?,
        @RequestParam(required = false) page: String?,
        @RequestParam(required = false) limit: String?,
    ): ResponseEntity<ScoreboardResponse> = buildScoreboardResponse(request, cid, full, page, limit, attachment = false)

    @GetMapping("/codenavi/api/v1/contests/{cid}/scoreboard/export")
    fun exportScoreboard(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestParam(required = false) full: String?,
        @RequestParam(required = false) page: String?,
        @RequestParam(required = false) limit: String?,
    ): ResponseEntity<ScoreboardResponse> = buildScoreboardResponse(request, cid, full, page, limit, attachment = true)

    @PostMapping("/codenavi/api/v1/contests/{cid}/scoreboard/rebuild")
    fun rebuildStandings(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): RebuildStandingsResponse = contestService.rebuildStandings(principal(request), cid, body)

    private fun buildScoreboardResponse(
        request: HttpServletRequest,
        cid: String,
        full: String?,
        page: String?,
        limit: String?,
        attachment: Boolean,
    ): ResponseEntity<ScoreboardResponse> {
        val result = contestService.scoreboardResult(principal(request), cid, full, page, limit)
        val headers = HttpHeaders().apply {
            set(HttpHeaders.CACHE_CONTROL, result.cacheControl)
            set(HttpHeaders.VARY, "Cookie, Authorization")
            set(HttpHeaders.ETAG, result.etag)
        }
        val ifNoneMatch = request.getHeaders(HttpHeaders.IF_NONE_MATCH)?.toList()?.joinToString(",")
        if (ifNoneMatchMatches(ifNoneMatch, result.etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).headers(headers).build()
        }
        if (attachment) {
            headers.set(
                HttpHeaders.CONTENT_DISPOSITION,
                "attachment; filename=\"codenavi-contest-${result.body.contestId}-scoreboard.json\"",
            )
        }
        return ResponseEntity.ok().headers(headers).body(result.body)
    }

    private fun ifNoneMatchMatches(header: String?, etag: String): Boolean {
        if (header.isNullOrBlank()) return false
        val target = stripWeakPrefix(etag.trim())
        return header.split(",").any { raw ->
            val candidate = raw.trim()
            candidate == "*" || stripWeakPrefix(candidate) == target
        }
    }

    private fun stripWeakPrefix(tag: String): String =
        if (tag.startsWith("W/")) tag.substring(2) else tag

    @GetMapping("/codenavi/api/v1/contests/{cid}/clarifications")
    fun listClarifications(
        request: HttpServletRequest,
        @PathVariable cid: String,
    ): ResponseEntity<ClarificationListResponse> =
        cachedResponse(request, contestService.listClarifications(principal(request), cid))

    private fun <T> cachedResponse(request: HttpServletRequest, body: T): ResponseEntity<T> {
        val bytes = canonicalMapper.writeValueAsBytes(body)
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val hex = digest.joinToString("") { "%02x".format(it) }
        // C27: weak ETag (RFC 9110 §8.8.3.2) survives edge/proxy compression revalidation.
        val etag = "W/\"$hex\""
        val headers = HttpHeaders().apply {
            set(HttpHeaders.CACHE_CONTROL, "private, max-age=30, stale-while-revalidate=60")
            set(HttpHeaders.VARY, "Cookie, Authorization")
            set(HttpHeaders.ETAG, etag)
        }
        val ifNoneMatch = request.getHeaders(HttpHeaders.IF_NONE_MATCH)?.toList()?.joinToString(",")
        if (ifNoneMatchMatches(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED).headers(headers).build()
        }
        return ResponseEntity.ok().headers(headers).body(body)
    }

    @PostMapping("/codenavi/api/v1/contests/{cid}/clarifications")
    @ResponseStatus(HttpStatus.CREATED)
    fun createClarification(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @RequestBody(required = false) body: JsonNode?,
    ): ClarificationDto = contestService.createClarification(principal(request), cid, body)

    @PostMapping("/codenavi/api/v1/contests/{cid}/clarifications/{clarId}/answer")
    fun answerClarification(
        request: HttpServletRequest,
        @PathVariable cid: String,
        @PathVariable clarId: String,
        @RequestBody(required = false) body: JsonNode?,
    ): ClarificationDto = contestService.answerClarification(principal(request), cid, clarId, body)

    private fun principal(request: HttpServletRequest): Principal? =
        request.getAttribute("codenavi.principal") as? Principal
}

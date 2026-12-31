package vn.codenavi.contest.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.contest.domain.ContestWindowPolicy
import vn.codenavi.contest.dto.RebuildStandingsResponse
import vn.codenavi.contest.dto.ScoreboardHttpResult
import vn.codenavi.contest.dto.ScoreboardProjectionDto
import vn.codenavi.contest.dto.ScoreboardResponse
import vn.codenavi.contest.dto.ScoreboardRowDto
import vn.codenavi.leaderboard.api.ContestProjectionRequest
import vn.codenavi.leaderboard.api.ContestRecordEntry
import vn.codenavi.leaderboard.api.ContestRegistrationEntry
import vn.codenavi.leaderboard.api.ContestStandingsPort
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.StandingWriteRow
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID

/**
 * Scoreboard projection and standings-rebuild slice of [ContestService] (`OVL2-07`, `RT-DEEP-06`).
 *
 * It is a separate Spring `@Service` bean on purpose: [rebuildStandingsIfExists] carries
 * `Propagation.REQUIRES_NEW`, so the call from [ContestService] and from the post-commit
 * `DomainEventListeners` hook must cross a genuine Spring AOP proxy boundary instead of a
 * `this.` self-invocation that would silently inherit the caller's transaction.
 */
@Service
class ContestScoreboardService(
    private val contestApi: ContestApi,
    private val leaderboardApi: LeaderboardApi,
    private val contestStandingsPort: ContestStandingsPort,
    private val auditPort: AuditPort,
    private val clock: Clock,
) {
    fun scoreboard(
        principal: Principal?,
        contestIdRaw: String,
        fullRaw: String?,
        pageRaw: String?,
        limitRaw: String?,
    ): ScoreboardResponse = scoreboardResult(principal, contestIdRaw, fullRaw, pageRaw, limitRaw).body

    fun scoreboardResult(
        principal: Principal?,
        contestIdRaw: String,
        fullRaw: String?,
        pageRaw: String?,
        limitRaw: String?,
    ): ScoreboardHttpResult {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(domainId, contestId, principal)
        val full = fullRaw == "true"
        if (full) {
            val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
            if (!isManager(contest, p)) throw ForbiddenError("PERMISSION_DENIED")
        }
        val pagination = parsePagination(pageRaw, limitRaw)
        val now = clock.instant()
        val (cutoffAt, frozen) = ContestWindowPolicy.projectionCutoff(contest.freezeAt, contest.endAt, now, full)
        // Public reads serve public_frozen strictly during [freezeAt, endAt); outside that window
        // (including after endAt) they read the unfrozen staff_live projection.
        val scope = if (full || !frozen) "staff_live" else "public_frozen"
        val scoringMode = if (contest.scoring == "oi") "oi" else "acm"
        // A23: the public read no longer always asks for 500 rows and then slices in memory.
        // A paginated read asks only for the rows needed to rank and slice this page (bounded by
        // HARD_STANDING_CAP), so pages beyond row 500 are reachable; the unpaginated read keeps its
        // documented public window. `pageStart` is Long so a huge page cannot overflow into a
        // negative offset that would silently look like page 1.
        val pageStart: Long? = pagination?.let { (it.page - 1L) * it.limit }
        if (pageStart != null && pageStart >= HARD_STANDING_CAP) {
            throw ValidationError("PAGE_OUT_OF_RANGE")
        }
        val window = if (pagination == null || pageStart == null) {
            PUBLIC_STANDING_WINDOW
        } else {
            minOf(pageStart + pagination.limit + 1, HARD_STANDING_CAP.toLong()).toInt()
        }
        val standings = leaderboardApi.getStandings(domainId, contestId, scope, window, scoringMode)
        var previousKey: String? = null
        var previousRank = 0
        val allRows = standings.mapIndexed { index, standing ->
            val penaltyMinutes = standing.penaltySec / 60
            val rankKey = if (scoringMode == "oi") {
                "${standing.totalScore.stripTrailingZeros().toPlainString()}:${standing.solvedCount}:$penaltyMinutes"
            } else {
                "${standing.solvedCount}:$penaltyMinutes"
            }
            val rank = if (rankKey == previousKey) previousRank else index + 1
            previousKey = rankKey
            previousRank = rank
            val attempts = (standing.detail["attempts"] as? Number)?.toInt()
            val lastAcceptedAt = standing.lastAcAt?.let { formatIso(it) }
                ?: (standing.detail["lastAcceptedAt"] as? String)
            @Suppress("UNCHECKED_CAST")
            val problems = standing.detail["problems"] as? Map<String, Any?>
            ScoreboardRowDto(
                rank = rank,
                uid = standing.uid,
                solved = standing.solvedCount,
                solvedCount = standing.solvedCount,
                penaltyMinutes = penaltyMinutes,
                penaltySec = standing.penaltySec,
                totalScore = standing.totalScore,
                attempts = attempts,
                lastAcceptedAt = lastAcceptedAt,
                problems = problems,
            )
        }
        val total = leaderboardApi.contestStandingCount(domainId, contestId, scope)
            .takeIf { it > allRows.size.toLong() }
            ?.coerceAtMost(Int.MAX_VALUE.toLong())
            ?.toInt()
            ?: allRows.size
        val rows: List<ScoreboardRowDto>
        val page: Int?
        val limit: Int?
        val hasMore: Boolean?
        if (pagination == null) {
            rows = allRows
            page = null
            limit = null
            hasMore = null
        } else {
            val start = pageStart?.toInt() ?: 0
            rows = if (start >= allRows.size) emptyList() else allRows.drop(start).take(pagination.limit)
            page = pagination.page
            limit = pagination.limit
            // A23: compared against the true standing count, not the truncated row window.
            hasMore = start + rows.size < total
        }
        val freezeVersion = "fv1:$scope:$contestId:" + CryptoDigest.sha256Hex(
            listOf(
                scope,
                contestId.toString(),
                scoringMode,
                frozen.toString(),
                cutoffAt.toString(),
                contest.status,
                contest.startAt.toString(),
                contest.freezeAt?.toString() ?: "",
                contest.endAt.toString(),
                contest.updatedAt.toString(),
                allRows.joinToString(",") {
                    "${it.uid}:${it.solvedCount}:${it.penaltySec}:${it.totalScore}:${it.lastAcceptedAt ?: ""}"
                },
            ).joinToString("|"),
        )
        val response = ScoreboardResponse(
            contestId = contestId,
            scoring = scoringMode,
            generatedAt = formatIso(now),
            serverNow = formatIso(now),
            frozen = frozen,
            cutoffAt = formatIso(cutoffAt),
            participantCount = total,
            total = total,
            rows = rows,
            page = page,
            limit = limit,
            hasMore = hasMore,
            freezeVersion = freezeVersion,
            projection = ScoreboardProjectionDto(
                mode = scope,
                source = "leaderboard-contest-standings",
                replaySafe = true,
                // A13: exact finished-record count (a SQL COUNT, not a row scan) so the client can
                // state how many submissions the projection was recomputed from.
                authoritativeRecords = leaderboardApi.contestRecordCount(domainId, contestId)
                    .coerceAtMost(Int.MAX_VALUE.toLong())
                    .toInt(),
            ),
        )
        // Strong ETag excludes generatedAt and serverNow so unchanged reads return 304.
        val etagPayload = linkedMapOf<String, Any?>(
            "freezeVersion" to freezeVersion,
            "contestId" to contestId.toString(),
            "scoring" to scoringMode,
            "frozen" to frozen,
            "cutoffAt" to formatIso(cutoffAt),
            "participantCount" to total,
            "total" to total,
            "page" to page,
            "limit" to limit,
            "hasMore" to hasMore,
            "rows" to rows.map { row ->
                linkedMapOf<String, Any?>(
                    "rank" to row.rank,
                    "uid" to row.uid,
                    "solved" to row.solved,
                    "solvedCount" to row.solvedCount,
                    "penaltyMinutes" to row.penaltyMinutes,
                    "penaltySec" to row.penaltySec,
                    "totalScore" to row.totalScore,
                    "attempts" to row.attempts,
                    "lastAcceptedAt" to row.lastAcceptedAt,
                    "problems" to row.problems,
                )
            },
        )
        val etag = "\"" + CryptoDigest.sha256Hex(CanonicalJson.canonicalizeObject(etagPayload)) + "\""
        val cacheControl = if (full) "private, no-store" else "private, no-cache"
        return ScoreboardHttpResult(body = response, etag = etag, cacheControl = cacheControl)
    }

    @Transactional
    fun rebuildStandings(
        principal: Principal?,
        contestIdRaw: String,
        body: JsonNode?,
    ): RebuildStandingsResponse {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        requireEmptyObject(body)
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(p.domainId, contestId, p)
        if (!isManager(contest, p)) throw ForbiddenError("PERMISSION_DENIED")
        val now = clock.instant()
        val rebuilt = rebuildForContest(contest, now)
        appendAudit(
            p,
            "contest.scoreboard.rebuild",
            contestId.toString(),
            now,
            mapOf(
                "contestId" to contestId.toString(),
                "publicFrozenCount" to rebuilt.publicFrozenCount,
                "staffLiveCount" to rebuilt.staffLiveCount,
                "publicFrozenEpoch" to rebuilt.publicFrozenEpoch,
                "staffLiveEpoch" to rebuilt.staffLiveEpoch,
            ),
        )
        return rebuilt
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    fun rebuildStandingsIfExists(
        domainId: String,
        contestId: UUID,
        now: Instant = clock.instant(),
    ): RebuildStandingsResponse? {
        val contest = contestApi.findContest(domainId, contestId) ?: return null
        if (contest.status == "archived") return null
        return rebuildForContest(contest, now)
    }

    private fun rebuildForContest(contest: ContestRecord, now: Instant): RebuildStandingsResponse {
        val scoringMode = if (contest.scoring == "oi") "oi" else "acm"
        val request = ContestProjectionRequest(
            contestId = contest.id,
            startAt = contest.startAt,
            freezeAt = contest.freezeAt,
            endAt = contest.endAt,
            problemIds = contest.problemIds,
            penaltyMinutes = contest.penaltyMinutes,
            scoringMode = scoringMode,
        )
        val registrations = contestApi.listRegistrations(contest.domainId, contest.id)
            .map { ContestRegistrationEntry(uid = it.uid, joinedAt = it.joinedAt) }
        val records = leaderboardApi.listContestRecords(contest.domainId, contest.id)
            .map {
                ContestRecordEntry(
                    recordId = it.id,
                    uid = it.uid,
                    pid = it.pid,
                    verdict = it.verdict,
                    score = it.score,
                    createdAt = it.createdAt,
                )
            }
        val publicCutoff = contest.freezeAt ?: contest.endAt
        val staffCutoff = contest.endAt

        val publicRows = contestStandingsPort.project(request, registrations, records, publicCutoff)
            .map { row ->
                StandingWriteRow(
                    uid = row.uid,
                    solvedCount = row.solvedCount,
                    totalScore = row.totalScore,
                    penaltySec = row.penaltySec,
                    lastAcAt = row.lastAcAt,
                    detail = row.detail,
                )
            }
        val staffRows = contestStandingsPort.project(request, registrations, records, staffCutoff)
            .map { row ->
                StandingWriteRow(
                    uid = row.uid,
                    solvedCount = row.solvedCount,
                    totalScore = row.totalScore,
                    penaltySec = row.penaltySec,
                    lastAcAt = row.lastAcAt,
                    detail = row.detail,
                )
            }

        val publicEpoch = leaderboardApi.replaceStandingsScope(contest.domainId, contest.id, "public_frozen", publicRows, now)
        val staffEpoch = leaderboardApi.replaceStandingsScope(contest.domainId, contest.id, "staff_live", staffRows, now)
        return RebuildStandingsResponse(
            contestId = contest.id,
            publicFrozenCount = publicRows.size,
            staffLiveCount = staffRows.size,
            publicFrozenEpoch = publicEpoch,
            staffLiveEpoch = staffEpoch,
            rebuiltAt = formatIso(now),
        )
    }

    private fun requireEmptyObject(body: JsonNode?) {
        if (body == null || body.isNull) return
        val obj = requireObjectBody(body)
        if (obj.size() > 0) throw ValidationError("UNEXPECTED_FIELD")
    }

    private fun requireObjectBody(body: JsonNode?): ObjectNode {
        if (body == null || !body.isObject) throw ValidationError("INVALID_JSON")
        return body as ObjectNode
    }

    private fun requireVisibleContest(domainId: String, contestId: UUID, principal: Principal?): ContestRecord {
        val record = contestApi.findContest(domainId, contestId) ?: throw NotFoundError("CONTEST_NOT_FOUND")
        if (record.status == "archived") throw NotFoundError("CONTEST_NOT_FOUND")
        if (record.status == "draft" && (principal == null || !isManager(record, principal))) {
            throw NotFoundError("CONTEST_NOT_FOUND")
        }
        return record
    }

    private fun parsePagination(pageRaw: String?, limitRaw: String?): Pagination? {
        if (pageRaw == null && limitRaw == null) return null
        val page = if (pageRaw == null) 1 else parsePositiveInt(pageRaw, "PAGE")
        val limit = if (limitRaw == null) DEFAULT_PAGE_LIMIT else parsePositiveInt(limitRaw, "LIMIT")
        if (limit > MAX_PAGE_LIMIT) throw ValidationError("INVALID_LIMIT")
        return Pagination(page, limit)
    }

    private fun parsePositiveInt(raw: String, name: String): Int {
        if (!POSITIVE_INT_PATTERN.matches(raw)) throw ValidationError("INVALID_$name")
        return raw.toIntOrNull() ?: throw ValidationError("INVALID_$name")
    }

    private fun parseUuid(raw: String, errorCode: String): UUID {
        return try {
            UUID.fromString(raw)
        } catch (_: IllegalArgumentException) {
            throw ValidationError(errorCode)
        }
    }

    private fun appendAudit(
        principal: Principal,
        action: String,
        subject: String,
        now: Instant,
        metadata: Map<String, Any?>,
    ) {
        auditPort.append(
            AuditEntryCommand(
                domainId = principal.domainId,
                actorUid = principal.uid,
                actorRole = actorRole(principal),
                action = action,
                targetType = "contest",
                targetId = subject,
                metadata = metadata,
            ),
            now,
        )
    }

    private fun isManager(record: ContestRecord, principal: Principal): Boolean =
        principal.isOperationalStaff() ||
            (record.createdByUid == principal.uid &&
                (principal.hasRole("author") || principal.hasRole("publisher")))

    private fun actorRole(principal: Principal): String =
        ROLE_PRIORITY.firstOrNull { principal.hasRole(it) } ?: principal.roles.firstOrNull() ?: "unknown"

    private fun formatIso(instant: Instant): String = ISO_MILLIS.format(instant)

    private data class Pagination(val page: Int, val limit: Int)

    companion object {
        private const val DEFAULT_DOMAIN = "default"
        private const val DEFAULT_PAGE_LIMIT = 100
        private const val MAX_PAGE_LIMIT = 100
        /** Rows served by an unpaginated public scoreboard read. */
        private const val PUBLIC_STANDING_WINDOW = 500
        /**
         * A23: hard ceiling on how many standings rows a single response will materialize. A
         * paginated read past this offset is refused (`PAGE_OUT_OF_RANGE`) rather than answering
         * with a silently truncated board.
         */
        private const val HARD_STANDING_CAP = 5000L
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]{0,8}$")
        private val ROLE_PRIORITY = listOf("admin", "staff", "publisher", "author", "judge", "learner")
        private val ISO_MILLIS: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    }
}

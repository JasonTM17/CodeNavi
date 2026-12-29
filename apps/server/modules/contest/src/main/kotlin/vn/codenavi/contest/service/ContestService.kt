package vn.codenavi.contest.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestClarification
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.contest.api.CreateContestCommand
import vn.codenavi.contest.domain.ContestWindowPolicy
import vn.codenavi.contest.dto.ArchiveContestResponse
import vn.codenavi.contest.dto.ClarificationDto
import vn.codenavi.contest.dto.ClarificationListResponse
import vn.codenavi.contest.dto.ContestInput
import vn.codenavi.contest.dto.ContestListResponse
import vn.codenavi.contest.dto.ContestResponse
import vn.codenavi.contest.dto.RebuildStandingsResponse
import vn.codenavi.contest.dto.RegisterResponse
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
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.nio.charset.StandardCharsets
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID

/**
 * Contest use cases: validated creation, visible listing, single-Clock detail projection,
 * idempotent registration, scoped scoreboard reads and the clarification channel.
 */
@Service
class ContestService(
    private val contestApi: ContestApi,
    private val leaderboardApi: LeaderboardApi,
    private val contestStandingsPort: ContestStandingsPort,
    private val auditPort: AuditPort,
    private val clock: Clock,
) {
    fun listContests(principal: Principal?, pageRaw: String?, limitRaw: String?): ContestListResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val pagination = parsePagination(pageRaw, limitRaw)
        val now = clock.instant()
        val total = contestApi.countContests(domainId)
        val records = if (pagination == null) {
            contestApi.listContests(domainId)
        } else {
            val offset = (pagination.page - 1) * pagination.limit
            if (offset >= total) emptyList() else contestApi.listContestsPage(domainId, offset, pagination.limit)
        }
        val counts = contestApi.countRegistrationsByContestIds(domainId, records.map { it.id })
        val registeredIds = principal?.let { contestApi.listRegisteredContestIds(domainId, it.uid) } ?: emptySet()
        val items = records.map { record ->
            toContestResponse(
                record = record,
                principal = principal,
                participantCount = counts[record.id] ?: 0,
                registered = record.id in registeredIds,
                now = now,
            )
        }
        if (pagination == null) {
            return ContestListResponse(items = items, total = total)
        }
        val start = (pagination.page - 1) * pagination.limit
        return ContestListResponse(
            items = items,
            total = total,
            page = pagination.page,
            limit = pagination.limit,
            hasMore = start + items.size < total,
        )
    }

    fun createContest(principal: Principal?, body: JsonNode?): ContestResponse {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!canPublish(p)) throw ForbiddenError("PERMISSION_DENIED")
        val input = parseContestInput(body)
        val now = clock.instant()
        val contestId = contestApi.createContestWithRules(
            CreateContestCommand(
                domainId = p.domainId,
                title = input.title,
                description = input.description,
                problemIds = input.problemIds,
                startAt = input.startAt,
                freezeAt = input.freezeAt,
                endAt = input.endAt,
                penaltyMinutes = input.penaltyMinutes,
                createdByUid = p.uid,
                now = now,
                scoring = input.scoring,
            ),
        )
        appendAudit(p, "contest.create", contestId.toString(), now, mapOf("contestId" to contestId.toString()))
        val record = contestApi.findContest(p.domainId, contestId)
            ?: throw IllegalStateException("Created contest $contestId could not be reloaded")
        return toContestResponse(
            record = record,
            principal = p,
            participantCount = 0,
            registered = false,
            now = now,
        )
    }

    fun getContest(principal: Principal?, contestIdRaw: String): ContestResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val record = requireVisibleContest(domainId, contestId, principal)
        val now = clock.instant()
        val participantCount = contestApi.countRegistrations(domainId, contestId)
        val registered = principal != null && contestApi.findRegistration(domainId, contestId, principal.uid) != null
        return toContestResponse(record, principal, participantCount, registered, now)
    }

    fun register(principal: Principal?, contestIdRaw: String, body: JsonNode?): RegisterResponse {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        requireEmptyObject(body)
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(p.domainId, contestId, p)
        val now = clock.instant()
        if (ContestWindowPolicy.state(contest.status, contest.startAt, contest.endAt, now) == "ended") {
            throw ConflictError("CONTEST_ENDED")
        }
        contestApi.register(p.domainId, contestId, p.uid, now)
        val joinedAt = contestApi.findRegistration(p.domainId, contestId, p.uid) ?: now
        val count = contestApi.countRegistrations(p.domainId, contestId)
        return RegisterResponse(
            contestId = contestId,
            registered = true,
            joinedAt = formatIso(joinedAt),
            participantCount = count,
            serverNow = formatIso(now),
        )
    }

    fun archive(principal: Principal?, contestIdRaw: String, body: JsonNode?): ArchiveContestResponse {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        requireEmptyObject(body)
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(p.domainId, contestId, p)
        val allowed = isManager(contest, p) && (canPublish(p) || isStaff(p))
        if (!allowed) throw ForbiddenError("PERMISSION_DENIED")
        val now = clock.instant()
        if (!contestApi.archiveContest(p.domainId, contestId, now)) throw NotFoundError("CONTEST_NOT_FOUND")
        appendAudit(p, "contest.archive", contestId.toString(), now, mapOf("contestId" to contestId.toString()))
        return ArchiveContestResponse(contestId = contestId, status = "archived")
    }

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
        val standings = leaderboardApi.getStandings(domainId, contestId, scope, MAX_STANDINGS_ROWS, scoringMode)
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
        val total = allRows.size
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
            val start = (pagination.page - 1) * pagination.limit
            rows = if (start >= allRows.size) emptyList() else allRows.drop(start).take(pagination.limit)
            page = pagination.page
            limit = pagination.limit
            hasMore = start + rows.size < allRows.size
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

    fun listClarifications(principal: Principal?, contestIdRaw: String): ClarificationListResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(domainId, contestId, principal)
        val now = clock.instant()
        val manager = principal != null && isManager(contest, principal)
        val running = ContestWindowPolicy.state(contest.status, contest.startAt, contest.endAt, now) == "running"
        val registered = principal != null && contestApi.findRegistration(domainId, contestId, principal.uid) != null
        val items = contestApi.listClarifications(domainId, contestId)
            .filter { clarification ->
                manager || clarification.visibility == "public" ||
                    (principal != null && clarification.uid == principal.uid)
            }
            .map { toClarificationDto(it) }
        return ClarificationListResponse(
            items = items,
            canManage = manager,
            canAsk = principal != null && running && (registered || manager),
        )
    }

    fun createClarification(principal: Principal?, contestIdRaw: String, body: JsonNode?): ClarificationDto {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        val obj = requireObjectBody(body)
        rejectUnexpectedFields(obj, setOf("body", "kind"))
        val text = parseBoundedText(obj.get("body"), "INVALID_CLARIFICATION_BODY")
        val kind = parseClarificationKind(obj)
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(p.domainId, contestId, p)
        val manager = isManager(contest, p)
        if (kind == "announcement" && !manager) throw ForbiddenError("PERMISSION_DENIED")
        val now = clock.instant()
        if (kind == "question") {
            if (ContestWindowPolicy.state(contest.status, contest.startAt, contest.endAt, now) != "running") {
                throw ConflictError("CONTEST_NOT_RUNNING")
            }
            if (!manager && contestApi.findRegistration(p.domainId, contestId, p.uid) == null) {
                throw ForbiddenError("PERMISSION_DENIED")
            }
        }
        val visibility = if (kind == "announcement") "public" else "private"
        val created = contestApi.createClarification(p.domainId, contestId, p.uid, visibility, text, now)
        appendAudit(
            p,
            "contest.clarification.$kind",
            contestId.toString(),
            now,
            mapOf("contestId" to contestId.toString(), "clarificationId" to created.id.toString()),
        )
        return toClarificationDto(created)
    }

    fun answerClarification(
        principal: Principal?,
        contestIdRaw: String,
        clarificationIdRaw: String,
        body: JsonNode?,
    ): ClarificationDto {
        val p = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        val obj = requireObjectBody(body)
        rejectUnexpectedFields(obj, setOf("answer"))
        val answer = parseBoundedText(obj.get("answer"), "INVALID_CLARIFICATION_ANSWER")
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val clarificationId = parseUuid(clarificationIdRaw, "INVALID_CLARIFICATION_ID")
        val contest = requireVisibleContest(p.domainId, contestId, p)
        if (!isManager(contest, p)) throw ForbiddenError("PERMISSION_DENIED")
        val existing = contestApi.findClarification(p.domainId, contestId, clarificationId)
            ?: throw NotFoundError("CLARIFICATION_NOT_FOUND")
        if (existing.visibility == "public") throw NotFoundError("CLARIFICATION_NOT_FOUND")
        if (existing.answer != null) {
            if (existing.answer == answer) return toClarificationDto(existing)
            throw ConflictError("CLARIFICATION_ALREADY_ANSWERED")
        }
        val now = clock.instant()
        val updated = contestApi.answerClarification(p.domainId, contestId, clarificationId, answer, now)
            ?: throw ConflictError("CLARIFICATION_ALREADY_ANSWERED")
        appendAudit(
            p,
            "contest.clarification.answer",
            contestId.toString(),
            now,
            mapOf("contestId" to contestId.toString(), "clarificationId" to clarificationId.toString()),
        )
        return toClarificationDto(updated)
    }

    private fun requireVisibleContest(domainId: String, contestId: UUID, principal: Principal?): ContestRecord {
        val record = contestApi.findContest(domainId, contestId) ?: throw NotFoundError("CONTEST_NOT_FOUND")
        if (record.status == "archived") throw NotFoundError("CONTEST_NOT_FOUND")
        if (record.status == "draft" && (principal == null || !isManager(record, principal))) {
            throw NotFoundError("CONTEST_NOT_FOUND")
        }
        return record
    }

    private fun parseContestInput(body: JsonNode?): ContestInput {
        val obj = requireObjectBody(body)
        rejectUnexpectedFields(obj, CONTEST_CREATE_FIELDS)

        val titleNode = obj.get("title")
        if (titleNode == null || !titleNode.isTextual) throw ValidationError("INVALID_CONTEST_TITLE")
        val title = titleNode.asText().trim()
        if (title.isEmpty() || utf8Length(title) > 200) throw ValidationError("INVALID_CONTEST_TITLE")

        val descriptionNode = obj.get("description")
        val description = when {
            descriptionNode == null || descriptionNode.isNull -> ""
            !descriptionNode.isTextual -> throw ValidationError("INVALID_CONTEST_DESCRIPTION")
            descriptionNode.asText().isEmpty() -> ""
            else -> {
                val text = descriptionNode.asText()
                if (utf8Length(text) > 8192) throw ValidationError("INVALID_CONTEST_DESCRIPTION")
                text
            }
        }

        val problemsNode = obj.get("problemIds")
        if (problemsNode == null || !problemsNode.isArray || problemsNode.size() !in 1..MAX_CONTEST_PROBLEMS) {
            throw ValidationError("INVALID_CONTEST_PROBLEMS")
        }
        val problemIds = mutableListOf<Int>()
        for (item in problemsNode) {
            if (!item.isIntegralNumber || !item.canConvertToInt()) throw ValidationError("INVALID_CONTEST_PROBLEMS")
            val value = item.asInt()
            if (value < 1 || value > 1_000_000) throw ValidationError("INVALID_CONTEST_PROBLEMS")
            problemIds.add(value)
        }
        if (problemIds.distinct().size != problemIds.size) throw ValidationError("DUPLICATE_CONTEST_PROBLEM")

        val startAt = parseContestInstant(obj.get("startAt"), "START_AT")
        val endAt = parseContestInstant(obj.get("endAt"), "END_AT")
        val durationMs = endAt.toEpochMilli() - startAt.toEpochMilli()
        if (durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) {
            throw ValidationError("INVALID_CONTEST_WINDOW")
        }
        val freezeNode = obj.get("freezeAt")
        val freezeAt = if (freezeNode == null || freezeNode.isNull) null else parseContestInstant(freezeNode, "FREEZE_AT")
        ContestWindowPolicy.validationError(startAt, freezeAt, endAt)?.let { code ->
            throw ValidationError(code)
        }

        val penaltyNode = obj.get("penaltyMinutes")
        val penaltyMinutes = when {
            penaltyNode == null -> 20
            !penaltyNode.isIntegralNumber || !penaltyNode.canConvertToInt() -> throw ValidationError("INVALID_CONTEST_PENALTY")
            penaltyNode.asInt() !in 0..120 -> throw ValidationError("INVALID_CONTEST_PENALTY")
            else -> penaltyNode.asInt()
        }

        val scoringNode = obj.get("scoring")
        val scoring = when {
            scoringNode == null || scoringNode.isNull -> "acm"
            !scoringNode.isTextual -> throw ValidationError("INVALID_CONTEST_SCORING")
            scoringNode.asText().lowercase() in SCORING_MODES -> scoringNode.asText().lowercase()
            else -> throw ValidationError("INVALID_CONTEST_SCORING")
        }

        return ContestInput(
            title = title,
            description = description,
            problemIds = problemIds,
            startAt = startAt,
            freezeAt = freezeAt,
            endAt = endAt,
            penaltyMinutes = penaltyMinutes,
            scoring = scoring,
        )
    }

    private fun parseContestInstant(node: JsonNode?, field: String): Instant {
        if (node == null || !node.isTextual) throw ValidationError("INVALID_CONTEST_$field")
        val raw = node.asText()
        if (!ISO_UTC_PATTERN.matches(raw)) throw ValidationError("INVALID_CONTEST_$field")
        val parsed = try {
            Instant.parse(raw)
        } catch (_: Exception) {
            throw ValidationError("INVALID_CONTEST_$field")
        }
        val millis = parsed.toEpochMilli()
        val seconds = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss").withZone(ZoneOffset.UTC).format(parsed)
        val canonicalWithMillis = "$seconds.${(Math.floorMod(millis, 1000L)).toString().padStart(3, '0')}Z"
        val canonicalWholeSecond = if (Math.floorMod(millis, 1000L) == 0L) "${seconds}Z" else null
        if (raw != canonicalWithMillis && raw != canonicalWholeSecond) {
            throw ValidationError("INVALID_CONTEST_$field")
        }
        return parsed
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

    private fun requireObjectBody(body: JsonNode?): ObjectNode {
        if (body == null || !body.isObject) throw ValidationError("INVALID_JSON")
        return body as ObjectNode
    }

    private fun requireEmptyObject(body: JsonNode?) {
        if (body == null || body.isNull) return
        val obj = requireObjectBody(body)
        if (obj.size() > 0) throw ValidationError("UNEXPECTED_FIELD")
    }

    private fun rejectUnexpectedFields(obj: ObjectNode, allowed: Set<String>) {
        val names = obj.fieldNames().asSequence().toList()
        if (names.any { it !in allowed }) throw ValidationError("UNEXPECTED_FIELD")
    }

    private fun parseBoundedText(node: JsonNode?, errorCode: String): String {
        if (node == null || !node.isTextual) throw ValidationError(errorCode)
        val text = node.asText().trim()
        if (text.isEmpty() || utf8Length(text) > 2000) throw ValidationError(errorCode)
        return text
    }

    private fun parseClarificationKind(obj: ObjectNode): String {
        if (!obj.has("kind")) return "question"
        val node = obj.get("kind")
        if (!node.isTextual || node.asText() !in CLARIFICATION_KINDS) throw ValidationError("INVALID_CLARIFICATION_KIND")
        return node.asText()
    }

    private fun toContestResponse(
        record: ContestRecord,
        principal: Principal?,
        participantCount: Int,
        registered: Boolean,
        now: Instant,
    ): ContestResponse = ContestResponse(
        contestId = record.id,
        slug = record.slug,
        title = record.title,
        description = record.description,
        problemIds = record.problemIds,
        startAt = formatIso(record.startAt),
        endAt = formatIso(record.endAt),
        freezeAt = record.freezeAt?.let { formatIso(it) },
        penaltyMinutes = record.penaltyMinutes,
        scoring = record.scoring,
        status = record.status,
        state = ContestWindowPolicy.state(record.status, record.startAt, record.endAt, now),
        phase = ContestWindowPolicy.phaseName(record.startAt, record.freezeAt, record.endAt, now),
        serverNow = formatIso(now),
        participantCount = participantCount,
        registered = registered,
        canManage = principal != null && isManager(record, principal),
        createdAt = record.createdAt,
    )

    private fun toClarificationDto(row: ContestClarification): ClarificationDto = ClarificationDto(
        id = row.id,
        contestId = row.contestId,
        uid = row.uid,
        kind = if (row.visibility == "public") "announcement" else "question",
        body = row.question,
        visibility = row.visibility,
        answer = row.answer,
        createdAt = formatIso(row.createdAt),
        answeredAt = row.answeredAt?.let { formatIso(it) },
    )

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
        isStaff(principal) || record.createdByUid == principal.uid

    private fun isStaff(principal: Principal): Boolean =
        principal.hasRole("admin") || principal.hasRole("staff") || principal.hasRole("judge")

    private fun canPublish(principal: Principal): Boolean =
        isStaff(principal) || principal.hasRole("author") || principal.hasRole("publisher")

    private fun actorRole(principal: Principal): String =
        ROLE_PRIORITY.firstOrNull { principal.hasRole(it) } ?: principal.roles.firstOrNull() ?: "unknown"

    private fun utf8Length(value: String): Int = value.toByteArray(StandardCharsets.UTF_8).size

    private fun formatIso(instant: Instant): String = ISO_MILLIS.format(instant)

    private data class Pagination(val page: Int, val limit: Int)

    companion object {
        private const val DEFAULT_DOMAIN = "default"
        private const val MAX_CONTEST_PROBLEMS = 32
        private const val MIN_DURATION_MS = 5L * 60 * 1000
        private const val MAX_DURATION_MS = 30L * 24 * 60 * 60 * 1000
        private const val DEFAULT_PAGE_LIMIT = 100
        private const val MAX_PAGE_LIMIT = 100
        private const val MAX_STANDINGS_ROWS = 500
        private val CONTEST_CREATE_FIELDS = setOf(
            "title", "description", "problemIds", "startAt", "endAt", "freezeAt", "penaltyMinutes", "scoring",
        )
        private val SCORING_MODES = setOf("acm", "oi")
        private val CLARIFICATION_KINDS = setOf("question", "announcement")
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]{0,8}$")
        private val ISO_UTC_PATTERN = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$")
        private val ROLE_PRIORITY = listOf("admin", "staff", "publisher", "author", "judge", "learner")
        private val ISO_MILLIS: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    }
}

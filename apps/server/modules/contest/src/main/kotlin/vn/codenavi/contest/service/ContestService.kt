package vn.codenavi.contest.service

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.springframework.stereotype.Service
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.catalog.api.ProblemReadPort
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
import vn.codenavi.contest.dto.ContestProblemDto
import vn.codenavi.contest.dto.ContestResponse
import vn.codenavi.contest.dto.RebuildStandingsResponse
import vn.codenavi.contest.dto.RegisterResponse
import vn.codenavi.contest.dto.ScoreboardHttpResult
import vn.codenavi.contest.dto.ScoreboardResponse
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.leaderboard.api.ContestStandingsPort
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.math.BigDecimal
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
    private val scoreboardService: ContestScoreboardService,
    // A13: optional ports so existing manual constructions (tests) keep compiling; Spring injects
    // both beans in production. Contest list/detail stays fully functional without them.
    private val problemReadPort: ProblemReadPort? = null,
    private val identityApi: IdentityApi? = null,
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
        val response = toContestResponse(record, principal, participantCount, registered, now)
        // A13: only the single-contest read hydrates titles/availability; list responses stay
        // on `problemIds` so a page of contests never triggers a fan-out of catalog lookups.
        // C19: upcoming problems stay hidden until the contest starts for non-managers.
        return response.copy(
            problems = if (response.problemIds.isEmpty()) emptyList() else hydrateProblems(domainId, response.problemIds),
        )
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
        val inserted = contestApi.register(p.domainId, contestId, p.uid, now)
        if (inserted) {
            // C19: a registered contestant with zero submissions must still appear on the board.
            for (scope in listOf("public_frozen", "staff_live")) {
                leaderboardApi.upsertStanding(
                    domainId = p.domainId,
                    contestId = contestId,
                    viewScope = scope,
                    uid = p.uid,
                    solvedCount = 0,
                    totalScore = BigDecimal.ZERO,
                    penaltySec = 0L,
                    lastAcAt = null,
                    epoch = 1L,
                    now = now,
                )
            }
        }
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
        val allowed = isManager(contest, p) && (canPublish(p) || p.isOperationalStaff())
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
    ): ScoreboardResponse = scoreboardService.scoreboard(principal, contestIdRaw, fullRaw, pageRaw, limitRaw)

    fun scoreboardResult(
        principal: Principal?,
        contestIdRaw: String,
        fullRaw: String?,
        pageRaw: String?,
        limitRaw: String?,
    ): ScoreboardHttpResult = scoreboardService.scoreboardResult(principal, contestIdRaw, fullRaw, pageRaw, limitRaw)

    // No @Transactional here: the owning beans are ContestScoreboardService methods, so the proxy
    // (including Propagation.REQUIRES_NEW) is always crossed for real (RT-DEEP-06).
    fun rebuildStandings(
        principal: Principal?,
        contestIdRaw: String,
        body: JsonNode?,
    ): RebuildStandingsResponse = scoreboardService.rebuildStandings(principal, contestIdRaw, body)

    fun rebuildStandingsIfExists(
        domainId: String,
        contestId: UUID,
        now: Instant = clock.instant(),
    ): RebuildStandingsResponse? = scoreboardService.rebuildStandingsIfExists(domainId, contestId, now)

    fun listClarifications(principal: Principal?, contestIdRaw: String): ClarificationListResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val contestId = parseUuid(contestIdRaw, "INVALID_CONTEST_ID")
        val contest = requireVisibleContest(domainId, contestId, principal)
        val now = clock.instant()
        val manager = principal != null && isManager(contest, principal)
        val running = ContestWindowPolicy.state(contest.status, contest.startAt, contest.endAt, now) == "running"
        val registered = principal != null && contestApi.findRegistration(domainId, contestId, principal.uid) != null
        val visible = contestApi.listClarifications(domainId, contestId)
            .filter { clarification ->
                manager || clarification.visibility == "public" ||
                    (principal != null && clarification.uid == principal.uid)
            }
        // A13: one batch identity lookup for all answering staff instead of one per clarification.
        val answeredByUids = visible.mapNotNull { it.answeredByUid }.distinct()
        val answeredByName = if (answeredByUids.isEmpty()) {
            emptyMap()
        } else {
            identityApi?.findDisplayNamesByUids(domainId, answeredByUids) ?: emptyMap()
        }
        val items = visible.map { toClarificationDto(it, answeredByName) }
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
        val updated = contestApi.answerClarification(p.domainId, contestId, clarificationId, answer, now, p.uid)
            ?: throw ConflictError("CLARIFICATION_ALREADY_ANSWERED")
        appendAudit(
            p,
            "contest.clarification.answer",
            contestId.toString(),
            now,
            mapOf("contestId" to contestId.toString(), "clarificationId" to clarificationId.toString()),
        )
        return toClarificationDto(
            updated,
            updated.answeredByUid?.let { uid ->
                identityApi?.findDisplayNamesByUids(p.domainId, listOf(uid)) ?: emptyMap()
            } ?: emptyMap(),
        )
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
    ): ContestResponse {
        val state = ContestWindowPolicy.state(record.status, record.startAt, record.endAt, now)
        val canManage = principal != null && isManager(record, principal)
        return ContestResponse(
            contestId = record.id,
            slug = record.slug,
            title = record.title,
            description = record.description,
            // C19: upcoming contests hide the problem list from non-managers.
            problemIds = if (state == "upcoming" && !canManage) emptyList() else record.problemIds,
            startAt = formatIso(record.startAt),
            endAt = formatIso(record.endAt),
            freezeAt = record.freezeAt?.let { formatIso(it) },
            penaltyMinutes = record.penaltyMinutes,
            scoring = record.scoring,
            status = record.status,
            state = state,
            phase = ContestWindowPolicy.phaseName(record.startAt, record.freezeAt, record.endAt, now),
            serverNow = formatIso(now),
            participantCount = participantCount,
            registered = registered,
            canManage = canManage,
            createdAt = record.createdAt,
        )
    }

    private fun toClarificationDto(
        row: ContestClarification,
        answeredByName: Map<Long, String> = emptyMap(),
    ): ClarificationDto = ClarificationDto(
        id = row.id,
        contestId = row.contestId,
        uid = row.uid,
        kind = if (row.visibility == "public") "announcement" else "question",
        body = row.question,
        visibility = row.visibility,
        answer = row.answer,
        createdAt = formatIso(row.createdAt),
        answeredAt = row.answeredAt?.let { formatIso(it) },
        // A13: always printable (name, else the raw staff uid) so the client never shows `undefined`.
        answeredBy = row.answeredByUid?.let { uid -> answeredByName[uid]?.takeIf { it.isNotBlank() } ?: uid.toString() },
        answeredByUid = row.answeredByUid,
    )

    /**
     * A13: hydrate `{problemId,title,available}` for a single contest. Unpublished problems stay
     * `available=false` with a stable fallback title so the UI can still list them.
     */
    private fun hydrateProblems(domainId: String, problemIds: List<Int>): List<ContestProblemDto> = problemIds.map { pid ->
        val published = problemReadPort?.findPublishedByDocId(domainId, pid)
        ContestProblemDto(
            problemId = pid,
            title = published?.title?.takeIf { it.isNotBlank() } ?: "Problem $pid",
            available = published != null,
        )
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

    /**
     * C19: manager access follows the principal's *current* roles, not the historical creator
     * column: operational staff manage any contest; a creator keeps manager rights only while
     * they still hold a publish role (a demoted author loses them).
     */
    private fun isManager(record: ContestRecord, principal: Principal): Boolean =
        principal.isOperationalStaff() ||
            (record.createdByUid == principal.uid && canPublish(principal))

    private fun canPublish(principal: Principal): Boolean =
        principal.isOperationalStaff() || principal.hasRole("author") || principal.hasRole("publisher")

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

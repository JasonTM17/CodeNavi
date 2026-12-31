package vn.codenavi.game.service

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.beans.factory.ObjectProvider
import org.springframework.stereotype.Service
import vn.codenavi.catalog.api.ProblemCard
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.api.GameHintRow
import vn.codenavi.game.api.RebuiltProgression
import vn.codenavi.game.api.TutorProgressionContext
import vn.codenavi.game.domain.CampaignLevel
import vn.codenavi.game.domain.CampaignManifest
import vn.codenavi.game.domain.CampaignProgression
import vn.codenavi.game.domain.CampaignWorld
import vn.codenavi.game.dto.GameBadgeDto
import vn.codenavi.game.dto.GameHintRequest
import vn.codenavi.game.dto.GameHintResponse
import vn.codenavi.game.dto.GameLevelDto
import vn.codenavi.game.dto.GameMapPositionDto
import vn.codenavi.game.dto.GameMapResponse
import vn.codenavi.game.dto.GameProfileResponse
import vn.codenavi.game.dto.GameQuotaDto
import vn.codenavi.game.dto.GameRankProgressDto
import vn.codenavi.game.dto.GameRunRequest
import vn.codenavi.game.dto.GameRunResponse
import vn.codenavi.game.dto.GameWeekWindowDto
import vn.codenavi.game.dto.GameWeeklyEntryDto
import vn.codenavi.game.dto.GameWeeklyResponse
import vn.codenavi.game.dto.GameWorldDto
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.platform.domain.VietnamTime
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.GameRecordReadPort
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionDispatch
import vn.codenavi.submission.api.SubmissionRuntimePolicy
import java.time.Clock
import java.util.UUID

/**
 * Game use cases over PostgreSQL 17: campaign profile/map/weekly projections, budgeted run
 * admission (reserve -> admit -> dispatch -> commit, with compensation on failure) and tiered hints.
 */
@Service
class GameService(
    private val gameApi: GameApi,
    private val problemReadPort: ProblemReadPort,
    private val submissionApi: SubmissionApi,
    private val gameRecordReadPort: GameRecordReadPort,
    private val identityApi: IdentityApi,
    private val leaderboardApi: LeaderboardApi,
    private val dispatch: ObjectProvider<SubmissionDispatch>,
    private val manifestProvider: CampaignManifestProvider,
    private val objectMapper: ObjectMapper,
    private val clock: Clock,
) {
    /** A23: bounded, short-lived per-domain snapshot of the catalog-derived campaign. */
    private val manifestCache = ManifestSnapshotCache<CampaignManifest>(
        ttlSeconds = MANIFEST_CACHE_TTL_SECONDS,
        maxEntries = MAX_MANIFEST_CACHE_ENTRIES,
        clock = { clock.instant() },
    )
    fun profile(principal: Principal): GameProfileResponse {
        val domainId = principal.domainId
        val now = clock.instant()
        val manifest = manifestFor(domainId)
        val snapshot = snapshotFor(domainId, principal.uid, manifest)
        val rebuilt = rebuildProgression(domainId, principal.uid, manifest)
        val totalStars = rebuilt.totalStars
        val rank = CampaignProgression.titleRankOf(totalStars)
        val progress = CampaignProgression.rankProgressOf(totalStars)
        val runsUsed = gameApi.countRunsOnDay(domainId, principal.uid, VietnamTime.dayKeyOf(now))
        return GameProfileResponse(
            signedIn = true,
            uid = principal.uid,
            totalStars = totalStars,
            starsByPillar = rebuilt.starsByPillar,
            clearedByPillar = rebuilt.clearedByPillar.mapValues { (_, pids) -> pids.sorted() },
            rank = rank.id,
            rankProgress = GameRankProgressDto(
                rankId = progress.rankId,
                currentMinStars = progress.currentMinStars,
                nextRankId = progress.nextRankId,
                nextRankMinStars = progress.nextRankMinStars,
                starsToNextRank = progress.starsToNextRank,
            ),
            position = toPositionDto(CampaignProgression.mapPosition(manifest, snapshot.clearedLevels)),
            weekKey = CampaignProgression.weekKeyOf(now),
            badges = CampaignProgression.badgesOf(manifest, snapshot.totals, snapshot.effectiveByLevel).map {
                GameBadgeDto(kind = it.kind, worldId = it.worldId, topic = it.topic, tier = it.tier)
            },
            runsUsed = runsUsed,
            runLimit = CampaignProgression.dailyRunQuotaOf(manifest),
            worlds = worldDtos(manifest, snapshot),
        )
    }

    fun map(principal: Principal?): GameMapResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val manifest = manifestFor(domainId)
        val snapshot = if (principal != null) {
            snapshotFor(domainId, principal.uid, manifest)
        } else {
            emptySnapshot(manifest)
        }
        val totalStars = snapshot.effectiveByLevel.values.sum()
        return GameMapResponse(
            rank = CampaignProgression.titleRankOf(totalStars).id,
            totalStars = totalStars,
            position = toPositionDto(CampaignProgression.mapPosition(manifest, snapshot.clearedLevels)),
            worlds = worldDtos(manifest, snapshot),
            levels = manifest.levels.map { level -> toLevelDto(level, snapshot) },
        )
    }

    fun weekly(principal: Principal?): GameWeeklyResponse {
        val domainId = principal?.domainId ?: DEFAULT_DOMAIN
        val now = clock.instant()
        val manifest = manifestFor(domainId)
        val window = VietnamTime.isoWeekWindowOf(now)
        val weekKey = CampaignProgression.weekKeyOf(now)
        val cap = CampaignProgression.solutionHintStarCapOf(manifest)
        val rawRows = gameRecordReadPort.weeklyBestStars(domainId, window.weekStartUtc, window.weekEndUtc)
        val hintsByUid = gameApi.findSolutionHintLevelIdsBatch(domainId, rawRows.map { it.uid }.distinct())
        val rows = rawRows.groupBy { it.uid }.flatMap { (uid, userRows) ->
            val solutionHints = hintsByUid[uid].orEmpty()
            userRows.map { row ->
                val cappedStars = if (row.pid.toString() in solutionHints || "lvl-${row.pid}" in solutionHints) {
                    CampaignProgression.effectiveStars(cap, row.bestStars, solutionUnlocked = true)
                } else {
                    row.bestStars.coerceIn(0, 3)
                }
                CampaignProgression.WeeklyBestInput(uid = row.uid, pid = row.pid, stars = cappedStars)
            }
        }
        val board = CampaignProgression.weeklyBoardOf(
            manifest = manifest,
            rows = rows,
            weekKey = weekKey,
            limit = WEEKLY_BOARD_LIMIT,
            viewerUid = principal?.uid,
        )
        val uids = (board.entries.map { it.uid } + listOfNotNull(board.viewer?.uid)).distinct()
        val names = resolveDisplayNames(domainId, uids)
        fun decorate(entry: CampaignProgression.WeeklyEntry): GameWeeklyEntryDto = GameWeeklyEntryDto(
            uid = entry.uid,
            displayName = names[entry.uid]?.takeIf { it.isNotBlank() },
            points = entry.points,
            clearedLevels = entry.clearedLevels,
            bossClears = entry.bossClears,
            rank = entry.rank,
            isMe = principal != null && entry.uid == principal.uid,
        )
        return GameWeeklyResponse(
            weekKey = board.weekKey,
            window = GameWeekWindowDto(start = window.weekStartUtc, end = window.weekEndUtc),
            totalPlayers = board.totalPlayers,
            entries = board.entries.map(::decorate),
            viewer = board.viewer?.let(::decorate),
        )
    }

    fun reserveRun(principal: Principal, body: GameRunRequest): GameRunResponse {
        requireSubmitPermission(principal)
        val now = clock.instant()
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val levelId = resolveLevelId(body.levelId, body.problemId)
        val topology = body.topology ?: throw ValidationError("INVALID_TOPOLOGY")
        if (topology.isEmpty() || topology.length > MAX_TOPOLOGY_CHARS) throw ValidationError("INVALID_TOPOLOGY")
        // C07: derive the budget key server-side and reject any mismatched client digest.
        val designDigest = topologyDigest(topology)
        body.designDigest?.let { declared ->
            if (!DIGEST_REGEX.matches(declared)) throw ValidationError("INVALID_DESIGN_DIGEST")
            if (declared != designDigest) throw ValidationError("DESIGN_DIGEST_MISMATCH")
        }
        val sourceCode = topology
        val domainId = principal.domainId
        val manifest = manifestFor(domainId)
        val levelKey = levelId.toString()
        val manifestLevel = manifest.levels.firstOrNull { it.levelId == levelKey }
        if (manifest.levels.isNotEmpty() && manifestLevel == null) throw NotFoundError("LEVEL_NOT_FOUND")
        if (manifestLevel != null && manifestLevel.worldId !in snapshotFor(domainId, principal.uid, manifest).unlocked) {
            throw ForbiddenError("WORLD_LOCKED")
        }
        val problem = problemReadPort.findPublishedByDocId(domainId, levelId) ?: throw NotFoundError("PROBLEM_NOT_FOUND")
        val activeRevision = problem.activeRevisionId ?: throw NotFoundError("PROBLEM_NOT_PUBLISHED")
        val revisionText = body.revisionId ?: activeRevision.toString()
        if (!IDENTIFIER_REGEX.matches(revisionText)) throw ValidationError("INVALID_STRING")
        val revisionId = runCatching { UUID.fromString(revisionText) }.getOrNull()
            ?: throw ConflictError("REVISION_CHANGED")
        if (revisionId != activeRevision) throw ConflictError("REVISION_CHANGED")
        val runtimeId = body.runtimeId ?: if (problem.mode == "system_design") "sysdesign_sim" else throw ValidationError("UNKNOWN_RUNTIME")
        if (runtimeId !in SubmissionRuntimePolicy.KNOWN_RUNTIMES) throw ValidationError("UNKNOWN_RUNTIME")
        if (!SubmissionRuntimePolicy.isAllowed(problem.mode, runtimeId)) throw ValidationError("RUNTIME_MODE_MISMATCH")
        val idempotencyKey = body.idempotencyKey ?: "game-${UuidV7.generate(now)}"
        if (!IDEMPOTENCY_REGEX.matches(idempotencyKey)) throw ValidationError("INVALID_STRING")

        val dailyLimit = CampaignProgression.dailyRunQuotaOf(manifest)
        if (!problemReadPort.isAccessible(domainId, levelId, includeDrafts = false)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
        // C20: fix recordId before the hold and persist it on the hold row for crash reconciliation.
        val recordId = UuidV7.generate(now)
        val hold = gameApi.reserveRun(
            domainId, principal.uid, levelKey, designDigest, dailyLimit, now, recordId,
        )
        val freshlyCounted = hold.refs == 1 && !hold.settled
        val command = AdmitSubmissionCommand(
            domainId = domainId, uid = principal.uid, pid = levelId, contestId = null,
            revisionId = revisionId, purpose = "submit", runKind = null, pillar = problem.pillar,
            mode = problem.mode, runtimeId = runtimeId, idempotencyKey = idempotencyKey,
            sourceCode = sourceCode, recordId = recordId,
        )
        var admittedSoFar: AcceptedSubmission? = null
        val admitted = try {
            val result = submissionApi.admit(command, now)
            admittedSoFar = result
            if (!result.replayed) {
                dispatch.ifAvailable { it.enqueue(command, result, now) }
            }
            result
        } catch (ex: Exception) {
            // A20: an admit that already committed followed by a failed dispatch must not
            // leave an orphan `queued` record behind. Cancel the task first (same lock order
            // as worker finalization), then the record, best-effort, before releasing budget.
            admittedSoFar?.takeIf { !it.replayed }?.let { orphan ->
                try {
                    dispatch.ifAvailable { it.cancelTask(domainId, orphan.recordId, orphan.generation, now) }
                } catch (_: Exception) {
                    // Task was never enqueued or already terminal; the record fence still applies.
                }
                try {
                    submissionApi.cancelRecord(domainId, orphan.recordId, now, orphan.generation)
                } catch (_: Exception) {
                    // Best-effort; a stale queued row can be reaped by the requeue sweeper.
                }
            }
            // Compensation failure must never mask the original admission or dispatch error.
            try {
                gameApi.releaseRunHold(domainId, principal.uid, hold.dayKey, levelKey, designDigest, now)
            } catch (_: Exception) {
                // Best-effort release; the stale-hold sweeper remains the backstop.
            }
            throw ex
        }
        if (admitted.replayed) {
            // An idempotent replay belongs to the original budget unit, never to a new day's hold.
            try {
                gameApi.releaseRunHold(domainId, principal.uid, hold.dayKey, levelKey, designDigest, now)
            } catch (_: Exception) {
                // Best-effort; replay already returned the original record.
            }
        } else {
            try {
                gameApi.commitRunHold(domainId, principal.uid, hold.dayKey, levelKey, designDigest, admitted.recordId, now)
            } catch (_: Exception) {
                // Admission already succeeded: never turn an enqueued run into a 500.
            }
        }
        val runsUsed = gameApi.countRunsOnDay(domainId, principal.uid, hold.dayKey)
        return GameRunResponse(
            recordId = admitted.recordId,
            pid = levelId,
            generation = admitted.generation,
            lifecycle = admitted.lifecycle,
            replayed = admitted.replayed,
            levelId = levelKey,
            designDigest = designDigest,
            dayKey = hold.dayKey.toString(),
            quota = GameQuotaDto(
                counted = freshlyCounted && !admitted.replayed,
                runsUsed = runsUsed,
                limit = dailyLimit,
            ),
        )
    }

    fun unlockHint(principal: Principal, body: GameHintRequest): GameHintResponse {
        requireSubmitPermission(principal)
        val now = clock.instant()
        if (body.unexpectedFields.isNotEmpty()) throw ValidationError("UNEXPECTED_FIELD")
        val tierName = body.tier
        val tier = tierName?.let { CampaignProgression.hintTierInt(it) } ?: throw ValidationError("INVALID_HINT_TIER")
        val levelId = resolveLevelId(body.levelId, body.problemId)
        val levelKey = levelId.toString()
        val domainId = principal.domainId
        val detail = problemReadPort.findPublishedByDocId(domainId, levelId) ?: run {
            if (problemReadPort.isAccessible(domainId, levelId, includeDrafts = true)) {
                throw NotFoundError("PROBLEM_NOT_PUBLISHED")
            }
            throw NotFoundError("LEVEL_NOT_FOUND")
        }
        if (detail.activeRevisionId == null) throw NotFoundError("PROBLEM_NOT_PUBLISHED")
        val manifest = manifestFor(domainId)
        val manifestLevel = manifest.levels.firstOrNull { it.levelId == levelKey }
        if (manifest.levels.isNotEmpty() && manifestLevel == null) {
            throw NotFoundError("LEVEL_NOT_FOUND")
        }
        if (manifestLevel != null && manifestLevel.worldId !in snapshotFor(domainId, principal.uid, manifest).unlocked) {
            throw ForbiddenError("WORLD_LOCKED")
        }
        if (!isHintPillar(detail.pillar, detail.mode)) throw ValidationError("HINT_UNSUPPORTED")
        if (!problemReadPort.isAccessible(domainId, levelId, includeDrafts = false)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
        val opened = gameApi.unlockHint(
            domainId = domainId,
            uid = principal.uid,
            levelId = levelKey,
            tier = tier,
            now = now,
        )
        val snapshot = snapshotFor(domainId, principal.uid, manifest)
        val tiers = hintRowsFor(snapshot.hintRows, levelKey)
            .mapNotNull { CampaignProgression.hintTierName(it.tier) }
            .distinct()
            .sortedBy { CampaignProgression.HINT_TIERS.indexOf(it) }
        val rebuilt = rebuildProgression(domainId, principal.uid, manifest)
        return GameHintResponse(
            opened = opened,
            tiers = tiers,
            capped = tiers.contains(CampaignProgression.SOLUTION_TIER),
            levelId = levelKey,
            stars = snapshot.effectiveByLevel[levelKey] ?: 0,
            totalStars = rebuilt.totalStars,
        )
    }

    private fun requireSubmitPermission(principal: Principal) {
        val allowed = principal.roles.any { it in SUBMIT_ROLES } || principal.isOperationalStaff()
        if (!allowed) throw ForbiddenError("PERMISSION_DENIED")
    }

    private fun resolveLevelId(levelId: Int?, problemId: Int?): Int {
        if (levelId != null && problemId != null && levelId != problemId) throw ValidationError("INVALID_PROBLEM_ID")
        val id = levelId ?: problemId ?: throw ValidationError("INVALID_PROBLEM_ID")
        if (id < 1) throw ValidationError("INVALID_PROBLEM_ID")
        return id
    }

    private fun topologyDigest(raw: String): String {
        return try {
            val tree = objectMapper.readTree(raw)
            if (tree != null && tree.isContainerNode) {
                CryptoDigest.sha256Hex(CanonicalJson.canonicalize(raw))
            } else {
                CryptoDigest.sha256Hex(raw)
            }
        } catch (_: Exception) {
            CryptoDigest.sha256Hex(raw)
        }
    }

    private fun isHintPillar(pillar: String, mode: String): Boolean {
        if (mode == "system_design" || mode == "design_pattern") return true
        return pillar in HINT_PILLARS
    }

    private data class ProgressionSnapshot(
        val hintRows: List<GameHintRow>,
        val effectiveByLevel: Map<String, Int>,
        val hintTiersByLevel: Map<String, List<String>>,
        val engineByLevel: Map<String, Int>,
        val totals: Map<String, CampaignProgression.WorldTotals>,
        val unlocked: Set<String>,
        val clearedLevels: Set<String>,
    )

    private fun resolveDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> {
        if (uids.isEmpty()) return emptyMap()
        val base = identityApi.findDisplayNamesByUids(domainId, uids)
        val overrides = leaderboardApi.findProfileDisplayNameOverrides(domainId, uids)
        val out = linkedMapOf<Long, String>()
        for (uid in uids) {
            val resolved = overrides[uid]?.takeIf { it.isNotBlank() }
                ?: base[uid]?.takeIf { it.isNotBlank() }
            if (resolved != null) out[uid] = resolved
        }
        return out
    }

    fun rebuildProgression(domainId: String, uid: Long): RebuiltProgression =
        rebuildProgression(domainId, uid, manifestFor(domainId))

    /**
     * A12: real Tutor authorization context for one problem instead of hardcoded
     * `levelUnlocked = true` / `hintCapTier = 4`. A level of the active campaign is unlocked
     * only when its world is unlocked for the learner; the hint cap is the highest tier the
     * learner actually opened (base tier 1 = nudge always available). Problems that are not
     * part of the campaign carry no campaign gate.
     */
    fun tutorProgressionContext(domainId: String, uid: Long, problemId: Int): TutorProgressionContext {
        if (problemId <= 0) return TutorProgressionContext(levelUnlocked = true, hintCapTier = 1)
        val manifest = manifestFor(domainId)
        val level = manifest.levels.firstOrNull { it.levelId == problemId.toString() }
            ?: return TutorProgressionContext(levelUnlocked = true, hintCapTier = 1)
        val snapshot = snapshotFor(domainId, uid, manifest)
        val highestTier = hintRowsFor(snapshot.hintRows, level.levelId).map { it.tier }.maxOrNull() ?: 0
        return TutorProgressionContext(
            levelUnlocked = level.worldId in snapshot.unlocked,
            hintCapTier = highestTier.coerceIn(1, 4),
        )
    }

    private fun rebuildProgression(domainId: String, uid: Long, manifest: CampaignManifest): RebuiltProgression {
        val rows = gameRecordReadPort.bestStarsByPillarAndProblem(domainId, uid)
        val solutionHintLevels = gameApi.findSolutionHintLevelIds(domainId, uid)
        val cap = CampaignProgression.solutionHintStarCapOf(manifest)
        val starsByPillar = linkedMapOf<String, Int>()
        val clearedByPillar = linkedMapOf<String, MutableSet<Int>>()
        var totalStars = 0
        for (row in rows) {
            val solutionUnlocked = row.pid.toString() in solutionHintLevels || "lvl-${row.pid}" in solutionHintLevels
            val effective = CampaignProgression.effectiveStars(cap, row.bestStars, solutionUnlocked)
            starsByPillar[row.pillar] = (starsByPillar[row.pillar] ?: 0) + effective
            clearedByPillar.getOrPut(row.pillar) { linkedSetOf() }.add(row.pid)
            totalStars += effective
        }
        return RebuiltProgression(
            domainId = domainId,
            uid = uid,
            totalStars = totalStars,
            starsByPillar = starsByPillar,
            clearedByPillar = clearedByPillar,
        )
    }

    private fun snapshotFor(domainId: String, uid: Long, manifest: CampaignManifest): ProgressionSnapshot {
        val bestByPid = gameRecordReadPort.bestStarsByProblem(domainId, uid)
        val hintRows = gameApi.hintUnlocksFor(domainId, uid)
        val cap = CampaignProgression.solutionHintStarCapOf(manifest)
        val effective = linkedMapOf<String, Int>()
        val engine = linkedMapOf<String, Int>()
        val tiersByLevel = linkedMapOf<String, List<String>>()
        for (level in manifest.levels) {
            val pid = level.levelId.toIntOrNull()
            val rawStars = if (pid != null) bestByPid[pid] ?: 0 else 0
            val engineStars = rawStars.coerceIn(0, 3)
            val rows = hintRowsFor(hintRows, level.levelId)
            val solutionUnlocked = rows.any { it.tier >= 3 }
            val tierNames = rows.mapNotNull { CampaignProgression.hintTierName(it.tier) }
                .distinct()
                .sortedBy { CampaignProgression.HINT_TIERS.indexOf(it) }
            tiersByLevel[level.levelId] = tierNames
            engine[level.levelId] = engineStars
            effective[level.levelId] = CampaignProgression.effectiveStars(cap, engineStars, solutionUnlocked)
        }
        val totals = CampaignProgression.worldTotals(manifest, effective)
        return ProgressionSnapshot(
            hintRows = hintRows,
            effectiveByLevel = effective,
            hintTiersByLevel = tiersByLevel,
            engineByLevel = engine,
            totals = totals,
            unlocked = CampaignProgression.unlockedWorldIds(manifest, effective, engine),
            clearedLevels = effective.filterValues { it > 0 }.keys,
        )
    }

    private fun emptySnapshot(manifest: CampaignManifest): ProgressionSnapshot {
        val effective = manifest.levels.associate { it.levelId to 0 }
        return ProgressionSnapshot(
            hintRows = emptyList(),
            effectiveByLevel = effective,
            hintTiersByLevel = manifest.levels.associate { it.levelId to emptyList() },
            engineByLevel = effective,
            totals = CampaignProgression.worldTotals(manifest, effective),
            unlocked = CampaignProgression.unlockedWorldIds(manifest, effective, effective),
            clearedLevels = emptySet(),
        )
    }

    private fun hintRowsFor(rows: List<GameHintRow>, levelId: String): List<GameHintRow> {
        val alias = "lvl-$levelId"
        return rows.filter { it.levelId == levelId || it.levelId == alias }
    }

    private fun worldDtos(manifest: CampaignManifest, snapshot: ProgressionSnapshot): List<GameWorldDto> =
        manifest.worlds.map { world ->
            val totals = snapshot.totals[world.id]
            GameWorldDto(
                id = world.id,
                title = world.title,
                pillar = world.pillar,
                maxStars = world.maxStars,
                earned = totals?.earned ?: 0,
                cleared = totals?.cleared ?: 0,
                levels = totals?.levels ?: 0,
                unlocked = world.id in snapshot.unlocked,
            )
        }

    private fun toLevelDto(level: CampaignLevel, snapshot: ProgressionSnapshot): GameLevelDto = GameLevelDto(
        levelId = level.levelId,
        worldId = level.worldId,
        chapterId = level.chapterId,
        isBoss = level.isBoss,
        pillar = level.pillar,
        title = level.title,
        difficulty = level.difficulty,
        topics = level.topics,
        hintTiers = snapshot.hintTiersByLevel[level.levelId] ?: emptyList(),
        engineStars = snapshot.engineByLevel[level.levelId] ?: 0,
        worldUnlocked = level.worldId in snapshot.unlocked,
        stars = snapshot.effectiveByLevel[level.levelId] ?: 0,
    )

    private fun toPositionDto(position: CampaignProgression.MapPosition): GameMapPositionDto = GameMapPositionDto(
        levelId = position.levelId,
        worldId = position.worldId,
        chapterId = position.chapterId,
        last = position.last,
    )

    private fun manifestFor(domainId: String): CampaignManifest {
        manifestProvider.loadFromRepo()?.let { return it }
        // A23: `deriveManifestFromCatalog` walks up to 20 catalog pages (sequential queries) and
        // used to run on every profile/map/level request. The derived campaign only changes when
        // published problems change, so a short per-domain snapshot replaces the per-request walk.
        // The repo manifest (when present) still wins and needs no cache.
        return manifestCache.get(domainId) { deriveManifestFromCatalog(domainId) }
    }

    private fun deriveManifestFromCatalog(domainId: String): CampaignManifest {
        val cards = mutableListOf<ProblemCard>()
        var afterSortKey: Int? = null
        var afterDocId: Int? = null
        var pages = 0
        while (pages < MAX_MANIFEST_PAGES) {
            val page = problemReadPort.listPublished(domainId, afterSortKey, afterDocId, 100, null)
            cards.addAll(page.items)
            if (page.nextSortKey == null || page.nextDocId == null || page.items.isEmpty()) break
            afterSortKey = page.nextSortKey
            afterDocId = page.nextDocId
            pages += 1
        }
        val levels = cards.map { card ->
            val pillar = when (card.pillar) {
                "sysdesign" -> "system_design"
                "patterns" -> "design_pattern"
                else -> card.pillar
            }
            CampaignLevel(
                levelId = card.docId.toString(),
                worldId = pillar,
                chapterId = pillar,
                isBoss = false,
                pillar = pillar,
                title = card.title,
                difficulty = card.difficulty,
                topics = card.tags.take(4),
            )
        }
        val worlds = levels.groupBy { it.worldId }.map { (worldId, worldLevels) ->
            CampaignWorld(
                id = worldId,
                pillar = worldLevels.first().pillar,
                title = worldId,
                maxStars = worldLevels.size * 3,
            )
        }
        return CampaignManifest(worlds = worlds, levels = levels)
    }

    companion object {
        private const val DEFAULT_DOMAIN = "default"
        private const val WEEKLY_BOARD_LIMIT = 50
        /**
         * A23: the derived campaign reads catalog pages sequentially. 20 pages of 100 = 2000
         * published problems, which is the documented ceiling for a catalog-derived campaign.
         */
        private const val MAX_MANIFEST_PAGES = 20
        private const val MANIFEST_CACHE_TTL_SECONDS = 60L
        private const val MAX_MANIFEST_CACHE_ENTRIES = 256
        private const val MAX_TOPOLOGY_CHARS = 256 * 1024
        private val SUBMIT_ROLES = setOf("learner", "author", "admin")
        private val HINT_PILLARS = setOf("system_design", "design_pattern", "sysdesign", "patterns")
        private val DIGEST_REGEX = Regex("^[0-9a-f]{64}$")
        private val IDENTIFIER_REGEX = Regex("^[a-zA-Z0-9_-]{1,128}$")
        private val IDEMPOTENCY_REGEX = Regex("^[a-zA-Z0-9_-]{8,128}$")
    }
}

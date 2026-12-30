package dev.codenavi.app.feature.learning

import java.io.File
import kotlin.math.ceil
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Pure Kotlin domain model for Phase 80 (TC-80): single "Game" lobby with 4 equal cards, drag ->
 * select-and-place accessible mappings with undo, and versioned server projection shared across
 * Android and web clients.
 *
 * Scope: JVM state machines and accessibility-description strings only. Real TalkBack service on
 * device, Compose semantics rendering and human learner runs are NOT_RUN in this phase.
 */
enum class GameSubject(val displayName: String, val campaignPillar: String, val cardOrder: Int) {
    ALGORITHM("Algorithm", "algorithm", 0),
    SQL("SQL", "sql", 1),
    DESIGN_PATTERNS("Design Patterns", "design_pattern", 2),
    SYSTEM_DESIGN("System Design", "system_design", 3),
}

data class LobbyCard(
    val title: String,
    val subject: GameSubject,
    val targetLevelId: String,
    val worldId: String,
    val rankWeight: Int = 1,
)

data class OperationMapping(
    val subject: GameSubject,
    val dragGesture: String,
    val accessibleAlternative: String,
    val accessibilityDescription: String,
)

data class SemanticCommand(
    val subject: GameSubject,
    val op: String,
    val a: Int,
    val b: Int,
    val payload: String = "",
)

data class CommandApplication(
    val applied: Boolean,
    val rejectedReason: String? = null,
    val command: SemanticCommand,
)

data class SubjectDraft(
    val subject: GameSubject,
    val levelId: String,
    val arrayItems: List<String> = listOf("10", "20", "30", "40"),
    val selectedIndex: Int? = null,
    val sqlScrollColumn: Int = 0,
    val sqlSelectedRow: Int? = null,
    val sqlSelectedColumn: Int? = null,
    val patternCalls: List<String> = listOf("client", "context", "strategy", "result"),
    val sysSelectedSource: String? = null,
    val sysEdges: List<Pair<String, String>> = emptyList(),
    val hintTiers: List<String> = emptyList(),
    val undoStack: List<SubjectDraft> = emptyList(),
)

data class CampaignWorld(
    val id: String,
    val pillar: String,
    val title: String,
    val maxStars: Int,
)

data class CampaignLevel(
    val levelId: String,
    val pillar: String,
    val track: String,
    val slug: String,
    val worldId: String,
    val status: String,
)

class CampaignCatalog private constructor(
    val worldUnlockStarRatio: Double,
    val solutionHintStarCap: Int,
    val dailyRunQuota: Int,
    val worlds: List<CampaignWorld>,
    val levels: List<CampaignLevel>,
) {
    constructor(root: JsonObject) : this(
        worldUnlockStarRatio = ((root["rules"] as JsonObject)["worldUnlockStarRatio"] as JsonPrimitive).doubleOrNull ?: 0.7,
        solutionHintStarCap = ((root["rules"] as JsonObject)["solutionHintStarCap"] as JsonPrimitive).intOrNull ?: 1,
        dailyRunQuota = ((root["rules"] as JsonObject)["dailyRunQuota"] as JsonPrimitive).intOrNull ?: 100,
        worlds = (root["worlds"] as JsonArray).map { el ->
            val obj = el.jsonObject
            CampaignWorld(
                id = obj.getValue("id").jsonPrimitive.content,
                pillar = obj.getValue("pillar").jsonPrimitive.content,
                title = obj.getValue("title").jsonPrimitive.content,
                maxStars = obj.getValue("maxStars").jsonPrimitive.intOrNull ?: 0,
            )
        },
        levels = (root["levels"] as JsonArray).map { el ->
            val obj = el.jsonObject
            CampaignLevel(
                levelId = obj.getValue("levelId").jsonPrimitive.content,
                pillar = obj.getValue("pillar").jsonPrimitive.content,
                track = obj.getValue("track").jsonPrimitive.content,
                slug = obj.getValue("slug").jsonPrimitive.content,
                worldId = obj.getValue("worldId").jsonPrimitive.content,
                status = obj.getValue("status").jsonPrimitive.content,
            )
        },
    )

    fun targetLevelFor(subject: GameSubject): CampaignLevel = levels.first {
        it.pillar == subject.campaignPillar && it.status == "published"
    }

    fun effectiveStars(engineStars: Int, hintTiers: List<String>): Int {
        val bounded = engineStars.coerceIn(0, 3)
        return if ("solution" in hintTiers) minOf(bounded, solutionHintStarCap) else bounded
    }

    /**
     * Mirrors `worldUnlocked` in packages/contracts/domain/golden-vectors-v1.json
     * (`progression.constants.worldUnlockRatio`, BR-12): first world per pillar is open,
     * never-relock set is respected, and prior worlds of the SAME pillar must reach ceil(ratio*possible).
     */
    fun isWorldUnlocked(
        worldId: String,
        bestStarsByLevel: Map<String, Int>,
        hintTiersByLevel: Map<String, List<String>> = emptyMap(),
        previouslyUnlocked: Set<String> = emptySet(),
    ): Boolean {
        val index = worlds.indexOfFirst { it.id == worldId }
        if (index <= 0) return true
        if (worldId in previouslyUnlocked) return true
        val target = worlds[index]
        var earned = 0
        var possible = 0
        for (world in worlds.subList(0, index)) {
            if (world.pillar != target.pillar) continue
            var worldEarned = 0
            var worldPossible = 0
            for (level in levels.filter { it.worldId == world.id }) {
                val stars = effectiveStars(bestStarsByLevel[level.levelId] ?: 0, hintTiersByLevel[level.levelId].orEmpty())
                worldEarned += stars
                worldPossible += 3
            }
            earned += worldEarned
            possible += if (world.maxStars > 0) world.maxStars else worldPossible
        }
        if (possible == 0) return true
        return earned >= ceil(possible * worldUnlockStarRatio).toInt()
    }

    fun initialWorldUnlocks(): Set<String> =
        worlds.filter { w -> isWorldUnlocked(w.id, emptyMap()) }.map { it.id }.toSet()

    companion object {
        fun parse(jsonText: String): CampaignCatalog = CampaignCatalog(Json.parseToJsonElement(jsonText).jsonObject)
    }
}

data class CompletionRecord(
    val completionId: String,
    val levelId: String,
    val stars: Int,
    val hintTiers: List<String>,
    val rewardId: String,
)

data class GameServerProjection(
    val version: Long,
    val completedLevelIds: List<String>,
    val completionIds: Set<String>,
    val rewardIds: Set<String>,
    val bestStarsByLevel: Map<String, Int>,
    val hintTiersByLevel: Map<String, List<String>>,
    val badges: List<String>,
    val rankProgressStars: Int,
    val positionLevelId: String?,
)

/** Fake authoritative game server with replay-safe derived projection (distinct IDs, no double reward). */
class FakeGameServer(private val catalog: CampaignCatalog) {
    private val completionsById: LinkedHashMap<String, CompletionRecord> = linkedMapOf()
    private var version: Long = 1L
    private var lastPositionLevelId: String = catalog.targetLevelFor(GameSubject.ALGORITHM).levelId

    fun submitCompletion(record: CompletionRecord) {
        val beforeSignature = projectionSignature()
        val prior = completionsById[record.completionId]
        if (prior == null) {
            completionsById[record.completionId] = record
            lastPositionLevelId = record.levelId
        }
        if (projectionSignature() != beforeSignature) version += 1L
    }

    fun recordHintOpened(levelId: String, tier: String) {
        val beforeSignature = projectionSignature()
        val key = "hint:$levelId:$tier"
        val existing = completionsById[key]
        if (existing == null) {
            completionsById[key] = CompletionRecord(
                completionId = key,
                levelId = levelId,
                stars = 0,
                hintTiers = listOf(tier),
                rewardId = "hint-only-$levelId-$tier",
            )
        }
        if (projectionSignature() != beforeSignature) version += 1L
    }

    private fun nonHintRecords(): List<CompletionRecord> = completionsById.values.filter { !it.completionId.startsWith("hint:") }

    private fun projectionSignature(): String {
        val levels = nonHintRecords().map { it.levelId }.distinct().sorted()
        val hints = completionsById.values.filter { it.completionId.startsWith("hint:") }
            .map { "${it.levelId}:${it.hintTiers.sorted().joinToString(",")}" }.sorted()
        val stars = nonHintRecords().groupBy { it.levelId }.mapValues { (_, list) -> list.maxOf { it.stars } }.toSortedMap()
        return "$version|$levels|$hints|$stars"
    }

    fun projection(): GameServerProjection {
        val completions = nonHintRecords()
        val completedLevels = completions.map { it.levelId }.distinct()
        val bestStars = completions.groupBy { it.levelId }
            .mapValues { (_, list) -> list.maxOf { catalog.effectiveStars(it.stars, it.hintTiers) } }
        val hintsByLevel = mutableMapOf<String, MutableList<String>>()
        for (rec in completionsById.values) {
            for (tier in rec.hintTiers) {
                val list = hintsByLevel.getOrPut(rec.levelId) { mutableListOf() }
                if (tier !in list) list.add(tier)
            }
        }
        val rewardIds = completions.map { it.rewardId }.toSet()
        val totalStars = bestStars.values.sum()
        val badges = completedLevels.sorted().map { "badge-clear-$it" }
        return GameServerProjection(
            version = version,
            completedLevelIds = completedLevels,
            completionIds = completions.map { it.completionId }.toSet(),
            rewardIds = rewardIds,
            bestStarsByLevel = bestStars,
            hintTiersByLevel = hintsByLevel.mapValues { it.value.toList() },
            badges = badges,
            rankProgressStars = totalStars,
            positionLevelId = lastPositionLevelId,
        )
    }

    /** Endpoint-equivalent projections for lobby map, profile and weekly sync. */
    fun getMap(): Map<String, Any> = mapOf(
        "levels" to catalog.levels.map { level ->
            mapOf(
                "levelId" to level.levelId,
                "pillar" to level.pillar,
                "worldId" to level.worldId,
                "worldUnlocked" to catalog.isWorldUnlocked(
                    level.worldId,
                    projection().bestStarsByLevel,
                    projection().hintTiersByLevel,
                    catalog.initialWorldUnlocks(),
                ),
            )
        },
    )

    fun getProfile(): Map<String, Any?> {
        val p = projection()
        return mapOf(
            "badges" to p.badges,
            "rankProgress" to mapOf("stars" to p.rankProgressStars, "rankId" to "bronze"),
            "position" to mapOf("levelId" to p.positionLevelId),
            "totalStars" to p.rankProgressStars,
        )
    }

    fun getWeekly(): Map<String, Any> = mapOf(
        "totalStarsEarned" to projection().rankProgressStars,
        "entries" to emptyList<Map<String, Any>>(),
    )
}

/** Client-side model (used for both Android and simulated web clients sharing FakeGameServer). */
class FourGameEntryClient(
    val platformName: String,
    private val catalog: CampaignCatalog,
    private val server: FakeGameServer,
    initialCachedProjection: GameServerProjection? = null,
) {
    var online: Boolean = true
    var activeSubject: GameSubject = GameSubject.ALGORITHM
        private set

    var cachedProjection: GameServerProjection = initialCachedProjection ?: server.projection()
        private set

    val observedLevelIds: MutableList<String> = mutableListOf()
    private val pendingSubmissions: MutableList<CompletionRecord> = mutableListOf()
    private val drafts: MutableMap<GameSubject, SubjectDraft> = linkedMapOf()

    init {
        for (subject in GameSubject.entries) {
            val target = catalog.targetLevelFor(subject)
            drafts[subject] = SubjectDraft(subject = subject, levelId = target.levelId)
        }
    }

    val lobbyCards: List<LobbyCard>
        get() = GameSubject.entries.sortedBy { it.cardOrder }.map { subject ->
            val target = catalog.targetLevelFor(subject)
            LobbyCard(
                title = subject.displayName,
                subject = subject,
                targetLevelId = target.levelId,
                worldId = target.worldId,
                rankWeight = 1,
            )
        }

    val mappings: List<OperationMapping> = listOf(
        OperationMapping(
            subject = GameSubject.ALGORITHM,
            dragGesture = "kéo phần tử mảng từ ô này sang ô khác",
            accessibleAlternative = "chọn phần tử rồi bấm nút tiến/lùi (swap/move)",
            accessibilityDescription = "Chọn phần tử mảng rồi dùng hai nút tiến hoặc lùi để đổi vị trí; nút Hoàn tác khôi phục thứ tự trước.",
        ),
        OperationMapping(
            subject = GameSubject.SQL,
            dragGesture = "kéo bảng ngang để tới cột cần thao tác",
            accessibleAlternative = "bảng cuộn ngang có nhãn cột/hàng rồi chọn hàng và cột",
            accessibilityDescription = "Cuộn bảng ngang tới cột có nhãn rõ ràng rồi chọn hàng và cột tương ứng; có nút Hoàn tác.",
        ),
        OperationMapping(
            subject = GameSubject.DESIGN_PATTERNS,
            dragGesture = "kéo thả để sắp xếp chuỗi gọi mẫu",
            accessibleAlternative = "danh sách lời gọi dạng nút với nút lên và xuống",
            accessibilityDescription = "Danh sách bước gọi mẫu có nút lên và xuống để đổi thứ tự; nút Hoàn tác đưa lại thứ tự cũ.",
        ),
        OperationMapping(
            subject = GameSubject.SYSTEM_DESIGN,
            dragGesture = "kéo từ nút nguồn tới nút đích để nối cạnh",
            accessibleAlternative = "chọn hai đầu: selectSource rồi selectTarget",
            accessibilityDescription = "Chọn nút nguồn rồi chọn nút đích để tạo một cạnh; cạnh trùng bị từ chối và Hoàn tác xóa cạnh vừa thêm.",
        ),
    )

    fun draftFor(subject: GameSubject): SubjectDraft = drafts.getValue(subject)

    fun currentDraft(): SubjectDraft = drafts.getValue(activeSubject)

    fun switchSubject(subject: GameSubject) {
        activeSubject = subject
    }

    fun updateDraftOnly(transform: (SubjectDraft) -> SubjectDraft) {
        val current = currentDraft()
        drafts[activeSubject] = transform(current).copy(undoStack = current.undoStack + listOf(current.copy(undoStack = emptyList())))
    }

    fun undoCurrentSubject(): Boolean {
        val current = currentDraft()
        val last = current.undoStack.lastOrNull() ?: return false
        drafts[activeSubject] = last.copy(
            undoStack = current.undoStack.dropLast(1),
            hintTiers = current.hintTiers,
            levelId = current.levelId,
        )
        return true
    }

    private fun pushDraft(next: SubjectDraft) {
        val current = currentDraft()
        drafts[activeSubject] = next.copy(undoStack = current.undoStack + listOf(current.copy(undoStack = emptyList())))
    }

    // --- ALGORITHM: drag vs select+move -----------------------------------------------------
    fun dragMoveArrayItem(fromIndex: Int, toIndex: Int): CommandApplication {
        val cmd = SemanticCommand(GameSubject.ALGORITHM, "move_item", fromIndex, toIndex)
        return applySemanticCommand(cmd)
    }

    fun selectArrayElement(index: Int) {
        require(index in currentDraft().arrayItems.indices)
        val current = currentDraft()
        drafts[activeSubject] = current.copy(selectedIndex = index)
    }

    fun moveSelectedArrayItemBy(delta: Int): CommandApplication {
        val from = currentDraft().selectedIndex ?: return CommandApplication(false, "NO_SELECTION", SemanticCommand(activeSubject, "noop", 0, 0))
        val to = (from + delta).coerceIn(0, currentDraft().arrayItems.lastIndex)
        val cmd = SemanticCommand(GameSubject.ALGORITHM, "move_item", from, to)
        return applySemanticCommand(cmd)
    }

    // --- SQL: scrollable table + select row/column -------------------------------------------
    val sqlColumnLabels: List<String> = listOf("order_id", "customer", "total_vnd", "paid_at")
    val sqlRowLabels: List<String> = listOf("row-1", "row-2", "row-3")

    fun dragSelectSqlCell(row: Int, column: Int): CommandApplication =
        applySemanticCommand(SemanticCommand(GameSubject.SQL, "select_cell", row, column))

    fun scrollTableToColumn(column: Int) {
        require(column in sqlColumnLabels.indices)
        val current = currentDraft()
        drafts[activeSubject] = current.copy(sqlScrollColumn = column)
    }

    fun selectSqlRowColumn(row: Int, column: Int): CommandApplication {
        require(row in sqlRowLabels.indices && column in sqlColumnLabels.indices)
        scrollTableToColumn(column)
        return applySemanticCommand(SemanticCommand(GameSubject.SQL, "select_cell", row, column))
    }

    // --- DESIGN PATTERNS: call list + up/down buttons ----------------------------------------
    fun dragReorderPatternCall(fromIndex: Int, toIndex: Int): CommandApplication =
        applySemanticCommand(SemanticCommand(GameSubject.DESIGN_PATTERNS, "reorder_call", fromIndex, toIndex))

    fun movePatternCallUp(index: Int): CommandApplication {
        require(index > 0)
        return applySemanticCommand(SemanticCommand(GameSubject.DESIGN_PATTERNS, "reorder_call", index, index - 1))
    }

    fun movePatternCallDown(index: Int): CommandApplication {
        require(index < currentDraft().patternCalls.lastIndex)
        return applySemanticCommand(SemanticCommand(GameSubject.DESIGN_PATTERNS, "reorder_call", index, index + 1))
    }

    // --- SYSTEM DESIGN: drag edge vs selectSource + selectTarget ------------------------------
    private val sysNodes: List<String> get() = listOf("gateway", "cache", "db", "worker")

    fun dragConnectNodes(source: String, target: String): CommandApplication {
        val a = sysNodes.indexOf(source)
        val b = sysNodes.indexOf(target)
        require(a >= 0 && b >= 0)
        return applySemanticCommand(SemanticCommand(GameSubject.SYSTEM_DESIGN, "add_edge", a, b, "$source->$target"))
    }

    fun selectSource(source: String) {
        require(source in sysNodes)
        val current = currentDraft()
        drafts[activeSubject] = current.copy(sysSelectedSource = source)
    }

    fun selectTarget(target: String): CommandApplication {
        val source = currentDraft().sysSelectedSource
            ?: return CommandApplication(false, "NO_SOURCE", SemanticCommand(GameSubject.SYSTEM_DESIGN, "noop", 0, 0))
        val a = sysNodes.indexOf(source)
        val b = sysNodes.indexOf(target)
        require(b >= 0)
        val result = applySemanticCommand(SemanticCommand(GameSubject.SYSTEM_DESIGN, "add_edge", a, b, "$source->$target"))
        drafts[activeSubject] = drafts.getValue(activeSubject).copy(sysSelectedSource = null)
        return result
    }

    fun applySemanticCommand(cmd: SemanticCommand): CommandApplication {
        val current = currentDraft()
        when (cmd.op) {
            "move_item" -> {
                val items = current.arrayItems.toMutableList()
                if (cmd.a !in items.indices || cmd.b !in items.indices) return CommandApplication(false, "BAD_INDEX", cmd)
                val item = items.removeAt(cmd.a)
                items.add(cmd.b, item)
                pushDraft(current.copy(arrayItems = items, selectedIndex = cmd.b))
            }
            "select_cell" -> {
                pushDraft(current.copy(sqlSelectedRow = cmd.a, sqlSelectedColumn = cmd.b, sqlScrollColumn = cmd.b))
            }
            "reorder_call" -> {
                val calls = current.patternCalls.toMutableList()
                if (cmd.a !in calls.indices || cmd.b !in calls.indices) return CommandApplication(false, "BAD_INDEX", cmd)
                val item = calls.removeAt(cmd.a)
                calls.add(cmd.b, item)
                pushDraft(current.copy(patternCalls = calls))
            }
            "add_edge" -> {
                val edge = cmd.payload.split("->").let { it[0] to it[1] }
                if (current.sysEdges.contains(edge)) {
                    return CommandApplication(false, "DUPLICATE_EDGE", cmd)
                }
                pushDraft(current.copy(sysEdges = current.sysEdges + edge))
            }
            else -> return CommandApplication(false, "UNKNOWN_OP", cmd)
        }
        return CommandApplication(true, command = cmd)
    }

    /** Runs one representative accessible action on the active subject's draft/board. */
    fun performRepresentativeAccessibleAction() {
        when (activeSubject) {
            GameSubject.ALGORITHM -> {
                selectArrayElement(0)
                moveSelectedArrayItemBy(1)
            }
            GameSubject.SQL -> {
                scrollTableToColumn(2)
                selectSqlRowColumn(1, 2)
            }
            GameSubject.DESIGN_PATTERNS -> movePatternCallDown(0)
            GameSubject.SYSTEM_DESIGN -> {
                selectSource("gateway")
                selectTarget("cache")
            }
        }
    }

    /** Explicit submit for completion of current target level (idempotent level completion ID). */
    fun submitCurrentLevel(stars: Int = 3): String {
        val draft = currentDraft()
        val record = CompletionRecord(
            completionId = "complete-level-${draft.levelId}",
            levelId = draft.levelId,
            stars = stars,
            hintTiers = draft.hintTiers,
            rewardId = "reward-level-${draft.levelId}",
        )
        observedLevelIds.add(draft.levelId)
        if (online) {
            server.submitCompletion(record)
            for (tier in draft.hintTiers) server.recordHintOpened(draft.levelId, tier)
            cachedProjection = server.projection()
        } else {
            pendingSubmissions.removeAll { it.completionId == record.completionId }
            pendingSubmissions.add(record)
        }
        return draft.levelId
    }

    fun openHintTier(tier: String) {
        require(tier in listOf("nudge", "diagram", "solution"))
        val current = currentDraft()
        if (tier !in current.hintTiers) {
            drafts[activeSubject] = current.copy(hintTiers = current.hintTiers + tier)
        }
    }

    /** Pulls server projection (map + profile + weekly chiếu) without wiping local unsubmitted drafts. */
    fun syncWithServer(): GameServerProjection {
        if (!online) return cachedProjection
        val queued = pendingSubmissions.toList()
        for (record in queued) {
            server.submitCompletion(record)
            for (tier in record.hintTiers) server.recordHintOpened(record.levelId, tier)
        }
        pendingSubmissions.clear()
        // Touch all three lobby endpoints (map, profile, weekly) and derive from authoritative projection.
        server.getMap()
        server.getProfile()
        server.getWeekly()
        cachedProjection = server.projection()
        return cachedProjection
    }

    fun replaceCachedProjectionForTest(snapshot: GameServerProjection) {
        cachedProjection = snapshot
    }

    fun effectiveStarsOnCurrentLevel(engineStars: Int = 3): Int =
        catalog.effectiveStars(engineStars, currentDraft().hintTiers)
}

object FourGameEntryModel {
    val singleEntryName: String = "Game"

    fun findRepoFile(relativePath: String): File? {
        val starts = mutableListOf<File>()
        starts.add(File(System.getProperty("user.dir") ?: ".").absoluteFile)
        try {
            val codeSource = FourGameEntryModel::class.java.protectionDomain?.codeSource?.location
            if (codeSource != null) starts.add(File(codeSource.toURI()).absoluteFile)
        } catch (_: Exception) {
            // Fall back to user.dir candidates below.
        }
        for (start in starts) {
            var dir: File? = if (start.isFile) start.parentFile else start
            repeat(14) {
                val current = dir ?: return@repeat
                val candidate = File(current, relativePath)
                if (candidate.isFile) return candidate
                dir = current.parentFile
            }
        }
        return null
    }
}

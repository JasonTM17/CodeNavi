package dev.codenavi.app.feature.learning

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Pure Kotlin result & public scoreboard gate for Phase 81 (TC-81).
 *
 * - Distinguishes provisional ("Điểm tạm") from finalized ("Điểm chốt"); only an explicit server
 *   `scoreStatus = "finalized"` flips the label.
 * - Whitelists public fields from server payloads so hidden-score canary strings in internal fields
 *   never reach state, cacheSnapshot() or notifications.
 * - Applies zero-cache to frozen public scoreboards and suppresses push notifications during freeze.
 * - Clears scoreboard cache and state immediately on HTTP 403 via onScoreboardForbidden().
 */
enum class ScoreFinality(val wire: String, val labelVi: String) {
    NONE("none", ""),
    PROVISIONAL("provisional", "Điểm tạm"),
    FINALIZED("finalized", "Điểm chốt"),
}

data class PublicScoreEntry(
    val displayName: String,
    val solved: Int,
    val penaltyMinutes: Int,
)

data class PublicScoreboardState(
    val contestId: String,
    val phaseWire: String,
    val publicScoreboardFrozen: Boolean,
    val frozenNoticeVi: String?,
    val entries: List<PublicScoreEntry>,
    val scoreFinality: ScoreFinality,
    val hasPermission: Boolean = true,
) {
    val isForbidden: Boolean get() = !hasPermission
    val scoreLabelVi: String get() = scoreFinality.labelVi
}

class ContestResultGate(
    private val sessionClock: ContestSessionClock,
) {
    private val json = Json { ignoreUnknownKeys = true }

    var cachedPublicBoard: PublicScoreboardState? = null
        private set

    var uiScoreboardState: PublicScoreboardState? = null
        private set

    val emittedNotifications: MutableList<String> = mutableListOf()

    private fun nowMs(): Long = sessionClock.serverNowEstimate()

    fun ingestServerPayload(payloadJson: String): PublicScoreboardState {
        val root = json.parseToJsonElement(payloadJson).jsonObject
        val contestId = (root["contestId"] as? JsonPrimitive)?.content
        require(contestId == sessionClock.contestId) { "Payload contestId must match session contestId" }

        // Whitelist ONLY public fields. Any internal / hidden score fields are never read or stored.
        val publicEntries = ((root["publicEntries"] as? JsonArray) ?: JsonArray(emptyList())).map { el ->
            val obj = el as JsonObject
            PublicScoreEntry(
                displayName = obj.getValue("displayName").jsonPrimitive.content,
                solved = obj["solved"]?.jsonPrimitive?.intOrNull ?: 0,
                penaltyMinutes = obj["penaltyMinutes"]?.jsonPrimitive?.intOrNull ?: 0,
            )
        }
        val scoreFinality = when ((root["scoreStatus"] as? JsonPrimitive)?.content) {
            ScoreFinality.FINALIZED.wire -> ScoreFinality.FINALIZED
            ScoreFinality.PROVISIONAL.wire -> ScoreFinality.PROVISIONAL
            else -> ScoreFinality.NONE
        }
        val phase = sessionClock.phaseWire()
        val frozen = sessionClock.publicScoreboardFrozenAt(nowMs())
        val frozenNotice = if (frozen) {
            "Bảng điểm công khai đang đóng tại ${sessionClock.publicScoreboardCutoffAt(nowMs())}."
        } else {
            null
        }

        val state = PublicScoreboardState(
            contestId = contestId,
            phaseWire = phase,
            publicScoreboardFrozen = frozen,
            frozenNoticeVi = frozenNotice,
            entries = publicEntries,
            scoreFinality = scoreFinality,
            hasPermission = true,
        )
        uiScoreboardState = state
        // Zero-cache policy for frozen public scoreboards: never persist/cache frozen board.
        cachedPublicBoard = if (frozen) null else state

        val notification = buildScoreboardNotification(state)
        if (notification != null) emittedNotifications.add(notification)
        return state
    }

    /** Notifications never carry scores/ranks, and push notifications are disabled in freeze. */
    fun buildScoreboardNotification(state: PublicScoreboardState): String? {
        if (state.publicScoreboardFrozen || state.phaseWire == ContestMilestone.FREEZE.wire) return null
        if (!state.hasPermission) return null
        return "Bảng điểm contest ${state.contestId} đã có cập nhật."
    }

    /** JSON snapshot of cache-safe public fields only; null when nothing cached (zero-cache). */
    fun cacheSnapshot(): String? {
        val board = cachedPublicBoard ?: return null
        return buildJsonObject {
            put("contestId", JsonPrimitive(board.contestId))
            put("phaseWire", JsonPrimitive(board.phaseWire))
            put("publicScoreboardFrozen", JsonPrimitive(board.publicScoreboardFrozen))
            put("scoreStatus", JsonPrimitive(board.scoreFinality.wire))
            put("publicEntries", kotlinx.serialization.json.JsonArray(board.entries.map { e ->
                buildJsonObject {
                    put("displayName", JsonPrimitive(e.displayName))
                    put("solved", JsonPrimitive(e.solved))
                    put("penaltyMinutes", JsonPrimitive(e.penaltyMinutes))
                }
            }))
        }.toString()
    }

    /** Public state string for UI/toString checks. */
    fun publicStateDump(): String = uiScoreboardState.toString() + "|" + emittedNotifications.joinToString("|")

    fun onScoreboardForbidden(): PublicScoreboardState {
        cachedPublicBoard = null
        val forbidden = PublicScoreboardState(
            contestId = sessionClock.contestId,
            phaseWire = sessionClock.phaseWire(),
            publicScoreboardFrozen = false,
            frozenNoticeVi = null,
            entries = emptyList(),
            scoreFinality = ScoreFinality.NONE,
            hasPermission = false,
        )
        uiScoreboardState = forbidden
        return forbidden
    }
}

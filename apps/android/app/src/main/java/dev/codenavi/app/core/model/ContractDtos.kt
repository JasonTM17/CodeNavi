package dev.codenavi.app.core.model

import kotlinx.serialization.json.JsonElement

/**
 * Decoded `BoundaryCodec` DTO (`codenavi-v1` components.schemas.BoundaryCodec).
 * Normalized values mirror the locked two-stage decoder output (epoch ms, UTF-8 byte label,
 * locale fallback vi, IEEE-754 raw bits hex for sampleValue, canonical int64 string, closed verdict).
 */
data class BoundaryCodecDto(
    val value: String,
    val createdAtEpochMs: Long,
    val label: String,
    val locale: String,
    val localeFallback: Boolean,
    val sampleValueBitsHex: String,
    val isNegativeZero: Boolean,
    val verdict: Verdict?,
)

enum class SubmissionLifecycle(val wire: String) {
    Queued("queued"),
    Preparing("preparing"),
    Compiling("compiling"),
    Running("running"),
    Checking("checking"),
    Finished("finished"),
    Canceled("canceled"),
    Unknown("unknown");

    companion object {
        val KNOWN_WIRE_VALUES: Set<String> = entries.filter { it != Unknown }.map { it.wire }.toSet()

        fun fromWireOrUnknown(raw: String): SubmissionLifecycle =
            entries.firstOrNull { it != Unknown && it.wire == raw } ?: Unknown
    }
}

data class GameRunQuota(
    val runsUsed: Int,
    val limit: Int,
    val counted: Boolean? = null,
)

/**
 * `publicRecord` projection (`SubmissionRecord` / `SubmissionAccepted` on HTTP).
 * `lifecycle` display-fallbacks to `Unknown` (`lifecycleRaw` keeps original) per `x-enum-mode: display-fallback`;
 * `verdict` is closed 8-enum or null and is never fabricated from lifecycle/status codes.
 */
data class SubmissionRecordDto(
    val recordId: String,
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val mode: ProblemMode,
    val modeRaw: String,
    val enumDegraded: Boolean,
    val purpose: String,
    val lifecycle: SubmissionLifecycle,
    val lifecycleRaw: String,
    val generation: Int,
    val sequence: Int,
    val verdict: Verdict?,
    val reasonCode: String?,
    val timeMs: Long,
    val memoryKiB: Long,
    val createdAt: String,
    val updatedAt: String,
    val cleanupPending: Boolean,
    val source: String? = null,
    val runKind: String? = null,
    val receiptToken: String? = null,
    val hasReceiptToken: Boolean = false,
    val idempotencyReplay: String? = null,
    val quota: GameRunQuota? = null,
)

data class HistoryPageDto<T>(
    val items: List<T>,
    val total: Int,
    val page: Int,
    val pageSize: Int,
)

/**
 * Keyset page envelope. `nextCursor` is required-nullable on wire and is null iff `hasMore` is false.
 */
data class CursorPageDto<T>(
    val items: List<T>,
    val pageSize: Int,
    val hasMore: Boolean,
    val nextCursor: String?,
)

/** Game map level: wire `levelId` is a STRING ("41") per live `GET /game/map`. */
data class GameLevelDto(
    val levelId: String?,
    val title: String? = null,
    val difficulty: String? = null,
) {
    /** Explicit conversion for hint/run request DTOs that require JSON integer levelId >= 1. */
    fun toRequestLevelId(): Int {
        val raw = levelId ?: throw IllegalArgumentException("Game level is missing levelId")
        val value = raw.toIntOrNull()
        if (value == null || value < 1 || raw != value.toString()) {
            throw IllegalArgumentException("Game map levelId '$raw' is not a canonical positive integer string")
        }
        return value
    }
}

data class GameMapDto(val levels: List<GameLevelDto>)

/** Hint response: wire echoes `levelId` back as a STRING ("41"). */
data class GameHintDto(
    val levelId: String?,
    val capped: Boolean?,
    val opened: Boolean?,
    val stars: Int?,
    val tiers: List<String>?,
    val totalStars: Int?,
)

data class GameHintRequestDto(val levelId: Int, val tier: String)

data class GameRunRequestDto(
    val levelId: Int,
    val revisionId: String,
    val runtimeId: String,
    val topology: String,
    val idempotencyKey: String,
)

data class RevisionCursorPosition(val createdAtIso: String, val revisionId: String)

data class RevisionPageQuery(val pageSize: Int, val before: RevisionCursorPosition?)

/** Request DTO validated against `parseSubmissionRequest` (`additionalProperties: false`). */
data class SubmissionRequestDto(
    val problemId: Int,
    val revisionId: String,
    val runtimeId: String,
    val source: String,
    val idempotencyKey: String,
    val input: JsonElement? = null,
    val hasInput: Boolean = false,
)

/**
 * Spring `SubmissionAcceptedResponse` (`POST /submissions`, 202) normalized for the app.
 *
 * It is intentionally not [SubmissionRecordDto]: Spring omits the locked mobile-v1 keys
 * (`mode`/`updatedAt`/`cleanupPending`) and emits a Double `timeMs`, UUID ids and a nullable
 * `runKind` (`sample` for sample runs, `custom` for custom input runs).
 */
data class SubmissionAcceptedDto(
    val recordId: String,
    val problemId: Int,
    val revisionId: String,
    val purpose: String,
    val runKind: String?,
    val mode: String,
    val runtimeId: String,
    val lifecycle: String,
    val verdict: Verdict?,
    val generation: Int,
    val sequence: Int,
    val replayed: Boolean,
    val createdAt: String,
)

/** One row of Spring `SubmissionSummaryView` in the learner's history. */
data class SubmissionHistoryItemDto(
    val recordId: String,
    val problemId: Int,
    val purpose: String,
    val lifecycle: String,
    val verdict: Verdict?,
    val score: String?,
    val stars: Int?,
    val generation: Int,
    val sequence: Int,
    val runKind: String?,
    val revisionId: String?,
    val reasonCode: String?,
    val timeMs: Long,
    val createdAt: String,
)

/** Spring `SubmissionHistoryPage`, or the non-paged `GET /submissions` array normalized to one page. */
data class SubmissionHistoryDto(
    val items: List<SubmissionHistoryItemDto>,
    val page: Int,
    val pageSize: Int,
    val total: Int,
    val hasMore: Boolean,
)

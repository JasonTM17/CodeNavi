package dev.codenavi.app.core.model

enum class ProblemMode(val wire: String) {
    StdinStdout("stdin_stdout"),
    Function("function"),
    ClassSequence("class_sequence"),
    SqlQuery("sql_query"),
    SystemDesign("system_design"),
    DesignPattern("design_pattern"),
    Unknown("unknown");

    companion object {
        fun fromWireOrUnknown(raw: String): ProblemMode =
            entries.firstOrNull { it.wire == raw } ?: Unknown
    }
}

/**
 * Locked v1 protocol constants from `packages/contracts/version-lock-v1.json`,
 * `packages/contracts/schema/protocol-v1.schema.json` and `job-v1.schema.json` (Phase 09 lock).
 */
object ProtocolLock {
    /** C17 deferred (`defer-c17`, `c17Enabled = false`): exact 7 runtimes, NO `c` and NO `rust`. */
    val RUNTIMES: List<String> = listOf("cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim")
    val RUNTIME_SET: Set<String> = RUNTIMES.toSet()

    /** Closed 8 verdicts (`AC, WA, CE, RE, TLE, MLE, OLE, SE`); no `IE`, no `RTE`, no `PENDING` verdict. */
    val VERDICT_WIRE_VALUES: List<String> = listOf("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE")

    /** Decision 2 (`softSketchSkin.androidSkinAxis`): Android v1 keeps light/dark x vi/en = 4 combos only. */
    const val ANDROID_SKIN_AXIS = "none-v1"
    const val ANDROID_THEME_COMBINATIONS = 4

    /** Mirrors `MODE_RUNTIMES` in `packages/contracts/index.cjs` (mode x runtime admissibility). */
    val MODE_RUNTIMES: Map<ProblemMode, Set<String>> = mapOf(
        ProblemMode.StdinStdout to setOf("cpp", "python", "java", "javascript"),
        ProblemMode.Function to setOf("cpp", "python", "java", "javascript"),
        ProblemMode.ClassSequence to setOf("cpp", "python", "java", "javascript"),
        ProblemMode.SqlQuery to setOf("postgresql", "mysql"),
        ProblemMode.SystemDesign to setOf("sysdesign_sim"),
        ProblemMode.DesignPattern to setOf("cpp", "python", "java", "javascript"),
    )
}

object DifficultyFilter {
    private val known = setOf("easy", "medium", "hard")

    fun normalizeOrUnknown(raw: String): String = if (raw in known) raw else "unknown"
}

data class ProblemSummary(
    val problemId: Int,
    val title: String,
    val mode: ProblemMode,
    val modeRaw: String,
    val enumDegraded: Boolean,
    val difficulty: String,
    val difficultyRaw: String,
    val revisionId: String,
    val bestStars: Int?,
    val bookmarked: Boolean,
    val reviewNote: String? = null,
    val hasReviewNote: Boolean = false,
)

data class ProblemDetail(
    val summary: ProblemSummary,
    val statement: String,
    val domainId: String = "default",
    val published: Boolean = true,
)

/** Wire `SessionPayload.user` per `codenavi-v1.yaml`: `id` is integer >= 1 (never string). */
data class SessionUser(val id: Int, val name: String)

data class SessionPermissions(
    val author: Boolean,
    val publish: Boolean,
    val rejudge: Boolean,
)

/**
 * Wire `SessionPayload`: `domainId`, `csrfToken`, `user` (required-nullable), `permissions` all required;
 * `role` and `devLocal` optional non-nullable (devLocal role-switch response only).
 */
data class SessionPayload(
    val domainId: String,
    val csrfToken: String,
    val user: SessionUser?,
    val permissions: SessionPermissions,
    val role: String? = null,
    val hasRole: Boolean = false,
    val devLocal: Boolean? = null,
    val hasDevLocal: Boolean = false,
)

typealias SessionWire = SessionPayload

/**
 * Closed 8 judge verdicts (`codenavi-v1` / `protocol-v1` / `job-v1`). Pending is a `lifecycle` state
 * (`verdict: null`), never a verdict string; `IE` and `RTE` do not exist on the locked wire.
 */
enum class Verdict(val wire: String, val labelVi: String) {
    Accepted("AC", "Đúng"),
    WrongAnswer("WA", "Sai đáp án"),
    CompileError("CE", "Lỗi biên dịch"),
    RuntimeError("RE", "Lỗi chạy chương trình"),
    TimeLimitExceeded("TLE", "Hết giờ"),
    MemoryLimitExceeded("MLE", "Quá bộ nhớ"),
    OutputLimitExceeded("OLE", "Vượt giới hạn đầu ra"),
    SystemError("SE", "Lỗi hệ thống");

    companion object {
        val WIRE_VALUES: Set<String> = ProtocolLock.VERDICT_WIRE_VALUES.toSet()

        fun fromWire(raw: String): Verdict? = entries.firstOrNull { it.wire == raw }

        fun fromWireOrNull(raw: String?): Verdict? = raw?.let { fromWire(it) }
    }
}

sealed interface JobUiState<out T> {
    data object Loading : JobUiState<Nothing>

    data class Success<T>(val data: T, val isStale: Boolean = false) : JobUiState<T>

    data class StaleData<T>(val data: T, val reason: String) : JobUiState<T>

    data class Error(val code: String, val messageKey: String) : JobUiState<Nothing>
}

object ErrorMapper {
    fun messageKeyFor(code: String): String = when (code) {
        "AUTHENTICATION_REQUIRED", "SESSION_EXPIRED", "SESSION_CHANGED" -> "error.auth.required"
        "PERMISSION_DENIED" -> "error.permission.denied"
        "ROUTE_NOT_FOUND", "PROBLEM_NOT_FOUND", "DEEP_LINK_INVALID", "DEEP_LINK_UNAVAILABLE" -> "error.content.unavailable"
        "NETWORK_OFFLINE", "OFFLINE", "IOException" -> "error.network.offline"
        "CAPABILITIES_EMPTY", "JUDGE_PAUSED", "STORE_NOT_READY" -> "error.judge.paused"
        "RATE_LIMITED", "QUEUE_OVERLOADED" -> "error.rate_limited"
        else -> "error.generic"
    }

    fun vietnameseCopy(messageKey: String): String = when (messageKey) {
        "error.auth.required" -> "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại."
        "error.permission.denied" -> "Bạn không có quyền truy cập nội dung này."
        "error.content.unavailable" -> "Nội dung không tồn tại, chưa được mở hoặc đã bị gỡ."
        "error.network.offline" -> "Đang ngoại tuyến. Đang hiển thị dữ liệu đã lưu trên máy."
        "error.judge.paused" -> "Máy chấm đang tạm nghỉ hoặc chưa sẵn sàng. Vui lòng thử lại sau."
        "error.rate_limited" -> "Bạn thao tác quá nhanh. Vui lòng chờ một chút rồi thử lại."
        else -> "Đã có lỗi xảy ra. Vui lòng thử lại."
    }

    fun jobError(code: String): JobUiState.Error =
        JobUiState.Error(code = code, messageKey = messageKeyFor(code))

    private val clientRetryableCodes = setOf("RATE_LIMITED", "QUEUE_OVERLOADED", "STORE_NOT_READY", "CAPABILITIES_EMPTY")

    /**
     * Local client retryability per policy §3.5 / Phase 09 lock §3.1 (Retry-After header not emitted by Node):
     * only 4 retryable codes on safe methods or POST with idempotencyKey >= 8 chars. Quota codes
     * (`USER_QUEUE_QUOTA_EXCEEDED`), `IDEMPOTENCY_CONFLICT` and all P3 expiry codes are never blind-retryable.
     */
    fun isClientRetryable(code: String, method: String, idempotencyKey: String? = null): Boolean {
        if (code !in clientRetryableCodes) return false
        val m = method.uppercase()
        val safe = m == "GET" || m == "HEAD" || m == "OPTIONS"
        val keyedPost = m == "POST" && idempotencyKey != null && idempotencyKey.length in 8..128
        return safe || keyedPost
    }
}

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

data class SessionUser(val id: String, val name: String)

data class SessionWire(
    val user: SessionUser?,
    val csrfToken: String? = null,
)

enum class Verdict(val labelVi: String) {
    Pending("Đang chờ chấm"),
    Accepted("Đúng"),
    WrongAnswer("Sai đáp án"),
    TimeLimitExceeded("Quá thởi gian"),
    RuntimeError("Lỗi chạy chương trình"),
    CompileError("Lỗi biên dịch"),
    Unknown("Chưa xác định");

    companion object {
        fun fromWireOrUnknown(raw: String): Verdict = when (raw) {
            "PENDING", "QUEUED", "RUNNING" -> Pending
            "AC" -> Accepted
            "WA" -> WrongAnswer
            "TLE" -> TimeLimitExceeded
            "RTE" -> RuntimeError
            "CE" -> CompileError
            else -> Unknown
        }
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
}

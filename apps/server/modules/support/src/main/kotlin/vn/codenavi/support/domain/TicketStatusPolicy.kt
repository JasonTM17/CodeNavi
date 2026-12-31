package vn.codenavi.support.domain

/**
 * Pure lifecycle and input validation rules for support tickets.
 */
object TicketStatusPolicy {
    const val MAX_IDEMPOTENCY_KEY_LENGTH = 128
    const val MAX_RESOLUTION_NOTE_CODE_POINTS = 1000
    const val MAX_INTERNAL_NOTE_CODE_POINTS = 1000

    val VALID_STATUSES: Set<String> = setOf("open", "triaging", "resolved", "closed")

    private val CATEGORY_PATTERN = Regex("^[a-z0-9][a-z0-9_-]{0,63}$")

    private val ALLOWED_TRANSITIONS: Map<String, Set<String>> = mapOf(
        "open" to setOf("open", "triaging", "resolved", "closed"),
        "triaging" to setOf("triaging", "resolved", "closed"),
        "resolved" to setOf("resolved", "closed", "open"),
        "closed" to setOf("closed", "open"),
    )

    fun isValidStatus(status: String): Boolean = status in VALID_STATUSES

    fun isAllowedTransition(from: String, to: String): Boolean =
        ALLOWED_TRANSITIONS[from]?.contains(to) == true

    fun isValidCategory(category: String): Boolean = CATEGORY_PATTERN.matches(category)
}

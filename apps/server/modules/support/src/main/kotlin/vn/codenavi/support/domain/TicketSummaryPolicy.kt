package vn.codenavi.support.domain

/**
 * Pure text normalization rules for support tickets.
 */
object TicketSummaryPolicy {
    const val MAX_SUMMARY_CODE_POINTS = 500

    /**
     * Truncates to at most [maxCodePoints] Unicode scalar values without splitting UTF-16 surrogate pairs.
     */
    fun truncateSummary(raw: String, maxCodePoints: Int = MAX_SUMMARY_CODE_POINTS): String {
        if (maxCodePoints <= 0 || raw.isEmpty()) return ""
        val total = raw.codePointCount(0, raw.length)
        if (total <= maxCodePoints) return raw
        val endIndex = raw.offsetByCodePoints(0, maxCodePoints)
        return raw.substring(0, endIndex)
    }
}

package vn.codenavi.platform.domain

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

/**
 * Half-open Vietnam ISO-week window [weekStartUtc, weekEndUtc) and day key (Asia/Ho_Chi_Minh).
 */
object VietnamTime {
    val ZONE: ZoneId = ZoneId.of("Asia/Ho_Chi_Minh")

    data class WeekWindow(
        val weekStartUtc: Instant,
        val weekEndUtc: Instant,
        val startDay: LocalDate,
    )

    fun dayKeyOf(instant: Instant): LocalDate = instant.atZone(ZONE).toLocalDate()

    fun isoWeekWindowOf(instant: Instant): WeekWindow {
        val localDate = dayKeyOf(instant)
        val monday = localDate.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val startUtc = monday.atStartOfDay(ZONE).toInstant()
        val endUtc = monday.plusWeeks(1).atStartOfDay(ZONE).toInstant()
        return WeekWindow(weekStartUtc = startUtc, weekEndUtc = endUtc, startDay = monday)
    }
}

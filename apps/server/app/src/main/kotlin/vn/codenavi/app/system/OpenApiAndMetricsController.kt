package vn.codenavi.app.system

import io.micrometer.core.instrument.Counter
import io.micrometer.core.instrument.Gauge
import io.micrometer.core.instrument.MeterRegistry
import io.micrometer.core.instrument.Timer
import org.springframework.core.io.ClassPathResource
import org.springframework.http.HttpHeaders
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController
import java.time.Clock
import java.time.Instant
import java.util.concurrent.TimeUnit

/**
 * Serves the canonical OpenAPI 3.1.0 document (`/codenavi/api/v1/openapi.json`)
 * and Prometheus v0.0.4 text exposition (`/codenavi/api/v1/system/metrics`, `/system/metrics`, `/metrics`)
 * aligned with `/actuator/prometheus`.
 */
@RestController
class OpenApiAndMetricsController(
    private val jdbc: JdbcClient,
    private val readinessGate: StartupReadinessGate? = null,
    private val meterRegistry: MeterRegistry? = null,
    private val clock: Clock = Clock.systemUTC(),
) {
    private val startedAt: Instant = clock.instant()
    private val openApiPayload: ByteArray by lazy {
        val resource = ClassPathResource(OPENAPI_RESOURCE_PATH)
        if (!resource.exists()) {
            throw IllegalStateException("Missing OpenAPI resource: $OPENAPI_RESOURCE_PATH")
        }
        resource.inputStream.use { it.readAllBytes() }
    }

    @GetMapping("/codenavi/api/v1/openapi.json")
    fun openApiDocument(): ResponseEntity<ByteArray> =
        ResponseEntity.ok()
            .contentType(JSON_UTF8)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .body(openApiPayload)

    @GetMapping("/codenavi/api/v1/system/metrics", "/system/metrics", "/metrics")
    fun metrics(): ResponseEntity<String> {
        val ready = isReady()
        val uptimeSec = (clock.instant().epochSecond - startedAt.epochSecond).coerceAtLeast(0L)
        val payload = renderPrometheus(ready, uptimeSec)
        return ResponseEntity.ok()
            .contentType(PROMETHEUS_MEDIA_TYPE)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .body(payload)
    }

    private fun isReady(): Boolean {
        if (readinessGate != null && !readinessGate.isReady()) return false
        return try {
            jdbc.sql("SELECT 1").query(Int::class.java).single() == 1
        } catch (_: Exception) {
            false
        }
    }

    private fun renderPrometheus(ready: Boolean, uptimeSeconds: Long): String {
        val sb = StringBuilder(512)
        sb.append("# HELP codenavi_ready_state Readiness probe state (1=ready, 0=not_ready).\n")
        sb.append("# TYPE codenavi_ready_state gauge\n")
        sb.append("codenavi_ready_state ").append(if (ready) "1" else "0").append('\n')
        sb.append("# HELP codenavi_uptime_seconds Process uptime in seconds.\n")
        sb.append("# TYPE codenavi_uptime_seconds gauge\n")
        sb.append("codenavi_uptime_seconds ").append(uptimeSeconds).append('\n')

        meterRegistry?.meters?.sortedBy { it.id.name }?.forEach { meter ->
            val metricName = sanitizeMetricName(meter.id.name)
            val labels = formatTags(meter.id.tags.map { it.key to it.value })
            when (meter) {
                is Gauge -> {
                    val value = meter.value()
                    if (value.isFinite()) {
                        sb.append(metricName).append(labels).append(' ').append(value).append('\n')
                    }
                }
                is Counter -> {
                    val value = meter.count()
                    if (value.isFinite()) {
                        val suffixed = if (metricName.endsWith("_total")) metricName else "${metricName}_total"
                        sb.append(suffixed).append(labels).append(' ').append(value).append('\n')
                    }
                }
                is Timer -> {
                    sb.append(metricName).append("_count").append(labels).append(' ').append(meter.count()).append('\n')
                    sb.append(metricName).append("_seconds_sum").append(labels).append(' ')
                        .append(meter.totalTime(TimeUnit.SECONDS)).append('\n')
                }
            }
        }
        return sb.toString()
    }

    private fun sanitizeMetricName(name: String): String =
        name.lowercase().replace(Regex("[^a-z0-9_:]"), "_").trim('_').ifEmpty { "metric" }

    private fun formatTags(tags: List<Pair<String, String>>): String {
        if (tags.isEmpty()) return ""
        val encoded = tags.sortedBy { it.first }.joinToString(",") { (k, v) ->
            val key = k.replace(Regex("[^a-zA-Z0-9_]"), "_")
            val value = v.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n")
            "$key=\"$value\""
        }
        return "{$encoded}"
    }

    companion object {
        const val OPENAPI_RESOURCE_PATH = "openapi/openapi-v1.json"
        private val JSON_UTF8: MediaType = MediaType.parseMediaType("application/json; charset=utf-8")
        private val PROMETHEUS_MEDIA_TYPE: MediaType =
            MediaType.parseMediaType("text/plain; version=0.0.4; charset=utf-8")
    }
}

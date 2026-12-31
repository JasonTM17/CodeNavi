package vn.codenavi.app.system

import io.micrometer.core.instrument.Counter
import io.micrometer.core.instrument.Gauge
import io.micrometer.core.instrument.MeterRegistry
import io.micrometer.core.instrument.Timer
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry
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
 * and Prometheus v0.0.4 text exposition (`/codenavi/api/v1/system/metrics`, `/system/metrics`,
 * `/metrics`). `/actuator/prometheus` is served by Spring Boot Actuator via the same
 * [PrometheusMeterRegistry.scrape] registry.
 *
 * C22: scrape never issues a SQL query (no `SELECT 1` per scrape); readiness is read from the
 * in-memory [StartupReadinessGate] gauge only.
 */
@RestController
class OpenApiAndMetricsController(
    @Suppress("unused") private val jdbc: JdbcClient,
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

    init {
        meterRegistry?.let { registry ->
            Gauge.builder("codenavi_ready_state") {
                if (readinessGate == null || readinessGate.isReady()) 1.0 else 0.0
            }
                .description("Readiness probe state (1=ready, 0=not_ready).")
                .register(registry)
            Gauge.builder("codenavi_uptime_seconds") {
                (clock.instant().epochSecond - startedAt.epochSecond).coerceAtLeast(0L).toDouble()
            }
                .description("Process uptime in seconds.")
                .register(registry)
        }
    }

    @GetMapping("/codenavi/api/v1/openapi.json")
    fun openApiDocument(): ResponseEntity<ByteArray> =
        ResponseEntity.ok()
            .contentType(JSON_UTF8)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .body(openApiPayload)

    @GetMapping("/codenavi/api/v1/system/metrics", "/system/metrics", "/metrics")
    fun metrics(): ResponseEntity<String> {
        val registry = meterRegistry
        val payload = if (registry is PrometheusMeterRegistry) {
            registry.scrape()
        } else {
            renderFallback(registry)
        }
        return ResponseEntity.ok()
            .contentType(PROMETHEUS_MEDIA_TYPE)
            .header(HttpHeaders.CACHE_CONTROL, "no-store")
            .body(payload)
    }

    private fun renderFallback(registry: MeterRegistry?): String {
        val sb = StringBuilder(512)
        registry?.meters?.sortedWith(compareBy({ it.id.name }, { it.id.tags.toString() }))?.forEach { meter ->
            val name = sanitizeMetricName(meter.id.name)
            val labels = formatTags(meter.id.tags.map { it.key to it.value })
            when (meter) {
                is Gauge -> {
                    sb.append("# TYPE ").append(name).append(" gauge\n")
                    sb.append(name).append(labels).append(' ').append(meter.value()).append('\n')
                }
                is Counter -> {
                    val counterName = if (name.endsWith("_total")) name else "${name}_total"
                    sb.append("# TYPE ").append(counterName).append(" counter\n")
                    sb.append(counterName).append(labels).append(' ').append(meter.count()).append('\n')
                }
                is Timer -> {
                    sb.append("# TYPE ").append(name).append(" summary\n")
                    sb.append(name).append("_count").append(labels).append(' ').append(meter.count()).append('\n')
                    sb.append(name).append("_seconds_sum").append(labels).append(' ')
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

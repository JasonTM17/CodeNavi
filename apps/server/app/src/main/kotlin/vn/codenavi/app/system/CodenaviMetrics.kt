package vn.codenavi.app.system

import io.micrometer.core.instrument.Counter
import io.micrometer.core.instrument.Gauge
import io.micrometer.core.instrument.Meter
import io.micrometer.core.instrument.MeterRegistry
import io.micrometer.core.instrument.Timer
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * C22/RT-08: bounded-cardinality application metrics owned by Spring Micrometer.
 *
 * Emits the 9 app-owned families from `observability-slo-v1.json` plus the Spring-owned
 * `codenavi_outbox_lag_seconds` gauge (216 theoretical series, well under the <= 400 ceiling).
 * The 10 `pg17-ha-target` DB/Patroni families are intentionally NOT emitted here: they are
 * delegated to postgres_exporter with a dedicated pg_monitor role in HA deployments.
 * No uid, recordId, traceId or raw URL is ever used as a tag.
 */
class CodenaviMetrics(
    private val registry: MeterRegistry,
) {
    private val stageTimers = ConcurrentHashMap<String, Timer>()
    private val stageErrors = ConcurrentHashMap<String, Counter>()
    private val verdictCounters = ConcurrentHashMap<String, Counter>()
    private val systemErrorRatios = ConcurrentHashMap<String, AtomicReference<Double>>()
    private val queueOldestAges = ConcurrentHashMap<String, AtomicReference<Double>>()
    private val hikariConnections = ConcurrentHashMap<String, AtomicReference<Double>>()
    private val hikariTimeouts = ConcurrentHashMap<String, Counter>()
    private val outboxLag = AtomicReference(0.0)
    private val projectionLag = AtomicReference(0.0)
    private val httpTimers = ConcurrentHashMap<String, Timer>()

    init {
        registerAllBoundedSeries()
    }

    fun recordStageDuration(stage: String, durationSeconds: Double) {
        val safeStage = stageOrFallback(stage)
        stageTimers[safeStage]?.record(
            (durationSeconds.coerceAtLeast(0.0) * NANOS_PER_SECOND).toLong(),
            java.util.concurrent.TimeUnit.NANOSECONDS,
        )
    }

    fun recordStageError(stage: String, errorClass: String) {
        val key = "${stageOrFallback(stage)}|${errorClassOrFallback(errorClass)}"
        stageErrors[key]?.increment()
    }

    fun recordSubmissionVerdict(mode: String, verdict: String) {
        val key = "${modeOrFallback(mode)}|${verdictOrFallback(verdict)}"
        verdictCounters[key]?.increment()
    }

    fun recordHttpRequestDuration(route: String, durationSeconds: Double) {
        val safeRoute = routeOrFallback(route)
        httpTimers[safeRoute]?.record(
            (durationSeconds.coerceAtLeast(0.0) * NANOS_PER_SECOND).toLong(),
            java.util.concurrent.TimeUnit.NANOSECONDS,
        )
    }

    fun recordHikariTimeout(pool: String) {
        hikariTimeouts[poolOrFallback(pool)]?.increment()
    }

    fun setHikariConnections(pool: String, state: String, value: Double) {
        hikariConnections["${poolOrFallback(pool)}|${stateOrFallback(state)}"]?.set(value.coerceAtLeast(0.0))
    }

    fun setOutboxLagSeconds(seconds: Double) {
        outboxLag.set(seconds.coerceAtLeast(0.0))
    }

    fun setProjectionLagSeconds(seconds: Double) {
        projectionLag.set(seconds.coerceAtLeast(0.0))
    }

    fun setJudgeSystemErrorRatio(mode: String, ratio: Double) {
        systemErrorRatios[modeOrFallback(mode)]?.set(ratio.coerceIn(0.0, 1.0))
    }

    fun setJudgeQueueOldestAgeSeconds(mode: String, seconds: Double) {
        queueOldestAges[modeOrFallback(mode)]?.set(seconds.coerceAtLeast(0.0))
    }

    private fun registerAllBoundedSeries() {
        // Both timers publish a Prometheus `_bucket` family, but only on the explicit SLO bounds
        // declared in `observability-slo-v1.json`, never `publishPercentileHistogram`:
        // this costs 5 x (8 le + +Inf) = 45 and 7 x (7 le + +Inf) = 56 bucket series, while the
        // default percentile histogram measures 69 bucket lines per label set (68 le + +Inf),
        // i.e. 69 x (5 + 7) = 828 bucket series and a breach of the contract's <= 400 ceiling.
        // `_count`/`_sum`/`_max` and the family names are untouched, so dashboards keep working.
        for (stage in STAGES) {
            stageTimers[stage] = Timer.builder(STAGE_DURATION)
                .description("Local monotonic duration per pipeline stage (5 stages).")
                .tag("stage", stage)
                .serviceLevelObjectives(*STAGE_BUCKETS.map { Duration.ofMillis((it * 1000).toLong()) }.toTypedArray())
                .register(registry)
        }
        for (stage in STAGES) {
            for (errorClass in ERROR_CLASSES) {
                stageErrors["$stage|$errorClass"] = Counter.builder(STAGE_ERRORS)
                    .description("Stage outcomes by bounded errorClass enum (never learner messages).")
                    .tags("stage", stage, "errorClass", errorClass)
                    .register(registry)
            }
        }
        for (mode in MODES) {
            for (verdict in VERDICTS) {
                verdictCounters["$mode|$verdict"] = Counter.builder(SUBMISSION_VERDICTS)
                    .description("Verdict counter separating SE from WA/CE/TLE.")
                    .tags("mode", mode, "verdict", verdict)
                    .register(registry)
            }
            val ratioRef = AtomicReference(0.0)
            systemErrorRatios[mode] = ratioRef
            Gauge.builder(JUDGE_SYSTEM_ERROR_RATIO) { ratioRef.get() }
                .description("Infrastructure SE ratio per mode, separated from WA/CE/TLE.")
                .tag("mode", mode)
                .register(registry)
            val ageRef = AtomicReference(0.0)
            queueOldestAges[mode] = ageRef
            Gauge.builder(JUDGE_QUEUE_OLDEST_AGE) { ageRef.get() }
                .description("Oldest unclaimed task age by mode.")
                .tag("mode", mode)
                .register(registry)
        }
        for (route in ROUTES) {
            httpTimers[route] = Timer.builder(HTTP_O1_DURATION)
                .description("O1 HTTP read/submit duration on fixed exact allowlist routes only.")
                .tag("route", route)
                .serviceLevelObjectives(*HTTP_BUCKETS.map { Duration.ofMillis((it * 1000).toLong()) }.toTypedArray())
                .register(registry)
        }
        for (pool in POOLS) {
            for (state in HIKARI_STATES) {
                val ref = AtomicReference(0.0)
                hikariConnections["$pool|$state"] = ref
                Gauge.builder(HIKARI_CONNECTIONS) { ref.get() }
                    .description("HikariCP active/pending/idle connections per bulkhead pool.")
                    .tags("pool", pool, "state", state)
                    .register(registry)
            }
            hikariTimeouts[pool] = Counter.builder(HIKARI_CONNECTION_TIMEOUT_TOTAL)
                .description("HikariCP connection acquisition timeouts per pool.")
                .tag("pool", pool)
                .register(registry)
        }
        Gauge.builder(PROJECTION_LAG) { projectionLag.get() }
            .description("Lag from settlement commit to projection readable.")
            .register(registry)
        Gauge.builder(OUTBOX_LAG) { outboxLag.get() }
            .description("Transactional outbox dispatch lag in seconds.")
            .register(registry)
    }

    private fun stageOrFallback(value: String?): String = value?.takeIf { it in STAGES } ?: "display"

    private fun errorClassOrFallback(value: String?): String = value?.takeIf { it in ERROR_CLASSES } ?: "none"

    private fun modeOrFallback(value: String?): String = value?.takeIf { it in MODES } ?: "other"

    private fun verdictOrFallback(value: String?): String = value?.takeIf { it in VERDICTS } ?: "other"

    private fun routeOrFallback(value: String?): String = value?.takeIf { it in ROUTES } ?: "other"

    private fun poolOrFallback(value: String?): String = value?.takeIf { it in POOLS } ?: "api"

    private fun stateOrFallback(value: String?): String = value?.takeIf { it in HIKARI_STATES } ?: "idle"

    companion object {
        val STAGES = listOf("admission", "queue", "execute", "finalize", "display")
        val ERROR_CLASSES = listOf("none", "timeout", "resource_exhausted", "upstream_unavailable", "validation_rejected")
        val MODES = listOf("stdin_stdout", "function", "class_sequence", "sql_query", "system_design", "design_pattern", "other")
        val VERDICTS = listOf("AC", "WA", "CE", "TLE", "SE", "other")
        val ROUTES = listOf(
            "/codenavi/api/v1/problems",
            "/codenavi/api/v1/submissions",
            "/codenavi/api/v1/leaderboard",
            "/codenavi/api/v1/leaderboard/practice",
            "/codenavi/api/v1/game/weekly",
            "/codenavi/api/v1/game/profile",
            "other",
        )
        val POOLS = listOf("api", "worker")
        val HIKARI_STATES = listOf("active", "pending", "idle")
        val STAGE_BUCKETS = doubleArrayOf(0.05, 0.1, 0.25, 0.4, 0.75, 1.0, 2.5, 5.0)
        val HTTP_BUCKETS = doubleArrayOf(0.05, 0.1, 0.2, 0.4, 0.75, 1.5, 3.0)

        const val STAGE_DURATION = "codenavi_pipeline_stage_duration_seconds"
        const val STAGE_ERRORS = "codenavi_pipeline_stage_errors_total"
        const val SUBMISSION_VERDICTS = "codenavi_pipeline_submission_verdicts_total"
        const val JUDGE_SYSTEM_ERROR_RATIO = "codenavi_judge_system_error_ratio"
        const val JUDGE_QUEUE_OLDEST_AGE = "codenavi_judge_queue_oldest_age_seconds"
        const val HTTP_O1_DURATION = "codenavi_http_o1_request_duration_seconds"
        const val HIKARI_CONNECTIONS = "codenavi_hikari_connections"
        const val HIKARI_CONNECTION_TIMEOUT_TOTAL = "codenavi_hikari_connection_timeout_total"
        const val OUTBOX_LAG = "codenavi_outbox_lag_seconds"
        const val PROJECTION_LAG = "codenavi_projection_lag_seconds"
        private const val NANOS_PER_SECOND = 1_000_000_000.0

        /** All Spring-emitted application families (9 SLO catalog families + outbox lag). */
        val APPLICATION_FAMILIES = listOf(
            STAGE_DURATION,
            STAGE_ERRORS,
            SUBMISSION_VERDICTS,
            JUDGE_SYSTEM_ERROR_RATIO,
            JUDGE_QUEUE_OLDEST_AGE,
            HTTP_O1_DURATION,
            HIKARI_CONNECTIONS,
            HIKARI_CONNECTION_TIMEOUT_TOTAL,
            PROJECTION_LAG,
            OUTBOX_LAG,
        )

        /** 10 pg17-ha-target families explicitly left to postgres_exporter/pg_monitor (never faked here). */
        val HA_DELEGATED_FAMILIES = listOf(
            "codenavi_pg_stat_statements_mean_exec_seconds",
            "codenavi_pg_stat_statements_calls_total",
            "codenavi_pg_stat_io_latency_seconds",
            "codenavi_pg_datfrozenxid_age",
            "codenavi_patroni_sync_replication_lag_seconds",
            "codenavi_pg_synchronous_commit_wait_seconds",
            "codenavi_pg_dead_tuples",
            "codenavi_pg_dead_tuple_ratio",
            "codenavi_pg_autovacuum_lag_seconds",
            "codenavi_pg_stat_replication_lag_seconds",
        )
    }
}

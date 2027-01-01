package vn.codenavi.app.system

import io.micrometer.prometheusmetrics.PrometheusConfig
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class CodenaviMetricsTest {

    @Test
    fun `metrics expose all bounded application families with SLO buckets under 400 series`() {
        val registry = PrometheusMeterRegistry(PrometheusConfig.DEFAULT)
        val metrics = CodenaviMetrics(registry)
        metrics.recordStageDuration("admission", 0.2)
        metrics.recordStageError("execute", "timeout")
        metrics.recordSubmissionVerdict("sql_query", "SE")
        metrics.recordHttpRequestDuration("/codenavi/api/v1/submissions", 0.3)
        metrics.recordHttpRequestDuration("https://evil.invalid/uid=123", 0.1)
        metrics.recordHikariTimeout("api")
        metrics.setHikariConnections("api", "active", 3.0)
        metrics.setOutboxLagSeconds(2.0)
        metrics.setProjectionLagSeconds(1.0)
        metrics.setJudgeSystemErrorRatio("sql_query", 0.1)
        metrics.setJudgeQueueOldestAgeSeconds("sql_query", 4.0)

        val scrape = registry.scrape()
        for (family in CodenaviMetrics.APPLICATION_FAMILIES) {
            assertThat(scrape).contains("# TYPE $family")
            assertThat(scrape).contains("# HELP $family")
        }
        assertThat(scrape).contains("codenavi_pipeline_stage_duration_seconds_bucket")
        assertThat(scrape).contains("codenavi_http_o1_request_duration_seconds_bucket")
        for (le in listOf("0.05", "0.1", "0.2", "0.4", "0.75", "1.5", "3.0")) {
            assertThat(scrape).contains("codenavi_http_o1_request_duration_seconds_bucket{route=\"/codenavi/api/v1/submissions\",le=\"$le\"}")
        }
        assertThat(scrape).contains("route=\"other\"")
        assertThat(scrape).doesNotContain("uid=")
        assertThat(scrape).doesNotContain("recordId=")
        assertThat(scrape).doesNotContain("evil.invalid")
        // HA families belong to postgres_exporter/pg_monitor, never faked by Spring.
        for (family in CodenaviMetrics.HA_DELEGATED_FAMILIES) {
            assertThat(scrape).doesNotContain("# TYPE $family")
        }
        assertThat(scrape).doesNotContain("codenavi_pg_stat_statements")
        assertThat(scrape).doesNotContain("codenavi_patroni_")

        val seriesCount = scrape.lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.startsWith("#") }
            .count()
        assertThat(seriesCount).isLessThanOrEqualTo(400)
        assertThat(seriesCount).isGreaterThan(200)
    }

    /**
     * Asserts the text a `/metrics` scrape would return: the two timer families must stay
     * Prometheus `histogram` types whose `_bucket` families carry only the contract SLO bounds
     * (plus `le="+Inf"`), observations must land in the right cumulative buckets, and the
     * `_count` / `_sum` semantics stay intact so no dashboard breaks.
     */
    @Test
    fun `timer families expose histogram buckets on contract SLO bounds in the scrape text`() {
        val registry = PrometheusMeterRegistry(PrometheusConfig.DEFAULT)
        val metrics = CodenaviMetrics(registry)
        metrics.recordStageDuration("admission", 0.2)
        metrics.recordStageDuration("execute", 3.5)
        metrics.recordHttpRequestDuration("/codenavi/api/v1/submissions", 0.3)
        metrics.recordHttpRequestDuration("/codenavi/api/v1/problems", 0.9)

        val scrape = registry.scrape()
        val stageFamily = CodenaviMetrics.STAGE_DURATION
        val httpFamily = CodenaviMetrics.HTTP_O1_DURATION
        val stageLe = CodenaviMetrics.STAGE_BUCKETS.map { it.toString() } + "+Inf"
        val httpLe = CodenaviMetrics.HTTP_BUCKETS.map { it.toString() } + "+Inf"

        assertThat(scrape).contains("# TYPE $stageFamily histogram")
        assertThat(scrape).contains("# TYPE $httpFamily histogram")

        fun exposes(line: String) = assertThat(scrape).contains(line)

        for (stage in CodenaviMetrics.STAGES) {
            for (le in stageLe) exposes("""${stageFamily}_bucket{stage="$stage",le="$le"}""")
        }
        for (route in CodenaviMetrics.ROUTES) {
            for (le in httpLe) exposes("""${httpFamily}_bucket{route="$route",le="$le"}""")
        }

        val series = scrape.lineSequence().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }.toList()
        assertThat(series.count { it.startsWith("${stageFamily}_bucket{") })
            .isEqualTo(CodenaviMetrics.STAGES.size * stageLe.size)
        assertThat(series.count { it.startsWith("${httpFamily}_bucket{") })
            .isEqualTo(CodenaviMetrics.ROUTES.size * httpLe.size)

        // Cumulative bucket placement for a 0.2 s and a 3.5 s observation.
        exposes("""${stageFamily}_bucket{stage="admission",le="0.1"} 0""")
        exposes("""${stageFamily}_bucket{stage="admission",le="0.25"} 1""")
        exposes("""${stageFamily}_bucket{stage="admission",le="+Inf"} 1""")
        exposes("""${stageFamily}_bucket{stage="execute",le="2.5"} 0""")
        exposes("""${stageFamily}_bucket{stage="execute",le="5.0"} 1""")

        // `+Inf` equals `_count`, and `_sum` keeps its seconds semantics.
        exposes("""${stageFamily}_count{stage="admission"} 1""")
        exposes("""${stageFamily}_sum{stage="admission"} 0.2""")
        exposes("""${httpFamily}_count{route="/codenavi/api/v1/problems"} 1""")
        exposes("""${httpFamily}_sum{route="/codenavi/api/v1/problems"} 0.9""")
    }

    @Test
    fun `hostile label values collapse into bounded enums and never create new series`() {
        val registry = PrometheusMeterRegistry(PrometheusConfig.DEFAULT)
        val metrics = CodenaviMetrics(registry)
        val before = registry.meters.size
        metrics.recordStageDuration("uid=42", 0.1)
        metrics.recordStageError("uid=42", "recordId=xyz")
        metrics.recordSubmissionVerdict("raw_url", "uid")
        metrics.recordHttpRequestDuration("/codenavi/api/v1/submissions/123?uid=42", 0.1)
        metrics.setHikariConnections("pool-xyz", "state-xyz", 1.0)
        metrics.recordHikariTimeout("pool-xyz")
        val scrape = registry.scrape()
        assertThat(registry.meters.size).isEqualTo(before)
        assertThat(scrape).doesNotContain("uid=42")
        assertThat(scrape).doesNotContain("recordId=xyz")
        assertThat(scrape).doesNotContain("pool-xyz")
        assertThat(scrape).contains("route=\"other\"")
    }
}

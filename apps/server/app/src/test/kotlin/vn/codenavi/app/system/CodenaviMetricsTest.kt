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

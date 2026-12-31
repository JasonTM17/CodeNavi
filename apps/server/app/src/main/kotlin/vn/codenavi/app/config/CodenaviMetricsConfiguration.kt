package vn.codenavi.app.config

import io.micrometer.core.instrument.MeterRegistry
import io.micrometer.core.instrument.config.MeterFilter
import org.springframework.boot.actuate.autoconfigure.metrics.MeterRegistryCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import vn.codenavi.app.system.CodenaviMetrics

/**
 * C22/RT-08: keep the Prometheus registry strictly bounded to CodeNavi application families.
 * Auto-configured JVM/system/http binders are denied so total series stay far below 400 and
 * no raw URL tag (http.server.requests uri) can explode cardinality.
 */
@Configuration
class CodenaviMetricsConfiguration {

    @Bean
    fun codenaviOnlyMeterFilter(): MeterFilter =
        MeterFilter.deny { id -> !id.name.startsWith("codenavi_") }

    @Bean
    fun codenaviOnlyRegistryCustomizer(): MeterRegistryCustomizer<MeterRegistry> =
        MeterRegistryCustomizer { registry ->
            registry.config().meterFilter(MeterFilter.deny { id -> !id.name.startsWith("codenavi_") })
        }

    @Bean
    fun codenaviMetrics(registry: MeterRegistry): CodenaviMetrics = CodenaviMetrics(registry)
}

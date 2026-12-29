package vn.codenavi.app.seed

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.ApplicationRunner
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import vn.codenavi.app.system.StartupReadinessGate
import java.nio.file.Files
import java.nio.file.Path

@Configuration
@Profile("local-judge")
class LocalJudgeSeedConfiguration {
    private val logger = LoggerFactory.getLogger(LocalJudgeSeedConfiguration::class.java)

    @Bean
    fun startupReadinessGate(
        @Value("\${codenavi.local-content-root:}") contentRoot: String,
    ): StartupReadinessGate = StartupReadinessGate(initiallyReady = contentRoot.isBlank())

    @Bean
    fun localJudgeSeed(
        seeder: ContentSeedService,
        readinessGate: StartupReadinessGate,
        @Value("\${codenavi.local-content-root:}") contentRoot: String,
    ): ApplicationRunner = ApplicationRunner {
        if (contentRoot.isNotBlank()) {
            readinessGate.markPending()
            try {
                val root = Path.of(contentRoot)
                require(root.isAbsolute && Files.isDirectory(root.resolve("content/problems"))) {
                    "local-judge content root must contain content/problems and be absolute"
                }
                val result = seeder.seedFromRepo(root)
                check(result.byPillar.values.all { it > 0 }) { "local-judge requires content for all four pillars" }
                readinessGate.markReady()
                logger.info("local-judge content seed ready: problems={}", result.problemsSeeded)
            } catch (ex: Throwable) {
                readinessGate.markFailed(ex)
                logger.error("local-judge content seed failed; keeping /readyz unavailable", ex)
                throw ex
            }
        } else {
            readinessGate.markReady()
        }
    }
}

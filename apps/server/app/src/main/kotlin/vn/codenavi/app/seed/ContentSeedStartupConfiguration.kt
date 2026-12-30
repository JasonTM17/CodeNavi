package vn.codenavi.app.seed

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.ApplicationRunner
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import java.nio.file.Files
import java.nio.file.Path

/**
 * Optional idempotent startup content seeder for containerized deployments where
 * `local-judge` profile is not active. Controlled via `CODENAVI_CONTENT_SEED_ON_STARTUP`.
 */
@Configuration
@ConditionalOnProperty(prefix = "codenavi", name = ["content-seed-on-startup"], havingValue = "true")
@ConditionalOnMissingBean(name = ["localJudgeSeed"])
class ContentSeedStartupConfiguration {
    private val logger = LoggerFactory.getLogger(ContentSeedStartupConfiguration::class.java)

    @Bean
    fun startupContentSeed(
        seeder: ContentSeedService,
        @Value("\${codenavi.local-content-root:}") contentRoot: String,
    ): ApplicationRunner = ApplicationRunner {
        val trimmed = contentRoot.trim()
        if (trimmed.isEmpty()) {
            logger.info("startup content seed skipped: codenavi.local-content-root is blank")
            return@ApplicationRunner
        }
        val root = Path.of(trimmed).toAbsolutePath().normalize()
        if (!Files.isDirectory(root.resolve("content/problems"))) {
            logger.warn("startup content seed skipped: content/problems missing under {}", root)
            return@ApplicationRunner
        }
        val summary = seeder.seedFromRepo(root)
        logger.info("startup content seed ready: problems={} byPillar={}", summary.problemsSeeded, summary.byPillar)
    }
}

package vn.codenavi.app.seed

import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.ApplicationRunner
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import java.nio.file.Files
import java.nio.file.Path

@Configuration
@Profile("local-judge")
class LocalJudgeSeedConfiguration {
    @Bean
    fun localJudgeSeed(
        seeder: ContentSeedService,
        @Value("\${codenavi.local-content-root:}") contentRoot: String,
    ): ApplicationRunner = ApplicationRunner {
        if (contentRoot.isNotBlank()) {
            val root = Path.of(contentRoot)
            require(root.isAbsolute && Files.isDirectory(root.resolve("content/problems"))) {
                "local-judge content root must contain content/problems and be absolute"
            }
            val result = seeder.seedFromRepo(root)
            check(result.byPillar.values.all { it > 0 }) { "local-judge requires content for all four pillars" }
        }
    }
}

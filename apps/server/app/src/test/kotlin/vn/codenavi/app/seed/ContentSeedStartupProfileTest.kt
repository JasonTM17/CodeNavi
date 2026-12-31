package vn.codenavi.app.seed

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.boot.env.YamlPropertySourceLoader
import org.springframework.core.io.ClassPathResource

/**
 * LBUG-04 regression: a fresh dev/local PostgreSQL 17 checkout must boot with the Git content
 * catalog seeded, while the base document (production) keeps seeding opt-in. An explicit
 * `CODENAVI_CONTENT_SEED_ON_STARTUP` value still overrides the profile default.
 */
class ContentSeedStartupProfileTest {

    @Test
    fun `base document keeps startup seeding off and dev or local turns it on`() {
        val sources = YamlPropertySourceLoader().load("application", ClassPathResource("application.yml"))
        val base = sources.filterNot { it.containsProperty(PROFILE_KEY) }
        assertThat(base).`as`("exactly one unprofiled base document").hasSize(1)
        assertThat(seedDefault(base.single().getProperty(SEED_KEY)))
            .`as`("production/default startup seeding stays opt-in")
            .isEqualTo("false")

        val devLocal = sources.filter { source ->
            val profile = source.getProperty(PROFILE_KEY) as? String ?: return@filter false
            profile.contains("dev") && profile.contains("local")
        }
        assertThat(devLocal).`as`("a dev|local profile document exists").isNotEmpty
        assertThat(devLocal.map { seedDefault(it.getProperty(SEED_KEY)) })
            .`as`("dev and local seed the catalog on startup")
            .contains("true")
    }

    /** `${CODENAVI_CONTENT_SEED_ON_STARTUP:true}` -> `true`: the env-unset default. */
    private fun seedDefault(raw: Any?): String? {
        val text = raw?.toString() ?: return null
        if (!text.startsWith("\${CODENAVI_CONTENT_SEED_ON_STARTUP:")) return text
        return text.removePrefix("\${CODENAVI_CONTENT_SEED_ON_STARTUP:").removeSuffix("}")
    }

    private companion object {
        const val PROFILE_KEY = "spring.config.activate.on-profile"
        const val SEED_KEY = "codenavi.content-seed-on-startup"
    }
}

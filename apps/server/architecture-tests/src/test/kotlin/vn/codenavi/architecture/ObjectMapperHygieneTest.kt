package vn.codenavi.architecture

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path

/**
 * PROF-01 contract: exactly one configured Jackson `ObjectMapper` per concern.
 *
 * Production code must receive its mapper from dependency injection
 * (`AppConfiguration#objectMapper`) so every controller, repository and client shares the same
 * `KotlinModule` + `JavaTimeModule` + `WRITE_DATES_AS_TIMESTAMPS=false` semantics. The only
 * permitted construction sites are:
 *
 *  * `app/config/AppConfiguration` — the single Spring bean, and
 *  * `platform/domain/CanonicalJson` — the immutable deterministic digest factory.
 *
 * A raw `ObjectMapper()` silently diverges from the bean (no Java 8 date/time support, epoch
 * timestamps instead of ISO-8601, default include semantics), so an ETag/audit digest computed
 * with a raw mapper is not the digest of the representation the server actually serves.
 *
 * Pure source scan: no Spring context, no database, no Docker.
 */
class ObjectMapperHygieneTest {
    private val serverRoot: Path = findServerRoot()

    private val allowedConstructionSites = setOf(
        "app/src/main/kotlin/vn/codenavi/app/config/AppConfiguration.kt",
        "platform/src/main/kotlin/vn/codenavi/platform/domain/CanonicalJson.kt",
    )

    private val excludedDirs = setOf("build", ".gradle", ".kotlin")

    /** Matches `ObjectMapper()`, `ObjectMapper(`, `new ObjectMapper(` but not `objectMapper()`. */
    private val rawConstructorPattern = Regex("""\bObjectMapper\(\s*\)""")
    private val rawJavaConstructorPattern = Regex("""\bnew\s+ObjectMapper\b""")

    @Test
    fun `raw ObjectMapper constructions are confined to the configured bean and canonical digest factory`() {
        val violations = mutableListOf<String>()
        for (root in scanRoots()) {
            for (file in kotlinFiles(root)) {
                val relative = relativePath(file)
                val source = stripComments(Files.readString(file))
                if (!rawConstructorPattern.containsMatchIn(source) && !rawJavaConstructorPattern.containsMatchIn(source)) {
                    continue
                }
                if (relative !in allowedConstructionSites) {
                    violations += "$relative constructs its own ObjectMapper; inject the configured bean instead"
                }
            }
        }
        assertThat(violations)
            .describedAs("PROF-01 object-mapper hygiene violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `negative fixture proves the scanner catches a raw mapper outside the allowlist`() {
        val sample = "class RogueController(private val mapper: ObjectMapper = ObjectMapper())"
        assertThat(rawConstructorPattern.containsMatchIn(sample)).isTrue()
        assertThat(rawJavaConstructorPattern.containsMatchIn("class Rogue { val m = new ObjectMapper(); }")).isTrue()
        assertThat("modules/catalog/src/main/kotlin/vn/codenavi/catalog/controller/Rogue.kt")
            .isNotIn(allowedConstructionSites)
        assertThat("app/src/main/kotlin/vn/codenavi/app/config/AppConfiguration.kt")
            .isIn(allowedConstructionSites)
    }

    private fun scanRoots(): List<Path> {
        val moduleRoots = Files.newDirectoryStream(serverRoot.resolve("modules")).use { stream ->
            stream.map { it }
        }
        return moduleRoots.map { it.resolve("src/main/kotlin") } +
            listOf("app", "platform").map { serverRoot.resolve(it).resolve("src/main/kotlin") }
    }

    private fun kotlinFiles(root: Path): List<Path> {
        if (!Files.isDirectory(root)) return emptyList()
        Files.walk(root).use { stream ->
            return stream
                .filter { Files.isRegularFile(it) }
                .filter { it.fileName.toString().endsWith(".kt") }
                .filter { path -> path.none { it.toString() in excludedDirs } }
                .toList()
        }
    }

    private fun stripComments(source: String): String =
        source
            .replace(Regex("""/\*[\s\S]*?\*/"""), "")
            .lineSequence()
            .map { line -> line.substringBefore("//") }
            .joinToString("\n")

    private fun relativePath(path: Path): String =
        serverRoot.relativize(path).toString().replace('\\', '/')

    private fun findServerRoot(): Path {
        val starts = listOfNotNull(
            System.getProperty("user.dir")?.let { Path.of(it).toAbsolutePath().normalize() },
            Path.of("").toAbsolutePath().normalize(),
        ).distinct()
        for (start in starts) {
            var current: Path? = start
            while (current != null) {
                if (Files.isRegularFile(current.resolve("settings.gradle.kts")) &&
                    Files.isDirectory(current.resolve("modules"))
                ) {
                    return current
                }
                current = current.parent
            }
        }
        error("Cannot locate apps/server root from $starts")
    }
}

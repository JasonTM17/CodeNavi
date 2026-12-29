package vn.codenavi.architecture

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.stream.Collectors

/**
 * Durable source-layout and layer-boundary contract for `apps/server` business modules and the app layer.
 *
 * Pure filesystem/source scanning: no Spring context, no database, no Docker. The server root is located by
 * walking up from the test working directory until `settings.gradle.kts` and `modules/` are found.
 */
class ModuleFolderStructureTest {
    private val serverRoot: Path = findServerRoot()

    private val modulesDir: Path
        get() = serverRoot.resolve("modules")

    private val expectedModules = setOf(
        "audit", "authoring", "catalog", "contest", "game",
        "identity", "judging", "leaderboard", "learning", "submission", "support", "tutor",
    )

    /** Modules that own pure domain policy/rules and must keep a dedicated `domain/` package. */
    private val modulesWithDomainPolicy = setOf(
        "audit", "contest", "game", "judging", "leaderboard", "support", "tutor",
    )

    /** Extracted internal modules that do not expose HTTP controllers directly yet. */
    private val modulesWithoutHttpController = setOf("learning", "support")

    private val knownDbSchemas = expectedModules + "platform"

    // Temporary baseline for legacy cross-schema SQL reads removed by server-arch.
    private val legacyCrossSchemaSqlBaseline = setOf(
        "modules/game/src/main/kotlin/vn/codenavi/game/infrastructure/postgres/PostgresGameRepository.kt -> submission.records",
        "modules/game/src/main/kotlin/vn/codenavi/game/infrastructure/postgres/PostgresGameRepository.kt -> identity.users",
        "modules/game/src/main/kotlin/vn/codenavi/game/infrastructure/postgres/PostgresGameRepository.kt -> leaderboard.user_profiles",
        "modules/judging/src/main/kotlin/vn/codenavi/judging/infrastructure/postgres/PostgresJudgingRepository.kt -> submission.records",
        "modules/leaderboard/src/main/kotlin/vn/codenavi/leaderboard/infrastructure/postgres/PostgresLeaderboardRepository.kt -> submission.records",
        "modules/leaderboard/src/main/kotlin/vn/codenavi/leaderboard/infrastructure/postgres/PostgresLeaderboardRepository.kt -> catalog.problems",
        "modules/leaderboard/src/main/kotlin/vn/codenavi/leaderboard/infrastructure/postgres/PostgresLeaderboardRepository.kt -> identity.users",
    )

    private val excludedDirs = setOf("build", ".gradle", ".kotlin")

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
        error("Cannot locate apps/server root (settings.gradle.kts + modules/) from $starts")
    }

    private fun businessModules(): List<String> {
        require(Files.isDirectory(modulesDir)) { "Missing modules directory: $modulesDir" }
        return Files.newDirectoryStream(modulesDir).use { stream ->
            stream.map { it.fileName.toString() }
                .filter { name ->
                    Files.isDirectory(modulesDir.resolve(name)) && name != "src" && name !in excludedDirs &&
                        !name.startsWith(".")
                }
                .sorted()
        }
    }

    private fun moduleRoot(module: String): Path = modulesDir.resolve(module)

    private fun moduleKotlinRoot(module: String): Path =
        moduleRoot(module).resolve("src/main/kotlin/vn/codenavi/$module")

    private fun kotlinFiles(dir: Path): List<Path> {
        if (!Files.isDirectory(dir)) return emptyList()
        return Files.walk(dir).use { stream ->
            stream
                .filter { Files.isRegularFile(it) && it.fileName.toString().endsWith(".kt") }
                .filter { path ->
                    val relative = dir.relativize(path)
                    relative.none { segment -> segment.toString() in excludedDirs }
                }
                .sorted()
                .collect(Collectors.toList())
        }
    }

    private fun readText(path: Path): String = Files.readString(path).replace("\r\n", "\n")

    private fun importsOf(text: String): List<String> =
        text.lineSequence().map { it.trim() }.filter { it.startsWith("import ") }.toList()

    private fun relativePath(path: Path): String = serverRoot.relativize(path).toString().replace('\\', '/')

    private fun stripComments(text: String): String {
        val withoutBlock = Regex("""/\*[\s\S]*?\*/""").replace(text, "")
        return withoutBlock.lineSequence().joinToString("\n") { it.substringBefore("//") }
    }

    private fun restControllerClasses(text: String): List<Triple<String, String, String>> {
        val result = mutableListOf<Triple<String, String, String>>()
        var searchFrom = 0
        while (searchFrom < text.length) {
            val annotationIndex = text.indexOf("@RestController", searchFrom)
            if (annotationIndex < 0) break
            searchFrom = annotationIndex + "@RestController".length
            val classMatch = Regex("""\bclass\s+([A-Za-z_][A-Za-z0-9_]*)""").find(text, searchFrom) ?: continue
            val className = classMatch.groupValues[1]
            val headerStart = classMatch.range.last + 1
            val bodyStart = text.indexOf('{', headerStart)
            if (bodyStart < 0) {
                result += Triple(className, text.substring(headerStart), "")
                continue
            }
            val header = text.substring(headerStart, bodyStart)
            val bodyEnd = findMatchingBrace(text, bodyStart)
            result += Triple(className, header, text.substring(bodyStart, bodyEnd))
            searchFrom = bodyEnd
        }
        return result
    }

    private fun findMatchingBrace(text: String, openIndex: Int): Int {
        var depth = 0
        for (index in openIndex until text.length) {
            when (text[index]) {
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) return index + 1
                }
            }
        }
        return text.length
    }

    @Test
    fun `allBusinessModulesHaveLayeredFolders`() {
        val modules = businessModules()
        assertThat(modules)
            .describedAs("Business modules under modules/ must include the expected set; discovered=$modules")
            .containsAll(expectedModules)

        val violations = mutableListOf<String>()
        for (module in modules) {
            val moduleDir = moduleRoot(module)
            if (!Files.isRegularFile(moduleDir.resolve("build.gradle.kts"))) {
                violations += "$module: missing build.gradle.kts"
            }
            val root = moduleKotlinRoot(module)
            val requiredLayers = if (module in modulesWithoutHttpController) {
                listOf("api", "dto", "service", "infrastructure/postgres")
            } else {
                listOf("api", "controller", "dto", "service", "infrastructure/postgres")
            }
            for (layer in requiredLayers) {
                val dir = root.resolve(layer)
                if (!Files.isDirectory(dir)) {
                    violations += "$module: missing folder modules/$module/src/main/kotlin/vn/codenavi/$module/$layer"
                } else if (kotlinFiles(dir).isEmpty()) {
                    violations += "$module: folder modules/$module/src/main/kotlin/vn/codenavi/$module/$layer has no .kt files"
                }
            }
            if (module !in modulesWithoutHttpController) {
                val controllerDir = root.resolve("controller")
                if (Files.isDirectory(controllerDir) &&
                    kotlinFiles(controllerDir).none { readText(it).contains("@RestController") }
                ) {
                    violations += "$module: controller/ has no @RestController source file"
                }
            }
            if (module in modulesWithDomainPolicy) {
                val domainDir = root.resolve("domain")
                if (!Files.isDirectory(domainDir)) {
                    violations += "$module: missing folder modules/$module/src/main/kotlin/vn/codenavi/$module/domain (pure domain policy required)"
                } else if (kotlinFiles(domainDir).isEmpty()) {
                    violations += "$module: folder modules/$module/src/main/kotlin/vn/codenavi/$module/domain has no .kt files"
                }
            }
        }
        assertThat(violations)
            .describedAs("Module folder layout violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `controllersDoNotImportInfrastructureOrSqlDirectly`() {
        val violations = mutableListOf<String>()
        val forbiddenImportFragments = listOf(
            ".infrastructure.",
            ".repository.",
            "java.sql.",
            "javax.sql.",
            "org.springframework.jdbc.",
        )
        val injectedTypeRegex = Regex(""":\s*(?:[A-Za-z0-9_.]+\.)*[A-Z][A-Za-z0-9_]*(?:Service|Api|Port)\b""")
        val fieldInjectedRegex = Regex(
            """@(?:Autowired|Inject)\b[\s\S]{0,200}?:\s*[A-Za-z0-9_.]*\b[A-Za-z_][A-Za-z0-9_]*(?:Service|Api|Port)\b""",
        )

        for (module in businessModules()) {
            for (file in kotlinFiles(moduleKotlinRoot(module).resolve("controller"))) {
                val text = readText(file)
                val rel = relativePath(file)
                for (importLine in importsOf(text)) {
                    val hit = forbiddenImportFragments.firstOrNull { importLine.contains(it) }
                    if (hit != null) {
                        violations += "$rel: forbidden controller import ($hit): $importLine"
                    }
                }
                if (text.contains("JdbcClient")) {
                    violations += "$rel: controller references JdbcClient directly"
                }
                if (text.contains("@RestController")) {
                    val controllers = restControllerClasses(text)
                    if (controllers.isEmpty()) {
                        violations += "$rel: @RestController present but controller class could not be parsed"
                    }
                    for ((className, header, body) in controllers) {
                        val constructorInjected = injectedTypeRegex.containsMatchIn(header)
                        val fieldInjected = fieldInjectedRegex.containsMatchIn(body)
                        if (!constructorInjected && !fieldInjected) {
                            violations += "$rel: @RestController $className does not inject any *Service, *Api or *Port collaborator"
                        }
                    }
                }
            }
        }
        assertThat(violations)
            .describedAs("Controller layering violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `servicesAndApisDoNotImportControllers`() {
        val violations = mutableListOf<String>()
        val controllerImportRegex = Regex("""^import\s+.*\.controller(?:\.|$)""")
        val webAnnotationRegex = Regex(
            """@(?:RestController|Controller|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping|ResponseBody)\b""",
        )
        for (module in businessModules()) {
            val root = moduleKotlinRoot(module)
            for (layer in listOf("api", "domain", "service")) {
                for (file in kotlinFiles(root.resolve(layer))) {
                    val text = readText(file)
                    val rel = relativePath(file)
                    for (importLine in importsOf(text)) {
                        val forbidden = controllerImportRegex.containsMatchIn(importLine) ||
                            importLine.startsWith("import org.springframework.web.") ||
                            importLine.startsWith("import jakarta.servlet.")
                        if (forbidden) {
                            violations += "$rel: forbidden $layer import: $importLine"
                        }
                    }
                    val annotation = webAnnotationRegex.find(text)
                    if (annotation != null) {
                        violations += "$rel: forbidden Spring web annotation ${annotation.value} in $layer layer"
                    }
                }
            }
        }
        assertThat(violations)
            .describedAs("Service/API/domain layer violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `moduleBoundaryImports`() {
        val modules = businessModules()
        val moduleSet = modules.toSet()
        val violations = mutableListOf<String>()
        val importRegex = Regex("""^import\s+vn\.codenavi\.([a-z0-9_]+)(?:\.|$)""")
        val dependencyRegex = Regex("""project\(\s*":modules:([A-Za-z0-9_-]+)"\s*\)""")

        for (module in modules) {
            val buildFile = moduleRoot(module).resolve("build.gradle.kts")
            val buildText = if (Files.isRegularFile(buildFile)) stripComments(readText(buildFile)) else ""
            val declaredDependencies = dependencyRegex.findAll(buildText).map { it.groupValues[1] }.toSet()
            for (dependency in declaredDependencies.sorted()) {
                if (dependency !in moduleSet) {
                    violations += "modules/$module/build.gradle.kts: declares dependency on unknown module ':modules:$dependency'"
                }
            }
            for (file in kotlinFiles(moduleRoot(module))) {
                val rel = relativePath(file)
                for (importLine in importsOf(readText(file))) {
                    val match = importRegex.find(importLine) ?: continue
                    val target = match.groupValues[1]
                    if (target == module || target !in moduleSet) continue
                    if (target !in declaredDependencies) {
                        violations += "$rel: imports vn.codenavi.$target.* but modules/$module/build.gradle.kts " +
                            "does not declare project(\":modules:$target\")"
                    }
                }
            }
        }
        assertThat(violations)
            .describedAs("Cross-module import violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `appLayerWiringOnlyInApp`() {
        val violations = mutableListOf<String>()
        val appProjectDependencyRegex = Regex("""project\(\s*":app"\s*\)""")

        for (module in businessModules()) {
            val buildFile = moduleRoot(module).resolve("build.gradle.kts")
            if (Files.isRegularFile(buildFile) &&
                appProjectDependencyRegex.containsMatchIn(stripComments(readText(buildFile)))
            ) {
                violations += "modules/$module/build.gradle.kts: business modules must not depend on project(\":app\")"
            }
            for (file in kotlinFiles(moduleRoot(module))) {
                for (importLine in importsOf(readText(file))) {
                    if (importLine.startsWith("import vn.codenavi.app.")) {
                        violations += "${relativePath(file)}: module must not import app layer: $importLine"
                    }
                }
            }
        }

        val appRoot = serverRoot.resolve("app/src/main/kotlin/vn/codenavi/app")
        // app/support remains as a temporary deprecated facade over :modules:learning and :modules:support
        if (!Files.isDirectory(appRoot)) {
            violations += "missing app source root: apps/server/app/src/main/kotlin/vn/codenavi/app"
        } else {
            for (folder in listOf("config", "seed", "system", "worker", "support")) {
                if (!Files.isDirectory(appRoot.resolve(folder))) {
                    violations += "missing app layer folder: app/$folder"
                }
            }
            val appConfiguration = appRoot.resolve("config/AppConfiguration.kt")
            if (!Files.isRegularFile(appConfiguration)) {
                violations += "missing app wiring file: app/config/AppConfiguration.kt"
            } else if (!readText(appConfiguration).contains("@Configuration")) {
                violations += "app/config/AppConfiguration.kt does not declare @Configuration"
            }
            val securityConfig = appRoot.resolve("config/SecurityConfig.kt")
            if (!Files.isRegularFile(securityConfig)) {
                violations += "missing app security file: app/config/SecurityConfig.kt"
            } else if (!readText(securityConfig).contains("@Configuration")) {
                violations += "app/config/SecurityConfig.kt does not declare @Configuration"
            }
            val workerControllerPresent = kotlinFiles(appRoot.resolve("worker"))
                .any { readText(it).contains("@RestController") }
            if (!workerControllerPresent) {
                violations += "app/worker has no @RestController worker bridge"
            }
        }
        assertThat(violations)
            .describedAs("App layer boundary violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `noJpaOrMongoInServer`() {
        val forbiddenPackages = listOf(
            "jakarta.persistence",
            "javax.persistence",
            "org.springframework.data.jpa",
            "org.hibernate",
            "com.mongodb",
            "org.springframework.data.mongodb",
        )
        val violations = mutableListOf<String>()
        val scanRoots = listOf(
            modulesDir,
            serverRoot.resolve("app/src"),
            serverRoot.resolve("platform/src"),
        )
        for (root in scanRoots) {
            for (file in kotlinFiles(root)) {
                for (importLine in importsOf(readText(file))) {
                    val hit = forbiddenPackages.firstOrNull { pkg ->
                        importLine == "import $pkg" || importLine.startsWith("import $pkg.")
                    }
                    if (hit != null) {
                        violations += "${relativePath(file)}: forbidden persistence/Mongo import ($hit): $importLine"
                    }
                }
            }
        }
        assertThat(violations)
            .describedAs("JPA/Hibernate/Mongo import violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `controllersDeclareSpringWebDependencies`() {
        val violations = mutableListOf<String>()
        val servletCompileOnlyRegex = Regex("""compileOnly\(\s*"jakarta\.servlet:jakarta\.servlet-api"\s*\)""")
        for (module in businessModules()) {
            val root = moduleKotlinRoot(module)
            val buildFile = moduleRoot(module).resolve("build.gradle.kts")
            if (!Files.isRegularFile(buildFile)) continue
            val buildText = stripComments(readText(buildFile))
            val hasControllers = kotlinFiles(root.resolve("controller"))
                .any { readText(it).contains("@RestController") }
            if (hasControllers) {
                if (!buildText.contains("spring-webmvc")) {
                    violations += "modules/$module/build.gradle.kts: controller module must declare spring-webmvc"
                }
                if (!servletCompileOnlyRegex.containsMatchIn(buildText)) {
                    violations += "modules/$module/build.gradle.kts: controller module must declare compileOnly jakarta.servlet-api"
                }
            }
            if (kotlinFiles(root.resolve("infrastructure/postgres")).isNotEmpty() &&
                !buildText.contains("spring-jdbc")
            ) {
                violations += "modules/$module/build.gradle.kts: postgres repository module must declare spring-jdbc"
            }
        }
        assertThat(violations)
            .describedAs("Module dependency declaration violations: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `modulesDoNotExecuteCrossSchemaSqlOutsideBaseline`() {
        val violations = mutableListOf<String>()
        for (module in businessModules()) {
            for (file in kotlinFiles(moduleRoot(module).resolve("src/main/kotlin"))) {
                val rel = relativePath(file)
                for (ref in findCrossSchemaSqlRefs(module, readText(file))) {
                    val key = "$rel -> $ref"
                    if (key !in legacyCrossSchemaSqlBaseline) {
                        violations += key
                    }
                }
            }
        }
        assertThat(violations)
            .describedAs("Unauthorized cross-schema SQL references: ${violations.joinToString("; ")}")
            .isEmpty()
    }

    @Test
    fun `negativeFixtureDetectsCrossSchemaSqlReference`() {
        val sample = """
            val sql = ${"\"\"\""}
                SELECT id FROM submission.records WHERE domain_id = :d
                JOIN platform.erasure_tombstones t ON true
            ${"\"\"\""}
            val own = "SELECT id FROM learning.drafts"
        """.trimIndent()
        assertThat(findCrossSchemaSqlRefs("learning", sample)).containsExactly("submission.records")
    }

    private fun findCrossSchemaSqlRefs(owningModule: String, source: String): Set<String> {
        val code = stripComments(source)
        val stringLiterals = Regex("\"\"\"[\\s\\S]*?\"\"\"|\"(?:\\\\.|[^\"\\\\])*\"").findAll(code)
            .map { it.value }
        val sqlSchemaPattern = Regex(
            """\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ON)\s+(${knownDbSchemas.joinToString("|")})\.([a-z_][a-z0-9_]*)\b""",
            RegexOption.IGNORE_CASE,
        )
        val refs = linkedSetOf<String>()
        for (literal in stringLiterals) {
            for (match in sqlSchemaPattern.findAll(literal)) {
                val schema = match.groupValues[1].lowercase()
                val table = match.groupValues[2].lowercase()
                if (schema == owningModule || schema == "platform") continue
                refs += "$schema.$table"
            }
        }
        return refs
    }
}

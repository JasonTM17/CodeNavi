package dev.codenavi.app.testing

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A17/A32 regression: the Android build must source the API origin from BuildConfig (no placeholder
 * deployment host baked into production code) and must not call the non-existent Spring
 * `/oauth/token` endpoint. The App Link filters must also declare the canonical
 * `/codenavi/problems/{id}` web paths.
 */
class ApiEndpointSourceInvariantTest {
    private val moduleDir: File get() = TestPaths.moduleDir

    @Test
    fun productionSourcesCarryNoPlaceholderDeploymentHostAndNoOauthTokenCall() {
        val offenders = mutableListOf<String>()
        for (file in TestPaths.mainKotlinFiles()) {
            val text = file.readText()
            val relative = file.relativeTo(moduleDir).invariantSeparatorsPath
            text.lines().forEachIndexed { index, line ->
                if (line.contains("codenavi.example.edu.vn")) offenders += "$relative:${index + 1}: placeholder host -> ${line.trim()}"
                if (line.contains("/oauth/token")) offenders += "$relative:${index + 1}: removed endpoint -> ${line.trim()}"
            }
        }
        assertTrue("Expected production sources to exist", TestPaths.mainKotlinFiles().isNotEmpty())
        assertTrue("Production sources must not hardcode the placeholder host or /oauth/token:\n${offenders.joinToString("\n")}", offenders.isEmpty())
    }

    @Test
    fun appContainerReadsTheApiOriginFromBuildConfig() {
        val appContainer = File(moduleDir, "src/main/java/dev/codenavi/app/AppContainer.kt").readText()
        assertTrue(appContainer.contains("BuildConfig.API_BASE_URL"))
        assertFalse(appContainer.contains("private object BuildConfigApiBaseUrl"))
    }

    @Test
    fun gradleDeclaresBuildConfigApiOriginAndAppLinkHost() {
        val buildFile = File(moduleDir, "build.gradle.kts").readText()
        assertTrue(buildFile.contains("buildConfig = true"))
        assertTrue(buildFile.contains("buildConfigField(\"String\", \"API_BASE_URL\""))
        assertTrue(buildFile.contains("codenaviApiBaseUrl"))
        assertTrue(buildFile.contains("manifestPlaceholders[\"appLinkHost\"]"))
    }

    @Test
    fun manifestDeclaresCanonicalSpringProblemAppLinkPaths() {
        val manifest = File(moduleDir, "src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("android:pathPrefix=\"/codenavi/problems\""))
        assertTrue(manifest.contains("android:pathPrefix=\"/problems\""))
        assertTrue(manifest.contains("android:pathPrefix=\"/problem\""))
        assertTrue("App Link host must come from the configured deployment origin", manifest.contains("android:host=\"\${appLinkHost}\""))
        assertFalse(manifest.contains("android:host=\"codenavi.example.edu.vn\""))
    }
}

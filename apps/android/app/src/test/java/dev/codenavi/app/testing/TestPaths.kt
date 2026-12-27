package dev.codenavi.app.testing

import java.io.File

object TestPaths {
    val moduleDir: File by lazy {
        var current: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(10) {
            val c = current ?: return@repeat
            if (File(c, "src/main/AndroidManifest.xml").exists() && File(c, "build.gradle.kts").exists()) {
                return@lazy c
            }
            current = c.parentFile
        }
        throw IllegalStateException("Could not locate :app module dir from user.dir=${System.getProperty("user.dir")}")
    }

    /**
     * Walks up from moduleDir / user.dir to the repository root containing the Phase 09 mobile-v1 corpus
     * (fallback to compat tc22 fixture). Fails loudly when absent rather than silently skipping tests.
     */
    val repoRoot: File by lazy {
        val startCandidates = listOf(moduleDir, File(System.getProperty("user.dir") ?: ".").absoluteFile)
        for (start in startCandidates) {
            var dir: File? = start.absoluteFile
            repeat(12) {
                val c = dir ?: return@repeat
                if (File(c, "packages/contracts/fixtures/mobile-v1/manifest.json").isFile) return@lazy c
                dir = c.parentFile
            }
        }
        var fallback: File? = moduleDir
        repeat(10) {
            val c = fallback ?: return@repeat
            if (File(c, "packages/contracts/fixtures/compat/tc22-cases.json").isFile) return@lazy c
            fallback = c.parentFile
        }
        throw IllegalStateException(
            "Could not locate repo root with packages/contracts/fixtures/mobile-v1/manifest.json " +
                "starting from moduleDir=$moduleDir user.dir=${System.getProperty("user.dir")}",
        )
    }

    val mobileV1FixtureDir: File
        get() = File(repoRoot, "packages/contracts/fixtures/mobile-v1")

    fun mainKotlinFiles(): List<File> =
        File(moduleDir, "src/main").walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

    fun allGradleAndKotlinFiles(): List<File> =
        (File(moduleDir, "src").walkTopDown().filter { it.isFile && it.extension in setOf("kt", "kts") }.toList()) +
            listOf(File(moduleDir, "build.gradle.kts"), File(moduleDir.parentFile, "build.gradle.kts"))
                .filter { it.exists() }
}

package dev.codenavi.app.testing

import java.io.File

object TestPaths {
    val moduleDir: File by lazy {
        var current = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(10) {
            if (File(current, "src/main/AndroidManifest.xml").exists() && File(current, "build.gradle.kts").exists()) {
                return@lazy current
            }
            val parent = current.parentFile ?: return@repeat
            current = parent
        }
        throw IllegalStateException("Could not locate :app module dir from user.dir=${System.getProperty("user.dir")}")
    }

    val repoRoot: File by lazy {
        var dir: File? = moduleDir
        for (i in 0 until 10) {
            val c: File = dir ?: break
            if (File(c, "packages/contracts/fixtures/compat/tc22-cases.json").exists()) return@lazy c
            dir = c.parentFile
        }
        moduleDir.parentFile.parentFile.parentFile
    }

    fun mainKotlinFiles(): List<File> =
        File(moduleDir, "src/main").walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

    fun allGradleAndKotlinFiles(): List<File> =
        (File(moduleDir, "src").walkTopDown().filter { it.isFile && it.extension in setOf("kt", "kts") }.toList()) +
            listOf(File(moduleDir, "build.gradle.kts"), File(moduleDir.parentFile, "build.gradle.kts"))
                .filter { it.exists() }
}

package dev.codenavi.app.support

import java.io.File

/**
 * Test-only locator for files of the host repository (web sources, contracts, fixtures, release
 * evidence) that JVM unit tests read as oracle inputs.
 *
 * It lives in `src/test` because `System.getProperty("user.dir")` plus a bounded parent walk is
 * host-file-system probing: shipping it in `src/main` would put a developer-machine path walker
 * inside the APK (`PROF-03`, guarded by the `verifyMainSourcePurity` Gradle task).
 *
 * Candidates, in order: the process working directory, then this class' code-source location
 * (Gradle class output dir). Each candidate walks up at most [MAX_DEPTH] levels. Returns `null`
 * when absent so callers can assert loudly (`assertNotNull`) instead of silently skipping.
 */
object RepoFileLocator {
    private const val MAX_DEPTH = 14

    fun findRepoFile(relativePath: String): File? {
        val starts = mutableListOf<File>()
        starts.add(File(System.getProperty("user.dir") ?: ".").absoluteFile)
        try {
            val codeSource = RepoFileLocator::class.java.protectionDomain?.codeSource?.location
            if (codeSource != null) starts.add(File(codeSource.toURI()).absoluteFile)
        } catch (_: Exception) {
            // Fall back to user.dir candidates only.
        }
        for (start in starts) {
            var dir: File? = if (start.isFile) start.parentFile else start
            repeat(MAX_DEPTH) {
                val current = dir ?: return@repeat
                val candidate = File(current, relativePath)
                if (candidate.isFile) return candidate
                dir = current.parentFile
            }
        }
        return null
    }
}

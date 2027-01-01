package vn.codenavi.app.web

import jakarta.servlet.http.HttpServletRequest
import org.springframework.beans.factory.annotation.Value
import org.springframework.core.env.Environment
import org.springframework.http.CacheControl
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RestController
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.TimeUnit

/**
 * Serves the CodeNavi web SPA (`apps/web`), its ES modules under `/codenavi/src/`,
 * static public policy files, and legacy redirects directly from Spring Boot.
 *
 * Strictly scoped so API (`/codenavi/api/ **`), internal (`/internal/ **`),
 * actuator (`/actuator/ **`), and system health endpoints are never shadowed.
 */
@RestController
class WebStaticController(
    environment: Environment,
    @Value("\${codenavi.web-dir:}") configuredWebDir: String = "",
) {
    private val isDevOrLocal: Boolean = resolveIsDevOrLocal(environment)
    private val webRoot: Path? = resolveWebRoot(configuredWebDir)
    private val realWebRoot: Path? = webRoot?.let { safeRealPath(it) }
    private val realSrcRoot: Path? = realWebRoot?.resolve("src")?.let { safeRealPath(it) }
    private val realPublicRoot: Path? = realWebRoot?.resolve("public")?.let { safeRealPath(it) }

    @GetMapping("/")
    fun rootRedirect(request: HttpServletRequest): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi", request.queryString))

    @GetMapping(
        "/problems",
        "/problems/",
        "/practice",
        "/practice/",
        "/codenavi/practice",
        "/codenavi/practice/",
    )
    fun legacyPracticeRedirect(request: HttpServletRequest): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi", request.queryString))

    @GetMapping("/problems/{id:\\d+}", "/problems/{id:\\d+}/")
    fun legacyProblemRedirect(
        @PathVariable id: String,
        request: HttpServletRequest,
    ): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi/problems/$id", request.queryString))

    @GetMapping(
        "/codenavi",
        "/codenavi/",
        "/codenavi/problems/{id:\\d+}",
        "/codenavi/contests",
        "/codenavi/contests/",
        "/codenavi/contests/{cid:[a-f0-9-]{36}}",
        "/codenavi/leaderboard",
        "/codenavi/author",
        "/codenavi/history",
        "/codenavi/account",
        "/codenavi/game",
        "/codenavi/game/level/{id:\\d+}",
    )
    fun spaIndex(): ResponseEntity<*> =
        serveFixedFile(realWebRoot, "index.html", HTML_MEDIA_TYPE, NO_STORE_HEADER)

    @GetMapping("/codenavi/problems/{id:\\d+}/")
    fun canonicalProblemSlash(
        @PathVariable id: String,
        request: HttpServletRequest,
    ): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi/problems/$id", request.queryString))

    @GetMapping("/codenavi/contests/{cid:[a-f0-9-]{36}}/")
    fun canonicalContestSlash(
        @PathVariable cid: String,
        request: HttpServletRequest,
    ): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi/contests/$cid", request.queryString))

    @GetMapping(
        "/codenavi/leaderboard/",
        "/codenavi/author/",
        "/codenavi/history/",
        "/codenavi/account/",
        "/codenavi/game/",
    )
    fun canonicalTopLevelSlash(request: HttpServletRequest): ResponseEntity<Void> {
        val canonical = request.requestURI.trimEnd('/')
        return redirect(appendQuery(canonical.ifEmpty { "/codenavi" }, request.queryString))
    }

    @GetMapping("/codenavi/game/level/{id:\\d+}/")
    fun canonicalGameLevelSlash(
        @PathVariable id: String,
        request: HttpServletRequest,
    ): ResponseEntity<Void> =
        redirect(appendQuery("/codenavi/game/level/$id", request.queryString))

    @GetMapping("/codenavi/design-system", "/codenavi/design-system.html")
    fun designSystemGallery(): ResponseEntity<*> {
        if (!isDevOrLocal) {
            return notFoundPlain()
        }
        return serveFixedFile(realWebRoot, "design-system.html", HTML_MEDIA_TYPE, NO_STORE_HEADER)
    }

    @GetMapping("/robots.txt")
    fun robotsTxt(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "robots.txt", TEXT_PLAIN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/ai.txt")
    fun aiTxt(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "ai.txt", TEXT_PLAIN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/llms.txt")
    fun llmsTxt(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "llms.txt", TEXT_PLAIN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/security.txt")
    fun securityTxt(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "security.txt", TEXT_PLAIN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/.well-known/security.txt")
    fun wellKnownSecurityTxt(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, ".well-known/security.txt", TEXT_PLAIN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/ai-policy.md")
    fun aiPolicyMd(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "ai-policy.md", MARKDOWN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/security.md")
    fun securityMd(): ResponseEntity<*> =
        serveFixedFile(realPublicRoot, "security.md", MARKDOWN_UTF8, PUBLIC_POLICY_CACHE)

    @GetMapping("/codenavi/src/**")
    fun serveSrcAsset(request: HttpServletRequest): ResponseEntity<*> {
        val rawUri = request.requestURI.orEmpty()
        val prefix = "/codenavi/src/"
        val prefixIdx = rawUri.indexOf(prefix)
        if (prefixIdx < 0) {
            return badRequestPlain()
        }
        val rawRel = rawUri.substring(prefixIdx + prefix.length)
        if (rawRel.isEmpty()) {
            return notFoundPlain()
        }
        if (containsUnsafeRawSequence(rawRel)) {
            return forbiddenPlain()
        }
        val decoded = try {
            URLDecoder.decode(rawRel, StandardCharsets.UTF_8)
        } catch (_: IllegalArgumentException) {
            return badRequestPlain()
        }
        if (decoded.isEmpty() || decoded.contains('\u0000') || decoded.contains('\\') || decoded.startsWith('/')) {
            return forbiddenPlain()
        }
        val segments = decoded.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) {
            return forbiddenPlain()
        }
        val base = realSrcRoot ?: return notFoundPlain()
        val resolved = base.resolve(decoded).normalize()
        if (!resolved.startsWith(base)) {
            return forbiddenPlain()
        }
        if (!Files.isRegularFile(resolved)) {
            return notFoundPlain()
        }
        val realFile = safeRealPath(resolved) ?: return notFoundPlain()
        if (!realFile.startsWith(base)) {
            return forbiddenPlain()
        }
        val cacheHeader = if (isDevOrLocal) NO_STORE_HEADER else STATIC_ASSET_CACHE
        val mediaType = mediaTypeFor(realFile.fileName.toString())
        val bytes = Files.readAllBytes(realFile)
        return ResponseEntity.ok()
            .contentType(mediaType)
            .header(HttpHeaders.CACHE_CONTROL, cacheHeader)
            .body(bytes)
    }

    private fun serveFixedFile(
        root: Path?,
        relativePath: String,
        mediaType: MediaType,
        cacheHeader: String,
    ): ResponseEntity<*> {
        val base = root ?: return notFoundPlain()
        val candidate = base.resolve(relativePath).normalize()
        if (!candidate.startsWith(base) || !Files.isRegularFile(candidate)) {
            return notFoundPlain()
        }
        val realFile = safeRealPath(candidate) ?: return notFoundPlain()
        if (!realFile.startsWith(base)) {
            return forbiddenPlain()
        }
        val bytes = Files.readAllBytes(realFile)
        return ResponseEntity.ok()
            .contentType(mediaType)
            .header(HttpHeaders.CACHE_CONTROL, cacheHeader)
            .body(bytes)
    }

    private fun redirect(location: String): ResponseEntity<Void> =
        ResponseEntity.status(HttpStatus.FOUND)
            .header(HttpHeaders.LOCATION, location)
            .cacheControl(CacheControl.noStore())
            .build()

    private fun appendQuery(path: String, queryString: String?): String =
        if (queryString.isNullOrBlank()) path else "$path?$queryString"

    private fun badRequestPlain(): ResponseEntity<ByteArray> =
        ResponseEntity.status(HttpStatus.BAD_REQUEST)
            .contentType(TEXT_PLAIN_UTF8)
            .header(HttpHeaders.CACHE_CONTROL, NO_STORE_HEADER)
            .body("Bad request".toByteArray(StandardCharsets.UTF_8))

    private fun forbiddenPlain(): ResponseEntity<ByteArray> =
        ResponseEntity.status(HttpStatus.FORBIDDEN)
            .contentType(TEXT_PLAIN_UTF8)
            .header(HttpHeaders.CACHE_CONTROL, NO_STORE_HEADER)
            .body("Forbidden".toByteArray(StandardCharsets.UTF_8))

    private fun notFoundPlain(): ResponseEntity<ByteArray> =
        ResponseEntity.status(HttpStatus.NOT_FOUND)
            .contentType(TEXT_PLAIN_UTF8)
            .header(HttpHeaders.CACHE_CONTROL, NO_STORE_HEADER)
            .body("Not found".toByteArray(StandardCharsets.UTF_8))

    companion object {
        private const val NO_STORE_HEADER = "no-store"
        private const val STATIC_ASSET_CACHE = "public, max-age=300"
        private val PUBLIC_POLICY_CACHE: String = requireNotNull(
            CacheControl.maxAge(5, TimeUnit.MINUTES).cachePublic().headerValue,
        ) { "Cache-Control header value must be present for a public max-age directive" }
        private val HTML_MEDIA_TYPE: MediaType = MediaType.parseMediaType("text/html; charset=utf-8")
        private val TEXT_PLAIN_UTF8: MediaType = MediaType.parseMediaType("text/plain; charset=utf-8")
        private val MARKDOWN_UTF8: MediaType = MediaType.parseMediaType("text/markdown; charset=utf-8")
        private val JS_MEDIA_TYPE: MediaType = MediaType.parseMediaType("text/javascript; charset=utf-8")
        private val CSS_MEDIA_TYPE: MediaType = MediaType.parseMediaType("text/css; charset=utf-8")
        private val SVG_MEDIA_TYPE: MediaType = MediaType.parseMediaType("image/svg+xml")
        private val JSON_MEDIA_TYPE: MediaType = MediaType.parseMediaType("application/json; charset=utf-8")
        private val WOFF2_MEDIA_TYPE: MediaType = MediaType.parseMediaType("font/woff2")
        private val WOFF_MEDIA_TYPE: MediaType = MediaType.parseMediaType("font/woff")
        private val WEBP_MEDIA_TYPE: MediaType = MediaType.parseMediaType("image/webp")
        private val ICO_MEDIA_TYPE: MediaType = MediaType.parseMediaType("image/x-icon")

        private val DEV_OR_TEST_PROFILES = setOf("dev", "test", "local")
        private val PROD_LIKE_PROFILES = setOf("prod", "production", "staging")

        internal fun resolveIsDevOrLocal(environment: Environment): Boolean {
            val active = environment.activeProfiles.map { it.lowercase() }.toSet()
            return active.none { it in PROD_LIKE_PROFILES } && active.any { it in DEV_OR_TEST_PROFILES }
        }

        internal fun resolveWebRoot(configuredWebDir: String): Path? {
            val trimmed = configuredWebDir.trim()
            if (trimmed.isNotEmpty()) {
                val path = Path.of(trimmed).toAbsolutePath().normalize()
                return if (Files.isDirectory(path)) path else null
            }
            val candidates = listOf(
                Path.of("/app/web"),
                Path.of("../web"),
                Path.of("apps/web"),
            )
            return candidates
                .map { it.toAbsolutePath().normalize() }
                .firstOrNull { Files.isRegularFile(it.resolve("index.html")) }
        }

        private fun safeRealPath(path: Path): Path? =
            try {
                if (Files.exists(path)) path.toRealPath() else null
            } catch (_: Exception) {
                null
            }

        private fun containsUnsafeRawSequence(rawRel: String): Boolean {
            val lower = rawRel.lowercase()
            return lower.contains("..") ||
                lower.contains("%2e") ||
                lower.contains("%2f") ||
                lower.contains("%5c") ||
                lower.contains("%00") ||
                rawRel.contains('\\') ||
                rawRel.contains('\u0000')
        }

        private fun mediaTypeFor(fileName: String): MediaType {
            val dot = fileName.lastIndexOf('.')
            val ext = if (dot >= 0) fileName.substring(dot + 1).lowercase() else ""
            return when (ext) {
                "mjs", "js" -> JS_MEDIA_TYPE
                "css" -> CSS_MEDIA_TYPE
                "svg" -> SVG_MEDIA_TYPE
                "json" -> JSON_MEDIA_TYPE
                "html", "htm" -> HTML_MEDIA_TYPE
                "woff2" -> WOFF2_MEDIA_TYPE
                "woff" -> WOFF_MEDIA_TYPE
                "txt" -> TEXT_PLAIN_UTF8
                "md" -> MARKDOWN_UTF8
                "png" -> MediaType.IMAGE_PNG
                "jpg", "jpeg" -> MediaType.IMAGE_JPEG
                "webp" -> WEBP_MEDIA_TYPE
                "ico" -> ICO_MEDIA_TYPE
                else -> MediaType.APPLICATION_OCTET_STREAM
            }
        }
    }
}

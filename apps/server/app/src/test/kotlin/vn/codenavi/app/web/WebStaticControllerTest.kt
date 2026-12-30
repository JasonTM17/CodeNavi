package vn.codenavi.app.web

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.springframework.mock.env.MockEnvironment
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.content
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import vn.codenavi.app.system.GlobalExceptionHandler
import java.nio.file.Files
import java.nio.file.Path

class WebStaticControllerTest {

    private fun createFixtureWebRoot(root: Path): Path {
        val web = root.resolve("web")
        val src = web.resolve("src")
        val pub = web.resolve("public")
        val wellKnown = pub.resolve(".well-known")
        Files.createDirectories(src.resolve("styles"))
        Files.createDirectories(wellKnown)
        Files.writeString(web.resolve("index.html"), "<!doctype html><title>CodeNavi SPA</title>")
        Files.writeString(web.resolve("design-system.html"), "<!doctype html><title>Design System</title>")
        Files.writeString(src.resolve("main.mjs"), "export const ready = true;\n")
        Files.writeString(src.resolve("styles/app.css"), "body { color: inherit; }\n")
        Files.writeString(pub.resolve("robots.txt"), "User-agent: *\nDisallow: /codenavi/api/\n")
        Files.writeString(pub.resolve("ai.txt"), "ai-train=no\n")
        Files.writeString(pub.resolve("llms.txt"), "# CodeNavi\n")
        Files.writeString(pub.resolve("security.txt"), "Contact: security@codenavi.example\n")
        Files.writeString(wellKnown.resolve("security.txt"), "Contact: security@codenavi.example\n")
        Files.writeString(pub.resolve("ai-policy.md"), "# AI Policy\n")
        Files.writeString(pub.resolve("security.md"), "# Security\n")
        return web
    }

    private fun mockMvcFor(webDir: Path, vararg profiles: String) = run {
        val env = MockEnvironment()
        if (profiles.isNotEmpty()) env.setActiveProfiles(*profiles)
        MockMvcBuilders
            .standaloneSetup(WebStaticController(env, webDir.toString()))
            .setControllerAdvice(GlobalExceptionHandler())
            .build()
    }

    @Test
    fun `redirects root and legacy practice or problem links preserving query string`(@TempDir tempDir: Path) {
        val mvc = mockMvcFor(createFixtureWebRoot(tempDir))

        mvc.perform(get("/"))
            .andExpect(status().isFound)
            .andExpect(header().string("Location", "/codenavi"))
            .andExpect(header().string("Cache-Control", "no-store"))

        mvc.perform(get("/problems").queryParam("pillar", "sql"))
            .andExpect(status().isFound)
            .andExpect(header().string("Location", "/codenavi?pillar=sql"))

        mvc.perform(get("/problems/8").queryParam("tab", "1"))
            .andExpect(status().isFound)
            .andExpect(header().string("Location", "/codenavi/problems/8?tab=1"))

        mvc.perform(get("/codenavi/problems/8/").queryParam("lang", "vi"))
            .andExpect(status().isFound)
            .andExpect(header().string("Location", "/codenavi/problems/8?lang=vi"))

        mvc.perform(get("/codenavi/game/"))
            .andExpect(status().isFound)
            .andExpect(header().string("Location", "/codenavi/game"))
    }

    @Test
    fun `serves SPA index html on canonical routes with no-store`(@TempDir tempDir: Path) {
        val mvc = mockMvcFor(createFixtureWebRoot(tempDir))

        for (route in listOf(
            "/codenavi",
            "/codenavi/",
            "/codenavi/problems/1",
            "/codenavi/game",
            "/codenavi/game/level/95",
            "/codenavi/contests",
            "/codenavi/contests/11111111-2222-3333-4444-555555555555",
            "/codenavi/leaderboard",
            "/codenavi/history",
            "/codenavi/author",
            "/codenavi/account",
        )) {
            mvc.perform(get(route))
                .andExpect(status().isOk)
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(content().contentTypeCompatibleWith("text/html"))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("CodeNavi SPA")))
        }
    }

    @Test
    fun `serves ES modules, CSS, and policy allowlist files with safe MIME types`(@TempDir tempDir: Path) {
        val mvc = mockMvcFor(createFixtureWebRoot(tempDir))

        mvc.perform(get("/codenavi/src/main.mjs"))
            .andExpect(status().isOk)
            .andExpect(content().contentTypeCompatibleWith("text/javascript"))
            .andExpect(header().string("Cache-Control", "public, max-age=300"))
            .andExpect(content().string(org.hamcrest.Matchers.containsString("ready = true")))

        mvc.perform(get("/codenavi/src/styles/app.css"))
            .andExpect(status().isOk)
            .andExpect(content().contentTypeCompatibleWith("text/css"))

        for (policy in listOf("/robots.txt", "/ai.txt", "/llms.txt", "/security.txt", "/.well-known/security.txt", "/ai-policy.md", "/security.md")) {
            mvc.perform(get(policy))
                .andExpect(status().isOk)
        }
    }

    @Test
    fun `design-system gallery is dev-only and returns 404 in prod or default profile`(@TempDir tempDir: Path) {
        val web = createFixtureWebRoot(tempDir)
        mockMvcFor(web, "dev").perform(get("/codenavi/design-system"))
            .andExpect(status().isOk)
            .andExpect(content().string(org.hamcrest.Matchers.containsString("Design System")))

        mockMvcFor(web, "prod").perform(get("/codenavi/design-system"))
            .andExpect(status().isNotFound)

        mockMvcFor(web).perform(get("/codenavi/design-system.html"))
            .andExpect(status().isNotFound)
    }

    @Test
    fun `blocks path traversal, encoded dots, and symlink escapes under src`(@TempDir tempDir: Path) {
        val web = createFixtureWebRoot(tempDir)
        val outside = tempDir.resolve("secret.txt")
        Files.writeString(outside, "TOP_SECRET_VALUE")
        val link = web.resolve("src/escape.txt")
        val symlinkCreated = try {
            Files.createSymbolicLink(link, outside)
            true
        } catch (_: Exception) {
            false
        }

        val mvc = mockMvcFor(web)

        mvc.perform(get("/codenavi/src/%2e%2e/index.html"))
            .andExpect { result ->
                val sc = result.response.status
                check(sc == 400 || sc == 403 || sc == 404) { "Expected 400/403/404, got $sc" }
            }

        mvc.perform(get("/codenavi/src/..%2findex.html"))
            .andExpect { result ->
                val sc = result.response.status
                check(sc == 400 || sc == 403 || sc == 404) { "Expected 400/403/404, got $sc" }
            }

        if (symlinkCreated) {
            mvc.perform(get("/codenavi/src/escape.txt"))
                .andExpect(status().isForbidden)
        }
    }

    @Test
    fun `never intercepts unknown api routes with SPA index html`(@TempDir tempDir: Path) {
        val mvc = mockMvcFor(createFixtureWebRoot(tempDir))

        mvc.perform(get("/codenavi/api/v1/nonexistent"))
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("NOT_FOUND"))
    }
}

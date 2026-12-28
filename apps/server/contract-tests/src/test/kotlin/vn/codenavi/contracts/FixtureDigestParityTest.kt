package vn.codenavi.contracts

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

class FixtureDigestParityTest {
    private val mapper = ObjectMapper()

    private fun repoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(12) {
            val current = dir
            if (current != null && File(current, "packages/contracts/fixture-parity-v1.json").isFile) return current
            dir = current?.parentFile
        }
        error("Could not locate repo root containing packages/contracts/fixture-parity-v1.json")
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun sha256FileLf(file: File): String {
        val normalized = String(file.readBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n")
        return sha256Hex(normalized.toByteArray(StandardCharsets.UTF_8))
    }

    @Test
    fun `shared contract fixture digests match cross-stack lock and mobile manifest`() {
        val root = repoRoot()
        val lock = mapper.readTree(File(root, "packages/contracts/fixture-parity-v1.json"))
        assertThat(lock.path("algorithm").asText()).isEqualTo("sha256-lf-normalized-file-lines-v1")
        val schema = mapper.readTree(File(root, "packages/contracts/schema/protocol-v1.schema.json"))
        val schemaVersion = schema.path("properties").path("contractVersion").path("const").asInt()
        assertThat(lock.path("contractVersion").asInt()).isEqualTo(schemaVersion)

        val bundles = lock.path("bundles")
        val names = mutableListOf<String>()
        bundles.fieldNames().forEachRemaining { names.add(it) }
        names.sort()
        assertThat(names).containsExactly("compat", "judging", "mobile-v1")

        val combined = MessageDigest.getInstance("SHA-256")
        for (name in names) {
            val bundle = bundles.get(name)
            val dir = File(root, bundle.path("dir").asText())
            val expectedFiles = bundle.path("files").map { it.asText() }.sorted()
            val actualFiles = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }?.map { it.name }?.sorted()
                ?: emptyList()
            assertThat(actualFiles).describedAs("fixture files for %s", name).isEqualTo(expectedFiles)
            val hasher = MessageDigest.getInstance("SHA-256")
            for (file in expectedFiles) {
                val fileSha = sha256FileLf(File(dir, file))
                hasher.update("$file\n$fileSha\n".toByteArray(StandardCharsets.UTF_8))
            }
            val bundleSha = hasher.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
            assertThat(bundleSha).describedAs("bundle sha256 %s", name).isEqualTo(bundle.path("sha256").asText())
            combined.update("$name\n$bundleSha\n".toByteArray(StandardCharsets.UTF_8))
        }
        combined.update("contractVersion=${lock.path("contractVersion").asInt()}\n".toByteArray(StandardCharsets.UTF_8))
        val combinedSha = combined.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
        assertThat(combinedSha).isEqualTo(lock.path("combinedSha256").asText())

        val mobileDir = File(root, "packages/contracts/fixtures/mobile-v1")
        val manifest = mapper.readTree(File(mobileDir, "manifest.json"))
        for (entry in manifest.path("files")) {
            val name = entry.path("file").asText()
            assertThat(sha256FileLf(File(mobileDir, name)))
                .describedAs("mobile-v1 manifest digest %s", name)
                .isEqualTo(entry.path("sha256").asText())
        }
    }
}

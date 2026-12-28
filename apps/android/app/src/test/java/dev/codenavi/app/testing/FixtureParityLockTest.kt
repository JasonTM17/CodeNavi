package dev.codenavi.app.testing

import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Test

class FixtureParityLockTest {
    private val json = MobileV1Corpus.json

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun sha256FileLf(file: File): String {
        val text = String(file.readBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n")
        return sha256Hex(text.toByteArray(StandardCharsets.UTF_8))
    }

    @Test
    fun sharedContractFixtureDigestsMatchCrossStackLock() {
        val root = TestPaths.repoRoot
        val lock = json.parseToJsonElement(File(root, "packages/contracts/fixture-parity-v1.json").readText(Charsets.UTF_8)) as JsonObject
        assertEquals("sha256-lf-normalized-file-lines-v1", (lock["algorithm"] as JsonPrimitive).content)
        val contractVersion = (lock["contractVersion"] as JsonPrimitive).int
        val schema = json.parseToJsonElement(File(root, "packages/contracts/schema/protocol-v1.schema.json").readText(Charsets.UTF_8)) as JsonObject
        val schemaVersion = (((schema["properties"] as JsonObject)["contractVersion"] as JsonObject)["const"] as JsonPrimitive).int
        assertEquals(schemaVersion, contractVersion)

        val bundles = lock["bundles"] as JsonObject
        val names = bundles.keys.sorted()
        assertEquals(listOf("compat", "judging", "mobile-v1"), names)
        val combined = MessageDigest.getInstance("SHA-256")
        for (name in names) {
            val bundle = bundles[name] as JsonObject
            val dir = File(root, (bundle["dir"] as JsonPrimitive).content)
            val expectedFiles = (bundle["files"] as JsonArray).map { (it as JsonPrimitive).content }.sorted()
            val actualFiles = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }?.map { it.name }?.sorted() ?: emptyList()
            assertEquals("fixture files for $name", expectedFiles, actualFiles)
            val hasher = MessageDigest.getInstance("SHA-256")
            for (file in expectedFiles) {
                val fileSha = sha256FileLf(File(dir, file))
                hasher.update("$file\n$fileSha\n".toByteArray(StandardCharsets.UTF_8))
            }
            val bundleSha = hasher.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
            assertEquals("bundle sha256 $name", (bundle["sha256"] as JsonPrimitive).content, bundleSha)
            combined.update("$name\n$bundleSha\n".toByteArray(StandardCharsets.UTF_8))
        }
        combined.update("contractVersion=$contractVersion\n".toByteArray(StandardCharsets.UTF_8))
        val combinedSha = combined.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
        assertEquals((lock["combinedSha256"] as JsonPrimitive).content, combinedSha)

        val mobileDir = File(root, "packages/contracts/fixtures/mobile-v1")
        val manifest = json.parseToJsonElement(File(mobileDir, "manifest.json").readText(Charsets.UTF_8)) as JsonObject
        for (el in manifest["files"] as JsonArray) {
            val entry = el as JsonObject
            val name = (entry["file"] as JsonPrimitive).content
            val expected = (entry["sha256"] as JsonPrimitive).content
            assertEquals("mobile-v1 manifest digest $name", expected, sha256FileLf(File(mobileDir, name)))
        }
    }
}

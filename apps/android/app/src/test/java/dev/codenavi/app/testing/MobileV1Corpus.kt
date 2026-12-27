package dev.codenavi.app.testing

import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

/** Read-only loader for `packages/contracts/fixtures/mobile-v1` with manifest SHA-256 verification. */
object MobileV1Corpus {
    val json: Json = Json { ignoreUnknownKeys = true }
    private val verified = java.util.concurrent.ConcurrentHashMap<String, JsonObject>()

    fun fixtureFile(name: String): File {
        val f = File(TestPaths.mobileV1FixtureDir, name)
        assertTrue("Required locked fixture missing: ${f.absolutePath}", f.isFile)
        return f
    }

    private fun sha256LfNormalized(file: File): String {
        val text = String(file.readBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n")
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(StandardCharsets.UTF_8))
        return digest.joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
    }

    private fun verifyManifest() {
        val manifest = loadRaw("manifest.json")
        val files = manifest["files"] as JsonArray
        for (entry in files) {
            val obj = entry as JsonObject
            val name = (obj["file"] as JsonPrimitive).content
            val expectedSha = (obj["sha256"] as JsonPrimitive).content
            assertEquals("LF-normalized SHA-256 mismatch for locked fixture $name", expectedSha, sha256LfNormalized(fixtureFile(name)))
        }
    }

    fun load(name: String): JsonObject {
        if (!verified.containsKey(name)) {
            verifyManifest()
            verified[name] = loadRaw(name)
        }
        return verified[name]!!
    }

    private fun loadRaw(name: String): JsonObject =
        json.parseToJsonElement(String(fixtureFile(name).readBytes(), StandardCharsets.UTF_8)) as JsonObject

    fun str(obj: JsonObject, key: String): String = (obj[key] as JsonPrimitive).content

    fun strOrNull(obj: JsonObject, key: String): String? {
        val el = obj[key]
        return if (el == null || el.toString() == "null") null else (el as JsonPrimitive).content
    }

    fun int(obj: JsonObject, key: String): Int = (obj[key] as JsonPrimitive).int

    fun cases(name: String): List<JsonObject> {
        val arr = load(name)["cases"] as JsonArray
        return arr.map { it as JsonObject }
    }

    fun assertOutcomeMatches(
        caseId: String,
        expected: JsonObject,
        accepted: Boolean,
        code: String?,
        field: String?,
        data: JsonObject?,
    ) {
        assertEquals("$caseId accepted mismatch (code=$code field=$field)", expected["accepted"].toString().toBoolean(), accepted)
        assertEquals("$caseId code mismatch", strOrNull(expected, "code"), code)
        assertEquals("$caseId field mismatch", strOrNull(expected, "field"), field)
        if (expected["accepted"].toString().toBoolean()) {
            assertNotNull("$caseId expected non-null data on accept", data)
            assertEquals("$caseId decoded data mismatch", expected["data"] as JsonObject, data)
        }
    }

    fun assertNullable(expected: JsonElement?, actual: String?) {
        if (expected == null || expected.toString() == "null") assertNull(actual) else assertEquals(expected.toString().trim('"'), actual)
    }
}

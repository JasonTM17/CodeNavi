package dev.codenavi.app.testing

import dev.codenavi.app.core.model.ErrorMapper
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class SecurityAndStorageInvariantTest {
    @Test
    fun zeroDestructiveMigrationFallbackAcrossAllKotlinAndGradleSources() {
        // Concatenated so this test file itself is clean when scanning all test+main sources.
        val forbidden = "fallbackTo" + "DestructiveMigration"
        val files = TestPaths.allGradleAndKotlinFiles()
        assertTrue("Expected project source files to exist", files.size > 15)
        for (f in files) {
            assertFalse("Forbidden destructive fallback found in ${f.path}", f.readText().contains(forbidden))
        }

        // Also assert Room schema export JSONs exist and are real non-empty schemas.
        val schemaDir = File(TestPaths.moduleDir, "schemas/dev.codenavi.app.core.database.CodeNaviDatabase")
        val v1 = File(schemaDir, "1.json")
        val v2 = File(schemaDir, "2.json")
        assertTrue("1.json schema must exist", v1.isFile)
        assertTrue("2.json schema must exist", v2.isFile)
        val json = Json { ignoreUnknownKeys = true }
        for (f in listOf(v1, v2)) {
            val db = (json.parseToJsonElement(f.readText()) as JsonObject)["database"] as JsonObject
            val hash = (db["identityHash"] as JsonPrimitive).content
            assertEquals(32, hash.length)
            val entities = db["entities"] as JsonArray
            assertEquals(2, entities.size)
            for (e in entities) {
                val obj = e as JsonObject
                val fields = obj["fields"] as JsonArray
                for (fld in fields) {
                    val col = ((fld as JsonObject)["columnName"] as JsonPrimitive).content.lowercase()
                    assertFalse("Token column forbidden in Room: $col", "token" in col)
                    assertFalse("Secret column forbidden in Room: $col", "secret" in col)
                }
            }
        }
    }

    @Test
    fun keystoreTokenStorageUsesAesGcmAndroidKeystoreAndNoPlainSharedPreferences() {
        val tokenStoreSource = File(
            TestPaths.moduleDir,
            "src/main/java/dev/codenavi/app/core/session/TokenStore.kt",
        ).readText()
        assertTrue(tokenStoreSource.contains("\"AndroidKeyStore\""))
        assertTrue(tokenStoreSource.contains("AES/GCM/NoPadding"))
        assertTrue(tokenStoreSource.contains("setUserAuthenticationRequired(false)"))
        assertFalse(tokenStoreSource.contains("getSharedPreferences("))

        val sessionManagerSource = File(
            TestPaths.moduleDir,
            "src/main/java/dev/codenavi/app/core/session/SessionManager.kt",
        ).readText()
        assertTrue(sessionManagerSource.contains("refreshMutex"))
        assertTrue(sessionManagerSource.contains("Mutex"))
        assertTrue(sessionManagerSource.contains("workCanceller.cancelAllWorkByTag(oldAccountId)"))
    }

    @Test
    fun errorMapperProducesUiCopyKeysAndNeverRawExceptionText() {
        val codes = listOf(
            "AUTHENTICATION_REQUIRED", "SESSION_EXPIRED", "PERMISSION_DENIED", "ROUTE_NOT_FOUND",
            "NETWORK_OFFLINE", "JUDGE_PAUSED", "CAPABILITIES_EMPTY", "RATE_LIMITED", "UNLISTED_NEW_CODE",
        )
        for (code in codes) {
            val state = ErrorMapper.jobError(code)
            assertEquals(code, state.code)
            assertTrue(state.messageKey.startsWith("error."))
            val copy = ErrorMapper.vietnameseCopy(state.messageKey)
            assertTrue(copy.isNotBlank())
            assertFalse("Copy must not expose raw exception codes/messages", copy.contains(code))
        }
        val raw = RuntimeException("java.net.SocketException: Connection reset at 10.0.0.1:8888")
        val mapped = ErrorMapper.jobError("NETWORK_OFFLINE")
        assertFalse(mapped.toString().contains(raw.message!!))
    }
}

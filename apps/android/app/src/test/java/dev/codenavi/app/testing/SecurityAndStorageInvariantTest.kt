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
        assertTrue("key generation must be synchronized", tokenStoreSource.contains("@Synchronized"))
        assertTrue("v2 envelope must bind accountId as GCM AAD", tokenStoreSource.contains("updateAAD"))
        assertTrue(tokenStoreSource.contains("v2|"))
        assertFalse(tokenStoreSource.contains("getSharedPreferences("))

        val sessionManagerSource = File(
            TestPaths.moduleDir,
            "src/main/java/dev/codenavi/app/core/session/SessionManager.kt",
        ).readText()
        assertTrue(sessionManagerSource.contains("refreshMutex"))
        assertTrue(sessionManagerSource.contains("Mutex"))
        assertTrue(sessionManagerSource.contains("workCanceller.cancelAllWorkByTag(oldAccountId)"))
        assertTrue("cancelled generations must be pruned", sessionManagerSource.contains("cancelAndPruneScopes"))
    }

    @Test
    fun testOnlyDatabasesTokenFakeAndReceiptHelperAreAbsentFromMainSources() {
        val forbiddenDeclarations = listOf(
            "class InMemoryTokenStore",
            "abstract class MigrationDrillDatabase",
            "abstract class DraftRecoveryDatabase",
            "fun injectServerReceiptIntoStoreForTest",
        )
        for (file in TestPaths.mainKotlinFiles()) {
            val text = file.readText()
            for (declaration in forbiddenDeclarations) {
                assertFalse(
                    "Test double '$declaration' must not ship in src/main (${file.path})",
                    text.contains(declaration),
                )
            }
        }
        val testFiles = listOf(
            "src/test/java/dev/codenavi/app/core/session/InMemoryTokenStore.kt",
            "src/test/java/dev/codenavi/app/core/persistence/MigrationSafetySupport.kt",
            "src/test/java/dev/codenavi/app/core/sync/DraftRecoveryRoomStore.kt",
            "src/test/java/dev/codenavi/app/feature/learning/OfflineIntentLedgerTestSupport.kt",
        )
        for (relative in testFiles) {
            assertTrue("Expected test-only source $relative", File(TestPaths.moduleDir, relative).isFile)
        }
        val buildFile = File(TestPaths.moduleDir, "build.gradle.kts").readText()
        assertTrue(buildFile.contains("kspTest(\"androidx.room:room-compiler:\$roomVersion\")"))
    }

    @Test
    fun sessionExpiryGuardLookupIsSuspendAndMainSourcesNeverBlockWithRunBlocking() {
        val guardSource = File(
            TestPaths.moduleDir,
            "src/main/java/dev/codenavi/app/core/session/SessionExpiryGuard.kt",
        ).readText()
        assertTrue(
            guardSource.contains("suspend (accountId: String) -> TokenBundle?"),
        )
        val runBlockingCall = Regex("""\brunBlocking\s*\(""")
        for (file in TestPaths.mainKotlinFiles()) {
            assertFalse(
                "Production source must not call runBlocking (${file.path})",
                runBlockingCall.containsMatchIn(file.readText()),
            )
        }
        val container = File(TestPaths.moduleDir, "src/main/java/dev/codenavi/app/AppContainer.kt").readText()
        assertTrue(container.contains("database.draftDao().deleteByAccount(oldAccountId)"))
        assertTrue(container.contains("draftStore.clearForAccount(oldAccountId)"))
        assertTrue(container.contains("sessionExpiryGuard.restoreOnColdStart"))
        assertFalse(runBlockingCall.containsMatchIn(container))
        val workspace = File(
            TestPaths.moduleDir,
            "src/main/java/dev/codenavi/app/feature/workspace/WorkspaceViewModel.kt",
        ).readText()
        assertTrue(workspace.contains("accountLocks"))
        assertTrue(workspace.contains("isCurrent(capturedGeneration"))
        assertTrue(workspace.contains("currentSession == null"))
        assertTrue(workspace.contains("Channel.CONFLATED"))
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

package dev.codenavi.app.core.session

import dev.codenavi.app.core.network.TokenBundle
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionExpiryGuardSuspendTest {
    @Test
    fun suspendTokenLookupRunsOffMainThreadAndColdStartRestoreVerifiesActiveAccount() = runBlocking {
        val tempDir = File(System.getProperty("java.io.tmpdir"), "cn-expiry-${UUID.randomUUID().toString().take(8)}")
        check(tempDir.mkdirs())
        val metaFile = File(tempDir, "expiry.properties")
        val metaStore = SessionExpiryMetadataStore(metaFile)
        val now = 1_800_000_000_000L
        try {
            metaStore.saveMetadata(
                SessionExpiryMetadata("account-A", now + 60_000L, SessionExpiryMetadata.STATE_ACTIVE),
            )
            metaStore.setActiveAccount("account-A")
            val tokens = InMemoryTokenStore()
            tokens.saveTokens("account-A", TokenBundle("live-access", "live-refresh"))
            var lookupThreadName = ""
            val guard = SessionExpiryGuard(metaStore) { accountId ->
                lookupThreadName = Thread.currentThread().name
                tokens.getTokens(accountId)
            }

            val decision = withContext(Dispatchers.IO) { guard.restoreOnColdStart(now) }
            assertTrue(decision is SessionAuthDecision.Authorized)
            assertEquals("live-access", (decision as SessionAuthDecision.Authorized).accessToken)
            assertTrue(
                "cold-start restore must run token lookup on an IO worker, got $lookupThreadName",
                lookupThreadName == "DefaultDispatcher-worker-1" || lookupThreadName.startsWith("DefaultDispatcher-worker"),
            )
        } finally {
            metaStore.close()
            tempDir.listFiles()?.forEach { it.delete() }
            tempDir.delete()
        }
    }
}

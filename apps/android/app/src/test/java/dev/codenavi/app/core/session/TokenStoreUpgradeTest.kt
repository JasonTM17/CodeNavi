package dev.codenavi.app.core.session

import android.app.Application
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.network.TokenBundle
import java.util.Base64
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Deterministic cipher seam that mirrors the real envelope semantics (v2 binds accountId as AAD,
 * legacy v1 does not). The real AndroidKeyStore AES/GCM path is verified by source invariants;
 * AndroidKeyStore itself is NOT_RUN on JVM.
 */
private class SoftwareAadTokenCrypto : TokenCrypto {
    private val mask = "codenavi-test-crypto-mask".toByteArray(Charsets.UTF_8)

    private fun transform(bytes: ByteArray): ByteArray =
        ByteArray(bytes.size) { i -> (bytes[i].toInt() xor mask[i % mask.size].toInt()).toByte() }

    override fun encrypt(plaintext: String, accountId: String): Pair<String, String> {
        val iv = "fixed-iv-123".toByteArray(Charsets.UTF_8)
        val bound = (plaintext + AAD_SEPARATOR + accountId).toByteArray(Charsets.UTF_8)
        val ct = transform(bound)
        return Base64.getEncoder().encodeToString(iv) to Base64.getEncoder().encodeToString(ct)
    }

    override fun decrypt(ivB64: String, ctB64: String, accountId: String, withAad: Boolean): String {
        val decoded = String(transform(Base64.getDecoder().decode(ctB64)), Charsets.UTF_8)
        if (!withAad) return decoded
        val suffix = AAD_SEPARATOR + accountId
        if (!decoded.endsWith(suffix)) throw IllegalArgumentException("AAD mismatch")
        return decoded.removeSuffix(suffix)
    }

    fun legacyV1Ciphertext(plaintext: String): String {
        val iv = "fixed-iv-123".toByteArray(Charsets.UTF_8)
        val ct = transform(plaintext.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(iv) + "|" + Base64.getEncoder().encodeToString(ct)
    }

    companion object {
        const val AAD_SEPARATOR = "\u0000aad="
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class TokenStoreUpgradeTest {
    @Test
    fun legacyV1CiphertextReadsAndAutoUpgradesToV2WithAccountAadWithoutLoggingOut() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val crypto = SoftwareAadTokenCrypto()
        val store = KeystoreTokenStore(context, crypto)
        val accountId = "account-A"
        val prefKey = stringPreferencesKey(KeystoreTokenStore.KEY_PREFIX + accountId)

        val legacyRaw = crypto.legacyV1Ciphertext("legacy-access\nlegacy-refresh")
        context.tokenDataStore.edit { prefs -> prefs[prefKey] = legacyRaw }

        val firstRead = store.getTokens(accountId)
        assertEquals(TokenBundle("legacy-access", "legacy-refresh"), firstRead)

        val upgradedRaw = context.tokenDataStore.data.first()[prefKey]!!
        assertTrue("legacy ciphertext must be re-encrypted as v2", upgradedRaw.startsWith(KeystoreTokenStore.V2_PREFIX))
        assertNotEquals(legacyRaw, upgradedRaw)
        assertEquals(TokenBundle("legacy-access", "legacy-refresh"), store.getTokens(accountId))

        // AAD binds v2 ciphertext to the owning account: a copied payload for another account fails closed.
        val accountBKey = stringPreferencesKey(KeystoreTokenStore.KEY_PREFIX + "account-B")
        context.tokenDataStore.edit { prefs -> prefs[accountBKey] = upgradedRaw }
        assertNull("v2 ciphertext must not decrypt under a different accountId AAD", store.getTokens("account-B"))

        store.saveTokens("account-C", TokenBundle("c-access", "c-refresh"))
        val v2Raw = context.tokenDataStore.data.first()[stringPreferencesKey(KeystoreTokenStore.KEY_PREFIX + "account-C")]!!
        assertTrue(v2Raw.startsWith(KeystoreTokenStore.V2_PREFIX))
        assertEquals(TokenBundle("c-access", "c-refresh"), store.getTokens("account-C"))

        store.clearTokens(accountId)
        store.clearTokens("account-B")
        store.clearTokens("account-C")
    }
}

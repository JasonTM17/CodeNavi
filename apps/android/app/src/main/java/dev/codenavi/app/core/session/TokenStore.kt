package dev.codenavi.app.core.session

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import dev.codenavi.app.core.network.TokenBundle
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

interface TokenStore {
    suspend fun saveTokens(accountId: String, tokens: TokenBundle)

    suspend fun getTokens(accountId: String): TokenBundle?

    suspend fun clearTokens(accountId: String)

    suspend fun clearAll()
}

class InMemoryTokenStore : TokenStore {
    private val map = java.util.concurrent.ConcurrentHashMap<String, TokenBundle>()
    val clearedAccounts = java.util.Collections.synchronizedList(mutableListOf<String>())
    private val _clearAllCount = java.util.concurrent.atomic.AtomicInteger(0)
    val clearAllCount: Int get() = _clearAllCount.get()

    override suspend fun saveTokens(accountId: String, tokens: TokenBundle) {
        map[accountId] = tokens
    }

    override suspend fun getTokens(accountId: String): TokenBundle? = map[accountId]

    override suspend fun clearTokens(accountId: String) {
        clearedAccounts.add(accountId)
        map.remove(accountId)
    }

    override suspend fun clearAll() {
        _clearAllCount.incrementAndGet()
        map.clear()
    }
}

private val Context.tokenDataStore: DataStore<Preferences> by preferencesDataStore(name = "codenavi_keystore_tokens")

/**
 * Real app token store: AES-256/GCM envelope encryption using a non-exportable Android Keystore key.
 * Only ciphertext + IV are written to Preferences DataStore; plaintext tokens never touch Room or plain SharedPreferences.
 * Excluded from Auto Backup via dataExtractionRules/backup_rules.
 */
class KeystoreTokenStore(private val context: Context) : TokenStore {
    private val keyAlias = "codenavi_token_store_aes_gcm"
    private val prefix = "tok_cipher_"

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey
        val generator = KeyGenerator.getInstance("AES", "AndroidKeyStore")
        generator.init(
            android.security.keystore.KeyGenParameterSpec.Builder(
                keyAlias,
                android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or
                    android.security.keystore.KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(plaintext: String): Pair<String, String> {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(iv) to Base64.getEncoder().encodeToString(ct)
    }

    private fun decrypt(ivB64: String, ctB64: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, Base64.getDecoder().decode(ivB64)))
        return String(cipher.doFinal(Base64.getDecoder().decode(ctB64)), Charsets.UTF_8)
    }

    override suspend fun saveTokens(accountId: String, tokens: TokenBundle) {
        val (iv, ct) = encrypt("${tokens.accessToken}\n${tokens.refreshToken}")
        context.tokenDataStore.edit { prefs ->
            prefs[stringPreferencesKey(prefix + accountId)] = "$iv|$ct"
        }
    }

    override suspend fun getTokens(accountId: String): TokenBundle? {
        val raw = context.tokenDataStore.data.map { it[stringPreferencesKey(prefix + accountId)] }.first() ?: return null
        val parts = raw.split('|')
        if (parts.size != 2) return null
        return try {
            val plain = decrypt(parts[0], parts[1]).split('\n')
            if (plain.size != 2) null else TokenBundle(plain[0], plain[1])
        } catch (_: Exception) {
            // Unrecoverable after device transfer / keystore key loss -> fail closed to logged out without crashing.
            null
        }
    }

    override suspend fun clearTokens(accountId: String) {
        context.tokenDataStore.edit { prefs -> prefs.remove(stringPreferencesKey(prefix + accountId)) }
    }

    override suspend fun clearAll() {
        context.tokenDataStore.edit { prefs ->
            prefs.asMap().keys.filter { it.name.startsWith(prefix) }.forEach { prefs.remove(it) }
        }
    }
}

fun interface WorkCanceller {
    fun cancelAllWorkByTag(tag: String)
}

class WorkManagerCanceller(private val workManager: androidx.work.WorkManager) : WorkCanceller {
    override fun cancelAllWorkByTag(tag: String) {
        workManager.cancelAllWorkByTag(tag)
    }
}

fun interface CacheCleaner {
    fun clearForAccount(accountId: String)
}

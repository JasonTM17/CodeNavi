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

/** Encryption seam so JVM tests can exercise the versioned envelope without AndroidKeyStore. */
internal interface TokenCrypto {
    fun encrypt(plaintext: String, accountId: String): Pair<String, String>

    fun decrypt(ivB64: String, ctB64: String, accountId: String, withAad: Boolean): String
}

internal val Context.tokenDataStore: DataStore<Preferences> by preferencesDataStore(name = "codenavi_keystore_tokens")

/**
 * Real app token store: AES-256/GCM envelope encryption using a non-exportable Android Keystore key.
 * Only ciphertext + IV are written to Preferences DataStore; plaintext tokens never touch Room or plain SharedPreferences.
 * Excluded from Auto Backup via dataExtractionRules/backup_rules.
 *
 * Versioned envelope (C24 / RT-11):
 *  - `v2|iv|ct` binds the owning `accountId` as GCM AAD.
 *  - Legacy `iv|ct` (v1, no AAD) is still readable and is transparently re-encrypted as v2 on first read,
 *    so an APK upgrade never logs out every active user at once.
 *  - Key generation is synchronized to prevent concurrent first-use calls creating divergent keys.
 */
class KeystoreTokenStore internal constructor(
    private val context: Context,
    private val crypto: TokenCrypto,
) : TokenStore {
    constructor(context: Context) : this(context, AndroidKeystoreTokenCrypto())

    internal data class ParsedEnvelope(
        val ivB64: String,
        val ctB64: String,
        val withAad: Boolean,
    )

    override suspend fun saveTokens(accountId: String, tokens: TokenBundle) {
        val (iv, ct) = crypto.encrypt("${tokens.accessToken}\n${tokens.refreshToken}", accountId)
        val payload = formatV2(iv, ct)
        context.tokenDataStore.edit { prefs ->
            prefs[stringPreferencesKey(KEY_PREFIX + accountId)] = payload
        }
    }

    override suspend fun getTokens(accountId: String): TokenBundle? {
        val raw = context.tokenDataStore.data.map { it[stringPreferencesKey(KEY_PREFIX + accountId)] }.first() ?: return null
        val envelope = parseEnvelope(raw) ?: return null
        val plain = try {
            crypto.decrypt(envelope.ivB64, envelope.ctB64, accountId, envelope.withAad).split('\n')
        } catch (_: Exception) {
            // Unrecoverable after device transfer / keystore key loss / AAD mismatch -> fail closed to logged out without crashing.
            return null
        }
        if (plain.size != 2) return null
        val tokens = TokenBundle(plain[0], plain[1])
        if (!envelope.withAad) {
            // Legacy v1 -> v2 auto-migration keeps the current session alive without logging the user out.
            runCatching { saveTokens(accountId, tokens) }
        }
        return tokens
    }

    override suspend fun clearTokens(accountId: String) {
        context.tokenDataStore.edit { prefs -> prefs.remove(stringPreferencesKey(KEY_PREFIX + accountId)) }
    }

    override suspend fun clearAll() {
        context.tokenDataStore.edit { prefs ->
            prefs.asMap().keys.filter { it.name.startsWith(KEY_PREFIX) }.forEach { prefs.remove(it) }
        }
    }

    internal companion object {
        internal const val KEY_PREFIX = "tok_cipher_"
        internal const val V2_PREFIX = "v2|"
        private const val KEY_ALIAS = "codenavi_token_store_aes_gcm"

        /** Synchronized key creation prevents concurrent first-use calls creating divergent keys. */
        @Synchronized
        internal fun getOrCreateKey(): SecretKey {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = ks.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
            if (existing != null) return existing.secretKey
            val generator = KeyGenerator.getInstance("AES", "AndroidKeyStore")
            generator.init(
                android.security.keystore.KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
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

        internal fun formatV2(ivB64: String, ctB64: String): String = "$V2_PREFIX$ivB64|$ctB64"

        internal fun parseEnvelope(raw: String): ParsedEnvelope? {
            if (raw.startsWith(V2_PREFIX)) {
                val parts = raw.removePrefix(V2_PREFIX).split('|')
                if (parts.size != 2 || parts.any { it.isEmpty() }) return null
                return ParsedEnvelope(parts[0], parts[1], withAad = true)
            }
            val parts = raw.split('|')
            if (parts.size != 2 || parts.any { it.isEmpty() }) return null
            return ParsedEnvelope(parts[0], parts[1], withAad = false)
        }
    }
}

internal class AndroidKeystoreTokenCrypto : TokenCrypto {
    override fun encrypt(plaintext: String, accountId: String): Pair<String, String> {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, KeystoreTokenStore.getOrCreateKey())
        cipher.updateAAD(accountId.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(iv) to Base64.getEncoder().encodeToString(ct)
    }

    override fun decrypt(ivB64: String, ctB64: String, accountId: String, withAad: Boolean): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            KeystoreTokenStore.getOrCreateKey(),
            GCMParameterSpec(128, Base64.getDecoder().decode(ivB64)),
        )
        if (withAad) cipher.updateAAD(accountId.toByteArray(Charsets.UTF_8))
        return String(cipher.doFinal(Base64.getDecoder().decode(ctB64)), Charsets.UTF_8)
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

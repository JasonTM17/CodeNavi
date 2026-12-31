package dev.codenavi.app.core.network.pkce

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

data class PkcePair(
    val verifier: String,
    val challenge: String,
    val state: String,
    val nonce: String? = null,
)

class AuthCallbackException(val code: String) : Exception(code)

object Pkce {
    private const val VERIFIER_REGEX = "^[A-Za-z0-9._~-]{43,128}$"

    /** Minimum state/nonce entropy characters (32 random bytes -> 43 base64url chars). */
    const val MIN_STATE_LENGTH: Int = 32

    fun generateVerifier(random: SecureRandom = SecureRandom(), byteLength: Int = 32): String {
        require(byteLength >= 32) { "Verifier entropy must be at least 32 bytes" }
        val bytes = ByteArray(byteLength)
        random.nextBytes(bytes)
        val verifier = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        require(verifier.length in 43..128 && verifier.matches(VERIFIER_REGEX.toRegex()))
        return verifier
    }

    fun challengeS256(verifier: String): String {
        require(verifier.matches(VERIFIER_REGEX.toRegex())) { "Verifier violates RFC 7636 charset/length" }
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun generateState(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun generateNonce(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun generate(random: SecureRandom = SecureRandom()): PkcePair {
        val verifier = generateVerifier(random)
        return PkcePair(
            verifier = verifier,
            challenge = challengeS256(verifier),
            state = generateState(random),
            nonce = generateNonce(random),
        )
    }

    fun isValidVerifier(verifier: String): Boolean = verifier.matches(VERIFIER_REGEX.toRegex())

    fun validateCallback(
        expectedState: String,
        returnedState: String?,
        code: String?,
        error: String? = null,
        expectedNonce: String? = null,
        returnedNonce: String? = null,
    ): String {
        if (error != null) throw AuthCallbackException("AUTH_CALLBACK_PROVIDER_ERROR")
        // Reject an empty/short expected state before constant-time compare: isEqual(empty, empty) is true.
        if (expectedState.length < MIN_STATE_LENGTH || returnedState == null) {
            throw AuthCallbackException("AUTH_STATE_MISMATCH")
        }
        val expectedBytes = expectedState.toByteArray(Charsets.US_ASCII)
        val returnedBytes = returnedState.toByteArray(Charsets.US_ASCII)
        if (!MessageDigest.isEqual(expectedBytes, returnedBytes)) {
            throw AuthCallbackException("AUTH_STATE_MISMATCH")
        }
        if (expectedNonce != null) {
            if (expectedNonce.length < MIN_STATE_LENGTH || returnedNonce == null) {
                throw AuthCallbackException("AUTH_NONCE_MISMATCH")
            }
            val expectedNonceBytes = expectedNonce.toByteArray(Charsets.US_ASCII)
            val returnedNonceBytes = returnedNonce.toByteArray(Charsets.US_ASCII)
            if (!MessageDigest.isEqual(expectedNonceBytes, returnedNonceBytes)) {
                throw AuthCallbackException("AUTH_NONCE_MISMATCH")
            }
        }
        if (code.isNullOrBlank()) throw AuthCallbackException("AUTH_CODE_MISSING")
        return code
    }
}

/**
 * Explicit RFC 8252 client configuration. Endpoints have no baked-in defaults: the app
 * contributes real deployment values instead of a placeholder authorization host.
 */
data class OAuthClientConfig(
    val authorizationEndpoint: String,
    val tokenEndpoint: String,
    val clientId: String,
    val redirectUri: String,
)

object AuthUrlBuilder {
    private fun percentEncode(value: String): String {
        val allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~".toSet()
        val out = StringBuilder()
        for (byte in value.toByteArray(Charsets.UTF_8)) {
            val ch = byte.toInt().toChar()
            if (ch in allowed) {
                out.append(ch)
            } else {
                out.append('%')
                out.append(String.format("%02X", byte.toInt() and 0xFF))
            }
        }
        return out.toString()
    }

    fun buildAuthorizationUriString(config: OAuthClientConfig, pkce: PkcePair): String {
        val params = buildList {
            add("response_type" to "code")
            add("client_id" to config.clientId)
            add("redirect_uri" to config.redirectUri)
            add("code_challenge" to pkce.challenge)
            add("code_challenge_method" to "S256")
            add("state" to pkce.state)
            if (!pkce.nonce.isNullOrBlank()) add("nonce" to pkce.nonce)
        }
        val query = params.joinToString("&") { (k, v) -> "${percentEncode(k)}=${percentEncode(v)}" }
        val sep = if (config.authorizationEndpoint.contains('?')) "&" else "?"
        return config.authorizationEndpoint + sep + query
    }
}

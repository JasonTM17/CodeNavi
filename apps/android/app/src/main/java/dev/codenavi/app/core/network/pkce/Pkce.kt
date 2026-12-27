package dev.codenavi.app.core.network.pkce

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

data class PkcePair(
    val verifier: String,
    val challenge: String,
    val state: String,
)

class AuthCallbackException(val code: String) : Exception(code)

object Pkce {
    private const val VERIFIER_REGEX = "^[A-Za-z0-9._~-]{43,128}$"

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

    fun generate(random: SecureRandom = SecureRandom()): PkcePair {
        val verifier = generateVerifier(random)
        return PkcePair(verifier = verifier, challenge = challengeS256(verifier), state = generateState(random))
    }

    fun isValidVerifier(verifier: String): Boolean = verifier.matches(VERIFIER_REGEX.toRegex())

    fun validateCallback(expectedState: String, returnedState: String?, code: String?, error: String? = null): String {
        if (error != null) throw AuthCallbackException("AUTH_CALLBACK_PROVIDER_ERROR")
        val expectedBytes = expectedState.toByteArray(Charsets.US_ASCII)
        val returnedBytes = returnedState?.toByteArray(Charsets.US_ASCII) ?: ByteArray(0)
        if (!MessageDigest.isEqual(expectedBytes, returnedBytes)) {
            throw AuthCallbackException("AUTH_STATE_MISMATCH")
        }
        if (code.isNullOrBlank()) throw AuthCallbackException("AUTH_CODE_MISSING")
        return code
    }
}

data class OAuthClientConfig(
    val authorizationEndpoint: String = "https://auth.codenavi.example.edu.vn/oauth/authorize",
    val tokenEndpoint: String = "https://auth.codenavi.example.edu.vn/oauth/token",
    val clientId: String = "codenavi-android",
    val redirectUri: String = "https://codenavi.example.edu.vn/auth/callback",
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
        val params = listOf(
            "response_type" to "code",
            "client_id" to config.clientId,
            "redirect_uri" to config.redirectUri,
            "code_challenge" to pkce.challenge,
            "code_challenge_method" to "S256",
            "state" to pkce.state,
        )
        val query = params.joinToString("&") { (k, v) -> "${percentEncode(k)}=${percentEncode(v)}" }
        val sep = if (config.authorizationEndpoint.contains('?')) "&" else "?"
        return config.authorizationEndpoint + sep + query
    }
}

package dev.codenavi.app.core.network

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import dev.codenavi.app.core.network.pkce.AuthCallbackException
import dev.codenavi.app.core.network.pkce.AuthUrlBuilder
import dev.codenavi.app.core.network.pkce.OAuthClientConfig
import dev.codenavi.app.core.network.pkce.Pkce
import dev.codenavi.app.testing.TestPaths

class PkceRfc7636Test {
    @Test
    fun officialRfc7636AppendixBVectorProducesExactChallenge() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        assertEquals(43, verifier.length)
        assertTrue(Pkce.isValidVerifier(verifier))
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Pkce.challengeS256(verifier))
    }

    @Test
    fun generatedVerifiersMeetRfc7636LengthAndCharsetBounds() {
        val charset = Regex("^[A-Za-z0-9._~-]+$")
        repeat(100) {
            val pair = Pkce.generate()
            assertTrue(pair.verifier.length in 43..128)
            assertEquals(43, pair.verifier.length) // 32 random bytes -> 43 base64url-no-pad chars
            assertTrue(charset.matches(pair.verifier))
            assertTrue(Pkce.isValidVerifier(pair.verifier))
            assertEquals(43, pair.challenge.length)
            assertEquals(43, pair.state.length)
            assertEquals(Pkce.challengeS256(pair.verifier), pair.challenge)
        }
        // Bounds: 42 and 129 chars or non-unreserved characters are rejected.
        assertFalse(Pkce.isValidVerifier("a".repeat(42)))
        assertFalse(Pkce.isValidVerifier("a".repeat(129)))
        assertFalse(Pkce.isValidVerifier("a".repeat(42) + "+"))
        assertFalse(Pkce.isValidVerifier("a".repeat(42) + "="))
        assertTrue(Pkce.isValidVerifier("a".repeat(128)))
    }

    @Test
    fun callbackRejectsWrongStateAndMissingCodeAndProviderError() {
        val expected = Pkce.generateState()
        val code = Pkce.validateCallback(expectedState = expected, returnedState = expected, code = "auth-code-123")
        assertEquals("auth-code-123", code)

        try {
            Pkce.validateCallback(expectedState = expected, returnedState = Pkce.generateState(), code = "auth-code-123")
            fail("Expected AUTH_STATE_MISMATCH for wrong state")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_STATE_MISMATCH", e.code)
        }

        try {
            Pkce.validateCallback(expectedState = expected, returnedState = null, code = "auth-code-123")
            fail("Expected AUTH_STATE_MISMATCH for missing state")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_STATE_MISMATCH", e.code)
        }

        try {
            Pkce.validateCallback(expectedState = expected, returnedState = expected, code = null)
            fail("Expected AUTH_CODE_MISSING")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_CODE_MISSING", e.code)
        }

        try {
            Pkce.validateCallback(expectedState = expected, returnedState = expected, code = "c", error = "access_denied")
            fail("Expected AUTH_CALLBACK_PROVIDER_ERROR")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_CALLBACK_PROVIDER_ERROR", e.code)
        }
    }

    @Test
    fun callbackRejectsEmptyAndShortExpectedStateBecauseEmptyEqualsEmptyInConstantTimeCompare() {
        for (shortState in listOf("", "a", "a".repeat(31))) {
            try {
                Pkce.validateCallback(expectedState = shortState, returnedState = shortState, code = "auth-code-123")
                fail("Expected AUTH_STATE_MISMATCH for expectedState length ${shortState.length}")
            } catch (e: AuthCallbackException) {
                assertEquals("AUTH_STATE_MISMATCH", e.code)
            }
        }
        assertEquals(
            "auth-code-123",
            Pkce.validateCallback(expectedState = "a".repeat(32), returnedState = "a".repeat(32), code = "auth-code-123"),
        )
    }

    @Test
    fun callbackNonceValidationIsDefensiveAndGeneratedPairCarriesNonce() {
        val pair = Pkce.generate()
        assertTrue((pair.nonce ?: "").length >= Pkce.MIN_STATE_LENGTH)
        assertEquals(
            "auth-code-123",
            Pkce.validateCallback(
                expectedState = pair.state,
                returnedState = pair.state,
                code = "auth-code-123",
                expectedNonce = pair.nonce,
                returnedNonce = pair.nonce,
            ),
        )
        try {
            Pkce.validateCallback(
                expectedState = pair.state,
                returnedState = pair.state,
                code = "auth-code-123",
                expectedNonce = pair.nonce,
                returnedNonce = Pkce.generateNonce(),
            )
            fail("Expected AUTH_NONCE_MISMATCH for wrong nonce")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_NONCE_MISMATCH", e.code)
        }
        try {
            Pkce.validateCallback(
                expectedState = pair.state,
                returnedState = pair.state,
                code = "auth-code-123",
                expectedNonce = pair.nonce,
                returnedNonce = null,
            )
            fail("Expected AUTH_NONCE_MISMATCH for missing nonce")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_NONCE_MISMATCH", e.code)
        }
        try {
            Pkce.validateCallback(
                expectedState = pair.state,
                returnedState = pair.state,
                code = "auth-code-123",
                expectedNonce = "short",
                returnedNonce = "short",
            )
            fail("Expected AUTH_NONCE_MISMATCH for short expected nonce")
        } catch (e: AuthCallbackException) {
            assertEquals("AUTH_NONCE_MISMATCH", e.code)
        }
        val manifest = File(TestPaths.moduleDir, "src/main/AndroidManifest.xml").readText()
        assertFalse("Dead /auth/callback intent filter must not be added", manifest.contains("/auth/callback"))
    }

    @Test
    fun authorizationUrlUsesRfc8252S256AndNeverWebViewAuth() {
        val pair = PkcePairFixture.pair
        // Endpoints are supplied explicitly by the deployment build; no placeholder AS is baked in.
        val config = OAuthClientConfig(
            authorizationEndpoint = "https://auth.example.test/oauth/authorize",
            tokenEndpoint = "https://auth.example.test/oauth/token",
            clientId = "codenavi-android",
            redirectUri = "https://oj.example.test/auth/callback",
        )
        val url = AuthUrlBuilder.buildAuthorizationUriString(config, pair)
        assertTrue(url.startsWith("https://auth.example.test/oauth/authorize?"))
        assertTrue(url.contains("response_type=code"))
        assertTrue(url.contains("code_challenge=${pair.challenge}"))
        assertTrue(url.contains("code_challenge_method=S256"))
        assertTrue(url.contains("state=${pair.state}"))
        assertTrue(url.contains("nonce=${pair.nonce}"))
        assertTrue(url.contains("redirect_uri=https%3A%2F%2Foj.example.test%2Fauth%2Fcallback"))
        assertFalse(url.contains("code_challenge_method=plain"))

        val webViewNeedle = "android.webkit." + "WebView"
        for (file in TestPaths.mainKotlinFiles()) {
            assertFalse("Embedded WebView reference found in ${file.name}", file.readText().contains(webViewNeedle))
        }
    }

    private object PkcePairFixture {
        val pair = Pkce.generate()
    }
}

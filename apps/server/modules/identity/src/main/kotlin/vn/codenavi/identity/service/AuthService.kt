package vn.codenavi.identity.service

import com.fasterxml.jackson.databind.JsonNode
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.identity.dto.LoginRequest
import vn.codenavi.identity.dto.PermissionsDto
import vn.codenavi.identity.dto.RegisterRequest
import vn.codenavi.identity.dto.SessionInfoDto
import vn.codenavi.identity.dto.SessionResponse
import vn.codenavi.identity.dto.SessionUserDto
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Clock
import java.time.Instant
import java.util.Base64
import java.util.UUID
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * PBKDF2-HMAC-SHA256 password hashing with a random 16-byte salt per user.
 * Encoded format: pbkdf2_sha256$<iterations>$<saltBase64>$<hashBase64>.
 * Plaintext passwords and encoded hashes are never logged.
 */
internal object PasswordHasher {
    private const val PREFIX = "pbkdf2_sha256"
    private const val ALGORITHM = "PBKDF2WithHmacSHA256"
    private const val KEY_LENGTH_BITS = 256
    private const val SALT_BYTES = 16
    private const val MIN_ITERATIONS = 10_000
    private const val MAX_ITERATIONS = 2_000_000
    const val ITERATIONS = 210_000
    private val random = SecureRandom()

    fun hash(password: String): String {
        val salt = ByteArray(SALT_BYTES).also(random::nextBytes)
        val derived = derive(password, salt, ITERATIONS, KEY_LENGTH_BITS)
        val separator = "\$"
        return listOf(
            PREFIX,
            ITERATIONS.toString(),
            Base64.getEncoder().encodeToString(salt),
            Base64.getEncoder().encodeToString(derived),
        ).joinToString(separator)
    }

    fun verify(password: String, encoded: String?): Boolean {
        if (encoded.isNullOrBlank()) return false
        val parts = encoded.split("\$")
        if (parts.size != 4 || parts[0] != PREFIX) return false
        val iterations = parts[1].toIntOrNull() ?: return false
        if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) return false
        val salt = decodeBase64(parts[2]) ?: return false
        val expected = decodeBase64(parts[3]) ?: return false
        if (salt.isEmpty() || expected.size != KEY_LENGTH_BITS / 8) return false
        val actual = derive(password, salt, iterations, expected.size * 8)
        return MessageDigest.isEqual(actual, expected)
    }

    private fun derive(password: String, salt: ByteArray, iterations: Int, keyLengthBits: Int): ByteArray {
        val chars = password.toCharArray()
        val spec = PBEKeySpec(chars, salt, iterations, keyLengthBits)
        try {
            return SecretKeyFactory.getInstance(ALGORITHM).generateSecret(spec).encoded
        } finally {
            spec.clearPassword()
            chars.fill('\u0000')
        }
    }

    private fun decodeBase64(value: String): ByteArray? {
        return try {
            Base64.getDecoder().decode(value)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

data class IssuedSession(
    val domainId: String,
    val userId: UUID,
    val uid: Long,
    val username: String,
    val displayName: String,
    val roles: Set<String>,
    val rawSessionId: String,
    val csrfToken: String,
    val expiresAt: Instant,
    val bearerToken: String? = null,
)

data class LogoutResult(
    val cookieRevoked: Boolean,
    val bearerRevoked: Boolean,
)

/**
 * Identity use cases: local registration, credential authentication, session
 * issuance/rotation/revocation, CSRF token derivation and session inspection.
 * Instances are stateless and safe for concurrent requests.
 */
class AuthService(
    private val identityApi: IdentityApi,
    private val clock: Clock = Clock.systemUTC(),
    private val sessionSecret: String = "",
    val secureCookies: Boolean = false,
) {
    fun register(
        domainId: String,
        request: RegisterRequest,
        nativeRequested: Boolean = false,
    ): IssuedSession {
        val username = validateUsername(request.username)
        val password = validatePassword(request.password)
        val displayName = resolveDisplayName(request.displayName, username)
        validateOptionalEmail(request.email)
        if (username == "admin") throw ConflictError("USERNAME_UNAVAILABLE")

        val now = clock.instant()
        val passwordHash = PasswordHasher.hash(password)
        val created = identityApi.createUserWithPassword(
            domainId = domainId,
            username = username,
            displayName = displayName,
            passwordHash = passwordHash,
            roles = setOf("learner"),
            now = now,
        )
        return issueSession(
            domainId = domainId,
            userId = created.userId,
            uid = created.uid,
            username = created.username,
            displayName = displayName,
            roles = created.roles,
            now = now,
            nativeRequested = nativeRequested,
        )
    }

    fun login(
        domainId: String,
        request: LoginRequest,
        existingCookieSid: String?,
        nativeRequested: Boolean = false,
    ): IssuedSession {
        val username = validateUsername(request.username)
        val passwordNode = request.password
        if (passwordNode == null || !passwordNode.isTextual) {
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val user = authenticatePassword(domainId, username, passwordNode.textValue())
        val now = clock.instant()
        if (!existingCookieSid.isNullOrBlank() && identityApi.findValidSessionPrincipal(existingCookieSid, now) != null) {
            identityApi.revokeSession(existingCookieSid)
        }
        return issueSession(
            domainId = user.domainId,
            userId = user.userId,
            uid = user.uid,
            username = user.username,
            displayName = user.displayName.ifBlank { user.username },
            roles = user.roles,
            now = now,
            nativeRequested = nativeRequested,
        )
    }

    /**
     * Verifies a username/password pair against the stored PBKDF2 hash in
     * constant time. Unknown, inactive and hash-less accounts still perform a
     * full dummy derivation so response timing does not reveal account state.
     */
    fun authenticatePassword(domainId: String, username: String, password: String): UserCredentialRecord {
        if (password.length > MAX_PASSWORD_CHARS || password.toByteArray(Charsets.UTF_8).size > MAX_PASSWORD_BYTES) {
            PasswordHasher.verify("oversized-password-rejected", DUMMY_PASSWORD_HASH)
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val record = identityApi.findUserByUsername(domainId, username)
        val storedHash = if (record != null && record.status == "active") record.passwordHash else null
        val passwordOk = PasswordHasher.verify(password, storedHash ?: DUMMY_PASSWORD_HASH)
        if (record == null || record.status != "active" || storedHash == null || !passwordOk) {
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        return record
    }

    fun logout(cookieSid: String?, authorizationHeader: String?): LogoutResult {
        var cookieRevoked = false
        if (!cookieSid.isNullOrBlank()) {
            identityApi.revokeSession(cookieSid)
            cookieRevoked = true
        }
        val bearerSid = extractBearerSessionId(authorizationHeader)
        if (bearerSid != null) {
            identityApi.revokeSession(bearerSid)
        }
        return LogoutResult(cookieRevoked = cookieRevoked, bearerRevoked = bearerSid != null)
    }

    fun inspectSession(principal: Principal?, cookieSid: String?): SessionResponse {
        if (principal == null) {
            return SessionResponse(
                authenticated = false,
                domainId = null,
                uid = null,
                username = null,
                roles = emptySet(),
                csrfToken = null,
                user = null,
                permissions = PermissionsDto(author = false, publish = false, rejudge = false),
                session = null,
            )
        }
        val displayName = identityApi.findUserNameById(principal.domainId, principal.userId)
            ?.takeIf { it.isNotBlank() }
            ?: principal.username
        val roles = principal.roles
        val csrfToken = if (!cookieSid.isNullOrBlank() && principal.authMethod != "bearer") {
            csrfTokenFor(cookieSid)
        } else {
            null
        }
        return SessionResponse(
            authenticated = true,
            domainId = principal.domainId,
            uid = principal.uid,
            username = principal.username,
            roles = roles,
            csrfToken = csrfToken,
            user = SessionUserDto(id = principal.uid, name = displayName),
            permissions = permissionsFor(roles),
            session = SessionInfoDto(
                domainId = principal.domainId,
                uid = principal.uid,
                username = principal.username,
                displayName = displayName,
                roles = roles,
            ),
        )
    }

    fun permissionsFor(roles: Set<String>): PermissionsDto {
        val admin = roles.contains("admin")
        val author = admin || roles.contains("author")
        return PermissionsDto(author = author, publish = author, rejudge = admin)
    }

    /**
     * CSRF token is derived from the raw session id with the server secret, so
     * it is unpredictable, bound to exactly one session and needs no extra
     * column in identity.sessions.
     */
    fun csrfTokenFor(rawSessionId: String): String =
        CryptoDigest.hmacSha256Hex(sessionSecret, "$CSRF_CONTEXT$rawSessionId")

    fun bearerTokenFor(rawSessionId: String): String = "$NATIVE_TOKEN_PREFIX.$rawSessionId"

    fun extractBearerSessionId(authorizationHeader: String?): String? {
        if (authorizationHeader.isNullOrBlank()) return null
        val trimmed = authorizationHeader.trim()
        if (!trimmed.startsWith("Bearer ", ignoreCase = true)) return null
        val token = trimmed.substring(7).trim()
        val parts = token.split('.')
        if (parts.size != 2 || parts[0] != NATIVE_TOKEN_PREFIX || parts[1].isBlank()) return null
        return parts[1]
    }

    fun sessionCookieHeader(rawSessionId: String, maxAgeSeconds: Long = SESSION_TTL_SECONDS): String =
        "$SESSION_COOKIE=$rawSessionId; HttpOnly; SameSite=Lax; Path=/${secureSuffix()}; Max-Age=$maxAgeSeconds"

    fun csrfCookieHeader(csrfToken: String, maxAgeSeconds: Long = SESSION_TTL_SECONDS): String =
        "$CSRF_COOKIE=$csrfToken; HttpOnly; SameSite=Lax; Path=/${secureSuffix()}; Max-Age=$maxAgeSeconds"

    fun clearSessionCookieHeader(): String = sessionCookieHeader("", maxAgeSeconds = 0)

    fun clearCsrfCookieHeader(): String = csrfCookieHeader("", maxAgeSeconds = 0)

    private fun issueSession(
        domainId: String,
        userId: UUID,
        uid: Long,
        username: String,
        displayName: String,
        roles: Set<String>,
        now: Instant,
        nativeRequested: Boolean,
    ): IssuedSession {
        val rawSessionId = randomHex(32)
        val csrfToken = csrfTokenFor(rawSessionId)
        identityApi.createSession(
            domainId = domainId,
            userId = userId,
            uid = uid,
            rawSessionId = rawSessionId,
            authMethod = "cookie",
            ttlSeconds = SESSION_TTL_SECONDS,
            now = now,
        )
        return IssuedSession(
            domainId = domainId,
            userId = userId,
            uid = uid,
            username = username,
            displayName = displayName,
            roles = roles,
            rawSessionId = rawSessionId,
            csrfToken = csrfToken,
            expiresAt = now.plusSeconds(SESSION_TTL_SECONDS),
            bearerToken = if (nativeRequested) bearerTokenFor(rawSessionId) else null,
        )
    }

    private fun validateUsername(node: JsonNode?): String {
        if (node == null || !node.isTextual) throw ValidationError("INVALID_USERNAME")
        val normalized = node.textValue().trim().lowercase()
        if (!USERNAME_PATTERN.matches(normalized)) throw ValidationError("INVALID_USERNAME")
        return normalized
    }

    private fun validatePassword(node: JsonNode?): String {
        if (node == null || !node.isTextual) throw ValidationError("INVALID_PASSWORD_POLICY")
        val value = node.textValue()
        if (value.length < 12 || value.length > MAX_PASSWORD_CHARS ||
            value.toByteArray(Charsets.UTF_8).size > MAX_PASSWORD_BYTES
        ) {
            throw ValidationError("INVALID_PASSWORD_POLICY")
        }
        return value
    }

    private fun resolveDisplayName(node: JsonNode?, username: String): String {
        if (node == null || !node.isTextual) return username
        val trimmed = node.textValue().trim()
        return if (trimmed.isEmpty()) username else trimmed.take(64)
    }

    private fun validateOptionalEmail(node: JsonNode?) {
        if (node == null || node.isNull) return
        if (!node.isTextual) throw ValidationError("INVALID_EMAIL")
        val raw = node.textValue()
        if (raw.isEmpty()) return
        if (raw.length > 254) throw ValidationError("INVALID_EMAIL")
        val email = raw.trim().lowercase()
        if (email.length > 254 || !EMAIL_PATTERN.matches(email)) throw ValidationError("INVALID_EMAIL")
    }

    private fun secureSuffix(): String = if (secureCookies) "; Secure" else ""

    private fun randomHex(byteCount: Int): String {
        val bytes = ByteArray(byteCount).also(SESSION_RANDOM::nextBytes)
        val hex = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val value = bytes[i].toInt() and 0xFF
            hex[i * 2] = HEX_CHARS[value ushr 4]
            hex[i * 2 + 1] = HEX_CHARS[value and 0x0F]
        }
        return String(hex)
    }

    companion object {
        const val SESSION_COOKIE = "codenavi_sid"
        const val CSRF_COOKIE = "codenavi_csrf"
        const val CSRF_HEADER = "X-CodeNavi-CSRF"
        const val NATIVE_TOKEN_PREFIX = "codenavi-api"
        const val SESSION_TTL_SECONDS = 7L * 24 * 60 * 60
        const val DEFAULT_DOMAIN_ID = "default"
        private const val CSRF_CONTEXT = "codenavi-csrf:"
        private const val HEX_CHARS = "0123456789abcdef"
        internal const val MAX_PASSWORD_CHARS = 256
        internal const val MAX_PASSWORD_BYTES = 512

        private val USERNAME_PATTERN = Regex("^[a-z0-9][a-z0-9._-]{2,31}$")
        private val EMAIL_PATTERN = Regex("^[^\\s@(),:;<>\\[\\]\\\\\"]+@[^\\s@(),:;<>\\[\\]\\\\\"]+\\.[^\\s@(),:;<>\\[\\]\\\\\"]+$")
        private val SESSION_RANDOM = SecureRandom()

        // Full-cost dummy hash so unknown usernames take the same derivation time.
        private val DUMMY_PASSWORD_HASH: String by lazy {
            PasswordHasher.hash("codenavi-dummy-password-not-a-real-credential")
        }
    }
}

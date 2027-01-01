package vn.codenavi.identity.service

import com.fasterxml.jackson.databind.JsonNode
import vn.codenavi.identity.api.EmailStatusRecord
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.identity.dto.EmailUpdateRequest
import vn.codenavi.identity.dto.EmailVerifyRequest
import vn.codenavi.identity.dto.LoginRequest
import vn.codenavi.identity.dto.OidcProviderDto
import vn.codenavi.identity.dto.PasswordChangeRequest
import vn.codenavi.identity.dto.PasswordForgotRequest
import vn.codenavi.identity.dto.PasswordResetRequest
import vn.codenavi.identity.dto.PermissionsDto
import vn.codenavi.identity.dto.RegisterRequest
import vn.codenavi.identity.dto.SessionInfoDto
import vn.codenavi.identity.dto.SessionResponse
import vn.codenavi.identity.dto.SessionUserDto
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.RateLimitedError
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Clock
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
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

fun interface TokenDeliverySink {
    fun deliver(domainId: String, username: String, email: String?, rawToken: String)
}

/**
 * Identity use cases: local registration, credential authentication, lockout,
 * email verification, password reset/change, auth_version session revocation,
 * CSRF token derivation and session inspection.
 */
class AuthService(
    private val identityApi: IdentityApi,
    private val clock: Clock = Clock.systemUTC(),
    private val sessionSecret: String = "",
    val secureCookies: Boolean = false,
    private val emailVerificationSink: TokenDeliverySink? = null,
    private val passwordResetSink: TokenDeliverySink? = null,
) {
    fun register(
        domainId: String,
        request: RegisterRequest,
        nativeRequested: Boolean = false,
    ): IssuedSession {
        val username = validateUsername(request.username)
        val password = validatePassword(request.password)
        val displayName = resolveDisplayName(request.displayName, username)
        val email = validateOptionalEmail(request.email)
        if (username == "admin") throw ConflictError("USERNAME_UNAVAILABLE")

        val now = clock.instant()
        val passwordHash = PasswordHasher.hash(password)
        val created = identityApi.createUserWithPassword(
            domainId = domainId,
            username = username,
            displayName = displayName,
            passwordHash = passwordHash,
            roles = setOf("learner"),
            email = email,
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
     * constant time. Enforces persistent brute-force lockout and performs a
     * full dummy derivation on unknown/locked/inactive accounts.
     */
    /**
     * C20/RT-04: PBKDF2 is CPU-expensive (210k iterations). A per-(domain, username) semaphore
     * caps parallel derivations outside any database transaction/advisory lock; failed-login
     * counters are still updated atomically in short repository transactions after verify.
     */
    private val passwordVerifyPermits = ConcurrentHashMap<String, Semaphore>()

    private fun verifyPasswordBounded(domainId: String, username: String, password: String, storedHash: String?): Boolean {
        val key = "$domainId:$username"
        val semaphore = passwordVerifyPermits.computeIfAbsent(key) {
            Semaphore(MAX_CONCURRENT_PASSWORD_VERIFIES, true)
        }
        val acquired = try {
            semaphore.tryAcquire(PASSWORD_VERIFY_WAIT_MILLIS, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
        if (!acquired) throw RateLimitedError("LOGIN_BUSY")
        try {
            return PasswordHasher.verify(password, storedHash ?: DUMMY_PASSWORD_HASH)
        } finally {
            semaphore.release()
            if (semaphore.availablePermits() == MAX_CONCURRENT_PASSWORD_VERIFIES && !semaphore.hasQueuedThreads()) {
                passwordVerifyPermits.remove(key, semaphore)
            }
        }
    }

    fun authenticatePassword(domainId: String, username: String, password: String): UserCredentialRecord {
        if (password.length > MAX_PASSWORD_CHARS || password.toByteArray(Charsets.UTF_8).size > MAX_PASSWORD_BYTES) {
            PasswordHasher.verify("oversized-password-rejected", DUMMY_PASSWORD_HASH)
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val now = clock.instant()
        val record = identityApi.findUserByUsername(domainId, username)
        val isLocked = record?.lockedUntil?.isAfter(now) == true
        val storedHash = if (record != null && record.status == "active" && !isLocked) record.passwordHash else null
        val passwordOk = verifyPasswordBounded(domainId, username, password, storedHash)
        if (isLocked) {
            throw RateLimitedError("ACCOUNT_LOCKED")
        }
        if (record == null || record.status != "active" || storedHash == null || !passwordOk) {
            if (record != null && record.status == "active") {
                val lockedUntil = identityApi.recordFailedLogin(
                    domainId = domainId,
                    userId = record.userId,
                    maxAttempts = MAX_FAILED_LOGIN_ATTEMPTS,
                    lockDurationSeconds = LOCKOUT_DURATION_SECONDS,
                    now = now,
                )
                if (lockedUntil != null && lockedUntil.isAfter(now)) {
                    throw RateLimitedError("ACCOUNT_LOCKED")
                }
            }
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        if (record.failedLoginAttempts > 0 || record.lockedUntil != null) {
            identityApi.clearFailedLogins(domainId, record.userId, now)
        }
        return record
    }

    fun changePassword(principal: Principal, request: PasswordChangeRequest) {
        val currentNode = request.currentPassword
        val newPassword = validatePassword(request.newPassword)
        if (currentNode == null || !currentNode.isTextual) {
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val currentPassword = currentNode.textValue()
        if (currentPassword.length > MAX_PASSWORD_CHARS ||
            currentPassword.toByteArray(Charsets.UTF_8).size > MAX_PASSWORD_BYTES
        ) {
            PasswordHasher.verify("oversized-password-rejected", DUMMY_PASSWORD_HASH)
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val now = clock.instant()
        val record = identityApi.findUserById(principal.domainId, principal.userId)
        val isLocked = record?.lockedUntil?.isAfter(now) == true
        val storedHash = if (record != null && record.status == "active" && !isLocked) record.passwordHash else null
        val ok = verifyPasswordBounded(principal.domainId, principal.username, currentPassword, storedHash)
        if (isLocked) throw RateLimitedError("ACCOUNT_LOCKED")
        if (record == null || record.status != "active" || storedHash == null || !ok) {
            // C20: count changePassword verification failures toward the same persistent lockout.
            if (record != null && record.status == "active") {
                val lockedUntil = identityApi.recordFailedLogin(
                    domainId = principal.domainId,
                    userId = principal.userId,
                    maxAttempts = MAX_FAILED_LOGIN_ATTEMPTS,
                    lockDurationSeconds = LOCKOUT_DURATION_SECONDS,
                    now = now,
                )
                if (lockedUntil != null && lockedUntil.isAfter(now)) {
                    throw RateLimitedError("ACCOUNT_LOCKED")
                }
            }
            throw UnauthorizedError("INVALID_CREDENTIALS")
        }
        val updated = identityApi.updatePasswordAndBumpAuthVersion(
            domainId = principal.domainId,
            userId = principal.userId,
            newPasswordHash = PasswordHasher.hash(newPassword),
            now = now,
        )
        if (!updated) throw UnauthorizedError("INVALID_CREDENTIALS")
    }

    fun requestPasswordReset(domainId: String, request: PasswordForgotRequest): Boolean {
        val username = validateUsername(request.username)
        val record = identityApi.findUserByUsername(domainId, username)
        val sink = passwordResetSink
        if (record == null || record.status != "active" || sink == null) {
            return false
        }
        val rawToken = randomHex(32)
        val now = clock.instant()
        val issued = identityApi.issuePasswordResetToken(
            domainId = domainId,
            userId = record.userId,
            uid = record.uid,
            rawToken = rawToken,
            ttlSeconds = PASSWORD_RESET_TTL_SECONDS,
            now = now,
        )
        if (!issued) return false
        val email = identityApi.getEmailStatus(domainId, record.userId).email
        sink.deliver(domainId, record.username, email, rawToken)
        return true
    }

    fun resetPassword(domainId: String, request: PasswordResetRequest) {
        // validatePassword enforces the policy and returns the text value, so the body is read once
        // instead of re-dereferencing the password node afterwards.
        val newPassword = validatePassword(request.password)
        val tokenNode = request.token
        val rawToken = if (tokenNode != null && tokenNode.isTextual) tokenNode.textValue() else ""
        if (!HEX_TOKEN_PATTERN.matches(rawToken)) {
            throw ValidationError("INVALID_RESET_TOKEN")
        }
        val now = clock.instant()
        val userId = identityApi.consumePasswordResetAndUpdatePassword(
            domainId = domainId,
            rawToken = rawToken,
            newPasswordHash = PasswordHasher.hash(newPassword),
            now = now,
        ) ?: throw ValidationError("INVALID_RESET_TOKEN")
        identityApi.revokeAllUserSessions(domainId, userId)
    }

    fun getEmailStatus(principal: Principal): EmailStatusRecord =
        identityApi.getEmailStatus(principal.domainId, principal.userId)

    fun updateEmail(principal: Principal, request: EmailUpdateRequest) {
        val email = validateOptionalEmail(request.email) ?: throw ValidationError("INVALID_EMAIL")
        val updated = identityApi.setEmail(principal.domainId, principal.userId, email, clock.instant())
        if (!updated) throw NotFoundError("USER_NOT_FOUND")
    }

    fun requestEmailVerification(principal: Principal): Boolean {
        val record = identityApi.findUserById(principal.domainId, principal.userId)
        val emailStatus = identityApi.getEmailStatus(principal.domainId, principal.userId)
        val sink = emailVerificationSink
        if (record == null || record.status != "active" || emailStatus.email.isNullOrBlank() || sink == null) {
            return false
        }
        val rawToken = randomHex(32)
        val issued = identityApi.issueEmailVerificationToken(
            domainId = principal.domainId,
            userId = principal.userId,
            uid = principal.uid,
            rawToken = rawToken,
            ttlSeconds = EMAIL_VERIFY_TTL_SECONDS,
            now = clock.instant(),
        )
        if (!issued) return false
        sink.deliver(principal.domainId, record.username, emailStatus.email, rawToken)
        return true
    }

    fun verifyEmail(domainId: String, request: EmailVerifyRequest) {
        val tokenNode = request.token
        val rawToken = if (tokenNode != null && tokenNode.isTextual) tokenNode.textValue() else ""
        if (!HEX_TOKEN_PATTERN.matches(rawToken)) {
            throw ValidationError("INVALID_VERIFICATION_TOKEN")
        }
        val verified = identityApi.verifyEmailToken(domainId, rawToken, clock.instant())
        if (!verified) {
            throw ValidationError("INVALID_VERIFICATION_TOKEN")
        }
    }

    fun listOidcProviders(): List<OidcProviderDto> = emptyList()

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

    private fun validateOptionalEmail(node: JsonNode?): String? {
        if (node == null || node.isNull) return null
        if (!node.isTextual) throw ValidationError("INVALID_EMAIL")
        val raw = node.textValue()
        if (raw.isEmpty()) return null
        if (raw.length > 254) throw ValidationError("INVALID_EMAIL")
        val email = raw.trim().lowercase()
        if (email.length > 254 || !EMAIL_PATTERN.matches(email)) throw ValidationError("INVALID_EMAIL")
        return email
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
        const val EMAIL_VERIFY_TTL_SECONDS = 24L * 60 * 60
        const val PASSWORD_RESET_TTL_SECONDS = 30L * 60
        const val MAX_FAILED_LOGIN_ATTEMPTS = 5
        const val LOCKOUT_DURATION_SECONDS = 15L * 60
        const val DEFAULT_DOMAIN_ID = "default"
        private const val MAX_CONCURRENT_PASSWORD_VERIFIES = 2
        private const val PASSWORD_VERIFY_WAIT_MILLIS = 2_000L
        private const val CSRF_CONTEXT = "codenavi-csrf:"
        private const val HEX_CHARS = "0123456789abcdef"
        internal const val MAX_PASSWORD_CHARS = 256
        internal const val MAX_PASSWORD_BYTES = 512

        private val USERNAME_PATTERN = Regex("^[a-z0-9][a-z0-9._-]{2,31}$")
        private val EMAIL_PATTERN = Regex("^[^\\s@(),:;<>\\[\\]\\\\\"]+@[^\\s@(),:;<>\\[\\]\\\\\"]+\\.[^\\s@(),:;<>\\[\\]\\\\\"]+$")
        private val HEX_TOKEN_PATTERN = Regex("^[a-f0-9]{64}$")
        private val SESSION_RANDOM = SecureRandom()

        // Full-cost dummy hash so unknown usernames take the same derivation time.
        private val DUMMY_PASSWORD_HASH: String by lazy {
            PasswordHasher.hash("codenavi-dummy-password-not-a-real-credential")
        }
    }
}

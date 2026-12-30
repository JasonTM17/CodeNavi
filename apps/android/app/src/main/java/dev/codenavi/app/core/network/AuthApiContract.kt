package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.SessionPermissions
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Result of register (201) or login (200). `bearerToken` is present when the server issues a
 * native Bearer token (Spring with `X-CodeNavi-Client: native`); Node returns cookie+CSRF only
 * and leaves `bearerToken` null while the OkHttp CookieJar keeps the rotated session cookie.
 */
data class AuthSession(
    val authenticated: Boolean,
    val domainId: String,
    val accountId: String,
    val username: String?,
    val displayName: String,
    val roles: List<String> = emptyList(),
    val permissions: SessionPermissions,
    val csrfToken: String,
    val bearerToken: String? = null,
    val httpStatus: Int = 200,
) {
    fun toTokenBundle(): TokenBundle {
        val token = bearerToken ?: throw ApiException("NATIVE_TOKEN_MISSING", 502)
        return TokenBundle(accessToken = token, refreshToken = token)
    }
}

data class BookmarkResult(
    val problemId: Int,
    val bookmarked: Boolean,
    val httpStatus: Int = 200,
)

/** Implemented by production transports that resolve the active token from SessionManager/TokenStore. */
interface SessionTokenBinding {
    fun bindSessionTokenProvider(provider: suspend () -> String?)
}

/** In-memory auth/bookmark state used by the JVM test client in `src/test` without adding socket-backed code. */
interface AuthGateway {
    suspend fun register(username: String, password: String, displayName: String?): AuthSession

    suspend fun login(username: String, password: String): AuthSession

    suspend fun logout(accessToken: String?): Boolean

    suspend fun setBookmark(problemId: Int, bookmarked: Boolean, accessToken: String?): BookmarkResult
}

/**
 * Extended production auth/bookmark surface. `ApiClient` inherits these methods so every
 * production caller can inject either `OkHttpApiClient` or an in-memory client from `src/test`.
 * That client supplies the in-memory [AuthGatewayState] through the default authGateway hook; the
 * production transport overrides each method with real HTTP calls.
 */
interface AuthApiClient {
    val authGateway: AuthGateway? get() = null

    suspend fun register(username: String, password: String, displayName: String? = null): AuthSession =
        authGateway?.register(username, password, displayName)
            ?: throw ApiException("AUTH_TRANSPORT_UNSUPPORTED", 501)

    suspend fun login(username: String, password: String): AuthSession =
        authGateway?.login(username, password)
            ?: throw ApiException("AUTH_TRANSPORT_UNSUPPORTED", 501)

    suspend fun logout(accessToken: String? = null): Boolean =
        authGateway?.logout(accessToken)
            ?: throw ApiException("AUTH_TRANSPORT_UNSUPPORTED", 501)

    suspend fun setBookmark(problemId: Int, bookmarked: Boolean, accessToken: String? = null): BookmarkResult =
        authGateway?.setBookmark(problemId, bookmarked, accessToken)
            ?: throw ApiException("AUTH_TRANSPORT_UNSUPPORTED", 501)
}

class AuthGatewayState : AuthGateway {
    val registerCalls = AtomicInteger(0)
    val loginCalls = AtomicInteger(0)
    val logoutCalls = AtomicInteger(0)
    val bookmarkCalls = AtomicInteger(0)
    val bookmarkStates = ConcurrentHashMap<Int, Boolean>()
    val loggedOutTokens = CopyOnWriteArrayList<String?>()

    @Volatile
    var nextAuthSession: (() -> AuthSession)? = null

    @Volatile
    var bookmarkHandler: (suspend (problemId: Int, bookmarked: Boolean, accessToken: String?) -> BookmarkResult)? = null

    override suspend fun register(username: String, password: String, displayName: String?): AuthSession {
        registerCalls.incrementAndGet()
        nextAuthSession?.let { return it() }
        return AuthSession(
            authenticated = true,
            domainId = "default",
            accountId = "account-registered-$username",
            username = username,
            displayName = displayName ?: username,
            roles = listOf("learner"),
            permissions = SessionPermissions(author = false, publish = false, rejudge = false),
            csrfToken = "fake-csrf-$username",
            bearerToken = "fake-bearer-$username",
            httpStatus = 201,
        )
    }

    override suspend fun login(username: String, password: String): AuthSession {
        loginCalls.incrementAndGet()
        nextAuthSession?.let { return it() }
        return AuthSession(
            authenticated = true,
            domainId = "default",
            accountId = "account-1",
            username = username,
            displayName = username,
            roles = listOf("learner"),
            permissions = SessionPermissions(author = false, publish = false, rejudge = false),
            csrfToken = "fake-csrf-$username",
            bearerToken = "fake-bearer-$username",
            httpStatus = 200,
        )
    }

    override suspend fun logout(accessToken: String?): Boolean {
        logoutCalls.incrementAndGet()
        loggedOutTokens.add(accessToken)
        return true
    }

    override suspend fun setBookmark(problemId: Int, bookmarked: Boolean, accessToken: String?): BookmarkResult {
        bookmarkCalls.incrementAndGet()
        require(problemId > 0) { "problemId must be positive" }
        bookmarkHandler?.let { handler ->
            val result = handler(problemId, bookmarked, accessToken)
            bookmarkStates[result.problemId] = result.bookmarked
            return result
        }
        bookmarkStates[problemId] = bookmarked
        return BookmarkResult(problemId = problemId, bookmarked = bookmarked, httpStatus = 200)
    }
}

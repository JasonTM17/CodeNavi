package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.model.SessionPermissions

class ApiException(
    val code: String,
    val httpStatus: Int,
    val requestId: String? = null,
    override val cause: Throwable? = null,
) : Exception("API error code=$code status=$httpStatus", cause)

data class TokenBundle(val accessToken: String, val refreshToken: String)

data class SessionCheck(
    val accountId: String?,
    val domainId: String = "default",
    val username: String? = null,
    val csrfToken: String = "",
    val permissions: SessionPermissions = SessionPermissions(author = false, publish = false, rejudge = false),
    val authenticated: Boolean = accountId != null,
)

interface ApiClient : AuthApiClient {
    suspend fun getCatalog(accountId: String, domainId: String, accessToken: String?): List<ProblemSummary>
    suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail
    suspend fun getSession(accessToken: String?): SessionCheck

    suspend fun refreshTokens(refreshToken: String): TokenBundle
}

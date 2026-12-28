package dev.codenavi.app.core.testing

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.AuthGatewayState
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SessionCheck
import dev.codenavi.app.core.network.TokenBundle
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

/** Deterministic coroutine gate: signals `entered` when the fake HTTP call suspends, waits for test `complete`. */
class FakeHttpGate<T> {
    val entered = CompletableDeferred<Unit>()
    private val release = CompletableDeferred<T>()

    suspend fun await(ignoreCancellation: Boolean): T =
        if (ignoreCancellation) withContext(NonCancellable) { entered.complete(Unit); release.await() }
        else { entered.complete(Unit); release.await() }

    fun complete(value: T) {
        release.complete(value)
    }

    fun fail(error: Throwable) {
        release.completeExceptionally(error)
    }
}

/**
 * In-memory programmable fake HTTP server client (zero sockets, zero port bindings).
 * Race tests coordinate via [FakeHttpGate] latches, never Thread.sleep / delay races.
 */
class FakeApiClient : ApiClient {
    override val authGateway = AuthGatewayState()
    val catalogCalls = AtomicInteger(0)
    val problemCalls = AtomicInteger(0)
    val sessionCalls = AtomicInteger(0)
    val refreshCallCount = AtomicInteger(0)
    val cancelledCallCount = AtomicInteger(0)
    val observedTokens = java.util.concurrent.CopyOnWriteArrayList<String?>()
    val catalogAccountIds = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val catalogGateRef = AtomicReference<FakeHttpGate<List<ProblemSummary>>?>(null)
    var catalogGate: FakeHttpGate<List<ProblemSummary>>?
        get() = catalogGateRef.get()
        set(value) { catalogGateRef.set(value) }
    /** If non-null, only catalog calls for this accountId consume [catalogGate]. */
    var catalogGateAccountId: String? = null
    var ignoreCatalogCancellation: Boolean = false
    var catalogError: ApiException? = null
    val catalogByAccount = java.util.concurrent.ConcurrentHashMap<String, List<ProblemSummary>>()

    private val sessionGateRef = AtomicReference<FakeHttpGate<SessionCheck>?>(null)
    var sessionGate: FakeHttpGate<SessionCheck>?
        get() = sessionGateRef.get()
        set(value) { sessionGateRef.set(value) }
    var sessionHandler: (suspend (accessToken: String?) -> SessionCheck)? = null
    val tokenToAccount = java.util.concurrent.ConcurrentHashMap<String, String>()

    private val problemGateRef = AtomicReference<FakeHttpGate<ProblemDetail>?>(null)
    var problemGate: FakeHttpGate<ProblemDetail>?
        get() = problemGateRef.get()
        set(value) { problemGateRef.set(value) }
    val problemsById = HashMap<Int, ProblemDetail>()
    val removedProblemIds = HashSet<Int>()
    val unpublishedProblemIds = HashSet<Int>()
    val problemDomainOverrides = HashMap<Int, String>()
    val validAccessTokens = HashSet<String>()
    var requireAuthForProblem = false

    var refreshGate: FakeHttpGate<TokenBundle>? = null
    var refreshIgnoreCancellation: Boolean = false
    var nextRefreshResult: (refreshToken: String, callNumber: Int) -> TokenBundle =
        { rt, n -> TokenBundle(accessToken = "access-rotated-$n", refreshToken = "refresh-rotated-$n") }

    override suspend fun getCatalog(accountId: String, domainId: String, accessToken: String?): List<ProblemSummary> {
        val callNumber = catalogCalls.incrementAndGet()
        catalogAccountIds.add(accountId)
        observedTokens.add(accessToken)
        val gateOnlyFor = catalogGateAccountId
        val gate = if (gateOnlyFor == null || gateOnlyFor == accountId) catalogGateRef.getAndSet(null) else null
        try {
            if (gate != null) return gate.await(ignoreCatalogCancellation)
            catalogError?.let { throw it }
            return catalogByAccount[accountId] ?: emptyList()
        } catch (ce: kotlinx.coroutines.CancellationException) {
            cancelledCallCount.incrementAndGet()
            throw ce
        }
    }

    override suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail {
        problemCalls.incrementAndGet()
        observedTokens.add(accessToken)
        val gate = problemGateRef.getAndSet(null)
        if (gate != null) return gate.await(false)

        if (requireAuthForProblem && accessToken == null) {
            throw ApiException("AUTHENTICATION_REQUIRED", 401, requestId = "fake-req-401")
        }
        if (accessToken != null && validAccessTokens.isNotEmpty() && accessToken !in validAccessTokens) {
            throw ApiException("AUTHENTICATION_REQUIRED", 401, requestId = "fake-req-401")
        }
        if (problemId in removedProblemIds || problemId in unpublishedProblemIds) {
            throw ApiException("ROUTE_NOT_FOUND", 404, requestId = "fake-req-404")
        }
        val detail = problemsById[problemId]
            ?: throw ApiException("ROUTE_NOT_FOUND", 404, requestId = "fake-req-404")
        val expectedDomain = problemDomainOverrides[problemId] ?: detail.domainId
        if (expectedDomain != domainId) {
            // Server hides cross-domain existence with 404 (never returns the other domain's title/body).
            throw ApiException("ROUTE_NOT_FOUND", 404, requestId = "fake-req-crossdomain")
        }
        return detail
    }

    override suspend fun getSession(accessToken: String?): SessionCheck {
        sessionCalls.incrementAndGet()
        val gate = sessionGateRef.getAndSet(null)
        if (gate != null) return gate.await(false)
        sessionHandler?.let { return it(accessToken) }
        if (accessToken == null) {
            throw ApiException("AUTHENTICATION_REQUIRED", 401, requestId = "fake-req-sess-401")
        }
        tokenToAccount[accessToken]?.let { return SessionCheck(accountId = it, domainId = "default") }
        if (validAccessTokens.isNotEmpty() && accessToken !in validAccessTokens) {
            throw ApiException("AUTHENTICATION_REQUIRED", 401, requestId = "fake-req-sess-401")
        }
        return SessionCheck(accountId = "account-from-token", domainId = "default")
    }

    override suspend fun refreshTokens(refreshToken: String): TokenBundle {
        val n = refreshCallCount.incrementAndGet()
        val gate = refreshGate
        if (gate != null) return gate.await(refreshIgnoreCancellation)
        return nextRefreshResult(refreshToken, n)
    }
}

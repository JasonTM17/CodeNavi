package dev.codenavi.app.core.session

import dev.codenavi.app.core.network.TokenBundle
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Test-only in-memory [TokenStore]; never part of production `src/main`. */
class InMemoryTokenStore : TokenStore {
    private val map = ConcurrentHashMap<String, TokenBundle>()
    val clearedAccounts = Collections.synchronizedList(mutableListOf<String>())
    private val _clearAllCount = AtomicInteger(0)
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

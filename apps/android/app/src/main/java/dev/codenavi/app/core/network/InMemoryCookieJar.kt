package dev.codenavi.app.core.network

import java.util.concurrent.CopyOnWriteArrayList
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

/**
 * In-memory cookie jar for the single-process Android client. Cookies are never persisted to
 * Room/SharedPreferences; clearing on logout is explicit. Non-loopback hosts still require HTTPS
 * for Secure cookies; loopback hosts (127.0.0.1/localhost/::1) are treated as trustworthy for local
 * Spring/Node test harnesses that set Secure cookies over an HTTP loopback origin.
 */
class InMemoryCookieJar : CookieJar {
    private val cookies = CopyOnWriteArrayList<Cookie>()

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        for (cookie in cookies) {
            this.cookies.removeIf { existing ->
                existing.name == cookie.name && existing.domain == cookie.domain && existing.path == cookie.path
            }
            if (cookie.expiresAt > System.currentTimeMillis()) {
                this.cookies.add(cookie)
            }
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val now = System.currentTimeMillis()
        val loopback = isLoopback(url.host)
        return cookies.filter { cookie ->
            cookie.expiresAt > now &&
                domainMatches(url.host, cookie.domain) &&
                url.encodedPath.startsWith(cookie.path) &&
                (!cookie.secure || url.isHttps || loopback)
        }
    }

    fun clear() {
        cookies.clear()
    }

    fun cookieValue(name: String): String? = cookies.lastOrNull { it.name == name }?.value

    private fun isLoopback(host: String): Boolean =
        host == "127.0.0.1" || host.equals("localhost", ignoreCase = true) || host == "::1" || host == "[::1]"

    private fun domainMatches(host: String, domain: String): Boolean {
        val normalizedDomain = domain.removePrefix(".")
        return host.equals(normalizedDomain, ignoreCase = true) ||
            host.lowercase().endsWith("." + normalizedDomain.lowercase())
    }
}

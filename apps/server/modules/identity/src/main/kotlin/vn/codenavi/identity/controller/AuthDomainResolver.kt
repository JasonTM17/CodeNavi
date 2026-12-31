package vn.codenavi.identity.controller

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import vn.codenavi.platform.domain.NotFoundError

/**
 * C20: maps the request's Host to a server-configured tenant domain, fail-closed for unknown
 * hosts. It deliberately never reads `X-Forwarded-Host`.
 */
fun interface AuthDomainResolver {
    fun resolveDomainId(request: HttpServletRequest): String
}

class AllowedHostsAuthDomainResolver(
    private val allowedHosts: Map<String, String>,
) : AuthDomainResolver {
    override fun resolveDomainId(request: HttpServletRequest): String {
        val rawHost = request.getHeader("Host")?.trim()?.takeIf { it.isNotEmpty() } ?: request.serverName
        val host = normalizeHost(rawHost)
        return allowedHosts[host] ?: throw NotFoundError("DOMAIN_NOT_FOUND")
    }

    companion object {
        val DEFAULT_MAP: Map<String, String> = mapOf(
            "localhost" to "default",
            "127.0.0.1" to "default",
            "::1" to "default",
        )

        fun parse(raw: String, mapper: ObjectMapper = ObjectMapper()): Map<String, String> {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return DEFAULT_MAP
            if (trimmed.startsWith("{")) {
                val node: JsonNode = try {
                    mapper.readTree(trimmed)
                } catch (_: Exception) {
                    throw IllegalStateException("Invalid codenavi.auth.allowed-hosts JSON mapping")
                }
                if (!node.isObject) throw IllegalStateException("codenavi.auth.allowed-hosts must be an object")
                val out = linkedMapOf<String, String>()
                node.fields().forEach { (host, domain) ->
                    if (domain.isTextual && domain.asText().isNotBlank()) {
                        out[normalizeHost(host)] = domain.asText().trim()
                    }
                }
                return out
            }
            val out = linkedMapOf<String, String>()
            for (entry in trimmed.split(',')) {
                val pair = entry.trim()
                if (pair.isEmpty()) continue
                val separator = pair.indexOf('=')
                if (separator <= 0 || separator == pair.length - 1) {
                    throw IllegalStateException("Invalid codenavi.auth.allowed-hosts entry: $pair")
                }
                out[normalizeHost(pair.substring(0, separator))] = pair.substring(separator + 1).trim()
            }
            return out
        }

        fun normalizeHost(raw: String): String {
            var host = raw.trim().lowercase().removeSuffix(".")
            if (host.startsWith("[")) {
                val close = host.indexOf(']')
                if (close > 0) host = host.substring(1, close)
            } else if (host.count { it == ':' } == 1) {
                host = host.substringBefore(':')
            }
            return host
        }
    }
}

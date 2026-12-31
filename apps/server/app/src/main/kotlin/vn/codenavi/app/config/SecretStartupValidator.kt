package vn.codenavi.app.config

import jakarta.annotation.PostConstruct
import org.springframework.beans.factory.annotation.Value
import org.springframework.core.env.Environment
import org.springframework.stereotype.Component

/**
 * Fails closed at startup when production-like profiles omit or keep known default secrets.
 * Explicit `dev`, `test`, and `local` profiles may continue using synthetic development values.
 */
@Component
class SecretStartupValidator(
    private val env: Environment,
    @Value("\${codenavi.session-secret:}") private val sessionSecret: String,
    @Value("\${codenavi.worker-token:}") private val workerToken: String,
    @Value("\${codenavi.role:all}") private val role: String = "all",
) {
    @PostConstruct
    fun validate() {
        val activeProfiles = env.activeProfiles.map { it.lowercase() }.toSet()
        val hasProdLike = activeProfiles.any { it in PROD_LIKE_PROFILES }
        if (!hasProdLike && activeProfiles.any { it in NON_PROD_PROFILES }) {
            return
        }
        // A30: the injected role was never used, so every process validated every secret. A pure
        // worker must not need an HTTP session secret, and a pure API must not need a worker token.
        val normalizedRole = role.trim().lowercase().ifEmpty { DEFAULT_ROLE }
        if (normalizedRole !in KNOWN_ROLES) {
            throw IllegalStateException(
                "CODENAVI_ROLE must be one of ${KNOWN_ROLES.joinToString(", ")} (got '$role')",
            )
        }
        if (normalizedRole in HTTP_ROLES) {
            val trimmedSession = sessionSecret.trim()
            if (trimmedSession.length < MIN_SECRET_LENGTH || trimmedSession in KNOWN_DEFAULT_SECRETS) {
                throw IllegalStateException(
                    "CODENAVI_SESSION_SECRET must be explicitly configured with at least $MIN_SECRET_LENGTH characters for role '$normalizedRole' outside dev/test/local profiles",
                )
            }
        }
        if (normalizedRole in WORKER_ROLES) {
            val trimmedWorker = workerToken.trim()
            if (trimmedWorker.isEmpty()) {
                throw IllegalStateException(
                    "CODENAVI_WORKER_TOKEN is required for role '$normalizedRole' outside dev/test/local profiles",
                )
            }
            if (trimmedWorker.length < MIN_WORKER_TOKEN_LENGTH || trimmedWorker in KNOWN_DEFAULT_WORKER_TOKENS) {
                throw IllegalStateException(
                    "CODENAVI_WORKER_TOKEN must be explicitly configured without default values and have at least $MIN_WORKER_TOKEN_LENGTH characters for role '$normalizedRole' outside dev/test/local profiles",
                )
            }
        }
    }

    companion object {
        private val NON_PROD_PROFILES = setOf("dev", "test", "local")
        private val PROD_LIKE_PROFILES = setOf("prod", "production", "staging")
        private const val DEFAULT_ROLE = "all"
        private val HTTP_ROLES = setOf("all", "api", "app", "web", "http")
        private val WORKER_ROLES = setOf("all", "worker", "judge")
        private val KNOWN_ROLES = HTTP_ROLES + WORKER_ROLES
        private const val MIN_SECRET_LENGTH = 32
        private const val MIN_WORKER_TOKEN_LENGTH = 24
        private val KNOWN_DEFAULT_SECRETS = setOf(
            "dev-only-change-in-production-not-a-real-secret-0123456789",
        )
        private val KNOWN_DEFAULT_WORKER_TOKENS = setOf(
            "dev-worker-token-change-me",
        )
    }
}

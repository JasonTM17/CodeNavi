package vn.codenavi.identity.dto

import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.JsonNode
import vn.codenavi.platform.domain.ValidationError

/**
 * Request DTOs keep the raw JSON nodes so validation runs in the domain/service
 * layer with the exact contract error codes (INVALID_BODY, INVALID_USERNAME,
 * INVALID_PASSWORD_POLICY, INVALID_EMAIL) instead of silently coercing types.
 */
data class RegisterRequest(
    val username: JsonNode? = null,
    val password: JsonNode? = null,
    val displayName: JsonNode? = null,
    val email: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("username", "password")
        private val ALLOWED_KEYS = REQUIRED_KEYS + setOf("displayName", "email")

        fun fromBody(body: Map<String, JsonNode>?): RegisterRequest {
            if (body == null) throw ValidationError("INVALID_BODY")
            val keys = body.keys
            if (!keys.containsAll(REQUIRED_KEYS) || !ALLOWED_KEYS.containsAll(keys)) {
                throw ValidationError("INVALID_BODY")
            }
            return RegisterRequest(
                username = body["username"],
                password = body["password"],
                displayName = body["displayName"],
                email = body["email"],
            )
        }
    }
}

/**
 * Login body is exactly {username, password} for the web contract. Optional
 * native hints (`audience: "codenavi-api"`, `client: "native"`, `native: true`)
 * are additive: they only opt into receiving the native Bearer token for the
 * freshly issued session and never bypass credential verification.
 */
data class LoginRequest(
    val username: JsonNode? = null,
    val password: JsonNode? = null,
    val nativeHint: Boolean = false,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("username", "password")
        private val OPTIONAL_KEYS = setOf("audience", "client", "native")

        fun fromBody(body: Map<String, JsonNode>?): LoginRequest {
            if (body == null) throw ValidationError("INVALID_BODY")
            val keys = body.keys
            if (!keys.containsAll(REQUIRED_KEYS) || !keys.all { it in REQUIRED_KEYS || it in OPTIONAL_KEYS }) {
                throw ValidationError("INVALID_BODY")
            }
            var nativeHint = false
            body["client"]?.let { node ->
                if (!node.isTextual) throw ValidationError("INVALID_BODY")
                when (node.textValue().trim().lowercase()) {
                    "native" -> nativeHint = true
                    "web" -> Unit
                    else -> throw ValidationError("INVALID_BODY")
                }
            }
            body["audience"]?.let { node ->
                if (!node.isTextual) throw ValidationError("INVALID_BODY")
                when (node.textValue().trim()) {
                    "codenavi-api" -> nativeHint = true
                    "web", "codenavi-web" -> Unit
                    else -> throw ValidationError("INVALID_BODY")
                }
            }
            body["native"]?.let { node ->
                if (!node.isBoolean) throw ValidationError("INVALID_BODY")
                if (node.booleanValue()) nativeHint = true
            }
            return LoginRequest(
                username = body["username"],
                password = body["password"],
                nativeHint = nativeHint,
            )
        }
    }
}

data class PasswordChangeRequest(
    val currentPassword: JsonNode? = null,
    val newPassword: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("currentPassword", "newPassword")

        fun fromBody(body: Map<String, JsonNode>?): PasswordChangeRequest {
            if (body == null || body.keys != REQUIRED_KEYS) {
                throw ValidationError("INVALID_BODY")
            }
            return PasswordChangeRequest(
                currentPassword = body["currentPassword"],
                newPassword = body["newPassword"],
            )
        }
    }
}

data class PasswordForgotRequest(
    val username: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("username")

        fun fromBody(body: Map<String, JsonNode>?): PasswordForgotRequest {
            if (body == null || body.keys != REQUIRED_KEYS) {
                throw ValidationError("INVALID_BODY")
            }
            return PasswordForgotRequest(username = body["username"])
        }
    }
}

data class PasswordResetRequest(
    val token: JsonNode? = null,
    val password: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("token", "password")

        fun fromBody(body: Map<String, JsonNode>?): PasswordResetRequest {
            if (body == null || body.keys != REQUIRED_KEYS) {
                throw ValidationError("INVALID_BODY")
            }
            return PasswordResetRequest(token = body["token"], password = body["password"])
        }
    }
}

data class EmailUpdateRequest(
    val email: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("email")

        fun fromBody(body: Map<String, JsonNode>?): EmailUpdateRequest {
            if (body == null || body.keys != REQUIRED_KEYS) {
                throw ValidationError("INVALID_BODY")
            }
            return EmailUpdateRequest(email = body["email"])
        }
    }
}

data class EmailVerifyRequest(
    val token: JsonNode? = null,
) {
    companion object {
        private val REQUIRED_KEYS = setOf("token")

        fun fromBody(body: Map<String, JsonNode>?): EmailVerifyRequest {
            if (body == null || body.keys != REQUIRED_KEYS) {
                throw ValidationError("INVALID_BODY")
            }
            return EmailVerifyRequest(token = body["token"])
        }
    }
}

data class SessionUserDto(
    val id: Long,
    val name: String,
)

data class PermissionsDto(
    val author: Boolean,
    val publish: Boolean,
    val rejudge: Boolean,
)

data class SessionInfoDto(
    val domainId: String,
    val uid: Long,
    val username: String,
    val displayName: String,
    val roles: Set<String>,
)

/**
 * Session inspection response: keeps every field of the original Spring
 * SessionResponse (authenticated/domainId/uid/username/roles) and adds the
 * contract-aligned user/permissions/csrfToken fields.
 */
data class SessionResponse(
    val authenticated: Boolean,
    val domainId: String?,
    val uid: Long?,
    val username: String?,
    val roles: Set<String>,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val csrfToken: String? = null,
    val user: SessionUserDto? = null,
    val permissions: PermissionsDto = PermissionsDto(author = false, publish = false, rejudge = false),
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val session: SessionInfoDto? = null,
)

/**
 * Reissued session body for register (201) and login (200). The required
 * contract keys are ok/user/csrfToken; the remaining fields mirror the Spring
 * session DTO and are additive. `token` is only present for native opt-in.
 */
data class AuthSessionResponse(
    val ok: Boolean = true,
    val authenticated: Boolean = true,
    val domainId: String,
    val uid: Long,
    val username: String,
    val roles: Set<String>,
    val user: SessionUserDto,
    val csrfToken: String,
    val permissions: PermissionsDto,
    val session: SessionInfoDto,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val token: String? = null,
)

data class OkResponse(
    val ok: Boolean = true,
)

data class DeliverableResponse(
    val ok: Boolean = true,
    val deliverable: Boolean,
)

data class EmailStatusResponse(
    val email: String?,
    val verified: Boolean,
)

data class OidcProviderDto(
    val key: String,
    val displayName: String,
)

data class OidcProvidersResponse(
    val providers: List<OidcProviderDto>,
)

package vn.codenavi.learning.dto

import com.fasterxml.jackson.databind.JsonNode
import vn.codenavi.platform.http.ErrorBody
import java.util.UUID

data class SyncDraftRequest(
    val problemId: Int,
    val language: String,
    val revisionId: UUID,
    val baseVersion: Long,
    val content: String,
)

data class DeleteDraftRequest(
    val problemId: Int,
    val language: String,
    val revisionId: UUID,
    val baseVersion: Long,
)

data class SavePreferencesRequest(
    val settingsJson: String,
    val baseVersion: Long,
)

data class PreferenceResponse(
    val version: Long,
    val settingsJson: String,
)

data class DraftHttpResponse(
    val exists: Boolean,
    val track: String,
    val problemId: Int,
    val language: String,
    val revisionId: String,
    val version: Long,
    val content: String,
    val code: String,
    val deleted: Boolean = false,
    val updatedAt: String? = null,
)

data class DraftSavedResponse(
    val ok: Boolean = true,
    val track: String,
    val problemId: Int,
    val language: String,
    val revisionId: String,
    val version: Long,
    val content: String,
    val code: String,
    val updatedAt: String? = null,
)

data class DraftDeletedResponse(
    val ok: Boolean = true,
    val deleted: Boolean = true,
    val track: String,
    val problemId: Int,
    val language: String,
    val revisionId: String,
    val version: Long,
)

data class DraftConflictResponse(
    val error: ErrorBody,
    val serverVersion: Long,
    val serverCode: String,
    val updatedAt: String? = null,
    val deleted: Boolean = false,
)

data class PreferencesHttpResponse(
    val ok: Boolean = true,
    val version: Long,
    val settings: JsonNode,
    val updatedAt: String? = null,
)

data class PreferencesConflictResponse(
    val error: ErrorBody,
    val serverVersion: Long,
    val serverSettings: JsonNode? = null,
    val updatedAt: String? = null,
)

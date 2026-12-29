package vn.codenavi.learning.dto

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

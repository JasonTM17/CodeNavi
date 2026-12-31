package vn.codenavi.catalog.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.jdbc.core.simple.JdbcClient

/**
 * A23 regression: re-publishing an existing catalog doc only overwrites the metadata keys the
 * revision manifest actually carries. Before the fix `upsertPublishedFromAuthoring` short-circuited
 * on `updatePublicationState` and the seeded title/difficulty/tags/mode were never refreshed.
 */
class PostgresCatalogRepositoryAuthoringOverridesTest {

    /** Projection-only tests must never reach the database. */
    private object UnusedJdbc : JdbcClient {
        override fun sql(sql: String): JdbcClient.StatementSpec =
            throw UnsupportedOperationException("projection tests must not touch the database")
    }

    private val repository = PostgresCatalogRepository(UnusedJdbc, ObjectMapper())

    @Test
    fun `manifest carried fields become column overrides`() {
        val overrides = repository.authoringOverrides(
            mapOf(
                "title" to "  Two Sum II  ",
                "difficulty" to "hard",
                "tags" to listOf("arrays", "  ", "binary-search"),
                "mode" to "stdin_stdout",
            ),
        )
        assertThat(overrides["title"]).isEqualTo("Two Sum II")
        assertThat(overrides["difficulty"]).isEqualTo("hard")
        assertThat(overrides["tags"]).isEqualTo(listOf("arrays", "binary-search"))
        assertThat(overrides["mode"]).isEqualTo("stdin_stdout")
        assertThat(overrides["pillar"]).isEqualTo("algorithm")
    }

    @Test
    fun `absent keys are omitted so stored values survive`() {
        assertThat(repository.authoringOverrides(emptyMap())).isEmpty()
        assertThat(
            repository.authoringOverrides(mapOf("title" to "   ", "difficulty" to "", "tags" to null)),
        ).isEmpty()
    }

    @Test
    fun `slug is never rewritten and an explicit pillar wins over the mode derivation`() {
        val overrides = repository.authoringOverrides(
            mapOf("slug" to "renamed-slug", "pillar" to "SQL", "mode" to "sql_query"),
        )
        assertThat(overrides).doesNotContainKey("slug")
        assertThat(overrides["pillar"]).isEqualTo("sql")
        assertThat(overrides["mode"]).isEqualTo("sql_query")
    }

    @Test
    fun `an unknown pillar falls back to the mode derivation`() {
        val overrides = repository.authoringOverrides(mapOf("pillar" to "nonsense", "mode" to "design_pattern"))
        assertThat(overrides["pillar"]).isEqualTo("patterns")
    }

    @Test
    fun `an unknown mode with no pillar does not invent a difficulty or title`() {
        val overrides = repository.authoringOverrides(mapOf("mode" to "custom_mode"))
        assertThat(overrides["mode"]).isEqualTo("custom_mode")
        assertThat(overrides["pillar"]).isEqualTo("algorithm")
        assertThat(overrides).doesNotContainKeys("difficulty", "title")
    }
}

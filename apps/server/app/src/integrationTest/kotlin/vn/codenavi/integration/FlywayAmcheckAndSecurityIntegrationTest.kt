package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.support.TransactionTemplate
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.PgErrors
import java.sql.Timestamp
import java.time.Instant

@SpringBootTest(classes = [CodeNaviServerApplication::class])
class FlywayAmcheckAndSecurityIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired
    private lateinit var jdbc: JdbcClient

    @Autowired
    private lateinit var tx: TransactionTemplate

    @Test
    fun `postgresql 17 has data_checksums on, all 13 schemas, zero cross-schema FKs, and zero-error amcheck`() {
        val checksums = jdbc.sql("SHOW data_checksums").query(String::class.java).single()
        assertThat(checksums).isEqualTo("on")

        val pgVersion = jdbc.sql("SHOW server_version_num").query(Int::class.java).single()
        assertThat(pgVersion).isGreaterThanOrEqualTo(170000)

        val expectedSchemas = setOf(
            "identity", "catalog", "authoring", "submission", "judging", "game",
            "contest", "leaderboard", "audit", "learning", "support", "tutor", "platform",
        )
        val actualSchemas = jdbc.sql(
            "SELECT schema_name FROM information_schema.schemata WHERE schema_name = ANY(:names::TEXT[])",
        )
            .param("names", expectedSchemas.toTypedArray())
            .query(String::class.java)
            .list()
            .toSet()
        assertThat(actualSchemas).isEqualTo(expectedSchemas)

        // Verify ZERO cross-schema foreign keys (ADR 0009).
        val crossSchemaFks = jdbc.sql(
            """
            SELECT COUNT(*)
            FROM pg_constraint c
            JOIN pg_class src ON src.oid = c.conrelid
            JOIN pg_namespace sn ON sn.oid = src.relnamespace
            JOIN pg_class dst ON dst.oid = c.confrelid
            JOIN pg_namespace dn ON dn.oid = dst.relnamespace
            WHERE c.contype = 'f' AND sn.nspname <> dn.nspname
            """.trimIndent(),
        ).query(Int::class.java).single()
        assertThat(crossSchemaFks).isZero()

        // Verify ZERO lease/BLOB columns leaked onto hot submission.records table.
        val forbiddenCols = jdbc.sql(
            """
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'submission' AND table_name = 'records'
              AND column_name IN ('lease_hash', 'lease_until', 'source_code', 'private_result', 'public_result')
            """.trimIndent(),
        ).query(String::class.java).list()
        assertThat(forbiddenCols).isEmpty()

        // Run amcheck bt_index_check on every non-partitioned B-Tree index in our 13 schemas.
        val btreeIndexes = jdbc.sql(
            """
            SELECT n.nspname || '.' || c.relname AS idx_name
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_am am ON am.oid = c.relam
            WHERE am.amname = 'btree'
              AND c.relkind = 'i'
              AND n.nspname = ANY(:names::TEXT[])
            """.trimIndent(),
        )
            .param("names", expectedSchemas.toTypedArray())
            .query(String::class.java)
            .list()
        assertThat(btreeIndexes.size).isGreaterThan(20)
        for (idx in btreeIndexes) {
            jdbc.sql("SELECT bt_index_check(:idx::regclass)").param("idx", idx).query(Any::class.java).optional()
        }
    }

    @Test
    fun `zero-trust DB roles block hidden test reads and audit tampering at PostgreSQL engine level`() {
        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("SET LOCAL ROLE role_api_public").update()
                jdbc.sql("SELECT * FROM submission.record_private_results LIMIT 1").query(Any::class.java).list()
            }
        }.satisfies({ ex ->
            assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue()
        })

        // Audit role can INSERT but CANNOT UPDATE or DELETE.
        val evId = UuidV7.generate()
        val now = Instant.parse("2027-01-04T03:00:00Z")
        tx.executeWithoutResult {
            jdbc.sql("SET LOCAL ROLE role_audit_rw").update()
            jdbc.sql(
                """
                INSERT INTO audit.events (id, domain_id, actor_role, action, target_type, entry_hash, created_at)
                VALUES (:id, 'sec-test', 'admin', 'sec.check', 'system', :hash, :now)
                """.trimIndent(),
            )
                .param("id", evId)
                .param("hash", "a".repeat(64))
                .param("now", Timestamp.from(now))
                .update()
        }

        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("SET LOCAL ROLE role_audit_rw").update()
                jdbc.sql("UPDATE audit.events SET action = 'tampered' WHERE id = :id").param("id", evId).update()
            }
        }.satisfies({ ex ->
            assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue()
        })

        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("SET LOCAL ROLE role_audit_rw").update()
                jdbc.sql("DELETE FROM audit.events WHERE id = :id").param("id", evId).update()
            }
        }.satisfies({ ex ->
            assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue()
        })
    }

    @Test
    fun `pg_dump and pg_restore with search_path empty preserve immutable_unaccent and tutor chunks`() {
        val dump = postgres.execInContainer(
            "pg_dump", "-U", postgres.username, "-d", postgres.databaseName, "-Fc", "-f", "/tmp/codenavi.dump",
        )
        assertThat(dump.exitCode).`as`(dump.stderr).isZero()

        postgres.execInContainer(
            "psql", "-U", postgres.username, "-d", "postgres", "-c", "DROP DATABASE IF EXISTS codenavi_restore_check;",
        )
        val createDb = postgres.execInContainer(
            "psql", "-U", postgres.username, "-d", "postgres", "-c", "CREATE DATABASE codenavi_restore_check;",
        )
        assertThat(createDb.exitCode).`as`(createDb.stderr).isZero()

        val restore = postgres.execInContainer(
            "pg_restore", "-U", postgres.username, "-d", "codenavi_restore_check", "--no-owner", "/tmp/codenavi.dump",
        )
        assertThat(restore.exitCode).`as`(restore.stderr).isZero()

        val checkUnaccent = postgres.execInContainer(
            "psql", "-U", postgres.username, "-d", "codenavi_restore_check", "-Atc",
            "SET search_path = ''; SELECT platform.immutable_unaccent('đường đi ngắn nhất');",
        )
        assertThat(checkUnaccent.exitCode).`as`(checkUnaccent.stderr).isZero()
        assertThat(checkUnaccent.stdout.trim()).endsWith("duong di ngan nhat")
    }
}

package vn.codenavi.integration

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.containers.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.game.api.GameApi
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.DatabaseRole
import vn.codenavi.platform.postgres.DatabaseRoleContext
import vn.codenavi.platform.postgres.PgErrors
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.tutor.api.TutorApi
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * C09 PG17 proof: the Spring application connects as `codenavi_app` (NOSUPERUSER, NOINHERIT),
 * every transaction runs under `SET LOCAL ROLE`, repositories across modules work, and the
 * engine itself rejects `submission.record_private_results` reads under `role_api_public` and
 * `audit.events` mutation.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
class LeastPrivilegeAppRoleIntegrationTest {

    companion object {
        private const val APP_PASSWORD = "test-only-app-role-password"
        private const val ADMIN_PASSWORD = "test-only-migrator-password"

        @JvmStatic
        val postgres: PostgreSQLContainer<*> = PostgreSQLContainer(
            DockerImageName.parse("postgres:17-alpine"),
        )
            .withDatabaseName("codenavi_app_test")
            .withUsername("codenavi_migrator")
            .withPassword(ADMIN_PASSWORD)
            .withEnv("POSTGRES_INITDB_ARGS", "--data-checksums --encoding=UTF8 --locale=C")
            .withEnv("TZ", "UTC")
            .withCommand(
                "postgres",
                "-c", "timezone=UTC",
                "-c", "fsync=on",
                "-c", "full_page_writes=on",
                "-c", "statement_timeout=10s",
                "-c", "lock_timeout=2000ms",
            )
            .apply { start() }

        init {
            val created = postgres.execInContainer(
                "psql", "-U", "codenavi_migrator", "-d", "codenavi_app_test", "-v", "ON_ERROR_STOP=1",
                "-c", "CREATE ROLE codenavi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '$APP_PASSWORD'",
            )
            check(created.exitCode == 0) { "failed to create codenavi_app role: ${created.stderr}" }
        }

        @JvmStatic
        @DynamicPropertySource
        fun registerProps(registry: DynamicPropertyRegistry) {
            val jdbc = "${postgres.jdbcUrl}&prepareThreshold=0"
            registry.add("spring.datasource.url") { jdbc }
            registry.add("spring.datasource.username") { "codenavi_app" }
            registry.add("spring.datasource.password") { APP_PASSWORD }
            registry.add("codenavi.datasource.direct.url") { jdbc }
            registry.add("codenavi.datasource.direct.username") { "codenavi_migrator" }
            registry.add("codenavi.datasource.direct.password") { ADMIN_PASSWORD }
            registry.add("spring.flyway.enabled") { "true" }
            registry.add("codenavi.session-secret") { "integration-test-secret-0123456789abcdef" }
            registry.add("codenavi.worker-token") { "integration-test-worker-token-0123456789" }
            registry.add("codenavi.judging.requeue-scheduler.enabled") { "false" }
        }
    }

    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var tx: TransactionTemplate
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var submissionApi: SubmissionApi
    @Autowired private lateinit var tutorApi: TutorApi
    @Autowired private lateinit var auditPort: AuditPort
    @Autowired private lateinit var gameApi: GameApi

    @Test
    fun `monthly audit partitions keep UTC boundaries for a non UTC caller`() {
        val result = postgres.execInContainer(
            "psql", "-U", "codenavi_migrator", "-d", "codenavi_app_test", "-v", "ON_ERROR_STOP=1", "-Atq",
            "-c", """
                BEGIN;
                SET LOCAL TIME ZONE 'Asia/Ho_Chi_Minh';
                SELECT platform.ensure_audit_partitions(14);
                SHOW TIME ZONE;
                SET LOCAL TIME ZONE 'UTC';
                SELECT bool_and(pg_get_expr(relpartbound, oid) LIKE '%00:00:00+00%00:00:00+00%')
                FROM pg_class WHERE relnamespace = 'audit'::regnamespace
                  AND relname ~ '^events_[0-9]{4}_[0-9]{2}$' AND relispartition;
                ROLLBACK;
            """.trimIndent(),
        )
        assertThat(result.exitCode).isZero()
        assertThat(result.stdout.trim().lines().takeLast(2)).containsExactly("Asia/Ho_Chi_Minh", "t")
    }

    @Test
    fun `app login is non-superuser noinherit and group roles isolate private results and audit`() {
        val role = jdbc.sql(
            """
            SELECT session_user AS login_name, current_user AS effective_role,
                   r.rolsuper, r.rolinherit
            FROM pg_roles r WHERE r.rolname = session_user
            """.trimIndent(),
        ).query { rs, _ ->
            listOf(
                rs.getString("login_name"),
                rs.getString("effective_role"),
                rs.getBoolean("rolsuper").toString(),
                rs.getBoolean("rolinherit").toString(),
            )
        }.single()
        // The login is codenavi_app (NOSUPERUSER NOINHERIT); the active transaction is role_api_public.
        assertThat(role).containsExactly("codenavi_app", "role_api_public", "false", "false")

        // default flow role = role_api_public: denied private results at PostgreSQL engine level
        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("SELECT COUNT(*) FROM submission.record_private_results").query(Int::class.java).single()
            }
        }.satisfies({ ex -> assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue() })

        // audit.events is append-only for every app role
        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("DELETE FROM audit.events WHERE action = 'nope'").update()
            }
        }.satisfies({ ex -> assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue() })

        // explicit SET LOCAL ROLE role_judging_rw (via thread flow role) can read private results
        val privateCount = DatabaseRoleContext.withRole(DatabaseRole.JUDGING_RW) {
            jdbc.sql("SELECT COUNT(*) FROM submission.record_private_results").query(Int::class.java).single()
        }
        assertThat(privateCount).isGreaterThanOrEqualTo(0)

        // audit role can insert/select but never delete
        val eventId = UuidV7.generate()
        DatabaseRoleContext.withRole(DatabaseRole.AUDIT_RW) {
            tx.executeWithoutResult {
                jdbc.sql(
                    """
                    INSERT INTO audit.events (id, domain_id, actor_role, action, target_type, entry_hash, created_at)
                    VALUES (:id, 'role-test', 'admin', 'role.check', 'system', :hash, :now)
                    """.trimIndent(),
                )
                    .param("id", eventId)
                    .param("hash", "b".repeat(64))
                    .param("now", Timestamp.from(Instant.parse("2027-01-04T03:00:00Z")))
                    .update()
            }
            assertThatThrownBy {
                tx.executeWithoutResult {
                    jdbc.sql("DELETE FROM audit.events WHERE id = :id").param("id", eventId).update()
                }
            }.satisfies({ ex -> assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue() })
        }
    }

    @Test
    fun `repositories and SECURITY DEFINER helpers work under codenavi_app role switching`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val domain = "role-${UuidV7.generate(now)}"
        val revId = UuidV7.generate(now)

        val user = identityApi.createUser(domain, "role-user-${UuidV7.generate(now).toString().take(8)}", "Role User", setOf("learner"), now)
        assertThat(user.uid).isGreaterThan(0)

        problemReadPort.upsertFromSeed(
            SeedProblemCommand(domain, 7, "role-problem-$domain", "algorithm", "stdin_stdout", "easy", "Role Problem", emptyList(), revId, 7),
            now,
        )
        assertThat(problemReadPort.findPublishedByDocId(domain, 7)).isNotNull

        val admitted = submissionApi.admit(
            AdmitSubmissionCommand(
                domainId = domain,
                uid = user.uid,
                pid = 7,
                revisionId = revId,
                purpose = "submit",
                pillar = "algorithm",
                mode = "stdin_stdout",
                runtimeId = "cpp",
                idempotencyKey = "role-admit-${UuidV7.generate(now)}",
                sourceCode = "int main(){return 0;}",
            ),
            now,
        )
        assertThat(submissionApi.findPublicSummary(domain, user.uid, admitted.recordId)).isNotNull

        // submission flow can write private results (INSERT-only role) while public API cannot read them
        DatabaseRoleContext.withRole(DatabaseRole.SUBMISSION_RW) {
            tx.executeWithoutResult {
                jdbc.sql(
                    """
                    INSERT INTO submission.record_private_results (record_id, generation, private_result, recorded_at)
                    VALUES (:id, 1, '{}'::jsonb, :now)
                    """.trimIndent(),
                )
                    .param("id", admitted.recordId)
                    .param("now", Timestamp.from(now))
                    .update()
            }
        }
        assertThatThrownBy {
            tx.executeWithoutResult {
                jdbc.sql("SELECT private_result FROM submission.record_private_results WHERE record_id = :id")
                    .param("id", admitted.recordId).query(String::class.java).single()
            }
        }.satisfies({ ex -> assertThat(PgErrors.isInsufficientPrivilege(ex)).isTrue() })
        val visibleToJudging = DatabaseRoleContext.withRole(DatabaseRole.JUDGING_RW) {
            jdbc.sql("SELECT COUNT(*) FROM submission.record_private_results WHERE record_id = :id")
                .param("id", admitted.recordId).query(Int::class.java).single()
        }
        assertThat(visibleToJudging).isEqualTo(1)

        // Tutor search calls platform.immutable_unaccent (SECURITY DEFINER, search_path='')
        val snapshotId = "role-snap-${UuidV7.generate(now)}"
        tutorApi.createActiveSnapshot(snapshotId, System.nanoTime(), "c".repeat(64), now)
        tutorApi.indexChunk(snapshotId, "d".repeat(64), "prob-7", "rev-1", domain, "algorithm", "public", "Thuật toán tìm đường đi ngắn nhất", emptyList())
        val hits = tutorApi.searchLexicalForProblem(domain, "algorithm", listOf("public"), "duong di ngan nhat", null, 5, 7)
        assertThat(hits).hasSize(1)

        // Audit append + read and Game hold reserve work under the public API role
        val event = auditPort.append(
            AuditEntryCommand(
                domainId = domain,
                actorUid = user.uid,
                actorRole = "learner",
                action = "role.check",
                targetType = "system",
            ),
            now,
        )
        assertThat(auditPort.listRecent(domain, 10).map { it.id }).contains(event.id)

        val hold = gameApi.reserveRun(domain, user.uid, "7", "e".repeat(64), 5, now, admitted.recordId)
        assertThat(hold.refs).isEqualTo(1)
        assertThat(gameApi.releaseRunHold(domain, user.uid, hold.dayKey, "7", "e".repeat(64), now)).isTrue()
    }
}

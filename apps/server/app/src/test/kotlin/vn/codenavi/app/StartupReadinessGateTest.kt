package vn.codenavi.app

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.mockito.Mockito.any
import org.mockito.Mockito.eq
import org.mockito.Mockito.mock
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import org.springframework.boot.DefaultApplicationArguments
import org.springframework.boot.test.context.runner.ApplicationContextRunner
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.app.seed.ContentSeedService
import vn.codenavi.app.seed.ContentSeedSummary
import vn.codenavi.app.seed.LocalJudgeSeedConfiguration
import vn.codenavi.app.system.StartupReadinessGate
import vn.codenavi.app.system.StartupReadinessState
import vn.codenavi.app.system.SystemController
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant

class StartupReadinessGateTest {

    private fun <T> eqNonNull(value: T): T = eq(value) ?: value

    private fun <T> anyNonNull(type: Class<T>, fallback: T): T = any(type) ?: fallback

    private fun readyJdbc(): JdbcClient {
        val jdbc = mock(JdbcClient::class.java)
        val statement = mock(JdbcClient.StatementSpec::class.java)
        @Suppress("UNCHECKED_CAST")
        val mapped = mock(JdbcClient.MappedQuerySpec::class.java) as JdbcClient.MappedQuerySpec<Int>
        `when`(jdbc.sql("SELECT 1")).thenReturn(statement)
        `when`(statement.query(Int::class.java)).thenReturn(mapped)
        `when`(mapped.single()).thenReturn(1)
        return jdbc
    }

    @Test
    fun `readyz returns 200 immediately when no seed gate is configured`() {
        val controller = SystemController(readyJdbc())
        val response = controller.ready()
        assertThat(response.statusCode).isEqualTo(HttpStatus.OK)
        assertThat(response.body).containsEntry("status", "ready").containsEntry("store", "postgresql17")
    }

    @Test
    fun `readyz returns 503 while seed is pending and keeps healthz at 200`() {
        val jdbc = mock(JdbcClient::class.java)
        val gate = StartupReadinessGate(initiallyReady = false)
        val controller = SystemController(jdbc, gate)

        assertThat(controller.health()).containsEntry("status", "ok")
        val response = controller.ready()
        assertThat(response.statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
        assertThat(response.body).isEqualTo(mapOf("status" to "not_ready", "code" to "STORE_NOT_READY"))
        verifyNoInteractions(jdbc)
    }

    @Test
    fun `readyz returns 503 when seed failed without leaking exception details`() {
        val jdbc = mock(JdbcClient::class.java)
        val gate = StartupReadinessGate(initiallyReady = false)
        val failure = IllegalStateException("internal-seed-path-secret")
        gate.markFailed(failure)
        val controller = SystemController(jdbc, gate)

        assertThat(gate.state()).isEqualTo(StartupReadinessState.FAILED)
        assertThat(gate.snapshot().cause).isSameAs(failure)
        assertThat(controller.health()).containsEntry("status", "ok")

        val response = controller.ready()
        assertThat(response.statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
        assertThat(response.body).isEqualTo(mapOf("status" to "not_ready", "code" to "STORE_NOT_READY"))
        assertThat(response.body.toString()).doesNotContain("internal-seed-path-secret")
        verifyNoInteractions(jdbc)
    }

    @Test
    fun `local-judge seed runner holds readyz at 503 until seedFromRepo returns then flips to 200`(@TempDir tempDir: Path) {
        Files.createDirectories(tempDir.resolve("content/problems"))
        val config = LocalJudgeSeedConfiguration()
        val gate = config.startupReadinessGate(tempDir.toString())
        val controller = SystemController(readyJdbc(), gate)
        val seeder = mock(ContentSeedService::class.java)

        assertThat(gate.state()).isEqualTo(StartupReadinessState.PENDING)
        assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)

        var statusDuringSeed: HttpStatus? = null
        `when`(
            seeder.seedFromRepo(
                eqNonNull(tempDir),
                eqNonNull("default"),
                eqNonNull("0".repeat(40)),
                anyNonNull(Instant::class.java, Instant.EPOCH),
            ),
        ).thenAnswer {
            statusDuringSeed = HttpStatus.valueOf(controller.ready().statusCode.value())
            ContentSeedSummary(
                problemsSeeded = 99,
                byPillar = mapOf("algorithm" to 40, "sql" to 25, "patterns" to 20, "sysdesign" to 14),
            )
        }

        val runner = config.localJudgeSeed(seeder, gate, tempDir.toString())
        runner.run(DefaultApplicationArguments())

        assertThat(statusDuringSeed).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
        assertThat(gate.state()).isEqualTo(StartupReadinessState.READY)
        assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.OK)
        assertThat(controller.ready().body).isEqualTo(mapOf("status" to "ready", "store" to "postgresql17"))
    }

    @Test
    fun `local-judge seed runner marks gate failed and keeps readyz at 503 on seed error or missing pillar`(@TempDir tempDir: Path) {
        Files.createDirectories(tempDir.resolve("content/problems"))
        val config = LocalJudgeSeedConfiguration()
        val seeder = mock(ContentSeedService::class.java)

        val throwingGate = config.startupReadinessGate(tempDir.toString())
        val throwingController = SystemController(readyJdbc(), throwingGate)
        `when`(
            seeder.seedFromRepo(
                eqNonNull(tempDir),
                eqNonNull("default"),
                eqNonNull("0".repeat(40)),
                anyNonNull(Instant::class.java, Instant.EPOCH),
            ),
        ).thenThrow(IllegalStateException("db commit failed"))

        val throwingRunner = config.localJudgeSeed(seeder, throwingGate, tempDir.toString())
        assertThatThrownBy { throwingRunner.run(DefaultApplicationArguments()) }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("db commit failed")
        assertThat(throwingGate.state()).isEqualTo(StartupReadinessState.FAILED)
        assertThat(throwingController.ready().statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)

        val emptyPillarSeeder = mock(ContentSeedService::class.java)
        val emptyPillarGate = config.startupReadinessGate(tempDir.toString())
        val emptyPillarController = SystemController(readyJdbc(), emptyPillarGate)
        `when`(
            emptyPillarSeeder.seedFromRepo(
                eqNonNull(tempDir),
                eqNonNull("default"),
                eqNonNull("0".repeat(40)),
                anyNonNull(Instant::class.java, Instant.EPOCH),
            ),
        ).thenReturn(
            ContentSeedSummary(
                problemsSeeded = 10,
                byPillar = mapOf("algorithm" to 10, "sql" to 0, "patterns" to 0, "sysdesign" to 0),
            ),
        )

        val emptyPillarRunner = config.localJudgeSeed(emptyPillarSeeder, emptyPillarGate, tempDir.toString())
        assertThatThrownBy { emptyPillarRunner.run(DefaultApplicationArguments()) }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("four pillars")
        assertThat(emptyPillarGate.state()).isEqualTo(StartupReadinessState.FAILED)
        assertThat(emptyPillarController.ready().statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
    }

    @Test
    fun `local-judge seed runner keeps readyz at 200 immediately when content root is blank`() {
        val config = LocalJudgeSeedConfiguration()
        val gate = config.startupReadinessGate("")
        val controller = SystemController(readyJdbc(), gate)
        val seeder = mock(ContentSeedService::class.java)

        assertThat(gate.state()).isEqualTo(StartupReadinessState.READY)
        assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.OK)

        val runner = config.localJudgeSeed(seeder, gate, "")
        runner.run(DefaultApplicationArguments())

        assertThat(gate.state()).isEqualTo(StartupReadinessState.READY)
        assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.OK)
        verifyNoInteractions(seeder)
    }

    @Test
    fun `Spring wiring keeps non-local-judge ready and gates local-judge when content root is set`(@TempDir tempDir: Path) {
        val baseRunner = ApplicationContextRunner()
            .withUserConfiguration(SystemController::class.java, LocalJudgeSeedConfiguration::class.java)
            .withBean(JdbcClient::class.java, { readyJdbc() })
            .withBean(ContentSeedService::class.java, { mock(ContentSeedService::class.java) })

        baseRunner.run { context ->
            assertThat(context.getBeansOfType(StartupReadinessGate::class.java)).isEmpty()
            val controller = context.getBean(SystemController::class.java)
            assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.OK)
        }

        baseRunner
            .withPropertyValues("spring.profiles.active=local-judge")
            .run { context ->
                val gate = context.getBean(StartupReadinessGate::class.java)
                val controller = context.getBean(SystemController::class.java)
                assertThat(gate.state()).isEqualTo(StartupReadinessState.READY)
                assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.OK)
            }

        baseRunner
            .withPropertyValues(
                "spring.profiles.active=local-judge",
                "codenavi.local-content-root=$tempDir",
            )
            .run { context ->
                val gate = context.getBean(StartupReadinessGate::class.java)
                val controller = context.getBean(SystemController::class.java)
                assertThat(gate.state()).isEqualTo(StartupReadinessState.PENDING)
                assertThat(controller.ready().statusCode).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
                assertThat(controller.health()).containsEntry("status", "ok")
            }
    }
}

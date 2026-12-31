package vn.codenavi.app.system

import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController
import java.util.concurrent.atomic.AtomicReference

enum class StartupReadinessState {
    PENDING,
    READY,
    FAILED,
}

data class StartupReadinessSnapshot(
    val state: StartupReadinessState,
    val cause: Throwable? = null,
)

/**
 * Thread-safe startup readiness gate shared between optional startup seeders and [SystemController].
 * Defaults to [StartupReadinessState.READY] when no startup gate is pending.
 */
class StartupReadinessGate(initiallyReady: Boolean = true) {
    private val snapshot = AtomicReference(
        StartupReadinessSnapshot(
            state = if (initiallyReady) StartupReadinessState.READY else StartupReadinessState.PENDING,
        ),
    )

    fun snapshot(): StartupReadinessSnapshot = snapshot.get()

    fun state(): StartupReadinessState = snapshot.get().state

    fun isReady(): Boolean = snapshot.get().state == StartupReadinessState.READY

    fun markPending() {
        snapshot.set(StartupReadinessSnapshot(StartupReadinessState.PENDING))
    }

    fun markReady() {
        snapshot.set(StartupReadinessSnapshot(StartupReadinessState.READY))
    }

    fun markFailed(cause: Throwable? = null) {
        snapshot.set(StartupReadinessSnapshot(StartupReadinessState.FAILED, cause))
    }
}

@RestController
class SystemController(
    private val jdbc: JdbcClient,
    private val readinessGate: StartupReadinessGate? = null,
) {
    @GetMapping("/system/health", "/healthz")
    fun health(): Map<String, String> = mapOf("status" to "ok", "backend" to "spring-kotlin-pg17")

    @GetMapping("/system/ready", "/readyz")
    fun ready(): ResponseEntity<Map<String, String>> {
        if (readinessGate != null && !readinessGate.isReady()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(mapOf("status" to "not_ready", "code" to "STORE_NOT_READY"))
        }
        return try {
            val ok = jdbc.sql("SELECT 1").query(Int::class.java).single() == 1
            if (ok) {
                ResponseEntity.ok(mapOf("status" to "ready", "store" to "postgresql17"))
            } else {
                ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .body(mapOf("status" to "not_ready", "code" to "STORE_NOT_READY"))
            }
        } catch (_: Exception) {
            ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(mapOf("status" to "not_ready", "code" to "STORE_NOT_READY"))
        }
    }

    @GetMapping("/codenavi/api/v1/system/routes")
    fun routes(): Map<String, Any> = mapOf(
        "backend" to "spring-boot-kotlin-postgresql17",
        "mongodb" to false,
        "groups" to listOf(
            "system", "identity", "catalog", "authoring", "submission",
            "judging", "game", "contest", "leaderboard", "audit", "learning", "tutor", "support",
        ),
    )
}

package vn.codenavi.app.system

import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@RestController
class SystemController(
    private val jdbc: JdbcClient,
) {
    @GetMapping("/system/health", "/healthz")
    fun health(): Map<String, String> = mapOf("status" to "ok", "backend" to "spring-kotlin-pg17")

    @GetMapping("/system/ready", "/readyz")
    fun ready(): ResponseEntity<Map<String, String>> {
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
            "judging", "game", "contest", "leaderboard", "audit", "tutor",
        ),
    )
}

package vn.codenavi.app.config

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.identity.api.AdminUserApi
import vn.codenavi.identity.infrastructure.postgres.PostgresAdminUserRepository
import vn.codenavi.identity.service.AdminUserService
import java.time.Clock

@Configuration
class AdminUserConfiguration {
    @Bean
    fun adminUserApi(jdbc: JdbcClient): AdminUserApi = PostgresAdminUserRepository(jdbc)

    @Bean
    fun adminUserService(
        adminUserApi: AdminUserApi,
        auditPort: AuditPort,
        clock: Clock,
    ): AdminUserService = AdminUserService(adminUserApi, auditPort, clock)
}

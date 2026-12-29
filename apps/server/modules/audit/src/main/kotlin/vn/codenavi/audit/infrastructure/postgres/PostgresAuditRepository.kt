package vn.codenavi.audit.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.audit.domain.AuditHashChain
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.AdvisoryLocks
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

open class PostgresAuditRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
) : AuditPort {

    @Transactional
    override fun append(command: AuditEntryCommand, now: Instant): AuditEventView {
        // Serialize hash-chain head per domain safely across PgBouncer transaction pool.
        AdvisoryLocks.lockInTransaction(jdbc, "audit:chain:${command.domainId}")
        val prevHash = jdbc.sql(
            """
            SELECT entry_hash FROM audit.events
            WHERE domain_id = :domainId
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """.trimIndent(),
        )
            .param("domainId", command.domainId)
            .query(String::class.java)
            .optional()
            .orElse(null)

        val createdAt = now.truncatedTo(ChronoUnit.MICROS)
        val id = UuidV7.generate(createdAt)
        val entryHash = AuditHashChain.computeHash(
            prevHash = prevHash,
            domainId = command.domainId,
            actorUid = command.actorUid,
            actorRole = command.actorRole,
            action = command.action,
            targetType = command.targetType,
            targetId = command.targetId,
            createdAt = createdAt,
            metadata = command.metadata,
        )
        val metaJson = objectMapper.writeValueAsString(command.metadata)

        jdbc.sql(
            """
            INSERT INTO audit.events (
                id, domain_id, actor_uid, actor_role, action, target_type, target_id,
                request_id, reason, metadata, prev_hash, entry_hash, created_at
            ) VALUES (
                :id, :domainId, :actorUid, :actorRole, :action, :targetType, :targetId,
                :requestId, :reason, :metadata::jsonb, :prevHash, :entryHash, :createdAt
            )
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", command.domainId)
            .param("actorUid", command.actorUid)
            .param("actorRole", command.actorRole)
            .param("action", command.action)
            .param("targetType", command.targetType)
            .param("targetId", command.targetId)
            .param("requestId", command.requestId)
            .param("reason", command.reason)
            .param("metadata", metaJson)
            .param("prevHash", prevHash)
            .param("entryHash", entryHash)
            .param("createdAt", Timestamp.from(createdAt))
            .update()

        return AuditEventView(
            id = id,
            domainId = command.domainId,
            actorUid = command.actorUid,
            actorRole = command.actorRole,
            action = command.action,
            targetType = command.targetType,
            targetId = command.targetId,
            requestId = command.requestId,
            reason = command.reason,
            prevHash = prevHash,
            entryHash = entryHash,
            createdAt = createdAt,
        )
    }

    override fun listRecent(domainId: String, limit: Int): List<AuditEventView> =
        listRecent(domainId, action = null, actorUid = null, limit = limit)

    override fun listRecent(
        domainId: String,
        action: String?,
        actorUid: Long?,
        limit: Int,
    ): List<AuditEventView> {
        val safeLimit = limit.coerceIn(1, 200)
        val sql = buildString {
            append(
                """
                SELECT id, domain_id, actor_uid, actor_role, action, target_type, target_id,
                       request_id, reason, prev_hash, entry_hash, created_at
                FROM audit.events
                WHERE domain_id = :domainId
                """.trimIndent(),
            )
            if (action != null) append(" AND action = :action")
            if (actorUid != null) append(" AND actor_uid = :actorUid")
            append(" ORDER BY created_at DESC, id DESC LIMIT :limit")
        }
        var spec = jdbc.sql(sql)
            .param("domainId", domainId)
            .param("limit", safeLimit)
        if (action != null) spec = spec.param("action", action)
        if (actorUid != null) spec = spec.param("actorUid", actorUid)
        return spec.query { rs, _ -> mapRow(rs) }.list()
    }

    private fun mapRow(rs: ResultSet): AuditEventView = AuditEventView(
        id = rs.getObject("id", UUID::class.java),
        domainId = rs.getString("domain_id"),
        actorUid = rs.getObject("actor_uid")?.let { (it as Number).toLong() },
        actorRole = rs.getString("actor_role"),
        action = rs.getString("action"),
        targetType = rs.getString("target_type"),
        targetId = rs.getString("target_id"),
        requestId = rs.getString("request_id"),
        reason = rs.getString("reason"),
        prevHash = rs.getString("prev_hash")?.trim(),
        entryHash = rs.getString("entry_hash").trim(),
        createdAt = rs.getTimestamp("created_at").toInstant(),
    )
}

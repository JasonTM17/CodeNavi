package vn.codenavi.audit.domain

import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.CryptoDigest
import java.time.Instant
import java.time.temporal.ChronoUnit

/**
 * Pure SHA-256 hash-chain for tamper-evident audit events (ADR 0015 v2 #9).
 */
object AuditHashChain {
    fun computeHash(
        prevHash: String?,
        domainId: String,
        actorUid: Long?,
        actorRole: String,
        action: String,
        targetType: String,
        targetId: String?,
        createdAt: Instant,
        metadata: Map<String, Any?>,
    ): String {
        val canonicalMeta = CanonicalJson.canonicalizeObject(metadata)
        val truncatedCreatedAt = createdAt.truncatedTo(ChronoUnit.MICROS)
        val payload = listOf(
            prevHash ?: "GENESIS",
            domainId,
            actorUid?.toString() ?: "system",
            actorRole,
            action,
            targetType,
            targetId ?: "",
            truncatedCreatedAt.toString(),
            canonicalMeta,
        ).joinToString("|")
        return CryptoDigest.sha256Hex(payload)
    }
}

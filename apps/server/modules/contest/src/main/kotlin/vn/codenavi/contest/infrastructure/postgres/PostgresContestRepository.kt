package vn.codenavi.contest.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.platform.domain.UuidV7
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

class PostgresContestRepository(
    private val jdbc: JdbcClient,
) : ContestApi {
    override fun createContest(
        domainId: String,
        slug: String,
        title: String,
        startAt: Instant,
        freezeAt: Instant?,
        endAt: Instant,
        now: Instant,
    ): UUID {
        val id = UuidV7.generate(now)
        jdbc.sql(
            """
            INSERT INTO contest.contests (
                id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
            ) VALUES (
                :id, :domainId, :slug, :title, 'scheduled', :startAt, :freezeAt, :endAt, '{}'::jsonb, :now, :now
            )
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("slug", slug)
            .param("title", title)
            .param("startAt", Timestamp.from(startAt))
            .param("freezeAt", freezeAt?.let { Timestamp.from(it) })
            .param("endAt", Timestamp.from(endAt))
            .param("now", Timestamp.from(now))
            .update()
        return id
    }

    override fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean {
        val inserted = jdbc.sql(
            """
            INSERT INTO contest.registrations (domain_id, contest_id, uid, joined_at)
            VALUES (:domainId, :contestId, :uid, :now)
            ON CONFLICT (domain_id, contest_id, uid) DO NOTHING
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("uid", uid)
            .param("now", Timestamp.from(now))
            .update()
        return inserted == 1
    }
}

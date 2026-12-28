# CodeNavi Backend (`apps/server`) — Pure PostgreSQL 17 HA (ADR 0015 v2)

Modular-monolith backend built with **Spring Boot 3.4.5 + Kotlin 2.1.21 + Flyway + Spring JDBC (`JdbcClient`) + PostgreSQL 17** — **0% MongoDB, 0% JPA/Hibernate**.

> Completely isolated from the legacy `apps/api` Node prototype and from ephemeral SQL-judge sandboxes (`workers/sql`).

## Architecture Highlights (ADR 0015 v2)

- **13 isolated PostgreSQL schemas** (`identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`, `tutor`, `platform`) with **strictly intra-schema foreign keys**.
- **4-table vertical split for `submission`**: `records` (`fillfactor=80`, zero BLOB/lease fields), `record_payloads` (write-once, clean S5 erasure), `record_results` (public), `record_private_results` (**hard-locked via DB `REVOKE`**).
- **Single-owner lease on `judging.tasks`** + append-only `judging.task_attempts` + `FOR UPDATE SKIP LOCKED` + **4-tier OJ priority** (`1=contest`, `5=practice/game`, `10=run`, `50=rejudge` capped ≤30% slots during live contests).
- **Durability & zero-trust DB**: `initdb --data-checksums`, `synchronous_commit=on`, `wal_compression=zstd`, `transaction_timeout=30s`, `amcheck`, tamper-evident hash-chained `audit.events` (`REVOKE UPDATE, DELETE, TRUNCATE`), `platform.immutable_unaccent` safe under `pg_restore` `search_path=''`.
- **PostgreSQL 17 Vietnamese RAG & Atomic Cost Ledger**: dual `tsvector` + `pg_trgm` + `exact_tokens`, fail-closed `tutor.tombstones`, atomic `tutor.daily_budgets` + `tutor.usage_ledger`.
- **Standard IDs**: monotonic **`UUIDv7`** (RFC 9562) & `BIGINT GENERATED ALWAYS AS IDENTITY`.

## Toolchain & Verification

On Windows, point `JAVA_HOME` to JDK 24 (Gradle 8.14.3 compiles bytecode targeting JVM 21):

```powershell
$env:JAVA_HOME = 'C:\Program Files\Java\jdk-24'
cd d:\CodeNavi\apps\server
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

All integration tests run against an isolated ephemeral **Testcontainers `postgres:17-alpine`** container with `--data-checksums` — never touching host port `:5432` or any real `.env` file.

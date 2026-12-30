# ADR 0015 - Spring Boot Kotlin modular monolith on pure PostgreSQL 17 HA

- Status: accepted
- Date: 2026-12-27
- Owner: Kiến trúc + Backend lead
- Approved-by (owner sign-off): pending product owner confirmation where public behavior changes; the 100% PostgreSQL 17 HA / 0% MongoDB target itself is mandated by the master plan (plan.md line 2774, ADR 0015 v2 · 0% MongoDB) and postgresql-backend-architecture.md
- Extends: [ADR 0009](0009-modular-monolith-service-boundaries.md) (modular monolith and its 21 boundary rules), [ADR 0012](0012-leetcode-inspired-infrastructure-and-folder-topology.md) (folder topology), [ADR 0014](0014-typed-domain-facade-and-strict-types.md) (typed domain facade)

## Context

Phase 19–21 established the live Node baseline and the target seam: 9 bounded contexts in four layers (`controller`, `dto`, `service`, `repository`) with 21 enforced import rules in `infra/scripts/gates/boundaries.mjs`, **60 canonical + 12 `legacyAlias` = 72 OpenAPI operations on 68 paths** corresponding to **66 API branches + 7 edge routes** (2 dev-only operations excluded from the production client projection at 66 paths / 70 operations), and the 12 journey routes across the 4 pillars mapped in [architecture-journey-flows.md](../architecture-journey-flows.md) and [api-compatibility-policy.md](../api-compatibility-policy.md). The master plan locks Spring Boot Kotlin (apps/server) on **100% pure PostgreSQL 17 HA (0% MongoDB, 0 ETL / Reverse-ETL MongoDB)** as the target, while Node `apps/api` remains the reference behavior oracle at Phase 09 until cutover 17/18.

Three contradictions must be resolved rather than glossed over:

1. **Primary-key ambiguity in the plan itself.** plan.md line 2393 states both `UUIDv7` and `BIGINT GENERATED ALWAYS AS IDENTITY` "cho toàn bộ khóa chính PostgreSQL 17", whereas group 19A (lines 2776–2790) says `UUIDv7` PK with `CHAR(64)` hash PKs on `sessions`/`oidc_states`, and the target DDL in postgresql-backend-architecture.md mixes `UUID` (UUIDv7), natural composite PKs (`game.runs`, `tutor.chunks`, `tutor.daily_budgets`), and `BIGINT GENERATED ALWAYS AS IDENTITY` on `submission.record_histories.id` (line 389).
2. **Concurrency and hot-row bloat.** One `submission.records` document/table holding source code (up to 256 KiB), public JSONB results, private testcase details, and lease fields destroys HOT updates and risks leaking hidden tests on `SELECT *`. Meanwhile a lease written on `judging.tasks` but checked on `submission.records` causes permanent `UPDATE 0 rows` livelock.
3. **Effort double-count risk.** D8 and D9 appear both in Phase 03 remaining budget (`14–22` for Phase 03 overall, with D8 `5–8` and D9 `5–8` at line 294) and as Spring boundary work at Phases 10/15 (`24–38` and `38–60` days). Phase 24 runs inside milestone 09 with **0 additional days** (phase-24-architecture-decisions.md line 14).

## Context & options considered

Comparison axes for every option: **support cost** (team toolchain and long-run maintenance), **isolation** (module, credential, sandbox, and cross-context write boundaries), **operability** (HA failover, pooling, backup/restore, observability, zero-downtime migration), and **rollback** (reversing a bad release without losing post-`T0` submissions).

### Option A — Spring Boot Kotlin modular monolith on 100% pure PostgreSQL 17 HA (CHOSEN)

- Shape: one deployable Spring Boot Kotlin application (apps/server, Spring MVC for short reads/writes, Spring Security Resource Server for app tokens, Flyway + jOOQ / Spring Data JDBC `JdbcClient`, Testcontainers PostgreSQL 17), split into 13 PostgreSQL schemas with per-schema DB roles and narrow cross-module ports. Work queue is `judging.tasks` (`FOR UPDATE SKIP LOCKED`), executed out-of-process by Go/Python workers (ADR 0016).
- Support cost: one JVM toolchain and one SQL dialect at target; Flyway versioned SQL replaces auto-DDL; strict boundary rules are checked mechanically by ArchUnit/Konsist + Gradle `java-library` visibility. Node `apps/api` is frozen as the Phase 09 contract oracle and retired only after 18's 7-day observation window — no permanent dual-stack team.
- Isolation: module boundaries mirror ADR 0009's 21 rules; schema ownership is enforced by DB grants (`REVOKE` on `submission.record_private_results` and `audit.events`); **no cross-schema `FOREIGN KEY`**; SQL-judge temporary PostgreSQL/MySQL instances are isolated 100% (host/VM, network, volume, credential) from the business PostgreSQL 17 HA cluster.
- Operability: Patroni + etcd (3-node DCS) + Linux watchdog + Sync Standby (`synchronous_commit=on` ⇒ `RPO=0` for Contest) + Async Read Replica (`hot_standby_feedback=off`) for export/D6/analytics; PgBouncer (`pool_mode=transaction`, `prepareThreshold=0`); `pgBackRest` full weekly + diff daily + continuous `zstd` WAL archiving to off-host S3-compatible storage with AES-256/KMS and zero secrets/URIs in backups.
- Rollback: Expand → Backfill → Verify → Contract Flyway discipline; on P0 regress to **`Spring v(N-1)` on the same PostgreSQL 17 HA cluster**, preserving 100% of post-`T0` submissions (`plan.md` line 2743) — never a MongoDB write fallback. Data-corruption recovery uses `pgBackRest` PITR onto an empty cluster plus Post-PITR Tombstone Replay and D6 reconciliation.

### Option B — Spring modular monolith keeping MongoDB via bidirectional ETL / dual-write (REJECTED)

- Shape: Spring writes PostgreSQL while syncing from/to MongoDB via ETL and Reverse-ETL bridges and keeping `ObjectId` 24-hex keys indefinitely.
- Rejected reasons: two authoritative stores create split-brain on `lease_hash`/`lease_until`, `Decimal128`/`-0.0`/timestamp drift, and three copies of submitted code to erase (`records`, `record.histories`, `operations.pendingRecord` on Mongo — proven in TC-23), so S5 erasure drifts across stores and backups. It doubles operational burden (2 DB HA clusters, 2 backup/PITR runbooks, 2 index/connection-pool disciplines) during an exam window. Rollback appears easy ("just point back at Mongo") only because Reverse-ETL must write Mongo continuously — which makes dual-write divergence a live production failure mode. Plan line 254 explicitly eliminates MongoDB ETL and estimates pure PostgreSQL 17 HA at `+12–20d` delta versus the two-engine hybrid `+14–24d`.

### Option C — Microservices split from day one with Kafka and per-service databases (REJECTED)

- Shape: deploy identity, catalog, submission, judging, game, contest, leaderboard, audit, and tutor as independent services on Kafka topics from day one.
- Rejected reasons: deferred explicitly by plan line 309 (P2 scope, not auto-enabled without load/cost evidence). Premature network boundaries turn atomic admission/quota/idempotency transactions (currently 1 ACID transaction across `operations`, `records`, and `judging.tasks`) into distributed sagas with compensation ambiguity on contest submission windows. Kafka cluster operations, consumer-lag incident response, schema-registry governance, and cross-service distributed tracing raise support and hosting cost substantially for a team whose immediate bottleneck is correctness and sandbox certification. Rollback requires coordinated multi-service version matrices instead of a single `Spring v(N-1)` deployable. Keep extraction behind ADR 0009's fixed order (identity → audit → leaderboard → catalog → authoring → contest → submission → judging → game) gated on measured load, never day-one topology.

### Option D — Status quo Node.js + MongoDB (or Node-only rewrite on Node 24) as the target architecture (REJECTED as target, KEPT as reference oracle until cutover)

- Shape: continue shipping `apps/api` (`node:http` + MongoDB/MemoryStore) as the long-term backend instead of Spring.
- Rejected reasons: `CodeNaviService` still publicly exposes 17 raw collection handles + 2 Maps (`docs/architecture-journey-flows.md` §6); boot-time `problem-seeder.ts` still performs direct `updateOne` calls on `revisions`, `publications`, and `problems` (lines 193, 257, 283, 298); domain typing relies on CJS `.d.cts` bridges (ADR 0014) rather than a statically typed server domain. More importantly, OJ-grade contest durability (`RPO=0` with synchronous replication and deterministic lease fencing on a relational queue with `SKIP LOCKED` and `BIGINT`/`NUMERIC` semantics) and transactional outbox/idempotency guarantees are far harder to prove on the current document-store update-in-place pattern. Node + MongoDB remains the **contract oracle** for Phase 09 and serves production only until the Phase 17/18 cutover gates pass; it is **not** a post-cutover rollback write target.

### Rejected alternatives summary

| Option | Support cost | Isolation | Operability | Rollback verdict |
|---|---|---|---|---|
| B: MongoDB + ETL dual engine | Two DB clusters, permanent bridge maintenance, `ObjectId` legacy forever | Split-brain across two writers; S5 tombstone drift | Cross-engine reconciliation on every rollback; Decimal128/timestamp drift | Rejected: Mongo write fallback re-creates lost-update races after `T0` |
| C: Day-one microservices + Kafka | Distributed sagas, broker ops, consumer-lag on-call, multi-service deploy matrix | Network policy sprawl before domain seams stabilize | Exactly-once illusion around external side effects; harder replay audits | Rejected: multi-service rollback coordination during a live contest |
| D: Permanent Node/Mongo status quo | Lower immediate rewrite cost, higher long-term correctness/typing debt | Raw `CollectionLike` handles still exposed on facade; seeder bypass | Document-level lock/lease contention and MVCC bloat on hot tables | Rejected as target; Node stays read-only/retired after 18, never write fallback |

## Decision

1. **Spring Boot Kotlin modular monolith, 100% PostgreSQL 17 HA, 0% MongoDB in staging/production.** apps/server is the target backend. Spring MVC serves HTTP (`/codenavi/api/v1` plus verified edge routes); judging runs asynchronously out of process. MongoDB is never a target write store, never fed by ETL/Reverse-ETL, and never re-enabled by a rollback after `T0` (`plan.md` lines 2741, 2743). Live WIP note: apps/server already contains `V0001..V0013` Flyway SQL files, module repositories/controllers, `ContentSeedService.kt`, and `ArchitectureBoundaryTest.kt` in an untracked working tree from parallel sessions; this ADR governs the target contract and does not claim live cutover readiness.
2. **21 boundary rules and Phase 21 narrow ports are binding on Spring.** ADR 0009's **21** gate rules (20 core rules + `content-no-runtime-import`, not 20 as loosely written in one plan bullet) plus the **4** TC-21 supplements (`controller-no-db-driver`, `controller-no-repository-import`, `domain-no-transport`, `domain-no-mongo-driver`) and positive bridge rule (`domain-pure-bridge-ok`) are translated into ArchUnit (bytecode) + Konsist (`.kt` source) + Gradle `java-library` `api` vs `implementation` configurations, per [dependency-rules-spring-map.md](../dependency-rules-spring-map.md). Cross-module calls only enter `vn.codenavi.<module>.api`; Kotlin `internal` alone is insufficient because it compiles to public JVM bytecode.
   - Narrow read ports: `SubmissionRecordReadPort` in `apps/api/src/platform/contracts/ports.ts` currently has **7 methods** (lines 43–57). Its three-way split into `ContestRecordReadPort` (`scoreboardRecords`), `GameRecordReadPort` (`finishedCampaignRecords`, `weeklyCampaignRecords`), and `LeaderboardRecordReadPort` (`finishedSubmitRecords`, `hasSolvedSubmission`, `hasSubmission`, `acceptedStarRows`) via `Pick<SubmissionRecordReadPort, ...>` is **proposed and specified** (also demonstrated in `tests/api/dependency-graph-rules.test.ts` local fixtures), **not yet exported from production `ports.ts`**. Spring `submission.api` exposes those three narrow interfaces from day one; `SubmissionRepository` remains the single implementation. `SubmissionAdmissionReadPort` (already in `ports.ts` lines 65–71) stays separate for game budget reconciliation.
3. **13 schemas, 42 tables, strict schema ownership.** Schemas and table counts per group 19A: `identity` (7), `catalog` (2), `authoring` (2), `submission` (8), `judging` (3), `game` (2), `contest` (3), `leaderboard` (2), `audit` (1), `learning` (2), `support` (1), `tutor` (5), `platform` (4) — total **42 tables** across **13 schemas**. Only the owning module writes its schema's tables; cross-module reads go through narrow ports; `audit` is written only through `AuditPort`. Live Gradle `settings.gradle.kts` currently includes `platform`, 10 business modules (including `tutor`), `app`, `architecture-tests`, `contract-tests`; `learning` and `support` subprojects and the placement of `tutor` vs `learning`/`support` remain a Phase 10 module-topology reconciliation item (Phase 10 lists 11 business modules `learning`/`support` while Phase 15/group 19 include `tutor` tables). No cross-schema `FOREIGN KEY` is allowed; `FOREIGN KEY` constraints are mandatory inside a single schema.
4. **`submission` 4-table vertical split and hard DB `REVOKE`.**
   - `submission.records`: compact state/verdict core (`fillfactor=80`, indexes for history cursor, active quota, problem timeline, contest scoreboard, finished replay, weekly game), **no `source_code`, no large JSONB, no `lease_hash`**.
   - `submission.record_payloads`: 1–1 write-once (`source_code`, `source_sha256`, `custom_input`, `manifest_snapshot`); S5 erasure sets `source_code = NULL` while keeping score/verdict rows so D6 and contest standings (`leaderboard.contest_standings`, `public_frozen` vs `staff_live`) never change.
   - `submission.record_results`: public result JSONB (`pg_column_size` + `jsonb_typeof = 'object'`, never `octet_length(jsonb::text)`).
   - `submission.record_private_results`: hidden testcase detail locked at the engine level by `REVOKE ALL` from `PUBLIC` / public API role (V0013 grants `INSERT` to submission role and `SELECT` only to judging/staff roles — never public `SELECT`). App roles are `NOSUPERUSER NOCREATEDB NOCREATEROLE`; `audit.events` has `REVOKE UPDATE, DELETE, TRUNCATE` on `PUBLIC` and `role_audit_rw` plus `prev_hash`/`entry_hash` SHA-256 hash chain and monthly partitions.
5. **Single-owner lease on `judging.tasks` and `FOR UPDATE SKIP LOCKED`.** `judging.tasks` is the sole source of truth for `lease_owner`, `lease_hash`, `lease_until`, `attempt`, `status`; `judging.task_attempts` is append-only. Claim uses `FOR UPDATE SKIP LOCKED` and target priorities **`1` (live contest), `5` (practice/game), `10` (run), `50` (rejudge)** with rejudge capped at `≤ 30%` worker slots while live contest work exists (`OJ-DRILL-04`). Legacy Node priorities `-20` (run) and `0` (submit) are translated by bridge policy (`-20 → 10`; `0 → 5` practice/game or `1` live contest) and are invalid on the target schema. Finalize runs in one short coordinator transaction: update `judging.tasks` from `leased` to `completed` matching lease hash/attempt, then update `submission.records` matching `generation` and allowed `lifecycle` (`queued`/`running`). Result filtering (`sanitizeResult` / `publicRecord`) happens only after fencing, preserving Run (`purpose='run'`, preview allowed, never stars) vs Submit separation and `int64` decimal-string rules on HTTP (`docs/api-compatibility-policy.md` §3.2).
6. **Event Envelope v1, transactional outbox, and five distinct identifiers.** Cross-module asynchronous events use the group 19B envelope:

   ```text
   Event Envelope v1 (logical shape, illustrative field types):
   {
     eventId: UUIDv7, eventType: string, schemaVersion: 1, domainId: string,
     aggregateId: UUIDv7-or-domain-id, generation: integer, occurredAt: ISO-8601 UTC string,
     correlationId: string, payload: JSON object
   }
   ```

   Outbox rows live in `submission.outbox_events` (and owning-module outboxes if later justified) written in the same ACID transaction as state; downstream consumers store `processedEventId` in `platform.processed_events` or upsert idempotently by `(aggregateId, generation)`. Delivering an event twice MUST produce the same state; claim timeout vs retry is distinguished from duplicate effect. Dispatch relies on short polling with jitter (`LISTEN`/`NOTIFY` is forbidden over PgBouncer `transaction` pooling). The five identifiers `requestId` (one HTTP call), `idempotencyKey` (client submission intent), `recordId` (one submission row), `attemptId` (one grading generation/attempt), and `jobId` (`judging.tasks.id` on target; `tasks._id` = `queueId(recordId, generation)` on Node) never substitute for each other.
7. **HA, pooling, and timeout discipline.**
   - PostgreSQL 17 initialized with `initdb --data-checksums` (`data_checksums=on`), `fsync=on`, `full_page_writes=on`, `wal_compression=zstd`, `synchronous_commit=on`; Patroni with Sync Standby `RPO=0` for Contest and Async Read Replica with `hot_standby_feedback=off` for export/analytics/D6. Target SLOs: **Contest `RPO=0`, RTO ≤ 30m**; **Practice RPO ≤ 5m (approved ceiling 24h), RTO ≤ 2h** (`plan.md` line 4793).
   - HikariCP + PgBouncer `pool_mode=transaction` with `prepareThreshold=0`. Connection-scoped state is forbidden: only `pg_advisory_xact_lock` (never session `pg_advisory_lock`/`unlock`) and `SET LOCAL` inside a transaction. Bulkhead pools (starting values before Phase 97 load tuning: API `max=16, min=4, timeout=3000ms`, Worker `max=8, timeout=2000ms`; PgBouncer `default_pool_size=25`, `max_client_conn=500`).
   - PostgreSQL 17 timeouts: `transaction_timeout='30s'`, `idle_in_transaction_session_timeout='10s'`, `statement_timeout='5s'`, `lock_timeout='1500ms'`. TTL is replaced by `WHERE expires_at > :now` filtering plus bounded sweeper batches (`LIMIT 1000 FOR UPDATE SKIP LOCKED`) or monthly partition `DETACH PARTITION CONCURRENTLY` + `DROP TABLE` (including `submission.operations` if monthly partitioned under P3). `immutable_unaccent` must schema-qualify `public.unaccent('public.unaccent'::regdictionary, $1)` so `pg_restore` with `search_path=''` succeeds.
8. **Flyway + jOOQ/JDBC and Git-direct seed.** Flyway `V0001..V0013` runs under `role_migrator` with `validate-on-migrate=true`, `out-of-order=false`; JPA/Hibernate and `ddl-auto` are forbidden (`ArchitectureBoundaryTest.kt` already asserts zero JPA/Hibernate/Mongo driver usage on the classpath). Data access uses jOOQ and Spring Data JDBC `JdbcClient` (typed SQL, explicit locking/CTEs). Post-go-live large-table indexes use `CREATE INDEX CONCURRENTLY` with a separate Flyway `.conf` setting `executeInTransaction=false`. Content is seeded straight from Git (`content/`) through `catalog`/`authoring` use cases with `platform.content_seed_runs` idempotency — 99 problems and campaign, zero MongoDB ETL, and seeder never touches raw `updateOne` or `JdbcClient` outside repository/use-case boundaries. Nine hot queries must show `0 Seq Scan` on `EXPLAIN (ANALYZE, BUFFERS)` at ≥20,000 records (100k at Phase 97), and `amcheck` (`bt_index_check`) must report 0 errors after backfill/failover/restore. `submission.records` range partitioning (by `created_at` or the UUIDv7 48-bit timestamp prefix) is deferred until >20 million rows.
9. **Idempotency retention (`submission.operations`) default and P3 proposal.** Until Phase 09 signs a written contract, the live policy stays **no TTL** (`CODENAVI_OPERATIONS_RETENTION_DAYS=0`; live `codenavi.operations` has 0 TTL indexes — `{readyAt, createdAt}` is a normal compound index). The recommended P3 hybrid policy for Phase 09 sign-off is summarized in `Open decisions` below and in [data-ownership-erasure.md](../data-ownership-erasure.md) §3, §6.3: never place source code in `submission.operations` (DDL lines 417–429 already stores only hashes, `record_id`, `created_at`, `expires_at`), sweep abandoned unmaterialized reservations at 24h in bounded batches (5-minute cadence, 500-row batches; mark `abandoned` before clearing staging state), retain code-free receipt metadata 30 days (`expires_at = closed_at/ready_at + 30 days`), and apply P3 on PostgreSQL with `expires_at` filtering + bounded sweeper/partition drop rather than Mongo TTL. Never silently turn an expired-key retry into a new submission.

## One-owner effort ledger

Phase 24 adds **0 days** of its own (milestone 09, `phase-24-architecture-decisions.md:14`). `effortItems` below are **disjoint allocations of existing budget slices**, each charged to **one** milestone and **one** owner; they are **not** added on top of the plan's `420–673` (with C17) or `416–667` (without C17) remaining-day totals. Original phase rows in `plan.md` are left untouched here; formal re-baselining of Phase 03's D8/D9 milestone label follows `plan.md:2356` reconciliation and owner sign-off. `rollupReferences` are `rollupOnly: true` and excluded from every item sum.

Single-program ownership summary (cross-checked globally by TC-24 across all four ADRs):

| Program | Owning ADR | Single budget milestone | Single owner group | Remaining itemized days | Reused now (0 re-charge) vs NEW budget |
|---|---|---|---|---|---|
| D8 | 0015 (this ADR) | `10` | `Kiến trúc + Backend lead` | `5–8` (items `D8-S10-*`, sum = 0.5–1 + 1.5–2.5 + 1.5–2.5 + 1.5–2) | Reused: 9×4-layer layout, `ContestCorePort` deleted (`85e35de`), `releaseRun` removed, `authorizeProblem` on hints, `ports.ts` `SubmissionAdmissionReadPort`, `docs/dependency-rules-spring-map.md`. New at 10: Spring boundary matrix, quota write use-case ports, seed-only-via-use-case enforcement, full 21+4 ArchUnit/Konsist gate. Phase 15 business modules implement against these ports inside their own `38–60` module budget — **no second D8 line at 15 or 03**. |
| D9 | 0015 (this ADR) | `15` | `Kiến trúc + Backend lead` | `5–8` (items `D9-S15-*`, sum = 2–3 + 1–2 + 2–3) | Reused: ADR 0014 typed bridge (5 `.d.cts` modules) and `createApp` lifecycle audit, `docs/dependency-rules-spring-map.md` §narrow-port consumer table. New at 15: 3-way `Pick` read ports on Spring, single-source capability/game-projection rules, Spring lifecycle/contract module separation. Not budgeted again at 03, 10, or 12. |
| J6 | [ADR 0016](0016-go-runner-isolation-profiles-and-judge-protocol.md) | `16` | `Judge + Infra lead` | `8–13` remaining (J6.1–J6.4; J6.0 `1–2` already completed, making original `9–15` = 8–13 + 1–2) | Reused: `evidence-identity.ts` (J6.0 done), Phase 04 adapter boundaries & golden fixtures. New at 16: Go/Python target track boundary parity. Never re-charged to Phase 04. |
| O6 | 0015 (this ADR) | `07` | `QA + Vận hành` | `3–5` (O6.A `1–2`, O6.B `1–2`, O6.C `1–1`) | Reused: `reports/data-reconciliation.md`, `tests/infra/reconcile-data.test.mjs`, `tests/infra/certification-scripts.test.mjs`. New at 07: shared certification argv runner, 4-defect reconcile split, shared test fixtures/browser locator. Not budgeted in 17 or 18 (17/18 only verify and freeze dossiers). |

Plan-level effort totals and the pure-PostgreSQL delta (`+12–20d` at `plan.md:254,2926`, versus the older hybrid `+14–24d`) are **overlapping plan-level rollups**: `+12–20d` is an architectural delta between DB options (not disjoint from module phases 10/15/16/17), and `420–673` is the whole-plan remaining sum (already containing 166–264 for 01–08, 208–332 for 09–18, and 46–77 for AI tutor; without C17 it is `416–667`, whose difference of exactly `4` min / `6` max matches optional J3 `4–6d`). They live in `rollupReferences` and are never summed with `effortItems`.

```json
{
  "ledgerVersion": 1,
  "adr": "0015",
  "owner": "Kiến trúc + Backend lead",
  "milestone": "09",
  "sumMin": 13,
  "sumMax": 21,
  "budgetNote": "Phase 24 runs in milestone 09 with 0 additional days. effortItems are strictly disjoint allocations of existing budgets at one milestone per item; rollupReferences are plan-level overlapping rollups/deltas and are never added to item sums.",
  "reusedArtifacts": [
    "docs/dependency-rules-spring-map.md",
    "docs/architecture-journey-flows.md",
    "docs/data-ownership-erasure.md",
    "docs/api-compatibility-policy.md",
    "apps/api/src/platform/contracts/ports.ts",
    "apps/api/src/platform/execution/evidence-identity.ts",
    "tests/infra/reconcile-data.test.mjs",
    "tests/infra/certification-scripts.test.mjs"
  ],
  "effortItems": [
    {
      "id": "D8-S10-boundary-role-matrix",
      "label": "D8 target boundary matrix, schema/DB-role ownership map and caller audit locked once for Spring at milestone 10",
      "program": "D8",
      "scopeTag": "d8.spring-boundary-and-db-role-matrix",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "10",
      "minDays": 0.5,
      "maxDays": 1,
      "sourcePlanRef": "plan.md:294,632",
      "reuses": "boundaries.mjs 21 rules, DATA_OWNERSHIP, docs/dependency-rules-spring-map.md, docs/audit/database-inventory.md"
    },
    {
      "id": "D8-S10-quota-usecase-port",
      "label": "D8 game/submission reservation-quota use-case port contract and compensation boundary on Spring (Q1-Q8 target seam, no raw collection access)",
      "program": "D8",
      "scopeTag": "d8.spring-quota-reservation-usecase",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "10",
      "minDays": 1.5,
      "maxDays": 2.5,
      "sourcePlanRef": "plan.md:634-639,658-676",
      "reuses": "Commit 85e35de refs/settled budget, SubmissionAdmissionReadPort, live authorizeProblem guards, Q1-Q8 table"
    },
    {
      "id": "D8-S10-seed-usecase-only",
      "label": "D8 content seed path restricted to catalog/authoring use cases with content_seed_runs idempotency (close 4 direct updateOne pattern in target design)",
      "program": "D8",
      "scopeTag": "d8.spring-content-seed-usecase-only",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "10",
      "minDays": 1.5,
      "maxDays": 2.5,
      "sourcePlanRef": "plan.md:641-645,2834",
      "reuses": "authoring/catalog publish contracts, ContentSeedService.kt seam (WIP), platform.content_seed_runs DDL design"
    },
    {
      "id": "D8-S10-archunit-konsist-gate",
      "label": "D8 Spring registration convention plus ArchUnit/Konsist/Gradle-visibility enforcement of all 21 gate rules + 4 TC-21 rules with negative fixtures",
      "program": "D8",
      "scopeTag": "d8.spring-archunit-konsist-gate",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "10",
      "minDays": 1.5,
      "maxDays": 2,
      "sourcePlanRef": "plan.md:647-651,2857",
      "reuses": "ArchitectureBoundaryTest.kt existing 6 tests, docs/dependency-rules-spring-map.md 21-row mapping, tests/infra/service-boundaries.test.mjs patterns"
    },
    {
      "id": "D9-S15-pick-read-ports",
      "label": "D9 three-way Pick read-port split (Contest/Game/Leaderboard) and CollectionLike capability cleanup on Spring target",
      "program": "D9",
      "scopeTag": "d9.pick-narrow-record-read-ports",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "15",
      "minDays": 2,
      "maxDays": 3,
      "sourcePlanRef": "plan.md:702,705-711,2857",
      "reuses": "ports.ts 7-method SubmissionRecordReadPort specification, consumer method table in docs/dependency-rules-spring-map.md, tests/api/dependency-graph-rules.test.ts prototype"
    },
    {
      "id": "D9-S15-capability-projection-rules",
      "label": "D9 single-source capability policy and game profile/map projection rules on Spring without copying Mongo filters into services",
      "program": "D9",
      "scopeTag": "d9.capability-and-game-projection-rule-source",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "15",
      "minDays": 1,
      "maxDays": 2,
      "sourcePlanRef": "plan.md:713-720",
      "reuses": "projectionInputs/worldRows/perWorldTotals/unlockedWorldIds pure logic, execution-spec single builder, J2 mode-runtime table"
    },
    {
      "id": "D9-S15-lifecycle-contract-modules",
      "label": "D9 Spring lifecycle module separation and shared contract/result-filter module boundaries (typed equivalents of D9.C)",
      "program": "D9",
      "scopeTag": "d9.spring-lifecycle-and-contract-module-split",
      "owner": "Kiến trúc + Backend lead",
      "milestone": "15",
      "minDays": 2,
      "maxDays": 3,
      "sourcePlanRef": "plan.md:722-726",
      "reuses": "ADR 0014 bridge/5 .d.cts modules, sanitizeSystemDesignPreview/sanitizeDesignPatternPreview field allowlists, process-roles tests"
    },
    {
      "id": "O6-S07-cert-runner-argv",
      "label": "O6.A shared certification command runner (argv/options/exit-code/redacted error) for Algorithm/Pattern and SQL async adapter",
      "program": "O6",
      "scopeTag": "o6.certification-runner-argv-reuse",
      "owner": "QA + Vận hành",
      "milestone": "07",
      "minDays": 1,
      "maxDays": 2,
      "sourcePlanRef": "plan.md:298,2170-2174",
      "reuses": "infra/scripts/certify scripts and tests/infra/certification-scripts.test.mjs fixtures; never writes env files"
    },
    {
      "id": "O6-S07-reconcile-four-defects",
      "label": "O6.B split reconcile-data into read-only readers plus 4 defect checkers (revision_link, score_mismatch, duplicate_reward, stale_task) keeping CLI and exit codes",
      "program": "O6",
      "scopeTag": "o6.reconcile-four-defect-split",
      "owner": "QA + Vận hành",
      "milestone": "07",
      "minDays": 1,
      "maxDays": 2,
      "sourcePlanRef": "plan.md:298,2176-2187",
      "reuses": "plans/261226-1624-codenavi-judge-roadmap/reports/data-reconciliation.md and tests/infra/reconcile-data.test.mjs"
    },
    {
      "id": "O6-S07-test-fixture-browser-locator",
      "label": "O6.C shared test fixture factories and Playwright locator helper while keeping assertions and goldens independent",
      "program": "O6",
      "scopeTag": "o6.test-fixture-and-browser-locator",
      "owner": "QA + Vận hành",
      "milestone": "07",
      "minDays": 1,
      "maxDays": 1,
      "sourcePlanRef": "plan.md:298,2189-2194",
      "reuses": "admin-operations/authorization-matrix fixtures and Playwright locator logic; isolated OS temp dirs"
    }
  ],
  "rollupReferences": [
    {
      "id": "PG17-PURE-DELTA-12-20",
      "label": "Plan-level delta of pure PostgreSQL 17 HA vs older hybrid design (overlaps Phases 10/15/16/17, not disjoint item work)",
      "minDays": 12,
      "maxDays": 20,
      "rollupOnly": true,
      "sourcePlanRef": "plan.md:254,2926"
    },
    {
      "id": "PLAN-REMAINING-WITH-C17-ROLLUP",
      "label": "Whole-plan remaining effort with C17: 166-264 (01-08 at 7899b56) + 208-332 (09-18) + 46-77 (AI tutor), before overlap adjustment",
      "minDays": 420,
      "maxDays": 673,
      "rollupOnly": true,
      "sourcePlanRef": "plan.md:252,279"
    },
    {
      "id": "PLAN-REMAINING-WITHOUT-C17-ROLLUP",
      "label": "Whole-plan remaining effort without C17 (difference vs with-C17 is exactly 4-6d = optional J3)",
      "minDays": 416,
      "maxDays": 667,
      "rollupOnly": true,
      "sourcePlanRef": "plan.md:280"
    }
  ],
  "plannedArtifacts": [
    "apps/server/architecture-tests/src/test/kotlin/vn/codenavi/architecture/ArchitectureBoundaryTest.kt",
    "apps/server/app/src/main/kotlin/vn/codenavi/app/seed/ContentSeedService.kt",
    "plans/261226-1624-codenavi-judge-roadmap/reports/postgresql-backend-architecture.md",
    "plans/261226-1624-codenavi-judge-roadmap/reports/data-reconciliation.md"
  ]
}
```

## Reversible trigger

**Trigger decision owner:** `Vận hành on-call (incident commander)` jointly with `Kiến trúc + Backend lead`; product owner is notified immediately, and one named person commands the cutover/rollback sequence (`plan.md` lines 4818, 2739).

**Measurable conditions (any one triggers rollback during canary, Phase 17 rehearsal, or Phase 18 `T0` rollout):**
- P0 correctness/security invariant breach (`> 0` confirmed events, even in a 15-minute window with <100 requests): cross-domain/ACL read of another learner's record or hidden testcase, double score/quota charge, lost `202` submission, verdict decided by non-trusted code, or `audit.events` mutation succeeding under app role.
- Availability / latency error budget: write-path `5xx` rate `> 1%` over **15 consecutive minutes** with ≥100 requests/min, or p95 write latency above the approved Phase 09/37 SLO for 15 consecutive minutes, or error-budget burn rate `> 2×` the allowed 1-hour budget. Distinguish `429` quota/queue-full (expected backpressure, never a reason to disable quota checks) from `503` store/capability failure (`503 + Retry-After` on retryable writes per Phase 03 D7 policy once locked).
- Data integrity / HA signals: `amcheck` index corruption `> 0`, D6 reconciliation mismatches `> 0` on canary outside the measured settle window, Patroni `Sync Standby` not in `sync` state so `RPO=0` guarantee is void during contest, or outbox lag exceeding the agreed dispatch threshold after pool saturation remediation fails within 15 minutes.
- Compatibility rollback after alias/schema change: any client in the 2 newest supported Android versions or current web hitting broken core flow (threshold `> 0` confirmed broken journeys, per `docs/api-compatibility-policy.md` §5.4) or alias `404` rate `> 2%` of pre-cutover traffic for 15 minutes.

**Exact rollback action:**
1. Freeze rollout / close new Spring `vN` feature flags and dev/new-only routes; stop worker rollout.
2. Route application traffic back to **`Spring v(N-1)` on the same PostgreSQL 17 HA cluster** (Flyway migrations must have stayed Expand-only during the rollback window so `v(N-1)` runs unchanged; Contract-phase destructive migrations are forbidden until `T+7d` and end of rollback window pass). Preserve 100% of submissions accepted after `T0` — **never point writes back to MongoDB**. Keep Android drafts locally via Room (`M16`) and show maintenance/read-only state if writes cannot be safely admitted.
3. If the fault is data corruption rather than application logic: isolate Primary from traffic, restore with **`pgBackRest` PITR onto an empty cluster** (`pg_checksums --check`, `amcheck`), replay **all** erasure/revocation tombstones from the independent live ledger (never the tombstone table inside the restored snapshot alone) against `submission.record_payloads` (`source_code = NULL`) and `tutor.tombstones`/`tutor.chunks`, verify 0 forbidden markers + D6 reconciliation, replay verified post-restore delta, have a second person sign E12, and only then reopen the read gate followed by write gate (`plan.md` lines 2743, 4793; `docs/data-ownership-erasure.md` §4.5).
4. Verify post-rollback: `/system/health` `200` process-only vs `/system/ready?strict=1` honest readiness, 0 unconfirmed-worker orphan leases after lease TTL, and clean D6 snapshot before resuming canary from 0%.

## Condition to revisit

- **Phase 09 (contract lock, before `10` starts):** revisit `UUIDv7` vs `BIGINT IDENTITY` ruling sign-off, `operations` P3 retention sign-off, Managed PostgreSQL HA vs self-hosted Patroni, and module list reconciliation (`learning`/`support` vs `tutor`) — plan open-decision table line 4862 requires HA decision before Phase 10.
- **Phase 17 rehearsal and Phase 99 Go/No-Go:** re-run Flyway `V1 → Vn` from clean checkout, `pg_dump`/`pg_restore` `immutable_unaccent` check, `amcheck`, 9 hot `EXPLAIN` plans, `Spring vN ↔ Spring v(N-1)` backward-compatibility proof, and `pgBackRest` PITR + Tombstone Replay; re-price the `+12–20d` delta after first vertical slice at 10 and after overlap reconciliation at 09 (`plan.md` line 252).
- **Phase 86 (`pgvector`) and post-cutover `T+7d`:** `pgvector` HNSW is revisited only with measured retrieval gain (ADR 0018); `submission.records` quarterly/yearly partitioning is revisited when table count approaches **20 million rows**; microservice extraction for any ADR 0009 context is revisited only after 18 + 7-day observation and fresh load/cost measurements meet that context's ADR 0009 exit criterion and plan P2 review.

## Reconciliation with Node current facts

Verified against the live working tree on 2026-12-27 (a parallel session has WIP changes; line numbers below were checked directly):

- **Already landed on Node (reuse, do not re-budget):**
  - `ContestCorePort` is **deleted** from `apps/api/src/platform/contracts/ports.ts` (removed in commit `85e35de`, verified via `git log -S ContestCorePort` and live read of all 199 lines of `ports.ts`).
  - `releaseRun` / `GameContext.releaseRun()` legacy path is **removed** (`git log -S` confirms `85e35de`; 0 `releaseRun` method matches in `apps/api/src`; reservation release uses `gameReleaseReservation` / `releaseReservation` semantics, and controller lines 85–90 compensate without masking the original admission error).
  - `record.histories` unique index `rid_1_codenavi.generation_1` on `{rid:1, codenavi.generation:1}` **exists** (`docs/data-ownership-erasure.md` §1C measured via `listIndexes()`, 2 indexes total including `_id_`), fixing stale plan line 569's "(a) `record.histories` 0 index" note; what remains unindexed on it is `{domainId, uid}` for direct uid-filtered erasure.
  - `oidcstates` TTL **is live at boot**: `OidcService.init()` is called in `app.ts` `start()` and creates `expiresAt_1` (`expireAfterSeconds: 0`) — stale plan line 569 item (b) is closed. Replaced on PostgreSQL target by `expires_at > :now` + sweeper, not Mongo TTL semantics.
  - Superseded history/revision indexes (`domainId_1_uid_1_codenavi.createdAt_-1`, `domainId_1_problemId_1_createdAt_-1`) are dropped at boot by `dropSupersededIndexes`; `codenavi_history_cursor_v1` and `codenavi_revision_cursor_v1` are present.
  - Q7 hint authorization gap in `POST /game/hints` is **closed in live code**: `apps/api/src/contexts/game/controller/game-controller.ts:106` calls `await ctx.authorizeProblem(input.levelId)` (and maps `PROBLEM_NOT_FOUND` to `404 LEVEL_NOT_FOUND`) before `activeRevision`/`gameOpenHint`; `/game/runs` also calls `authorizeProblem` at line 51 before `gameReserveRun`. Plan line 634/674 describes the pre-fix state.
  - Judge-track shared identity J6.0 is done: `evidence-identity.ts` owns `isReleaseCommit`, `isSha256Identity`, `sha256EvidenceDigest`, and ADR 0009's 2026-12-27 amendment records it; `SubmissionAdmissionReadPort` already exists separately in `ports.ts:65-71`.
- **Still open on Node (not claimed done):**
  - `SubmissionRecordReadPort` still exposes 7 methods (`ports.ts:43-57`); the 3 `Pick` interfaces are specified and tested via local fixtures in `tests/api/dependency-graph-rules.test.ts`, **not exported from `ports.ts`**. Spring implements the narrow port design directly.
  - `problem-seeder.ts` still calls `service.revisions.updateOne` (lines 193, 257), `service.publications.updateOne` (line 283), and `service.problems.updateOne` (line 298) — the **4** direct `updateOne` bypasses remain on Node. Target closes this via `ContentSeedService` calling `authoring`/`catalog` APIs (no cross-layer SQL in seed orchestrator).
  - `CodeNaviService` still publicly exposes 17 collections + 2 Maps (`docs/architecture-journey-flows.md` §6) and `codenavi.operations` has 0 TTL on live Mongo (`docs/data-ownership-erasure.md` §1C). Production runtime is still Node + MongoDB (`app.ts` composition root, `web-entrypoint.mjs`), and Node/Mongo remains the behavior oracle until cutover 17/18.
  - Spring apps/server code and V0001–V0013 migrations are present in the working tree (untracked) with pre-existing Gradle test-result XMLs from a parallel session (21:07–21:11 local, reporting 0 failures/errors in XML). Phase 24 writer did **not** rerun Gradle, did **not** verify live Patroni failover or `pgBackRest` PITR, and treats OJ runtime drills (`OJ-DRILL-01..06`) as `NOT_RUN` for this ADR's own verification. Domain group-19 contract checks (`domain-contract.test.ts` + `openapi-contract.test.ts`) were executed by this writer and pass (18/18).
  - **Phase 09 version catalog update (concurrent session deliverable now on disk):** [version-catalog.md](../version-catalog.md) was created on 2026-12-27 by a parallel Phase 09 probe session and is the coordination source for dependency versions. Key cross-checks from its local probes (all marked `NOT_RUN_CI` for clean GitHub Linux CI and `NOT_RUN` for 3-node Linux HA runtime): Spring Boot `4.2.1`, Kotlin/KGP `2.4.21`, JDK `25.0.2` LTS (Java `UUID.randomUUID()` is v4 and JDK 24/25 has **no** built-in v7 generator, while official PostgreSQL `17.12` has **no** built-in `uuidv7()` and `pg_uuidv7` extension is unavailable in the stock image — catalog verified application-side `UUIDv7` via `uuid-creator` `6.1.1`, matching our Decision rule that application generates UUIDv7), Patroni `4.1.6` pinned ahead of breaking `5.0.0`, PgBouncer `1.26.2` required because Docker Hub `1.25.2`/`latest` carries known CVEs, and jOOQ `3.20.21` recommended for PostgreSQL 17 OSS dialect alignment (`3.21.10` warns PG 17 older than supported dialect). None of these dependency versions were verified by running Phase 24's own Gradle or HA probes.

## Open decisions (owner sign-off required)

Safe default until the product owner signs: **giữ hợp đồng hiện hành cho tới khi chủ dự án ký**. No live TTL/index deletion, no HTTP error/status change, no ID-format breaking change, and no Android force-upgrade is applied from this ADR alone.

1. **`UUIDv7` vs `BIGINT GENERATED ALWAYS AS IDENTITY` PK ruling — MUST LOCK AT 09** (`Kiến trúc + Backend lead` proposal, product owner + DBA/Infra sign-off). Plan line 2393 literally names both types "cho toàn bộ khóa chính", group 19A says `UUIDv7` PK while also specifying `CHAR(64)` for hashed session/state keys, and report DDL uses three PK styles. **Recommended concrete ruling:**
   - Aggregate roots and externally referenced entities (`submission.records.id`, `judging.tasks.id`, `identity.users.id`, `contest.contests.id`, `authoring.revisions.id`, etc.): PostgreSQL `UUID` storing application-generated **`UUIDv7`** (16 bytes, time-ordered prefix for locality), serialized on HTTP as a string. **Keep `recordId` / string IDs compatible with legacy clients** — `docs/api-compatibility-policy.md` §3.2 warns changing `recordId` content from 24-hex `ObjectId` to UUIDv7 breaks clients that regex-validate 24-hex; therefore either keep a legacy serializer or verify clients accept both (`job-v1` already accepts both 24-hex and UUID in its pattern). Open sub-item: migration/serializer policy for old 24-hex IDs at cutover (map legacy 24-hex ↔ UUIDv7 in a cutover mapping table or versioned serializer, never break v1 regex without 22's process).
   - Hashed token/session lookup tables (`identity.sessions`, `identity.oidc_states`, password reset / email token tables): keep `CHAR(64)` HMAC-hash PK per DDL — do **not** add a surrogate UUIDv7 column that would break direct hash lookup indexing.
   - Internal append-only sequence/history/partition keys (`submission.record_histories.id`, internal `platform` sequence rows) and partitioned audit PKs (`(created_at, id)`): `BIGINT GENERATED ALWAYS AS IDENTITY` is permitted for internal-only numeric ordering keys, and any `int64` exposed on HTTP JSON is encoded as a **decimal string** (`docs/api-compatibility-policy.md` §3.2), never a bare JS float. Composite natural keys on state/projection tables (`game.runs`, `tutor.chunks`, `tutor.daily_budgets`, `leaderboard.user_profiles`) stay composite per report DDL.
   - Until signed at 09: report DDL remains a proposal and Node Mongo `_id`/hash formats stay unchanged.
2. **`submission.operations` retention / partitioning (hybrid P3) — MUST LOCK AT 09** (and re-confirmed at 23/37, `plan.md` line 4870). Adopt **P3 hybrid** as recommended by `docs/data-ownership-erasure.md` §3/§6.3:
   - `T_pending_sweep = 24h` max for stuck unmaterialized reservations (sweeper every 5 min, batch ≤500 rows, `FOR UPDATE SKIP LOCKED`, mark `state = 'abandoned'` before removing transient staging payload so recovery never rebuilds a code-less record; while the receipt row is still present, replay of an `abandoned` operation returns `410 Gone` `IDEMPOTENCY_OPERATION_ABANDONED`). On PostgreSQL `submission.operations` stores **no source code** (only `record_id`, hashes, timestamps), and on Mongo today sweeper `$unset`s `pendingRecord` (Mongo TTL cannot delete a subfield — it always deletes the whole document).
   - `T_key = 30 days` code-free receipt metadata retention (`expires_at = ready_at/closed_at + 30 days`); on PostgreSQL apply `WHERE expires_at IS NULL OR expires_at > now()` in lookup and monthly range partition `DETACH PARTITION CONCURRENTLY` / `DROP TABLE` (or bounded sweeper on `expires_at`), not Mongo TTL. S5 source erasure is never delegated to TTL — it runs via write-ahead tombstones on `submission.record_payloads.source_code` and `record_histories`.
   - Replay-after-expiry HTTP contract (requires owner sign-off because it adds request header, optional response fields, and documented 409/410 codes):
     - Client sends `Idempotency-Retry: 1` on any re-dispatch of an already-dispatched request and stores HMAC `receiptToken` (`<recordId>.<HMAC-SHA256(receiptSecret, domainId|uid|keyHash|recordId)>`) returned as an **optional** field in initial `202`. Secret is independent from session secret and `K_erasure`.
     - Receipt found within 30d: fingerprint mismatch → `409 IDEMPOTENCY_CONFLICT`; same fingerprint → replay existing `recordId` with 0 extra quota charge.
     - Receipt miss with valid `receiptToken`: if `records` row exists (even if S5-redacted) → `200 OK` with current public record (`source: null` after erasure) and optional `idempotencyReplay: 'receipt-after-key-expiry'`, no new operation/record/task/quota; if `records` row is hard-deleted → `410 Gone` `IDEMPOTENCY_RECEIPT_EXPIRED` (`retryable: false`).
     - Receipt miss without valid token but with `Idempotency-Retry: 1` → `409 Conflict` `IDEMPOTENCY_KEY_EXPIRED` (`retryable: false`, recovery action `RESUBMIT_WITH_NEW_IDEMPOTENCY_KEY_AND_EXPLICIT_CONFIRM`); never silently create a new submission. Receipt miss without `Idempotency-Retry: 1` (genuine first dispatch) → normal admission.
   - Default until signed: `CODENAVI_OPERATIONS_RETENTION_DAYS = 0` (no TTL/deletion; Mongo `codenavi.operations` unchanged). P3 reversible trigger after enablement: canary `409 IDEMPOTENCY_KEY_EXPIRED` rate `> 0.1%` of retries → raise surviving `expires_at` before increasing `T_key`, or set retention days back to `0` / detach-drop schedule before disabling partition drops (on Mongo drop `codenavi_operations_expiresAt_ttl`, which loses no surviving receipts).
3. **Other Phase 09 locks:** Managed PostgreSQL HA service vs self-hosted Patroni + etcd + Watchdog (`plan.md:4862` — lock before Phase 10); PgBouncer/Hikari pool sizing validation on staging; OpenAPI `ErrorEnvelope.required = ['code', 'requestId']` tightening and exclusion of `/dev/outbox` & `/dev/role` from production schema (66 paths / 70 ops prod projection per `docs/api-compatibility-policy.md` §2.3); C17 keep/defer (default defer C17, `4–6d` optional J3 budgeted once in ADR 0016 — keep `C17_ENABLED` off unless product owner selects it before J3). Never claim human approver sign-off by name: `Approved-by (owner sign-off): pending product owner confirmation where public behavior changes`.

## Status update (2026-12-30)

The decision in this ADR (Kotlin/Spring Boot modular monolith on pure PostgreSQL 17 HA) is unchanged. Two
*factual premises* used above to describe "today" are now stale, so they are corrected here rather than
rewritten in place:

- **Production runtime is no longer Node + MongoDB.** `apps/server` (compose service `spring-server`) serves
  `/codenavi/api/v1/**` and the `apps/web` SPA through `WebStaticController`; PostgreSQL 17 is the system of
  record. Where §"Reconciliation with Node current facts" says *"Production runtime is still Node + MongoDB"*
  with `app.ts` as its composition root and a Node container entrypoint script, read: the Node/Mongo runtime
  has been retired as a production target and the cutover premise of row 313 is satisfied.
- **`apps/api` is sealed, not a running tier and not a post-cutover write path.** It is a read-only
  behavioural oracle, frozen and not importable by runtime zones — see
  [ADR 0020](0020-legacy-api-sealed-reference.md) and `apps/api/SEALED.md`. The Node container entrypoint
  scripts that this ADR names in row 313 are deleted; `infra/docker/app/Dockerfile.web` now builds a static
  bundle image (pinned Node build stage → `nginx-unprivileged`, `USER 101:101`, port 8080) used only for
  preview/verify.
- **Judge lane.** Algorithm/pattern execution runs on `go-runner` (compose profile `judge`, non-root 10001,
  no `privileged`, no `/var/run/docker.sock`) with the Python SQL worker; the privileged `sandbox` and the
  socket-mounted `sql-worker` service definitions are legacy and are not the certified lane.

Row 313's "Node/Mongo remains the behavior oracle until cutover 17/18" stays true only in its oracle sense:
the sealed tree remains the behaviour reference, with no write authority.

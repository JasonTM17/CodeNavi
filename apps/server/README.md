# CodeNavi Backend — Spring Boot + PostgreSQL 17

Backend đích của CodeNavi: **modular monolith** viết bằng **Kotlin 2.1.21 + Spring Boot 3.4.5 + Flyway + Spring JDBC (`JdbcClient`) + PostgreSQL 17** — **0% MongoDB, 0% JPA/Hibernate**. Tài liệu kiến trúc đầy đủ ở [docs/backend/README.md](../../docs/backend/README.md) và [khuôn module](../../docs/backend/module-layout.md); quyết định nền tảng ở [ADR 0015](../../docs/adr/0015-spring-pure-postgresql-modular-monolith.md).

> Hoàn toàn tách biệt với prototype Node `apps/api` và với các sandbox chấm SQL dùng một lần (`workers/sql`).

## Architecture Highlights (ADR 0015 v2)

- **13 schema PostgreSQL độc lập** (`identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`, `tutor`, `platform`) với **khóa ngoại chỉ trong cùng schema**; tổng **44 bảng** trong 16 file Flyway `V0001`–`V0016` (bao gồm `V0015` nullable `active_revision_id` và `V0016` partial composite index `idx_problems_published_pillar_sort`).
- **Tối ưu đọc & chống nghẽn (Tier 1–4, 0% MongoDB)**:
  - **Tier 1 (HTTP & Index):** nén `server.compression` (`min-response-size: 1024`), `ETag` SHA-256 + `If-None-Match` → `304` + `Cache-Control` + `Vary: Cookie, Authorization` trên `CatalogController` & `ContestController`, index `idx_problems_published_pillar_sort`.
  - **Tier 2 (L1 Single-Flight):** `BoundedSingleFlightCache` (LRU + TTL + coalescing `CompletableFuture` theo khóa, không cache exception) trên `CatalogService` (`browse` 30s/512, `detail` 300s/1024, `revision` 6h/2048).
  - **Tier 3 (Edge Immutable & Rate Limit):** `GET /codenavi/api/v1/catalog/problems/{problemId}/revisions/{revisionId}` trả snapshot công khai bất biến (`public, max-age=31536000, immutable` cho domain mặc định, `private` cho tenant khác, lọc bỏ mọi field chấm nội bộ/draft); `WriteRateLimitFilter` (`429 RATE_LIMITED` + `Retry-After`) bảo vệ `POST /submissions`, `/runs`, `/game/runs` (`CODENAVI_RATE_LIMIT_*`).
  - **Tier 4 (Scale-out tùy chọn):** xóa cache liên node qua PostgreSQL `LISTEN/NOTIFY` (`CODENAVI_CACHE_NOTIFY_ENABLED`), định tuyến `@Transactional(readOnly = true)` sang Async Read Replica (`CODENAVI_PG_REPLICA_URL`, `hot_standby_feedback=off`), cổng `CatalogSharedCachePort` cho L2 Redis tùy chọn (`--profile replica` / `--profile redis` trong `docker/docker-compose.postgres-ha.yml`).
- **Vertical split 4 bảng cho `submission`**: `records` (`fillfactor=80`, không BLOB/lease), `record_payloads` (ghi một lần, xóa S5 sạch), `record_results` (công khai), `record_private_results` (**khóa cứng bằng `REVOKE` ở DB** — V0013).
- **Single-owner lease trên `judging.tasks`** + `judging.task_attempts` append-only + `FOR UPDATE SKIP LOCKED` + **4 tier ưu tiên** (`1=contest`, `5=practice/game`, `10=run`, `50=rejudge`, schema chặn mức khác).
- **Durability & zero-trust DB**: `initdb --data-checksums`, `synchronous_commit=on`, `wal_compression=zstd`, `transaction_timeout=30s`, `amcheck`, `audit.events` hash-chain tamper-evident (`REVOKE UPDATE, DELETE, TRUNCATE`), `platform.immutable_unaccent` an toàn với `pg_restore` `search_path=''`.
- **PostgreSQL 17 Vietnamese RAG & atomic cost ledger**: `tsvector` + `pg_trgm` + `exact_tokens`, tombstone fail-closed `tutor.tombstones`, `tutor.daily_budgets` + `tutor.usage_ledger` cấp phát budget nguyên tử.
- **ID chuẩn**: `UUIDv7` (RFC 9562, sinh tại ứng dụng) cho aggregate ID và `BIGINT GENERATED ALWAYS AS IDENTITY` cho khóa nội bộ.

## Cấu trúc module & phân lớp

10 module nghiệp vụ dưới `modules/`, shared kernel `platform/` và entrypoint `app/`. Trạng thái lớp ghi tại thời điểm biên soạn; các module đang được bổ sung dần `service/`, `dto/`, `controller/` theo lộ trình.

| Khối | Schema / bảng sở hữu | API interface | Repository | Lớp hiện có | Trách nhiệm / tiến trình |
|---|---|---|---|---|---|
| `modules/audit` | `audit`: `events` (partition tháng) | `AuditPort` | `PostgresAuditRepository` | api, domain, service, dto, controller, infrastructure | Hash-chain audit append-only; đọc admin đã lược metadata |
| `modules/authoring` | `authoring`: `revisions`, `publications` | `AuthoringApi` | `PostgresAuthoringRepository` | api, service, dto, controller, infrastructure | Revision, import/preview/export, validate/publish/archive/restore, audit |
| `modules/catalog` | `catalog`: `problems`, `bookmarks` | `ProblemReadPort` | `PostgresCatalogRepository` | api, service, dto, controller, infrastructure | Đọc catalog keyset, chi tiết công khai, bookmark, upsert từ seed |
| `modules/contest` | `contest`: `contests`, `registrations`, `clarifications` | `ContestApi` | `PostgresContestRepository` | api, domain, service, dto, controller, infrastructure | Contest, đăng ký, clarification, scoreboard/export, policy cửa sổ thi |
| `modules/game` | `game`: `runs`, `hint_unlocks` | `GameApi` | `PostgresGameRepository` | api, domain, service, dto, controller, infrastructure | Map/profile/weekly, giữ chỗ lượt chạy, hint unlock, rebuild progression |
| `modules/identity` | `identity`: `users`, `uid_counters`, `sessions`, `password_resets`, `email_tokens`, `external_identities`, `oidc_states` | `IdentityApi` | `PostgresIdentityRepository` | api, service, dto, controller, infrastructure | User, register/login, session cookie/bearer, OIDC state |
| `modules/judging` | `judging`: `tasks`, `task_attempts`, `executor_capabilities`, `certification_attestations`, `certification_records` | `JudgingApi`, `CertificationApi` | `PostgresJudgingRepository`, `PostgresCertificationRepository` | api, domain, service, dto, controller, infrastructure | Hàng đợi lease đơn chủ, heartbeat, finalize fencing, capabilities/operations, `job-v1` envelope, Hồ sơ 52 & external attestation |
| `modules/leaderboard` | `leaderboard`: `user_profiles`, `contest_standings` | `LeaderboardApi` | `PostgresLeaderboardRepository` | api, domain, service, dto, controller, infrastructure | Standings contest theo `view_scope` và practice leaderboard |
| `modules/submission` | `submission`: `records`, `record_payloads`, `record_results`, `record_private_results`, `record_histories`, `rejudge_batches`, `operations`, `outbox_events` | `SubmissionApi` | `PostgresSubmissionRepository` | api, service, dto, controller, infrastructure | Admission idempotent, quota, lifecycle, cancel/rejudge, outbox, xóa payload S5 |
| `modules/tutor` | `tutor`: `index_snapshots`, `chunks`, `tombstones`, `daily_budgets`, `usage_ledger` | `TutorApi` | `PostgresTutorRepository` | api, domain, service, dto, controller, infrastructure | Truy hồi từ vựng tiếng Việt, tombstone, sổ ngân sách; capability/search nền |
| `platform` | Shared kernel (schema `platform` vận hành) | — | — | domain, http, postgres | `CanonicalJson`, `CryptoDigest`, `DomainError`, `Principal`, `UuidV7`, `VietnamTime`, `ErrorEnvelope`, `RequestIdFilter`, `AdvisoryLocks`, `PgErrors` |
| `app` | Entrypoint + schema `learning`/`support` tạm thời | — | — | config, security, seed, support, system, worker | Wiring bean, security filter, seed 99 bài, draft/ticket, health/ready, HTTP bridge worker |

Một số bảng đã tạo trong migration nhưng chưa có luồng đọc/ghi tại thời điểm biên soạn (`identity.password_resets`, `identity.email_tokens`, `identity.external_identities`, `platform.rate_limits`, `platform.processed_events`); schema `learning`/`support` hiện được phục vụ bởi `app/support/LearningAndSupportService.kt` chứ chưa có module Gradle riêng. Repository `game`, `judging`, `leaderboard` cũng còn đọc SQL trực tiếp một số bảng của module khác (xem [nợ ranh giới](modules/README.md#nợ-ranh-giới-đã-biết-không-phải-hợp-đồng-đích)). Xem [danh mục module](modules/README.md) để biết chi tiết từng module.

### Khuôn thư mục module (đích)

```text
modules/<module>/
  api/                     # interface công khai + DTO/command/event dùng chéo module
  domain/                  # policy thuần, không Spring/SQL/JDBC/servlet
  service/                 # use case điều phối (khi cần)
  dto/                     # DTO HTTP request/response
  controller/              # REST adapter (Spring MVC)
  infrastructure/postgres/ # repository JDBC/SQL (JdbcClient) cài đặt API interface
  src/test/kotlin/...      # unit test policy/repository
```

Các thư mục chỉ được tạo khi có code thật; xem cột **Lớp hiện có** trong bảng trên (cập nhật tại thời điểm biên soạn, các module đang được bổ sung đồng thời nên đối chiếu cây mã khi cần chính xác tuyệt đối). `app/` giữ wiring (`config/AppConfiguration.kt`), bảo mật (`config/SecurityConfig.kt`), seed (`seed/ContentSeedService.kt`), draft/ticket (`support/LearningAndSupportService.kt`), system (`system/`), worker bridge (`worker/InternalJudgingWorkerController.kt`), migration (`src/main/resources/db/migration/`) và integration test (`src/integrationTest/`). Kiểm thử biên nằm ở `architecture-tests/` (ArchUnit) và `contract-tests/` (MockMvc + fixture digest parity).

## HTTP & worker surface (đã kiểm chứng từ controller hiện có)

- **System** — `SystemController`: `GET /system/health`, `GET /healthz`, `GET /system/ready`, `GET /readyz`, `GET /codenavi/api/v1/system/routes`.
- **Audit** — `AuditController` (admin): `GET /codenavi/api/v1/admin/audit` (alias `/codenavi/api/v1/admin/audit/logs`).
- **Authoring** — `AuthoringController`: `/codenavi/api/v1/authoring/problems` (`POST`; `GET`/`POST .../{pid}/revisions`; `POST .../{pid}/import`) và `.../{pid}/revisions/{rid}` (`GET`, `preview`, `export`, `validate`, `publish`, `archive`, `restore`).
- **Catalog** — `CatalogController`: `GET /codenavi/api/v1/catalog/problems` (alias `/codenavi/api/v1/problems`), `GET /codenavi/api/v1/catalog/problems/{problemId}`, `POST /codenavi/api/v1/catalog/problems/{problemId}/bookmark`.
- **Contest** — `ContestController`: `GET/POST /codenavi/api/v1/contests`, `GET .../{cid}`, `POST .../{cid}/register`, `POST .../{cid}/archive`, `GET .../{cid}/scoreboard` (alias `/scoreboard/export`), `GET/POST .../{cid}/clarifications`, `POST .../{cid}/clarifications/{clarId}/answer`.
- **Game** — `GameController` (prefix `/codenavi/api/v1/game`): `GET /profile`, `GET /map`, `GET /weekly`, `POST /runs` (`202`), `POST /hints`.
- **Identity** — `AuthController`: `GET /codenavi/api/v1/auth/session` (alias `/codenavi/api/v1/session`), `POST /codenavi/api/v1/auth/register`, `POST /codenavi/api/v1/auth/login`, `POST /codenavi/api/v1/auth/logout`.
- **Judging** — `JudgingController`: `GET /codenavi/api/v1/judging/capabilities` (alias `/codenavi/api/v1/capabilities`), `GET /codenavi/api/v1/admin/judging/operations` (alias `/codenavi/api/v1/admin/operations`).
- **Leaderboard** — `LeaderboardController`: `GET /codenavi/api/v1/leaderboard` (alias `/codenavi/api/v1/leaderboard/practice`).
- **Submission** — `SubmissionController`: `GET /codenavi/api/v1/submissions`, `GET /codenavi/api/v1/submissions/{rid}`, `POST /codenavi/api/v1/submissions` (`202`), `POST /codenavi/api/v1/submissions/runs` (alias `/codenavi/api/v1/runs`, `202`), `POST /codenavi/api/v1/submissions/{rid}/cancel`, `POST /codenavi/api/v1/admin/submissions/{rid}/rejudge`.
- **Tutor** — `TutorController` (prefix `/codenavi/api/v1/tutor`): `GET /capabilities`, `POST /search` (yêu cầu đăng nhập).
- **Worker bridge nội bộ** — `InternalJudgingWorkerController`: `POST /internal/judging/{heartbeat,claim,renew,cancel,requeue,result}` và `GET /internal/judging/tasks/{taskId}`, bắt buộc header `X-CodeNavi-Worker-Token` so khớp constant-time; claim rỗng trả `204`, trả kèm `jobPayload`, kết quả idempotent theo `idempotencyKey` + nội dung, lease hết hạn/stale trả `409`; chi tiết lát cắt Phase 16 ở [docs/spring-worker-handoff-phase16.md](../../docs/spring-worker-handoff-phase16.md).
- **Bảo mật & lỗi**: `RequestIdFilter` gắn `X-Request-Id`; `SessionAndCsrfFilter` xác thực `Authorization: Bearer` (audience `codenavi-api`) hoặc cookie `codenavi_sid`, và bắt buộc `X-CodeNavi-CSRF` khớp constant-time với cookie `codenavi_csrf` cho method không an toàn dưới `/codenavi/api/v1/` khi đã có session cookie hợp lệ (login/register với cookie cũ/không có session hợp lệ không bị chặn CSRF); `GlobalExceptionHandler` trả envelope `{ "error": { "code", "requestId" } }`.

Controller còn lại và endpoint mới sẽ nằm trong `controller/` của từng module — nguồn xác thực là mã nguồn, không phải danh sách tĩnh này.

## Build & Test

Trên Windows, trỏ `JAVA_HOME` tới JDK 24 (Gradle wrapper 8.14.3 biên dịch bytecode JVM 21):

```powershell
cd apps/server
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

- `test` chạy unit test các module (`audit`, `contest`, `platform` và các module thêm sau) bằng JUnit 5 + AssertJ.
- `:architecture-tests:test` chạy ArchUnit (`ArchitectureBoundaryTest.kt`): domain thuần, controller không chạm infrastructure/repository, cấm JPA/Hibernate/Mongo, không vòng lặp giữa module, call chéo module chỉ vào `api`.
- `:contract-tests:test` chạy MockMvc slice (`HttpContractTest.kt`) và đối chiếu digest fixture dùng chung (`FixtureDigestParityTest.kt`).
- `:app:integrationTest` chạy Testcontainers `postgres:17-alpine` với `--data-checksums` (Flyway, security/role, identity, admission/lease/game, contest/learning/outbox, worker HTTP bridge) — không chạm PostgreSQL host hay bất kỳ file `.env` nào.
- `:app:bootJar` đóng gói jar Spring Boot.
- Cấu hình kết nối đọc từ biến môi trường (`CODENAVI_PG_URL`, `CODENAVI_PG_USER`, `CODENAVI_PG_PASSWORD`, `CODENAVI_SESSION_SECRET`, `CODENAVI_WORKER_TOKEN`); không commit giá trị thật. Compose PostgreSQL 17 + PgBouncer mẫu ở `docker/docker-compose.postgres-ha.yml` và `docker/pgbouncer.ini`.

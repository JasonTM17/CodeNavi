# Kiến trúc Backend — Spring Boot & PostgreSQL 17

Tài liệu kiến trúc bền vững cho backend đích của CodeNavi: **modular monolith Kotlin + Spring Boot 3.4.5 + PostgreSQL 17** tại apps/server/. Quyết định nền tảng nằm ở [ADR 0015](../adr/0015-spring-pure-postgresql-modular-monolith.md), quy tắc biên ở [ADR 0009](../adr/0009-modular-monolith-service-boundaries.md), topology thư mục ở [ADR 0012](../adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md). Prototype Node `apps/api/` vẫn là contract/behavior oracle trong giai đoạn chuyển đổi và không phải đích ghi sau cutover.

> Trạng thái: mô tả hợp đồng kiến trúc và phần mã đã có tại thời điểm biên soạn. Đây không phải tuyên bố cutover production, đã chạy HA hay CI; cấu trúc lớp HTTP đang được các phiên song song hoàn thiện nên đối chiếu cây mã khi cần độ chính xác tuyệt đối.

## 1. Sơ đồ hệ thống

```mermaid
flowchart LR
    WEB["Web ESM (apps/web)"] --> EDGE["HTTP /codenavi/api/v1"]
    AND["Android Compose (apps/android)"] --> EDGE
    EDGE --> RID["RequestIdFilter (X-Request-Id)"]
    RID --> SCF["SessionAndCsrfFilter (cookie/Bearer + CSRF)"]
    SCF --> CTL["REST Controller"]
    CTL --> SVC["Service / API port"]
    SVC --> REPO["Postgres Repository (JdbcClient)"]
    REPO --> PG[("PostgreSQL 17 — 13 schema")]
    WK["Go/Python judge workers"] -->|"/internal/judging/* + worker token"| IW["InternalJudgingWorkerController"]
    IW --> JA["JudgingApi"]
    JA --> QT[("judging.tasks lease")]
    JA --> SA["SubmissionApi"]
    SA --> REPO
```

Thành phần chính:

- **Client:** `apps/web/` (ESM thuần) và `apps/android/` (Jetpack Compose) chỉ nói HTTP; không import mã server.
- **Biên HTTP:** Spring MVC controller theo từng module; không có tầng `service` bắt buộc cho mọi module, controller gọi trực tiếp API interface khi use case đủ mỏng.
- **Module nghiệp vụ:** 12 module dưới `apps/server/modules/` (`audit`, `authoring`, `catalog`, `contest`, `game`, `identity`, `judging`, `leaderboard`, `learning`, `submission`, `support`, `tutor`), mỗi module sở hữu một schema và chỉ lộ gói `api`.
- **Shared kernel:** `apps/server/platform/` chứa kiểu dùng chung thuần (`DomainError`, `Principal`, `UuidV7`, `CanonicalJson`, `CryptoDigest`, `VietnamTime`) và tiện ích HTTP/PostgreSQL (`ErrorEnvelope`, `RequestIdFilter`, `AdvisoryLocks`, `PgErrors`).
- **Entrypoint & wiring:** `apps/server/app/` là nơi duy nhất cấu hình bean (`AppConfiguration`, `LearningSupportConfiguration`, `OutboxConfiguration`, `ReadWriteDataSourceConfig`), sự kiện/cache (`CatalogCacheInvalidationBus`, `DomainEventListeners`, `PublicRevisionReadAdapter`), bảo mật (`SecurityConfig`, `SecretStartupValidator`, `WriteRateLimitFilter`), seed (`ContentSeedService`, `LocalJudgeSeedConfiguration`), facade `@Deprecated` (`LearningAndSupportService`), worker & outbox (`InternalJudgingWorkerController`, `InternalCertificationController`, `JobV1WireCodec`, `JudgingRequeueScheduler`, `LocalJudgeWorkflow`, `OutboxDispatcher`) và các thành phần hệ thống.
- **Worker ngoài tiến trình:** `workers/go-runner/`, `workers/sql/`, `workers/tutor-index/` giao tiếp qua HTTP bridge nội bộ và hàng đợi `judging.tasks`; sandbox chấm SQL hoàn toàn tách khỏi PostgreSQL nghiệp vụ.

## 2. Luồng request HTTP

1. `RequestIdFilter` nhận `X-Request-Id` hợp lệ (`[A-Za-z0-9._-]{8,64}`) hoặc sinh UUIDv7, gắn lại response header và MDC để log tương quan.
2. `SessionAndCsrfFilter` xử lý xác thực trước khi vào controller:
   - `Authorization: Bearer <audience>.<sessionId>` → `IdentityApi.findValidBearerPrincipal(token, "codenavi-api")`; token sai trả `401 TOKEN_INVALID` theo envelope lỗi, token đúng gắn `Principal(authMethod=bearer)` và bỏ qua kiểm CSRF.
   - Ngược lại, cookie `codenavi_sid` được đối chiếu qua `IdentityApi.findValidSessionPrincipal`; request ẩn danh vẫn đi tiếp và controller tự từ chối bằng `UnauthorizedError` nếu bắt buộc đăng nhập.
   - Với method không an toàn (`POST/PUT/PATCH/DELETE`) dưới `/codenavi/api/v1/` khi đã có session cookie hợp lệ (`Principal` từ `codenavi_sid`), bắt buộc header `X-CodeNavi-CSRF` khớp constant-time với cookie `codenavi_csrf`; thiếu/lệch trả `403 CSRF_INVALID`. Request không có session hợp lệ (đăng ký/đăng nhập mới hoặc cookie cũ đã thu hồi) không bị chặn CSRF vì không thể thay đổi session đã xác thực.
3. Controller đọc `Principal` từ request attribute `codenavi.principal` (không bao giờ tin `domainId`/`uid` từ body), gọi `service` hoặc trực tiếp API interface của module.
4. Repository `infrastructure/postgres/` dùng Spring JDBC `JdbcClient` viết SQL tường minh trên schema sở hữu; transaction ngắn, khóa advisory dạng `pg_advisory_xact_lock` an toàn với PgBouncer `pool_mode=transaction`.
5. `GlobalExceptionHandler` ánh xạ `DomainError` (mã + HTTP status) và lỗi hạ tầng sang `{ "error": { "code", "requestId" } }`: JSON lỗi `400 INVALID_JSON`, validate `400 INVALID_INPUT`, khóa bận `409 PUBLICATION_BUSY`, lỗi không lường trước `500 INTERNAL_ERROR`.
6. System endpoint: `/system/health` và `/healthz` chỉ kiểm tiến trình (`200`); `/system/ready` và `/readyz` chạy `SELECT 1`, trả `503 STORE_NOT_READY` khi DB không sẵn sàng.

Ghi chú bảo mật hiện tại: `SecurityConfig` cấu hình stateless, tắt CSRF của Spring (thay bằng filter tự viết khớp hợp đồng Node), `frameOptions deny`, `anyRequest().permitAll()` ở tầng framework vì filter/controller tự thực thi xác thực và phân quyền. Khi bổ sung endpoint cần quyền staff/admin, phải kiểm tra role tường minh trong controller/use case và bổ sung test âm.

## 3. Luồng worker nội bộ & state machine `judging.tasks`

`InternalJudgingWorkerController` (trong `app/worker/`) là cầu nối HTTP nội bộ cho worker Go/Python; mọi endpoint `/internal/judging/*` yêu cầu header `X-CodeNavi-Worker-Token` so khớp constant-time, sai trả `401 WORKER_AUTH_FAILED`.

- **Heartbeat** — `POST /internal/judging/heartbeat`: upsert `judging.executor_capabilities` theo `(capability_key, instance_id)` kèm `expires_at = now + ttl`, ghi `free_slots`/`total_slots` và digest phiên bản thực thi.
- **Claim** — `POST /internal/judging/claim`: chọn 1 task `pending` thỏa `attempt < max_attempts`, `available_at <= now`, `priority <= maxAllowedPriority`, khớp `capability_key`/`executor_version`/`runtime_digest`; sắp theo `priority, available_at, created_at, id`; dùng `FOR UPDATE SKIP LOCKED`. Task chuyển `pending → leased`, `attempt + 1`, gán `lease_owner/lease_hash/lease_until` và append một dòng `judging.task_attempts`. Không có task trả `204`.
- **Renew** — `POST /internal/judging/renew`: chỉ gia hạn khi task `leased`, đúng `attempt` + `lease_hash` và `lease_until > now`; nếu không trả `409 LEASE_EXPIRED`.
- **Result** — `POST /internal/judging/result`: khóa task theo `id + leased + attempt + lease_hash + lease_until > now`; thiếu/không khớp trả `409 STALE_REJECTED` (`FinalizeOutcome.STALE_REJECTED`). Nếu khớp, gọi `SubmissionApi.finalizeRecord` với `expectedGeneration` để fence ghi record; task chuyển `completed` nếu finalize thành công, ngược lại `cancelled`; đóng `task_attempts` với outcome `completed` hoặc `stale_rejected`.
- **Reclaim lease hết hạn** — `JudgingApi.reclaimExpiredLease`: task `leased` có `lease_until <= now` và `attempt < max_attempts` được đánh dấu attempt cũ `lease_expired`, tăng `attempt`, gán lease mới và append attempt mới.
- **Cancel** — `JudgingApi.cancelTask`: task `pending`/`leased` chuyển `cancelled`, xóa lease, đóng attempt đang mở và gọi `SubmissionApi.cancelRecord`.
- **Đọc vận hành** — `JudgingController` phơi read-only `GET /codenavi/api/v1/judging/capabilities` (alias `/codenavi/api/v1/capabilities`) và `GET /codenavi/api/v1/admin/judging/operations` (alias `/codenavi/api/v1/admin/operations`); quyền staff/admin được kiểm trong `JudgingService`.

State machine `status`: `pending → leased → completed | cancelled`; `leased → leased` khi reclaim sau hết hạn; schema `judging.tasks` cho phép thêm `dead_letter` nhưng repository hiện chưa có luồng chuyển trạng thái này. Ưu tiên cố định: `1 = contest`, `5 = practice/game`, `10 = run`, `50 = rejudge`.

## 4. Sở hữu module & schema

| Module | Schema | Bảng chính | API interface | Repository |
|---|---|---|---|---|
| [audit](../../apps/server/modules/audit/README.md) | `audit` | `events` (partition tháng) | `AuditPort` | `PostgresAuditRepository` |
| [authoring](../../apps/server/modules/authoring/README.md) | `authoring` | `revisions`, `publications` | `AuthoringApi` | `PostgresAuthoringRepository` |
| [catalog](../../apps/server/modules/catalog/README.md) | `catalog` | `problems`, `bookmarks` | `ProblemReadPort`, `PublicRevisionReadPort`, `CatalogSharedCachePort` | `PostgresCatalogRepository` |
| [contest](../../apps/server/modules/contest/README.md) | `contest` | `contests`, `registrations`, `clarifications` | `ContestApi` | `PostgresContestRepository` |
| [game](../../apps/server/modules/game/README.md) | `game` | `runs`, `hint_unlocks` | `GameApi` | `PostgresGameRepository` |
| [identity](../../apps/server/modules/identity/README.md) | `identity` | `users`, `uid_counters`, `sessions`, `oidc_states`, ... | `IdentityApi` | `PostgresIdentityRepository` |
| [judging](../../apps/server/modules/judging/README.md) | `judging` | `tasks`, `task_attempts`, `executor_capabilities`, `certification_attestations`, `certification_records` | `JudgingApi`, `CertificationApi` | `PostgresJudgingRepository`, `PostgresCertificationRepository` |
| [leaderboard](../../apps/server/modules/leaderboard/README.md) | `leaderboard` | `user_profiles`, `contest_standings` | `LeaderboardApi`, `ContestStandingsPort` | `PostgresLeaderboardRepository` |
| `learning` | `learning` | `drafts`, `preferences` | `LearningApi` | `PostgresLearningRepository` |
| [submission](../../apps/server/modules/submission/README.md) | `submission` | 8 bảng split dọc (`records`, `record_payloads`, ...) | `SubmissionApi` + các read port | `PostgresSubmissionRepository` |
| `support` | `support` | `tickets` | `SupportApi` | `PostgresSupportRepository` |
| [tutor](../../apps/server/modules/tutor/README.md) | `tutor` | `index_snapshots`, `chunks`, `tombstones`, `daily_budgets`, `usage_ledger`, `learner_context_records`, `erasure_runs` | `TutorApi`, `TutorPolicyContextProvider`, `TutorErasureTombstonePort` | `PostgresTutorRepository` |
| Shared kernel | `platform` | `rate_limits`, `erasure_tombstones`, `processed_events`, `content_seed_runs` | — | không có repository riêng |

Tổng cộng **13 schema / 48 bảng logic (53 đối tượng `CREATE TABLE` vật lý tính cả 5 partition của `audit.events`)** do **30 migration Flyway (`V0001`–`V0030`)** tạo. `learning` và `support` đã tách thành module Gradle riêng (facade `@Deprecated` `app/support/LearningAndSupportService.kt` đã gỡ). Bảng đầy đủ cột trách nhiệm/phụ thuộc nằm ở [apps/server/modules/README.md](../../apps/server/modules/README.md); tổng quan server ở [apps/server/README.md](../../apps/server/README.md).

## 5. Khuôn module & quy tắc phụ thuộc

Khuôn chuẩn: `api/` (hợp đồng công khai), `domain/` (policy thuần), `service/` (use case), `dto/` (HTTP DTO), `controller/` (REST adapter), `infrastructure/postgres/` (JDBC/SQL). Chi tiết cây thư mục, bảng lớp hiện có và hướng phụ thuộc: [module-layout.md](module-layout.md).

Tóm tắt quy tắc được ArchUnit trong `architecture-tests` thực thi:

- `domain` không phụ thuộc Spring, SQL/JDBC, jOOQ hay servlet.
- `controller` không phụ thuộc `infrastructure`/`repository`.
- Không module nào dùng JPA, Hibernate hay driver MongoDB.
- Không có vòng lặp phụ thuộc giữa các package gốc `vn.codenavi.<module>`.
- Gọi chéo module chỉ được trỏ vào `vn.codenavi.<module>.api`; `infrastructure`, `repository`, `service`, `controller`, `domain` và `dto` của module khác đều bị cấm (baseline tạm của `ContestService -> leaderboard.domain.*` đã được gỡ).
- `ModuleFolderStructureTest.modulesDoNotExecuteCrossSchemaSql` chặn mọi truy vấn SQL chéo schema trong `apps/server/modules/` (chỉ allowlist schema vận hành `platform`; baseline tạm đã được gỡ).

## 6. Dữ liệu, migration & an toàn

- 30 migration `V0001`–`V0030` trong `apps/server/app/src/main/resources/db/migration/` là **bất biến** với Flyway (`validate-on-migrate=true`, `out-of-order=false`); thay đổi schema phải thêm phiên bản mới theo quy trình Expand → Backfill → Verify → Contract. Trong đó `V0014` bổ sung Hồ sơ 52 (`certification_*`), `V0015` cho phép `active_revision_id` nullable ở `authoring`, `V0016` thêm partial composite index `idx_problems_published_pillar_sort`, và `V0017` thêm `tutor.learner_context_records` + `tutor.erasure_runs`.
- Khóa ngoại chỉ trong cùng schema (kiểm bằng integration test); không có ETL/dual-write MongoDB.
- `V0013` tạo role DB tối thiểu (`role_api_public`, `role_submission_rw`, `role_judging_rw`, `role_staff_ro`, `role_audit_rw`), thu hồi `submission.record_private_results` khỏi API công khai và `UPDATE/DELETE/TRUNCATE` khỏi `audit.events`.
- Seed nội dung đọc trực tiếp từ `content/problems` qua `ContentSeedService` (gọi `AuthoringApi` + `ProblemReadPort`, không chạm SQL `authoring.revisions`) và ghi dấu idempotency vào `platform.content_seed_runs`. `seedFromRepo` giữ advisory lock transaction-scoped `content:seed:<domainId>` để nhiều instance cùng boot không seed chồng nhau (LBUG-04); profile `dev | local` bật `codenavi.content-seed-on-startup` mặc định `true` còn production giữ `false`.
- `OutboxDispatcher` (`app/worker/OutboxDispatcher.kt`) tiêu thụ `submission.outbox_events` bằng `FOR UPDATE SKIP LOCKED` kèm idempotency trong `platform.processed_events`; `SecretStartupValidator` fail-closed ngoài profile `dev | test | local`.
- Không dùng session-level advisory lock; chỉ `pg_advisory_xact_lock` để tương thích PgBouncer transaction pooling.

## 7. Kiểm chứng

Từ thư mục apps/server (trỏ `JAVA_HOME` tới JDK 24, Gradle 8.14.3, bytecode JVM 21; integration test dùng Testcontainers `postgres:17-alpine`):

```powershell
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

Cổng tài liệu và topology từ gốc repo:

```powershell
node infra/scripts/gates/check-doc-links.mjs docs/backend/README.md docs/backend/module-layout.md
node infra/scripts/gates/boundaries.mjs
node --test tests/infra/folder-layout.test.mjs
```

## 8. Nợ kỹ thuật & giới hạn đã biết

- Cấu trúc lớp hiện có: 10 module đầy đủ `api/`, `service/`, `dto/`, `controller/`, `infrastructure/postgres/`; `learning` và `support` đã tách thành module Gradle riêng (chưa có `controller/`). `domain/` thuần có ở `audit`, `contest`, `game`, `judging`, `leaderboard`, `support`, `tutor`; `authoring`, `catalog`, `identity`, `learning`, `submission` chưa có gói `domain/` riêng. Bảng chi tiết ở [module-layout.md](module-layout.md).
- Các truy vấn SQL chéo schema cũ trong `game`, `judging`, `leaderboard` và `ContentSeedService.kt`, cũng như phụ thuộc `ContestService -> leaderboard.domain.*`, **đã được gỡ bỏ hoàn toàn** và bị chặn bởi ArchUnit + `ModuleFolderStructureTest`. `PostgresGameRepository.sweepAbandonedHolds` gọi `submissionApi.existsById` qua port công khai.
- Một số bảng migration chưa có luồng sử dụng đầy đủ: `identity.password_resets`, `identity.email_tokens`, `identity.external_identities`. (`platform.processed_events` đã được `OutboxDispatcher` dùng; bật scheduler bằng `codenavi.outbox.enabled=true`. `platform.rate_limits` là bucket dùng chung của `WriteRateLimitFilter` khi không có Redis limiter: `PostgresRateLimitBucket` chạy đúng một câu upsert/prune theo khóa chính `(bucket_key, window_start)`, dùng grant `role_api_public` sẵn có ở V0026 và fail open về guard in-memory; tắt bằng `codenavi.rate-limit.shared-bucket-enabled=false`.)
- Chưa có bằng chứng chạy HA Patroni/`pgBackRest`, trình duyệt thật hay CI từ tài liệu này; các tài liệu ADR 0015/0016/0018 nêu rõ phần `NOT_RUN`. Prototype Node `apps/api` vẫn là contract oracle cho tới khi cutover được chứng nhận.

# Danh mục module backend (`apps/server/modules`)

Index 12 module nghiệp vụ của modular monolith Spring Boot trên PostgreSQL 17 (**13 schema**, **17 migration Flyway `V0001`–`V0017`**, **46 bảng logic / 51 đối tượng vật lý tính cả 5 partition của `audit.events`**). Mỗi module sở hữu trọn một schema và chỉ lộ hợp đồng qua gói `api`; wiring nằm ở `app`, shared kernel nằm ở `platform`. Kiến trúc tổng thể: [docs/backend/README.md](../../../docs/backend/README.md); khuôn thư mục & phụ thuộc: [docs/backend/module-layout.md](../../../docs/backend/module-layout.md); tổng quan server: [apps/server/README.md](../README.md).

| Module | Schema | API interface | Repository | Controller / service hiện có | Trách nhiệm chính | Phụ thuộc Gradle |
|---|---|---|---|---|---|---|
| [audit](audit/README.md) | `audit` | `AuditPort` | `PostgresAuditRepository` | `AuditController`, `AuditService` | Hash-chain audit append-only; đọc admin lọc SQL đã lược metadata | `platform` |
| [authoring](authoring/README.md) | `authoring` | `AuthoringApi` | `PostgresAuthoringRepository` | `AuthoringController`, `AuthoringService` | Revision, import/preview/export, validate/publish (upsert catalog, `FOR UPDATE NOWAIT`), archive/restore, audit | `platform`, `audit`, `catalog` |
| [catalog](catalog/README.md) | `catalog` | `ProblemReadPort`, `PublicRevisionReadPort`, `CatalogSharedCachePort` | `PostgresCatalogRepository` | `CatalogController`, `CatalogService` | Catalog công khai (`BoundedSingleFlightCache`), revision bất biến, keyset pagination, bookmark, seed upsert | `platform` |
| [contest](contest/README.md) | `contest` | `ContestApi` | `PostgresContestRepository` | `ContestController`, `ContestService` | Contest (ẩn draft với non-manager), đăng ký, clarification, scoreboard/export qua `ContestStandingsPort` | `platform`, `audit`, `leaderboard` |
| [game](game/README.md) | `game` | `GameApi` | `PostgresGameRepository` | `GameController`, `GameService` | Map/profile/weekly, giữ chỗ lượt chạy, hint unlock, rebuild progression | `platform`, `catalog`, `identity`, `leaderboard`, `submission` |
| [identity](identity/README.md) | `identity` | `IdentityApi` | `PostgresIdentityRepository` | `AuthController`, `AuthService` | User, register/login, session cookie/bearer, OIDC state | `platform` |
| [judging](judging/README.md) | `judging` | `JudgingApi`, `CertificationApi` | `PostgresJudgingRepository`, `PostgresCertificationRepository` | `JudgingController`, `JudgingService` | Hàng đợi lease đơn chủ, heartbeat, finalize fencing, capabilities/operations, Hồ sơ 52 & attestation | `platform`, `submission` |
| [leaderboard](leaderboard/README.md) | `leaderboard` | `LeaderboardApi`, `ContestStandingsPort` | `PostgresLeaderboardRepository` | `LeaderboardController`, `LeaderboardService` | Standings contest theo `view_scope` và practice leaderboard qua read port | `platform`, `catalog`, `identity`, `submission` |
| `learning` | `learning` | `LearningApi` | `PostgresLearningRepository` | `LearningService` *(chưa có controller riêng)* | Draft mã nguồn & tùy chọn người học (`INSERT ... ON CONFLICT DO NOTHING` + `FOR UPDATE`) | `platform` |
| [submission](submission/README.md) | `submission` | `SubmissionApi` + các read port (`ContestRecordReadPort`, `LeaderboardRecordReadPort`, `GameRecordReadPort`, `SubmissionCountReadPort`, `SubmissionRuntimePolicy`) | `PostgresSubmissionRepository` | `SubmissionController`, `SubmissionService` | Admission idempotent, quota, lifecycle, cancel/rejudge, outbox, xóa S5 | `platform`, `catalog` |
| `support` | `support` | `SupportApi` | `PostgresSupportRepository` | `SupportController`, `SupportService` | Phiếu hỗ trợ (`TicketSummaryPolicy` cắt theo Unicode code point, `TicketStatusPolicy` chuyển trạng thái) | `platform` |
| [tutor](tutor/README.md) | `tutor` | `TutorApi`, `TutorPolicyContextProvider`, `TutorErasureTombstonePort` | `PostgresTutorRepository` | `TutorController`, `TutorService` | Truy hồi từ vựng tiếng Việt, tombstone, sổ ngân sách, PDP 6 chiều (`TutorContextPolicy`), xóa mức trường (`V0017`) | `platform` |

## Quy tắc sở hữu & ranh giới

- **Một schema, một chủ:** chỉ module sở hữu được ghi/đọc SQL trực tiếp schema của mình; không có khóa ngoại xuyên schema (đã kiểm bằng test Flyway). Mọi đọc/ghi chéo module phải đi qua interface trong gói `api` của module đích (`ProblemReadPort`, `SubmissionApi`, `ContestRecordReadPort`, `LeaderboardRecordReadPort`, `GameRecordReadPort`, `SubmissionCountReadPort`, `ContestStandingsPort`, `IdentityApi`, `AuditPort`, `JudgingApi`, `CertificationApi`, `LeaderboardApi`, ...), không chạm `infrastructure`, `repository`, `service`, `controller`, `domain` hay `dto` của module khác — `ArchitectureBoundaryTest.kt` và `ModuleFolderStructureTest.kt` (không còn baseline tạm) chặn mọi vi phạm.
- **Hướng phụ thuộc:** `app` → `modules:*` → `platform`; trong module: `controller` → `service` → `api` ← `infrastructure/postgres`. `domain` thuần, cấm Spring/SQL/JDBC/servlet; cấm JPA/Hibernate/MongoDB trên toàn bộ classpath.
- **Shared kernel `platform`:** kiểu lỗi `DomainError`, `Principal`, `UuidV7`, `CryptoDigest`, `CanonicalJson`, `VietnamTime`, envelope lỗi HTTP, `RequestIdFilter`, `AdvisoryLocks`, `PgErrors`. Không chứa nghiệp vụ hay trạng thái của module nào.
- **Wiring duy nhất ở `app`:** `AppConfiguration.kt`, `LearningSupportConfiguration.kt`, `OutboxConfiguration.kt`, `ReadWriteDataSourceConfig.kt`, `CatalogCacheInvalidationBus.kt`, `DomainEventListeners.kt`, `PublicRevisionReadAdapter.kt`, `SecretStartupValidator.kt`, `SecurityConfig.kt`, `WriteRateLimitFilter.kt`, `ContentSeedService.kt`, `LocalJudgeSeedConfiguration.kt`, `InternalJudgingWorkerController.kt`, `InternalCertificationController.kt`, `JobV1WireCodec.kt`, `JudgingRequeueScheduler.kt`, `LocalJudgeWorkflow.kt`, `OutboxDispatcher.kt`.

## Trạng thái ranh giới & hạng mục còn mở

- **Đã xử lý hoàn toàn:**
  - Toàn bộ truy vấn SQL chéo schema trong `apps/server/modules/` và `ContentSeedService.kt` đã được loại bỏ (kiểm chứng tự động bởi `ModuleFolderStructureTest.modulesDoNotExecuteCrossSchemaSql`, baseline tạm đã gỡ).
  - `ContestService` đã rời khỏi `leaderboard.domain.*` sang `leaderboard.api.ContestStandingsPort` (baseline tạm trong `ArchitectureBoundaryTest` đã gỡ).
  - `learning` và `support` đã được tách thành module Gradle riêng (`:modules:learning`, `:modules:support`); facade `@Deprecated` `app/support/LearningAndSupportService.kt` đã được gỡ bỏ sau khi không còn caller, và `support` đã mở `SupportController` REST.
  - `OutboxDispatcher` (`app/worker/OutboxDispatcher.kt`) xử lý `submission.outbox_events` bằng `FOR UPDATE SKIP LOCKED`, chống lặp qua `platform.processed_events` và giao event cho `ApplicationOutboxEventConsumer` (`platform-event-router-v1`).
- **Còn mở / ghi chú:**
  - `PostgresSubmissionRepository.eraseUserPayloads` ghi `platform.erasure_tombstones` trong cùng transaction xóa; `platform` là schema vận hành dùng chung nên nằm trong allowlist.
  - `PostgresGameRepository.sweepAbandonedHolds` gọi `submissionApi.existsById` qua port `api` công khai (không có SQL chéo schema).
  - Một số bảng migration chưa có luồng nghiệp vụ đầy đủ: `identity.password_resets`, `identity.email_tokens`, `identity.external_identities`, `platform.rate_limits`.
  - `authoring`, `catalog`, `identity`, `learning`, `submission` chưa có gói `domain/` riêng — logic kiểm tra nằm trong `service/`, `api/` hoặc `platform` tùy module.
  - `learning` chưa có `controller/` riêng; `learning` và `support` chưa có `README.md` riêng.

## Kiểm chứng

Từ thư mục `apps/server` (trỏ `JAVA_HOME` tới JDK 24):

```powershell
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

Chi tiết từng tầng test xem [apps/server/README.md](../README.md) và [docs/backend/module-layout.md](../../../docs/backend/module-layout.md); quyết định biên ở [ADR 0009](../../../docs/adr/0009-modular-monolith-service-boundaries.md) và [ADR 0015](../../../docs/adr/0015-spring-pure-postgresql-modular-monolith.md).

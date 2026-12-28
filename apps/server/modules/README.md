# Danh mục module backend (`apps/server/modules`)

Index 10 module nghiệp vụ của modular monolith Spring Boot trên PostgreSQL 17. Mỗi module sở hữu trọn một schema và chỉ lộ hợp đồng qua gói `api`; wiring nằm ở `app`, shared kernel nằm ở `platform`. Kiến trúc tổng thể: [docs/backend/README.md](../../../docs/backend/README.md); khuôn thư mục & phụ thuộc: [docs/backend/module-layout.md](../../../docs/backend/module-layout.md); tổng quan server: [apps/server/README.md](../README.md).

| Module | Schema | API interface | Repository | Controller / service hiện có | Trách nhiệm chính | Phụ thuộc Gradle |
|---|---|---|---|---|---|---|
| [audit](audit/README.md) | `audit` | `AuditPort` | `PostgresAuditRepository` | `AuditController`, `AuditService` | Hash-chain audit append-only; đọc admin đã lược metadata | `platform` |
| [authoring](authoring/README.md) | `authoring` | `AuthoringApi` | `PostgresAuthoringRepository` | `AuthoringController`, `AuthoringService` | Revision, import/preview/export, validate/publish/archive/restore, audit | `platform`, `audit` |
| [catalog](catalog/README.md) | `catalog` | `ProblemReadPort` | `PostgresCatalogRepository` | `CatalogController`, `CatalogService` | Catalog công khai, keyset pagination, bookmark, seed upsert | `platform` |
| [contest](contest/README.md) | `contest` | `ContestApi` | `PostgresContestRepository` | `ContestController`, `ContestService` | Contest, đăng ký, clarification, scoreboard/export, policy cửa sổ thi | `platform`, `audit`, `leaderboard` |
| [game](game/README.md) | `game` | `GameApi` | `PostgresGameRepository` | `GameController`, `GameService` | Map/profile/weekly, giữ chỗ lượt chạy, hint unlock, rebuild progression | `platform`, `catalog`, `submission` |
| [identity](identity/README.md) | `identity` | `IdentityApi` | `PostgresIdentityRepository` | `AuthController`, `AuthService` | User, register/login, session cookie/bearer, OIDC state | `platform` |
| [judging](judging/README.md) | `judging` | `JudgingApi` | `PostgresJudgingRepository` | `JudgingController`, `JudgingService` | Hàng đợi lease đơn chủ, heartbeat, finalize fencing, capabilities/operations | `platform`, `submission` |
| [leaderboard](leaderboard/README.md) | `leaderboard` | `LeaderboardApi` | `PostgresLeaderboardRepository` | `LeaderboardController`, `LeaderboardService` | Standings contest theo `view_scope` và practice leaderboard | `platform` |
| [submission](submission/README.md) | `submission` | `SubmissionApi` | `PostgresSubmissionRepository` | `SubmissionController`, `SubmissionService` | Admission idempotent, quota, lifecycle, cancel/rejudge, outbox, xóa S5 | `platform`, `catalog` |
| [tutor](tutor/README.md) | `tutor` | `TutorApi` | `PostgresTutorRepository` | `TutorController`, `TutorService` | Truy hồi từ vựng tiếng Việt, tombstone, sổ ngân sách; capability/search nền | `platform` |

Ghi chú trạng thái: bảng trên phản ánh cây mã tại thời điểm biên soạn (các module đang được bổ sung đồng thời controller/service/DTO); hãy đối chiếu thư mục `src/main/kotlin` khi cần danh sách chính xác tuyệt đối.

## Quy tắc sở hữu & ranh giới

- **Một schema, một chủ:** chỉ module sở hữu được ghi schema của mình; không có khóa ngoại xuyên schema (đã kiểm bằng test Flyway). Đọc/ghi chéo module phải qua interface trong gói `api` của module đích (`ProblemReadPort`, `SubmissionApi`, `AuditPort`, `JudgingApi`, `LeaderboardApi`, ...), không gọi `infrastructure`, `service`, `controller` hay repository của module khác — `ArchitectureBoundaryTest.kt` (ArchUnit) chặn vi phạm.
- **Hướng phụ thuộc:** `app` → `modules:*` → `platform`; trong module: `controller` → `service` → `api` ← `infrastructure/postgres`. `domain` thuần, cấm Spring/SQL/JDBC/servlet; cấm JPA/Hibernate/MongoDB trên toàn bộ classpath.
- **Shared kernel `platform`:** kiểu lỗi `DomainError`, `Principal`, `UuidV7`, `CryptoDigest`, `CanonicalJson`, `VietnamTime`, envelope lỗi HTTP, `RequestIdFilter`, `AdvisoryLocks`, `PgErrors`. Không chứa nghiệp vụ hay trạng thái của module nào.
- **Wiring duy nhất ở `app`:** `AppConfiguration.kt` tạo bean repository cho từng interface; `SecurityConfig.kt` dùng `IdentityApi`; `ContentSeedService.kt` gọi `AuthoringApi` + `ProblemReadPort`; `InternalJudgingWorkerController.kt` gọi `JudgingApi`. Không có module nào tự scan hoặc khởi tạo repository module khác.

## Nợ ranh giới đã biết (không phải hợp đồng đích)

- Repository `game`, `judging`, `leaderboard` còn đọc trực tiếp bằng SQL các bảng ngoài schema sở hữu: `submission.records` (cả ba), `identity.users`/`leaderboard.user_profiles` (game, leaderboard), `catalog.problems` (leaderboard). Đích ADR 0015 là đưa các truy vấn này qua read port hẹp trong `api` của module sở hữu.
- `PostgresSubmissionRepository.eraseUserPayloads` ghi `platform.erasure_tombstones` trong cùng transaction xóa; đây là bảng vận hành dùng chung của schema `platform`, không phải schema nghiệp vụ của module khác.
- Schema `learning`/`support` được xử lý bởi `app/support/LearningAndSupportService.kt` (chưa có module Gradle riêng); việc tách module là hạng mục mở theo ADR 0015.
- Vài bảng đã có trong migration nhưng chưa có luồng sử dụng tại thời điểm biên soạn: `identity.password_resets`, `identity.email_tokens`, `identity.external_identities`, `platform.rate_limits`, `platform.processed_events`.
- `authoring`, `catalog`, `identity`, `submission` chưa có gói `domain/` riêng — logic kiểm tra nằm trong `service/`, `api/` hoặc `platform` tuỳ module.

## Kiểm chứng

Từ thư mục apps/server (trỏ `JAVA_HOME` tới JDK 24):

```powershell
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

Chi tiết từng tầng test xem [apps/server/README.md](../README.md) và [docs/backend/module-layout.md](../../../docs/backend/module-layout.md); quyết định biên ở [ADR 0009](../../../docs/adr/0009-modular-monolith-service-boundaries.md) và [ADR 0015](../../../docs/adr/0015-spring-pure-postgresql-modular-monolith.md).

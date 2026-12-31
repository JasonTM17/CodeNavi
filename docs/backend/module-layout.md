# Khuôn thư mục module & phụ thuộc (apps/server)

Hợp đồng tổ chức mã nguồn cho backend Spring Boot: một module nghiệp vụ = một schema PostgreSQL = một đơn vị Gradle, giao tiếp chéo chỉ qua gói `api`. Tổng quan kiến trúc ở [README.md](README.md); quy tắc gốc ở [ADR 0009](../adr/0009-modular-monolith-service-boundaries.md) và [ADR 0015](../adr/0015-spring-pure-postgresql-modular-monolith.md).

## 1. Cây dự án

```text
apps/server/
  settings.gradle.kts              # platform, 12 modules, app, architecture-tests, contract-tests
  build.gradle.kts                 # Kotlin 2.1.21, Spring Boot 3.4.5, JVM 21, ArchUnit 1.4.0
  gradle.properties / gradlew(.bat) / gradle/wrapper  # Gradle 8.14.3
  platform/                        # shared kernel: domain, http, postgres (không nghiệp vụ)
  modules/
    audit/ authoring/ catalog/ contest/ game/ identity/
    judging/ leaderboard/ learning/ submission/ support/ tutor/
      build.gradle.kts             # api(project(":platform")) + phụ thuộc module khai báo rõ (implementation)
      src/main/kotlin/vn/codenavi/<module>/
        api/                       # interface công khai + command/view/event dùng chéo
        domain/                    # policy thuần (không Spring/SQL/JDBC/servlet)
        service/                   # use case điều phối (khi cần)
        dto/                       # HTTP request/response DTO
        controller/                # REST adapter Spring MVC (mọi module nghiệp vụ, gồm learning)
        infrastructure/postgres/   # repository JDBC (JdbcClient) cài đặt interface api
      src/test/kotlin/vn/codenavi/<module>/   # unit test policy/repository
  app/
    src/main/kotlin/vn/codenavi/app/
      CodeNaviServerApplication.kt
      config/                      # AppConfiguration, CatalogCacheInvalidationBus, DomainEventListeners, LearningSupportConfiguration, OutboxConfiguration, PostgresRateLimitBucket, PublicRevisionReadAdapter, ReadWriteDataSourceConfig, SecretStartupValidator, SecurityConfig, SharedRateLimitBucket, WriteRateLimitFilter
      seed/                        # ContentSeedService, LocalJudgeSeedConfiguration
      system/                      # GlobalExceptionHandler, SystemController
      worker/                      # InternalCertificationController, InternalJudgingWorkerController, JobV1WireCodec, JudgingRequeueScheduler, LocalJudgeWorkflow, OutboxDispatcher
    src/main/resources/
      application.yml              # datasource, Flyway, Actuator, compression; profile dev|test|local tách riêng, dev|local bật content-seed-on-startup
      db/migration/V0001..V0030    # 30 migration Flyway bất biến
    src/integrationTest/kotlin/vn/codenavi/integration/  # Testcontainers postgres:17-alpine
  architecture-tests/              # ArchUnit: biên module/layer, cấm JPA/Hibernate/Mongo
  contract-tests/                  # WebMvcTest + MockMvc, fixture digest parity
  docker/                          # compose PostgreSQL 17 + pgbouncer.ini mẫu
```

## 2. Khuôn lớp trong một module

| Lớp | Trách nhiệm | Được phép phụ thuộc | Cấm |
|---|---|---|---|
| `api/` | Interface công khai (port) + command/view/event dùng chéo module | JDK, `platform.domain` | Spring web, SQL, repository, service |
| `domain/` | Policy/bất biến thuần, hàm xác định | JDK, `platform.domain` | Spring, `java.sql`, `javax.sql`, jOOQ, servlet |
| `service/` | Use case điều phối nhiều bước, cache/transaction ở mức ứng dụng | `api/`, `domain/` | SQL trực tiếp, phụ thuộc web |
| `dto/` | DTO HTTP request/response | `platform`, `api` | Repository/infrastructure |
| `controller/` | REST adapter, đọc `Principal`, ánh xạ HTTP status | `api/`, `service/`, `dto/` | `infrastructure/`, `repository/`, JDBC |
| `infrastructure/postgres/` | Cài đặt `api` port bằng `JdbcClient`, SQL tường minh, transaction, advisory lock | `api/`, `platform.postgres`, Spring JDBC/TX | Gọi controller/service module khác |

Không bắt buộc module nào cũng có đủ 6 thư mục ngay từ đầu; thư mục chỉ xuất hiện khi có mã thật. Khi thêm lớp mới phải giữ đúng chiều phụ thuộc và cập nhật README module.

## 3. Trạng thái lớp hiện có (tại thời điểm biên soạn)

| Module | api | domain | service | dto | controller | infrastructure/postgres |
|---|---|---|---|---|---|---|
| audit | có | có | có | có | có | có |
| authoring | có | — | có | có | có | có |
| catalog | có | — | có | có | có | có |
| contest | có | có | có | có | có | có |
| game | có | có | có | có | có | có |
| identity | có | — | có | có | có | có |
| judging | có | có | có | có | có | có |
| leaderboard | có | có | có | có | có | có |
| learning | có | — | có | có | — | có |
| submission | có | — | có | có | có | có |
| support | có | có | có | có | có | có |
| tutor | có | có | có | có | có | có |

Ngoài module: `app/` chứa wiring (`OutboxConfiguration` đăng ký `ApplicationOutboxEventConsumer`), sự kiện/cache, bảo mật, seed, system, worker bridge và outbox dispatcher; `platform/` chứa shared kernel.

## 4. Hướng phụ thuộc

```mermaid
flowchart LR
    APP["app (wiring, security, seed, worker bridge)"] --> CTL["controller"]
    APP --> SVC["service"]
    APP --> API["module api (port)"]
    CTL --> SVC
    CTL --> API
    SVC --> API
    INFRA["infrastructure/postgres"] -->|"implements"| API
    INFRA --> PLAT["platform (shared kernel)"]
    API --> PLAT
    SVC --> DOM["domain (pure)"]
    CTL --> DOM
    OTHER["module khác"] -->|"chỉ gọi api"| API
    APP --> PLAT
```

- Gradle dùng `java-library` visibility: `api(project(":platform"))` cho mọi module; phụ thuộc chéo giữa module dùng `implementation(...)` ở mức tối thiểu (`authoring → audit, catalog`; `contest → audit, leaderboard`; `game → catalog, identity, leaderboard, submission`; `judging → submission`; `leaderboard → catalog, identity, submission`; `submission → catalog`; `app → tất cả`). Toàn bộ truy vấn SQL chéo schema cũ trong `modules/` và `ContentSeedService.kt` đã được loại bỏ.
- `architecture-tests` (`ArchitectureBoundaryTest.kt` và `ModuleFolderStructureTest.kt`, không còn baseline tạm) chặn: `domain` dùng Spring/SQL/JDBC/jOOQ/servlet; `controller` chạm `infrastructure`/`repository`; JPA/Hibernate/MongoDB xuất hiện trên classpath; vòng lặp giữa các package gốc `vn.codenavi.<module>`; class ngoài module gọi `infrastructure`/`repository`/`service`/`controller`/`domain`/`dto` của module khác (chỉ riêng `app` được wiring); và truy vấn SQL chéo schema ngoài `platform`.
- Không có giao tiếp đồng bộ trực tiếp giữa controller hai module; tích hợp chéo đi qua port trong `api` do `app` tiêm bean. Sự kiện bất đồng bộ dùng transactional outbox (`submission.outbox_events`) do `OutboxDispatcher` tiêu thụ và ghi idempotent vào `platform.processed_events`.

## 5. Hợp đồng database & migration

- 13 schema (`identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`, `tutor`, `platform`) và **48 bảng logic (53 đối tượng `CREATE TABLE` vật lý tính cả 5 partition của `audit.events`)** tạo bởi **30 migration `V0001`–`V0030`**; khóa ngoại chỉ trong một schema.
- Migration bất biến: không sửa file đã phát hành; thay đổi mới thêm `V0031__...sql`. Flyway chạy `validate-on-migrate=true`, `out-of-order=false`, `locations=classpath:db/migration`.
- Không dùng JPA/Hibernate/`ddl-auto`; không có trigger tự sinh schema ngoài Flyway. SQL tường minh trong repository; transaction qua `@Transactional` của Spring, khóa advisory chỉ `pg_advisory_xact_lock`.
- Quyền DB theo V0013: `record_private_results` bị `REVOKE` khỏi role công khai, `audit.events` bị thu hồi `UPDATE/DELETE/TRUNCATE`.

## 6. Tầng kiểm thử

| Tầng | Vị trí | Công cụ / phạm vi | Lệnh (từ apps/server) |
|---|---|---|---|
| Unit module | `modules/*/src/test/kotlin` | JUnit 5 + AssertJ cho domain/repository thuần | `.\gradlew.bat test` |
| Architecture | `architecture-tests/` | ArchUnit 1.4.0 + negative fixture | `.\gradlew.bat :architecture-tests:test` |
| Contract | `contract-tests/` | `@WebMvcTest` + MockMvc, security/CSRF, fixture digest parity | `.\gradlew.bat :contract-tests:test` |
| Integration | `app/src/integrationTest/` | Testcontainers `postgres:17-alpine --data-checksums`, Flyway thật, bất biến OJ/lease/game/contest/worker | `.\gradlew.bat :app:integrationTest` |
| Package | `app/` | `bootJar` Spring Boot | `.\gradlew.bat :app:bootJar` |

Kiểm chứng đầy đủ một lượt: `.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar` (cần `JAVA_HOME` trỏ JDK 24; Gradle wrapper 8.14.3 biên dịch bytecode JVM 21). Không chạm PostgreSQL host thật, không đọc/ghi file cấu hình bí mật của máy; giá trị kết nối truyền qua biến môi trường khi chạy thật.

## 7. Checklist khi thêm module hoặc lớp mới

1. Thêm `"modules:<name>"` vào `settings.gradle.kts`, `build.gradle.kts` với `api(project(":platform"))` và dependency tối thiểu.
2. Tạo `api/` port + command/view; `infrastructure/postgres/` cài đặt port; chỉ thêm `service/`, `dto/`, `controller/` khi có use case HTTP thật.
3. Ghi rõ schema/bảng sở hữu vào README module và bảng index `modules/README.md`; cập nhật bảng trạng thái lớp trong tài liệu này.
4. Thêm migration Flyway mới thay vì sửa migration cũ; giữ khóa ngoại nội schema.
5. Bổ sung test unit cho policy/domain, đăng ký bean trong `app/config/AppConfiguration.kt`, và chạy đủ 4 tầng test.

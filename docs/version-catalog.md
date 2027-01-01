# Danh mục phiên bản khóa đề xuất (Phase 09 — bước 4)

- **Ngày đo và tra cứu:** `2026-12-27` (UTC, Windows 11 Pro x86_64).
- **Phạm vi kiểm chứng:** mọi build Gradle/Maven/Go/Docker/Python probe chạy trong thư mục tạm ngoài repo (`C:\Users\Admin\AppData\Local\Temp\opencode\version-probe-361332`) với `GRADLE_USER_HOME` riêng (`...\version-probe-361332\gradle-home`), không chạy wrapper trong thư mục server đang được phiên khác build, không sửa file repo hiện có, không đọc/ghi `.env*`, không chạm cổng `8888`, không wipe cache dùng chung `D:\gradle-home-fresh`, không cài đặt thêm platform Android vào `D:\Android\Sdk`.
- **Phát hiện trạng thái CI sạch (trung thực):** điều kiện chốt cuối của plan bước 4 là **“sau khi dựng thử trên CI sạch”**. Báo cáo này đã dựng thử thật trên máy hiện tại và registry thật, nhưng **CI runner sạch của GitHub (Linux ephemeral) chưa chạy** → mọi mục có trạng thái build cục bộ đều kèm nợ xác minh `NOT_RUN_CI` trên CI sạch trước khi chốt wrapper cuối cùng vào Phase 10–16.

Bản máy đọc: phase-09-version-catalog.json (bản ghi phiên cook — không commit lên git theo quy ước `plans/`) · Nhật ký lệnh & exit code: phase09-versions.log (bản ghi phiên cook — không commit lên git theo quy ước `plans/`) · Tóm tắt điều phối: phase-09-versions-report.md (bản ghi phiên cook — không commit lên git theo quy ước `plans/`) · Kiến trúc DB/HA liên quan: postgresql-backend-architecture.md (bản ghi phiên cook — không commit lên git theo quy ước `plans/`).

## 1. Quy ước trạng thái bằng chứng

| Trạng thái | Nghĩa chính xác |
|---|---|
| `VERIFIED_LOCAL_BUILD` | Đã resolve dependency bằng Gradle thật (hoặc chạy binary/container/test thật) trên máy này trong thư mục cô lập; có exit code `0` và/hoặc test pass. Không tự động suy ra CI Linux sạch. |
| `VERIFIED_METADATA` | Đã tải metadata chính thức (HTTP `200`), POM/BOM, digest registry, chữ ký SHA-256 hoặc trang chính sách hãng, đối chiếu chéo; chưa chạy workload HA/C biên dịch tương ứng. |
| `NOT_RUN_CI` | Phần **CI sạch GitHub Actions (Linux runner mới, chưa cache)** chưa chạy — bắt buộc làm trước khi đóng Phase 09 đúng nghĩa chữ “CI sạch”. |
| `NOT_RUN` | Chạy chưa thực hiện ở phạm vi probe này (failover Patroni 3 node Linux, biên dịch C PgBouncer, kiểm kê máy thật trong lớp học, Play Console % thiết bị). |

## 2. Bảng phiên bản khóa đề xuất (master lock table)

> Quy tắc bắt buộc của bảng: phiên bản khóa dưới đây đã loại các nhánh hết hạn hỗ trợ OSS. Spring Boot server và Android dùng **Gradle Wrapper riêng** nên tách Kotlin `2.4.21` (Spring) và KGP built-in `2.2.10` (Android) — không trộn chung vào một key `kotlin` duy nhất.

| Thành phần | Phiên bản khóa đề xuất | Bằng chứng resolve/build thật (lệnh + exit code) | Nguồn chính thức & ngày tra | Tương thích / bẫy cần tránh | Trạng thái |
|---|---|---|---|---|---|
| JDK server & Spring Gradle daemon | **Java `25.0.2` LTS** (Azul Zulu `zulu-25`); chấp nhận cục bộ thêm JDK `24.0.2` | `JAVA_HOME=C:\Program Files\Zulu\zulu-25` + `gradle-9.9.4 clean verifyAlignment test bootJar` → **exit 0** (5/5 test pass). Lặp lại với `JAVA_HOME=C:\Program Files\Java\jdk-24` (`24.0.2`, non-LTS) → **exit 0** (5/5 pass) | `https://docs.spring.io/spring-boot/4.2/system-requirements.html` (HTTP 200, 2026-12-27: Java `17–27`); `https://endoflife.date/api/spring-boot.json` (HTTP 200: Boot 4.2 hỗ trợ Java `17 - 27`, tra 2026-12-27) | JDK mặc định trên `PATH` máy này là `26.0.1` (Oracle non-LTS, `C:\Program Files\Java\jdk-26.0.1`) trong khi `JAVA_HOME` env trỏ tới `jdk-24`. Phải set `JAVA_HOME` rõ ràng (CI toolchain hoặc `gradle-daemon-jvm.properties`) chứ không dựa vào `java` trên `PATH`. Tránh JDK non-LTS cho lock dài hạn | `VERIFIED_LOCAL_BUILD` (JDK 24 & 25); CI sạch: `NOT_RUN_CI` |
| Gradle Wrapper (Spring server) | **Gradle `9.9.4`** (`-bin`) | Chạy trực tiếp dist `9.9.4` (`--version` exit 0) với `GRADLE_USER_HOME` cô lập; `clean verifyAlignment test bootJar` trên JDK 24 & 25 **exit 0**. Gradle Initializr cho Boot 4.2.1 cũng xuất wrapper `gradle-9.9.4-bin.zip` | `https://services.gradle.org/versions/current` (HTTP 200: `9.9.4`, checksum sha256); `https://services.gradle.org/distributions/gradle-9.9.4-bin.zip.sha256` (HTTP 200, 2026-12-27) | Phải ghim `distributionSha256Sum` + `wrapperJar` SHA-256 (xem §8). Boot 4.2 yêu cầu Gradle `8.14+` hoặc `9.x` — tránh Gradle `< 8.14` | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Spring Boot (Spring Framework / Spring Security) | **Spring Boot `4.2.1`** (Spring Framework `7.1.1`, Spring Security `7.2.1`, Tomcat `11.0.30`, HikariCP `7.1.0`, Spring Data JDBC `4.2.1`, JUnit Jupiter `6.1.3`) | Temp project resolve `compileClasspath`/`runtimeClasspath`/`testRuntimeClasspath` exit 0; `test` + `bootJar` exit 0 trên JDK 24 & 25. Inject thật `DSLContext`, `JdbcTemplate`, `tools.jackson.databind.json.JsonMapper` và context Security filter chain | `https://repo.maven.apache.org/maven2/org/springframework/boot/spring-boot/maven-metadata.xml` (HTTP 200, lastUpdated `20261217154135`); `spring-boot-dependencies-4.2.1.pom` (HTTP 200); Initializr `start.spring.io/starter.zip` Boot `4.2.1` (HTTP 200, tra 2026-12-27) | **Không chọn `3.5.16`** (OSS EOL `2026-06-30` — đã hết hạn OSS, BOM mặc định Kotlin `1.9.25` và Jackson 2) và **không chọn `4.0.11`** (OSS EOL `2026-12-31`, còn 4 ngày). Boot 4 tách module và đổi tên starter (xem §3) | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Kotlin / KGP + plugin Spring (server) | **Kotlin / KGP `2.4.21`** + `kotlin("plugin.spring")` `2.4.21` (stdlib resolve `2.4.21`, coroutines BOM `1.11.0`) | Gradle plugins `kotlin("jvm") version "2.4.21"`, `kotlin("plugin.spring") version "2.4.21"`; `kotlin-stdlib` resolve `2.4.21` (SHA-256 `bd825021…88a3`); `compileKotlin` & `test` exit 0 | `kotlin-gradle-plugin/maven-metadata.xml` (HTTP 200, GA mới nhất `2.5.0`, có `2.4.21`); `spring-boot-dependencies-4.2.1.pom` (`<kotlin.version>2.4.21</kotlin.version>`); docs Kotlin Boot 4.2 (HTTP 200, 2026-12-27) | Trùng đúng `kotlin.version` do Boot 4.2.1 BOM quản lý → tránh conflict. Thêm `-Xjsr305=strict` và `-Xannotation-default-target=param-property` (khuyến nghị chính thức trong tài liệu Kotlin của Boot 4.2). `kotlin-reflect` cần khai báo cho Kotlin data class/Spring; plugin `kotlin-spring` để mở class `final` cho proxy | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Plugin quản lý version Gradle | **`io.spring.dependency-management` `1.1.7`** (hoặc `platform(...)` BOM `4.2.1` trực tiếp) | Build đầu tiên chỉ có plugin `org.springframework.boot` không `dependency-management`/`platform()` bị lỗi `Could not find ...:` (version rỗng); sau khi thêm plugin `1.1.7` (theo Initializr) resolve và test **exit 0** | `https://start.spring.io/starter.zip` cho Boot 4.2.1 Kotlin (HTTP 200, 2026-12-27) khai báo `io.spring.dependency-management` `1.1.7` | Chỉ áp `id("org.springframework.boot")` **không** tự động import dependency versions cho `dependencies {}` nếu thiếu BOM/`dependency-management` | `VERIFIED_LOCAL_BUILD` |
| Jackson 3 + Kotlin module (Boot 4.2.1 mặc định) | **`tools.jackson.core:jackson-databind` `3.1.9`** + **`tools.jackson.module:jackson-module-kotlin` `3.1.9`**; `jackson-annotations` dùng chung `com.fasterxml.jackson.core:jackson-annotations` `2.21` | Inject `tools.jackson.databind.json.JsonMapper` trong `@SpringBootTest`; test HTTP `GET /probe/page` trả `{"nextCursor":null,"user":null,"reviewNote":null}` → **exit 0**, 5/5 pass | `spring-boot-dependencies-4.2.1.pom` (`jackson-bom.version` = `3.1.9`, kèm `jackson-2-bom.version` = `2.21.9`); `spring-boot-jackson-4.2.1.pom`; metadata `tools/jackson/module/jackson-module-kotlin/3.1.9` (HTTP 200, 2026-12-27) | **Jackson 3 đổi groupId và package** sang `tools.jackson.*` (không phải `com.fasterxml.jackson.databind.*`), riêng annotation `@JsonInclude` vẫn ở `com.fasterxml.jackson.annotation`! `spring-boot-starter-jackson` **không** kéo `jackson-module-kotlin` mặc định — Initializr thêm tay. Chi tiết bẫy Phase 22 ở §4 | `VERIFIED_LOCAL_BUILD` |
| Spring Data JDBC + jOOQ runtime (không JPA) | Spring Data JDBC **`4.2.1`**; jOOQ khuyến nghị cho PG 17 OSS: **`3.20.21`** (hoặc giữ mặc định BOM `3.21.10` kèm cảnh báo dưới); `nu.studer.jooq` plugin **`10.2.1`** | Cả hai nhánh jOOQ đều test thật: (a) BOM mặc định `3.21.10` trên JDK 24 & 25 → `clean verifyAlignment test bootJar` **exit 0**; (b) override `3.20.21` + plugin `10.2.1` (`jooq { version.set("3.20.21") }`) trên JDK 25 → **exit 0** (5/5 pass, codegen sinh `ProbeCatalog.kt` từ PG 17.12 thật) | `https://www.jooq.org/download/support-matrix` (HTTP 200, 2026-12-27: OSS `3.20` min PostgreSQL = **17**; OSS `3.21` min PostgreSQL = **18**); `nu.studer.jooq` plugin portal metadata (HTTP 200, bản mới nhất `10.2.1`); `spring-boot-dependencies-4.2.1.pom` | Bẫy kép: (1) `nu.studer.jooq` `10.2.1` khai báo sẵn codegen **`3.20.11`** nếu quên set `jooq.version` → lệch runtime; (2) jOOQ OSS `3.21.10` trên PG 17.12 in `WARNING Version mismatch ... older than what dialect SQLDialect.POSTGRES supports`. Chi tiết ở §7 | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Flyway | **Flyway `12.11.0`** cho cả `flyway-core` và `flyway-database-postgresql`, qua `spring-boot-starter-flyway` | `verifyAlignment` kiểm tra `flyway-core` = `flyway-database-postgresql` = `12.11.0` (exit 0); `Flyway.migrate()` chạy trên PostgreSQL 17.12 thật (cả container Docker lẫn Testcontainers) `migrationsExecuted=1, success=true`; Spring `flywayInitializer` pass → **exit 0** | `flyway-core/maven-metadata.xml` (HTTP 200, 2026-12-27); `spring-boot-dependencies-4.2.1.pom` (`flyway.version` = `12.11.0`); POM `12.11.0` HTTP 200 | Flyway 10+ tách module CSDL: thiếu `flyway-database-postgresql` sẽ fail trên Postgres; version hai artifact **phải bằng nhau**. Bẫy Boot 4: chỉ thêm `flyway-core` tay **không kéo** module auto-config `spring-boot-flyway` — phải dùng `spring-boot-starter-flyway` (xem §7) | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Testcontainers (JUnit 5 + PostgreSQL) | **Testcontainers `2.0.5`** — tọa độ mới `org.testcontainers:testcontainers-postgresql` và `org.testcontainers:testcontainers-junit-jupiter` | JUnit `PostgreSQLContainer("postgres:17")` + `@Test` chạy thật (exit 0 trong task `test`), tự kéo container, migrate Flyway `12.11.0` (`success=true`), dừng container `pg.stop()`; Ryuk dọn sạch | `testcontainers-bom-2.0.5.pom` (HTTP 200, 2026-12-27); `spring-boot-dependencies-4.2.1.pom` (`testcontainers.version` = `2.0.5`); `postgresql/maven-metadata.xml` cũ dừng ở `1.21.4` | **Testcontainers 2.0 đổi tên artifact và package**: `org.testcontainers:postgresql` / `junit-jupiter` chỉ còn nhánh `1.21.x` (kéo theo `jackson-annotations:2.10.3` cũ nếu lẫn 1.21). Package container mới là `org.testcontainers.postgresql.PostgreSQLContainer` (bridge deprecated cũ vẫn nằm trong jar). Thêm `org.springframework.boot:spring-boot-testcontainers` (`4.2.1`, đã resolve) nếu dùng `@ServiceConnection` | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| JDBC PostgreSQL driver | **`org.postgresql:postgresql` `42.7.15`** | Resolve từ Boot BOM `42.7.15` (SHA-256 `9776fca6…8881`), kết nối thật vào PG 17.12 trong test Spring & Testcontainers → exit 0 | `postgresql/maven-metadata.xml` (HTTP 200, bản GA mới nhất `42.7.15`); `spring-boot-dependencies-4.2.1.pom` | Khi đi qua PgBouncer `pool_mode=transaction`, giữ quy ước kiến trúc đã ghi: JDBC URL thêm `prepareThreshold=0` (tránh lỗi prepared statement cache chéo transaction trên PgBouncer). Phân quyền Flyway dùng role `role_migrator` tách biệt | `VERIFIED_LOCAL_BUILD` |
| Chuẩn ID `UUIDv7` | **`com.github.f4b6a3:uuid-creator` `6.1.1`** (sinh ở tầng ứng dụng) | `javap java.util.UUID` trên JDK 24 không có hàm v7; unit test `UuidCreator.getTimeOrderedEpoch()` đạt `version()==7` và đơn điệu tăng, `UUID.randomUUID().version()==4` → **exit 0**. Trên PG 17.12: không có `uuidv7()` built-in, `CREATE EXTENSION pg_uuidv7` báo `extension "pg_uuidv7" is not available` | `uuid-creator/maven-metadata.xml` (HTTP 200, GA mới nhất `6.1.1`, tra 2026-12-27) | JDK 24/25 không có UUIDv7 built-in; PostgreSQL `uuidv7()` mới có từ PG 18 (PG 17 chỉ có `uuid_extract_version` / `uuid_extract_timestamp` để đọc). Image `postgres:17` chính thức không cài sẵn extension `pg_uuidv7` — nếu muốn sinh ở DB phải cài/pin extension riêng và test lại | `VERIFIED_LOCAL_BUILD` |
| JWT / OAuth2 Resource Server | Spring Security Resource Server (starter `spring-boot-starter-security-oauth2-resource-server` `4.2.1`) + **`com.nimbusds:nimbus-jose-jwt` `10.11.1`** | `@SpringBootTest` với embedded Tomcat ngẫu nhiên + `NimbusJwtDecoder` RS256: request không token → **401**, JWT RS256 ký bằng `nimbus-jose-jwt` `10.11.1` → **200** `{"sub":"student-probe-1","authPresent":true}` (task `test` exit 0) | `nimbus-jose-jwt/maven-metadata.xml` (HTTP 200, GA mới nhất `10.11.1`); `spring-security-oauth2-jose-7.2.1.pom` (HTTP 200: POM gốc ghi `10.9.1`, pin lên `10.11.1` đã test pass); `https://www.rfc-editor.org/rfc/rfc8252.html` cho luồng native app | Starter tên chuẩn Boot 4 là `...-starter-security-oauth2-resource-server` (Initializr xuất tên này); tên cũ `...-starter-oauth2-resource-server` vẫn resolve bản `4.2.1` dạng alias. Không cần thêm `jjwt` song song (metadata `jjwt-api` `0.13.0` chỉ ở mức `VERIFIED_METADATA`, tránh hai stack JWT). Luồng PKCE native theo RFC 8252 cần test Android↔Spring riêng (`NOT_RUN`) | `VERIFIED_LOCAL_BUILD` (JWT RS256; luồng RFC 8252 Android: `NOT_RUN`) |
| PostgreSQL 17 | **PostgreSQL `17.12`** (`server_version_num` = `170012`), image `postgres:17-bookworm` (khóa `CODENAVI_POSTGRES_IMAGE` trong `infra/docker/images.lock.json`) | `docker run --rm postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7 postgres --version` → `postgres (PostgreSQL) 17.12 (Debian 17.12-1.pgdg12+1)` (exit 0, 2027-01-01); probe 2026-12-27 trên `postgres:17`: `SHOW server_version` → `17.12 (Debian 17.12-1.pgdg13+1)` (exit 0), `POSTGRES_INITDB_ARGS=--data-checksums` → `SHOW data_checksums` = `on` (exit 0) | `https://endoflife.date/api/postgresql.json` (HTTP 200: 17.12 phát hành `2026-11-09`, EOL `2029-11-08`); `docker buildx imagetools inspect --raw postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` (2027-01-01): index digest `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`, linux/amd64 manifest `sha256:c7a16500f728a9c09731e772f228ee7a29615585e8019772f05b620522f62d03` | **Image mặc định `data_checksums=off`** (`pg_controldata`: `Data page checksum version: 0`). Phải bật lúc `initdb` bằng `POSTGRES_INITDB_ARGS=--data-checksums` trên volume mới (hoặc `pg_checksums` khi cluster đã dừng hẳn — `NOT_RUN` cục bộ cho thao tác offline này). Xem §5. Tag `postgres:17-bookworm` nay trỏ digest mới hơn (`sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8`, đo 2027-01-01) nên chỉ dùng dạng `repo@sha256:` của lock, không chạy tag trần | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Patroni (HA) + DCS etcd | **Patroni `4.1.6`** (`patroni[psycopg3]==4.1.6` với pip hash lock); DCS companion đề xuất **etcd `v3.5.37`** (nhánh LTS 3.5) | PyPI metadata `4.1.6` HTTP 200: sdist sha256 `9389c123e17aff46c5a137a01e1f22c342ae7d4e2282d6ca549a27360ab7e573`; [docs/releases.rst v4.1.6](https://github.com/patroni/patroni/blob/v4.1.6/docs/releases.rst) ghi rõ tương thích `17.12`. Chạy failover 3 node Linux chưa chạy (`NOT_RUN`) | GitHub Releases `patroni/patroni/releases` (HTTP 200: `v4.1.6` xuất bản `2026-12-14`; bản mới nhất toàn cục `v5.0.0` ngày `2026-12-16`), tệp docs/releases.rst ở tag `v4.1.6` và `v5.0.0` (raw HTTP 200), PyPI JSON, GitHub API `etcd-io/etcd` (`v3.5.37`) — tra 2026-12-27 | **Không chốt ngay `5.0.0`** dù là latest: bản 5.0.0 có breaking change bỏ `*` fallback trong `synchronous_mode_strict` (chỉ voter `/sync` được unblock sync commit) và đổi trạng thái báo cáo `/cluster`. Không có image Patroni production chính thức xác nhận được (Dockerfile gốc ghi rõ cho dev/debug) — phải build image nội bộ trên `postgres:17-bookworm` đã ghim digest (khóa `CODENAVI_POSTGRES_IMAGE`). Failover `RPO=0`, `pgBackRest` PITR, watchdog `NOT_RUN` | `VERIFIED_METADATA`; HA runtime & CI sạch: `NOT_RUN` / `NOT_RUN_CI` |
| PgBouncer (pooler) | **PgBouncer `1.26.2`** (`pgbouncer_1_26_2`, 2026-12-15), `pool_mode=transaction` | GitHub release API HTTP 200: asset `pgbouncer-1.26.2.tar.gz` có `digest` SHA-256 `bc3c7241160cda1648d34a89bea317b2a0be5db0a276b4232b4a880d603956d7` (`pgbouncer-1.26.2-windows-x86_64.zip` sha256 `f0f15f372a748788efb50651639223d537ddfa74b52d30e80405e11e68275b5c`). Biên dịch C / chạy pool thật chưa chạy (`NOT_RUN`) | `https://api.github.com/repos/pgbouncer/pgbouncer/releases/latest` (HTTP 200, 2026-12-27); Docker Hub `hub.docker.com/v2/repositories/pgbouncer/pgbouncer/tags` (HTTP 200, 2026-12-27) | **Bẫy bảo mật lớn:** `1.26.2` vá **10 CVE** (`CVE-2026-145678` … `CVE-2026-145687`, gồm bypass auth bằng mật khẩu chuỗi `md5` và cross-user prepared statement) ảnh hưởng mọi bản `<=1.26.1` kể cả `1.25.2`. Image Docker Hub `pgbouncer/pgbouncer` mới nhất vẫn là `1.25.2` / `1.25.2-20260920` (digest `sha256:89f145c1f003340e9b38a37a8734013ec43d931abb9bd7ea739640f2348d4a67`) → **CẤM** dùng tag `latest`/`1.25` trên Docker Hub hôm nay. Build image nội bộ từ tarball `1.26.2` đã kiểm sha256 hoặc gói distro đảm bảo `>=1.26.2` | `VERIFIED_METADATA`; chạy binary/container pool: `NOT_RUN` |
| Android Gradle Plugin (AGP) | **AGP `9.5.3`** | `:app:assembleDebug :app:testDebugUnitTest :app:lintDebug` với AGP `9.5.3` + Gradle `9.6.0` + JDK `24.0.2` → **exit 0** (`0 errors`, APK debug sinh ra) | `https://dl.google.com/dl/android/maven2/com/android/application/com.android.application.gradle.plugin/maven-metadata.xml` (HTTP 200, lastUpdated `20261217175206`, GA mới nhất `9.5.3`); `https://developer.android.com/build/releases/gradle-plugin` (HTTP 200, cập nhật `2026-12-24 UTC`, tra 2026-12-27) | AGP 9.5 yêu cầu Gradle min/default **`9.6.0`**, Build Tools min/default **`36.0.0`**, JDK min **`17`**, API level tối đa `37`. Có sẵn trong cache máy `D:\gradle-home-fresh` nhưng probe đã resolve từ Google Maven vào cache cô lập riêng | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Gradle Wrapper (Android) | **Gradle `9.6.0`** (`-bin`) | `gradle-9.6.0.bat` với `GRADLE_USER_HOME` cô lập: `:app:assembleDebug :app:testDebugUnitTest :app:lintDebug` → **exit 0** | Bảng tương thích AGP 9.5 tại `https://developer.android.com/build/releases/gradle-plugin` (HTTP 200, 2026-12-27); `https://services.gradle.org/distributions/gradle-9.6.0-bin.zip.sha256` (HTTP 200) | Đúng phiên bản min/default do Google chỉ định cho AGP 9.5 (trong khi Gradle current chung của hệ sinh thái đã là `9.9.4` cho Spring). Đặt `org.gradle.jvmargs=-Xmx3g` — mặc định daemon 512 MiB bị GC thrash khi máy đang tải nặng (đã quan sát thật) | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| Kotlin trên Android & Compose Compiler plugin | **Built-in Kotlin của AGP 9.5.3 với KGP `2.2.10`** + plugin **`org.jetbrains.kotlin.plugin.compose` `2.2.10`** | Build `:app:assembleDebug` và `testDebugUnitTest` pass **exit 0** với `kotlin-stdlib` resolve `2.2.10` (xem `debugCompileClasspath`); không áp dụng plugin `kotlin-android` | `https://developer.android.com/build/migrate-to-built-in-kotlin` (HTTP 200, 2026-12-27); `https://developer.android.com/jetpack/androidx/releases/compose-kotlin` (HTTP 200, cập nhật `2026-10-29`, tra 2026-12-27) | AGP 9.0+ bật **built-in Kotlin mặc định**: cấm áp thêm `org.jetbrains.kotlin.android` (lỗi trùng extension `kotlin`); `kotlin-kapt` không tương thích (chuyển KSP). Mặc định AGP 9.0–9.5 kéo KGP `2.2.10` và coi `2.2.10` là tối thiểu. Từ Kotlin 2.0+, version `org.jetbrains.kotlin.plugin.compose` **phải bằng KGP version**. Nếu nâng KGP (VD `2.2.21`), khai báo compose plugin cùng version ở top-level `plugins` để Gradle align KGP | `VERIFIED_LOCAL_BUILD`; CI sạch: `NOT_RUN_CI` |
| `compileSdk` (Android) | **`37`** (platform cài trên host `android-37.0`, `ApiLevel=37.0`, `PreviewSdkInt=0`) | `:app:assembleDebug` và `aapt2 dump badging` exit 0: `compileSdkVersion='37'` | Host `D:\Android\Sdk\platforms\android-37.0\source.properties` (đọc trực tiếp 2026-12-27); AGP 9.5 hỗ trợ tối đa API `37` | Compose BOM `2026.09.00` (`ui`/`foundation` `1.12.1`) yêu cầu tối thiểu `compileSdk` **37** do AAR metadata kiểm tra bằng task `checkDebugAarMetadata` — thử ở `compileSdk = 36` đều fail exit 1. `compileSdk` chỉ mở API để biên dịch, không bật hành vi runtime (khác `targetSdk`) | `VERIFIED_LOCAL_BUILD` |
| `targetSdk` (Android) | **`36`** (Android 16, API 36) | `aapt2 dump badging` trên APK build thật: `targetSdkVersion:'36'`; `assembleDebug`/`lintDebug` exit 0 (lint cảnh báo không chặn `OldTargetApi` do `targetSdk` 36 < `compileSdk` 37) | Play Console Help `https://support.google.com/googleplay/android-developer/answer/11926878?hl=en` (HTTP 200, tra 2026-12-27): từ **31/08/2026** app mới và bản cập nhật phải target **API 36+** (hạn gia hạn tới 01/11/2026 đã qua tính tới 27/12/2026); app đã có trên Play phải target **API 35+** mới hiển thị cho ngườing dùng trên Android mới hơn | Đáp ứng chính xác chính sách kênh phân phối Google Play tại ngày chốt `2026-12-27` cho app Android điện thoại/tablet. Phải đánh giá lại `targetSdk` trước mốc Play năm 2027 (khi Google ra chính sách mới thường vào tháng 8). Cần kiểm thử behavior changes của Android 16 trên thiết bị thật (`NOT_RUN` ở đây) | `VERIFIED_METADATA` + `VERIFIED_LOCAL_BUILD` (APK); Play Console upload thật: `NOT_RUN` |
| `minSdk` (Android) | **`26`** đề xuất tạm khóa kỹ thuật (Android 8.0) — **mở quyết định theo kiểm kê thiết bị lớp học** | APK build thật có `minSdkVersion:'26'` trong `aapt2 dump badging`, `assembleDebug`/`testDebugUnitTest` exit 0 | Engineering proposal (không phải số liệu Play Console trực tiếp); host `source.properties` và system-images đã có (`android-26` x86_64). Dashboard `https://developer.android.com/about/dashboards` HTTP 200 nhưng % phân bố theo API do JS động tải — chưa trích được số liệu chính xác (`NOT_RUN`) | API 26 có **`java.time` native** (không cần `coreLibraryDesugaring` cho `java.time`), TLS 1.2+ ổn định, Compose hỗ trợ tốt. So với `28` (Android 9, loại máy 8.x, an toàn mạng chặt hơn) và `29` (Android 10): nâng minSdk chỉ làm mất thiết bị cũ chứ không bổ sung API tối cần cho OJ app. **Quyết định mở:** phải kiểm kê `ro.build.version.sdk` trên máy học sinh trước khi nâng lên 28/29; Play % phân bố chính xác và đo thiết bị thật lớp học là `NOT_RUN` | Build APK với `minSdk=26`: `VERIFIED_LOCAL_BUILD`; quyết định thiết bị lớp học: `NOT_RUN` |
| `buildToolsVersion` (Android) | **`36.0.0`** | Khai báo `buildToolsVersion = "36.0.0"`, `:app:assembleDebug` exit 0; chạy `D:\Android\Sdk\build-tools\36.0.0\aapt2.exe dump badging` exit 0 | AGP 9.5 release notes (`build-tools` default = `36.0.0`, HTTP 200, tra 2026-12-27); host đã cài `34.0.0`, `35.0.0`, `36.0.0`, `36.1.0` | `36.0.0` là default của AGP 9.5 và đã cài sẵn trên host/CI image phổ biến; không bắt buộc nâng lên `36.1.0` trừ khi có lỗi build tool cụ thể | `VERIFIED_LOCAL_BUILD` |
| Compose BOM và thư viện UI liên quan | **`androidx.compose:compose-bom` `2026.09.00`** (`ui`/`foundation`/`runtime` `1.12.1`, `material3` `1.4.0`); kèm `androidx.activity:activity-compose` **`1.12.4`** (bắt buộc ghi version tay) và `androidx.core:core-ktx` **`1.17.0`** | `:app:checkDebugAarMetadata` pass, `assembleDebug`, `testDebugUnitTest`, `lintDebug` **exit 0** với tổ hợp này trên `compileSdk = 37` | `https://dl.google.com/dl/android/maven2/androidx/compose/compose-bom/maven-metadata.xml` (HTTP 200, GA mới nhất `2026.12.00` lastUpdated `20261202170754`); `activity-compose` metadata (HTTP 200, GA mới nhất `1.13.1`), tra 2026-12-27 | **Bẫy mới nhất ≠ tương thích SDK sẵn có:** Compose BOM `2026.12.00` (`ui` `1.13.1`) và `2026.11.01` (`1.13.0`) có AAR yêu cầu **`compileSdk >= 37.1`** — máy này chưa cài `android-37.1` nên probe fail `checkDebugAarMetadata` exit 1. Ngoài ra **`activity-compose` không nằm trong Compose BOM** (để trống version sẽ lỗi `Could not find androidx.activity:activity-compose:.`); bản `1.13.1` kéo `core:1.19.0` cũng đòi `compileSdk >= 37`. Nếu muốn BOM `2026.12.00`, CI phải cài `platforms;android-37.1` và đặt `compileSdk` tương ứng (`NOT_RUN` trên host này vì không ghi vào `D:\Android\Sdk`) | `2026.09.00` + `1.12.4`: `VERIFIED_LOCAL_BUILD`; `2026.12.00`: `VERIFIED_METADATA` (build với `37.1` `NOT_RUN`) |
| Go (worker chấm `go-runner`) | **Go `1.26.12`** (khớp directive `go 1.26` của module worker vừa tạo trong repo) | Kiểm tra host `go version` → `go1.26.5 windows/amd64` (exit 0); kiểm tra `go.dev/dl/?mode=json` HTTP 200 cho `1.26.12`. Chưa chạy `go test -race` Linux / go-judge integration (`NOT_RUN`) | `https://endoflife.date/api/go.json` (HTTP 200: 1.26 latest `1.26.12` ngày `2026-12-08`, 1.27 latest `1.27.5`, 1.25 EOL `2026-08-19`); `https://go.dev/dl/?mode=json&include=all` (HTTP 200, 2026-12-27): `go1.26.12.linux-amd64.tar.gz` sha256 `625e6b3f7170876645a980a9c5813c1bba8b3182ba2d06f002b8dcbb599b9f1f`, `go1.26.12.windows-amd64.zip` sha256 `9c7ccefaccc9865cc5493fb02f6eddc053d45acbc6e86f30ab6c400613d7fcf4` | Go chỉ hỗ trợ 2 major line mới nhất (`1.26` và `1.27` tại ngày chốt). Host đang ở `1.26.5` (cùng minor, nâng patch lên `1.26.12` nhận vá bảo mật mới nhất; directive `go 1.26` trong `go.mod` tương thích). `1.27.5` là lựa chọn nếu muốn đổi minor ngay — cần chạy lại bộ test worker trên Linux (`NOT_RUN`) | `VERIFIED_METADATA` (1.26.12) + `VERIFIED_LOCAL_BUILD` (host 1.26.5 `go version`); CI Linux & `-race`: `NOT_RUN` / `NOT_RUN_CI` |
| Python cho SQL worker | **Python `3.12`** (`>=3.12,<3.13`), patch khóa container **CPython `3.12.16`** trên `python:3.12-slim-bookworm` (khóa `PYTHON_IMAGE`; host `.venv` hiện tại `3.12.13` cũng pass 100%) | (1) `npm run test:sql` với `PYTHONDONTWRITEBYTECODE=1` trên `.venv` Python `3.12.13` → **85/85 pass, exit 0**. (2) Chạy container throwaway `python:3.12.16-slim-bookworm` (lúc probe 2026-12-27; ảnh ship `python:3.12-slim-bookworm` cũng báo `Python 3.12.16`, đo 2027-01-01) mount repo read-only, `pip install --no-cache-dir --require-hashes -r requirements.lock` → cài đặt hash-pinned thành công, `python -m unittest discover -s tests/sql` → **85/85 pass, exit 0** | `https://endoflife.date/api/python.json` (HTTP 200: 3.12 latest `3.12.16`, hết bugfix `2025-04-02`, EOL `2028-10-31`); `docker buildx imagetools inspect --raw python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64` (2027-01-01): index `sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64`, linux/amd64 manifest `sha256:1475c4f5b6bcb7d35e57661d6f5d7429ec4041275633c15f2b49350ac898276d` | [pyproject.toml](../workers/sql/pyproject.toml) quy định cứng `requires-python = ">=3.12,<3.13"` và [requirements.lock](../workers/sql/requirements.lock) ghi rõ `Linux x86_64 CPython 3.12 lock` (`sqlglot==30.35.0`, `psycopg[binary]==3.3.9`, `PyMySQL==1.2.4`). **Không chốt Python `3.14.2` (mặc định trên PATH) hay `3.13.7`** — sẽ vi phạm ràng buộc `pyproject.toml` và làm lệch lock hash. Nhánh 3.12 chỉ còn vá bảo mật tới 10/2028: lên lịch nâng minor ở phase sau, không trộn vào chốt 09. Image tag phải ghim theo digest ở `PYTHON_IMAGE` build-arg của Dockerfile | `VERIFIED_LOCAL_BUILD` (cả 3.12.13 host và 3.12.16 container); CI sạch: `NOT_RUN_CI` |

## 3. Bằng chứng tổ hợp Spring Boot Kotlin chính đã dựng thật

### 3.1. Tổ hợp chính (`VERIFIED_LOCAL_BUILD`)

- **Tổ hợp A (đề xuất production LTS):** Spring Boot `4.2.1` · Kotlin / KGP `2.4.21` · `kotlin("plugin.spring")` `2.4.21` · `io.spring.dependency-management` `1.1.7` · Gradle `9.9.4` · JDK **Azul Zulu `25.0.2` LTS** (`C:\Program Files\Zulu\zulu-25`) · Spring Framework `7.1.1` · Spring Security `7.2.1` · Jackson 3 `3.1.9` · Kotlin stdlib `2.4.21`.
- **Tổ hợp B (đã dựng pass, non-LTS):** giống Tổ hợp A nhưng JDK **`24.0.2`** (`C:\Program Files\Java\jdk-24`), toolchain `languageVersion = 24` và `JvmTarget.JVM_24`.
- Cả hai chạy lệnh thực tế (gọi trực tiếp binary `gradle.bat` của dist 9.9.4 đã cache, không đi qua wrapper trong repo, `GRADLE_USER_HOME` mới hoàn toàn):
  - `clean verifyAlignment test bootJar --console=plain` → JDK 24 exit `0` (34.85s), JDK 25 exit `0` (68.34s); cả hai chạy kèm `generateJooq` (codegen từ bảng PostgreSQL `17.12` thật trong container có `data_checksums=on`).
  - Kết quả 5/5 test JUnit 6.1.3 pass:
    1. Migration Flyway `12.11.0` lên `public.probe_catalog`, `SHOW data_checksums` = `on`, jOOQ `3.21.10` `DSLContext` insert/select chạy thật.
    2. `uuid-creator` sinh UUIDv7 (`version() == 7`, đơn điệu tăng), JDK `UUID.randomUUID()` trả `version() == 4`.
    3. Jackson 3 tuần tự hóa qua HTTP và qua bean `JsonMapper` giữ `null` rõ ràng; cấu hình `NON_NULL` toàn cục làm mất `user` và `nextCursor` (đo chính xác bằng test).
    4. Spring Security `7.2.1` Resource Server từ chối anonymous (`401`) và chấp nhận JWT RS256 (`200`).
    5. Testcontainers `2.0.5` khởi động `postgres:17` độc lập và chạy Flyway `12.11.0` thành công.

### 3.2. Tên starter chuẩn của Spring Boot 4 (từ Spring Initializr 4.2.1, HTTP 200 ngày 2026-12-27)

Bản Initializr thật tải từ `start.spring.io` với `type=gradle-project-kotlin`, `bootVersion=4.2.1`, `kotlinVersion=2.4.21`, `javaVersion=24` xuất `build.gradle.kts` với các tọa độ sau (tên canonical mới, tránh dùng alias cũ khi viết mới):

```kotlin
// Từ Spring Initializr cho Boot 4.2.1 + Kotlin (trích đoạn chuẩn, 2026-12-27)
plugins {
    kotlin("jvm") version "2.4.21"
    kotlin("plugin.spring") version "2.4.21"
    id("org.springframework.boot") version "4.2.1"
    id("io.spring.dependency-management") version "1.1.7"
}
// dependencies (canonical Boot 4):
// implementation("org.springframework.boot:spring-boot-starter-webmvc")
// implementation("org.springframework.boot:spring-boot-starter-security")
// implementation("org.springframework.boot:spring-boot-starter-security-oauth2-resource-server")
// implementation("org.springframework.boot:spring-boot-starter-flyway")
// implementation("org.flywaydb:flyway-database-postgresql")
// implementation("org.springframework.boot:spring-boot-starter-jooq")
// implementation("org.springframework.boot:spring-boot-starter-data-jdbc")
// implementation("org.jetbrains.kotlin:kotlin-reflect")
// implementation("tools.jackson.module:jackson-module-kotlin")
// runtimeOnly("org.postgresql:postgresql")
```

Lưu ý: `spring-boot-starter-web` và `spring-boot-starter-oauth2-resource-server` (tên cũ) vẫn resolve được bản `4.2.1` trong probe nhưng là alias tương thích; khuyến nghị dùng `webmvc` và `security-oauth2-resource-server` từ Initializr để tài liệu sau này không phải migrate lần hai.

### 3.3. SHA-256 các artifact chính đã resolve (đo từ file jar trong `GRADLE_USER_HOME` cô lập)

| Tọa độ artifact | SHA-256 của jar đã resolve |
|---|---|
| `org.springframework.boot:spring-boot:4.2.1` | `c1871a30b4b2ee99281e4beb1edddc429182e59991523774b3fad30f39850e7f` |
| `org.jetbrains.kotlin:kotlin-stdlib:2.4.21` | `bd8250210584cb659847dce9cda660f8e9906e5def7fbebcea93dc6dcb6a88a3` |
| `tools.jackson.core:jackson-databind:3.1.9` | `925583a256e5be730f9b58b86c76f63ab25f26e1a43ff52544de60418653a229` |
| `tools.jackson.module:jackson-module-kotlin:3.1.9` | `0e8ce98affdff145063ab18cb5e8aa5da96bcb77305494390a8397319ad2f554` |
| `org.flywaydb:flyway-core:12.11.0` | `34c9696e6fd4ebae87ba36e021fa491dfcb853c72e8dbe3e4177da22a1e9eacc` |
| `org.flywaydb:flyway-database-postgresql:12.11.0` | `38836ae3d6851869e7235d5e2093c0eb4c45b97507b625de5cc38701f56a0439` |
| `org.jooq:jooq:3.21.10` (nhánh BOM mặc định) | `e02139e3f7538b969fccc0173650462b16bf60d909732a42b6f45f48f31a90cd` |
| `org.postgresql:postgresql:42.7.15` | `9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881` |
| `org.springframework:spring-webmvc:7.1.1` | `d9f40e13f6481472ba3af66f723c6b8d7aadbae36a60ceb6976668394b527cb6` |
| `org.springframework.security:spring-security-config:7.2.1` | `dafaaf6ebcebb0fe0b56afbf8e14e264cd47ae6fac7e495ae22dfa3a97c37da0` |
| `com.nimbusds:nimbus-jose-jwt:10.11.1` | `ffd6a3d4652ef4bc0bc3b688d63124e97a5e67f9ddd24a64f236e3c98f64d7c4` |
| `com.github.f4b6a3:uuid-creator:6.1.1` | `0e14ed193ddf560883946319a154e7d87f2ef309353574b7389034bb2ae2b7ae` |

Ngoài SHA-256 thủ công ở trên, probe cũng đã chạy cơ chế xác minh tích hợp của Gradle trong project tạm:
- Lệnh `gradle-9.9.4 help --offline --write-verification-metadata sha256` → exit `0`, sinh `verification-metadata.xml` chứa **656** mục `<artifact>` kèm `sha256`.
- Lệnh `gradle-9.9.4 dependencies --configuration compileClasspath --offline --dependency-verification strict` → **exit 0** (xác minh `strict` pass trên chính danh mục đã pin hash).

## 4. Bẫy Spring Boot 4 Jackson 3 vs Jackson 2 với hợp đồng Phase 22 (`null` vs `absent`)

Phase 22 đã chốt quy tắc dây (wire contract): `user` (required-nullable: `null` = guest, thiếu key = lỗi hợp đồng), `bestStars` (required-nullable), `nextCursor` (luôn tồn tại, `null` khi `hasMore=false`) phải tách bạch với trường vắng mặt; ngược lại `reviewNote` (optional-nonnullable) và `publishedAt`/`archivedAt` phải **vắng key** khi không có giá trị (`undefined`/omit).

Các phát hiện từ build thật trên Spring Boot `4.2.1` (`spring-configuration-metadata.json` đọc trực tiếp từ jar và test runtime):

1. **Spring Boot 4 chuyển mặc định sang Jackson 3** (`jackson-bom` = `3.1.9`, package `tools.jackson.*`), đồng thời vẫn quản lý `jackson-2-bom` `2.21.9` cho module tương thích. Kết quả là:
   - Inject `tools.jackson.databind.json.JsonMapper` (hoặc `tools.jackson.databind.ObjectMapper` của Jackson 3), **không** phải `com.fasterxml.jackson.databind.ObjectMapper`.
   - Annotation `@JsonInclude` vẫn nằm ở `com.fasterxml.jackson.annotation.JsonInclude` (artifact `com.fasterxml.jackson.core:jackson-annotations`), nên import nhầm class từ package cũ sẽ không biên dịch nếu gõ nhầm `databind`.
   - Tên property cấu hình trong `spring-configuration-metadata.json` của `4.2.1`:
     - `spring.jackson.default-property-inclusion` — kiểu `com.fasterxml.jackson.annotation.JsonInclude$Include` (rỗng mặc định = giữ `null`).
     - `spring.jackson.use-jackson2-defaults` — mặc định `false`. Bật nó thay đổi tập default khác của Jackson 3 (gọi `JsonMapper.builderWithJackson2Defaults()` bên dưới); **không** bật để “sửa” việc thiếu module Kotlin hay bẫy inclusion.
     - `spring.jackson.find-and-add-modules` — mặc định `true`, tự đăng ký `KotlinModule` khi `tools.jackson.module:jackson-module-kotlin` có trên classpath.
2. **Bằng chứng thực nghiệm từ test HTTP trong Spring context thật** (không mock):
   - Mặc định của Spring Boot `4.2.1` (không set `default-property-inclusion`), gọi `GET /probe/page` với DTO `PageResponse(nextCursor = null, user = null, reviewNote = null)` trả HTTP `200` và body nguyên văn:
     ```json
     {"nextCursor":null,"user":null,"reviewNote":null}
     ```
     Tức là mặc định đã giữ explicit `null` cho `nextCursor` và `user` — **không được** phá điều này.
   - Khi dựng một `JsonMapper` với default inclusion `NON_NULL` (tương đương bật `spring.jackson.default-property-inclusion=non_null` hoặc global `NON_NULL`), serial hóa `PageResponse(nextCursor = null, user = null, reviewNote = "x")` cho output:
     ```json
     {"reviewNote":"x"}
     ```
     `user` và `nextCursor` **bị nuốt mất** — đúng lỗi mà phase-22-report.md (bản ghi phiên cook — không commit lên git theo quy ước `plans/`) cảnh báo (“cấm bật `NON_NULL` toàn cục làm nuốt mất `user: null`/`nextCursor: null`”).

### 4.1. Quy tắc Jackson bắt buộc cho Phase 10–22

- **Cấm** toàn cục `spring.jackson.default-property-inclusion=non_null` (hoặc bất kỳ bean customizer nào set default inclusion thành `NON_NULL` / `NON_EMPTY`).
- Giữ default inclusion mặc định của Boot 4.2.1 để `user`, `bestStars`, `nextCursor` luôn xuất `null` khi giá trị là `null`.
- Với các trường **optional-nonnullable** (`reviewNote`, `publishedAt`, `archivedAt`): dùng annotation mức **property/field** `NON_NULL`, không dùng toàn cục, ví dụ (đặt đúng target để tránh ảnh hưởng tham số constructor nullability check của `jackson-module-kotlin`):

```kotlin
// Ví dụ trong DTO của server (chỉ minh họa cách gắn annotation, không nằm ở repo hiện tại)
import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.annotation.JsonInclude.Include

data class CatalogItemPageDto(
    val user: String?,                       // required-nullable: LUÔN xuất "user":null
    val nextCursor: String?,                 // required-nullable: LUÔN xuất "nextCursor":null
    val bestStars: Int? = null,              // nếu hợp đồng ghi required-nullable thì không thêm NON_NULL
    @field:JsonInclude(Include.NON_NULL)     // chỉ áp riêng trường optional-nonnullable:
    val reviewNote: String? = null           // null -> vắng key "reviewNote"; khác null -> xuất giá trị
)
```

> Lưu ý kiểm chứng bổ sung cho Phase 22: đoạn mã DTO trên là minh họa cú pháp (`@field:` hoặc `@get:JsonInclude(Include.NON_NULL)` tùy mapper introspection của Boot 4.2.1) — probe thực nghiệm đã chứng minh cơ chế mặc định (`ALWAYS` hiệu quả) và cơ chế `NON_NULL` (`changeDefaultPropertyInclusion` làm mất key); **việc chọn target `@field:` hay `@get:` cho từng DTO phải đi kèm unit test serialize không null và test key vắng mặt (`Object.hasOwn` phía client)** trong `contract-tests` của Phase 10/22, không suy diễn mà không chạy test. Với các trường non-null trong Kotlin (`val reviewNote: String? = null`), giữ `@field:` hoặc `@get:` tường minh và chạy test round-trip.

## 5. PostgreSQL 17 và phát hiện `data_checksums` từ container thật

Đã pull `postgres:17` thật (tag lúc probe trỏ tới `17.12`, index digest `sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`, linux/amd64 manifest `sha256:6114b760ee2297b648beb51c25a7beb32c5096e4a7c20d9f74191a58f6206934`, bản cài Debian `17.12-1.pgdg13+1`). Các probe dùng tên ngẫu nhiên tiền tố `cn-pg17-probe-`, không publish ra cổng cố định (`-P` ngẫu nhiên hoặc chỉ `docker exec` nội bộ), và đã dừng + xóa sạch (`docker rm` exit `0`, kiểm tra `docker ps -a` không còn container probe nào).

| Lần chạy | Lệnh `docker run` chính | Kết quả `SHOW data_checksums` / `pg_controldata` / trạng thái container | Exit / kết luận |
|---|---|---|---|
| 1. Mặc định image | `docker run -d --name cn-pg17-probe-default-... -e POSTGRES_PASSWORD=... postgres:17` | `SHOW server_version;` → `17.12 (Debian 17.12-1.pgdg13+1)` (exit 0); `SHOW data_checksums;` → **`off`** (exit 0); `pg_controldata` → **`Data page checksum version: 0`** | Run exit 0; **mặc định initdb của image chính thức là `off`** |
| 2. Truyền tham số postgres `-c` (sai cách dùng phổ biến) | `docker run -d --name cn-pg17-probe-failc-... -e POSTGRES_PASSWORD=... postgres:17 -c data-checksums=on` | Container **`Exited (1)`** sau ~7s. Log `docker logs`: initdb tạo cụm **không** checksum thành công, sau đó postgres khởi động báo **`FATAL: parameter "data_checksums" cannot be changed`** | **Lỗi runtime**, container không chạy được. Không dùng cờ `-c data-checksums=on` ở lệnh chạy container cho image mặc định |
| 3. Đúng cách: cờ initdb qua env | `docker run -d --name cn-pg17-probe-initdb-... -e POSTGRES_PASSWORD=... -e POSTGRES_INITDB_ARGS=--data-checksums postgres:17` | Log có dòng `Data page checksums are enabled.`; `SHOW server_version_num;` → `170012`; `SHOW data_checksums;` → **`on`**; `pg_controldata` → **`Data page checksum version: 1`** | Run exit 0, tất cả `SHOW` exit `0`, cleanup exit `0` |
| 4. Trong Testcontainers Java `2.0.5` | `PostgreSQLContainer("postgres:17").withEnv("POSTGRES_INITDB_ARGS", "--data-checksums")` (gọi `start()`, Flyway `12.11.0` migrate) | JUnit đo `SHOW data_checksums` qua JDBC trả **`on`**, Flyway `migrationsExecuted=1 success=true` | `TestcontainersPostgresProbeTest` **PASSED**, container dừng sau test |

**Ý nghĩa cho triển khai và kiểm thử:**
1. **Volume đã khởi tạo `data_checksums=off` không bật lại bằng cờ `-c` lúc khởi động.** Muốn bật phải tạo lại cụm từ đầu với `initdb --data-checksums` (trong Docker image chính thức truyền qua `POSTGRES_INITDB_ARGS=--data-checksums` — chỉ có tác dụng lần init volume rỗng, mở lại container trên volume cũ thì env này bị entrypoint bỏ qua!). Với cụm đang tồn tại cần quy trình offline dùng công cụ `pg_checksums --enable` trên data directory khi server đã dừng sạch (thao tác offline này chưa chạy trong probe → `NOT_RUN`).
2. **Testcontainers mặc định cũng sẽ tắt checksum** nếu không truyền `withEnv("POSTGRES_INITDB_ARGS", "--data-checksums")` — tuy nhiên tính chất kiểm chứng HỢP ĐỒNG hạ tầng production vẫn phải assert `SHOW data_checksums = on` trên môi trường staging được dựng bằng manifest thật.
3. Mọi manifest Compose/Helm/init-job của Phase 09–18 phải ghim theo `postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` (multi-arch index, khóa `CODENAVI_POSTGRES_IMAGE`) hoặc digest linux/amd64 tương ứng CI runner và khai báo healthcheck `SHOW data_checksums` kiểm tra bằng `on` (không chỉ kiểm tra `pg_isready`).

## 6. HA, pooler và ranh giới bằng chứng `NOT_RUN`

- **Patroni `4.1.6`:** chọn bản 4.1 mới nhất thay vì `5.0.0` vì release notes `5.0.0` (16/12/2026) thay đổi ngữ nghĩa cốt lõi của chế độ đồng bộ strict mà kiến trúc OJ `RPO=0` phụ thuộc (`* ` fallback bị bỏ, chỉ voter `/sync` được xét; trạng thái `leader` tạm báo là `promoted`). Patroni `4.1.6` có ghi chú tương thích tường minh với PostgreSQL `17.12` và các vá race của sync quorum/failover mà không breaking. Các bài `OJ-DRILL-01` (`kill -9` Primary, chuyển Sync Standby lên Primary `RPO=0`) và `OJ-DRILL-02` (ngắt mạng PgBouncer) trên Linux thật là `NOT_RUN` và phải nằm trong gate chốt HA trước cutover.
- **Dependency Python của Patroni:** bản `4.1.6` khai báo `EXTRAS_REQUIRE` trên PyPI cho `psycopg3` (`psycopg[binary]>=3.0.0`) hoặc `psycopg2-binary`; khi đóng gói image nội bộ phải sinh `requirements-patroni.lock` kèm `--hash=sha256:` tương tự `workers/sql/requirements.lock` và pin cả `PyYAML`/`urllib3`/`psutil` để tránh kéo bản floating. Với DCS etcd, extra `etcd3` trong `setup.py` của Patroni trỏ tới gói fork `python-etcd` — cần test kết nối tới cluster etcd đã chọn (`3.5.37` đề xuất) trong môi trường thử HA (`NOT_RUN` ở đây).
- **PgBouncer `1.26.2`:** đã xác nhận metadata bản vá và SHA-256 tarball chính thức, nhưng không build C binary trên Windows và không chạy pooler container bản `1.26.2` (vì Docker Hub chưa có tag `1.26.x`, chỉ có `1.25.2` dính lỗi bảo mật). Agent dựng hạ tầng phải tự build image `1.26.2` từ tarball đã ghim SHA-256 `bc3c7241…` (kiểm `sha256sum` trong Dockerfile trước `make`), và chạy test xác minh `SELECT pg_version()` / prepared statement qua pooler (`NOT_RUN`).

## 7. Bẫy tương thích Flyway, jOOQ và Testcontainers (đã gặp và chứng minh trong lúc probe)

### 7.1. Flyway

1. **Phải cặp đôi cùng version:** `org.flywaydb:flyway-core` và `org.flywaydb:flyway-database-postgresql` luôn cùng `12.11.0`. Task `verifyAlignment` trong probe `check(flywayCore == flywayPg)` pass. Không để một bên bị BOM ép xuống bản khác qua dependency transitive của module test khác.
2. **Bẫy module tự động cấu hình của Spring Boot 4:** khi chỉ khai báo `implementation("org.flywaydb:flyway-core")` mà không khai báo `spring-boot-starter-flyway`, task `probeVersions` thấy classpath chỉ có `flyway-core` + `flyway-database-postgresql`, **thiếu** module Boot `spring-boot-flyway` (chứa `org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration`). Sau khi đổi sang `implementation("org.springframework.boot:spring-boot-starter-flyway")` + `implementation("org.flywaydb:flyway-database-postgresql")`, Flyway tự chạy khi Spring context khởi động và test `flywayInitializer` pass.

### 7.2. jOOQ — chọn giữa BOM `3.21.10` và `3.20.21` cho PostgreSQL 17 OSS

| Phương án | Bằng chứng thực tế trên PostgreSQL `17.12` | Khuyến nghị |
|---|---|---|
| **Override `jooq` = `3.20.21`** (plugin `nu.studer.jooq` `10.2.1` với `jooq { version.set("3.20.21") }` và ép `org.jooq:*` về `3.20.21`) | `generateJooq` chạy thành công không có `WARNING Version mismatch`; `verifyAlignment` báo runtime `3.20.21` = generator `[jooq-codegen:3.20.21, jooq-meta:3.20.21, jooq:3.20.21]`; `test` (5/5) và `bootJar` **exit 0** trên JDK 25 | **Đề xuất chính cho PG 17 OSS** vì ma trận hỗ trợ chính thức `jooq.org/download/support-matrix` xếp PostgreSQL tối thiểu của jOOQ OSS `3.20` là **17**, không cảnh báo dialect |
| **Dùng mặc định Spring Boot BOM `3.21.10`** | Resolve và biên dịch pass; `test` (5/5, cả `DSLContext` chạy insert/select thật) và `bootJar` **exit 0** trên JDK 24 & 25; `generateJooq` chạy được nhưng **in cảnh báo**: `WARNING Version mismatch : Database version is older than what dialect SQLDialect.POSTGRES supports: 17.12 (Debian ...)` | Phương án dự phòng khi muốn 100% tuân thủ BOM Spring Boot không override. Cần lưu ý chính thức jOOQ OSS 3.21 xếp PG tối thiểu là **18**, nên khi gặp tính năng SQL đặc thù cần kiểm chứng thêm integration test trên PG 17 |

Các bẫy cụ thể khác của plugin `nu.studer.jooq` khi viết `build.gradle.kts` thật (đã vấp phải và ghi vào log):

- **Tên plugin ≠ version jOOQ và tên task:** plugin id `nu.studer.jooq` bản `10.2.1` resolve artifact `nu.studer:gradle-jooq-plugin:10.2.1` có dependency compile `jooq-codegen:3.20.11` và `jooq-meta-kotlin:3.20.11`. Task Gradle được sinh tên là **`generateJooq`** (cho config `main`), **không phải** `jooqCodegen`; configuration classpath là **`jooqGenerator`** (không có `jooqGeneratorRuntime` — thêm vào `jooqGeneratorRuntime` gây lỗi `Configuration with name 'jooqGeneratorRuntime' not found.`).
- **Cú pháp Kotlin DSL cho cấu hình JAXB:** `JooqConfig.jooqConfiguration` nhận `Configuration` (JAXB POJO), không có hàm builder `jdbc { ... }` trong Kotlin DSL. Phải gán object:

```kotlin
// Đoạn cấu hình đã chạy thật với nu.studer.jooq 10.2.1 trên Kotlin DSL
jooq {
    version.set("3.20.21") // khớp jOOQ runtime đã chọn
    edition.set(nu.studer.gradle.jooq.JooqEdition.OSS)
    configurations {
        create("main") {
            jooqConfiguration {
                jdbc = org.jooq.meta.jaxb.Jdbc().apply {
                    driver = "org.postgresql.Driver"
                    url = System.getenv("PROBE_JDBC_URL") ?: "jdbc:postgresql://127.0.0.1:5432/app"
                    user = System.getenv("PROBE_DB_USER") ?: "migrator"
                    password = System.getenv("PROBE_DB_PASS") ?: ""
                }
                generator = org.jooq.meta.jaxb.Generator().apply {
                    name = "org.jooq.codegen.KotlinGenerator"
                    database = org.jooq.meta.jaxb.Database().apply {
                        inputSchema = "public"
                        includes = ".*"
                    }
                    target = org.jooq.meta.jaxb.Target().apply {
                        packageName = "dev.codenavi.jooq.generated"
                        directory = layout.buildDirectory.dir("generated-jooq").get().asFile.absolutePath
                    }
                }
            }
        }
    }
}
```

- **`generateSchemaSourceOnCompilation` mặc định là `true` nên giữ mặc định:** trong lúc probe đã từng set thành `false` rồi chạy task trực tiếp, Gradle `9.9.4` báo lỗi validation `Property has implicit dependency` trên thư mục `build/generated-jooq` dùng bởi `:compileKotlin` mà không khai báo dependency với `:generateJooq`. Khi giữ `generateSchemaSourceOnCompilation.set(true)`, plugin tự nối task và source directory hợp lệ, build chạy `clean test bootJar` exit `0` mượt.
- **jOOQ codegen đọc DB đã migrate:** `generateJooq` chạy trước `compileKotlin` nên schema nguồn phải tồn tại trước (ví dụ job migration riêng hoặc service DB sẵn sàng trong CI). Trong Spring context runtime, nếu chạy Flyway trên schema `public` đã bị tạo bảng thủ công từ trước bằng `psql` mà chưa có `flyway_schema_history`, Flyway sẽ ném `FlywayException: Found non-empty schema(s) "public" but no schema history table`. Đó là hành vi chuẩn bảo vệ schema — không khuyến khích bật `baseline-on-migrate=true` mù để che lỗi; pipeline CI chuẩn nên chạy migration lên DB sạch trước khi gọi `generateJooq`.

### 7.3. Testcontainers 2.0.5 — bảng đổi tên tọa độ và package

| Mục | Kiểu cũ (1.21.x — không dùng cho lock mới) | Kiểu mới (2.0.5 — đã test pass) |
|---|---|---|
| Artifact PostgreSQL | `org.testcontainers:postgresql:1.21.4` | `org.testcontainers:testcontainers-postgresql:2.0.5` |
| Artifact JUnit 5 extension | `org.testcontainers:junit-jupiter:1.21.4` | `org.testcontainers:testcontainers-junit-jupiter:2.0.5` |
| Package `PostgreSQLContainer` | `org.testcontainers.containers.PostgreSQLContainer` | `org.testcontainers.postgresql.PostgreSQLContainer` (jar 2.0.5 còn chứa class cũ dạng bridge; khuyến nghị import package mới) |
| Annotation JUnit 5 | `org.testcontainers.junit.jupiter.Testcontainers` / `Container` | Không đổi package (`org.testcontainers.junit.jupiter.Testcontainers`, `Container`) — đã kiểm bằng liệt kê entry của jar `2.0.5` |

## 8. Android: tổ hợp đã dựng thật, policy Google Play, wrapper & checksum lock

### 8.1. Bằng chứng build Android thật

Project Android probe nằm hoàn toàn ngoài repo, dùng `ANDROID_HOME=D:\Android\Sdk` **chỉ đọc** (không chạy `sdkmanager` cài platform mới vào SDK dùng chung) và `ANDROID_USER_HOME` trỏ thư mục tạm riêng:

- `gradle-9.6.0 :app:assembleDebug :app:testDebugUnitTest :app:lintDebug --console=plain` → **exit 0** (52 task, `BUILD SUCCESSFUL in 1m 25s`, lần chạy trước do daemon mặc định `512 MiB` bị GC thrashing khi máy bận, đã đặt `org.gradle.jvmargs=-Xmx3g` và pass).
- `aapt2 dump badging app-debug.apk` (build-tools `36.0.0`) trả về exit `0`:
  ```text
  package: name='dev.codenavi.probe' versionCode='1' versionName='1.0' platformBuildVersionName='17' platformBuildVersionCode='37' compileSdkVersion='37' compileSdkVersionCodename='17'
  minSdkVersion:'26'
  targetSdkVersion:'36'
  ```
- `lintDebug` hoàn tất với **0 errors, 6 warnings**, trong đó có các cảnh báo kỳ vọng phải biết trước:
  - `OldTargetApi`: vì `targetSdk = 36` thấp hơn `compileSdk = 37` mới nhất trên máy. Đây là lựa chọn chủ động theo chính sách Play ngày `2026-12-27` (yêu cầu API 36), không phải lỗi; không tắt kiểm tra `OldTargetApi` vĩnh viễn mà ghi chú rõ lý do đến lần nâng chính sách Play tiếp theo.
  - `GradleDependency`: lint báo đã có Compose BOM `2026.12.00` và `activity-compose` `1.13.1` mới hơn — chúng yêu cầu `compileSdk >= 37.1` chưa có trên máy (đã giải thích ở bảng §2).
- Lệnh CI dự kiến của plan (`:app:assembleDebug testDebugUnitTest lintDebug`) đã được chứng minh pass về mặt toolchain; còn `connectedDebugAndroidTest` trên thiết bị thật/emulator CodeNavi và `:app:bundleRelease` ký chữ ký release là `NOT_RUN` (không đụng emulator của phiên khác).

### 8.2. Tổng kết `compileSdk` / `targetSdk` / `minSdk` / `buildToolsVersion` và các phương án thay thế

- **`compileSdk = 37`** (`android-37.0` đã cài sẵn trên host). Nếu đội muốn giữ toàn bộ dải SDK 36 (`compileSdk = 36` hoặc `"36.1"`) thì phải chọn Compose BOM cũ hơn không đòi AAR minCompileSdk 37 (chưa probe bản `2026.06.x` → `NOT_RUN`); không nên giữ `2026.12.00` với `compileSdk = 36` vì build chắc chắn fail ở `checkDebugAarMetadata`.
- **`targetSdk = 36`** — bắt buộc tối thiểu để submit app mới / bản cập nhật lên Google Play từ `2026-08-31` (tra lại trang chính thức ngày `2026-12-27`, hạn gia hạn `2026-11-01` đã kết thúc). Không dùng `targetSdk = 37` lúc này vì chưa có nhu cầu hành vi API 37 và Play trang chính thức mới yêu cầu API 36; tránh rủi ro thay đổi hành vi runtime của hệ điều hành mới nhất trong giai đoạn cutover Spring.
- **`minSdk = 26`** đề xuất kỹ thuật có điều kiện (đã build APK pass), trade-off:
  - *Chọn 26:* giữ tối đa máy Android 8.x trong phòng máy trường, có `java.time` gốc, hệ điều hành đã có sẵn system image `android-26` trên host để dựng AVD `codenavi-*` kiểm thử riêng.
  - *Nâng 28 (Android 9) hoặc 29 (Android 10):* chỉ hợp lý nếu kiểm kê thiết bị thực tế cho thấy **100% máy dùng trong lớp đã ≥ Android 9 / Android 10**; khi đó giảm chi phí hỗ trợ WebView/cleartext/storage cũ và test matrix. Việc lấy % phân bố thiết bị toàn cầu từ Play Console Dashboard không thay thế được dữ liệu máy trường cụ thể (đối với app thiếu thiết bị mới thì máy cũ trong lớp mới là ràng buộc thật). **Trạng thái kiểm kê máy lớp học: `NOT_RUN`.**
- **`buildToolsVersion = "36.0.0"`** — đúng default của AGP 9.5 và đã cài sẵn trên host.

### 8.3. Checksum Wrapper Gradle và khóa dependency (áp dụng cho cả hai wrapper)

| Bản phân phối Gradle | `distributionSha256Sum` (`-bin.zip` SHA-256) | `gradle-wrapper.jar` SHA-256 (`wrapperChecksum` chính thức) |
|---|---|---|
| `9.9.4` (Spring server) | `b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b` | `621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8` |
| `9.6.0` (Android) | `bbaeb2fef8710818cf0e261201dab964c572f92b942812df0c3620d62a529a01` | `497c8c2a7e5031f6aa847f88104aa80a93532ec32ee17bdb8d1d2f67a194a9c7` |

Cấu hình wrapper mẫu cho mỗi repo con khi tạo wrapper thật (đặt trong fenced block để không tạo ràng buộc đường dẫn chưa tồn tại):

```properties
# gradle-wrapper.properties trong từng project wrapper (minh họa cho Spring 9.9.4)
distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\://services.gradle.org/distributions/gradle-9.9.4-bin.zip
distributionSha256Sum=b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b
validateDistributionUrl=true
```

Với Android đổi hai dòng cuối/distributionUrl sang `gradle-9.6.0-bin.zip` và `distributionSha256Sum=bbaeb2fef8710818cf0e261201dab964c572f92b942812df0c3620d62a529a01`. Ngoài `distributionSha256Sum` bảo vệ bản nén Gradle khi tải lần đầu:

1. Sinh dependency locks (`./gradlew dependencies --write-locks` hoặc lock theo configuration cần thiết như runtime/compile classpath) và commit các file lock cùng `gradle/verification-metadata.xml` được sinh bằng `./gradlew <task> --write-verification-metadata sha256` (probe đã chứng minh `--dependency-verification strict` pass với 656 artifact hash-pinned).
2. Khi nâng bất kỳ version nào trong `libs.versions.toml`, phải chạy lại verification ở chế độ `strict` trên CI và kiểm tra diff của lock + SHA-256 không bị chèn entry lạ. Với repository khai báo trong `settings.gradle.kts`, bật `RepositoriesMode.FAIL_ON_PROJECT_REPOS` để module con không tự khai báo repo lạ.

## 9. Python, Go và tương thích ngược `npm run test:sql`

- Script `test:sql` hiện có của repo (đọc trực tiếp từ `package.json`, không sửa) chọn interpreter theo thứ tự: đường dẫn .venv Scripts/python.exe (Windows) hoặc .venv/bin/python (Linux/macOS) trong thư mục worker SQL, cuối cùng mới là `python` trên `PATH`. Đó là lý do chạy `npm run test:sql` trên host không bị nhầm sang Python mặc định `3.14.2` (`C:\Python314\python.exe`), mà dùng `.venv` `3.12.13` (do `uv` tạo, interpreter gốc tại thư mục uv python `cpython-3.12-windows-x86_64-none`).
- Để chứng minh môi trường CI Linux sạch không phụ thuộc `.venv` cục bộ Windows, probe đã chạy một container Python `3.12.16` (`python:3.12.16-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2`) với toàn bộ working tree mount **read-only** (`-v ...:/repo:ro`) và cài `requirements.lock` bằng `--require-hashes` — kết quả **85/85 test pass, exit 0**. Điều này chứng minh `3.12.16` tương thích đầy đủ với `workers/sql` và lock file hash vẫn nguyên hiệu lực trên Linux amd64.
- Tuy nhiên trên chính máy Windows host hiện tại chỉ có `.venv` `3.12.13` (interpreter 3.12 do `uv` quản lý, chưa kiểm tra cài `3.12.16` riêng trên Windows) nên nếu chọn patch container `3.12.16` thì trên máy dev Windows chạy trực tiếp `npm run test:sql` sẽ vẫn dùng `.venv` `3.12.13` trừ khi rebuild `.venv`. Vì cả `3.12.13` lẫn `3.12.16` đều cùng nhánh `3.12` và cùng pass 85/85 test, chốt minor `3.12` là an toàn; khi ghim image container dùng `python:3.12-slim-bookworm` kèm digest của `PYTHON_IMAGE` đã xác minh ở trên (Dockerfile hiện tại của worker nhận `ARG PYTHON_IMAGE` và cài `pip --require-hashes` nên khớp sẵn cơ chế ghim). Việc build image Docker thật của worker bằng Dockerfile repo là `NOT_RUN` (probe chạy container base trực tiếp, không build image đóng gói worker).
- Go: module worker hiện có (tạo bởi phiên chạy song song trong repo tại thời điểm kiểm tra) có dòng `go 1.26` trong `go.mod`; chốt toolchain `go1.26.12` nâng patch từ `1.26.5` đang có trên host, tương thích directive `go 1.26` và nhận đủ bản vá an ninh của nhánh 1.26 tại ngày `2026-12-08`. Các kiểm chứng bắt buộc trên Linux (`go vet ./...`, `go test ./...`, `go test -race ./...`, và test `-tags=integration` với go-judge) theo bảng lệnh CI của plan đều là `NOT_RUN` cho tới khi chạy trên CI Linux sạch.

## 10. Danh sách mục `NOT_RUN` / `NOT_RUN_CI` phải đóng trước khi khóa chính thức

1. **`NOT_RUN_CI` (bắt buộc của plan bước 4):** dựng lại hai Gradle Wrapper riêng (Spring `9.9.4`, Android `9.6.0`) vào cấu trúc project thật của Phase 10/11 và chạy trên GitHub-hosted Linux runner mới (không cache sẵn): Spring `./gradlew test` + `bootJar` + `integrationTest` (Testcontainers PostgreSQL 17.12 với `data_checksums=on`, Flyway `V1+`, jOOQ/JDBC), Android `./gradlew :app:assembleDebug testDebugUnitTest lintDebug`, Python `npm run test:sql` trên runner Linux với Python `3.12.x`, Go `go vet`/`go test`/`go test -race` trên Linux. Sau khi CI sạch pass mới đổi trạng thái cuối của từng mục thành chốt chính thức.
2. **`NOT_RUN` hạ tầng HA & PgBouncer:** dựng cụm Patroni `4.1.6` (3 node + etcd `3.5.37` + watchdog Linux + `synchronous_mode` để đạt `RPO=0`), image PgBouncer biên dịch từ `1.26.2`, kiểm chứng `data_checksums=on` trên volume thật sau restart/replica clone (`pg_basebackup` của Patroni phải kế thừa cụm đã bật checksum — cần đo trên cụm thật), chạy `OJ-DRILL-01/02` và `pgBackRest` PITR.
3. **`NOT_RUN` thiết bị Android & Play:** kiểm kê `ro.build.version.sdk` của thiết bị lớp học để quyết `minSdk` 26/28/29; lấy số liệu % API level chính xác từ Play Console (hoặc trang Dashboard render JS đầy đủ); chạy `connectedDebugAndroidTest` trên AVD `codenavi-*` riêng / thiết bị thật (bao gồm kiểm tra Android 16 behavior changes với `targetSdk=36`); xác minh trên Play Console internal track khi phát hành.
4. **`NOT_RUN` nâng cấp tuỳ chọn:** build Compose BOM `2026.12.00` với `compileSdk` `37.1` sau khi CI cài `platforms;android-37.1`; build Android với Kotlin toolchain Java 21 (không có JDK 21 trên máy hiện tại — máy chỉ có JDK `24`, `25`, `26`).


## Phụ lục: vị trí log bằng chứng trong phiên thực hiện

> Các tệp log và JSON thô dưới đây nằm trong thư mục `plans/` (được gitignore theo quy ước dự án, không commit lên nhánh git), chỉ tồn tại trong workspace làm việc của phiên. Toàn bộ kết quả và phiên bản quan trọng đã được ghi đầy đủ trong tài liệu này.

```text
plans/261226-1624-codenavi-judge-roadmap/reports/phase-09-version-catalog.json
plans/261226-1624-codenavi-judge-roadmap/reports/logs/phase09-versions.log
plans/261226-1624-codenavi-judge-roadmap/reports/phase-09-versions-report.md
plans/261226-1624-codenavi-judge-roadmap/reports/postgresql-backend-architecture.md
plans/261226-1624-codenavi-judge-roadmap/reports/phase-22-report.md
```

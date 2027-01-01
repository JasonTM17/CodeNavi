# Ma trận CI và bằng chứng bản dựng (Phase 95 / TC-95)

Trạng thái mốc: **in-progress / pending** (chưa hoàn thành Phase 95; còn phụ thuộc Phase 06, các nhóm G6 chưa tự động hóa trên CI, `spring-pg17-integration` chưa bọc qua `ci-suite-runner.mjs`/`ci-evidence-gate.mjs`). Cổng `ci-evidence-gate.mjs` (gồm kiểm parity digest fixture/contractVersion xuyên 5 stack), runner `ci-suite-runner.mjs` và toàn bộ 10 job của `.github/workflows/ci.yml` đã chạy thực tế **10/10 `success`** trên GitHub Actions Linux (`main @ 1ffba3218`, run `52680431892`); chưa tuyên bố G6 hoặc toàn bộ Phase 95 đã hoàn tất.

Thành phần cơ chế cổng (bàn giao độc lập, không sửa file hiện hữu):

- Module + CLI: `infra/scripts/gates/ci-evidence-gate.mjs` (ESM thuần Node, không phụ thuộc gói ngoài, không side effect khi import).
- Bộ kiểm chứng TC-95: `tests/infra/ci-evidence-gate.test.mjs` (tự sinh fixture trong thư mục tạm hệ điều hành và dọn sau mỗi ca).

## 1. Kiểm kê trực tiếp `.github/workflows/ci.yml` (tại thời điểm kiểm tra)

Đã đọc trực tiếp `.github/workflows/ci.yml`: file khởi đầu có 3 job gốc `checks`, `browser`, `mongo` (khớp mô tả lịch sử dòng 4719 của kế hoạch), sau đó bổ sung 3 job bằng chứng `contracts-evidence`, `role-split-g5`, `browser-g3-evidence`, 3 job stack `go-worker`, `android-jvm`, `spring-jvm` nối runner TC-95 và job trực tiếp `spring-pg17` (tổng 11 job, đối chiếu chính xác trong khối JSON chuẩn mục 8). Tất cả tham chiếu `uses:` **đã pin bằng commit SHA 40 ký tự hex** (không có `@v4` hay tag trần); mọi dòng `uses:` kết thúc ngay sau SHA theo đúng regex của `tests/infra/folder-layout.test.mjs` (chú thích tag ghi riêng phần văn bản, không nối sau SHA trên cùng dòng). Hiện workflow có đủ **11 job** đối chiếu chính xác trong `catalog.workflow.jobs` mục 8.

### 1.1 Ba job gốc và các job bổ sung

Ngoài ba job gốc trong bảng dưới, workflow hiện có thêm `contracts-evidence`, `role-split-g5`, `browser-g3-evidence`, `go-worker` (chạy `go-vet-test` + `go-race` qua `ci-suite-runner.mjs`, bắt buộc `-v` để parser đếm đủ `--- PASS` thay vì `ZERO_TESTS`, và đặt tường minh `CGO_ENABLED=1` cho `go-race`), `android-jvm` (cài `platforms;android-37.0` + `build-tools;36.0.0`, JDK Temurin 21, chạy `android-debug-checks` và đọc điểm từ `app/build/test-results/testDebugUnitTest/TEST-*.xml` sau khi xóa XML cũ), `spring-jvm` (JDK Temurin 21, chạy `spring-unit-arch`: `./gradlew test :architecture-tests:test :contract-tests:test :app:bootJar`, đọc điểm từ 6 thư mục `build/test-results/test/TEST-*.xml` sau khi xóa XML cũ qua `junitXmlDirs`) và `spring-pg17` (JDK Temurin 21, chạy trực tiếp `./gradlew --no-daemon --max-workers=2 test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar`, chưa nối `ci-suite-runner.mjs` / `ci-evidence-gate.mjs`). `apps/server` đã được track trên HEAD (commit `6c8e358`); `apps/server/gradlew` được đặt bit thực thi trong git để chạy `./gradlew` trên runner Linux sạch. Các job bằng chứng có cổng `ci-evidence-gate.mjs` và upload bằng chứng; bằng chứng GitHub Actions Linux thực tế đã xác nhận **10/10 `success`** trên `main @ 1ffba3218` (run `52680431892`, sau PR #34). Suite `android-connected` (cần emulator/thiết bị), `go-integration` (`-tags=integration`, chưa tách sandbox CI) và `spring-pg17-integration` (dưới dạng suite có cổng `ci-suite-runner.mjs` / `ci-evidence-gate.mjs`) chưa nối vào runner cổng bằng chứng của workflow.

**Ghi nhận điều kiện chạy thật và khoảng trống còn lại trên runner `ubuntu-24.04` (từ audit run `52498459195`):**

- `checks` đã thêm `actions/setup-go` (`1.26.12`, cùng SHA pin với `go-worker`), cài/tìm Chromium và export cả `CODENAVI_CHROMIUM` lẫn `CODENAVI_CHROME_PATH` vào `$GITHUB_ENV` (cũng đồng bộ ở `browser` và `browser-g3-evidence`), đồng thời bảo đảm có `gcc` và đặt `CGO_ENABLED=1` ở bước `npm test` (tăng timeout lên 30 phút).
- **Đã sửa lỗi chuẩn hóa `PATH` chỉ dành cho Windows:** `infra/release/worker-recovery-phase51-audit.mjs` (dòng 13) và `infra/release/sandbox-lifecycle-phase48-audit.mjs` (dòng 14) trước đây xóa mọi biến môi trường khớp `k.toLowerCase() === 'path' && k !== 'Path'` vô điều kiện (làm mất `PATH` trên Linux `ubuntu-24.04` khi gọi `go test -race`); hiện đã guard bằng `process.platform === 'win32'`. Kết quả chạy thật trên GitHub Actions Linux đã xác nhận xanh ở run `52680431892` (`main @ 1ffba3218`, **10/10 jobs `success`**).
- **Phân lane `infra/scripts/gates/test.mjs` (không xóa test, không nới oracle):** `--lane=all` (`npm run test:all`) vẫn chạy toàn bộ **267** file test. Các suite cần Docker/container/Spring+PG17 live được tách vào `--lane=docker` (`npm run test:docker`, **17** test: 7 suite trước đó cộng 10 suite live stack `isolation-limits-phase45.test.mjs`, `job-v1-cross-stack-live.test.mjs`, `judge-live-phase04.test.mjs`, `linux-judge-parity-phase16.test.mjs`, `spring-queue-phase47.test.mjs`, `spring-session-phase10.test.mjs`, `spring-worker-handoff-phase16.test.mjs`, `sql-readonly-phase49.test.mjs`, `sql-sysdesign-live-phase52.test.mjs`, `tutor-ingest-queue-phase83.test.mjs`). Các suite ghim toolchain cục bộ Windows/JDK `25.0.2`/`D:\gradle-home-fresh`/4-toolchain (gồm `javac`/`java`) được tách vào `--lane=host` (`npm run test:host`, **5** test: `mobile-v1.test.mjs`, `pattern-curriculum-69-ext.test.mjs`, `pattern-curriculum-tc69.test.mjs`, `pattern-strategy-tc64.test.mjs`, `tc46-cross-language.test.mjs`). Mặc định `npm test` (`--lane=offline`) chạy **245** file còn lại; `--list` xuất thêm trường `hostIsolated`. Bộ tự kiểm `tests/infra/ci-evidence-gate.test.mjs` và `tests/infra/ci-suite-runner.test.mjs` vẫn giữ nguyên `32/32` ca đạt.
- **Phụ thuộc Docker live của `tests/infra/sql-sysdesign-live-phase52.test.mjs`:** test này đã tách sang `--lane=docker` (vẫn chạy trong `--lane=all`) và yêu cầu Docker daemon có sẵn ảnh pin `postgres:17-bookworm` (`sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`), `mysql:8.4` (`sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00`) và ảnh `codenavi-sandbox:latest` dựng từ `infra/docker/sandbox/Dockerfile.sandbox`. Không bỏ qua/làm yếu test này và không thêm bước Docker đặc quyền thiếu kiểm soát; trên runner chưa có sẵn các ảnh này, suite vẫn ở diện phụ thuộc hạ tầng live Docker (`--lane=docker`). Ghi chú thêm: cả hai digest đều lấy từ `infra/docker/images.lock.json` qua `infra/release/lib/image-pins.mjs` (`sql-sysdesign-live-phase52-audit.mjs` dùng `lockedImageDigest('CODENAVI_POSTGRES_IMAGE')`), evidence đã commit ghi đúng hai digest đó (`postgres@sha256:1eff563f…`, `mysql@sha256:8c233bad…`), và `tests/infra/docker-image-pins.test.mjs` chặn việc pin lại lệch lock.

| Job id | Tên hiển thị | Runner / timeout | Các lệnh chạy thực tế |
|---|---|---|---|
| `checks` | `build, gates, unit, SQL, content` | `ubuntu-24.04` / 30 phút | `actions/setup-go` (`1.26.12`), `npm ci`, bảo đảm Chromium + export `CODENAVI_CHROMIUM`/`CODENAVI_CHROME_PATH`, cài SQL worker theo `requirements.lock`, `npm run build -- --force`, `npm run check`, bảo đảm `gcc` + `CGO_ENABLED=1` rồi `npm test`, `npm run test:sql`, `npm run content:certify`, `npm run test:sysdesign:golden` |
| `browser` | `Chromium E2E` | `ubuntu-24.04` / 25 phút | `npm ci`, bảo đảm Chromium + export `CODENAVI_CHROMIUM`/`CODENAVI_CHROME_PATH`, `npm run test:e2e`, upload artifact `browser-artifacts-${{ github.sha }}` (`if: always()`) |
| `mongo` | `Mongo integration` | `ubuntu-24.04` / 25 phút | `npm ci`, `npm run test:mongo` |
| `spring-jvm` | `Spring Boot build, unit, architecture and contract evidence (TC-95)` | `ubuntu-24.04` / 30 phút | checkout, setup-java Temurin 21, setup-node 24, chạy `ci-suite-runner.mjs --run-suite spring-unit-arch --no-diff-guard` (gộp JUnit XML nhiều module), `ci-evidence-gate.mjs`, upload artifact `ci-evidence-spring-jvm-${{ github.sha }}` (`if: always()`) |
| `spring-pg17` | `Spring Boot PG17 test, architecture, contract, integration and bootJar` | `ubuntu-24.04` / 30 phút | checkout, setup-java Temurin 21, `cd apps/server && ./gradlew --no-daemon --max-workers=2 test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar` (chạy trực tiếp, chưa bọc `ci-suite-runner.mjs`/`ci-evidence-gate.mjs`; đã chạy `success` trên `main @ 1ffba3218`, run `52680431892`) |

Trigger hiện tại: `push` lên `main`, `pull_request` và `workflow_dispatch`; `permissions` chỉ `contents: read`, không dùng `pull_request_target`, có `concurrency` hủy lượt cũ cùng nhánh. Workflow không dùng path-filter ở trigger cho job bắt buộc; các job bằng chứng gọi `ci-suite-runner.mjs` (diff-guard theo `pathPatterns` khi có base SHA) và cổng offline `ci-evidence-gate.mjs` ngay trong job.

### 1.2 Tham chiếu `uses:` thực tế và quy tắc SHA-pinning

Tất cả 34 lời gọi action trong workflow đều dùng các pin commit SHA 40 ký tự sau (đối chiếu chính xác với `catalog.workflow.usesRefs` ở mục 8):

- `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` (10 lần)
- `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` (9 lần)
- `actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065` (1 lần)
- `actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff` (2 lần)
- `actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961` (3 lần)
- `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02` (7 lần)

Ghi chú Node 20 runtime deprecation: GitHub Actions đã cảnh báo deprecation cho runtime Node 20 ở một số action đang pin; các SHA trên được **giữ nguyên có chủ đích** để không phá vỡ chuỗi cung ứng / SHA pin cho tới khi đối chiếu release SHA chính thức mới (ưu tiên nâng cấp qua `.github/dependabot.yml`).

**Quy tắc duy trì và khắc phục (bắt buộc cho mọi job mới):**

1. Mọi action bên thứ ba hoặc mới thêm phải viết dạng `owner/repo@<40-hex-sha>` (SHA commit đầy đủ, hex thường 40 ký tự), kèm chú thích phiên bản tag ngay sau SHA để người đọc tra cứu. Tuyệt đối không dùng `@v4`, `@v1`, `@main` hay tag di động. Chỉ pin SHA từ release chính thức đã đối chiếu trên kho của chính owner đó.
2. Cấm rút lui SHA-pinning khi sửa `ci.yml` ở Phase 06; cổng `tests/infra/folder-layout.test.mjs` sẽ chặn nếu ai đổi sang tag.
3. Bổ sung Dependabot cho GitHub Actions (đề xuất tạo `.github/dependabot.yml` — hiện chưa có trong kho — với `package-ecosystem: "github-actions"`, thư mục `/`, lịch hằng tuần) để Dependabot mở PR nâng cả SHA lẫn chú thích tag an toàn, thay vì sửa SHA thủ công không truy vết. Dependabot cũng nên bật cho npm và pip tại thư mục tương ứng.
4. Giữ nguyên `permissions: contents: read`, cấm `pull_request_target` cho workflow chạy mã PR, giữ `persist-credentials: false` khi checkout để token không bị script lạ đọc.

## 2. Bảng 11 kiểm tra bắt buộc bị thiếu trong `ci.yml`

Cả **11** mục liệt kê ở dòng 4719 của kế hoạch **đều đã tồn tại trong repo hôm nay**: 6 mục tồn tại dưới dạng script trong `package.json` (`EXISTS_SCRIPT`) và 5 mục tồn tại dưới dạng file script chạy trực tiếp bằng Node (`EXISTS_FILE`, chưa có alias npm). Không mục nào là `NOT_FOUND_IN_REPO`. Sau lượt ghép Phase 95 phần offline, **9/11 mục không thuộc G6 đã có trong `ci.yml`** và được chạy qua `ci-suite-runner.mjs` kèm `ci-evidence-gate.mjs` chặn thiếu suite/sai SHA/0 test ngay trong job. Chỉ **2 mục G6** (`test:patterns:live` và `certify:*:local`) vẫn **chưa đưa vào `ci.yml`** vì cần cấu hình sandbox Linux cô lập đã chứng nhận (không dùng `.env` thật, project/network/volume/cổng riêng và 4 toolchain thật); khi chưa đủ điều kiện cổng G6 giữ `BLOCKED_CAPABILITY` chứ không hạ xuống G4 hoặc bỏ qua.

| # | Tên trong kế hoạch (dòng 4719) | Trạng thái kiểm kê | Script `package.json` hoặc đường dẫn file | Stack chính | Cổng | Lệnh chạy | Chủ sở hữu |
|---|---|---|---|---|---|---|---|
| 1 | `test:catalog:browser` | `EXISTS_SCRIPT` | script `test:catalog:browser` (gọi `tests/e2e/catalog-browser.mjs`) | Web | G3 | `npm run test:catalog:browser` | Web Frontend QA |
| 2 | `test:game:browser` | `EXISTS_SCRIPT` | script `test:game:browser` (gọi `tests/e2e/game-browser.mjs`) | Web | G3 | `npm run test:game:browser` | Web Game QA |
| 3 | `test:game:appearance` | `EXISTS_SCRIPT` | script `test:game:appearance` (gọi `tests/e2e/game-appearance.mjs`) | Web | G3 | `npm run test:game:appearance` | Web Game QA |
| 4 | `test:split` | `EXISTS_SCRIPT` | script `test:split` (`node --test tests/api/role-split.integration.ts`) | Web (Node API / lưu trữ) | G5 | `npm run test:split` | Backend Platform QA |
| 5 | `studio-browser.mjs` | `EXISTS_FILE` | `tests/e2e/studio-browser.mjs` (chưa có npm alias) | Web | G3 | `node tests/e2e/studio-browser.mjs` | Pattern Studio Web QA |
| 6 | `contest-browser.mjs` | `EXISTS_FILE` | `tests/e2e/contest-browser.mjs` (chưa có npm alias) | Web | G3 | `node tests/e2e/contest-browser.mjs` | Contest Web QA |
| 7 | `pages-contrast.mjs` | `EXISTS_FILE` | `tests/e2e/pages-contrast.mjs` (chưa có npm alias) | Web | G3 | `node tests/e2e/pages-contrast.mjs` | Design System QA |
| 8 | `editor-layout.mjs` | `EXISTS_FILE` | `tests/e2e/editor-layout.mjs` (chưa có npm alias) | Web | G3 | `node tests/e2e/editor-layout.mjs` | IDE Workspace QA |
| 9 | `design-system-page-browser.mjs` | `EXISTS_FILE` | `tests/e2e/design-system-page-browser.mjs` (chưa có npm alias) | Web | G3 | `node tests/e2e/design-system-page-browser.mjs` | Design System QA |
| 10 | `test:patterns:live` | `EXISTS_SCRIPT` | script `test:patterns:live` (`tests/patterns/catalog-live.integration.ts`) | Web (harness Node) kiểm chứng 4 toolchain mục tiêu | **G6** (không phải G4) | `CODENAVI_LOCAL_PATTERN_CERT=1 npm run test:patterns:live` | Judge Sandbox Lead + QA G6 |
| 11 | `certify:*:local` | `EXISTS_SCRIPT` | 4 script: `certify:algorithm:local`, `certify:sql:local`, `certify:pattern:local`, `certify:judges:local` | Web/Node judge plane + sandbox mục tiêu | **G6** | `npm run certify:algorithm:local`, `certify:sql:local`, `certify:pattern:local`, `certify:judges:local` | Judge Certification Owner |

Lưu ý phân loại cổng đã đối chiếu bảng G1–G7 của kế hoạch: `test:split` thuộc **G5** (lưu trữ, hàng đợi, tách tiến trình); các bộ trình duyệt thuộc **G3**; `test:patterns:live` và nhóm `certify:*:local` thuộc **G6** chứ không phải G4 (G4 chỉ gồm kiểm chứng offline/deterministic như `test:sql`, `content:certify`, `test:sysdesign:golden` và unit pattern). Ghi chú kỹ thuật:

- Năm script `.mjs` ở `tests/e2e/` tự dựng app với `port: 0` (cổng ephemeral do hệ điều hành cấp) và cần Chromium/Playwright (`CODENAVI_CHROMIUM`, `CODENAVI_PLAYWRIGHT_MODULE` nếu máy không tự dò được). Job `browser` hiện chỉ chạy `npm run test:e2e` nên chưa bao phủ 5 script này.
- Nhóm G6 (`test:patterns:live` và `certify:*:local`) theo cảnh báo trong kế hoạch hiện đọc cấu hình môi trường thật và có thể dựng sandbox/tái tạo dịch vụ Docker. Trước khi đưa vào job CI tự động phải tách được tệp cấu hình thử biệt lập (project/network/volume/cổng riêng, không dùng cấu hình thật) và phải chạy trên runner Linux có đủ 4 toolchain thật. Nếu runner chưa đáp ứng điều kiện cô lập thì kết quả ghi `BLOCKED_CAPABILITY` và **chặn** cổng G6 — không được bỏ qua (`skipped`) hay hạ xuống G4 để lấy màu xanh. Khi chưa đưa G6 lên chạy tự động được, trạng thái Phase 95 phải giữ `in-progress`/`pending`.

## 3. Ma trận kích hoạt theo đường dẫn cho 5 stack

Nguyên tắc chọn suite:

- Dùng danh sách đường dẫn thay đổi của PR (diff từ merge-base tới head SHA của chính lượt chạy) đối chiếu `pathPatterns` của từng suite trong catalog để lập `expectedSuites`. Các suite có `required: true` và `pathPatterns` luôn khớp (hoặc thuộc tập nền bắt buộc) thì bắt buộc có mặt trong bằng chứng.
- Không dùng `paths-ignore` ở trigger cấp workflow để loại bỏ hẳn job bắt buộc (tránh trạng thái "skipped check" được coi là pass trên GitHub branch protection). Thay vào đó job luôn khởi tạo, tính ma trận `expectedSuites` rồi chỉ chạy các runner tương ứng; cuối cùng gọi `ci-evidence-gate.mjs` đối soát danh sách thực chạy với danh sách `expectedSuites` và SHA bản dựng.
- Đổi bất kỳ file nào trong `packages/contracts/**` (hoặc hợp đồng OpenAPI/transport chung) phải kích hoạt đồng thời **shared contract suites** và các suite hợp đồng biên của **cả 5 stack**, không chỉ stack sở hữu file vừa đổi.

### 3.1 Bảng ánh xạ path-trigger → bộ suite bắt buộc

| Stack | Đường dẫn kích hoạt chính | Suite bắt buộc (suite id trong catalog) | Nội dung kiểm tra và lệnh đích | Trạng thái hạ tầng tại thời điểm đọc repo |
|---|---|---|---|---|
| Web | `apps/web/**`, `content/game/**`, `package.json`, `apps/api/**` (khi đổi API cho web) | `node-check`, `node-unit`, `web-catalog-browser`, `web-game-browser`, `web-game-appearance`, `web-studio-browser`, `web-contest-browser`, `web-pages-contrast`, `web-editor-layout`, `web-design-system-browser` (+ `web-role-split` khi đổi tiến trình/lưu trữ, + G6 suites khi đổi judge/content certified) | `npm run check`, `npm test` cùng các lệnh G3/G5 ở mục 2. Trên hệ Spring đích phải chạy G3 trỏ vào URL Spring đã xác nhận, không chỉ Node mặc định. | Các lệnh npm và file tồn tại; chưa có mặt trong `ci.yml`. |
| Spring | apps/server/** (+ `packages/contracts/**` qua shared trigger) | `spring-unit-arch`, `spring-pg17-integration` (+ `contracts-compat`) | Từ apps/server: `./gradlew test :architecture-tests:test :contract-tests:test :app:bootJar`; task `./gradlew :app:integrationTest` (sourceSet `integrationTest` và task đã khai báo trong apps/server/app/build.gradle.kts). Bắt buộc: **Testcontainers PostgreSQL 17** + **Flyway `V0001..V0016`** chạy sạch từ schema trống + nạp 99 bài từ Git + **`pg_dump`/`pg_restore` với `search_path=''` kiểm `platform.immutable_unaccent` không lỗi** (TC-43) + **`amcheck` (`bt_index_check`) 0 lỗi** + **`EXPLAIN (ANALYZE, BUFFERS)` 0 Seq Scan** trên 9 truy vấn nóng + **jOOQ codegen parity** (sinh lại mã từ schema đã migrate rồi `diff` phải sạch, cấm lệch codegen giữa máy dev và CI). Anti-NO-SOURCE/anti-skip: Gradle không được báo task bắt buộc `NO-SOURCE` hoặc skip. | `apps/server` đã được track trên HEAD (commit `6c8e358`), hiện có 16 migration `V0001..V0016`. `spring-unit-arch` đã nối vào job chặn `spring-jvm` (JDK Temurin 21, `./gradlew test :architecture-tests:test :contract-tests:test :app:bootJar`, gộp XML từ 6 thư mục `apps/server/**/build/test-results/test` qua `junitXmlDirs`, cổng bằng chứng + artifact 14 ngày; `apps/server/gradlew` có bit thực thi; job `spring-jvm` đã chạy `success` trên `main @ 1ffba3218`, run `52680431892`). Job `spring-pg17` đã có trong `ci.yml` và chạy trực tiếp `./gradlew --no-daemon --max-workers=2 test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar` (`success` trên `main @ 1ffba3218`, run `52680431892`), nhưng `spring-pg17-integration` **chưa nối vào `ci-suite-runner.mjs` / `ci-evidence-gate.mjs`** (kiểm tra của `tests/infra/ci-evidence-gate.test.mjs` vẫn giữ phạm vi `spring-jvm` tách biệt khỏi Docker integration). `contract-tests` có `FixtureDigestParityTest` kiểm lock digest fixture xuyên stack. **jOOQ plugin/codegen chưa khai báo trong apps/server** (đang dùng Spring JDBC `JdbcClient`) nên jOOQ codegen parity vẫn là khoảng trống phải bổ sung trước nghiệm thu đầy đủ mốc 95. |
| Android | `apps/android/**` (+ `packages/contracts/**` khi đổi wire contract) | `android-debug-checks`, `android-connected` (+ `contracts-compat` cho parity JSON/codec) | Từ apps/android: `./gradlew :app:assembleDebug testDebugUnitTest lintDebug` rồi `./gradlew connectedDebugAndroidTest` trên thiết bị/emulator đã chọn; `./gradlew :app:bundleRelease` trong môi trường ký được duyệt (debug không thay release). Kiểm migration DAO, quyền, deep/app links, token. | Project `apps/android` đã được track trên `main` (commit `369b6a6`): `android-debug-checks` chạy trong job chặn `android-jvm` và đọc số test từ JUnit XML `app/build/test-results/testDebugUnitTest/TEST-*.xml` sau khi xóa XML cũ (29 test JVM/Robolectric ở lượt đo local; job `android-jvm` đã chạy `success` trên `main @ 1ffba3218`, run `52680431892`). `android-connected` (`connectedDebugAndroidTest` trên emulator/thiết bị) chưa có trong job chặn của `ci.yml` và `NOT_RUN` trên host này; `bundleRelease` cần môi trường ký được duyệt. |
| Go | `workers/go-runner/**`, `packages/judge-patterns/**` (+ `packages/contracts/**`) | `go-vet-test`, `go-race`, `go-integration` (+ `patterns-live-g6`, `certify-*` theo tác động) | Từ workers/go-runner trên runner Linux có sandbox thật: `go vet ./...`, `go test ./...`, `go test -race ./...`, `go test -tags=integration ./...` (go-judge thật, lỗi worker, dọn tài nguyên, hủy). Báo cáo test count > 0 cho từng gói bắt buộc, không chấp nhận `[no test files]` ở gói bắt buộc. | `workers/go-runner` đã được track trên `main` (commit `4fbedd50`): `go-vet-test` và `go-race` (dùng `go test -v` để bộ đếm đọc được `--- PASS`) đã chạy trong job `go-worker` của `ci.yml` (43 test local lượt đo trước commit `8376c81`; job `go-worker` đã chạy `success` trên `main @ 1ffba3218`, run `52680431892`). `go-integration` (`-tags=integration` cần go-judge Linux sandbox thật) chưa nằm trong job chặn `ci.yml` và giữ trạng thái `NOT_RUN_EXTERNAL_SANDBOX` trên host Windows; script executor Node không thay thế bằng chứng go-judge G6. |
| Python | `workers/sql/**`, `tests/sql/**`, `requirements` lock của SQL worker (+ `packages/contracts/**` cho codec) | `python-sql`, `python-codec` (+ `certify-sql-local` ở G6 khi đổi thực thi chấm) | Từ gốc: `npm run test:sql` (chạy `python -m unittest discover -s tests/sql -p test_*.py -v` với `PYTHONPATH` trỏ `workers/sql/src`, phủ các file trong `tests/sql/` gồm `test_contract_transport.py` cho transport/hợp đồng). Bổ sung test codec cho hợp đồng mới đối chiếu `packages/contracts/fixtures/compat/wire-codecs.json` và `tests/contracts/protocol.test.cjs` (`python-codec`). Ở G6 chạy thêm `certify:sql:local` trong cấu hình cô lập trên worker thật. | `npm run test:sql` và thư mục `tests/sql` tồn tại và đang chạy trong job `checks`; `certify:sql:local` tồn tại trong `package.json` nhưng chưa có trong `ci.yml`. |

### 3.2 Hợp đồng dùng chung bắt buộc (`packages/contracts/**`)

Bất kỳ thay đổi nào dưới `packages/contracts/**` (kể cả snapshot trong `packages/contracts/fixtures/compat/`) đều kích hoạt tối thiểu:

1. `contracts-compat` — chạy `node --test tests/contracts/protocol.test.cjs tests/contracts/api-evolution-tc22.test.mjs tests/contracts/fixture-parity.test.mjs` (protocol codec, ca tương thích ngược TC-22 và parity digest fixture xuyên stack) và đối chiếu snapshot trong `packages/contracts/fixtures/compat/` (`openapi-v1-prod-snapshot.json`, `route-snapshot.json`, `tc22-cases.json`, `wire-codecs.json`). Cấm tự động ghi đè snapshot chuẩn để bỏ qua lỗi parity trong CI (không truyền cờ update/generate khi chạy cổng PR).
2. `spring-pg17-integration` (module `:contract-tests:test` + OpenAPI parity) và codec Android (apps/android khi tồn tại) — mọi consumer của hợp đồng phải chứng minh đọc/ghi được cùng phiên bản.
3. `python-codec` và `go-vet-test`/`go-integration` cho worker codec tương ứng khi contract thay đổi wire format.
4. **Đã nối parity digest fixture xuyên 5 stack (offline):** `packages/contracts/fixture-parity-v1.json` khóa `contractVersion` và digest SHA-256 LF-normalized của 3 bundle `compat` (4 tệp), `judging` (18 tệp), `mobile-v1` (8 tệp) cùng digest tổ hợp `combinedSha256`. Mỗi stack có consumer/test xác minh cùng lock: Web/Node (`tests/contracts/fixture-parity.test.mjs` + `mobile-v1.test.mjs`), Spring (`apps/server/contract-tests/src/test/kotlin/vn/codenavi/contracts/FixtureDigestParityTest.kt`), Android (`apps/android/app/src/test/java/dev/codenavi/app/testing/FixtureParityLockTest.kt` + `MobileV1Corpus.kt`), Go (`workers/go-runner/internal/workerproto/fixture_parity_test.go`), Python (`tests/sql/test_contract_transport.py`). Runner kiểm lock trước khi chạy (lệch lock → lỗi nội bộ exit 2), ghi `fixtureDigest` + `contractVersion` vào từng record và manifest `policy` (`fixtureDigest`, `contractVersion`, `requireFixtureParity: true`); cổng trả `FIXTURE_PARITY_MISMATCH`/`CONTRACT_VERSION_MISMATCH` khi lệch giữa các stack hoặc khác policy pin. Các stack vẫn phải chạy trên **cùng SHA commit** và **cùng phiên bản hợp đồng**; lệch digest fixture giữa hai stack là lỗi parity, không phải hai kết quả độc lập đều pass.

## 4. Quy tắc cổng bằng chứng (`ci-evidence-gate.mjs`)

### 4.1 Cách gọi CLI

```sh
node infra/scripts/gates/ci-evidence-gate.mjs --manifest manifest.json --evidence-dir evidence/
```

Tệp manifest JSON tối thiểu:

```json
{
  "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "commitTimestamp": "2027-01-15T00:00:00.000Z",
  "suites": [
    { "id": "web-catalog-browser", "required": true, "pathPatterns": ["apps/web/**"], "allowSkipped": false }
  ],
  "policy": { "maxAgeMs": 3600000, "allowSkipped": false }
}
```

Trong thư mục bằng chứng, cổng chấp nhận đồng thời hai dạng:

- Bản ghi JSON (`<suiteId>.json`) với cấu trúc `{ suiteId, sha, exitCode, tests, pass, fail, skipped, todo, startedAt, digest?, contractVersion?, fixtureDigest? }`. Runner TC-95 luôn điền `contractVersion` và `fixtureDigest` tính từ lock `packages/contracts/fixture-parity-v1.json`; manifest policy tương ứng có `{ fixtureDigest, contractVersion, requireFixtureParity: true }`. Với suite Gradle nhiều module, catalog khai báo `junitXmlDirs` để runner xóa `TEST-*.xml` cũ và cộng dồn XML mới từ mọi thư mục (không đọc log console Gradle làm số test). Bản ghi JSON có thể kèm `logFile` trỏ tới tệp log cùng thư mục; trường `log` (chuỗi log nhúng sẵn) cũng được đối chiếu chéo số lượng test và SHA trong log.
- Tệp `.tap` hoặc `.log` thuần văn bản: cổng tự phân tích tổng kết Node spec reporter (`ℹ tests N`, `ℹ pass N`, `ℹ fail N`, `ℹ skipped N`, `ℹ todo N`), TAP v13 (`1..N`, `# tests N`, `# pass N`, `# fail N`, `# skipped N`) hoặc JUnit XML (`<testsuite tests="..." failures="..." skipped="...">`), tự bỏ mã màu ANSI `\x1b[...m`. Metadata trong header log dùng dòng comment `# sha: <40hex>`, `# suite: <id>`, `# exitCode: <n>`, `# startedAt: <ISO-8601>`, `# digest: <sha256hex>`.

Mã thoát CLI: `0` khi toàn bộ điều kiện đạt (`ok: true`), `1` khi bị chặn (`ok: false`, bao gồm lỗi đọc manifest/bằng chứng — fail-closed). Hàm `evaluateEvidence` luôn trả `{ ok, exitCode, reasons }` thuần túy và chỉ dùng đồng hồ hệ thống khi caller không truyền `nowMs`.

### 4.2 Mã lý do máy đọc được (reason codes)

| Code | Điều kiện kích hoạt | Vì sao exitCode 0 của runner vẫn bị chặn |
|---|---|---|
| `MISSING_SUITE` | Suite `required: true` không có bản ghi nào trong evidence | Runner chỉ chạy các suite khác và thoát 0, cổng đối chiếu tập kỳ vọng nên phát hiện suite bị bỏ rơi. |
| `SHA_MISMATCH` | `record.sha`, SHA trong header log (`logSha`) hoặc `reportSha` khác `expectedSha` (hoặc thiếu SHA); hoặc `manifest.sha` lệch `expectedSha` truyền từ CI (`GITHUB_SHA`) | Bằng chứng của commit trước được tái dùng hợp lệ về exitCode nhưng sai bản ứng viên. |
| `ZERO_TESTS` | `tests === 0` hoặc thiếu số test hợp lệ (bao gồm TAP `1..0`, `ℹ tests 0`, JUnit `tests="0"`) | Nhiều test runner trả 0 khi filter không khớp ca nào hoặc file test bị exclude sạch. |
| `SUITE_EXIT_NONZERO` | `exitCode !== 0` (hoặc thiếu `exitCode` numeric) | Bắt buộc kiểm cả hai chiều: pass count không che được exit code lỗi, exit code 0 cũng không che được các lỗi dưới đây. |
| `UNEXPECTED_FAILURES` | `fail > 0` hoặc `failed > 0` dù `exitCode === 0` | Chặn trình chạy gọi qua wrapper nuốt mã lỗi hoặc parser lỗi làm tổng kết exit sai. |
| `FORBIDDEN_SKIP` | Suite bắt buộc có `skipped > 0` hoặc `todo > 0` mà không được cho phép rõ ràng | Mặc định `allowSkipped: false` cho required. Chỉ cho phép qua `allowSkipped: true` tường minh hoặc khai báo trong `policy.allowedSkips` có `reason` bắt buộc, ràng buộc được `suiteId`, `platform` và `maxSkipped` (ví dụ test POSIX-only bỏ qua trên Windows). |
| `DIGEST_MISMATCH` | `policy.digests[suiteId]` hoặc `suite.digest` pin digest mà `record.digest` khác/thiếu; `policy.fixtureDigest` pin mà `record.fixtureDigest` khác/thiếu/không đúng 64 hex; hoặc `logSha256` khai báo không khớp SHA-256 thật của `record.log` | Phát hiện log/artifact bị sửa sau khi chạy, ghép log từ hai lượt khác nhau hoặc bằng chứng chạy trên bộ fixture khác. |
| `FIXTURE_PARITY_MISMATCH` | Các record trong cùng manifest có `fixtureDigest` khác nhau (lệch giữa các stack), hoặc `requireFixtureParity` bật mà record thiếu `fixtureDigest` | Lệch digest fixture giữa hai stack là lỗi parity, không phải hai kết quả độc lập đều pass. |
| `CONTRACT_VERSION_MISMATCH` | `record.contractVersion` khác `policy.contractVersion` pin, thiếu khi `requireFixtureParity` bật, hoặc khác nhau giữa các record | Bằng chứng của hai phiên bản hợp đồng khác nhau không được ghép chung một manifest. |
| `STALE_EVIDENCE` | `clockMs - startedAt > policy.maxAgeMs`, hoặc `startedAt` trước `commitTimestamp`/`commitTimestampMs` của manifest, hoặc thiếu `startedAt` khi policy yêu cầu độ tươi | Bằng chứng cũ không thuộc vòng đờii bản dựng hiện tại bị loại. Đồng hồ tiêm qua `nowMs` để kiểm thử tất định. |
| `DUPLICATE_SUITE` | Nhiều bản ghi cùng `suiteId` mặc định (kể cả 1 fail + 1 pass sau đó); chỉ được phép khi `policy.allowRerunById: true` và mọi bản ghi có metadata `attempt`/`attemptId`/`runId` duy nhất — khi đó chọn attempt cao nhất | Cấm ghi đè ngầm một lượt fail bằng một file pass giả chép vào cùng tên suite. |

Quy tắc platform-conditioned skip (ví dụ POSIX-only chạy trên Windows): khai báo trong manifest/policy, không nằm trong mã runner tự quyết:

```json
{
  "allowSkipped": false,
  "platform": "win32",
  "allowedSkips": [
    { "suiteId": "posix-only", "platform": "win32", "reason": "POSIX-only signal semantics unavailable on Windows", "maxSkipped": 1 }
  ]
}
```

Khi chạy trên Linux (`platform` của record là `linux`) cùng khai báo trên không áp dụng nên `skipped > 0` vẫn bị `FORBIDDEN_SKIP`.

## 5. Quy tắc vô hiệu hóa bằng chứng cũ

Một bản ghi bằng chứng chỉ còn hiệu lực khi thỏa mãn đồng thời tất cả khóa định danh sau; thay đổi bất kỳ khóa nào làm bằng chứng cũ **vô hiệu ngay lập tức** và bắt buộc chạy lại suite tương ứng trên bản dựng mới:

1. **Đổi SHA commit (`sha`)**: bao gồm cả push mới vào nhánh PR (kể cả merge commit mới tạo bởi GitHub khi PR cập nhật). Mọi suite chạy trên SHA cũ đều trả `SHA_MISMATCH` khi đối chiếu `GITHUB_SHA` mới. Cấm trộn bằng chứng của hai SHA khác nhau trong cùng một manifest.
2. **Đổi runtime / toolchain / image môi trường**: phiên bản Node, Python, JDK/Spring Boot/Kotlin, Gradle, Android SDK/AGP/NDK, Go toolchain; digest image Docker của runner, PostgreSQL (`postgres:17...` pin digest), go-judge/sandbox image; phiên bản OS runner chính (`ubuntu-24.04` vs runner khác) hoặc chế độ sandbox (`CODENAVI_LOCAL_PATTERN_CERT`, cấu hình cô lập). Ghi các giá trị này vào `runtimeFingerprint` và pin `digest` trong policy (`policy.digests[suiteId]`) — digest môi trường đổi làm `policy.digests` không còn khớp hoặc manifest mới bắt buộc chạy lại.
3. **Đổi `policyVersion`**: hiện tại `policyVersion: 1` (trong khối JSON chuẩn ở mục 8). Khi đổi danh sách suite bắt buộc, thay đổi rule `allowSkipped`/`allowedSkips`, `maxAgeMs` hoặc siết digest/SHA policy thì tăng `policyVersion`. Pipeline phải ghi `policyVersion` vào manifest/evidence và từ chối mọi evidence thu thập dưới policy version cũ hơn. Đổi `contractVersion` hoặc bất kỳ tệp nào trong bundle fixture cũng làm `fixtureDigest` đổi và vô hiệu evidence cũ (`DIGEST_MISMATCH`/`FIXTURE_PARITY_MISMATCH`).
4. **Quá tuổi tối đa (`maxAgeMs`) hoặc chạy trước commit**: evidence có `startedAt` quá cũ so với `nowMs` hoặc trước thời điểm commit của chính bản ứng viên bị `STALE_EVIDENCE` — chặn kiểu "lấy log chạy tay từ hôm qua ghép vào PR hôm nay".
5. **Thay đổi nội dung đề/fixture/dữ liệu seed hoặc hợp đồng** (`content/**`, `packages/contracts/fixtures/**`, migration Flyway): vô hiệu bằng chứng G4/G6 và `contracts-compat` của phiên bản dữ liệu cũ, kể cả khi SHA commit của code runtime chưa đổi.

Không bao giờ tự động rerun vô hạn để lấy pass. Chỉ khi `policy.allowRerunById` bật tường minh và có `attempt` tăng dần mới chọn lượt mới nhất; mặc định mọi duplicate bị `DUPLICATE_SUITE` chặn.

## 6. Bảng điều hướng chủ xử lý (owner routing) khi ca thiếu hoặc bị chặn

| Ca thiếu / lỗi cổng | Suite / phạm vi liên quan | Chủ xử lý chính (Owner) | Chủ phối hợp | Hành động bắt buộc trước khi mở lại cổng |
|---|---|---|---|---|
| Thiếu 5 bộ browser `.mjs` (`studio`, `contest`, `pages-contrast`, `editor-layout`, `design-system-page-browser`) hoặc 3 script G3 trong CI | Web G3 | Web Frontend QA Lead | CI/DevOps owner | Bổ sung các bước chạy script tương ứng vào job `browser` (hoặc job path-trigger mới) và ghi JSON/TAP evidence kèm `# sha` + exitCode vào artifact; đảm bảo Chromium sẵn sàng. |
| Thiếu `test:split` trong CI / thiếu bằng chứng G5 | `web-role-split` (G5) | Backend Platform QA | CI owner | Chạy `npm run test:split` trên môi trường tách tiến trình thử và nộp evidence; không suy từ `npm test` đơn tiến trình. |
| Thiếu hoặc `BLOCKED_CAPABILITY` ở `test:patterns:live` / `certify:*:local` | G6 (không phải G4) | Judge Sandbox Lead | QA G6 + Infra | Chuẩn bị môi trường cô lập có 4 toolchain thật + Docker sandbox riêng, cấu hình thử biệt lập không dùng `.env` thật; chạy 4 script `certify:*:local` và `test:patterns:live`. Chưa đủ điều kiện phải ghi `BLOCKED_CAPABILITY` và giữ chặn mốc. |
| `MISSING_SUITE` ở suite Spring (`spring-*`) hoặc migration V0001..V0016 thiếu | Spring / G1, G5, G6 | Spring Backend Lead | DB/PostgreSQL owner | Kiểm job `spring-jvm` (`spring-unit-arch`: `./gradlew test :architecture-tests:test :contract-tests:test :app:bootJar`) trên SHA ghép; nối `spring-pg17-integration` (`:app:integrationTest` trên Testcontainers PG 17) vào `ci-suite-runner.mjs` / `ci-evidence-gate.mjs` khi môi trường Docker/Testcontainers trên GitHub Actions được duyệt. |
| Thiếu chứng cứ `pg_dump`/`pg_restore` `immutable_unaccent`, `amcheck` hoặc jOOQ codegen parity | `spring-pg17-integration` | PostgreSQL/DB Lead | Spring Backend Lead | Chạy `spring-pg17-integration` trên runner có Docker/Testcontainers; bổ sung task jOOQ codegen + diff parity vào apps/server; ghi log không có lỗi và exitCode thật. |
| Thiếu suite Android khi diff chạm `apps/android/**` | `android-debug-checks`, `android-connected` | Android Lead (Phase 11–14) | Mobile QA | Tạo/đưa project apps/android vào tree; chạy `assembleDebug`, `testDebugUnitTest`, `lintDebug`, `connectedDebugAndroidTest` trên thiết bị/emulator và pin thiết bị vào evidence. |
| Thiếu suite Go khi diff chạm `workers/go-runner/**` hoặc hợp đồng runner | `go-vet-test`, `go-race`, `go-integration` | Go Runner Lead (Phase 16) | Judge Sandbox Lead | Tạo workers/go-runner; chạy vet/test/test `-race`/`-tags=integration` trên Linux có go-judge thật; chặn khi 0 test. |
| Lỗi Python SQL / codec (`python-sql`, `python-codec`) | Python G4 / G6 | SQL Worker Owner | Python/Contract QA | Sửa worker/codec theo hợp đồng, chạy `npm run test:sql` và bổ sung unit test codec mới vào `tests/sql/`; không nới comparator để che lỗi. |
| Lỗi `SHA_MISMATCH` hoặc `STALE_EVIDENCE` trên mọi stack | Cross-stack CI integrity | CI/DevOps owner | QA cổng G1–G6 | Chạy lại đúng workflow trên head SHA mới nhất, truyền `GITHUB_SHA` qua `--expected-sha` hoặc `policy.expectedSha`, tải artifact từ đúng run-id của SHA đó; điều tra mọi dấu hiệu ghép artifact tay. |
| Lỗi `ZERO_TESTS`, `UNEXPECTED_FAILURES`, `FORBIDDEN_SKIP`, `DUPLICATE_SUITE` | Suite id được nêu trong `reasons` | Chủ suite tương ứng trong mục 2–3 | QA Gatekeeper | Sửa filter/test command hoặc mã runner nuốt lỗi; bổ sung khai báo skip có lý do vào policy nếu thuộc platform-conditioned hợp lệ (cần review của QA Gatekeeper). |
| Thiếu/thay đổi hợp đồng chung `contracts-compat` | `contracts-compat` (mọi stack) | API/Contracts Owner (Phase 09) | Đại diện cả 5 stack | Chạy lại parity snapshot và tất cả consumer contract suites trên cùng SHA; cập nhật `packages/contracts/fixture-parity-v1.json` cùng lúc khi đổi fixture và đồng bộ test 5 stack; thay đổi breaking phải qua phê duyệt hợp đồng, không cập nhật snapshot tự động. |
| `FIXTURE_PARITY_MISMATCH` / `CONTRACT_VERSION_MISMATCH` / `DIGEST_MISMATCH` do `fixtureDigest` | Cross-stack fixture parity (cả 5 stack) | API/Contracts Owner (Phase 09) | Chủ 5 stack + QA Gatekeeper | Không trộn evidence khác bộ fixture/phiên bản hợp đồng; cập nhật `fixture-parity-v1.json` từ đúng cây nguồn, chạy lại `node --test tests/contracts/fixture-parity.test.mjs`, test fixture của 4 stack còn lại và toàn bộ suite trên cùng SHA. |

## 7. Ghi chú về đăng ký layout test khi ghép

`tests/infra/folder-layout.test.mjs` mục `INFRA_SCRIPT_GROUPS.gates` đã đăng ký đủ hai script mới: `ci-evidence-gate.mjs` và `ci-suite-runner.mjs` (cùng `boundaries.mjs`, `check-doc-links.mjs`, `check.mjs`, `test.mjs`). Mọi script mới thêm sau này trong `infra/scripts/gates/` phải cập nhật allowlist này đồng bộ. Các lệnh test tự kiểm chạy trực tiếp bằng `node --test tests/infra/ci-evidence-gate.test.mjs tests/infra/ci-suite-runner.test.mjs tests/contracts/fixture-parity.test.mjs` và qua suite `ci-evidence-self-test` / `contracts-compat` trong job `contracts-evidence`.

## 8. Catalog bằng máy đọc được (canonical JSON)

Khối JSON dưới đây là nguồn chuẩn duy nhất mà `tests/infra/ci-evidence-gate.test.mjs` đọc để kiểm chứng chéo với `ci.yml`, `package.json`, hệ thống tệp và chính `evaluateEvidence`/CLI của `ci-evidence-gate.mjs`, tránh lệch giữa tài liệu và mã.

```json
{
  "policyVersion": 1,
  "allowedSkips": [
    {
      "suiteId": "android-debug-checks",
      "reason": "AndroidSpringLiveCompatibilityTest#liveSpringLoginBookmarkAndExistingClientCompatibility is an opt-in Phase 77 live Spring probe gated on CODENAVI_TC77_SPRING_URL",
      "maxSkipped": 1
    },
    {
      "suiteId": "go-vet-test",
      "reason": "TestLiveSpringQueueProbe (workers/go-runner/internal/tc47probe/probe_test.go:358) is an opt-in live probe gated on CODENAVI_TC47_SPRING_URL / CODENAVI_TC47_WORKER_TOKEN / CODENAVI_TC47_PG_CONTAINER / CODENAVI_TC47_RESULT_JSON",
      "maxSkipped": 1
    },
    {
      "suiteId": "go-race",
      "reason": "TestLiveSpringQueueProbe (workers/go-runner/internal/tc47probe/probe_test.go:358) is an opt-in live probe gated on CODENAVI_TC47_SPRING_URL / CODENAVI_TC47_WORKER_TOKEN / CODENAVI_TC47_PG_CONTAINER / CODENAVI_TC47_RESULT_JSON",
      "maxSkipped": 1
    }
  ],
  "workflow": {
    "path": ".github/workflows/ci.yml",
    "jobs": [
      "checks",
      "browser",
      "mongo",
      "contracts-evidence",
      "role-split-g5",
      "browser-g3-evidence",
      "go-worker",
      "android-jvm",
      "spring-jvm",
      "spring-pg17",
      "tutor-index-worker"
    ],
    "allActionsShaPinned": true,
    "usesRefs": [
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065",
      "actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961",
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
      "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-java@b6effb05e454b25005698d916606bdc6ffcbf961",
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      "actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065"
    ]
  },
  "missingChecks": [
    {
      "name": "test:catalog:browser",
      "status": "EXISTS_SCRIPT",
      "npmScript": "test:catalog:browser",
      "file": "tests/e2e/catalog-browser.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Web Frontend QA",
      "commands": [
        "npm run test:catalog:browser"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-catalog-browser"
      ]
    },
    {
      "name": "test:game:browser",
      "status": "EXISTS_SCRIPT",
      "npmScript": "test:game:browser",
      "file": "tests/e2e/game-browser.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Web Game QA",
      "commands": [
        "npm run test:game:browser"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-game-browser"
      ]
    },
    {
      "name": "test:game:appearance",
      "status": "EXISTS_SCRIPT",
      "npmScript": "test:game:appearance",
      "file": "tests/e2e/game-appearance.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Web Game QA",
      "commands": [
        "npm run test:game:appearance"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-game-appearance"
      ]
    },
    {
      "name": "test:split",
      "status": "EXISTS_SCRIPT",
      "npmScript": "test:split",
      "file": "tests/api/role-split.integration.ts",
      "stack": "Web",
      "gate": "G5",
      "owner": "Backend Platform QA",
      "commands": [
        "npm run test:split"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-role-split"
      ]
    },
    {
      "name": "studio-browser.mjs",
      "status": "EXISTS_FILE",
      "npmScript": null,
      "file": "tests/e2e/studio-browser.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Pattern Studio Web QA",
      "commands": [
        "node tests/e2e/studio-browser.mjs"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-studio-browser"
      ]
    },
    {
      "name": "contest-browser.mjs",
      "status": "EXISTS_FILE",
      "npmScript": null,
      "file": "tests/e2e/contest-browser.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Contest Web QA",
      "commands": [
        "node tests/e2e/contest-browser.mjs"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-contest-browser"
      ]
    },
    {
      "name": "pages-contrast.mjs",
      "status": "EXISTS_FILE",
      "npmScript": null,
      "file": "tests/e2e/pages-contrast.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Design System QA",
      "commands": [
        "node tests/e2e/pages-contrast.mjs"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-pages-contrast"
      ]
    },
    {
      "name": "editor-layout.mjs",
      "status": "EXISTS_FILE",
      "npmScript": null,
      "file": "tests/e2e/editor-layout.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "IDE Workspace QA",
      "commands": [
        "node tests/e2e/editor-layout.mjs"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-editor-layout"
      ]
    },
    {
      "name": "design-system-page-browser.mjs",
      "status": "EXISTS_FILE",
      "npmScript": null,
      "file": "tests/e2e/design-system-page-browser.mjs",
      "stack": "Web",
      "gate": "G3",
      "owner": "Design System QA",
      "commands": [
        "node tests/e2e/design-system-page-browser.mjs"
      ],
      "inCurrentCiWorkflow": true,
      "ciSuiteIds": [
        "web-design-system-browser"
      ]
    },
    {
      "name": "test:patterns:live",
      "status": "EXISTS_SCRIPT",
      "npmScript": "test:patterns:live",
      "file": "tests/patterns/catalog-live.integration.ts",
      "stack": "Web",
      "gate": "G6",
      "owner": "Judge Sandbox Lead",
      "commands": [
        "CODENAVI_LOCAL_PATTERN_CERT=1 npm run test:patterns:live"
      ],
      "inCurrentCiWorkflow": false
    },
    {
      "name": "certify:*:local",
      "status": "EXISTS_SCRIPT",
      "npmScript": null,
      "npmScripts": [
        "certify:algorithm:local",
        "certify:sql:local",
        "certify:pattern:local",
        "certify:judges:local"
      ],
      "file": null,
      "files": [
        "infra/scripts/certify/certify-local-algorithm.mjs",
        "infra/scripts/certify/certify-local-sql.mjs",
        "infra/scripts/certify/certify-local-pattern.mjs",
        "infra/scripts/certify/certify-local-judges.mjs"
      ],
      "stack": "Web",
      "gate": "G6",
      "owner": "Judge Certification Owner",
      "commands": [
        "npm run certify:algorithm:local",
        "npm run certify:sql:local",
        "npm run certify:pattern:local",
        "npm run certify:judges:local"
      ],
      "inCurrentCiWorkflow": false
    }
  ],
  "suites": [
    {
      "id": "node-check",
      "required": true,
      "stack": "Web",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "package.json",
        "infra/**",
        "packages/**",
        "apps/**"
      ],
      "npmScript": "check",
      "commands": [
        "npm run check"
      ]
    },
    {
      "id": "node-unit",
      "required": true,
      "stack": "Web",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "package.json",
        "apps/**",
        "packages/**",
        "tests/**"
      ],
      "npmScript": "test",
      "commands": [
        "npm test"
      ]
    },
    {
      "id": "contracts-compat",
      "required": true,
      "stack": "Web",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "packages/contracts/**"
      ],
      "npmScript": null,
      "file": "tests/contracts/protocol.test.cjs",
      "files": [
        "tests/contracts/api-evolution-tc22.test.mjs",
        "tests/contracts/fixture-parity.test.mjs",
        "packages/contracts/fixtures/compat/wire-codecs.json"
      ],
      "commands": [
        "node --test tests/contracts/protocol.test.cjs tests/contracts/api-evolution-tc22.test.mjs tests/contracts/fixture-parity.test.mjs"
      ]
    },
    {
      "id": "web-catalog-browser",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**",
        "content/game/**",
        "package.json"
      ],
      "npmScript": "test:catalog:browser",
      "commands": [
        "npm run test:catalog:browser"
      ]
    },
    {
      "id": "web-game-browser",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**",
        "content/game/**"
      ],
      "npmScript": "test:game:browser",
      "commands": [
        "npm run test:game:browser"
      ]
    },
    {
      "id": "web-game-appearance",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**",
        "content/game/**"
      ],
      "npmScript": "test:game:appearance",
      "commands": [
        "npm run test:game:appearance"
      ]
    },
    {
      "id": "web-role-split",
      "required": true,
      "stack": "Web",
      "gate": "G5",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/api/src/**",
        "package.json"
      ],
      "npmScript": "test:split",
      "commands": [
        "npm run test:split"
      ]
    },
    {
      "id": "web-studio-browser",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**"
      ],
      "npmScript": null,
      "file": "tests/e2e/studio-browser.mjs",
      "commands": [
        "node tests/e2e/studio-browser.mjs"
      ]
    },
    {
      "id": "web-contest-browser",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**",
        "apps/api/src/contexts/contest/**"
      ],
      "npmScript": null,
      "file": "tests/e2e/contest-browser.mjs",
      "commands": [
        "node tests/e2e/contest-browser.mjs"
      ]
    },
    {
      "id": "web-pages-contrast",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/src/**"
      ],
      "npmScript": null,
      "file": "tests/e2e/pages-contrast.mjs",
      "commands": [
        "node tests/e2e/pages-contrast.mjs"
      ]
    },
    {
      "id": "web-editor-layout",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/src/**"
      ],
      "npmScript": null,
      "file": "tests/e2e/editor-layout.mjs",
      "commands": [
        "node tests/e2e/editor-layout.mjs"
      ]
    },
    {
      "id": "web-design-system-browser",
      "required": true,
      "stack": "Web",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/web/**"
      ],
      "npmScript": null,
      "file": "tests/e2e/design-system-page-browser.mjs",
      "commands": [
        "node tests/e2e/design-system-page-browser.mjs"
      ]
    },
    {
      "id": "patterns-live-g6",
      "required": true,
      "stack": "Web",
      "gate": "G6",
      "allowSkipped": false,
      "pathPatterns": [
        "packages/judge-patterns/**",
        "content/problems/design-patterns/**",
        "apps/api/src/executors/**"
      ],
      "npmScript": "test:patterns:live",
      "commands": [
        "CODENAVI_LOCAL_PATTERN_CERT=1 npm run test:patterns:live"
      ]
    },
    {
      "id": "certify-algorithm-local",
      "required": true,
      "stack": "Go",
      "gate": "G6",
      "allowSkipped": false,
      "pathPatterns": [
        "packages/judge-algorithm/**",
        "content/problems/algorithms/**"
      ],
      "npmScript": "certify:algorithm:local",
      "commands": [
        "npm run certify:algorithm:local"
      ]
    },
    {
      "id": "certify-sql-local",
      "required": true,
      "stack": "Python",
      "gate": "G6",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/sql/**",
        "content/problems/sql/**"
      ],
      "npmScript": "certify:sql:local",
      "commands": [
        "npm run certify:sql:local"
      ]
    },
    {
      "id": "certify-pattern-local",
      "required": true,
      "stack": "Go",
      "gate": "G6",
      "allowSkipped": false,
      "pathPatterns": [
        "packages/judge-patterns/**",
        "content/problems/design-patterns/**"
      ],
      "npmScript": "certify:pattern:local",
      "commands": [
        "npm run certify:pattern:local"
      ]
    },
    {
      "id": "certify-judges-local",
      "required": true,
      "stack": "Python",
      "gate": "G6",
      "allowSkipped": false,
      "pathPatterns": [
        "packages/judge-*/**",
        "apps/api/src/executors/**",
        "workers/**"
      ],
      "npmScript": "certify:judges:local",
      "commands": [
        "npm run certify:judges:local"
      ]
    },
    {
      "id": "spring-unit-arch",
      "required": true,
      "stack": "Spring",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/server/**",
        "packages/contracts/**"
      ],
      "npmScript": null,
      "commandDir": "apps/server",
      "commands": [
        "./gradlew test :architecture-tests:test :contract-tests:test :app:bootJar"
      ],
      "junitXmlDirs": [
        "app/build/test-results/test",
        "platform/build/test-results/test",
        "modules/audit/build/test-results/test",
        "modules/contest/build/test-results/test",
        "architecture-tests/build/test-results/test",
        "contract-tests/build/test-results/test"
      ]
    },
    {
      "id": "spring-pg17-integration",
      "required": true,
      "stack": "Spring",
      "gate": "G5",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/server/**",
        "packages/contracts/**"
      ],
      "npmScript": null,
      "commandDir": "apps/server",
      "commands": [
        "./gradlew :app:integrationTest"
      ]
    },
    {
      "id": "android-debug-checks",
      "required": true,
      "stack": "Android",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/android/**",
        "packages/contracts/**"
      ],
      "npmScript": null,
      "commandDir": "apps/android",
      "commands": [
        "./gradlew :app:assembleDebug testDebugUnitTest lintDebug"
      ],
      "junitXmlDir": "app/build/test-results/testDebugUnitTest"
    },
    {
      "id": "android-connected",
      "required": true,
      "stack": "Android",
      "gate": "G3",
      "allowSkipped": false,
      "pathPatterns": [
        "apps/android/**"
      ],
      "npmScript": null,
      "commandDir": "apps/android",
      "commands": [
        "./gradlew connectedDebugAndroidTest"
      ]
    },
    {
      "id": "go-vet-test",
      "required": true,
      "stack": "Go",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/go-runner/**",
        "packages/contracts/**"
      ],
      "npmScript": null,
      "commandDir": "workers/go-runner",
      "commands": [
        "go vet ./...",
        "go test -count=1 -v ./..."
      ]
    },
    {
      "id": "go-race",
      "required": true,
      "stack": "Go",
      "gate": "G5",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/go-runner/**"
      ],
      "npmScript": null,
      "commandDir": "workers/go-runner",
      "commands": [
        "go test -race -count=1 -v ./..."
      ]
    },
    {
      "id": "go-integration",
      "required": true,
      "stack": "Go",
      "gate": "G4",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/go-runner/**"
      ],
      "npmScript": null,
      "commandDir": "workers/go-runner",
      "commands": [
        "go test -tags=integration -count=1 -v ./..."
      ]
    },
    {
      "id": "python-sql",
      "required": true,
      "stack": "Python",
      "gate": "G4",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/sql/**",
        "tests/sql/**",
        "packages/contracts/**"
      ],
      "npmScript": "test:sql",
      "commands": [
        "npm run test:sql"
      ]
    },
    {
      "id": "python-codec",
      "required": true,
      "stack": "Python",
      "gate": "G4",
      "allowSkipped": false,
      "pathPatterns": [
        "workers/sql/**/contracts/**",
        "packages/contracts/**",
        "tests/sql/test_contract_transport.py"
      ],
      "npmScript": null,
      "file": "tests/contracts/protocol.test.cjs",
      "files": [
        "tests/sql/test_contract_transport.py",
        "packages/contracts/fixtures/compat/wire-codecs.json"
      ],
      "commands": [
        "node --test tests/contracts/protocol.test.cjs"
      ]
    },
    {
      "id": "ci-evidence-self-test",
      "required": true,
      "stack": "Web",
      "gate": "G1",
      "allowSkipped": false,
      "pathPatterns": [
        ".github/workflows/**",
        "infra/scripts/gates/**",
        "docs/ci-evidence-matrix.md",
        "tests/infra/**"
      ],
      "npmScript": null,
      "file": "tests/infra/ci-evidence-gate.test.mjs",
      "files": [
        "tests/infra/ci-suite-runner.test.mjs"
      ],
      "commands": [
        "node --test tests/infra/ci-evidence-gate.test.mjs tests/infra/ci-suite-runner.test.mjs"
      ]
    }
  ]
}
```

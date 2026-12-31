# CodeNavi

**Nền tảng luyện thi 4 trụ cột bằng tiếng Việt/Anh: Thuật toán (Algorithm OJ), SQL Sandbox, System Design Crash Lab và Design Pattern Studio.**

CodeNavi là **monorepo full-stack 4 trụ cột** với một backend sản xuất, một oracle tham chiếu đã đóng băng và hai client:

- **Backend đích:** [apps/server/](apps/server/README.md) — **Spring Boot 3.4.5 + Kotlin 2.1.21 + PostgreSQL 17** (Spring JDBC `JdbcClient`, Flyway, 13 schema), modular monolith gồm 12 module nghiệp vụ và shared kernel `platform`; **không MongoDB, không JPA/Hibernate**. Xem [ADR 0015](docs/adr/0015-spring-pure-postgresql-modular-monolith.md), [kiến trúc backend](docs/backend/README.md) và [danh mục module](apps/server/modules/README.md).
- **Oracle tham chiếu đã đóng băng (sealed, không deploy):** `apps/api/` — Node.js 24 native TypeScript trên `node:http`, 9 bounded context trong `src/contexts/`, dùng `MemoryStore` khi phát triển và MongoDB ở production; đóng băng ngày **2026-12-30** tại base commit `6c1c4050f`, chỉ-đọc và chỉ dùng làm **contract/behavior oracle** trong giai đoạn chuyển đổi. Không sửa, không import từ runtime; gate `legacy-api-sealed` giữ điều đó. Xem [`apps/api/SEALED.md`](apps/api/SEALED.md) và [ADR 0020](docs/adr/0020-legacy-api-sealed-reference.md).
- **Client:** `apps/web/` (ESM thuần, không framework) và `apps/android/` (Jetpack Compose).
- **Dùng chung, chấm bài và worker:** `packages/contracts`, `packages/judge-algorithm`, `packages/judge-patterns`, `packages/judge-sysdesign`; `workers/sql`, `workers/go-runner`, `workers/tutor-index`; ngân hàng bài `content/`.

Mã người học không bao giờ chạy trên giao diện; mọi lượt chấm đều qua adapter tách biệt (`go-judge` sandbox, container SQL dùng một lần, simulator System Design xác định, hoặc harness Design Pattern 3 pha với nonce bảo đảm toàn vẹn khung giao thức — không phải ranh giới sandbox chống giả mạo cho tới khi cách ly tiến trình/VM được chứng nhận).

## Cấu trúc thư mục

| Đường dẫn | Vai trò |
|---|---|
| [apps/server/](apps/server/README.md) | **Backend đích** — Spring Boot 3.4.5 + Kotlin 2.1.21 + PostgreSQL 17 (JDBC, Flyway, 13 schema, modular monolith); HTTP API, worker bridge nội bộ, seed nội dung |
| `apps/api/` | **Oracle tham chiếu đã đóng băng (sealed)** — Node.js 24 trên `node:http`, 9 bounded context, `MemoryStore`/MongoDB; **không deploy, không sửa**; chỉ dùng làm oracle hành vi qua allowlist (`tests/api/`, `infra/release/`, `tests/infra/`) — xem [`apps/api/SEALED.md`](apps/api/SEALED.md) |
| `apps/web/` | Web app modular ESM 4 trụ cột, VI/EN, Light/Dark + skin Soft/Sketch |
| `apps/android/` | Android native Jetpack Compose (Kotlin, offline-first Room) |
| `packages/` | `contracts/` (schema/version dùng chung), `judge-algorithm/`, `judge-patterns/`, `judge-sysdesign/` |
| `workers/` | Worker ngoài tiến trình: `sql/` (Python), `go-runner/`, `tutor-index/` |
| `content/` | Ngân hàng 99 bài trong `content/problems/` (`algorithms`, `sql`, `system-design`, `design-patterns`) và metadata campaign `content/game/` |
| `infra/` | Docker Compose, scripts cổng/certify/content/ops/local, release assets |
| `docs/` | Kiến trúc, ADR, hợp đồng API/engine, vận hành |
| `tests/` | Unit, contract, API HTTP/Mongo integration, SQL và Chromium E2E |

## Backend Spring Boot & PostgreSQL 17

Backend đích thay thế dần prototype Node: **modular monolith** một tiến trình Spring Boot, 12 module nghiệp vụ (`audit`, `authoring`, `catalog`, `contest`, `game`, `identity`, `judging`, `leaderboard`, `learning`, `submission`, `support`, `tutor`) cộng shared kernel `platform` và entrypoint `app`. Mỗi module sở hữu một schema PostgreSQL trong tổng số **13 schema / 48 bảng logic (53 đối tượng vật lý tính cả 5 partition của `audit.events`)** và giao tiếp chéo qua interface trong gói `api` của module đó.

- [Kiến trúc backend & luồng request/worker](docs/backend/README.md)
- [Khuôn thư mục module & phụ thuộc](docs/backend/module-layout.md)
- [Tổng quan máy chủ Spring Boot](apps/server/README.md)
- [Danh mục module](apps/server/modules/README.md)

Lệnh build/kiểm chứng nằm ở [Khởi chạy & kiểm tra nhanh](#khởi-chạy--kiểm-tra-nhanh-development); các module đang được bổ sung dần controller/service/DTO theo lộ trình ADR 0015 — trạng thái lớp hiện có ghi tại [apps/server/README.md](apps/server/README.md) và README từng module.

## Bốn trụ cột & bộ 99 bài luyện tập

1. **Algorithm OJ (`content/problems/algorithms/` — 32 bài `01..32`, problemId `1..20` và `68..79`):**
   - Hỗ trợ `stdin_stdout`, `function`, `class_sequence` cho **C++17, Python 3, Java, JavaScript** (`packages/judge-algorithm/`).
   - Hỗ trợ sample Run, **custom algorithm Run** không chấm đúng/sai (`verdict: null`, giữ nguyên `-0.0` và `$int64`), và Submit toàn bộ bộ test ẩn. 12 bài nâng cao (`21..32`) có reference + mutant cho cả 4 ngôn ngữ, được kiểm chứng thực thi JavaScript/Python bởi `tests/algorithm/reference-exec.test.ts`.
2. **SQL Sandbox (`content/problems/sql/` — 32 bài `01..32`, problemId `21..40` và `80..91`):**
   - Worker Python (`workers/sql/`) với whole-AST allowlist (`sqlglot`), role chỉ đọc, so sánh kết quả giữ duplicate/`NULL`/`Decimal`, timeout watchdog và container dùng một lần (`postgres:17-bookworm`, `mysql:8.4`). 12 bài nâng cao (`21..32`) phủ gaps-and-islands, sessionization, cohort, funnel, median, BOM và reconciliation với expected tính độc lập bằng Python cho cả PostgreSQL/MySQL.
3. **System Design Crash Lab (`content/problems/system-design/` — 20 bài `01..20`, problemId `41..52` và `92..99`):**
   - Simulator đồ thị rời rạc xác định (`packages/judge-sysdesign/`) với **17 thành phần Cloud & AI/RAG** × 4 tier, độ trễ hàng đợi lồi, các kịch bản lỗi thực tế (`CONN_POOL_EXHAUSTED`, `RETRY_STORM_CASCADE`, `CACHE_STAMPEDE_OVERLOAD`, `QUEUE_BACKLOG_OVERFLOW`, `SPOF_DURING_FAILOVER`, `HOT_SHARD_SKEW`, `TOKEN_BUDGET_BLOWOUT`) cùng capability envelope v2: replication lag (`replicaLagMs`), failover edge `fallback`, fault `node_unhealthy`/`deploy_rollout` và token throughput (`tokenCapacityPerSec`, `TOKEN_CAPACITY_SATURATED`). Xem [ADR 0011](docs/adr/0011-sysdesign-engine-capability-envelope.md).
   - Chấm **3 sao theo SLA & ngân sách** (`gold`/`silver`/`hard`), startup self-attestation 11 invariant và tách biệt tuyệt đối public waves (`run`) với hidden chaos waves (`submit`).
4. **Design Pattern Studio (`content/problems/design-patterns/` — 15 bài `01..15` × 4 ngôn ngữ):**
   - Bộ phân tích cấu trúc 4 ngôn ngữ theo máy trạng thái (`packages/judge-patterns/`) phát hiện anti-pattern (`forbid_type_dispatch`, `forbid_concrete_coupling`, `require_declarations`, `require_delegation`, `require_encapsulation`).
   - Harness **3 pha trong một lượt chạy** (`Phase A` chức năng, `Phase B` bất biến vòng đời, `Phase C` **OCP Extensibility Probe** ẩn chỉ chạy khi `submit`/`validate`) kèm 128-bit nonce sentinel cho toàn vẹn khung giao thức (không phải ranh giới sandbox chống giả mạo).

Ngoài luyện tập tự do, CodeNavi có **ACM Contest** với đăng ký thí sinh, freeze scoreboard, clarification/announcement công khai, countdown/live refresh và **practice leaderboard** replay-safe — cả hai projection đều tính lại từ authoritative finished submit records (không counter có thể bị cộng trùng). Xem [docs/contest-projection.md](docs/contest-projection.md) và [docs/foreign-oj-benchmark.md](docs/foreign-oj-benchmark.md).

## Lớp game campaign & trải nghiệm giao diện

Trình soạn thảo Code và Design Pattern mở lại bản nháp theo từng ngôn ngữ, kể cả khi bạn đã xóa hết nội dung. Nếu thấy cảnh báo **Chưa lưu được bản nháp**, hãy sao chép bài ra ngoài trước khi tải lại hoặc rời trang. Cảnh báo chỉ biến mất khi mọi bản nháp đang báo lỗi trong màn chơi đã được lưu lại thành công.

Bốn trụ cột còn được gói trong một **lớp game campaign** (`/codenavi/game`; hành vi tham chiếu nằm trong oracle đã đóng băng `apps/api/src/contexts/game/`, backend sản xuất phục vụ qua `apps/server`):

- **Campaign map công khai — đủ 4 trụ cột**: 12 world / 14 chương / 99 level thuộc bốn pillar `system_design`, `design_pattern`, `algorithm`, `sql`, lọc theo từng pillar và mở khóa world độc lập trong từng pillar (sao của pillar này không mở khóa world của pillar khác). Level card hiển thị sao (★), độ khó, topic; level hiện tại có viền glow (`is-here`), boss có viền vàng (`is-boss`), level đã qua viền xanh (`is-cleared`). Hero hiển thị **thanh tiến độ toàn chiến dịch** (`role="progressbar"`, ARIA đầy đủ) suy ra từ projection công khai — server vẫn authoritative cho sao và trạng thái unlock.
- **Level view**: Run/Submit đi qua cùng pipeline chấm điểm. Level System Design dùng workbench canvas; level Design Pattern dùng Pattern Studio; level **Algorithm/SQL** dùng code arena (chọn runtime khả dụng, editor có gutter, Run/Submit, verdict + metrics, lưu nháp theo level/runtime và khôi phục runtime đã chọn). **Hint theo bậc** (nudge/diagram/solution) chỉ áp dụng cho System Design/Design Pattern, hiển thị chi phí sao trước khi xác nhận và mở lời giải giới hạn level tối đa 1 sao (`apps/web/src/features/game/hint-panel.mjs`). Ngân sách lượt chạy hàng ngày (mặc định 100) và gating email đã xác minh cho run/hint.
- **Sao & replay-safe**: System Design chấm 3 sao theo ngân sách; Design Pattern, Algorithm và SQL nhận 3 sao khi submit AC (run, WA và custom run không có sao). Mọi projection (map, profile, catalog `bestStars`, lịch sử) tính lại từ finished submit records, không có counter; metadata level/world (title/difficulty/topics, opened hint tiers) chỉ thêm field và được chứng minh bằng `tests/api/game-projection.test.ts` + `tests/api/game-runs.test.ts`. Xem [ADR 0013](docs/adr/0013-all-pillar-game-campaign.md).
- **Appearance**: theme Light/Dark **cộng với** trục skin orthogonal Soft/Sketch qua `data-skin` (`apps/web/src/core/ui/skin.mjs`, `apps/web/src/styles/design-system/tokens/skins.css`), khôi phục pre-paint trong `apps/web/src/theme-boot.js`, persist trong localStorage; skin không đổi palette màu.
- **Stitch MCP (tuỳ chọn)**: Design System được mirror từ token thật qua `DESIGN.md`; MCP server `stitch` (streamable-http, header `X-Goog-Api-Key` đọc từ env `STITCH_API_KEY`) cung cấp tool tạo design system và generate screen. Xem `docs/design-system.md` cho cascade/ownership CSS.

## Cấu trúc mã nguồn

| Đường dẫn | Trách nhiệm |
|---|---|
| `apps/api/` | **Oracle tham chiếu đã đóng băng (sealed)** — HTTP server `node:http` mỏng (`src/app.ts`), composition root (`src/application/`), bounded contexts (`src/contexts/`, root chỉ còn `http.ts`), runtime adapters theo track (`src/executors/{algorithm,pattern,sql,sysdesign}/` với facade `*-executor.ts`), bootstrap theo concern (`src/bootstrap/{config,content,judge}/` + `src/bootstrap/lifecycle.ts`), shared kernel chia lớp (`src/platform/{contracts,execution,http,messaging,observability,store}/` + facade `store.ts`), transport (`src/transport/api-context.ts` + `openapi/`), pure rules (`src/domain/`, `validation.cjs` facade over `validation/{primitives,manifest,projection,lifecycle}.cjs`) — `@codenavi/api`; **không phải đơn vị triển khai** (backend sản xuất là `apps/server`, xem [`apps/api/SEALED.md`](apps/api/SEALED.md)) |
| `apps/web/` | **Đơn vị triển khai** — Giao diện web modular ESM 4 trụ cột (`apps/web/src/`), core chia lớp `state/ i18n/ ui/ http/ interactions/`, Canvas kéo/nối cổng System Design, UML & Stepper Design Pattern, VI/EN, Dark/Light (`@codenavi/web`) |
| `packages/contracts/` | Contract/version/schema v1 dùng chung TypeScript & Python (`@codenavi/contracts`) |
| `packages/judge-algorithm/` | Typed codecs, harness generators 4 ngôn ngữ, trusted checker (`@codenavi/algorithm`) |
| `packages/judge-sysdesign/` | Simulator Crash Lab xác định, 17-component catalog, validator & star grader (`@codenavi/sysdesign`) |
| `packages/judge-patterns/` | Bộ phân tích cấu trúc 4 ngôn ngữ, harness 3 pha + OCP probe, executor (`@codenavi/patterns`) |
| `workers/sql/` | **Worker ngoài tiến trình** chia lớp `contracts/` · `grading/` · `execution/` (gồm `drivers/`) · `transport/` · `certification/` + `cli.py`; SQL parser (`sqlglot`), PostgreSQL/MySQL drivers, comparator, Docker slot lifecycle |
| `content/problems/` | Bộ **99 bài** dữ liệu thuần (JSON/Markdown): 32 `algorithms/` + 32 `sql/` + 20 `system-design/` + 15 `design-patterns/`; công cụ tác giả ở `infra/scripts/content/`, xem `content/README.md` |
| `infra/` | Docker Compose + digest locks và asset theo service (`infra/docker/{app,gateway,mongo,sandbox,sql}/`); scripts chia nhóm trong `infra/scripts/{gates,certify,content,ops,local,lib}/`; CI read-only trong `.github/workflows/ci.yml` (checks · browser · mongo); xem `infra/README.md` |
| `tests/` | Unit, contract, API HTTP/Mongo integration (`tests/api/`), SQL tests và Chromium E2E (`tests/e2e/browser-check.mjs`) |
| `docs/` | Kiến trúc hệ thống, ADRs, API/engine/contest contracts và hướng dẫn triển khai |

### Hướng tới microservices

Repo là **modular monolith** về tổ chức: backend sản xuất Spring Boot `apps/server/` chạy một tiến trình hôm nay, tổ chức sao cho mỗi khả năng nghiệp vụ là một đơn vị tách được (ADR 0009, ADR 0015). Oracle đã đóng băng `apps/api` giữ chín bounded context Node cũ (`identity`, `audit`, `leaderboard`, `catalog`, `authoring`, `contest`, `submission`, `judging`, `game`) làm mẫu hành vi; trong oracle đó context **không** import context khác, không import composition root, và mọi luồng chéo context đi qua interface trong `platform/contracts/ports.ts` do `application/` nối dây — quy tắc đó vẫn được `npm run check` áp cho oracle, còn module Spring được ArchUnit `:architecture-tests:test` giữ (ADR 0015). `apps/web/src/` tách theo ownership: `domain/` (thuần logic), `core/` (hạ tầng chia lớp `state/ i18n/ ui/ http/ interactions/`), `components/` (UI dùng chung, gồm System Design và Pattern editors), `features/` (route-level views). Tên feature web là UI slice, không được claim one-to-one với tên bounded context API; gate chặn import giữa các feature và yêu cầu code dùng chung nằm ở `components/` hoặc `domain/`.

Hướng tách service được **thực thi bằng gate**, không bằng thói quen review: `npm run check` chạy `infra/scripts/gates/boundaries.mjs` gồm các cổng — 21 quy tắc chiều import, cổng reachability (mọi module dưới `apps/api/src` phải được `app.ts`/`main.ts`/`worker.ts` chạm tới, nợ cũ khai báo rõ trong `ORPHANS` kèm điều kiện gỡ), cổng data-ownership (`DATA_OWNERSHIP` khai báo **một context sở hữu một collection**: 24 collection đang mở, không collection nào có writer thứ hai), và cổng `legacy-api-sealed` (oracle `apps/api` đóng băng chỉ-đọc: `apps/server`/`apps/web`/`packages` non-test/`workers`/`infra/docker`/`content` không được import nó, và `apps/api/SEALED.md` phải khai `status: sealed` + `deployed: false`) — rồi `infra/scripts/gates/check-doc-links.mjs` (mọi link và đường dẫn repo mà tài liệu đang tuyên bố phải resolve thật). Một import chéo context làm hỏng build, vì đó chính là phần sẽ âm thầm biến việc tách thư mục thành viết lại — và một tài liệu trỏ vào thư mục đã dời cũng làm hỏng gate, vì seam sai trên giấy sẽ thành seam sai khi tách thật. Hai quy tắc mới nhất (`bootstrap-no-transport`, `worker-headless`) giữ cho tier judging thật sự headless: wiring dùng chung không được import `transport/`, và `worker.ts` không được chạm HTTP hay context; `content-no-runtime-import` giữ `content/` là ngân hàng dữ liệu thuần, runtime chỉ đọc qua đường dẫn file. Thư mục `infra/scripts/` được chia theo mục đích (`gates/`, `certify/`, `content/`, `ops/`, `local/`, `lib/`) và mọi context API có cùng khuôn `http.ts + controller/ dto/ service/ repository/`, tất cả được khóa bởi `tests/infra/folder-layout.test.mjs`. Nhờ cổng data-ownership, danh sách migration khi một context cần database riêng **đã có sẵn trên giấy** thay vì phải dò lại lúc tách — và bảng `Authoritative collections` trong `docs/audit/database-inventory.md` được gate so khớp **từng dòng** với `DATA_OWNERSHIP`, nên bản danh công bố cho người không thể lệch khỏi bản mà build bảo vệ. Bảng luật ở ADR 0009 cũng bị buộc như vậy: bao nhiêu rule trong `RULES` thì phải bấy nhiêu dòng tài liệu (chính cổng này vừa bắt được hai rule `bootstrap-no-transport`/`worker-headless` đã áp dụng nhưng chưa được công bố).

Cổng reachability từng tìm ra một khoản nợ thật và khoản nợ đó đã được xử lý gọn: `apps/api/src/contexts/contest/` từng giữ bốn module thời pre-standalone (`contest-service.ts`, `project.ts`, `routes.ts`, `types.ts`) mà **không entrypoint nào** import — chỉ test của chính chúng dùng — và bản chết kia mở collection `codenavi.contest_registrations` trong khi bản sống owns `codenavi.contest.registrations`. Hai projection cho một hợp đồng, hai tên cho một datastore, là đúng kiểu lệch nhịp khiến việc tách thành viết lại. Trước khi gỡ, toàn bộ tính chất mà ba suite chết chứng minh đã được **chuyển lên đường thật**: `tests/api/contest-projection.test.ts` có 36 case bám vào `computeScoreboard` trong `domain/contest.cjs` và `handleContestHttpApi` trong `contexts/contest/http.ts`, thay cho 32 case cũ chỉ bám code không chạy. Hai tính chất cố ý **không** chuyển: khử `recordId` trùng (query `_id` duy nhất của đường thật làm nó không thể xảy ra) và vòng đời draft/slug/private (chưa surface nào từng phục vụ). Kết quả hiện tại: `153 API modules, every one reachable from a production entrypoint except 0 tracked orphan(s)`; danh sách `ORPHANS` rỗng **có chủ đích**, cơ chế giữ nguyên, và gate giờ còn fail thêm một hướng nữa — entry ghi nợ mà thiếu lý do hoặc thiếu điều kiện gỡ.

`check-doc-links.mjs` có self-test 11 case và phân biệt ba loại ngoại lệ có chủ đích: đường dẫn **upstream** (cây Hydro gốc, repo standalone không vendor), **known-gap** (deliverable repo knowingly chưa có, ví dụ `THIRD_PARTY_NOTICES.md`), và **historical** (hồ sơ theo ngày được đánh dấu `<!-- layout: historical -->` hoặc fence ghi rõ "historical"). Vì hồ sơ lịch sử giữ nguyên chữ, gate không viết lại quá khứ nhưng vẫn chặn tài liệu *hiện hành* dẫn đường dẫn đã chết.

Lộ trình tách hiện hành (thấp → cao coupling) gồm chín context: **identity → audit → leaderboard → catalog → authoring → contest → submission → judging → game**. Chủ sở hữu đã phê duyệt **`game = 9`, sau `judging`** ngày 2026-12-23 sau khi đối chiếu controller gọi submission service, repository đọc submission records và campaign data được wire từ catalog. Decision này chỉ chốt thứ tự tách, chưa phải bằng chứng đã deploy service `game` riêng. Tiêu chí tách, các seam đã đặt tên (`IdentityPort`, `ExecutorRegistryPort`, `materializeOperation`, `replayReservation`) và rủi ro ghi trong [docs/adr/0009-modular-monolith-service-boundaries.md](docs/adr/0009-modular-monolith-service-boundaries.md); bản đồ hiện tại và bản đích lần lượt ở `docs/architecture-current.md`, `docs/architecture-target.md`.

Trên oracle đóng băng `apps/api` (không deploy), việc tách đã được **diễn tập bằng hai tiến trình thật**, không chỉ bằng mô tả. Một parser env duy nhất (`apps/api/src/bootstrap/config/runtime-config.ts`) chọn role qua `CODENAVI_ROLE=http|worker|all`; một roster executor duy nhất (`bootstrap/judge/judge-runtime.ts`) được cả monolith và tier judging dùng; `apps/api/src/worker.ts` chạy tier judging không mở port, không đọc session secret, không seed catalog. `npm run test:split` chứng minh web tier tự đăng ký **0** executor vẫn nhận `POST /runs` (`202`) và tiến trình `worker.ts` hoàn tất bài nộp thật qua MongoDB shared, rồi kill tier đó để chứng minh phần còn lại degrade đúng: catalog vẫn trả 99 bài, submission mới bị từ chối `503 CAPABILITY_UNAVAILABLE` thay vì nằm im trong queue. Đây là **bằng chứng oracle lịch sử** của tier Node; backend sản xuất là Spring Boot `apps/server`, và `infra/docker/compose.yaml` không có service nào chạy `apps/api` (chỉ `gateway`, `spring-server`, PostgreSQL 17 + pgbouncer/replica, `sandbox`, `sql-worker`, `go-runner`, `redis-cache`, `mongo-projection`; service `dispatcher` cũ đã bị gỡ).

## Khởi chạy & kiểm tra nhanh (Development)

Yêu cầu: **Node.js 24.x** (đã kiểm chứng trên `v24.12.0`), **npm 11+**, **Python 3.12+** (cho SQL worker), **JDK 21+** (cho backend Spring Boot), **Go 1.24+** (cho Go runner), Google Chrome/Chromium (cho E2E), và Docker cho production/SQL containers/Testcontainers.

### Backend Spring Boot

Trỏ `JAVA_HOME` tới JDK 21+ rồi chạy Gradle wrapper 8.14.3 (biên dịch bytecode JVM 21). Integration test dùng Testcontainers `postgres:17-alpine` với `--data-checksums`, không cần PostgreSQL thật hay MongoDB:

```powershell
cd apps/server
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar
```

Xem thêm [apps/server/README.md](apps/server/README.md) cho HTTP surface và trạng thái từng lớp; `npm run dev` khởi chạy trực tiếp Spring Boot (`:app:bootRun` ở cổng `8080`, profile `dev,local,local-judge`).

```bash
git clone https://github.com/JasonTM17/CodeNavi.git
cd CodeNavi
npm install

# Khởi chạy server cục bộ Spring Boot + PostgreSQL 17 (http://127.0.0.1:8080/codenavi)
npm run dev

# Hoặc chạy toàn bộ stack Docker (Caddy gateway + Spring server + PostgreSQL 17, cổng 8080)
docker compose -f infra/docker/compose.yaml up -d
```

Chạy kiểm định mã nguồn & test suite:

```bash
npm run build        # Kiểm tra TypeScript composite project references
npm run check        # Cú pháp JS/TS, parse JSON manifests, cổng biên ADR 0009 (infra/scripts/gates/boundaries.mjs) và cổng tham chiếu tài liệu (infra/scripts/gates/check-doc-links.mjs)
npm run check:docs   # Chỉ cổng tài liệu: link/đường dẫn phải resolve, kèm self-test 11 case
npm test             # Chạy unit + backend HTTP/seeder tests, gồm self-test của cổng biên
npm run test:e2e     # Chạy E2E trên Chromium với backend + frontend thực tế
npm run test:catalog:browser # Chromium catalog: filter/tag contract, contrast và overflow 390px
npm run test:sql     # Chạy bộ unittest Python SQL worker
npm run test:mongo   # Chạy lifecycle integration với MongoDB (gồm cả bài kiểm tra tách tiến trình)
npm run test:split   # Oracle lịch sử: hai tiến trình thật của `apps/api` (web-only tier + worker.ts) qua MongoDB shared
npm run test:game:browser    # Chromium journey campaign map → level → run → hint (kèm assertion progressbar hero)
npm run test:game:appearance # Ma trận 8 skin×theme, contrast, 390px overflow cho game UI
npm run start:http   # Chỉ serving (CODENAVI_ROLE=http) — cần dispatcher chạy kèm
npm run start:worker # Chỉ judging (CODENAVI_ROLE=worker) — không cần session secret; tiến trình vẫn khởi động web server nên vẫn mở port, hãy chặn port ở tầng triển khai
```

Hai cờ hỗ trợ khi chẩn đoán lỗi E2E (không thay đổi hành vi mặc định): `--continue-on-fail` chạy hết các kịch bản và liệt kê từng lỗi trong báo cáo, còn `CODENAVI_E2E_ONLY="<đoạn tên kịch bản>"` chỉ chạy kịch bản khớp — một lượt có lọc luôn trả exit `2` (BLOCKED) để không thể nhầm với cổng E2E đầy đủ.

## Tài liệu kỹ thuật

Xem mục lục tại [docs/README.md](docs/README.md), trong đó backend đích Spring Boot + PostgreSQL 17 có [kiến trúc backend](docs/backend/README.md), [khuôn module](docs/backend/module-layout.md) và [tổng quan máy chủ](apps/server/README.md); tài liệu kiến trúc tổng thể gồm ([architecture.md](docs/architecture.md)), bản đồ hạ tầng theo mô hình LeetCode ([infrastructure-map.md](docs/infrastructure-map.md)), bộ ADRs ([docs/adr/](docs/adr/)), đặc tả hợp đồng API/Engine ([api-contracts.md](docs/api-contracts.md), [algorithm-contracts.md](docs/algorithm-contracts.md), [sql-policies.md](docs/sql-policies.md), [system-design-engine.md](docs/system-design-engine.md), [design-patterns-studio.md](docs/design-patterns-studio.md)) và hướng dẫn vận hành ([deployment.md](docs/deployment.md), [backup-restore.md](docs/backup-restore.md)).

## Giấy phép

Phát hành theo [LICENSE](LICENSE) (`AGPL-3.0-only`). Bộ 99 bài luyện tập trong `content/problems/` có hai nhóm giấy phép được ghi rõ trong từng manifest: **67 bài CC0-1.0** (32 Algorithm + 20 System Design + 15 Design Pattern) và **32 bài SQL theo `AGPL-3.0-only`** — khác biệt này là hiện trạng của manifest, không phải lỗi hiển thị; nếu muốn thống nhất CC0 cho cả trụ cột SQL thì cần một quyết định cấp phép rõ ràng trước khi sửa manifest.

Toàn bộ mã nguồn, tài liệu và cấu hình còn lại của repository theo `AGPL-3.0-only`. Vì repo giữ lineage của nền Hydro (`b615eaaa70fdaadf075d11973d20bc61c0d0e3b4`) và `testlib` (`2d20123984e9479b8a56ebe0d6a51e23ad7c35b3`), bản phát hành công khai phải kèm corresponding source và copyright notices theo [ADR 0001](docs/adr/0001-platform-foundation.md).

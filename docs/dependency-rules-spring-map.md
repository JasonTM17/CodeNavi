# Quy tắc phụ thuộc Phase 21 và bản đồ chuyển sang Spring (TC-21)

Tài liệu đặc tả kiến trúc cho Phase 21 (D8 phân tầng, D9 SOLID, TC-21). Phần kiểm thử thực thi nằm tại `tests/api/dependency-graph-rules.test.ts` và bộ trích đồ thị thuần tại `tests/api/import-graph-helper.ts`. Tài liệu này không thay đổi mã nguồn hiện hành của `ports.ts`, repository, hay gate `infra/scripts/gates/boundaries.mjs`; phần tách port và module Spring là đặc tả để phase sở hữu mã thực thi sau.

## 1. Đồ thị import thật, Tarjan SCC và bằng chứng trên cây thật

### 1.1 Cách trích đồ thị

`tests/api/import-graph-helper.ts` dùng trực tiếp compiler API của `typescript` (AST), không dùng biểu thức chính quy quét chuỗi. Một cạnh được tạo từ đúng các nút cú pháp sau:

| Loại cạnh (`ImportKind`) | Nút AST tương ứng | Ghi chú |
|---|---|---|
| `import` | `ts.ImportDeclaration` có `moduleSpecifier` chuỗi literal | Ghi nhận `isTypeOnly` từ `importClause.isTypeOnly` |
| `export-from` | `ts.ExportDeclaration` có `moduleSpecifier` (`export { x } from ...`, `export * from ...`) | Tái xuất cũng tạo cạnh phụ thuộc thật |
| `dynamic-import` | `ts.CallExpression` có `expression.kind === SyntaxKind.ImportKeyword` và tham số chuỗi literal | Bỏ qua biểu thức động không phải literal |
| `require` | `ts.CallExpression` gọi `require('...')` hoặc hàm cục bộ được gán từ `createRequire(...)` (ví dụ `const requireHere = createRequire(...)` rồi `requireHere('./validation.cjs')`) | Nhận diện `viaCreateRequire` để kiểm điểm bridge duy nhất |
| `import-type` | `ts.ImportTypeNode` của `typeof import('./x.cjs')` hoặc `import('./x')` trong vị trí kiểu | `isTypeOnly = true`; giữ trong đồ thị để khớp gate |

Vì là AST nên dòng bình luận chứa `import ... from 'mongodb'` hay chuỗi literal chứa văn bản `import x from "pg"` đều không tạo cạnh giả (đã kiểm chứng trong test AST decoy). Đường dẫn tương đối được phân giải tới tệp thật trên đĩa với các đuôi `.ts`, `.tsx`, `.mts`, `.cts`, `.d.ts`, `.d.cts`, `.js`, `.mjs`, `.cjs`, `.json` và `index.*`; alias `@codenavi/<name>` được quy về `packages/<name>/index` đúng như gate. Gói ngoài (`node:fs`, `node:zlib`, `mongodb`, `express`) được phân loại riêng là `external` kèm tên gói gốc (`@scope/pkg/sub` quy về `@scope/pkg`).

Để không bao giờ mâu thuẫn với gate hiện có, bộ đánh giá quy tắc gọi thẳng hàm `check(from, to)` của `RULES` import từ `infra/scripts/gates/boundaries.mjs`, với đúng quy ước toạ độ của gate: `from` giữ đuôi tệp (bắt buộc để regex `/http\.[a-z]+$/` của `transport-via-http` hoạt động đúng) và `to` là module id đã bỏ đuôi, chưa mở rộng `/index`. Ngoại lệ được đối chiếu theo đúng hàm `exceptionFor` của gate.

### 1.2 Tarjan SCC và kết quả đo trên cây thật

`findStronglyConnectedComponents` chạy thuật toán Tarjan phi đệ quy (dùng stack frame tường minh, không giới hạn call stack), xác định chỉ số `index`, `lowlink`, ngăn xếp `onStack`. Chỉ thành phần liên thông mạnh (SCC) có kích thước lớn hơn 1 hoặc có cạnh tự nối (self-loop) mới được trả về. Mỗi SCC được sắp xếp ổn định theo đường dẫn POSIX. Helper hỗ trợ cả đồ thị theo đường dẫn tệp đầy đủ và đồ thị theo module id đã bỏ đuôi (`moduleIdAdjacency`, tương đương `importsFrom` của gate).

Kết quả đo trên cây thật tại mốc Phase 21:

| Phạm vi | Số tệp nguồn quét | Số SCC (size > 1 hoặc self-loop) | Số vi phạm (21 rule gate + 4 rule bổ sung TC-21) |
|---|---|---|---|
| `apps/api/src` | 152 | **0** (cả đồ thị theo tệp và theo module id) | **0** |
| `apps/api/src/domain` | Toàn bộ `.cjs`, `.ts` trong domain | **0** | **0** |
| `apps/api/src/contexts/*/controller` (9 thư mục controller) | Toàn bộ controller context | **0** | **0** (cả cạnh tới `platform/store` và `repository/`) |
| Toàn bộ `apps` + `packages` + `workers` (phạm vi walk của gate) | 249 (khớp đúng 249 tệp của gate) | **0** (gate cũng báo `0 dependency cycles across 249 source modules`) | **0** |

Baseline chu kỳ trong test là danh sách tường minh `KNOWN_SCC_BASELINE = []`. Test lọc mọi SCC tìm được trên cây thật ra ngoài baseline và bắt buộc danh sách SCC mới phải bằng `[]` — nếu một chu kỳ mới xuất hiện, thông báo lỗi in ra toàn bộ danh sách tệp trong SCC thay vì giấu đi. Không có ngoại lệ chu kỳ: hàm `cycleFindings` trong gate cũng không hề đọc `EXCEPTIONS` (chu kỳ luôn làm gate thất bại).

### 1.3 Năm tệp `.d.cts` và `bridge.ts` là điểm vào kiểu duy nhất

Bộ kiểm `tests/api/domain-contract.test.ts` (được chạy độc lập trong lệnh kiểm thu) và test Phase 21 cùng xác minh:

| Module CommonJS | Khai báo kiểu | Đối tượng xuất từ `bridge.ts` | Quan hệ tham chiếu runtime |
|---|---|---|---|
| `apps/api/src/domain/validation.cjs` | `apps/api/src/domain/validation.d.cts` | `default` (`domain`) | `domain === require('./validation.cjs')` (cùng một object) |
| `apps/api/src/domain/contest.cjs` | `apps/api/src/domain/contest.d.cts` | `contest` | `contest === require('./contest.cjs')` |
| `apps/api/src/domain/leaderboard.cjs` | `apps/api/src/domain/leaderboard.d.cts` | `leaderboard` | `leaderboard === require('./leaderboard.cjs')` |
| `apps/api/src/domain/archive.cjs` | `apps/api/src/domain/archive.d.cts` | `archive` | `archive === require('./archive.cjs')` |
| `apps/api/src/domain/progression.cjs` | `apps/api/src/domain/progression.d.cts` | `progression` | `progression === require('./progression.cjs')` |

- `apps/api/src/domain/bridge.ts` là tệp **duy nhất** trong `domain/` gọi `createRequire` (kiểm chứng bằng AST `findCreateRequireCalls`, đúng 1 call site tại `bridge.ts`). Năm lời gọi `requireHere('./<name>.cjs')` của nó tạo 5 cạnh `require` phân giải về đúng năm tệp `.cjs` bên trong `domain/`, đi qua `domain-pure-bridge-ok` với 0 vi phạm. Không tạo facade thứ hai.
- Test đọc trực tiếp phần `declare const ... export =` của từng `.d.cts` và so khớp danh sách thành viên với `Object.keys(runtime).sort()`, đồng thời giữ nguyên kiểm `fail` trả về `never` trong `domain-contract.test.ts`.
- Độ tinh khiết của `domain/` theo AST thật: domain **có** cạnh thật (29 cạnh từ các `.cjs` và `bridge.ts`), nên không thể nói "domain không có import". Các cạnh đi ra ngoài `domain/` chỉ gồm:
  - `packages/contracts/index.cjs` (và `packages/judge-algorithm/src/contract.ts`, `packages/judge-algorithm/src/custom-run.ts` từ `domain/validation/primitives.cjs` và `domain/validation/projection.cjs`);
  - builtin Node `node:zlib` (`archive.cjs`), `node:crypto` (`validation/primitives.cjs`), `node:module` (`bridge.ts` để lấy `createRequire`).
- Số cạnh từ `domain/` tới `transport/`, `platform/store`/`platform/store/*`, hoặc gói `mongodb`/`mongoose`/`bson` là **0**. Lưu ý điều kiện thật của `domain-pure` trong gate là `to.startsWith('apps/api/src') && !to.startsWith('apps/api/src/domain/')`: vì thế gate chỉ chặn import nội bộ API layer khác trong `apps/api/src`, **không** chặn import npm thuần như `mongodb` hay `express` (không bắt đầu bằng `.` nên `resolveSpecifier` của gate trả `null` và bỏ qua hoàn toàn). Đây chính là lý do TC-21 cần thêm 4 rule bổ sung bên dưới.

## 2. Bốn quy tắc bổ sung TC-21 và một quy ước cho phép (không mâu thuẫn gate)

Bốn rule bổ sung này đóng các khe hở mà gate theo đường dẫn nội bộ không quan sát (import gói npm trực tiếp) hoặc cố ý giao cho quy tắc khác. Chúng chỉ chặn thêm trên cạnh thuộc phạm vi hẹp đã nêu, không nới bất kỳ rule gate nào. Trên toàn bộ cây thật `apps` + `packages` + `workers`, tổng vi phạm của cả 21 rule gate lẫn 4 rule bổ sung là 0.

| Rule ID bổ sung | Điều kiện bị từ chối (trên cạnh import AST) | Spring ArchUnit / Konsist tương đương | Module sở hữu |
|---|---|---|---|
| `controller-no-db-driver` | `from` thuộc `contexts/<name>/controller/` và (`to` ngoài thuộc tập driver DB: `mongodb`, `mongoose`, `bson`, `pg`, `mysql2`, `better-sqlite3`, `node:sqlite`, `prisma`, `typeorm`..., hoặc `to` nội bộ là `platform/store` hay `platform/store/*`). Phạm vi context controller khớp gate `context-controller-no-persistence`; `transport/controllers/system-controller.ts` là health probe mức composition được phép truy vấn store để `/readyz` | `noClasses().that().resideInAPackage("..controller..").should().accessClassesThat().resideInAnyPackage("org.springframework.jdbc..", "org.jooq..", "java.sql..", "javax.sql..", "org.postgresql..")` kết hợp rule cấm phụ thuộc `..infrastructure.postgres..` và package-private constructor của adapter JDBC | `platform` (áp dụng mọi module; `submission` sở hữu adapter record) |
| `controller-no-repository-import` | Context controller import vào bất kỳ `contexts/*/repository/` nào (cùng context hay khác context; bổ sung cho `context-controller-no-persistence` vốn chỉ kiểm `sameRepository` và `context-no-siblings`) | `noClasses().that().resideInAPackage("..controller..").should().dependOnClassesThat().resideInAnyPackage("..repository..", "..infrastructure..")` (đã có sẵn trong `apps/server/architecture-tests/src/test/kotlin/vn/codenavi/architecture/ArchitectureBoundaryTest.kt`) | `platform` |
| `domain-no-transport` | File thuộc `domain/` import `transport/` nội bộ hoặc gói HTTP ngoài (`express`, `fastify`, `koa`, `hono`, `node:http`, `node:https`, `node:http2`, `node:net`, `http`, `https`, `net`) | `noClasses().that().resideInAPackage("..domain..").should().dependOnClassesThat().resideInAnyPackage("org.springframework.web..", "org.springframework.web.servlet..", "jakarta.servlet..", "jakarta.ws.rs..", "..controller..", "..dto.request..")` (bổ sung vào rule `domain layer must stay pure` hiện chỉ mới chặn `org.springframework..` — lưu ý `org.springframework..` đã bao phủ web, cần bổ sung `..controller..` và `..transport..` nội module) | `platform` |
| `domain-no-mongo-driver` | File thuộc `domain/` import `require('mongodb')` hoặc `import ... from 'mongodb'` (kể cả `mongoose`, `bson`) | Rule hiện hữu `zero JPA Hibernate or MongoDB driver usage allowed` đã cấm `com.mongodb..` và `org.springframework.data.mongodb..` trên toàn classpath; trên đích PostgreSQL giữ nguyên rule đó và bổ sung `org.postgresql..`, `java.sql.DriverManager` trong `..domain..` | `submission` (domain bài nộp) + `platform` (domain dùng chung) |
| `domain-pure-bridge-ok` | **Quy ước cho phép tích cực** (không sinh violation): chỉ `domain/bridge.ts` dùng `createRequire` để nạp 5 tệp `.cjs` anh em trong `domain/`; các cạnh đó hợp lệ và không bị rule nào cấm. Hàm `checkDomainBridgePurity(graph)` kiểm chứng điều kiện này | Không có `createRequire` ở JVM: tương đương cơ chế nạp luật thuần Kotlin/Java thuần trong package `vn.codenavi.<module>.domain` không qua reflection (`java.lang.reflect` bị hạn chế trong domain), chỉ gọi trực tiếp hàm thuần | `platform` |

### Kết quả fixture TC-21 chạy thật (thư mục tạm OS biệt lập)

Mọi fixture được sinh vào thư mục mới bằng `fs.mkdtempSync(path.join(os.tmpdir(), 'cn-arch-'))` và xoá sạch trong `t.after`. Không tạo thư mục con mới trong `tests/api/fixtures/` (tránh bất kỳ ràng buộc topology nào của `tests/infra/folder-layout.test.mjs`), và không tệp nào đặt tên `.env`.

| Kịch bản | Cạnh vi phạm / hợp lệ cụ thể trong fixture | Rule ID khẳng định bị từ chối (hoặc chấp nhận) |
|---|---|---|
| Âm 1: controller gọi DB / repository | `bad-db-controller.ts` -> `mongodb`; -> `../repository/game-repository.ts`; -> `../../../platform/store.ts`; `bad-dynamic-controller.ts` -> dynamic `import('mysql2')` | Cạnh `mongodb`: `controller-no-db-driver` (đích `external:mongodb`). Cạnh `../repository/game-repository.ts`: `context-controller-no-persistence` + `controller-no-repository-import`. Cạnh `platform/store.ts`: `context-controller-no-persistence` + `controller-no-db-driver`. Cạnh `mysql2`: `controller-no-db-driver` |
| Âm 2: domain nhập transport / mongodb | `bad-transport.ts` -> `../transport/api-context.ts`; `bad-http.ts` -> `express` và `node:http`; `bad-mongo.cjs` -> `require('mongodb')` | Cạnh `../transport/api-context.ts`: `domain-pure` + `domain-no-transport`. Cạnh `express` và `node:http`: `domain-no-transport` (test chứng minh chạy chỉ gate rules thì sót `express`/`mongodb`). Cạnh `require('mongodb')`: `domain-no-mongo-driver` |
| Âm 3: import chéo repository + chu kỳ | `game/service/game-service.ts` -> `../../catalog/repository/catalog-repository.ts`; `contest/controller` -> `game/repository`; chu kỳ `cycle-a.ts` -> `cycle-b.ts` -> `cycle-c.ts` -> `cycle-a.ts` (qua `import`, `export ... from`) và `self-loop.ts` tự import | Import chéo từ service: `context-no-siblings` (và không bị `context-controller-no-persistence` vì không phải controller). Từ contest controller: `context-no-siblings` + `controller-no-repository-import`. Tarjan trả đúng 2 SCC: `[cycle-a.ts, cycle-b.ts, cycle-c.ts]` và `[self-loop.ts]` |
| Dương: controller -> service -> port hẹp <- repository | `contest-controller.ts` -> `ContestService`; `ContestService` -> `import type` `ContestRecordReadPort` (từ `ports.ts`); `SubmissionRepository implements ContestRecordReadPort` | Tổng số vi phạm bằng **0**, số SCC bằng **0**. Cạnh service -> port có `isTypeOnly: true`. Hai lớp repository khác nhau cài cùng port hẹp trả cùng kết quả cho truy vấn được hỗ trợ; mock tối thiểu chỉ có 1 phương thức vẫn thoả kiểu `Pick` |

## 3. Bảng chuyển dịch đầy đủ quy tắc biên sang Spring ArchUnit/Konsist và Gradle visibility

### 3.1 Quy ước module và visibility trên Spring đích

Phạm vi module lấy từ mô hình mục tiêu của plan: 11 module nghiệp vụ (`identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`) cùng `platform` và `app` (13 module). Thực trạng Gradle đã dựng độc lập tại `apps/server` hiện có `settings.gradle.kts` khai báo `platform`, 10 module (`audit`, `identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `tutor`), `app`, `architecture-tests`, `contract-tests`; hai module `learning` và `support` trong bảng dưới là module **đích theo plan** (chưa có subproject Gradle), còn `tutor` đã tồn tại và áp dụng chung mọi rule `..api..` / module boundary như các module nghiệp vụ khác.

Cấu trúc package mục tiêu mỗi module Gradle (đường dẫn đích đặt trong khối text để không bị hiểu là tệp đã tồn tại):

```text
apps/server/modules/<module>/src/main/kotlin/vn/codenavi/<module>/
  api/                     # EXPORTED: interface use case/query hẹp, command/query/event DTO công khai, port hẹp khác module được phép gọi
  controller/              # INTERNAL: @RestController; chỉ module này và composition gọi qua HTTP
  dto/request/, dto/response/  # INTERNAL ngoại trừ DTO công khai đã chốt hợp đồng re-export tại api/
  mapper/                  # INTERNAL
  service/                 # INTERNAL: use-case orchestration
  domain/                  # INTERNAL (luật thuần): không Spring, không servlet, không JDBC/jOOQ
  repository/              # INTERNAL: interface truy vấn nội bộ của chính module
  infrastructure/          # INTERNAL: postgres/jooq/jdbc adapter, client ngoài, executor adapter
  config/                  # INTERNAL: @Configuration nội bộ module (chỉ app dựng bean từ api port)
```

Ba lớp bảo vệ cùng lúc (không lớp nào tự nó đủ trên JVM):

1. **Gradle `java-library` tách configuration `api` và `implementation`:** trong `build.gradle.kts` của từng module, dependency mà chỉ dùng bên trong implementation khai báo bằng `implementation(project(...))`; khi A gọi B qua port, A dùng `implementation(project(":modules:b"))` nếu kiểu B chỉ xuất hiện trong thân hàm (consumer không cần B trên compile classpath của bên thứ ba), hoặc `api(...)` chỉ khi kiểu `api` của B là tham số/kết quả bắt buộc trong chữ ký `api` của A. Nhờ `java-library`, dependency `implementation` của B không lộ trên compile classpath của module phụ thuộc B (chống rò rỉ transitive dependency).
2. **Package `api` công khai, mọi package khác là `internal`:** tên thư mục là `api/` còn package `internal` (hoặc mọi package không phải `api` theo quy ước ở `ArchitectureBoundaryTest.kt` hiện hữu) chỉ được tham chiếu từ bên trong cùng package gốc `vn.codenavi.<module>`. Kết hợp từ khoá **`internal` của Kotlin** trên class kỹ thuật (compile-time visibility giới hạn trong cùng Gradle module): lưu ý Kotlin `internal` biên dịch ra JVM bytecode `public` nên vẫn phải giữ ArchUnit kiểm cross-module access; ngược lại ArchUnit chỉ kiểm bytecode đã compile nên cần **Konsist** kiểm thêm source `.kt` (bao gồm `src/test`, import không dùng vào bytecode, và file script Gradle).
3. **Chạy kiểm tra ở `:architecture-tests`:** dự án `apps/server/architecture-tests/src/test/kotlin/vn/codenavi/architecture/ArchitectureBoundaryTest.kt` hiện đã có 5 rule dương trên cây thật + 1 negative fixture (6 test đạt theo sổ thực hiện). Các rule trong bảng dưới là phần mở rộng tường minh lên đủ bộ quy tắc biên của gate Node. Tên package Spring dùng `vn.codenavi.<module>.*` (đã xác minh từ package khai báo trong `apps/server`).

Ví dụ khung Gradle `java-library` và Konsist cho module đích (đặt trong fence vì chứa đường dẫn tương lai):

```kotlin
// apps/server/modules/submission/build.gradle.kts (đích đề xuất)
plugins {
    `java-library`
    kotlin("jvm")
}
dependencies {
    api(project(":platform"))                          // types trong api/ dùng chung ErrorEnvelope/Principal
    implementation(project(":modules:catalog"))       // chỉ gọi catalog.api qua use case/service, không lộ trong api/ của submission
    implementation("org.springframework:spring-jdbc") // chỉ infrastructure/postgres thấy, không nằm trong api/dependencies
}
```

```kotlin
// Konsist (com.lemonappdev:konsist) — kiểm source .kt bổ sung cho ArchUnit bytecode
// Đặt trong architecture-tests/src/test/kotlin; chạy bằng Gradle test.
val scope = com.lemonappdev.konsist.api.Konsist.scopeFromProduction()
// 1) Cross-module import chỉ được trỏ vào package .api.
scope.files
    .filter { it.packagee?.name?.startsWith("vn.codenavi.") == true }
    .forEach { file ->
        val ownModule = file.packagee!!.name.removePrefix("vn.codenavi.").substringBefore('.')
        file.imports
            .filter { it.name.startsWith("vn.codenavi.") }
            .filter { imp ->
                val targetParts = imp.name.removePrefix("vn.codenavi.").split('.')
                targetParts.size >= 2 && targetParts[0] != ownModule && targetParts[0] != "platform" && targetParts[0] != "app"
            }
            .forEach { imp ->
                val targetModule = imp.name.removePrefix("vn.codenavi.").split('.')[1]
                check(imp.name.startsWith("vn.codenavi.$targetModule.api.")) {
                    "Cross-module import must target .$targetModule.api, got ${imp.name} in ${file.filepath}"
                }
            }
    }
// 2) Controller không import repository/infrastructure/jdbc/jooq ngay ở source:
scope.files
    .filter { it.packagee?.name?.contains(".controller") == true }
    .forEach { file ->
        val bad = file.imports.filter { imp ->
            listOf(".repository", ".infrastructure", "org.springframework.jdbc", "org.jooq", "java.sql", "javax.sql").any { imp.name.contains(it) }
        }
        check(bad.isEmpty()) { "Controller imports persistence types in ${file.filepath}: ${bad.map { it.name }}" }
    }
```

(Lưu ý nhỏ khi triển khai Kotlin thật: API chuẩn của Konsist cho package là `file.packagee` ở bản cũ hoặc `file.packageDeclarations.first()` ở bản mới — Phase 35/10 khi thêm dependency Konsist phải khớp phiên bản Konsist đã khoá trong version catalog; đoạn trên minh hoạ ý tưởng kiểm source import, phần kiểm bytecode bắt buộc bằng ArchUnit bên dưới không phụ thuộc Konsist.)

### 3.2 Bảng ánh xạ đầy đủ 21 quy tắc đang hoạt động trong `RULES`

Plan gọi là "20 quy tắc biên" nhưng liệt kê cả `content-no-runtime-import` trong ví dụ. Đếm trực tiếp từ mảng `RULES` export của `infra/scripts/gates/boundaries.mjs` tại mốc kiểm tra có **21 rule** (20 rule lõi cộng `content-no-runtime-import`), và mục 5 của ADR 0009 (`docs/adr/0009-modular-monolith-service-boundaries.md`) cũng có đúng 21 hàng khớp `ruleDocFindings`. Bảng dưới ánh xạ **cả 21 rule** theo đúng thân hàm `check` trong gate.

Trong các mô tả dưới đây, `to` là đường dẫn tương đối từ gốc repo **đã bỏ đuôi** (không mở rộng thư mục `index`), `from` giữ nguyên đuôi tệp; `layerOf` và `contextLayerOf` theo đúng định nghĩa của gate (ví dụ phần tử `layer` thứ hai của `contexts/<A>/http.ts` là chuỗi `http.ts` chứ không phải `http`, nên rule `dto`/`service` chỉ chặn đúng các folder tên `http` chứ không chặn riêng tệp facade `http.ts` nếu tên phần tử thứ hai là `http.ts` — xem chú thích chi tiết ở từng hàng).

| STT | Rule ID | Điều kiện cưỡng chế chính xác trong `boundaries.mjs` | Spring ArchUnit / Konsist tương đương | Gradle `api` exported vs `internal` | Module chịu trách nhiệm |
|---|---|---|---|---|---|
| 1 | `domain-pure` | `layerOf(from) === 'domain'` (`domain/`) và `to` nằm trong `apps/api/src` nhưng không thuộc `domain/`. Không chặn `packages/` hay gói npm ngoài (đã bổ sung ở mục 2) | `noClasses().that().resideInAPackage("..domain..").should().dependOnClassesThat().resideInAnyPackage("..controller..", "..service..", "..repository..", "..infrastructure..", "..mapper..", "vn.codenavi.app..")` kết hợp rule `domain layer must stay pure` hiện có (chặn `org.springframework..`, `java.sql..`, `org.jooq..`, `jakarta.servlet..`). Konsist cấm `import` các package đó trong file `.kt` thuộc `domain` | Package `vn.codenavi.<module>.domain` là `internal` trong module; chỉ phơi giá trị trị kiểu an toàn qua `api` DTO khi thật sự cần. Domain không khai báo dependency Gradle nào ngoài stdlib/`kotlinx-datetime` (nếu dùng) và `api(project(":platform"))` cho kiểu trị thuần | `platform` (cho `..domain..` của mọi module; từng module `identity`…`support` giữ domain của mình) |
| 2 | `platform-leaf` | `from` thuộc `platform/` và `to` có layer thuộc `contexts`, `application`, `transport`, `executors`, `bootstrap` | `noClasses().that().resideInAPackage("vn.codenavi.platform..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.app..", "vn.codenavi.identity..", "vn.codenavi.catalog..", "vn.codenavi.authoring..", "vn.codenavi.submission..", "vn.codenavi.judging..", "vn.codenavi.game..", "vn.codenavi.contest..", "vn.codenavi.leaderboard..", "vn.codenavi.audit..", "vn.codenavi.learning..", "vn.codenavi.support..", "vn.codenavi.tutor..")` | Subproject `:platform` không khai báo `api(project(...))` hay `implementation(project(...))` tới bất kỳ module nghiệp vụ nào hoặc `:app` (kiểm thêm bằng Gradle task kiểm đồ thị `configurations.compileClasspath`). Package `vn.codenavi.platform.api` (hoặc `domain`/`http` dùng chung hiện có) là exported, phần còn lại `internal` | `platform` |
| 3 | `context-no-siblings` | `contextOf(from)` và `contextOf(to)` cùng khác `null` và khác nhau — tức `contexts/A/**` import bất kỳ tệp nào của `contexts/B/**` (kể cả `repository`, `service`, `dto`, `http.ts` của B) | Hai tầng: (a) `noClasses().that().resideOutsideOfPackages("vn.codenavi.$mod..", "vn.codenavi.app..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.$mod.infrastructure..", "vn.codenavi.$mod.repository..", "vn.codenavi.$mod.service..", "vn.codenavi.$mod.controller..")` (đã có); (b) mọi import chéo module chỉ vào `vn.codenavi.$other.api..` (Konsist mục 3.1) + `slices().matching("vn.codenavi.(*)..").should().beFreeOfCycles()` | Module A không bao giờ thấy class ngoài `vn.codenavi.B.api`. Trong Gradle dùng `implementation(project(":modules:B"))` (không `api`) trừ khi `A.api` expose kiểu của `B.api`. Class ngoài `B.api` đánh dấu Kotlin `internal` và kiểm bằng ArchUnit non-`api` package rule | `app` (sở hữu đồ thị liên module và việc ghép adapter; cụ thể các cặp `contest`/`game`/`leaderboard` ↔ `submission` chỉ được gọi qua `submission.api`) |
| 4 | `context-no-composition` | `contextOf(from) !== null` và `layerOf(to)` thuộc `application` hoặc `bootstrap` | `noClasses().that().resideInAPackage("vn.codenavi.<mod>..")` (lặp mọi module nghiệp vụ) `.should().dependOnClassesThat().resideInAPackage("vn.codenavi.app..")` (Konsist cấm `import vn.codenavi.app.` trong mọi file dưới `modules/`) | Không subproject nào trong `modules/*` được phép khai báo dependency tới `:app` ở bất kỳ configuration nào (`implementation`, `api`, `compileOnly` đều cấm; kiểm bằng Gradle task duyệt `configurations.all`). Chỉ `:app` được `implementation` tới các module | `app` |
| 5 | `context-dto-pure` | `own?.layer === 'dto'` và `target?.context === own.context` và `target.layer` thuộc `['service', 'repository', 'controller', 'http']` (theo phần tử thư mục thứ hai sau tên context) | `noClasses().that().resideInAPackage("..dto..").should().dependOnClassesThat().resideInAnyPackage("..service..", "..repository..", "..controller..", "..infrastructure..")` và không phụ thuộc `org.springframework.web.bind.annotation..` (trừ annotation validate chuẩn nếu chọn, ở đây chặn hẳn để DTO thuần) | DTO request/response nội bộ nằm package `internal` (`dto.request`/`dto.response` không nằm trong `api`); chỉ DTO hợp đồng công khai mới đặt ở `api` hoặc được `api` tái sử dụng. `mapper/` là `internal` và là nơi duy nhất chuyển DTO ↔ domain/command | `platform` (chuẩn lớp dùng chung cho mọi module; các module `identity`…`support` chịu kiểm trong module mình) |
| 6 | `context-controller-no-persistence` | `own?.layer === 'controller'` và (`target.context === own.context && target.layer === 'repository'` hoặc `to === 'apps/api/src/platform/store'` hoặc `to` bắt đầu bằng `apps/api/src/platform/store/`). Không tự chặn repo nhóm khác (do `context-no-siblings` chặn) và không chặn gói `mongodb` npm thuần (do `controller-no-db-driver` bổ sung chặn) | Giữ rule hiện hữu `controllers must never depend on infrastructure or repository packages` (`..infrastructure..`, `..repository..`) + bổ sung `accessClassesThat().resideInAnyPackage("org.springframework.jdbc..", "org.jooq..", "java.sql..", "javax.sql..")` để bắt cả gọi `JdbcTemplate`/`DSLContext` trực tiếp mà không import package `repository` | `repository/` và `infrastructure/postgres/` là `internal` (`vn.codenavi.<module>.repository`, `infrastructure` thuộc danh sách cấm ở cross-module test). Controller chỉ phụ thuộc `api` use-case interface của chính module (có thể đặt trong `vn.codenavi.<module>.api`) | `platform` (mọi module có controller, gồm `identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`) |
| 7 | `context-service-no-edge` | `own?.layer === 'service'` và `target.context === own.context` và `target.layer` thuộc `['controller', 'http']` (thư mục con tên `controller` hoặc `http`; tệp gốc `http.ts` có `layer` là `http.ts` nên không khớp điều kiện `includes` này — đây là hành vi thật của predicate trong gate) | `noClasses().that().resideInAPackage("..service..").should().dependOnClassesThat().resideInAnyPackage("..controller..")` + chặn `org.springframework.web.servlet..`, `org.springframework.web.bind.annotation..`, `jakarta.servlet..` trong `..service..` để service không nhận `HttpServletRequest` | `service/` là `internal`; không expose service class qua `api/` mà chỉ expose interface use case tại `api/`. Interface `api/` của chính module không được kế thừa/kiểu tham số từ `controller/` | `platform` (áp dụng mọi module service) |
| 8 | `context-repository-no-use-case` | `own?.layer === 'repository'` và `target.context === own.context` và `target.layer` thuộc `['service', 'controller', 'http']` (cùng lưu ý `http` là tên thư mục thứ hai) | `noClasses().that().resideInAnyPackage("..repository..", "..infrastructure.postgres..").should().dependOnClassesThat().resideInAnyPackage("..service..", "..controller..", "..dto.request..")` (repository trả domain/projection `api`, không nhận request DTO hay gọi service) | `repository/` là `internal`; không đặt repository interface nội bộ vào `api/` trừ khi đó là cổng đọc có chủ đích được phê duyệt (và vẫn chỉ trả DTO/projection, không trả `org.jooq.Record` hay `ResultSet`) | `platform` (kiểm chéo trên `identity`, `catalog`, `authoring`, `submission`, `judging`, `game`, `contest`, `leaderboard`, `audit`, `learning`, `support`) |
| 9 | `transport-via-http` | `contextOf(from) !== null` và `layerOf(to) === 'transport'`, trong khi `from` không khớp `/\/http\.[a-z]+$/` và không chứa `/controller/`. Vì `from` giữ đuôi nên chỉ `contexts/*/http.ts` (hoặc tệp `*.http.*`/`http.*` hợp lệ) và file trong `controller/` được import `transport/`; `dto/`, `service/`, `repository/` import `transport/` đều bị chặn | Chỉ package `vn.codenavi.<module>.controller..` (và adapter web dưới `..transport..` nếu có) được phụ thuộc hợp đồng HTTP dùng chung `vn.codenavi.platform.http..` (`ErrorEnvelope`, `RequestIdFilter`, request context). Rule: `noClasses().that().resideOutsideOfPackages("..controller..", "..platform.http..", "vn.codenavi.app..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.platform.http..")` (nới `..dto.response..` nếu envelope là kiểu trả: tốt hơn giữ `ErrorEnvelope` trong `platform.api` và chỉ chặn servlet/request-context) | Hợp đồng HTTP chung nằm ở `:platform` (`api` exported tối thiểu `ErrorEnvelope`); kiểu `RequestContext`/`HttpServletRequest` không xuất hiện trong `..service..` hoặc `..api..` của module nghiệp vụ | `platform` |
| 10 | `executor-no-facade` | `layerOf(from) === 'executors'` và `layerOf(to)` thuộc `['application', 'contexts', 'bootstrap']`. Executor chỉ đăng ký qua port (`ExecutorRegistryPort`) | Ánh xạ adapter máy chấm/worker client vào package adapter độc lập (ví dụ `vn.codenavi.judging.adapter..` hoặc subproject worker riêng): `noClasses().that().resideInAPackage("vn.codenavi.judging.adapter..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.app..", "vn.codenavi.judging.controller..", "vn.codenavi.judging.service..")`. Adapter chỉ import interface `vn.codenavi.judging.api..` hoặc `vn.codenavi.platform.api..` để đăng ký năng lực | Adapter là `internal` trong package `infrastructure`/`adapter`; port đăng ký (`ExecutorRegistryPort` tương đương `JudgeRegistryPort`/`WorkerLeasePort`) nằm trong `api/` của `judging` hoặc `platform` để adapter không phải import composition root | `judging` |
| 11 | `executor-track-isolated` | `fromTrack = executorTrackOf(from)` khác `null` (thư mục `executors/<track>/` hoặc facade `<track>-executor.ts`) và `to` nằm trong `executors/`, với `executorTrackOf(to) !== fromTrack`. File ở thẳng gốc `executors/` không phải facade track có `fromTrack === null` nên predicate bỏ qua; còn file trong track import helper gốc không thuộc track thì bị chặn vì `toTrack === null !== fromTrack` | `slices().matching("vn.codenavi.judging.track.(*)..").should().beFreeOfCycles()` và với mỗi track trong `algorithm`, `patterns`, `sql`, `sysdesign`: `noClasses().that().resideInAPackage("vn.codenavi.judging.track.$track..").should().dependOnClassesThat().resideInAnyPackage(các package track còn lại)` (chỉ được import `platform`/`executor-common` không chứa luật track cụ thể). Tương đương cấu trúc Go `internal/algorithm`, `internal/patterns`, `internal/sysdesign` trong worker Go | Nếu tách subproject adapter: mỗi track là Gradle subproject chỉ `implementation(project(":platform"))`, không phụ thuộc subproject track khác; nếu gộp trong một subproject thì dùng Kotlin `internal` + ArchUnit package isolation. Chỉ facade `api/` của track (hoặc interface chung `JudgeExecutor`) là exported | `judging` |
| 12 | `transport-no-context` | `layerOf(from) === 'transport'` và `layerOf(to)` thuộc `['contexts', 'bootstrap']`. `transport/` không được nhắm đích context cụ thể | Package hợp đồng/điều phối HTTP chung (`vn.codenavi.platform.http..` và package router/middleware dùng chung) không phụ thuộc `vn.codenavi.<mod>..` cho mọi module nghiệp vụ (chỉ được phụ thuộc `vn.codenavi.platform..` và JDK). Rule: `noClasses().that().resideInAPackage("vn.codenavi.platform.http..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.<mod>..")` lặp cho các module, và tương tự trên `vn.codenavi.platform..` với `..controller..` | Router/pipeline chung nằm `internal` hoặc `api` của `platform` chỉ nhận hàm/handler interface chung; `app` là nơi duy nhất đăng ký controller cụ thể vào pipeline (không dùng `contexts` trong `platform`) | `platform` |
| 13 | `worker-headless` | `from === 'apps/api/src/worker.ts'` và (`layerOf(to) === 'transport'` hoặc `to === 'apps/api/src/app.ts'` hoặc `to === 'apps/api/src/main.ts'` hoặc `contextOf(to) !== null`). **Quan sát chính xác từ source:** vì `to` đã qua `stripExt` nên import `./app.ts` sinh ra `to = 'apps/api/src/app'`, không bằng chuỗi `'apps/api/src/app.ts'` — hai so sánh literal `.ts` ở giữa không bao giờ khớp, phần bảo vệ thực sự chặn `transport` layer và `contexts/`; test TC-21 này tôn trọng nguyên trạng gate (không sửa `boundaries.mjs`) và ghi nhận điểm cần Phase D8/D9 rà lại | Worker profile/subproject (`CODENAVI_ROLE=worker` tương đương plan 35) không được load HTTP controllers: `noClasses().that().resideInAPackage("vn.codenavi.worker..")` (hoặc `@Configuration` worker profile trong `app.config.worker`) `.should().dependOnClassesThat().resideInAnyPackage("..controller..", "org.springframework.web.servlet..", "org.springframework.boot.web.servlet..", "jakarta.servlet..")`. Thêm kiểm Spring context khi chạy profile worker: không có bean `WebMvcConfigurationSupport`/`DispatcherServlet` (`spring.main.web-application-type=none`) | Cấu hình `worker` không phụ thuộc package `controller` của module nào. Nếu tách subproject `:worker`, chỉ dùng `implementation(project(":platform"))` + `implementation` vào các interface `api` cần cho dispatch/lease (`judging.api`), không phụ thuộc Spring Web MVC starter (`spring-boot-starter-web` chỉ nằm ở `:app` profile http) | `judging` (tầng chấm headless; `app` giữ wiring profile `CODENAVI_ROLE=http\|worker\|all`) |
| 14 | `bootstrap-no-transport` | `layerOf(from) === 'bootstrap'` và `layerOf(to) === 'transport'` | Package bootstrap/wiring dùng chung giữa HTTP và worker (`vn.codenavi.app.bootstrap..` hoặc `vn.codenavi.platform.bootstrap..` được worker nạp) không phụ thuộc `..controller..` hay `vn.codenavi.platform.http` phần servlet (`org.springframework.web..`, `jakarta.servlet..`). ArchUnit kiểm `vn.codenavi.app.config` dùng chung không import `..controller..` nếu config đó cũng bật trong worker profile | Tách wiring chung thành `internal` bootstrap config không `implementation` Spring Web; chỉ `:app` web entrypoint mới `implementation("org.springframework.boot:spring-boot-starter-web")` và đăng ký `..controller..` qua `api` use case | `app` |
| 15 | `packages-no-apps` | `layerOf(from) === 'packages'` hoặc `from.startsWith('packages/')`, và `to.startsWith('apps/')` hoặc `to.startsWith('workers/')`. (Gate chỉ duyệt import nội bộ qua `resolveSpecifier`: spec tương đối và alias `@codenavi/...`) | Thư viện dùng chung (`:platform`, các gói contract/event schema thuần, thư viện JSON/digest dùng lại) không phụ thuộc subproject triển khai `:app` hoặc worker executable. ArchUnit: `vn.codenavi.platform..` không depend `vn.codenavi.app..` (đã nằm trong `platform-leaf` ở dòng 2) và mọi module `..api..` contract thuần không depend `vn.codenavi.app..` | Package `api/` của `:platform` là published API (`api` exported); các thư viện contract không khai báo `api(project(":app"))`. Thư viện contract chỉ `api` các thư viện thuần khác | `platform` |
| 16 | `workers-leaf` | `layerOf(from) === 'workers'` (`workers/` ở gốc repo cho tệp JS/TS) và `to.startsWith('apps/')` | Worker chạy ngoài tiến trình (thư mục worker Go và worker SQL ngoài server (trong `workers/`)) giao tiếp chỉ bằng hợp đồng message JSON/envelope trên mạng, không import mã server. Trên subproject JVM nếu có worker riêng: `noClasses().that().resideInAPackage("vn.codenavi.worker..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.app..", "..repository..", "..service..")` | Worker process/module không có dependency Gradle tới implementation module của server; chỉ được dùng bản copy/schema hợp đồng mạng độc lập (`contract` schema JSON, không phải JVM class nội bộ `internal`) | `judging` |
| 17 | `web-http-only` | `layerOf(from) === 'web'` (`apps/web/`) và `to.startsWith('apps/api/src')` (không import mã nguồn server kể cả type từ thư mục server qua đường dẫn tương đối) | Biên client-server đã là ranh giới deployable HTTP. Tương đương ở phía server: DTO trả HTTP không được là entity/DB row, và package public API không lộ lớp persistence. ArchUnit: `noClasses().that().resideInAPackage("..controller..")` (và `..api..` DTO) `.should().dependOnClassesThat().resideInAnyPackage("..infrastructure.postgres..", "org.jooq..")` — mapper chuyển row sang DTO trước khi trả controller | Phía client không có phụ thuộc Gradle tới server jar (chỉ dùng OpenAPI/JSON đã chốt). Ở server, `api` DTO thuộc package `api` exported; bản ghi DB/entity luôn `internal` trong `infrastructure` | `app` (biên HTTP hệ thống; các module `identity`…`support` chịu trách nhiệm DTO module mình) |
| 18 | `web-feature-no-siblings` | `webFeatureOf(from)` và `webFeatureOf(to)` khác `null` và khác nhau (thư mục feature A trong web không import feature B) | Ánh xạ vào cắt lát tính năng trong module hoặc module nghiệp vụ ngang nhau: (a) `context-no-siblings` ở dòng 3 cho cross-module; (b) nếu một module tách `feature` con: `slices().matching("vn.codenavi.<mod>.feature.(*)..").should().beFreeOfCycles()` và cấm truy cập trực tiếp package `internal` của feature láng giềng (chỉ qua interface `api` hoặc domain event). Nếu áp cho client web/Android feature modules thì ArchUnit không chạy trên JS — dùng Gradle project isolation của các module `:feature:*` trên Android hoặc import gate phía web | Feature slice chỉ export phần ở `api/`; phần `internal/` không bị feature khác import. Cross-feature dùng `implementation` chứ không `api` để tránh transitive coupling | `app` (đồ thị slice; mỗi module nghiệp vụ tự giữ ranh giới trong module mình) |
| 19 | `web-shared-leaf` | `from` khớp `^apps/web/src/(core\|components)/` và `webFeatureOf(to) !== null` | Lõi UI/shared kernel (`platform` shared kernel, hoặc `core`/`components` phía client) không được nhắm vào feature cụ thể: `noClasses().that().resideInAPackage("vn.codenavi.platform..").should().dependOnClassesThat().resideInAnyPackage("vn.codenavi.<mod>..")` (mirror trực tiếp `platform-leaf` ở backend) | Chỉ package shared kernel là exported cho feature dùng; không chiều ngược lại. Feature dùng `implementation` vào shared kernel; shared kernel không có dependency ngược | `platform` |
| 20 | `web-domain-leaf` | `from` khớp `^apps/web/src/domain/` và (`webFeatureOf(to) !== null` hoặc `to` bắt đầu bằng `apps/web/src/components/`). Lưu ý khác `domain-pure`: rule này chỉ chặn feature và `components/` chứ không chặn `core/` hoặc import ngoài | Ánh xạ domain luật thuần (client Kotlin domain hoặc `platform.domain`): `noClasses().that().resideInAPackage("..domain..").should().dependOnClassesThat().resideInAnyPackage("..feature..", "..ui..", "..components..", "..controller..")` | Package `..domain..` là thuần và `internal` (hoặc thuộc thư viện thuần `platform.domain` exported), không phụ thuộc thư viện UI/compose/component trong Gradle `dependencies` | `platform` |
| 21 | `content-no-runtime-import` | `from` bắt đầu bằng `apps/`, `packages/` hoặc `workers/` và `to` bắt đầu bằng `content/`. (Chỉ chặn import module code từ thư mục `content/`; đọc file JSON/Markdown lúc runtime không đi qua cạnh import nên không bị rule chặn, còn bị `folder-layout.test.mjs` quản dữ liệu) | Ngân hàng nội dung là **dữ liệu tĩnh** (JSON/MD đóng gói resource), runtime không load `content/` như package code. Trên Spring đích chỉ một điểm nạp có tên được phép đọc resource nội dung khi seed: `apps/server/app/src/main/kotlin/vn/codenavi/app/seed/ContentSeedService.kt` (và adapter resource loader thuộc `platform`/`app`). ArchUnit: cấm mọi class ngoài `vn.codenavi.app.seed..` (và loader resource `platform`) tham chiếu hằng đường dẫn nội dung — kiểm bằng ArchUnit field access hoặc test quét chuỗi resource seed (`ContentSeedService` là điểm duy nhất gọi repository ghi catalog/authoring). Konsist có thể cấm `import` hoặc đọc đường dẫn `content/problems` ngoài seed loader | Chỉ `:app` (hoặc `:platform` resource loader nội bộ) giữ task đóng gói resource nội dung vào jar; module nghiệp vụ `catalog`/`authoring` không import trực tiếp thư mục seed mà nhận command gọi qua `api` (`PublishSeedRevision`, `UpsertCatalogEntry`) từ `ContentSeedService` | `platform` (nạp dữ liệu lặp lại an toàn `platform.content_seed_runs`; `app` điều phối `ContentSeedService` qua `catalog`/`authoring` API) |

### 3.3 Ví dụ ArchUnit Kotlin hoàn chỉnh cho các rule chưa có trong `ArchitectureBoundaryTest.kt`

Các lớp snippet dưới đây viết theo đúng DSL `ArchRuleDefinition.noClasses()` và `SlicesRuleDefinition.slices()` đang dùng trong `apps/server/architecture-tests/src/test/kotlin/vn/codenavi/architecture/ArchitectureBoundaryTest.kt` (sẽ bổ sung vào phase 35 bởi chủ sở hữu mã Spring, không phải file Phase 21 sửa):

```kotlin
private val domainModules = listOf(
    "identity", "catalog", "authoring", "submission", "judging",
    "game", "contest", "leaderboard", "audit", "learning", "support", "tutor",
)

// context-no-composition + bootstrap-no-transport (shared worker-safe config)
@Test
fun `modules never depend on app composition and shared bootstrap never touches web edge`() {
    for (mod in domainModules) {
        noClasses().that().resideInAPackage("vn.codenavi.$mod..")
            .should().dependOnClassesThat().resideInAPackage("vn.codenavi.app..")
            .allowEmptyShould(true).check(classes)
    }
    noClasses().that().resideInAPackage("vn.codenavi.app.bootstrap..")
        .should().dependOnClassesThat().resideInAnyPackage("..controller..", "org.springframework.web.servlet..", "jakarta.servlet..")
        .allowEmptyShould(true).check(classes)
}

// context-controller-no-persistence (bytecode access catches JDBC/jOOQ calls even without field import)
@Test
fun `controllers never access jdbc jooq or sql driver classes directly`() {
    noClasses().that().resideInAPackage("..controller..")
        .should().accessClassesThat().resideInAnyPackage(
            "org.springframework.jdbc..", "org.jooq..", "java.sql..", "javax.sql..", "org.postgresql..",
        )
        .allowEmptyShould(true).check(classes)
}

// context-service-no-edge + context-repository-no-use-case + context-dto-pure
@Test
fun `layer direction inside each module points service to port to repository only`() {
    noClasses().that().resideInAPackage("..service..")
        .should().dependOnClassesThat().resideInAnyPackage("..controller..")
        .allowEmptyShould(true).check(classes)
    noClasses().that().resideInAnyPackage("..repository..", "..infrastructure.postgres..")
        .should().dependOnClassesThat().resideInAnyPackage("..service..", "..controller..", "..dto.request..")
        .allowEmptyShould(true).check(classes)
    noClasses().that().resideInAPackage("..dto..")
        .should().dependOnClassesThat().resideInAnyPackage("..service..", "..repository..", "..controller..", "..infrastructure..")
        .allowEmptyShould(true).check(classes)
}

// worker-headless cho Gradle multi-profile CODENAVI_ROLE=worker
@Test
fun `worker role beans never touch servlet or mvc types`() {
    noClasses().that().resideInAPackage("vn.codenavi.app.config.worker..")
        .or().resideInAPackage("vn.codenavi.judging.worker..")
        .should().dependOnClassesThat().resideInAnyPackage(
            "jakarta.servlet..", "org.springframework.web.servlet..", "..controller..",
        )
        .allowEmptyShould(true).check(classes)
}
```

## 4. Ngoại lệ hiện hữu, điều kiện loại bỏ và quyền sở hữu dữ liệu

### 4.1 `EXCEPTIONS` và `ORPHANS` tại mốc kiểm tra

- `EXCEPTIONS` trong `infra/scripts/gates/boundaries.mjs` là mảng rỗng (`const EXCEPTIONS = []`), với chú thích ngay trên khai báo xác nhận danh sách được giữ cố ý rỗng sau khi bộ render Pattern được đưa về shared components. Chạy thực tế `checkBoundaries()` cho `exempted: 0`.
- `ORPHANS` cũng là mảng rỗng (`[]`): 147 API module đều đến được từ một trong ba entrypoint production (`app.ts`, `main.ts`, `worker.ts`), không có module mồ côi được miễn trừ.

| Bảng ngoại lệ | Mục đang áp dụng | File `from` → `to` | Rule | Chủ xử lý | Điều kiện loại bỏ / hạn |
|---|---|---|---|---|---|
| `EXCEPTIONS` (ranh giới import) | **Không có (0)** | — | — | — | Không được thêm ngoại lệ mới nếu chưa có lý do gỡ cụ thể |
| `ORPHANS` (module unreachable) | **Không có (0)** | — | — | — | Bắt buộc phải có `reason` và `removeWhen` nếu tương lai thêm, và gate tự báo lỗi `[stale-orphan]` khi module trở nên reachable hoặc biến mất |

Quy tắc cơ học của gate khi đối chiếu ngoại lệ (đã kiểm chứng trong `exceptionFor` và `checkBoundaries`):

1. Một ngoại lệ chỉ khớp khi `ex.from === from` (đúng đường dẫn một tệp nguồn, **không phải** tiền tố thư mục) và `ex.rule === ruleId` (đúng một rule ID). Riêng phía đích mới cho phép `to === ex.to || to.startsWith(ex.to + '/')` — nhưng vì `from` khóa cứng một tệp nên không bao giờ có ngoại lệ wildcard toàn thư mục. Mọi ngoại lệ tương lai trong tài liệu thiết kế cũng phải ghi rõ `owner` (một module trong 13 module ở trên) và `removeWhen` (điều kiện xoá) cùng hạn mục tiêu.
2. Nếu một ngoại lệ không còn khớp cạnh thật nào, gate tự kết thúc lỗi với mã `[stale-exception]` buộc phải xoá — danh sách ngoại lệ chỉ có thể co lại.
3. Gate từ chối thêm vi phạm bằng cách nới rule: `tests/infra/service-boundaries.test.mjs` kiểm mọi rule bắn đúng trên cạnh sai và im lặng trên cạnh đúng, và `ruleDocFindings` bắt buộc bảng rule trong ADR 0009 khớp 1-1 với `RULES`. Plan cũng yêu cầu "cấm thêm ngoại lệ toàn thư mục để qua kiểm tra" — không có ngoại lệ chu kỳ trong gate (`cycleFindings` không áp dụng `EXCEPTIONS`).

### 4.2 Quyền ghi dữ liệu khi chuyển sang PostgreSQL 17 trên Spring

Ở Node, `DATA_OWNERSHIP` (24 collection, mỗi collection đúng một context mở — kiểm tra qua `dataOwnershipFindings` và đối chiếu `docs/audit/database-inventory.md`) là nửa thứ hai của việc tách dịch vụ. Sang Spring đích thuần PostgreSQL 17, ranh giới sở hữu được siết bằng database role `REVOKE` cứng thay vì chỉ dựa vào import:

- `submission` là chủ duy nhất schema `submission` (`records`, 4-bảng vertical split `record_payloads`/`record_results`/`record_private_results`, `record_histories`, `operations`, `outbox_events`, `rejudge_batches`); `record_private_results` bị `REVOKE` quyền đọc trực tiếp từ role module khác.
- `judging` là chủ duy nhất `judging.tasks` (lease `SKIP LOCKED`, priority), `task_attempts`, `executor_capabilities`. Không context nào khác mở bảng này.
- `identity` sở hữu schema `identity`, `catalog` sở hữu `catalog` (`problems`, `bookmarks`), `authoring` sở hữu `authoring` (`revisions`, `publications`), `game` sở hữu `game` (`runs`, `hint_unlocks`), `contest` sở hữu `contest`, `leaderboard` sở hữu `leaderboard` (`user_profiles`, `contest_standings`), `audit` sở hữu `audit.events` (append-only `REVOKE UPDATE/DELETE/TRUNCATE`, hash-chain), `learning` sở hữu `learning` (`drafts`, `preferences`), `support` sở hữu `support` (`tickets`), `platform` sở hữu `platform` (`rate_limits`, `erasure_tombstones`, `processed_events`, `content_seed_runs`), `tutor` sở hữu `tutor`.
- Kèm quy tắc ArchUnit/Konsist phổ biến: adapter JDBC/jOOQ của module A chỉ được tham chiếu bảng/schema của module B qua lời gọi `api` port hoặc consumer `outbox_events`/`processed_events` (kiểm tra bằng cách sinh lớp jOOQ riêng theo từng schema và giữ mỗi schema generated package trong `infrastructure.postgres` `internal` của đúng module chủ; ArchUnit cấm import `vn.codenavi.<other>.infrastructure.postgres..`).

## 5. Đặc tả tách `SubmissionRecordReadPort` (7 phương thức) thành 3 port hẹp — SPEC ONLY

Mục này là thiết kế cho phase sở hữu mã D9 (Phase 03 D9) thực thi. Phase 21 **không** sửa `apps/api/src/platform/contracts/ports.ts` và không sửa các repository.

### 5.1 Bảy phương thức hiện tại và consumer thật (đã grep xác minh)

`SubmissionRecordReadPort` tại `apps/api/src/platform/contracts/ports.ts` (dòng 43–57, 7 method khai báo ở dòng 50–56) gồm đúng 7 phương thức. Việc ai dùng phương thức nào được kiểm bằng tìm kiếm toàn bộ `apps/api/src` và đọc thân hàm consumer:

| # | Phương thức và chữ ký chính xác trong `ports.ts` | Triển khai trong `SubmissionRepository` | Consumer nào thực sự gọi (bằng chứng file và hàm) | Nhóm `Pick` nhận |
|---|---|---|---|---|
| 1 | `finishedSubmitRecords(domainId: string): Promise<any[]>` | `submission-repository.ts:41` (lọc `purpose='submit'`, `lifecycle='finished'`, chiếu `uid`, `pid`, `codenavi.createdAt`, `codenavi.verdict`, sắp theo `createdAt`, `_id`) | Chỉ **leaderboard**: `leaderboard-repository.ts:40` chuyển tiếp `this.sources.records.finishedSubmitRecords(domainId)`; `leaderboard-service.ts:48` gọi `this.repository.finishedSubmitRecords(domainId)` | `LeaderboardRecordReadPort` |
| 2 | `hasSolvedSubmission(domainId: string, uid: number, problemId: number): Promise<any \| null>` | `submission-repository.ts:56` (`findOne` thêm `verdict='AC'`, chiếu `_id`) | Chỉ **leaderboard**: `leaderboard-repository.ts:52` chuyển tiếp; `leaderboard-service.ts:66` kiểm trạng thái `'solved'` | `LeaderboardRecordReadPort` |
| 3 | `hasSubmission(domainId: string, uid: number, problemId: number): Promise<any \| null>` | `submission-repository.ts:70` (`findOne` lọc `purpose='submit'`, chiếu `_id`, không sort) | Chỉ **leaderboard**: `leaderboard-repository.ts:56` chuyển tiếp; `leaderboard-service.ts:67` chỉ kiểm truthy/falsy để trả `'attempted'` hay `'unattempted'` | `LeaderboardRecordReadPort` |
| 4 | `acceptedStarRows(domainId: string, uid: number, problemId: number): Promise<any[]>` | `submission-repository.ts:77` (lọc AC, chiếu `codenavi.stars`, sort giảm dần, `limit(100)`) | Chỉ **leaderboard**: `leaderboard-repository.ts:60` chuyển tiếp; `leaderboard-service.ts:72` đọc sao đã giải | `LeaderboardRecordReadPort` |
| 5 | `scoreboardRecords(domainId: string, contest: any): Promise<any[]>` | `submission-repository.ts:93` (lọc `pid: { $in: contest.problemIds }`, `createdAt` trong `[startAt, endAt)`, chiếu `_id, uid, pid, codenavi`) | Chỉ **contest**: `contest-repository.ts:145` gọi `this.sources.records.scoreboardRecords(domainId, contest)`; `contest-context.ts:162` gọi `this.repository.scoreboardRecords(domainId, contest)`. Không nơi nào trong contest gọi 6 method còn lại của port này | `ContestRecordReadPort` |
| 6 | `finishedCampaignRecords(domainId: string, uid: number, pillars: string[]): Promise<any[]>` | `submission-repository.ts:107` (gọi `allRecordsByCreatedAt` với `mode: { $in: pillars }`, phân trang keyset 1000 dòng) | Chỉ **game** (qua wrapper repository): `game-repository.ts:55` gọi `this.sources.records.finishedCampaignRecords(domainId, uid, CAMPAIGN_MODES)`. `GameContext` (`game-context.ts:71`) gọi wrapper `this.repository.finishedCampaignRecords(domainId, uid)` — wrapper 2 tham số tự truyền hằng `CAMPAIGN_MODES` | `GameRecordReadPort` |
| 7 | `weeklyCampaignRecords(domainId: string, modes: string[], problemIds: number[], start: Date, end: Date): Promise<any[]>` | `submission-repository.ts:120` (trả `[]` ngay nếu `problemIds` rỗng; lọc AC + mode + khoảng `[start, end)`, phân trang keyset) | Chỉ **game** (qua wrapper repository): `game-repository.ts:59` gọi `this.sources.records.weeklyCampaignRecords(domainId, CAMPAIGN_MODES, problemIds, start, end)`. `GameContext` (`game-context.ts:161`) gọi wrapper 4 tham số `(domainId, problemIds, win.start, win.end)` | `GameRecordReadPort` |

Chi tiết quan trọng từ consumer code:

- Ba khe hẹp hoàn toàn **rời nhau và phủ kín** bộ 7 method: 1 + 2 + 4 = 7. Mỗi module chỉ dùng đúng tập con của nó. Test Phase 21 đọc AST `ports.ts` và khẳng định phép phân hoạch này.
- Trong `GameRepository` (`apps/api/src/contexts/game/repository/game-repository.ts:11`) hằng `CAMPAIGN_MODES` gồm 6 mode thực tế (`system_design`, `design_pattern`, `stdin_stdout`, `function`, `class_sequence`, `sql_query`). Chú thích ở `game-repository.ts:8-10` giải thích tên tham số `pillars` trong port là tên lịch sử, còn giá trị lọc thật là `mode` của manifest bài. Vì vậy interface `Pick` ở tầng port vẫn giữ nguyên chữ ký gốc (3 tham số cho `finishedCampaignRecords`, 5 tham số cho `weeklyCampaignRecords`), còn adapter chuyển đổi tham số nằm ở `GameRepository` — không đổi ngữ nghĩa truy vấn.
- Ngoài `records`, cả ba consumer còn nhận các dependency khác không thuộc phạm vi tách này: `GameSources` còn `admission?: SubmissionAdmissionReadPort` (tách riêng đúng theo chú thích `ports.ts:59-63`), `campaign`, `profiles`, `log`; `LeaderboardSources` còn `problems: ProblemReadPort`; `ContestSources` còn `getProblemDoc`, `canViewProblem`, `activeRevision`, `log` truyền qua `ContestContext` deps (chỉ `records` là `SubmissionRecordReadPort`).

### 5.2 Ba interface hẹp đề xuất bằng `Pick` (giữ một triển khai duy nhất)

Đặc tả kiểu đề xuất đặt tại `ports.ts` khi phase D9 được phê duyệt sửa mã:

```ts
export type ContestRecordReadPort = Pick<SubmissionRecordReadPort, 'scoreboardRecords'>;

export type GameRecordReadPort = Pick<
    SubmissionRecordReadPort,
    'finishedCampaignRecords' | 'weeklyCampaignRecords'
>;

export type LeaderboardRecordReadPort = Pick<
    SubmissionRecordReadPort,
    'finishedSubmitRecords' | 'hasSolvedSubmission' | 'hasSubmission' | 'acceptedStarRows'
>;
```

Sau đó các trường nguồn đọc thu hẹp kiểu khai báo (chỉ đổi annotation kiểu, không đổi cách gọi):

- `ContestSources.records: ContestRecordReadPort` (thay `SubmissionRecordReadPort` tại `contest-repository.ts:10`) và kiểu `records` trong deps của `ContestContext` (`contest-context.ts:19`).
- `GameSources.records: GameRecordReadPort` (`game-repository.ts:14`). `GameContext` không cầm trực tiếp `records` port để gọi (chỉ truyền `sources` vào `new GameRepository(store, sources)` tại `game-context.ts:45`) nên chỉ cần thu hẹp `GameSources`.
- `LeaderboardSources.records: LeaderboardRecordReadPort` (`leaderboard-repository.ts:7`).
- Ở composition root `apps/api/src/application/codenavi-service.ts:159-175` (nơi hiện tạo một biến `const submissionRecordRead: SubmissionRecordReadPort = this.submissionContext.repository` rồi truyền cùng object đó vào `leaderboardContext`, `contestContext`, `gameContext`): có thể giữ một biến hoặc tạo ba hằng định kiểu hẹp `const contestRecords: ContestRecordReadPort = this.submissionContext.repository`, `const gameRecords: GameRecordReadPort = ...`, `const leaderboardRecords: LeaderboardRecordReadPort = ...` và truyền đúng biến cho từng context. Tại bước ghép không cần cast `as any`.

Tương đương trên Spring (khi module `submission` giữ schema `submission.records`):
- Đặt 3 interface Java/Kotlin hẹp trong package xuất `vn.codenavi.submission.api` (exported, không chứa kiểu jOOQ/Row): `ContestScoreboardRecordQuery` (một method `scoreboardRecords(domainId, contestWindow)`), `GameCampaignRecordQuery` (`finishedCampaignRecords` và `weeklyCampaignRecords`), `LeaderboardSubmissionRecordQuery` (`finishedSubmitRecords`, `hasSolvedSubmission`, `hasSubmission`, `acceptedStarRows`). Hoặc nếu muốn interface do phía gọi sở hữu theo DIP nghiêm ngặt, khai báo interface trong package `api` của module gọi và adapter implementation `internal` tại `submission.infrastructure` (đăng ký bean tại `app` composition).
- Chỉ một class adapter `internal` trong `submission` (`JdbcSubmissionRecordReadAdapter` / `SubmissionRepository` hiện hữu trên Node) implement cả ba interface — tránh tạo 3 bản sao truy vấn SQL. Các module gọi (`contest`, `game`, `leaderboard`) chỉ `implementation(project(":modules:submission"))` để thấy `submission.api`, không bao giờ import `submission.infrastructure` (ArchUnit bắt lỗi ngay).

### 5.3 Tương thích ngược và các điểm phải đồng bộ khi D9 sửa mã

1. **Tính thay thế (Liskov) và typing cấu trúc:** vì cả ba là `Pick` từ chính `SubmissionRecordReadPort`, `SubmissionRepository` (`class SubmissionRepository implements SubmissionRecordReadPort` tại `submission-repository.ts:26`) tự động thoả cả ba kiểu hẹp mà không cần sửa chữ ký method nào. Mọi caller cũ truyền đối tượng `SubmissionRepository` (rộng hơn) vào tham số kiểu hẹp vẫn hợp lệ. Chiều ngược lại bị chặn đúng mục tiêu D9: một `GameRecordReadPort` không gọi được `scoreboardRecords` hay `finishedSubmitRecords` ở thời biên dịch.
2. **Gỡ rờiphương thức (detached method) mất `this`:** cả 7 method trong `SubmissionRepository` đều truy cập `this.records` (hoặc `this.allRecordsByCreatedAt` truy cập `this.records`). Nếu ai viết `const f = port.scoreboardRecords; await f(...)` thì `this` là `undefined` và ném lỗi runtime dù biên dịch qua (kiểu method shorthand trong TS không tự bind `this`). Quy tắc bắt buộc: luôn truyền **object port** (cách hiện tại `this.sources.records.m(...)` là an toàn), hoặc nếu bắt buộc truyền hàm rời thì phải `.bind(port)` / bọc arrow `(d, c) => port.scoreboardRecords(d, c)`. Test Phase 21 đã kiểm chứng `repoA.scoreboardRecords.bind(repoA)` cho kết quả khớp lời gọi trực tiếp.
3. **`hasSubmission` không có sort — chỉ cam kết sự tồn tại:** vì triển khai dùng `findOne` không sort (`submission-repository.ts:70-75`), sau khi chèn dữ liệu theo thứ tự khác nhau vào hai kho bộ nhớ, `_id` của bản ghi trả về có thể khác nhau trong khi cả hai đều hợp lệ. Consumer duy nhất (`leaderboard-service.ts:67`) chỉ dùng giá trị truthy/falsy. Bộ kiểm tương thích nên so `null` vs non-null cho `hasSubmission` (hoặc thêm tie-breaker sort `_id` vào repository nếu phase D9 muốn quyết định determinism rõ hơn — nhưng phải là quyết định của phase D9, không tự ý đổi ở đây). Các query phân trang/`allRecordsByCreatedAt` đã sort `(createdAt, _id)` nên so sánh mảng bằng `deepEqual` ổn định (đã chạy thật trên hai instance `MemoryStore` chèn thứ tự ngược nhau và pass).
4. **Cổng kiểm tra cũ cần phase D9 cập nhật đồng bộ khi đổi kiểu trường `records`:** `tests/api/architecture-layers.test.ts` hiện có:
   - hằng regex `NARROW_RECORD_SOURCE_PATTERN = /\brecords\s*:\s*SubmissionRecordReadPort\b/` và vòng lặp dòng 162–167 bắt cả ba repository (`contest-repository.ts`, `game-repository.ts`, `leaderboard-repository.ts`) phải match đúng chuỗi `records: SubmissionRecordReadPort`;
   - phép kiểm `/class SubmissionRepository implements SubmissionRecordReadPort\b/` ở dòng 152 (dòng này vẫn đúng sau khi tách vì `SubmissionRepository` tiếp tục implement port gốc).
   Khi D9 đổi 3 dòng khai báo `records` sang tên kiểu hẹp, người thực thi D9 **phải cập nhật** `NARROW_RECORD_SOURCE_PATTERN` trong `tests/api/architecture-layers.test.ts` (việc này thuộc D9.A.5 của plan: "Thay kiểm tra phụ thuộc vào một tên kiểu cụ thể bằng kiểm tra đúng tập phương thức", cộng thêm mẫu âm "Game gọi bảng điểm" và "repository nhận collection thô" và bài kiểm kiểu lúc build). Phase 21 không chỉnh file test này.
5. **Mock test tối thiểu:** sau khi tách, test có thể dựng mock chỉ gồm 1 phương thức (`{ scoreboardRecords: async () => [...] }`) cho contest mà không cần `as unknown as SubmissionRecordReadPort`; các mock cũ có đủ 7 method vẫn chạy bình thường. Kiểm tra hành vi thật trên hai cài đặt/kho (`MemoryStore` độc lập và bộ fixture repository khác nhau) cho cùng kết quả trên tập truy vấn hỗ trợ đã được Phase 21 chạy thông qua; phần so sánh song song `MongoStore` thật trên Mongo tạm vẫn thuộc lệnh `npm run test:mongo` của phase D9 theo đúng quy ước chứng cứ (không dùng PASS MemoryStore để chứng nhận Mongo thật).

## 6. Liên hệ lệnh kiểm thu và ranh giới bằng chứng

- Kiểm chứng TC-21 và domain contract: `node --test tests/api/dependency-graph-rules.test.ts tests/api/domain-contract.test.ts`.
- Bộ kiểm nhóm 19–24: `node --test tests/api/domain-contract.test.ts tests/api/architecture-layers.test.ts tests/api/openapi-contract.test.ts` (các file `architecture-layers` và `openapi-contract` do phiên/phase khác sở hữu; Phase 21 chỉ chạy và ghi nhận trung thực kết quả, không sửa chúng).
- Kiểm topology thư mục và liên kết tài liệu: `node --test tests/infra/folder-layout.test.mjs`, `node infra/scripts/gates/boundaries.mjs`, và `node infra/scripts/gates/check-doc-links.mjs docs/dependency-rules-spring-map.md`.
- Mọi kết quả trên chứng minh Node AST/gate và kiểm chứng thiết kế. Trên hệ Spring đích (`apps/server`), các quy tắc mở rộng trong mục 3 chỉ được coi là PASS khi chạy thật `./gradlew :architecture-tests:test` sau khi phase sở hữu bổ sung các rule vào `ArchitectureBoundaryTest.kt` và tạo đủ module Gradle đích (`learning`, `support`); hiện trạng ArchUnit của `apps/server` đã PASS 6/6 test trong sổ thực hiện, còn các quy tắc mở rộng chưa viết vào Kotlin trong phase này được đánh dấu `NOT_RUN` trên hệ Spring.

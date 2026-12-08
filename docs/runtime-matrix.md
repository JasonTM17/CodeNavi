# Ma trận runtime và điều kiện bật khả năng chấm

> **Định vị lại thư mục (08/12/2026):** ngày snapshot 28/11/2026 bên dưới giữ nguyên số liệu.
> Tên component đã dời theo taxonomy ADR 0009 — `plugins/codenavi-method` →
> `apps/api/src/executors/algorithm-executor.ts`, `plugins/codenavi-patterns` →
> `pattern-executor.ts`, `plugins/codenavi-sysdesign` → `sysdesign-executor.ts`,
> `plugins/codenavi-sql` → `sql-executor.ts` + `workers/sql/`, `modules/codenavi-*` →
> `packages/judge-*`, `deploy/codenavi/` → `infra/docker/`,
> `scripts/codenavi/platform-integration.mjs` → `infra/scripts/mongo-integration.mjs`.

## Trạng thái tại ngày 28/11/2026

CodeNavi hiện vận hành theo ma trận **4 trụ cột / 7 runtime IDs** (`cpp`, `python`, `java`, `javascript`, `postgresql`, `mysql`, `sysdesign_sim`) và **6 execution modes** (`stdin_stdout`, `function`, `class_sequence`, `sql_query`, `system_design`, `design_pattern`).

Tình trạng chứng nhận cục bộ (28/11/2026):
- **System Design (`system_design:sysdesign_sim`):** `apps/api/src/executors/sysdesign-executor.ts` chạy `runStartupAttestation()` khi khởi động để tự chứng nhận và đăng ký `verified: true`, `cancellationSafe: true`.
- **SQL (`postgresql` 17.12 & `mysql` 8.4.13):** Đã vượt qua **15/15 behavioral checks** và **20/20 catalog problems** trên Docker Desktop (`postgres:17-bookworm`, `mysql:8.4`) tại Windows + WSL2; trên Linux CI/production vẫn giữ nguyên cô lập `--network none` + AF_UNIX socket và yêu cầu certificate khớp commit/image.
- **Design Pattern (`design_pattern` × 4 ngôn ngữ):** Đã vượt qua kiểm định corpus cục bộ **60/60 reference AC + 60/60 run-mode AC + 120/120 mutants WA** qua `CODENAVI_LOCAL_PATTERN_CERT=1`; ở production `apps/api/src/executors/pattern-executor.ts` mặc định **fail-closed**, đòi hỏi `GO_JUDGE_URL` và `P04_PATTERN_MATRIX` attestation trên Linux.
- **Algorithm (`stdin_stdout`, `function`, `class_sequence` × 4 ngôn ngữ):** `91/91` unit/catalog/custom tests đạt; **GoJudge Linux sandbox matrix** (`12` checked + `12` custom cells) vẫn `blocked` trên Windows vì `writableCgroup: false` và chưa có `GO_JUDGE_URL`, chờ runner Linux CI.
- **MongoDB (`mongo:8.0` `8.0.38`) & Chromium (`Browser QA`):** `infra/scripts/mongo-integration.mjs --all` đạt `7/7` lifecycle + `8/8` HTTP trên Docker `mongo:8.0`; `tests/e2e/browser-check.mjs` đạt `25/25` kịch bản desktop/mobile với API fixture.

## 1. Bảng tổng hợp 7 Runtime IDs

| Runtime ID | Trụ cột / Mode | Engine / Môi trường tham chiếu | Trạng thái 28/11/2026 |
|---|---|---|---|
| `sysdesign_sim` | `system_design` | Deterministic TS Simulator (`@codenavi/sysdesign`) | **Verified (`runStartupAttestation`)** — 12/12 levels pass |
| `postgresql` | `sql_query` | `postgres:17-bookworm` (PG `17.12`, `psycopg` `3.3.9`) | **Verified Local Docker** (`15/15` + `20/20`), chờ Linux CI confirm |
| `mysql` | `sql_query` | `mysql:8.4` (MySQL `8.4.13`, `PyMySQL` `1.2.4`) | **Verified Local Docker** (`15/15` + `20/20`), chờ Linux CI confirm |
| `python` | `stdin_stdout`, `function`, `class_sequence`, `design_pattern` | Python `3.12` / GoJudge sandbox | Algo: Unit pass, GoJudge `blocked`; Patterns: Local corpus `AC/WA` pass, GoJudge prod `blocked` |
| `cpp` | `stdin_stdout`, `function`, `class_sequence`, `design_pattern` | `g++ -std=c++17` / GoJudge sandbox | Algo: Unit pass, GoJudge `blocked`; Patterns: Local corpus `AC/WA` pass, GoJudge prod `blocked` |
| `java` | `stdin_stdout`, `function`, `class_sequence`, `design_pattern` | OpenJDK `javac`/`java` / GoJudge sandbox | Algo: Unit pass, GoJudge `blocked`; Patterns: Local corpus `AC/WA` pass, GoJudge prod `blocked` |
| `javascript` | `stdin_stdout`, `function`, `class_sequence`, `design_pattern` | Node.js `v24.12.0` / GoJudge sandbox | Algo: Unit pass, GoJudge `blocked`; Patterns: Local corpus `AC/WA` pass, GoJudge prod `blocked` |

## 2. Image references khóa bằng digest (`infra/docker/images.lock.json`)

| Biến | Reference khóa bằng digest | Trạng thái 28/11/2026 |
|---|---|---|
| `NODE_IMAGE` | `node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530` | Registry-resolved (Node v24.12.0 verified local) |
| `MONGO_IMAGE` | `mongo:8.0@sha256:479e85ced54ffb8a40dade1dcde2da2a9ae858515b9415e9cc54bfb8f0575d01` | **Pulled & Verified (`8.0.38`)** (`lifecycle` 7/7 + `http` 8/8) |
| `CODENAVI_POSTGRES_IMAGE` | `postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` | **Pulled & Verified (`17.12`)** (`15/15` + `20/20`) |
| `CODENAVI_MYSQL_IMAGE` | `mysql:8.4@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00` | **Pulled & Verified (`8.4.13`)** (`15/15` + `20/20`) |
| `PYTHON_IMAGE` | `python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64` | Registry-resolved (Python `3.12.13` venv verified local) |
| `DOCKER_CLI_IMAGE` | `docker:cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25` | Registry-resolved |
| `CADDY_IMAGE` | `caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` | Registry-resolved |

## 3. Cổng chứng nhận & Ranh giới fail-closed

- **Algorithm (`apps/api/src/executors/algorithm-executor.ts`):** Yêu cầu `P04_ALGORITHM_MATRIX` và `customRun.version === "codenavi-custom-run/1"` (12 checked + 12 custom cells, cancel ACK < 5s) qua `GO_JUDGE_URL`; cổng nằm ở `validateRuntimeAttestation`.
- **Design Patterns (`apps/api/src/executors/pattern-executor.ts` + `packages/judge-patterns/`):** Yêu cầu `gate === "P04_PATTERN_MATRIX"` (`verifyPatternAttestation`), `dirty === false`, `cancellation.status === "pass"`, `resources.status === "pass"`, `sandbox.seccomp === true`, `sandbox.fixSymlinkEscape === true` và khớp `runtimeImageDigest` / `evidenceSha256` / `sourceCommit` qua `GO_JUDGE_URL`. Chế độ `CODENAVI_LOCAL_PATTERN_CERT=1` chỉ dùng cho kiểm định corpus `tests/patterns/catalog-live.integration.ts`.
- **System Design (`apps/api/src/executors/sysdesign-executor.ts`):** Tự chạy `runStartupAttestation()` xác minh AC, over-budget WA, SPOF WA, conn-pool WA, replay digest determinism và `Run` privacy trước khi đăng ký executor `system_design:sysdesign_sim`.
- **SQL (`apps/api/src/executors/sql-executor.ts` + `workers/sql/`):** Yêu cầu `sql-native` behavioral certificate khớp `sourceCommit` và image `RepoDigests`/`Id`, cộng `sql-content-native` (20/20) cho từng dialect (`postgresql`, `mysql`).

Chi tiết các lệnh kiểm tra, ngân sách cấu hình và hướng dẫn CI xem tại [system-design-engine.md](system-design-engine.md), [design-patterns-studio.md](design-patterns-studio.md), [algorithm-contracts.md](algorithm-contracts.md) và [sql-policies.md](sql-policies.md).

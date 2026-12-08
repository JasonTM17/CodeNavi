# CodeNavi

**Nền tảng luyện thi 4 trụ cột bằng tiếng Việt/Anh: Thuật toán (Algorithm OJ), SQL Sandbox, System Design Crash Lab và Design Pattern Studio.**

CodeNavi được xây dựng theo kiến trúc **standalone full-stack monorepo** (Node.js 24 native TypeScript backend + Web modular apps/web ESM + Python SQL Worker + 67 bài chuẩn hóa), không còn phụ thuộc framework bên ngoài. Mã người học không bao giờ chạy trên giao diện; mọi lượt chấm đều qua adapter tách biệt (`go-judge` sandbox, container SQL dùng một lần, simulator System Design xác định, hoặc harness Design Pattern 3 pha có nonce chống giả mạo).

## Bốn trụ cột & bộ 67 bài luyện tập

1. **Algorithm OJ (`content/problems/algorithms/` — 20 bài `01..20`):**
   - Hỗ trợ `stdin_stdout`, `function`, `class_sequence` cho **C++17, Python 3, Java, JavaScript** (`packages/judge-algorithm/`).
   - Hỗ trợ sample Run, **custom algorithm Run** không chấm đúng/sai (`verdict: null`, giữ nguyên `-0.0` và `$int64`), và Submit toàn bộ bộ test ẩn.
2. **SQL Sandbox (`content/problems/sql/` — 20 bài `01..20`):**
   - Worker Python (`workers/sql/`) với whole-AST allowlist (`sqlglot`), role chỉ đọc, so sánh kết quả giữ duplicate/`NULL`/`Decimal`, timeout watchdog và container dùng một lần (`postgres:17-bookworm`, `mysql:8.4`).
3. **System Design Crash Lab (`content/problems/system-design/` — 12 bài `01..12`):**
   - Simulator đồ thị rời rạc xác định (`packages/judge-sysdesign/`) với **17 thành phần Cloud & AI/RAG** × 4 tier, độ trễ hàng đợi lồi, các kịch bản lỗi thực tế (`CONN_POOL_EXHAUSTED`, `RETRY_STORM_CASCADE`, `CACHE_STAMPEDE_OVERLOAD`, `QUEUE_BACKLOG_OVERFLOW`, `SPOF_DURING_FAILOVER`, `HOT_SHARD_SKEW`, `TOKEN_BUDGET_BLOWOUT`).
   - Chấm **3 sao theo SLA & ngân sách** (`gold`/`silver`/`hard`), startup self-attestation và tách biệt tuyệt đối public waves (`run`) với hidden chaos waves (`submit`).
4. **Design Pattern Studio (`content/problems/design-patterns/` — 15 bài `01..15` × 4 ngôn ngữ):**
   - Bộ phân tích cấu trúc 4 ngôn ngữ theo máy trạng thái (`packages/judge-patterns/`) phát hiện anti-pattern (`forbid_type_dispatch`, `forbid_concrete_coupling`, `require_declarations`, `require_delegation`, `require_encapsulation`).
   - Harness **3 pha trong một lượt chạy** (`Phase A` chức năng, `Phase B` bất biến vòng đời, `Phase C` **OCP Extensibility Probe** ẩn chỉ chạy khi `submit`/`validate`) kèm 128-bit nonce sentinel.

Ngoài luyện tập tự do, CodeNavi có **ACM Contest** với đăng ký thí sinh, freeze scoreboard, clarification/announcement công khai, countdown/live refresh và **practice leaderboard** replay-safe — cả hai projection đều tính lại từ authoritative finished submit records (không counter có thể bị cộng trùng). Xem [docs/contest-projection.md](docs/contest-projection.md) và [docs/foreign-oj-benchmark.md](docs/foreign-oj-benchmark.md).

## Cấu trúc mã nguồn

| Đường dẫn | Trách nhiệm |
|---|---|
| `packages/contracts/` | Contract/version/schema v1 dùng chung TypeScript & Python (`@codenavi/contracts`) |
| `packages/judge-algorithm/` | Typed codecs, harness generators 4 ngôn ngữ, trusted checker (`@codenavi/algorithm`) |
| `packages/judge-sysdesign/` | Simulator Crash Lab xác định, 17-component catalog, validator & star grader (`@codenavi/sysdesign`) |
| `packages/judge-patterns/` | Bộ phân tích cấu trúc 4 ngôn ngữ, harness 3 pha + OCP probe, executor (`@codenavi/patterns`) |
| `backend/` | Standalone HTTP server (`node:http`), `CodeNaviService`, `Store` (`MemoryStore` / `MongoStore`), judge adapters & problem seeder (`@codenavi/backend`) |
| `apps/web/` | Giao diện web modular ESM 4 trụ cột (`apps/web/src/`), Canvas kéo/nối cổng System Design, UML & Stepper Design Pattern, VI/EN, Dark/Light (`@codenavi/frontend`) |
| `workers/sql/` | SQL parser (`sqlglot`), PostgreSQL/MySQL drivers, comparator, Docker slot lifecycle |
| `problems/` | Bộ **67 bài**: 20 `algorithms/` + 20 `sql/` + 12 `system-design/` + 15 `design-patterns/` |
| `infra/` | Docker Compose, Dockerfiles, Caddyfile, digest locks (`infra/docker/`) và scripts kiểm tra/vận hành (`infra/scripts/`) |
| `tests/` | Unit, contract, backend HTTP/Mongo integration, SQL tests và Chromium E2E (`tests/e2e/browser-check.mjs`) |
| `docs/` | Kiến trúc hệ thống, ADRs `0001`–`0008`, API/engine/contest contracts và hướng dẫn triển khai |

## Khởi chạy & kiểm tra nhanh (Development)

Yêu cầu: **Node.js 24.x** (đã kiểm chứng trên `v24.12.0`), **npm 11+**, **Python 3.12+** (cho SQL worker), Google Chrome/Chromium (cho E2E), và Docker cho production/SQL containers.

```bash
git clone https://github.com/JasonTM17/CodeNavi.git
cd CodeNavi
npm install

# Khởi chạy full-stack server cục bộ (tự seed đủ 67 bài với MemoryStore, http://127.0.0.1:8888/codenavi)
npm run dev
```

Chạy kiểm định mã nguồn & test suite:

```bash
npm run build        # Kiểm tra TypeScript composite project references
npm run check        # Kiểm tra cú pháp JS/TS và parse toàn bộ JSON manifests
npm test             # Chạy unit + backend HTTP/seeder tests
npm run test:e2e     # Chạy E2E trên Chromium với backend + apps/web thực tế
npm run test:sql     # Chạy bộ unittest Python SQL worker
npm run test:mongo   # Chạy lifecycle integration với MongoDB
```

## Tài liệu kỹ thuật

Xem mục lục tại [docs/README.md](docs/README.md), gồm kiến trúc tổng thể ([architecture.md](docs/architecture.md)), bộ ADRs ([docs/adr/](docs/adr/)), đặc tả hợp đồng API/Engine ([api-contracts.md](docs/api-contracts.md), [algorithm-contracts.md](docs/algorithm-contracts.md), [sql-policies.md](docs/sql-policies.md), [system-design-engine.md](docs/system-design-engine.md), [design-patterns-studio.md](docs/design-patterns-studio.md)) và hướng dẫn vận hành ([deployment.md](docs/deployment.md), [backup-restore.md](docs/backup-restore.md)).

## Giấy phép

Phát hành theo [LICENSE](LICENSE) (`AGPL-3.0-only`). Bộ 67 bài luyện tập trong `problems/` phát hành theo giấy phép `CC0-1.0` ghi nhận trong từng manifest.

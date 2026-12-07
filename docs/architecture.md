# Kiến trúc CodeNavi (4 Trụ cột)

> **Trạng thái tài liệu:** đây là tài liệu kiến trúc Hydro-era lịch sử, không còn mô tả chính xác topology standalone hiện tại. Dùng [architecture-current.md](architecture-current.md) và source hiện tại làm chuẩn; tài liệu này chỉ giữ để trace quyết định/ngoại lệ cho tới khi được rewrite hoàn chỉnh.


## Quyết định nền tảng

CodeNavi là tập addon/module mở rộng trực tiếp trong repository Hydro đầy đủ. `packages/hydrooj` sở hữu identity, session, domain, permission và dữ liệu native (`RecordModel`, `TaskModel`, `ProblemModel`). Không có hệ tài khoản hoặc database người dùng thứ hai. MongoDB là nguồn sự thật cho revision, submission và task. Python SQL worker không đọc MongoDB, không biết session trình duyệt và không nhận job trực tiếp từ người học.

Các contract dùng chung cho cả 4 trụ cột (`stdin_stdout`, `function`, `class_sequence`, `sql_query`, `system_design`, `design_pattern`) được version hóa tại `packages/contracts` (`protocol-v1.schema.json`); Python đọc đúng schema từ đó. Các quyết định kiến trúc được ghi trong [ADR 0001–0007](adr/).

## Luồng chính và ranh giới tin cậy

```mermaid
flowchart TD
    Browser["Trình duyệt (4-Pillar UI: app.mjs, sysdesign-canvas.mjs, pattern-studio.mjs)"] --> Hydro["Hydro + CodeNavi API (@codenavi/core, @codenavi/authoring)"]
    Hydro --> Mongo["MongoDB: records, tasks, revisions, operations"]
    Mongo --> Dispatcher["Trusted dispatcher trong Hydro"]
    Dispatcher --> Algorithm["Algorithm: go-judge trên host cô lập (@codenavi/method)"]
    Dispatcher --> SQL["SQL: Private SQL worker (Docker postgres:17 / mysql:8.4)"]
    Dispatcher --> SysDesign["System Design: Simulator xác định (@codenavi/sysdesign)"]
    Dispatcher --> Patterns["Design Patterns: Structural analyzer + 3-Phase GoJudge/Harness (@codenavi/patterns)"]
    Algorithm --> Finalizer["Finalizer có generation, attempt và lease"]
    SQL --> Finalizer
    SysDesign --> Finalizer
    Patterns --> Finalizer
    Finalizer --> Mongo
    Hydro --> Browser
```

Topology đang được hỗ trợ là **API và trusted queue dispatcher cùng một tiến trình Hydro**, với `@codenavi/core.worker=true`. Executor registration/capability hiện là bộ nhớ của tiến trình; tách API và dispatcher sang hai tiến trình chưa thể hoạt động đúng nếu thiếu registry và routing validation chung. Các bộ thực thi mã nguồn hoặc SQL không tin cậy vẫn ở dịch vụ/container riêng.

Không cấp Docker socket cho Hydro hoặc sandbox guest. Chỉ SQL control worker (`services/codenavi-sql-worker`) được điều khiển các database container dùng một lần qua Docker. GoJudge cần quyền Linux/cgroup/namespace trên máy judge để cô lập C++/Python/Java/JavaScript cho cả Algorithm OJ và Design Pattern Studio; ứng dụng web chạy bằng user không phải root.

## Bốn trụ cột thực thi

1. **Algorithm OJ (`modules/codenavi-algorithm` + `plugins/codenavi-method`):**
   - Ba mode `stdin_stdout`, `function`, `class_sequence` × bốn runtime (`cpp`, `python`, `java`, `javascript`), codec int64/list/tree/signed-zero và trusted checker ngoài tiến trình người học.
   - Hỗ trợ custom algorithm Run (input typed giới hạn 64 KiB, `verdict: null`, điểm 0, không tăng solved, capability riêng `customRunAvailable`).
2. **SQL Sandbox (`services/codenavi-sql-worker` + `plugins/codenavi-sql`):**
   - Hai dialect riêng (`postgresql`, `mysql`), whole-AST allowlist (`sqlglot`), role read-only, single statement, container không network (Unix socket trên Linux; TCP loopback cô lập chỉ khi chạy kiểm định local trên Windows Docker Desktop), watchdog timeout và comparator đầy đủ có giữ duplicate/NULL/Decimal.
3. **System Design Crash Lab (`modules/codenavi-sysdesign` + `plugins/codenavi-sysdesign`):**
   - Simulator đồ thị rời rạc xác định (`simulateArchitecture`), không dùng PRNG, gồm **17 thành phần Cloud & AI/RAG** × 4 tier, độ trễ hàng đợi lồi và các failure modes (`CONN_POOL_EXHAUSTED`, `RETRY_STORM_CASCADE`, `CACHE_STAMPEDE_OVERLOAD`, `QUEUE_BACKLOG_OVERFLOW`, `SPOF_DURING_FAILOVER`, `HOT_SHARD_SKEW`, `TOKEN_BUDGET_BLOWOUT`).
   - `plugins/codenavi-sysdesign` chạy `runStartupAttestation()` khi khởi động để tự xác minh trước khi đăng ký `system_design:sysdesign_sim`. Xem [system-design-engine.md](system-design-engine.md) và [ADR 0006](adr/0006-deterministic-sysdesign-simulation.md).
4. **Design Pattern Studio (`modules/codenavi-patterns` + `plugins/codenavi-patterns`):**
   - Hai tầng kiểm định song song: (a) bộ phân tích cấu trúc tĩnh theo máy trạng thái (`stripCommentsAndStrings` + 5 loại luật `require_declarations`, `forbid_type_dispatch`, `forbid_concrete_coupling`, `require_delegation`, `require_encapsulation`) và (b) harness **3 pha** (`Phase A` chức năng, `Phase B` bất biến mẫu thiết kế, `Phase C` **OCP Extensibility Probe** ẩn) với 128-bit nonce sentinel.
   - `plugins/codenavi-patterns` mặc định fail-closed trong production (đòi hỏi `GO_JUDGE_URL` và `P04_PATTERN_MATRIX` attestation); chế độ chạy corpus 4 ngôn ngữ cục bộ chỉ bật qua `CODENAVI_LOCAL_PATTERN_CERT=1`. Xem [design-patterns-studio.md](design-patterns-studio.md) và [ADR 0007](adr/0007-structural-and-ocp-pattern-judging.md).

## Dữ liệu, tính nhất quán và giao diện

| Dữ liệu | Chủ sở hữu | Quy tắc |
|---|---|---|
| User/domain/permission/session | Hydro | Một hệ identity, kiểm tra cùng domain ở mọi endpoint |
| Problem document | Hydro + core addon | Public projection chỉ lấy revision đã publish, cắt bỏ hidden waves / hidden Phase C OCP probes |
| Immutable revision | CodeNavi core trong Mongo | Digest bao gồm judge spec, cases/waves/OCP probes, starter/reference/mutant |
| Native record | Hydro collection | Source, `stars`, `monthlyCostUsd`, `bestStars` và revision snapshot giữ nguyên sau Submit |
| Native task | Hydro TaskModel collection | Claim phải khớp record/generation/attempt; không tạo queue broker khác |
| Operation reservation | Core Mongo collection | Unique domain/user/purpose/key, payload hash chống tái sử dụng key sai |
| Runtime certificate | Tệp quản trị + executor registration | Runtime/source/evidence phải khớp; không tự chuyển unit pass thành certified |
| SQL slot | SQL worker | Mỗi dataset một database dùng một lần, cleanup có xác nhận |

Submit ghi reservation và native record rồi enqueue. Reconciler xử lý khoảng trống enqueue và reservation khi tiến trình bị ngắt. Mỗi lần thực thi mang `recordId`, `domainId`, `attemptId`, `generation`, `leaseToken`, `sequence`. Callback sai attempt, quá hạn lease hoặc sequence cũ không được ghi đè kết quả.

Tiến độ CodeNavi đọc từ records đã được finalizer chấp nhận, không tăng counters ở một callback có thể bị gửi lại. Contest ACM cũng theo nguyên tắc đó: scoreboard là projection tính lại từ authoritative finished submit records, có registration cutoff và freeze công khai, không gọi native `postJudge` hay counter tích lũy. Xem [contest-projection.md](contest-projection.md) và [ADR 0008](adr/0008-replay-safe-contest-projection.md).

Giao diện `plugins/codenavi-ui` tách mô-đun rõ ràng: `state.mjs` quản lý track switcher (`All 67`, `Algorithms 20`, `SQL Lab 20`, `System Design 12`, `Design Patterns 15`), draft namespace theo user/domain/revision/runtime, và monotonic polling; `sysdesign-canvas.mjs` dựng canvas SVG tương tác, budget bar và player mô phỏng; `pattern-studio.mjs` dựng UML collaborator SVG, Sequence Stepper và verdict 3 pha; `app.mjs` điều phối workspace và render bằng `textContent` / SVG `createElementNS` (không dùng `innerHTML` cho dữ liệu tác giả hoặc người học).

## Run, Submit và ranh giới phản hồi công khai

- **Algorithm Run:** hỗ trợ sample Run (có checker) và custom Run (chỉ khi capability chứng nhận; trả `verdict: null`, `executionStatus: 'completed'`, native `STATUS_IGNORED`, điểm 0, không expected/testcases trong job).
- **SQL Run:** chạy public datasets và trả `preview` giới hạn tối đa 20 rows / 64 columns / 512 bytes cell / 64 KiB, không rò rỉ hidden datasets.
- **System Design Run vs Submit:** `run` chỉ đánh giá `publicWaves` và trả `timeline` public; `submit`/`validate` đánh giá cả `publicWaves + hiddenWaves`, nhưng `sanitizeSystemDesignPreview` giữ `waves` chỉ còn public waves và giới hạn `timeline <= 120` public ticks.
- **Design Pattern Run vs Submit:** `run` cắt toàn bộ `phaseC` tại `publicDesignPatternSpec`, `buildPatternHarness` và `sanitizeDesignPatternPreview` (`HIDDEN_DATA_FORBIDDEN`); `Phase C` OCP Probe chỉ chạy khi `submit`/`validate`.

Lịch sử revision dùng keyset cursor theo `(createdAt DESC, _id DESC)` với index `codenavi_revision_cursor_v1`, tối đa 100 metadata rows/trang, kiểm tra quyền native theo domain/problem trên mọi request. Xem [ADR 0005](adr/0005-revision-cursor-pagination.md).

## Runtime và chứng nhận

- **Đã xác minh cục bộ trên Windows + Docker (`2026-11-28`):** Mongo `8.0.38` (`lifecycle` 7/7 + `http` 8/8), PostgreSQL `17.12` (15/15 behavioral + 20/20 catalog), MySQL `8.4.13` (15/15 behavioral + 20/20 catalog), System Design Crash Lab (startup self-attestation + 12-level unit/catalog), Design Pattern Studio (4-language local corpus 60 ref AC + 60 run-mode AC + 120 mutants WA), và Chromium E2E 25/25 (API fixture).
- **Còn chờ Linux CI / GoJudge host:** GoJudge sandbox isolation & cancellation cho 12 ô Algorithm (`scripts/codenavi/test-algorithm-matrix.sh`) và GoJudge-backed Design Pattern execution (`P04_PATTERN_MATRIX`), cùng staging/restore drill.

## Nâng cấp và vận hành

Giữ `upstream` trỏ Hydro và `origin` trỏ CodeNavi (`JasonTM17/CodeNavi`). Mọi nâng cấp upstream cần chạy lại manifest, typecheck, native integration, runtime matrix và privacy regression. Backup cần gồm Mongo, storage, cấu hình/secrets quản trị và certificate runtime; restore chỉ vào project mới rồi kiểm tra ACL/record/revision.

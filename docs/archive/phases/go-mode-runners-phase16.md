<!-- layout: historical -->

# Go runner cho Algorithm, Patterns và simulator System Design (Phase 16 mục 1)

Tài liệu này ghi lại kiến trúc, phạm vi và bằng chứng đo thật của ba gói Go mới
trong `workers/go-runner/internal/` cho ba mode chấm: Algorithm (`algorithm`),
Design Patterns (`patterns`) và System Design (`sysdesign`). Toàn bộ kết quả
dưới đây được đo lại trên cây `git archive HEAD` sạch; bằng chứng chuẩn nằm tại
[`infra/release/go-mode-runners-phase16-evidence-v1.json`](../../../infra/release/go-mode-runners-phase16-evidence-v1.json).

Nhãn phạm vi: `windows-host-real-os-processes-go-runners-algorithm-patterns-sysdesign-no-cgroup-isolation`.
Ba runner chạy tiến trình con OS thật trên máy Windows (g++, Python `-B -I`,
Node.js) trong workspace tạm riêng cho từng attempt; đây không phải sandbox bảo
mật cô lập. Cô lập Linux go-judge (cgroup/seccomp/namespace) là
`NOT_RUN_EXTERNAL_SANDBOX`.

## 1. Kiến trúc theo mode

### 1.1 Algorithm — [`workers/go-runner/internal/algorithm/runner.go`](../../../workers/go-runner/internal/algorithm/runner.go)

- Nhận `JobSpec`: runtime (`cpp`, `python`, `javascript`), mã nguồn, comparator
  (`exact`, `tokens`, `numeric`; `bag` là phần mở rộng đa tập không thứ tự của
  Go runner và được ghi rõ không thuộc hợp đồng stdio gốc), danh sách testcase
  stdin/stdout kèm output mong đợi, giới hạn thời gian/output/kích thước nguồn.
- Dựng argv biên dịch/chạy **chỉ** từ bảng profile đã duyệt qua
  `sandbox.BuildArgv`; workspace lấy từ `sandbox.WorkspaceManager`. Lớp chuyển
  đổi host ánh xạ `python3` → `python -B` (thêm `-I` từ profile, sinh 0 file
  `.pyc`), `node` → `node`, `g++` → `g++`, `./main` → `./main.exe` khi MinGW
  sinh `.exe`.
- Pha compile: C++ biên dịch thật bằng `g++ -std=c++17 -O2`; Python/JavaScript
  dùng kiểm tra cú pháp cố định (`python -B -I -c "compile(...)"`,
  `node --check main.js`) để tách `CE` khỏi `RE` mà không ghi bytecode.
- Mỗi testcase chạy tiến trình thật với stdin, timeout tường và output cap;
  phân loại `AC/WA/CE/RE/TLE/OLE/SE`; reason code bám sát comparator của
  `packages/judge-algorithm` (`MATCH`, `TEXT_MISMATCH`, `TOKEN_COUNT_MISMATCH`,
  `TOKEN_MISMATCH`, `INVALID_EXPECTED_NUMBER`, `RUNTIME_ERROR`,
  `TIME_LIMIT_EXCEEDED`, `OUTPUT_LIMIT_EXCEEDED`, `COMPILE_ERROR`,
  `ALL_TESTS_MATCH`).
- Dọn workspace và xác nhận đã xóa trên hệ thống tệp thật; đếm `.pyc` trong
  workspace root (0).
- Go-native: toàn bộ điều phối, so sánh, chấm điểm, giới hạn, dọn dẹp. Ủy
  quyền thực thi: tiến trình học viên chạy bởi toolchain host thật.

### 1.2 Design Patterns — [`workers/go-runner/internal/patterns/structure.go`](../../../workers/go-runner/internal/patterns/structure.go) và [`workers/go-runner/internal/patterns/runner.go`](../../../workers/go-runner/internal/patterns/runner.go)

- Go-native hoàn toàn cho: bóc comment/chuỗi theo runtime (Python, C++,
  JavaScript), trích xuất lớp/hàm/method/kế thừa, 5 loại luật cấu trúc
  (`require_declarations`, `forbid_type_dispatch`, `forbid_concrete_coupling`,
  `require_delegation`, `require_encapsulation`), metrics tĩnh, dựng driver
  harness cho Python/JavaScript/C++ kèm nonce ngẫu nhiên, phân tích giao thức
  `__CN_PAT_<nonce>__` cho Phase A/B/C, tính verdict và tổng số check đạt/tổng.
- Không dò theo tên lớp để kết luận hành vi: Phase A/B/C chạy driver thật trên
  mã nguồn học viên, kiểm tra giá trị trả về, tính bất biến vòng đời và probe
  mở rộng OCP (subclass mới `DroneLogistics`/`DroneTransport`).
- Ủy quyền thực thi: biên dịch/chạy mã học viên + driver bằng `g++`, `python
  -B -I`, `node` thật; Java được công nhận trong hợp đồng nhưng trả lỗi
  `NOT_RUN` trên runner này.
- Với `content/problems/design-patterns/01-factory-method-logistics/problem.json`:
  nghiệm chuẩn Python/JavaScript/C++ đạt `AC`; mutant cấu trúc bị chặn
  `WA`; mutant sai chi phí vận tải (`ROAD` ×4 thay vì ×5) vượt qua cấu trúc
  nhưng Phase A trả `2/3` và kết luận `WA`; lỗi cú pháp Python trả `CE`.

### 1.3 System Design simulator — [`workers/go-runner/internal/sysdesign/simulator.go`](../../../workers/go-runner/internal/sysdesign/simulator.go) và [`workers/go-runner/internal/sysdesign/catalog.go`](../../../workers/go-runner/internal/sysdesign/catalog.go)

- Port Go-native bảng catalog đầy đủ 17 loại thành phần × 4 tier (edge, compute,
  cache_queue, database, AI), kiểm tra hợp đồng topology (giới hạn node/edge,
  kiểu, ID, tier, replicas, cấu hình, DAG, ingress bắt buộc, reachability tới
  service) với cùng mã lỗi `INVALID_*`/`MISSING_INGRESS`/`DISALLOWED_COMPONENT`.
- Mô phỏng theo tick cho public/hidden wave, fault schedule, CDN/object
  storage, WAF, API gateway, load balancer, app server và retry storm, cache
  stampede/singleflight, queue/worker, pgbouncer, read replica/search, primary
  và sharded DB, vector DB/LLM router, vòng lặp circuit breaker, SLA, ngân
  sách, sao và chẩn đoán crash/nodeStats/nodeLoad.
- Go-native: toàn bộ công thức, chấm điểm, báo cáo. Không gọi Node/TS lúc chạy
  để tính kết quả; phép đối chiếu TS chỉ nằm ở kiểm thử.
- Đối chiếu trực tiếp trong [`tests/infra/go-mode-runners-phase16.test.mjs`](../../../tests/infra/go-mode-runners-phase16.test.mjs)
  với tham chiếu sạch `packages/judge-sysdesign/src/simulator.ts` trên kịch bản
  `content/problems/system-design/01-viral-blog-launch/problem.json`: 9/9 ca
  khớp `verdict`, `reasonCode`, `stars`, `monthlyCostUsd`,
  `inferenceCostUsd`, `infrastructureCostUsd`, `sloMet`, `passed`, `total`,
  `timeMs`, `memoryKiB`, `summary`, `nodeLoad`, `waves`, `bottleneckNodeId`,
  `crashes` và `nodeStats`.
- Chưa port `previewDigest`/`crashDigest` (SHA-256 preview chuẩn hóa) và
  `timeline` downsample; các trường này không tham gia tính verdict/SLA/sao
  nhưng được ghi nhận là phần chưa đầy đủ so với TS.

### 1.4 Audit và kiểm thử

- [`infra/release/go-mode-runners-phase16-audit.mjs`](../../../infra/release/go-mode-runners-phase16-audit.mjs):
  chạy `go vet` và **một** lệnh `go test -race -count=1 -json` cho ba gói, cwd
  `workers/go-runner`, timeout 180000 ms; đọc bản tóm tắt Go qua biến môi
  trường thư mục tạm `CODENAVI_P16M_SUMMARY_DIR` và xóa thư mục này trong
  `finally`. JSON bằng chứng chuẩn LF, chỉ chứa số đếm/verdict/boolean/tên
  runtime/kết quả mong đợi — không có wall ms, đường dẫn tạm, cổng hay dấu thời
  gian.
- [`tests/infra/go-mode-runners-phase16.test.mjs`](../../../tests/infra/go-mode-runners-phase16.test.mjs):
  chạy lại `runAudit({rootDir})`, so khớp byte-for-byte bằng chứng đã commit,
  kiểm tra ngữ nghĩa từng mode, các ca âm và đối chiếu TS. Không đọc thư mục
  kế hoạch hoặc metadata VCS.

## 2. Kết quả đo thật trên cây git archive HEAD sạch

| Hạng mục | Kết quả đo | Bằng chứng |
| --- | --- | --- |
| `go vet ./internal/algorithm/... ./internal/patterns/... ./internal/sysdesign/...` | exit 0 | `goTest.goVetExitCode=0` |
| `go test -race -count=1 -json ./internal/algorithm/... ./internal/patterns/... ./internal/sysdesign/...` | exit 0; 4 test top-level pass (gồm `TestPhase52SysdesignAllPublishedProblemsParity`), 0 fail, 0 skip, 0 data race; 3 package pass | `goTest.packagePassed=true`, `dataRaceDetected=false` |
| Algorithm | 16/16 ca chạy thật: `cpp_ac`/`python_ac`/`javascript_ac` AC 4/4; WA token mismatch, token count, exact text; numeric trong/sai ngưỡng; bag không thứ tự; CE C++/Python/JS; RE exit 3; TLE 300 ms; OLE 512 byte; 16/16 workspace đã xóa, 0 `.pyc` | `algorithm.cases` |
| Patterns | 7/7 ca: Python/JS/C++ nghiệm chuẩn AC 7/7 (4/4 luật cấu trúc, Phase A 3/3, B 2/2, C 2/2); mutant cấu trúc Python/JS WA 2/7 (`ANTI_PATTERN_TYPE_SWITCH_DETECTED`); mutant hành vi sai ROAD WA 4/7 (`FUNCTIONAL_PARITY_FAILED`, Phase A 2/3); lỗi cú pháp CE 4/7; 0 `.pyc` | `patterns.cases` |
| System Design | 9/9 ca kịch bản 01: reference submit AC/3 sao/253 USD/6 node/0 quá tải; reference purpose run AC 1 wave; starter WA `ORIGIN_BANDWIDTH_EXHAUSTED`/70 USD/1 node quá tải; mutant 0 WA `DB_WRITE_IOPS_SATURATED`/190; mutant 1 WA `SLA_LATENCY_EXCEEDED`/210; mutant 2 WA `BUDGET_EXCEEDED`/640; thiếu ingress CE `MISSING_INGRESS`; thành phần không được phép CE `DISALLOWED_COMPONENT`; quá tải app+db WA 133 USD/1 node quá tải | `sysdesign.cases`, đối chiếu TS 9/9 |
| Node test | 4/4 test pass, 0 skip, 0 fail (đo trên máy chủ khoảng 10 giây) | `tests/infra/go-mode-runners-phase16.test.mjs` |

Lệnh tái lập trong thư mục gốc repository:

```bash
node infra/release/go-mode-runners-phase16-audit.mjs
node --test --test-concurrency=1 tests/infra/go-mode-runners-phase16.test.mjs
```

## 3. Phân định Go-native và ủy quyền

| Thành phần | Go-native | Ủy quyền tiến trình thật |
| --- | --- | --- |
| Algorithm | nhận job, dựng argv đã duyệt, giới hạn, so sánh, verdict, dọn workspace | biên dịch/chạy bài học viên bằng `g++`/`python -B -I`/`node` |
| Patterns | phân tích cấu trúc, dựng driver harness + nonce, phân tích Phase A/B/C, verdict | biên dịch/chạy submission + driver bằng `g++`/`python -B -I`/`node` |
| System Design | toàn bộ kiểm tra topology, mô phỏng tick, SLA/sao/crash/nodeStats | không có (mô phỏng thuần Go) |

## 4. Ranh giới chưa chạy (NOT_RUN)

- `NOT_RUN_SPRING_LIVE`: không kết nối Spring thật; không chạy lại cầu nối
  HTTP `worker-lifecycle-v1` (đã có bằng chứng riêng ở mục 0/4 của phase).
- `NOT_RUN_EXTERNAL_SANDBOX`: không có Linux go-judge cgroups/seccomp/namespace;
  mã học viên chạy như tiến trình con OS bình thường trên Windows, không phải
  sandbox an toàn cho mã độc.
- `NOT_RUN`: runtime Java cho Algorithm/Patterns không được thực thi; System
  Design chưa port `previewDigest`/`crashDigest`/`timeline`; chưa kiểm tra trình
  duyệt/UI simulator; không đụng MongoDB production.
- `NOT_RUN` (G6): chưa có chứng nhận G6.
- `NOT_RUN_CI`: chưa có lượt chạy GitHub Actions.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng.

<!-- layout: historical -->

# Phase 48 mở rộng — Vòng đời sandbox bổ sung: CE, OLE, hủy giữa pha và quy trình đưa slot rời cách ly

Tài liệu này bổ sung phần kiểm chứng cho `TC-48` và các mục mở còn lại của Phase 48 (`phase-48-sandbox-lifecycle.md` trong thư mục kế hoạch cục bộ — không phải liên kết Markdown), bằng các tệp Go **mới hoàn toàn** trong package `sandbox` sẵn có (không sửa `attempt.go`, `sandbox.go`, `workspace.go`, `profiles.go` hay `scheduler.go`):

- `workers/go-runner/internal/sandbox/lifecycle_runner.go` — `LifecycleRunner` và các kiểu đi kèm.
- `workers/go-runner/internal/sandbox/lifecycle_runner_test.go` — helper tiến trình thật và 7 test Phase 48 mới.
- `infra/release/sandbox-lifecycle-phase48-audit.mjs` và `infra/release/sandbox-lifecycle-phase48-evidence-v1.json` — audit Node gọi `go vet` + `go test -race` và kiểm tính bất biến.
- `tests/infra/sandbox-lifecycle-phase48.test.mjs` — test `node --test` so khớp toàn bộ evidence trên cây sạch.

## 1. Nhãn phạm vi và ranh giới `NOT_RUN`

- **Phạm vi đo thật (`scopeLabel`)**: `windows-host-benign-os-helper-processes-with-race-detector`. Các tiến trình con là tiến trình hệ điều hành thật (chính binary test Go chạy lại với `CODENAVI_SANDBOX_HELPER=1` và mode fixture lành tính), chạy trên thư mục workspace tạm thật trên Windows, với race detector của Go bật (`-race`).
- `LocalSandbox.RunPhase` nhận `approvedArgv` từ `BuildArgv(runtimeID, phase)` (chạy qua bảng profile cố định 7 runtime sẵn có) rồi ánh xạ qua `LocalSandbox.CommandFn` sang lệnh tiến trình helper để mô phỏng hành vi fixture lành tính (lỗi biên dịch, tạo artifact `main`, in tràn output, ngủ chờ kill, thoát mã lỗi). Có trường `ExternalSandbox` luôn gắn `NOT_RUN_EXTERNAL_SANDBOX`.
- **Ranh giới `NOT_RUN`**:
  - Chạy chấm trên go-judge Linux cô lập thật (cgroups v2, seccomp, no-new-privileges), cgroup CPU/RAM kernel và dọn cây tiến trình sandbox ngoài: `NOT_RUN_EXTERNAL_SANDBOX`.
  - Trình biên dịch C++/Java thật (g++/javac) của người học: `NOT_RUN` — lỗi biên dịch ở đây là fixture lỗi biên dịch lành tính từ helper process (`CE` với stderr giả lập lỗi cú pháp). Phần kiểm chứng rằng pha `run` chỉ chạy sau khi pha `compile` tạo artifact `main` thành công được kiểm bằng tiến trình con thật (mode `check-binary-then-ok` thoát mã lỗi 9 nếu không thấy tệp `main`).
  - Lệnh hủy từ hàng đợi Spring thật qua HTTP (thư mục máy chủ Spring, chưa track trên HEAD): `NOT_RUN`. Ở phạm vi cục bộ, hủy giữa pha được đưa vào bằng hủy `context.Context` của lượt chạy từ goroutine điều khiển bên ngoài (tương ứng lệnh cancel truyền vào runner) và đo trên helper process ngủ vô hạn bị kill thật. Hợp đồng mức runner trả `SE` với `reasonCode = CANCELLED` và `infraErrorCode = null` để tách khỏi lỗi hạ tầng (`SANDBOX_TIMEOUT`/`GOJUDGE_UNAVAILABLE`).
  - GitHub Actions CI: `NOT_RUN_CI`.

## 2. Thiết kế `LifecycleRunner` (tệp mới, không phá API cũ)

`LifecycleRunner` dùng `WorkspaceManager` và interface `Sandbox` sẵn có, bổ sung các năng lực còn thiếu:

1. **Hàng slot cục bộ có quản lý trạng thái**: mỗi slot có trạng thái `idle` → `leased` → `idle` (khi cleanup xác nhận) hoặc `quarantined` (khi cleanup lỗi/timeout). Khi không còn slot `idle`, `acquireSlot` chờ trên channel thông báo hoặc hết hạn `ctx`, **không bao giờ** lấy slot đang `quarantined` hoặc `inspecting`.
2. **Chuỗi pha tường minh**: `workspace_create` → `create` → `compile` (chỉ runtime có argv compile như `cpp`/`c`/`java`; runtime thông dịch như `python` bỏ qua và `compileAttempted = false`) → `run` (có trần `WallTimeout` riêng và `MaxOutputBytes` riêng) → `cleanup` (luôn chạy với `context.WithoutCancel(parent)` + `CleanupTimeout` để lệnh hủy bên ngoài không chặn việc dọn workspace).
3. **Bắt vượt trần output sớm bằng writer có chặn**: `LocalSandbox.RunPhase` gắn `cappedPhaseWriter` cho cả stdout và stderr. Khi tổng byte vượt `maxOutputBytes`, writer cắt phần dữ liệu vượt trần (bộ đệm giữ trong bộ nhớ **không bao giờ** vượt `maxOutputBytes`), đặt cờ atomic `OutputLimitExceeded = true` và gọi `pcancel()` ngay lập tức để `exec.CommandContext` giết tiến trình con. Kết quả là `OLE` + `reasonCode = OUTPUT_LIMIT_EXCEEDED` + `infraErrorCode = null` (lỗi của bài nộp, không phải hạ tầng), tiến trình đã thoát (`childProcessExited = true`), workspace dọn xác nhận và slot trả về pool.
4. **Tách bốn nhóm kết quả lỗi chính xác theo `contract.ValidateResult`**:

| Tình huống | `verdict` | `reasonCode` | `infraErrorCode` | `slot` sau cùng | Workspace |
| --- | --- | --- | --- | --- | --- |
| Lỗi biên dịch (fixture exit 1 + stderr) | `CE` | `COMPILE_ERROR` | `null` | `idle` (`slotReleased=true`) | Đã xóa (`false`), pha `run` không chạy |
| Vượt trần output | `OLE` | `OUTPUT_LIMIT_EXCEEDED` | `null` | `idle` (`slotReleased=true`) | Đã xóa, tiến trình bị kill sớm |
| Hủy giữa pha bằng cancel ngoài | `SE` | `CANCELLED` | `null` | `idle` (`slotReleased=true`) | Đã xóa, tiến trình bị kill thật |
| Wall timeout (`WallTimeout` hết hạn) | `SE` | `SANDBOX_TIMEOUT` | `SANDBOX_TIMEOUT` | `idle` (`slotReleased=true`) | Đã xóa, tiến trình bị kill thật |
| Lỗi tạo môi trường (hook fault) | `SE` | `IMAGE_MISSING` | `IMAGE_MISSING` | `idle` (`slotReleased=true`) | Đã dọn sạch |
| Lỗi/timeout dọn (`Sandbox.Cleanup` lỗi) | `SE` | `CLEANUP_FAILED` | `CLEANUP_FAILED` | `quarantined` (`slotReleased=false`) | Giữ hiện trường, không bị job sau dùng |

Lưu ý phân biệt timeout bằng cờ `wallTimedOut` đặt bằng `time.AfterFunc` (atomic) thay vì chỉ đọc `rctx.Err()` — vì `cancelRun()` trong `defer`/dọn dẹp cũng đặt `rctx.Err()`, nếu không phân biệt sẽ gán nhầm hủy ngoài thành timeout. Test xác nhận hủy giữa pha kết thúc sau khoảng 0.15s (dưới `WallTimeout` 10s) với `reasonCode = CANCELLED`, còn timeout không có hủy ngoài trả `SANDBOX_TIMEOUT` với `infraErrorCode = SANDBOX_TIMEOUT`.

5. **Nhật ký sự kiện tài nguyên dạng JSONL có kiểm soát trường và chống rò bí mật**:
   - Mỗi sự kiện `ResourceEvent` chỉ chứa danh sách trường allowlist: `seq`, `eventId` (`rev-000001` tăng dần), `type`, `slotId`, `attemptId`, `jobId`, `phase`, `verdict`/`infraErrorCode`/`reasonCode`/`cleanupConfirmed`/`inspectorRole` (chỉ ghi khi có) và `timestampUnixMs`.
   - **Không bao giờ** ghi `leaseToken`, `code` nguồn, stdout/stderr hoặc tên nội dung tệp learner vào journal. `CompileStderrSample` (tối đa 2048 byte) chỉ nằm trong `LifecycleOutcome` trả cho bộ xử lý worker nội bộ, không đưa vào journal. Test đưa canary token lease 64 ký tự và canary `private-canary-888` trong nội dung tệp workspace vào lượt chạy rồi kiểm tệp `.jsonl` trên đĩa: 0 chuỗi canary, 0 khóa `leaseToken`.
   - Cân bằng kế toán slot trên journal được kiểm: `số slot_allocated == số slot_released + số slot_quarantined` (các lượt cấp lại từ slot sau kiểm tra tính thành `slot_allocated` mới tương ứng).
   - `MetricsSnapshot()` cung cấp `codenavi_judge_cleanup_unconfirmed` tăng khi slot bị cách ly.

6. **Quy trình đưa slot từ quarantine trở lại pool (`InspectAndReturnSlot`) và danh sách slot cách ly (`QuarantinedSlots`)**:
   - `QuarantinedSlots()` trả danh sách xác định các slot đang `quarantined` hoặc `inspecting` kèm `quarantineCode`, số lần cách ly và `activeAttemptId`.
   - Điều kiện đưa lại bắt buộc cả 4 điều kiện: (a) hook kiểm tra của vận hành kết thúc không lỗi **trong `InspectTimeout`**; (b) runner tự xác minh trên filesystem thật workspace cũ đã bị xóa (`verifyWorkspaceClean`); (c) báo cáo `WorkspaceRemoved == true` và `ProbeExitCode == 0` từ bước probe sạch; (d) có `InspectorRole` ghi nhận người/bên kiểm tra.
   - Trong suốt kiểm tra, slot ở trạng thái trung gian `inspecting` — test chứng minh gọi `acquireSlot` đồng thời với kiểm tra không thể chiếm slot (timeout sau 120 ms).
   - Khi kiểm tra thất bại (dữ liệu hiện trường chưa dọn) **hoặc timeout** (hook treo quá `InspectTimeout` 150 ms), slot quay lại `quarantined`, journal ghi `slot_inspection_failed`, **0** sự kiện `slot_returned_after_inspection`.
   - Khi kiểm tra đạt, journal ghi tuần tự `slot_inspection_started` → `slot_inspection_passed` → `slot_returned_after_inspection` và slot mới chuyển `idle`. Sau đó chạy lại **cùng `attemptId`** của lượt bị cách ly: helper báo `initialEntries = 0` và `priorSentinel = false`, kết quả `AC`, slot được trả về đúng quy trình (`slot_released` có `cleanupConfirmed: true`).

## 3. Kết quả đo trên cây sạch (`git archive HEAD` + file mới)

- `go vet ./internal/sandbox/...`: exit 0.
- `go test -race -count=1 -json ./internal/sandbox/...`: **16/16 test top-level pass, 0 fail, 0 skipped** (9 test Phase 48 mới/helper và 7 test TC-48 sẵn có cùng chạy chung package, 0 data race).
- Chạy `TestPhase48DeterministicEvidenceSummary` 2 lần độc lập với `-race`: JSON summary trên đĩa **byte-identical 100%** (không chứa timestamp tường hay số ms dao động).
- Test Node `tests/infra/sandbox-lifecycle-phase48.test.mjs`: **2/2 pass, 0 skipped** (tái chạy toàn bộ audit `go vet` + `go test -race` và so `deepEqual` với JSON canonical đã lưu).

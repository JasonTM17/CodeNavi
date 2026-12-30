<!-- layout: historical -->

# Phase 47 — Hàng đợi Spring thật trên PostgreSQL 17 và Go chỉ nhận khi có slot

Bằng chứng cục bộ cho hạng mục Phase 47: Spring Boot sở hữu hàng đợi judging trên PostgreSQL 17 thật, worker Go dùng `internal/springclient` thật chỉ claim khi giữ slot cục bộ; sau bằng chứng probe v1, ngân sách RAM tổng toàn host + slot + run budget + deadline + dọn/quarantine đã được nối vào mã production Go (`runner.HostBudget`/`runner.HostGate`, `springclient.WorkerLoop`, `cmd/go-runner`) và kiểm bằng test Go tất định dưới `-race`.

## Phạm vi đo (bằng chứng live v1)

- Chạy container PostgreSQL 17 riêng (`codenavi-tc47q-*`, image local `postgres:17` digest `00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`) trên cổng loopback ngẫu nhiên khác `8888`, mật khẩu truyền qua biến môi trường.
- Chạy Spring Boot 3.4.5 + Kotlin + Flyway + Spring JDBC (jar dựng từ cây sạch `HEAD`) trên `127.0.0.1` với cổng `0` ngẫu nhiên; token worker và mật khẩu DB chỉ truyền qua biến môi trường, không ghi vào log hay bằng chứng.
- Gọi HTTP thật tới các endpoint nội bộ `/internal/judging/heartbeat`, `/internal/judging/claim`, `/internal/judging/renew`, `/internal/judging/result` bằng `workers/go-runner/internal/springclient/client.go` thật; probe Go nằm trong `workers/go-runner/internal/tc47probe/probe.go` và `workers/go-runner/internal/tc47probe/probe_test.go`.
- Bằng chứng live v1 được sinh bởi `infra/release/spring-queue-phase47-audit.mjs` tại `infra/release/spring-queue-phase47-evidence-v1.json`, kiểm bởi `tests/infra/spring-queue-phase47.test.mjs`. Artifact v1 giữ nguyên nhãn lịch sử `hostWideRamBudget=probe-level-budget-policy` và `productionHostRamEnforcement=NOT_RUN`; nó chưa chạy lại với đường production mới (xem mục dưới).
- Không sửa mã nguồn Spring; thay đổi production chỉ nằm trong Go worker (`workers/go-runner/internal/runner`, `internal/springclient`, `cmd/go-runner`).

## Kết quả giao thức hàng đợi Spring + Go

| Hạng mục | Kết quả đo |
| --- | --- |
| Flyway trên PostgreSQL 17 | 13 migration thành công; `/readyz` = 200, `/healthz` = 200 |
| Cổng Spring/PostgreSQL | Cổng loopback ngẫu nhiên, đều khác `8888` |
| Token worker thiếu / sai | HTTP 401 `WORKER_AUTH_FAILED` cho cả hai trường hợp |
| `springclient` với token sai | `Heartbeat` trả `WORKER_AUTH_FAILED`; `Claim` trả `WORKER_AUTH_FAILED`; `WorkerLoop` dừng lỗi và không chạy executor (`unauthorizedLoopExecuted=false`) |
| Heartbeat đăng ký năng lực | OK; ghi `free_slots=1`, `total_slots=1` thật vào `judging.executor_capabilities` |
| Claim hàng đợi rỗng | HTTP 204 (không có task) |
| Renew lease | OK, trả `leaseUntil` |
| Kết quả task | HTTP 200 `ACCEPTED`; record chuyển `lifecycle=finished`, `verdict=AC`; task `completed` |
| Replay kết quả cũ | HTTP 409 `STALE_REJECTED` |
| Thứ tự ưu tiên + FIFO cùng ưu tiên | 6 task được claim theo thứ tự ưu tiên `[1, 1, 5, 5, 10, 10]`; đúng thứ tự ID/FIFO trong từng mức ưu tiên |
| `maxAllowedPriority` | Client giới hạn 1 chỉ claim đúng 1 task ưu tiên 1; 2 task ưu tiên 5 và 10 vẫn `pending` |
| 2 worker đồng thời | 8/8 task được claim đúng một lần; 0 claim trùng; mọi task `attempt=1`; 8 kết quả được nhận; 8 task hoàn tất |
| Khóa slot cục bộ qua `WorkerLoop` (1 slot) | Đỉnh slot dùng = 1/1; khi task 1 đang chạy: 1 `leased`, 1 `pending`, 1 dòng `task_attempts`, heartbeat `free_slots=0`; 0 claim thêm khi hết slot; task 2 không bị claim sớm; sau khi dọn, heartbeat trả `free_slots=1` và task 2 hoàn tất; 2/2 attempt `completed`, `max(attempt)=1` |

## Hết hạn lease khi worker im lặng

| Hạng mục | Kết quả đo |
| --- | --- |
| Claim với lease TTL ngắn rồi không renew | `renew` trả `LEASE_EXPIRED` (HTTP 409); `result` trả `STALE_REJECTED` (HTTP 409) |
| Trạng thái task sau khi lease hết hạn | Vẫn `leased`, `attempt=1`, `lease_until` đã quá hiện tại; còn 1 dòng `task_attempts` mở |
| Tự động đưa lại hàng đợi qua HTTP | Không quan sát được (`autoRequeue=false`); claim kế tiếp trả 204 vì task chưa về `pending` |

Giới hạn thật: trong mã nguồn sạch, `JudgingApi.reclaimExpiredLease` tồn tại nhưng không có controller HTTP hay tiến trình quét định kỳ nào gọi nó. Vì vậy hành vi HTTP đo được là chặn ghi cũ bằng `LEASE_EXPIRED`/`STALE_REJECTED`, chưa có cơ chế requeue tự động qua HTTP (`NOT_RUN` cho requeue tự động).

## Ngân sách tổng bộ nhớ, deadline và thời gian dọn (đo live v1 ở mức probe)

Các kiểm tra trong mục này là **probe-level budget policy** của live v1: `AdmissionGate` trong `workers/go-runner/internal/tc47probe` ghép slot thật của `runner.Scheduler` với `HostBudget` trước khi gọi `springclient.Client.Claim`. `HostBudget` nay là alias trực tiếp của production `runner.HostBudget`; đường production mới (`HostGate` + `WorkerLoop` + `cmd/go-runner`) được kiểm riêng bằng test Go bên dưới và chưa được chạy lại trong audit live v1.

| Hạng mục | Kết quả đo |
| --- | --- |
| Hạn mức bộ nhớ tổng probe | 100 MiB = 104857600 byte; mỗi task giữ 60 MiB = 62914560 byte; 4 slot cục bộ |
| Khi 1 task đang giữ 60 MiB | Task thứ hai bị chặn trước khi claim: 1 `leased`, 3 `pending`, 1 dòng attempt, 1 lần từ chối ngân sách, 0 claim khi ngân sách đầy, ổn định qua 150 ms |
| Đỉnh bộ nhớ giữ | 62914560 byte <= 104857600 byte; sau khi nhả hết: dùng 0 byte, 0 slot bận, 4 slot rảnh |
| Hoàn tất + nhả đúng một lần | 4/4 task hoàn tất, `max(attempt)=1`, mọi release gọi lại lần hai không làm âm bộ nhớ |
| Chính sách ngân sách độc lập | Đỉnh 104857600 byte; chấp nhận 3, từ chối 2; chặn hai task 60 MiB đồng thời; nhả kép bị bỏ qua; dùng trở về 0 |
| Ngân sách chạy + deadline (`runner.Scheduler` thật) | 2 slot, trần trọng số ngân sách chạy = 2; trọng số trong trần được nhận; trọng số vượt trần bị từ chối; job quá deadline dừng với `context deadline exceeded`; slot được nhả; job kế tiếp chạy được; `inUse=0`, đỉnh slot = 1 |
| Thời gian dọn (`sandbox.LifecycleRunner` thật) | Dọn sạch: `cleanupConfirmed=true`, slot released đúng 1 sự kiện, workspace bị xóa, không quarantine |
| Dọn treo quá hạn | `cleanupConfirmed=false`, slot không released (`slot_released` = 0), slot bị quarantine 1 lần, còn 1 slot quarantined; slot sạch còn lại vẫn dùng được cho attempt kế tiếp |

## Thực thi ngân sách RAM tổng + slot + run budget + deadline + dọn trong production Go

Đã nối thật vào đường production `cmd/go-runner` → `springclient.WorkerLoop` → `runner.HostBudget`/`runner.HostGate`/`runner.Scheduler`:

- `workers/go-runner/internal/runner/host_budget.go`:
  - `HostBudget` fail-closed: từ chối limit/bytes không dương, key rỗng, key trùng đang giữ, accounting bất biến và mọi yêu cầu vượt trần; kiểm tra bằng `bytes > limit-used` nên không tràn số nguyên khi `limit = MaxInt64`; `Release` idempotent, gọi lặp không nhả nhầm reservation khác và không đưa `used` xuống âm.
  - `HostGate.Acquire` giữ đồng thời slot cục bộ (`Scheduler.AcquireSlot`), reservation RAM toàn host (`HostBudget.TryReserve`) và trọng số run budget (`WeightedSemaphore.TryAcquire`). Nếu thiếu bất kỳ tài nguyên nào, gate nhả phần đã giữ rồi chờ thông báo (không lost-wakeup, không giữ slot khi chờ RAM/run budget); `ctx` hủy dọn sạch, không claim.
  - `HostGateLease.Release`/`Quarantine` idempotent, chỉ một lần; `QuarantineSlot` khóa vĩnh viễn slot khỏi admission nhưng giữ reservation RAM + run budget đến khi executor thực sự thoát rồi `Release`.
- `workers/go-runner/internal/springclient/client.go`:
  - `Config` thêm `HostMemoryLimitBytes`, `TaskMemoryBytes`, `RunBudget`, `TaskRunWeight`, `TaskDeadline`, `CleanupTimeout` với mặc định hữu hạn (`2 GiB`, `512 MiB`, `TaskDeadline=2m`, `CleanupTimeout=2s`) và `NewClient` từ chối cấu hình âm/không thể cấp (ví dụ task RAM > host RAM, weight > run budget).
  - `WorkerLoop` chỉ gọi `Claim` sau khi `HostGate.Acquire` giữ đủ slot + RAM + run budget; heartbeat báo `freeSlots` thật (không tính slot đã quarantine); task có deadline, renew lease và hủy khi lease mất; khi hủy/timeout/lease loss, chờ cleanup tối đa `CleanupTimeout`; nếu executor không thoát trong hạn thì quarantine slot ngay, giữ RAM/run budget đến khi goroutine executor thoát, nhả tài nguyên đúng một lần; lease loss không gửi kết quả cũ; panic executor vẫn nhả tài nguyên và không rò slot.
- `workers/go-runner/cmd/go-runner/main.go`:
  - Cờ/biến môi trường: `--host-memory-bytes`/`CODENAVI_HOST_MEMORY_BYTES`, `--task-memory-bytes`/`CODENAVI_TASK_MEMORY_BYTES`, `--run-budget-weight`/`CODENAVI_RUN_BUDGET_WEIGHT`, `--task-weight`/`CODENAVI_TASK_WEIGHT`, `--task-deadline`/`CODENAVI_TASK_DEADLINE`, `--cleanup-timeout`/`CODENAVI_CLEANUP_TIMEOUT`; giá trị 0 dùng mặc định hữu hạn, giá trị sai/âm làm `NewClient` fail-closed trước khi loop chạy.
- Test Go tất định mới:
  - `internal/runner/host_budget_test.go`: fail-closed/trùng/tràn số `MaxInt64`/nhả kép/concurrency `HostBudget`; `HostGate` khóa slot + RAM + run budget, từ chối cấu hình sai, hủy khi chờ không rò, `QuarantineSlot` giữ RAM/run budget đến `Release`.
  - `internal/springclient/host_budget_test.go`: mặc định + từ chối cấu hình sai; `WorkerLoop` không claim khi RAM đầy hoặc run budget đầy dù còn slot; deadline hủy executor và nhả slot/RAM rồi task sau chạy; lease loss hủy executor, không gửi kết quả cũ, nhả tài nguyên; hủy loop drain sạch; cleanup quá hạn quarantine 1 slot, giữ reservation đến khi executor thoát, slot còn lại vẫn hoàn tất task và heartbeat cuối báo `freeSlots=1/totalSlots=2` (nhả kép idempotent).

Kết quả chạy trên cây làm việc này (Go 1.26.5 windows/amd64, đặt `GOMAXPROCS=2` do áp lực RAM cục bộ):

- `cd workers/go-runner && go vet ./internal/runner ./internal/springclient ./internal/tc47probe ./cmd/go-runner` — **PASS** (không output).
- `go test -p 1 -count=1 ./...` — **PASS** (tất cả package, gồm `internal/runner`, `internal/springclient`, `internal/tc47probe`, `cmd/go-runner` build).
- `go test -race -p 1 -count=1 ./internal/runner ./internal/springclient ./internal/tc47probe` — **PASS**.
- `go test -race -p 1 -count=5 ./internal/runner ./internal/springclient` — **PASS** (stress lặp đồng thời/hủy/lease/cleanup).
- `go build ./cmd/go-runner` — **PASS**.

## Phân loại phạm vi và các mục NOT_RUN

- Nhãn phạm vi live v1: `local-spring-pg17-queue-go-worker-probe`; ngân sách RAM tổng live v1: `probe-level-budget-policy`; đường production Go mới: `go-worker-production-host-budget-gate` (kiểm bằng Go test/race, chưa chạy lại live Spring).
- Đã triển khai production: fail-closed `HostBudget`/`HostGate` + slot/RAM/run-budget/deadline/cleanup-quarantine nối `cmd/go-runner` → `springclient.WorkerLoop`; kiểm chứng bằng Go unit/concurrency/race ở trên.
- `NOT_RUN` chạy lại audit Spring Boot 3.4.5 + PostgreSQL 17 sống với `WorkerLoop` production mới (bằng chứng live v1 ở trên là trước khi nối production; chưa có container/Spring live nào được khởi động lại cho thay đổi này).
- `NOT_RUN` requeue tự động khi lease hết hạn qua HTTP (thiếu endpoint/sweeper gọi `reclaimExpiredLease`).
- `NOT_RUN` cụm Patroni HA / staging thật; chỉ có bằng chứng một container PostgreSQL 17 cục bộ ở live v1.
- `NOT_RUN_EXTERNAL_SANDBOX` sandbox Linux go-judge thật (cgroups v2/seccomp); executor trong `cmd/go-runner` vẫn là stub.
- `NOT_RUN_CI` chạy GitHub Actions; bằng chứng chỉ từ kiểm chứng cây sạch cục bộ.
- `NOT_RUN_HUMAN_STUDY` nghiên cứu người dùng; `NOT_RUN` chứng nhận G6.

## Kiểm chứng

- `node infra/release/spring-queue-phase47-audit.mjs` sinh lại JSON chuẩn (live v1), dọn container riêng, tiến trình Spring riêng và thư mục tạm trong `finally`, xác nhận 0 container còn sót theo tiền tố `codenavi-tc47q-`.
- `node --test --test-concurrency=1 tests/infra/spring-queue-phase47.test.mjs` kiểm bằng chứng live v1 đã commit, kiểm bộ đánh giá từ chối dữ liệu bị sửa, rồi chạy lại audit sống và so khớp từng trường với bằng chứng chuẩn.
- Trong cây sạch trích bằng `git archive HEAD`: `go vet ./internal/tc47probe`, `go test -count=1 -race ./internal/tc47probe`, cùng các cổng `tests/infra/folder-layout.test.mjs`, `tests/contracts/api-evolution-tc22.test.mjs`, `infra/scripts/gates/boundaries.mjs` và `infra/scripts/gates/check-doc-links.mjs docs/spring-queue-phase47.md`.
- Cho thay đổi production mới: `cd workers/go-runner && go vet ./internal/runner ./internal/springclient ./internal/tc47probe ./cmd/go-runner && go test -race -p 1 -count=1 ./internal/runner ./internal/springclient ./internal/tc47probe && go test -race -p 1 -count=5 ./internal/runner ./internal/springclient && go build ./cmd/go-runner`.

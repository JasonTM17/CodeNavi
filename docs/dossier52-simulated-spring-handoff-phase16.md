# Phase 16 — Hồ sơ 52 trên bộ điều phối thử độc lập và bàn giao ghép Spring thật cho Phase 06

Trạng thái: **phần kiểm chứng offline trên bộ điều phối thử độc lập đã `PASS`**; **lát cắt giao thức worker Spring sống (claim payload, status, cancel, result idempotent + infra/timings, requeue lease hết hạn) đã `PASS`** trên Spring Boot + PostgreSQL 17 thật ([spring-worker-handoff-phase16.md](spring-worker-handoff-phase16.md)); **ghép Spring thật cho Hồ sơ 52 và Phase 06 vẫn `NOT_RUN_SPRING_LIVE`**; `NOT_RUN_CI`; chứng nhận G6 `NOT_RUN`; sandbox Linux cô lập `NOT_RUN_EXTERNAL_SANDBOX`. Mục cuối Phase 16 **chưa thể đánh dấu hoàn tất** cho đến khi có bằng chứng Spring sống chạy đủ 272 key thật và Phase 06 nghiệm thu ca ghép.

## 1. Bằng chứng TC-52 và bộ điều phối thử đã có

| Tệp | Phạm vi thật đã chạy | Giới hạn |
|---|---|---|
| [key-set-parity.mjs](../infra/release/key-set-parity.mjs) | Sinh khóa từ manifest nội dung, `symmetricDifferenceKeys`, `evaluateCertificationParity` với `expectedCases` độc lập và `profileAttestations` bên ngoài | Hàm thuần, không tự chạy máy chấm hay Spring |
| [judge-key-parity-tc52.test.mjs](../tests/infra/judge-key-parity-tc52.test.mjs) | 272 khóa cơ sở; C17 mô phỏng trong bộ nhớ 276 khóa; bẫy đổi ID/độn trùng; tách nhóm positive/negative/leak-guard/performance; từ chối skipped, SE, profile chưa chứng thực, trùng bản ghi, lệch revision; SysDesign startup attestation 11/11 và 20 golden; schema job-v1 đúng 7 runtime | Không chạy 272 cặp thật trên go-judge/Spring |
| [worker-cancel-audit.mjs](../infra/release/worker-cancel-audit.mjs) | `SimulatedOrchestrator` trong bộ nhớ (nhãn `simulated-orchestrator`, `springReal: false`); `runDossier52OnSimulatedOrchestrator` mẫu 6 khóa × 3 loại = 18 slot, sạch/hủy slot 0/tiêm SE | Chỉ mẫu 6/272 khóa; chưa có bằng chứng JSON canonical riêng cho Hồ sơ 52; không phải Spring |
| [dossier52-simulated-phase16-audit.mjs](../infra/release/dossier52-simulated-phase16-audit.mjs) | Audit mới tái dùng chính `SimulatedOrchestrator` và `key-set-parity.mjs`: chạy đủ 272 khóa × 3 loại = **816 slot mô hình**, kịch bản hủy slot 0 + kết quả muộn, 10 kiểm soát âm, C17 trong bộ nhớ, đối chiếu mẫu cũ, sinh JSON canonical | Bản ghi là **phiếu định tuyến mô hình**, không phải kết quả chấm thật của 4 máy chấm; profile `model-only-profile` là attestation mô phỏng, không phải attestation host Linux thật; `full272ExecutionCertified: false` |
| [dossier52-simulated-phase16-evidence-v1.json](../infra/release/dossier52-simulated-phase16-evidence-v1.json) | Bằng chứng canonical LF đã sinh lại, không có đường dẫn host, token, cổng hay thời gian | Ghi nhãn `springLive: "NOT_RUN_SPRING_LIVE"`, `springReal: false`, `full272RealExecution: "NOT_RUN"`, `g6Certification: "NOT_RUN"`, `githubActionsCi: "NOT_RUN_CI"` |
| [dossier52-simulated-phase16.test.mjs](../tests/infra/dossier52-simulated-phase16.test.mjs) | So khớp từng byte bằng chứng mới với audit chạy lại; khẳng định 272 khóa/816 slot, hủy slot làm mất đúng 1 slot/1 khóa với lý do `no-record`, mọi kiểm soát âm bị từ chối; kiểm evaluator từ chối dữ liệu bị sửa | Chạy offline, không spawn tiến trình, không dùng cổng |
| [job-broker-phase16.md](archive/phases/job-broker-phase16.md) / [job-broker-phase16-evidence-v1.json](../infra/release/job-broker-phase16-evidence-v1.json) | Bộ cấp job thử HTTP loopback `worker-lifecycle-v1` 26/26 giới hạn, 17/17 fixture ba codec job-v1 | Là broker trong bộ nhớ Go, không phải Spring |
| [spring-queue-phase47.md](archive/phases/spring-queue-phase47.md) / [spring-queue-phase47-evidence-v1.json](../infra/release/spring-queue-phase47-evidence-v1.json) | Probe cục bộ **Spring Boot 3.4.5 + PostgreSQL 17** chạy thật hàng đợi `/internal/judging/*` với `springclient` Go: heartbeat, claim 204/200, renew, result, replay 409, ưu tiên/FIFO, 2 worker, khóa slot cục bộ, lease hết hạn | Chỉ là probe hàng đợi/ngân sách trong phạm vi Phase 47; **chưa phải** Hồ sơ 52 trên Spring sống, chưa có bản ghi chứng nhận, executor đầy đủ cho 4 máy chấm, HA/Patroni hay G6 |

### 1.1 Số đo chính của bằng chứng mới (`dossier52-simulated-phase16-evidence-v1.json`)

| Kiểm chứng | Kết quả đo |
|---|---|
| Tập khóa cơ sở | 272 khóa duy nhất: algorithms 128, sql 64, systemDesign 20, designPatterns 60; digest `sha256:b9f3a71e…` |
| Đổi ID cùng số lượng 272 | `ok: false`, thiếu 1, lạ 1, tổng kỳ vọng = tổng thực = 272 |
| C17 mô phỏng trong bộ nhớ | 276 khóa, thêm 4 khóa, chênh 4 thiếu / 0 lạ, `runtimeCertified: false`, `filesModified: false`, contract vẫn không duyệt runtime `c` |
| Chạy mô hình sạch 272 × 3 | 816 job mô hình, 816 receipt, `evaluateCertificationParity` đạt 272/272 khóa và 816/816 slot; từng nhóm positive/negative/leak-guard đều 272/272 |
| Hủy slot đầu giữa chạy + gửi kết quả muộn | 816 job, 815 receipt được nhận, 1 kết quả muộn bị `LATE_RESULT_IGNORED`; parity `ok: false`, còn 271 khóa/815 slot, thiếu đúng 1 slot với lý do `no-record` |
| Kiểm soát âm `skipped: true` | `ok: false`, còn 271 khóa/815 slot, lý do `skipped-not-certified` |
| Kiểm soát âm `status: "NOT_RUN"` | `ok: false`, còn 271 khóa/815 slot, lý do `skipped-not-certified` |
| Kiểm soát âm verdict `SE` + `infraErrorCode` | `ok: false`, còn 271 khóa/815 slot, lý do `infra-error-se` |
| Kiểm soát âm profile chưa chứng thực (tự khai `profileAttested: true`) | `ok: false`, còn 271 khóa/815 slot, lý do `unattested-profile` |
| Kiểm soát âm khác | sai verdict kỳ vọng (`expected-verdict-mismatch`), rò dữ liệu (`data-leak-or-unproven`), lệch revision (`revision-mismatch`), chỉ có bản ghi hiệu năng (`performance-only-no-functional-record`), bản ghi trùng (`duplicate-certification-record`), slot lạ (`unexpectedRecords = 1`, parity `ok: false`) |
| Đối chiếu mẫu cũ `runDossier52OnSimulatedOrchestrator` | Vẫn đúng 6 khóa/18 slot sạch, hủy slot 0 còn 17 bản ghi với `no-record`, tiêm SE bị từ chối; `full272ExecutionCertified: false`, phạm vi `NOT_RUN_EXTERNAL_SANDBOX` |
| Bất biến và chống sửa | 14/14 bất biến `true`, `invariantsOK: true`; evaluator từ chối 33 biến thể dữ liệu bị sửa trong bộ kiểm |

## 2. Giao diện Spring hiện có để ghép thật (bàn giao cho 06)

### 2.1 HTTP nội bộ Spring đang có

Nguồn: [InternalJudgingWorkerController.kt](../apps/server/app/src/main/kotlin/vn/codenavi/app/worker/InternalJudgingWorkerController.kt), [JudgingApi.kt](../apps/server/modules/judging/src/main/kotlin/vn/codenavi/judging/api/JudgingApi.kt), [PostgresJudgingRepository.kt](../apps/server/modules/judging/src/main/kotlin/vn/codenavi/judging/infrastructure/postgres/PostgresJudgingRepository.kt).

Header xác thực bắt buộc: `X-CodeNavi-Worker-Token`; thiếu/sai trả HTTP 401 `WORKER_AUTH_FAILED`.

| Endpoint | Request JSON | Phản hồi | Hành vi đã có |
|---|---|---|---|
| `POST /internal/judging/heartbeat` | `capabilityKey`, `instanceId`, `workerId`, `executorVersion`, `runtimeDigest`, `profileDigest`, `freeSlots`, `totalSlots`, `ttlSeconds` | 200 `{ok, freeSlots, totalSlots}` | Ghi `judging.executor_capabilities` |
| `POST /internal/judging/claim` | `workerId`, `capabilityKey`, `executorVersion`, `runtimeDigest`, `maxAllowedPriority`, `leaseTtlSeconds` | 204 rỗng hoặc 200 `{taskId, domainId, recordId, generation, attempt, priority, leaseHash, leaseUntil}` | `FOR UPDATE SKIP LOCKED` trên `judging.tasks`; thứ tự priority/available_at/created_at/id; tăng `attempt`, ghi `judging.task_attempts` |
| `POST /internal/judging/renew` | `taskId`, `attempt`, `leaseHash`, `extendSeconds` | 200 `{leaseUntil}` hoặc 409 `LEASE_EXPIRED` | Chỉ renew đúng chủ lease còn hạn |
| `POST /internal/judging/result` | `taskId`, `attempt`, `leaseHash`, `revisionId`, `verdict`, `score`, `stars`, `publicResult`, `privateResult` | 200 `{outcome: "ACCEPTED"}` hoặc 409 `STALE_REJECTED` | Chốt `judging.tasks` + bản ghi submission trong cùng giao dịch; replay cũ trả 409 |

Worker Go hiện có [client.go](../workers/go-runner/internal/springclient/client.go) (`Heartbeat`, `Claim`, `Renew`, `ReportResult`, `WorkerLoop` khóa slot + ngân sách RAM toàn host + run budget + deadline + cleanup quarantine) và entrypoint [main.go](../workers/go-runner/cmd/go-runner/main.go) nhận `--spring-url`/`CODENAVI_SPRING_URL`, `--token`/`CODENAVI_WORKER_TOKEN`, `--worker-id`/`CODENAVI_WORKER_ID`, `--capability`/`CODENAVI_CAPABILITY`, `--slots` cùng các cờ ngân sách `--host-memory-bytes`, `--task-memory-bytes`, `--run-budget-weight`, `--task-weight`, `--task-deadline`, `--cleanup-timeout` (biến môi trường `CODENAVI_*` tương ứng). Executor trong `main.go` hiện là stub trả lỗi `sandbox executor not wired for ... (requires certified Linux host)`.

### 2.2 Giao diện bộ điều phối thử để đối chiếu (không phải Spring)

`workers/go-runner/internal/workerproto/server.go` phục vụ `POST /worker-lifecycle/v1/register`, `/heartbeat`, `/claim`, `/renew`, `/cancel`, `/result` và `GET /worker-lifecycle/v1/public-jobs/{jobID}`; ticket dùng `JobEnvelopeV1` (`jobId`, `attemptId`, `generation`, `leaseToken`, `sequence`, giới hạn), hủy hai pha và replay kết quả idempotent. Đây là mô hình độc lập đã dùng cho các bằng chứng Phase 16, **không phải** giao diện Spring.

### 2.3 Khoảng trống hợp đồng phải đóng trước khi nối Spring sống

> Trạng thái từng khoảng trống sau lát cắt [spring-worker-handoff-phase16.md](spring-worker-handoff-phase16.md): mục 1 **đóng một phần**, mục 2 **đóng một phần**, mục 3 **đóng một phần**, mục 4 **còn mở**, mục 5 **còn mở**, mục 6 **còn mở**.

1. **Claim chưa trả gói job thực thi (đóng một phần):** `ClaimedTask`/`claimNextTask` giờ trả thêm `jobPayload` nguyên từ `judging.tasks.job_payload` (và `reclaimExpiredLease` cũng vậy). Vẫn chưa có adapter `JobEnvelopeV1` (`jobId` 24 hex/`attemptId`/`leaseToken`/`sequence`/`limits` chuẩn) — hợp đồng wire vẫn là `taskId` UUID, `attempt` số nguyên, `leaseHash` 64 hex cộng `jobPayload` thô.
2. **Thiếu endpoint hủy và trạng thái (đóng một phần):** đã có `POST /internal/judging/cancel` (hủy một pha task/attempt/record, kết quả muộn `409 STALE_REJECTED`, hủy lần hai `409 TASK_NOT_CANCELLABLE`) và `GET /internal/judging/tasks/{taskId}` (status/lease/jobPayload). Chưa có hợp đồng hủy hai pha `cancelRequested` + worker xác nhận dọn slot trước khi chốt.
3. **Result chưa idempotent và thiếu trường hợp đồng (đóng một phần):** `ResultRequest` đã nhận `idempotencyKey`, `infraErrorCode`, `phaseTimingsMs`, `generation`; replay cùng khóa + nội dung khớp trả `200 idempotentReplay=true` (không nhân đôi history/generation), cùng khóa khác nội dung `409 RESULT_CONFLICT`, không khóa giữ `409 STALE_REJECTED`; `infraErrorCode` bắt buộc `SE` (`400 INFRA_VERDICT_CONFLICT`), timings ghi vào `compile_ms/run_ms/check_ms/cleanup_ms`, SE ghi `outcome=infra_error` + `infra_error_code`. Hạn chế: không có cột lưu khóa/digest (không thêm migration), replay so khớp nội dung đã lưu nhưng không so `phaseTimingsMs`.
4. **Chưa có lưu trữ/chứng nhận Hồ sơ 52 (còn mở):** không có bảng/endpoint cho bản ghi chứng nhận theo `(key, category)` với `verdict`, `skipped`, `status`, `profileId`, `revisionId`, `infraErrorCode`, `leakDetected`; không có truy vấn/export dossier. `heartbeat` chỉ nhận chuỗi `runtimeDigest`/`profileDigest`, chưa kiểm allowlist attestation bên ngoài; bằng chứng phải lấy expected outcomes từ đặc tả độc lập và profile truth từ map attestation bên ngoài, không tin cờ tự khai của worker.
5. **Python SQL worker lệch giao thức (còn mở):** worker SQL dùng `contractVersion: 1`, `identity` lồng nhau, `/v1/execute` và `/v1/cancel`, chưa phải `job-v1`/`ResultEnvelopeV1`; thiếu adapter chuyển đổi hai chiều và quy ước `verdict`/`reasonCode`/`infraErrorCode` cho trạng thái hủy (`job-v1` không có `CANCELED` trong enum `infraErrorCode`).
6. **Executor production chưa nối (còn mở):** `cmd/go-runner` mới có stub; cần nối cấu hình profile đã duyệt, sandbox/go-judge Linux thật, bốn máy chấm và dọn tài nguyên. `HostBudget`/`HostGate` của Phase 47 đã nối vào `WorkerLoop` production và cờ `cmd/go-runner` (kiểm bằng Go unit/concurrency/race), nhưng live Spring audit chạy lại với đường production này vẫn `NOT_RUN`; đã có `POST /internal/judging/requeue` quét lease hết hạn (`FOR UPDATE SKIP LOCKED`) đưa về `pending` hoặc `dead_letter`, nhưng chưa có scheduler/tiến trình quét định kỳ gọi nó; task `dead_letter` chưa cập nhật lifecycle record trong `submission.records`.

### 2.4 Bằng chứng lát cắt Spring sống đã bổ sung

[spring-worker-handoff-phase16.md](spring-worker-handoff-phase16.md) ghi lại audit HTTP thật trên Spring Boot + PostgreSQL 17 (container riêng `codenavi-tc16h-*`, image local `postgres:17`, cổng loopback ngẫu nhiên khác `8888`), bằng chứng canonical [spring-worker-handoff-phase16-evidence-v1.json](../infra/release/spring-worker-handoff-phase16-evidence-v1.json), test [spring-worker-handoff-phase16.test.mjs](../tests/infra/spring-worker-handoff-phase16.test.mjs) (3/3 pass, audit sống tái lập đúng bằng chứng đã commit, 20 biến thể sửa dữ liệu bị từ chối), cùng `WorkerHandoffIntegrationTest` trên Testcontainers PostgreSQL 17 (`:app:integrationTest` 41/41 pass) và Go `internal/springclient` unit 3/3 pass. Nhãn trung thực của lát cắt: `completionOK: false`, `phase16LastItemComplete: false`, `jobV1WireEnvelopeAdapter=NOT_IMPLEMENTED`, `dossier52CertificationStorage=NOT_IMPLEMENTED`, `dossier52AttestationAllowlist=NOT_IMPLEMENTED`, `dossier52Live272=NOT_RUN`, `pythonSqlJobV1Adapter=NOT_IMPLEMENTED`, `productionExecutorWiring=NOT_IMPLEMENTED`.

## 3. Các bước còn lại để ghép Spring thật (đề xuất cho 06/15/16)

1. **Chốt hợp đồng worker–Spring:** mở rộng `ClaimedTask`/`ResultRequest` (hoặc adapter `job-v1`) để trả đủ gói job/giới hạn/input digest và nhận đủ trường kết quả; thêm idempotency key, chuẩn hóa `SE` + `infraErrorCode`, `phaseTimingsMs`; thêm endpoint hủy/trạng thái và sweeper requeue. Giữ tương thích `WorkerHttpBridgeIntegrationTest.kt` hiện có.
2. **Bổ sung lưu trữ chứng nhận Hồ sơ 52:** bảng/endpoint ghi bản ghi chứng nhận từng `(key, category)` và profile attestation do hệ thống ngoài xác thực; xuất dossier cho `evaluateCertificationParity`. Từ chối `skipped`, `NOT_RUN`, `SE`, profile chưa chứng thực, trùng bản ghi, lệch revision y như bộ lọc offline.
3. **Nối executor Go/Python:** thay stub trong `cmd/go-runner/main.go` bằng cấu hình đã duyệt + sandbox/go-judge + bốn máy chấm; thêm adapter Python SQL `protocol-v1` ↔ `job-v1`; nối ngân sách host nếu cần; giữ dọn tài nguyên và quarantine slot bẩn.
4. **Kiểm thử tích hợp Spring sống:** mở rộng `WorkerHttpBridgeIntegrationTest.kt` / probe Phase 47 trên Spring + PostgreSQL 17 thật cho luồng claim → execute → renew → result → replay/hủy/lease hết hạn, kiểm cả kiểm soát âm (token sai, sai profile, kết quả muộn, dọn lỗi).
5. **Chạy Hồ sơ 52 thật:** chạy đủ 272 khóa × 3 loại (hoặc 276 nếu C17 được duyệt theo ADR 0016) trên worker Linux đã chứng thực, thu bằng chứng thật, đánh giá lại bằng `evaluateCertificationParity` với đặc tả kỳ vọng độc lập và attestation bên ngoài; xuất JSON canonical không có đường dẫn host/token/thời gian.
6. **Chỉ khi đó mới gỡ nhãn:** cập nhật mục Phase 16 và bằng chứng Phase 06; chạy CI GitHub thật để gỡ `NOT_RUN_CI`; hoàn tất chữ ký/G6 trước khi gỡ `NOT_RUN` G6.

## 4. Lệnh kiểm chứng

```sh
node infra/release/dossier52-simulated-phase16-audit.mjs
node --test tests/infra/dossier52-simulated-phase16.test.mjs
node --test tests/infra/judge-key-parity-tc52.test.mjs tests/infra/candidate-dossier.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/dossier52-simulated-spring-handoff-phase16.md
npm run check
```

Bổ sung khi có môi trường Spring/PostgreSQL 17 cục bộ (không thay thế bằng chứng Dossier 52 live):

```sh
node --test --test-concurrency=1 tests/infra/spring-queue-phase47.test.mjs
node --test --test-concurrency=1 tests/infra/spring-worker-handoff-phase16.test.mjs
```

## 5. Ranh giới `NOT_RUN` (không suy rộng)

| Nhãn | Ý nghĩa trong tài liệu này |
|---|---|
| `NOT_RUN_SPRING_LIVE` | Chưa có bằng chứng Spring sống nhận đủ job, chạy máy chấm, ghi bản ghi chứng nhận Hồ sơ 52 và trả kết quả cho 272 key; probe Phase 47 chỉ kiểm hàng đợi cục bộ và lát cắt worker Phase 16 chỉ kiểm giao thức claim/status/cancel/result/requeue, không phải ca ghép Dossier 52/Phase 06. Bằng chứng offline giữ `springReal: false` |
| `NOT_RUN_EXTERNAL_SANDBOX` | Chưa chạy go-judge Linux thật với cgroups v2/seccomp/namespace, chưa có attestation profile host thật; `model-only-profile` chỉ là nhãn mô hình |
| `NOT_RUN` | Chưa chạy 272 cặp thật, chưa có G6, chưa có HA/Patroni/staging, chưa có requeue tự động qua HTTP, chưa chạy runtime Java thật cho đủ bốn máy chấm |
| `NOT_RUN_CI` | Bằng chứng mới là chạy cục bộ trên cây làm việc sạch; chưa phải một lượt GitHub Actions |
| `NOT_RUN_HUMAN_STUDY` | Không có nghiên cứu người dùng trong phạm vi này |

Không cổng nào dùng `8888`; audit offline không mở cổng, không spawn tiến trình, không đọc/ghi `.env*`, không chạm thư mục Spring ngoài cây làm việc và không sửa file nào ngoài các tệp bằng chứng/tài liệu đã liệt kê.

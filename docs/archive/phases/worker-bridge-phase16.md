<!-- layout: historical -->

# Phase 16 mục 4 - Cầu nối job -> cấu hình thực thi đã duyệt -> lượt chạy gắn lease -> báo cáo kết quả -> xác nhận dọn tài nguyên độc lập

Bằng chứng cho mục còn mở thứ tư của Phase 16: `Đổi job sang cấu hình thực thi đã duyệt, gắn lease với lượt chạy, gửi báo cáo và xác nhận dọn tài nguyên độc lập.` Toàn bộ phép đo chạy trên cây sạch `git archive HEAD`, HTTP thật trên `127.0.0.1` cổng tạm (`0`, không dùng cổng `8888`) và tiến trình con hệ điều hành thật trên host Windows (`g++` MinGW, CPython, Node.js). Phạm vi là bộ điều phối thử nghiệm trong bộ nhớ `workers/go-runner/internal/workerproto/server.go` (`springReal=false`) và sandbox tiến trình cục bộ, **không phải** Spring thật, Linux go-judge hay chứng nhận G6.

## 1. Sản phẩm bàn giao

- `workers/go-runner/internal/workerbridge/bridge.go` - gói Go mới: `BuildApprovedConfig` (chỉ dùng `sandbox.BuildArgv` từ bảng profile cố định), giới hạn tài nguyên cố định `FixedJobLimits`, `BindLease`, `LifecycleSpec`, `FinalizeResult`, `ValidateResultBinding`, `VerifyCleanupIndependently`, `HostToolchain`/`NewApprovedLocalSandbox`, `BrokerClient` HTTP thật và `SignWorkerToken`.
- `workers/go-runner/internal/audit/workerbridge/bridge_audit.go` (`//go:build audit`) - `RunBridgePhase16Audit(baseDir)` chạy luồng đầu-cuối thật và trả tóm tắt JSON xác định (không có ms thực, cổng ngẫu nhiên, token hay đường dẫn tạm).
- `workers/go-runner/internal/audit/workerbridge/bridge_audit_test.go` (`//go:build audit`) - hai test top-level: `TestPhase16BridgeAuditApprovedConfigLeaseReportCleanup` và `TestPhase16BridgeDeterministicSummary` (ghi tóm tắt ra `CODENAVI_P16B_SUMMARY_OUT` khi được đặt).
- `infra/release/worker-bridge-phase16-audit.mjs` - `runAudit({rootDir})` + CLI: chạy `go vet -tags=audit ./internal/audit/workerbridge/... ./internal/workerbridge/...` và đúng một lần `go test -tags=audit -race -count=1 -json ./internal/audit/workerbridge/...` tại thư mục gốc sạch `workers/go-runner`, phân tích hành động pass/fail/skip JSON, đọc tóm tắt qua biến tạm và dọn trong `finally`.
- `infra/release/worker-bridge-phase16-evidence-v1.json` - bằng chứng canonical LF sinh lại từ cây sạch.
- `tests/infra/worker-bridge-phase16.test.mjs` - chạy `runAudit()` trên cây sạch, `deepStrictEqual` với bằng chứng đã commit và khẳng định ngữ nghĩa từng bất biến; không đọc `plans/`, không đọc `.git`.
- `docs/archive/phases/worker-bridge-phase16.md` - tài liệu này.

Không sửa bất kỳ file Go/JS hiện có nào; gói `workerbridge` là gói mới nên số test top-level của các gói hiện có (`workerproto`, `contract`, `sandbox`, `recovery`) không đổi.

## 2. Luồng thật đã đo (broker HTTP -> cấu hình đã duyệt -> lease -> tiến trình thật -> báo cáo -> dọn độc lập)

1. **Broker HTTP loopback thật:** mỗi kịch bản tạo `workerproto.NewServer` với `CertifiedProfiles=["cpp","javascript","python"]`, `LeaseDurationMs=30000`, `HeartbeatIntervalMs=5000`, lắng nghe `127.0.0.1:0` (khẳng định host `127.0.0.1`, cổng khác rỗng và khác `8888`, đóng bằng `defer`). Token dịch vụ HMAC-SHA256 được ký thật bằng `contract.SignServiceToken` theo đồng hồ broker, gắn `workerId` + `profileAllowlist`, gửi qua `Authorization: Bearer`.
2. **Đăng ký, seed, claim qua HTTP thật:** `POST /worker-lifecycle/v1/register` trả `200`, trạng thái `idle`, `leaseDurationMs=30000`; seed job `job-v1` có giới hạn cố định; `POST /worker-lifecycle/v1/claim` trả đúng 1 ticket. Ticket được kiểm lại bằng `contract.DecodeAndValidateJob` tại đồng hồ broker (`OK`).
3. **Cấu hình thực thi đã duyệt:** `BuildApprovedConfig(ticket.Job, ticket.Profile)` kiểm `profile == runtimeId`, gọi `sandbox.BuildArgv(runtimeId, PhaseCompile/PhaseRun)` cho bảng profile đã duyệt và áp giới hạn cố định `cpuQuotaMs=5000;wallMs=10000;memoryLimitBytes=268435456;pidsLimit=64;fsizeBytes=8388608;nofile=64;network=none;readonlyRootfs=true`. Bảng argv phân giải được cho 4 runtime `cpp`, `java`, `javascript`, `python`; audit thực thi thật 3 runtime `cpp`, `javascript`, `python` (profile `java` phân giải argv nhưng `NOT_RUN` trên host). Kiểm soát âm: runtime `postgresql` bị từ chối `ERR_INVALID_FIELD`; profile lệch (`python`/`javascript`) bị từ chối `ERR_INVALID_FIELD`; giới hạn lệch bị từ chối `ERR_INVALID_FIELD`; đăng ký HTTP runtime chưa duyệt `postgresql` trả `403 ERR_AUTH_PROFILE_FORBIDDEN`; claim HTTP profile `javascript` trên worker chỉ đăng ký `python` trả `403 ERR_AUTH_PROFILE_FORBIDDEN`.
4. **Gắn lease với lượt chạy:** `BindLease` xác nhận `leaseToken` 64 hex, `attemptId` 36 ký tự, `recordId` 24 hex, `generation=1`, `sequence job=1`; đặt `renewSequence=2`, `resultSequence=3` (> sequence job). Heartbeat thật với `LeaseRef` trả `LEASE_VALID` (`code=OK`, `cancelRequested=false`); renew thật trả `grantedLeaseMs=30000`, `workerState=running`. `LifecycleSpec` mang đúng `jobId`, `attemptId`, `generation`, `leaseToken`, `sequence`, `jobSequence`, `runtimeId` vào `sandbox.LifecycleRunner.RunLifecycle`.
5. **Tiến trình con OS thật:** `LifecycleRunner` (1 slot) chạy create -> compile (nếu profile có argv compile) -> run -> cleanup. `LocalSandbox.CommandFn` chỉ dịch argv đã duyệt sang công cụ host thật: `g++ -std=c++17 -O2 main.cpp -o main`, chạy binary `./main` (Windows dùng `./main.exe` khi MinGW sinh đuôi `.exe`), `node main.js`, `python -B -I main.py` (`-B` tắt bytecode, 0 tệp `.pyc`). Nguồn được ghi vào workspace mới qua `AfterCreateHook`; không chuỗi của người học nào đi vào argv. Kết quả thật: `cpp_ac` biên dịch+rồi chạy `AC`; `cpp_ce` biên dịch lỗi thật bằng `g++` cho `CE/COMPILE_ERROR` (không chạy pha run); `javascript_ac` và `python_ac` chạy `AC`.
6. **ResultEnvelopeV1 hợp lệ:** `FinalizeResult` gắn `jobId`, `recordId`, `domainId`, `attemptId`, `generation`, `leaseToken`, `sequence=3`; `ValidateResultBinding` gọi `contract.ValidateResult` trả `OK`, xác nhận mọi trường định danh khớp lease, `sequence > job sequence`, `phaseTimingsMs.total >=` từng pha con (`compile`/`run`/`check`/`cleanup`), `infraErrorCode` là `null` trừ khi verdict `SE`. Cả 4 ca đều đạt.
7. **Gửi báo cáo và broker chốt một lần:** `POST /worker-lifecycle/v1/result` với khóa idempotency trả `200`, `accepted=true`, `idempotentReplay=false`, `verdict` khớp (`AC`/`CE`), `state=finished`; `AppliedResultCount=1`. Gửi lại cùng báo cáo cùng khóa trả `200`, `accepted=true`, `idempotentReplay=true`, cùng verdict/state, `AppliedResultCount` vẫn `1` (không chốt đôi). Heartbeat sau khi chốt trả `leaseValid=false`, `ERR_ATTEMPT_NOT_FOUND`; renew sau khi chốt trả `409 ERR_INVALID_WORKER_STATE`.
8. **Từ chối lease sai/hết hạn:** trên một attempt còn thuê thật, gửi kết quả sai `generation` (2) trả `409 ERR_INVALID_GENERATION`; sai `leaseToken` trả `409 ERR_LEASE_TOKEN_MISMATCH`; tua đồng hồ broker quá 30000ms, heartbeat trả `leaseValid=false`, `ERR_LEASE_EXPIRED`, gửi kết quả đúng cấu trúc trả `409 ERR_LEASE_EXPIRED`; `AppliedResultCount` vẫn `0` (delta 0).
9. **Xác nhận dọn tài nguyên độc lập:** sau `RunLifecycle`, hàm ngoài runner `VerifyCleanupIndependently` dùng `os.Stat`/`os.ReadDir` trên thư mục gốc workspace: workspace `attempt-<id>` không còn tồn tại, 0 mục còn lại, 0 thư mục sót; khớp với `outcome.CleanupConfirmed=true`, `SlotReleased=true`, `SlotQuarantined=false`, `SlotState("slot-0")=idle`, sự kiện `slot_released` có `cleanupConfirmed=true` (cả trong bộ nhớ lẫn tệp journal JSONL), 0 slot bị quarantine, `codenavi_judge_cleanup_unconfirmed=0`. Journal ca `cpp_ac` có 8 sự kiện; 3 ca còn lại có 6 sự kiện.
10. **Khóa dọn lỗi phải quarantine, không tái sử dụng:** dùng `FaultSandbox` với `CleanupFunc` trả lỗi (workspace còn nguyên). Kết quả là `SE/CLEANUP_FAILED` với `infraErrorCode=CLEANUP_FAILED`, vẫn qua `contract.ValidateResult` (`OK`) và được broker nhận `200` với verdict `SE` (`AppliedResultCount=1`). Runner đánh dấu `slot-0` là `quarantined` (`quarantineCount=1`, `QuarantinedSlots=1`), `cleanupConfirmed=false`, `slotReleased=false`, `codenavi_judge_cleanup_unconfirmed=1`, sự kiện `slot_quarantined` có `cleanupConfirmed=false` trong journal, workspace vẫn tồn tại (kiểm độc lập `independentCleanupConfirmed=false`). Một lượt chạy kế tiếp trên runner chỉ có slot đó bị chặn tới hạn 200ms (`context deadline exceeded`), không tạo workspace thứ hai, số sự kiện `slot_allocated` vẫn `1`, slot vẫn `quarantined` - không có slot sạch giả nào được trả về.

## 3. Bảng kiểm chứng (số đo thực, nhãn phạm vi)

| Nhóm kiểm chứng | Số đo | Kết quả | Phạm vi |
| --- | --- | --- | --- |
| Ca thực thi thật đầu-cuối | 4 ca: `cpp_ac` `AC`, `cpp_ce` `CE/COMPILE_ERROR`, `javascript_ac` `AC`, `python_ac` `AC` | 4/4 đạt | 3 runtime thật (`cpp`, `javascript`, `python`), host Windows |
| Runtime/phòng ban đã duyệt | 4 profile phân giải argv (`cpp`, `java`, `javascript`, `python`); 3 runtime chạy thật; 1 runtime compile+run (`cpp`) | 4/4 phân giải, 3/3 chạy đạt | `java` chỉ phân giải argv, `NOT_RUN` thực thi |
| Kiểm soát âm cấu hình | 3 kiểm builder (`ERR_INVALID_FIELD`) + 2 kiểm HTTP (`403 ERR_AUTH_PROFILE_FORBIDDEN`) | 5/5 bị từ chối | Broker thử nghiệm HTTP thật |
| Kết quả hợp lệ + gắn lease | 4/4 `ValidateResult` `OK`; sequence `3 > 1`; leaseToken 64 hex; attemptId 36; recordId 24; generation 1 | 4/4 đạt | `workerbridge` + `contract` |
| Chốt một lần + replay idempotent | 4/4 lần đầu `AppliedResultCount=1`; 4/4 replay `idempotentReplay=true`, bộ đếm vẫn `1` | 4/4 đạt | Broker HTTP thật |
| Từ chối lease sai/hết hạn | sai generation `409 ERR_INVALID_GENERATION`; sai token `409 ERR_LEASE_TOKEN_MISMATCH`; hết hạn heartbeat `ERR_LEASE_EXPIRED` + submit `409 ERR_LEASE_EXPIRED`; delta bộ đếm `0` | 4/4 đạt | Broker HTTP thật, đồng hồ thủ công |
| Sau khi chốt | 4/4 heartbeat `ERR_ATTEMPT_NOT_FOUND`; 4/4 renew `409 ERR_INVALID_WORKER_STATE` | 8/8 đạt | Broker HTTP thật |
| Dọn độc lập | 4/4 workspace đã xóa (0 mục, 0 sót), slot `idle`, `cleanupConfirmed=true`, journal `slot_released` xác nhận, metric `0`, `.pyc`=0 | 4/4 đạt | Hệ thống tệp thật ngoài runner |
| Khóa dọn lỗi | 1 ca `SE/CLEANUP_FAILED`; slot `quarantined` (1), `slot_released=0`, metric `1`, workspace còn; lượt sau bị chặn (`context deadline exceeded`), `slot_allocated` vẫn `1` | 10/10 bất biến đạt | `FaultSandbox` + runner thật |
| Go toolchain | `go vet` exit 0; `go test -race -count=1` 2/2 test top-level pass, 0 fail, 0 skip, 0 data race | PASS | Gói mới `workerbridge` |
| Node audit + test | `passActions=2`, `failActions=0`, `skipActions=0`; `tests/infra/worker-bridge-phase16.test.mjs` 1/1 pass, 0 skip | PASS | Cây sạch `git archive HEAD` |

## 4. Lệnh kiểm thử

- `node infra/release/worker-bridge-phase16-audit.mjs` - sinh lại `infra/release/worker-bridge-phase16-evidence-v1.json`.
- `node --test --test-concurrency=1 tests/infra/worker-bridge-phase16.test.mjs` - 1 test pass, 0 skip.
- `cd workers/go-runner && go vet -tags=audit ./internal/audit/workerbridge/... ./internal/workerbridge/...` - exit 0.
- `cd workers/go-runner && go test -tags=audit -race -count=1 ./internal/audit/workerbridge/...` - 2 test top-level pass, 0 fail, 0 skip, không data race.
- `node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs`; `node infra/scripts/gates/boundaries.mjs`; `node infra/scripts/gates/check-doc-links.mjs docs/worker-bridge-phase16.md` - các cổng cấu trúc và tài liệu đều qua trên cây sạch.

## 5. Ranh giới `NOT_RUN` (không suy rộng)

- **Spring thật:** `NOT_RUN_SPRING_LIVE` (`springReal=false`); broker là bộ điều phối thử nghiệm trong bộ nhớ `workers/go-runner/internal/workerproto/server.go`, không phải Spring/PostgreSQL production, không có bằng chứng endpoint Spring thật.
- **Sandbox Linux cô lập:** `NOT_RUN_EXTERNAL_SANDBOX`; tiến trình chạy trên host Windows cục bộ bằng `g++`/`python`/`node` thật nhưng không có cgroups v2, seccomp, namespace hay no-new-privileges của go-judge; các trường `cpuQuotaMs`, `memoryLimitBytes`, `pidsLimit` là cấu hình chính sách cố định được kiểm và ghi nhận, không phải giới hạn kernel được thực thi.
- **Chứng nhận G6:** `NOT_RUN`.
- **GitHub Actions CI:** `NOT_RUN_CI` - bằng chứng là chạy cục bộ trên cây sạch `git archive HEAD`, chưa phải một lượt CI trên GitHub.
- **Nghiên cứu người dùng:** `NOT_RUN_HUMAN_STUDY`.
- **Thực thi profile Java:** `NOT_RUN` - chỉ phân giải argv đã duyệt; không chạy `javac`/`java` trong bằng chứng này.
- Không dùng cổng `8888`; mọi listener là `127.0.0.1` cổng tạm `0` và đóng bằng `defer`; không đọc/ghi thư mục untracked của tiến trình Spring khác; không tạo tệp `.pyc` (`python -B`, `PYTHONDONTWRITEBYTECODE=1`).

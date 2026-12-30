<!-- layout: historical -->

# Phase 46 — Hợp đồng thông điệp vòng đời worker (`worker-lifecycle-v1`) trên HTTP loopback và tách dữ liệu công khai

Bổ sung mục còn mở cuối cùng của Phase 46 (`Định nghĩa register, heartbeat, claim, renew, cancel và result cùng ngữ nghĩa trạng thái. Tách dữ liệu công khai khỏi phần chỉ worker được đọc.`). Các mục codec `job-v1` và mẫu 3 ngôn ngữ của Phase 46 đã tick từ trước; ghi chú cũ chỉ ra đúng phần còn thiếu là *bộ message register/heartbeat/claim/renew HTTP transport và tách public vs worker-only response*.

Commit này thêm một **package Go hoàn toàn mới** [`workers/go-runner/internal/workerproto/`](../../../workers/go-runner/internal/workerproto) (không sửa `contract.go`, `auth.go`, `wire.go` hay bất kỳ file tracked nào). Package tái dùng trực tiếp `contract.JobEnvelopeV1`, `contract.DecodeAndValidateJob` và `contract.SignServiceToken`/`contract.VerifyServiceToken` từ package `internal/contract` sẵn có.

## Sản phẩm bàn giao

- `protocol.go` — hằng số `schemaVersion = "worker-lifecycle-v1"`, các struct JSON cho 6 nhóm thông điệp (`Register`, `Heartbeat`, `Claim`, `Renew`, `Cancel`, `Result` cả request lẫn response), bảng chuyển trạng thái worker tường minh `TransitionWorkerState(state, event)` trả mã `ERR_INVALID_WORKER_STATE` và giữ nguyên trạng thái khi chuyển trạng thái không hợp lệ (không rơi vào nhánh mặc định).
- `server.go` — bộ điều phối trong bộ nhớ an toàn đa luồng (`sync.Mutex`) với **đồng hồ tiêm `ManualClock`** để kiểm soát hết hạn lease một cách tất định; HTTP handler `http.ServeMux` phục vụ đầy đủ 6 endpoint `POST` và 1 endpoint `GET` công khai. Mỗi server test lắng nghe thật trên **`127.0.0.1` cổng ngẫu nhiên (`0`)** qua `net.Listen("tcp", "127.0.0.1:0")` + `httptest.NewUnstartedServer` (không dùng cổng 8888).
- `views.go` — DTO công khai `PublicJobStatusView` (**compile-time allowlist**: struct chỉ có đúng các trường `schemaVersion`, `jobId`, `recordId`, `mode`, `runtimeId`, `state`, `verdict`, `reasonCode`, `cancelRequested`), kèm hàm bảo vệ runtime `AssertPublicValueHasNoWorkerOnlyFields` kiểm cả **thẻ JSON qua reflection** lẫn **chuỗi byte JSON** đối với danh sách cấm (`leaseToken`, `workerId`, `attemptId`, `generation`, `sequence`, `sandboxWorkdir`, `workerInternalHost`, `rawStderrSnippet`, `rawInfraErrorDetail`, ...).
- `workerproto_test.go` — **8 test top-level** chạy thật với cờ `-race`.
- `infra/release/worker-lifecycle-46-audit.mjs` + `worker-lifecycle-46-evidence-v1.json` — audit chạy `go vet ./internal/workerproto/...` và `go test -race -count=1 -json ./internal/workerproto/...`, trích xuất tên test và số lượt pass/fail/skip (0 biến thời gian chạy lọt vào JSON tất định).
- `tests/infra/worker-lifecycle-protocol-46.test.mjs` — test Node chạy lại audit đầy đủ và so khớp **nguyên byte** JSON bằng chứng đã commit (1 test, 0 skip).

## 1. Sáu nhóm thông điệp và ngữ nghĩa trạng thái được kiểm chứng qua HTTP thật

### Xác thực dịch vụ-tới-dịch vụ và giải mã nghiêm ngặt
- Mọi request tới 6 endpoint worker đều bắt buộc header `Authorization: Bearer <token>`; token là **HMAC-SHA256 ngắn hạn** ký bởi `contract.SignServiceToken`, xác minh qua `contract.VerifyServiceToken` gắn cùng lúc `workerId` trong body, `profile` được phép của token (`profileAllowlist`) và danh sách `hostCertifiedProfiles` của máy chủ.
- Token hợp lệ của `worker-auth-1` nhưng body khai `workerId: "other-worker"` → **HTTP 403** `ERR_AUTH_WORKER_MISMATCH`, không trả một job nào. Token không có profile trong `profileAllowlist` → **HTTP 403** `ERR_AUTH_PROFILE_FORBIDDEN`. Profile có trong token nhưng **không chứng nhận trên host** (`mysql` khi host chỉ chứng nhận `python`) → **HTTP 403** (`ErrAuthProfileNotCertified`). Thiếu token hoặc chữ ký sai → **HTTP 401**.
- Mọi thông điệp có `schemaVersion: "worker-lifecycle-v1"`; `schemaVersion: "worker-lifecycle-v99"` bị từ chối **HTTP 400** `ERR_UNSUPPORTED_VERSION`; thiếu `workerId` bị **HTTP 400** `ERR_MISSING_FIELD`; thêm trường lạ không có trong hợp đồng bị từ chối bởi `DisallowUnknownFields` (**HTTP 400**). Thân yêu cầu giới hạn tối đa 1 MiB (`http.MaxBytesReader`).

### Bảng trạng thái worker (`TransitionWorkerState`)
Các trạng thái: `registered`, `idle`, `claimed`, `running`, `cancelling`, `cancelled` (terminal), `finished` (terminal).
- `register` thành công → `idle` (từ `registered` đi qua `heartbeat` trong bảng chuyển). `heartbeat` khi `idle` giữ `idle`; khi `claimed` chuyển sang `running`.
- `claim` cấp được việc → `claimed` (chuyển hợp lệ từ `registered`/`idle`/`claimed`). `renew` lease giữ trạng thái (`EventLeaseRenewed`).
- `cancel` pha yêu cầu → `cancelling`; `cancel` pha xác nhận → `cancelled` (terminal). `result` được chấp nhận → `finished` (hoặc `idle` cho worker khi đã rảnh hết slot active).
- Test `TestPhase46WorkerStateTransitionTable` kiểm cả 11 cạnh hợp lệ lẫn 9 cạnh bất hợp pháp (ví dụ `idle` → `result_accepted`, `registered` → `lease_renewed`, `cancelling` → `result_accepted`, mọi lệnh rồi trạng thái terminal `cancelled`/`finished`) — tất cả trả `ERR_INVALID_WORKER_STATE` và không đổi trạng thái.

### Chi tiết từng hoạt động qua HTTP thật
1. **`register`** (`POST /worker-lifecycle/v1/register`): nhận `slots` (1–64), `profile`, đăng ký năng lực và trả `heartbeatIntervalMs`, `leaseDurationMs`.
2. **`heartbeat`** (`POST .../heartbeat`): nhận mảng `activeLeases` (`jobId`, `attemptId`, `generation`, `leaseToken`, `sequence`). Kiểm quyền sở hữu lease theo `OwnerWorkerID` — heartbeat của worker này không thể giữ lease của worker khác (sai chủ → `ERR_LEASE_NOT_OWNED`, sai token thuê → `ERR_LEASE_TOKEN_MISMATCH`). Lease còn hiệu lực được gia hạn nhưng **luôn bị giới hạn bởi `deadlineAt`**; mỗi `HeartbeatAckItem` trả `leaseValid` và `cancelRequested` để worker biết lệnh hủy.
3. **`claim`** (`POST .../claim`): chỉ cấp việc khi worker có slot trống (`Slots - activeCount > 0`), đúng `profile` đăng ký và được token cho phép. Sinh `attemptId` UUID v4 và `leaseToken` **64 ký tự hex** từ `crypto/rand`. `job` trả về được kiểm chứng **vượt qua nguyên trạng codec đóng băng `contract.DecodeAndValidateJob`** với mã `OK`. Job có `deadlineAt` đã qua tại thời điểm cấp bị loại, không cấp lease đã hết hạn. Khi không có việc/slot, trả `200` với mảng `jobs` rỗng.
4. **`renew`** (`POST .../renew`): yêu cầu khớp `generation` và `leaseToken` của attempt; lease đã hết hạn (`now >= leaseUntil`) không được gia hạn (`ERR_LEASE_EXPIRED`); `sequence` phải **tăng nghiêm ngặt** so với `LastRenewSeq` — gửi lặp sequence cũ bị **HTTP 409 `ERR_STALE_SEQUENCE`** và không gia hạn thêm. Khi job deadline còn 8 giây trong khi `leaseDuration` là 30 giây, phép đo HTTP thật trả `grantedLeaseMs = 8000` (đúng phần lease còn lại tới deadline).
5. **`cancel` hai pha** (`POST .../cancel`):
   - Pha yêu cầu (`confirm: false`): đặt `cancelRequested = true`, trạng thái attempt `cancel_requested` và public state `"cancelling"`; heartbeat kế tiếp trả `cancelRequested: true` cho worker.
   - Trong khe hở này, nếu worker vội gửi `result` thì bị từ chối **HTTP 409 `ERR_CANCEL_IN_PROGRESS`** (không để kết quả chạy vượt qua lệnh hủy đang chờ).
   - Pha xác nhận (`confirm: true`): chuyển attempt sang `cancelled` terminal, **xóa sạch `verdict`**, giải phóng slot của worker; `PublicJobStatusView` trả `"state":"cancelled"` và **không có trường `verdict`**.
   - Sau khi `cancelled`, mọi `result` đến muộn (kể cả `AC`) bị từ chối **HTTP 409 `ERR_ATTEMPT_CANCELLED`**, `renew` cũng bị `409`, và bộ đếm `AppliedResultCount` giữ **0**. Lệnh `cancel` lặp sau khi đã `cancelled` idempotent trả `200 cancelled`.
6. **`result`** (`POST .../result`):
   - Kiểm `mode` khớp mode của job (sai `mode` bị **HTTP 400 `ErrUnknownMode`** — không gán lỗi giao thức thành verdict bài làm).
   - Kiểm `generation`, `leaseToken`, trạng thái chưa hủy/chưa chốt và lease chưa hết hạn; `sequence` của kết quả không được nhỏ hơn `LastRenewSeq` đã gia hạn.
   - **Idempotent theo khóa**: cùng `idempotencyKey` và cùng nội dung trả lại biên nhận cũ với `idempotentReplay: true` (bộ đếm `AppliedResultCount` không tăng); cùng khóa nhưng đổi verdict (`AC` → `WA`) bị **HTTP 409 `ERR_RESULT_CONFLICT`** và kết quả gốc giữ nguyên.
   - **Đua đồng thời**: 24 goroutine gửi song song kết quả với cùng `idempotencyKey` dưới cờ `-race` → đúng **1** phản hồi không phải replay (`okCount == 1`), 23 replay và `AppliedResultCount() == 1`.
   - **Lỗi hạ tầng không bao giờ thành lỗi học viên**: khi `infraErrorCode != nil` (ví dụ `GOJUDGE_UNAVAILABLE`), dù worker gửi `verdict: "WA"` kèm chuỗi chi tiết lỗi chứa mật khẩu/secret canary, bộ điều phối chuẩn hóa verdict về **`SE`**, `reasonCode` công khai thành **`INFRA_ERROR`**; chi tiết hạ tầng thô chỉ lưu ở trường worker-only (`RawInfraErrorDetail`) và **0 chuỗi canary lọt vào JSON công khai**.
- **`GET /worker-lifecycle/v1/public-jobs/{jobID}`** — endpoint công khai (không cần token worker) chỉ trả `PublicJobStatusView`. Được gọi thật qua HTTP ở cả lúc đang chạy lẫn sau khi kết thúc: JSON trả về **không chứa** khóa `leaseToken`, `workerId`, `attemptId`, `generation`, `sequence`, giá trị lease token thật, đường dẫn thư mục sandbox hay tên máy chủ nội bộ. Test unit cũng kiểm test âm: truyền `WorkerOnlyJobTicket` (chứa `leaseToken`) hoặc `map[string]any{"leaseToken": ...}` vào `AssertPublicValueHasNoWorkerOnlyFields` đều bị chặn báo lỗi.

## Lệnh kiểm thử

- `cd workers/go-runner && go vet ./internal/workerproto/...`
- `cd workers/go-runner && go test -race -count=1 -v ./internal/workerproto/...` — **8 pass / 0 fail / 0 skip**
- `node --test tests/infra/worker-lifecycle-protocol-46.test.mjs` — chạy lại toàn bộ Go test `-race` trên cây sạch và đối chiếu evidence canonical.

## Ranh giới phạm vi (`NOT_RUN` — ghi rõ không suy rộng)

- Bộ điều phối trong `server.go` là mô hình coordinator **giữ trạng thái trong bộ nhớ** (có mutex và clock tiêm) chạy HTTP thật trên loopback `127.0.0.1:0` — phục vụ kiểm chứng hợp đồng thông điệp, ngữ nghĩa trạng thái và phân tách DTO. Nó **không phải** dịch vụ Spring lưu PostgreSQL production.
- Dịch vụ Spring thư mục máy chủ Spring (apps/server) **không bị chạm và không chạy** (`NOT_RUN` — mục tiêu untracked của phiên khác). Khi Spring thật triển khai 6 endpoint tương ứng trên schema bền vững, cần đối chiếu lại từng mã lỗi và hợp đồng này ở Phase 15/16.
- Transport mTLS: `NOT_RUN` — bài kiểm chạy HTTP trên loopback có xác thực bằng **HMAC-signed service token** đúng phương án thay thế được `plan.md` cho phép.
- Phạm vi client kiểm thử ở đây là Go HTTP client trên loopback; bộ codec 3 ngôn ngữ (Kotlin, Python, Go) của phong bì job/result đã có bằng chứng riêng ở các mục đã tick trước đó của Phase 46.

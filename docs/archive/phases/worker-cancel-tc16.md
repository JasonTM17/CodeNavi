<!-- layout: historical -->

# Kiểm chứng độc lập Phase 16 / TC-16 (hủy giữa chạy, slot và kết quả muộn)

Tài liệu này ghi nhận phạm vi kiểm chứng **độc lập với Spring** trên cây mã nguồn sạch lấy từ `git archive` của commit `a3df1de0bd38cdc0e846a0830d3a237ee36a6ab3`, chỉ thêm bốn tệp mới trong danh sách cho phép:

- `infra/release/worker-cancel-audit.mjs` — hàm thuần, mô hình bộ điều phối thử, và các runner kiểm chứng; **không spawn tiến trình khi import**, không đọc thư mục `.git` hay thư mục kế hoạch.
- `tests/infra/worker-cancel-tc16.test.mjs` — bộ kiểm mặc định, **0 bỏ qua**, chạy dưới 120 giây, không cần Docker.
- `tests/infra/worker-cancel-tc16-docker.test.mjs` — bộ kiểm opt-in chỉ chạy khi đặt `CODENAVI_TC16_DOCKER=1` (khi cờ bằng 1 thì **0 bỏ qua**).
- `docs/archive/phases/worker-cancel-tc16.md` — tài liệu này.

## 1. Quy tắc nhãn bằng chứng: không trộn mô hình với hệ thật

| Nhãn / nguồn | Bản chất thật sự chạy | Được phép kết luận | Không được kết luận |
|---|---|---|---|
| `SimulatedOrchestrator` (`model: "simulated-orchestrator"`) | Mô hình trong bộ nhớ tại `infra/release/worker-cancel-audit.mjs`: vòng đờ trạng thái đơn điệu, lease theo `jobId` + `attemptId` + `generation` + `leaseToken` + `sequence`, quản lý slot `FREE`/`OCCUPIED`/`AWAITING_CLEANUP`/`QUARANTINED` | Luật hủy hấp thụ, bỏ qua kết quả muộn, chặn tái dùng slot bẩn, cách ly generation và bất biến số lượng dưới tải mô hình | **Không phải Spring thật** (`springReal: false`); không chứng minh SQL transaction hay `FOR UPDATE SKIP LOCKED` của Spring |
| Go thật (`go test -json`, overlay probe) | Toolchain Go 1.26 trên máy Windows, module `workers/go-runner` trong `workers/go-runner/go.mod`; chạy thật `Scheduler`, `AttemptRunner`, `LocalSandbox` và tiến trình con Node thật | Hành vi slot/drain/cancel/quarantine/cleanup của thành phần Go hiện có và tương thích codec `contract-codec` | Không phải daemon runner đầy đủ; `LocalSandbox` tự ghi rõ **không phải sandbox bảo mật** cho mã học viên |
| Python thật (mặc định không Docker) | `WorkerServer` HTTP thật trên `127.0.0.1` cổng ngẫu nhiên (không dùng cổng 8888), `execute_job`, `_timed_slot`, bộ so sánh thật; **chỉ** lớp container (`Slot`) và hai hàm I/O DB của driver được thay bằng test double | Giao thức HTTP `/v1/cancel` + `/v1/execute`, tombstone, hủy hấp thụ, thứ tự ack 202 / cleanup / phản hồi 200, cách ly job sống sót trong tầng transport + executor | Chưa chứng minh container DB thật ở mục này (đã chứng minh riêng ở mục Docker opt-in bên dưới) |
| Docker thật opt-in (`CODENAVI_TC16_DOCKER=1`) | `WorkerServer`, `Slot`, driver PostgreSQL/MySQL, container thật, `execute_job` và bộ so sánh **đều thật**, không test double; image khóa digest | Hủy truy vấn đang chạy trên PostgreSQL 17 và MySQL 8.4, dọn container và thư mục slot trước khi trả phản hồi cuối, 0 container sót lại, control sau hủy chạy `AC` | Windows Docker dùng TCP loopback (`--publish 127.0.0.1`), **không phải** mô hình Linux unix socket + socket proxy sản xuất (`productionIsolationEvidence: false`) |
| Chạy cục bộ trên host Windows (`productionIsolationEvidence: false`) | `g++` biên dịch/chạy C++ trực tiếp trên host; `createPatternExecutor` qua cổng local JS; `simulateArchitecture` trong tiến trình | Đối chiếu logic engine / oracle mức smoke hoặc bộ golden có sẵn | Không phải go-judge, không phải cô lập Linux, không chứng nhận G4/G6 sản xuất |

Ràng buộc của kế hoạch Phase 16 được giữ nguyên: *chưa có Linux phù hợp thì chặn chứng nhận, không chuyển sang chạy mã trên host*. Vì vậy mọi mục liên quan cô lập Linux và chứng nhận toàn bộ đều ở trạng thái `NOT_RUN_EXTERNAL_SANDBOX` hoặc `NOT_RUN`, không suy diễn từ kết quả host Windows.

## 2. Cách chạy lại trên cây sạch

Điều kiện đầu vào trên máy kiểm chứng:

1. Tạo cây sạch từ `git archive` của commit đã chốt vào thư mục tạm ngoài repo chính, liên kết `node_modules` bằng junction/symlink tới `node_modules` sẵn có (không cài đặt lại gói).
2. Cung cấp interpreter Python có sẵn `sqlglot` và `psycopg` qua biến môi trường `CODENAVI_SQL_PYTHON` trỏ tới interpreter của môi trường ảo SQL worker (ví dụ trỏ tới tệp thực thi Python trong môi trường ảo sẵn có của máy; tuyệt đối không chạy venv Python trên mã nguồn SQL của repo chính nếu không có cờ chặn bytecode). Bộ kiểm luôn truyền `-B` và `PYTHONDONTWRITEBYTECODE=1`, đồng thởi dọn mọi `.pyc` mới phát sinh dưới thư mục SQL của cây kiểm chứng (kể cả từ tiến trình con parser chính sách) và kiểm tra số `.pyc` mới còn lại bằng 0.
3. Xóa biến môi trường `NODE_TEST_CONTEXT` trước khi gọi `node --test` để tránh xung đột runner lồng nhau (các runner con trong `infra/release/worker-cancel-audit.mjs` cũng tự xóa biến này).
4. Lệnh chạy từ thư mục gốc cây sạch (đã sao chép 4 tệp mới vào):

```text
node --test tests/infra/worker-cancel-tc16.test.mjs
CODENAVI_TC16_DOCKER=1 node --test tests/infra/worker-cancel-tc16-docker.test.mjs
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/worker-cancel-tc16.md
```

Với committer ngoài (không chạy trong `node --test` con): nên dùng `timeoutMs` tối thiểu **300000** (300 giây) cho mỗi lệnh `go test` / `go vet` để chịu được biên dịch lạnh khi cache build Go chưa ấm. Bộ kiểm Go bên trong đã đặt timeout riêng 180 giây cho `go vet` và 240 giây cho `go test -count=1 -json ./...`, cache mặc định nằm ngoài cây mã nguồn tại thư mục tạm `codenavi-tc16-gocache`.

Quy ước an toàn môi trường dùng chung:

- Không dịch vụ nào bind cổng 8888; `WorkerServer` luôn bind `127.0.0.1` cổng 0.
- Probe Docker chỉ tạo tối đa 2 container slot đồng thởi theo cấu hình server; thực tế các kịch bản chạy tuần tự nên đỉnh đo được là **1** container sở hữu chạy cùng lúc (không vượt ngưỡng 2).
- Container slot của SQL worker được nhận diện bằng nhãn `io.codenavi.managed=sql-slot` và nhãn phụ `io.codenavi.slot` khớp tên thư mục slot trong thư mục gốc riêng của lượt probe. Lệnh dọn phòng vệ trong `finally` chỉ nhắm vào các ID có đủ nhãn sở hữu này. Trên daemon Docker dùng chung có thể có tiến trình kiểm chứng khác tạo/xóa container không thuộc nhãn quản lý này đồng thởi; bộ probe vì thế ghi nhận riêng số container ngoài danh sách được thêm vào từ bên ngoài và chỉ kiểm rằng nhóm container bảo vệ (`autonova-*`, `codenavi-restore-*`, `ecommerce_car-*`, `nexachat-*`) vẫn hiện diện và không bị đụng vào.

## 3. Kết quả kiểm chứng trên cây sạch

Các số liệu dưới đây thu được trên cây `git archive` của commit `a3df1de0bd38cdc0e846a0830d3a237ee36a6ab3` (không có `.git`, không có môi trường ảo Python bên trong cây) sau khi chép đúng 4 tệp mới:

| Lệnh / phạm vi | Kết quả | Thởi gian | Số bỏ qua |
|---|---|---|---|
| `node --test tests/infra/worker-cancel-tc16.test.mjs` | exit 0, 11/11 test pass, 0 fail | khoảng 27 giây (toàn bộ) | 0 |
| `CODENAVI_TC16_DOCKER=1 node --test tests/infra/worker-cancel-tc16-docker.test.mjs` | exit 0, 1/1 test pass, 0 fail | khoảng 35–65 giây tùy cache ảnh và tải máy | 0 |
| `node --test tests/infra/folder-layout.test.mjs` | 13/13 pass, exit 0 | vài giây | 0 |
| `node infra/scripts/gates/boundaries.mjs` | exit 0 | vài giây | — |
| `node infra/scripts/gates/check-doc-links.mjs docs/worker-cancel-tc16.md` | exit 0, mọi đường dẫn current-layout tồn tại | vài giây | — |

Số liệu thành phần đã đo trực tiếp (chi tiết JSON nằm trong báo cáo kiểm chứng đi kèm phiên làm việc, không nằm trong bộ kiểm mặc định):

### 3.1 Go worker (chạy thật trên cây sạch)

- `go vet ./...`: exit 0. `go test -count=1 -json ./...`: exit 0, 43 test action `pass` (gồm subtest), trong đó 28 test mức cao nhất pass, **0 fail, 0 skip** ở mức test. Riêng package `cmd/contract-codec` có action `skip` ở mức package vì `[no test files]` (không có hàm test nào bị skip). `go test -race -count=1 ./internal/runner ./internal/recovery ./internal/sandbox` cũng đã chạy đạt trên cây sạch.
- Bộ kiểm kiểm tra sự hiện diện thực sự của `action: "pass"` trong luồng JSON cho các tên test cụ thể: `TestTC47LeaseLossCancelsWithCauseAndEmitsOnce`, `TestTC47SlotLimitTwoCancelWaiting`, `TestTC48CleanupFaultQuarantineNeverReusedAndIsolation`, `TestTC51ThreeStopPointsAndLateReplay`, `TestTC51StaleResultReplayAfterWorkerBSettled`, `TestTC51SigkillAfterClaim`, `TestTC51NetworkDropDuringResultPost`, `TestWeightedSemaphoreCancellationWhileBlocked`, v.v.
- `CN_TC51_STATS_JSON`: 13 kịch bản của bộ khôi phục đều có `lostJobs = 0`, `duplicateSettles = 0` (mô hình đồng hồ ảo + `FakeOrchestrator` trong tiến trình, không có TCP thật).
- `contract-codec` biên dịch thật và so với reference JS tại `tests/contracts/job-v1-reference.mjs`: **23/23** ca khớp cả quyết định lẫn mã kết quả, bao gồm fixture chuẩn và ca biên tự tạo: thiếu `leaseToken`, sai `schemaVersion`, `priority` cũ `-20` hoặc `0` (bị từ chối vì `job-v1` chỉ nhận `1, 5, 10, 50`), `limits.network: "host"`, runtime `c` không có trong enum.

### 3.2 Probe overlay Go ngoài cây (không ghi tệp vào `workers/`)

Dùng `go test -overlay` ánh xạ một tệp `_test.go` ảo vào package `internal/sandbox` từ tệp nguồn trong thư mục tạm; `AttemptRunner`, `Scheduler` và tiến trình con Node chạy thật. Vì `AttemptRunner` tự tạo thư mục làm việc rỗng và `AttemptSpec` không có trường mã nguồn, probe phải ghi kịch bản `main.js` vào workspace ngay trong hook `Create` của lớp `Sandbox` bọc ngoài `LocalSandbox` (thay đổi duy nhất ở tầng test để có mã chạy; logic chạy tiến trình, deadline, hủy context, dọn thư mục và slot giữ nguyên thật). Kết quả:

| Ca probe | Kết quả quan sát |
|---|---|
| Job Node thuần chạy `19+23` (`javascript`) | exit 0, stdout `42`, verdict `AC`; `inUseAtCleanup = 1` (slot vẫn giữ trong lúc dọn), sau dọn `inUse = 0`, thư mục làm việc đã bị xóa; argv truyền vào `Run` khớp `BuildArgv("javascript", PhaseRun)` |
| Stdout sai (`WRONG_ANSWER`) nhưng exit 0 | `AttemptRunner` trả verdict **`AC`** (`reasonCode` `ALL_TESTS_MATCH`) vì chưa có checker/đối chiếu stdout — **spec gap** |
| Hủy giữa chạy job A (vòng lặp timer 8s) khi job B cũng đang chạy (2 slot) | Trước hủy `InUse() = 2`. Hủy context A: `cancelToReturnMs` khoảng 6–7 ms, trả `verdict = SE` và `infraErrorCode = GOJUDGE_UNAVAILABLE` (**spec gap** ánh xạ hủy ngường dùng). `CleanupConfirmed = true`, `SlotReleased = true`, thư mục workspace đã xóa; slot được giữ tới khi cleanup xong. Job B sống sót: `AC`, stdout `B_SURVIVED`. Sau cả hai `InUse() = 0`, `Quarantined() = 0` |
| Cleanup thất bại có kiểm soát (job C ghi tệp vào workspace, hook cleanup báo lỗi) | `SlotQuarantined = true`, `SlotReleased = false`, `infraErrorCode = CLEANUP_FAILED`, `sched.Quarantined() = 1`, biến đếm `codenavi_judge_cleanup_unconfirmed` tăng lên 1. Job D chạy tiếp ngay sau đó đạt `AC` trong workspace khác, slot cách ly không bị cấp lại |
| `Scheduler.Submit` + `Handle.Cancel()` khi job đang chạy | Gọi `Cancel()`, đợi cleanup đang chạy thì `InUse()` vẫn bằng **2** (slot chưa bị nhả sớm). Sau khi cleanup kết thúc: `Handle.Wait` trả `ErrJobCanceled`, job kia hoàn thành bình thường, `InUse() = 0`, slot trống = 2 |
| Gọi `sysdesign_sim` qua `BuildArgv` và `AttemptRunner.RunAttempt` | Cả hai đều từ chối bằng `ErrUnknownRuntime` (`runtimeId has no approved profile`) **trước khi xin slot** (`InUse()` sau gọi = 0). Phản chiếu `AttemptSpec` xác nhận không có trường `Mode` và `Source` |

### 3.3 Python SQL: protocol, HTTP cancel và Docker thật

Trên `workers/sql/src/codenavi_sql` (`PYTHONPATH` trỏ vào đây):

- Chính sách SQL (`execution/policy.py`): `SELECT` hợp lệ nhận cho cả `postgresql` và `mysql`; `IFNULL` nhận ở MySQL nhưng bị từ chối ở PostgreSQL bằng `SQL_FUNCTION_DIALECT_UNSUPPORTED` (`RE`); `pg_sleep(5)` bị chặn bằng `SQL_AST_NODE_NOT_ALLOWED` (`RE`); nhiều câu lệnh bị chặn bằng `SQL_SINGLE_STATEMENT_REQUIRED`; `DELETE` bị chặn bằng `SQL_POLICY_VIOLATION`. Trần hợp đồng giữ nguyên `Limits()` mặc định (`parse_ms: 1000`, deadline tiến trình con parser 3 giây trên Windows); vì máy kiểm chứng chạy đồng thởi nhiều tiến trình build/chấm bên ngoài nên probe chỉ thử lại tối đa 2 lần riêng mã lỗi khởi động con `SQL_PARSER_TIMEOUT` (ghi nhận `attempts` và `transientParserTimeouts` trong kết quả, không thử lại bất kỳ mã từ chối chính sách AST nào). Do `pg_sleep` bị chính sách chặn, probe Docker dùng truy vấn cross-join băm tổng hợp trên bảng 500 dòng hợp lệ theo chính sách (`query_ms: 2000`, nằm trong trần `Limits.parse`) để tạo truy vấn chậm thật.
- Danh tính lease `identity` (`contracts/protocol.py`): bắt buộc `recordId`, `domainId`, `attemptId`, `generation` (kiểu số nguyên, không nhận boolean), `leaseToken` (độ dài tối thiểu) và `sequence`. Thiếu `leaseToken`, token quá ngắn, `generation: true`, thiếu `attemptId` hoặc **thêm `jobId` vào `identity`** đều bị từ chối bằng `INVALID_CONTRACT`.
- Giao thức `protocol-v1` (`CONTRACT_VERSION = 1`): từ chối `contractVersion = 2` bằng `UNSUPPORTED_CONTRACT_VERSION`, từ chối payload job có trường `verdict` giả mạo bằng `INVALID_CONTRACT`, **chấp nhận `purpose: "validate"`** (trong khi `job-v1` chỉ nhận `run` và `submit`). Round-trip giữ nguyên `leaseToken`, `attemptId`, `generation`.
- Pre-cancel thật qua `execute_job` với event cancel đã bật trước: trả `lifecycle: "canceled"`, `verdict: "SE"`, `reasonCode: "CANCELED"`, `completedDatasets: 0`, `sequence` tăng đúng 1, `leaseToken` giữ nguyên, kết quả vượt qua `validate_identity`.
- HTTP cancel thật (server thật + `execute_job` thật + `_timed_slot` thật + comparator thật, chỉ double lớp `Slot` và hàm I/O DB của driver): dùng lịch chạy có điểm chặn tất định (cổng cleanup chỉ mở sau khi client nhận ack 202 và job J2 chạy xong) đã chứng minh:
  - `/v1/cancel` trả **202 `{"cancelRequested": true}`** và hoàn tất trước khi cleanup của J1 kết thúc (đúng ngữ nghĩa ack bất đồng bộ; cleanup bắt đầu ngay khi cờ cancel được đặt nên thởi điểm bắt đầu cleanup có thể trước hoặc sau lúc client đọc xong HTTP 202).
  - Trong lúc cleanup của J1 vẫn đang bị giữ, job J2 (lease khác, `generation`/`leaseToken` riêng) chạy trên năng lực slot thứ hai của server và hoàn thành **`AC` `ACCEPTED`** với `sequence` tăng 1 và `leaseToken` khớp lease của J2.
  - Phản hồi `/v1/execute` của J1 trả **200** với `lifecycle: "canceled"`, `verdict: "SE"`, `reasonCode: "CANCELED"` **chỉ sau khi cleanup hoàn tất**; `active` map của server rỗng và semaphore năng lực được nhả đủ.
  - Cancel trước khi execute (tombstone) tạo **0** slot container mới và trả kết quả `canceled`/`CANCELED`; cùng `attemptId` nhưng `generation` tăng lên 2 thì không bị tombstone chặn và chạy đạt `AC`.
- Bốn tệp unit Python không Docker (`test_policy.py`, `test_contract_transport.py`, `test_comparator.py`, `test_slots.py` trong `tests/sql`): **74 test chạy, 0 fail, 0 error, 0 skip**. (Riêng `test_sql_defect_regressions.py` khi chạy riêng có 8 test với 3 bỏ qua do cần điều kiện riêng, nên không đưa vào bộ kiểm mặc định yêu cầu 0 skip.)

Kết quả Docker thật opt-in (chạy qua `tests/infra/worker-cancel-tc16-docker.test.mjs` với `CODENAVI_TC16_DOCKER=1`):

| Chỉ tiêu | PostgreSQL | MySQL |
|---|---|---|
| Image dùng (khóa digest sha256) | `postgres` (nhãn cục bộ `postgres:17`) | `mysql` (nhãn cục bộ `mysql:8.4` / repo `mysql` theo digest) |
| Phiên bản server đo được ở control | 17.12 | 8.4.13 |
| `preflight` image | `available: true` | `available: true` |
| `/v1/cancel` giữa truy vấn đang chạy | HTTP 202, `{"cancelRequested": true}` | HTTP 202, `{"cancelRequested": true}` |
| `/v1/execute` sau hủy | HTTP 200, `lifecycle: "canceled"`, `verdict: "SE"`, `reasonCode: "CANCELED"`, có `timingMs.cleanup` | HTTP 200, `lifecycle: "canceled"`, `verdict: "SE"`, `reasonCode: "CANCELED"`, có `timingMs.cleanup` |
| Container còn lại khi phản hồi hủy về / sau toàn bộ lượt | 0 / 0 (baseline trước = 0, sau = 0) | 0 / 0 |
| Thư mục slot còn sót | 0 | 0 |
| Control mới sau hủy | `AC` `ACCEPTED`, `passed == total == 1` | `AC` `ACCEPTED`, `passed == total == 1` |

`fallbackCleanupNeeded` bằng 0 (không phải nhờ hàm dọn dự phòng `docker rm --force` của probe mà worker tự dọn sạch), tổng số ID container sở hữu đã quan sát là 4 ID khác nhau (1 slot hủy + 1 slot control trên mỗi dialect), đỉnh container sở hữu chạy đồng thởi đo được là 1 (không quá 2), container của baseline không đổi trước/sau, và không container bảo vệ nào biến mất.

### 3.4 Ma trận bốn bộ chấm ở phạm vi local (không phải cô lập Linux)

| Bộ chấm | Cách chạy local thực tế | Kết quả local | Trạng thái trong Go runner |
|---|---|---|---|
| Algorithm (C++) | Biên dịch bằng `g++ -std=c++17 -O2` và chạy tiến trình host trực tiếp trên thư mục tạm (không qua Go runner) | Bản tham chiếu `19+23` ra `42` -> `AC`; biến thể sai `a-b` ra `-4` -> `WA`; vòng lặp vô hạn bị timeout giết tiến trình sau khoảng 700 ms | Chỉ có chạy tiến trình mức `AttemptRunner`/`LocalSandbox`; chưa có bộ biên dịch, harness mode hay checker trong Go |
| Patterns | `createPatternExecutor({ allowLocalCert: true })` từ `packages/judge-patterns/src/executor.ts` với cổng local JS và bài `01-factory-method-logistics` tại `content/problems/design-patterns/01-factory-method-logistics/problem.json` | Reference `AC` (`ALL_PATTERN_CHECKS_PASSED`, 7/7), starter `WA` (`MISSING_REQUIRED_DECLARATION`), mutant đầu tiên `WA` (`ANTI_PATTERN_TYPE_SWITCH_DETECTED`) | Chưa có phân tích cấu trúc, sinh driver hay pha A/B/C trong Go (chỉ có nhãn mode ở bộ lập lịch) |
| System Design simulator | `simulateArchitecture` từ `packages/judge-sysdesign/src/index.ts` đối chiếu `tests/sysdesign/golden-vectors.json` | Khớp **40/40** digest/verdict/stars/cost/SLO trên 20 vector × (reference + starter) | Chưa có port Go; `BuildArgv` từ chối `sysdesign_sim` bằng `ErrUnknownRuntime` |
| Python SQL | Chính sách AST + giao thức + `execute_job`/comparator ở mặc định; container PostgreSQL/MySQL thật ở bộ opt-in | Bộ mặc định 0 container: chính sách và hủy/cô lập tombstone đạt như bảng trên; 74 unit test pass. Opt-in Docker: hủy và control thật trên PG 17.12 / MySQL 8.4.13 đạt | Python giữ nguyên `workers/sql/src/codenavi_sql` theo đúng định hướng tái sử dụng |

Mọi dòng trong ma trận này đều mang `productionIsolationEvidence: false`, `linuxIsolatedVerification: "NOT_RUN_EXTERNAL_SANDBOX"`, `externalTcpWorkerLoss: "NOT_RUN"`.

### 3.5 Hồ sơ 52 trên bộ điều phối thử độc lập

- `infra/release/key-set-parity.mjs` sinh đúng **272** key từ manifest nội dung: `algorithms` 128, `sql` 64, `systemDesign` 20, `designPatterns` 60; so khớp symmetric-difference sạch với chính nó.
- Phép thử đổi tráo ID một-đổi-một (giữ nguyên số lượng 272 bằng cách thay một key bằng key giả có cùng số phần tử) được phát hiện: `missingCount = 1`, `unexpectedCount = 1`, `ok = false`. Điều này bảo vệ chống lại kiểu gian lận chỉ đếm tổng số lượng.
- Trên `SimulatedOrchestrator` (nhãn `model-only-profile`, attestation mô hình), lấy mẫu 6 key đầu × 3 loại ca (`positive`, `negative`, `leak-guard`) = 18 slot ca:
  - Lượt sạch: `evaluateCertificationParity` đạt `ok: true`, 6/6 key chứng nhận, 18/18 slot.
  - Lượt hủy slot 0 giữa chạy rồi worker gửi kết quả muộn: orchestrator bỏ qua kết quả muộn bằng `LATE_RESULT_IGNORED` (0 receipt, 0 điểm), parity **thất bại đúng như kỳ vọng** vì slot đầu tiên thiếu bằng chứng (`no-record`). Tức là một slot bị hủy sạch tạo ra lỗ hổng chứng nhận hợp lý chứ không bị lấp bằng kết quả muộn.
  - Lượt tiêm bản ghi `verdict: "SE"` kèm `infraErrorCode` `SANDBOX_TIMEOUT`: parity từ chối chứng nhận (`ok: false`).
- Bộ kiểm Node sẵn có chạy lại trên cây sạch đều đạt 0 skip: `tests/infra/judge-key-parity-tc52.test.mjs` (7/7), `tests/infra/isolation-profiles-tc45.test.mjs` (8/8), `tests/contracts/job-v1-contract.test.mjs` (8/8).
- **Giới hạn tường minh:** `full272ExecutionCertified = false` và `full272Scope = "NOT_RUN_EXTERNAL_SANDBOX"`. Bản ghi trong `SimulatedOrchestrator` là phiếu định tuyến mô hình chứ không phải kết quả chấm thật 272 key; chứng nhận đầy đủ 272 key trên worker và sandbox thật thuộc G6/Hồ sơ 52 đầy đủ và vẫn chưa chạy. Việc chuyển ca ghép với **Spring thật** cho bên 06 cũng là **`NOT_RUN`**.

## 4. Các khoảng trống hợp đồng và spec gap phát hiện được (specGaps)

1. **Go thiếu lớp daemon và transport thật:** trong `workers/go-runner` hiện chỉ có entrypoint `workers/go-runner/cmd/contract-codec`; chưa có thư mục `cmd/runner` (đăng ký, nạp cấu hình, drain, shutdown) và chưa có `internal/transport` thật (client claim/heartbeat/result/cancel). Các mô hình transport trong `workers/go-runner/internal/recovery` phục vụ mô phỏng lỗi trong tiến trình (TCP fault mô phỏng, đồng hồ ảo), không phải server HTTP/RPC nối tới Spring. Do đó chuỗi `profile được duyệt -> lease -> execute -> report -> cleanup ack` chưa tồn tại thành một vòng chạy daemon liền mạch.
2. **`AttemptSpec` và `AttemptRunner` chưa nối trực tiếp `JobEnvelopeV1` và thiếu harness chấm:**
   - `AttemptSpec` không có `Mode` và không có `Source` (đã kiểm bằng reflection). `WorkspaceManager.Create` chỉ tạo thư mục rỗng; `LocalSandbox` chỉ chạy lệnh cố định qua `CommandFn` và bản thân mã nguồn tại `workers/go-runner/internal/sandbox/sandbox.go` ghi rõ không phải sandbox bảo mật.
   - Khi caller bỏ trống `JobID`, `LeaseToken`, `RecordID`, `AttemptRunner` tự điền giá trị mặc định cứng thay vì từ chối hợp đồng thiếu trường (chỉ `AttemptID` có kiểm tra an toàn đường dẫn trước khi xin slot).
   - Exit 0 với stdout sai trả `AC` vì không có checker; lỗi chạy không phải timeout (bao gồm cả **context bị hủy** `context.Canceled`) rơi vào nhánh `runErr != nil` nên trả `SE` + `GOJUDGE_UNAVAILABLE` — gộp hủy chủ động vào mã lỗi hạ tầng của sandbox. Timeout thì trả `SE` + `SANDBOX_TIMEOUT`. Trong khi đó `Handle.Wait` của `Scheduler` lại trả `runner.ErrJobCanceled` cho caller hủy qua handle; hai đường API trả biểu diễn hủy khác nhau.
   - `approvedProfiles` chưa có `sysdesign_sim` (bị chặn sớm bằng `ErrUnknownRuntime`, tốt cho fail-closed nhưng chưa đáp ứng mục tiêu runner cho System Design simulator).
3. **Bộ điều phối giả trong `internal/recovery` chưa có trạng thái hủy:** `FakeOrchestrator` quản lý vòng đờ claim/lease/generation/requeue/reaper với trạng thái `queued`, `running`, `settled`, chưa có trạng thái `cancelled` hay endpoint hủy phía điều phối. Vì vậy `TC-16` ở tầng orchestrator CANCELLED hấp thụ được kiểm chứng bằng mô hình độc lập `SimulatedOrchestrator` và cơ chế thật của `Scheduler`/`AttemptRunner`/`WorkerServer`, chứ chưa có trên `FakeOrchestrator` của Go lẫn Spring thật.
4. **Khác biệt hợp đồng Python `protocol-v1` so với `job-v1` (Phase 09/46):**
   - Envelope Python dùng `contractVersion: 1`, lồng các trường lease trong đối tượng `identity` (gồm `domainId`, cấm `jobId`); `job-v1` dùng `schemaVersion: "job-v1"` và các trường lease đặt phẳng ở mức ngoài cùng kèm `jobId` bắt buộc (xem `packages/contracts/judging/job-v1.schema.json`).
   - `purpose` của Python có thêm `validate`, còn `job-v1` chỉ có `["run", "submit"]`.
   - Kết quả Python dùng `contractVersion: 1`, `identity` lồng nhau, thêm `lifecycle` (`finished`/`canceled`) và `timingMs` phẳng gồm 6 pha (`parse`, `prepare`, `query`, `compare`, `cleanup`, `total`), không có `schemaVersion: "job-v1"`, `jobId` phẳng hay khóa `infraErrorCode` bắt buộc (khi hủy chỉ có `reasonCode: "CANCELED"` với `verdict: "SE"`). Do đó cả hai mẫu kết quả Python đo được đều **không** qua được validator `ResultEnvelopeV1` (`validateResultEnvelope` trả `false` — đã assert trực tiếp trong bộ kiểm).
   - Điều này nằm trong phương án *giữ adapter giao thức Python hiện hữu khi chuyển dần* của kế hoạch, nhưng adapter chuyển đổi hai chiều (map `JobEnvelopeV1` <-> `protocol-v1` và map kết quả Python <-> `ResultEnvelopeV1` kèm quy ước `verdict`/`reasonCode`/`infraErrorCode` cho trạng thái hủy) vẫn cần được hiện thực và kiểm chứng trước khi nối Spring thật. Ngoài ra trong `job-v1` enum `infraErrorCode` không có giá trị `CANCELED`, nên quy ước biểu diễn hủy ở tầng hợp đồng mới cần được chốt thống nhất.
5. **Admission gate kiểm hồ sơ là hàm thuần trên dữ liệu khai báo:** `admitJobEnvelope` (kết hợp `infra/release/profile-attestation.mjs`) kiểm `job-v1` schema, cặp `mode`/`runtimeId` (`assertModeRuntimePair`), quyền của profile (`modes`, `runtimes`), trần giới hạn (`assertJobLimitsWithinProfile` từ chối `wallMs` vượt trần và `network != "none"`, không âm thầm clamp) và bản ghi attestation host (`attestHostForProfile`: hạn TTL tối đa 15 phút, digest image dạng `sha256:...`, `isolationClass`, seccomp/cgroups v2/no-new-privileges/deny docker socket,...). Tuy nhiên `attestHostForProfile` chỉ đối chiếu các trường của đối tượng `host` được truyền vào — một bản attestation giả lập đầy đủ trường vẫn qua hàm này trên máy Windows. Bằng chứng attestation host Linux thật chưa có (`NOT_RUN_EXTERNAL_SANDBOX`).
6. **Các mục `NOT_RUN` và ranh giới double còn lại:**
   - Cô lập Linux thật (go-judge qua `--network none`, seccomp, cgroup v2, rootfs chỉ đọc, unix socket cho SQL) và đối chiếu 4 bộ chấm trên Linux cô lập: **`NOT_RUN_EXTERNAL_SANDBOX`**.
   - Worker thật mất kết nối TCP ngoài tiến trình (kill -9 tiến trình worker thật giữa claim và result qua mạng thật): **`NOT_RUN`** (mới chỉ có mô hình đồng hồ ảo TC-51 và fault transport mô phỏng).
   - Spring thật (hàng đợi PostgreSQL 17 HA `judging.tasks`, transaction, lease fencing, điểm số thật, ca ghép chuyển ca cho Phase 06): **`NOT_RUN`**. Mọi kết quả từ `SimulatedOrchestrator` đều không thay thế Spring.
   - Chứng nhận G4/G6 đầy đủ (32 bài Algorithm × 4 ngôn ngữ / 128 cặp, 15 bài Patterns × 4 runtime, 32 bài SQL × 2 dialect, 20 bài SysDesign, trọn bộ 272 key Hồ sơ 52 với attestation thật): **`NOT_RUN`** / **`NOT_RUN_EXTERNAL_SANDBOX`**.
   - Trong bộ kiểm HTTP Python mặc định: lớp `Slot` và hai hàm I/O DB của driver được thay bằng test double để kiểm soát điểm dừng đồng bộ tất định; cleanup, pha timing, chính sách hủy, so sánh kết quả và HTTP server là code thật. Trong bộ Docker opt-in thì không dùng test double nào.

## 5. Đề xuất trạng thái 7 mục checklist Phase 16

Danh sách đầy đủ kèm tiền tố duy nhất và chuỗi `Ghi chú phạm vi:` được trình bày trong báo cáo bàn giao của phiên kiểm chứng này. Tóm tắt nguyên tắc: chỉ mục TC-16 thuần (`TC-16 · Hủy giữa chạy rồi gửi kết quả muộn`) được đề xuất đánh dấu đạt **trong phạm vi mô hình `simulated-orchestrator` và cơ chế Go/Python đã nêu**; 6 mục còn lại giữ mở vì còn thiếu daemon/transport Go, harness ba bộ chấm trong Go, chứng nhận 32×2 SQL, cô lập Linux (`NOT_RUN_EXTERNAL_SANDBOX`), G6/Hồ sơ 52 đầy đủ (`NOT_RUN`) và ghép Spring thật cho 06 (`NOT_RUN`).

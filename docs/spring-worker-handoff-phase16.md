# Phase 16 — Lát cắt bàn giao worker Spring thật trên PostgreSQL 17

Trạng thái: **lát cắt giao thức worker của Phase 16 đã `PASS` trên Spring Boot thật + PostgreSQL 17 thật** (HTTP thật qua cổng loopback ngẫu nhiên và MockMvc + Testcontainers); **mục cuối Phase 16 (Hồ sơ 52 đủ 272 khóa trên Spring sống + nghiệm thu ghép Phase 06) vẫn mở** (`completionOK: false`, `phase16LastItemComplete: false`). Các nhãn `NOT_IMPLEMENTED`/`NOT_RUN` bên dưới không bị gỡ.

## 1. Phạm vi đã làm trong lát cắt này

Không thêm migration (giữ nguyên 13 migration `V0001..V0013` và bằng chứng Phase 10/47 đã có). Mở rộng giao thức nội bộ `/internal/judging/*`:

| Hạng mục | Thay đổi | Kiểm chứng |
|---|---|---|
| Claim trả gói job | `ClaimedTask.jobPayload` trả nguyên `judging.tasks.job_payload` (JSON object) từ `claim` và `reclaimExpiredLease` | HTTP thật: `mode=stdin_stdout`, `runtimeId=cpp`, `revisionId` khớp, `limits.wallMs=10000`, `limits.memoryLimitBytes=268435456`, `limits.network=none` |
| Trạng thái task | `GET /internal/judging/tasks/{taskId}` (token bắt buộc) trả `status`, `attempt`, `generation`, `priority`, `maxAttempts`, `leaseUntil`, `jobPayload`; task lạ `404 TASK_NOT_FOUND` | HTTP thật: `leased` → `cancelled` (lease null), task lạ 404 |
| Hủy task | `POST /internal/judging/cancel` gọi `cancelTask`; task đã kết thúc `409 TASK_NOT_CANCELLABLE`; task lạ `404 TASK_NOT_FOUND` | HTTP thật: hủy 200 `CANCELLED`, record `cancelled`, attempt `cancelled`, kết quả muộn `409 STALE_REJECTED`, hủy lần hai 409 |
| Kết quả idempotent + trường hợp đồng | `ResultRequest` thêm `idempotencyKey` (tùy chọn), `generation`, `infraErrorCode`, `phaseTimingsMs`; lần đầu lưu `compile_ms/run_ms/check_ms/cleanup_ms/infra_error_code` vào `judging.task_attempts`; replay cùng khóa + nội dung khớp trả `200 {outcome:"ACCEPTED", idempotentReplay:true}`, cùng khóa khác nội dung trả `409 RESULT_CONFLICT`; không gửi khóa giữ hành vi cũ `409 STALE_REJECTED` | HTTP thật: replay không nhân đôi `record_histories` (vẫn 1) và `generation` vẫn 2; conflict 409; replay không khóa 409 |
| Kiểm soát lỗi + ràng buộc | `infraErrorCode` khác rỗng bắt buộc `verdict=SE` (`400 INFRA_VERDICT_CONFLICT`), mã lỗi hạ tầng phải thuộc allowlist (`INVALID_INFRA_ERROR_CODE`); `phaseTimingsMs` yêu cầu `total` không âm và từng pha ≤ `total` (`400 INVALID_PHASE_TIMINGS`); sai `generation` trên lease hợp lệ trả `409 INVALID_GENERATION`; verdict phải thuộc `AC/WA/CE/RE/TLE/MLE/OLE/SE` | HTTP thật: generation sai 409, WA+infra 400, timings sai 400, task vẫn `leased`, record vẫn `queued`; SE hợp lệ lưu `outcome=infra_error`, `infra_error_code=SANDBOX_TIMEOUT`, record `finished/SE` generation 2, replay SE idempotent |
| Requeue lease hết hạn | `POST /internal/judging/requeue` quét `leased` có `lease_until <= now` (`FOR UPDATE SKIP LOCKED`): đóng attempt `lease_expired`; nếu `attempt < max_attempts` đưa về `pending` (`available_at=now`), nếu hết lượt chuyển `dead_letter` | HTTP thật: requeue ngay 0/0; sau hết hạn 2s requeue 1 task về `pending` và 1 task `dead_letter`; claim lại attempt 2 lease mới; kết quả attempt cũ 409 `STALE_REJECTED`, attempt mới 200 `ACCEPTED`; hàng đợi rỗng 204 |
| Client Go | `workers/go-runner/internal/springclient`: `ClaimedTask.JobPayload`, `ResultPayload` thêm `generation/idempotencyKey/infraErrorCode/phaseTimingsMs`, `ReportResultOutcome`, `Cancel`, `TaskStatus`, `RequeueExpired`, lỗi `RESULT_CONFLICT`/`INVALID_GENERATION`/`TASK_NOT_CANCELLABLE`/`TASK_NOT_FOUND`; `WorkerLoop` tự điền `generation` từ ticket | `go vet ./internal/springclient/...` exit 0; `go test -count=1 ./internal/springclient/...` 3/3 test pass (2 test cũ + 1 test mới với httptest); **chưa chạy live Go client trong audit này** |

Tệp mã nguồn đã sửa: `apps/server/modules/judging/src/main/kotlin/vn/codenavi/judging/api/JudgingApi.kt`, `apps/server/modules/judging/src/main/kotlin/vn/codenavi/judging/infrastructure/postgres/PostgresJudgingRepository.kt`, `apps/server/modules/submission/src/main/kotlin/vn/codenavi/submission/api/SubmissionApi.kt`, `apps/server/modules/submission/src/main/kotlin/vn/codenavi/submission/infrastructure/postgres/PostgresSubmissionRepository.kt`, `apps/server/app/src/main/kotlin/vn/codenavi/app/worker/InternalJudgingWorkerController.kt`, `workers/go-runner/internal/springclient/client.go`.

## 2. Bằng chứng sống đo được

Bằng chứng canonical: [spring-worker-handoff-phase16-evidence-v1.json](../infra/release/spring-worker-handoff-phase16-evidence-v1.json) (LF, không đường dẫn host, không token/mật khẩu/secret, không cổng, không ID động, không dấu thời gian), sinh bởi [spring-worker-handoff-phase16-audit.mjs](../infra/release/spring-worker-handoff-phase16-audit.mjs), kiểm bởi [spring-worker-handoff-phase16.test.mjs](../tests/infra/spring-worker-handoff-phase16.test.mjs).

| Kiểm chứng | Kết quả đo |
|---|---|
| Container PostgreSQL 17 thật | Container riêng tiền tố `codenavi-tc16h-*`, image local `postgres:17` digest `00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`, `--data-checksums`, cổng loopback ngẫu nhiên khác `8888`, mật khẩu chỉ truyền qua biến môi trường |
| Spring Boot thật | Spring Boot 3.4.5 + Kotlin 2.1.21 + Flyway, jar `:app:bootJar` dựng từ cây kiểm, bind `127.0.0.1` cổng `0`; 13 migration thành công; `/readyz` 200, `/healthz` 200; token worker và session secret chỉ truyền qua biến môi trường |
| Xác thực worker | Thiếu/sai token trên `claim` trả 401 `WORKER_AUTH_FAILED`; thiếu token trên status/cancel/requeue đều 401 |
| Heartbeat + hàng đợi rỗng | Heartbeat 200 `freeSlots=1,totalSlots=1`; claim rỗng 204 |
| Claim + job payload | 200; đúng task seed, `attempt=1`, `generation=1`, `priority=5`, `leaseHash` 64 hex; `jobPayload` khớp các trường đã seed |
| Status | 200 `leased`, `attempt=1`, có `leaseUntil` và `jobPayload`; task lạ 404 `TASK_NOT_FOUND` |
| Kết quả AC + phase timings | Renew 200; result 200 `ACCEPTED` `idempotentReplay=false`; DB task `completed`, attempt `completed`, `compile_ms=40, run_ms=70, check_ms=60, cleanup_ms=20`, `infra_error_code IS NULL`; record `finished/AC` generation 2, 1 dòng history, `public_result` và `private_result` đã lưu |
| Idempotency + conflict | Replay cùng khóa 200 `idempotentReplay=true`, history vẫn 1, generation vẫn 2, 1 attempt; cùng khóa khác nội dung 409 `RESULT_CONFLICT`, verdict vẫn `AC`; replay không khóa 409 `STALE_REJECTED` |
| Kiểm soát kết quả + SE | Generation sai 409 `INVALID_GENERATION`; WA+infra 400 `INFRA_VERDICT_CONFLICT`; timings sai 400 `INVALID_PHASE_TIMINGS`; task vẫn `leased`, record vẫn `queued`; SE+SANDBOX_TIMEOUT 200, replay idempotent true, attempt `infra_error/SANDBOX_TIMEOUT`, record `finished/SE` generation 2 |
| Hủy + kết quả muộn | Cancel 200 `CANCELLED`; status `cancelled`, lease đã xóa; kết quả muộn 409 `STALE_REJECTED`; record `cancelled`, attempt `cancelled`; hủy lần hai 409 `TASK_NOT_CANCELLABLE` |
| Requeue + dead letter | Requeue ngay 0/0; sau lease 2s hết hạn requeue `requeued=1, deadLettered=1`; task D `pending` attempt 1, attempt cũ `lease_expired`; task E `dead_letter`; claim lại D attempt 2 lease khác; kết quả attempt cũ 409 `STALE_REJECTED`, attempt mới 200 `ACCEPTED`; claim cuối 204 |
| Làm sạch log + bằng chứng | 9 cờ sanitization (mật khẩu DB, token worker, session secret, cổng, tên container, đường dẫn host, ID động, 3 cờ log Spring) đều `false`; container riêng đã xóa, tiến trình Spring đã dừng, thư mục tạm đã xóa, 0 container sót tiền tố `codenavi-tc16h-` |

## 3. Kiểm thử tự động đã chạy

- **Node audit + test**: `node infra/release/spring-worker-handoff-phase16-audit.mjs` → `invariantsOK=true completionOK=false leftoverContainers=0`; `node --test --test-concurrency=1 tests/infra/spring-worker-handoff-phase16.test.mjs` → **3/3 pass, 0 fail, 0 skip** (test bằng chứng canonical, 20 biến thể sửa dữ liệu bị từ chối, chạy lại audit sống so khớp từng trường với bằng chứng đã commit, ~24.7s).
- **Gradle unit/architecture/contract** (`apps/server`, `JAVA_HOME` JDK 24, `--offline`): `.\gradlew.bat test :architecture-tests:test :contract-tests:test --console=plain` → **unit 9/9, architecture-tests 14/14, contract-tests 6/6** (0 fail, 0 error, 0 skip).
- **Gradle integration Testcontainers PostgreSQL 17** (`postgres:17-alpine`, image local digest `84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`, `--data-checksums`): `.\gradlew.bat :app:integrationTest --console=plain` → **41/41 pass, 0 fail, 0 error, 0 skip**; gồm `WorkerHandoffIntegrationTest` **3/3** mới và `WorkerHttpBridgeIntegrationTest` **2/2** giữ tương thích (replay không khóa vẫn 409 `STALE_REJECTED`).
- **Go client unit**: `go vet ./internal/springclient/...` exit 0; `go test -count=1 ./internal/springclient/...` → 3 test pass (0 fail, 0 skip).
- **Hồi quy bằng chứng sống đã có**: `node --test --test-concurrency=1 tests/infra/spring-queue-phase47.test.mjs` → **3/3 pass** (audit sống Spring + PostgreSQL 17 + Go `springclient` + `tc47probe` tái lập đúng bằng chứng Phase 47 đã commit, 0 skip); `node --test --test-concurrency=1 tests/infra/spring-session-phase10.test.mjs` → **3/3 pass** (audit HTTP phiên/đăng nhập Phase 10 tái lập đúng bằng chứng đã commit, 0 skip).
- **Boot jar**: `.\gradlew.bat :app:bootJar -x test --offline --console=plain` → thành công.

## 4. Khoảng trống còn mở (vì sao mục cuối Phase 16 vẫn mở)

1. **`job-v1` wire envelope adapter (additive đã triển khai)**: đã thêm `JobV1EnvelopeAdapter` (`vn.codenavi.judging.api`), `JobV1WireCodec` (`vn.codenavi.app.worker`), hai endpoint bổ sung `POST /internal/judging/v1/claim` & `POST /internal/judging/v1/result` (giữ nguyên `/claim` và `/result` cũ), cùng client Go `ClaimJobV1` / `ReportResultV1` (`workers/go-runner/internal/springclient/job_v1.go` đối chiếu trực tiếp qua `internal/contract`). Còn mở: chuyển toàn bộ vòng lặp worker mặc định & `LocalJudgeWorkflow` sang `/v1/*`.
2. **Lưu trữ/chứng nhận Hồ sơ 52 (đã triển khai cục bộ qua `V0014`)**: đã thêm `V0014__certification_dossier_52.sql` (`judging.certification_attestations` tách biệt với quyền `SELECT`-only cho `role_judging_rw`, `judging.certification_records`), `CertificationParityEvaluator` / `PostgresCertificationRepository`, và `InternalCertificationController` (yêu cầu header riêng `X-CodeNavi-Attestation-Token` khác `worker-token` để chặn tuyệt đối self-attestation; bắt đổi ID 1-1 giữ tổng, loại `skipped`/`infraErrorCode`/profile chưa chứng nhận hoặc bị thu hồi). Còn mở: chạy đủ 272 khóa thật trên Linux sandbox production / G6 / CI (`NOT_RUN_EXTERNAL_SANDBOX`).
3. **Idempotency giới hạn**: không có cột khóa idempotency/digest (không thêm migration); replay được nhận diện bằng khóa + so khớp nội dung đã lưu (revision, verdict, score, stars, public/private result, infra code), **không so phase timings**; cùng khóa khác nội dung → `409 RESULT_CONFLICT`; không gửi khóa giữ hành vi cũ 409 `STALE_REJECTED`.
4. **Hủy một pha**: `POST /cancel` hủy đồng bộ task/attempt/record và chặn kết quả muộn bằng `STALE_REJECTED`; chưa có giao thức hủy hai pha `cancelRequested` + worker xác nhận dọn slot trước khi chốt.
5. **Requeue scheduler (opt-in)**: `JudgingRequeueScheduler` (`@ConditionalOnProperty("codenavi.judging.requeue-scheduler.enabled", havingValue="true")`, mặc định `false` để giữ test tất định) quét định kỳ mỗi `interval-ms` (`5000ms` mặc định) bằng `requeueExpiredTasks` (`FOR UPDATE SKIP LOCKED`), ghi log `INFO` khi có task được thu hồi và giữ tiến trình sống khi DB tạm lỗi; vẫn giữ endpoint HTTP `POST /internal/judging/requeue` cho gọi tường minh. Khi task vượt `max_attempts` và chuyển `dead_letter`, `requeueExpiredTasks` dùng chung `finalizeExhaustedRecord` để đóng `submission.records` thành `finished/SE` (`WORKER_LEASE_EXHAUSTED`) và ghi `last_infra_error = 'WORKER_LEASE_EXHAUSTED'` (không còn treo `queued`).
6. **Python SQL worker `job-v1` bridge (đã triển khai)**: đã thêm `workers/sql/src/codenavi_sql/transport/spring_bridge.py` (stdlib-only `SpringWorkerClient`, kiểm strict `job-v1`, tách `infraErrorCode` ↔ `verdict=SE`, không rò exception DB, gửi tường minh `"infraErrorCode": null`) và unit test loopback `tests/sql/test_spring_bridge.py` (114 test Python SQL discovery pass, 8 skip opt-in). Còn mở: ghép vòng lặp daemon SQL worker container thật với `LocalJudgeWorkflow` / Linux sandbox production.
7. **Executor production — `NOT_IMPLEMENTED`**: `cmd/go-runner` vẫn là stub; chưa nối sandbox Linux go-judge, bốn máy chấm, `HostBudget` production.
8. **Ranh giới chưa chạy**: `NOT_RUN_EXTERNAL_SANDBOX` (go-judge Linux cgroups/seccomp/namespace), `NOT_RUN` (G6, Patroni HA/staging), `NOT_RUN_CI` (GitHub Actions), `NOT_RUN_HUMAN_STUDY`; Go client live `NOT_RUN` (chỉ unit httptest).

## 5. Bàn giao Phase 10

Bàn giao Phase 10 (mục “Bàn giao dịch vụ thật cho 12 và 15, API mẫu, nhật ký đã lọc và bằng chứng kiểm thử Spring”) **không thể tick đóng** sau lát cắt này: bằng chứng Gradle unit/architecture/contract/integration và API mẫu/log đã lọc đã có thêm (xem §2–§3), nhưng vẫn còn `NOT_RUN` đăng nhập/đồng bộ trên thiết bị Android thật, `NOT_RUN_CI` GitHub Actions, `NOT_RUN` luồng nộp bài đầy đủ cho Phase 12 ngoài phạm vi lát cắt worker, cùng Patroni HA/staging, sandbox ngoài và nghiên cứu người dùng. Ghi chú cập nhật nằm trong [spring-session-phase10.md](spring-session-phase10.md).

## 6. Lệnh kiểm chứng lại

### IDE chính và chấm mã tự do trên loopback

Chỉ dùng trên máy thử với PostgreSQL 17 riêng, khóa phiên tổng hợp, dịch vụ giới hạn ở `127.0.0.1` và cổng riêng. Dùng biến của từng tiến trình. Giữ nguyên tệp cấu hình của người dùng. Mã tự do vẫn phải đi qua bộ chấm của môn và manifest đúng digest. Không chạy trực tiếp mã học viên bằng Node trên host.

1. Chạy Spring với `SPRING_PROFILES_ACTIVE=local-judge`, `SERVER_ADDRESS=127.0.0.1`, `CODENAVI_LOCAL_CONTENT_ROOT` trỏ đến gốc bản sao có content, `CODENAVI_PG_URL`, `CODENAVI_PG_USER`, `CODENAVI_PG_PASSWORD`, `CODENAVI_SESSION_SECRET` và `CODENAVI_WORKER_TOKEN`. Chỉ với HTTP loopback dùng `CODENAVI_SECURE_COOKIES=false`.
2. Dùng go-judge Linux v1.14.0 đã cấu hình giới hạn tài nguyên cho Algorithm và Design Patterns. SQL dùng Python 3.12 với `CODENAVI_SQL_SLOT_ROOT` là thư mục thử mới, `CODENAVI_SQL_TOKEN` riêng và hai biến `CODENAVI_POSTGRES_IMAGE`, `CODENAVI_MYSQL_IMAGE` là tên image kèm `@sha256:…`. Chạy `codenavi-sql serve --host 127.0.0.1 --port 8110 --slots 1` nếu cổng trống.
3. Từ `workers/go-runner`, chạy `go build -o <đường-dẫn-tuyệt-đối> ./cmd/go-runner`. Cho tiến trình Go biết `CODENAVI_SPRING_URL`, `CODENAVI_WORKER_TOKEN`, `GO_JUDGE_URL`, `CODENAVI_SQL_URL` và `CODENAVI_SQL_TOKEN`. Đặt `CODENAVI_SQL_IMAGE_DIGEST` cho PostgreSQL và `CODENAVI_MYSQL_IMAGE_DIGEST` cho MySQL, chỉ lấy phần `sha256:…` sau ký tự @. Worker kiểm tra dialect và digest trước khi nhận việc.
4. Đặt `CODENAVI_LOCAL_FREE_SOURCE=1` riêng cho worker thử để chấm lời giải tự viết. Nếu bỏ tùy chọn, adapter chỉ nhận mã mẫu. Chạy một tiến trình Go cho mỗi capability theo mẫu `go-runner -worker-id <id-riêng> -local-engine <đường-dẫn-tuyệt-đối-đến-spring-judge-engine.mjs> -capability <khóa>`. Các khóa của IDE là `stdin_stdout:javascript`, `design_pattern:javascript`, `sql_query:postgresql`, `sql_query:mysql`, `system_design:sysdesign_sim`. System Design dùng sơ đồ hoặc JSON. Đợi heartbeat trước khi mở trang.
5. Từ gốc, chạy `npm run build:web`, sau đó mở SPA `/codenavi` trực tiếp trên `CODENAVI_SPRING_URL` của Spring (hoặc chạy `node infra/scripts/local/spring-web-proof.mjs`). Để kết thúc, dừng các tiến trình thử. Muốn quay lại giới hạn mã mẫu, khởi động lại Go khi không còn biến bật mã tự do.

### Kiểm tra tải và phục hồi qua HTTP

#### Tùy chọn tăng tốc và chống chấm trùng trên local

Chỉ đặt biến trong tiến trình Python của worker thử. Hai tính năng độc lập và mặc định tắt.

- `CODENAVI_SQL_LOOKAHEAD=1` cho phép khởi động trước tối đa một container sạch tiếp theo cho mỗi bài. Worker HTTP phải nghe trên `127.0.0.1` và có tối đa bốn slot nhận bài. Hai slot có thể dùng tới bốn container cùng lúc, mỗi container bị giới hạn 512 MiB theo cấu hình mặc định. Cần dành thêm tài nguyên cho Docker, Spring và các dịch vụ khác. Nếu RAM thấp hoặc CPU bị tranh chấp, bỏ biến này. Từng bộ dữ liệu vẫn có DB riêng, nạp và chạy SQL tuần tự. Thời gian chờ kết nối khi đo là phần chờ còn lại sau khi khởi động chồng lấp.
- Để bật Redis cho worker Python 3.12 local, cài extra `redis` của `workers/sql` hoặc dùng `uv pip install --python workers/sql/.venv/Scripts/python.exe redis==5.2.1` trên Windows. Dùng Redis 7 chuyên biệt, chỉ mở cổng loopback, có mật khẩu, giới hạn bộ nhớ và ưu tiên `noeviction`. Đặt `CODENAVI_SQL_REDIS_PORT` và `CODENAVI_SQL_REDIS_PASSWORD` giống nhau cho các worker. Không đưa mật khẩu vào đối số lệnh, mã nguồn hoặc báo cáo. Bản image worker mặc định không cài extra này.
- Redis chỉ giữ khóa tạm `cn:sql:active:v1:<digest>` với giá trị chủ sở hữu ngẫu nhiên. Thời hạn bằng ngân sách bài cộng 60 giây. Worker khác gặp cùng identity đang chạy trả HTTP 409. Lần thử có lease mới dùng khóa khác. Lua chỉ xóa khóa nếu chủ sở hữu còn đúng. Không lưu mã SQL, dữ liệu chấm, đáp án hay verdict vào Redis.
- Nếu Redis không kết nối được, worker vẫn chống trùng trong tiến trình và ghi cảnh báo. Có thể chấm thừa giữa các tiến trình trong khoảng đó. Spring kiểm lease và ghi kết quả cuối vào PostgreSQL. Redis không chuyển tiếp lệnh hủy sang máy khác, nên gửi hủy tới đúng worker. Khi quay lui, bỏ hai biến Redis và khởi động lại worker sau khi các bài đang chạy hoàn tất. Không xóa hàng loạt khóa.

#### Đo và xác minh

Để phân tích tốc độ SQL, đặt `CODENAVI_SQL_PROFILE=1` riêng trong tiến trình Python cục bộ trước khi mở WorkerServer. Tắt sau khi đo. Chỉ bài AC xuất một dòng JSON tổng hợp trên stderr. Không có câu SQL, dữ liệu ẩn, khóa hay thông tin kết nối. Không dùng số dòng log để suy ra tỷ lệ đạt, phải kiểm thêm lịch sử, lỗi và mã thoát.

Các trường `ms` đo bằng đồng hồ hiệu năng, tính tổng trên toàn bộ dataset của một bài. `preflight` kiểm tra host và image, `container` chuẩn bị thư mục, tạo và mở container, `ready` chờ kết nối quản trị thành công. `seed` tính lệnh tạo schema và nạp dữ liệu, `setup` là phần chuẩn bị còn lại gồm phân quyền. `query` gồm kết nối thí sinh, chạy và đọc kết quả. `cleanup` gồm xóa, xác nhận container không còn và dọn thư mục. `parse` đo kiểm tra chính sách, `compare` đo so sánh và `total` đo toàn bộ executor sau khi giải mã job. Thời gian qua Spring còn gồm xếp hàng và đọc lại qua HTTP.

Mỗi dataset vẫn dùng một container mới. PostgreSQL bỏ đồng bộ cuối initdb riêng trên tmpfs dùng một lần. Không áp dụng tùy chọn này cho CSDL Spring. MySQL dùng UTC số và không nạp bảng múi giờ có tên. Nếu bổ sung hàm chuyển múi giờ vào chính sách SQL, phải xem lại tùy chọn này.

Dùng bản sao tạm ngoài workspace, Spring loopback và CSDL thử mới theo bước 1–4. Cấp `CN_LOCAL_GO_RUNNER` là đường dẫn tuyệt đối tới binary Go. Dùng hai slot SQL có cả hai image đã ghim, không chạy worker khác trên hàng đợi này. Bài thử tạo tài khoản tạm và dùng lời giải tham chiếu, kể cả Python cho Algorithm. Không cần mở Chrome.

- `node infra/scripts/local/spring-web-proof.mjs --runtime-load` chạy lần lượt ba bước dưới đây. Chỉ kết luận đạt khi lệnh trả mã 0 và đủ mẫu.
- Thêm `--ack-only` để ngắt phản hồi đầu của System Design sau khi GET thấy AC. Go phải gửi lại đúng payload, Spring phải nhận diện replay và lịch sử chỉ có một bài.
- Thêm `--load-only` để thử hai đợt Submit, mỗi đợt sáu cấu hình của bốn môn. Đợt đầu đợi đủ sáu bài vào hàng trước khi mở Go. Cả hai đợt đều đợi đủ sáu lease riêng trước khi cho chấm.
- Thêm `--series-only` để chỉ đo 30 lần dừng Go trên mỗi cấu hình, chạy các cấu hình song song. Có thể lặp `--key=stdin_stdout:python` và `--key=design_pattern:javascript` để khoanh vùng. Chạy lại trên hàng đợi mới nếu lần trước còn bài dang dở.

Trước khi đăng ký tài khoản, bộ thử kiểm đủ sáu cặp môn và runtime, kể cả khi chỉ đo một cặp. Chỉ dùng một tùy chọn chọn bước mỗi lần. Khóa lặp, khóa lạ hoặc cờ sai sẽ dừng lệnh. Chạy `node --test tests/infra/spring-runtime-load.test.mjs` để kiểm các trường hợp này.

Lease thử 5 giây. Từ lúc yêu cầu dừng, đo riêng thời điểm nhận lại bài, GET thấy AC và GET lại cùng kết quả. Lấy mẫu thứ 29 trong 30 giá trị tăng dần của từng cột. Nếu Docker dừng hoặc lịch sử không đọc được, giữ log lỗi và chạy lại đủ chuỗi trên CSDL thử mới. Không ghép các đợt dở dang. Đây là thời gian API, chưa tính hiển thị IDE.

Sau khi dựng lại image sandbox, Compose kiểm tra bằng `/sandbox/healthcheck.mjs`. Nếu `/version` trả 200 nhưng lệnh nhỏ qua `/run` lỗi, ngừng cấp bài cho máy đó, kiểm tra cgroup và dựng lại máy chấm thử riêng. Healthcheck chỉ báo trạng thái, không tự khởi động lại máy.

### Kiểm tra trình duyệt tự động

Dùng hàng đợi thử riêng, không chạy worker thủ công cạnh tranh. Bộ kiểm tự mở proxy và khởi động Go. Cấp các biến bước 3–4, thêm `CN_LOCAL_GO_RUNNER`, `CN_CHROME` và `CN_PLAYWRIGHT_ENTRY` là đường dẫn tuyệt đối đến Go binary, Chrome và playwright-core/index.js. Đặt thư mục tạm ngoài bản sao thử.

- `node infra/scripts/local/spring-web-proof.mjs --ide` kiểm Run, Submit, tải lại, TLE, kéo thả, hủy và phục hồi. Với lỗi riêng một runtime có thể thêm `--runtime=mysql` hoặc `--runtime=sysdesign_sim` để kiểm lại.
- `node infra/scripts/local/spring-web-proof.mjs --ide --recovery-series` dừng Go 30 lần trên Algorithm. Giữ đủ 30 dòng kết quả và dòng tổng hợp. Đo tới khi nhận lại, hiện kết quả và tải lại từ thời điểm yêu cầu dừng. Lease thử 5 giây. P95 là giá trị thứ 29 theo thứ tự tăng dần. Đợt thiếu mẫu không dùng để báo p95.

### Kiểm chứng giao thức Phase 16

```powershell
cd apps/server
.\gradlew.bat test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar --offline --console=plain
cd ../..
node infra/release/spring-worker-handoff-phase16-audit.mjs
node --test --test-concurrency=1 tests/infra/spring-worker-handoff-phase16.test.mjs
cd workers/go-runner
go vet ./internal/springclient/...
go test -count=1 ./internal/springclient/...
```

Không dùng cổng `8888`; không đọc/ghi `.env*`; audit tự dọn đúng container, tiến trình Spring và thư mục tạm của mình trong `finally`; không chạm container lạ.

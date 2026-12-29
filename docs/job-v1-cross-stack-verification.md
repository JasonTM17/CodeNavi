# Kiểm chứng sống liên ngôn ngữ `job-v1` (Spring Boot + PostgreSQL 17 + Go + Python)

Tài liệu ghi nhận bằng chứng thực thi trực tiếp giữa **4 thành phần thật** trên cổng loopback ngẫu nhiên (khác `8888`), sinh từ [job-v1-cross-stack-audit.mjs](../infra/release/job-v1-cross-stack-audit.mjs) và lưu canonical tại [job-v1-cross-stack-evidence-v1.json](../infra/release/job-v1-cross-stack-evidence-v1.json), được kiểm tái lập bởi [job-v1-cross-stack-live.test.mjs](../tests/infra/job-v1-cross-stack-live.test.mjs).

## Phạm vi đã chứng minh sống

- **PostgreSQL 17** (`postgres:17`, `--data-checksums`, container riêng tiền tố `codenavi-j1xs-*`): **14** migration Flyway (`V0001..V0014`).
- **Spring Boot `:app:bootJar`** (`127.0.0.1:0`, secrets ngẫu nhiên qua biến môi trường, `CODENAVI_REQUEUE_SCHEDULER_ENABLED=true`, chu kỳ `200ms`):
  - **Go `springclient`** (`workers/go-runner/internal/springclient/job_v1.go`): gọi thật `/internal/judging/v1/claim` & `/v1/result` qua `contract.DecodeAndValidateJob` / `contract.ValidateResult` — `AC` (`idempotentReplay=false`), replay (`idempotentReplay=true`), `409 RESULT_CONFLICT`, và `SE/SANDBOX_TIMEOUT` lưu đúng trong `judging.task_attempts`.
  - **Python `codenavi_sql.transport.spring_bridge`** (`workers/sql/src/codenavi_sql/transport/spring_bridge.py`): gọi thật `heartbeat`, `claim_job_v1`, `report_result_v1`, `run_once` — `AC`, replay, `409 RESULT_CONFLICT`, ngoại lệ `RuntimeError` chuyển an toàn thành `SE/SQL_WORKER_UNAVAILABLE` với **`canaryLeaked: false`** trong DB và log Spring.
  - **Dossier 52 & chống self-attestation (`V0014`)**: `worker-token` bị `401 ATTESTATION_AUTH_FAILED` tại `/internal/judging/certifications/attestations`; token attestation riêng xác nhận profile; phát hiện đổi ID 1-1 giữ nguyên tổng (`missingKeys`/`unexpectedKeys`); loại bản ghi `skipped=true` + `infraErrorCode`; thu hồi attestation làm mất chứng nhận ngay; kiểm trực tiếp PostgreSQL `has_table_privilege('role_judging_rw', 'judging.certification_attestations', 'INSERT') = false` và `'SELECT' = true`.
  - **`JudgingRequeueScheduler` (live JVM daemon)**: không gọi HTTP `/requeue` thủ công — task hết hạn còn lượt tự về `pending`, task hết lượt tự chuyển `dead_letter` kèm `WORKER_LEASE_EXHAUSTED` và chốt `submission.records` thành `finished/SE`.
- **Dọn dẹp:** dừng tiến trình Spring, xóa container PG17 và thư mục tạm trong `finally`; `leftoverContainersPrefix: 0`.

## Lệnh kiểm chứng

```powershell
node infra/release/job-v1-cross-stack-audit.mjs --out infra/release/job-v1-cross-stack-evidence-v1.json
node --test tests/infra/job-v1-cross-stack-live.test.mjs
```

## Ranh giới chưa chạy (giữ nguyên trung thực)

- `linuxGoJudgeSandbox`: `NOT_RUN_EXTERNAL_SANDBOX` (chỉ kiểm giao thức trên host loopback, không thay Linux cgroups/seccomp/namespace production)
- `g6Certification`: `NOT_RUN`
- `ciGitHubActions`: `NOT_RUN_CI`
- `patroniHAAndStaging`: `NOT_RUN`
- `realAndroidDeviceSync`: `NOT_RUN`
- `humanStudy`: `NOT_RUN_HUMAN_STUDY`

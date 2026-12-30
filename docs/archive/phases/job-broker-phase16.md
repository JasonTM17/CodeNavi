<!-- layout: historical -->

# Phase 16 mục 0 — Bộ cấp job thử độc lập, giới hạn và tương thích ba codec `job-v1`

Bằng chứng cho mục còn mở đầu tiên của Phase 16 (`Dùng giao thức job đã chốt ở 09 và mốc 04, kiểm tra bộ cấp job thử độc lập, giới hạn và bằng chứng tương thích.`). Toàn bộ phép đo chạy trên cây sạch `git archive HEAD`, HTTP thật trên `127.0.0.1` cổng tạm (`0`), không dùng cổng `8888`, không chạm thư mục Spring apps/server (untracked của phiên khác).

## 1. Diễn giải giao thức đã chốt ở 09 và mốc 04

- **Mốc 09 — hợp đồng phong bì job/result:** `packages/contracts/judging/job-v1.schema.json` (JSON Schema Draft 2020-12, `schemaVersion` const `job-v1`, `additionalProperties: false`) định nghĩa `JobEnvelopeV1` và `ResultEnvelopeV1`; bộ mẫu đóng băng gồm 17 ca tại `packages/contracts/fixtures/judging/manifest.json` (6 hợp lệ, 11 không hợp lệ). `packages/contracts/judging/isolation-profiles-v1.json` tham chiếu đúng tên trường `limits` của `job-v1`.
- **Mốc 04 — hợp đồng máy chấm J4/J5/J6:** `docs/adr/0016-go-runner-isolation-profiles-and-judge-protocol.md` khóa `job-v1` làm nguồn sự thật; mã quyết định chuẩn dùng chung (`OK`, `ERR_MISSING_FIELD`, `ERR_INVALID_GENERATION`, `ERR_UNKNOWN_MODE`, `ERR_UNSUPPORTED_VERSION`, `ERR_INVALID_FIELD`, `ERR_PAYLOAD_TOO_LARGE`, `ERR_INFRA_VERDICT_CONFLICT`, `ERR_DEADLINE_EXPIRED`) nằm ở `workers/go-runner/internal/contract/contract.go`, bản Python tại `workers/go-runner/tools/python_codec.py`, bản Node tại `tests/contracts/job-v1-reference.mjs`.
- **Giao thức vòng đời worker `worker-lifecycle-v1`:** hiện thực Go tại `workers/go-runner/internal/workerproto/protocol.go` và `workers/go-runner/internal/workerproto/server.go` (bộ điều phối thử trong bộ nhớ, đồng hồ tiêm `ManualClock`, 6 endpoint `POST` + 1 endpoint `GET` công khai), trước đó mô tả tại `docs/archive/phases/worker-lifecycle-protocol-46.md`.
- **Quan hệ giữa hai giao thức:** bộ cấp job thử phát hành ticket chỉ-worker (`WorkerOnlyJobTicket`) chứa `job` là `JobEnvelopeV1` đã sinh `attemptId` UUID v4, `generation`, `leaseToken` 64 hex, `sequence`; ticket được kiểm chứng lại bằng chính codec `job-v1` đóng băng, còn báo cáo kết quả được dựng thành `ResultEnvelopeV1` và kiểm bằng `contract.ValidateResult`.

## 2. Sản phẩm bàn giao

- `workers/go-runner/internal/audit/workerproto/broker_audit.go` (`//go:build audit`) — `RunBrokerPhase16Audit(rootDir)` chạy các kịch bản HTTP thật trên `127.0.0.1:0`, đo giới hạn và trả struct JSON tất định (không có mốc thời gian, cổng ngẫu nhiên hay `leaseToken` thô).
- `workers/go-runner/internal/audit/workerproto/broker_audit_test.go` (`//go:build audit`) — 3 test Go: `TestPhase16BrokerAuditLimits`, `TestPhase16FixtureManifestAgreement`, `TestPhase16DeterministicBrokerSummary` (ghi JSON tóm tắt ra `CODENAVI_P16_SUMMARY_OUT` khi được đặt).
- `infra/release/job-broker-phase16-audit.mjs` — `runAudit({rootDir})` + CLI: chạy `go vet` và một lượt `go test -race -count=1 -json ./internal/workerproto/... ./internal/contract/...`, chạy codec Node và Python trên cùng 17 fixture, đối chiếu ma trận 3 codec và ghi JSON bằng chứng canonical.
- `infra/release/job-broker-phase16-evidence-v1.json` — bằng chứng canonical đã sinh lại từ cây sạch.
- `tests/infra/job-broker-phase16.test.mjs` — chạy `runAudit()` và so khớp `deepStrictEqual` + byte canonical với JSON đã commit, kèm khẳng định ngữ nghĩa cho 26 giới hạn và ma trận 3 codec.
- `docs/archive/phases/job-broker-phase16.md` — tài liệu này.

Ghi chú tích hợp: thêm 3 test Go vào package `./internal/workerproto/...` làm tổng số test top-level của gói tăng từ 8 lên 11; đề xuất head-edit kèm theo cập nhật `tests/infra/worker-lifecycle-protocol-46.test.mjs` và `infra/release/worker-lifecycle-46-evidence-v1.json` lên 11 test (8 test Phase 46 giữ nguyên + 3 test Phase 16), không sửa bất kỳ tệp Go hiện có nào.

## 3. Bảng giới hạn bộ cấp job thử (HTTP thật, 26/26 PASS)

Bảng sinh từ `goBrokerAudit.limits` trong bằng chứng JSON. `httpStatus = 0` là bề mặt `seed`/`codec` gọi trực tiếp trong tiến trình, không phải HTTP.

| # | Giới hạn / mã kiểm (`id`) | Bề mặt | Kích hoạt đo | Trạng thái | Mã đo | Kết quả |
|---|---|---|---|---|---|---|
| 1 | `auth_forged_token_rejected` | HTTP | Token HMAC ký bằng secret khác gửi heartbeat | 401 | `ERR_SERVICE_AUTH` | PASS |
| 2 | `auth_host_uncertified_profile_rejected` | HTTP | Token cho `mysql`, host chỉ chứng nhận `python`/`sysdesign_sim` | 403 | `ERR_AUTH_PROFILE_FORBIDDEN` | PASS |
| 3 | `auth_missing_token_rejected` | HTTP | Heartbeat không có header `Authorization` | 401 | `ERR_SERVICE_AUTH` | PASS |
| 4 | `auth_token_profile_allowlist_enforced` | HTTP | Token allowlist `[python]` claim profile `sysdesign_sim` | 403 | `ERR_AUTH_PROFILE_FORBIDDEN` | PASS |
| 5 | `auth_worker_binding_mismatch_rejected` | HTTP | Token `worker-a`, body khai `worker-b` | 403 | `ERR_AUTH_WORKER_MISMATCH` | PASS |
| 6 | `cancel_race_blocks_result_and_late_result` | HTTP | Hủy 2 pha; result giữa lúc hủy; result muộn; renew sau hủy | 409 | `ERR_CANCEL_IN_PROGRESS` | PASS |
| 7 | `claim_max_jobs_out_of_range_rejected` | HTTP | Claim `maxJobs=9` (khoảng hợp lệ 0..8) | 400 | `ERR_INVALID_FIELD` | PASS |
| 8 | `claim_never_leases_expired_deadline_job` | HTTP | Seed deadline +5s, tua đồng hồ +6s, claim | 200 | `OK` (0 vé, hàng đợi rỗng) | PASS |
| 9 | `claim_profile_not_in_worker_registered_profiles` | HTTP | Worker chỉ đăng ký `sysdesign_sim`, claim profile `python` | 403 | `ERR_AUTH_PROFILE_FORBIDDEN` | PASS |
| 10 | `claim_slot_limit_caps_to_free_slots` | HTTP | `slots=1`, 2 job chờ, claim `maxJobs=8` | 200 | `OK` (lần 1: 1 vé; lần 2: 0 vé; sau result: 1 vé) | PASS |
| 11 | `claim_unregistered_worker_rejected` | HTTP | Token hợp lệ nhưng worker chưa register | 409 | `ERR_WORKER_NOT_REGISTERED` | PASS |
| 12 | `codec_max_bytes_exact_boundary` | codec | Biên `maxBytes` đúng byte và vượt 1 byte cho job 795B/result 573B; HTTP body 1 MiB + 1 byte | 413 (HTTP) | `ERR_PAYLOAD_TOO_LARGE` | PASS |
| 13 | `lifecycle_missing_worker_id_rejected` | HTTP | Heartbeat thiếu `workerId` | 400 | `ERR_MISSING_FIELD` | PASS |
| 14 | `lifecycle_unknown_field_rejected` | HTTP | Heartbeat thêm trường lạ `unexpectedAdminFlag` | 400 | `ERR_INVALID_FIELD` | PASS |
| 15 | `lifecycle_unknown_schema_version_rejected` | HTTP | Claim `schemaVersion: worker-lifecycle-v99` | 400 | `ERR_UNSUPPORTED_VERSION` | PASS |
| 16 | `public_job_status_projection_clean` | HTTP | `GET` trạng thái công khai lúc chạy và sau hủy | 200 | `OK` (0 rò trường worker-only) | PASS |
| 17 | `public_job_unknown_returns_404` | HTTP | `GET` trạng thái công khai với jobId lạ | 404 | `ERR_JOB_NOT_FOUND` | PASS |
| 18 | `register_slots_out_of_range_rejected` | HTTP | Register `slots=0` (khoảng hợp lệ 1..64) | 400 | `ERR_INVALID_FIELD` | PASS |
| 19 | `renew_cannot_extend_past_deadline` | HTTP | Deadline còn 8s; renew tại T+7s được 1000ms; tại T+9s renew lại | 409 | `ERR_LEASE_EXPIRED` | PASS |
| 20 | `renew_lease_capped_by_job_deadline` | HTTP | Lease 30s, job deadline còn 8s, renew seq 1 | 200 | `OK` (`grantedLeaseMs=8000`) | PASS |
| 21 | `renew_rejects_replayed_sequence` | HTTP | Renew seq 5 gửi lặp lần hai | 409 | `ERR_STALE_SEQUENCE` | PASS |
| 22 | `result_idempotent_replay_and_conflict` | HTTP | Cùng `idempotencyKey`: replay rồi đổi verdict `WA` | 409 | `ERR_RESULT_CONFLICT` | PASS |
| 23 | `result_infra_error_normalizes_to_se` | HTTP | Verdict `WA` + `infraErrorCode` `GOJUDGE_UNAVAILABLE` | 200 | contract `ERR_INFRA_VERDICT_CONFLICT` → server `SE` | PASS |
| 24 | `result_wrong_mode_rejected` | HTTP | Result mode `sql_query` cho job `system_design` | 400 | `ERR_UNKNOWN_MODE` | PASS |
| 25 | `seed_job_unapproved_runtime_rejected` | seed | `SeedJob(runtimeId=c)` bị codec từ chối; claim kế trả 0 vé | 0 | `ERR_INVALID_FIELD` | PASS |
| 26 | `seed_job_unknown_schema_version_rejected` | seed | `SeedJob(schemaVersion=job-v2)` bị codec từ chối | 0 | `ERR_UNSUPPORTED_VERSION` | PASS |

Ghi chú đo quan trọng:

- **Giới hạn slot theo worker:** `server.go` không phát mã `ERR_NO_SLOT_AVAILABLE` (hằng số có khai báo nhưng không dùng trong `handleClaim`); hành vi thực đo là HTTP `200` với mảng `jobs` bị cắt còn đúng số slot trống (`slots=1` → tối đa 1 vé), claim kế tiếp trả `jobs: []`, sau khi result được nhận thì slot dùng lại được. Bảng ghi đúng hành vi đo, không ghi đè bằng giả định.
- **Hạn lease cứng:** renew luôn bị chặn trên bởi `jobDeadlineMs`; khi đồng hồ chạm deadline, renew trả `409 ERR_LEASE_EXPIRED`; job đã quá deadline bị loại khỏi hàng đợi khi claim (0 vé, `queueLenAfterClaim=0`).
- **Hủy và kết quả muộn:** `cancel confirm=false` → `cancelling`, heartbeat báo `cancelRequested=true`; result giữa lúc hủy bị `409 ERR_CANCEL_IN_PROGRESS`; `confirm=true` → `cancelled`, giải phóng slot; result muộn và renew sau hủy đều `409 ERR_ATTEMPT_CANCELLED`; `AppliedResultCount=0`; public view `state=cancelled`, không có `verdict`, không rò `leaseToken`/`workerId`/`attemptId`/`generation`/`sandbox`.
- **Lỗi hạ tầng:** codec `job-v1` từ chối cặp `WA` + `infraErrorCode` bằng `ERR_INFRA_VERDICT_CONFLICT`; bộ cấp job chuẩn hóa về `SE` với `reasonCode=INFRA_ERROR`; phong bì chuẩn hóa `SE` + `GOJUDGE_UNAVAILABLE` qua `contract.ValidateResult` trả `OK`.
- **Kích thước:** `DecodeAndValidateJobMaxBytes` / `ValidateResultMaxBytes` cho `valid-submit-job.json` (795 byte) và `valid-ac-result.json` (573 byte) trả `OK` tại đúng giới hạn và `ERR_PAYLOAD_TOO_LARGE` khi giảm giới hạn 1 byte; thân HTTP vượt 1 MiB trả `413 ERR_PAYLOAD_TOO_LARGE`.

## 4. Vòng quay ticket → `job-v1` → `ResultEnvelopeV1`

Từ một ticket claim thật: `claimedJobPassesJobV1=true`, `claimedJobCode=OK`, `claimedJobMaxBytesCode=OK`, `leaseTokenLength=64`, `attemptIdLength=36`, `jobGeneration=1`, `jobSequence=1`, renew seq 5 được `30000ms`. Phong bì kết quả dựng từ ticket (seq 10 > job seq 1 và ≥ `LastRenewSeq=5`) qua `contract.ValidateResult` trả `OK`; gửi result được `accepted=true`, `verdict=AC`, `AppliedResultCount=1`; replay cùng khóa trả `idempotentReplay=true`, bộ đếm vẫn 1; đổi verdict cùng khóa trả `409 ERR_RESULT_CONFLICT`, bộ đếm vẫn 1; public view sau kết thúc `state=finished`, `verdict=AC`, 0 rò trường worker-only.

## 5. Ma trận đồng thuận ba codec trên 17 fixture đóng băng

- **Node:** `tests/contracts/job-v1-reference.mjs` (`evaluateCases`, `now=2027-01-01T00:00:00.000Z`, `maxBytes=1048576`) — bộ giải mã tham chiếu JS thuần đã dùng trong bộ TC-46. `packages/contracts/index.cjs` **không xuất hàm kiểm `job-v1`** (`directJobEnvelopeValidatorExportPresent=false`, 18 tên xuất được ghi trong bằng chứng); chỉ đối chiếu enum: `RUNTIMES`, `VERDICTS`, `EXECUTION_MODES` khớp schema (`true`), `MODE_RUNTIMES` khớp tập mode và mọi runtime đều thuộc enum schema (`true`), còn `PURPOSES` của Node có thêm giá trị nội bộ `validate` nên `purposeEnumMatchesSchema=false` — khác biệt có chủ đích, không phải mã codec `job-v1` lệch.
- **Go:** `contract.DecodeAndValidateJobMaxBytes` / `contract.ValidateResultMaxBytes` trong `workers/go-runner/internal/contract/contract.go`.
- **Python:** `workers/go-runner/tools/python_codec.py` gọi bằng `python -B -S` với `PYTHONDONTWRITEBYTECODE=1` (chỉ thư viện chuẩn, không cần `PYTHONPATH`; xác nhận 0 tệp `.pyc`).

Kết quả: **17/17 fixture cả ba codec đồng thuận mã quyết định và khớp tính hợp lệ của manifest** (6 hợp lệ, 11 không hợp lệ; 7 mã phân biệt).

| Fixture | Phong bì | Manifest | Node | Go | Python | Đồng thuận |
|---|---|---|---|---|---|---|
| `valid-submit-job.json` | JobEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `valid-run-job.json` | JobEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `valid-ac-result.json` | ResultEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `valid-wa-result.json` | ResultEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `valid-ce-result.json` | ResultEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `valid-infra-timeout-result.json` | ResultEnvelopeV1 | hợp lệ | `OK` | `OK` | `OK` | Có |
| `invalid-missing-attemptId.json` | JobEnvelopeV1 | không hợp lệ | `ERR_MISSING_FIELD` | `ERR_MISSING_FIELD` | `ERR_MISSING_FIELD` | Có |
| `invalid-missing-generation.json` | JobEnvelopeV1 | không hợp lệ | `ERR_MISSING_FIELD` | `ERR_MISSING_FIELD` | `ERR_MISSING_FIELD` | Có |
| `invalid-wrong-generation-type.json` | JobEnvelopeV1 | không hợp lệ | `ERR_INVALID_GENERATION` | `ERR_INVALID_GENERATION` | `ERR_INVALID_GENERATION` | Có |
| `invalid-stale-lease-empty.json` | JobEnvelopeV1 | không hợp lệ | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | Có |
| `invalid-infra-as-wa.json` | ResultEnvelopeV1 | không hợp lệ | `ERR_INFRA_VERDICT_CONFLICT` | `ERR_INFRA_VERDICT_CONFLICT` | `ERR_INFRA_VERDICT_CONFLICT` | Có |
| `invalid-infra-as-ce.json` | ResultEnvelopeV1 | không hợp lệ | `ERR_INFRA_VERDICT_CONFLICT` | `ERR_INFRA_VERDICT_CONFLICT` | `ERR_INFRA_VERDICT_CONFLICT` | Có |
| `invalid-negative-timing.json` | ResultEnvelopeV1 | không hợp lệ | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | Có |
| `invalid-unknown-verdict.json` | ResultEnvelopeV1 | không hợp lệ | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | Có |
| `invalid-unknown-schema-version.json` | JobEnvelopeV1 | không hợp lệ | `ERR_UNSUPPORTED_VERSION` | `ERR_UNSUPPORTED_VERSION` | `ERR_UNSUPPORTED_VERSION` | Có |
| `invalid-unknown-mode.json` | JobEnvelopeV1 | không hợp lệ | `ERR_UNKNOWN_MODE` | `ERR_UNKNOWN_MODE` | `ERR_UNKNOWN_MODE` | Có |
| `invalid-legacy-priority-on-envelope.json` | JobEnvelopeV1 | không hợp lệ | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | `ERR_INVALID_FIELD` | Có |

## 6. Lệnh kiểm thử

- `node infra/release/job-broker-phase16-audit.mjs` — sinh lại `infra/release/job-broker-phase16-evidence-v1.json`.
- `node --test --test-concurrency=1 tests/infra/job-broker-phase16.test.mjs` — 1 test pass, 0 skip.
- `cd workers/go-runner && go vet -tags=audit ./internal/audit/workerproto/... ./internal/workerproto/... ./internal/contract/...` — exit 0.
- `cd workers/go-runner && go test -tags=audit -race -count=1 ./internal/audit/workerproto/... ./internal/workerproto/... ./internal/contract/...` — 0 fail, 0 skip, gồm 3 test Phase 16 và 8 test Phase 46 hiện có.
- `python -B -S workers/go-runner/tools/python_codec.py --self-test` — tự kiểm codec Python, 0 `.pyc`.

## 7. Ranh giới phạm vi (`NOT_RUN` — không suy rộng)

- **Spring thật:** `NOT_RUN` — `springReal=false`; bộ cấp job đo được là bộ điều phối thử trong bộ nhớ `workers/go-runner/internal/workerproto/server.go`, không phải Spring/PostgreSQL production; chưa có bằng chứng endpoint Spring thật.
- **Sandbox Linux cô lập:** `NOT_RUN_EXTERNAL_SANDBOX` — các kiểm tra trên chỉ dùng HTTP loopback và codec trong tiến trình, không chạy go-judge hay sandbox Linux.
- **Chứng nhận G6:** `NOT_RUN` — không có chứng nhận runtime/image trên host thật hay bảng đo J4/J5/J6.
- **GitHub Actions CI:** `NOT_RUN_CI` — bằng chứng là chạy cục bộ trên cây `git archive HEAD` sạch, chưa phải một lượt CI chạy trên GitHub.
- **Nghiên cứu người dùng:** `NOT_RUN_HUMAN_STUDY`.
- Cổng `8888` không dùng; mọi listener là `127.0.0.1` cổng tạm (`0`); thư mục untracked Spring apps/server không bị đọc, ghi hay chạm tới.

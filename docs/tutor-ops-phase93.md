# Phase 93 — Bằng chứng bổ sung hạn mức, đối soát theo requestId, trần gắn digest duyệt và tắt AI vẫn chấm bài

Bổ sung chứng cứ cho 2 mục còn mở trong `phase-93-tutor-operations.md` (4 mục khác của Phase 93 đã tick từ commit `9a0f224` trên PostgreSQL 17.12 container + Python stdlib). Commit này **không sửa mã production nào** — chỉ thêm audit, evidence JSON, test Node chạy trực tiếp và tài liệu.

## Chạy ở đâu và phạm vi ghi nhãn

- Audit: `node infra/release/tutor-ops-phase93-audit.mjs` (hỗ trợ `--out <thư_mục>`) sinh [`infra/release/tutor-ops-phase93-evidence-v1.json`](../infra/release/tutor-ops-phase93-evidence-v1.json) deterministic (`summary` khớp 100% khi chạy lại trên cây `git archive HEAD` sạch).
- Test: `node --test tests/infra/tutor-ops-phase93.test.mjs` — chạy lại **toàn bộ** phần Python lẫn HTTP thật (0 skipped).
- Hai phần thực thi:
  1. **Python thuần stdlib** chạy bằng `python -B -S` và `PYTHONDONTWRITEBYTECODE=1` (0 file `.pyc` ghi vào repo, **0 container Docker**, 0 Mongo ngoài). Dùng module thật `workers/tutor-index/src/codenavi_tutor_index/tutor_cost_ledger.py` và `tutor_rollout.py`. Nhà cung cấp mô hình là hàm giả lập (`simulated-model`), **0 lờI gọi LLM thật**.
  2. **HTTP thật tới `createApp`** (cây sạch `HEAD`, `MemoryStore`, `worker: false`, lắng nghe `127.0.0.1` cổng 0 — không dùng 8888) với executor System Design thật trong tiến trình (`sysdesign_sim`). Bài kiểm chạy Run và Submit qua HTTP `fetch` thật kèm cookie phiên, CSRF và header `Origin` hợp lệ (không qua `MemoryStore` giả lập verdict).

## 1. Mục 1: trần theo ngườI/ngày/lượt, giữ chỗ trước gọi, đối soát requestId, telemetry — phần đạt và phần còn thiếu

Các phần **đo được đạt** trên module thật:
- **Trần theo ngườI, ngày, lượt và tần suất**: trần ngày hết (`DAILY_BUDGET_EXHAUSTED` khi `spent == cap`), sang ngày hôm sau được cấp lại, ngườI dùng B có ngân sách độc lập với ngườI dùng A; trần mỗi lượt (`perTurnMaxUsd`) bằng mức trần thì cho giữ, vượt mức trần bị từ chối `TURN_LIMIT_EXCEEDED` với `holdAddedUsd = 0`; giới hạn tần suất mỗi ngườI/ngày trả `RATE_LIMITED` kèm `retryAfterSeconds` nguyên dương.
- **Giữ chỗ trước khi gọi**: hàm `providerCall` được gọi đã kiểm ngay bên trong spy rằng bản ghi `requestId` đang ở `state = reserved` và `budgetSnapshot` đã có `reservedUsd = 60` (`headroomUsd` còn 40 khi trần 100, ước tính 60) → `reserveBeforeProviderVerified = true`.
- **Đối soát theo requestId**: `execute` thành công quyết toán `actualUsd` và tính token; lần gọi trùng `execute` cùng `requestId` không gọi provider lần hai; ca timeout sau gửi giữ nguyên trạng thái `unknown_pending_reconcile` qua 4 lần `reconcileStatus` (`providerCalls` của lệnh đó vẫn **= 1**, không tự gọi lại), sau đó `reconcile(requestId, actualUsd=22, usage=...)` đưa về `settled` và lần `reconcile` lặp lại có `idempotentReplay: true`. Số dư token tổng hợp đo được `promptTokens = 260`, `completionTokens = 120` chính xác.
- **Mã lỗi đã lọc**: ném lỗi chứa chuỗi bí mật canary (`password=hunter2`, `password=esthunter`, `token=CANARY_TOKEN_99`, `secret.internal`) vào provider timeout và `errorCode` lỗi định dạng — `observabilitySnapshot().errorCounts` chỉ chứa khóa enum hợp lệ (`nonEnumErrorKeysCount = 0`), và chuỗi JSON telemetry **0** lần xuất hiện bất kỳ chuỗi bí mật hay mật khẩu nào (`secretOrRawErrorLeakCountInTelemetryJson = 0`). Chạy lại **37/37 test** thuần stdlib từ `test_tc93.py` (lớp không phải PG), `test_tc91.py` và `test_tc100.py` qua `python -B -S`: `failures = 0`, `errors = 0`, `skipped = 0`.

**Lý do vẫn giữ mục 1 MỞ (`FINDING-P93-HAPPY-PATH-AUTOSTEP-LATENCY-GAP`)** — khi đo cấu trúc độ trễ từng bước tự động trong `observabilitySnapshot().stepP95Ms`:
- `stepP95Ms` hỗ trợ từng bước qua API `recordLatency(latencyMs, step=...)` — bài kiểm ghi 5 mẫu `model_generate` `(10, 20, 30, 40, 100)` cho `stepP95Ms.model_generate = 100` chính xác.
- Nhưng bản thân `InMemoryCostLedger.execute()` trên đường **thành công thông thường** chỉ **tự động ghi một bước duy nhất `request_total`** (`executeHappyPathAutoStepKeysSorted = ["request_total"]`), bước `estimate` chỉ được tự ghi khi **ước tính thất bại** (`estimateFailureAutoStepKeysSorted = ["estimate"]`), và `tutor_orchestrator.py` cũng **không** gọi `recordLatency` để bấm giờ các bước con. Các bước `reserve`, gọi provider, `settle` chưa được tự bấm giờ riêng trong `execute` trên đường happy path. Vì đề bài yêu cầu *"Ghi độ trễ từng bước"*, mục này được ghi nhận trung thực là chưa đủ và **giữ mở**, thay vì tick dựa trên bước `model_generate` chỉ có nhờ gọi `recordLatency` thủ công.

## 2. Mục 3: không vượt trần đã duyệt, trùng không tính hai lần, tắt AI vẫn chạy và nộp được bài — ĐẠT (trong phạm vi ghi rõ)

- **Không vượt trần đã duyệt (gắn `approvedConfigDigest`)**: hạn mức `dailyCapUsd` lấy từ `buildApprovedRolloutConfig({ budgets: { dailyCapUsd: 100, perTurnMaxUsd: 60 } })` và được `TutorRolloutController` neo vào `approvedConfigDigest` (SHA-256 trên các trường `APPROVAL_CONFIG_FIELDS` có chứa `budgets`). Thử đổi `dailyCapUsd` từ 100 lên 500 qua `configOverride` → `evaluateGate` trả `enabled: false`, `configurationDrift: true`, `reason: "CONFIGURATION_DRIFT"` (từ chối trần bị thay ngoài phê duyệt cấu hình). Stress 24 thread đồng thờI (`Barrier(24)`, mỗi lượt giữ chỗ 40 trên trần ngày 100 mỗi ngườI): mức `spentUsd + reservedUsd` lớn nhất quan sát được mỗi ngườI là **80 ≤ 100**, không lần nào vượt trần.
- **Lượt trùng không tính hai lần**: 20 thread cùng đua giữ chỗ trên **cùng một `requestId`** (`Barrier(20)`, trần 100, mỗi lượt 60) chỉ có đúng **1** lượt được tính hold mới (`concurrentDuplicateNonReplayGrants = 1`), phần còn lại `idempotentReplay`, và `reservedUsd` cuối cùng là **60** chứ không phải 1200.
- **Tắt AI vẫn chạy và nộp được bài (HTTP thật + executor thật, nâng cấp từ spy runner)**:
  - Trước Run và trước Submit, kiểm `TutorOperationsService` với `providerEnabled = false`: mỗi lần gọi tutor đều trả `mode: "staticHint"`, `origin: "author_fallback"`, gợi ý tĩnh không rỗng, `providerCalled: false`, `providerSpyCalls = 0` và `ledgerGrantedCount = 0` (không giữ chỗ chi phí nào).
  - Trong trạng thái tắt AI đó, gửi **HTTP POST Run thật** tới `createApp` → nhận `202`, chạy qua executor thật `sysdesign_sim` → đọc HTTP `GET` trả `lifecycle = finished`, **`verdict = AC`**, **không có `stars`** (`runStarsAbsent: true`).
  - Tiếp tục gửi **HTTP POST Submit thật** → `202`, chấm thật qua `sysdesign_sim` → đọc HTTP trả **`verdict = AC`, `stars = 3`**. Hai lượt có `recordId` khác nhau.

## Ranh giới `NOT_RUN` / nhãn mô hình (không suy rộng)

- LLM/nhà cung cấp AI thật: **`NOT_RUN`** — toàn bộ hàm provider trong bài kiểm là hàm giả lập (`simulated-model`).
- Chữ ký chủ quản lý vận hành thật: `PENDING_HUMAN` — `TutorRolloutController.ownerSignOff` theo thiết kế mặc định là chuỗi `SIMULATED_APPROVAL_FOR_DRILL` và `realOwnerSignOff = false` (được ghi rõ trong JSON evidence). Điều này không ảnh hưởng kết quả kiểm tra cơ chế ràng buộc trần vào digest cấu hình và từ chối cấu hình drift.
- Postgres `NUMERIC` atomic ledger / container PG 17: không chạy lại container trong audit này (0 Docker) — bằng chứng PG 17.12 container thật của 4 mục đã tick nằm ở commit `9a0f224` và các test PG opt-in hiện hữu. Phần mới của commit này chạy `InMemoryCostLedger` (khoá `RLock` nguyên tử) cộng HTTP thật tới `MemoryStore` của `createApp`.
- Chấm bài thật khi tắt AI trong commit này kiểm chứng trên môn System Design (`sysdesign_sim` trong tiến trình); 3 môn sandbox ngoài (Algorithm/SQL/Pattern trên Linux go-judge/sandbox) `NOT_RUN_EXTERNAL_SANDBOX`.
- Khoảng hở tự bấm giờ các bước con trên happy path (`FINDING-P93-HAPPY-PATH-AUTOSTEP-LATENCY-GAP`) đã ghi ở mục 1 — cần sửa `tutor_cost_ledger.py` bổ sung bấm giờ `reserve`/`provider`/`settle` quanh `execute` và chạy lại hồi quy PG 17 container trước khi tick mục 1.

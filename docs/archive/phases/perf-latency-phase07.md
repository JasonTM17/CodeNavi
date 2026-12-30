<!-- layout: historical -->

# Phase 07 — Phân phối độ trễ theo chặng/môn, bảo toàn cửa sổ, TC-07 và biên bản cảnh báo O1

## 1. Phạm vi, nhãn bằng chứng và tệp liên quan

- **Nhãn phép đo:** `real-http-loopback-measured` — pipeline bốn chặng chạy thật bằng HTTP loopback trên `127.0.0.1` cổng `0` (không dùng cổng `8888`) trong một tiến trình Node: chặng `admission` nhận `POST`, chặng `queue` xếp hàng FIFO trên coordinator, chặng `execute` gọi worker server HTTP thật cho 3 worker `w-a`/`w-b`/`w-c`, chặng `finalize` chốt trạng thái vào kho trạng thái đọc được qua endpoint `GET` theo mã lượt.
- **Đồng hồ:** một đồng hồ monotonic duy nhất của coordinator (`process.hrtime.bigint()`); `queue` đo từ lúc enqueue tới lúc dequeue trên cùng đồng hồ; không trừ wall-clock giữa các máy.
- **Mô hình miền thuần:** `tests/spec-models/domain/latency-window-model.mjs` (phân vị nearest-rank, thống kê mô tả, kiểm bảo toàn cửa sổ, đọc ngưỡng O1 từ catalog, bộ đánh giá cảnh báo O1 kèm kế toán lượt lỗi; không I/O, không timer, không DOM).
- **Bộ đo và sinh bằng chứng:** `infra/release/perf-latency-phase07-audit.mjs` (CLI ghi JSON chuẩn và SVG; đóng mọi `http.Server`, socket và timer trong `finally`).
- **Bằng chứng máy đọc:** `infra/release/perf-latency-phase07-evidence-v1.json` (JSON chuẩn khóa sắp xếp, thụt 2 dấu cách, LF, newline cuối) gồm khối `canonical` tất định và khối `observedTimings` chứa số mili-giây đo thật.
- **Biểu đồ vector:** `infra/release/perf-latency-phase07-chart-v1.svg` (48 cột `p50`/`p95`/`p99` cho 4 môn × 4 chặng, kèm bảng biên bản cảnh báo O1; thuộc tính `data-subject`, `data-stage`, `data-metric`, `data-value-ms`).
- **Kiểm thử:** `tests/infra/perf-latency-phase07.test.mjs` (chạy `node --test --test-concurrency=1`; không đọc thư mục kế hoạch, không đọc siêu dữ liệu VCS, không ghi tệp vào kho).
- **Catalog ngưỡng đã commit:** `packages/contracts/operations/observability-slo-v1.json` (nhãn bằng chứng `simulated-model`, các ngưỡng mang trạng thái `proposed` / `proposed-o1`).

Mẫu đo gồm 48 lượt/môn × 4 môn = **192 lượt**, chia 3 pha: `before` 60 lượt (15/môn, 20/worker), `duringSlow` 36 lượt (9/môn, 12/worker), `afterRecovery` 96 lượt (24/môn, 32/worker). Mỗi lượt đi đủ bốn chặng và kết thúc ở trạng thái `completed` với verdict `AC`/`SE`/`WA`.

## 2. Đối chiếu O1 và ngưỡng cảnh báo

Trích nguyên văn các dòng O1 trong kế hoạch nội bộ (cùng nguồn được catalog đã commit tham chiếu):

- Hàng API: "p95 đọc catalog/history và xác nhận Submit tại tải mục tiêu, tách thời gian chờ chấm" và "Đề xuất ≤ 400 ms cho đọc và ≤ 750 ms cho xác nhận. Nếu vượt thì kiểm tra truy vấn, lock và kích thước phản hồi".
- Hàng Hàng đợi: "Đo riêng p95 chờ và p95 toàn trình theo J4, không mất task, hàng đợi trở lại mốc bình thường sau đợt tăng tải. Giới hạn nhận thêm khi quá tải".
- Hàng Chất lượng: "Mất kết quả hoặc trùng thưởng phải bằng 0 trong bộ thử. Tạm dừng mở rộng khi lỗi hệ thống tăng".
- Quy tắc so sánh: "Tính p95 toàn trình từ từng lượt có đủ thời điểm, không cộng p95 của các chặng." Vì vậy biểu đồ báo **từng chặng riêng** và không cộng các p95 chặng với nhau.
- Quy tắc cửa sổ cảnh báo: "p95 vượt mục tiêu O1 trong hai cửa sổ 5 phút liên tiếp, mỗi cửa sổ từ 100 mẫu hợp lệ", "Nếu thiếu mẫu báo thiếu dữ liệu, không mặc định đạt", khôi phục khi "Hai cửa sổ đủ mẫu trở lại trong ngưỡng, kiểm lại cả lỗi và lượt bị từ chối".

Ngưỡng lấy trực tiếp từ `packages/contracts/operations/observability-slo-v1.json` (`stageAlertRules`, `slo`, `alertEvaluation`):

| Mã cảnh báo | Chặng | Ngưỡng p95 (ms) | Trạng thái ngưỡng | Chủ trì |
|---|---|---:|---|---|
| `TC96_ADMISSION_SLOW` | `admission` | 750 | `proposed-o1` (neo O1 xác nhận Submit ≤ 750 ms) | `api-owner` |
| `TC96_QUEUE_SLOW` | `queue` | 5000 | `proposed` (O1 Hàng đợi chưa duyệt số ms) | `judge-scheduler-owner` |
| `TC96_EXECUTE_SLOW` | `execute` | 2000 | `proposed` | `sandbox-executor-owner` |
| `TC96_FINALIZE_SLOW` | `finalize` | 600 | `proposed` | `settlement-owner` |

Ngoài ra: tỷ lệ lỗi hệ thống tối đa `0.05` (`proposed`), số lượt mất kết quả tối đa `0`, số lần thưởng trùng tối đa `0`; quy tắc cửa sổ `windowMs = 300000`, `consecutiveWindows = 2`, `minSamplesPerWindow = 100`, phương pháp `nearest-rank`, thiếu mẫu trả `INSUFFICIENT_DATA` (không mặc định đạt). Bộ đánh giá `evaluateO1Alerts` trong phạm vi tài liệu này là **kiểm ngưỡng một lô mẫu** (`single-batch-stage-p95-threshold-check`) với điều kiện vượt nghiêm ngặt `p95Ms > thresholdMs` và `ratio > thresholdMax`; nó **không** thay thế đánh giá hai cửa sổ 5 phút liên tiếp của Prometheus/Alertmanager thật.

## 3. Phân phối độ trễ từng chặng theo môn (số đo thật trong bằng chứng đã commit)

Phương pháp phân vị nearest-rank: sắp xếp mẫu hữu hạn tăng dần, hạng `clamp(ceil(p × n), 1, n)` (1-based), giá trị `sorted[rank − 1]`; `n = 0` trả `null`. Mỗi hàng có `n = 48`; `errorCount` là số lượt lỗi của môn vẫn được tính vào phân vị (không loại khỏi mẫu). Tổng `errorCount` theo từng chặng = 4 (đúng 4 lượt lỗi: 2 `SE` + 2 `WA`).

| Môn | Chặng | n | min (ms) | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | errorCount |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| algorithm | admission | 48 | 1.29 | 1.35 | 10.14 | 11.33 | 11.33 | 0 |
| algorithm | queue | 48 | 0.35 | 2.70 | 516.02 | 3582.07 | 3582.07 | 0 |
| algorithm | execute | 48 | 8.66 | 14.36 | 416.32 | 431.74 | 431.74 | 0 |
| algorithm | finalize | 48 | 0.91 | 0.91 | 6.49 | 20.06 | 20.06 | 0 |
| sql | admission | 48 | 1.00 | 1.06 | 1.51 | 1.63 | 1.63 | 1 |
| sql | queue | 48 | 0.35 | 2.36 | 511.78 | 3178.75 | 3178.75 | 1 |
| sql | execute | 48 | 8.35 | 13.44 | 408.49 | 422.52 | 422.52 | 1 |
| sql | finalize | 48 | 0.70 | 0.71 | 2.05 | 5.74 | 5.74 | 1 |
| patterns | admission | 48 | 1.18 | 1.26 | 1.83 | 2.81 | 2.81 | 1 |
| patterns | queue | 48 | 0.38 | 3.82 | 1178.68 | 4389.38 | 4389.38 | 1 |
| patterns | execute | 48 | 6.74 | 13.53 | 415.47 | 426.96 | 426.96 | 1 |
| patterns | finalize | 48 | 0.81 | 0.81 | 2.99 | 19.78 | 19.78 | 1 |
| system-design | admission | 48 | 0.89 | 0.96 | 1.85 | 9.76 | 9.76 | 2 |
| system-design | queue | 48 | 0.35 | 2.20 | 766.64 | 4002.26 | 4002.26 | 2 |
| system-design | execute | 48 | 8.36 | 14.72 | 409.91 | 430.38 | 430.38 | 2 |
| system-design | finalize | 48 | 0.60 | 0.61 | 5.56 | 8.02 | 8.02 | 2 |

Ghi chú đọc bảng: p95/p99 `queue` và `execute` tăng cao do pha làm chậm riêng worker `w-b` (12 lượt × ~400 ms) làm các lượt xếp sau chờ trong hàng đợi; đây là độ trễ thật của mẫu đo, không phải số mô phỏng. Test kiểm mọi hàng có số hữu hạn dương và `p50 ≤ p95 ≤ p99`.

## 4. Đối chiếu số nhận — số kết thúc — còn chờ trên cùng cửa sổ

Cùng một cửa sổ monotonic bắt đầu tại mốc `0` của coordinator; mỗi ảnh chụp đối chiếu phương trình `received === completed + pending` toàn cục, từng môn và tổng chéo giữa 4 môn với toàn cục:

| Ảnh chụp | received | completed | pending | Kiểm tra | Ghi chú |
|---|---:|---:|---:|---|---|
| `mid-flight` (cuối pha `before`, đang tạm dừng điều phối) | 60 | 24 | 36 | `ok = true`, mọi cờ kiểm tra `true` | `nonQuiescent = true` (`pending = 36 > 0`); mỗi môn `15 = 6 + 9` |
| `after-slow-phase-drained` (sau khi hàng đợi pha làm chậm rút hết) | 96 | 96 | 0 | `ok = true`, mọi cờ kiểm tra `true` | mỗi môn `24 = 24 + 0` |
| `post-drain` (sau khi rút hết toàn bộ 192 lượt) | 192 | 192 | 0 | `ok = true`, mọi cờ kiểm tra `true` | mỗi môn `48 = 48 + 0` |

- Tổng theo môn luôn khớp toàn cục: `Σ received = global.received`, `Σ completed = global.completed`, `Σ pending = global.pending` ở cả ba ảnh chụp.
- Mốc monotonic tương đối trong bằng chứng đo thật: `mid-flight` kết thúc ~804,455 ms; hết pha làm chậm ~6488,588 ms; sau rút hết ~7473,627 ms; tổng thời gian audit ~8048 ms.
- Hàm `checkWindowConservation` có test phản chứng: lệch `pending` toàn cục, lệch `pending` một môn, lệch tổng chéo `received`/`completed`, thiếu môn, hoặc biên cửa sổ sai đều bị phát hiện (`ok = false` kèm vi phạm tương ứng).

## 5. TC-07 — Làm chậm một worker rồi khôi phục

- Điều khiển qua HTTP thật tới endpoint điều khiển của worker server: đặt `delayMs = 400` cho riêng `w-b` (thời gian gọi điều khiển ~5,18 ms), giữ `w-a`/`w-c` bình thường; sau pha làm chậm khôi phục `w-b` về `0` ms (thời gian gọi khôi phục ~9,41 ms). `previousDelayMs` xác nhận đúng chuyển trạng thái `0 → 400 → 0`.
- Số lượt worker xử lý theo pha (khớp giữa bộ điều phối và bộ đếm phía worker server `workerServerCountsMatchExpected = true`):

| Worker | `before` | `duringSlow` | `afterRecovery` | Tổng |
|---|---:|---:|---:|---:|
| `w-a` | 20 | 12 | 32 | 64 |
| `w-b` | 20 | 12 | 32 | 64 |
| `w-c` | 20 | 12 | 32 | 64 |

- `w-b` xử lý đủ cả ba pha (20/12/32, đều dương) và riêng trong pha làm chậm có **12 lượt** chịu độ trễ ~400 ms.
- Trung vị độ trễ `execute` (ms) theo worker/pha từ `observedTimings`:

| Worker | `before` median | `duringSlow` median | `afterRecovery` median |
|---|---:|---:|---:|
| `w-a` | 29.40 | 9.88 | 11.48 |
| `w-b` | 29.12 | 419.03 | 11.42 |
| `w-c` | 30.65 | 10.38 | 11.65 |

  Với `w-b`: `before = 29,12 ms`, `duringSlow = 419,03 ms`, `afterRecovery = 11,42 ms`; test khẳng định `afterRecovery < duringSlow` (và mức sau khôi phục trở lại gần mức nền).
- Truy vấn trạng thái giữa lúc đang làm chậm: lượt `pl07-094-patterns` (thuộc `w-b`) trả HTTP `200`, trạng thái `queued` (chấp nhận `queued` hoặc `running`, không 404/timeout) trong ~6,18 ms.
- Truy vấn trạng thái sau khi rút hết: **192/192** lượt trả HTTP `200`, `status = completed`, verdict thuộc `AC`/`SE`/`WA`, `settleCount = 1`; `traceLookupTotal = 192`, `traceLookupSucceeded = 192`, `lostTurns = 0`, `unexplainedTurns = 0`, `duplicateSettles = 0`, `uniqueTurnIdsReadable = 192`. Như vậy mọi lượt đều truy được trạng thái và số lượt không giải thích được bằng **0**.

## 6. Biên bản cảnh báo O1 (gồm cả lượt lỗi)

### 6.1. Trạng thái đo thực trên mẫu 192 lượt (`observed-sample-live-alert-state`)

| Mã cảnh báo | Chặng | Ngưỡng (ms) | p95 đo lớn nhất (ms) | Trạng thái đo |
|---|---|---:|---:|---|
| `TC96_ADMISSION_SLOW` | `admission` | 750 | 10.14 | `OK` |
| `TC96_QUEUE_SLOW` | `queue` | 5000 | 1178.68 | `OK` |
| `TC96_EXECUTE_SLOW` | `execute` | 2000 | 416.32 | `OK` |
| `TC96_FINALIZE_SLOW` | `finalize` | 600 | 6.49 | `OK` |

- Tỷ lệ lỗi hệ thống `SE`: `2/192 = 0,010417` (1,0417%) ≤ ngưỡng `0,05` → `OK` (không bắn cảnh báo). Không có cảnh báo nào bắn trên mẫu đo này (trung thực theo số đo; tổng `totalFiringAlerts = 0`).
- Kế toán lượt: `totalTurns = 192 = okTurns 188 + errorTurns 4` (cân bằng đúng); lượt lỗi được liệt kê rõ theo nhóm:
  - `SE` (2 lượt, lỗi hạ tầng): `pl07-007-system-design` (`errorClass = timeout`, worker `w-b`, pha `before`) và `pl07-066-patterns` (`errorClass = upstream_unavailable`, worker `w-a`, pha `duringSlow`).
  - `WA` (2 lượt, lỗi học viên): `pl07-107-system-design` (worker `w-c`, pha `afterRecovery`) và `pl07-165-sql` (worker `w-a`, pha `afterRecovery`), `errorClass = none`.
  - Cả 4 lượt lỗi đều đi qua `finalize` và chốt `completed` đúng 1 lần (`settledThroughFinalize = true`, `settleCount = 1`).
- Lưu ý phạm vi trung thực: mẫu là một lô đơn ngắn (48 mẫu/môn, 192 tổng) nên **chưa** phải đánh giá quy tắc production hai cửa sổ 5 phút liên tiếp ≥ 100 mẫu hợp lệ mỗi cửa sổ.

### 6.2. Đối chứng tất định bằng fixture cố định (không phụ thuộc thời gian chạy)

- Fixture **bắn cảnh báo**: 4 chặng có p95 = ngưỡng + 1 ms (751 / 5001 / 2001 / 601) → cả 4 cảnh báo chặng `FIRING`; kế toán lượt `100 = 92 đạt + 8 lỗi` (SE 6, WA 2 → tỷ lệ SE 6% > 5%) → cảnh báo tỷ lệ lỗi hệ thống `FIRING`; tổng `totalFiringAlerts = 5`.
- Fixture **hồi phục**: p95 các chặng dưới ngưỡng và `100 = 96 đạt + 4 lỗi` (SE 2 = 2% ≤ 5%, WA 2) → mọi cảnh báo `OK`, `totalFiringAlerts = 0`.
- Biên ngưỡng cho cả 4 chặng: `ngưỡng − 1` → `OK`; đúng `ngưỡng` → `OK` (điều kiện vượt là `>` nghiêm ngặt); `ngưỡng + 1` → `FIRING`.
- Biên tỷ lệ lỗi hệ thống: `5/100 = 0,05` → `OK` (không bắn); `6/100 = 0,06` → `FIRING`.
- Bộ đánh giá ném lỗi khi tổng `okTurns + errorTurns ≠ totalTurns`, khi lớp lỗi lạ, khi thiếu/hàng trùng `(môn, chặng)` — đã có test âm chứng minh.

## 7. Biểu đồ p50, p95, p99

![Biểu đồ p50, p95, p99 theo môn và chặng](../../../infra/release/perf-latency-phase07-chart-v1.svg)

- Tệp: `infra/release/perf-latency-phase07-chart-v1.svg` (vector XML thuần, không script, LF, newline cuối).
- 4 bảng môn × 4 chặng × 3 cột = **48 cột** (`<rect class="latency-bar">`), mỗi cột có `data-subject`, `data-stage`, `data-metric`, `data-value-ms` đúng 2 chữ số thập phân như `observedTimings`; trục Y dùng thang `log10(1 + ms)` để thấy cả chặng mili-giây và chặng hàng trăm mili-giây; có `<title>`, `<desc>`, chú giải `p50`/`p95`/`p99`, nhãn trục, và bảng biên bản cảnh báo O1 (kể cả dòng lượt lỗi `192 = 188 đạt + 4 lỗi`).
- Kiểm thử đối chiếu ngược: đọc thuộc tính SVG, so khớp từng giá trị với `observedTimings` đã commit, kiểm chiều cao cột tăng dần `p50 ≤ p95 ≤ p99`, và sinh lại SVG từ dữ liệu đã commit phải trùng khớp từng byte; sửa một giá trị cột bị test bắt lỗi.

## 8. Chạy lại và giới hạn chưa chạy

- Lệnh sinh lại bằng chứng: `node infra/release/perf-latency-phase07-audit.mjs --out <thư mục tạm>`; lệnh kiểm thử: `node --test --test-concurrency=1 tests/infra/perf-latency-phase07.test.mjs`.
- Chạy lại `runAudit()` cho ra khối `canonical` giống hệt từng trường (so sánh `deepStrictEqual` sau khi bỏ `observedTimings`) và `observedTimings` hợp lệ mới với mọi hàng dương, `p50 ≤ p95 ≤ p99`, `w-b` hồi phục sau làm chậm; số mili-giây đo thật thay đổi giữa các lần chạy nên chỉ nằm trong `observedTimings`, không nằm trong `canonical`.
- **NOT_RUN / PENDING_HUMAN:**
  - Prometheus scrape, Grafana dashboard, Alertmanager paging thật: `NOT_RUN`.
  - Quy tắc O1 production hai cửa sổ 5 phút liên tiếp ≥ 100 mẫu/cửa sổ: `NOT_RUN` (chỉ kiểm ngưỡng một lô + fixture tất định).
  - Phê duyệt SLO O1 bởi con người (các ngưỡng vẫn là `proposed`/`proposed-o1`): `PENDING_HUMAN`.
  - Đo tải/chi phí staging thật E01–E11, E13–E21 và kiểm tra cảnh báo trên hệ đích: `NOT_RUN`.
  - Spring live, Go worker/Python worker và hàng đợi DB thật: `NOT_RUN`.
  - Sandbox Linux bên ngoài: `NOT_RUN_EXTERNAL_SANDBOX`; GitHub Actions CI run: `NOT_RUN_CI`.

<!-- layout: historical -->

# Phase 97 / TC-97 — Năng lực và quá tải (mô hình tất định + kiểm chéo thật)

## 1. Nhãn bằng chứng, nguồn ngưỡng và phạm vi trung thực

- **Lớp bằng chứng:** `simulated-capacity-model` — mô hình discrete-event chạy hoàn toàn trên **đồng hồ ảo** (millisecond mô phỏng, PRNG `mulberry32` có seed, không đọc giờ thật hay `Math.random`). Cùng seed và options cho ra chuỗi JSON **giống hệt từng byte** (đã kiểm bằng test).
- **Module mô hình:** `infra/release/capacity-model.mjs` (pure, không side-effect khi import).
- **Bộ kiểm:** `tests/infra/load-capacity-tc97.test.mjs` (chạy mặc định bằng `node --test`, không cần Docker, không mở socket TCP, không bind bất kỳ cổng nào — cổng 8888 tuyệt đối không bị đụng).
- **Đối chiếu nguồn ngưỡng:**
  - `plan.md` của kế hoạch nội bộ (không commit, thư mục `plans/`) tại mục `<a id="phase-97">` ghi tham chiếu **2.000+ req/min contest burst**, **anti-starvation rejudge priority `50` trần ≤ 30% slot (`OJ-DRILL-04`)**, **cô lập query export 60s trên Async Read Replica (`OJ-DRILL-03`)**.
  - Bảng `### O1` (`<a id="ops">`, dòng 2158–2159) ghi: **API p95 đọc catalog/history và xác nhận Submit ≤ 400 ms và ≤ 750 ms** (đề xuất, tách thờI gian chờ chấm); hàng đợi đo **riêng p95 chờ và p95 toàn trình**, không mất task, không cộng trùng điểm, giới hạn nhận thêm khi quá tải.
  - File `reports/performance-capacity.md` trong git HEAD: **không tồn tại** (`git cat-file -e HEAD:reports/performance-capacity.md` exit 128). Bản local trong thư mục `plans/261226-1624-codenavi-judge-roadmap/reports/performance-capacity.md` **có tồn tại** và tự ghi rõ: trạng thái **0 PASS · 10 NOT_RUN**, ngưỡng 400/750 ms là **"đề xuất"**, `arrivalRatePerSecond = 0.5` và `serviceSeconds = 8` là **"giả định, không phải số đo"**, đơn giá chi phí **không được cung cấp** (`unit-prices-not-supplied`).
  - Vì vậy `targetProfile` trong mô hình mang nhãn **`assumed-target-profile`** — không gọi là "đã phê duyệt" và không gọi số liệu mô hình là số đo tải thật.
- **Contract priority thật:** `packages/contracts/judging/job-v1.schema.json` xác nhận `priority` enum `[1, 5, 10, 50]`: `1` = live contest (ưu tiên cao nhất, chạy trước), `5` = practice/game, `10` = run, `50` = rejudge nền (ưu tiên thấp nhất). Số nhỏ hơn chạy trước theo `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §5 (`judging.tasks` priority `1/5/10/50`, tránh rejudge làm đói contest). File `workers/go-runner/internal/runner/scheduler.go` là local Go slot scheduler dùng **mode-weighted round-robin** (`pickFairLocked`) và không tự diễn giải số priority; quy ước số priority thuộc tầng DB/dispatch `judging.tasks`. Tên môn trong model: `patterns` ánh xạ `design_pattern`, `sysdesign` ánh xạ `system_design`.

## 2. Cấu hình mô hình và tài nguyên giả định (`assumed-target-profile`)

| Thành phần | Giá trị mô hình | Ghi chú |
|---|---|---|
| Cửa sổ thờI gian ảo | warmup 2 phút → steady 10 phút → recovery 5 phút (ở lại tải bình thường 100%) → drain tối đa 10 phút (0 arrival mới cho tới khi rỗng) | p95 steady chỉ tính trên lượt **hoàn tất trong cửa sổ steady** và có đủ mốc thờI gian; không trộn warmup vào p95 |
| Lượng submission judge ở 100% | `840` jobs/phút (14 jobs/s) | mix cao điểm thi: `algorithm` 60%, `sql` 20%, `patterns` 10%, `sysdesign` 10% (tổng 100%); mix giờ học thường 40/30/15/15 cũng được kiểm trong test |
| Lưu lượng HTTP đọc API ở 100% | `4.500` req/phút (75 req/s) catalog/history + xác nhận submit | Tổng HTTP tại 100% vượt mốc tham chiếu 2.000 req/min; mô hình API tách xác nhận submit (không gồm chờ chấm) khỏi thờI gian chấm |
| Pool API | 5 API worker threads, hàng đợi FCFS chung cho read và submit confirm | Service read: uniform mean 30 ms (22–38 ms); service submit confirm: uniform mean 55 ms (41–69 ms) |
| Tổng slot chấm | `58` slot, chia pool riêng từng môn: `algorithm` 30, `sql` 14, `patterns` 6, `sysdesign` 8 | Pool riêng từng môn bảo đảm bão hòa môn này không chiếm slot của môn khác ("giữ băng thông cho môn khác") |
| Service time job (chiếm slot) | `algorithm` mean 2.800 ms, `sql` 3.600 ms, `patterns` 2.000 ms, `sysdesign` 4.500 ms (jitter uniform ±25%) + `cleanup` 150 ms | Slot chỉ được giải phóng khi job hoàn tất cả cleanup — `activeSlotsAtEnd = 0`, `slotLeakCount = 0` sau pha drain |
| Limiter giới hạn nhận việc (theo từng môn) | `maxQueueDepthByPillar`: `algorithm` 80, `sql` 120, `patterns` 25, `sysdesign` 30; `maxOldestJobAgeMs` = 45.000 ms | Vượt ngưỡng hàng đợi môn hoặc tuổi job lâu nhất của môn thì từ chối bài mới của môn đó (`rejectedOverLimit`), tiếp tục phục vụ job đã nhận |
| Background rejudge | Priority `50` đi vào hàng đợi nền riêng từng môn (trần 120 job nền chờ/môn; bài nền dư bị hoãn `deferredArrivals`, không làm chèn foreground vào hàng đợi foreground) | Foreground `priority` 1/5/10 luôn được chọn trước `priority` 50; trần 30% kiểm thêm bằng slot-ms |
| Cost model | `usdPerSlotMs = 0.00000012` ($0.00012/slot-giây), `apiOverheadUsdPerRequest = 0.000001` | **Giá giả định mô hình (`assumed-model-unit-price-not-cloud-bill`), tuyệt đối không phải hóa đơn cloud** |

Công thức các chỉ số:
- `readP95Ms` = nearest-rank p95 độ trễ (kết thúc − đến) của các HTTP request đọc catalog/history hoàn tất trong steady window.
- `submitConfirmP95Ms` = nearest-rank p95 độ trễ xác nhận API Submit (được nhận `202` trong mô hình) hoàn tất trong steady window — **không cộng thờI gian chờ chấm**.
- `judgeWaitP95Ms` = p95 của `(startedAt - arrivedAt)` trên các foreground job hoàn tất trong steady window; `judgeEndToEndP95Ms` = p95 của `(completedAt - arrivedAt)` trên **cùng tập job đó** (không lấy tổng hai p95).
- `rejectionRatePct` = `rejectedOverLimit / totalArrived × 100`.
- `costPerJob` = `(steadySlotMsConsumed × usdPerSlotMs + steadyApiRequests × apiOverheadUsdPerRequest) / steadyStateCompletedCount`.
- `backlogDrainTimeMs` = số ms ảo kể từ lúc bắt đầu recovery (về tải bình thường 100%) tới khi hàng đợi foreground của **mọi** môn xuống ≤ 2 job duy trì 1 giây ảo; nếu ở mốc recovery đã không tích backlog vượt ngưỡng thì ghi `0`. Sau cửa sổ recovery chạy thêm pha drain 0 arrival để **mọi job đã nhận đều có kết quả cuối** (`unfinishedAcceptedJobsAtEnd = 0`).
- `saturationReached` = `true` khi trong steady xuất hiện từ chối limiter (`rejectedOverLimit > 0`) hoặc tuổi job chờ lâu nhất vượt ngưỡng bão hòa mô hình (30.000 ms).

## 3. Bảng kết quả 50% / 100% / 150% tải mục tiêu (số mô hình từ lượt chạy seed cố định)

Bảng dưới đây là số thật do mô hình xuất ra (file bằng chứng máy đọc lưu ở `plans/261226-1624-codenavi-judge-roadmap/reports/phase-97-tc97-model-evidence.json` — thư mục gitignored, chỉ nhắc bằng chữ, không link):

| Chỉ số | 50% tải mục tiêu | 100% tải mục tiêu | 150% tải mục tiêu |
|---|---:|---:|---:|
| `readP95Ms` (đọc API, ms) | 37.418 | **68.886** | 108.738 |
| `submitConfirmP95Ms` (xác nhận Submit, ms) | 67.561 | **67.572** | 103.554 |
| `judgeWaitP95Ms` (chờ hàng đợi chấm, ms) | 47.778 | 706.854 | 43.011.738 |
| `judgeEndToEndP95Ms` (toàn trình, ms) | 4.722.983 | 5.273.686 | 46.806.842 |
| `throughputCompletedPerMin` (tổng, job/phút) | 422.300 | 849.000 | 1.064.500 |
| Throughput theo môn (job/phút: alg / sql / patterns / sysdesign) | 255.8 / 85.6 / 40.9 / 40.0 | 513.7 / 164.5 / 87.1 / 83.7 | 610.8 / 224.5 / 125.5 / 103.7 |
| `totalArrived` / `acceptedCount` / `completedJobs` | 9.234 / 9.234 / 9.234 | 14.391 / 14.391 / 14.391 | 19.360 / 17.016 / 17.016 |
| `rejectedOverLimit` / `rejectionRatePct` (%) | 0 / 0.000% | 0 / 0.000% | 2.344 / **12.107%** |
| `costPerJob` (USD giả định mô hình/job hoàn tất) | 0.000438413 | 0.000461849 | 0.000457589 |
| `maxSteadyQueueDepth` (đỉnh hàng steady; đỉnh toàn chương trình) | 4 (16) | 18 (20) | 200 (200) |
| `maxJobAgeMs` (tuổi job chờ max quan sát toàn chương trình, ms) | 4.729,581 | 16.623,242 | 48.091,547 |
| `saturationReached` | `false` | `false` | **`true`** |
| Backlog tại mốc bắt đầu recovery (job đang chờ) | 0 | 10 | 154 |
| `backlogDrainTimeMs` (sau khi tải về 100%) | 0 ms (không tích backlog) | 46.488,816 ms (~46,49 s) | 61.915,287 ms (~61,92 s) |
| Đối chiếu O1 100%: `readP95Ms <= 400` (`readMet`) | true (cũng đạt) | **true** | (ngoài phạm vi O1) |
| Đối chiếu O1 100%: `submitConfirmP95Ms <= 750` (`submitMet`) | true | **true** | (ngoài phạm vi O1) |
| `lostAcceptedJobs` / `unfinishedAcceptedJobsAtEnd` / `duplicateSettlements` | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

**Kế toán warmup tách biệt (không trộn vào p95 steady):**
- 50%: `warmupArrivedCount = 887` = `862` hoàn tất ngay trong warmup + `25` hoàn tất sau biên warmup + `0` bị từ chối (`warmupCohortAccounted = 887`); `steadyStateCompletedCount = 4.223`. Tổng `completedJobs` luôn bằng tổng 4 bucket hoàn tất theo pha (`warmup + steady + recovery + drain`).
- 100%: `warmupArrivedCount = 1.683` = `1.634` hoàn tất trong warmup + `49` hoàn tất sau biên + `0` bị từ chối; `steadyStateCompletedCount = 8.490`, tổng `completedJobs = 14.391` = `acceptedCount`.
- 150%: `warmupArrivedCount = 2.516` = `2.063` hoàn tất trong warmup + `219` hoàn tất sau biên + `234` bị limiter từ chối trong warmup (`2.063 + 219 + 234 = 2.516`); `steadyStateCompletedCount = 10.645`, `acceptedCount = 17.016`, `rejectedOverLimit = 2.344` (`17.016 + 2.344 = 19.360 = totalArrived`).

> Ghi chú đọc bảng: ngưỡng O1 400 ms / 750 ms trong plan là **đề xuất** cho API đọc và xác nhận Submit tại tải mục tiêu, không phải ngưỡng p95 chờ chấm hay p95 toàn trình (ngưỡng J4 cho p95 chờ/toàn trình chưa được duyệt). Ở mô hình này ngay cả ở 150% limiter giữ được API nhận/xác nhận nhanh (`readP95` 108,7 ms, `submitConfirmP95` 103,6 ms) trong khi hàng đợi chấm bị cắt tải để bảo vệ slot và 0 job đã nhận bị mất.

**Tại 100%, đối chiếu O1 trong mô hình:** `readMet = true` (68,886 ms ≤ 400 ms) và `submitMet = true` (67,572 ms ≤ 750 ms) → `met = true` **trong mô hình**. Đây **không phải** kết luận staging hay production đạt O1 — hàm `evaluateO1` tính trực tiếp từ số đo mô hình và được kiểm phản chứng ở mục 5.

## 4. Kịch bản quá tải đột biến, mất 50% worker SQL, chống đói rejudge và cô lập export

### 4.1 Quá tải 150% cộng burst 200% trong 60 giây cuối steady

Chạy `loadPct = 150` kèm burst `200%` trong 60s mô phỏng cuối steady với limiter bật:
- `rejectedOverLimit = 2.673` (`rejectionRatePct = 13,501%`), `totalArrived` = tổng accepted + rejected đúng kế toán.
- `lostAcceptedJobs = 0`, `unfinishedAcceptedJobsAtEnd = 0` (mọi job đã nhận chạy xong sau pha recovery + drain), `duplicateSettlements = 0`.
- `successCount = completedJobs = 17.125`, `scoreAwards = settledLearnerJobs = 17.125` và `scoreAwards ≤ settledJobs` — **không cộng từ chối là thành công và không nhân đôi điểm**.

### 4.2 Giảm pool slot SQL xuống 50% (14 → 7 slot) từ phút ảo thứ 3 trong 4 phút (180s → 420s)

Chạy ở 100% tải mục tiêu liên tục, cửa sổ baseline 120–180s (phút 2–3), cửa sổ suy giảm 180–420s (4 phút), phục hồi pool SQL lúc 420s:

| Môn | Throughput trước suy giảm (job/phút) | Throughput trong suy giảm (job/phút) | Thay đổi (%) | Số job môn hoàn tất trong suy giảm | Số bị limiter từ chối trong suy giảm |
|---|---:|---:|---:|---:|---:|
| `algorithm` | 536,000 | 489,250 | −8,722% | 1.957 | 0 |
| `sql` | 172,000 | 112,000 | **−34,884%** | 448 | 171 |
| `patterns` | 81,000 | 88,500 | +9,259% (nhiễu Poisson cửa sổ) | 354 | 0 |
| `sysdesign` | 85,000 | 79,250 | −6,765% | 317 | 0 |

- Pool SQL giảm từ **14 xuống 7 slot** đúng 50% trong đúng 4 phút ảo rồi khôi phục về 14.
- `otherPillarsCompletedDuringDegradation = 2.628 > 0`, `otherPillarsRejectedDuringDegradation = 0` — các môn khác vẫn được phục vụ bình thường nhờ pool slot tách riêng; chỉ SQL bị hạ năng lực và limiter SQL nhận tồn nhẹ (`sqlRejectedDuringDegradation = 171`) để giữ hàng đợi không phình vô hạn.
- `sqlBacklogAtRestore = 40` job, `maxSqlQueueDepthDuringDegradation = 51`, **`sqlBacklogDrainTimeMs = 29.718,161 ms` (~29,72 s)** sau khi khôi phục slot SQL về 14.
- `lostAcceptedJobs = 0`, `unfinishedAcceptedJobsAtEnd = 0`, `duplicateSettlements = 0`, `successCount = completedJobs = 11.624`, `scoreAwards = settledLearnerJobs = 11.624`.

### 4.3 Anti-starvation rejudge (`priority 50` ≤ 30% slot-ms, `OJ-DRILL-04`)

- Tải foreground ở 60% tải mục tiêu (để khoảng trống slot đủ lớn nếu bỏ trần thì rejudge nền chiếm > 30%) + bão rejudge nền offer `1.800` job/phút. Định nghĩa trọng số: mô hình chọn foreground priority `1/5/10` trước, chỉ chạy rejudge `priority = 50` khi còn slot trống của pool môn và **ngân sách slot-ms cho phép**.
- **Công thức trần slot-ms chặt chẽ:** gọi `F` là tổng slot-ms cấp cho job foreground và `R` là tổng slot-ms cấp cho job priority `50` có `startedAt` nằm trong steady window. Khi cap = `c < 100`, cổng dispatch chỉ cho phép bắt đầu thêm một job rejudge có độ dài `dur` nếu:
  `R + dur <= (c / (100 - c)) × F`.
  Theo đại số, khi `k = c/(100-c)` thì `R'/(F+R') <= k/(1+k) = c/100` tại **mọi thờI điểm**. Báo cáo `rejudgeSlotMsRatio = R / (F + R)` (slot-work cấp trong cửa sổ ổn định) và cũng báo kèm tỉ lệ slot-ms tiêu thụ theo thờI gian thực chạy (`wallClockConsumedSlotMsSteady`) để đối chiếu minh bạch.
- **Kết quả với `rejudgeCapPct = 30`:** `R = 6.996.206` slot-ms, `F + R = 23.325.484` slot-ms → `rejudgeSlotMsRatio = 0,299938` (**29,9938% ≤ 30%**). Tỉ lệ theo slot-ms tiêu thụ tường minh trong cửa sổ = 30,1217% (chênh lệch biên do một phần job nền khởi động cuối warmup chạy giao thoa vài giây đầu steady; chỉ số cấp phát slot-work chính thức đạt ≤30%). Hoàn tất `7.232` job nền; foreground vẫn chạy `510,4` job/phút (baseline không rejudge là `501,1` job/phút — tức 101,9% baseline, không sụt throughput), `foregroundProgressContinues = true`, `lostAcceptedJobs = 0`, `unfinishedAcceptedJobsAtEnd = 0`.
- **Phản chứng tắt trần (`rejudgeCapPct = 100`):** `rejudgeSlotMsRatio = 0,53875` (**53,875% > 30%**) → cổng kiểm trần 30% báo FAIL cho cấu hình không bật trần (chứng minh cổng không rubber-stamp).

### 4.4 Cô lập query export ≤ 60s trên Async Read Replica (`OJ-DRILL-03`)

- Hàm policy thuần `evaluateExportRoutingPolicy` bắt buộc: `target === 'async-read-replica'` (từ chối `primary` và mọi pool ghi/transaction), `transactional !== true`, `timeoutMs` trong `(0, 60000]` ms, `hotStandbyFeedback === false` (theo `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §7 và `OJ-DRILL-03`).
- Mô phỏng query nặng chạy trên pool replica riêng 4 connection (query kéo dài 55s, timeout policy 60s, chiếm ~45,83% pool replica): primary API `readP95` nền 67,710 ms so với 68,338 ms khi có export chạy đồng thờI — chênh lệch mô hình `+0,628 ms` (mô phỏng chỉ cộng giả định nhỏ 0,3 ms chi phí giao thoa WAL; export không chiếm thread API primary hay slot chấm) → `primaryReadWithinO1 = true`.
- **Đây là mô hình mô phỏng**, chưa đo replication lag, buffer/IO lock hay CPU thật của cụm PostgreSQL có Async Read Replica.

### 4.5 Mô hình tĩnh dung lượng HikariCP / PgBouncer (`static-pool-model-not-measured`)

Công thức kiểm (mô hình tĩnh, **chưa đo cụm PG thật**):
- Server-side (PgBouncer `pool_mode=transaction`): `totalServerConnections = pgbouncerPoolSize × pgbouncerInstances × activeDbUserPools + directAdminConnections` phải thỏa **`totalServerConnections <= maxConnections − superuserReserved − replicationReserve`**.
- Client-side (Spring → PgBouncer): `totalHikariClientConnections = hikariApiMax × apiInstances + hikariWorkerMax × workerInstances <= pgbouncerMaxClientConn`. Trong transaction pooling, số socket Hikari client được multiplex trên ít kết nối server PgBouncer hơn (đây là lý do không lấy `sum(Hikari max × instances)` nhân thẳng vào `max_connections` của PG khi đi qua PgBouncer).
- Giá trị khởi đầu tham chiếu `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §7: Hikari API `max=16, min=4, timeout=3000ms`, Worker `max=8, timeout=2000ms`; PgBouncer `default_pool_size=25`, `max_client_conn=500`, `prepareThreshold=0`.

Bảng thử với `maxConnections = 300`, `superuserReserved = 3`, `replicationReserve = 10` → ngân sách server khả dụng = **287**:

| Cấu hình ví dụ | Hikari API (inst × max) | Hikari Worker (inst × max) | PgBouncer (`pool_size` × inst) | `totalServerConnections` (server PG) | Hikari client tổng vs `max_client_conn` (500) | Kết quả kiểm | Nếu nối Hikari trực tiếp không PgBouncer (server PG cần) |
|---|---|---|---|---:|---|---|---:|
| ADR starting (`api=4×16`, `worker=6×8`, pool 25×2, admin 4) | 4 × 16 | 6 × 8 | 25 × 2 | **54** ≤ 287 | 112 ≤ 500 | **PASS** | 116 ≤ 287 (vừa) |
| Fleet lớn hơn (`api=12×16`, `worker=20×8`, pool 25×2) | 12 × 16 | 20 × 8 | 25 × 2 | **54** ≤ 287 | 352 ≤ 500 | **PASS** | 356 > 287 (vượt nếu bỏ PgBouncer) |
| PgBouncer `pool_size × instances` quá ngân sách (80 × 4) | 4 × 16 | 6 × 8 | 80 × 4 | **324** > 287 | 112 ≤ 500 | **FAIL** (`serverConnectionsWithinBudget = false`) | — |
| Hikari client vượt `max_client_conn` (`hikariApiMax=100 × 10`) | 10 × 100 | 6 × 8 | 25 × 2 | 54 ≤ 287 | 1.048 > 500 | **FAIL** (`clientConnectionsWithinPgBouncer = false`) | — |

## 5. Các phản chứng (negative tests) chứng minh cổng không viết để luôn pass

| Phản chứng chạy thật trong test | Kết quả quan sát | Kết luận cổng |
|---|---|---|
| `apiServiceMultiplier = 2` (nhân đôi service time API ở 100% tải) | `readP95Ms` tăng từ **68,886 ms lên 122.368,73 ms**, `submitConfirmP95Ms` = 122.753,486 ms (API quá tải: offered load vượt 5 threads) | `readMet = false`, `submitMet = false`, `o1.met = false` — **PASS test phản chứng** (chứng minh `met` không hardcode) |
| `evaluateO1` biên 400,001 / 750,001 ms | `readMet = false` ở 400,001; `submitMet = false` ở 750,001; 400,000 và 750,000 vẫn pass | Toán học đúng ngưỡng `<=` |
| Option lỗi `countRejectionAsSuccess = true` ở tải 150% | `completedJobs = 17.016`, `rejectedOverLimit = 2.344` bị cộng thành `successCount = 19.360` | `validateCapacityResult` trả **`status: 'FAIL'`** với lỗi `"successCount(19360) !== completedJobs(17016)..."` và `"countRejectionAsSuccess produced 2344 fake successes"` |
| Giả mạo `lostAcceptedJobs = 2` hoặc `duplicateSettlements = 1` trên kết quả hợp lệ | Validator bắt lỗi ngay | Trả `status: 'FAIL'` |
| Tắt trần rejudge (`rejudgeCapPct = 100`) | `rejudgeSlotMsRatio` = **53,875% > 30%** | Cổng `ratio <= 0.30` trả fail |
| Policy export chạy trên `primary`, `timeoutMs = 60.001` (hoặc 0), `transactional = true`, `hotStandbyFeedback = true` | Tất cả trả `allowed = false` kèm lý do cụ thể | Policy chặn đúng rủi ro `OJ-DRILL-03` |
| Sizing PgBouncer `80 × 4` vượt ngân sách server hoặc Hikari vượt `max_client_conn` | `pass = false` với cờ từng chặng false | Công thức pool kiểm đúng hai phía client/server |

## 6. Phân tích lý thuyết và lệnh đề xuất cho phần hạ tầng chưa chạy (toàn bộ `NOT_RUN`)

Phạm vi dưới đây **chưa được chạy trên hệ thật** trong buổi làm này — **không có số đo giả**:

1. **Đo tải HTTP thật 2.000+ req/min** trên API đang chạy (Node hiện tại hoặc target Spring) + PostgreSQL thật, và p95 đọc 400 ms / xác nhận 750 ms trên staging production-like thật: **`NOT_RUN`**.
   - Đề xuất lệnh khi có staging cô lập riêng (không bao giờ nhắm vào cổng 8888 của máy dev):
     ```bash
     # Chạy từ máy load-gen trỏ tới host:port staging riêng đã được phê duyệt (ví dụ biến STAGING_BASE_URL):
     k6 run -e BASE_URL="$STAGING_BASE_URL" staging-approved-o1-contest-burst-script.js
     ```
2. **Tốc độ ghi WAL `zstd` và autovacuum dead tuples** trên `records`/`tasks` (`fillfactor=80/75`): **`NOT_RUN`**. Đề xuất truy vấn đo trước/sau 10 phút tải trên staging:
   ```sql
   SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), :lsn_start) AS wal_bytes_delta;
   SELECT relname, n_dead_tup, n_live_tup, last_autovacuum, autovacuum_count
   FROM pg_stat_user_tables WHERE relname IN ('records', 'tasks');
   ```
3. **Tranh chấp `SKIP LOCKED` vs `pg_advisory_xact_lock` trên PostgreSQL thật:** **`NOT_RUN`**.
   - Lý thuyết ngắn: claim hàng đợi `judging.tasks` bằng `SELECT ... FOR UPDATE SKIP LOCKED LIMIT :batch` (đúng mục 5 group 19A) để nhiều worker lấy các task khác nhau mà không chờ hàng đợi khóa, giao dịch ngắn chỉ giữ trong lúc claim/lease, không giữ TX suốt thờI gian chạy sandbox. `pg_advisory_xact_lock` chỉ phù hợp khóa theo khóa nghiệp vụ (ví dụ quota Tier-1 per-user `domainId + uid`) và tự nhả khi kết thúc transaction ngay cả qua PgBouncer transaction mode (tuyệt đối không dùng session `pg_advisory_lock` qua PgBouncer `transaction`). Nếu nhầm advisory lock cho queue chung sẽ gây serialization bottleneck; nếu `SKIP LOCKED` không kèm index đúng priority sẽ quét bảng.
   - Lệnh kiểm đề xuất trên staging: `pgbench` với kịch bản 32–128 client claim task đồng thờI, so `pg_stat_database.deadlocks`, `pg_stat_statements` mean_exec_time, p95 claim latency và `count(*)` task bị double-claim (kỳ vọng = 0).
4. **Đơn giá hạ tầng thật (CPU/RAM/lưu trữ/cloud)** và ngân sách tháng đã phê duyệt: **`NOT_RUN`** — mọi giá trị tiền trong mô hình này là `assumed-model-unit-price-not-cloud-bill`.

## 7. Đề xuất trạng thái checklist Phase 97 (controller quyết định cập nhật)

File kế hoạch `phase-97-load-capacity.md` và `plan.md` không được subagent này sửa. Đề xuất phạm vi tick như sau:

| Mục checklist Phase 97 | Đề xuất | Ghi chú phạm vi chính xác |
|---|---|---|
| Mô hình hóa giờ học thường, đầu giờ thi và dồn nộp cuối giờ. Tăng tải từng bậc theo tỷ lệ môn, ghi độ dài hàng, tuổi job và chi phí mỗi lượt | **Tick được có điều kiện (mô hình)** | Mô hình hóa 2 mix (giờ học thường 40/30/15/15, cao điểm thi 60/20/10/10) + 50/100/150% tải mục tiêu + burst 200%/60s, ghi `maxQueueDepth`, `maxJobAgeMs`, `costPerJob`; nhãn `simulated-capacity-model` |
| Giảm một nhóm worker, đo thờI gian thoát tồn và khả năng phục vụ môn khác | **Tick được trong phạm vi mô hình** | SQL 14→7 slot 4 phút từ phút ảo thứ 3, `sqlBacklogDrainTimeMs = 29,72s`, các môn khác vẫn phục vụ 2.628 job và 0 từ chối |
| Có giới hạn nhận việc theo môn, điểm bão hòa đo được và không mất hoặc cộng trùng điểm khi hồi phục | **Tick được trong phạm vi mô hình** | Limiter theo môn (`queueDepth`/`oldestJobAgeMs`), 150% `saturationReached=true`, `lostAcceptedJobs=0`, `duplicateSettlements=0` |
| TC-97: Chạy 3 mức 50%, 100%, 150% tải mục tiêu đã duyệt, tách khởi động khỏi ổn định; tại 100% đối chiếu p95 đọc 400 ms, xác nhận 750 ms theo O1 đề xuất; vượt tải 0 lượt đã nhận mất, không tính từ chối là thành công | **Một phần — giữ lưu ý phạm vi mô hình, phần đo staging thật giữ mở** | Đã chạy mô hình 3 mức và đối chiếu O1 mô hình đạt (68,886 ms / 67,572 ms) với negative tests thật; nhưng "tải mục tiêu đã duyệt" chưa có văn bản duyệt (`assumed-target-profile`) và chưa đo tải thật trên staging |
| Bàn giao bằng chứng: Bảng throughput, p95, tỷ lệ từ chối, chi phí trên lượt và điểm giảm tải từng môn | **Tick được cho bằng chứng mô hình** | Bảng đầy đủ ở mục 3–4 + JSON evidence local `phase-97-tc97-model-evidence.json` |
| Đo tải thật trên staging HTTP 2.000+ req/min, WAL zstd, autovacuum, `SKIP LOCKED` thật, pool Hikari/PgBouncer trên PG thật, phê duyệt đơn giá | **Giữ mở (`NOT_RUN`)** | Chưa chạy hạ tầng thật |

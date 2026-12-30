<!-- layout: historical -->

# Phòng lab mô phỏng System Design — Phase 72 và Phase 73 (TC-72 / TC-73)

Tài liệu mô tả gói đóng 5 mục checklist đang mở của Phase 72 và Phase 73 bằng **engine mô phỏng thật** (`simulateArchitecture` trong `packages/judge-sysdesign/src/simulator.ts`) kết hợp **kiểm chứng DOM và bàn phím trên Chrome thật** (`playwright-core`). Tất cả kịch bản chạy với `purpose: 'run'` và chỉ dùng **public wave** (`publicWaves`, `visibility: 'public'`), tuyệt đối không lộ `waveId` ẩn hoặc `crashReport`.

## 1. Phạm vi bằng chứng và ranh giới `NOT_RUN`

| Tầng kiểm chứng | Trạng thái | Phạm vi cụ thể |
| --- | --- | --- |
| Domain pure ESM + engine mô phỏng TS thật | `PASS` | `apps/web/src/domain/sysdesign/simulation-labs.mjs` tái dùng `simulation-ledger.mjs`; engine chạy thật trên public wave, `hiddenWaves = []` |
| Chrome thật (Chromium qua `playwright-core`) — DOM render, Tab / Space / ArrowRight / Enter | `PASS` | Chạy trên origin ảo `http://syslab72.test` qua `context.route` chặn toàn bộ request: **0 socket lắng nghe**, **0 request ra ngoài**, **0 lỗi `pageerror` / console error**, đóng context và browser trong `finally` |
| Engine audit canonical JSON | `PASS` | `infra/release/sysdesign-labs-audit.mjs` sinh JSON deterministic (UTF-8, LF, khóa sắp xếp, đúng 1 dấu newline cuối, không timestamp/wall-clock) tại `infra/release/sysdesign-labs-audit-v1.json`; sinh lại ở thư mục tạm cô lập byte-identical |
| Người học thật / hiểu bài của người học thật (human comprehension study) | `NOT_RUN` | Chưa có nghiên cứu định tính/định lượng với người học thật; tick checklist chỉ tuyên bố hành vi UI kỹ thuật trên Chrome |
| Docker Compose, thiết bị vật lý, Mongo production, worker Go | `NOT_RUN` | Không đụng Docker, không mở cổng 8888, không chạm hạ tầng thật |
| Spring sandbox / Phase 52 G6 certification | `NOT_RUN` | Gói này không thay thế chứng nhận G6 hay chấm điểm Spring/Java |

Các test của gói không đọc thư mục kế hoạch (`plans`) và không đọc `.git`. Lệnh chạy lại trên cây sạch `git archive HEAD`:

- `node --test tests/infra/sysdesign-labs-tc72-73.test.mjs`
- `node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs`
- `node --test tests/infra/system-curriculum-tc75.test.mjs tests/infra/sysdesign-learning-tc70-74.test.mjs tests/infra/sysdesign-reachability-u17b.test.mjs`
- `node infra/scripts/gates/boundaries.mjs`
- `node infra/scripts/gates/check-doc-links.mjs docs/system-labs-tc72-73.md`

### Thành phần mới (không sửa file tracked có sẵn)

- `apps/web/src/domain/sysdesign/simulation-labs.mjs` — pure ESM domain: guard privacy, bảng tick, tiêu chí hạng sao, bảo toàn hàng đợi, gate giả thuyết, mô hình SVG và bảng chi phí/RTO. Không import `node:*`, không chạm DOM/network lúc import, không `Math.random` hay `Date.now`.
- `apps/web/src/components/system-design/simulation-labs-view.mjs` — view HTML string + hàm `mountSimulationLabs` gắn sự kiện DOM thật. Chỉ import một chiều từ `components` sang `domain` (đúng ADR 0009).
- `infra/release/sysdesign-labs-audit.mjs` và `infra/release/sysdesign-labs-audit-v1.json` — script build audit và JSON bằng chứng canonical. Hỗ trợ `node infra/release/sysdesign-labs-audit.mjs --out <dir>` để sinh lại ra thư mục khác.
- `tests/infra/sysdesign-labs-tc72-73.test.mjs` — `node:test`, mặc định **0 skipped**, chạy Chrome thật bằng bàn phím.

## 2. Phase 72 — bảng tick, hạng sao và gate bảo toàn

### 2.1. P72-1: Bảng `<table>` theo tick và điều kiện hạng sao

Dữ liệu tick lấy từ màn `06-order-outbox-reliability`, public wave `wave-checkout-steady` nguyên bản (tải 1000 RPS, `readRatio = 0.3`), chạy trên topology xuất phát từ reference và đổi đúng 2 trường để tạo tràn hàng đợi thật (`message_queue.config.queueMaxDepth = 1000`, `worker_pool.replicas = 1`), kết quả `WA QUEUE_BACKLOG_OVERFLOW` (chi phí `268 USD/tháng`).

Bảng DOM `#tick-table` có các cột riêng biệt với nhãn đơn vị rõ ràng:

| Cột `data-col` | Nguồn số liệu | Giá trị mẫu (tick 2) | Đơn vị |
| --- | --- | --- | --- |
| `inflowRps` | `timeline[i].rps` | `1000` | RPS |
| `deliveredRps` | `timeline[i].deliveredRps` | `900` | RPS |
| `queueEnd` | `timeline[i].queueDepth` | `500` | đơn vị tồn queue |
| `errorRate` | `timeline[i].errorRate` | `0.1` | tỉ lệ `[0,1]` |
| `droppedRps` | `timeline[i].droppedRps` | `100` | RPS (tách khỏi `errorRate`) |
| `monthlyCostUsd` | `run.monthlyCostUsd` | `268` | USD/tháng (chi phí mức cấu hình, không phải giá riêng một tick) |
| `p95LatencyMs` | `timeline[i].p95LatencyMs` | `37.644` | ms |
| `meanLatencyMs` | `null` + `data-status="unavailable_without_raw_samples"` | `N/A (thiếu mẫu thô)` | ms — **không lấy p50 hay p95 thay mean** |

Các bảo đảm kỹ thuật:

- **Không trộn `peakUtilization` mức wave vào tick**: mọi row của `buildTickTableModel` không có key `peakUtilization`; test kiểm cả object lẫn DOM header/text.
- **p95 khác mean**: engine preview không xuất mẫu trung bình từng tick nên cột mean ghi rõ thiếu mẫu thô (`null`), tuyệt đối không mượn `p50LatencyMs` (23.702 ms) hoặc p95 điền vào. Trong panel mở khóa, mean thật (`successMeanMs = 30.9 ms`) được tính bằng trung bình cộng **mẫu thô thành công**, tách hẳn cột/field với `successP95Ms = 45 ms`.
- **Tiêu chí hạng sao 1★ / 2★ / 3★**: lấy từ `spec.sla` (`hardBudgetUsd = 400`, `silverBudgetUsd = 350`, `goldBudgetUsd = 310` USD/tháng) đúng luật trong engine: `verdict === 'AC' && sloMet` và `monthlyCostUsd <= ngưỡng budget`. Mỗi hạng render `data-pass` (đạt ngưỡng hạng) và `data-achieved` (đúng số sao engine đang đạt, ở run WA là `0`), kèm `data-met` từng điều kiện và `<span>` giá trị hiện tại/ngưỡng. DOM Chrome đã đối chiếu từng ô với JSON và run engine tính mới.

### 2.2. P72-2: Gate bảo toàn trước khi mở percentile và chi phí

- **Cùng đơn vị**: mọi số hạng trong gate đã quy đổi sang `requests` qua `requests = RPS × tickDurationSec`. Engine cộng RPS mỗi bước tick và không khai `tickDurationSec`, nên mô hình ghi rõ `tickDurationAssumedByCaller: true`, `tickDurationSec = 1` kèm công thức chuyển đổi trên DOM (`#conservation-unit-note`).
- **Đối soát engine thật 8/8 tick**: dòng queue thật từ topology trên có `queueInflowRps = 700` RPS (suy từ `legitDynamicRps × writeRatio`, app không nghẽn) và `servedQueueRps = 500` RPS (công suất `worker_pool` t1 = 500 RPS × 1 replica), trần `queueMaxDepth = 1000`. Chuỗi `queueDepth` quan sát được là `200, 400, 500, 500, 500, 500, 500, 500`; `reconcileTimelineConservation` cho `allEvaluatedConserved = true`, `conservedTicks = 8/8`, `delta = 0` từng tick, đồng thời kiểm chứng thêm `served = min(queueStart + inflow − dropped, workerCap)` từng tick. Ví dụ chuẩn `10 + 100 − 80 − 5 = 25` và ca lệch `30` (`delta = 5`) nằm trong mô hình tham chiếu.
- **Tương tác bàn phím thật (Tab + gõ phím + Enter)**:
  - Trước khi đạt: `#percentile-panel` và `#cost-panel` **không tồn tại trong DOM** (`locator.count() === 0`), `#conservation-gate` có `data-unlocked="false"`.
  - Người thao tác Tab tới `#conservation-answer`, gõ giá trị sai `507` (đúng là `500`) rồi `Enter`: form bị từ chối (`data-correct="false"`), `#conservation-delta` hiển thị `data-delta="7"` và `data-highlight="mismatch"` kèm feedback rõ lý do; hai panel vẫn vắng mặt. Gõ `'abc'` cũng bị từ chối (`data-highlight="invalid"`).
  - Tab/gõ giá trị đúng `500` rồi `Enter`: `data-unlocked` đổi thành `'true'`, hai panel được **render mới** theo thứ tự DOM `#conservation-gate` → `#percentile-panel` → `#cost-panel` (kiểm bằng `compareDocumentPosition` với `DOCUMENT_POSITION_FOLLOWING`) và `isVisible() === true`.
- **Tách mẫu lỗi khỏi mẫu thành công**: panel percentile hiển thị số lượng rõ ràng `successCount = 20` và `errorCount = 5` (5 mẫu lỗi gồm 2 mẫu có trường latency `0 ms` và các mẫu timeout 999–1500 ms). p95 chỉ tính nearest-rank trên tập thành công (`successP95Ms = 45 ms`, khác mean thật `30.9 ms`), `errorP95Ms = 1500 ms` ghi nhãn riêng; mẫu lỗi 0 ms không lọt vào `successCount`. Vector mẫu này ghi rõ nguồn là `audit_constructed_sample_vector_for_separation_gate_math...` (vector mẫu kiểm toán để chứng minh toán tách mẫu, không mạo nhận là trace từng request của engine). p95 của wave công khai engine hiển thị riêng (`engineSummaryP95Ms = 37.644 ms`), và p95 hợp nhất giữa các wave khi không có mẫu thô trả trạng thái `unavailable_from_percentiles` (`pooledWaveP95Ms = null`) — **không bao giờ lấy trung bình cộng p95** (kiểm thêm ca mẫu thô thật ra 200 ms thay vì trung bình p95 125 ms).

### 2.3. Các guard liên quan Phase 72

- `percentChange(0, x)` trả `percent: null`, `reason: 'ZERO_BASELINE'`, không sinh `Infinity`.
- `compareSimulationAB` khóa so sánh khi `revisionId` khác (`REVISION_MISMATCH`), `executorVersion` khác (`EXECUTOR_VERSION_MISMATCH`) hoặc seed/wave-input đổi (`SEED_OR_INPUT_CHANGED`); khi khóa `rows = []`, `chartVisible = false`. Chỉ khi trùng meta mới so sánh (`firstViolatingTickA = null`, `firstViolatingTickB = 2` trên cặp reference so với topology tràn queue).
- `assertPublicPreview` ném lỗi mã `HIDDEN_DATA_FORBIDDEN` nếu preview chứa key cấm (`crashReport`, `crashes`, `nodeStats`, `hiddenWaves`…), wave/timeline có `visibility !== 'public'` hoặc chứa token `waveId` ẩn được truyền vào. Bên cạnh đó bộ sanitizer trong `packages/contracts/index.cjs` cũng tự ném `HIDDEN_DATA_FORBIDDEN` khi `purpose === 'run'` gặp `visibility: 'hidden'`.
- Simulator trả `CE` hoặc không có timeline công khai: `buildTickTableModel` trả `chartVisible: false`, `rows: []` và `buildLoadQueueChartModel` trả `visible: false`, `svg: null`. Chrome test kiểm trong DOM thật rằng không render `<table>` hay `<svg>` giả.

## 3. Phase 73 — giả thuyết trước, đòn bẩy chịu tải và đồ thị tải/hàng đợi

### 3.1. P73-1: Hypothesis-first gate cho cả 5 kịch bản sự cố

**Quy tắc mở khóa (được ghi trong UI và mô tả tại đây):**

1. Chuỗi giả thuyết sau `trim` và gộp mọi chuỗi khoảng trắng liên tiếp thành 1 dấu cách phải dài **tối thiểu 20 ký tự** (`HYPOTHESIS_MIN_STATEMENT_CHARS = 20`).
2. Phải chọn rõ một radio kết quả dự đoán trong tập `{ AC, WA }` (`name="outcome-<scenarioId>"`).
3. Hàm thuần `validateHypothesisSubmission` trả mã từ chối cụ thể: `HYPOTHESIS_EMPTY` (rỗng/toàn khoảng trắng), `HYPOTHESIS_TOO_SHORT` (< 20 ký tự) hoặc `HYPOTHESIS_OUTCOME_REQUIRED` (thiếu lựa chọn kết quả). `buildHypothesisComparison` cũng tự kiểm lại hàm này để phòng vệ nhiều lớp.

Chỉ khi giả thuyết hợp lệ, handler submit mới gọi adapter `runScenario` (trong test là request `fetch` tới origin ảo bị `context.route` chặn và chạy **trực tiếp** `executePublicScenario` → `simulateArchitecture` tại thời điểm request tới). Do đó simulator **không chạy** trước khi nộp giả thuyết đúng: test đếm số lần engine chạy là `0` sau cả 3 lần submit sai và đúng bằng `1` sau khi submit hợp lệ. Panel `.hypothesis-outcome` **không được render vào DOM** trước lúc mở khóa (`locator.count() === 0`). Ngoài ra dữ liệu nhúng vào trang cho trình duyệt không chứa `engineProbe` (kết quả dự kiến) — test kiểm chuỗi JSON `window.__LABS_DATA__` không có `engineProbe`.

Chrome test đã chạy qua bàn phím cho **cả 5 kịch bản** (Tab tới textarea, Tab/Space/ArrowRight trên nhóm radio, Tab tới nút submit rồi Enter):

| Kịch bản `data-scenario` | Kịch bản nghiệp vụ | Public wave chạy thật | Verdict / reason code quan sát | Chi phí (USD/tháng) |
| --- | --- | --- | --- | --- |
| `cache_expiry` | Cache hết hạn / stampede (starter thiếu singleflight, `cacheBustTick` public wave) | `wave-midnight-ttl` (màn 03) | `WA` / `CACHE_STAMPEDE_OVERLOAD` | 290 |
| `conn_pool` | Connection pool cạn (starter mở quá nhiều kết nối DB) | `wave-scaleout-steady` (màn 05) | `WA` / `CONN_POOL_EXHAUSTED` | 453 |
| `retry_storm` | Retry dồn (`retryPolicy = 'immediate'`, mutant 0 công khai) | `wave-sale-warmup` (màn 04) | `WA` / `RETRY_STORM_CASCADE` | 195 |
| `primary_failure` | Primary lỗi — fault `node_unhealthy` nhắm `targetType: 'primary_db'`, tick 1–4 trên bản clone công khai của public wave | `wave-friday-normal` (màn 07) | `WA` / `NODE_UNHEALTHY_OUTAGE` | 535 |
| `deploy_rollout` | Triển khai cuốn chiếu — fault `deploy_rollout` nhắm `app_server` (1 replica), tick 2–4 trên bản clone công khai của public wave | `wave-rollout-base` (màn 17) | `WA` / `DEPLOY_ROLLOUT_DOWNTIME` | 385 |

Sau mở khóa, giao diện hiển thị **cạnh nhau** (2 cột grid `outcome-col-predicted` và `outcome-col-observed`, test đo `boundingBox` xếp ngang trùng trục tung): bên trái là giả thuyết và lựa chọn dự đoán của người học, bên phải là kết quả engine thật (`verdict`, `reasonCode`, `p95LatencyMs`, `errorRate`, `monthlyCostUsd`, `queueDepthPeak`) cùng `data-match`. Riêng kịch bản `conn_pool` test cố ý chọn dự đoán `AC` trong khi engine quan sát `WA` → DOM ghi `data-match="false"` và thông báo giả thuyết không khớp, chứng minh phần nhận định không được hardcode khớp.

### 3.2. P73-2: Các đòn bẩy chịu tải — ánh xạ chính xác và bằng chứng không phải “dead key”

Mỗi thử nghiệm đều:
1. Nằm trong schema thật (`contract.ts` `normalizeNodeConfig.allowedKeys` cho `NodeConfig`, `EDGE_KINDS` cho cạnh, `FAULT_KINDS`/`FaultInjection` cho fault) và **được source engine đọc thật** — test đọc source `packages/judge-sysdesign/src/contract.ts`, `simulator.ts` và `simulation-primitives.ts` để kiểm máy móc cả hai chiều khai báo lẫn chỗ đọc.
2. Thay đổi đúng 1 đường dẫn lá trong topology (`changedFieldCount = 1`, kiểm bằng `diffTopologyFieldPaths` trên topology đã qua `validateTopologySource`) trên **cùng public wave** (`purpose: 'run'`).
3. Làm **đổi giá trị chỉ số đầu ra thật** của simulator (`metricBefore !== metricAfter`).

| Đòn bẩy (mục tiêu tiếng Việt) | Khóa schema thật (`configPath`) | Đổi giá trị trước → sau | Kết quả engine đo được | Bằng chứng chỗ engine đọc |
| --- | --- | --- | --- | --- |
| `queue` — queue capacity | `message_queue.config.queueMaxDepth` (`NodeConfig.queueMaxDepth`) | `1000` → `2000` (giữ worker = 1 replica) | `queueDepthPeak` `500` → `1500`; chi phí giữ `268 USD/tháng` | `simulator.ts` đọc `config?.queueMaxDepth` tính trần `maxDepth` và overflow |
| Giới hạn gọi lại — chính sách retry | `app_server.config.retryPolicy` (`NodeConfig.retryPolicy`) | `'immediate'` → `'exponential_backoff'` | `errorRate` `1` → `0.03`; `RETRY_STORM_CASCADE` được kiểm soát | `simulator.ts` đọc `config?.retryPolicy` để chọn `retryCarryFactor` `2.4` so với `1.08` |
| Giới hạn gọi lại — rate limiter | `api_gateway.config.rateLimitRps` (`NodeConfig.rateLimitRps`) | `600` → `20000` | `errorRate` `0.825` → `0` (verdict `WA` → `AC`), chi phí cùng `453 USD/tháng` | `simulator.ts` đọc `config?.rateLimitRps` tính `effectiveCap = min(gwCap, configuredLimit)` |
| Phân vùng khách hàng — chất lượng khóa shard | `sharded_db.config.shardKeyQuality` (`NodeConfig.shardKeyQuality`) | `'poor_hot_key'` → `'balanced'` | `p95LatencyMs` `6824.42` → `56.552 ms`; `HOT_SHARD_SKEW` → `SLO_AND_BUDGET_MET` | `simulator.ts` đọc `config?.shardKeyQuality` quyết định `hotShare >= 0.75` hay chia đều |
| Phân vùng khách hàng — số phân mảnh | `sharded_db.config.shardCount` (`NodeConfig.shardCount`) | `2` → `8` | `p95LatencyMs` `2147.491` → `52.362 ms`; chi phí tăng `485.5` → `815.5 USD/tháng` | `simulator.ts` đọc `config?.shardCount` vào `maxConns`/`totalSdbCap`; cost tính theo `shardCount` |
| Đường dự phòng — cạnh fallback | `TopologyEdge.kind` = `'fallback'` (thay `'sync'`) | `'sync'` → `'fallback'` trên cùng topology và fault `primary_failover` public | `verdict` `WA` → `AC` (`SPOF_DURING_FAILOVER` → `SLO_AND_BUDGET_MET`) | `simulator.ts` kiểm `edge.kind === 'fallback'` gom `fallbackTargetIds` làm standby (ADR 0011 §2) |
| Khoảng phục hồi / RTO | `FaultInjection.startTick` và `FaultInjection.endTick` trên fault `node_unhealthy` của `worker_pool` | `endTick` `3` → `5` (cùng `startTick = 2`) | Tồn hàng đợi đỉnh `400` → `800` đơn vị; số tick có overload `3` → `6` | `simulation-primitives.ts` `collectActiveFaults` lọc `tick >= start && tick <= end` (`f.startTick`, `f.endTick`) |

**Bằng chứng khóa rác bị chặn**: truyền khóa `tenantShardStrategy` vào `config` của `message_queue` bị `validateTopologySource` ném `SysDesignValidationError` với mã `INVALID_CONFIG` tại đúng field, và `simulateArchitecture` trả `CE` — không bao giờ chạy giả rồi tuyên bố khóa đó có hiệu quả.

**Đo phục hồi/RTO trên timeline engine thật**: kịch bản public wave kéo dài 12 tick (`06-order-outbox-reliability`), fault `node_unhealthy` vào `worker_pool` từ tick `2` đến tick `5`, `queueMaxDepth = 5000`:
- Cấu hình đối chứng 2 worker: `queueDepth` chạy `0, 0, 200, 400, 600, 800, 500, 200, 0, 0, 0, 0`; `overloadedNodeIds` xuất hiện từ tick 2; tồn đỉnh `800` tại tick `5`; sau khi fault kết thúc (`endTick = 5`), công suất phục hồi từ tick `6` và tồn về `0` hoàn toàn (không còn overload) tại tick `8` → **số tick rút hết tồn sau sự cố = 3 tick**.
- Đơn vị và giả định thời gian: số liệu đo chính là **số tick** (`rtoUnit: 'tick'`), engine không khai `tickDurationSec`; nếu giả định 1 s/tick thì 3 tick = 3 s. Tài liệu và UI luôn ghi rõ giả định này thay vì coi tick là giây tuyệt đối.

### 3.3. P73-3: Inline SVG đồ thị tải và hàng chờ + bảng chi phí dự phòng so với mục tiêu phục hồi

**Biểu đồ SVG thật** (`#load-queue-chart`, inline trong DOM, `role="img"`, `tabindex="0"`):
- Có `<title>` và `<desc>` mô tả đỉnh tải, đỉnh hàng đợi và kết quả rút tồn/phục hồi; có `<g class="legend">` hai nhãn series tách bạch.
- Hai series `<polyline data-series="load">` (`rps`, màu xanh, trục y trái `axis-y-load` tính theo RPS) và `<polyline data-series="queue">` (`queueDepth`, màu cam, trục y phải `axis-y-queue` tính theo đơn vị tồn queue) — hai thang trục tung gắn nhãn riêng, không trộn đơn vị.
- Các điểm `<circle>` có `data-series`, `data-tick`, `data-value` và tọa độ `cx`, `cy` hữu hạn > 0. Chrome test đối chiếu từng `data-value` của **12/12 điểm load** với `timeline[i].rps` và **12/12 điểm queue** với `timeline[i].queueDepth` từ một lần chạy `simulateArchitecture` tính mới trong test; có nhiều điểm giá trị khác 0 thật (queue đạt các mức 200–800).
- `<desc>` và đoạn văn bản kề cạnh **hiển thị thật** (`#load-queue-text-summary`) chứa đủ số đỉnh (`peakLoadRps = 1000 RPS`, `peakQueueDepth = 800` tại tick 5), số rút tồn (3 tick sau khi hết sự cố, về 0 tại tick 8) và **số liệu từng tick** dạng `T<tick>: tải <rps> RPS, tồn <queueDepth>` cho từng tick (test kiểm từng chuỗi con trên DOM).

**Bảng chi phí dự phòng so với mục tiêu phục hồi** (`#redundancy-cost-table` — đơn vị tiền `USD/tháng` ghi rõ trên cột/caption):
- Mục tiêu phục hồi đặt ra: sau khi fault window kết thúc (`endTick = 5`), hệ thống phải **rút hết tồn hàng đợi trong ≤ 2 tick** (`rtoObjectiveDrainTicks = 2`); kèm tham chiếu `availability >= minAvailability = 0.99` từ SLA.
- Cột `data-status` ghi `'pass'` hoặc `'gap'`, cột `data-field="status"` hiển thị đúng chuỗi đó để máy đọc khớp JSON từng ký tự.

| Cấu hình (`data-config-row`) | Chi phí (USD/tháng) | Chênh chi phí (USD/tháng) | % chi phí | Tồn đỉnh | Số tick rút tồn sau sự cố vs mục tiêu | Availability (mục tiêu 0.99) | Verdict / Sao engine | Trạng thái |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `baseline` (2 worker) | 293 | 0 (mốc đối chứng) | mốc đối chứng (0%) | 800 | 3 / 2 tick → không đạt RTO | 1 (đạt) | `AC` / 3★ | `gap` |
| `ha_redundant` (3 worker, tăng dự phòng) | 318 | +25 | `+8.532%` (tính qua `percentChange`) | 0 | 0 / 2 tick → đạt RTO | 1 (đạt) | `AC` / 2★ | `pass` |

Điểm đáng chú ý được ghi minh bạch trong bảng và văn bản giải thích (`#redundancy-tradeoff-note`): thêm dự phòng tốn thêm **25 USD/tháng** (từ 293 lên 318 USD/tháng, `+8.532%`) và làm **giảm hạng sao engine từ 3★ xuống 2★** vì `goldBudgetUsd = 310 USD/tháng` chỉ nằm giữa 293 và 318 (cả hai vẫn dưới `silverBudgetUsd = 350`), đổi lại tồn hàng đợi đỉnh giảm từ 800 xuống 0 và thời gian rút tồn sau sự cố từ 3 tick xuống 0 tick. Đây là khác biệt về **tốc độ phục hồi/tồn tồn đọng (`slow_recovery_backlog`)**, không phải bằng chứng mất dữ liệu đã xác nhận (`data_loss` chỉ gán khi có bằng chứng mất dữ liệu acknowledged, theo nguyên tắc `classifyRecoveryImpact`).

## 4. Kết quả đo trên cây `git archive HEAD` sạch

Các file mới được copy vào cây giải nén sạch `git archive HEAD` (thiết lập `node_modules` bằng junction qua script chuẩn của workspace, không mang theo các file dirty trong working tree như `preflight.mjs` hay `rag.mjs`). Môi trường chạy con giữ nguyên biến `Path` của Windows, xóa `NODE_TEST_CONTEXT` và đặt `PYTHONDONTWRITEBYTECODE=1`.

| Lệnh chạy trong cây sạch | Exit code | Pass / Fail / Skipped | Thời gian wall thực tế |
| --- | --- | --- | --- |
| `node --test tests/infra/sysdesign-labs-tc72-73.test.mjs` | 0 | 10 pass / 0 fail / 0 skipped (suites 1) | 7746 ms ở lần chạy sạch cuối (lần chạy sạch đầu đo 29249 ms; cả hai đều << 120 s) |
| `node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs` | 0 | 21 pass / 0 fail / 0 skipped | 17430 ms (lần chạy sạch cuối) |
| `node --test tests/infra/system-curriculum-tc75.test.mjs tests/infra/sysdesign-learning-tc70-74.test.mjs tests/infra/sysdesign-reachability-u17b.test.mjs` | 0 | 44 pass / 0 fail / 0 skipped | 11967 ms (lần chạy sạch cuối) |
| `node infra/scripts/gates/boundaries.mjs` | 0 | Gate pass (không có vi phạm ADR 0009) | 387 ms |
| `node infra/scripts/gates/check-doc-links.mjs docs/system-labs-tc72-73.md` | 0 | All current-layout doc references resolve | 87 ms |

`route-snapshot.json` không bị sửa và bộ test `tests/contracts/api-evolution-tc22.test.mjs` chạy pass nguyên trạng trên cây sạch. `plans` và `.git` không được test đọc; tệp đề xuất tick checklist chỉ là đầu ra JSON riêng cho điều phối viên review.

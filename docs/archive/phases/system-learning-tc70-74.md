<!-- layout: historical -->

# System Design — Học tương tác offline Phases 70–74 (TC-70..TC-74) và trích xuất BFS U17.B mục 2

Tài liệu này ghi lại thiết kế, hàm thuần, số liệu đo thật trên simulator `codenavi-sysdesign/3` và phạm vi kiểm chứng của các module học System Design offline. Toàn bộ thí nghiệm chạy cục bộ, tất định, không mở server/TCP port, không Docker, không gọi nhà cung cấp mô hình thật và không đụng vào hạ tầng bên ngoài.

- Phạm vi thực hiện: module domain thuần trong `apps/web/src/domain/sysdesign/`, trích xuất BFS dùng chung cho 3 caller phía web, 2 file test mới trong `tests/infra/`, bộ dữ liệu bằng chứng JSON và báo cáo kèm bảng đề xuất checklist trong thư mục `reports/` của gói roadmap (xem phần Bằng chứng lưu trữ bên dưới — tài liệu này không nhúng liên kết Markdown tới thư mục kế hoạch).
- Quy ước đọc số liệu: **số đo simulator** lấy từ `systemDesignPreview` (chỉ chứa dữ liệu public-safe, đã kiểm không lộ `waveId` của `hiddenWaves`); **phép tính tay/dự đoán** là kết quả công thức đơn giản kèm giả định tường minh. Không bao giờ đưa `crashReport` vào bằng chứng hay đầu ra công khai.
- Hash trên Windows luôn chuẩn hóa xuống dòng bằng `.replace(/\r\n/g, '\n')` trước khi băm SHA-256.

## 1. Danh mục module và quan hệ phụ thuộc

| File module | Nhóm | Export chính | Import trong domain |
| --- | --- | --- | --- |
| `apps/web/src/domain/sysdesign/graph-traversal.mjs` | U17.B §2 | `traverseReachableFromStarts(nodes, edges, startIds)` → `Set<string>` | Không có (lá thuần, 0 import) |
| `tests/spec-models/domain/sysdesign/learning-load.mjs` | TC-70 | `extractLoadGoals`, `computeOriginLoad`, `computeWaveOriginPrediction`, `summarizeCdnEffect`, `measureOriginLoadFromPreview`, `LOAD_ASSUMPTIONS_NO_RETRY_NO_EXTRA_CACHE` | `graph-traversal.mjs` |
| `apps/web/src/domain/sysdesign/graph-document.mjs` | TC-71 | `createGraphDocument`, `addNode`, `addEdge`, `selectEndpoint`, `connectSelected`, `deleteNode`, `undo`, `redo`, `setZoom`, `panBy`, `rotateTablet`, `canonicalTopologyJson`, `serializeGraphDocument`, `parseGraphDocument`, `buildSubmitPayload`, `normalizeGraphInput`, `checkFlowRoute`, `formatGraphIssuesForUi`, `locateIssueTarget`, `importLegacyTopology` | `catalog.mjs`, `labels.mjs`, `topology.mjs`, `preflight.mjs` |
| `apps/web/src/domain/sysdesign/simulation-ledger.mjs` | TC-72 | `checkQueueConservationStep`, `reconcileTimelineConservation`, `percentileNearestRank`, `summarizeLatencyDistribution`, `combineWavePercentiles`, `percentChange`, `buildTickTable`, `safeBuildTickView`, `compareSimulationAB`, `diffTopologyFieldPaths`, `verifySingleVariableFix` | Không import caller BFS (không chu trình) |
| `tests/spec-models/domain/sysdesign/failure-lab.mjs` | TC-73 | `replicaOutageMath`, `analyzeIncidentTimeline`, `explainReplicaTradeoffs`, `classifyRecoveryImpact`, `FAILURE_LAB_SCOPE` | Không phụ thuộc ngược caller |
| `tests/spec-models/domain/sysdesign/rag-lab.mjs` | TC-74 | `RAG_SIMULATOR_SCOPE_NOTICE`, `RAG_SCOPE_META`, `computeRagTokenLoad`, `computeEngineAlignedRagTokenLoad`, `compareWebRagWithEngine`, `classifyRagBottleneck` | Import một chiều `rag.mjs` và `catalog.mjs` (`rag.mjs` không import ngược lại) |

Tất cả module mới đều browser-safe: không `node:*`, không `require`, không `apps/api`, không `packages/`, không `Math.random`, `Date.now` hay `fetch`. Hàm SHA-256 `topologyDigestOf` được đặt ở lớp test/audit Node (`node:crypto` trên chuỗi `canonicalTopologyJson` chuẩn hóa LF), giữ domain thuần.

Ba file cũ được sửa đúng phạm vi U17.B delegation (chỉ import helper và thân hàm BFS, giữ nguyên chính sách chọn điểm đầu ở caller):

| File | Hàm | Chính sách điểm đầu sau refactor |
| --- | --- | --- |
| `apps/web/src/domain/sysdesign/preflight.mjs` | `computeReachableIds` | Strict: `starts` = ID `client_ingress`; không có ingress → BFS từ tập rỗng → `Set` rỗng. `analyzeTopologyPreflight` vẫn phát issue `NO_INGRESS` mức `error` và liệt kê `orphanNodeIds`. |
| `apps/web/src/components/system-design/workbench.mjs` | `reachableNodeIds` | Lenient: `starts = ingressIds.length > 0 ? ingressIds : allIds`. Canvas nháp thiếu ingress vẫn xem mọi node là reachable. |
| `apps/web/src/domain/sysdesign/rag.mjs` | `reachableIds` (nội bộ) | Giữ guard `nodes.length === 0`, giữ comment lenient; `starts = ingressIds.length > 0 ? ingressIds : [...ids]`. Hằng số RAG và logic `estimateRagReadiness` không đổi. |

Quy tắc chấm chính thức nằm ở `packages/judge-sysdesign/src/index.ts` (`simulateArchitecture`, `validateTopologySource`) — không phụ thuộc helper UI nào. Kiểm tra 2 lần chạy `purpose: 'submit'` trên reference của `content/problems/system-design/01-viral-blog-launch/problem.json` cho kết quả byte-identical và `previewDigest` khớp `tests/sysdesign/golden-vectors.json`.

---

## 2. TC-70 — Từ đề bài đến tải hệ thống

### 2.1 Mục tiêu tải, đơn vị và điểm bẫy tập rồi nhau

`extractLoadGoals(spec, problem?)` trả về `readRatioAndStaticRatioDisjoint: false` cùng cảnh báo `READ_AND_STATIC_NOT_DISJOINT`: tài nguyên tĩnh có thể đồng thờI là lượt đọc, tuyệt đối không cộng `rps × readRatio + rps × staticRatio` như hai tập rờI nhau.

Với màn 41 (`content/problems/system-design/01-viral-blog-launch/problem.json`), public wave `wave-launch-baseline`:

| Đại lượng | Giá trị | Đơn vị / công thức / giả định |
| --- | --- | --- |
| `durationTicks` | 8 | `tick` — không đồng nhất 8 giây |
| `rps` | 1800 | `RPS` (yêu cầu/giây) |
| `staticRatio` | 0.4 (40%) | tỉ lệ `[0,1]` → tải tĩnh 720 RPS |
| `readRatio` | 0.92 (92%) | tỉ lệ `[0,1]` → tải đọc 1656 RPS (không cộng 720 vào đây) |
| `maxP95Ms` / `maxP99Ms` | 120 / 240 | `ms` |
| `maxErrorRate` / `minAvailability` | 0.01 / 0.99 | tỉ lệ `0–1` (1% / 99%) |
| `hardBudgetUsd` / `silver` / `gold` | 350 / 310 / 270 | `USD/month` |
| `tickDurationSec` | `{ value: null, unit: 's/tick', source: 'undeclared' }` | Manifest không khai báo; `packages/judge-sysdesign` cũng không có hằng số giây/tick. Tổng lượt yêu cầu để `null` (`unavailable_without_tickDurationSec`) thay vì bịa `8 × 1800`. |

### 2.2 Công thức tải origin và bài kiểm 720 / 75% / 100

Công thức: `originRps = staticRps × (1 − cacheHitRatio) + dynamicOriginRps`. Mọi kết quả mang `assumptions: ['no_retry', 'no_additional_cache_layer']` kèm mô tả tiếng Việt.

- Đầu vào: `staticRps = 720`, `cacheHitRatio = 0.75`, `dynamicOriginRps = 100`.
- Tĩnh trượt cache tới origin: `720 × (1 − 0.75) = 180 RPS`; cache hấp thụ `cacheOffloadedStaticRps = 540 RPS`.
- Tổng tới origin: **`originRps = 280 RPS`**; tổng ingress `totalIngressRps = 720 + 100 = 820 RPS` (nếu tính thêm tải động khác đi tới origin thì `totalIngressRps` truyền vào tường minh).
- Kết luận đường đi: `originRps (280) < totalIngressRps (820)` — không phải mọi lượt đều qua origin/app. Lượt tĩnh HIT được phục vụ tại CDN/cache và không đi vào origin/app (`client → CDN/cache → origin`).

### 2.3 So dự đoán tay với số đo simulator trên màn 41 và 42

Chạy `simulateArchitecture(spec, referenceTopology, { purpose: 'run' })` (reference topology đều AC). Bảng dưới đây đối chiếu dự đoán giả định hit 75% với số đo thật:

| Level / slug | Wave public (RPS, durationTicks, staticRatio, readRatio) | Dự đoán tay giả định hit 75% (origin RPS) | CDN `staticOffloadRatio` trong reference | `app_server` `nodeLoad.peakRps` đo thật (RPS) | `dns_cdn` `peakRps` đo thật (RPS) | Chênh lệch số đo app so với dự đoán hit 75% | Giải thích |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 41 · `01-viral-blog-launch` | `wave-launch-baseline`: 1800 RPS, 8 tick, 0.4, 0.92 | 1260 | 0.9 | **1152** | 720 | **−108 RPS** | Khi dùng đúng offload 0.9 của cấu hình CDN: `1800 × 0.4 = 720` tĩnh → CDN giữ 720, miss 72; phần còn lại tới origin/app tính theo công thức engine ra **1152 RPS**, trùng khít `nodeLoad.peakRps`. |
| 42 · `02-media-feed-bandwidth` (levelId `42` tra từ `content/game/campaign.json`) | `wave-feed-morning`: 7500 RPS, 8 tick, 0.75, 0.94 | 3281.25 | 0.94 | **1875** | 5625 | **−1406.25 RPS** | Reference có `object_storage` reachable từ CDN: engine chuyển phần fetch tĩnh miss còn lại (`originFetch`) sang `object_storage` và đặt `originStaticLeak = 0`, nên `app_server` chỉ nhận tải động `7500 × (1 − 0.75) = 1875 RPS` thay vì gộp cả phần miss tĩnh. |

### 2.4 Thêm CDN giữ nguyên seed/wave trên màn 41

Biến thể xuất phát từ reference bỏ `dns_cdn` (`ingress → lb` trực tiếp, `validateTopologySource` pass), sau đó thêm một node `dns_cdn` (`id: cdn_new`, `tier: t1_starter`, `staticOffloadRatio: 0.75`) nối `ingress → cdn_new` (`static`) và `cdn_new → lb` (`sync`) — cũng pass `validateTopologySource`. `spec.publicWaves` được kiểm bất biến trước/sau (`publicWavesUnchanged: true`). Simulator không có PRNG seed riêng nên giữ nguyên tham số wave chính là giữ nguyên điều kiện tái phát.

| Chỉ số | Trước khi thêm CDN | Sau khi thêm CDN | Chênh lệch |
| --- | --- | --- | --- |
| `app_server` `peakRps` | 1800 RPS | 1260 RPS | **−540 RPS** (`appRpsDrop = 540`) |
| Lượng tĩnh tại edge (RPS tải tĩnh vào CDN) | 0 RPS tách edge | 720 RPS qua `dns_cdn` | `staticRpsDropAtEdge = 720 RPS` |
| `monthlyCostUsd` (USD/tháng) | 233 | 253 | **+20 USD/tháng** |

Vì sao lượng tĩnh (720 RPS) khác lượng yêu cầu giảm thực ở app (540 RPS): với hit/offload 75%, CDN hấp thụ `720 × 0.75 = 540 RPS` tĩnh, còn `180 RPS` tĩnh miss vẫn phải đi về origin/app (`720 ≠ 540`, chênh đúng `180 RPS` miss). `staticRpsDiffersFromAppDrop: true`.

### 2.5 Thiếu cạnh nối thì hiển thị chưa đo

Khi topology biến thể cắt mất cạnh đi từ `cdn_new` tới origin/app (`measureOriginLoadFromPreview` không tìm được tuyến từ `fromNodeId` tới `targetNodeId`), hàm trả đúng:

```text
{ status: 'unmeasured', displayLabel: 'chưa đo', interpolated: false, value: null, reason: 'MISSING_EDGE_PATH_TO_APP' }
```

Không nội suy bằng trung bình hay 0 giả mạo.

---

## 3. TC-71 — Studio đồ thị và cấu hình hạ tầng (model thuần) + U17.B mục 2

### 3.1 Reducer tách `semantic` và `view`

`createGraphDocument` trả `{ semantic: { nodes, edges }, view: { camera: { zoom, panX, panY, rotationDeg }, selectedIds }, past, future, lastResult }`. Snapshot lưu trong `past`/`future` được `deepFreeze` (đã kiểm `Object.isFrozen`).

Kịch bản kiểm chứng thật:

1. Tạo 3 node `A` (`client_ingress`), `B` (`load_balancer`), `C` (`app_server`).
2. Chọn `A` rồi `B` bằng 2 lần `selectEndpoint`, gọi 1 lần `connectSelected` → **chỉ tạo đúng 1 cạnh** `A→B`. Gọi `connectSelected` lặp lại với cùng lựa chọn bị từ chối (`lastResult.code = 'DUPLICATE_EDGE'`, số cạnh vẫn 1 — không nửa cạnh, không cạnh ngược trùng lặp).
3. Chọn `B` rồi `C`, `connectSelected` → chuỗi `A → B → C` có đúng 3 node, 2 cạnh.
4. `deleteNode('B')` → còn 2 node (`A`, `C`), **0 cạnh**, 0 cạnh chứa `'B'`, 0 cạnh mồ côi (mọi `from`/`to` đều nằm trong tập `id`).
5. `undo()` → khôi phục node `B` và **khôi phục đúng 2 cạnh** `A→B` (`kind: sync`) và `B→C` (`kind: sync`), đúng nguyên `from`/`to`/`kind`.
6. `redo()` → quay lại trạng thái sau xóa `B` (2 node, 0 cạnh).

### 3.2 Camera độc lập, canonical JSON và digest

Thực hiện đúng 10 thao tác chỉ đổi view (`setZoom(2.5)`, `panBy(100, -50)`, `rotateTablet(90)`, `setSelection`, `setZoom`, `panBy`, `rotateTablet`, chọn lại endpoint, đổi selection, `setZoom`) sau khi chụp `canonicalTopologyJson` và SHA-256 `topologyDigestOf`:

- `canonicalBefore === canonicalAfter`: `true`; `digestBefore === digestAfter`: `true` (digest LF SHA-256 tính từ chuỗi canonical đã sắp xếp khóa và node/cạnh).
- `consumeBudgetSpy`: tăng từ 0 lên 1 khi `addNode` (semantic đổi), giữ nguyên giá trị đó sau 10 thao tác view (`consumeBudgetSpyDeltaDuringCameraOps = 0`).
- `buildSubmitPayload(doc)` chỉ có khóa `edges` và `nodes`; chuỗi JSON submit không chứa `camera`, `zoom`, `panX`, `panY` hay `selectedIds`. `buildSubmitPayloadJson(doc)` giữ nguyên cấu trúc canonical sau khi parse.

### 3.3 Chuẩn hóa, route theo luồng, định vị lỗi và nhập sơ đồ cũ

| Nhóm kiểm | Đầu vào thử | Kết quả thật |
| --- | --- | --- |
| Trùng ID node (`1` và `'1'`) | 2 node ID quy về chuỗi `'1'` | `ok: false`, `code: 'DUPLICATE_NODE_ID'`, `duplicateNodeIds: ['1']` (không lặng lẽ merge) |
| Cạnh trỏ đỉnh thiếu + cạnh trùng | 2 cạnh `missing_from`/`missing_to`, 2 cạnh trùng `a→b:sync` | `ok: false`, `invalidEdges` liệt kê đúng 2 phần tử mã `INVALID_EDGE_ENDPOINT` (kèm `edgeKey`); `dedupedEdgeCount = 1` |
| Route luồng sync trên đồ thị sync | `ing → lb → app` toàn cạnh `sync` | `ok: true`, `reason: 'ROUTE_OK'`, `reachedTargetIds: ['app']` |
| Route luồng sync trên đồ thị chỉ có cạnh async | `ing → lb → app` toàn `async` | `ok: false`, `reason: 'WRONG_EDGE_KIND_FOR_FLOW'`, `reachableIds: ['ing']` |
| Route luồng async trên đồ thị async | `lb → wk` (`async`), target `worker_pool` | `ok: true` |
| Định vị issue `ORPHAN_NODES` (`nodeId: lonely_db`) | `formatGraphIssuesForUi` trả text `vi` và `en` riêng; `locateIssueTarget` với `('keyboard', { key: 'Enter' })` và `('touch', { targetNodeId })` | Cả bàn phím Enter (`activated: true`) lẫn chạm đều trả `focusNodeId: 'lonely_db'` kèm `message` |

Nhập sơ đồ cũ (`importLegacyTopology`) trên bản nháp đang có 3 node:

| Loại input lỗi | `ok` / `code` | `preservedDraft` và `replacedDraft` |
| --- | --- | --- |
| JSON vỡ cú pháp | `false` / `INVALID_JSON` | Giữ nguyên 100% bản nháp gốc (canonical bằng nhau), không ghi đè bằng `{nodes:[],edges:[]}` |
| `nodes` không phải mảng | `false` / `INVALID_TOPOLOGY_SCHEMA` | Giữ nguyên bản nháp |
| Node thiếu `id` | `false` / `INVALID_NODE_SCHEMA` | Giữ nguyên bản nháp |
| Node thiếu `type` | `false` / `INVALID_NODE_SCHEMA` | Giữ nguyên bản nháp |
| Trùng `id` node | `false` / `DUPLICATE_NODE_ID` | Giữ nguyên bản nháp |

Khi nhập JSON hợp lệ: `serializeGraphDocument` → `parseGraphDocument` giữ nguyên `canonicalTopologyJson` (`ok: true`).

### 3.4 U17.B mục 2 — BFS chung, hai chính sách kỳ vọng

`traverseReachableFromStarts(nodes, edges, startIds)` dùng FIFO queue BFS, lọc `startIds` theo tập ID node hợp lệ (key `String(node.id)`), trả `Set<string>` có thứ tự chèn là thứ tự khám phá BFS ổn định.

- Cạnh trỏ node thiếu (`from: 'ghost'`, `to: 'missing'`, phần tử `null`, `to: undefined`): bỏ qua an toàn, không thêm `'undefined'`, `'missing'`, `'ghost'` vào kết quả; `startIds` chứa ID không tồn tại cũng bị loại.
- Self-loop và chu trình dài: `seen` chặn lặp/hạn, kết quả `['s', 'c1', 'c2', 'c3']` đúng thứ tự BFS.
- Đồ thị rờI nhiều cụm: chỉ node reachable từ `starts` được thêm.
- ID số/chuỗi: `{ id: 1 }` khớp `edge.from: '1'`; `'1'` và `'2'` khớp qua `String(...)`; `id: '01'` không bị gộp với `1` (`['1', '2']` khi start `'1'`).
- Đối chiếu differential với nguyên văn 2 thân BFS cũ từ `HEAD` trên 300 topology ngẫu nhiên tất định (LCG): `computeReachableIds` strict và policy lenient khớp **100% phần tử lẫn thứ tự lặp**.

Hai chính sách trên cùng topology 3 node rờI thiếu `client_ingress` (`n1` app, `n2` cache, `n3` llm; cạnh `n1→n2`):

| Cách gọi | Kết quả reachable |
| --- | --- |
| `preflight.computeReachableIds` (strict) | `Set(0)` — rỗng |
| `analyzeTopologyPreflight` | Issue `NO_INGRESS` `severity: 'error'`; `orphanNodeIds: ['n1', 'n2', 'n3']` |
| Helper với chính sách lenient (`starts = allIds`) và `workbench` / `rag.mjs` | Cả 3 node `'n1', 'n2', 'n3'` |

Kiểm thêm qua hành vi thật `estimateRagReadiness` trên topology thiếu ingress nhưng có `llm_router` (`tieredRouting: true`), `vector_db`, `redis_cache` (`semanticCache: true`) nối chung: các check `vector_db`, `llm_router`, `semantic_cache`, `tiered_routing` đều `ok = true` và `semanticHit = 0.52` (đúng hằng số `RAG_SEMANTIC_CACHE_HIT_RATIO` của `rag.mjs`). Khi thêm `client_ingress` không nối tới cụm AI đó, cùng topology lập tức làm các check trên `false` và `semanticHit = 0` (vì giờ `ingressIds` không rỗng nên BFS chỉ đi từ ingress).

---

## 4. TC-72 — Dễ trễ mô phỏng, độ trễ và chi phí

### 4.1 Phương trình bảo toàn hàng đợi

Hàm `checkQueueConservationStep({ queueStart, inflow, served, dropped, queueEnd })` kiểm `queueEnd === queueStart + inflow - served - dropped` với `epsilon` mặc định `0` (số nguyên chính xác; `epsilon` chỉ có tác dụng khi caller truyền tường minh — đã kiểm trường hợp float `0.1 + 0.2`).

| Ví dụ | `queueStart` | `inflow` | `served` | `dropped` | `queueEnd` quan sát | `expectedQueueEnd` | `delta` | `conserved` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TC-72 đúng | 10 | 100 | 80 | 5 | 25 | 25 | 0 | `true` |
| TC-72 lệch | 10 | 100 | 80 | 5 | 30 | 25 | **5** | `false` |

Đối chiếu engine thật trên `systemDesignPreview.timeline`:

- Cấu trúc engine đã đọc từ `simulator.ts`: `queueDepth` trong `timeline` là độ sâu tích lũy theo wave (reset về 0 ở mỗi wave mới), cộng thêm `dynamicWriteRps` vào mỗi tick, áp trần `queueMaxDepth` trước khi worker rút hàng; overflow bị loại bỏ. Simulator **không khai báo `tickDurationSec`** nên phép quy đổi dùng giả định tường minh `tickDurationSec = 1` (1 giây/tick).
- Màn 41 reference (`01-viral-blog-launch`, không hàng đợi async): 8/8 tick được đánh giá bảo toàn (`allEvaluatedConserved: true`, `maxAbsQueueDelta: 0`).
- Quá tải thật có `queueDepth` tăng và overflow — màn `15-notification-fanout-burst` (`15-notification-fanout-burst` level 94), topology `mutantSolutions.sysdesign_sim[0]` (`app` tier 2 × 2, `message_queue` `t1_starter` không có `worker_pool`), public wave `wave-notify-steady` (`rps: 800`, `readRatio: 0.25`, `staticRatio: 0`):
  - `queueMaxDepth` mặc định (4800+): inflow hàng đợi = `800 × (1 − 0.25) = 600` đơn vị/tick. `queueDepth` các tick: `600, 1200, 1800, 2400, 3000, 3600, 4200, 4800` — bảo toàn **tuyệt đối `delta = 0` trên 8/8 tick**.
  - Đặt `mq.config.queueMaxDepth = 1000` để kích hoạt overflow thật: `queueDepth` các tick `600, 1000, 1000, ...`; overflow rơi từ tick 1 (`droppedQueue` = 200 ở tick 1 rồi 600/tick sau). Khi kế toán đúng `droppedQueue = max(0, queueStart + inflow − maxQueueDepth)` thì bảo toàn vẫn khớp **8/8 tick (`delta = 0`)**.
- Lưu ý điểm lệch dễ nhầm trên HTTP `rps`/`deliveredRps`/`droppedRps` (màn 44 `04-flash-sale-tsunami` starter): công thức engine lấy `expectedServiceRps = staticRps + legitDynamicRps` (**loại bot RPS**), nên `deliveredRps + droppedRps = expectedServiceRps`. Ở màn 44 `rps = 4500`, `botRatio = 0.25` (`botRps = 1125`), khi chưa chặn bot hiệu quả: `deliveredRps + droppedRps = 3375` và `rps − deliveredRps − droppedRps = 1125 RPS` mỗi tick. Phần chênh `1125 RPS` này là lưu lượng bot không nằm trong mẫu số phục vụ dự kiến của engine, không phải lỗi làm tròn hay hàng đợi.

### 4.2 Tách mẫu lỗi, cấm trung bình p95 và phát lại tất định

- `summarizeLatencyDistribution` với 10 mẫu thành công `10 ms` và 5 mẫu lỗi `999 ms` (nearest-rank `sorted[ceil(0.95 × N) − 1]`):
  - `successCount = 10`, `errorCount = 5`, `overallSampleCount = 15`.
  - `successP95Ms = 10 ms` (không bị kéo lên 999 ms); `errorP95Ms = 999 ms`; p95 gộp chung có trộn lỗi để đối lập là 999 ms.
- `combineWavePercentiles`:
  - Khi có `samplesMs` thô: tính lại từ mẫu gộp (`combinedP95Ms = 200 ms` cho 2 wave p95 lần lượt 50 và 200), trong khi trung bình cộng 2 p95 chỉ để đối lập là 125 ms (`usedMeanOfP95s: false`, `meanOfP95sForbidden: true`).
  - Khi chỉ có `p95LatencyMs` của từng wave: trả `combinedP95Ms: null`, `status: 'unavailable_from_percentiles'` — tuyệt đối không lấy trung bình p95 làm p95 chung.
- Phát lại 2 lần cùng manifest màn 41 trên cùng topology: `timeline` public giống nhau từng phần tử (`deepEqual`) và toàn bộ kết quả byte-identical.

### 4.3 So sánh A/B, khóa điều kiện, mốc 0 và sửa một biến duy nhất

- A = reference màn 41 (AC, `monthlyCostUsd = 253`, `firstViolatingTickA = null`).
- B = starter màn 41 (`WA ORIGIN_BANDWIDTH_EXHAUSTED`, `monthlyCostUsd = 70`, `firstViolatingTickB = 0`, tick 0 `p95LatencyMs ≈ 12561 ms`, `errorRate ≈ 0.639`).
- Tiêu chí tick vi phạm ghi rõ trong kết quả: `p95LatencyMs > sla.maxP95Ms || (sla.maxP99Ms != null && p99LatencyMs > sla.maxP99Ms) || errorRate > sla.maxErrorRate`.
- Mỗi hàng bảng tick chứa `tick`, `inflowRps`, `deliveredRps`, `queueDepth`, `errorRate`, `p95LatencyMs`, `monthlyCostUsd` mức cấu hình và **không có key `peakUtilization`** (không trộn tỉ lệ tải đỉnh của cả wave vào tick). Nhãn đơn vị chi phí: `costUnit: 'USD/month (cấu hình chạy)'`, `costDeltaUsd = monthlyCostUsdA − monthlyCostUsdB = +183 USD/tháng`.

| Ca khóa so sánh A/B | `comparable` | `locked` | `reason` | Số hàng bảng so sánh |
| --- | --- | --- | --- | --- |
| Khác `revisionId` | `false` | `true` | `REVISION_MISMATCH` | 0 |
| Khác `executorVersion` | `false` | `true` | `EXECUTOR_VERSION_MISMATCH` | 0 |
| Đổi `rps` của public wave (đổi tải/đầu vào so với fingerprint ban đầu) | `false` | `true` | `SEED_OR_INPUT_CHANGED` | 0 |

`percentChange(0, 50)` trả `{ percent: null, value: null, reason: 'ZERO_BASELINE', display: 'N/A (mốc 0)' }` — không phải `Infinity` hay `100%`.

Kiểm chứng một thay đổi duy nhất (`verifySingleVariableFix`, chạy `simulateArchitecture` thật qua `options.simulateFn`):

- Bản trước: reference màn 41 chỉ đổi 1 trường `app.config.dbPoolSize` từ `20` thành `500` → `WA CONN_POOL_EXHAUSTED` (`errorRate = 0.12`, `p95LatencyMs = 37.622 ms`, `availability = 0.88`, `firstViolatingTick = 0`, `monthlyCostUsd = 253`).
- Chỉ đổi lại đúng 1 trường `dbPoolSize` từ `500` về `20`: `diffTopologyFieldPaths` đếm **`changedFieldCount = 1`** (`nodes[3].config.dbPoolSize`) → `AC SLO_AND_BUDGET_MET` (`errorRate = 0`, `firstViolatingTick = null`, chi phí vẫn `253 USD/tháng`). Kết quả `improved: true` và không hề chứa `crashReport`.

Khi simulator trả `CE` thật (`simulateArchitecture(spec41, { nodes: [], edges: [] })` → `CE NODE_LIMIT_EXCEEDED`, `timeline` rỗng): `safeBuildTickView` trả `{ chartVisible: false, reason: 'SIMULATOR_VERDICT_CE', rows: [], syntheticDataCreated: false }` — không tạo dữ liệu tick giả.

---

## 5. TC-73 — Thí nghiệm sự cố và khả năng chịu tải

### 5.1 Toán học mất replica và dòng thờI sự cố

`replicaOutageMath` — ví dụ chính xác của TC-73 (2 replica, mỗi cái 60 RPS, tải 90 RPS, mất 1 replica trong 10 giây):

| Đại lượng | Giá trị | Ghi chú / giả định |
| --- | --- | --- |
| Công suất trước sự cố / trong sự cố | 120 / 60 RPS | Trước sự cố dư `120 − 90 = 30 RPS` |
| Tồn tích lũy thêm `backlogAdded` | **300** (`unit: 'requests'`) | `(90 − 60) × 10 = 300`; mặc định `droppedDuringOutage = 0` (không loại bỏ trước khi vào hàng đợi, tải đo bằng req/s) |
| Dư công suất sau khi phục hồi đủ 2 replica | 30 RPS (`120 − 90`) | Phục hồi về 120 RPS |
| ThờI gian rút hết tồn `drainSeconds` | **10 giây** (`300 / 30`) | |

Biến kiểm biên:
- Tải thấp hơn công suất lúc mất replica (50 RPS < 60 RPS): `backlogAdded = 0`, `drainSeconds = 0`.
- Sau phục hồi vẫn quá tải (`postRecoveryCapacityRps = 80` < tải 90): `drainSeconds = null`, `cannotDrainWithoutScaling: true` (không bịa số giây rút hết).
- Có chính sách loại bỏ `droppedDuringOutage = 120`: tồn thực nhận giảm tương ứng và phần bị loại được tách riêng.

`analyzeIncidentTimeline` trên chuỗi 5 mốc biết trước đáp số (`faultStartSec = 10`; capacity rơi từ 120 xuống 60 ở 10 s, backlog lên 300 rồi 600 ở 20 s, công suất phục hồi 120 ở 30 s, backlog về 0 ở 40 s):
- `detectionTimeSec = 10` (độ trễ phát hiện 0 s), `degradationWindowSec = 20 s` (từ 10 s tới 30 s), `backlogDrainTimeSec = 10 s` (từ 30 s tới 40 s), `peakBacklog = 600`.
- Kèm `descriptionVi` và `chartNarrative` mô tả đủ 3 pha: bình thường → sự cố tích tồn → phục hồi rút tồn.

Kịch bản fault thật chạy trên simulator từ bản sao `publicWaves` của màn 96 (`17-rolling-deploy-zero-downtime`, đặt `hiddenWaves: []`, gắn fault vào `publicWaves[0]` tại tick 2–4 nhắm `app_server`):

| Kịch bản fault | Trên topology reference nhiều replica (`app_server` ≥ 2) | Trên bản sao 1-replica `app_server` | Chi phí 1-replica vs reference | Phân tích sự cố trên tick engine thật (giả định 1 s/tick) |
| --- | --- | --- | --- | --- |
| Không fault (đối chứng trên reference) | `AC SLO_AND_BUDGET_MET` (`p95 = 35.701 ms`, lỗi 0%, cost 535 USD) | — | — | — |
| `node_unhealthy` tick 2–4 | `AC SLO_AND_BUDGET_MET` (`p95 = 35.701 ms`) | `WA NODE_UNHEALTHY_OUTAGE` (`errorRate = 1`, `p95 = 121532.436 ms`, không `CE`) | 385 so với 535 USD/tháng | `detectionTimeSec = 2`, `degradationWindowSec = 3 s` |
| `deploy_rollout` tick 2–4 | `AC SLO_AND_BUDGET_MET` (`p95 = 35.701 ms`) | `WA DEPLOY_ROLLOUT_DOWNTIME` (`errorRate = 1`, `p95 = 121532.436 ms`, không `CE`) | 385 so với 535 USD/tháng | `detectionTimeSec = 2`, `degradationWindowSec = 3 s` |

### 5.2 Capability envelope v2 (ADR 0011)

1. **`replicaLagMs`** — nằm tại `nodes[type = read_replica].config.replicaLagMs`, giới hạn `MAX_REPLICA_LAG_MS = 10000` ms. Chạy trên màn 42 reference (public-only clone):

| `replicaLagMs` | `validateTopologySource` | Verdict / reasonCode | `read_replica` `peakRps` | `primary_db` `peakRps` | `p95LatencyMs` | Có diagnostic đọc cũ |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Pass | `AC` | 134.831 | 136.294 | 51.306 | Không |
| 50 | Pass | `AC` | 128.09 | 143.035 | 51.297 | Không |
| 5000 | Pass | `AC` | **26.966** | **244.159** | 51.461 | Có (`REPLICA_LAG_STALE_READS`) |
| 10001 (`> 10000`) | Ném `SysDesignValidationError` `code = 'INVALID_CONFIG'` | — | — | — | — | Bị chặn trước simulator |

2. **Cạnh dự phòng `fallback`** — tên enum thật của engine là `'fallback'` (khớp 100% spec, không cần mapping). Thí nghiệm màn `07-friday-primary-failover` trên bản sao public wave (`rps = 500`, `fault: { kind: 'primary_failover', startTick: 0, endTick: 7 }`, `hiddenWaves: []`) với `app1` tier 3 × 2 → `db` `primary_db` tier 3 × 1 (không `standbyMultiAz`), cùng chi phí 620 USD/tháng:

| `edge.kind` của `app1 → db` | `validateTopologySource` | Kết quả simulator | `p95LatencyMs` | `errorRate` |
| --- | --- | --- | --- | --- |
| `sync` | Pass | `WA SPOF_DURING_FAILOVER` (`sloMet: false`) | 81020.28 | 0.1 |
| `fallback` | Pass | **`AC SLO_AND_BUDGET_MET`** (cạnh fallback được kích hoạt cứu DB khi primary failover) | 44.62 | 0 |

3. **Fault `node_unhealthy` và `deploy_rollout`**: đều có trong `FAULT_KINDS` (9 loại). Trường khai báo trong wave là `wave.fault` (đối tượng) hoặc `wave.faultSchedule` (mảng hoặc đối tượng) với `{ kind, targetType, startTick, endTick }` theo `validateWave`. Bảng ở mục 5.1 chứng minh cả hai chạy thật không `CE` và tách biệt rõ topology 1 replica (WA) với nhiều replica (AC) trên public wave tự tạo.

4. **Bảy kịch bản sụp đổ cốt lõi — cả 7 đều `REPRODUCED`**:
   - Grep trong `packages/judge-sysdesign/src/` xác nhận cả 7 chuỗi mã đều tồn tại nguyên văn trong engine (`specCode === engineReasonCode`, không cần bảng mapping tên khác).
   - Quét `referenceSolutions`, `starterCode`, `mutantSolutions` của 20 bài bằng `simulateArchitecture` (`purpose: 'submit'`). Bảng dưới chỉ ghi `verdict`, `reasonCode` tổng hợp cấp kết quả, slug bài và nguồn topology — không ghi `waveId` hay chi tiết wave kín nào. Test kiểm chứng lại bằng cách chạy trực tiếp từng ví dụ đầu bảng trên engine sống.

| Mã spec / mã engine (`exact match`) | Số lần xuất hiện (trên 20 bài) | Ví dụ bài (`slug`) và nguồn topology | Verdict / `reasonCode` | Trạng thái |
| --- | --- | --- | --- | --- |
| `CONN_POOL_EXHAUSTED` | 7 | `05-connection-pool-apocalypse` (`starter`), `04-flash-sale-tsunami` (`mutant[2]`) | `WA` / `CONN_POOL_EXHAUSTED` | `REPRODUCED` |
| `RETRY_STORM_CASCADE` | 1 | `04-flash-sale-tsunami` (`mutant[0]`) | `WA` / `RETRY_STORM_CASCADE` | `REPRODUCED` |
| `CACHE_STAMPEDE_OVERLOAD` | 7 | `03-cache-stampede-midnight` (`starter`, `mutant[0]`) | `WA` / `CACHE_STAMPEDE_OVERLOAD` | `REPRODUCED` |
| `QUEUE_BACKLOG_OVERFLOW` | 2 | `15-notification-fanout-burst` (`mutant[0]`), `06-order-outbox-reliability` (`mutant[1]`) | `WA` / `QUEUE_BACKLOG_OVERFLOW` | `REPRODUCED` |
| `SPOF_DURING_FAILOVER` | 11 | `07-friday-primary-failover` (`starter`), `09-global-realtime-leaderboard` (`starter`) | `WA` / `SPOF_DURING_FAILOVER` | `REPRODUCED` |
| `HOT_SHARD_SKEW` | 3 | `08-hot-tenant-sharding` (`starter`, `mutant[0]`) | `WA` / `HOT_SHARD_SKEW` | `REPRODUCED` |
| `TOKEN_BUDGET_BLOWOUT` | 7 | `10-rag-support-copilot` (`mutant[0]`), `11-prompt-flood-defense` (`mutant[0]`) | `WA` / `TOKEN_BUDGET_BLOWOUT` | `REPRODUCED` |

### 5.3 Đối chứng rồi thay một biến trên cùng public wave

Tất cả thí nghiệm chạy `purpose: 'run'` (chỉ public wave). Ghi minh bạch `changedFieldCount` theo đường dẫn field thô cũng như số biến logic khi thêm cả cụm node/cạnh:

| Phương án | Bài và thay đổi | `changedFieldCount` thô (logic) | Control → Variant (`verdict`/`reasonCode`, `errorRate`, chi phí USD/tháng) | Cải thiện thật trên simulator? |
| --- | --- | --- | --- | --- |
| Hàng đợi (thêm async queue) | Màn `06-order-outbox-reliability` starter: thêm `message_queue` + `worker_pool` (2 node + 2 cạnh `async`) | 4 đường dẫn thô (2 node mới + 2 cạnh mới) (1 biến logic `asyncQueueEnabled`) | `WA DB_WRITE_IOPS_SATURATED` (`err 0.35`, 115 USD) → `WA DB_WRITE_IOPS_SATURATED` (`err 0.35`, `queueDepthPeak` vẫn 0, 270 USD) | **Không**: worker vẫn đẩy ghi xuống `primary_db` t1 đang nghẽn IOPS; giá tăng +155 USD |
| Hàng đợi (1 trường `queueMaxDepth`) | Màn `15-notification-fanout-burst` mutant[0]: đổi `queueMaxDepth` 1000 → 500 | **1** | `WA QUEUE_BACKLOG_OVERFLOW` (`qPeak 1000`, `err 0.75`, 215 USD) → `WA QUEUE_BACKLOG_OVERFLOW` (`qPeak 500`, `err 0.75`, 215 USD) | Giảm đỉnh tồn 1000 → 500 nhưng tăng drop sớm, `errorRate` tổng và verdict giữ nguyên |
| Giới hạn retry | Màn `04-flash-sale-tsunami` public wave: đổi `app.config.retryPolicy` `'immediate'` → `'exponential_backoff'` | **1** (`nodes[1].config.retryPolicy`) | `WA DB_WRITE_IOPS_SATURATED` (`err 1`, 190 USD) → `WA DB_WRITE_IOPS_SATURATED` (`err 0.03`, 190 USD) | **Có cải thiện metric lỗi thật** (lỗi giảm từ 1 xuống 0.03, giá không đổi), nhưng chưa lên AC vì nghẽn gốc ở write IOPS của DB |
| Tăng replica app | Tiếp trên bản đã backoff ở màn 44: đổi `app_server.replicas` 2 → 4 | **1** | `WA DB_WRITE_IOPS_SATURATED` (`err 0.03`, 190 USD) → `WA DB_WRITE_IOPS_SATURATED` (`err 0.003`, 340 USD) | Giảm lỗi thêm (`0.03 → 0.003`) nhưng tốn thêm **+150 USD/tháng** và vẫn WA do nghẽn DB |
| Đường dự phòng `fallback` | Màn 47 public wave `primary_failover` (bảng mục 5.2) | **1** (loại `kind` của cạnh) | `WA SPOF_DURING_FAILOVER` → **`AC SLO_AND_BUDGET_MET`**, giá không đổi 620 USD | **Có, đạt AC** |

Chặn trước simulator: `validateTopologySource` chặn thành công input vượt `MAX_TOPOLOGY_NODES` (`NODE_LIMIT_EXCEEDED`), vượt `MAX_TOPOLOGY_EDGES` (`EDGE_LIMIT_EXCEEDED`) và `replicaLagMs > MAX_REPLICA_LAG_MS` (`INVALID_CONFIG`) — trong test guard, `simulateArchitecture` không bị gọi (`simulatorCallCountWhenBlocked = 0`). Nếu gọi thẳng simulator không qua validate thì engine trả `CE` 0 sao. Mọi output của `failure-lab.mjs` mang `scope: 'simulator_only'`, `externalInfraTouched: false`.

### 5.4 Chi phí dự phòng, tác động phụ và phục hồi chậm ≠ mất dữ liệu

So sánh chi phí dự phòng trên màn 47 (public wave có `primary_failover` tick 1–5, `hiddenWaves: []`, mục tiêu `sla.minAvailability`):

| Cấu hình | `monthlyCostUsd` | `availability` | `verdict` / `reasonCode` | Đạt mục tiêu availability |
| --- | --- | --- | --- | --- |
| Tối thiểu (bỏ `standbyMultiAz`, mọi node 1 replica) | 243 USD/tháng | 0 | `WA SPOF_DURING_FAILOVER` | Không |
| Dự phòng HA (reference nhiều replica + standby) | 535 USD/tháng | 1 | `AC SLO_AND_BUDGET_MET` | Đạt |
| **Chi phí thêm cho dự phòng** | **+292 USD/tháng** | — | Mục tiêu phục hồi: RTO giả định nằm trong cửa sổ fault public 5 tick, RPO mô tả định tính (không phải số đo RPO riêng của engine) | — |

`explainReplicaTradeoffs` trả đủ 3 điểm văn bản và cờ boolean:
- Chi phí tăng (`costIncreases: true`, USD/tháng tăng theo số bản sao và `standbyMultiAz`).
- Replication lag tăng → nguy cơ đọc dữ liệu cũ (`replicationLagIncreases: true`, `staleReadRisk: true`, nêu rõ `replicaLagMs`).
- Nguy cơ xử lý trùng khi retry/failover nếu thiếu idempotency key: `hasIdempotencyKey: false` → `duplicateRiskWithoutIdempotency: true`; khi `hasIdempotencyKey: true` → cờ này thành `false` (`mitigatedByIdempotencyKey: true`).

`classifyRecoveryImpact`:
- `{ backlogRemaining: 450, recovered: false, ackedDataLossEvidence: false }` → `classification: 'slow_recovery_backlog'`, `isDataLoss: false`.
- `{ backlogRemaining: 0, recovered: true, ackedDataLossEvidence: true }` → `classification: 'data_loss'`, `isDataLoss: true` (chỉ khi có bằng chứng mất dữ liệu đã xác nhận).
- `{ backlogRemaining: 0, recovered: true, ackedDataLossEvidence: false }` → `classification: 'recovered_clean'`.

---

## 6. TC-74 — Mô hình hệ thống AI và RAG trong game

Phạm vi bắt buộc ghi trên **mọi output** của `rag-lab.mjs` (trường `scopeNotice` và `scopeMeta`/`isRealQuote`):
> Simulator chỉ đo tải/chi phí/độ trễ giả lập, KHÔNG đo chất lượng câu trả lờI hay grounding. Không dùng giá mô phỏng làm báo giá thật (`isRealQuote: false`) và không dùng để đánh giá Trợ giảng AI (Phases 82–94).

Các hàm mô phỏng RAG load không nhận/không gọi adapter model thật; `providerRealCallCount` luôn bằng `0`. Trong test và bộ sinh bằng chứng, một `providerSpy` được truyền kèm và kiểm tra `providerSpy.calls === 0` sau toàn bộ phép tính và chạy simulator.

### 6.1 Công thức tải token và vị trí cache

Trường năng lực token trong catalog là `COMPONENT_CATALOG.llm_router.tiers[tierId].tokenCapacityPerSec` (`getTierSpec('llm_router', tier).tokenCapacityPerSec`; `t1_starter` = 250 000 token/s, `capacityRps` = 220).

Ví dụ chính xác TC-74: `requestRps = 20`, `cacheDirectHitRatio = 0.25`, `tokensPerMissedRequest = 200`:

| Vị trí cache | `cacheHitsPerSecond` | `modelCallsPerSecond` | `tokensPerSecond` | `retrievalCallsPerSecond` | `providerRealCallCount` |
| --- | --- | --- | --- | --- | --- |
| `'before_retrieval'` (cache trước truy xuất) | 5 | **15** | **3000** | **15** (`20 × (1 − 0.25)`) | **0** |
| `'after_retrieval'` (cache sau truy xuất) | 5 | **15** | **3000** | **20** (mọi lượt vẫn retrieval) | **0** |

Cùng hit ratio nên `tokensPerSecond` và `modelCallsPerSecond` giống nhau, nhưng chi phí/số lượt retrieval khác nhau rõ (`15` vs `20`) và được tách khỏi chi phí token.

### 6.2 Công thức token thực của simulator vs `rag.mjs` (phát hiện lệch thật)

Đọc `packages/judge-sysdesign/src/simulator.ts` và `apps/web/src/domain/sysdesign/rag.mjs`:

- Simulator: `aiRps = appPassingRps × aiRatio` (trong đó `appPassingRps` là lưu lượng thực lọt tới app sau CDN static, chặn bot WAF, rate limit gateway và drop của app — **không phải thẳng `wave.rps`**), `ragRps = aiRps × (1 − 0.52 × semanticCache)`, `effectiveTokensPerReq = avgTokensPerReq × (tieredRouting ? 0.7 : 1)`, `llmDemand = ragRps × retryCarryFactor`, `tokenDemand = llmDemand × effectiveTokensPerReq`. Năng lực token còn nhân thêm `llmLiveFactor` (giảm khi `llm_router` bị `node_unhealthy`/`az_outage`...). Cờ `tokenBound` chỉ bật khi `tokenRequestCap < llmRpsCap`.
- `rag.mjs` (`estimateRagReadiness`): lấy `aiRps = max(wave.rps × wave.aiRatio)` từ tổng RPS wave — bỏ qua `botRatio` bị `guardrail_waf` chặn, bỏ qua `staticRatio`/app drop, không nhân `llmLiveFactor`, không nhân `retryCarryFactor`, và lấy `max` rờI nhau của aiRps và tokens/req có thể nằm ở hai wave khác nhau.

Hàm `computeEngineAlignedRagTokenLoad` trong `tests/spec-models/domain/sysdesign/rag-lab.mjs` cài đúng mô hình engine (đã kiểm chéo với `llm_router` `nodeLoad.peakRps` đo thật sai số ≤ 0.001 RPS trên cả 3 bài reference), còn `compareWebRagWithEngine` ghi trung thực `match: true/false`, hai giá trị và điều kiện gây lệch. **Không sửa hằng số hay công thức của `rag.mjs` và `simulator.ts` để ép khớp.**

### 6.3 Ba bài AI 50, 98, 99 — phép tính tay, wave công khai, đo simulator và parity

| Bài / slug (`problem.json`) | Public wave AI đã dùng | Tham số wave (`rps`, `aiRatio`, `botRatio`, `avgTokensPerReq`) | WAF `botBlockRatio` / `appPassingRps` tay tính (khớp simulator) | Token/s tính theo công thức `rag.mjs` (dùng raw `wave.rps`) | Token/s theo mô hình engine (dùng `appPassingRps`) | Công suất token catalog (token/s) | `webVsSimulatorParity.match` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 · `10-rag-support-copilot` (`content/problems/system-design/10-rag-support-copilot/problem.json`) | `wave-rag-normal` | 180, 0.85, 0, 1200 | WAF 0 / **180 RPS** (đo app peak khớp) | `180 × 0.85 × 0.48 × 1200 × 0.7` = **61 689.6** | **61 689.6** | 250 000 (t1 × 1) | **`true`** (absDiff = 0) |
| 98 · `19-enterprise-vector-rag-scale` (`content/problems/system-design/19-enterprise-vector-rag-scale/problem.json`) | `wave-rag-scale-base` | 1000, 0.25, 0.1, 750 | WAF 0.95 / **905 RPS** (`900 legit + 5 bot lọt`; app đo khớp) | `1000 × 0.25 × 0.48 × 750 × 0.7` = **63 000** | **57 015** | 1 000 000 | **`false`** (`absDiff = 5985`, mã nguyên nhân `WEB_AI_RPS_IGNORES_WAF_BOT_BLOCK_AND_EDGE_FLOW`) |
| 99 · `20-codereview-agent-fleet` (`content/problems/system-design/20-codereview-agent-fleet/problem.json`) | `wave-review-base` | 1500, 0.16, 0.12, 900 | WAF 0.95 / **1329 RPS** (`1320 legit + 9 bot lọt`) | `1500 × 0.16 × 0.48 × 900 × 0.7` = **72 576** | **64 302.336** | 1 250 000 | **`false`** (`absDiff = 8273.664`, cùng nguyên nhân bỏ qua bot WAF/edge flow) |

Bốn bước phép tính tay (ghi đầy đủ trong `handCalculation.steps`):
1. `appPassingRps` = lượt động hợp lệ sau bot + bot lọt qua WAF (`legitDynamicRps + passingBotsRps`).
2. `aiRps = appPassingRps × aiRatio`.
3. `effectiveLlmRps = aiRps × (1 − semanticHit)` với `semanticHit = 0.52` khi có `redis_cache` `semanticCache: true` reachable từ ingress.
4. `tokenDemandPerSec = effectiveLlmRps × avgTokensPerReq × tieredFactor` (`tieredFactor = 0.7` khi `llm_router` bật `tieredRouting`, ngược lại 1); công suất token = `Σ tokenCapacityPerSec(tier) × replicas`.

`simulationSeedOrWaveId` ghi `publicWaves[].id` tương ứng (`wave-rag-normal`, `wave-rag-scale-base`, `wave-review-base`) và ghi rõ engine không có PRNG seed riêng (không `Math.random`/`Date.now`) — chạy lại cùng tham số wave cho chuỗi số byte-identical.

Số đo simulator `purpose: 'submit'` trên reference topology (chỉ trích phần public-safe và số tổng hợp chi phí, không chứa `waveId` hidden):

| Level | Verdict / `reasonCode` | Sao | `monthlyCostUsd` (USD) | `infrastructureCostUsd` | `inferenceCostUsd` | `p95LatencyMs` (public summary) | `llm_router` `nodeLoad.peakRps` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 | `AC` / `SLO_AND_BUDGET_MET` | 3 | 529.072 | 250 | 279.072 | 128.726 ms | 73.44 (cap 220 RPS) |
| 98 | `AC` / `SLO_AND_BUDGET_MET` | 3 | 1133.665 | 553 | 580.665 | 63.595 ms | 108.6 (cap 880 RPS) |
| 99 | `AC` / `SLO_AND_BUDGET_MET` | 3 | 1857.708 | 1020 | 837.708 | 62.866 ms | 102.067 (cap 1100 RPS) |

Kiểm chéo chi phí inference phép tính tay: công thức engine (`ragRps × RAG_MONTHLY_AI_PEAK_SECONDS [2000 giây cao điểm] × avgTokens / 10^6 × đơn giá tier` với đơn giá `RAG_TIERED_USD_PER_1M_TOKENS = 0.95` USD/1M token khi tiered, ngược lại `RAG_FRONTIER_USD_PER_1M_TOKENS = 3` USD/1M token) tính trên wave công khai đầu tiên cho lần lượt **167.443 / 154.755 / 174.535 USD** — khớp chính xác với `publicWavePreview.monthlyCostUsd − infrastructureCostUsd` (`417.443 − 250 = 167.443`; `707.755 − 553 = 154.755`; `1194.535 − 1020 = 174.535`). Phần chênh so với `inferenceCostUsd` top-level của lượt `submit` đến từ các hidden wave (đã chạy nội bộ trong simulator nhưng không đưa chi tiết wave kín vào tài liệu).

Mọi bản ghi ba bài đều có `inferenceLimits`: `isRealQuote: false`, `measuresAnswerQuality: false`, `measuresGrounding: false`, `measuresProviderRealBilling: false`, `notReusableForTutorAiEvaluationPhases: '82-94'`.

### 6.4 Các trường hợp lệch `match: false` khác và kiểm chứng cứu bão hòa token

1. **Bão hòa token khi `node_unhealthy` làm giảm `llmLiveFactor`** (màn 50, `hiddenWaves: []`, `llm_router` 2 replica, public wave `rps: 400, avgTokensPerReq: 3000`, fault `node_unhealthy` tick 0–7):
   - Simulator ném trong crash log nội bộ `TOKEN_CAPACITY_SATURATED` với mức demand `342720` và ngưỡng công suất giảm còn `250000` (từ 500 000 nhân hệ số sống 0.5).
   - Trong khi đó check `token_throughput` của web `estimateRagReadiness` vẫn báo **`ok: true`** (nghĩ công suất 500 000 đủ) → `compareWebRagWithEngine` trả `match: false` (`capacity web = 500000`, `engine = 250000`). Minh chứng trực tiếp cho nguy cơ lệch ngưỡng cảnh báo giữa web và engine khi có sự cố hạ tầng.
2. **App bottleneck làm `appPassingRps` khác `wave.rps`** (màn 50 reference, public wave `rps: 1200`):
   - Web tính demand `411264` token/s từ `wave.rps = 1200`; số đo `llm_router` `peakRps` thực là `265.2 RPS` → nhu cầu engine `222768` token/s (`absDiff = 188496` token/s, `match: false`).

Kiểm chứng bão hòa token được cứu bằng `tieredRouting` (đổi đúng 1 trường `llm_router.config.tieredRouting` `false → true`, `changedFieldCount = 1`, cùng public wave clone `rps: 350, avgTokensPerReq: 2000`):

| Biến thể | Verdict / `reasonCode` tổng | `reasonCode` của public wave trong preview | `errorRate` | `p95LatencyMs` | Chi phí tháng (`monthlyCostUsd`) |
| --- | --- | --- | --- | --- | --- |
| `tieredRouting: false` | `WA TOKEN_CAPACITY_SATURATED` (crash metric 285 600 > ngưỡng 250 000) | `TOKEN_CAPACITY_SATURATED` | 0.083 | 15007.99 ms | 1963.6 USD |
| `tieredRouting: true` | `WA TOKEN_BUDGET_BLOWOUT` (lý do tổng chuyển sang ngân sách tháng vì vẫn vượt `hardBudgetUsd` sau khi hết lỗi bão hòa token) | **`SLO_MET`** | **0** | **167.549 ms** | 792.64 USD |

Nhận xét trung thực: bật `tieredRouting` **loại bỏ hoàn toàn bão hòa năng lực token** (`TOKEN_CAPACITY_SATURATED` biến mất khỏi crash diagnostics, wave public đạt `SLO_MET`, `errorRate` 0.083 → 0), nhưng chưa đủ ngân sách tháng (`hardBudgetUsd`) nên `reasonCode` tổng ở mức kết quả là `TOKEN_BUDGET_BLOWOUT` — cần thêm semantic cache/giảm chi phí mới qua budget.

### 6.5 Chuỗi thay đổi từng bước trên màn 50 và phân loại nghẽn

Chuỗi 4 bước (public wave clone `rps: 350, avgTokensPerReq: 2000`, `hiddenWaves: []`, mỗi bước tính lại `estimateRagReadiness`, `computeRagTokenLoad` và chạy `simulateArchitecture` sau khi `validateTopologySource` pass):

| Bước | `semanticCache` | `tieredRouting` | Web `tokenDemandPerSec` / `utilization` | `ragTokenLoad.tokensPerSecond` (model calls/s) | Simulator `verdict` / `reasonCode` | `monthlyCostUsd` (`inferenceCostUsd`) | `errorRate` / `p95` | Hành động `recommendRagActions` gợi ý |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 (nền cả 2 bật) | `true` | `true` | 199 920 / 0.8 | 199 920 (142.8 calls/s) | `WA` / `TOKEN_BUDGET_BLOWOUT` | 792.64 (542.64) | 0 / 167.549 ms | `reduce_monthly_cost` |
| 1 (tăng nhu cầu token tới 2000 và tắt cache + tiered) | `false` | `false` | 595 000 / 2.38 | 595 000 (297.5 calls/s) | `WA` / `TOKEN_CAPACITY_SATURATED` | 3775 (3570) | 0.561 / 64604.471 ms | `enable_semantic_cache`, `enable_tiered_routing`, `scale_llm_router` |
| 2 (bật lại semantic cache) | `true` | `false` | 285 600 / 1.142 | 285 600 (142.8 calls/s) | `WA` / `TOKEN_CAPACITY_SATURATED` | 1963.6 (1713.6) | 0.083 / 15007.99 ms | `enable_tiered_routing`, `scale_llm_router` |
| 3 (bật thêm tiered routing) | `true` | `true` | 199 920 / 0.8 | 199 920 (142.8 calls/s) | `WA` / `TOKEN_BUDGET_BLOWOUT` | 792.64 (542.64) | 0 / 167.549 ms | `reduce_monthly_cost` |

Bật semantic cache giảm đúng `tokenDemandPerSec` theo hệ số `RAG_SEMANTIC_CACHE_HIT_RATIO = 0.52` (từ 595 000 xuống 285 600 token/s), khi vượt nguồn token thì `recommendRagActions` gợi ý `enable_semantic_cache` / `enable_tiered_routing` / `scale_llm_router`.

`classifyRagBottleneck` phân biệt 3 nhánh:
- Token demand > token capacity (285 600 > 250 000): `bottleneck: 'generation_token'`, tham chiếu mã engine `TOKEN_CAPACITY_SATURATED`.
- Token còn dư (50 000 < 250 000) nhưng retrieval demand > retrieval capacity (450 > 300): `bottleneck: 'retrieval'`.
- Cả hai đều trong công suất: `bottleneck: 'none'`.

---

## 7. Bằng chứng lưu trữ, lệnh kiểm chứng và phạm vi chưa chạy

### 7.1 Bằng chứng máy đọc được

- File JSON bằng chứng: nằm cùng thư mục `reports/` của gói roadmap `261226-1624-codenavi-judge-roadmap`, tên `sysdesign-learning-evidence-v1.json` (trong tài liệu này cố ý không tạo liên kết Markdown tới thư mục `plans`).
- Trường `payloadSha256` là SHA-256 trên chuỗi canonical JSON (key sắp xếp tăng dần) của toàn bộ object khi bỏ trường `payloadSha256`, sau khi chuẩn hóa LF `.replace(/\r\n/g, '\n')`. Test tính lại hash này và so khớp.
- Trường `goldenVectors.lfSha256` ghi hash LF của `tests/sysdesign/golden-vectors.json`: `8333ed390420f19010b561e6b05367bdc3dbb6ebb521cf15ec0ef3d837b6fbc0` (giống hệt blob `HEAD`, không đổi).
- File bằng chứng không chứa `crashReport`, không chứa `waveId` của bất kỳ hidden wave nào trong 20 manifest và không có timestamp wall-clock để tái tạo xác định.

### 7.2 Lệnh kiểm chứng và kết quả

Toàn bộ lệnh dưới đây chạy trên cây kiểm chứng sạch dựng từ `git archive HEAD` + các file `.mjs`/test/doc/bằng chứng mới + `extraHeadEdits` áp nguyên văn lên blob `HEAD` của `preflight.mjs`, `rag.mjs` và `workbench.mjs` (không dùng file working tree của `workbench.mjs`), khi spawn `node --test` xóa biến môi trường `NODE_TEST_CONTEXT`:

1. `node --test` gồm toàn bộ test mới trong `tests/infra/` (`sysdesign-learning-tc70-74.test.mjs` 29 test và `sysdesign-reachability-u17b.test.mjs` 7 test) cùng `tests/infra/system-curriculum-tc75.test.mjs`, `tests/sysdesign/engine.test.ts`, `tests/sysdesign/golden.test.ts`, `tests/sysdesign/catalog.test.ts`, `tests/sysdesign/oracle.test.ts`, `tests/e2e/sysdesign-domain.test.mjs`, `tests/e2e/sysdesign-rag.test.mjs`, `tests/e2e/ide-components.test.mjs`, `tests/infra/folder-layout.test.mjs` → **exit 0, 123 test, pass 123, fail 0, skipped 0**.
2. Chạy bổ sung `tests/e2e/ide-history.test.mjs` trên cùng cây sạch → **exit 0, 14 test pass, fail 0, skipped 0**.
3. `node infra/scripts/gates/boundaries.mjs` → **exit 0** (không chu trình import giữa module mới và `preflight.mjs`/`rag.mjs`/`workbench.mjs`).
4. `node infra/scripts/gates/check-doc-links.mjs docs/system-learning-tc70-74.md` → **exit 0** (mọi tham chiếu đường dẫn trong tài liệu đều phân giải được).

Đường dẫn cây sạch đã chạy kiểm chứng thành công (được giữ nguyên trên đĩa, không xóa thư mục chứa junction `node_modules`):
`C:\Users\Admin\AppData\Local\Temp\opencode\sysdesign-70-74-work\verify-final-1798398176516-396427\tree`

### 7.3 Phạm vi `NOT_RUN` còn lại (báo trung thực, không phải `PASS`)

- **UI trình duyệt thật / gate G3**: chưa chạy thử DOM/canvas thật trên trình duyệt cho reducer graph-document, bảng tick, bảng đồ thị sự cố hay đồ thị RAG. Các kết quả ở đây là kiểm chứng hàm thuần, view-model thuần và engine simulator.
- **NgườI học thật**: chưa tổ chức phiên kiểm thử với ngườI học thật cho các mục yêu cầu ngườI học tự tách mục tiêu, tự kiểm bảo toàn, tự nêu giả thuyết hay tự phân biệt nghẽn truy xuất/nghẽn sinh.
- **Kiểm thử nút sao chép trên canvas và thí nghiệm đổi 1 biến phân vùng khách hàng (tenant sharding)**: reducer chưa có hàm duplicate node chuyên dụng; phương án sharding mới chỉ tái hiện mã lỗi `HOT_SHARD_SKEW` từ bộ mutant/starter chứ chưa chạy cặp đối chứng giảm skew bằng sharding.
- **Worker G6 / Phase 52 và các gate go-live**: `NOT_RUN`, không thuộc phạm vi offline này.
- **Mô hình LLM / nhà cung cấp thật**: `0` lờI gọi thật — đây là **điều kiện bắt buộc đạt** của TC-74 (`providerRealCallCount = 0`), không phải thiếu sót của phần load giả lập.

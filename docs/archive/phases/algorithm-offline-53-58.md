<!-- layout: historical -->

# Algorithm Offline Phases 53–58 (TC-53..TC-58)

Tài liệu tổng hợp bằng chứng kiểm chứng **offline** cho sáu phase Game Algorithm (53–58) của lộ trình CodeNavi.
Phạm vi bằng chứng gồm hai lớp tách biệt và **không bao giờ trộn lẫn**:

1. **Hồ sơ sư phạm offline (F20 offline audit)**: kiểm tính đầy đủ của dossier 32 màn, đồ thị tiền đề không chu trình (Kahn), `example` lấy từ `samples` công khai, `newVariant` khác mọi `samples` và `testcases`, `statement.vi`/`statement.en` non-empty, `algorithm` qua `validateAlgorithmSpec` và sinh được harness bằng `generateHarness`.
2. **Chấm cục bộ trên host (`local-preview`)**: chạy thật harness do `packages/judge-algorithm/src/index.ts` (`generateHarness`) sinh ra trên các runtime cục bộ (`node`, `python`, `g++`, `javac`/`java`), chấm bằng chính `checkStdio` / `checkStructured` của package. Đây là **preview/minh họa cục bộ**, **không phải** chấm submit G6 trên go-judge sandbox và **không phải** chứng nhận Phase 52 (128/132 cặp).

Các nhãn phạm vi dùng thống nhất:

- `PASS` / `FAIL`: lệnh kiểm chứng thực sự đã chạy và đạt / không đạt trong phạm vi nêu rõ.
- `NOT_RUN_BROWSER_UI`: chưa chạy test giao diện trên trình duyệt thật (`npm run test:game:browser` hoặc bộ test E2E trình duyệt).
- `NOT_RUN_HUMAN_STUDY`: chưa thử nghiệm với người học mới thật (không có người tham gia nào trong phạm vi offline).
- `NOT_RUN_EXTERNAL_SANDBOX`: chưa chạy chứng nhận trên sandbox Linux cách ly / go-judge (G6 / Phase 52 / J4).
- `NOT_RUN_BY_POLICY_DOCKER`: `certify:algorithm:local` không được chạy vì lệnh này dùng Docker và đọc `.env`, vi phạm luật an toàn của đợt làm việc.

## 1. Các file bằng chứng

Các module miền thuần (browser-safe, không import `node:*`, không import `features/` hay `components/`, không phụ thuộc package ngoài):

- `tests/spec-models/domain/algorithm-learning/lesson-reducer.mjs` — TC-53: schema `lessonVersion: 1`, `validateLesson`, reducer thuần `reduceLesson`, `buildPublicLessonBundle`.
- `apps/web/src/domain/algorithm-learning/step-player.mjs` — TC-54: `createStepPlayer` checkpoint theo đoạn, snapshot deep-freeze, `tableRows`, `mapPlayerKey`, `exportPublicTrace`.
- `tests/spec-models/domain/algorithm-learning/harness-codec.mjs` — TC-55 phần thuần: codec `int64`/`-0.0` helper, `assignNodeIds`/`encodeGraphWithIds`/`decodeGraphWithIds`, spec ví dụ cộng dồn `Accumulator`/`accumulate` ở 3 khung, `composeFunctionSource`, `checkStarterAgainstSpec`, `runtimePairAvailability`.
- `tests/spec-models/domain/algorithm-learning/trace-debug.mjs` — TC-56: `diffTraces`, `findPairPositions`, `pairSearchTrace`, `buildErrorScenarios`, `buildProgressiveHint`, `toSampleChecks`.
- `tests/spec-models/domain/algorithm-learning/complexity-counters.mjs` — TC-57: bộ đếm thao tác instrumented (không đo wall-time), Kahn `topologicalSortKahn`, BFS/Dijkstra, các hàm tương phản đoạn đóng/nửa mở và 0/1 vs unbounded, `predictThenCount`, `buildUnhintedVariants`.
- `tests/spec-models/domain/algorithm-learning/curriculum-graph.mjs` — TC-58: `PEDAGOGICAL_PREREQUISITES`, `analyzePrerequisiteDag`, `canSelectLevel`, `shortestPath`, `returnAfterDropoutPath`, `isJ3StdinStdoutAllowed`, `auditCurriculum`.
- `tests/spec-models/domain/algorithm-learning/curriculum-solvers.mjs` — solver tham chiếu thuần cho 32 bài (dùng để tính `expected` của `newVariant`) và `newVariantInputForLevel` sinh input mới.

File audit và bằng chứng chạy:

- `infra/release/algorithm-curriculum-audit.mjs` — script Node audit (được dùng `node:fs`, `node:child_process`, import `packages/judge-algorithm/src/index.ts`); **import không có side-effect ghi đĩa**; cờ `--write-dossier` ghi dossier JSON với line ending LF.
- `apps/web/src/domain/algorithm-learning/curriculum-dossier-v1.json` — dossier tĩnh 32 màn sinh bởi `--write-dossier` (đã kiểm byte LF, không CR, và `deepEqual` với output build mới).
- `tests/infra/algorithm-learning-tc53-55.test.mjs` (21 test)
- `tests/infra/algorithm-debug-transfer-tc56-57.test.mjs` (13 test)
- `tests/infra/algorithm-curriculum-tc58.test.mjs` (11 test)

## 2. Đối chiếu campaign, catalog và 2 thế giới Algorithm

Dữ liệu đọc trực tiếp từ `content/game/campaign.json`, `content/problems/algorithms/catalog.json` và 32 tệp `problem.json` trong từng thư mục `content/problems/algorithms` (không sửa bất kỳ byte nào trong `content/`):

| Thế giới | Số màn | Tập levelId | maxStars | 3 × số màn | Boss (`isBoss: true`) | Tính nhất quán |
|---|---:|---|---:|---:|---|---|
| `algo-1-foundations` | 20 | `1`..`20` | 60 | 60 | `10`, `20` | Khớp `title`, `slug`, `mode`, `problemId` giữa campaign ↔ catalog ↔ problem.json |
| `algo-2-advanced` | 12 | `68`..`79` | 36 | 36 | `79` | Khớp `title`, `slug`, `mode`, `problemId` giữa campaign ↔ catalog ↔ problem.json |

- Tổng **32 `levelId` duy nhất** (`new Set(ids).size === 32`), mỗi `levelId` map đúng một `problemId` trong catalog.
- **Tình trạng chứng nhận thật của cả 32 bài trong catalog**: `status === "draft-unverified"`. Vì vậy cột Phase 52 trong mọi bảng đều là **`draft-unverified` (chưa chứng nhận G6)**, kể cả khi hồ sơ offline F20 và reference harness cục bộ đều PASS.
- Phân bố `mode` trong cả 32 bài: `stdin_stdout` = **5** (`1`, `2`, `3`, `4`, `74`), `function` = **21**, `class_sequence` = **6**.
- Nhóm kiến thức trong dossier: **Mảng/chuỗi/khoảng** = 8 màn, **Cấu trúc dữ liệu / danh sách / cây / lớp trạng thái** = 14 màn, **Đồ thị** = 4 màn (`3`, `10`, `73`, `74`), **Quy hoạch động** = 6 màn (`4`, `11`, `70`, `71`, `72`, `76`). Tổng `8 + 14 + 4 + 6 = 32`.

### Tách hai cột F20 offline và Phase 52 — con số 128 / 132 / 272 / 276 lấy từ đâu?

Theo đặc tả Phase 52 (TC-52) và F20 trong kế hoạch lộ trình:

- **128 cặp Algorithm** là tích **32 bài × 4 runtime** (`cpp`, `python`, `java`, `javascript` — khớp hằng `RUNTIMES` của `packages/judge-algorithm/src/index.ts`). Dòng mô tả F20 của kế hoạch ghi rõ: mốc `32 × 4 = 128 cặp`, chỉ cộng bốn cặp C17 khi J3 được duyệt và đủ chứng nhận.
- **132 cặp Algorithm** là khi C17 (C17 chạy C trên GCC) được bật và chỉ mở đúng **4 bài nhập môn `01–04`**: `128 + 4 = 132` (tương ứng `132` và 13 cặp chế độ ở J4; không phải cộng C cho cả 32 bài).
- **272 / 276 tổ hợp cơ sở** là tổng toàn hệ thống tại Phase 52 (`128 Algorithm + 64 SQL + 60 Patterns + 20 System Design = 272`, hoặc **276** khi bật C17 ở bài `01–04`), cần symmetric set difference `(Expected \ Actual) ∪ (Actual \ Expected) = ∅` bằng ∅ và ca bỏ qua không tính đạt.
- **12 cặp mode/runtime** (`3` chế độ × `4` runtime) là ma trận hợp đồng giao thức (`tests/algorithm/mode-runtime-registry.test.ts`), **khác** với 128 cặp bài/runtime.
- Lưu ý kỹ thuật đã ghi trong kế hoạch Phase 52: `infra/release/candidate-dossier.mjs` hiện tính bằng `pairMode: 'function'` nhân đều, cần đổi sang cộng tập cặp duy nhất theo từng manifest trước khi ký chứng nhận C17 (việc sửa file đó thuộc Phase 52, **không nằm trong phạm vi** của đợt offline này).

## 3. TC-53 — Bằng chứng bộ reducer bài học thuần

- **Schema**: `lessonVersion === 1`; test chấp nhận biên đúng **32 phần tử** dữ liệu và **200 action**, từ chối **33 phần tử** và **201 action**; `actions` chỉ thuộc allowlist hữu hạn (15 loại hành động thẻ), từ chối action có key `code` / `script` / `fn` / `eval` / `exec` / `run` / `sourceCode` hoặc giá trị hàm.
- **Tính thuần và bất biến**: chạy hai lần cùng chuỗi action cho kết quả `deepEqual` tuyệt đối; state đầu vào đã `Object.freeze` đệ quy không bị mutate (`data` của state mới tách biệt hoàn toàn); mã nguồn `lesson-reducer.mjs` không chứa `Date.now(` hay `Math.random(`.
- **Không lộ dữ liệu kín / lời giải**: `buildPublicLessonBundle(problem, lesson)` chỉ lấy metadata allowlist (`samples` công khai, statement, metadata thẻ). Test chạy trên **cả 32 bài thật**, serialize `JSON.stringify(bundle)` và kiểm:
  - Không có key `"referenceSolutions"`, `"mutantSolutions"`, `"hiddenWaves"`, `"testcases"`, `"editorial"`.
  - Không chứa `input` thô và dạng JSON-escape của **mọi testcase có `hidden === true`**.
  - Không chứa chuỗi code của mọi `referenceSolutions` / `mutantSolutions`.
- **Kịch bản số liệu**: dãy `[0, -3, 8]` có `n = 3`; kéo ký hiệu `n` ra ngoài vùng cộng (`nZone = 'outside'`, `symbolInSumZone = false`), không trộn `n` vào mảng giá trị; dự đoán rồi mở/cộng từng phần tử cho `runningTotals = [0, -3, 5]` và `sum = 5`.
  - Hai hoán vị `[8, 0, -3]` và `[-3, 8, 0]` đều có `sum = 5`, với `runningTotals` lần lượt `[8, 8, 5]` và `[-3, 5, 5]` khác nhau và khác `[0, -3, 5]`.
  - **Cộng nhầm `n` thay vì phần tử**: sau khi cộng `a[0] = 0` (tổng 0), hành động `add_card` với `source: 'n'` (hoặc `add_n`) tại `nextIndex = 1` cộng `3` thay vì `-3` → `sum = 3`. Reducer đánh dấu `hasError: true`, `pendingError.kind = 'n_instead_of_element'`, và `firstWrongStep` trỏ **đúng chỉ mục bản ghi sai đầu tiên trong `state.steps`** (mọi phần tử `steps` trước nó có `correct: true`, phần tử tại `firstWrongStep` có `correct: false`; trường `pendingError.arrayIndex` cho biết chỉ số mảng bị cộng sai là `1`). Quy ước này nhất quán cho mọi loại bước (kể cả bước dự đoán sai hay thao tác kéo ký hiệu).
  - Sửa bằng `retry_current_step` tính lại tổng từ các bước cộng đã đúng/sửa (`sum = -3`, `corrected = true`, `hasError = false`) nhưng **giữ lịch sử `firstWrongStep`** để phản ánh bước từng sai.
  - Vòng lặp chỉ số 0: `loop_start` → `loop_step` × 3 cho `loopIndex` lần lượt `0, 1, 2`, `accessedIndices = [0, 1, 2]` (không bao giờ truy cập `i = 3`), tổng `0 → -3 → 5`.
  - **Màn 5** (`05-pair-indices`, `levelId: "5"`): đề thật yêu cầu "hai chỉ số khác nhau `i, j` sao cho `values[i]+values[j]=target`" (giới hạn đề `2 ≤ n ≤ 1000`, đảm bảo có lời giải). Kịch bản phân biệt **hai vị trí cùng giá trị** dùng dãy `[3, 3]` target `6`: chọn `indexA=0, indexB=0` bị từ chối (`same_position`), chọn `indexA=0, indexB=1` hợp lệ (`[0, 1]`) dù hai giá trị bằng nhau; chọn trên mảng 1 phần tử `[3]` bị từ chối `index_out_of_bounds`. Quan hệ với đề màn 5: đây là micro-scenario sư phạm minh họa bất biến "hai vị trí phân biệt", còn giải đầy đủ bài màn 5 xử lý miền `n ≥ 2`.
- **Hai đường học và `new-to-code`**: `guided` có `guide` từng bước, `independent` có `guide === null`; cả hai chạy trên cùng `reduceLesson`, lưu `firstWrongStep` (hoặc `null`) và `learnerExplanation` kèm danh sách `learnerExplanations` (`{ step, text }`). Đường `new-to-code` chạy hoàn chỉnh tới `completed: true`, `sum = 5` khi `languageId: null`. Mọi action thẻ đều giữ `stars` nguyên (`starsAfter === starsBefore`, không cấp sao). Khi gặp `syntax_error` / `kind: 'syntax'`, reducer tạo `fallbackCard` thuộc loại thẻ thao tác với `data` giữ nguyên `[0, -3, 8]`.

## 4. TC-54 — Bằng chứng bộ phát lại bước

- **Reducer thuần ngăn xếp**: chuỗi `push 2`, `push 5`, `pop` kết thúc với `stack = [2]`, `top = 2` (đỉnh là `stack[stack.length - 1]`), `lastPopped = 5`, `poppedHistory = [5]`.
- **Checkpoint và lùi bằng phục hồi + phát lại tiến**: snapshot checkpoint lưu tại chỉ số `0, 4, 8, 12` khi `segmentSize = 4` (bộ mặc định là 16 bước theo thiết kế step engine). Mọi `seekTo` / `seekBack` / `prev` đều tính `cp = floor(k / segmentSize) * segmentSize` rồi chạy tiến từ `checkpoints.get(cp)` tới `k`, **không tua ngược bằng phép đảo thủ công**. `lastRestore` ghi nhận `{ target, fromCheckpoint, replayedSteps }` để test kiểm chứng cơ chế này.
- **Snapshot bất biến**: mọi snapshot checkpoint và snapshot trả về từ `getStateAt` đều được `Object.freeze` đệ quy; test thử `frozen.stack.push(...)` ném `TypeError`; chuỗi JSON của toàn bộ snapshot checkpoint không đổi sau vòng lặp tua.
- **10 chu kỳ lùi–tiến**: lặp 10 chu kỳ trộn `seek(0)`, `seekToEnd()`, `next()` tới cuối, `seekBack(3)`, `seekTo(5)` trên trace 12 hành động luôn cho state cuối `deepEqual` với kết quả chạy tiến thuần độc lập, `score`/`points` không đổi. Trên đúng chuỗi `push 2, push 5, pop` (`segmentSize: 2`), 10 chu kỳ `seek(0)` → `seekToEnd()` / `next()` đều kết thúc với `stack` bằng `[2]`, `score` giữ nguyên.
- **Tốc độ chỉ đổi lịch phát**: `setSpeed(0.5 | 1 | 2 | 4)` chỉ đổi `playbackIntervalMs = baseIntervalMs / speed` và `nextFrameAt` trên clock tiêm vào; kết quả cuối cùng và `score` giống hệt nhau ở mọi tốc độ. Player không tự tạo timer nội bộ mà tiến bước theo `tick(nowMs)` trên clock tiêm vào, nên không còn timer chạy ngầm sau khi rởi màn; `dispose()`/`stop()` dừng phát và chặn tiếp tục playback.
- **Chế độ bảng**: `tableRows(player)` sinh `length + 1` dòng; test kiểm mọi bước `k` đều khớp `player.getStateAt(k)` và khớp `player.getState()` sau khi `seekTo(k)` (bao gồm `stack`, `top`, `lastPopped`, `changedFrom`, `reason`).
- **Trace JSON công khai**: `exportPublicTrace` mang nhãn mặc định `"Ví dụ minh họa"` và `labelKind: 'illustrative-example-not-user-code-debugger'` (không giả là debugger của mã học viên); round-trip `JSON.parse(JSON.stringify(x))` `deepEqual` chính nó; loại bỏ các trường `referenceSolutions`, `mutantSolutions`, `testcases`, `hidden`, `hiddenWaves`, `editorial`.
- **Bàn phím & giảm chuyển động**: `mapPlayerKey` ánh xạ đủ 5 phím `ArrowRight → next`, `ArrowLeft → prev`, `Home → seek-start`, `End → seek-end`, `' '` (Space) → `toggle-play` (phím khác trả `null`). `reducedMotion: true` đặt `playbackIntervalMs = 0`, nhưng chuỗi trạng thái logic qua từng bước (`getLogicalTrace()` và lặp `next()`), trạng thái cuối và `score` giống hệt `reducedMotion: false`.
- **Phạm vi chưa chạy**: `NOT_RUN_BROWSER_UI` — chưa render và tương tác bộ phát trên trình duyệt thật.

## 5. TC-55 — Ba khung harness, codec và khóa nháp

### 5.1 Ví dụ minh họa "cộng dồn 2 và 3" ở 3 khung

Cùng ý tưởng tích lũy từ `0`, cộng `2` rồi cộng `3` ra `5`:

- `stdin_stdout`: đọc `"2 3\n"` từ stdin, in `"5"` ra stdout; spec `comparison: { kind: 'tokens' }`.
- `function`: hàm `accumulate(values)` với `values` kiểu `array<int32>` và `returns: 'int32'`; input `[[2, 3]]` cho kết quả `5`. Phần người học sửa nằm trong vùng `BEGIN LEARNER ... END LEARNER` của `starterCode`/`sourceFile` (file `submission.cjs` / `submission.py` / `submission.cpp` / `Solution.java` trong `plan.files`), **tách khỏi** file wrapper của harness (`runner.cjs` / `runner.py` / `main.cpp` / `Main.java`, trường `plan.entrypoint` khác `plan.sourceFile`).
- `class_sequence`: lớp `Accumulator`, constructor không tham số khởi tạo `value = 0`, các method `add(value: int32): int32` và `getValue(): int32`. Chuỗi lời gọi `['Accumulator', 'add', 'add', 'getValue']` với arguments `[[], [2], [3], []]` chạy trên **cùng một instance** cho kết quả `[null, 2, 5, 5]` — phần tử đầu `null` là giá trị trả về đại diện của bước khởi tạo theo đúng contract của `judge-algorithm`, và tích lũy **không reset giữa lời gọi** (`0 + 2 = 2`, `2 + 3 = 5`). Chạy lại với chuỗi mới `['Accumulator', 'getValue']` (instance thứ hai mới) cho `[null, 0]` — **instance mới bắt đầu lại ở `0`**.

### 5.2 Ma trận 3 mode × 4 runtime chạy thật (`local-preview`)

Môi trường host dò thấy qua `--version`: Node `v24.12.0` (`process.execPath`), Python `3.14.2` (`python` trên PATH), `g++` `13.1.0` (MSYS2 trên PATH), `javac`/`java` `26.0.1` trên PATH.

Mỗi ô chạy bằng cách ghi toàn bộ `plan.files` từ `generateHarness` vào thư mục tạm `fs.mkdtempSync(path.join(os.tmpdir(), 'cn-tc55-'))`, biên dịch (nếu có) và spawn tiến trình thật (Python chạy với `-I` và `PYTHONDONTWRITEBYTECODE=1`), rồi chấm đầu ra bằng `checkStdio` / `checkStructured` của `packages/judge-algorithm/src/checker.ts`. Nhãn phạm vi của toàn bộ bảng này là **`local-preview`** (**không phải** G6, **không phải** sandbox go-judge, **không phải** chứng nhận 128 cặp của Phase 52). Toàn bộ file chạy thử đều nằm ngoài repo ở OS temp, không tạo `__pycache__` trong repo.

| Mode | Input chính | Kỳ vọng | javascript (node) | python | cpp (g++) | java (javac/java) | Chạy instance thứ hai (`getValue` mới) |
|---|---|---|---|---|---|---|---|
| `stdin_stdout` | stdin `"2 3\n"` | stdout `5` | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | Không áp dụng |
| `function` | `[[2, 3]]` | `5` | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | **AC**, exit 0 (`5`) | Không áp dụng |
| `class_sequence` | `['Accumulator','add','add','getValue']` | `[null, 2, 5, 5]` | **AC**, exit 0 (`[null,2,5,5]`) | **AC**, exit 0 (`[null,2,5,5]`) | **AC**, exit 0 (`[null,2,5,5]`) | **AC**, exit 0 (`[null,2,5,5]`) | Cả 4 runtime **AC**, instance mới trả `[null, 0]` |

Tổng kết ma trận `local-preview`: **12/12 ô đạt `AC` (exit code 0)**, cả 4 ô fresh-instance đều `AC` với giá trị mới `[null, 0]`; `checkStarterAgainstSpec` đạt `ok: true` cho cả 12 tổ hợp. Bằng chứng máy đọc được lưu tại JSON ma trận trong thư mục `reports` của lộ trình (ngoài `docs/` này).

Bằng chứng chấm thật chứ không trả đáp án dựng sẵn: khi thay thân hàm học viên bằng `return 4;` (JS) và `return 4` (Python) rồi chạy lại cùng `generateHarness`, harness chạy `exitCode: 0` nhưng `checkStructured` trả verdict **`WA`** (`reason` không khớp expected `5`). Như vậy preview chạy đúng code của học viên và chấm bằng checker thật.

### 5.3 Kiểm hợp đồng spec/starter và phạm vi khóa tổ hợp

- `validateAlgorithmSpec` của package chấp nhận 3 spec hợp lệ; ném `ContractError` khi:
  - `functionName` là từ khóa `'class'`, bắt đầu bằng số `'1bad-name'`, hoặc chứa khoảng trắng `'has space'` (kiểm tra identifier của package);
  - `class_sequence` có `methods: []` (mảng rỗng) hoặc thiếu `methods`;
  - `returns` dùng `TypeSpec` không tồn tại (`'int128'`).
- `generateHarness` chỉ chấp nhận runtime trong `RUNTIMES = ['cpp', 'python', 'java', 'javascript']`; truyền `'c'` hoặc `'rust'` đều ném `ContractError` (không fallback ngầm sang Java).
- `checkStarterAgainstSpec(spec, source, runtime)` đối chiếu tên hàm (`accumulate` trong spec), số tham số (arity = số `parameters`), `className` và danh sách `methods` của `class_sequence`. Test minh họa ba trường hợp lệch starter so với manifest: sai tên hàm (`computeSum`), sai arity (`accumulate(a, b)`), thiếu method `getValue` trong lớp `Accumulator` — cả ba cho `ok: false`.
- **Khóa đúng tổ hợp bài/runtime, vẫn cho đọc đề**: `runtimePairAvailability` trả `allowSubmit: false`, `allowRun: false`, `starterEditable: false`, `problemReadable: true`, kèm `lockedPair: { mode, runtime, reasons }` xác định đúng cặp `(mode, runtime)` bị khóa.

### 5.4 Codec: `int64`, float `-0.0` và node trùng giá trị

- **`int64`**: theo `packages/judge-algorithm/src/contract.ts`, wire format là object `{"$int64": "<chuỗi thập phân>"}`, còn trong JS runtime harness chuyển sang `BigInt` và khi decode kết quả trả lại dạng `{"$int64": ...}`. Test dùng `9007199254740993` (lớn hơn `Number.MAX_SAFE_INTEGER = 9007199254740991` tới 2 đơn vị, nếu ép qua `Number` sẽ thành `9007199254740992`): chạy hàm `plusOne` qua `generateHarness` thật trên cả 4 runtime đều trả `AC` và giá trị decode `{"$int64":"9007199254740994"}` (đúng bằng `9007199254740994n`, không bị làm tròn thành `...992` hay lệch 1). Helper thuần `encodeInt64` / `decodeInt64` cũng kiểm chuyển qua `BigInt` trực tiếp, từ chối chuỗi không hợp lệ và số ngoài miền int64.
- **Float `-0.0`**: `stringifyWire(-0)` của package trả literal `"-0.0"`, `parseBoundedJSON("-0.0")` giữ `Object.is(val, -0) === true`. Với spec `comparison: { kind: 'numeric', absolute: 0, relative: 0, signedZero: 'distinct' }`, chạy hàm identity qua harness thật trên 4 runtime: kỳ vọng `-0` đều **`AC`** và `Object.is(r.decoded.value, -0) === true` (chú ý C++ in `-0.0` thành chuỗi `-0`, nhưng runner harness parse ra số float có dấu đúng nên decode trong JS giữ `-0`), còn kỳ vọng `+0` đều bị chấm **`WA`** đúng như thiết kế `signedZero: 'distinct'`.
- **Cây/danh sách node trùng giá trị**: package `judge-algorithm` mã hóa `binary_tree` và `linked_list` bằng **mảng giá trị** (`binary_tree` là mảng level-order bỏ `null` cuối, `linked_list` là mảng giá trị `val`), nên hai node cùng giá trị nhưng khác tham chiếu sẽ có cùng giá trị mảng và được checker so theo giá trị/cấu trúc. Để phân biệt **reference/ID nội bộ** khi giảng dạy con trỏ, module thuần `harness-codec.mjs` bổ sung helper mới `assignNodeIds`, `encodeGraphWithIds` và `decodeGraphWithIds` (format `cn-graph-ids/1`, mỗi node một `id` duy nhất `n0, n1, ...` theo thứ tự duyệt, không phải bộ codec mới của package). Test chứng minh:
  - Hai node riêng biệt `left7 !== right7` cùng `val = 7` được gán hai `id` khác nhau (`n1`, `n2`); decode tạo ra hai object tham chiếu khác nhau (`dec.left !== dec.right`).
  - Khi hai node giá trị `7` có cây con khác hình (nhánh trái có con 8, nhánh phải có con 9) và **đảo thứ tự trái/phải** của chúng, cả `encodeGraphWithIds` lẫn `toWireBinaryTreeValues` (wire mảng giá trị chuẩn package) đều đổi kết quả — không trộn nhầm vị trí.
  - Khi đảo hai lá trần cùng giá trị `7` (đồ thị cấu trúc đẳng cấu hoàn toàn), chuẩn BFS gán `n1`, `n2` theo vị trí nên cấu trúc đồ thị vẫn tương đương (đây là tính chất tất yếu của mã hóa cấu trúc chuẩn, được ghi rõ thay vì bắt ép khác biệt giả tạo); danh sách `[7, 7]` qua `validateTyped` giữ đủ hai phần tử.
  - Helper từ chối chu trình hoặc node dùng chung trong danh sách/cây (`Cyclic ...`).

### 5.5 Khóa nháp theo domain, uid, levelId, revisionId và runtime (chạy trên `level-view.mjs` thật)

Test import động `gameCodeDraftKey`, `gameDraftKey`, `readGameDraft`, `writeGameDraft` từ `apps/web/src/features/game/level-view.mjs` (đã kiểm `level-view.mjs` trên working tree **giống byte-for-byte với bản `HEAD`**, không cần stub DOM cho các hàm này ngoài việc `level-view.mjs` import i18n nên test đặt `globalThis.location` tối thiểu trước khi import để chạy ổn định trên cây `git archive HEAD` sạch).

Các hàm thật của HEAD hoạt động qua `buildGameDraftKey(prefix, { session, levelId, revisionId })` và `gameCodeDraftKey` nối thêm `:runtime:<encodedRuntime>`:

- **Đổi runtime không ghi đè nháp**: key `javascript` và key `python` khác nhau; sửa `javascript` → `python` rồi đọc lại `javascript` vẫn giữ nguyên chuỗi cũ; chiều ngược lại trên màn khác cũng giữ riêng từng nháp.
- **Cách ly tài khoản / domain / level / revision**: hai tài khoản `user-A` và `user-B` (truyền `session.userId` hoặc `session.user.id` — `gameDraftOwnerSegment` đọc `session?.user?.id ?? session?.userId`) có key khác nhau, B đọc key của B nhận `null`. Khác `domainId` (`'a'` vs `'b'`), khác `levelId`, khác `revisionId` (`'rev-1'` vs `'rev-2'`) đều cho 4 key khác nhau.
- **Guest đăng nhập không tự nhập nháp cũ**: nháp guest lưu dưới key chứa `:uid:guest`; tạo key của `user-B` sau đăng nhập và gọi `readGameDraft(keyB, storage)` trả **`null`** (không copy nháp guest), trong khi nháp dưới key guest vẫn nằm nguyên chỗ.
- **Hành vi fail-safe thật trên HEAD (phát hiện quan trọng để ghi vào doc)**:
  - Tên trường mà `buildGameDraftKey` thật sự đọc là **`revisionId`**, không phải `revision`. Khi chỉ truyền `revision: 'rev-99'` (thiếu `revisionId`), key sinh ra vẫn dùng phần fallback revision `'unknown'`; khi `revisionId` đã có giá trị thì trường `revision` phụ bị bỏ qua.
  - Khi `revisionId` là `null` hoặc `undefined`, `gameCodeDraftKey` **không trả `null`** mà trả key hợp lệ chứa segment literal `:revision:unknown:` (hành vi fail-safe `encodedDraftPart(revisionId, 'unknown')`). Vì nối thêm `:runtime:...` ở cuối nên segment này nằm ở giữa key, không phải đuôi chuỗi. Điều này nghĩa là nháp soạn khi chưa biết revision (`revisionId` thiếu) gom vào nhóm `'unknown'` — test kiểm đúng hành vi thật này và nêu rõ thay vì giả định trả `null`.
  - Khi thiếu/rỗng `levelId` hoặc thiếu/rỗng `runtimeId` (hoặc `scope` là `null`/`undefined`), `gameCodeDraftKey` trả **`null`**, và `writeGameDraft(null, ...)` trả `false`, `readGameDraft(null, ...)` trả `null`.
  - Khi thiếu owner (`uid`/`user.id`), key dùng nhãn `:uid:guest` — tức hành xử như phạm vi guest thay vì gắn nhầm vào tài khoản đang đăng nhập.
  - **Khóa cũ không scope bị bỏ qua**: ghi trực tiếp vào `storage` key kiểu cũ không scope (`codenavi:game:code:draft:1` trong test in-memory) không bị `readGameDraft` trả về cho bất kỳ key có scope nào. `gameDraftKey` (nháp chung System Design) cũng khác prefix và không đọc nhầm key code nháp.

## 6. TC-56 — Học từ lỗi, phản ví dụ và `sampleChips`

### 6.1 Bốn bất biến bị phá và kịch bản mục tiêu `target = 6`

`diffTraces(predictedTrace, canonicalTrace, { brokenInvariant })` duyệt từng chỉ số `0..max(len)-1` so sánh chuẩn canonical JSON (xử lý `BigInt` và `-0`), trả `firstDivergentStep` (chỉ số đầu tiên lệch hoặc `null` khi giống hệt), `expectedAtStep` (`canon[i]`), `predictedAtStep` (`pred[i]`) và `brokenInvariant`. Nếu một trace bị ngắn hơn thì `firstDivergentStep` trỏ đúng vào bước bị thiếu.

Bốn tình huống trong `buildErrorScenarios()` (mỗi tình huống đều có `selfCheckQuestion`, `minimalFix` mô tả **một điểm sửa tối thiểu** không chép nguyên code đáp án, và `variant` có input khác input gốc chạy hàm kiểm thật cho thấy logic lỗi cũ fail còn bản chuẩn/sửa pass):

| Bất biến bị phá | Nguồn ví dụ công khai (đã kiểm khớp `problem.json` thật) | Kết quả chuẩn vs lỗi trên ví dụ gốc | Biến thể phát hiện học thuộc: chuẩn vs lỗi | Bản sửa tối thiểu (`minimalFix`) |
|---|---|---|---|---|
| `off_by_one` | Màn 8 `08-first-threshold` `samples[0]` thật: giá trị `1,3,3,7` ngưỡng `3` (dạng wire `int64`) | Cùng chỉ số cuối `1`, nhưng trace lệch ngay bước **0** (`i = 1` thay vì `i = 0`, bỏ qua ô đầu) | Dãy `[4, 4, 8]` ngưỡng `4`: chuẩn trả **`0`**, lỗi bỏ qua chỉ số 0 trả **`1`** | Đổi điểm bắt đầu vòng lặp từ `i = 1` về `i = 0` |
| `empty_input` | Điều kiện công khai `0 ≤ n` của màn 8 `statement.vi` (`n = 0`, input wire `[[], {"$int64":"5"}]` qua được `validateInput` thật — đã ghi chú rõ là rút gọn minh họa `n = 0`, không phải testcase lấy từ file) | Chuẩn trả `-1` sau kiểm tra rỗng; lỗi giả định `a[0]` tồn tại trả `0` | Mảng rỗng với ngưỡng đổi từ `5` sang `12`: chuẩn `-1`, lỗi vẫn trả `0` | Thêm nhánh kiểm `values.length === 0` trả `-1` ngay trước khi truy cập `values[0]` |
| `duplicate_element` | Dãy minh họa công khai `[1, 3, 3, 5]` target `6` gắn màn 5 (quy ước công khai `i ≠ j`, input qua được `validateInput` thật) | Cặp chuẩn `[0, 3]`; trên mẫu này lỗi `j = i` cuối cùng cũng tìm được `[0, 3]` nhưng **trace lệch tại bước 0** (`j = 0` so với chính nó thay vì `j = 1`) | Dãy `[2, 5, 2]` target `4`: chuẩn trả cặp chỉ số phân biệt **`[0, 2]`**, lỗi dùng lại vị trí 0 trả **`[0, 0]`** | Đổi biến bắt đầu vòng lặp trong từ `j = i` thành `j = i + 1` |
| `update_order` | 3 giá trị đầu `[7, -3, 0]` lấy trực tiếp từ `samples[0]` màn 1 (`"4\n7 -3 0 9\n"`, đã kiểm khớp) | Tổng cặp kề chuẩn `[4, -3]`; lỗi gán `prev = value` trước khi cộng cho tổng khác nhau ngay từ bước kề đầu | Hoán vị dãy thành `[0, 7, -3]`: tổng chuẩn `[7, 4]` vs lỗi tính sai do ghi đè `prev` trước | Đổi thứ tự hai lệnh: tính `sum = prev + value` trước rồi mới gán `prev = value` |

Kịch bản bắt buộc `target = 6` không cho dùng lại vị trí (hàm thuần `findPairPositions` và `pairSearchTrace`):

- `findPairPositions([3], 6)` trả **`null`** (không trả `[0, 0]`). Lưu ý `[3]` có `n = 1` là micro-case sư phạm nằm ngoài giới hạn `2 ≤ n` chính thức của màn 5.
- `findPairPositions([3, 3], 6)` trả **`[0, 1]`** (hai vị trí khác nhau cùng giá trị `3`).
- Trên `[1, 3, 3, 5]` target `6`, `findPairPositions` tìm được cặp chỉ số phân biệt (`[0, 3]`); `pairSearchTrace` với `reuseIndexBug: true` cho trace lệch ngay bước **0** so với canonical. Trên riêng `[3, 3]` target `6`, bản lỗi trả thẳng `[0, 0]` trong khi bản chuẩn trả `[0, 1]`.

### 6.2 Gợi ý tăng dần và không lộ ca chấm kín

- `buildProgressiveHint` trả đúng ba nấc: nấc 1 `kind: 'question'`, nấc 2 `kind: 'counterexample'` trên dữ kiện công khai, nấc 3 `kind: 'minimal_fix'`.
- `fullExplanation` **chỉ xuất hiện** khi `level: 3` và `learnerAttempted === true`; test kiểm `learnerAttempted: false` không có key `'fullExplanation'` trong object kết quả.
- Khi `trace` là `undefined`, `null` hoặc `[]` (kể cả khi `learnerAttempted: true`), hàm trả `observationOnly: true`, `kind: 'observation'`, chỉ nêu điều quan sát được và đề xuất thử lại trên ví dụ nhỏ, **không** kèm `minimalFix`, `fullExplanation` hay `counterexample` bịa nguyên nhân.
- **Kiểm không lộ test kín trên `problem.json` thật**: test gọi gợi ý cho tất cả 4 tình huống (gắn các màn `1`, `5`, `8` — cả 3 màn đều có testcase `hidden: true` trong file thật), truyền `samples: problem.samples` và cố ý truyền thêm cả `testcases: problem.testcases` + `referenceSolutions` vào object tham số để chứng minh hàm không đọc chúng. Chuỗi `JSON.stringify(hint)` không chứa `JSON.stringify(tc.input)` của bất kỳ testcase `hidden: true` nào, không chứa chuỗi `testcases`/`hidden`, không chứa code `referenceSolutions`, và không chứa node bằng tham chiếu nào với entry testcase kín.

### 6.3 UI `sampleChips` và kết quả audit tĩnh `level-view.mjs` bản HEAD

Dùng `sampleChipSpec` và `sampleChips` thật từ `apps/web/src/components/diff-view.mjs` render với fake document theo đúng mẫu `renderWithFakeDocument` của `tests/e2e/ui-components.test.mjs`:

- Một mẫu `pass` và một mẫu `fail` render ra chip có `data-state` khác nhau (`'pass'` vs `'fail'`), `className` chứa `is-pass` vs `is-fail`, và `textContent` nhãn khác nhau (ký hiệu `✓` vs `✗`). `SAMPLE_CHIP_STATES` là `['pass', 'fail', 'unknown']`.
- Adapter thuần `toSampleChecks({ samples, perSampleResults, overallVerdict })` cố ý không dùng `overallVerdict` để suy trạng thái từng mẫu. Test truyền `overallVerdict: 'AC'` hoặc `'WA'` đi kèm: `perSampleResults` thiếu/`undefined`/`null`, phần tử `undefined`/`null`, `{ error: 'INFRA_TIMEOUT' }`, `{ status: 'cancelled' }`, `{ pass: null }`, `{ verdict: 'AC' }` → tất cả vị trí thiếu bằng chứng đều cho `state: 'unknown'` và chip DOM `cn-sample-chip is-unknown` (`data-state="unknown"`), trong khi phần tử có kết quả riêng rõ ràng (`true`/`false`, `state: 'pass'/'fail'`) vẫn giữ đúng `pass`/`fail`.

**Phát hiện audit tĩnh trên `HEAD`** (đọc bằng `git show HEAD:apps/web/src/features/game/level-view.mjs`, `level-view.mjs` working tree giống hệt `HEAD`; đã ghi nhận không sửa file):

- Lời gọi `sampleChips(` nằm ở **dòng 179** trong hàm `renderCodeResult` của `apps/web/src/features/game/level-view.mjs`.
- Caller hiện tại **không suy trạng thái từng mẫu từ verdict chung**: khi `record.purpose === 'run' && record.lifecycle === 'finished' && record.verdict` và có `samples`, caller map mọi mẫu thành `{ label: ..., state: 'unknown' }` (kèm chú thích trong code giải thích run DTO chỉ mang một verdict tổng, nên giữ chip trung tính cho tới khi API trả trạng thái từng mẫu, còn verdict tổng nằm ở badge riêng phía trên).
- Đánh giá: điều này **an toàn chống tô pass/fail bừa** và phù hợp yêu cầu "không suy luận từ verdict chung". Mặt trái trong trạng thái hiện tại là các chip mẫu khi Run thành công luôn hiển thị trung tính `unknown` thay vì `pass`/`fail` — tức việc hiển thị trạng thái pass/fail từng mẫu đầy đủ vẫn cần dữ liệu per-sample từ API/DTO ở các phase hạ tầng tương ứng (và kiểm lại trên trình duyệt thật thuộc `NOT_RUN_BROWSER_UI`).

## 7. TC-57 — Bộ đếm thao tác, Kahn và 3 cặp tương phản

### 7.1 Bộ đếm thao tác tách biệt wall-time

Cài đặt trong `complexity-counters.mjs` dùng **biến số nguyên tăng thực tế trong vòng lặp**, không gọi `Date.now()` hay `performance.now()`:

- **Công thức bộ đếm brute-force**: `pairsChecked` (cũng là `logicalOps` của hàm này) = số cặp `(i, j)` với `i < j` đã thực sự kiểm tra; dừng sớm (early-exit) ngay khi tìm thấy cặp tổng bằng target. `auxiliarySpace` / `extraSpaceLabel` = `O(1)`.
- **Công thức bộ đếm hash table**: mỗi vòng lặp qua phần tử `v` thực hiện **một lượt tra bảng bù** (`seen.has(target - v)`) được đếm là **1 `tableLookups`** (alias `hashLookups`, cũng là `logicalOps`), không cộng dồn phép chèn vào `tableLookups`; số phần tử đã duyệt tra bảng là `tableLookupPasses` (đúng bằng số lượt tra) và số lần chèn bảng là `insertions` được ghi riêng. `auxiliarySpace` / `extraSpaceLabel` = `O(n)`.
- Khi `n` tăng từ **4 lên 8** trên mảng bảo đảm không có đáp án (test assert `findPairPositions(...) === null` trước khi đếm, ví dụ `[0,1,2,3]` và `[0,1,2,3,4,5,6,7]` với target `100`):

| Cách tìm cặp | Chỉ số đo thật | `n = 4` | `n = 8` | Bộ nhớ phụ (`extraSpaceLabel` / `auxiliarySpace`) | `timeLabel` |
|---|---|---:|---:|---|---|
| Duyệt hết các cặp | `pairsChecked` = `logicalOps` | **6** (`C(4,2)`) | **28** (`C(8,2)`) | `O(1)` | `O(n^2)` |
| Tra bảng băm một lượt | `tableLookups` (`hashLookups`) = `logicalOps` | **4** | **8** | `O(n)` | `O(n)` |

- **Early-exit khi có đáp án**: trên dãy `[2, 3, 7, 11, 13, 17]`, đáp án ở cặp đầu `(0,1)` cho brute-force `pairsChecked = 1` và hash `tableLookups = 2`; đáp án ở `(3,5)` dừng ở `pairsChecked = 14 < 15` (khớp đếm lại bằng vòng lặp độc lập); đáp án ở đúng cặp cuối `(4,5)` thì brute-force phải kiểm đủ `15` cặp và hash phải tra `6` lượt (không bịa con số early-exit khi đáp án nằm cuối).
- **Không bao giờ dùng wall-time làm chỉ số độ phức tạp**: `compareComplexityResults(a, b)` đọc `comparisonKey` (bậc thời gian tiệm cận), số bộ đếm (`countA`/`countB`) và `auxiliarySpace`, trả `wallTimeUsed: false`. Test tiêm `wallTimeMs: 0.0001` vs `wallTimeMs: 999999` rồi đảo ngược chúng: kết quả so sánh `deepEqual` nhau tuyệt đối, `timeWinner` là phương án bảng băm (`O(n)`) và `spaceWinner` là phương án duyệt hết (`O(1)`), diễn giải rõ trade-off "đổi bộ nhớ phụ `O(n)` để giảm số phép kiểm tra".
- **`predictThenCount`**: khi học viên dự đoán khớp số đếm (`predicted: 6` cho `pairsChecked` thực đo `6`), trả `matchesPrediction: true` và `smallerExample: null`. Khi dự đoán sai số đếm hoặc sai xu hướng (`predictedTrend` khác `actualTrend`), trả `matchesPrediction: false` kèm diễn giải "đếm tay lại trên ví dụ nhỏ" và `smallerExample` có `handCountable: true` (`values: [2, 4, 6, 8]`, `n: 4`, `bruteForcePairs: 6`) chứ không đưa thẳng lời giải lớn.
- **Bài biến thể chưa có gợi ý**: `buildUnhintedVariants()` trả 3 bài (`n = 6` đếm cặp, đường đi BFS, 0/1 vs unbounded knapsack) đều có `hint: null` (hoặc vắng `hint`), test kiểm giá trị `expected` khớp chạy lại hàm thật.

Bảng dự đoán–đối chiếu mẫu từ chính đầu ra `predictThenCount` (đã chạy trong test):

| Trường hợp đầu vào học viên | `predicted` / `predictedTrend` | `actual` (`pairsChecked` đo được) | `matchesPrediction` | `smallerExample` |
|---|---|---|---|---|
| Đoán đúng số cặp khi `n = 4` không có đáp án | `predicted: 6` | `6` | `true` | `null` (không hạ bậc vì đã đúng) |
| Đoán sai thành 4 (nhầm với số lượt tra hash) | `predicted: 4` | `6` | `false` | Có: mảng 4 phần tử `[2,4,6,8]`, `handCountable: true`, `bruteForcePairs: 6` |
| Dự đoán xu hướng sai khi tăng kích thước | `predictedTrend: "decreases"` | `actualTrend: "increases"` | `false` | Hạ về ví dụ nhỏ đếm tay được trước khi ngoại suy |
| Dự đoán xu hướng đúng | `predictedTrend: "increases"`, `predicted: 6` | `6` | `true` | `null` |


### 7.2 Đồ thị phụ thuộc Kahn và chu trình

`topologicalSortKahn(nodes, edges)` cài Kahn thuần với hàng `ready` sắp xếp ổn định, đếm `steps`/`processedCount` số nút đã xử lý và `edgesRelaxed` số cạnh giảm indegree:

- Đồ thị 6 nút không chu trình: `hasCycle: false`, `schedulable: true`, `topologicalOrder` có đủ 6 nút và mọi cạnh `u → v` đều thỏa `pos[u] < pos[v]`; `steps === processedCount === 6`; `cycleNodes: []`.
- Thêm đúng một cạnh tạo chu trình `[5, 2]` (tạo vòng `2 → 4 → 5 → 2`): kết quả đổi thành `hasCycle: true`, `schedulable: false`, `topologicalOrder: null` (không trả lịch học hợp lệ giả), `steps < 6` (Kahn dừng trước khi xử lý hết), và `cycleNodes` chính xác là **`[2, 4, 5]`** (tính bằng khả năng tự đạt lại chính nó, nên nút `1` ở phía trên dòng chảy không bị gán nhầm vào chu trình).

### 7.3 Ba cặp tương phản bắt buộc (đọc từ `problem.json` thật)

#### Cặp 1: `2` (đoạn đóng) vs `75` (khoảng nửa mở)

| Thuộc tính | Màn `2` | Màn `75` |
|---|---|---|
| `slug` / `title` thật | `02-delivery-windows` / Ghép lịch giao hàng | `28-meeting-rooms-peak` / Số phòng họp tối thiểu (Sweep Line) |
| Trích nguyên văn dòng đầu `statement.vi` | "Cho n đoạn thời gian đóng [l,r]. Hợp nhất các đoạn giao nhau hoặc chạm nhau. In các đoạn kết quả theo l tăng dần." | "Cho danh sách cuộc họp nửa mở [start, end) với start < end. Nếu một cuộc họp kết thúc tại thời điểm t và cuộc họp khác bắt đầu tại đúng t thì có thể dùng chung phòng. Tìm số phòng họp tối thiểu cần thiết." |
| Điểm tương phản tại đúng biên `x = b` | Đoạn đóng `[a, b]` và `[b, c]` **chung nhau điểm `b`** nên gộp / tính overlap tại `b` | Nửa mở `[a, b)` và `[b, c)` **không chung nhau tại `b`** nên tách rời / dùng chung phòng |

Chạy hàm thật:

- `mergeClosedIntervals([[1,3],[3,7],[10,12]])` → `[[1, 7], [10, 12]]` (hai đoạn đóng `[1,3]` và `[3,7]` chạm nhau tại `3` nên hợp nhất, phù hợp đúng đề màn 2).
- `mergeHalfOpenIntervals([[1,3],[3,7],[10,12]])` → `[[1, 3], [3, 7], [10, 12]]` (mô hình nửa mở `[1,3)` và `[3,7)` không gộp tại biên `3`).
- Tại mốc `t = 10` của hai khoảng `[0, 10]` và `[10, 20]`: `minMeetingRoomsHalfOpen` (xử lý sự kiện kết thúc `-1` trước sự kiện bắt đầu `+1` tại cùng mốc thời gian) trả **1 phòng**, trong khi `maxOverlapClosedIntervals` (đếm điểm `x = 10` thuộc cả hai đoạn đóng) trả **2 đoạn chồng lấn**.

#### Cặp 2: `3` (BFS không trọng số) vs `74` (Dijkstra có trọng số)

| Thuộc tính | Màn `3` | Màn `74` |
|---|---|---|
| `slug` / `title` thật | `03-station-route` / Đường đi trong mạng trạm | `27-dijkstra-latency` / Độ trễ đường truyền ngắn nhất (Dijkstra 64-bit) |
| Trích nguyên văn dòng đầu `statement.vi` | "Có n trạm đánh số 0 đến n−1 và m cạnh hai chiều, mỗi cạnh đi mất một bước. Tìm số bước ít nhất từ s đến t; trả −1 nếu không tới được." | "Cho đồ thị có hướng n đỉnh (0..n−1) và m cạnh (u, v, w) với trọng số không âm w (có thể tới 10¹²). Tìm tổng trọng số nhỏ nhất từ s tới t; in −1 nếu không tới được." |
| Bản chất chi phí tối thiểu | **Số bước (số cạnh)** trên đồ thị không trọng số hai chiều | **Tổng trọng số** trên đồ thị có hướng trọng số không âm tới 10¹² |

Chạy thật trên đồ thị `A = 0`, `B = 1`, `C = 2` với ba cạnh có hướng trọng số `A→B` giá `5`, `B→C` giá `5`, `A→C` giá `12` (đường ít cạnh hơn `A→C` chỉ **1 cạnh** lại nặng **12**, trong khi đường 2 cạnh `A→B→C` nhẹ hơn với tổng **10**):

- `bfsShortestHops` / `bfsShortestPath` theo mô hình số bước của màn 3 (bỏ qua trọng số): chọn đường `[0, 2]`, **`hops = 1`**.
- `dijkstraShortestWeight` / `dijkstraShortestPath` theo mô hình trọng số của màn 74: chọn đường `[0, 1, 2]`, **`weight = 10`**.
- Kiểm thêm an toàn trọng số lớn: trọng số dạng chuỗi `5_000_000_000_000` được cộng bằng `BigInt` bên trong Dijkstra rồi chuyển an toàn, kết quả tính đúng `10_000_000_000_000` không tràn/làm tròn; BFS trên đỉnh không liên thông trả `-1`.

#### Cặp 3: `4` (0/1 Knapsack) vs `72` (Unbounded Coin Change)

| Thuộc tính | Màn `4` | Màn `72` |
|---|---|---|
| `slug` / `title` thật | `04-budget-selection` / Chọn lô hàng theo ngân sách | `25-coin-change-min` / Số đồng xu ít nhất để đạt mục tiêu |
| Trích nguyên văn dòng đầu `statement.vi` | "Mỗi lô i có chi phí cᵢ và giá trị vᵢ. Mỗi lô chọn tối đa một lần; tổng chi phí không quá B. Tìm tổng giá trị lớn nhất." | "Cho các mệnh giá đồng xu dương coins (số lượng mỗi mệnh giá vô hạn) và số tiền mục tiêu amount ≥ 0. Trả số đồng xu ít nhất để tạo đúng amount, hoặc −1 nếu không thể." |
| Vòng đời sử dụng mỗi phần tử | Mỗi lô / mỗi đồng xu chỉ dùng **tối đa 1 lần** (vòng lặp ngân sách đi lùi) | Mỗi mệnh giá dùng **lặp vô hạn lần** |

Chạy thật các hàm phân biệt:

- Giá trị cặn 0/1 so với unbounded trên cùng cấu trúc vật `{weight = 2, value = 10}`, sức chứa `B = 4`: `knapsack01` trả **`10`** (chỉ lấy 1 lần vật nặng 2), còn `unboundedKnapsackValue` trả **`20`** (lấy vật nặng 2 hai lần). Tương tự trên hai vật `[[2,10],[3,12]]` sức chứa `4` (biến thể chưa gợi ý): `knapsack01` = `12`, unbounded = `20`.
- Số đồng xu tối thiểu: với `coins = [2, 5]` và `amount = 6`, `unboundedCoinChange` trả **`3`** (`2 + 2 + 2`), trong khi bản tương đương 0/1 mỗi mệnh giá tối đa 1 lần `knapsack01MinCoins` trả **`-1`** (các tổng con khả dĩ chỉ là `0, 2, 5, 7`, không tạo được `6`). Với `coins = [1, 3, 4]` và `amount = 6` (bẫy tham mệnh giá lớn nhất của bài đổi xu), `unboundedCoinChange` trả **`2`** (`3 + 3`), `amount = 0` trả `0`, và trường hợp không đổi được như `coins = [2], amount = 3` trả `-1`.

## 8. TC-58 — Duyệt 32 màn: tiền đề, đường đi, J3/C17 và fault injection

### 8.1 Đồ thị tiền đề sư phạm (Kahn không chu trình) và quyền chọn môn

- Bảng tiền đề `PEDAGOGICAL_PREREQUISITES` trong `curriculum-graph.mjs` được xây từ `topics` và `statement.vi` thật: bài mở đầu `'1'` không có tiền đề; các bài nền `2, 3, 4, 5, 6, 7, 12` phụ thuộc `'1'`; BFS `'3'` trước địa hình liên thông `'10'`, cây `'15'`, topological `'73'`, Dijkstra `'74'` và DSU `'77'`; 0/1 knapsack `'4'` trước các bài QHĐ nâng cao `'11'`, `'70'`, `'71'`, `'72'`, `'76'`; linked list `'13'` trước merge list `'14'`; ngoặc/stack `'12'` trước min-queue `'18'`, histogram `'69'`; cửa sổ hash `'6'` và `'4'` trước edit distance `'70'`; intervals `'2'` trước meeting rooms `'75'`.
- Chạy **Kahn topological sort** trên đúng 32 ID: `hasCycle: false`, **`cycleNodes: []`**, `schedulable: true`, `unknownPrerequisites: []`. Mọi `prerequisiteIds` đều là ID nằm trong 32 ID; mọi cạnh `u → v` đều thỏa `pos[u] < pos[v]`.
- Thứ tự khuyến nghị ổn định `recommendedOrder` trong dossier: `1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79` (Kahn với thứ tự ưu tiên số). Đây **chỉ là khuyến nghị sư phạm**: `canSelectLevel({ completedIds: [] }, { levelId: '74' })` trả **`true`** — học viên chưa hoàn thành tiền đề vẫn chọn được bài nếu quyền mở cho phép; hàm chỉ trả `false` khi policy truyền vào (`campaignUnlockedIds` không chứa ID đó hoặc `campaignLockedIds` chứa ID đó) khóa mục đích truy cập của campaign.

### 8.2 Đường ngắn từ màn nhập môn và đường quay lại sau bỏ dở

Quy ước chiều cạnh đồ thị dòng học (`flowAdjacencyFromPrerequisites`): cạnh có hướng **`u → v` nghĩa là `u` là tiền đề của `v`** (học `u` trước rồi đi tiếp được tới `v`). `shortestPath` dùng BFS trên đồ thị có hướng này, trả mảng ID `[fromId, ..., toId]` hoặc `[]` nếu không tới được.

Đường ngắn thực đo từ màn nhập môn `'1'` (mỗi bước nối tiếp đều là cạnh có hướng hợp lệ, độ dài số cạnh đã đối chiếu với BFS khoảng cách độc lập):

| Đích tới từ `'1'` | Loại đích | Đường ngắn nhất tìm được | Số cạnh |
|---|---|---|---:|
| `5` | Bài đầu nhóm Mảng/chuỗi trong thứ tự khuyến nghị (`groupFirstLevels.array`) | `1 → 5` | 1 |
| `9` | Bài đầu nhóm Cấu trúc dữ liệu (`groupFirstLevels.data-structure`) | `1 → 9` | 1 |
| `3` | Bài đầu nhóm Đồ thị (`groupFirstLevels.graph`) | `1 → 3` | 1 |
| `4` | Bài đầu nhóm Quy hoạch động (`groupFirstLevels.dynamic-programming`) | `1 → 4` | 1 |
| `5` | Đại diện mảng/chuỗi | `1 → 5` | 1 |
| `18` | Đại diện cấu trúc dữ liệu | `1 → 12 → 18` | 2 |
| `3` | Đại diện đồ thị | `1 → 3` | 1 |
| `4` | Đại diện quy hoạch động | `1 → 4` | 1 |
| `10` ★ | Boss `algo-1-foundations` | `1 → 3 → 10` | 2 |
| `20` ★ | Boss `algo-1-foundations` | `1 → 5 → 9 → 20` | 3 |
| `79` ★ | Boss `algo-2-advanced` | `1 → 3 → 15 → 79` | 3 |

Đi ngược chiều dòng chảy (ví dụ `shortestPath('20', '1', adjacency)` từ boss `20` về lại bài mở đầu `1`) trả `[]` — bằng chứng test kiểm đúng chiều cạnh có hướng chứ không coi đồ thị là vô hướng.

**Đường quay lại sau bỏ dở** (`returnAfterDropoutPath(targetId, completedIds)`): chỉ trả các bài **chưa hoàn thành** thuộc bao đóng tiền đề của `targetId` theo thứ tự topological; mọi bài đã trong `completedIds` không bị bắt học lại; nếu `targetId` đã nằm trong `completedIds` thì trả `[]`.

| Tình huống bỏ dở | `completedIds` | Mục tiêu | Đường quay lại trả về (`path` trong dossier / test) |
|---|---|---|---|
| Chưa làm bài nào | `[]` | `74` | `1 → 3 → 74` |
| Đã làm dở nửa chặng nền (đã học qua `3`) | `['1','2','3','5','6','7']` | `74` | `74` (không học lại `3` hay bài mảng đã hoàn thành) |
| Làm thẳng `15` rồi học tiếp tầng `16` | `['1','15']` | `16` | `16` (tiền đề trực tiếp `15` của `16` đã hoàn thành) |
| Bỏ sót tiền đề graph `3` khi quay lại Dijkstra (chạy trực tiếp trong test) | `['1','2','5','7']` | `74` | `3 → 74` (chèn đúng bài `3` còn thiếu trước mục tiêu) |

Hai bất biến được test kiểm trên **6 bộ `completedIds` khác nhau** (rỗng, làm dở nửa chặng, bỏ sót tiền đề graph `3`, thiếu `7` khi nhắm `14`, thiếu các bước quanh `16`, `79` và `78`): **(a)** không bước nào trong `path` nằm trong `completedIds` (bài đã hoàn thành không bắt học lại); **(b)** tại mọi bước `k`, mọi tiền đề trực tiếp của `path[k]` đều thuộc `completedIds ∪ path[0..k-1]` (thứ tự tiền đề hợp lệ); và mục tiêu chưa hoàn thành luôn là phần tử cuối `path[path.length - 1]`. Nếu mục tiêu đã nằm trong `completedIds` thì hàm trả `[]`. Ba mẫu đầu bảng cũng được ghi nguyên trạng trong trường `dropoutSamples` của dossier JSON.

**Bài đầu mỗi `chapterId` và bài đầu nhóm**: 32 màn Algorithm thuộc **3 `chapterId`** (`algo-1-foundations-c01` có bài đầu theo `recommendedOrder` là `'1'`, `algo-1-foundations-c02` có bài đầu là `'11'`, `algo-2-advanced-c01` có bài đầu là `'68'`). Cùng với 3 boss `'10'`, `'20'`, `'79'` và các bài đầu nhóm kiến thức (`'1'`, `'9'`, `'3'`, `'4'`), tất cả đều được test riêng từng bài: dossier đủ thành phần, `newVariant` chạy solver thuần khớp `expected` và chạy reference harness `AC`, `mode`/`runtimes` khớp manifest, public example không phải input hidden.

### 8.3 Năm bài `stdin_stdout` và gate J3 / C17

- Kiểm chứng **trực tiếp từ dữ liệu** `catalog.problems` và `problem.json` (không hardcode kết luận): lọc `mode === 'stdin_stdout'` trả đúng 5 `levelId` là **`'1'`, `'2'`, `'3'`, `'4'`, `'74'`**; màn `'74'` có `slug === '27-dijkstra-latency'` và `mode === 'stdin_stdout'`. Phân bố toàn catalog khớp `stdin_stdout: 5`, `function: 21`, `class_sequence: 6`.
- Hàm predicate thuần `isJ3StdinStdoutAllowed(levelId, campaignLevels, catalogBySlug)` kiểm đồng thời ba điều kiện: `levelId` thuộc tập allowlist nhập môn `['1', '2', '3', '4']`, màn đó tồn tại trong `campaignLevels`, và entry tương ứng trong `catalogBySlug` có `mode === 'stdin_stdout'` với đúng `problemId`.
- Test chạy trên **cả 32 ID**: tập trả `true` đúng bằng **`{'1', '2', '3', '4'}`**, cả `'74'` lẫn 27 bài còn lại đều `false`. Khi giả lập entry catalog của bài `'1'` bị đổi `mode` thành `'function'`, predicate lập tức trả `false` cho `'1'` — chứng tỏ predicate kiểm dữ liệu thật chứ không chỉ so ID. Đây chỉ là **hàm predicate kiểm điều kiện**: **C17 đang `deferred`**, không cờ nào trong campaign hay code bị bật lên (`campaign.c17Enabled` vẫn `undefined`).
- Đọc read-only `apps/api/src/platform/observability/judge-metrics.ts` xác nhận `JUDGE_RUNTIMES` hiện có **7 runtime**: `['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim']` — **thiếu `'c'`** (đúng như cảnh báo trong kế hoạch J3: nếu tương lai bật C17 mà không bổ sung `'c'` vào allowlist này thì metric C17 sẽ rơi vào nhãn `runtime="other"`; không sửa file này trong đợt offline).

### 8.4 Kiểm `auditCurriculum` bằng fault injection

Hàm `auditCurriculum(rows, options)` trả `{ ok, failedIds, cycleNodes, hasCycle, perLevel, checkedIds, ... }` (được export từ module miền và re-export từ `infra/release/algorithm-curriculum-audit.mjs` là cùng một tham chiếu hàm). Test thực hiện các ca tiêm lỗi trên bản copy trong bộ nhớ (dữ liệu thật ngoài bộ nhớ không bị đụng):

1. **Dữ liệu gốc 32 màn**: `ok: true`, `failedIds: []`, `cycleNodes: []`, `perLevel.length === 32`, `checkedIds` đúng thứ tự 32 ID gốc.
2. **Xóa `example` của đúng màn `'12'`**: trả `ok: false`, **`failedIds` bằng đúng `['12']`**, 31 màn còn lại vẫn `ok: true`; `perLevel` vẫn đủ **32 phần tử**, `checkedIds` giữ nguyên danh sách 32 ID không đổi tên không rơi màn.
3. **Chèn chu trình tiền đề `'12' ↔ '13'`**: trả `ok: false`, `hasCycle: true`, `cycleNodes` là đúng tập `{'12', '13'}`, `failedIds` là đúng tập `{'12', '13'}` (không lan sang 30 bài ngoài chu trình); `perLevel.length` vẫn là 32 và `checkedIds` không đổi.
4. **Tiêm `newVariant.input` trùng input của một hidden testcase thật của màn 5**: khi truyền `knownInputsByLevel` của màn `'5'`, audit trả `ok: false` với `failedIds: ['5']` (chỉ khoanh đúng màn hỏng).

### 8.5 Bảng 32 dòng dossier TC-58

Chú thích bảng:

- Dấu `★` sau ID đánh dấu boss `isBoss === true` (`10`, `20`, `79`).
- Cột **biến thể mới** hiển thị bản rút gọn để bảng đọc được; `input` và `expected` đầy đủ nằm trong `apps/web/src/domain/algorithm-learning/curriculum-dossier-v1.json`. Mọi `input` biến thể đã được kiểm **khác canonical mọi `samples[*].input` và mọi `testcases[*].input` (gồm cả testcase kín `hidden: true` và testcase không kín)** và qua `validateInput` thật của từng bài. Giá trị `expected` được solver thuần tính ra (solver đã được đối chiếu đúng trên **187/187** `samples` + `testcases` thật của cả 32 bài với 0 sai lệch) và xác nhận thêm bằng cách chạy **thật `referenceSolutions.javascript` qua `generateHarness` trên Node**: **32/32 đạt verdict `AC`**. Đây là kiểm chứng offline/local-preview trên runtime cục bộ, không phải chứng nhận sandbox G6.
- Cột **Tự học thành công (F20 offline)** ghi `PASS (hồ sơ offline)` nghĩa là **kiểm hồ sơ sư phạm offline PASS** (đủ dossier, ví dụ công khai, biến thể không trùng test, đồ thị không chu trình, song ngữ và runtime manifest hợp lệ). Nó **không** khẳng định người học mới thật đã tự học thành công — thử nghiệm người thật hiện là `NOT_RUN_HUMAN_STUDY`.
- Cột **Chứng nhận máy chấm (Phase 52)** ghi trung thực `draft-unverified (chưa chứng nhận G6)` cho cả 32 màn vì `status` trong `catalog.json` là `draft-unverified`. Kết quả `local-preview` và reference harness JS cục bộ ở trên **không** được dùng để đổi nhãn Phase 52.

| ID | slug | nhóm / world | kiến thức tiền quyết | ví dụ công khai (tóm tắt từ samples[0]) | lỗi điển hình | câu hỏi giải thích | biến thể mới (không trùng sample/test) | mode / runtimes | Tự học thành công (F20 offline) | Chứng nhận máy chấm (Phase 52) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 01-warehouse-totals | Mảng/chuỗi / algo-1-foundations | (mở đầu, không tiền đề) | input `"4\n7 -3 0 9\n"` → expected `"13\n"` | Cộng cả n (số phần tử) vào tổng hoặc dùng Number của JavaScript cho tổng int64 vượt 2^53-1 (\|a_i\| ≤ 10^12), hoặc đảo dấu cộng số âm. | Khi n = 0 tổng khởi tạo bằng bao nhiêu, và vì sao thẻ n = 3 (số phần tử) không được cộng vào tổng các giá trị a[i]? | input `"5\n12 -9 7 0 -2\n"` → expected `"8\n"` (đủ trong JSON; ref harness: AC) | stdin_stdout / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 2 | 02-delivery-windows | Mảng/chuỗi / algo-1-foundations | 1 | input `"4\n1 3\n3 7\n10 12\n11 11\n"` → expected `"2\n1 7\n10 12\n"` | Chỉ gộp đoạn giao nhau mà không gộp đoạn chạm nhau tại một điểm (đoạn đóng [l,r]), hoặc quên lấy max(r) khi đoạn sau nằm trọn trong đoạn trước như [10,12] và [11,11]. | Với hai đoạn đóng [1,3] và [3,7], điểm x = 3 có thuộc cả hai không và vì sao chúng gộp thành [1,7] còn [10,12] không gộp vào? | input `"4\n20 23\n23 28\n50 54\n51 51\n"` → expected `"2\n20 28\n50 54\n"` (đủ trong JSON; ref harness: AC) | stdin_stdout / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 3 | 03-station-route | Đồ thị / algo-1-foundations | 1 | input `"5 4 0 4\n0 1\n1 4\n0 2\n2 3\n"` → expected `"2\n"` | Dùng DFS đi sâu một nhánh tới đích rồi dừng (không đảm bảo số bước ít nhất), hoặc đánh dấu đã thăm khi lấy ra khỏi queue gây lặp đỉnh do cạnh trùng/khuyên. | Vì sao tầng thứ k trong BFS là tập tất cả các trạm có số bước đúng k từ s, và khi nào khoảng cách từ s tới t phải là -1? | input `"7 6 0 6\n0 1\n1 2\n2 6\n0 3\n3 4\n4 5\n"` → expected `"3\n"` (đủ trong JSON; ref harness: AC) | stdin_stdout / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 4 | 04-budget-selection | QHĐ / algo-1-foundations | 1 | input `"3 5\n2 3\n3 4\n4 10\n"` → expected `"10\n"` | Duyệt ngân sách tăng dần trong vòng lặp trong làm lặp lại một lô nhiều lần (nhầm 0/1 với unbounded), hoặc tham chọn v_i lớn nhất bỏ qua chi phí c_i và ngân sách B. | Trong bảng DP ngân sách B, vì sao vòng lặp chi phí b phải chạy từ B xuống c_i để mỗi lô chỉ được chọn tối đa một lần? | input `"4 10\n2 5\n3 8\n4 11\n5 14\n"` → expected `"27\n"` (đủ trong JSON; ref harness: AC) | stdin_stdout / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 5 | 05-pair-indices | Mảng/chuỗi / algo-1-foundations | 1 | input `[[2,7,11,15],9]` → expected `[0,1]` | Dùng lại một vị trí hai lần (trả [i,i] khi 2*a[i] = target, ví dụ [0,0] trên [3] target 6) hoặc trả giá trị thay vì chỉ số i, j. | Vì sao với values = [3, 3] và target = 6 thì hai chỉ số [0, 1] hợp lệ còn [0, 0] không hợp lệ dù tổng giá trị đều bằng 6? | input `[[6,14,31,44,4],58]` → expected `[1,3]` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 6 | 06-unique-segment | Mảng/chuỗi / algo-1-foundations | 1 | input `["abcaef"]` → expected `5` | Khi gặp ký tự trùng gán start = lastSeen + 1 mà không lấy max với start hiện tại nên biên trái nhảy lùi khi ký tự trùng nằm ngoài cửa sổ, hoặc bỏ qua phân biệt hoa thường/dấu cách. | Với cửa sổ [start, i], bất biến nào bảo đảm không có ký tự lặp và vì sao start chỉ được nhảy tiến chứ không nhảy lùi? | input `["zqqqmnzk"]` → expected `5` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 7 | 07-merge-sorted | Mảng/chuỗi / algo-1-foundations | 1 | input `[[1,3,3],[2,3,4]]` → expected `[1,2,3,3,3,4]` | Dừng khi một dãy hết mà quên nối phần còn lại của dãy kia, hoặc lọc bỏ phần tử bằng nhau trong khi đề yêu cầu giữ đầy đủ số lần xuất hiện. | Khi left = [1,3,3] và right = [2,3,4], vì sao kết quả phải giữ đủ ba số 3 và điều kiện chọn left[i] <= right[j] có tác dụng gì? | input `[[2,4,4,12],[2,4,10,15]]` → expected `[2,2,4,4,4,10,12,15]` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 8 | 08-first-threshold | Mảng/chuỗi / algo-1-foundations | 5 | input `[[{"$int64":"1"},{"$int64":"3"},{"$…` → expected `1` | Dừng ở bất kỳ vị trí nào có giá trị ≥ target thay vì chỉ số nhỏ nhất, hoặc chuyển int64 sang Number khiến vị trí ≥ 2^53 so sánh sai lệch. | Khi dãy có nhiều giá trị bằng target (như [1,3,3,7] với target 3), vì sao vùng [lo, hi) thu hẹp hi về mid để tìm đúng chỉ số đầu tiên? | input `[[{"$int64":"11"},{"$int64":"25"},{"$int64":"25…` → expected `1` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 9 | 09-code-groups | CTDL / algo-1-foundations | 5 | input `[["ab","ba","c","abc","cab"]]` → expected `[["ab","ba"],["abc"…` | Dùng Map gom mất các mã trùng nhau (đề yêu cầu giữ mã trùng), hoặc chỉ sắp các nhóm mà quên sắp từ điển từng nhóm trước khi sắp nhóm theo mã đầu tiên. | Vì sao chữ ký tần suất 26 chữ a-z biểu diễn đúng quan hệ cùng nhóm, và hai cấp sắp xếp (trong nhóm rồi giữa nhóm) khác nhau ra sao? | input `[["abc","bac","zz","xy","yx","zz"]]` → expected `[["abc","bac"],["xy","y…` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 10 ★ | 10-map-regions | Đồ thị / algo-1-foundations | 3 | input `[[[1,1,0],[0,0,1],[1,0,1]]]` → expected `{"value":3,"argumen…` | Chỉ đếm và trả số vùng mà quên đổi ô đất đã thăm thành 0 ngay trong grid (đề chấm cả mutation arguments), hoặc duyệt 8 hướng (nối chéo) thay vì 4 hướng. | Vì sao hai ô 1 nằm chéo nhau không tạo cùng vùng đất theo quy ước 4 hướng, và vì sao đề chấm cả grid sau lời gọi chứ không chỉ số vùng? | input `[[[1,1,0,1],[0,1,0,1],[1,0,0,1],[1,0,0,0]]]` → expected `{"value":3,"arguments":…` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 11 | 11-grid-cost | QHĐ / algo-1-foundations | 4 | input `[[[1,3,1],[1,5,1],[4,2,1]]]` → expected `{"$int64":"7"}` | Quên cộng chi phí ô đầu hoặc ô cuối (đề tính cả hai đầu), hoặc chọn ô nhỏ hơn cục bộ tại mỗi bước thay vì lấy min từ ô trên và ô trái qua bảng DP. | Tại ô (r, c) không nằm trên biên trên/trái, vì sao chi phí tối thiểu chỉ cần xét min của ô trên và ô trái mà không cần đi chéo? | input `[[[3,5,1],[4,4,8],[1,7,2]]]` → expected `{"$int64":"17"}` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 12 | 12-bracket-tasks | CTDL / algo-1-foundations | 1 | input `["([]{})"]` → expected `true` | Chỉ so số lượng ngoặc mở và đóng nên chấp nhận sai thứ tự như ([)], hoặc pop khi ngăn xếp rỗng khi chuỗi bắt đầu bằng ngoặc đóng thay vì trả false. | Vì sao chuỗi rỗng trả true còn ([)] phải bị từ chối ngay tại dấu đóng thứ hai khi đối chiếu với đỉnh ngăn xếp? | input `["({[]})()"]` → expected `true` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 13 | 13-reverse-list | CTDL / algo-1-foundations | 5 | input `[[1,2,3]]` → expected `[3,2,1]` | Ghi đè cur.next = prev trước khi lưu con trỏ next kế tiếp làm mất toàn bộ phần đuôi danh sách hoặc tạo chu trình, và trả nhầm con trỏ đầu cũ. | Trong bước đảo liên kết cur.next = prev, vì sao phải lưu nextNode = cur.next trước khi gán và head mới sau vòng lặp trỏ tới đâu? | input `[[4,8,13,21]]` → expected `[21,13,8,4]` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 14 | 14-merge-task-lists | CTDL / algo-1-foundations | 7, 13 | input `[[1,3],[2,3]]` → expected `[1,2,3,3]` | Gộp hai node cùng giá trị làm một nên mất số lần xuất hiện, hoặc quên nối phần đuôi còn lại khi một danh sách kết thúc sớm hơn. | Khi hai danh sách đều có giá trị 3 (như [1,3] và [2,3]), vì sao kết quả phải giữ cả hai lần xuất hiện và làm sao tránh tạo vòng lặp next? | input `[[2,7,7],[1,6,10]]` → expected `[1,2,6,7,7,10]` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 15 | 15-route-tree-depth | CTDL / algo-1-foundations | 3 | input `[[1,2,3,null,4]]` → expected `3` | Đếm số cạnh thay vì số node trên đường gốc-lá dài nhất (cây 1 node bị trả 0 thay vì 1), hoặc trả 1 cho cây rỗng [] thay vì 0. | Vì sao cây rỗng có chiều sâu 0 còn mảng level-order [1,2,3,null,4] có chiều sâu 3, và bỏ các null cuối có làm đổi cây không? | input `[[7,4,19,1,5,null,21]]` → expected `3` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 16 | 16-level-order | CTDL / algo-1-foundations | 15 | input `[[1,2,3,null,4]]` → expected `[[1],[2,3],[4]]` | Không chốt kích thước queue đầu mỗi tầng nên đẩy con vừa thêm vào ngay mảng tầng hiện tại, trộn hai tầng liên tiếp vào cùng một danh sách. | Vì sao phải ghi lại kích thước hàng đợi đầu mỗi vòng tầng, và cây rỗng phải trả [] thay vì [[]] vì lý do gì? | input `[[12,7,20,2,9,15,25]]` → expected `[[12],[7,20],[2,9,15,25…` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 17 | 17-bounded-cache | CTDL / algo-1-foundations | 5 | input `{"operations":["BoundedCache","put"…` → expected `[null,null,null,10,…` | Cài LRU như FIFO (không đẩy khóa vừa get lên đầu gần dùng nhất nên loại sai khóa), giữ dữ liệu khi capacity = 0, hoặc trả 0 thay vì null khi thiếu khóa. | Sau chuỗi put(1,10), put(2,20), get(1), vì sao thứ tự khóa theo độ mới đổi thành [2,1] và lệnh put(3,30) kế tiếp loại khóa nào? | input `{"operations":["BoundedCache","put","put","get"…` → expected `[null,null,null,100,nul…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 18 | 18-minimum-queue | CTDL / algo-1-foundations | 12 | input `{"operations":["MinQueue","push","p…` → expected `[null,null,null,2,5…` | Khi pop một giá trị min chỉ giảm bộ min không đếm số lượng bản trùng nên minimum() nhảy sang giá trị lớn hơn ngay, hoặc trả 0 thay vì null khi pop trên hàng rỗng. | Khi hàng đợi chứa hai phần tử có cùng giá trị nhỏ nhất và pop() được gọi một lần, vì sao minimum() ngay sau đó vẫn trả giá trị cũ? | input `{"operations":["MinQueue","push","push","minimu…` → expected `[null,null,null,7,15,7,…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 19 | 19-window-counter | CTDL / algo-1-foundations | 18 | input `{"operations":["WindowCounter","hit…` → expected `[null,null,null,2,1]` | Đếm khoảng [time-width, time] hai đầu đóng thay vì (time-width, time] nên tính cả sự kiện đúng mốc time-width, hoặc dùng Set làm mất các hit cùng timestamp. | Với width = 3 và các sự kiện tại thời điểm 1 và 2, vì sao count(3) trả 2 còn count(4) trả 1 theo khoảng (time - width, time]? | input `{"operations":["WindowCounter","hit","hit","cou…` → expected `[null,null,null,2,null,…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 20 ★ | 20-prefix-directory | CTDL / algo-1-foundations | 9 | input `{"operations":["PrefixDirectory","i…` → expected `[null,null,false,tr…` | Dùng chung cờ kết thúc từ cho search và startsWith (coi tiền tố đi qua được là từ đầy đủ), hoặc trả false cho prefix rỗng khi danh bạ đã có ít nhất một từ. | Sau khi chỉ insert("route"), vì sao search("rou") là false còn startsWith("rou") là true, và startsWith("") phụ thuộc điều kiện nào? | input `{"operations":["PrefixDirectory","insert","sear…` → expected `[null,null,false,true,t…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 68 | 21-trapping-rainwater | Mảng/chuỗi / algo-2-advanced | 7 | input `[[0,1,0,2,1,0,1,3,2,1,2,1]]` → expected `{"$int64":"6"}` | Chỉ nhìn hai cột kề thay vì lấy min(maxLeft, maxRight), hoặc cộng dồn lượng nước bằng kiểu 32-bit trong khi đề cảnh báo tổng có thể vượt int32. | Tại cột i lượng nước giữ được là max(0, min(maxLeft, maxRight) - heights[i]); vì sao maxLeft và maxRight phải là cực trị trên cả nửa dãy chứ không chỉ cột kề? | input `[[4,0,4,5,1,6]]` → expected `{"$int64":"8"}` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 69 | 22-largest-histogram | CTDL / algo-2-advanced | 12 | input `[[2,1,5,6,2,3]]` → expected `{"$int64":"10"}` | Chỉ xét hình chữ nhật chiều rộng 1 tại mỗi cột, hoặc khi gặp cột thấp hơn chỉ pop một thanh thay vì pop hết các thanh cao hơn còn lại trong ngăn xếp. | Khi pop một chiều cao h khỏi monotonic stack tại vị trí i, vì sao chiều rộng hình chữ nhật ứng với thanh đó được tính từ đỉnh mới của ngăn xếp tới i? | input `[[3,3,5,6,1,4]]` → expected `{"$int64":"12"}` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 70 | 23-edit-distance | QHĐ / algo-2-advanced | 4, 6 | input `["horse","ros"]` → expected `3` | Cộng phí thay thế 1 ngay cả khi hai ký tự đang xét đã bằng nhau, hoặc khởi tạo hàng/cột biên bằng 0 thay vì số lệnh chèn/xóa cho chuỗi rỗng. | Khi source[i-1] === target[j-1], vì sao dp[i][j] nhận giá trị dp[i-1][j-1] mà không cộng chi phí, và hàng/cột cơ sở khi một chuỗi rỗng bằng bao nhiêu? | input `["karm","karmine"]` → expected `3` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 71 | 24-lis-length | QHĐ / algo-2-advanced | 4, 8 | input `[[10,9,2,5,3,7,101,18]]` → expected `4` | Nhầm dãy con với dãy con liên tiếp, hoặc dùng so sánh <= khi tìm vị trí chèn trên mảng tails khiến các giá trị bằng nhau bị xem là tăng nghiêm ngặt. | Vì sao dãy có phần tử trùng không thể tạo bước nhảy bằng nhau trong dãy tăng nghiêm ngặt, và việc dùng lower_bound trong patience sorting bảo đảm điều đó thế nào? | input `[[13,3,9,5,15,11,7]]` → expected `3` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 72 | 25-coin-change-min | QHĐ / algo-2-advanced | 4 | input `[[1,2,5],11]` → expected `3` | Áp dụng tham lấy mệnh giá lớn nhất (coins [1,3,4] amount 6 cho 4+1+1 = 3 xu thay vì 2 xu), hoặc quên trả -1 khi không đổi được và trả -1 nhầm cho amount = 0. | Với coins = [1,3,4] và amount = 6, vì sao chọn hai đồng xu 3 tối ưu hơn tham chọn xu 4, và vì sao bài này cho phép dùng lại mệnh giá còn màn 4 thì không? | input `[[1,3,4],7]` → expected `2` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 73 | 26-course-schedule-order | Đồ thị / algo-2-advanced | 3 | input `[4,[[0,1],[0,2],[1,3],[2,3]]]` → expected `[0,1,2,3]` | Trả thứ tự topological hợp lệ bất kỳ chứ không nhỏ nhất từ điển (không ưu tiên môn nhỏ nhất đang sẵn sàng), hoặc cộng indegree hai lần cho cạnh trùng. | Khi môn 1 và môn 2 cùng đủ điều kiện học tại một bước, vì sao chọn môn có chỉ số nhỏ nhất bảo đảm thứ tự từ điển nhỏ nhất toàn cục? | input `[5,[[0,2],[1,2],[3,4]]]` → expected `[0,1,2,3,4]` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 74 | 27-dijkstra-latency | Đồ thị / algo-2-advanced | 3 | input `"4 5 0 3\n0 1 4\n0 2 1\n2 1 2\n1 3 …` → expected `"4\n"` | Dùng BFS đếm số cạnh thay vì tổng trọng số Dijkstra, đi ngược hướng cạnh có hướng, hoặc làm tràn/làm tròn khoảng cách khi w tới 10^12 trên đường dài. | Trên đồ thị có cạnh trực tiếp giá 12 (1 cạnh) và đường hai cạnh giá 5+5 = 10, vì sao BFS theo số cạnh và Dijkstra theo trọng số đưa ra lựa chọn khác nhau? | input `"4 4 0 3\n0 1 1000010000\n1 3 1000010000\n0 2 2…` → expected `"65\n"` (đủ trong JSON; ref harness: AC) | stdin_stdout / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 75 | 28-meeting-rooms-peak | Mảng/chuỗi / algo-2-advanced | 2 | input `[[[0,30],[5,10],[15,20]]]` → expected `2` | Tại cùng thời điểm t xử lý sự kiện vào (+1) trước sự kiện ra (-1) nên cuộc họp kết thúc tại t và bắt đầu tại t bị tính trùng phòng (sai khoảng nửa mở [start, end)). | Với hai khoảng nửa mở [0, 10) và [10, 20), vì sao chúng dùng chung được phòng và thứ tự xử lý sự kiện cùng mốc thời gian t = 10 phải như thế nào? | input `[[[3,7],[7,11],[4,6],[9,12]]]` → expected `2` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 76 | 29-word-break-check | QHĐ / algo-2-advanced | 4 | input `["codenavi",["code","navi"]]` → expected `true` | Tham chọn từ dài nhất trong dictionary ở mỗi lần cắt rồi mắc kẹt giữa chừng, hoặc trả false cho chuỗi text rỗng trong khi đề quy định luôn trả true. | Vì sao dp[i] phải là OR trên mọi vị trí cắt j < i thay vì chỉ thử từ dài nhất, và vì sao dp[0] được đặt bằng true? | input `["planetx",["plane","planet","x","net"]]` → expected `true` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 77 | 30-network-dsu | CTDL / algo-2-advanced | 3 | input `{"operations":["NetworkClusters","c…` → expected `[null,4,true,true,f…` | Giảm số thành phần ngay cả khi connect nối hai máy đã liên thông (hoặc nối một máy với chính nó), không kiểm tra find(a) !== find(b) trước khi hợp nhất. | Vì sao lệnh connect(1, 0) sau khi đã connect(0, 1) phải trả false và không làm giảm số thành phần liên thông hiện tại? | input `{"operations":["NetworkClusters","connect","con…` → expected `[null,true,true,true,fa…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 78 | 31-token-bucket-limiter | CTDL / algo-2-advanced | 19 | input `{"operations":["TokenBucket","allow…` → expected `[null,true,false,{"…` | Nạp token vượt capacity trần, trừ token ngay cả khi allow trả false, hoặc không cập nhật mốc last sau mỗi lệnh allow khiến khoảng nạp bị tính chồng lấn. | Với capacity 10 và tốc độ nạp 2 token/giây, sau allow(100,6) còn 4 token thì vì sao allow(101,6) lại đủ token và available() sau đó là 0? | input `{"operations":["TokenBucket","allow","available…` → expected `[null,true,{"$int64":"9…` (đủ trong JSON; ref harness: AC) | class_sequence / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |
| 79 ★ | 32-tree-max-path | CTDL / algo-2-advanced | 15 | input `[[1,2,3]]` → expected `{"$int64":"6"}` | Bắt buộc đường đi tốt nhất phải đi qua gốc cây, hoặc ép kết quả tối thiểu bằng 0 trong khi cây toàn số âm (đề yêu cầu đường đi ≥ 1 node và trả max giá trị âm lớn nhất). | Vì sao khi tính giá trị nhánh đóng góp lên cha ta kẹp về 0 nếu âm, nhưng khi cập nhật đáp án tốt nhất lại phải xét cả node.val + leftGain + rightGain và từng node đơn lẻ? | input `[[-7,9,20,null,null,15,7]]` → expected `{"$int64":"42"}` (đủ trong JSON; ref harness: AC) | function / cpp, python, java, javascript | PASS (hồ sơ offline) | draft-unverified (chưa chứng nhận G6) |

### Ghi chú thêm về cột `example` và cột `biến thể mới` trong bảng trên

Một số dòng có input/output JSON dài nên phần tóm tắt bị cắt sau ký tự `…` (ví dụ màn `8` có các phần tử wire `{"$int64":...}` và màn `17`–`20`, `77`, `78` là `class_sequence` với mảng `operations`/`arguments`); dữ liệu đầy đủ không cắt nằm trong `example` và `newVariant` của `apps/web/src/domain/algorithm-learning/curriculum-dossier-v1.json`. Ở màn `10` (đổi grid in-place và đếm vùng), màn `11`/`68`/`69`/`79` (kết quả `int64` wire dạng `{"$int64":...}`) và màn `78` (kết quả chứa token đếm `int64`), `expected` trong dossier là **wire result chuẩn của package** đã chấm `AC` bởi `checkStructured` khi chạy `referenceSolutions.javascript` — không phải số thuần tự chế. Đặc biệt ở `class_sequence`, phần tử đầu của mảng kết quả luôn là `null` (bước khởi tạo lớp) theo hợp đồng harness thật.

## 9. Lệnh kiểm chứng đã chạy và kết quả thật

### 9.1 Trên working tree (`D:/CodeNavi` — môi trường đang có các session khác cùng chạy)

Các thay đổi trong repo từ session/agent khác (như file sửa sẵn trong `apps/api`, `docs/README.md`, `docs/audit/database-inventory.md` hay các thư mục untracked của agent khác) không phải thay đổi của đợt này. Đợt này **chỉ tạo file mới trong whitelist**, không sửa file cũ nào.

| Lệnh kiểm chứng | Kết quả quan sát thật |
|---|---|
| `node --test tests/infra/algorithm-learning-tc53-55.test.mjs tests/infra/algorithm-debug-transfer-tc56-57.test.mjs tests/infra/algorithm-curriculum-tc58.test.mjs` | **PASS** — 45/45 test pass (21 + 13 + 11), **0 fail, 0 skipped** (`skipped=0`). Trong đó TC-55 chạy thật 12 ô harness `local-preview` (đủ `node` và `python`, cộng thêm `cpp` và `java` đều AC), 32 bài reference harness `newVariant` đều chạy thật và AC |
| `node --test tests/infra/folder-layout.test.mjs` | **PASS** — **13/13** pass, **0 skipped** (không thêm file nào vào `infra/scripts/`) |
| `node infra/scripts/gates/boundaries.mjs` | **PASS** — exit 0 (bao gồm rule `web-domain-leaf`: các module miền mới không import `features/` hay `components/`, không import chéo module `node:*`) |
| `node infra/scripts/gates/check-doc-links.mjs docs/algorithm-offline-53-58.md` | **PASS** — exit 0 sau khi đã tạo file dossier JSON (mọi path backtick dưới các taxonomy root hiện hành đều tồn tại, không có link Markdown nào trỏ vào thư mục lộ trình `plans`) |
| `npm run content:certify` | **PASS** — xác nhận hash `content/` không lệch so với manifest chứng nhận |
| `git diff --stat -- content packages apps/api infra/scripts` và `git status --short` | Không có thay đổi nào của đợt này trong `content/`, `packages/`, `apps/api/` hay `infra/scripts/`; không tạo `__pycache__` hay file tạm trong repo |

### 9.2 Trên cây `git archive` của `HEAD` + đúng các file mới của đợt này

Để loại trừ phụ thuộc nhầm vào các file dirty/untracked của các session đang chạy song song trên working tree, đã viết và chạy script Node kiểm tra ngoài repo tại `C:/Users/Admin/AppData/Local/Temp/opencode/check-algo-clean.cjs`:

- SHA `HEAD` đo được bằng `git rev-parse HEAD`: `a403fde9fa92a2c52d28e8c09c8dd8e5e42c5ba2`.
- Tạo `tree.tar` bằng `git archive --format=tar -o <tmp>\tree.tar HEAD`, giải nén bằng `tar -xf` vào `<tmp>\tree` (**không** có thư mục `.git` — test tĩnh đọc trực tiếp file từ cây giải nén).
- Copy đúng **13 file mới** trong whitelist sang cây đó, tạo junction `node_modules` bằng `cmd /c mklink /J`.
- Spawn các lệnh kiểm tra với `cwd` là cây sạch, `env` đã xóa `NODE_TEST_CONTEXT` và đặt `PYTHONDONTWRITEBYTECODE=1`.
- Đường dẫn cây sạch `<tmp>\tree` đã chạy pass lần cuối: `C:\Users\Admin\AppData\Local\Temp\cn-algo-clean-2v7yzi\tree` (thư mục tạm OS được giữ nguyên, **không** xóa đệ quy để tránh nguy cơ xóa theo junction).

| Lệnh chạy trên cây `git archive HEAD` sạch + 13 file mới | Kết quả thật |
|---|---|
| `node --test` (3 file test algorithm mới, reporter TAP) | **exit 0 — PASS 45/45, FAIL 0, SKIPPED 0** |
| `node --test` (3 file test algorithm mới + `tests/infra/folder-layout.test.mjs`) | **exit 0 — PASS 58/58 (45 + 13), FAIL 0, SKIPPED 0** |
| `node infra/scripts/gates/boundaries.mjs` | **exit 0** — 721 import edges / 273 source modules pass ADR 0009, 0 dependency cycle, inventory/rule gates pass |
| `node infra/scripts/gates/check-doc-links.mjs docs/algorithm-offline-53-58.md` | **exit 0** — `All current-layout doc references resolve (1 files).` |

Sau khi cập nhật đoạn ghi kết quả này trong tài liệu, bản tài liệu cuối cùng cũng được đồng bộ vào cây sạch trên và chạy lại `check-doc-links.mjs` đạt exit 0 trên cả working tree lẫn cây sạch.

## 10. Tổng hợp phạm vi `NOT_RUN` và các phát hiện bất thường trong dữ liệu/module hiện có

### 10.1 Phạm vi `NOT_RUN` (không báo cáo như thể đã PASS)

1. **Thử nghiệm với người học mới thật — `NOT_RUN_HUMAN_STUDY`**: các mục nghiệm thu "người mới tự giải thích n, cộng đúng dãy đổi thứ tự..." (Phase 53), "học viên phân biệt số bước minh họa, cận độ phức tạp và thời gian chạy thực. Hoàn thành biến thể chưa xem" (Phase 57) và mục thử F20 với nhóm người học thật (yêu cầu tối thiểu 5 người/môn theo lộ trình) **chưa chạy** và các mục checklist liên quan phải **giữ mở**. Bằng chứng ở đây là test bộ reducer/module thuần và chấm harness cục bộ, chưa thay thế hành vi học thật của con người.
2. **Kiểm thử UI trên trình duyệt thật — `NOT_RUN_BROWSER_UI`**: chưa chạy `npm run test:game:browser` (lệnh kiểm tra khi ghép nhóm của cụm phase 53–58 trong kế hoạch) và chưa kiểm render/drag-and-drop DOM của thẻ bài, bộ phát bước hay chip mẫu trên trình duyệt thật. Chỉ mới chạy kiểm DOM giả lập (`renderWithFakeDocument`) trên `sampleChips` và kiểm logic thuần của reducer/player.
3. **Chứng nhận máy chấm G6 / Phase 52 / J4 trên sandbox go-judge — `NOT_RUN_EXTERNAL_SANDBOX`**: chưa chạy chứng nhận **128 cặp Algorithm** (hoặc **132 cặp** nếu C17 được duyệt) trên sandbox Linux cách ly với lời giải đúng và ca bắt buộc sai; cả 32 bài vẫn là `draft-unverified`. Các kết quả `local-preview` và chạy reference harness `javascript` trên host chỉ có giá trị tham khảo cục bộ, **không** tick các mục G6/Phase 52.
4. **`certify:algorithm:local` — `NOT_RUN_BY_POLICY_DOCKER`**: không chạy vì lệnh này sử dụng Docker và đọc `.env`, vi phạm ràng buộc an toàn của đợt offline. Do đó cũng không có bằng chứng nhãn `local non-G6` từ lệnh này để ghi vào cột Phase 52.
5. **Runtime C / C17 — `NOT_RUN` / deferred**: `RUNTIMES` của `packages/judge-algorithm` hiện chỉ có 4 runtime (không có `'c'`), `JUDGE_RUNTIMES` của metrics cũng thiếu `'c'`; C17 vẫn deferred, predicate J3 chỉ kiểm điều kiện cho bốn bài `1..4`.
6. **Chạy `referenceSolutions` non-JS trên 128 cặp bài — `NOT_RUN`**: ma trận 3×4 chạy code minh họa `accumulate`/`Accumulator` trên cả 4 runtime cục bộ (12/12 AC); còn 32 biến thể `newVariant` được kiểm bằng solver thuần (đối chiếu 187/187 ca hiện có) và harness `referenceSolutions.javascript` (32/32 AC), **chưa** chạy harness `referenceSolutions` của `python`, `cpp`, `java` trên toàn bộ 32 bài (việc đó thuộc chứng nhận G6/Phase 52 128 cặp). Ngoài ra `tests/algorithm/reference-exec.test.ts` hiện có theo ghi nhận của kế hoạch cũng chỉ phủ JS/Python của 12 bài `21..32` — đây là khoảng trống kiểm chứng có sẵn của repo, không phải do đợt này tạo ra.

### 10.2 Các phát hiện bất thường / điểm cần biết trong module và dữ liệu hiện có (đã ghi nhận, không sửa file nguồn của repo)

1. **`sampleChips` ở `level-view.mjs` bản HEAD luôn truyền `state: 'unknown'`**: tại dòng 179 của `apps/web/src/features/game/level-view.mjs`, caller không tô sai pass/fail từ verdict tổng (tốt cho an toàn hiển thị), nhưng cũng chưa có cơ chế nhận trạng thái pass/fail từng mẫu từ run DTO — chip mẫu khi Run xong vẫn đồng loạt `unknown`. Điều này khớp ghi nhận của kế hoạch rằng cần dữ liệu trạng thái riêng từng mẫu từ API để chip hiển thị kết quả thật.
2. **Trường revision của draft key là `revisionId`, và fallback thiếu revision là literal `'unknown'` chứ không phải `null`**: `buildGameDraftKey` trong `apps/web/src/features/game/level-view.mjs` không đọc trường `revision`; khi `revisionId` là `null`/`undefined` thì key có segment `:revision:unknown:` (không trả `null` như giả định ban đầu của một số tài liệu), trong khi thiếu `levelId` hoặc `runtimeId` mới trả `null`. Owner thiếu `user.id`/`userId` rơi về nhãn `:uid:guest`. Các nhà phát triển gọi hàm sau này cần truyền đúng tên trường `revisionId` để tránh gom nháp các revision khác nhau vào chung bucket `'unknown'`.
3. **Wire codec của package so cây/danh sách theo mảng giá trị, không có ID node riêng**: `packages/judge-algorithm/src/codec.ts` và generator mã hóa `binary_tree` bằng mảng level-order giá trị (và `linked_list` bằng mảng `val`), nên hai node trùng giá trị khác tham chiếu không phân biệt được ở tầng wire value array. Helper `encodeGraphWithIds`/`assignNodeIds` trong module mới là **helper bổ sung riêng để minh họa sư phạm**, chưa tích hợp vào package (sửa package bị cấm trong phạm vi này).
4. **Hành vi đặc thù của harness thật trong `packages/judge-algorithm/src/generator.ts` và checker**:
   - `class_sequence` trả mảng kết quả có phần tử đầu là `null` tương ứng bước constructor; kỳ vọng mới phải gồm `null` đầu mảng (ví dụ `[null, 2, 5, 5]`, không phải `[2, 5, 5]`).
   - Chế độ mutation (như màn `10` sửa `grid` in-place) so sánh object gồm `value` và `arguments`, nên `expected` của biến thể phải có đúng cấu trúc này mới qua `checkStructured` (đã được chạy reference harness xác minh AC).
   - Một số bài dùng `comparison.kind = 'property'` (ví dụ màn 5 `pair-indices-v1` chấp nhận mọi cặp chỉ số hợp lệ, kể cả đảo thứ tự) nên so sánh đáp án bằng `deepEqual` mảng cứng có thể false-negative nếu solver trả cặp hợp lệ khác; test dùng kiểm thuộc tính cho màn 5.
   - Trên `int64`, JS runner trong harness nhận/trả `BigInt` qua tag `$int64`; nếu người học viết code JS dùng `Number` trực tiếp trên giá trị lớn sẽ bị mất chính xác (đúng như cảnh báo trong `statement.vi` của màn 1 và màn 8).
5. **Số màn `stdin_stdout` là 5, nếu lọc J3 theo chung `mode` mà không thêm allowlist sẽ lọt màn `74`**: màn `74` (`27-dijkstra-latency`) cũng dùng `stdin_stdout` dù thuộc world nâng cao và có trọng số `int64` tới 10¹². Vì vậy predicate J3 phải kiểm đồng thời cả allowlist `1..4` lẫn `mode === 'stdin_stdout'`, và bản thân C17 chưa được bật trong manifest runtime của các bài.
6. **Độ dài input/output rút gọn trong bảng Markdown**: một số chuỗi trong bảng 32 dòng được rút gọn bằng dấu `…` để bảng không quá rộng; chúng là văn bản hiển thị tóm tắt, không phải dữ liệu testcase, và không được dùng làm input đầu vào cho harness (dữ liệu chạy thật luôn lấy từ JSON đầy đủ).

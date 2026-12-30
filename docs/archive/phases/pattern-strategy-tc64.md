<!-- layout: historical -->

# Phase 64 · Strategy giá động và bằng chứng TC-64

Tài liệu tổng hợp bằng chứng thực nghiệm cho Phase 64 và TC-64 trên bài
`content/problems/design-patterns/10-strategy-dynamic-pricing/problem.json` (level 62).
Toàn bộ số liệu được sinh bởi `infra/release/pattern-strategy-tc64-audit.mjs` và được kiểm
lại độc lập trong `tests/infra/pattern-strategy-tc64.test.mjs`. Bản ghi chuẩn (canonical JSON,
UTF-8, LF, có newline cuối) nằm tại `infra/release/pattern-strategy-tc64-evidence-v1.json`.

## 1. Phạm vi môi trường và ranh giới chứng minh

- **Cổng thực thi:** `local-toolchain-port` (`createLocalPatternPort` trong `packages/judge-patterns/src/local-port.ts`)
  kết hợp `createPatternExecutor` thật từ `packages/judge-patterns/src/executor.ts`. Không mock executor,
  không bỏ qua runtime nào.
- **Toolchain đo thật trên Windows host (`JUDGING-003`):** Node `v24.12.0`, Python `3.14.2`,
  MinGW `g++ 13.1.0`, Zulu `javac 25.0.2` và `openjdk 25.0.2` (compiler và JVM khớp đúng phiên bản
  25.0.2, kiểm bằng cờ `javaCompilerAndRuntimeMatch`).
- **Ranh giới:** đây là chạy thật trên toolchain cục bộ của host Windows, **không phải** chứng nhận
  Linux go-judge / G6, không phải sandbox chống mã giả mạo. Các cổng/địa chỉ dịch vụ ngoài phạm vi
  không bị đụng tới. Manifest `problem.json` **không bị sửa** (`manifestFileSha256Unchanged: true`).

## 2. Kết quả thực thi 4 runtime và TC-64

Bốn runtime lấy từ `PATTERN_RUNTIMES`: `javascript`, `python`, `java`, `cpp`. Kết quả đo được giống nhau
trên cả bốn hệ:

| Lượt chạy | Cơ chế chạy | Kết quả trên 4/4 runtime |
| --- | --- | --- |
| Reference `run` chính thức | `createPatternExecutor`, manifest gốc | `AC` (`ALL_PATTERN_CHECKS_PASSED`), preview không có `phaseC` và không có `extensionPointsVerified` |
| Reference `submit` chính thức | `createPatternExecutor`, manifest gốc | `AC`, Phase A, B và C (probe `FlashSaleStrategy`) đều đạt |
| Probe bổ sung TC-64 qua executor | Driver phaseA dẫn xuất tạm cho audit, chạy `submit` qua `createPatternExecutor` | `AC` 4/4; phaseA đạt đúng `passedCount = 4 / totalCount = 4` |
| Probe giá trị trực tiếp qua sandbox port | Cùng `buildPatternHarness` + `createLocalPatternPort` (`compile` → `run` → `parseHarnessOutput` với nonce) | `sandboxOutcomeVerdict: OK`, khung frame protocol hợp lệ (`protocolValid: true`), giá trị quan sát đúng `[900, 850, 935]` và Regular sau đổi chính sách `1000` |

**Giá trị quan sát thật từ `sandboxPortRuns` (không phải suy diễn từ hằng mong đợi):** mỗi runtime in
ra bản ghi `__TC64_OBSERVED__` riêng ngoài dòng frame `__CN_PAT_<nonce>__`; parser protocol chính thức
vẫn xác thực toàn vẹn các frame của Phase A và Phase B. Trên cả 4 runtime, `observedValues` ghi nhận:

- `BulkDiscountPricing` với `unitCents = 100`: `qty = 9` → `900`, `qty = 10` → `850`, `qty = 11` → `935`.
- Trên **cùng instance `CartPricer`** sau `setStrategy(RegularPricing)`: `checkoutTotal(100, 10)` → `1000`.
- Cờ `sameInstance` từ runtime là `true` trên 4/4.

**Bảo mật dữ liệu ẩn:** audit trích sentinel của mã harness Phase C ẩn cho từng runtime (dòng ≥ 40 ký tự và
cửa sổ 48 ký tự sau chuẩn hóa khoảng trắng, trừ các đoạn đã nằm trong driver công khai A/B) rồi quét trên
preview thật của `run`, `publicDesignPatternSpec` và `publicProblem`. Tổng lượt rò sentinel là **0** và mỗi
runtime có số sentinel khác 0 để phép kiểm có ý nghĩa.

### Hạn chế dữ liệu tĩnh của manifest (ghi rõ trung thực, không che giấu)

- Mảng `testcases` tĩnh của manifest có 2 phần tử: `case-01` mong đợi `1600` và `case-02` (hidden) mong đợi `850`.
  `850` nằm sẵn trong manifest; `900` và `935` **vẫn chưa có** trong `testcases` tĩnh; `1000` chỉ xuất hiện
  làm `input.unitCents` chứ không phải giá trị `expected`.
- Executor `design_pattern` chạy driver cứng của các phase và chỉ đưa `nonce` qua stdin (`local-port.ts` gọi
  driver với chuỗi stdin `${plan.nonce}\n`); `testcases` truyền vào job **không được** bơm vào stdin của driver.
- Do đó các giá trị `900`, `935`, `1000` được chứng minh bằng **reference execution trên 4 toolchain thật qua
  supplemental probe driver** (và gián tiếp qua các assert có sẵn trong driver chính thức cho các ca trùng khớp),
  chứ **không** phải do đã sửa `testcases` của manifest. `manifestModifiedByAudit` là `false`.

## 3. Đánh giá 6 mục checklist Phase 64

### Mục 1 — Cho thay chính sách giá trên cùng giỏ trước khi giới thiệu tên mẫu (đề xuất `tick`)

Mô hình giảng dạy thuần, trình duyệt an toàn nằm tại `tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs`
(không import module nào, không `node:*`, không DOM, không truy cập môi trường, LF):

- Trạng thái tuần tự: `cart-setup` → `policy-swap-on-same-cart` → `pattern-naming`.
- `patternNameVisible` luôn là `false` sau `completeCartSetup` và sau các lần `swapTeachingPolicy`, chỉ chuyển
  sang `true` (với `patternName: 'Strategy'`) sau khi `completePolicySwapStep` thành công và gọi `revealPatternName`.
- Cố tiết lộ tên sớm bị từ chối với mã `PATTERN_NAME_BLOCKED_BEFORE_POLICY_SWAP` và trạng thái giữ nguyên.
  Hoàn tất bước tráo mà chưa tráo lần nào cũng bị từ chối (`POLICY_SWAP_NOT_PERFORMED`).
- Ba mối quan tâm được tách rõ (`describeSeparatedConcerns`): đối tượng giỏ (`CartPricer` / Context), điểm gọi
  và tiêm policy (`setStrategy` cùng lời gọi ủy quyền `checkoutTotal` → `calculate`), và các chính sách thay
  thế lẫn nhau (`RegularPricing`, `BulkDiscountPricing`, `VipTierPricing` sau hợp đồng `PricingStrategy`).
- Kiểm chứng trên mã reference JavaScript thật (chạy trong VM của Node): `cart` giữ nguyên tham chiếu đối tượng,
  nguyên prototype và token nhận dạng sau nhiều lần `setStrategy` (`Bulk` → `Vip` → `Regular` → `Bulk`); chuỗi
  mã nguồn phương thức `checkoutTotal` trước và sau byte-identical; đầu ra lần lượt `900, 850, 935` (Bulk),
  `800` (VIP tại `(100, 10)`), `1000` (Regular tại `(100, 10)`), `850` (quay lại Bulk).

*Phạm vi:* mô hình trạng thái thuần + thực thi reference JS thật; chưa kiểm thao tác chuột/bàn phím trên UI thật.

### Mục 2 — Thử 9, 10, 11 món và chính sách thường; đối chiếu thêm chính sách mới với chỉ đổi hằng số (đề xuất `tick`)

Đã chạy thật các ca `(100, 9) → 900`, `(100, 10) → 850`, `(100, 11) → 935` và Regular `(100, 10) → 1000` trên
4/4 runtime (mục 2), và đối chiếu ba cách biến đổi mã nguồn:

1. **Thêm chính sách mới bằng Strategy (`WeekendPricing`):** nối thêm một lớp concrete mới cài đặt `PricingStrategy`
   (giảm 10% khi `qty >= 2`) vào cuối mã reference, không sửa lớp `CartPricer` và không sửa `BulkDiscountPricing`.
   - Phân tích cú pháp khối lớp trước/sau: `cartLinesAdded = 0`, `cartLinesRemoved = 0`, `bulkLinesAdded = 0`,
     `bulkLinesRemoved = 0`, `cartSourceSha256` trước và sau **giống hệt nhau** trên 4/4 runtime.
   - `analyzeDesignPatternStructure` pass trên 4/4 runtime; `createPatternExecutor` `submit` trả `AC` 4/4, gồm
     probe Phase C kiểm chính sách mới (`WeekendPricing` tính `180` cho `(100, 2)` và `270` cho `(100, 3)` qua giỏ).
2. **Chỉ đổi hằng số (`85` → `100`) trong `BulkDiscountPricing`:**
   - Khối `CartPricer` byte-identical (`cartSourceSha256Unchanged: true`); chỉ khối `BulkDiscountPricing` đổi hash.
   - Qua executor thật `submit`: **4/4 `WA` với `reasonCode = FUNCTIONAL_PARITY_FAILED` tại Phase A**.
   - **Short-circuit Phase 67 (hành vi thật tại HEAD `7e41e52` trở lên):** vì Phase A thất bại, thân Phase B và
     Phase C bị bỏ qua và trả `passed: false`, `passedCount: 0`, `reasonCode: SKIPPED_PHASE_A_FAILED` trên 4/4
     runtime; `behavioralSummary` không có `extensionPointsVerified`. Điều này khớp cơ chế hiển thị "Chưa chạy"
     của pha bị bỏ qua trong bản vá Phase 67 (không phải coi B/C là đã chạy và fail).
3. **Mở rộng nhánh monolithic thêm `else if` cho chuỗi `weekend` trong starter:**
   - `analyzeDesignPatternStructure` trả `passed: false` (`MISSING_REQUIRED_DECLARATION`), các rule fail gồm
     `no-tier-switch` (`ANTI_PATTERN_TYPE_SWITCH_DETECTED`) và thiếu delegation. Starter gốc cũng fail trên 4/4.
   - Executor trả `WA` (`MISSING_REQUIRED_DECLARATION`) với `SKIPPED_STRUCTURAL_FAIL` ở cả A, B và C trước khi
     biên dịch trên 4/4 runtime.

**Trả lời câu hỏi "điều gì phải sửa khi thêm chính sách mới" và khi nào đổi hằng số đủ:**

- Với Strategy đúng cấu trúc, chỉ cần **thêm một lớp chính sách mới** cài hợp đồng `calculate` và **sửa/chọn điểm
  tiêm ở phía client** (truyền vào constructor hoặc `setStrategy`); mã tính số lượng và điều phối trong `CartPricer`
  không phải sửa. Số chỗ sửa tập trung ở lớp policy mới thay vì rải trong giỏ.
- Với giải pháp monolithic `if/else` theo `tier`, thêm chính sách mới buộc **mở và sửa thân hàm `checkoutTotal` của
  giỏ**, vi phạm nguyên lý Open-Closed và bị `structuralRules` loại ngay.
- **Chỉ đổi hằng số** (ví dụ đổi tỉ lệ `85` thành tỉ lệ khác) **đủ khi** yêu cầu nghiệp vụ thật sự là thay tham số
  của *cùng một* chính sách Bulk và bộ dữ liệu kỳ vọng cũng được điều chỉnh tương ứng. Nó **không phải** thêm một
  chính sách thay thế mới (không tăng số implementation của `PricingStrategy`, không tạo lựa chọn độc lập mới tại
  điểm gọi), và sẽ thất bại khi dữ liệu kiểm thử vẫn ghim giá trị cũ — như mutant `85` → `100` bị bắt `WA` 4/4 ở trên.

### Mục 3 — Người học giải thích được lý do tách hành vi và trường hợp không cần Strategy (giữ `open`)

Mục này là năng lực diễn giải của **học viên con người** — phạm vi chạy tự động tại đây là `NOT_RUN` (không có
phiên học viên thật, không có bài diễn giải con người để chấm). Các mô hình rubric ở mục 4 chỉ là **công cụ hỗ trợ
giảng viên/rubric chấm**, không được tính là bằng chứng thay thế phần diễn giải của học viên. Vì vậy mục 3 **giữ
checkbox mở (`open`)**.

### Mục 4 — Đánh dấu nhánh thay đổi, giữ nguyên code tính số lượng, khi một hàm đơn giản đã đủ (đề xuất `tick`)

- **Đánh dấu nhánh thay đổi từ starter thật:** `tagMonolithicBranches` chạy trực tiếp trên `starterCode` của cả
  4 runtime. Với JavaScript starter: dòng 4 (`if (tier === 'vip')...`, policy `vip`) và dòng 5
  (`else if (tier === 'bulk' && qty >= 10)...`, policy `bulk`) được gắn nhãn `varying-policy-branch` (đầu nhánh tại
  dòng 4 và 5); dòng 3 chữ ký hàm và dòng 6 `return unitCents * qty;` cùng phần vỏ lớp được gắn nhãn `stable-*`.
  Kiểm chứng mỗi phần tử `lines[i].text` **byte-identical** với dòng tương ứng của starter gốc và đúng số dòng.
- **Đổi chính sách mà giữ nguyên code tính số lượng:** trên reference JS chạy thật, `checkoutTotal` source trước và
  sau `setStrategy` giống từng byte (`methodSourceSha256Before === methodSourceSha256After`); đồng thời trên cả
  4 runtime `CartPricer` class block có `sha256` bất biến trước/sau khi bổ sung chính sách mới. Phương thức ủy quyền
  `return this._strategy.calculate(unitCents, qty)` không chứa công thức giảm giá hay ngưỡng số lượng.
- **Khi một hàm đơn giản đã đủ:** rubric `SIMPLE_FUNCTION_RUBRIC` và hàm `evaluateSimpleFunctionSufficiency` kết luận
  một tham số hàm (function value) hoặc hàm thuần đã đủ khi chỉ có 1–2 chính sách tính thuần, không mang trạng thái/
  vòng đời riêng và chưa cần mở rộng đa hình độc lập kiểu Strategy; cần Strategy khi chính sách nhiều/trạng thái
  riêng và cần tráo trực tiếp trên Context chung lúc chạy kèm yêu cầu mở rộng không sửa giỏ.
- **Pure function variant chạy thật trong JS:** `pureFunctionCheckoutTotal` với `PURE_PRICING_POLICIES` (không dùng
  bất kỳ lớp Strategy hay `instanceof` nào) chạy trong Node và trả đúng `900` (`9` món), `850` (`10` món),
  `935` (`11` món) và `1000` khi đổi sang hàm `regular` cho `10` món; truyền hàm mũi tên `(u, q) => u * q` trực
  tiếp cũng trả `1000`.

### Mục 5 — TC-64 (đề xuất `tick` với phạm vi ghi rõ)

Các giá trị `900, 850, 935` và `1000` khi đổi sang giá thường cho 10 món đã được chứng minh bằng reference execution
trên **4/4 toolchain thật** qua cả `createPatternExecutor` lẫn chạy trực tiếp `createLocalPatternPort` với protocol
frame hợp lệ, đồng thời `run`/`submit` chính thức đạt `AC` 4/4 và không rò dữ liệu ẩn. Đi kèm đề xuất `tick` là scope
note bắt buộc: `testcases` tĩnh trong manifest **không thay đổi** (`900`/`935` vẫn vắng mặt trong mảng đó); bằng chứng
đến từ `local-toolchain-port` trên Windows host `JUDGING-003`, chưa phải Linux go-judge/G6 và chưa kiểm UI bàn phím/cảm ứng.

### Mục 6 — Bàn giao bằng chứng: sơ đồ trước sau, ca đúng biên, bài tự thay chính sách không sửa giỏ (đề xuất `tick`)

- **Sơ đồ trước/sau:** đầy đủ `nodes`, `edges` và trách nhiệm (`responsibility`) của từng nút trong trường
  `item6Handoff.diagrams` của JSON bằng chứng, đồng thời render sẵn thành SVG thuần tự chứa (không script, không tài
  nguyên ngoài): [Sơ đồ trước sau Strategy](../../../infra/release/pattern-strategy-tc64-before-after-v1.svg).
- **Ma trận ca biên thật (các giá trị nguyên dương quanh ngưỡng 10):**

  | Chính sách | `unitCents` | `qty` | Kỳ vọng | Nguồn bằng chứng thật |
  | --- | ---: | ---: | ---: | --- |
  | `BulkDiscountPricing` | 100 | 9 | 900 | Probe sandbox-port và executor 4/4 runtime |
  | `BulkDiscountPricing` | 100 | 10 | 850 | Probe 4/4 runtime và `case-02` manifest (có sẵn) |
  | `BulkDiscountPricing` | 100 | 11 | 935 | Probe sandbox-port và executor 4/4 runtime |
  | `RegularPricing` (sau `setStrategy` trên cùng giỏ) | 100 | 10 | 1000 | Probe 4/4 runtime trên cùng instance giỏ |
  | `BulkDiscountPricing` (dưới ngưỡng giảm) | 100 | 5 | 500 | Assert có sẵn trong driver phaseA chính thức đạt trên `run`/`submit` 4/4 |
  | `VipTierPricing` (đầu vào mẫu manifest) | 1000 | 2 | 1600 | Driver chính thức A/B + `case-01` manifest đạt trên 4/4 runtime |
  | `VipTierPricing` | 100 | 10 | 800 | Chạy reference JS thật trong VM (và assert phaseB tương đương tỉ lệ) |

- **Bài tự thay chính sách không cần sửa giỏ:** kiểm trên Phase B chính thức (`setStrategy` trên cùng `CartPricer`)
  và lượt chèn `WeekendPricing` mới với `cartSourceSha256` giống hệt trước/sau trên 4/4 runtime.

## 4. Đối chiếu yêu cầu graph isomorphism / role equivalence của plan

Kiểm tra mã nguồn tại HEAD cho thấy **product code hiện chưa có bộ chấm ghép thẻ theo graph isomorphism cho sơ đồ**:
`blueprint.mjs` chỉ render `umlGraph` thành sơ đồ UML có zoom/pan; `structural-analyzer.ts` chấm các `structuralRules`
tĩnh (và theo bằng chứng TC-69 đã ghi nhận, rule `require_declarations` còn ghim tên lớp hợp đồng trong manifest, nên
không tương đương với chấm role equivalence độc lập tên lớp).

Theo đúng hướng không sửa oracle sản phẩm, bộ kiểm role-equivalence thuần được đặt trong
`tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs` với nhãn **`teaching-model-graph-matcher`**:

- Chấp nhận đồ thị đã **hoán vị thứ tự mảng `nodes`/`edges`**, đổi hoàn toàn `x`/`y` tọa độ, và đổi tên tự do `id` lẫn
  `label` (nhãn hiển thị không tham gia điều kiện đồng hình) → `isomorphic: true`, ánh xạ đúng vai trò `Context`,
  `Strategy` và tập 3 `ConcreteStrategy`. Thuật toán backtracking so khớp loại nút (class/interface), đa tập kiểu cạnh
  và hướng cạnh giữa từng cặp nút đã gán.
- Từ chối (`isomorphic: false`) các ca sai delegation: đổi `uses` thành `implements`, đảo hướng `uses` ngược từ
  Strategy về Cart, và cạnh sai cho concrete trỏ `uses` ngược về giỏ (hoặc đổi interface thành class).
- Kết quả này được kiểm trong bộ test và lưu trong trường `roleEquivalence` của evidence JSON; **không tuyên bố**
  hệ thống chấm sản phẩm hiện đã chấm thẻ theo đồng hình đồ thị.

## 5. Phạm vi `NOT_RUN` và giới hạn chưa chứng minh

- **Học viên con người thật diễn giải (Mục 3):** `NOT_RUN` — mục checklist tương ứng đề xuất giữ `open`.
- **UI thật trên trình duyệt (bàn phím, cảm ứng, kéo thả thẻ trên canvas DOM, lưu/khôi phục phiên học):** `NOT_RUN`
  trong audit này (mô hình chuyển trạng thái và matcher đồ thị là hàm thuần, chưa nối vào màn hình UI).
- **Linux go-judge / G6 production, sandbox seccomp/cgroups:** `NOT_RUN` — bằng chứng ở đây dùng `local-toolchain-port`
  trên Windows host `JUDGING-003`.
- **Ca `qty = 0` hoặc số âm / làm tròn lẻ khi `(unitCents * qty * 85)` không chia hết:** không nằm trong bộ 4 giá trị
  TC-64 và không được đưa vào `testcases` manifest, nên không tuyên bố đã chứng minh thêm các ca đó trong lượt audit này.
- **Chỉnh sửa `testcases` tĩnh của manifest và bổ sung driver đọc testcases:** thuộc content owner, không thuộc
  whitelist của phiên này nên giữ nguyên file manifest.

## 6. Lệnh kiểm chứng lặp lại

Chạy trên cây sạch đã giải nén từ HEAD (chứa bản vá Phase 67) và đã cài `node_modules` liên kết đúng workspace:

```sh
node --test tests/infra/pattern-strategy-tc64.test.mjs
node --test tests/infra/pattern-scenarios-tc65-68.test.mjs tests/infra/pattern-curriculum-tc69.test.mjs
node --test tests/patterns/patterns.test.ts tests/patterns/catalog.test.ts
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/pattern-strategy-tc64.md
```

Để tái sinh file evidence từ lượt chạy thật mới nhất (chỉ ghi đúng file evidence, không đụng manifest):

```sh
node infra/release/pattern-strategy-tc64-audit.mjs
```

Bộ test đọc file evidence đã commit và so sánh byte với kết quả chạy lại trực tiếp (không đọc thư mục kế hoạch,
không đọc `.git`); vì evidence không chứa thời gian chạy, nonce hay đường dẫn tạm nên hai chuỗi canonical JSON khớp
tuyệt đối từng byte.

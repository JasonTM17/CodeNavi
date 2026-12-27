# TC-65..TC-68 — Mô hình miền offline và đối chiếu chấm thật cho mẫu Design Patterns

Ngày chạy: 2026-12-28. Toàn bộ con số dưới đây lấy từ lượt chạy thật của `runPatternScenariosAudit()` trong `infra/release/pattern-scenarios-audit.mjs` thông qua bộ test `tests/infra/pattern-scenarios-tc65-68.test.mjs` (0 skipped). Không sửa bất kỳ file tracked nào; không sửa oracle, không sửa `structural-analyzer.ts`, không sửa `harness.ts`, `executor.ts` hay `verdict.mjs`. Tài liệu nối tiếp phạm vi 15 màn của `docs/pattern-curriculum-tc69.md` (đối chiếu tham khảo: `tests/infra/pattern-curriculum-tc69.test.mjs` và `infra/release/pattern-curriculum-audit.mjs`).

## 1. Phạm vi, nhãn bằng chứng và ranh giới an toàn

### 1.1. Ba nhãn nguồn bằng chứng (không trộn lẫn)

| Nhãn | Nghĩa | Nơi dùng |
| --- | --- | --- |
| `model-simulation` | Mô phỏng thuần trong miền trình duyệt, chạy bằng chính code model trong domain, không gọi compiler, không mở tiến trình con | Decorator, Prototype, 9 thẻ quyết định, 4 timeline hành vi, trace Circuit Breaker đồng hồ ảo, pipeline tái cấu trúc |
| `reference-executed` | Kết quả chạy thật `referenceSolutions` hoặc mutant trong `problem.json` qua `createPatternExecutor` và local port trên trình thông dịch/biên dịch thật | Prototype JS reference, 4 mẫu hành vi (submit/run JS), Circuit Breaker bài 67, 5 kết luận `verdict.mjs`, các biến thể idiomatic |
| `policy-projection` vs `verdict.mjs` thật | Hai luồng được đo và trình bày cạnh nhau: `projectPatternVerdict` (policy thuần trong domain) so với DOM do `renderPatternVerdict` trong `apps/web/src/components/pattern-studio/verdict.mjs` render thật | TC-67 5 kết luận, vòng đờI `running`/`finished`, `purpose` `run`/`submit` |

Các timeline của model **không** được gắn nhãn "trace học viên thật": đây là trace mô phỏng có kiểm chứng từng bất biến, đối chiếu chéo với hành vi công khai của reference và assertion trong driver/harness thật.

### 1.2. Môi trường đo và `JUDGING-003`

Audit đặt `process.env.CODENAVI_LOCAL_PATTERN_CERT = '1'` và gọi `applyLocalCertEnvironment(resolveToolchain())` trong `runPatternScenariosAudit`, sau đó tạo `createPatternExecutor({ allowLocalCert: true })`; toàn bộ biến môi trường được khôi phục trong `finally` sau khi mọi tiến trình con đã kết thúc. Module audit **pure khi import** (không spawn, không sửa `process.env`, không ghi file lúc import).

| Toolchain | Đường dẫn đo | Phiên bản đo thật |
| --- | --- | --- |
| Node.js (JS + chạy `.ts` bằng type-stripping) | `C:\Program Files\nodejs\node.exe` | `v24.12.0` |
| Python | `C:\Python314\python.exe` (`CODENAVI_PYTHON_BIN`) | `Python 3.14.2` |
| Java compiler / runtime | `C:\Program Files\Zulu\zulu-25\bin\javac.exe` và `java.exe` (`CODENAVI_JAVAC_BIN`, `CODENAVI_JAVA_BIN`, `JAVA_HOME`) | `javac 25.0.2` / OpenJDK Zulu `25.0.2` |
| C++ | `C:\msys64\mingw64\bin\g++.exe` (`CODENAVI_CPP_BIN`, đầu `PATH` thêm `C:\msys64\mingw64\bin`) | `g++ 13.1.0` (MSYS2 MinGW64) |

**Ranh giới `JUDGING-003` (bắt buộc):**
- Local port trong `packages/judge-patterns/src/local-port.ts` spawn tiến trình con trực tiếp trên host Windows (`node.exe`, `python.exe`, `javac.exe`/`java.exe`, `g++.exe`): **không seccomp, không cgroup, không namespace, không chroot/jail**.
- Nhãn môi trường của audit là **`local-toolchain-port`**: chỉ chạy mã corpus do repo sở hữu (15 file `problem.json` đã qua `validateManifest` của domain và biến thể hữu hạn dẫn xuất từ reference của repo), tôn trọng `limits` thờI gian/bộ nhớ của manifest, `dispose` compiler artifact sau mỗi lượt.
- Kết quả này **không phải** bằng chứng cho môi trường sandbox bảo mật và **không phải** chứng nhận go-judge / G6 (Phase 52). Các mục G6 / go-judge trong checklist giữ **mở (`NOT_RUN` trên go-judge live)**.
- Không dùng cổng 8888, không `adb`/emulator, không docker, không `pip install`, không đọc hay ghi `.env*`.

### 1.3. Bố cục file thật của bài và lớp public

- 15 màn pattern lưu manifest tại `problem.json` trong từng thư mục dưới `content/problems/design-patterns` (ví dụ `content/problems/design-patterns/01-factory-method-logistics`); **không có file tên `manifest.json`** trong 15 thư mục bài. Danh sách slug đối chiếu `content/problems/design-patterns/catalog.json` khớp 15/15; `levelId` trong `content/game/campaign.json` là `53..67` liên tục: 53–56 khởi tạo, 57–61 cấu trúc, 62 Strategy, 63 Observer, 64 Command, 65 State, 66 Chain, 67 Circuit Breaker (level duy nhất thuộc world `patterns-resilience`).
- `publicDesignPatternSpec` nằm ở `apps/api/src/domain/validation/projection.cjs` (được re-export qua `apps/api/src/domain/validation.cjs`), **không** export từ `packages/judge-patterns/src/index.ts`.
- `apps/web/src/components/pattern-studio/verdict.mjs` **chỉ export `renderPatternVerdict(container, record, _problem, _getLocale, extraNodes = [])`** (không export hằng nhãn hay enum 5 kết luận). `renderPatternVerdict` đọc `record.purpose` ở top-level của DTO (và `record.lifecycle === 'finished'`); raw result của executor không có `purpose` top-level nên khi render trực tiếp audit truyền `{ ...r, purpose }` và cả `publicRecord` DTO thật.
- Domain mới nằm trong `apps/web/src/domain/pattern-scenarios/` tuân thủ luật ADR 0009 `web-domain-leaf` (được kiểm bởi `infra/scripts/gates/boundaries.mjs`): 100% thuần browser-safe, chỉ import tương đối giữa các file sibling, không `node:*`, không `process.env`, không DOM, **không import từ `components/`** (vì vậy `projectPatternVerdict` đặt ở domain còn `renderPatternVerdict` được gọi từ audit/test phía Node).

## 2. TC-65 — Mẫu khởi tạo và cấu trúc (màn 53–61 + ma trận 9 mẫu)

Nguồn: `apps/web/src/domain/pattern-scenarios/structure-decisions.mjs` và barrel `apps/web/src/domain/pattern-scenarios/index.mjs`.

### 2.1. Decorator `+2` và `×3` trên đầu vào `4`

Chạy cả hàm composition lẫn mô hình class wrapper (`TimesThree` / `AddTwo` bọc quanh `DataStream`), đo đồng thờI trace vào/thoát từng lớp:

| Thứ tự | `outerToInner` | Kết quả | Hai bước `apply` cuối trong `callTrace` | Kết quả kiểm class |
| --- | --- | --- | --- | --- |
| Ngoài `TimesThree`, trong `AddTwo` | `["TimesThree", "AddTwo"]` | **18** | `AddTwo.apply(+2):4->6`, `TimesThree.apply(*3):6->18` | **18** |
| Ngoài `AddTwo`, trong `TimesThree` | `["AddTwo", "TimesThree"]` | **14** | `TimesThree.apply(*3):4->12`, `AddTwo.apply(+2):12->14` | **14** |

`callTrace` đầy đủ đi vào từ ngoài vào trong rồi quay ngược ra ngoài (`Client` mở đầu `callerPath`), `orderMatters = true` và `changedCallOrderTrace = true`. Thứ tự thay đổi cả chuỗi gọi lẫn giá trị trả về (`callerPathEffect` ghi rõ vị trí wrapper bị đảo).

### 2.2. Prototype: bản sao sâu độc lập vs tham chiếu dùng chung

| Ca | Hàm clone | Code phán định | `originalChanged` | Đường dẫn chia sẻ tham chiếu | Số liệu sau khi sửa bản sao |
| --- | --- | --- | --- | --- | --- |
| Bản sao độc lập | `structuredClone` toàn bộ đồ thị lồng nhau | `INDEPENDENT_DEEP_CLONE` | `false` | `[]` | Bản sao đổi `env.PORT='8080'`, `volumes=['/app','/data']`, `nested.ports=[8080,9090]`; bản gốc giữ nguyên từng byte so với `originalBefore` |
| Counterexample shallow | `{ ...obj }` | `SHARED_STATE_ALIAS` | `true` (`sharedStateAliasDetected = true`, `shallowOriginalWasMutated = true`) | `["env", "volumes", "nested"]` | Sửa bản sao làm bản gốc đổi theo: `env.PORT='9999'`, `volumes=['/app','/shared']`, `nested.ports=[8080,3000]` |

Đối chiếu thêm: model `SnapshotRegistry.spawn(key)` cho bản sao độc lập không trả chính template đã đăng ký (`originalTemplateUnchanged = true`), và chính reference Prototype JS thật (`reference-executed` qua executor trên bài `04-prototype-sandbox-snapshot`, `purpose: 'submit'`) đạt `AC` với `phaseA.passed = true`, `phaseB.passed = true`.

### 2.3. Ma trận 9 mẫu và 9 phản ví dụ thực thi được

`PATTERN_DECISION_CARDS` có đúng **9 thẻ**: `factory-method`, `abstract-factory`, `builder`, `prototype` (nhóm creational, màn 53–56) và `adapter`, `decorator`, `proxy`, `composite`, `facade` (nhóm structural, màn 57–61). Mỗi thẻ có đủ: `changeAxis`, `constraint`, `choice`, `callerContract` (hợp đồng bên gọi), `confusableAlternative` (phương án dễ nhầm), `rejectionReason` (lý do loại), `callerPath` (mảng chuỗi ≥4 nút bắt đầu từ `'Client'` tới đối tượng thật), `callerPathEffect` và `counterexample` có `expected` chạy được.

- **Nhóm khởi tạo — ma trận theo đối tượng thay đổi (`changeAxis`): 4 trục đổi hoàn toàn khác nhau** (`Set` size = 4):
  - Factory Method: trì hoãn lớp con product cụ thể tới phương thức creator ghi đè được.
  - Abstract Factory: đổi cả họ sản phẩm tương thích (compute + bucket) như một đơn vị nhất quán.
  - Builder: trình tự lắp ráp và bước tùy chọn của một sản phẩm phức tạp bất biến.
  - Prototype: trạng thái khởi đầu lấy từ instance prototype đã cấu hình thay vì hierarchy lớp con.
- **Nhóm cấu trúc — so bằng hợp đồng bên gọi (`callerContract`):** Adapter giữ hợp đồng port `BillingService.bill` trong khi dịch chữ ký bên ngoài; Decorator giữ chữ ký `write` và cho caller xếp thứ tự wrapper lúc chạy; Proxy giữ y hệt hợp đồng `VaultClient.fetch` để kiểm soát truy cập/vòng đờI đối tượng thật; Composite cho caller gọi `totalBudget`/`hasPermission` như nhau trên leaf lẫn cây lồng; Facade gom một lờI gọi `placeOrder` phối hợp inventory → payment → shipping kèm bù trừ.

**Cả 9 phản ví dụ chạy thật khớp `expected` 9/9** (`matchesExpected = true` cho từng thẻ, đối chiếu lại trực tiếp bằng `runDecisionCounterexample(patternId)`). Hai con số kiểm chứng tiêu biểu:
- `abstract-factory` (`mixedFamilyAssembly`): ghép lẫn họ `aws-vm-large` + `gcp-bucket-logs` cho `familyConsistent = false`, còn assembly qua family factory cùng họ cho `familyConsistent = true`, `vendor = 'aws'`; stress scenario đánh dấu `CALLER_PATH_FAMILY_MISMATCH_AT_ASSEMBLY_STEP` tại đoạn đường gọi chọn họ sản phẩm.
- `facade`: gọi trực tiếp subsystem rồi thất bại giữa chừng làm tồn kho sai còn `stockAfterFailure = 1`, trong khi orchestration qua Facade hoàn tất bù trừ trả `stockAfterCompensation = 4`.
- Hai stress scenario còn lại: `decoratorOrderSwap` phát hiện `18 → 14` kèm marker đảo stack lớp bọc; `sharedPrototypeStateEdit` phát hiện `SHARED_STATE_ALIAS` sửa bản sao làm hỏng bên đọc template (`CALLER_PATH_FAMILY_MISMATCH...` và các marker tác động đường gọi đều được lưu trong `stressScenarios`).

**Hai thiết kế tương đương chấp nhận theo tiêu chí đề:**
- Ở mức model thuần: hai cấu trúc nội bộ khác nhau (`differentInternalStructure = true`) nhưng cùng `callerContractIdentical = true` trả cùng outputs `[2, 14, 32, -7]` trên inputs `[0, 4, 10, -3]` (`allOutputsEqual = true`).
- Ở mức judge thật (`executor.ts` + `structuralRules` thật, cả 2 phía chạy **cùng một `purpose`** và cùng bộ tiêu chí): **3/3 cặp cùng đạt `AC` và structural pass, trùng tập pha được chấm**:

| Cặp thiết kế tương đương | Tiêu chí chấm chung | Design A (reference) | Design B (biến thể tương đương) |
| --- | --- | --- | --- |
| Python `ABC` + `@abstractmethod` vs `typing.Protocol` (kế thừa nominal) | `submit`: structural + A + B + C | `AC` (A/B/C pass) | `AC` (A/B/C pass) — `py-protocol-fm` |
| JS product bằng `class` vs factory-function trả closure object `{ deliver }` | `submit`: structural + A + B + C | `AC` (A/B/C pass) | `AC` (A/B/C pass) — `js-closure-products-fm` |
| Java `interface Transport` vs `abstract class Transport` | `run`: structural + A + B | `AC` (A/B pass) | `AC` (A/B pass) — `java-abstract-class-transport-run` |

Lưu ý trung thực cho cặp Java: driver C ẩn của manifest `01` khai báo `implements Transport`, nên biến thể `abstract class` chỉ tương đương theo **tiêu chí run A/B** (đã chấm cả reference lẫn biến thể ở `run` và cùng `AC`); nếu nộp `submit` với `extends Transport` thì harness C không biên dịch vì ép kiểu interface. Giới hạn này ghi rõ trong `criteria` của report JSON.

### 2.4. Biến thể idiomatic trên 4 ngôn ngữ qua `structural-analyzer.ts` và executor thật

Phạm vi kết luận: **chỉ trên 17 biến thể đã thử** (13 biến thể kỳ vọng pass + 4 probe idiomatic phát hiện false positive). Không tuyên bố "0 false positive trên mọi idiomatic". `packages/judge-patterns/src/structural-analyzer.ts` và `structuralRules` trong manifest **không bị sửa** (SHA-256 của `structural-analyzer.ts` trước/sau audit giống hệt nhau, `structuralAnalyzerUntouched = true`).

**13/13 biến thể kỳ vọng pass đều structural pass và executor `AC` (`ALL_PATTERN_CHECKS_PASSED`):**

| Runtime | Số biến thể pass / đã thử (passing group) | Tổng biến thể thử gồm cả FP probe (tất cả đều chạy hành vi thật đạt A/B/C) | Các biến thể idiomatic đạt structural + AC |
| --- | --- | --- | --- |
| Python | 4/4 | 7 (4 pass + 3 FP probe) | `py-protocol-fm` (`Protocol` nominal cho Factory), `py-protocol-strategy-nominal`, `py-protocol-adapter`, `py-duck-base-prototype` (base duck-typed thuần, bỏ hẳn `ABC`/`@abstractmethod`/`NotImplementedError`) |
| JavaScript | 4/4 | 5 (4 pass + 1 FP probe) | `js-private-field-decorator` (`#wrapped` khai báo trường private thật), `js-renamed-private-fields-prototype` (đổi tên `_envBag`/`_volsList`/`_label`), `js-closure-products-fm` (factory function trả closure object), `js-structured-clone-prototype` (`structuredClone` trong `clone()`) |
| Java | 3/3 | 3 (3 pass, 0 FP probe) | `java-functional-interface-strategy` (`@FunctionalInterface` + `Objects.requireNonNull`), `java-default-method-interface-adapter` (default method), `java-abstract-class-transport-run` (`purpose: 'run'`) |
| C++ | 2/2 | 2 (2 pass, 0 FP probe) | `cpp-struct-pure-virtual-strategy` (`struct` pure virtual + đổi tên field `policy_`), `cpp-struct-pure-virtual-fm` |

Với 12 biến thể `submit`, cả `phaseA`, `phaseB`, `phaseC` đều `passed = true`. Với `java-abstract-class-transport-run` (`purpose: 'run'`), `phaseA` và `phaseB` `passed = true` và không có `phaseC`.

### 2.5. Bốn false positive idiomatic được xác nhận — giữ nguyên oracle và pin test hồi quy

Nguyên tắc "Khi không đạt" của Phase 65 được tuân thủ: ca đúng bị loại được giữ lại làm **regression test mang tên tường minh `REGRESSION_KNOWN_FALSE_POSITIVE_...`** **trước** mọi sửa đổi analyzer, và **không sửa oracle/analyzer tự động**.

Mỗi FP probe được chứng minh bằng 3 bằng chứng đồng thờI:
1. `analyzeDesignPatternStructure` hiện tại trả `passed = false` với `reasonCode` ghi nhận ở bảng dưới (kiểm lại cả bằng lờI gọi analyzer trực tiếp mới trong test).
2. `createPatternExecutor` trả `WA` với đúng `reasonCode` đó và `phaseA/B/C.reasonCode = 'SKIPPED_STRUCTURAL_FAIL'` (chặn tĩnh trước khi biên dịch).
3. **Chính source đó** chạy harness thật qua `createLocalPatternPort` trực tiếp (bypass bộ lọc tĩnh để đo hành vi trên trình thông dịch thật, ghi rõ nhãn `createLocalPatternPort (bypasses static structural gate...)`) đạt **behavioral AC**: `phaseA.passed && phaseB.passed && phaseC.passed` đều `true`.

| Tên test regression (cũng là `id` trong report) | Bài / runtime | Mẫu idiomatic | Rule code chặn (`reasonCode`) | Behavioral AC qua cổng trực tiếp (số check pass/total A · B · C) |
| --- | --- | --- | --- | --- |
| `REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_PRODUCTS_FM` | `01-factory-method-logistics` / `python` | `Transport` là class thường (`pass`, không `ABC`), 3 product không ghi `(Transport)`; `LogisticsCreator` vẫn `ABC` | `MISSING_REQUIRED_DECLARATION` (`minInterfaces` chỉ đếm `isAbstractLike` hoặc base của subclass nên tìm thấy 1 < 2) | `true` (A 3/3, B 2/2, C 2/2) |
| `REGRESSION_KNOWN_FALSE_POSITIVE_PY_DUCK_STRATEGY_PRODUCTS` | `10-strategy-dynamic-pricing` / `python` | `PricingStrategy` class thường, các strategy cài `calculate` duck-typed không kế thừa `(PricingStrategy)` | `MISSING_REQUIRED_DECLARATION` (`minInterfaces` và `minSubclasses` đếm 0 subclass nominal) | `true` (A 4/4, B 2/2, C 2/2) |
| `REGRESSION_KNOWN_FALSE_POSITIVE_PY_STRUCTURAL_PROTOCOL` | `10-strategy-dynamic-pricing` / `python` | `class PricingStrategy(Protocol)` đúng chuẩn structural subtyping của Python, các strategy cụ thể **không** ghi `(PricingStrategy)` | `MISSING_COMPOSITION_DELEGATION` (`minSubclasses` chỉ đếm `bases.includes('PricingStrategy')`) | `true` (A 4/4, B 2/2, C 2/2) |
| `REGRESSION_KNOWN_FALSE_POSITIVE_JS_CLOSURE_STRATEGY_COMPOSITION` | `10-strategy-dynamic-pricing` / `javascript` | 3 strategy là factory function trả object `{ calculate(...) }` (composition, không `extends PricingStrategy`) | `MISSING_COMPOSITION_DELEGATION` (`minSubclasses` đếm 0 lớp `extends`) | `true` (A 4/4, B 2/2, C 2/2) |

Cơ chế gốc trong `structural-analyzer.ts`: các rule `require_declarations`/`require_delegation` (`minInterfaces`, `minSubclasses`) và rule `abstractOrInterface` phụ thuộc quan hệ kế thừa nominal (`extends`/`implements`/`(Base)`) và tiền tố trang trí `ABC`/`abstract`/`@abstractmethod`. Vì yêu cầu của task này là **không sửa oracle**, các finding được ghi nhận thành `FINDING-65-STRUCTURAL-IDIOMATIC-NOMINAL-INHERITANCE` và 4 regression test `REGRESSION_KNOWN_FALSE_POSITIVE_*` khóa trạng thái hiện tại (nếu sau này owner chủ động sửa `structural-analyzer.ts` hoặc `structuralRules`, test sẽ báo lệch để cập nhật expectation một cách có kiểm soát).

## 3. TC-66 — Hành vi, trạng thái và thứ tự gọi (màn 63–66)

Nguồn: `apps/web/src/domain/pattern-scenarios/behavior-timeline.mjs` (nhãn `model-simulation`), đối chiếu chéo với chạy thật reference JS trên `createPatternExecutor` (`reference-executed`) và đo văn bản driver/harness trong manifest.

### 3.1. Cấu trúc timeline và bảng trạng thái trước–sau

Cả 4 model đều trả `timeline` (mảng sự kiện bất biến `deepFreeze`) và `stateTransitionTable` được sinh **trực tiếp từ dữ liệu `timeline`**, cộng `textTimeline` do `renderTextTimeline(timeline)` render từ dữ liệu (test xác minh `textTimeline === renderTextTimeline(timeline)` và `renderStateTransitionTable(timeline)` deep-equal bảng đã lưu):
- Mỗi sự kiện có `seq` liên tục `1..N`, `owner` (chủ sở hữu/đối tượng thực hiện thay đổi — ngườI học nhìn cột `owner` là chỉ ra được ai sở hữu trạng thái), mô tả hành động, `sideEffect` (tác dụng phụ hoặc `null` khi bị từ chối), `stateBefore` và `stateAfter` đều `Object.isFrozen` (`snapshotsFrozen = true`, `seqContiguous = true`).
- Văn bản timeline render trước, độc lập với mọi sơ đồ đồ họa (sơ đồ đối tượng tương tác trên UI là hạng mục giao diện chưa mở — xem mục 7).
- Số sự kiện: Observer **5** (5 dòng văn bản, 5 dòng bảng), Command **9**, State **8**, Chain **5**.

### 3.2. Bốn bất biến vòng đờI — kết quả đo số lần gọi phía sau

| Mẫu | Tình huống kiểm | Số lần gọi / kết quả đo được | Tác dụng phụ của thao tác bị từ chối | Tất cả bất biến |
| --- | --- | --- | --- | --- |
| Observer | `C` hủy đăng ký **trước** lần phát 1; `A` tự hủy **trong** lần phát 1; `B` đứng sau `A` | `A.calls = 1`, `B.calls = 2`, `C.calls = 0`; lượt 1 `B` vẫn được gọi 1 lần (`bCallsOnFirstPublish = 1`), lượt 2 `A` gọi thêm 0 lần (`aCallsOnSecondPublish = 0`); unsubscribe lặp lại không đổi trạng thái | Không có lờI gọi dư sau unsubscribe | 100% `true` |
| Command | `undo()` lúc rỗng → chạy lệnh 1 `'A'` → chạy `cmd2` Replace `'B'` → **undo một lần** → chạy `cmd3` Append `'C'` cắt nhánh redo → gọi `redo()` lặp lại → thực hiện lại undo/redo hợp lệ | `initialUndoReturned = false`; sau 1 undo text = `'A'`; sau khi chạy lệnh mới `redo()` trả `false` (`redoReturnedAfterBranchCut = false`) và text vẫn là `'A'` (`stateRightAfterUndoOnce = 'A'`); gọi redo lặp trả `false`; chuỗi cuối khôi phục lại đúng `'AC'`. Đếm lờI gọi thật trên từng command: `cmd1` execute 1; `cmd2` execute 1, undo 1; `cmd3` execute 2, undo 1 | `rejectedRedoSideEffects = 0`, `repeatedEmptyRedoSideEffects = 0` (số lần ghi document thêm từ redo bị từ chối = 0) | 100% `true` |
| State | Thử **5 lần chuyển cấm** trên `PENDING`/`CANCELLED`/`PAID`/`SHIPPED` (kể cả `pay()` trên `CANCELLED`, `ship()` từ `PENDING`, chuyển sau khi đã `SHIPPED`), xen kẽ chuỗi hợp lệ | Mỗi ca cấm `transitionAccepted = false`, `stateBefore === stateAfter`; ví dụ `forbiddenShipOnPending` = `{ transitionAccepted: false, stateBefore: 'PENDING', stateAfter: 'PENDING', sideEffectsEmitted: 0 }`; chuỗi hợp lệ vẫn đi `PENDING → PAID → SHIPPED` | `totalSideEffectsEmittedByForbiddenTransitions = 0` (toàn bộ 6 side effect sự kiện thuộc 5 chuyển hợp lệ: 2 của `oB` đến `CANCELLED` và 4 của `oA`) | 100% `true` |
| Chain | 5 request: `r1` bị `Auth` chặn, `r2` bị `RateLimit` chặn, `r3` bị `RoleGuard` chặn, `r4` qua hết trả `OK`, `r5` lặp lại bị chặn ở `RateLimit` | Tổng lờI gọi mỗi handler `{ AuthMiddleware: 5, RateLimitMiddleware: 4, RoleGuardMiddleware: 2, TerminalOKHandler: 1 }`. Riêng từng request: `r1` `{1,0,0,0}`, `r2` `{1,1,0,0}`, `r3` `{1,1,1,0}`, `r4` `{1,1,1,1}`; với mọi request bị dừng, `downstreamCallsAfterStoppingHandler = 0` | Handler phía sau handler chặn có **0 lần gọi** | 100% `true` |

Với Observer, model chạy thêm phiên bản **buggy** duyệt trực tiếp mảng listener trực tiếp (không snapshot) khi `A` tự hủy: `buggyFirstPublishBCalls = 0` (bỏ sót `B`), trong khi model đúng `correctFirstPublishBCalls = 1`, `demonstratesSnapshotInvariant = true`. Đây là bằng chứng định lượng cho tại sao phải snapshot danh sách trước vòng lặp notify.

### 3.3. Đối chiếu driver/harness thật trong manifest và chạy reference JS

Reference JS chạy thật (`reference-executed` qua local-toolchain-port) cho cả 4 bài `11-observer-market-ticker`, `12-command-transactional-editor`, `13-state-order-lifecycle`, `14-chain-middleware-guard`:
- `purpose: 'submit'`: **4/4 `AC`**, mỗi bài `phaseA.passed`, `phaseB.passed`, `phaseC.passed` đều `true`.
- `purpose: 'run'`: **4/4 `AC`**, mỗi bài có `phaseA.passed` và `phaseB.passed` là `true` và **không có key `phaseC`** (`!Object.hasOwn(phases, 'phaseC')`).
- Tổng **8/8 lượt chạy đạt kỳ vọng**.

Ánh xạ chính xác từng bất biến sang manifest (kiểm chuỗi assertion có mặt thật trong text — `allDriverBAssertionsPresentInManifest = true` cho 4/4, `harnessCAssertionsPresentInManifest = true`):
- **Observer (63)** — nguồn **driver B** của bài 11: lớp `OneShotObserver` tự gọi `this._ticker.unsubscribe(this)` khi được thông báo, sau 2 lần `publish` kiểm `one.hits === 1`, `audit.logs().length === 2` và `audit.logs()[0] === 'AUDIT:ETH=3000'`. Điều này khớp với mô hình `A` tự hủy ở lượt 1 (`A.calls = 1`) và `B` phía sau vẫn nhận đủ 2 lượt (`B.calls = 2`); phần `C` hủy **trước phát** (`C.calls = 0`) do mô hình domain bổ sung để bao phủ trọn vẹn mệnh đề TC-66. Reference manifest dùng snapshot mảng nên chạy driver thật `AC`.
- **Command (64)** — nguồn **driver B** của bài 12: `!hist.undo()` lúc đầu, `AppendCommand('A')`, `ReplaceCommand('B')`, `undo()` về `'A'`, `AppendCommand('C')` ra `'AC'` và `!hist.redo()` sau khi có lệnh mới cắt redo. Model chạy đúng kịch bản này và đếm thêm số lần gọi `execute`/`undo` thật của từng lệnh (`cmd2.executeCalls = 1`, `cmd2.undoCalls = 1`).
- **State (65)** — nguồn **driver B** của bài 13: `!o.ship()` giữ `'PENDING'`, `o.cancel()` sang `'CANCELLED'`, và `!o.pay() && o.stateName() === 'CANCELLED'` giữ nguyên `'CANCELLED'`. Driver B kiểm giá trị trả về và tên trạng thái; model bổ sung bộ đếm tác dụng phụ để chứng minh 0 side effect kèm theo (`transitionAccepted = false`, `sideEffectsEmitted = 0`).
- **Chain (66)** — **phân biệt rõ nguồn B và C, không gán nhầm**: driver B kiểm phụ thuộc thứ tự nối chuỗi (`role` đứng trước `auth` cho `'ERR_FORBIDDEN'`, `auth` đứng trước `role` cho `'ERR_AUTH'`). Assertion đếm lờI gọi downstream cụ thể `assertEq(audit.calls, 0)` khi `Auth` từ chối (và `assertEq(audit.calls, 1)` khi đi qua) nằm trong **`phaseC.harness`** của bài 14, không phải driver B (`harnessCAssertionsPresentInManifest` kiểm riêng trên text harness C). Bất biến dừng chuỗi `calls === 0` ở mọi handler phía sau handler từ chối được model chứng minh trực tiếp qua bộ đếm `perRequestCalls`.

**Khi không đạt của Phase 66:** vì trace bất biến chi tiết là `model-simulation` chứ không phải trace thu thập từ phiên làm bài của học viên thật, tài liệu và report chỉ dùng mô phỏng **có ghi nhãn rõ** và đối chiếu nó với kết quả `reference-executed` công khai.

## 4. TC-67 — Circuit Breaker đồng hồ ảo và tách 5 kết luận (`verdict.mjs`)

Nguồn model: `apps/web/src/domain/pattern-scenarios/circuit-breaker-model.mjs` (`model-simulation`); nguồn chạy judge: `createPatternExecutor` + `createLocalPatternPort` (`reference-executed`).

### 4.1. Trace Circuit Breaker bằng đồng hồ ảo (mã kiểm tra code không dùng `Date.now` hay `setTimeout`)

Kiểm tra trực tiếp mã nguồn sau khi bỏ comment của file model: `usesDateNow = false`, `usesSetTimeout = false`, `usesVirtualAdvance = true` (`VirtualClock.advance(ms)`). Cấu hình minh họa riêng của TC-67: **`failureThreshold = 2`, `cooldownMs = 1000`**.

| Mốc | ThờI điểm đồng hồ ảo | Hành động | Trạng thái trước → sau | `errorKind` / nhãn từ chối | Số lần gọi tới dịch vụ (`serviceCallCount` = `mockService.calls`) |
| --- | --- | --- | --- | --- | --- |
| A (CLOSED) | `t = 0` | Trạng thái ban đầu | `CLOSED → CLOSED` | — | 0 (`failureCount = 0`) |
| A lỗi 1 | `t = 0` | Gọi dịch vụ lỗi 1 | `CLOSED → CLOSED` | `serviceError` (`rejectedByPolicy = false`) | **1** |
| B lỗi 2 → OPEN | `t = 0` | Gọi dịch vụ lỗi 2 chạm ngưỡng 2 | `CLOSED → OPEN` | `serviceError` (`rejectedByPolicy = false`) | **2** (`serviceCallCountAtOpen = 2`) |
| OPEN chặn 1 | `t + 10 ms` | Request tới lúc đang OPEN | `OPEN → OPEN` | `errorKind = 'rejectedByPolicy'`, `rejectedByPolicy = true`, `serviceCalled = false` | **2** (không chạm dịch vụ) |
| OPEN chặn 2 (biên chờ) | `t + 999 ms` (ngay trước hết cooldown) | Request tới lúc còn 1 ms mới hết hạn | `OPEN → OPEN` | `rejectedByPolicy` | **2** (`serviceCallsDuringOpen = 2`, `serviceCallsAddedDuringOpenRejections = 0`) |
| C vào HALF_OPEN | `t + 1000 ms` | Đủ thờI gian chờ, chuyển trạng thái thăm dò | `OPEN → HALF_OPEN` | — | **2** |
| C — 2 request đồng thờI | cùng mốc `t + 1000 ms` (trước khi probe settle qua `executeAsync` + deferred thủ công) | Hai request đồng thờI gọi vào lúc HALF_OPEN | `HALF_OPEN → HALF_OPEN` (trong lúc probe còn in-flight) | Request 1 được chuyển tiếp (`forwarded = 1`); Request 2 bị chặn `rejectedByPolicy = true`, `rejectionDetail = 'halfOpenInFlight'` | **3** — **chỉ tăng thêm đúng +1** (`serviceCallsAddedByTwoSimultaneousHalfOpenRequests = 1`, `serviceCallCountBeforeProbePair = 2`, `serviceCallCountDuringInFlight = 3`) |
| C đóng sau probe thành công | sau khi resolve probe | Lượt thăm dò thành công | `HALF_OPEN → CLOSED` | — | **3** (`serviceCallsAfterProbeSuccess = 3`, `finalFailureCount = 0`, `finalState = 'CLOSED'`) |

Ở mọi dòng `trace`, `row.serviceCallCount === row.mockServiceCalls` (bộ đếm trong breaker và bộ đếm thật của mock upstream khớp tuyệt đối, không thể che giấu lờI gọi lọt qua). Nhánh thăm dò thất bại (`runCircuitBreakerFailedProbeTrace`) cho `failedProbeResult.errorKind = 'serviceError'`, `rejectedByPolicy = false` và mở lại circuit (`reopenedByServiceError = true`) — phân biệt rõ **lỗi dịch vụ** với **từ chối do chính sách**.

**Đối chiếu số liệu bài 67 thật (`15-circuit-breaker-resilience`):**
- Driver A và B của manifest dùng `new CircuitBreaker(up, 2, 1000)` (`failureThreshold = 2`, `cooldownMs = 1000`), nhận `nowMs` truyền tường minh vào `execute(payload, nowMs)`. Riêng **harness C** của manifest dùng `(new FlakyUpstream(), 1, 500)` (**threshold 1, cooldown 500 ms** — khác ngưỡng minh họa của ví dụ TC-67).
- Reference JS của bài 67 chạy `OpenState.execute` theo cơ chế đồng bộ (chuyển sang `HalfOpenState` và gọi probe ngay lập tức khi hết cooldown) và **không có cờ chống chồng lấn `halfOpenInFlight` cho 2 request async đồng thờI**. Vì vậy mệnh đề "2 yêu cầu cùng lúc khi thăm dò chỉ 1 được chuyển tiếp" được chứng minh trên **model TC-67 có reservation đồng bộ `halfOpenInFlight`** (`model-simulation`), không quy cho reference manifest.
- Chính reference JS bài 67 chạy thật qua executor: `purpose: 'run'` → **`AC`** (`phaseA` 4/4, `phaseB` 4/4 đều pass, không có `phaseC`, không có `behavioralSummary.extensionPointsVerified`); `purpose: 'submit'` → **`AC`** (`phaseC` pass, `extensionPointsVerified = true`).

### 4.2. Năm kết luận qua chạy thật, policy thuần và `renderPatternVerdict` thật

Thứ tự 5 kết luận kiểm tra (`FIVE_PATTERN_CONCLUSIONS`): `['CE', 'Structural Fail', 'Phase A', 'Phase B', 'Phase C OCP']`.

Bảng dưới đây ghi **sự thật quan sát được** từ 2 nguồn song song:
- Cột **Policy (`projectPatternVerdict`)**: module thuần mới `apps/web/src/domain/pattern-scenarios/verdict-projection.mjs`, dùng nhãn `Đạt` / `Chưa đạt` / `Chưa chạy` và kèm cờ trung thực `harnessExecuted` (cho biết harness thật có đã chạy pha đó hay chưa — tránh nói dối rằng "chưa chạy" khi harness đã chạy độc lập).
- Cột **`verdict.mjs` thật**: DOM giả tối thiểu (chỉ sống trong lờI gọi render rồi khôi phục `globalThis.document` trong `finally`) gọi `renderPatternVerdict` thật từ `apps/web/src/components/pattern-studio/verdict.mjs`. Thẻ pha được nhận diện qua `data-phase` với class `cn-ps-phase-card pass` hoặc `cn-ps-phase-card fail`, badge chữ `PASS` hoặc `FAIL`.

| # | Kết luận & nguồn chạy thật | Kết quả executor đo được (`verdict` / `reasonCode` / các pha) | Nhãn policy (`projectPatternVerdict`) | Thẻ pha thực tế do `renderPatternVerdict` render | Khớp kỳ vọng plan? |
| --- | --- | --- | --- | --- | --- |
| 1 | **CE** (`ce-real-syntax-error`: reference JS bài 01 nối thêm `\nfunction __tc67BrokenCe( {\n`) | `CE` / `COMPILE_ERROR`; `designPatternPreview` **không có key `phases`** (`hasPhasesKey = false`) | A/B/C = `Chưa chạy` (`neverAssignsBehavioralFailToABC = true`) | **0 thẻ pha** (`phaseCards.length === 0`), `rendered = true` — **không gán FAIL hành vi** cho A/B/C, nhưng **cũng không render chữ `Chưa chạy`** | **Một phần**: đúng là không gán fail A/B/C; thiếu nhãn chữ `Chưa chạy` trên UI thật |
| 2 | **Structural Fail** (`structural-fail-mutant`: mutant JS #1 của bài 67) | `WA` / `MISSING_REQUIRED_DECLARATION`; `executor.ts` đưa cả A/B/C vào `preview.phases` với `passed: false`, `reasonCode: 'SKIPPED_STRUCTURAL_FAIL'` | A/B/C = `Chưa chạy` (cột raw `passed` giữ `false`, `rawPreviewMarksSkippedPhasesPassedFalse = true`) | **3 thẻ `cn-ps-phase-card fail`, badge `FAIL`**; meta mỗi thẻ là `'0/4 · SKIPPED_STRUCTURAL_FAIL'` (và tương tự B, C) | **KHÔNG khớp (`MISMATCH`)**: plan yêu cầu hiện `Chưa chạy`, `verdict.mjs` hiện tại render badge `FAIL` |
| 3a | **Phase A** từ mutant manifest `01` JS #2 (`phase-a-fail-manifest-mutant`) | `WA` / `FUNCTIONAL_PARITY_FAILED`; `phaseA` fail `2/3`, `phaseB` cũng fail `0/2` (`PATTERN_INVARIANT_FAILED`), `phaseC` pass `2/2` | Kết luận `Phase A` | 3 thẻ pha tương ứng kết quả từng pha | Xem 3b để tách đúng A fail mà B/C vẫn đúng |
| 3b | **Phase A-only fail** cô lập (`phase-a-only-fail-synthetic`: trong `TruckTransport.deliver` bài 01 thêm nhánh `if (weightKg === 10) return "ROAD:999";` — không thuộc `forbid_type_dispatch.targets` `["LogisticsCreator"]`) | `WA` / `FUNCTIONAL_PARITY_FAILED`; **`phaseA` fail `2/3` trong khi `phaseB` pass `2/2` và `phaseC` pass `2/2`** | `phaseA` = `Chưa đạt`, **`phaseB` = `Chưa chạy`, `phaseC` = `Chưa chạy`** (không bao giờ gán `Đạt` khi pha trước fail), kèm `harnessExecuted: true` trung thực cho B/C | **`['FAIL', 'PASS', 'PASS']`** trên bài nộp `WA` | **KHÔNG khớp (`MISMATCH`)** trên UI thật: harness đã chạy B và C nên `verdict.mjs` render C `PASS` màu xanh |
| 4 | **Phase B fail** (`phase-b-fail-mutant-submit`: mutant JS #2 bài 67, `purpose: 'submit'`) | `WA` / `PATTERN_INVARIANT_FAILED`; **`phaseA` pass `6/6`, `phaseB` fail `4/5`, `phaseC` pass `5/5`** | `phaseA` = `Đạt`, `phaseB` = `Chưa đạt`, `phaseC` = `Chưa chạy` (`harnessExecuted: true`) | **`['PASS', 'FAIL', 'PASS']`** | **Khớp A/B, KHÔNG khớp phần "C Chưa chạy" trên UI thật** vì harness đã chạy C |
| 4b | Cùng source 4 nhưng `purpose: 'run'` (`phase-b-fail-mutant-run`) | `WA` / `PATTERN_INVARIANT_FAILED`; `phaseA` pass, `phaseB` fail, **không có `phaseC`** | `phaseC.visible = false`, `label = null` | Chỉ 2 thẻ `['phaseA', 'phaseB']` | **Khớp**: `run` không hiện C |
| 5 | **Phase C OCP fail** (`phase-c-fail-submit`: mutant JS #2 bài 14, `purpose: 'submit'`) | `WA` / `OCP_EXTENSION_PROBE_FAILED`; `phaseA` pass, `phaseB` pass, `phaseC` fail `2/4` | `['Đạt', 'Đạt', 'Chưa đạt']`; `exposesSecretProbeSourceOrHarness = false` | `['phaseA:PASS', 'phaseB:PASS', 'phaseC:FAIL']`, thẻ C chỉ có meta **`'2/4 · OCP_EXTENSION_PROBE_FAILED'`** (tổng số + mã lý do, không lộ probe) | **Khớp**: A/B đạt, C chưa đạt, feedback C chỉ summary |
| 5b | Cùng source 5 với `purpose: 'run'` (`phase-c-mutant-as-run`) | **`AC`** (`ALL_PATTERN_CHECKS_PASSED`): A/B pass, không có `phaseC`, không có `extensionPointsVerified` | `phaseC.visible = false`, `label = null`, `neverGuessed = true` | Chỉ `['phaseA', 'phaseB']` trên cả raw executor record lẫn `publicRecord` DTO | **Khớp tuyệt đối**: C chỉ chạy khi `purpose === 'submit'` |

#### Nguyên nhân kỹ thuật của 3 điểm lệch (không che giấu, không tự sửa file ngoài whitelist)

1. **`packages/judge-patterns/src/harness.ts` không short-circuit pha sau khi A hoặc B fail**: driver được sinh ra chạy ba khối Phase A, Phase B và Phase C trong các khối `try` độc lập liên tiếp. Chỉ có `purpose === 'run'` là loại `phaseC` ra khỏi `expectedPhases` và khỏi chương trình harness chạy C. Do đó khi A-only fail hoặc B fail ở chế độ `submit`, harness thật sự chạy C và trả kết quả C thật (`passed: true`), `verdict.mjs` vẽ thẻ `C: PASS`.
2. **`verdict.mjs` duyệt `preview.phases` và vẽ badge nhị phân `PASS`/`FAIL`** cho mọi pha có trong object; file này **không chứa chuỗi `'Chưa chạy'`** và không có nhánh riêng cho `SKIPPED_STRUCTURAL_FAIL` hay cho "bỏ qua do pha trước fail". Trong khi đó `packages/judge-patterns/src/executor.ts` khi chặn tĩnh vẫn điền `phaseA`, `phaseB`, `phaseC` với `passed: false, reasonCode: 'SKIPPED_STRUCTURAL_FAIL'`.
3. Với **CE biên dịch thật**, kết quả compiler có `designPatternPreview.phases` vắng mặt nên `verdict.mjs` không vẽ thẻ pha nào — đúng là **không gán fail hành vi** cho CE, nhưng không xuất hiện nhãn `Chưa chạy`.

Các điểm này được lưu thành 2 finding bắt buộc giữ mở (`FINDING-67-VERDICT-MJS-PHASE-SKIP-LABEL` và `FINDING-67-HARNESS-NO-SHORT-CIRCUIT`); checklist các dòng liên quan đến chữ `Chưa chạy` trên `verdict.mjs` và short-circuit pha sau giữ **mở (`NOT_MET` trên code UI/harness hiện tại)**. Không có file nào trong `verdict.mjs`, `harness.ts`, `executor.ts` bị chỉnh sửa.

#### Bảo mật thông tin pha C và vòng đờI bản ghi (đo thật, toàn bộ đều đạt)

- **Bỏ hoàn toàn pha C khi `run`:**
  - `buildPatternHarness(..., 'run')` có `expectedPhases = ['A', 'B']`; file `driver.cjs` được sinh ra **không chứa** chuỗi marker probe C (`FlakyUpstream`) và **không chứa** text harness C thô, trong khi `submit` (`expectedPhases = ['A', 'B', 'C']`) có chứa (`runDriverFileIncludesCHarnessProbeMarker = false`, `submitDriverFileIncludesCHarnessProbeMarker = true`).
  - Preview `run` của mọi lượt chạy (kể cả mutant fail C khi chạy run vẫn `AC`) không có `phaseC` và không có `behavioralSummary.extensionPointsVerified`.
  - Gọi `domain.sanitizeDesignPatternPreview` với preview cố ý nhét `phaseC` và `purpose = 'run'` **ném lỗi `HIDDEN_DATA_FORBIDDEN`** (`sanitizeRunWithPhaseCErrorCode === 'HIDDEN_DATA_FORBIDDEN'`).
- **Không rò probe hoặc mã kiểm tra ẩn:** với sentinel trích từ harness C (cả dạng raw và dạng escape JSON), số sentinel rò ra trong kết quả executor, DTO `publicRecord` owner khi `finished`, `publicDesignPatternSpec` và `publicProblem` đều là **0** trên mọi lượt chạy (`runExecutorResultLeaks = 0`, `finishedOwnerDtoLeaks = 0`, `publicSpecLeaks = 0`, `publicProblemLeaks = 0`). `publicDesignPatternSpec` ở `phaseC` chỉ lộ đúng 3 key công khai `['description', 'title', 'totalCount']` (không có `harness` hay `source`). Khi `submit` thất bại C, preview chỉ chứa các key summary cho phép `passed`, `passedCount`, `totalCount`, `reasonCode`.
- **Record đang chạy (`lifecycle: 'running'`) và DTO danh sách:** `domain.publicRecord(..., true)` khi `lifecycle` chưa `finished` trả `verdict: null` và **không gắn `designPatternPreview`** → gọi `renderPatternVerdict` thật trả `false` và container **0 node con**. DTO danh sách `publicRecord(record, false)` cũng không gắn `designPatternPreview` nên `renderPatternVerdict` cũng trả `false`. Policy thuần cho trạng thái `running` gắn nhãn `Đang chạy` và A/B/C đều `Chưa chạy`, không đoán `Đạt`/`Chưa đạt` kể cả khi đối tượng đầu vào có `verdict: 'AC'`.

### 4.3. Ranh giới bảo mật nonce 128-bit (`JUDGE-003`)

Đo trên `buildPatternHarness` thật: `plan.nonce` khớp `/^[0-9a-f]{32}$/` — **32 ký tự hex = 128 bit**, sinh từ `randomBytes(16)` trong `packages/judge-patterns/src/harness.ts`.

- **Tác dụng thật:** nonce định danh tiền tố dòng JSON `__CN_PAT_<nonce>__` mà `parseHarnessOutput` chấp nhận để tách phản hồi chấm ra khỏi output thông thường của bài làm (toàn vẹn **khung giao thức đọc output** trước log in nhầm).
- **Không phải ranh giới bảo mật chống giả mạo (`JUDGE-003`):** ở JS và Python, harness và mã bài làm chạy **trong cùng một tiến trình / cùng driver nạp module**; mã cố ý gian lận có thể đọc `stdin` lấy nonce, chặn/ghi đè `console.log`/`print`/`process.stdout` hoặc sửa hàm chấm trong cùng isolate. Đối với local port trên Windows, mã chạy trực tiếp không có seccomp/cgroup càng không tạo thành sandbox. Vì vậy nonce 128-bit **không phải sandbox chống giả mạo**, càng không phải bằng chứng go-judge/G6.

## 5. TC-68 — Thực hành tái cấu trúc có kiểm thử (YAGNI, diff và rollback)

Nguồn: `apps/web/src/domain/pattern-scenarios/refactor-practice.mjs`. Mỗi bước là chuỗi mã nguồn JS thật được biên dịch bằng `new Function` thành module chạy được, chạy qua bộ test hành vi gồm cả kiểm tra **giá trị trả về** (`return-value:*`) và **chuỗi tác dụng phụ thông báo** (`notification-log:*`).

### 5.1. Bốn bước tái cấu trúc + bước mở rộng, so phiên bản trước–sau

Số nhánh `else if` dưới đây đếm bằng regex `\belse\s+if\b` trên toàn bộ source của bước (`versionComparison.elseIfBranchCounts`); cờ `legacyElseIfPresent` là kết quả `.includes('else if')` của domain và cờ `legacyWrapperPresent` là `.includes('function legacyQuote')`.

| Bước | Nội dung và cấu trúc quyết định policy | Độ dài source bước (ký tự) | Số nhánh `else if` | Cờ domain quan sát được | Bộ test chạy thật |
| --- | --- | --- | --- | --- | --- |
| Step 0 | Mã `if/else if` ban đầu + characterization tests khóa 3 ca biên | 1360 | **2** | `legacyElseIfPresent = true` | **6/6 pass** (3 `return-value` + 3 `notification-log`) |
| Step 1 | Tách bộ chọn policy dạng bảng/registry một phần nhưng **chưa bỏ nhánh cũ**: `legacyBranchDispatch` giữ `if (coupon === 'FREEZE') ... else if (subtotalCents < 0)` (1 `else if`), nhánh chọn tier còn lại dùng ternary; `callerEntry = 'partial-strategy-with-legacy-fallback'` | 1639 | **1** | `legacyElseIfPresent = true` | **6/6 pass** |
| Step 2 | Đổi caller chính sang strategy registry (`callerEntry = 'strategy-dispatcher-with-compat-wrapper'`). Hàm `legacyQuote` wrapper tương thích gọi `legacyBranchEvaluate` chỉ còn **một `if/else`** cho FREEZE (không còn `else if`, `legacyElseIfPresent = false` nhưng `legacyWrapperPresent = true`) | 1235 | **0** | `legacyWrapperPresent = true`, `legacyElseIfPresent = false` | **6/6 pass** |
| Step 3 | Bỏ hẳn wrapper và nhánh cũ (`legacyWrapperPresent` không còn, `legacyElseIfPresent = false`), dispatcher chỉ gọi `registry.select(ctx)` | 625 | **0** | `legacyElseIfPresent = false` | **6/6 pass** |
| Step 4 | Thêm chính sách `FLASH` mới chỉ qua đăng ký registry | 625 (không đổi 1 byte) | **0** | `legacyElseIfPresent = false` | **10/10 pass** (6 test cũ + 4 test mới của policy `FLASH`) |

Diff từng bước đo bằng LCS thật (`diffLines` trả `addedLines`, `removedLines`, `editHunkCount` và `unifiedDiff`):
- Step 0 → Step 1: `+19 / -22` dòng, 1 hunk.
- Step 1 → Step 2: `+10 / -16` dòng, 2 hunk (đổi caller entry, thêm wrapper tương thích).
- Step 2 → Step 3: `+2 / -11` dòng, 2 hunk (bỏ wrapper/nhánh cũ, đưa caller về `registry.select` duy nhất).

### 5.2. Ba ca biên giữ nguyên cả giá trị trả về lẫn thông báo

| ID ca | Input (`subtotalCents`, `coupon`) | Kết quả `result` không đổi (Step 0 == Step 3 == Step 4) | Mảng `notifications` không đổi (đúng 3 dòng) |
| --- | --- | --- | --- |
| `lower-boundary` (biên dưới) | `5000`, `'NONE'` | `{ subtotalCents: 5000, discountCents: 250, payableCents: 4750, tier: 'SILVER' }` | `['quote:received:5000', 'notify:promo:SILVER:250', 'notify:receipt:4750']` |
| `upper-boundary` (biên trên) | `19999`, `'NONE'` | `{ subtotalCents: 19999, discountCents: 999, payableCents: 19000, tier: 'SILVER' }` | `['quote:received:19999', 'notify:promo:SILVER:999', 'notify:receipt:19000']` |
| `exception-freeze` (ngoại lệ đóng băng) | `25000`, `'FREEZE'` | `{ subtotalCents: 25000, discountCents: 0, payableCents: 25000, tier: 'FROZEN' }` | `['quote:received:25000', 'notify:promo-suppressed:FREEZE', 'notify:receipt:25000']` |

Cả 3 ca có `unchangedReturnAndNotificationsAtStep3 = true` và `unchangedReturnAndNotificationsAtStep4 = true`.

### 5.3. Thêm yêu cầu mới chưa cho trước mà không sửa luồng cũ (`oldFlow` sha256 byte-identical)

- Hash `sha256` tính bằng `node:crypto` của source `oldFlow` ở Step 3 và Step 4 **giống hệt nhau và bằng chuỗi từng byte**:
  `df12545efd0e872e21c826ad150a70be32468a07d2b470065496be9c251aeb25`
- Diff `oldFlow` Step 3 → Step 4: **0 hunk, 0 dòng thêm, 0 dòng xóa** (`oldFlowDiffEmptyHunks = true`, `oldFlowSourceLengthUnchanged = true`).
- Diff module registry Step 3 → Step 4: **chỉ thêm đúng 2 dòng, 0 dòng xóa** (`addedLineCount = 2`, `removedLineCount = 0`), gồm khai báo `flashPolicy` (`coupon === 'FLASH'`, giảm 15% = `Math.floor(subtotal * 15 / 100)`, tier `'FLASH'`, thông báo `'notify:flash:' + d`) và `policies.splice(1, 0, flashPolicy);`.
- Chi phí thay đổi khi có yêu cầu mới ở Step 4: **1 module thay đổi** (`registry`), **0 module** ở `oldFlow`. Đây là yêu cầu thực sự mới với code cũ: chạy thử Step 3 trên input chưa từng thấy `{ subtotalCents: 10000, coupon: 'FLASH' }` thì **không phục vụ được tier `FLASH`** (`step3ServesFlash = false`), trong khi Step 4 trả `{ subtotalCents: 10000, discountCents: 1500, payableCents: 8500, tier: 'FLASH' }`.

### 5.4. Hai negative control bắt buộc làm test lỗi đúng mục tiêu

1. **Cố tình bỏ một lần thông báo** (`missingOneNotification`: loại `outcome.notification` khỏi mảng notifications của mọi policy):
   - `testsFailedAsRequired = true`, `testReport.testsPassed = false`.
   - Rớt **đúng 3 test tác dụng phụ**: `['notification-log:lower-boundary', 'notification-log:upper-boundary', 'notification-log:exception-freeze']`.
   - Trong khi **giá trị trả về vẫn 100% trùng baseline**: `returnValueIdenticalToBaseline = true`, `returnValueChecksPassed = true`. Chứng tỏ bộ test bắt được lỗi tác dụng phụ riêng rẽ, không chỉ nhìn return value.
2. **Sai một giá trị biên** (`wrongOneBoundaryValue`):
   - `testsFailedAsRequired = true`, `testReport.testsPassed = false`.
   - Chỉ rớt đúng 1 test `return-value:lower-boundary`, các test notification vẫn pass (`notificationLogsStillUntouchedByThisVariant = true`).

### 5.5. YAGNI / Anti-Overengineering — tách "chạy đúng" khỏi "điểm sẵn sàng mở rộng"

Yêu cầu thay đổi: thêm mức giảm giá `BRONZE` 2% cho đơn từ `1.000` đến `4.999` xu — hoàn toàn là **thay đổi tham số/bảng dữ liệu**, không thêm thuật toán riêng. Probe chạy thật 7 input `[500, 1000, 2500, 4999, 5000, 19999, 20000]`:
- Cả bảng dữ liệu lẫn hierarchy lớp đều chạy **đúng 100%**: outputs đều là `[0, 20, 50, 99, 250, 999, 2000]` (`runsCorrectly = true`, `hierarchyAlsoRunsCorrectly = true` — tiêu chí "mã chạy đúng" được giữ tách riêng, không dùng nó để thiên vị hierarchy).
- Điểm cấu trúc mở rộng riêng (`extensionStructureScore` thang 10, tính từ số lớp thêm, số module phải sửa và số hunk sửa): **bảng dữ liệu 10/10 vs hierarchy 4/10**.

| Chi phí khi thêm mức `BRONZE` | Thêm lớp mới | Tổng số khai báo class/interface sau thêm | Số module nguồn phải sửa | Số hunk vị trí sửa | Module tra cứu giữ nguyên byte? |
| --- | --- | --- | --- | --- | --- |
| Bảng dữ liệu (giữ thiết kế đơn giản) | **0** | 0 (bảng tra + hàm tra) | **1** (chỉ bảng dữ liệu) | **1** | `true` |
| Hierarchy Strategy | **1** (`BronzePolicy`) | 4 | **2** (module selector và module khai báo lớp) | **2** | Không (`selectorModuleChanged = true`) |

- Quyết định: `keepSimpleDataTable` (`decision`), kèm `reason` và `keepSimpleWhen` rõ ràng ("giữ bảng dữ liệu khi biến thiên chỉ đổi ngưỡng/hệ số, chưa có thuật toán hay vòng đờI trạng thái riêng") và `minimalTableRowDiff` là diff tối thiểu thêm đúng 1 dòng `{ minCents: 1000, rateBps: 200 }`.
- `fewerClassesAndFewerEdits = true`. Đây chính là phản ví dụ YAGNI cho thấy không phải cứ refactor là phải tạo thêm interface/class hierarchy.

### 5.6. Quay về snapshot chạy được gần nhất và thu nhỏ bước sửa

Phiên rollback chạy thật trên 3 sự kiện `sessionTrace`:
1. Commit snapshot pass `step3-last-passing` (bộ test 6/6 pass, `stepGranularity = 4`).
2. Áp dụng bước refactor ứng viên `candidate-drop-notification` (làm rớt 3 test `notification-log:*`).
3. Vì test lỗi, thực hiện `rollback-to-last-passing-snapshot`: khôi phục nguyên byte cả hai file nguồn từ snapshot (`restoredMatchesSnapshot = true`, `restoredSourceMatchesSnapshotByteForByte = true`), biên dịch và chạy lại test thật → **`restoredTestsPassed = true`**, đồng thờI thu nhỏ bước sửa `granularityBefore = 4` → `granularityAfter = 2` (`granularityReduced = true`). Đúng nguyên tắc "Khi không đạt" của Phase 68.

## 6. Các file đã tạo (100% nằm trong whitelist, không file nào tracked bị sửa)

- Domain thuần browser-safe (`apps/web/src/domain/pattern-scenarios/`):
  - `apps/web/src/domain/pattern-scenarios/snapshot-utils.mjs`
  - `apps/web/src/domain/pattern-scenarios/structure-decisions.mjs`
  - `apps/web/src/domain/pattern-scenarios/behavior-timeline.mjs`
  - `apps/web/src/domain/pattern-scenarios/circuit-breaker-model.mjs`
  - `apps/web/src/domain/pattern-scenarios/refactor-practice.mjs`
  - `apps/web/src/domain/pattern-scenarios/verdict-projection.mjs`
  - `apps/web/src/domain/pattern-scenarios/index.mjs`
- Audit Node: `infra/release/pattern-scenarios-audit.mjs` (pure khi import, khôi phục `process.env` và `globalThis.document` trong `finally`).
- Bộ test `node:test`: `tests/infra/pattern-scenarios-tc65-68.test.mjs` (26/26 pass, 0 fail, **0 skipped**, thờI gian chạy ~6 giây — xa ngưỡng 120 giây).
- Tài liệu này: `docs/pattern-scenarios-65-68.md`.
- Biên bản chạy (gitignored, không commit): ghi vào `plans/261226-1624-codenavi-judge-roadmap/reports/phase-65-68-results.json` và `plans/261226-1624-codenavi-judge-roadmap/reports/phase-65-68-report.md` khi thư mục `plans/` tồn tại (tạo bằng `mkdirSync(..., { recursive: true })`); nếu chạy trong cây sạch `git archive HEAD` (không có `plans/`), audit tự ghi fallback sang `os.tmpdir()` dưới tên thư mục `pattern-scenarios-65-68-reports` (cố ý không dùng tiền tố `codenavi-pattern-` để không bị bộ lọc thư mục tạm local port tính nhầm là rác compile) và trả đường dẫn thật trong `reportPaths`. Mọi file report viết UTF-8 LF (không `\r\n`).

## 7. Khuyến nghị tick/mở từng dòng checklist Phase 65–68 (không sửa trực tiếp file checklist)

Ký hiệu:
- **ĐỀ NGHỊ TICK** = bằng chứng chạy thật offline/domain đã chứng minh đủ mệnh đề kỹ thuật của dòng đó trong phạm vi ghi chú.
- **GIỮ MỞ** = còn thiếu bằng chứng ngườI học/human, thiếu sơ đồ UI tương tác, hoặc code thật hiện tại chưa đạt đúng hợp đồng chữ trong plan (ghi rõ `NOT_MET` hay `NOT_RUN`).

### `phase-65-pattern-structure.md`
- Dòng 16 (ma trận 4 mẫu khởi tạo theo đối tượng thay đổi + so 5 mẫu cấu trúc bằng hợp đồng bên gọi): **ĐỀ NGHỊ TICK** (`decisionMatrix` 4 `changeAxis` phân biệt + 5 `callerContract`).
- Dòng 17 (ghép sai họ sản phẩm, sửa bản sao dùng chung trạng thái, đổi thứ tự lớp bọc, đánh dấu tác động đường gọi): **ĐỀ NGHỊ TICK** (3 stress scenario có marker tác động đường gọi và `detected = true`).
- Dòng 18 (mỗi mẫu có yêu cầu thay đổi, phương án khác, lý do loại; hai thiết kế tương đương chấp nhận theo tiêu chí đề): **ĐỀ NGHỊ TICK** cho phạm vi mô hình + chấm thật (9 thẻ đủ trường; 3/3 cặp judge thật + 1 cặp model thuần cùng được chấp nhận). Lưu ý "chi phí phụ thuộc tên" chưa sửa oracle vì giữ nguyên tắc hồi quy trước.
- Dòng 26 (đường gọi client tới đối tượng thật, phân biệt 3 cặp dễ nhầm): **ĐỀ NGHỊ TICK** cho phần dữ liệu `callerPath` (9 mảng bắt đầu từ `Client` tới đối tượng thật) và phản ví dụ phân biệt; **phần "cho vẽ" tương tác trên canvas UI nếu hiểu là UI thật thì để GIỮ MỞ (`NOT_RUN` trên trình duyệt)** vì session này chỉ chạy offline domain + Node audit.
- Dòng 27 (TC-65: `+2` và `×3` trên `4` ra `18` và `14`, sửa bản sao độc lập không đổi bản gốc): **ĐỀ NGHỊ TICK** (18/14 có `callTrace`, clone sâu `originalChanged = false`, shallow `SHARED_STATE_ALIAS`).
- Dòng 28 (bàn giao 9 thẻ quyết định có ràng buộc, lựa chọn dễ nhầm và phản ví dụ): **ĐỀ NGHỊ TICK** (9/9 thẻ đủ trường và 9/9 phản ví dụ chạy khớp expected).

### `phase-66-pattern-behavior.md`
- Dòng 16 (timeline 4 mẫu: hủy đăng ký, undo, chuyển sai, dừng chuỗi khi lỗi): **ĐỀ NGHỊ TICK** (4 timeline `model-simulation` có nhãn, đã đối chiếu reference JS chạy thật).
- Dòng 17 (so trạng thái trước/sau từng sự kiện, thử gọi lặp và điều kiện 0 tác dụng phụ): **ĐỀ NGHỊ TICK** (`stateBefore`/`stateAfter` frozen từng dòng, redo/unsubscribe/redo lặp đã kiểm, forbidden State 0 side effects).
- Dòng 18 (trace khớp hành vi công khai không chỉ tên lớp; **ngườI học** chỉ ra được ai sở hữu trạng thái): **GIỮ MỞ** phần con ngườI (`NOT_RUN` phiên học viên thật — model có sẵn trường `owner` và trace hành vi `reference-executed` đã khớp public driver; nhưng chưa có bằng chứng ngườI học tự giải thích). Nếu chủ trì chỉ chấm khả năng kỹ thuật của artifact thì dòng này có thể tick kèm nhãn `model-simulation`.
- Dòng 26 (gắn số thứ tự sự kiện, chủ thay đổi, tác dụng phụ; hiển thị timeline bằng văn bản trước khi mở sơ đồ đối tượng): **ĐỀ NGHỊ TICK** cho phần dữ liệu/render văn bản từ dữ liệu (`seq`, `owner`, `sideEffect`, `renderTextTimeline`); **GIỮ MỞ** nếu yêu cầu "sơ đồ đối tượng" UI thật trong Pattern Studio (`NOT_RUN` browser UI — không có component sơ đồ trong whitelist).
- Dòng 27 (TC-66: 4 tình huống giữ đúng số lần gọi phía sau): **ĐỀ NGHỊ TICK** (số lần gọi đo được chính xác ở mục 3.2; mapping driver B và harness C ghi rõ nguồn).
- Dòng 28 (bảng state trước–sau và thứ tự tương tác cho 4 mẫu): **ĐỀ NGHỊ TICK** (`stateTransitionTable` 5/9/8/5 dòng sinh từ timeline).

### `phase-67-pattern-extension.md`
- Dòng 16 (đồng hồ mô phỏng ở CLOSED/OPEN/HALF_OPEN, phân biệt lỗi dịch vụ với từ chối chính sách): **ĐỀ NGHỊ TICK** trên phạm vi `model-simulation` đã ghi nhãn (`VirtualClock`, `serviceError` vs `rejectedByPolicy`).
- Dòng 17 (tách kiểm tra cấu trúc, A, B, C; dùng cùng quy tắc công khai cho UI và API): **GIỮ MỞ (`NOT_MET` một phần)** — phần tách 4 lớp kiểm tra và chính sách công khai trong API (`publicDesignPatternSpec`, `publicRecord`) đã chứng minh đạt, nhưng **UI `verdict.mjs` thật chưa dùng cùng nhãn chính sách công khai** với policy thuần cho các trạng thái bỏ qua pha (hiện chỉ hiện `PASS`/`FAIL` theo key có trong `preview.phases`). `verdict.mjs` không được phép sửa trong whitelist nên không thể vá lệch này tại đây.
- Dòng 18 (**Bỏ qua pha sau phải hiện chưa chạy**. Run không lộ nội dung C và Submit không trả chi tiết riêng): **GIỮ MỞ (`NOT_MET` nửa đầu)** — nửa sau đạt 100% trên chạy thật (`run` không lộ C, không lộ probe, `sanitizeDesignPatternPreview` ném `HIDDEN_DATA_FORBIDDEN` nếu gắn C vào run, submit C chỉ trả summary); nửa đầu **chưa đạt trên `verdict.mjs` + `harness.ts` thật** do `harness.ts` chạy B/C độc lập và `verdict.mjs` render `FAIL` cho `SKIPPED_STRUCTURAL_FAIL` và `PASS` cho pha C đã chạy lúc A/B fail. Chỉ policy thuần `verdict-projection.mjs` hiện `Chưa chạy` (kèm `harnessExecuted` trung thực).
- Dòng 26 (ngưỡng minh họa 2 lỗi, mở → chờ → thăm dò 1 lượt → đóng nếu thành công): **ĐỀ NGHỊ TICK** (đã ghi rõ ngưỡng minh họa của model, và đối chiếu khác biệt ngưỡng harness C bài 67 là `1, 500`).
- Dòng 27 (TC-67: sau 2 lỗi lờI gọi khi mở không chạm dịch vụ; 2 yêu cầu cùng lúc khi thăm dò chỉ 1 được chuyển tiếp trong ví dụ): **ĐỀ NGHỊ TICK** trong phạm vi ví dụ mô phỏng `model-simulation` (counter giữ 2, thăm dò chỉ +1); nếu chủ trì yêu cầu tính chất 2 request đồng thờI này phải nằm trong **reference manifest bài 67** thì giữ mở vì reference bài 67 chạy probe đồng bộ, không có `halfOpenInFlight`.
- Dòng 28 (bàn giao trace số lần gọi và trạng thái A, B, C; **không hiển thị kiểm tra riêng của C hoặc gán đạt khi chưa chạy**): **GIỮ MỞ** nếu chấm trên UI `verdict.mjs` thật — `run` không lộ C và policy thuần không gán `Đạt` khi chưa chạy (đạt), nhưng `verdict.mjs` thật vẫn render thẻ `C: PASS` đã chạy trước đó trên bài WA bị fail A/B (mục 4.2, `NOT_MET` cho UI thật). Trong phạm vi chỉ chấm policy thuần + API thì phần này đạt.

### `phase-68-pattern-refactor.md`
- Dòng 16 (đoạn ví dụ nhiều nhánh, khóa test công khai, xác định trục thay đổi, tách từng vai trò): **ĐỀ NGHỊ TICK** (Step 0→1 tách `flash`/`policy` registry, `else if` 2 → 1 → 0).
- Dòng 17 (so trước/sau về phụ thuộc, khả năng thay policy, độ phức tạp và số nơi phải sửa; **thêm yêu cầu mới chưa cho trước**): **ĐỀ NGHỊ TICK** (`versionComparison` đo số nhánh, độ dài, hunk diff từng bước, `callerEntry`, chi phí 1 module / 2 dòng thêm cho policy `FLASH` mà Step 3 chưa biết; probe `step3ServesFlash = false`). Ghi chú: phép so phụ thuộc/độ phức tạp ở đây đo bằng số nhánh `else if`, kích thước source và số hunk/module thay đổi trên model ví dụ, chưa phải phân tích đồ thị phụ thuộc tĩnh AST tổng quát.
- Dòng 18 (hành vi cũ giữ nguyên, thay đổi mới chỉ sửa nơi có trách nhiệm; **ngườI học** nêu được chi phí của cách tách): **GIỮ MỞ** riêng phần con ngườI (`NOT_RUN` — chưa có phiên học viên tự nêu chi phí; phần hành vi cũ giữ nguyên và dữ liệu chi phí lớp/hunk/module thì đã có đầy đủ để ngườI chấm dựa vào).
- Dòng 26 (viết test hành vi, tách điểm biến thiên, đổi caller rồi mới bỏ nhánh cũ; so cả return và tác dụng phụ): **ĐỀ NGHỊ TICK** (thứ tự Step 0–3 đúng từng mốc, test chấm đồng thờI cả hai loại, 2 negative control tách bạch được hai nhóm test).
- Dòng 27 (TC-68: giữ kết quả 3 ca biên, thêm chính sách mới không sửa luồng cũ, bỏ 1 lần thông báo làm test lỗi): **ĐỀ NGHỊ TICK** (3 ca giữ nguyên, `oldFlow` sha256 không đổi, negative control rớt đúng 3 test notification dù return value vẫn pass).
- Dòng 28 (diff tối thiểu, lý do chọn mẫu, chi phí lớp thêm và trường hợp giữ thiết kế đơn giản): **ĐỀ NGHỊ TICK** (unified diff LCS, `yagni.decision = keepSimpleDataTable` + lý do, bảng chi phí lớp 0 vs 1 và hunk 1 vs 2, `keepSimpleWhen`).

### Các điều kiện chung / bối cảnh hệ thống còn mở ngoài 4 checklist chi tiết
- **G6 / go-judge Phase 52** (`npm run test:patterns:live` trên Linux go-judge + Spring): `NOT_RUN` — cổng dùng trong session này là `local-toolchain-port` trên Windows host (`JUDGING-003`), không đủ thẩm quyền để tick mục go-judge/G6.
- **Đánh giá bởi ngườI học / phiên UX học viên thật và sơ đồ UI tương tác (vẽ đường gọi, mở sơ đồ đối tượng):** `NOT_RUN` — không nằm trong whitelist domain/audit/test/doc và không dùng browser automation trong phạm vi này.
- **Vá `verdict.mjs` / `harness.ts` để hiện `Chưa chạy` và short-circuit pha sau:** `NOT_MET` và **cố ý không sửa** vì hai file này nằm ngoài whitelist được phép ghi. Đề xuất follow-up tách ticket riêng cho owner của Pattern Studio + `packages/judge-patterns` (đổi hợp đồng preview pha skipped thành key vắng mặt hoặc trạng thái `skipped` riêng, và/hoặc thêm bước short-circuit thật trong harness kèm regression cho C chỉ chạy `submit`).

## 8. Lệnh chạy lại và kiểm chứng sạch

Chạy trên working tree (cần Node v24 hỗ trợ type-stripping `.ts` và toolchain Python/Java/C++ đã nêu ở mục 1.2):

```sh
node --test tests/infra/pattern-scenarios-tc65-68.test.mjs
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/pattern-scenarios-65-68.md
```

Bộ test tự kiểm thêm: không còn thư mục tạm `codenavi-pattern-*` mới sót lại sau khi executor chạy xong (`listPatternTempDirs()` so với baseline trước khi chạy), không còn tiến trình con `node`/`python`/`java`/`g++`/`program` nào mang đường dẫn `codenavi-pattern-*` (kiểm qua PowerShell CIM read-only), SHA-256 của các file protected (`structural-analyzer.ts`, `harness.ts`, `executor.ts`, `verdict.mjs`, audit/test TC-69) không đổi, và tổng thờI gian audit + assertion `< 120000` ms.

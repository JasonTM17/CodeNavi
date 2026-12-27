# TC-69 — Duyệt 15 màn Design Patterns (15 × 4 ngôn ngữ) và đối chiếu TC-64

Ngày chạy: 2026-12-28. Tất cả số liệu trong tài liệu này lấy từ một lượt chạy thật của `infra/release/pattern-curriculum-audit.mjs` thông qua bộ test `tests/infra/pattern-curriculum-tc69.test.mjs` (không mock executor, không skip runtime nào).

## 1. Môi trường, toolchain và ranh giới an toàn (`JUDGING-003`)

| Thành phần | Đường dẫn thật | Phiên bản đo bằng lệnh thật | Kết quả probe |
| --- | --- | --- | --- |
| Node.js | `process.execPath` (`C:\Program Files\nodejs\node.exe`) | v24.12.0 (chạy `.ts` trực tiếp bằng type-stripping) | exit 0 |
| C++ (`cpp`) | `C:\msys64\mingw64\bin\g++.exe` (qua `CODENAVI_CPP_BIN`, thêm `C:\msys64\mingw64\bin` vào đầu `PATH`) | g++ 13.1.0 (Rev6, MSYS2 MinGW64), `-std=c++17 -O2` | exit 0 |
| Java compiler (`java`) | `C:\Program Files\Zulu\zulu-25\bin\javac.exe` (`CODENAVI_JAVAC_BIN`) | javac 25.0.2 | exit 0 |
| Java runtime (`java`) | `C:\Program Files\Zulu\zulu-25\bin\java.exe` (`CODENAVI_JAVA_BIN`, đặt kèm `JAVA_HOME` trỏ tới `C:\Program Files\Zulu\zulu-25`) | openjdk 25.0.2 (Zulu25.32+21-CA LTS) | exit 0 |
| Python (`python`) | `C:\Python314\python.exe` (`CODENAVI_PYTHON_BIN`) | Python 3.14.2 | exit 0 |

Lý do đặt rõ `CODENAVI_JAVAC_BIN` và `CODENAVI_JAVA_BIN` cùng trỏ vào Zulu 25: `javapath` mặc định của Oracle trên máy trỏ tới Java 26.0.1 (`javac 26.0.1` / `java 26.0.1`), trong khi `local-port.ts` chạy JVM bằng `-cp <dir> Driver` sau khi `javac` sinh bytecode; cặp cùng Zulu 25 đảm bảo bytecode và JVM khớp tuyệt đối. Cổng local cũng đọc các biến này tại `packages/judge-patterns/src/local-port.ts`.

**Cảnh báo bảo mật `JUDGING-003` (bắt buộc ghi nhận):**
- `createLocalPatternPort` trong `packages/judge-patterns/src/local-port.ts` khai báo `capabilities` đều `true` (`compileIsolation`, `runIsolation`, `cancellationSafe`, `completeLimits`), nhưng thực chất hàm `execChild` trong file này gọi `spawn` trực tiếp trên máy chủ Windows hiện tại: không seccomp, không cgroup, không namespace, không chroot/jail.
- Đây là cổng biên dịch/chạy cục bộ phục vụ **chứng nhận offline bộ corpus do chính repo sở hữu** (`problem.json` đã kiểm `validateManifest` của domain và các biến thể tổng hợp hữu hạn được sinh từ reference của repo, tuân thủ `limits` thời gian/bộ nhớ, không vòng lặp vô hạn). **Không phải ranh giới sandbox bảo mật cho mã không tin cậy.**
- Kết quả ở đây **không phải bằng chứng 52 / G6** (`npm run test:patterns:live` trên go-judge Linux + Spring), không dùng thay chứng nhận G6. Cổng chấm pattern ở production (`packages/judge-patterns/src/executor.ts`) vẫn yêu cầu `allowLocalCert` hoặc `CODENAVI_LOCAL_PATTERN_CERT=1` mới chọn local port; bộ test đặt biến này một cách tường minh và hàm audit khôi phục `process.env` trong `finally` sau khi mọi tiến trình con đã kết thúc.
- Nonce 128-bit trong `packages/judge-patterns/src/harness.ts` chỉ bảo đảm giao thức đọc output của harness, không chống giả mạo từ code độc hại.

## 2. Kết quả chấm thật 15 màn × 4 ngôn ngữ

### 2.1. Tổng hợp con số thật

- **Reference submit: 60/60 `AC`** (`ALL_PATTERN_CHECKS_PASSED`), cả 60 đều có `designPatternPreview.phases.phaseA.passed === true`, `phaseB.passed === true` và `phaseC.passed === true`.
- **Reference run: 60/60 `AC`**, cả 60 đều có `Object.hasOwn(phases, 'phaseC') === false` và không có `behavioralSummary.extensionPointsVerified` (phản hồi đúng pha, không lộ kết quả probe ẩn C).
- **Tổng mutant trong `problem.json`: 120 mutant, 120 `WA` (100%), 0 `CE`, 0 verdict khác.**
  - **67/120 mutant bị `structuralRules` chặn ngay từ `analyzeDesignPatternStructure` TRƯỚC khi biên dịch** (`executor.ts` trả `verdict: 'WA'`, `phaseA.reasonCode = 'SKIPPED_STRUCTURAL_FAIL'`, bỏ qua cả A/B/C). Vì vậy câu nhận xét "WA nghĩa là biên dịch đã qua rồi mới sai hành vi" **chỉ đúng cho 53/120 mutant hành vi**, còn 67 mutant kia bị chặn tĩnh và không tới g++ / javac / python / node.
  - **53/120 mutant qua structural rules, biên dịch thành công và sai hành vi thật**: Phase A thất bại 28 (`FUNCTIONAL_PARITY_FAILED`), Phase B thất bại 21 (`PATTERN_INVARIANT_FAILED`), Phase C OCP thất bại 4 (`OCP_EXTENSION_PROBE_FAILED`).
  - **Mỗi bài có ít nhất 1 ví dụ dùng mẫu sai dù vẫn biên dịch: 15/15 bài đạt** (mọi bài đều có ≥1 mutant `WA` thuộc nhóm hành vi sau biên dịch). Tuy nhiên, nếu xét từng ô (bài × runtime) chỉ từ 2 mutant có sẵn của manifest thì có **52/60 ô** có mutant hành vi sau biên dịch; 8 ô còn lại thuộc 4 bài có cả 2 mutant gốc bị chặn structural: `02-abstract-factory-cloud-kit` (thiếu ở python, java), `08-composite-org-permissions` (thiếu ở cpp, java), `12-command-transactional-editor` (thiếu ở cpp, java), `13-state-order-lifecycle` (thiếu ở cpp, java). Bộ 60 biến thể sai delegation tổng hợp bổ sung ở mục 5 bù đủ cho cả 8 ô này (60/60 WA hành vi sau biên dịch).

Bảng phân bố `reasonCode` của toàn bộ 120 mutant:

| `reasonCode` | Số lượng | Loại | Có chạy compiler không |
| --- | --- | --- | --- |
| `ANTI_PATTERN_TYPE_SWITCH_DETECTED` | 21 | Structural rule (`forbid_type_dispatch`) | Không |
| `BROKEN_ENCAPSULATION` | 21 | Structural rule (`require_encapsulation`) | Không |
| `MISSING_REQUIRED_DECLARATION` | 16 | Structural rule (`require_declarations`) | Không |
| `TIGHT_CONCRETE_COUPLING` | 8 | Structural rule (`forbid_concrete_coupling`) | Không |
| `MISSING_COMPOSITION_DELEGATION` | 1 | Structural rule (`require_delegation`) | Không |
| `FUNCTIONAL_PARITY_FAILED` | 28 | Sai hành vi Phase A (biên dịch qua) | Có |
| `PATTERN_INVARIANT_FAILED` | 21 | Sai bất biến vòng đời Phase B (biên dịch qua) | Có |
| `OCP_EXTENSION_PROBE_FAILED` | 4 | Sai probe mở rộng Phase C (biên dịch qua) | Có |
| **Tổng** | **120** | **120 WA, 0 CE** | **53 có, 67 không** |

Khi nhiều pha cùng sai, `executor.ts` chọn `reasonCode` theo thứ tự ưu tiên Phase A → Phase B → Phase C; bảng chi tiết dưới đây dùng `phaseA`/`phaseB`/`phaseC` preview thật để phân biệt pha thất bại thật.

### 2.2. Bảng 15 màn × 4 runtime (mỗi ô: Submit / Run / 2 mutant)

Cột cuối là tổng số check kỳ vọng của Phase A / Phase B / Phase C (`totalCount` trong manifest, không gồm số structural checks). Ở mọi ô: Run AC chỉ gồm Phase A + B (không có C); Submit AC gồm đủ A + B + C.

| problemId | slug | Pattern (family) | World (levelId, boss) | C++ (`cpp`) | Python (`python`) | Java (`java`) | JS (`javascript`) | Số check A/B/C |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 53 | 01-factory-method-logistics | Factory Method (creational) | patterns-creational (lv 53) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 3/2/2 |
| 54 | 02-abstract-factory-cloud-kit | Abstract Factory (creational) | patterns-creational (lv 54) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/2/2 |
| 55 | 03-builder-query-pipeline | Builder (creational) | patterns-creational (lv 55) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/2/2 |
| 56 | 04-prototype-sandbox-snapshot | Prototype (creational) | patterns-creational (lv 56, boss) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/2/2 |
| 57 | 05-adapter-legacy-ledger | Adapter (structural) | patterns-structural (lv 57) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/2/2 |
| 58 | 06-decorator-telemetry-stream | Decorator (structural) | patterns-structural (lv 58) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/2/2 |
| 59 | 07-proxy-lazy-vault | Proxy (structural) | patterns-structural (lv 59) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 3/3/2 |
| 60 | 08-composite-org-permissions | Composite (structural) | patterns-structural (lv 60) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 3/3/2 |
| 61 | 09-facade-checkout-orchestrator | Facade (structural) | patterns-structural (lv 61, boss) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/3/2 |
| 62 | 10-strategy-dynamic-pricing | Strategy (behavioral) | patterns-behavioral (lv 62) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 4/2/2 |
| 63 | 11-observer-market-ticker | Observer (behavioral) | patterns-behavioral (lv 63) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 2/3/2 |
| 64 | 12-command-transactional-editor | Command (behavioral) | patterns-behavioral (lv 64) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 4/4/3 |
| 65 | 13-state-order-lifecycle | State (behavioral) | patterns-behavioral (lv 65) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 4/4/3 |
| 66 | 14-chain-middleware-guard | Chain of Responsibility (behavioral) | patterns-behavioral (lv 66, boss) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 4/2/3 |
| 67 | 15-circuit-breaker-resilience | Circuit Breaker (State) (resilience) | patterns-resilience (lv 67, boss) | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | Sub AC / Run AC / M WA,WA | 4/4/3 |

### 2.3. Chi tiết verdict, `reasonCode` rút gọn và loại từng mutant

Chú thích: `(struct)` = bị structural rule chặn trước biên dịch (`SKIPPED_STRUCTURAL_FAIL`), `(hành vi A/B/C)` = đã biên dịch và chạy harness rồi thất bại ở pha đó. `TYPE_DISPATCH`=`ANTI_PATTERN_TYPE_SWITCH_DETECTED`, `ENCAPS`=`BROKEN_ENCAPSULATION`, `DECL_MISSING`=`MISSING_REQUIRED_DECLARATION`, `COUPLING`=`TIGHT_CONCRETE_COUPLING`, `NO_DELEG`=`MISSING_COMPOSITION_DELEGATION`, `A_PARITY`=`FUNCTIONAL_PARITY_FAILED`, `B_INVARIANT`=`PATTERN_INVARIANT_FAILED`, `C_OCP`=`OCP_EXTENSION_PROBE_FAILED`.

| slug | C++ mutant #1 / #2 | Python mutant #1 / #2 | Java mutant #1 / #2 | JS mutant #1 / #2 |
| --- | --- | --- | --- | --- |
| 01-factory-method-logistics | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) |
| 02-abstract-factory-cloud-kit | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA NO_DELEG (struct) | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) |
| 03-builder-query-pipeline | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) |
| 04-prototype-sandbox-snapshot | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) |
| 05-adapter-legacy-ledger | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) |
| 06-decorator-telemetry-stream | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) |
| 07-proxy-lazy-vault | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 08-composite-org-permissions | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA ENCAPS (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA ENCAPS (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 09-facade-checkout-orchestrator | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA COUPLING (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 10-strategy-dynamic-pricing | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA TYPE_DISPATCH (struct)<br>2:WA A_PARITY (hành vi A) |
| 11-observer-market-ticker | 1:WA ENCAPS (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA ENCAPS (struct)<br>2:WA A_PARITY (hành vi A) | 1:WA A_PARITY (hành vi A)<br>2:WA B_INVARIANT (hành vi B) | 1:WA ENCAPS (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 12-command-transactional-editor | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 13-state-order-lifecycle | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA DECL_MISSING (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA DECL_MISSING (struct)<br>2:WA DECL_MISSING (struct) | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) |
| 14-chain-middleware-guard | 1:WA ENCAPS (struct)<br>2:WA C_OCP (hành vi C) | 1:WA ENCAPS (struct)<br>2:WA C_OCP (hành vi C) | 1:WA ENCAPS (struct)<br>2:WA C_OCP (hành vi C) | 1:WA ENCAPS (struct)<br>2:WA C_OCP (hành vi C) |
| 15-circuit-breaker-resilience | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA TYPE_DISPATCH (struct)<br>2:WA B_INVARIANT (hành vi B) | 1:WA DECL_MISSING (struct)<br>2:WA B_INVARIANT (hành vi B) |

Log đầy đủ 60 tổ hợp reference submit/run, 120 mutant (kèm `structuralChecks` và các `ruleId` thất bại), 15 hồ sơ màn và toàn bộ ca biến thể được ghi trong các file gitignored (chỉ nhắc đường dẫn dạng văn bản, không tạo link Markdown):

```text
plans/261226-1624-codenavi-judge-roadmap/reports/phase-69-tc69-results.json
plans/261226-1624-codenavi-judge-roadmap/reports/phase-69-report.md
infra/release/pattern-transfer-scenarios-v1.json
```

## 3. Quyền xem phản hồi trước–sau Submit, sentinel ẩn và mức gợi ý

### 3.1. Public spec và sentinel của harness ẩn (0 rò trên cả 15 bài × 4 runtime)

Gọi hàm domain thật `publicDesignPatternSpec(manifest.designPattern)` từ `apps/api/src/domain/validation.cjs` (triển khai tại `apps/api/src/domain/validation/projection.cjs`) trên cả 15 bài:

- `Object.hasOwn(pub.phases.phaseC, 'harness') === false` trên **15/15** bài.
- `Object.hasOwn(pub.phases.phaseC, 'source') === false` (và không có `code`) trên **15/15** bài.
- `Object.hasOwn(pub, 'ocpProbeHarnesses') === false` và không có `probeHarness` / `hiddenProbes` / `testVectors` trên **15/15** bài.
- `pub.phases.phaseC` vẫn tồn tại với đúng 3 trường `['description', 'title', 'totalCount']`. Lưu ý trung thực: tiêu đề/mô tả công khai của Phase C (`title`/`description`) có nhắc tên lớp probe khái niệm như `FlashSaleStrategy` (một dòng metadata mô tả mục tiêu OCP do manifest khai báo sẵn cho public), nhưng **toàn bộ mã nguồn harness, `decl` lớp probe, lệnh `assertEq` và đầu vào/giá trị mong đợi của probe đều không nằm trong public spec**. Phase A/B giữ `driver` public theo thiết kế của `projection.cjs`.

**Cách lấy và so sentinel (ghi rõ theo brief):**
1. Với mỗi `phaseC.harness[runtime]` (cộng thêm `decl` nếu là dạng `{decl, body}`), lấy các dòng code đã trim dài **≥ 40 ký tự**, bổ sung các cửa sổ **48 ký tự** (bước trượt 24 ký tự, cộng cửa sổ 48 ký tự cuối) từ chuỗi harness đã chuẩn hóa khoảng trắng thành một khoảng trắng.
2. Loại khỏi danh sách sentinel những đoạn trùng với code **đã công khai** trong `phaseA.driver`/`phaseB.driver` của chính bài đó (ví dụ dòng khởi tạo `CartPricer` giống hệt nhau giữa driver A và probe C là code public, không phải bí mật). Kết quả sau lọc còn **1 đến nhiều chục đoạn đặc trưng riêng của harness ẩn cho mỗi runtime** (mỗi runtime đều có `hiddenSentinelCount >= 1`; tổng **1.453 sentinel** được kiểm).
3. Với mỗi đoạn sentinel `f`, kiểm cả hai dạng: `s.includes(f)` trên mọi chuỗi lá thu được bằng duyệt đệ quy object, và `JSON.stringify(target).includes(f)` hoặc chứa chuỗi `JSON.stringify(f).slice(1, -1)` (bản đã escape `\n`, `\"`) — tránh bỏ sót do escape newline khi serialize JSON.
4. Đối tượng bị quét: `publicDesignPatternSpec` (trước submit), `publicProblem` (kèm statement/samples/starterCode/editorial/designPattern public), và `designPatternPreview` thật thu được từ `execute` `purpose: 'run'` trên cả 60 tổ hợp.

Kết quả thật: **0 / 1.453 lần rò sentinel** vào public spec, 0 vào `publicProblem`, 0 vào run preview. Ngoài ra 60/60 run preview thật không có `phaseC` và không có `extensionPointsVerified`, còn preview thật của `submit` (gồm `phases.phaseC` chỉ chứa `passed`/`passedCount`/`totalCount`/`reasonCode` do `sanitizeDesignPatternPreview` trong `packages/contracts/index.cjs` chặn key lạ) cũng không chứa mã nguồn harness ẩn.

### 3.2. Phân phối preview qua `publicRecord` và `sanitizeDesignPatternPreview` (quyền xem phản hồi theo vòng đời)

Test gọi `domain.publicRecord(record, includeSource)` (`apps/api/src/domain/validation/projection.cjs`) với record thật của 60 tổ hợp ở các mốc vòng đời, và gọi `domain.sanitizeDesignPatternPreview`:

| Trạng thái record | `includeSource` | Kết quả đo được trên 60/60 tổ hợp |
| --- | --- | --- |
| `purpose: 'submit'`, `lifecycle: 'running'` (chưa chấm xong, trước khi có kết quả Submit) | `true` | `verdict === null`, `reasonCode === null`, **không có key `designPatternPreview`** |
| `purpose: 'run'`, `lifecycle: 'finished'` (`verdict: 'AC'`) — như list/history không quyền đọc source | `false` | Không có `designPatternPreview`; có `runKind: 'samples'`, `verdict: 'AC'`, `reasonCode`, `timeMs`, `memoryKiB` |
| `purpose: 'run'`, `lifecycle: 'finished'` — chủ sở hữu (`includeSource: true`) | `true` | Có `designPatternPreview` sau khi qua `sanitizeDesignPatternPreview(preview, 'run')`: **không `phaseC`**, không `extensionPointsVerified`; DTO không có `stars` (vì `projection.cjs` chỉ gắn `stars` khi `purpose === 'submit'` và `verdict === 'AC'`) |
| `purpose: 'submit'`, `lifecycle: 'finished'` (`verdict: 'AC'`) — chủ sở hữu | `true` | Có `designPatternPreview` với đủ `phaseA`/`phaseB`/`phaseC`, có `extensionPointsVerified: true` và `stars` (giá trị trong input là 3) |
| Truyền thử preview chứa `phases.phaseC` vào `sanitizeDesignPatternPreview(..., 'run')` | — | Ném `ContractError` với `code === 'HIDDEN_DATA_FORBIDDEN'` trên **60/60** lần gọi |

Kết luận: quyền xem phản hồi được kiểm soát nhất quán ở hai lớp — lớp projection DTO (`publicRecord` quyết định có đính kèm `designPatternPreview` hay không và chỉ gắn `stars` cho submit AC) và lớp sanitizer hợp đồng (`sanitizeDesignPatternPreview` từ chối cứng `phaseC` khi `purpose === 'run'` thay vì âm thầm trả pha ẩn). Tuy nhiên, người gọi nội bộ executor trực tiếp không qua DTO sẽ nhận được `designPatternPreview` ngay trong object trả về của `execute` (ở đây run preview đã tự sạch C ngay từ executor, submit preview thì chứa phase C — đây là dữ liệu executor cấp cho judge/service, không phải HTTP DTO của người học trước khi nộp).

### 3.3. Cấu trúc mức gợi ý và ranh giới editorial thực tế của domain

Đọc code và gọi hàm thật cho kết quả **khác kỳ vọng đoán mò "mỗi bài có mảng `hints` chữ"**, cần ghi nhận chính xác:

1. **`problem.json` của cả 15 bài không có key `hints`** (`manifestHasHintsKeyCount = 0/15`). Bộ key thật của `problem.json` là: `contractVersion`, `designPattern`, `difficulty`, `editorial`, `limits`, `mode`, `mutantSolutions`, `provenance`, `referenceSolutions`, `runtimes`, `samples`, `starterCode`, `statement`, `tags`, `testcases`, `title`. Hàm `validateDesignPatternSpec` trong `apps/api/src/domain/validation/manifest.cjs` cũng chỉ cho phép `designPattern` có các key: `version`, `patternId`, `patternName`, `patternFamily`, `antiPattern`, `umlGraph`, `sequenceSteps`, `tradeoffs`, `structuralRules`, `phases`, `hiddenTestVectors`, `ocpProbeHarnesses` (không có `hints`).
2. **Mức gợi ý thật nằm ở domain game dưới dạng 3 tầng mở khóa và giới hạn sao**, không phải nội dung chữ lưu trong manifest:
   - Tầng gợi ý `['nudge', 'diagram', 'solution']` xuất hiện nhất quán ở cả `HINT_TIERS` trong `apps/api/src/contexts/game/dto/game-dto.ts` và hằng `HINT_TIER_ORDER` (biến nội bộ không export) trong `apps/api/src/domain/progression.cjs`.
   - Hàm domain thật `progression.solutionHintStarCapOf(campaign)` trả **1** (từ `campaign.rules.solutionHintStarCap = 1` và hằng mặc định `SOLUTION_TIER_STAR_CAP = 1`). Gọi `progression.effectiveStarsFor(campaign, engineStars, hintTiers)` thật:
     - engine 3 sao + `[]` → **3**; engine 3 sao + `['nudge']` → **3**; engine 3 sao + `['diagram']` → **3**.
     - engine 3 sao + `['solution']` → **1** (chỉ giới hạn sao hiệu dụng, comment của domain ghi rõ là projection rule, không ghi đè verdict engine; khi chạy lại engine vẫn có thể trả 3 sao thô).
   - `openHint` trong `apps/api/src/contexts/game/service/game-context.ts` chỉ kiểm `HINT_TIERS` và `HINT_PILLARS` (`system_design`, `design_pattern` đều được hỗ trợ mở hint), ghi unlock vào collection `codenavi.game.hintunlocks` và trả `{opened, tiers, capped, levelId, stars, totalStars}` — **không trả chuỗi nội dung gợi ý nào**, và `openHint` cũng không bắt buộc thứ tự mở tầng (mở thẳng `solution` là hợp lệ và ngay lập tức kích `capped: true`).
   - Khoảng trống so với giáo trình: hệ thống hiện có khung 3 tầng + cơ chế phạt sao của tầng cao nhất, nhưng chưa có dữ liệu nội dung gợi ý riêng từng tầng (`nudge`/`diagram`) cho 15 bài pattern trong manifest hay API `openHint`.
3. **Ranh giới `editorial` trước mở khóa trong domain**: `publicProblem` trong `projection.cjs` gọi `publicEditorial(m.editorial)` và đưa `editorial: {vi, en}` vào DTO công khai **không điều kiện**; `catalog-controller.ts` (`apps/api/src/contexts/catalog/controller/catalog-controller.ts`) gửi thẳng `domain.publicProblem(...)` xuống response mà không lọc `editorial`. Tức là **domain hiện không có ranh giới khóa editorial theo trạng thái giải bài** — `editorial` là nội dung công khai trước Submit. Dù vậy, kiểm trên cả 15 bài:
   - Không bài nào có `referenceSolutions[rt]` xuất hiện nguyên văn trong `editorial` (`referenceInEditorialLeaks = 0`) hoặc trong `statement` (`referenceInStatementLeaks = 0`) trên cả 4 runtime.
   - `editorial` chỉ gồm 1–2 câu giải thích ngắn mức khái niệm (ví dụ Strategy nói "Strategy đóng gói từng công thức tính giá..."), không chứa mã reference đầy đủ, không chứa harness C.

## 4. 15 tình huống chuyển giao khác miền và khả năng chuyển giao không học thuộc tên

15 tình huống mới được lưu tại fixture mới `infra/release/pattern-transfer-scenarios-v1.json` (mỗi tình huống gồm `slug`, `problemId`, `patternId`, `patternName`, `domainTag`, `changeAxis`, `promptVi`, `promptEn`). Mỗi prompt mô tả một bối cảnh **khác hẳn miền của bài gốc**, nêu áp lực thay đổi/bất biến trách nhiệm cụ thể và yêu cầu người học đề xuất cách tổ chức/giải thích cơ chế trước khi gọi tên mẫu.

**Kiểm chứng tự động bằng test (15/15 đạt):**
- Map đúng 1 `slug` ↔ 1 `problemId` ↔ 1 `levelId` duy nhất: 15 `slug` phân biệt, phủ kín đúng 15 thư mục bài (`allFifteenSlugsMapped = true`), `problemId` trong fixture bằng `catalog.json` `problemId` và bằng `campaign.json` `levelId` (`15/15`).
- Với mỗi tình huống, tạo regex case-insensitive từ `designPattern.patternName` thật (escape ký tự đặc biệt regex, đặc biệt chú ý `Circuit Breaker (State)`) và cả tên cơ sở trước dấu ` (` (`Circuit Breaker`); áp lên mọi trường có tên bắt đầu `prompt` (`promptVi`, `promptEn`). Kết quả **0/15 tình huống** chứa tên pattern trong prompt → **15/15 prompt sạch tên mẫu**.
- Kiểm bổ sung chặt hơn ngoài yêu cầu: từng từ lõi đơn lẻ của tên mẫu (`Factory`, `Builder`, `Prototype`, `Adapter`, `Decorator`, `Proxy`, `Composite`, `Facade`, `Strategy`, `Observer`, `Command`, `State`, `Chain`, `Responsibility`, `Circuit`, `Breaker` — bỏ giới từ `of` và từ chung `Method`) cũng không xuất hiện độc lập (word-boundary, case-insensitive) trong phần prompt tiếng Anh (`coreWordBoundaryHits = []` cho cả 15).
- Cả `promptVi` và `promptEn` đều dài hơn 80 ký tự (thực tế vài trăm ký tự, đủ giàu bối cảnh).

Bảng tóm tắt 15 tình huống:

| slug / problemId | Tên mẫu (không có trong prompt) | Miền mới (`domainTag`) | Trục áp lực thay đổi (`changeAxis`) |
| --- | --- | --- | --- |
| 01-factory-method-logistics (53) | Factory Method | `electric-vehicle-charging` (trạm sạc xe điện, đầu nối sạc theo chuẩn từng nhà vận hành) | `defer instantiation of a varying collaborator to creator variants` |
| 02-abstract-factory-cloud-kit (54) | Abstract Factory | `theater-lighting-audio-kits` (bộ đèn + bàn điều khiển cùng giao thức tương thích theo hệ sinh thái sân khấu) | `create compatible families of related products together` |
| 03-builder-query-pipeline (55) | Builder | `custom-bicycle-assembly` (dựng cấu hình xe đạp địa hình qua nhiều bước tùy chọn, chốt spec bất biến) | `step-by-step construction of a complex immutable product with validation` |
| 04-prototype-sandbox-snapshot (56) | Prototype | `cake-decoration-templates` (lấy mẫu bánh trưng bày nhân bản sâu, sửa đơn mới không đổi mẫu gốc) | `instantiate by copying an existing configured object with independent deep state` |
| 05-adapter-legacy-ledger (57) | Adapter | `produce-market-legacy-scale` (nối cân điện tử cũ đọc chuỗi serial gram vào app kho cần kg số) | `translate incompatible legacy interface into expected client contract` |
| 06-decorator-telemetry-stream (58) | Decorator | `gift-parcel-wrapping-options` (xếp lớp túi chống nước, giấy quà, thiệp, bảo hiểm cho bưu kiện sách) | `stack optional behaviors dynamically around an object without subclass explosion` |
| 07-proxy-lazy-vault (59) | Proxy | `satellite-imagery-archive-access` (đứng giữa kiểm quyền gói cước và tải đệm tệp ảnh vệ tinh cỡ GB khi mở mới cần) | `control access and defer expensive resource loading behind a surrogate` |
| 08-composite-org-permissions (60) | Composite | `coffee-gift-bundle-weight` (túi cà phê lẻ và hộp quà lồng nhiều cấp cùng hợp đồng tính trọng lượng/giá vốn) | `treat individual items and nested containers uniformly in a tree` |
| 09-facade-checkout-orchestrator (61) | Facade | `multi-city-train-booking` (một nút đặt trọn gói vé tàu liên tuyến, giường, bảo hiểm, xe đón và hoàn tác giữ chỗ khi lỗi) | `provide one coordinating entry point over several subsystems with compensation` |
| 10-strategy-dynamic-pricing (62) | Strategy | `warehouse-cleaning-robot-routing` (robot lau nhà kho đổi thuật toán tính đường giữa ca, giữ nguyên mô-đun tránh vật cản) | `swap interchangeable algorithms at runtime without modifying the context` |
| 11-observer-market-ticker (63) | Observer | `river-flood-siren-network` (còi đê, LED xã, SMS, nhật ký nhận cảnh báo lũ; thiết bị tự hủy đăng ký giữa đợt phát) | `one-to-many publish-subscribe with safe unsubscribe during broadcast` |
| 12-command-transactional-editor (64) | Command | `stage-lighting-cue-console` (gói thao tác đèn/rèm/máy khói sân khấu để lùi/tiến và cắt nhánh redo khi có chỉnh mới) | `encapsulate reversible actions as objects with history and redo-branch cutoff` |
| 13-state-order-lifecycle (65) | State | `vending-coffee-machine-modes` (máy cà phê ở các chế độ chờ, pha, vệ sinh, hết hạt phản ứng khác nhau cùng nút bấm) | `delegate event handling to polymorphic objects representing current mode` |
| 14-chain-middleware-guard (66) | Chain of Responsibility | `bottled-juice-inspection-line` (dây chuyền trạm kiểm nước ép loại chai lỗi ngay trạm, chèn/đổi thứ tự trạm không sửa trạm cũ) | `pass a request along an ordered pipeline of handlers that can stop propagation` |
| 15-circuit-breaker-resilience (67) | Circuit Breaker (State) | `medical-drone-airspace-clearance` (drone y tế ngừng gọi dịch vụ không phận ngoài khi lỗi liên tiếp, chờ cooldown rồi thử đúng 1 lượt) | `trip protection after repeated remote failures with cooldown and single trial recovery` |

**Phạm vi chứng minh "bài chuyển giao không phụ thuộc học thuộc lời giải" (trung thực):**
- Đã chứng minh ở tầng fixture & executor: prompt chuyển giao mới không lộ tên mẫu; chấm Submit thật có Phase C OCP cắm lớp mới chưa từng nằm trong source học viên (ví dụ lớp probe trong `phaseC.harness`) — bằng chứng thật là 4 mutant hành vi trên bài `14-chain-middleware-guard` (mutant #2 cả 4 runtime) đều thất bại đúng Phase C với `OCP_EXTENSION_PROBE_FAILED` dù Phase A/B qua; và việc đổi tên thuộc tính lưu collaborator của chính reference (không giữ lời gợi nhớ tên biến mẫu) vẫn được chấm AC.
- Chưa có oracle/harness riêng cho 15 prompt chuyển giao prose mới này (fixture là kịch bản tình huống sư phạm mới, chưa phải 15 `problem.json` mới). Việc gắn thành 15 pack chấm được cho tình huống chuyển giao (nếu giáo trình muốn chấm code trực tiếp trên prompt mới) thuộc bước authoring content sau, không nằm trong whitelist file mới của audit này.

## 5. "Tên khác nhưng đúng trách nhiệm", sai delegation và lỗi biên dịch

### 5.1. Những tên nào BẮT BUỘC CỐ ĐỊNH (không được đổi tự do)?

Đọc `buildPatternHarness`/`parseHarnessOutput` trong `packages/judge-patterns/src/harness.ts`, `analyzeDesignPatternStructure` trong `packages/judge-patterns/src/structural-analyzer.ts` và `local-port.ts` cho thấy **không thể claim "đổi được mọi tên"**:

1. **Tên file & entrypoint cố định do harness/port quy định** (không phải tên lớp `Solution`/`Program` chung — harness không gọi class `Solution` chung mà gọi trực tiếp tên lớp nghiệp vụ trong từng bài):
   - C++: file `submission.cpp` bị `driver.cpp` `#include "submission.cpp"`; executable biên dịch thành `program.exe` trên Windows (`program` trong `plan.entrypoint`). Driver gọi thẳng tên lớp/hàm C++ định nghĩa trong `submission.cpp` (không bao ngoài namespace riêng cho bài nộp).
   - Java: file bắt buộc `Solution.java` và `Driver.java` (`javac Driver.java Solution.java`), JVM chạy class `Driver` (`Driver.java` chứa `public class Driver`). Các class nghiệp vụ trong `Solution.java` không được đặt là `public` ở top-level trừ khi trùng tên file — reference dùng các package-private class. Harness **không** yêu cầu một class tên là `Solution`.
   - Python: file `submission.py` được nạp bằng `importlib` dưới tên module `sub` chạy từ `driver.py` với cờ `-I`; driver gọi `sub.<TênClass>`. Lưu ý thư mục `__pycache__` sinh ra bởi `py_compile` nằm trong temp dir và bị `rmSync` cùng temp dir khi dispose.
   - JavaScript: file `submission.cjs` được `require('./submission.cjs')` thành `sub` trong `driver.cjs`; mọi lớp driver truy cập qua `sub.<TênClass>` bắt buộc phải được export trong `module.exports` (đổi tên class trong code mà không đổi key `module.exports` sẽ làm driver gọi `undefined` → WA/RE).
2. **Tên lớp xuất hiện trong driver của các pha**: mọi lớp được `new` hoặc gọi static trong `phaseA.driver[rt]`, `phaseB.driver[rt]` (và `phaseC.harness[rt]` ở Submit) — ví dụ `CartPricer`, `RegularPricing`, `BulkDiscountPricing`, `VipTierPricing`, `PricingStrategy` (Strategy); `AwsCloudFactory`, `GcpCloudFactory`, `InfraProvisioner` (Abstract Factory); `DefaultInventoryService`... (Facade) — phải tồn tại đúng tên để biên dịch/chạy driver.
3. **Tên lớp/hàm/thuộc tính cố định do `structuralRules` ép buộc** trong `packages/judge-patterns/src/structural-analyzer.ts`:
   - `require_declarations.classes` và `abstractOrInterface`: phải có đúng tên khai báo class/interface/abstract trong source (`checkRequireDeclarations` so khớp chuỗi tên tuyệt đối, không nhận diện "vai trò tương đương").
   - `require_declarations.methods` (`name` và `owner`): bắt buộc phương thức tên `name` tồn tại trên lớp `owner`.
   - `fromClasses`, `targets`, `classesToCheck`: scope kiểm tra type-dispatch, coupling, delegation, encapsulation đều tra theo tên lớp cố định (`OrderContext.pay` out-of-line của C++ cũng được ghép vào scope `OrderContext` qua `outOfLineMethods`).
   - `collaboratorTypes` (trên C++/Java trong `require_delegation`): body của `fromClasses` phải nhắc tới tên type collaborator trong regex; `minSubclasses.base` bắt buộc có đủ số lớp con kế thừa trực tiếp đúng tên base.

### 5.2. Chạy thật biến thể đổi tên: free identifier vs contract type

Hàm audit thực hiện hai nhóm đối chứng và chạy `execute` `purpose: 'submit'` thật trên cả 4 runtime:

**Nhóm A — Đổi free identifier (chỉ đổi field/thuộc tính và lớp concrete chưa bị ghim tên trong rule/driver):**
- Field được đổi là các `self._x` (Python), `this._x` (JS), field non-method của class không xuất hiện trong driver và không nằm trong tên rule bắt buộc (Java/C++). Python/JS thay đúng biểu thức member access (`self._x` → `self._slotN`, `this._x` → `this._slotN`) nên kể cả tham chiếu nằm trong f-string Python hay template literal `${...}` của JS cũng được đổi đồng bộ; C++/Java thay token ngoài chuỗi/comment nên đổi đồng bộ cả field và constructor parameter cùng tên.
- Lớp concrete tự do được đổi là các class không nằm trong tên bắt buộc của `require_declarations`/`fromClasses`/`methods`/`minSubclasses`/`collaboratorTypes` và không được nhắc tên trong mọi driver/harness 4 runtime: cụ thể 3 lớp `TruckTransport`, `ShipTransport`, `AirTransport` của bài 01 và 4 lớp `AwsCompute`, `AwsBucket`, `GcpCompute`, `GcpBucket` của bài 02 (chúng chỉ xuất hiện trong `forbiddenConcretes` — danh sách tên cấm khởi tạo trực tiếp bên trong `LogisticsCreator`/`InfraProvisioner` chứ không phải tên bắt buộc tồn tại). Việc đổi chúng sang `ComponentA`, `PolicyImpl1`, `CollaboratorX`... vẫn pass vì chúng được tạo trong các lớp con `RoadLogistics`/`AwsCloudFactory`... nằm ngoài scope `fromClasses` bị cấm `new`.
- **Kết quả thật: 60/60 ca (15 bài × 4 runtime) đều `AC` (`ALL_PATTERN_CHECKS_PASSED`), 0 ca bị structural chặn.** Mỗi một trong 60 ca đều đổi tên thật từ **1 đến 6 symbol** (`casesWithActualRenames = 60/60`, `minRenamedPerCase = 1` — không có ca 0 thay đổi nào được tính vào AC). Ví dụ bài Strategy đổi `strategy_`/`_strategy`/`strategy` (field collaborator của `CartPricer`) sang `memberSlot1`/`_slot1` vẫn đạt AC trên cả 4 runtime.

**Nhóm B — Đổi tên contract type mang tên mẫu/vai trò bị `structuralRules` ghim (`abstractOrInterface[0]` của `require_declarations` → `NeutralContractBase`):**
- **Kết quả thật: 60/60 ca đều bị chặn, `verdict = 'WA'`, `reasonCode = 'MISSING_REQUIRED_DECLARATION'`**, đồng thời `designPatternPreview.phases.phaseA.reasonCode = 'SKIPPED_STRUCTURAL_FAIL'` và `phaseB`/`phaseC` cũng `SKIPPED_STRUCTURAL_FAIL`.
- `analyzeDesignPatternStructure` thuần (gọi trực tiếp trước `execute`) trả `passed: false`, `reasonCode: 'MISSING_REQUIRED_DECLARATION'` trên 60/60 biến thể — chứng minh biến thể bị chặn ngay ở **static structural analyzer trước cả khi gọi compiler** (nên trả `WA` chứ không phải `CE` — khác với biến thể sai cú pháp ở mục 5.4).
- **Phát hiện đáng giá của TC-69 về ràng buộc structural probe:** oracle hiện tại **không chỉ chấm "đúng trách nhiệm/đúng delegation" mà còn bắt buộc trùng tên lớp hợp đồng trong `require_declarations.classes`/`abstractOrInterface` và driver snippets**. Hệ quả: học viên đặt tên lớp interface/strategy trung lập kiểu `PolicyContract` thay vì tên đã ghim trong đề/rule sẽ bị loại ở tầng structural dù logic delegation đúng. Muốn nới theo "graph isomorphism/role equivalence" (như kỳ vọng nghiệm thu của Phase 64–65 trong `plan.md`) thì phải chỉnh thiết kế oracle/manifest ở tầng `structuralRules` (báo cáo finding, không tự sửa `structural-analyzer.ts` hay content trong brief này).

Bảng chi tiết kết quả theo bài (cột free rename liệt kê các symbol `from` đã đổi thật trên mỗi runtime; cả 60 đều `AC` và cả 4 cột runtime trong ô cách nhau bởi `<br>` theo thứ tự C++, Python, Java, JS):

| slug | Contract type bị đổi thử | Wrong delegation (C++/Py/Java/JS) | Free identifier đã đổi thật và kết quả |
| --- | --- | --- | --- |
| 01-factory-method-logistics | Transport (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (3: TruckTransport,ShipTransport,AirTransport)<br>AC (3: TruckTransport,ShipTransport,AirTransport)<br>AC (3: TruckTransport,ShipTransport,AirTransport)<br>AC (3: TruckTransport,ShipTransport,AirTransport) |
| 02-abstract-factory-cloud-kit | CloudFactory (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (4: AwsCompute,AwsBucket,GcpCompute,GcpBucket)<br>AC (5: _factory,AwsCompute,AwsBucket,GcpCompute,GcpBucket)<br>AC (5: factory,AwsCompute,AwsBucket,GcpCompute,GcpBucket)<br>AC (5: _factory,AwsCompute,AwsBucket,GcpCompute,GcpBucket) |
| 03-builder-query-pipeline | QuerySpec (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (4: table_,columns_,whereClause_,limitValue_)<br>AC (4: _table,_columns,_where,_limit)<br>AC (4: table,columns,whereClause,limitValue)<br>AC (4: _table,_columns,_whereClause,_limitValue) |
| 04-prototype-sandbox-snapshot | EnvironmentPrototype (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (4: name_,env_,volumes_,prototypes_)<br>AC (4: _name,_env,_volumes,_prototypes)<br>AC (3: name,volumes,prototypes)<br>AC (4: _name,_env,_volumes,_prototypes) |
| 05-adapter-legacy-ledger | PaymentProcessor (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (3: count_,ledger_,processor_)<br>AC (3: _count,_ledger,_processor)<br>AC (2: count,processor)<br>AC (3: _count,_ledger,_processor) |
| 06-decorator-telemetry-stream | DataStream (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (1: wrapped_)<br>AC (1: _wrapped)<br>AC (1: wrapped)<br>AC (1: _wrapped) |
| 07-proxy-lazy-vault | SecretVault (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (3: supplier_,real_,vault_)<br>AC (3: _supplier,_real,_vault)<br>AC (3: supplier,real,vault)<br>AC (3: _supplier,_real,_vault) |
| 08-composite-org-permissions | OrgNode (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (4: name_,budget_,perms_,children_)<br>AC (4: _name,_budget,_perms,_children)<br>AC (4: name,budget,perms,children)<br>AC (4: _name,_budget,_perms,_children) |
| 09-facade-checkout-orchestrator | InventoryService (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (6: stock_,labels_,inv_,pay_,ship_,facade_)<br>AC (6: _stock,_labels,_inv,_pay,_ship,_facade)<br>AC (2: stock,labels)<br>AC (6: _stock,_labels,_inv,_pay,_ship,_facade) |
| 10-strategy-dynamic-pricing | PricingStrategy (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (1: strategy_)<br>AC (1: _strategy)<br>AC (1: strategy)<br>AC (1: _strategy) |
| 11-observer-market-ticker | PriceObserver (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (2: logs_,observers_)<br>AC (2: _logs,_observers)<br>AC (1: observers)<br>AC (2: _logs,_observers) |
| 12-command-transactional-editor | EditorCommand (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (5: text_,suffix_,next_,undoStack_,redoStack_)<br>AC (3: _text,_suffix,_next)<br>AC (5: text,suffix,next,undoStack,redoStack)<br>AC (5: _text,_suffix,_next,_undo,_redo) |
| 13-state-order-lifecycle | OrderState (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (1: state_)<br>AC (1: _state)<br>AC (1: state)<br>AC (1: _state) |
| 14-chain-middleware-guard | Middleware (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (3: next_,maxRate_,requiredRole_)<br>AC (3: _next,_maxRate,_requiredRole)<br>AC (3: next,maxRate,requiredRole)<br>AC (3: _next,_maxRate,_requiredRole) |
| 15-circuit-breaker-resilience | UpstreamService (4/4 WA DECL_MISSING) | BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA/BEHAVIORAL_WA | AC (6: upstream_,threshold_,cooldownMs_,failures_,openedAt_,state_)<br>AC (6: _upstream,_threshold,_cooldownMs,_failures,_openedAt,_state)<br>AC (3: upstream,failures,state)<br>AC (6: _upstream,_threshold,_cooldownMs,_failures,_openedAt,_state) |

### 5.3. 60 biến thể "sai delegation" (15 bài × 4 runtime)

Mỗi biến thể được tạo bằng thay thế xác định trên `referenceSolutions[rt]` (assert chuỗi neo tồn tại trước khi thay), vẫn giữ lời gọi đa hình tới collaborator trong lớp ủy quyền nên **vượt qua `analyzeDesignPatternStructure`** (`structuralPassed = true` trên 60/60 ca) và **biên dịch qua thật**, nhưng ủy quyền sai tham số/đối tượng/thứ tự/kết quả so với hành vi đúng:

| # / bài | Cách sửa thành sai delegation |
| --- | --- |
| 01 Factory Method | `LogisticsCreator` truyền `weightKg + 1` xuống `transport.deliver(...)` thay vì `weightKg` |
| 02 Abstract Factory | `InfraProvisioner` truyền `bucketName` vào `compute.launch(...)` thay vì `size` |
| 03 Builder (dựng product) | `QueryBuilder.build()` hoán đổi `table` và `whereClause` (cùng kiểu string) khi truyền vào constructor `QuerySpec` |
| 04 Prototype | `SnapshotRegistry.spawn` vẫn gọi `.clone()` nhưng bỏ kết quả clone và trả về prototype gốc dùng chung trong map |
| 05 Adapter | `BillingService` ủy quyền `charge(accountId, cents + 1)` với số tiền sai |
| 06 Decorator | `StreamDecorator` chuyển `payload + payload` xuống stream được bọc |
| 07 Proxy | `VaultProxy` chuyển key sai `key + "x"` cho real vault sau khi khởi tạo trễ |
| 08 Composite | `DepartmentComposite` cộng thêm `+1` vào kết quả `totalBudget()` của mỗi child khi gộp cây |
| 09 Facade | `CheckoutFacade` gọi `createLabel(sku, 0)` cố định thay vì truyền `qty` của đơn |
| 10 Strategy | `CartPricer` gọi `strategy.calculate(unitCents, qty + 1)` với số lượng sai |
| 11 Observer | `MarketTicker` phát `onPriceUpdate(symbol, price + 1)` với giá sai cho observer |
| 12 Command | `CommandHistory.run` gọi `cmd.execute()` hai lần cho một lần nhấn lệnh (vẫn giữ push undo/redo) |
| 13 State | `OrderContext` gọi `state.name()` rồi trả tên trạng thái bị nối thêm hậu tố `"?"` |
| 14 Chain | `Middleware` vẫn gọi `next.handle(ctx)` nhưng vứt kết quả downstream và trả cứng `"OK"` |
| 15 Circuit Breaker | `CircuitBreaker.invokeUpstream` gọi `upstream.call(payload + "x")` với payload sai |

Kết quả thật trên **60/60** ca:
- `analyzeDesignPatternStructure`: `passed: true` trên 60/60.
- `execute` Submit: **60/60 `verdict === 'WA'`, `reasonCode === 'FUNCTIONAL_PARITY_FAILED'`** — tức đều thất bại Phase A hành vi sau khi đã biên dịch thành công. **0 ca `CE`, 0 ca bị structural chặn.**
- Một số biến thể cũng làm Phase C (`OCP_EXTENSION_PROBE_FAILED`) hoặc Phase B sai theo (xem `phases` trong JSON log), nhưng `reasonCode` mức trên luôn phản ánh pha đầu tiên sai (`phaseA`) theo đúng thứ tự ưu tiên A → B → C của `executor.ts`.

### 5.4. Đối chứng kết quả biên dịch lỗi (`CE`)

Chạy 4 biến thể chèn cú pháp lỗi rõ ràng ở cuối `referenceSolutions` của bài 01 trên 4 runtime (đuôi cú pháp hỏng trong từng ngôn ngữ): kết quả **4/4 trả `verdict === 'CE'` và `reasonCode === 'COMPILE_ERROR'`**, không có pha nào chạy (`phases` không xuất hiện trong preview của ca CE compiler thật vì `executor.ts` gọi `buildSanitizedPreview` không kèm `phases` khi bắt `PatternSandboxExecutionError('CE')`).

So sánh 3 nhóm trên chứng minh rõ phân biệt chấm thật của oracle: lỗi cú pháp thật → `CE/COMPILE_ERROR`; đổi tên class hợp đồng vi phạm declaration → `WA/MISSING_REQUIRED_DECLARATION` (`SKIPPED_STRUCTURAL_FAIL`, chưa biên dịch); sai delegation có giữ đúng hợp đồng gọi đa hình → `WA/FUNCTIONAL_PARITY_FAILED` (đã biên dịch và chạy driver thật).

## 6. Bản đồ campaign 4 world và bẫy world 1 màn `patterns-resilience`

### 6.1. Đối chiếu `content/game/campaign.json` và 15 `problem.json`

Đọc file thật `content/game/campaign.json` (`rules.worldUnlockStarRatio = 0.7`, `solutionHintStarCap = 1`) và đối chiếu 15 thư mục bài:

| World id | Pillar | Level IDs (sắp xếp) | Số màn | `maxStars` | Boss (`isBoss === true`) | Boss khớp plan |
| --- | --- | --- | --- | --- | --- | --- |
| `patterns-behavioral` | `design_pattern` | `62, 63, 64, 65, 66` | 5 | 15 | `66` | Khớp (`62..66`, boss `66`) |
| `patterns-creational` | `design_pattern` | `53, 54, 55, 56` | 4 | 12 | `56` | Khớp (`53..56`, boss `56`) |
| `patterns-resilience` | `design_pattern` | `67` | **1** | **3** | `67` | Khớp (`67`, boss `67`, chỉ 1 màn) |
| `patterns-structural` | `design_pattern` | `57, 58, 59, 60, 61` | 5 | 15 | `61` | Khớp (`57..61`, boss `61`) |

- Tổng `maxStars` 4 world pattern = `15 + 12 + 3 + 15 = 45`, bằng `15 màn × 3 sao/màn = 45` (mỗi world đều có `maxStars === 3 × số màn`).
- Map 15 level trong 4 world sang 15 bài: **15 `levelId` phân biệt**, 15 `slug` phân biệt và bằng đúng 15 tên thư mục trong `content/problems/design-patterns/`, `catalog.json` `problemId` bằng đúng `levelId` (`53..67` đủ, không trùng không thiếu). Mỗi bài còn có định danh `designPattern.patternId` dạng chuỗi (ví dụ `strategy-dynamic-pricing` cho level 62, `circuit-breaker-resilience` cho level 67).
- Lưu ý thực tế của file dữ liệu: **`problem.json` không có trường top-level `id`** (kiểm `Object.hasOwn(raw, 'id') === false` trên 15/15 bài). Phép map chuẩn của repo là `campaign.levelId` ↔ `campaign.slug` ↔ `catalog.json.problems[].problemId` ↔ thư mục `problem.json` ↔ `designPattern.patternId` (thứ tự slug bài 10..15 có prefix `10-`..`15-` còn `levelId`/`problemId` là `62..67`).

### 6.2. Gọi hàm domain thật `apps/api/src/domain/progression.cjs` trên `patterns-resilience`

Các hàm domain thật được gọi trực tiếp (không tự viết lại công thức): `perWorldTotals`, `worldUnlocked`, `unlockedWorldIds`, `effectiveStarsFor`, `bossAndTopicStats`, `badgesOf` từ `apps/api/src/domain/progression.cjs`, chạy trên đối tượng `campaign.json` thật (đủ 12 world, 99 level — chỉ gán sao cho các màn pattern liên quan).

Công thức thật trong `worldUnlocked(campaign, totals, worldId, previouslyUnlocked)`:
- World đầu tiên trong mảng `worlds` hoặc nằm trong `previouslyUnlocked` → luôn mở (`true`).
- Các world sau tính `earned` và `possible` **chỉ trên các world đứng TRƯỚC nó trong mảng `worlds` và cùng `pillar`** (có lọc `world.pillar !== target.pillar` để world system_design không ảnh hưởng world design_pattern).
- Điều kiện mở là `earned >= Math.ceil(possible * worldUnlockRatioOf(campaign))` với `worldUnlockRatioOf` = 0.7; nếu `possible === 0` thì trả `true` ngay (không có phép chia nào ở đây).
- `badgesOf` dùng `WORLD_BADGE_TIERS`: `bronze` (0.25), `silver` (0.5), `gold` (0.75), `legend` (0.9), điều kiện `earned >= Math.ceil(max * tier.ratio)` với `max = world.maxStars || totals[world.id]?.possible || 0` và bỏ qua nếu `!max` — cũng không có phép chia.
- `bossAndTopicStats` xác định `bossClearedWorlds`: mọi level `isBoss` của world phải có `effectiveStarsFor(...) > 0`. Vì `patterns-resilience` chỉ có 1 level `67` và level đó `isBoss: true`, **level 67 chính là boss của world**; mọi level trong cùng world đều được `game-context.ts` gắn `worldUnlocked` chung (không có hàm khóa boss riêng theo % sao của world trong domain progression).

**Bản chất ngưỡng 70% (`0.7 * 3 = 2.1`):**
- `patterns-resilience` đứng tại index 6 trong `campaign.worlds`, các world `design_pattern` đứng trước nó là `patterns-behavioral` (`maxStars` 15) và `patterns-creational` (`maxStars` 12) → `possible` cho việc mở `patterns-resilience` là **27**, ngưỡng `Math.ceil(27 * 0.7) = Math.ceil(18.9) = 19` sao. **Số sao trên màn 67 không hề tham gia vào việc mở chính world `patterns-resilience`**.
- World `design_pattern` đứng ngay sau `patterns-resilience` là `patterns-structural` (index 7) → `possible` của nó gồm 15 + 12 + 3 = **30**, ngưỡng `Math.ceil(30 * 0.7) = 21` sao (nguyên chẵn). Vì dùng `Math.ceil` trên tổng tích lũy chứ không tính 70% độc lập từng world, nếu tính `0.7 * 3 = 2.1` riêng cho một world 3 sao thì `Math.ceil(2.1) = 3` (2 sao = 66.7% chưa tới 70% độc lập), nhưng trong chuỗi tích lũy 2 sao của màn 67 có thể giúp tổng 3 world chạm đúng 21/30.
- `progression.cjs` không thực hiện phép chia cho `maxStars` hay `possible` ở bất kỳ công thức sao/badge/unlock nào, nên **không thể chia 0**; kiểm chứng bằng cách quét đệ quy mọi số trong output domain cho thấy **0 giá trị NaN/Infinity** (`hasNaNOrDivisionByZero = false`), và kịch bản giả lập world `maxStars: 0` cũng trả `worldUnlocked = true`, `badgesOf` rỗng (`[]`) không NaN.

**Kết quả thật khi predecessor (hai world pattern trước) đạt đúng ngưỡng tối thiểu 19 sao để mở `patterns-resilience`** (đã đối chiếu khớp 100% giữa `worldUnlocked` và `unlockedWorldIds` tính lại từ records giả lập):

| Màn 67 đạt (tỉ lệ trên 3) | Màn 67 hiệu dụng | `patterns-resilience` mở? | Tổng tích lũy 3 world (tối đa 30) | `patterns-structural` (world kế tiếp) mở? | Boss 67 clear (`>0`)? | Badge của `patterns-resilience` từ `badgesOf` |
| --- | --- | --- | --- | --- | --- | --- |
| 0 sao (0%) | 0 | `true` (predecessor 19 ≥ 19) | 19/30 | `false` | `false` | `[]` |
| 1 sao (33.3%) | 1 | `true` | 20/30 | `false` | `true` | `bronze` (ceil(0.75)=1), `boss` |
| 2 sao (66.7%) | 2 | `true` | 21/30 | `true` (21 ≥ ceil(21)=21) | `true` | `bronze`, `silver` (ceil(1.5)=2), `boss` — **chưa có `gold`** (ceil(2.25)=3) |
| 3 sao (100%) | 3 | `true` | 22/30 | `true` | `true` | `bronze`, `silver`, `gold`, `legend` (ceil(2.7)=3), `boss` |

Kiểm thêm các mốc predecessor khác để không bỏ sót điều kiện biên:
- Predecessor = 18 sao (<19): `patterns-resilience` **bị khóa ngay cả khi màn 67 đạt 3 sao** (`resilienceUnlocked = false` ở mọi mốc sao của màn 67 vì mở nó chỉ nhìn predecessor). `patterns-structural` chỉ mở khi tổng 3 world ≥21 (tức ở 18 sao predecessor phải lấy 3/3 sao trên màn 67 mới đạt 21).
- Predecessor = 20 sao: `patterns-structural` mở chỉ cần màn 67 đạt **1 sao** (20 + 1 = 21); màn 67 0 sao thì chưa mở.
- Predecessor = 27 sao (full hai world trước): `patterns-structural` mở **ngay cả khi màn 67 đạt 0 sao** (27 ≥ 21), và `unlockedWorldIds` (không bao giờ re-lock các world đã mở qua `previouslyUnlocked` khi duyệt theo thời điểm) vẫn giữ ổn định.

**Kết luận có bug hay không (báo cáo trung thực, không sửa file domain):**
- **Không phát hiện bug tính toán (không NaN, không chia 0, không treo vòng lặp) và không có bẫy "2/3 sao bị khóa boss"**: ngược lại, **chỉ 1/3 sao đã clear boss và nhận `boss` badge** (vì boss là chính màn 67 và điều kiện clear là `> 0`), không cần tới 2/3 sao. World kế tiếp `patterns-structural` cũng mở được ở mốc 2/3 sao khi predecessor ở ngưỡng tối thiểu 19.
- Các **điểm quirk thiết kế cần giáo trình lưu ý** (là hành vi `Math.ceil` và thiết kế world 1 màn, không phải lỗi crash):
  1. World 1 màn khiến màn thường kiêm luôn boss → chỉ 1 sao đã nhận boss clear + boss badge và badge `bronze`.
  2. Badge `gold` trên `maxStars = 3` yêu cầu `ceil(3 × 0.75) = 3` sao nên 2 sao (66.7%) chưa đạt `gold` (cũng chưa đạt 70% độc lập của 3 nếu áp dụng riêng lẻ); phải đủ 3 sao mới có `gold` và `legend`.
  3. Việc mở world phụ thuộc tích lũy các world trước nên cùng một số sao trên màn 67 (0, 1, 2, 3) có thể cho kết quả mở/khóa world kế tiếp khác nhau tùy người chơi có 19, 20 hay 27 sao ở hai world pattern trước.
  4. Khi mở gợi ý tầng `solution` với engine 3 sao trên màn 67: `effectiveStarsFor` trả **1**, `bossCleared` vẫn `true` (1 > 0), nhưng `perWorldTotals` chỉ tính `earned = 1` nên ở predecessor = 19 thì tổng 3 world là 20 < 21 → **`patterns-structural` bị khóa** (đã gọi hàm domain thật xác nhận).

## 7. Đối chiếu TC-64 trên bài Strategy (`10-strategy-dynamic-pricing`, level/problemId `62`)

### 7.1. Bốn giá trị `900`, `850`, `935`, `1000` có nằm trong manifest không?

Plan TC-64 ghi: giá thường 100, từ 10 món giảm 15% → 9 món `900`, 10 món `850`, 11 món `935`; đổi sang chính sách thường cho 10 món ra `1000`.

Kết quả kiểm trực tiếp `content/problems/design-patterns/10-strategy-dynamic-pricing/problem.json` và `tests/`:

1. **Toàn bộ `samples` và `testcases` thật trong manifest** (không tự bịa thêm vào manifest):
   - `samples` (1 phần tử): index 0 — `input: {unitCents: 1000, qty: 2, tier: 'vip'}`, `expected: 1600`.
   - `testcases` (2 phần tử):
     - index 0 — `id: 'case-01'`, `hidden: false`, `input: {unitCents: 1000, qty: 2, tier: 'vip'}`, `expected: 1600`.
     - index 1 — `id: 'case-02'`, `hidden: true`, `input: {unitCents: 100, qty: 10, tier: 'bulk'}`, **`expected: 850`**.
2. **Từng số mong đợi trong 4 số của TC-64:**
   - **`850`: `FOUND_IN_MANIFEST`** — ở **`testcases` index 1 (`id: 'case-02'`)** (`expected: 850`, input đúng `unitCents: 100, qty: 10` của chính sách bulk). Ngoài ra cả 4 `phaseA.driver` công khai đều có assert `p.checkoutTotal(100, 10) == 850` (`assertEq(p.checkoutTotal(100, 10), 850)` / `assertEq.accept(...)`).
   - **`900`: `NOT_FOUND_IN_MANIFEST`** — không nằm trong `expected` của sample/testcase nào, cũng không xuất hiện trong manifest `problem.json`.
   - **`935`: `NOT_FOUND_IN_MANIFEST`** — không nằm trong `expected` nào; tìm chuỗi literal `'935'` trong toàn bộ thư mục bài Strategy được **0 dòng khớp**. Tìm literal `'935'` trong toàn bộ `tests/` chỉ ra 3 dòng là **chuỗi con trùng ngẫu nhiên bên trong chuỗi hex SHA-256** (`crashDigest`/`previewDigest`) của `tests/sysdesign/golden-vectors.json` (dòng 32, 615, 1729), không liên quan gì tới bài giảm giá.
   - **`1000`: `NOT_FOUND_IN_MANIFEST`** nếu xét `expected` đầu ra (không testcase/sample nào có `expected: 1000`). Số literal `1000` xuất hiện trong manifest chỉ ở vai trò **input `unitCents` đơn giá** (`unitCents: 1000` trong sample/testcase và `checkoutTotal(1000, 2)` trong driver A), khác hẳn ca TC-64 (`unitCents = 100`, 10 món với chính sách thường cho ra tổng `1000`).
3. **Sự thật quan trọng về cách `design_pattern` chạy `testcases`:** đọc `packages/judge-patterns/src/executor.ts` và `packages/judge-patterns/src/harness.ts` thấy `executor.ts` truyền vào stdin của chương trình con **chỉ có chuỗi `${plan.nonce}\n`**, còn `buildPatternHarness` chỉ nhúng các đoạn mã `driver` của Phase A/B (và `phaseC.harness` khi `purpose === 'submit'`); trường `job.execution.testcases` không được đọc bởi `executor.ts` lẫn `buildPatternHarness`.
   - Đã chứng minh bằng chạy thật trên 4 runtime: gọi `execute` `purpose: 'run'` với `testcases: manifest.samples` cho `AC` (`ALL_PATTERN_CHECKS_PASSED`); gọi tiếp với `testcases` bị thay bằng dữ liệu giả `[{ input: {unitCents: 99999, qty: 999, tier: 'bogus'}, expected: -12345 }]` cũng vẫn trả **`AC` (`ALL_PATTERN_CHECKS_PASSED`)** trên 4/4 runtime.
   - Vì vậy, chỉ chạy `execute` với testcase có sẵn của manifest **không thể tạo ra kết quả đầu ra chứa `900, 850, 935, 1000`** — harness pattern chấm qua các lời `assertEq` cố định trong driver A/B/C (trả về `passedCount`/`totalCount`/`reasonCode` trong dòng giao thức nonce), chứ không echo output từ `testcases` JSON.

### 7.2. Chứng minh hành vi thật của reference với đúng 4 giá trị TC-64 (probe tổng hợp được ghi nhãn rõ ràng)

Để kiểm trực tiếp reference có thật sự tính ra `900, 850, 935, 1000` hay không (mà không sửa file manifest), hàm audit dựng **spec dẫn xuất trong bộ nhớ** cho bài Strategy (clone `manifest.designPattern`, chỉ thay `phases.phaseA.driver[rt]` bằng đoạn mã kiểm 4 số và đặt `totalCount = 4`, giữ nguyên `structuralRules`, phase B, phase C và chạy `execute` thật qua 4 toolchain). Đoạn mã probe dùng **cùng một instance `CartPricer`**:
- Khởi tạo giỏ với `BulkDiscountPricing` ở `unitCents = 100`: `checkoutTotal(100, 9)` phải bằng `900` (9 < 10 chưa giảm → 100 × 9 = 900), `checkoutTotal(100, 10)` bằng `850` (giảm 15%), `checkoutTotal(100, 11)` bằng `935` (`floor(100 × 11 × 85 / 100) = 935`).
- Gọi `setStrategy` chuyển sang `RegularPricing` ngay trên chính instance giỏ đó rồi `checkoutTotal(100, 10)` bằng `1000`.

Kết quả chạy thật trên cả 4 runtime: **4/4 đều `AC` (`ALL_PATTERN_CHECKS_PASSED`), Phase A `passed: true`, `passedCount = 4/4`, `totalCount = 4`**, đồng thời Phase B và Phase C của manifest cũng pass.
- Cách ghi nhận trung thực: con số `900, 850, 935, 1000` được chứng minh đúng với reference code thật của repo trên cả 4 ngôn ngữ; nhưng **trạng thái tồn tại trong manifest** vẫn là `850` có sẵn (`testcases[1]` và driver A), `900/935/1000` là `NOT_FOUND_IN_MANIFEST` (thiếu ở dữ liệu manifest/testcase & driver gốc so với mô tả TC-64 của plan).

### 7.3. "Bài tự thay chính sách không cần sửa giỏ", sơ đồ trước–sau và đối chiếu giải pháp chỉ đổi hằng số

Cấu trúc manifest Strategy (`designPattern.structuralRules` và `phases`) có tách giỏ (`CartPricer`), điểm gọi và chính sách giảm (`PricingStrategy`) một cách rõ ràng ở tầng chấm offline:

- `CartPricer` có `checkoutTotal(unitCents, qty)` và `setStrategy(s)` bắt buộc (`require_declarations` id `declare-strategy-types` với `methods` owner `CartPricer` và `PricingStrategy.calculate` owner `PricingStrategy`).
- Giỏ bị cấm rẽ nhánh kiểu/tier: rule `no-tier-switch` (`forbid_type_dispatch`, `targets: ['CartPricer']`) — bắt if/switch theo chuỗi hoặc `instanceof`/`dynamic_cast`/`isinstance` trong `CartPricer`.
- Giỏ không phụ thuộc lớp chính sách cụ thể: rule `pricer-decoupled-from-concrete-strategies` (`forbid_concrete_coupling`, `fromClasses: ['CartPricer']`, `forbiddenConcretes: ['RegularPricing', 'BulkDiscountPricing', 'VipTierPricing']`) — cấm `CartPricer` tự `new`/`make_shared` các chính sách cụ thể; việc tạo và truyền chính sách thuộc client (`CartPricer` nhận `PricingStrategy` qua constructor/setter).
- Giỏ phải ủy quyền đa hình: rule `pricer-delegates-to-strategy` (`require_delegation`, `fromClasses: ['CartPricer']`, `collaboratorTypes: ['PricingStrategy']`, `delegatedMethods: ['calculate']`, `minSubclasses: [{base: 'PricingStrategy', count: 3}]`) — bắt buộc giữ tham chiếu/call `.calculate(` trên collaborator và tồn tại ≥3 lớp con của `PricingStrategy`.
- Đóng gói trạng thái: rule `encapsulate-pricer` (`require_encapsulation`, `classesToCheck: ['CartPricer']`, `requirePrivateFields: true`).

Sơ đồ trước–sau (dựa trên source thật của manifest):

```text
TRƯỚC (starterCode — tách 1 lớp monolith, đổi hành vi bằng nhánh chuỗi):
  Client ──(tier: "vip" | "bulk" | "regular", unitCents, qty)──> CartPricer
  CartPricer.checkoutTotal(tier, unitCents, qty):
      if tier == "vip":             return unitCents*qty*80/100
      elif tier == "bulk" && q>=10:  return unitCents*qty*85/100
      else:                         return unitCents*qty
  → Muốn thêm chính sách mới: SỬA code CartPricer (thêm nhánh tier mới, tăng coupling).
  → Kết quả chấm structural trên starterCode 4/4 runtime: passed=false,
    reasonCode=MISSING_REQUIRED_DECLARATION, các rule fail:
    declare-strategy-types, no-tier-switch, pricer-delegates-to-strategy.

SAU (referenceSolutions — composition + đa hình + runtime setStrategy):
  Client ──new/setStrategy(concrete policy)──> CartPricer ──collaborate (delegate calculate)──> PricingStrategy (interface/ABC)
                                                                                                 ▲        ▲         ▲
                                                                                                 │        │         │
                                                                                          RegularPricing  BulkDiscountPricing  VipTierPricing  (+ FlashSaleStrategy do Phase C tự định nghĩa)
  CartPricer.checkoutTotal(u, q) chỉ làm 1 việc: return collaborator.calculate(u, q) (không if/switch tier).
  → Thêm chính sách mới: tạo lớp mới implements PricingStrategy rồi cắm vào CartPricer qua setStrategy, KHÔNG sửa CartPricer (đã kiểm bằng Phase C FlashSaleStrategy AC).
```

Chạy mutant "chỉ đổi chính sách sai" được tổng hợp riêng (chỉ đổi hệ số giảm `85` thành `100` trong `BulkDiscountPricing`, giữ **nguyên 100% code `CartPricer`**):
- Kết quả thật: **4/4 runtime trả `WA` với `reasonCode: 'FUNCTIONAL_PARITY_FAILED'`** (Phase A fail). Điều này minh họa đúng câu hỏi TC-64 "đối chiếu giải pháp chỉ đổi hằng số / đổi chính sách": thay đổi công thức trong một chính sách là đủ để làm kết quả tính tiền sai và bị Phase A phát hiện, không liên quan sửa giỏ.
- Ngoài ra mutant #2 có sẵn trong manifest của bài Strategy (làm `setStrategy` rỗng/no-op, không đổi tham chiếu strategy) trả `WA` trên cả 4 runtime — chi tiết đáng chú ý là nó thất bại ngay ở **Phase A `FUNCTIONAL_PARITY_FAILED`** (chứ không phải Phase B), vì driver Phase A của bài Strategy cũng gọi `p.setStrategy(...)` để đổi từ Regular sang Bulk/VIP nên no-op `setStrategy` bị bắt ngay từ pha tương đương chức năng trước khi tới bất biến Phase B.

Phạm vi chưa chứng minh được bằng local executor: các mục tương tác học viên trên UI ("đánh dấu nhánh thay đổi" trên sơ đồ kéo–thả, "ghép thẻ phải chấm theo graph isomorphism/role equivalence" nhắc trong `plan.md` Phase 64, thao tác kéo sơ đồ trước/sau) thuộc UI web/domain chấm sơ đồ riêng, không nằm trong executor `design_pattern` ở đây → đánh dấu `NOT_RUN` / giữ mở.

## 8. Dọn dẹp tiến trình, thư mục tạm và kiểm chứng không đụng file của session khác

- **Cơ chế dọn của `local-port.ts`:** mỗi lần `compile` tạo thư mục `mkdtempSync(join(tmpdir(), 'codenavi-pattern-'))` duy nhất; nếu compile lỗi (`CE`/`TLE`), `catch` trong `compile` gọi `rmSync(dir, {recursive: true, force: true})` trước khi ném lỗi. Nếu compile thành công, `executor.ts` chạy `port.run` trong `try` và luôn gọi `await port.dispose(compiled)` trong `finally` — `dispose` thực hiện `rmSync` thư mục temp. Tiến trình con `execChild` chỉ resolve/reject khi nhận sự kiện `'close'` (sau khi tiến trình con đã thoát và stdio đóng) hoặc abort; trên Windows, việc `rmSync` xóa được thư mục cwd của tiến trình con cũng là bằng chứng tiến trình con đã giải phóng cwd.
- **Kiểm chứng thực tế sau audit:** so sánh danh sách tên thư mục `codenavi-pattern-*` trong `os.tmpdir()` (`C:\Users\Admin\AppData\Local\Temp`) trước và sau run → **0 thư mục mới sót lại** (`newTempLeftovers = []`). Test còn gọi `Get-CimInstance Win32_Process` kiểm tra mọi process `g++.exe`, `javac.exe`, `java.exe`, `cc1plus.exe`, `program.exe` có `CommandLine` hoặc `ExecutablePath` chứa `codenavi-pattern-` → trả về danh sách rỗng (`[]`).
- **Git / file ngoài whitelist:** test chụp `git status --short` trước khi chạy audit và sau khi audit kết thúc (bao gồm cả lúc ghi JSON/Markdown report vào thư mục gitignored `plans/`), rồi so tập file tracked bị modify (` M`/`M `/`A `): không có file tracked mới nào bị sửa thêm trong suốt lượt chạy (`newTrackedModifications = []`) và 4 file whitelist của audit vẫn là untracked mới (không nằm trong danh sách modified tracked). Việc so tập ` M` thay vì so nguyên chuỗi `git status --short` là cần thiết vì repo đang có các session khác chạy song song và có thể tạo file untracked mới trong thư mục của họ giữa lượt test. Các file mới được ghi bằng UTF-8 và line ending LF; không có thao tác git mutation nào; không đọc/sửa `.env*`; không chạm cổng `8888`, `adb` hay emulator.

## 9. Phạm vi `NOT_RUN` rõ ràng

| Hạng mục | Trạng thái | Lý do |
| --- | --- | --- |
| Bàn phím, cảm ứng, resume trên UI web và Android | `NOT_RUN` | Thuộc UI/E2E web & mobile (`apps/web`, Android), không thuộc executor `packages/judge-patterns`; brief cấm `adb`/emulator và không chạy browser UI E2E ở đây. |
| Gắn bằng chứng 52 / G6 (`test:patterns:live` trên go-judge Linux + Spring trong môi trường 52) | `NOT_RUN` | Bộ chạy ở đây là local toolchain port chạy trực tiếp trên Windows (`JUDGING-003`, không có seccomp/cgroup). 60/60 tổ hợp đạt trên local port không thể quy kết thành bằng chứng sandbox G6 hay máy 52. |
| Chấm mã không tin cậy (bài nộp của người lạ) qua local port | `NOT_RUN` | Local port không phải ranh giới bảo mật; audit chỉ chạy source từ `problem.json` và các biến thể hữu hạn sinh từ chúng. |
| Cơ chế UI bắt buộc giải thích chọn mẫu trước khi cho xem tên mẫu, gating mở khóa từng tầng gợi ý theo thứ tự trên UI | `NOT_RUN` | Domain `progression.cjs`/`openHint` không ép thứ tự mở tầng và không chứa prose từng tầng; phần hành vi gating UI chưa được kiểm bằng UI E2E. |
| Chấm code thật của học viên trên 15 prompt chuyển giao prose mới (như 15 pack mới) | `NOT_RUN` | 15 tình huống chuyển giao là fixture prompt mới có kiểm chứng không lộ tên mẫu và map 1-1; chưa xây `problem.json` + harness/oracle mới tương ứng cho từng prompt mới (ngoài whitelist). |

## 10. Đề xuất tick / giữ mở checklist Phase 69 và ghi chú Phase 64

Nguyên tắc: **không tick phần phụ thuộc bằng chứng 52/G6 hoặc UI khi các phần đó `NOT_RUN`**; các mục đạt phần chấm offline thì đề xuất tick **kèm phạm vi** rõ ràng trong commit note/PR body khi controller xử lý.

### Phase 69 (`plans/261226-1624-codenavi-judge-roadmap/phase-69-pattern-curriculum.md` — nhắc tên file dạng text, không sửa file)

| Dòng / mục checklist (nội dung tóm tắt) | Đề xuất | Lý do và phạm vi kèm theo |
| --- | --- | --- |
| Dòng 16 — "Liên kết 15 ID với mục tiêu học, sơ đồ, mã khởi đầu, hành vi mong đợi và cặp biến thể đúng sai trên bốn ngôn ngữ" | **Đề xuất tick (phạm vi dữ liệu manifest + chấm offline local)** | Đã liên kết đủ 15 ID (`catalog.problemId`/`levelId` 53–67 ↔ `slug` ↔ `patternId`), mục tiêu học (`statement`/`whenToUse`/`antiPattern`), UML/sequence summary, `starterCode` 4 runtime đều fail structural, hành vi mong đợi (`phaseA/B/C` description + totalCount), cặp reference AC / mutant WA + wrong delegation WA trên cả 4 ngôn ngữ. Hồ sơ chi tiết nằm trong mục 2 và JSON report gitignored. |
| Dòng 17 — "Kiểm tra tên khác nhưng đúng trách nhiệm, sai delegation và kết quả biên dịch lỗi. Thử bàn phím, cảm ứng và resume." | **Giữ mở** (ghi chú phần code đã đạt offline) | Phần chấm code đã chạy thật đủ: free rename 60/60 AC, contract type rename 60/60 bị structural ghim tên chặn (finding quan trọng), sai delegation 60/60 WA hành vi, CE 4/4 `COMPILE_ERROR`. Nhưng vế cuối "bàn phím, cảm ứng và resume" là `NOT_RUN` (UI web/Android). Chỉ nên tách/tick sau khi UI kiểm bàn phím/cảm ứng/resume. |
| Dòng 18 — "Đủ 60 tổ hợp gắn bằng chứng 52. Phản hồi chỉ đúng pha, bài chuyển giao không phụ thuộc học thuộc lời giải." | **Giữ mở** | Vế "60 tổ hợp" chạy thật offline đạt 60/60, phản hồi đúng pha (60/60 run không `phaseC`, 0 rò sentinel), transfer không lộ tên mẫu đạt; **nhưng** vế bắt buộc "gắn bằng chứng 52" (G6 go-judge + Spring) là `NOT_RUN`, local port theo `JUDGING-003` không thay được bằng chứng 52. |
| Dòng 26 — "Yêu cầu giải thích tại sao chọn mẫu trước khi xem tên. Dùng tình huống khác miền để tách ghi nhớ tên khỏi khả năng vận dụng." | **Đề xuất tick có ghi chú phạm vi fixture** (hoặc giữ mở nếu yêu cầu gate UI bắt buộc) | 15/15 tình huống khác miền (`pattern-transfer-scenarios-v1.json`) yêu cầu giải thích cơ chế/trách nhiệm trước khi nêu tên mẫu và không chứa tên pattern trong prompt VI/EN (kiểm bằng regex case-insensitive). Phạm vi đã chứng minh là fixture nội dung; nếu checklist được hiểu là phải có UI chặn hiển thị tên mẫu tới khi học viên giải thích thì giữ mở phần UI (`NOT_RUN`). |
| Dòng 27 — "TC-69 · Có 15 tình huống chuyển giao và 60 tổ hợp ngôn ngữ. Mỗi bài có kiểm tra hành vi và ví dụ dùng mẫu sai dù vẫn biên dịch." | **Đề xuất tick (phạm vi chấm thật offline local toolchain)** | Đủ 15 tình huống chuyển giao và 60 tổ hợp ngôn ngữ chạy thật đủ 4 runtime (60/60 reference submit AC, 60/60 run AC); 15/15 bài có mutant hành vi sai sau biên dịch (`WA`, không phải `CE`, không phải `SKIPPED_STRUCTURAL_FAIL`) và bổ sung 60/60 wrong-delegation WA sau biên dịch trên tất cả 15×4 ô. Kèm chú thích trung thực: 67/120 mutant gốc bị structural chặn trước biên dịch và bộ chạy là local port, chưa gắn bằng chứng 52. |
| Dòng 28 — "Bàn giao bằng chứng — Hồ sơ từng màn gồm mức gợi ý, ca vòng đời, quyền xem phản hồi và kết quả chấm thực." | **Đề xuất tick kèm ghi chú hạn chế nội dung gợi ý** (nếu chấp nhận mô tả hành vi thật của domain) | Hồ sơ 15 màn đã có ca vòng đời (A/B/C totalCount + behavior invariant), quyền xem phản hồi (đã kiểm `publicDesignPatternSpec`, `publicRecord`, `sanitizeDesignPatternPreview` và run/submit thật) và kết quả chấm thực 4 runtime. Về "mức gợi ý": đã ghi chính xác hành vi domain thật (3 tầng `nudge/diagram/solution` + star cap 1 của tầng `solution`, không có mảng `hints` hay prose từng tầng trong manifest và `editorial` công khai ngay). Nếu PO yêu cầu bắt buộc phải có nội dung gợi ý chữ từng tầng thì giữ mở riêng phần bổ sung nội dung hint ở content/authoring. |

Ghi chú khi đánh dấu hoàn thành các đề xuất trên: cần tắt/giữ trạng thái chưa chứng nhận G6 đúng nguyên tắc "Khi không đạt — Tắt đúng probe bị lỗi và đánh dấu chưa chứng nhận, không tự cho qua điểm" — tức **không gán nhãn certified G6 / bằng chứng 52** cho kết quả local port này.

### Ghi chú đối chiếu cho Phase 64 (không sửa file Phase 64)

- Mục đạt (phạm vi offline local 4 runtime): reference Strategy tách được giỏ–chính sách (`CartPricer` không branch tier, không `new` policy cụ thể, delegate `.calculate()`); đổi chính sách bằng `setStrategy` trên cùng instance mà không sửa code giỏ được Phase B kiểm trực tiếp và chạy `AC` 4/4 runtime; 4 giá trị `900, 850, 935, 1000` khi gọi trực tiếp reference qua probe driver bổ sung đều tính đúng (`4/4` assert AC trên 4 runtime); biến thể chỉ đổi chính sách sai bị `WA/FUNCTIONAL_PARITY_FAILED` 4/4.
- Mục chưa đạt về dữ liệu manifest (cần chủ content quyết định bổ sung, audit không sửa content): manifest `10-strategy-dynamic-pricing/problem.json` hiện chỉ chứa expected `850` (`testcases[1]`), thiếu các ca có sẵn `900` (9 món), `935` (11 món) và `1000` (chính sách thường 10 món) trong `samples`/`testcases` lẫn expected assert tương ứng trong driver. Ngoài ra `design_pattern` executor hiện không nạp `testcases` JSON vào stdin/driver nên muốn manifest chấm đúng bộ số TC-64 thì phải thêm assert tương ứng vào `phaseA.driver` (hoặc phase public tương ứng) chứ không chỉ thêm phần tử JSON `testcases`.
- Các mục checklist Phase 64 liên quan thao tác UI ("cho đánh dấu nhánh thay đổi", "truyền chính sách vào giỏ hàng" bằng thao tác trên sơ đồ, chấm ghép thẻ theo graph isomorphism, "khi một hàm đơn giản đã đủ" kiểm diễn giải của người học) và chứng nhận G6/52 đều **chưa được chứng minh** trong audit này → giữ mở (`NOT_RUN`).

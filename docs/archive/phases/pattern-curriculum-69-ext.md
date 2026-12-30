<!-- layout: historical -->

# Bàn giao mở rộng chương trình mẫu thiết kế Phase 69 (pattern-69-ext)

Tài liệu này mô tả bằng chứng đo thật cho ba hạng mục checklist ứng viên `tick` (chỉ số 0, 2, 3 theo thứ tự các dòng `- [ ]` trong tệp checklist Phase 69) và phần bằng chứng cục bộ từng phần cho hạng mục chỉ số 1 — hạng mục chỉ số 1 **bắt buộc giữ `action: "open"`** vì "bằng chứng 52" / G6 / `test:patterns:live` trên Linux go-judge là `NOT_RUN`.

Mọi bài chạy mã và module trình duyệt đều được lấy từ cây sạch `git archive HEAD` (đã chứa commit `7e41e52` về short-circuit khi Phase A thất bại và commit `7cef7ad` của TC-64). Thư mục làm việc hiện tại đang có các tệp bẩn thuộc phiên khác ở `packages/judge-patterns/src` (executor, harness, preview), `apps/web/src/components/pattern-studio/verdict.mjs` và `tests/spec-models/domain/feedback-states.mjs`; vì vậy tuyệt đối không chạy executor hay phục vụ module trình duyệt từ các bản bẩn đó.

## 1. Phạm vi, khác biệt với TC-69 và ranh giới `NOT_RUN`

### 1.1 Khác biệt với TC-69 (không trùng lặp, không mâu thuẫn)

Bằng chứng Phase 69 trước đó đã được mô tả trong [docs/pattern-curriculum-tc69.md](../../pattern-curriculum-tc69.md) và kiểm bởi `tests/infra/pattern-curriculum-tc69.test.mjs` (không sửa tệp này). Phần mở rộng `pattern-69-ext` bổ sung những gì TC-69 chưa chứng minh hoặc để `NOT_RUN`:

1. **Bàn phím, cảm ứng giả lập và resume trên DOM Chromium thật**: TC-69 để bàn phím/cảm ứng/resume và gate UI ngoài phạm vi chạy DOM; ở đây ta chạy `page.keyboard.press` (`Tab`, `ArrowDown`, `ArrowUp`, `Space`, `Enter`, `Control+A`, `Control+End`, `Control+Enter`, `Control+Shift+Enter`, `End`), ngữ cảnh `hasTouch: true` với `page.tap` / `page.touchscreen.tap`, và các lần `page.reload()` đọc lại `localStorage` thật của trình duyệt, kết hợp các thành phần sạch thật của HEAD.
2. **Gate giải thích trước khi xem tên mẫu + ngân hàng 6 tình huống khác miền**: module pure mới `apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs` với thước chấm luật tất định (`rule-based-deterministic-not-llm`) và ánh xạ trách nhiệm (responsibility mapping), kiểm chứng cả trong Node lẫn luồng phím thật trên Chromium DOM.
3. **Bảng hồ sơ đầy đủ 15 màn (`screenProfiles`)**: mỗi hồ sơ có `hintTiers` lấy từ miền thật, `lifecycleCases` đủ 7 ca được cross-check với lượt chạy 4 runtime thật hoặc DTO/`verdictState` thật, `feedbackAccess` (pre-run / post-run / post-submit, owner / non-owner, bộ quét canary kín) và `realGradingResult` tổng hợp xuyên runtime tất định.

### 1.2 Ranh giới phạm vi và `NOT_RUN`

| Phạm vi / hạng mục | Trạng thái | Lý do và giới hạn |
| --- | --- | --- |
| Cổng chấm cục bộ dùng trong bản mở rộng | `local-toolchain-port` trên Windows host (`JUDGING-003`) | `createPatternExecutor` với port `createLocalPatternPort()` từ cây sạch gọi trực tiếp MinGW g++, Python 3.14, Zulu 25 (`javac`/`java` 25.0.2) và Node trên máy host; không có seccomp/cgroups. Phiên bản đầy đủ từng toolchain lưu tại `scope.toolchain` trong JSON bằng chứng (chỉ chuỗi phiên bản, không lưu đường dẫn tuyệt đối). |
| Bằng chứng 52 / G6 (`test:patterns:live` trên Linux go-judge + Spring) | `NOT_RUN` | Không chạy go-judge Linux, không chạy Spring live; vì vậy hạng mục checklist chỉ số 1 giữ `open`. Linux external sandbox cũng là `NOT_RUN` / `NOT_RUN_EXTERNAL_SANDBOX`. |
| Chấm mã nguồn không tin cậy qua local port | `NOT_RUN` | Theo `JUDGING-003`, local port spawn trực tiếp trên host; chỉ chạy reference/starter của repo và các biến thể hữu hạn do kiểm thử tự dựng. |
| Nghiên cứu chuyển giao / hiểu biết giải thích của học viên con người | `NOT_RUN_HUMAN_STUDY` | Thước giải thích chỉ là chấm luật tất định (không phải LLM và không phải nghiên cứu nhận thức con người). |
| Thiết bị cảm ứng vật lý, Android, `adb`, emulator | `NOT_RUN` | Chỉ dùng Playwright Chromium `hasTouch` emulation (`touchEmulation` là `playwright-hasTouch-chromium`); tuyệt đối không chạm `adb` hay emulator. |
| TalkBack hoặc bất kỳ trình đọc màn hình (screen reader) nào | `NOT_RUN` | Không có TalkBack/screen reader trong phạm vi đo; không suy diễn từ DOM thành kiểm thử screen reader. |
| GitHub Actions CI | `NOT_RUN_CI` | Không push, không tạo PR, không chạy CI remote. |

Quy ước chuỗi ký tự an toàn của đợt làm việc (cấm cặp ký tự gồm nguyên âm có dấu `U+1EDD` hoặc `U+1EDF` theo sau bởi chữ cái ASCII viết hoa `I`) được kiểm bằng biểu thức chính quy trên cả tệp này, mã nguồn và JSON đề xuất — kết quả 0 kết quả khớp.

## 2. Hạng mục 0 — Tên khác đúng trách nhiệm, sai delegation, lỗi biên dịch, bàn phím/cảm ứng/resume

### 2.1a Đổi tên khác nhưng đúng trách nhiệm: phân biệt tên tự do và tên hợp đồng ghim

Kiểm tra `structuralRules` của 15 manifest trong `content/problems/design-patterns` cho thấy hai lớp định danh khác nhau:

- **Định danh tự do (non-contract)** không nằm trong danh sách tên khai báo bắt buộc của rule `require_declarations`: trường trạng thái phụ / định danh tự do được đổi tên bằng bộ dựng `buildFreeIdentifierVariant` của TC-69. Kết quả đo thật trên 4 runtime (`cpp`, `python`, `java`, `javascript`, lấy từ `PATTERN_RUNTIMES`):
  - Tổng ô: **60/60 `AC`**, **60/60 đạt cả Phase A, B, C**, **0/60 bị chặn cấu trúc** (mỗi runtime 15/15 `AC`).
  - 60/60 ô thực sự đổi ít nhất một tên: số tên đổi mỗi ô dao động từ **1 đến 6**; tên hợp đồng, chữ ký phương thức và lời gọi ủy quyền giữ nguyên.
- **Tên lớp hợp đồng (`abstractOrInterface[0]` trong `require_declarations`)**: đổi tên bằng `buildContractTypeVariant` cho kết quả thật:
  - **60/60 `WA` với `reasonCode: "MISSING_REQUIRED_DECLARATION"`** (không phải `CE`), chặn ngay ở phân tích cấu trúc trước khi biên dịch.
  - **60/60** cả ba pha `phaseA`, `phaseB`, `phaseC` đều có `reasonCode: "SKIPPED_STRUCTURAL_FAIL"` và `passed: false`.
  - Số rule cấu trúc rớt cùng lúc trên mỗi ô là 1 hoặc 2: ngoài rule `require_declarations` (tên dạng `declare-*-types`), một số ô rớt thêm rule ủy quyền (`pricer-delegates-to-strategy`, `context-delegates-to-state`, v.v.) vì biểu thức kiểm tra ủy quyền cũng tham chiếu tới tên hợp đồng vừa bị đổi (phân bố 20 tổ hợp rule trên 60 ô ghi đầy đủ trong `item0.summary.contractTypeRename.failedRuleIdsDistribution`).

**Kết luận trung thực về "tên khác nhưng đúng trách nhiệm"**: với bộ chấm code hiện tại, tên hợp đồng được manifest ghim nên đổi tên lớp hợp đồng **không** được chấm tương đương vai trò (bị chặn ở `MISSING_REQUIRED_DECLARATION`); đổi tên tên tự do không ghim mà giữ đúng trách nhiệm/ủy quyền thì đạt AC 60/60. Khả năng chấm tương đương vai trò theo đồ thị (đổi nhãn node, đảo thứ tự mảng và tọa độ vẫn đẳng cấu, sai loại cạnh thì không đẳng cấu) hiện chỉ có trong teaching model `matchStrategyRoleGraph` của `tests/spec-models/domain/pattern-scenarios/strategy-teaching.mjs` — ở đây đã đo `relabeledPermutedNodesIsomorphic` là `true` và đồ thị sai loại cạnh `isomorphic` là `false`, nhưng đó là mô hình dạy học, không phải bộ chấm AST code. File phân tích cấu trúc `packages/judge-patterns/src/structural-analyzer.ts` và mọi manifest `problem.json` được giữ nguyên tuyệt đối.

### 2.1b Sai delegation trên 4/4 runtime (ba biến thể, tránh nhiễu FINDING-65)

`FINDING-65` là hiện tượng dương tính giả của phân tích cấu trúc theo kiểu danh nghĩa (nominal) khi mã idiomatic dùng duck typing / Protocol cấu trúc / closure factory không kế thừa lớp trừu tượng. Để phép đo nhắm đúng lỗi delegation, cả ba biến thể dưới đây **giữ nguyên kế thừa nominal và số lớp con** của reference:

| Biến thể sai delegation | Cách dựng | Kết quả thật đo được | Rule / reasonCode chính xác | Short-circuit và preview |
| --- | --- | --- | --- | --- |
| Sai đối số khi ủy quyền (`wrongDelegationArg`) | Giữ nguyên lời gọi qua collaborator nhưng truyền `qty + 1` thay cho `qty` (bộ dựng của TC-69) | **60/60 qua cấu trúc** (0 rule fail) rồi **60/60 `WA` `FUNCTIONAL_PARITY_FAILED`** (cpp 15/15, python 15/15, java 15/15, javascript 15/15) | `reasonCode: "FUNCTIONAL_PARITY_FAILED"` ở Phase A | **60/60** Phase A `passed: false`, Phase B và C `passed: false` với `SKIPPED_PHASE_A_FAILED`, `extensionPointsVerified` vắng mặt 60/60 |
| Mất lời gọi ủy quyền đa hình (`missingPolymorphicCall`, màn Strategy) | `CartPricer` trả thẳng tích số lượng đơn giá, không gọi strategy port | **4/4 runtime** bị chặn cấu trúc đúng 1 rule duy nhất, `WA` với `MISSING_COMPOSITION_DELEGATION` | Rule duy nhất fail: `pricer-delegates-to-strategy` | A/B/C đều `SKIPPED_STRUCTURAL_FAIL`, không biên dịch |
| Bypass hợp đồng sang lớp cụ thể (`bypassToConcrete`, màn Strategy) | `CartPricer` khởi tạo trực tiếp `BulkDiscountPricing` và gọi trên đó | **4/4 runtime** bị chặn cấu trúc đúng 1 rule duy nhất, `WA` với `TIGHT_CONCRETE_COUPLING` | Rule duy nhất fail: `pricer-decoupled-from-concrete-strategies` | A/B/C đều `SKIPPED_STRUCTURAL_FAIL`, không biên dịch |

Lưu ý số ca Phase A của biến thể `wrongDelegationArg`: Phase A là phép so khớp toàn bộ vector hành vi công khai nên `phaseA.passed` là `false` trên 60/60 ô, nhưng `passedCount` từng ca con có thể khác 0 (đo được các giá trị 0, 1, 2, 4 tùy số ca công khai của từng màn nhạy với sai lệch `qty`). Điều kiện short-circuit bắt buộc là `phaseA.passed === false` cùng B/C `SKIPPED_PHASE_A_FAILED`, và điều này đạt 60/60.

Thêm probe `purpose` là `run` cho biến thể sai đối số trên màn Strategy (4/4 runtime): tất cả đều `WA` (`FUNCTIONAL_PARITY_FAILED`), preview **chỉ có `phaseA` và `phaseB`** (`hasPhaseCInPreview` là `false` 4/4), Phase A fail và Phase B `SKIPPED_PHASE_A_FAILED` 4/4, không có `extensionPointsVerified` 4/4, và `behavioralSummary.publicPassed` bằng đúng tổng `passedCount` đã thực thi của A+B (4/4).

### 2.1c Kết quả biên dịch lỗi (CE) và short-circuit theo hợp đồng `7e41e52`

Tiêm đuôi cú pháp lỗi riêng từng ngôn ngữ vào sau reference solution rồi chạy executor thật:

| Chỉ số đo thật (submit) | Giá trị đo được |
| --- | --- |
| Tổng ô / số ô `CE` | **60 / 60** (mỗi runtime 15/15: cpp, python, java, javascript) |
| `reasonCode` cấp bản ghi | `{"COMPILE_ERROR": 60}` — đo từ executor thật, không hardcode kỳ vọng |
| `passed` cấp bản ghi | **0** trên 60/60 ô (`total` bằng số check cấu trúc + 3, ví dụ 7 trên màn 01) |
| Structural checks chạy trước compile | **60/60** tất cả rule cấu trúc đều pass trước khi gọi compiler (thân chương trình đúng cấu trúc, lỗi nằm ở đoạn khai báo hỏng tiêm thêm ở cuối) |
| Phase A / B / C trong preview | **60/60** cả ba pha `passed: false` với `reasonCode: "SKIPPED_COMPILE_ERROR"` (không có pha nào chạy body) |
| `extensionPointsVerified` | Vắng mặt **60/60** (không xuất hiện trong `behavioralSummary`) |
| `verdictState` từ `feedback-states.mjs` trên DTO `publicRecord` thật | `code` là `"CE"` trên 60/60 ô |

Probe `purpose` là `run` với cùng mã lỗi biên dịch trên Strategy: **4/4** trả `CE`/`COMPILE_ERROR`, preview **không chứa `phaseC`** 4/4, `phaseA`/`phaseB` đều `SKIPPED_COMPILE_ERROR` 4/4 và không có `extensionPointsVerified` 4/4.

Vì sao preview CE và Phase A fail vẫn có key B (và C khi submit) với trạng thái skipped thay vì xóa hẳn key: giao thức frame của harness và bộ dựng preview giữ số khung cố định để bộ đọc kết quả kiểm được tính đầy đủ; bản thân thân lệnh (body) của pha bị chặn **không chạy**. Thành phần sạch `renderPatternVerdict` của HEAD (đã dùng trong DOM thật) hiển thị các pha này bằng thẻ có `data-status="not-run"`, lớp `cn-ps-phase-card skipped`, nhãn trạng thái `Chưa chạy` (khi locale là `vi`) và phần meta chứa nguyên văn mã lý do bắt đầu bằng `SKIPPED_` — kiểm thử DOM đã assert từng thuộc tính này trên cả ba kịch bản CE, lỗi cấu trúc starter và Phase A fail short-circuit, đồng thời kiểm chứng không có huy hiệu `extensionPointsVerified` trên các thẻ bị skip.

### 2.1d Bàn phím, cảm ứng và resume trên Chromium DOM thật

#### Cách dựng môi trường DOM và ranh giới harness so với production

- Origin ảo `http://pattern69ext.test`, chặn bằng Playwright `context.route` cho mọi request. **0 socket lắng nghe** được tạo (không mở HTTP server cục bộ), **port 8888 không dùng**, 0 request ra ngoài origin ảo, 0 request module thất lạc và 0 `pageerror` trên cả context desktop lẫn context cảm ứng.
- Module ES được phục vụ từ cây sạch dưới `apps/web/src` sau kiểm tra containment đường dẫn. Endpoint chấm ảo `/__grade` trên chính origin ảo được chặn trong tiến trình Node kiểm thử, chạy executor thật (`createPatternExecutor` + `createLocalPatternPort`) rồi bọc kết quả bằng `domain.publicRecord(..., true)` trước khi trả JSON cho trình duyệt. Đây là đường gọi trực tiếp tới executor trong Node, **không phải** HTTP server API hay Spring live (`Spring live: NOT_RUN`).
- **Các thành phần production sạch thật được dùng trực tiếp trong DOM**:
  - `createHintPanel`, `HINT_TIERS`, `buildHintContent` từ `apps/web/src/features/game/hint-panel.mjs` (tệp sạch).
  - `renderPatternVerdict` từ `apps/web/src/components/pattern-studio/verdict.mjs` — bản **cây sạch HEAD** (bản trong thư mục làm việc đang bẩn nên không dùng).
  - `verdictState`, `patternViolations`, `retainBestStars`, `starsSummary` từ `tests/spec-models/domain/feedback-states.mjs` — bản **cây sạch HEAD** (bản thư mục làm việc đang bẩn).
  - `setLocale` từ `apps/web/src/core/i18n/i18n.mjs` đặt `vi` để chuỗi trạng thái xác định.
  - `domain.publicDesignPatternSpec`, `domain.publicProblem`, `domain.publicRecord` từ `apps/api/src/domain/validation.cjs` chạy phía Node route để tạo dữ liệu public chuẩn.
- **Phần là focused DOM harness (không phải production mount)**:
  - Khung trang, các radio tình huống/lựa chọn/thẻ lực, ô giải thích, ô code và các nút Run/Submit được dựng trong harness test để điều khiển module pure `curriculum-exploration.mjs` mới. Không mount `workspace-view.mjs` hay toàn bộ `level-view.mjs`. Quy ước phím tắt được bám đúng mã sản xuất đã đọc từ `apps/web/src/features/game/level-view.mjs`: `Ctrl+Enter` chạy Run, `Ctrl+Shift+Enter` chạy Submit (test tĩnh cũng xác nhận hai nhánh này có trong mã nguồn sạch của `level-view.mjs`).

#### Kết quả bàn phím đo thật (0 mismatch so với trạng thái kỳ vọng ở từng bước)

| Thao tác bàn phím thật | Phần tử / miền áp dụng | Kết quả đo được |
| --- | --- | --- |
| Focus nút mở tên + `Enter` trước khi giải thích (sau khi tab điều hướng) | Gate tên mẫu | Từ chối với `JUSTIFICATION_REQUIRED_BEFORE_NAME_REVEAL`, `patternNameVisible` vẫn `false`, vùng tên mở rỗng |
| `Control+A` + `keyboard.type` + `Control+Enter` trong ô giải thích | Ô giải thích | Chuỗi toàn khoảng trắng → `JUSTIFICATION_WHITESPACE_ONLY`; `vì nó tốt` → `JUSTIFICATION_TOO_SHORT`; tên `Strategy` → `JUSTIFICATION_PATTERN_NAME_ONLY`. Cả 3 lần tên mẫu vẫn ẩn; serialized view model không chứa tên `Strategy` (VM chỉ mang `justificationLength`, không echo `justificationDraft` thô) |
| `Space` trên radio thẻ lực + `ArrowDown` nhiều bước (kiểm từng bước) | Nhóm radio thẻ lực gốc của trình duyệt | Mỗi `ArrowDown` đổi radio checked sang đúng phần tử kế tiếp trong mảng; trạng thái domain `selectedForceTag` khớp từng bước. Khi chọn thẻ sai với giải thích hợp lệ → `JUSTIFICATION_FORCE_TAG_MISMATCH` |
| `Space` + `ArrowDown` trên nhóm radio lựa chọn trách nhiệm | Radio lựa chọn gốc | Chọn distractor vị trí 1 kèm giải thích hợp lệ → gate đạt, nhãn tên hiện sau gate nhưng `data-correct="false"` và thông báo bắt đầu bằng `RESPONSIBILITY_MISMATCH`. Sau đó bấm `ArrowDown` hai lần tới option đúng (`log-opt-3`) rồi `Control+Enter` → `data-correct="true"`, trạng thái `RESPONSIBILITY_MATCH_OK` |
| `ArrowDown` trên nhóm radio kịch bản rồi chuỗi `Space`/`ArrowDown` hoàn toàn bằng bàn phím cho kịch bản thứ hai | Chuyển sang tình huống phòng khám (`cross-clinic-appointment-notices`) | `scenarioId` đổi đúng sang kịch bản 2, nhãn tên cũ bị ẩn lại ngay (`patternNameVisible: false`); sau khi chọn đúng `forceTag`, đúng option cuối (vị trí 4/4) và nhập giải thích hợp lệ bằng phím → hiện tên `Observer`, ánh xạ trách nhiệm đúng (`choiceCorrect: true`) |
| `Space` trên nút bước (`step-btn-1`) | Chọn bước học | `stepId` chuyển sang `edit-and-run-code` |
| Focus `hint-tier-nudge`, `ArrowDown`, `Space`; sau đó `End` trên nút hint | `createHintPanel` thật | `ArrowDown` chuyển focus thật sang nút `hint-tier-diagram`; `Space` mở tier `diagram` (`aria-pressed="true"`), `getOpenedTiers()` và `state.hintTiers` đều là `['diagram']`. Phím `End` trên nút `solution` giữ focus tại nút cuối `hint-tier-solution` |
| `Control+A`, `keyboard.insertText` reference, `keyboard.type` marker rồi `Control+Enter` trên textarea code | Editor code harness | Chạy Run thật trả `AC`, DTO `purpose` là `run`, `verdictState` là `AC`, `effective-stars` vẫn `0` vì Run không cho sao; `renderPatternVerdict` chỉ render đúng 2 thẻ `phaseA`, `phaseB` (`data-status="completed"`), **0 thẻ `phaseC`**, không có huy hiệu OCP. Node route ghi nhận sha256 source chấm bằng đúng sha256 draft đã sửa và khác sha256 starter |
| `Tab` hai lần từ textarea code (`run-btn` rồi `submit-btn`) + `Enter` | Nút Run/Submit bằng phím | Submit thật trả `AC`, render 3 thẻ A/B/C `completed` với badge `PASS`, có `extensionPointsVerified`, `raw-stars` là 3 và `effective-stars` là 3 khi mới chỉ mở hint `diagram` |
| Focus `hint-tier-solution`, `End`, `Enter` (hộp thoại xác nhận được chấp nhận bằng handler `dialog`) | Mở mức lời giải qua hint panel thật | Mức `solution` mở, `retainBestStars`/`starsSummary` thật cập nhật `effective-stars` từ **3 xuống 1** trong khi `raw-stars` vẫn giữ **3**; meta trong `localStorage` ghi nhận `hintTiers` có `solution` |
| `Control+End` + `keyboard.type` đuôi lỗi cú pháp + `Control+Shift+Enter` | CE thật + `renderPatternVerdict` thật | Trả `CE`/`COMPILE_ERROR`, `verdictState` là `CE`; 3 thẻ A/B/C đều `data-status="not-run"`, có class `skipped`, badge `Chưa chạy`, meta chứa `SKIPPED_COMPILE_ERROR`, không có `extensionPointsVerified` |
| `Control+A` + `insertText(starter)` + `Control+Shift+Enter` | Lỗi cấu trúc từ starter | Trả `WA` (mã lý do `MISSING_REQUIRED_DECLARATION`), 3 thẻ `not-run` với `SKIPPED_STRUCTURAL_FAIL`; thành phần thật render các mục `li.cn-ps-rule.fail` và `patternViolations` trả số lượng violation lớn hơn 0 khớp số rule fail |
| `insertText` biến thể sai delegation + `Control+Shift+Enter` | Phase A fail short-circuit thật | `WA`/`FUNCTIONAL_PARITY_FAILED`, `verdictState` là `WA`; DOM có đúng thứ tự thẻ `phaseA` (`completed`, badge `FAIL`), `phaseB` và `phaseC` (`not-run`, meta `SKIPPED_PHASE_A_FAILED`), `hasExtensionPointsVerified` là `false` |

#### Kết quả cảm ứng giả lập (touch emulation) và ranh giới phần cứng

- Ngữ cảnh trình duyệt riêng biệt với `hasTouch: true`, `isMobile: true`, viewport `390x844`. Đo trong trang được `navigator.maxTouchPoints > 0` và ghi nhận kết quả `matchMedia('(pointer: coarse)')`.
- Chuỗi thao tác bằng `page.tap(...)` và `page.touchscreen.tap(x, y)` (tọa độ tâm lấy từ `boundingBox()` thật):
  1. Tap nhãn kịch bản 0, tap nhãn lựa chọn trách nhiệm đúng, tap nhãn thẻ lực đúng → `selectedOptionId` và `selectedForceTag` trong state khớp radio đã tap.
  2. Tap vào ô giải thích để focus bằng chạm, nhập văn bản giải thích bằng `keyboard.insertText` (sự kiện nhập văn bản thật sau khi chạm focus), rồi tap bằng `touchscreen.tap` vào nút gửi giải thích → gate đạt, nhãn tên `Strategy` xuất hiện, `data-correct="true"`.
  3. Tap vào ô code, chọn toàn bộ và thay draft bằng reference kèm marker riêng của phiên chạm (`// touch-emulated-draft-69`), tap nút Run bằng `page.tap` → `AC` thật (preview chỉ A/B, không `phaseC`) và Node xác nhận source chấm trùng sha256 draft đã chạm nhập. Tiếp tục tap Submit bằng `touchscreen.tap` → `AC`, `effective-stars` là 3.
- Nhãn phạm vi bắt buộc ghi kèm: `touchEmulation` = `playwright-hasTouch-chromium`; thiết bị cảm ứng vật lý `physicalTouchDevice: NOT_RUN`; TalkBack `talkBackScreenReader: NOT_RUN`; mọi trình đọc màn hình khác `anyScreenReader: NOT_RUN`.

#### Resume sau reload trang: cái gì tồn tại và cái gì không

Định dạng khóa draft dùng đúng công thức `gameCodeDraftKey` của `apps/web/src/features/game/level-view.mjs` (tiền tố `codenavi:game:code:draft:v2` rồi các đoạn domain, uid, level, revision, runtime được mã hóa URI), đã đối chiếu bằng cách trích các hàm pure tạo khóa từ mã nguồn sạch của `level-view.mjs` chạy trong `node:vm` và so sánh chuỗi khóa bằng nhau trên 4 bộ scope đặc biệt (kể cả dấu cách, dấu gạch chéo, `+`, `:`, `#`, `?`, `;`).

| Loại dữ liệu | Có lưu qua reload không | Nơi lưu và cách kiểm chứng |
| --- | --- | --- |
| Văn bản code draft thô (`draftText`) | **Có, giữ nguyên 100% ký tự** | Lưu tại chính khóa `patternCodeDraftKey(scope)` (giá trị là chuỗi source thô, cùng convention ghi giá trị thô); đọc lại sau reload bằng cả `inputValue` lẫn `state.draftText` |
| Phạm vi (`levelId`, `revisionId`, `runtimeId`) | Có (trong meta) và bắt buộc khớp | Nằm trong `meta.scope` của JSON tại `patternCurriculumMetaKey(scope)`; model pure từ chối nếu lệch bất kỳ trường nào với mã `DRAFT_SCOPE_MISMATCH` (đã kiểm trong 60/60 ca model lẫn test riêng) |
| `stepId` bước học hiện tại | **Có** | Sau reload khôi phục đúng giá trị `edit-and-run-code` đã chọn trước đó |
| Các mức gợi ý đã mở (`hintTiers`) | **Có** | Khôi phục đúng tập tier trước reload vào cả `state.hintTiers` lẫn `hintPanel.getOpenedTiers()` thật của `createHintPanel`; các nút tương ứng có `aria-pressed="true"` |
| Lựa chọn `selectedOptionId`, `selectedForceTag` | **Có** (nếu thuộc bank hợp lệ của kịch bản) | Được kiểm lại danh sách option/tag hợp lệ khi hydrate; trạng thái radio checked khớp state |
| Bản nháp giải thích đang gõ dở (`justificationDraft`) | **Có** | Trước khi gate đạt vẫn giữ nguyên văn chuỗi nháp sau reload, nhưng tên mẫu vẫn bị ẩn (`patternNameVisible: false`, `patternName: null`, vùng tên mở rỗng) |
| Trạng thái đã qua gate (`justificationAccepted`, `patternNameVisible`) | **Chỉ giữ tính nhất quán** | Chỉ khôi phục hiển thị tên khi **cả hai** cờ trong meta đều `true`; meta cố tình sửa `patternNameVisible` thành `true` nhưng `justificationAccepted` là `false` vẫn bị ép ẩn tên (60/60 ca kiểm giả mạo model và test riêng). Reload sau khi đã đạt gate giữ nguyên `justificationAccepted: true` và hiển thị đúng tên |
| Chuỗi tên mẫu (`patternName`, `revealedLabel`) trong meta `localStorage` | **Không lưu** | `serializeCurriculumMeta` không ghi trường tên và cũng không chứa văn bản code draft; tên chỉ được suy ra lại từ bank trong bộ nhớ khi hydrate thấy cờ gate đã đạt |
| Trạng thái run đang bay (`runInFlight`) | **Không bao giờ lưu, luôn reset `false`** | Đã kiểm chứng bằng cách cho một request Run bắt đầu, giữ promise ở route handler cho tới khi `state.runInFlight === true` rồi reload trang khi lượt chạy còn dở: sau hydrate `runInFlight === false` (meta JSON không chứa khóa `runInFlight`). Request cũ bị hủy có kiểm soát nên không spawn tiến trình biên dịch thừa và không để lại tiến trình con treo |
| Lần chấm gần nhất / preview verdict | **Không tự chạy lại sau reload** | Số lượt gọi chấm ghi ở Node (`gradeQueues.length`) đứng yên tuyệt đối qua reload — reload không tự submit hay tự run |
| Việc chạy sau khi resume có dùng đúng draft đã khôi phục không | **Có, chạy đúng draft đã khôi phục** | Sau reload trên, nhấn `Control+Enter` mà không sửa gì thêm: executor chạy thật ra `AC`, sha256 của source tới executor bằng đúng sha256 của draft marker trước reload và **khác** sha256 starter template, số lượt chấm tăng đúng thêm 1 |

**Phát hiện quan trọng về view sản xuất (`FINDING-P69-PATTERN-DRAFT-NOT-LOCALSTORAGE`)**: audit mã nguồn sạch `level-view.mjs` cho thấy khai báo `patternDrafts = new Map()` ở dòng 381 và các lệnh `patternDrafts.set(...)` ở các dòng 862, 865, 890, 897, 910 **không dòng nào** gọi `localStorage` hay hàm ghi draft dùng chung (`writeGameDraft`) — các lệnh gọi `draftStorageKey(...)` ở các dòng 1253, 1329, 1332 thuộc luồng lưu khác không phải code draft của pattern. Nghĩa là trên view sản xuất hiện tại, bản nháp code pattern chỉ sống trong bộ nhớ theo từng runtime trong phiên mount và sẽ mất khi reload trang. Vì các tệp view sản xuất không nằm trong quyền sửa của nhiệm vụ này, bằng chứng resume ở đây được gán trung thực cho **harness + module `curriculum-exploration.mjs`**, không gán nhầm cho production view (trường `lifecycleCases["draft-resume"].productionLevelViewDraftResumeNative` trong JSON ghi rõ `NOT_IMPLEMENTED_FOR_PATTERN_DRAFTS_IN_MEMORY_MAP_ONLY`).

## 3. Hạng mục 2 — Giải thích trước tên mẫu và tình huống khác miền

### 3.1 Module pure và thước chấm tất định (`rule-based-deterministic-not-llm`)

Module `apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs` không có bất kỳ `import` nào, không gọi module nền `node:`, không truy cập `document`/`window`/`localStorage`/`fetch`/`process.env`/`Math.random`/`Date.now` trong mã thực thi (được kiểm bằng test purity trên mã nguồn sau khi bỏ chú thích và gate `boundaries.mjs` cho quy tắc `web-domain-leaf`/`web-http-only`).

Thứ tự kiểm tra cố định trong `JUSTIFICATION_RUBRIC.checkOrder` (dừng ở điều kiện thất bại đầu tiên):

1. `JUSTIFICATION_EMPTY` — giá trị chưa truyền hoặc chuỗi rỗng.
2. `JUSTIFICATION_WHITESPACE_ONLY` — sau khi cắt khoảng trắng hai đầu vẫn rỗng.
3. `JUSTIFICATION_PATTERN_NAME_ONLY` — văn bản có nhắc tên mẫu mục tiêu (không phân biệt hoa thường) và sau khi loại tên mẫu cùng các từ khung chung (`pattern`, `design`, `mẫu`, `thiết kế`, `tôi chọn`, `tôi`, `chọn`, `là`, `sử dụng`, `dùng` — biên từ dùng lớp ký tự chữ/số Unicode nên tách đúng chữ tiếng Việt có dấu) thì số ký tự chữ/số còn lại ít hơn `minNonNameLetters` (12). Vì vậy câu `vì nó tốt` không bị nhầm thành lỗi chỉ tên mẫu mà rơi đúng lỗi quá ngắn.
4. `JUSTIFICATION_TOO_SHORT` — sau khi cắt khoảng trắng dưới `minSubstanceChars` (40) ký tự hoặc ít hơn `minWords` (8) từ chứa ký tự chữ/số.
5. `JUSTIFICATION_FORCE_TAG_REQUIRED` — thiếu `forceTag` hoặc thẻ không thuộc `forceTagOptions` của kịch bản.
6. `JUSTIFICATION_FORCE_TAG_MISMATCH` — thẻ thuộc danh sách hợp lệ nhưng khác `expectedForceTag` của kịch bản.
7. `JUSTIFICATION_OPTION_REQUIRED` — thiếu `optionId`.
8. `JUSTIFICATION_OPTION_UNKNOWN` — `optionId` không tồn tại trong 4 lựa chọn của kịch bản.
9. Đạt → `JUSTIFICATION_ACCEPTED`: lúc này mới đặt `justificationAccepted: true`, `patternNameVisible: true`, gán `patternName` (có thể `null` với ca hàm thuần) và `revealedLabel`, đồng thời trả `choiceCorrect` và `mismatchReasonVi` (nếu chọn sai lựa chọn cơ chế thì vẫn mở khóa tên để học viên đối chiếu nhưng `choiceCorrect` là `false` kèm lý do sai lệch rõ ràng).

Hàm `revealCurriculumPatternName` là lệnh mở tên tường minh: nếu chưa `justificationAccepted` thì trả `ok: false` với mã `JUSTIFICATION_REQUIRED_BEFORE_NAME_REVEAL` và ép mọi trường tên về trạng thái ẩn; nếu đã đạt thì trả mã `PATTERN_NAME_REVEALED`.

Bảo đảm chống rò rỉ trước khi mở tên (`buildCurriculumViewModel` và chuỗi JSON pre-reveal):

- Luôn có trường `patternNameVisible: false`, `patternName: null` (trường null tường minh), `revealedLabel: null`.
- Không chứa `correctOptionId`, `expectedForceTag`, cờ `isCorrect` trên từng option, `forceRationaleVi` hay `mismatchReasonVi` của đáp án.
- Không đưa chuỗi `justificationDraft` thô vào view model (chỉ có `justificationLength`): học viên gõ thử tên mẫu vào ô nhập cũng không làm tên mẫu xuất hiện trong JSON view model hay `textContent` của panel (đã kiểm chứng cả trong Node lẫn Chromium DOM).
- Chuỗi JSON của session và view model trước reveal (nối hai chuỗi serialize độc lập) đã được kiểm chứa **0 lần xuất hiện** của toàn bộ 15 chuỗi `patternName` và 15 `patternId` trong 15 manifest, đồng thời không chứa `basePatternName` hay `revealLabel` của kịch bản. Lưu ý kỹ thuật: không nên bọc cả state trong một key tiếng Anh trùng tên mẫu (chẳng hạn key `state` chứa chuỗi con của tên mẫu `State`) rồi tìm substring mù trên chuỗi JSON đó.

### 3.2 Ngân hàng 6 tình huống khác miền và kết quả ánh xạ trách nhiệm

Sáu `domainTag` mới đều **không trùng bất kỳ `domainTag` nào trong 15 kịch bản của** `infra/release/pattern-transfer-scenarios-v1.json` (`domainTagOverlapWithTransferFixture` = 0, `distinctDomainTagCount` = 6, tất cả prompt đều dài tối thiểu 100 ký tự và dùng ngôn ngữ cơ chế/lực thay đổi thay vì lặp lại từ khóa miền bài gốc):

| STT | scenarioId | domainTag mới | Miền mới | Nhãn sau gate (chỉ hiện sau khi đạt) | Option đúng (đảo vị trí) | Force tag đúng |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | cross-logistics-route-policy | logistics-parcel-routing | Định tuyến bưu kiện liên tỉnh | Strategy (chỉ hiện sau khi gate đạt) | log-opt-3 (vị trí 3/4) | fx-swap-at-runtime |
| 2 | cross-clinic-appointment-notices | clinic-appointment-scheduling | Điều phối lịch hẹn phòng khám đa khoa | Observer (chỉ hiện sau khi gate đạt) | cln-opt-4 (vị trí 4/4) | fx-broadcast-change |
| 3 | cross-iot-sensor-frame-envelope | iot-sensor-telemetry-packaging | Đóng gói khung đo cảm biến IoT từ xa | Decorator (chỉ hiện sau khi gate đạt) | iot-opt-2 (vị trí 2/4) | fx-layered-wrappers |
| 4 | cross-game-reward-transactions | game-reward-grant-rollback | Phát và thu hồi thưởng sự kiện trong trò chơi | Command (chỉ hiện sau khi gate đạt) | gm-opt-1 (vị trí 1/4) | fx-queued-reversible-ops |
| 5 | cross-library-hold-phase-rules | library-hold-lifecycle-transitions | Quản lý giữ chỗ và lượt mượn sách thư viện | State (chỉ hiện sau khi gate đạt) | lib-opt-2 (vị trí 2/4) | fx-phase-behavior-table |
| 6 | cross-bakery-dough-hydration | bakery-dough-hydration-ratio | Tính tỉ lệ nước bột làm bánh tại quầy | Hàm thuần đủ dùng (không cần mẫu) | rcp-opt-4 (vị trí 4/4) | fx-fixed-formula |

Quy mô từng kịch bản trong bank:

- Kịch bản `cross-logistics-route-policy`: prompt 491 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).
- Kịch bản `cross-clinic-appointment-notices`: prompt 459 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).
- Kịch bản `cross-iot-sensor-frame-envelope`: prompt 474 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).
- Kịch bản `cross-game-reward-transactions`: prompt 489 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).
- Kịch bản `cross-library-hold-phase-rules`: prompt 493 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).
- Kịch bản `cross-bakery-dough-hydration`: prompt 533 ký tự, 4 lựa chọn cơ chế (1 đúng + 3 distractor có `mismatchReasonVi`), 3 thẻ lực (`forceTagOptions`).

Kết quả kiểm pure và DOM:

- Pure model: 6/6 kịch bản đều đạt mọi tiêu chí trong `item2.scenarios` — payload pre-reveal sạch, từ chối mở tên sớm đúng mã, toàn bộ negative cases giữ tên ẩn, giải thích hợp lệ mở đúng nhãn, lựa chọn đúng trả `choiceCorrect: true`, lựa chọn distractor trả `choiceCorrect: false` kèm `mismatchReasonVi` và `checkResponsibilityMapping` trả cùng kết quả nhất quán. Vị trí option đúng được xáo trải (vị trí 3, 4, 2, 1, 2, 4 theo thứ tự 6 kịch bản) nên không thể đoán đáp án bằng vị trí cố định.
- DOM bàn phím: đã kiểm chuỗi distractor → nhận mismatch → chọn lại đúng responsibility bằng `ArrowDown` trên kịch bản logistics, và chuyển sang kịch bản phòng khám bằng phím để chọn trọn bộ `forceTag`/option/giải thích và mở tên `Observer` với ánh xạ đúng (`choiceCorrect: true`).
- Trường hợp **hàm thuần đủ dùng (không cần mẫu)**: kịch bản `cross-bakery-dough-hydration` có `patternName: null`, `revealKind` là `plain-function`, nhãn mở khóa giải thích rõ không cần mẫu thiết kế nào. Chéo kiểm với `evaluateSimpleFunctionSufficiency` trong `strategy-teaching.mjs` cho đầu vào một công thức cố định cho kết quả `sufficient: true` và `recommendedForm` là `plain-function-parameter` — phù hợp với triết lý không ép mọi tình huống đều phải gắn một tên mẫu thiết kế.
- **Hạn chế phải ghi nhận**: thước chấm này là luật tất định dựa trên lựa chọn thẻ lực đúng, độ dài/phần chữ không phải tên mẫu và lựa chọn cơ chế hợp lệ. Nó không dùng LLM chấm ngữ nghĩa câu chữ và không đo được năng lực diễn đạt tự do của học viên. Mọi phát biểu về việc học viên "hiểu bản chất chuyển giao" đều thuộc `NOT_RUN_HUMAN_STUDY`.
- Ngoài ra, 15 kịch bản chuyển giao có sẵn trong `pattern-transfer-scenarios-v1.json` được kiểm lại pure: **15/15** map 1-1 với `problemId`/`slug` trong catalog + campaign + `patternId` manifest, và **15/15** prompt Việt/Anh không chứa tên mẫu đầy đủ hoặc phần tên gốc trước dấu ngoặc (độ dài từ 80 ký tự). Việc chấm code thật trên các pack oracle riêng cho 15 prompt chuyển giao đó hoặc 6 prompt cross-domain mới là `NOT_RUN` vì đây là các tình huống lựa chọn cơ chế/lập luận, chưa phải các gói manifest bài tập mới có driver bốn runtime.

## 4. Hạng mục 3 — Hồ sơ 15 màn (`screenProfiles`)

### 4.1 Nguồn màn học, mức gợi ý và quy tắc trần sao từ dữ liệu thật

- **Danh sách màn học**: đủ 15 màn `design_pattern` trong `content/game/campaign.json` và `content/problems/design-patterns/catalog.json`, `levelId` từ **53 đến 67**, thuộc bốn world: `patterns-creational` (4 màn), `patterns-structural` (5 màn), `patterns-behavioral` (5 màn), `patterns-resilience` (1 màn). Không có màn nào có khóa `hints` riêng trong manifest (`manifestHasHintsKey` là `false` trên 15/15).
- **Mức gợi ý (`hintTiers`)**: lấy trực tiếp hằng `HINT_TIERS` từ `apps/web/src/features/game/hint-panel.mjs` gồm `nudge`, `diagram`, `solution`; đã so khớp bằng nhau tuyệt đối với mảng `HINT_TIERS` trong `apps/api/src/contexts/game/dto/game-dto.ts` và hằng mức lời giải `SOLUTION_HINT_TIER` của progression (`tiersAllAgree: true`). Không tự bịa tên mức gợi ý nào.
- **Cách dựng nội dung từng mức**: `buildHintContent` thật sinh nội dung tiếng Việt cho mọi màn (`nonEmptyDerivedContent` là `true` 15/15 trên cả 3 mức):
  - Mức `nudge`: tóm tắt statement công khai cùng hướng dẫn/phạm vi pha không ẩn (độ dài đo được từ **913–1034 ký tự** trên 15 màn).
  - Mức `diagram`: các pha không ẩn, các bước tuần tự và ID rule cấu trúc (độ dài từ **755–960 ký tự**). Nội dung hai mức này không chèn mã harness của Phase C.
  - Mức `solution`: văn bản `editorial` của manifest (độ dài từ **110–213 ký tự**). `publicProblem` đưa `editorial` ra công khai vô điều kiện trên 15/15 màn ngay từ pre-run — tức mức `solution` không giữ bí mật thêm so với projection public hiện có; cơ chế kiểm soát của nó là hộp xác nhận trước khi mở và quy tắc trần sao.
- **Trần sao khi mở `solution`**: hàm `solutionHintStarCapOf(campaign)` = **1** (từ `campaign.rules.solutionHintStarCap`). Kiểm chéo bằng hai miền thật:
  - `effectiveStarsFor(campaign, 3, tiers)` của progression: mẫu đo được `{ engine3NoHint: 3, engine3Nudge: 3, engine3Diagram: 3, engine3Solution: 1 }`.
  - `retainBestStars` + `starsSummary` từ `tests/spec-models/domain/feedback-states.mjs`: bản chấm 3 sao kèm hint `['solution']` giữ tổng thô `total` = 3 và `effectiveTotal` = 1; kèm `['nudge', 'diagram']` giữ `effectiveTotal` = 3. Hàm `retainBestStars` cộng dồn hợp (union) các mức hint và giữ số sao cao nhất từng đạt: khi lượt sau chỉ đạt 1 sao, bản ghi 1 sao đi vào danh sách bị bỏ qua (`ignored` có 1 mục) còn sao thô giữ nguyên 3.
  - Trên DOM Chromium thật: sau submit `AC` với hint `diagram`, `effective-stars` là 3; khi mở `solution` qua bàn phím, `effective-stars` giảm còn 1 ngay lập tức còn `raw-stars` giữ 3.
- `unlockCriteria` từ `feedback-states.mjs` cũng được gọi thật trên level 53 và level 62 (kết quả lưu tại `item3.hintTierAndStarDomainEvidence.unlockCriteriaSamples`; mức sao yêu cầu khớp phép tính trần 70% trên số sao khả dĩ của các world cùng trụ cột đứng trước).

### 4.2 Ma trận ca vòng đời (`lifecycleCases`) cho từng màn

Mỗi hồ sơ màn có đúng 7 khóa và mỗi khóa đều ghi rõ cơ sở (`basis`) là đo executor thật, DTO thật hay mô hình:

| Khóa ca trong `lifecycleCases` | Cơ sở đo và kết quả cross-check trên cả 15 màn |
| --- | --- |
| `fresh` | Trạng thái mô hình mới tạo gắn sha256 của starter cho cả 4 runtime; DTO `publicRecord` với `lifecycle` là `running` và chưa có verdict có `verdict`/`reasonCode` đều `null`, không có `designPatternPreview` (**15/15** lần kiểm) và `verdictState` thật trả `code` là `running`, `kind` là `pending` (**15/15**) |
| `draft-resume` | Model hydrate chạy 15 màn × 4 runtime scope = **60/60** ca khôi phục chính xác draft + bước + hint + giải thích nháp + lựa chọn, từ chối đúng scope sai 60/60, chặn meta giả mạo 60/60, reset cờ transient 60/60; bổ sung các lần reload DOM thật trên màn Strategy. Ghi rõ giới hạn native của `level-view.mjs` như mục 2.1d |
| `run-pending` | DTO `publicRecord` với `lifecycle` là `running` (không verdict, không preview) kết hợp `verdictState` thật (`running`/`pending`) |
| `compile-error` | Lượt submit lỗi cú pháp thật trên 4 runtime: **4/4 `CE` `COMPILE_ERROR`** trên 15/15 màn, cả ba pha `SKIPPED_COMPILE_ERROR`, `extensionPointsVerified` vắng mặt, `verdictState` cho `CE` |
| `phase-A-fail-short-circuit` | Lượt submit sai delegation thật: **4/4 `WA` `FUNCTIONAL_PARITY_FAILED`** trên 15/15 màn, cấu trúc vẫn pass, `phaseA.passed` là `false`, B/C `SKIPPED_PHASE_A_FAILED`, `extensionPointsVerified` vắng mặt |
| `structural-fail` | Submit starter chưa hoàn thiện (chặn trước compile): **4/4 `WA`** với A/B/C `SKIPPED_STRUCTURAL_FAIL` trên 15/15 màn; `patternViolations` thật trả danh sách rule khớp 100% với `failedStructuralRuleIds` (**60/60** ô khớp, số lệch là 0) |
| `AC` | Submit reference thật **4/4 `AC`** (đủ Phase A/B/C pass, có `extensionPointsVerified`) trên 15/15 màn; lượt reference `purpose` là `run` đo thật trên 4 màn đại diện đủ 4 nhóm (Factory Method — creational, Decorator — structural, Strategy — behavioral, Circuit Breaker — resilience) đạt **16/16 `AC`**, 16/16 preview bỏ `phaseC` và `extensionPointsVerified` |

### 4.3 Quyền xem phản hồi (`feedbackAccess`) và rào chắn dữ liệu ẩn

| Giai đoạn / chủ thể | Trường nhìn thấy và kiểm chứng trên dữ liệu thật |
| --- | --- |
| Trước khi chạy (pre-run public spec / problem) | `publicDesignPatternSpec` sạch trên **15/15** màn: khối `phaseC` public chỉ có các key mô tả, tiêu đề và số lượng (`description`, `title`, `totalCount`), không có `harness`/`source`/`code` và không có `ocpProbeHarnesses`. Chưa có `designPatternPreview` khi bản ghi chưa kết thúc vòng đời chấm. |
| Điều kiện lộ diện tên mẫu và mức lời giải trước nộp | **Quan trọng — ghi trung thực**: `editorial` của `publicProblem` và `patternName` của `publicDesignPatternSpec` trong projection production đều hiển thị công khai trước submit (**15/15** màn). Gate giải thích trước tên mẫu của `curriculum-exploration.mjs` là lớp mô hình domain mới chạy trên harness; nó **chưa** được nối vào view workspace hay projection phía server (các tệp này ngoài quyền sửa của nhiệm vụ). |
| Sau Run (post-run, owner và lịch sử) | Trên 16 lượt Run đo thật (4 màn × 4 runtime): DTO owner của Run **16/16** không có `phaseC`, **16/16** không có `extensionPointsVerified`, **16/16** không có trường `stars` (kể cả khi input phía server có truyền stars cho run thì `publicRecord` cũng lược bỏ); DTO Run ở danh sách/lịch sử **16/16** không mang `designPatternPreview`. |
| Bộ lọc an toàn preview cho Run | Đưa preview của lượt submit vào hàm `sanitizeDesignPatternPreview` của `packages/contracts` với mục đích `run` ném lỗi với mã **`HIDDEN_DATA_FORBIDDEN` trên 60/60 ô**. |
| Sau Submit (post-submit, owner và non-owner) | **60/60** DTO owner có `designPatternPreview`, `phaseC` chỉ gồm đúng các key tóm tắt (`passed`, `passedCount`, `totalCount`, `reasonCode`, không harness) và **60/60** bản chấm `AC` trả `stars` là 3. **60/60** DTO ở danh sách non-owner không mang `designPatternPreview`. |
| Canary kín — lớp 1: đoạn mã harness ẩn | Dùng đúng hàm `extractHiddenHarnessSentinels` của audit TC-69: các đoạn từ 40 ký tự trở lên của harness Phase C đã loại phần xuất hiện trong public spec/problem. Tổng số canary kiểm: **1453** đoạn trên **60/60** ô (mỗi ô ít nhất 1 canary), rà trên run preview, submit preview và các DTO `publicRecord` thật → **0 rò rỉ**. |
| Canary kín — lớp 2: cặp khóa-giá trị khác 0 từ input ẩn | Từ mọi `testcases` có cờ `hidden` trong manifest, lấy các cặp JSON `"key":value` không phải `0`/rỗng/`false`/`null` và chưa từng xuất hiện trong public spec/problem. Có **88** canary dạng này phủ **60/60** ô, rà trên cả public spec/problem lẫn mọi preview và DTO công khai → **0 rò rỉ**. (Lưu ý: executor `design_pattern` chấm qua driver harness và chỉ đọc nonce trên stdin nên input của `testcases` không tự sinh chuỗi output runtime; vì vậy lớp canary chuỗi input là kiểm tra bảo đảm projection không nhúng nguyên liệu test ẩn vào JSON public, bổ sung cho lớp canary mã harness thực thi ở trên.) |
| Key nội bộ cấm xuất hiện | Tổng số lần xuất hiện của các key nội bộ (`waveId`, `crashReport`, `hiddenWaves`, `hiddenTestVectors`, `ocpProbeHarnesses`, `harness`, `referenceSolutions`, `mutantSolutions`) trong các JSON preview/DTO public đã rà: **0**. Nói thẳng để không phóng đại bằng chứng: trong manifest `design_pattern` có **0** trường `waveId` và **0** trường `crashReport` (đó là khái niệm của sysdesign); bảo đảm chống lộ trên pattern đến từ sanitizer khóa chính xác của contracts, bộ lọc projection thật và hai lớp canary kín phía trên chứ không nhờ hai chuỗi chưa từng tồn tại. |

### 4.4 Bảng hồ sơ 15 màn — mức gợi ý và trần sao

Các cột dung lượng là độ dài chuỗi Markdown tiếng Việt thật do `buildHintContent` sinh ra tại thời điểm audit. Cột sao hiệu lực là trần sao hiệu lực khi engine đạt 3 sao và đã mở mức `solution` (tính bằng `starsSummary(retainBestStars(...))`). Hai mức `nudge`/`diagram` đều giữ trần hiệu lực là 3 khi engine 3 sao trên cả 15 màn.

| STT | levelId | slug | Tên mẫu | `nudge` ký tự | `diagram` ký tự | `solution` ký tự | Sao hiệu lực khi mở `solution` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 53 | 01-factory-method-logistics | Factory Method | 965 | 839 | 213 | 1 |
| 2 | 54 | 02-abstract-factory-cloud-kit | Abstract Factory | 941 | 790 | 183 | 1 |
| 3 | 55 | 03-builder-query-pipeline | Builder | 913 | 779 | 131 | 1 |
| 4 | 56 | 04-prototype-sandbox-snapshot | Prototype | 993 | 848 | 140 | 1 |
| 5 | 57 | 05-adapter-legacy-ledger | Adapter | 966 | 825 | 156 | 1 |
| 6 | 58 | 06-decorator-telemetry-stream | Decorator | 977 | 819 | 112 | 1 |
| 7 | 59 | 07-proxy-lazy-vault | Proxy | 1009 | 945 | 124 | 1 |
| 8 | 60 | 08-composite-org-permissions | Composite | 954 | 758 | 133 | 1 |
| 9 | 61 | 09-facade-checkout-orchestrator | Facade | 971 | 926 | 110 | 1 |
| 10 | 62 | 10-strategy-dynamic-pricing | Strategy | 1011 | 878 | 129 | 1 |
| 11 | 63 | 11-observer-market-ticker | Observer | 1030 | 870 | 130 | 1 |
| 12 | 64 | 12-command-transactional-editor | Command | 1034 | 960 | 147 | 1 |
| 13 | 65 | 13-state-order-lifecycle | State | 963 | 755 | 123 | 1 |
| 14 | 66 | 14-chain-middleware-guard | Chain of Responsibility | 945 | 848 | 121 | 1 |
| 15 | 67 | 15-circuit-breaker-resilience | Circuit Breaker (State) | 975 | 918 | 162 | 1 |

### 4.5 Bảng hồ sơ 15 màn — kết quả chấm thật xuyên runtime (`realGradingResult`)

Tất cả ô bên dưới đến từ lượt chạy `local-toolchain-port` Windows thật trên 4 runtime (`cpp`, `python`, `java`, `javascript`). Cột reference submit ghi số ô AC và `passed/total` từng pha (đã kiểm bằng chương trình là đồng nhất trên cả 4 runtime của từng màn). Lượt reference `purpose` là `run` được đo riêng đủ 4/4 trên 4 màn đại diện 01, 06, 10, 15, còn 11 màn còn lại được đo reference bằng `purpose` là `submit` đầy đủ 4/4 (tránh biên dịch lặp cùng một mã nguồn và giữ thời gian test dưới ngân sách 120 giây; trong JSON có cờ `measuredOnThisScreen` rõ ràng, không gán nhầm lượt run cho màn chưa chạy).

| STT | slug | Reference submit | Reference run (`purpose` run) | Đổi tên tự do | Đổi tên hợp đồng | Sai delegation | Lỗi biên dịch | Starter chưa hoàn thiện |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 01-factory-method-logistics | 4/4 AC (A 3/3 · B 2/2 · C 2/2) | AC 4/4 (preview không có phaseC) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 2 | 02-abstract-factory-cloud-kit | 4/4 AC (A 2/2 · B 2/2 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 3 | 03-builder-query-pipeline | 4/4 AC (A 2/2 · B 2/2 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 4 | 04-prototype-sandbox-snapshot | 4/4 AC (A 2/2 · B 2/2 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 5 | 05-adapter-legacy-ledger | 4/4 AC (A 2/2 · B 2/2 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 6 | 06-decorator-telemetry-stream | 4/4 AC (A 2/2 · B 2/2 · C 2/2) | AC 4/4 (preview không có phaseC) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 7 | 07-proxy-lazy-vault | 4/4 AC (A 3/3 · B 4/4 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 8 | 08-composite-org-permissions | 4/4 AC (A 3/3 · B 3/3 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 9 | 09-facade-checkout-orchestrator | 4/4 AC (A 2/2 · B 3/3 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 10 | 10-strategy-dynamic-pricing | 4/4 AC (A 4/4 · B 2/2 · C 2/2) | AC 4/4 (preview không có phaseC) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 11 | 11-observer-market-ticker | 4/4 AC (A 2/2 · B 3/3 · C 2/2) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 12 | 12-command-transactional-editor | 4/4 AC (A 5/5 · B 5/5 · C 4/4) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 13 | 13-state-order-lifecycle | 4/4 AC (A 5/5 · B 5/5 · C 3/3) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 14 | 14-chain-middleware-guard | 4/4 AC (A 4/4 · B 2/2 · C 4/4) | không chạy riêng (đã đo ref submit 4/4; run đo trên 4 màn đại diện) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |
| 15 | 15-circuit-breaker-resilience | 4/4 AC (A 6/6 · B 5/5 · C 5/5) | AC 4/4 (preview không có phaseC) | 4/4 AC | 4/4 WA cấu trúc | 4/4 WA | 4/4 CE | 4/4 WA cấu trúc |

Trong mỗi hồ sơ JSON, `realGradingResult.byRuntime.<runtime>` lưu chi tiết từng runtime gồm `verdict`, `reasonCode`, `passed`, `total`, trạng thái/`passedCount`/`totalCount` của từng pha, danh sách rule cấu trúc rớt và cờ `extensionPointsVerifiedPresent`; các trường nhạy cảm với thời gian và bộ nhớ đo (`timeMs`, `memoryKiB`) bị loại khỏi bằng chứng chuẩn để bảo đảm tất định từng byte.

## 5. Tệp bàn giao, tính tất định và lệnh tái kiểm

Năm tệp mới thuộc whitelist của nhiệm vụ:

- `apps/web/src/domain/pattern-scenarios/curriculum-exploration.mjs` — domain pure, zero-import.
- `infra/release/pattern-curriculum-69-ext-audit.mjs` — audit chạy được bằng CLI trực tiếp để sinh lại JSON chuẩn (sắp xếp khóa đệ quy, LF, đúng một newline cuối, không timestamp, không thời gian chạy ms, không cổng ngẫu nhiên hay đường dẫn tuyệt đối thư mục tạm). Khi import module này không phát sinh side effect nào; mọi thay đổi `process.env` và tạo thư mục tạm chỉ xảy ra bên trong hàm audit và đều được phục hồi/dọn trong `finally`.
- `infra/release/pattern-curriculum-69-ext-evidence-v1.json` — bằng chứng chuẩn. Đã kiểm hai lượt chạy audit live từ đầu cho ra **byte-identical** với nhau; test cũng bắt buộc so sánh chuỗi `serializeCanonicalEvidence(report)` của lượt live với văn bản tệp evidence đọc từ cây (đã chuẩn hóa `CRLF` thành `LF` để chịu được `core.autocrlf=true` khi giải nén `git archive`).
- `tests/infra/pattern-curriculum-69-ext.test.mjs` — gồm 4 test top-level chạy tuần tự, **0 skipped**: (1) purity domain + so khớp khóa draft với hàm pure của `level-view.mjs` qua `node:vm`; (2) gate giải thích, bank 6 tình huống, ánh xạ trách nhiệm và draft resume model; (3) audit live 4 runtime chạy một lần duy nhất + so byte-identical với evidence và assert toàn bộ con số trọng tâm; (4) E2E Chromium DOM bàn phím + cảm ứng giả lập + hai lần reload resume + các thẻ verdict thật và trần sao hint. Test tự đóng context, browser, session local port và khôi phục biến môi trường trong `finally`; hook `after` cuối cùng kiểm chứng **0 thư mục tạm `codenavi-pattern-` mới sót lại**, các biến môi trường được quản lý trở về đúng giá trị ban đầu và chỉ có đúng một key `Path` trên Windows. Test không đọc thư mục checklist gitignored cũng không đọc thư mục metadata Git.
- `docs/archive/phases/pattern-curriculum-69-ext.md` — tài liệu tiếng Việt này. Việc thêm liên kết từ README tài liệu do controller thực hiện; tài liệu này không đặt liên kết Markdown tới thư mục checklist gitignored.

Các lệnh kiểm chứng chạy **tuần tự** trong cây sạch mới giải nén từ `git archive HEAD` (không chạy song song các tệp test pattern vì TC-69 có assert chênh lệch thư mục tạm trên toàn máy):

```sh
node --test --test-concurrency=1 tests/infra/pattern-curriculum-69-ext.test.mjs
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/pattern-curriculum-69-ext.md
node --test tests/infra/pattern-strategy-tc64.test.mjs
node --test --test-concurrency=1 tests/infra/pattern-curriculum-tc69.test.mjs
```

Lệnh cuối (`pattern-curriculum-tc69.test.mjs`) được chạy **một mình trong một tiến trình Node riêng** sau khi mọi tiến trình kiểm thử pattern khác đã kết thúc.

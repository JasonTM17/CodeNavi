# Phase 32 — Khả dụng editor, chẩn đoán theo phiên bản và tọa độ adapter

Tài liệu này mô tả hợp đồng, bảng quy ước và bằng chứng hồi quy cho 5 hạng mục mở của Phase 32
(chẩn đoán theo phiên bản, tách Chạy thử / Nộp bài, chọn vùng theo độ rộng, quy đổi tọa độ adapter,
lưu snapshot khi chạy và thao tác trở lại dòng lỗi).

## 1. Phạm vi và ranh giới

- Module thuần mới: `tests/spec-models/domain/editor-versioned-diagnostics.mjs` — không DOM, không `fetch`,
  không đọc đồng hồ tường, không phụ thuộc Node built-in. Module chỉ import `digestSource` từ
  `apps/web/src/domain/ide-history.mjs` (sạch tại `HEAD`).
- Module tái sử dụng từ `HEAD` (đã kiểm tra `git diff --quiet HEAD` không bị dirty):
  - `digestSource` (FNV-1a 64-bit) từ `apps/web/src/domain/ide-history.mjs`; ngoài ra module tự cài
    SHA-256 đồng bộ thuần JS (`codeSha256` = `sha256:<64 hex>` trên UTF-8 bytes), đối chiếu khớp 100%
    với `crypto.createHash('sha256')` trong Node.
  - `mapDiagnostics` và `isStale` từ `apps/web/src/domain/compile-diagnostics.mjs` để kiểm chứng chéo
    provenance (`user` mới `jumpable`, `wrapper`/`system` không nhảy dòng) và độ lệch phiên bản theo digest.
  - `attachCodeEditorGutter` và `cursorPositionOf` từ `apps/web/src/components/code-editor-gutter.mjs`
    trong harness trình duyệt thật (gutter `.cn-editor-gutter-line.is-active` và nhãn `.cn-editor-cursor`
    kiểu `Ln 5, Col 25`).
- Đối chiếu phím tắt với `apps/web/src/core/interactions/shortcuts.mjs` tại `HEAD`: bản đồ phím tắt toàn cục
  ghi rõ `Ctrl+Enter` = Chạy mẫu trong trình soạn thảo và `Ctrl+Shift+Enter` = Nộp bài trong trình soạn thảo.
  Hành vi `keydown` thật trên `textarea` tại `HEAD` cũng dùng `Ctrl/Cmd + Enter` (`shiftKey` quyết định
  Run hay Submit). Vì registry toàn cục trong `shortcuts.mjs` cố ý bỏ qua `isEditableTarget` (textarea/input),
  phím tắt Run/Submit trong editor được xử lý ở tầng `keydown` ngay trên `textarea` / ô stdin với
  `actionForKeyEvent` (chặn `Alt`, chặn `isComposing` để an toàn IME Telex/VNI).
- Bằng chứng chuẩn: `infra/release/editor-phase32-evidence-v1.json` sinh bởi `runAudit()` trong
  `infra/release/editor-phase32-audit.mjs`, kiểm chứng độc lập bằng
  `node --test tests/infra/editor-phase32.test.mjs` (`deepStrictEqual` toàn bộ kết quả `runAudit()` với
  JSON đã lưu và so sánh `canonicalJson` byte-for-byte LF; đã chạy `--check` hai lần độc lập khớp từng byte).
- Trình duyệt thật: Chromium qua Playwright trên origin ảo `http://editor32.test` bằng `context.route`
  (0 socket lắng nghe trên máy chủ, không dùng cổng 8888), dùng `<textarea>` thật và nút DOM thật, bàn phím
  và chuột thật qua Playwright (`Control+Enter`, `Control+Shift+Enter`, `Enter`, `ArrowDown`, `click`).
- **Chưa chạy / ngoài phạm vi (NOT_RUN):**
  - `NOT_RUN_PRODUCTION_SCREEN_INTEGRATION`: màn hình production `apps/web/src/features/workspace/workspace-view.mjs`
    không bị sửa và chưa nối module mới; bằng chứng ở phạm vi module domain + focused DOM harness trên Chromium.
  - `NOT_RUN_SCREEN_READER`: chưa đo bằng trình đọc màn hình (NVDA/VoiceOver/JAWS); chỉ kiểm thuộc tính DOM
    (`aria-keyshortcuts`, `aria-describedby`, văn bản giải thích hiển thị thật).
  - `NOT_RUN_PHYSICAL_KEYBOARD_HARDWARE`: dùng sự kiện bàn phím qua Playwright CDP, chưa bấm phím phần cứng.
  - `NOT_RUN_CI`: chưa chạy GitHub Actions; toàn bộ gate chạy offline trên cây `git archive HEAD` sạch.

## 2. Tách Chạy thử và Nộp bài bằng nhãn, phím và giải thích

| Hành động (`id`) | Nhãn nút hiển thị | Phím tắt | `aria-keyshortcuts` | Dữ liệu dùng để chạy | Tính điểm / Quota | `givesScore` / `consumesQuota` | Giải thích hiển thị (`aria-describedby` + `title`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `run` | Chạy thử | `Ctrl+Enter` (`Cmd+Enter` trên macOS) | `Control+Enter` | Dữ liệu mẫu của đề hoặc `stdin` người dùng tự nhập | Không tính điểm, không trừ quota nộp bài | `false` / `false` | Chạy thử chỉ chạy trên dữ liệu mẫu hoặc stdin bạn tự nhập, không tính điểm và không trừ quota nộp bài. |
| `submit` | Nộp bài | `Ctrl+Shift+Enter` (`Cmd+Shift+Enter` trên macOS) | `Control+Shift+Enter` | Gửi lên máy chấm, chấm bộ test ẩn đầy đủ | Tính điểm, tiêu tốn quota nộp bài | `true` / `true` | Nộp bài gửi mã lên máy chấm để chấm bộ test ẩn đầy đủ, tính điểm và tiêu tốn quota nộp bài. |

- Nhãn nút thật khác nhau (`Chạy thử` ≠ `Nộp bài`), `aria-keyshortcuts` khác nhau (`Control+Enter` ≠ `Control+Shift+Enter`).
- Cả hai đều có `aria-describedby` trỏ tới thẻ `<p>` hiển thị thật (chiều cao > 0, text dài > 20 ký tự) và `title` chứa đúng giải thích; cả hai khẳng định `runExplanationVisible = true`, `submitExplanationVisible = true`.
- Bấm `Control+Enter` khi focus ở `textarea` → `data-intent="run"`, bộ đếm `run=1, submit=0`, tạo snapshot `kind='run'`, focus giữ ở `code-editor`.
- Bấm `Control+Shift+Enter` → `data-intent="submit"`, bộ đếm `run=1, submit=1`, tạo snapshot `kind='submit'`.
- Bấm `Control+Alt+Enter` → không sinh thêm intent nào (`Alt` bị chặn). Kết quả `shortcutKeys.pass = true`.

## 3. Chọn vùng theo độ rộng container

Thứ tự vùng logic và thứ tự tab (DOM order) luôn cố định: `statement` (Đề bài) → `code` (Code) → `stdin`
(Dữ liệu thử) → `diagnostics` (Chẩn đoán) → `history` (Lịch sử). Hàm `layoutRegionsForWidth(widthPx)`
chọn mode theo bề rộng container:

| Khoảng bề rộng (px) | Mode | Số cột grid | Vùng hiển thị đồng thời (không cần đổi tab) | Vùng nằm trong tab switcher | Tab mặc định | `gridTemplateAreas` |
| --- | --- | --- | --- | --- | --- | --- |
| `< 768` (test 360, 767, và DOM 640) | `narrow-single-pane-tabs` | 1 | `code` (khi active tab mặc định là `code`) | `statement`, `stdin`, `diagnostics`, `history` | `code` | `"active-pane"` |
| `768 – 1023` (test 768, 1023, và DOM 768/900) | `compact-code-plus-tabbed-sidepane` | 2 | `code` + vùng tab đang chọn (mặc định `statement`, đo DOM thực tế thấy cả `statement` và `code` đều render) | `statement`, `stdin`, `diagnostics`, `history` (trừ tab đang mở) | `statement` | `"code active-tab"` |
| `1024 – 1439` (test 1024, 1439, và DOM 1024/1200) | `medium-2col-all-visible` | 2 | Cả 5 vùng: `statement`, `code`, `stdin`, `diagnostics`, `history` | `[]` | `null` | `"statement code"`, `"stdin code"`, `"diagnostics history"` |
| `>= 1440` (test 1440, 1920, và DOM 1440) | `wide-3col-all-visible` | 3 | Cả 5 vùng: `statement`, `code`, `stdin`, `diagnostics`, `history` | `[]` | `null` | `"statement code diagnostics"`, `"stdin code history"`, `"stdin code history"` |

Trong Chromium thật, đặt bề rộng container `#layout-host` ở `640, 768, 900, 1024, 1200, 1440` px và đo
`getBoundingClientRect()` từng pane: các giá trị đo được khớp tuyệt đối (`measuredContainerWidth` bằng đúng
px cài đặt; tập vùng render thật ở 640 là `[code]`, ở 768/900 là `[statement, code]`, ở 1024/1200/1440 là cả
5 vùng — `widthDomPass = true`). Các giá trị biên pure `767/768/1023/1024/1439/1440` cũng được đo lại trong
chính page context của Chromium và khớp bảng.

## 4. Bảng kiểu tọa độ và quy ước cột/xuống dòng chính xác

### Quy ước chung về xuống dòng và đơn vị cột

- **Chuẩn hóa CRLF cho `<textarea>`:** trình duyệt tự chuyển `\r\n` (và `\r` đơn) thành `\n` trong
  `HTMLTextAreaElement.value` (HTML spec). Vì vậy `editorOffset` luôn được tính trên `editorText` đã chuẩn hóa
  LF — chính là không gian của `textarea.selectionStart` và `textarea.setSelectionRange` — nên con trỏ
  không bao giờ rơi vào ký tự `\r` của CRLF trước đó. Snapshot vẫn lưu `source` gốc, `lineEnding` (`CRLF`/`LF`/`mixed`/`none`),
  `sourceDigest`, `codeSha256` và `lineEndingMap` (`eol`, `editorStartUtf16`, `rawStartUtf16` từng dòng).
  Kết quả trả về của `convertCoordinate` có cả `editorOffset` (trên buffer LF) và `rawOffset` (trên source gốc).
- **Nội dung dòng giống hệt nhau:** phần nội dung không gồm xuống dòng của dòng `k` trong `source` và `editorText`
  là một chuỗi giống hệt nhau, nên cột trong dòng tính ra giống nhau; chỉ offset tuyệt đối lệch nhau đúng bằng số
  ký tự `\r` trước vị trí đó. Trong fixture kiểm thử (6 dòng CRLF, lỗi ở dòng 5), `rawOffset = 204` và
  `editorOffset = 200`, hiệu `rawOffset - editorOffset = 4` đúng bằng 4 dấu `\r` của 4 dòng trên.
- **Ba loại cột được phân biệt rõ ràng:**
  1. `utf16` (đơn vị mã UTF-16): ký tự BMP (kể cả chữ Việt precomposed như `ế`, `ả`, `ộ`) chiếm 1 đơn vị; emoji ngoài BMP như `🚀`/`😀` (surrogate pair) chiếm **2** đơn vị. Đây là cột của `cursorPositionOf` và LSP mặc định (`PositionEncodingKind = utf-16`).
  2. `codepoint` (điểm mã Unicode): emoji `🚀` chiếm **1** điểm mã, nên nếu dòng lỗi có `🚀` đứng trước token lỗi thì cột codepoint nhỏ hơn cột UTF-16 **1 đơn vị** tại token đích.
  3. `visual-tab` (cột hiển thị tab-stop): bắt đầu ở 0 (kết quả báo cáo 1-based bằng cách +1); mỗi `\t` nhảy tới bội số kế tiếp của `tabSize` (mặc định `8`, hỗ trợ `4`), mỗi code point khác cộng **1** (không mô hình hóa East Asian double-width). Nếu giá trị cột rơi vào khoảng mở rộng giữa của một tab thì quy về **đầu tab** và đặt `snappedToTabBoundary = true` (các ca kiểm thử chuẩn đều đạt `snappedToTabBoundary = false` tại ranh giới ký tự chính xác). Đây là cột kiểu GCC/Clang mặc định (`-ftrack-macro-expansion` không đổi quy ước tab-stop ở đây).
  - Nhận diện đơn vị cột khác nhau thật sự tồn tại: tại token `missingFn` ở dòng 5, `col0Utf16 = 24` (cột 1-based = 25), `codepointColumn1 = 24`, `visualColumn(tabSize=8) + 1 = 38`, `visualColumn(tabSize=4) + 1 = 30`. Nếu đem nhầm cột visual-tab (`38`) hoặc codepoint (`24` khi nhầm với cột 1-based khác) làm cột UTF-16 thì rơi lệch offset (kiểm chứng negative control đều `pass = true`).

### Bảng từng kiểu tọa độ

| `kind` chuẩn (alias hỗ trợ) | Gốc dòng / cột | Đơn vị cột & đầu vào | Cách quy đổi sang `editorOffset` (UTF-16 trên buffer LF) | Kết quả trên fixture dòng 5 (`missingFn`) |
| --- | --- | --- | --- | --- |
| `line-col-1` (`line-col-1based`) | line 1-based, column 1-based | Cột UTF-16 (`column`) | `editorStart(line) + (column - 1)` | `line=5, col1=25` → `200` |
| `line-col-0` (`line-col-0based`) | line 0-based, column 0-based | Cột UTF-16 (`column`) | `editorStart(line + 1) + column` | `line=4, col=24` → `200` |
| `utf16-offset` | Offset tuyệt đối từ đầu tài liệu | Đơn vị mã UTF-16 (`offset`), `0..editorLength` | `offset` trực tiếp; dòng suy ra từ bảng `editorLineStartUtf16` | `offset=200` → `200` |
| `utf8-byte-offset` (`byte-offset`) | Byte offset từ đầu tài liệu | Byte UTF-8 (`byteOffset`) | Đi từng code point cộng dồn độ dài UTF-8 (1/2/3/4 byte) tới đúng ranh giới byte; byte rơi giữa code point bị **từ chối** (`MID_CODEPOINT_BYTE_OFFSET`, không đoán) | `byteOffset=251` → `200` |
| `lsp-line-char` | line 0-based, character 0-based | UTF-16 code units (`line`, `character`; nhận cả `{start:{...}}` và `{range:{start}}` theo LSP) | `editorStart(line + 1) + character` | `{range:{start:{line:4,character:24}}}` → `200` |
| `gcc-line-col` | line 1-based, column 1-based | Tùy `columnUnit`: `utf16` (UTF-16), `codepoint` (điểm mã Unicode), `visual-tab` (tab-stop với `tabSize`); nhận text GCC `file:line:col:` qua `parseAdapterText` | Chuyển `column` theo `columnUnit` về chỉ số UTF-16 trong dòng rồi cộng `editorStart(line)` | `utf16`: `col=25` → `200`; `codepoint`: `col=24` → `200`; `visual-tab` 8: `col=38` → `200`; `visual-tab` 4: `col=30` → `200` |
| `python-traceback` | line 1-based (không có cột trong trace `File "...", line N`) | Chỉ số dòng nguyên; quyền chọn chính sách cột qua `lineOnlyColumnPolicy` | Mặc định `first-nonws`: đặt caret ở ký tự không khoảng trắng đầu tiên của dòng (dòng trắng thì về offset đầu dòng); tùy chọn `line-start`. Gắn `confidence: 'line-only-policy'` | `line=5` → `editorOffset=178` (đầu `const` sau 2 tab), `col1=3`, dòng `5` chính xác |

### Từ chối ánh xạ không chắc chắn (không đoán dòng)

Khi ánh xạ không chắc chắn hoặc không thuộc mã người dùng, hệ thống chỉ hiện thông báo và liên kết đúng snapshot nguồn, `moved: false`:

- `MID_CODEPOINT_BYTE_OFFSET`: byte offset rơi vào giữa chuỗi UTF-8 của emoji (byte bắt đầu emoji + 1).
- `LINE_OUT_OF_RANGE` (dòng 999 trên buffer 5–6 dòng), `COLUMN_OUT_OF_RANGE`, `OFFSET_OUT_OF_RANGE`, `UNKNOWN_COORDINATE_KIND`.
- `NON_USER_PROVENANCE`: `mapVersionedDiagnostic` đặt `jumpable=false`, `messageOnly=true` khi `provenance !== 'user'`
  (đồng nhất với `mapDiagnostics` của `compile-diagnostics.mjs` nơi `runner.py` được xếp `provenance='wrapper'`, `jumpable=false`).
  `jumpToDiagnostic` trả `moved: false, reason: 'NON_USER_PROVENANCE'` kèm `snapshotId` trong giải thích.

## 5. Chính sách phiên bản, snapshot và giữ focus

1. **Phiên bản nháp (`draftRevision` + hash):** session khởi đầu `draftRevision = 1`. `applyDraftEdit` chỉ tăng
   `draftRevision` khi `source` thực sự thay đổi (gõ `'printf'` 6 ký tự qua bàn phím thật tạo 6 sự kiện `input` nên
   tăng đúng 6 phiên bản: từ 1 lên 7 — đã đo thật). Hash gồm `codeSha256` (SHA-256) và `sourceDigest` (FNV-1a từ `ide-history.mjs`).
2. **Snapshot bất biến khi Run/Submit:** `snapshotOnAction` tạo snapshot với `snapshotId`, `kind` (`run`/`submit`),
   `draftRevision`, `codeSha256`, `sourceDigest`, `source`, `editorText`, `lineEnding`, `lineCount`, `lineEndingMap`,
   `stdin` (chỉ với Run; Submit có `stdin: null`), cờ `consumesQuota`/`usesFullHiddenSuite` và trạng thái `status: 'pending'`.
   Trên nguồn CRLF, snapshot Run trong Chromium đo được `lineEnding: 'CRLF'` và `lineEndingMapLength >= 6` với toàn bộ dòng trước cuối có `eol = '\r\n'`.
3. **Kết quả về muộn (`applyLateResult`) luôn gắn với đúng snapshot:**
   - Cập nhật `status`/`verdict` chỉ trên `snapshotId` nhận kết quả (id không tồn tại → `ok: false`, `reason: 'UNKNOWN_SNAPSHOT'`).
     Kết quả cũ đến sau không bao giờ ghi đè verdict của bản mới hơn (ca out-of-order pure: `run2` = AC về ở `tMs=30`,
     `run1` CE về muộn ở `tMs=40` → `view1.verdict='CE'`, `view2.verdict='AC'`, `currentDraftVerdict` vẫn là AC của `run2`).
   - Không bao giờ tự động nhảy con trỏ hay cướp focus: trả `movedCaret: false`, `jumpRequested: false`, `focusEffect: 'none'`.
   - Nếu hash hoặc `draftRevision` của snapshot khác mã hiện tại: `matchesCurrentDraft = false`, giải thích có chữ `đã sửa`
     nêu rõ bản chấm phiên bản N, mã hiện tại phiên bản M, kết quả chỉ thuộc `snapshotId` và không phải kết quả của mã hiện tại.
     DOM badge `#verdict-badge` mang `data-version` = phiên bản của snapshot, `data-code-sha256` = hash snapshot,
     `data-matches-current="false"`, `data-stale="true"` — verdict cũ/mới không bao giờ bị trình bày như verdict của mã đã sửa.
     `currentDraftVerdictView(state)` trả `verdict: null` (`NO_SNAPSHOT_FOR_CURRENT_DRAFT` hoặc `CURRENT_SNAPSHOT_PENDING`)
     khi chưa có phán quyết thuộc đúng phiên bản hiện tại (không dùng verdict mã cũ).
   - Nếu phiên bản khớp nhưng `userIsTyping` / `editorFocus.isTyping` đang bật: giải thích chứa `đang gõ nên giữ nguyên focus và vị trí con trỏ`,
     vẫn `movedCaret: false`.
4. **Đồng hồ logic deterministic trong bằng chứng:** mọi sự kiện state machine ghi `tMs` đơn điệu không giảm
   (`tMs = 0, 10, 20, ...` trong pure model; bộ đếm logic trong harness DOM), không dùng `Date.now()` hay
   `performance.now()` trong payload bằng chứng.
5. **Chọn bản đã chấm (`selectGradedSnapshot`) và giải thích khi sửa tiếp:** chọn theo `snapshotId` trả về view
   gồm `verdict`, `codeSha256`, `draftRevision`, `matchesCurrentDraft`, `bannerText` và `badgeData` (`data-*`).
   Khi học viên sửa tiếp sau bản chạy gần nhất, `unrunEditsView` trả `show: true` với banner giải thích chứa `đã sửa tiếp`,
   nêu phiên bản bản chạy gần nhất và phiên bản hiện tại, và các thay đổi đó chưa được chạy/nộp lại.
6. **Mở lỗi / trở lại dòng lỗi (`jumpToDiagnostic`, nút `Đến dòng lỗi` hay `Enter` trên mục chẩn đoán):**
   - Chỉ nhảy khi `diag.jumpable === true`, mapping hợp lệ và `diag.codeSha256 === state.draftCodeSha256` cùng
     `diag.targetRevision === state.draftRevision` (khớp cả hash lẫn số phiên bản). Khi khớp: trả `selectionStart = selectionEnd = editorOffset`
     mới tính trên buffer hiện tại, `line`, `column`, `highlightLine`, `scrollToLine`, `focusEditor: true`; DOM handler focus
     lại `textarea`, đặt `selectionRange`, đồng bộ gutter và tô sáng marker `.line-marker.is-error-highlight`.
   - Khi mã đã sửa: trả `moved: false, reason: 'STALE_VERSION', selectionStart: null, focusEditor: false, highlightLine: null`
     kèm giải thích `đã sửa ... phiên bản ...`; DOM handler **không** gọi `focus()`, **không** gọi `setSelectionRange()` và không đổi marker tô sáng.

## 6. Bảng hồi quy tọa độ và thao tác trở lại dòng lỗi (số liệu đo thật)

Tất cả số liệu dưới đây lấy trực tiếp từ `infra/release/editor-phase32-evidence-v1.json`
(tổng hợp: `coordinateKindCountCanonical = 7`, 12 ca tọa độ pure `pass = 12/12`, 9 negative control
`pass = 9/9`, 12 ca tọa độ DOM Chromium thật `pass = 12/12`, bao phủ đủ 7 kiểu tọa độ chuẩn trong DOM
`allCanonicalCoordinateKindsCoveredInDom = true`).

### 6.1 Hồi quy mở đúng vị trí cho từng kiểu tọa độ trên `<textarea>` thật trong Chromium

Fixture: CRLF 6 dòng (raw 262 UTF-16 units, buffer LF 257 units), chứa tiếng Việt nhiều byte, emoji `🚀`, `😀`, `🧪` ngoài BMP, tab `\t` trước dòng lỗi. Trước mỗi lần mở, con trỏ được đưa về offset `0` bằng `Control+Home`. Cột kích hoạt tô sáng và vị trí dòng kiểm chứng bằng cả `cursorPositionOf` (trả `line=5, column=25` hoặc `3` tùy ca), `.cn-editor-gutter-line.is-active` (`'5'`) và marker `.line-marker.is-error-highlight` (`data-line-n`).

| Case id | `kind` (biến thể) | Thao tác kích hoạt thật | `selectionStart` đo được | `selectionStart` kỳ vọng | Dòng / Cột UTF-16 (1-based) | Gutter active / Marker tô sáng | Kết quả |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `line-col-1` | `line-col-1` | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `line-col-1based-alias` | `line-col-1` (alias `line-col-1based`) | `Enter` trên mục chẩn đoán đang focus | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `line-col-0` | `line-col-0` | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `line-col-0based-alias` | `line-col-0` (alias `line-col-0based`) | `Enter` trên mục chẩn đoán đang focus | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `utf16-offset` | `utf16-offset` | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `utf8-byte-offset` | `utf8-byte-offset` | `Enter` trên mục chẩn đoán đang focus | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `lsp-line-char` | `lsp-line-char` | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `gcc-line-col-utf16` | `gcc-line-col` (`columnUnit=utf16`) | `Enter` trên mục chẩn đoán đang focus | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `gcc-line-col-codepoint` | `gcc-line-col` (`columnUnit=codepoint`) | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `gcc-line-col-visual-tab8` | `gcc-line-col` (`columnUnit=visual-tab`, tab 8) | `Enter` trên mục chẩn đoán đang focus | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `gcc-line-col-visual-tab4` | `gcc-line-col` (`columnUnit=visual-tab`, tab 4) | Click chuột mục chẩn đoán | 200 | 200 | Dòng 5, cột 25 | `5` / `5` | PASS |
| `python-traceback` | `python-traceback` (chính sách `first-nonws`) | `Enter` trên mục chẩn đoán đang focus | 178 | 178 | Dòng 5, cột 3 (`const`) | `5` / `5` | PASS |

Riêng các ca `line-col-*`, `utf16-offset`, `utf8-byte-offset`, `lsp-line-char` và `gcc-line-col` đều cắt chuỗi tại
con trỏ trong `textarea.value` được `'missingFn'` (`charSliceAtCursor = 'missingFn'`).

### 6.2 Hồi quy thao tác trở lại dòng lỗi, giữ focus và phiên bản

| Tình huống / Thao tác | Kỳ vọng chính sách | Kết quả đo thật | Kết quả |
| --- | --- | --- | --- |
| Nút `#btn-return-error` (`Đến dòng lỗi`) sau khi con trỏ đã chuyển đi chỗ khác bằng `Control+End` (phiên bản khớp) | Nhảy về đúng offset lỗi, tô sáng đúng dòng, focus ở textarea | Trước nhấn con trỏ ở `257` (cuối buffer), sau nhấn `selectionStart = 200` (`expected = 200`), `line = 5`, marker `5`, `activeElementId = 'code-editor'` | PASS |
| Nút `Đến dòng lỗi` khi phiên bản lệch sau khi người dùng sửa (`Control+Home` về offset `0` rồi bấm mục lỗi cũ) | Từ chối nhảy (`moved=false`, `reason='STALE_VERSION'`), giữ nguyên caret, giải thích có `đã sửa` | `moved=false`, `reason='STALE_VERSION'`, `selectionStart` trước = `0` và sau = `0` (lỗi cũ ở 200), `data-moved="false"`, text giải thích chứa `đã sửa` | PASS |
| Lỗi biên dịch `CE` trên phiên bản khớp sau khi dòng 1 đã được gõ thêm 2 ký tự (offset tuyệt đối của `missingFn` dồi từ `200` lên `202`) | Mở đúng dòng 5 cột 25 theo bản hiện tại (không dùng offset tuyệt đối cũ `200`), `data-matches-current="true"` | `selectionStart = 202` (`= indexOf('missingFn')` hiện tại, khác `200` cũ), slice tại con trỏ = `'missingFn'`, `line = 5`, cột `25`, marker `5`, badge `data-matches-current = 'true'` | PASS |
| Chấm đang chờ (`PENDING` / `status='pending'`) sau khi bấm `Control+Enter` và đặt caret ở `0` | Chỉ báo đang chờ hiển thị thật, badge ở trạng thái pending, không verdict bừa, không nhảy dòng | `#pending-indicator` visible (`hidden=false`, height > 0), badge `data-status="pending"`, `data-verdict=""`, `selectionStart` trước/sau = `0` | PASS |
| Kết quả khớp phiên bản về khi đang gõ (`userIsTyping=true`, draft chưa đổi, caret ở `6` trong khi lỗi ở `200`) | Giữ focus textarea, không nhảy về dòng lỗi, giải thích nhắc `giữ nguyên focus` | `selectionStart` sau = `6` (delta handler = `0`), `focusDelta = 0`, `blurDelta = 0`, `activeElementId = 'code-editor'`, giải thích chứa `giữ nguyên focus` | PASS |
| Kết quả bất đồng bộ về qua timer thật trong lúc user gõ tiếp (`page.keyboard.type('z')` rồi `insertText('á')`) | Con trỏ chỉ tiến theo số ký tự user gõ, không bị giật về lỗi; 0 sự kiện focus/blur do handler gây ra | `selectionStart` trước `6` → sau `8` (delta = `2` = độ dài UTF-16 của `'z'+'á'`), lỗi cũ ở `200`, `focusEventDelta = 0`, `blurEventDelta = 0`, `activeElementId = 'code-editor'` | PASS |
| Kết quả về muộn SAU khi user đã sửa mã (sửa bằng `keyboard.type('XYZ')`, sau đó timer về lúc `insertText('q')`) | Handler kết quả không đổi selection/focus/blur (`selectionDelta = focusDelta = blurDelta = 0`); verdict gắn vào snapshot cũ, không nhận là của mã hiện tại | Đo trực tiếp trong `applyResult`: `selectionDelta = 0, focusDelta = 0, blurDelta = 0`. Sau khi chọn snapshot kết quả: badge `data-version = '3'` (phiên bản snapshot), trong khi `draftRevision` hiện tại = `7`; hash badge = hash snapshot cũ; `data-matches-current = 'false'`, `data-stale = 'true'`; text giải thích chứa `đã sửa` và `KHÔNG phải mã hiện tại`; `#current-draft-verdict` có `data-has-verdict="false"` | PASS |
| Sửa lỗi ở dòng 5 (`missingFn` → gõ thay `printf` thật), chạy lại `run2`, chọn `run1` bằng mouse (`selectOption`) và `run2` bằng bàn phím (`Home` + 2×`ArrowDown` + `Enter`) | Hiển thị đúng verdict + `codeSha256` + phiên bản của snapshot được chọn | `run1` chọn ra `verdict='CE'`, hash = hash `run1`, `data-matches-current='false'`; `run2` chọn ra `selectValue='run-2'`, `verdict='AC'`, hash = hash `run2`, `data-matches-current='true'`; code sau sửa không còn `missingFn` (`hasMissingFn=false`), `draftRevision` tăng từ `1` lên `7` | PASS |
| Sau khi chọn `run2` (AC), user gõ sửa tiếp trên bàn phím | Xuất hiện banner giải thích sửa tiếp chưa chạy/nộp; verdict cũ không được gắn cho mã hiện tại | `#unrun-edits-banner` visible = `true`, text chứa `đã sửa tiếp`; badge `data-matches-current='false'`, `data-stale='true'`; `#current-draft-verdict` có `data-has-verdict="false"` | PASS |
| Negative control tọa độ (byte giữa code point, dòng 999, cột vượt biên, kind lạ, wrapper provenance, cột visual-tab đọc nhầm thành cột ký tự) | Từ chối ánh xạ/nhảy, chỉ thông báo và liên kết snapshot | 9/9 ca `pass = true` trong `pure.negativeControls` (mã lý do lần lượt `MID_CODEPOINT_BYTE_OFFSET`, `LINE_OUT_OF_RANGE`, `COLUMN_OUT_OF_RANGE`, `UNKNOWN_COORDINATE_KIND`, offset lệch ở 2 negative control sai đơn vị cột, `NON_USER_PROVENANCE` kèm link snapshot, `LINE_OUT_OF_RANGE` từ `jumpToDiagnostic` không nhảy) | PASS |

## 7. Cách chạy lại kiểm chứng offline

Chạy từ gốc repository (không ghi file ngoài evidence khi dùng `--check`):

```sh
node --test tests/infra/editor-phase32.test.mjs
node --test tests/infra/editor-feedback-tc31-32.test.mjs
node infra/release/editor-phase32-audit.mjs --check
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/editor-phase32.md
```

Lệnh `node infra/release/editor-phase32-audit.mjs` (không kèm `--check`) chạy lại toàn bộ kiểm tra pure và
Chromium rồi ghi đè canonical JSON LF tại `infra/release/editor-phase32-evidence-v1.json`.

<!-- layout: historical -->

# Phase 29 · Khả năng tiếp cận: bàn phím, thứ tự focus và bảng phím

Tài liệu này ghi biên bản đo lường và phạm vi chứng minh cho 5 mục bàn phím/focus/tab-modal-editor-studio của Phase 29 (kèm các phần bàn phím, phóng to, giảm chuyển động, bảng và polling của mục kiểm thử bàn phím–màn hình).

## 1. Nhãn phạm vi và nguyên tắc bằng chứng

- **Phạm vi chứng minh (scope label):** `FOCUSED_DOM_HARNESS_PLUS_PURE_MODEL_AND_CLEAN_HEAD_MODULES` — trang DOM harness tập trung được phục vụ qua origin ảo `http://codenavi-a11y29.test` (chặn và trả lời bằng Playwright route, **0 socket máy chủ lắng nghe**), mô hình thuần `tests/spec-models/domain/accessibility/focus-keymap-model.mjs`, và các module **sạch ở HEAD** được import từ cây `git archive HEAD` sạch: `apps/web/src/core/ui/overlay.mjs`, `apps/web/src/domain/sysdesign/graph-document.mjs`, `apps/web/src/components/system-design/workbench.mjs`.
- **Module mô hình thuần:** `tests/spec-models/domain/accessibility/focus-keymap-model.mjs` không có DOM global, không import feature/component. Bộ xử lý phím trong harness gọi trực tiếp `resolveKeymapAction`, `reduceKeyboardPlacement`, `moveTableCell` và `reducePollAnnouncement` của mô hình này, nên hành vi đo trong Chromium khớp 1-1 với bảng phím và mô hình unit test.
- **Không tuyên bố wiring production:** `apps/web/src/features/workspace/workspace-view.mjs` không bị sửa và không được tuyên bố đã nối bảng phím mới (file này đang thay đổi ngoài phạm vi phiên). Các kiểm tra production component chỉ chạy trên module **sạch ở HEAD** trong cây extract sạch, không lấy từ working tree đang bẩn.
- **Tự động vs thật:** toàn bộ chuỗi tương tác dùng `page.keyboard` (Tab, Shift+Tab, Enter, Space, mũi tên, Escape, `Ctrl+Enter`, `Ctrl+Z`, `/`, `g`) trên trình duyệt Chromium thật qua `playwright-core`. Không có click chuột, không có sự kiện con trỏ/kéo thả trong vòng luyện tập và studio. Đây là **script tự động**, không phải thao tác thủ công của người dùng thật, và **không có giọng đọc trình đọc màn hình**.

## 2. Công cụ tái lập

- Audit: `infra/release/a11y-phase29-audit.mjs` — xuất `runAudit(options)` (trả đối tượng evidence có `payloadSha256`) và khi chạy trực tiếp ghi `infra/release/a11y-phase29-evidence-v1.json` (JSON chuẩn hóa khóa sắp xếp, LF, một newline cuối, không timestamp ngẫu nhiên và không đường dẫn máy).
- Kiểm thử: `tests/infra/a11y-phase29.test.mjs` — 10 test (9 test mô hình thuần + 1 test chạy lại `runAudit()` trong Chromium thật và so khớp `assert.deepStrictEqual` 100% với evidence JSON, kèm kiểm tra hash SHA-256 và các oracle cụ thể).

```sh
node infra/release/a11y-phase29-audit.mjs
node --test tests/infra/a11y-phase29.test.mjs
```

## 3. Bảng phím chuẩn (keymap canonical)

Bốn bề mặt trong `KEYMAP_TABLE` và `KEYMAP_SURFACES`: `tab`, `modal`, `editor`, `studio`. Chế độ kích hoạt tab: **automatic** (`TAB_ACTIVATION_MODE = "automatic"`), vòng lặp đầu/cuối (wrap-around), roving tabindex (`tabindex="0"` duy nhất ở tab đang chọn).

### Tab (`role="tablist"`, `role="tab"`, `role="tabpanel"`)

| Phím | Hành động (`action`) | `preventDefault` | Mô tả |
| --- | --- | --- | --- |
| `Tab` | `leaveTablist` | Không | Rời tab đang chọn tới nút hành động đầu tiên của panel đang mở |
| `ArrowRight` | `moveTabNext` (`delta: +1`) | Có | Tab kế tiếp theo vòng, đổi focus và chọn ngay |
| `ArrowLeft` | `moveTabPrev` (`delta: -1`) | Có | Tab trước đó theo vòng, đổi focus và chọn ngay |
| `Home` | `firstTab` | Có | Tab đầu tiên |
| `End` | `lastTab` | Có | Tab cuối cùng |
| `Enter` / `Space` | `activateTab` | Có | Kích hoạt tab đang focus (idempotent ở automatic) |

### Modal (`role="dialog"`, `aria-modal="true"`, chạy trên `overlay.mjs` clean HEAD)

| Phím | Hành động | Kết quả đo |
| --- | --- | --- |
| `Tab` | Bẫy focus tiến (`createFocusTrap`) | Luôn nằm trong dialog; cuối vòng quay về đầu |
| `Shift+Tab` | Bẫy focus lùi (`createFocusTrap`) | Luôn nằm trong dialog; đầu vòng quay về cuối |
| `Escape` | `closeModalAndRestoreFocus` | Đóng đúng 1 lần, gỡ `inert` nền, mở khóa scroll, focus về nút mở đúng 1 lần |

### Editor (`textarea` điều khiển bằng `resolveKeymapAction('editor', ...)`)

| Phím | Hành động | Mô tả |
| --- | --- | --- |
| `Tab` (chưa Escape) | `indentCode` | Chèn thụt đầu dòng, giữ focus trong editor |
| `Shift+Tab` (chưa Escape) | `outdentCode` | Xử lý thụt lùi trong editor |
| `Escape` | `armEditorExit` | Bật `exitArmed`, hiện hướng dẫn thoát và đưa vào `aria-live="polite"` |
| `Tab` ngay sau `Escape` | `exitEditorNext` | Thoát editor tới phần tử focus được kế tiếp bên ngoài (WCAG 2.1.2, không kẹt bàn phím) |
| `Shift+Tab` ngay sau `Escape` | `exitEditorPrev` | Thoát editor lùi về phần tử trước bên ngoài |
| Phím khác sau `Escape` (gõ chữ, mũi tên, Backspace) | `disarmEditorExit` | Hủy cờ thoát để tránh rời editor ngoài ý muốn; blur editor cũng hủy cờ |
| `Ctrl+Enter` (`Control+Enter`) | `submitOrRun` | Chạy/nộp bài trực tiếp từ editor, tách biệt hoàn toàn với Tab thụt đầu dòng |

Hướng dẫn mặc định luôn hiển thị qua `aria-describedby="editor-guidance editor-exit-hint"`: `Trong trình soạn thảo: Tab thụt đầu dòng; Ctrl+Enter chạy/nộp; Escape rồi Tab ngay để thoát editor.` Hướng dẫn khi bật cờ thoát: `Nhấn Tab ngay để thoát khỏi trình soạn thảo. Nhấn phím khác để tiếp tục gõ.`

### Studio (thao tác không kéo thả)

| Phím / ngữ cảnh | Hành động | Mô tả |
| --- | --- | --- |
| `g` (ngoài ô nhập liệu) | `focusStudioGraph` | Đưa focus vào nút nguồn đầu tiên của vùng sơ đồ studio |
| `Enter` / `Space` trên nút nguồn (idle) | `selectSourceForPlacement` | Chọn nguồn, mở bộ chọn đích, đưa hướng dẫn và mô tả đích đầu tiên vào live region **trước khi đặt** |
| `ArrowRight` / `ArrowDown` / `Tab` (đang chọn đích) | `moveTargetCandidate` (`delta: +1`) | Đổi focus sang ứng viên đích và thông báo mô tả đích trước khi đặt |
| `ArrowLeft` / `ArrowUp` / `Shift+Tab` (đang chọn đích) | `moveTargetCandidate` (`delta: -1`) | Đổi focus lùi và thông báo mô tả đích trước khi đặt |
| `Enter` / `Space` trên đích (picking) | `confirmPlacement` | Đặt cạnh qua `addEdge` của `graph-document.mjs`, thông báo kết quả **sau khi đặt** và trả focus về nút nguồn |
| `Escape` (picking) | `cancelPlacement` | Hủy phiên đặt hiện tại, không đổi số cạnh, trả focus về nút nguồn đúng 1 lần |
| `Ctrl+Z` / `Meta+z` | `undoPlacement` | Hoàn tác lần đặt qua `undo` của `graph-document.mjs` |

## 4. Luồng thay thế kéo thả (non-drag studio flow)

1. Nhấn `g` (hoặc Tab tới nút nguồn) → focus vào nút `ingress`; mỗi nút nguồn có `aria-describedby` trỏ tới `#studio-instructions`.
2. Nhấn `Enter` chọn nguồn → `phase = "picking"`, bộ chọn `#target-picker` hiện các nút đích, thứ tự thông báo ghi vào live region: hướng dẫn thao tác rồi mô tả đích đầu tiên (`Đích 1/2: Máy chủ ứng dụng (app). Mô tả trước khi đặt...`), số cạnh vẫn là 0.
3. `ArrowRight` / `ArrowLeft` duyệt đích: mỗi lần đổi đích ghi một thông báo `target-before-drop` trước khi có cạnh mới.
4. `Enter` hoặc `Space` xác nhận: `graph-document.mjs` thêm cạnh, thông báo cuối là `placement-after-drop` (`Kết quả sau khi đặt: đã đặt cạnh từ ... đến ...`). Chỉ số thứ tự đo được: `beforeDrop` order **3** < `afterDrop` order **4**.
5. `Ctrl+Z` hoàn tác cạnh vừa đặt; `Escape` khi đang chọn đích hủy phiên, giữ nguyên số cạnh và focus quay lại nút nguồn (`__studioSourceFocusCount = 1` trong cửa sổ hủy).
6. Đếm sự kiện `pointerdown`, `mousedown`, `click(detail>0)`, `dragstart`, `drop`: tất cả đều **0**.

## 5. Kết quả đo theo từng mục

### Mục 0: thứ tự focus, tiêu đề, liên kết bỏ qua, nhãn icon, lỗi trực tiếp, thao tác không kéo thả

- **Thứ tự focus:** chuỗi Tab trình duyệt trên probe là `fo-a → fo-b → fo-c`, khớp 100% với `computeFocusOrder`; model bỏ qua đúng **6** phần tử (`disabled`, `hidden`, `display:none`, `visibility:hidden`, tổ tiên `inert`, `tabindex="-1"`), `positiveTabIndexCount = 0`, `matchesDomOrder = true`. Probe riêng cho tabindex dương: 4 lần Tab thật ra đúng thứ tự `p-pos2 → p-pos10 → p-first → p-last` (`positiveTabIndexCount = 2`, `matchesDomOrder = false`).
- **Liên kết bỏ qua:** Tab đầu tiên từ `BODY` vào `#skip-link` (trước focus `left = -9999`, khi focus `left = 12`, `top = 12`, kích thước `203×43` px — nhìn thấy trực tiếp); `Enter` đặt hash `#main-content` và focus vào `MAIN#main-content`; Tab kế tiếp vào `fo-a` bên trong `<main>`, không quay lại nav header.
- **Tiêu đề:** dãy heading hiển thị `[1, 2, 3, 2, 2, 2, 2, 2, 2, 2]` (10 heading, đúng 1 `h1`, 0 cặp nhảy cấp).
- **Nhãn icon:** 4 nút chỉ biểu tượng có tên truy cập từ 4 nguồn khác nhau (`aria-label` "Lưu nháp", `aria-labelledby` "Xóa mục", `title` "Phóng to sơ đồ", `svg-title` "Lọc danh sách"); Playwright `getByRole('button', { name, exact: true })` khớp 1 nút mỗi tên (tức accessibility tree tên thật); control âm nút icon không tên bị mô hình bắt `iconOnlyUnnamed = true`.
- **Thông báo lỗi trực tiếp:** gửi form bằng `Enter` bàn phím → `aria-invalid="true"`, `aria-describedby` trỏ tới phần tử lỗi có text, `role="alert"` có MutationObserver ghi nhận cập nhật (không chỉ đổi màu).
- **Thao tác không kéo thả:** studio harness hoàn tất chọn nguồn → duyệt đích (mô tả trước đặt) → đặt bằng Space và bằng Enter (kết quả sau đặt) → `Ctrl+Z` hoàn tác → Escape hủy về nguồn đúng 1 lần; 0 sự kiện con trỏ/kéo thả. Thêm cross-check trên `createSysDesignWorkbench` clean HEAD: `w` bật wire tool (`aria-pressed="true"`), Tab tới `ingress` (17 Tab từ đầu; 1 Tab quay lại sau re-render) → `Enter` → 4 Tab tới `app` → `Enter` tạo cạnh `0 → 1` → `Ctrl+Z` về `0`, số lần focus rơi tạm vào `BODY` đo được **0**, sự kiện pointer/drag **0**.

Kết luận mục 0: **tick** trong phạm vi focused DOM harness + pure model + module clean HEAD (wiring production `workspace-view.mjs` ngoài phạm vi). Việc trình đọc màn hình thật đọc các thông báo `aria-live`/`role="alert"` là `NOT_RUN_SCREEN_READER` (chỉ chứng minh hợp đồng DOM/ARIA và thay đổi live region bằng MutationObserver).

### Mục 1: bàn phím, đọc màn hình, phóng to, giảm chuyển động, bảng, polling

Phần đo được (tất cả `PASS` trong Chromium thật):

- **Bàn phím:** các luồng focus/skip-link/modal/tabs/editor/studio/bảng/vòng luyện tập chạy thuần phím.
- **Phóng to 200% (reflow):** context `viewport` rộng **640 CSS px** (tương đương 200% của 1280 px theo WCAG 1.4.10) và `deviceScaleFactor = 2` — `scrollWidth <= clientWidth` trên `document.documentElement` trước và sau chuỗi Tab (`noPageHorizontalOverflow = true`), 12 đích Tab liên tiếp đều có khung hình chữ nhật lớn hơn 0 (`tag != BODY`).
- **Giảm chuyển động:** context `reducedMotion: 'reduce'` → `matchMedia('(prefers-reduced-motion: reduce)')` là `true`, computed `animation-duration = 0` giây (`0s`) và `transition-duration = 0` giây (`0s`); context đối chứng bình thường có `animation-duration = 2` giây (`2s`) và `transition-duration = 0.6` giây (`0.6s`), chứng minh CSS đã thực sự tắt chuyển động.
- **Điều hướng bảng:** lưới bảng có `scope="col"` trên mọi `th` cột và `scope="row"` trên `th` hàng, `aria-colindex` và `headers` khớp ID; chuỗi phím từ ô `(0,0)` qua `ArrowRight → ArrowRight → ArrowDown → ArrowLeft → ArrowUp → Home` đi đúng tọa độ `(0,0) → (0,1) → (0,2) → (1,2) → (1,1) → (0,1) → (0,0)` với đúng 1 `tabindex="0"`. Metadata hàng/cột đọc từ DOM (`rowHeader | colHeader | cellText`) có mặt đầy đủ. Giọng đọc của screen reader: `NOT_RUN_SCREEN_READER`.
- **Polling chỉ thông báo thay đổi quan trọng:** 10 mẫu poll gồm **7 poll no-op** (lặp `Đang chấm...` hoặc chỉ đổi phần trăm 5/10/25/40/55/70/85/99) và **3 chuyển tiếp có nghĩa** (`queued` → `running` → terminal `AC`); `progress` trực quan chạy tới `100` nhưng live region (`role="status"`, `aria-live="polite"`) chỉ nhận **3 lô MutationObserver / 3 bản ghi mutation** với đúng 3 thông báo trạng thái.

Phần giữ mở: **đọc màn hình** — `NOT_RUN_SCREEN_READER` cho NVDA, JAWS, VoiceOver, TalkBack. Vì vậy mục 1 giữ `open`.

### Mục 2: tìm bài, sửa lỗi, nộp và quay lại không kẹt focus, không phụ thuộc màu hoặc con trỏ

Chuỗi thuần bàn phím trên harness tập trung (`page.keyboard`, **0 mouse click, 0 pointerdown/mousedown/drag/drop**, 1 keyboard click `detail = 0` phát sinh tự nhiên từ phím Enter):

1. `/` đưa focus vào `#learner-search`; gõ `đường` + `Enter` lọc còn 2 bài (`p2`, `p4`) và cập nhật live region số bài tìm thấy.
2. `Tab` tới `p2` (`Đường đi ngắn nhất`), `Enter` mở chi tiết: focus vào `#detail-title` (`H3`), không rơi `BODY`.
3. `Tab` vào `#code-editor`; `Tab` đơn thuần chèn thụt đầu dòng và giữ focus trong editor; `Ctrl+Enter` nộp code lỗi → kết quả **WA** với badge text + glyph `✕ WA · Sai đáp án` và live region `Kết quả nộp: WA — Sai đáp án.`
4. `Escape` bật cờ thoát (`editorExitArmed = true`), hướng dẫn thoát hiện ra và đọc qua live region; `Tab` ngay thoát editor tới `#after-editor-btn` bên ngoài (`exitArmed` về `false`) — chứng minh **WCAG 2.1.2 không kẹt bàn phím**.
5. `Shift+Tab` quay lại editor, `Ctrl+A` và gõ `print(a + b)`, `Ctrl+Enter` nộp lại → **AC** với badge `✓ AC · Đạt` và live region `Kết quả nộp: AC — Đạt.`
6. Thoát editor bằng `Escape` rồi `Tab` lần nữa, `Tab` tới `#back-to-list-btn`, nhấn `Escape` quay lại danh sách: focus trở lại đúng bài gốc `p2` với số lần sự kiện `focus` trong cửa sổ quay lại đo được **1**, bộ lọc `'đường'` và danh sách 2 bài được giữ nguyên.

Trong **14 bước snapshot** sau bước khởi tạo, không bước nào có `activeElement === BODY` (`unexpectedBodyFocusCount = 0`, bước `initial` trước phím đầu tiên được ghi nhận riêng là `BODY`). Non-color encoding đo trên 5 badge trạng thái (`AC`, `WA`, `CE`, `TLE`, `RE`): mỗi badge có text + glyph riêng và 5 chữ ký `textLabel|symbolGlyph` khác nhau từng đôi một khi không dùng giá trị màu.

Kết luận mục 2: **tick** trong phạm vi focused DOM harness + pure model + module clean HEAD chạy trên Chromium thật (không tuyên bố production `workspace-view.mjs`, không tuyên bố trình đọc màn hình thật).

### Mục 3: bảng phím cho tab, modal, editor và studio

- Bảng phím chuẩn 21 dòng cho 4 bề mặt (`tab` 6, `modal` 3, `editor` 6, `studio` 6) nằm trong `KEYMAP_TABLE` và bảng mục 3 ở trên.
- Tab: chuỗi `ArrowRight` (bao gồm wrap `tab-3 → tab-1`), `ArrowLeft` wrap `tab-1 → tab-3`, `End`, `Home` đều khớp selected index, focus và roving `tabindex` (`0` chỉ ở 1 tab); `Tab` từ tab chọn đi vào nút của panel đang mở (`panel-1-btn`), `Shift+Tab` quay lại đúng `tab-1`.
- Modal: mở bằng `Enter` trên opener, focus vào trong dialog, 5 lần `Tab` + 4 lần `Shift+Tab` (tổng **9** bước) 100% giữ trong dialog; nền `main` và `header` có `inert = true`, body khóa scroll `cn-modal-open`; `Escape` đóng 1 lần (`dialogCount = 0`, `closeCount = 1`), trả focus về opener đúng **1** lần (`openerFocusEvents = 1`), gỡ inert và scroll lock; `Escape` thứ hai không đóng lặp và không làm mất focus (`closeCount` vẫn 1, focus vẫn trên opener).
- Editor: Escape có hướng dẫn rõ + `Tab` thoát ngay (WCAG 2.1.2), `Ctrl+Enter` nộp tách khỏi `Tab` thụt đầu dòng.
- Studio: mô tả đích trước đặt (order 3 trước order 4 sau đặt), thông báo kết quả sau đặt, `Escape` hủy về nguồn, `Ctrl+Z` hoàn tác.

Kết luận mục 3: **tick** trong phạm vi keymap model + harness DOM + `overlay.mjs`/`graph-document.mjs` clean HEAD trên Chromium thật.

### Mục 4: Bàn giao bằng chứng — Biên bản theo tổ hợp trình duyệt và trình đọc màn hình

Biên bản phân biệt rõ kết quả tự động với thao tác thật và theo từng tổ hợp trình duyệt / công nghệ hỗ trợ:

| Trình duyệt | Trình đọc màn hình | Loại bằng chứng | Kết quả | Ghi chú phạm vi |
| --- | --- | --- | --- | --- |
| Google Chrome / Chromium `Chrome/159.0.8154.113` | Không gắn trình đọc màn hình (keyboard-only script) | Tự động (`page.keyboard`, DOM, computed style, MutationObserver) | `PASS` (15/15 nhóm đo) | Chạy trong cây `git archive HEAD` sạch, 0 socket lắng nghe |
| Microsoft Edge (Chromium) `Edg/159.0.4402.78` | Không gắn trình đọc màn hình (keyboard-only script) | Tự động (cùng bộ đo đầy đủ) | `PASS` (15/15 nhóm đo, kết quả nhóm khớp Chrome) | Trình duyệt Chromium thứ hai đã cài sẵn máy |
| Chrome / Edge | NVDA | Thao tác với trình đọc màn hình thật | `NOT_RUN_SCREEN_READER` | Không có NVDA trong phiên chạy |
| Chrome / Edge | JAWS | Thao tác với trình đọc màn hình thật | `NOT_RUN_SCREEN_READER` | Không có JAWS trong phiên chạy |
| Safari (WebKit) | VoiceOver | Thao tác với trình đọc màn hình thật | `NOT_RUN_SCREEN_READER` (kèm WebKit `NOT_RUN_BROWSER_NOT_INSTALLED` trên máy Windows này) | Không tải thêm trình duyệt |
| Chrome Android trên thiết bị thật | TalkBack | Thiết bị vật lý + screen reader | `NOT_RUN_SCREEN_READER` và `NOT_RUN_PHYSICAL_DEVICE` | Không dùng `adb` / emulator |
| Firefox | NVDA / screen reader | Trình duyệt không phải Chromium | `NOT_RUN_BROWSER_NOT_INSTALLED` | Không phát hiện Firefox đã cài trên máy; không tự tải |

Kết luận mục 4: giữ **`open`**, vì nội dung mục yêu cầu biên bản theo tổ hợp **trình duyệt và trình đọc màn hình** trong khi mọi lượt trình đọc màn hình thật đều `NOT_RUN_SCREEN_READER`. Nhãn mở kèm sẵn bộ bằng chứng tự động Chromium (Chrome và Edge) đã đo.

## 6. Ranh giới `NOT_RUN` rõ ràng (giới hạn tuyên bố)

- `NOT_RUN_SCREEN_READER`: NVDA, JAWS, VoiceOver, TalkBack đều chưa chạy. Các kiểm tra "thông báo" ở đây chứng minh hợp đồng DOM/ARIA (`aria-live`, `role="alert"`, `aria-describedby`, thứ tự cập nhật text) bằng DOM và MutationObserver, không đo giọng đọc.
- `NOT_RUN_PHYSICAL_DEVICE`: không kiểm thử trên điện thoại/máy tính bảng vật lý, không thao tác bằng cử chỉ chạm hoặc phím vật lý ngoài bàn phím ảo do Playwright gửi.
- `NOT_RUN_BROWSER_NOT_INSTALLED`: Firefox và WebKit/Safari không được chạy vì chưa cài trên máy; không tự tải trình duyệt mới. Edge và Chrome đo thật đều là engine Chromium, không thay thế được engine Gecko/WebKit.
- Không tuyên bố production `workspace-view.mjs` wiring: file này không bị sửa; phạm vi đo là harness DOM tập trung, mô hình thuần và module sạch ở HEAD.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng khuyết tật vận động tay/mắt thật.
- `NOT_RUN_CI`: các kết quả ở trên chạy cục bộ trên máy Windows hiện tại; chưa phải lượt chạy GitHub Actions CI.

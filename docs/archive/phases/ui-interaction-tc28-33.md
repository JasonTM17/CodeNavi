<!-- layout: historical -->

# Kiểm chứng tương tác giao diện và phản hồi biên tập: TC-28, TC-29, TC-31, TC-32, TC-33

Tài liệu ghi kết quả đo thật bằng code production hiện có của repo và Chromium headless thật cho năm mục TC thuộc các Phase 28, 29, 31, 32, 33. Mọi kết luận dưới đây tách bạch giữa (a) mục TC kiểm chứng đạt, (b) quan sát phụ chưa đủ để đóng các mục checklist khác, và (c) phạm vi `NOT_RUN` thật sự chưa chạy.

## 1. Phạm vi, môi trường và cách cô lập

- Trình duyệt đo: Chromium 159.0.8154.113 (Google Chrome cài tại `C:\Program Files\Google\Chrome\Application\chrome.exe`, chạy headless qua Playwright `playwright-core`). Máy chỉ có trình duyệt đơn lẻ này cho ma trận tự động; không tuyên bố kết quả trên Safari, Firefox hay trình duyệt di động.
- Hai file kiểm thử mới (cả hai chạy mặc định, 0 ca `skip`):
  - `tests/infra/ui-interaction-tc28-29-33.test.mjs` — 4 test `node:test`: TC-28, bằng chứng bổ sung Phase 28 (danh mục, 6 mẫu chuột/phím/chạm, trạng thái không áp dụng), TC-29, TC-33.
  - `tests/infra/editor-feedback-tc31-32.test.mjs` — 2 test `node:test`: TC-31 và TC-32 (chạy cả phần pure trong Node lẫn DOM thật trong Chromium).
- Mạng hoàn toàn qua virtual origin `http://codenavi.test` chặn bởi Playwright `context.route`: HTML/CSS/module `.mjs` được đọc từ đĩa `apps/web`, API dưới `/codenavi/api/v1/...` do route mock trả lởi JSON/độ trễ có kiểm soát. **0 socket server listen trên máy chủ**, tuyệt đối không dùng cổng 8888, không chạy backend thật, không chạy Docker/`adb`/emulator. Mọi request ra ngoài origin ảo bị `abort`.
- Nguyên tắc dùng module thật (không sửa bất kỳ file tracked nào):
  - TC-28: màn chơi thật `renderGameLevelView` trong `apps/web/src/features/game/level-view.mjs` (nút Run thật `data-action="game-run"`, hàm `submit('run')` và `setControlsDisabled` thật) và trang gallery thật `apps/web/design-system.html` + `apps/web/src/features/design-system/sample-gallery.mjs` + helper overlay thật `apps/web/src/core/ui/overlay.mjs`.
  - TC-29: `createSysDesignWorkbench` trong `apps/web/src/components/system-design/workbench.mjs` cùng canvas/handler thật trong `apps/web/src/components/system-design/canvas.mjs`, cùng Dialog gallery và CSS thật. File `workbench.mjs` đang được session khác sửa ở working tree; phần handler bàn phím, `addEdge`, `undo` và `Ctrl+Z` không nằm trong diff của session đó (diff working tree chỉ đổi hàm `reachableNodeIds`), và kiểm chứng trên cây `git archive HEAD` chạy đúng bản `HEAD` của file này.
  - TC-31: `createProblemDrawer` trong `apps/web/src/components/problem-drawer.mjs` (bộ đếm `loadSeq` chống phản hồi muộn, nút `Thử lại`), cache thật `apps/web/src/core/http/catalog-cache.mjs` (`invalidateCatalog`), và HTTP client thật `apps/web/src/core/http/api.mjs` (`api`, `guardedApi`, `API_TIMEOUTS`), bổ sung hợp đồng copy trạng thái thật `tests/spec-models/domain/feedback-states.mjs`.
  - TC-32: `mapDiagnostics`, `isStale` trong `apps/web/src/domain/compile-diagnostics.mjs`, `digestSource` trong `apps/web/src/domain/ide-history.mjs`, chuyển line/column sang offset trong `patternViolations` của `tests/spec-models/domain/feedback-states.mjs`, và cursor/status bar thật của `attachCodeEditorGutter` + `cursorPositionOf` trong `apps/web/src/components/code-editor-gutter.mjs`.
  - TC-33: màn chơi thật `renderGameLevelView` ở chế độ System Design (có workbench, phone sheet, 2 `ResizeObserver`, listener `window`), đo vòng đởi bằng instrumentation gắn trước mọi script qua `context.addInitScript`.

## 2. TC-28 — Double Enter khi Run đang gửi và mở/đóng Dialog (PASS)

Văn bản TC: "Nhấn Enter hai lần khi Run đang gửi, mở rồi đóng Dialog. Có 1 lệnh chạy và 1 lần trả focus, không mất nội dung Field."

### Số đo thật

| Chỉ số | Kết quả đo |
| --- | --- |
| Phím thực hiện | `Enter` lần 1, chờ 30 ms bằng timer trình duyệt, `Enter` lần 2; snapshot đo ở `54,4 ms` sau khi fetch Run bắt đầu (trong cửa sổ response chậm 650 ms) |
| `window.__runCalls` ngay sau double Enter và sau khi hoàn tất | **1** và **1** |
| Số `POST /codenavi/api/v1/runs` thực nhận ở route mock | **1** |
| Nút Run `disabled` khi đang gửi (trước/sau gọi `.click()` lúc disabled) | `true` / `true` |
| Nút Run `disabled` sau khi hoàn tất | `false` |
| Cơ chế bảo vệ thật | Native `disabled` guard: `setControlsDisabled(true)` trong `apps/web/src/features/game/level-view.mjs` đặt `runButton.disabled = true` trước `await api('/runs', ...)`, bật lại trong `finally`; kèm `idempotencyKey` dùng lại trong `operationKey`, chặn tái nhập `submit()` khi đang có `activeController`, và `aria-busy="true"` khi chờ. Đây là native button guard kết hợp in-flight guard, nên phím Enter thứ hai và `.click()` trực tiếp trên nút disabled đều không kích hoạt request thứ hai. |
| Focus sau khi Run hoàn tất | `setControlsDisabled(false)` trong `finally` bật lại nút, gỡ `aria-busy` và khôi phục focus về đúng nút Run đã kích hoạt khi native `disabled` làm focus tạm rơi về `BODY` trong lúc chờ; đo được `document.activeElement` là `button[data-action="game-run"]` sau khi hoàn tất. |
| Field nhập bằng bàn phím trước mở Dialog | `'giá trị nháp không mất'` |
| Focus trước khi mở / lúc mở / sau `Escape` | opener (`BUTTON.cn-button.primary`) / nút `×` (`aria-label` "Đóng") bên trong `[role="dialog"][aria-modal="true"]` / đúng opener (`document.activeElement === opener` bằng `true`) |
| `focusReturns` (đếm sự kiện `focus` trên opener) | **1** |
| Trạng thái nền khi Dialog mở / sau đóng | `inert` trên `#codenavi` và `body.cn-modal-open` = `true` / cả hai về `false`; `[role="dialog"]` còn 0 |
| Giá trị Field sau khi mở và đóng Dialog | `'giá trị nháp không mất'` (nguyên vẹn) |

### Bằng chứng bổ sung cho checklist Phase 28

- Danh mục 12 mục trên trang mẫu và cách đối chiếu với tên gọi trong checklist:

| Tên checklist | Thành phần / slot thật đã kiểm | Trạng thái có nghĩa / đã quan sát |
| --- | --- | --- |
| Button | Slot `button`, `.cn-button` | `default`, `hover` (CSS thật), `focus`, `active`, `selected`, `disabled`, `loading` (nút có `aria-busy="true"` và `disabled`) |
| TextField | Slot `input`, `.cn-input` trong `label.cn-field` | `default`, `focus`, `error` (`aria-invalid="true"` + text lỗi), `disabled`, `long-data` (giá trị 160 ký tự giữ nguyên 160) |
| Select | Slot `select`, `.cn-select` có `aria-label` | `default`, `focus`, `disabled` |
| Table | Slot `table`, `.cn-table-wrap` | `default`, `empty`, `loading`, `long-data` (cuộn ngang trong `.cn-table-wrap`, không tràn trang) |
| Dialog | Slot `dialog` gọi `openDialog` thật | Mở/đóng thật, focus trap, nền `inert`, khóa cuộn, trả focus |
| Drawer | Slot `panel` render `.cn-drawer-panel` và `createProblemDrawer` thật | Overlay drawer thật, tab track roving tabindex, Esc đóng |
| Toast | Slot `toast`, `#cn-toasts` (`role="status"`, `aria-live="polite"`) và item lỗi (`role="alert"`, `aria-live="assertive"`) | `success`, `error`, `offline` (`role="alert"`), `default` (`role="status"`); nút đóng `aria-label` thật |
| EmptyState | Slot `empty` qua hàm `empty()` thật | Có tiêu đề, mô tả và hành động tùy chọn; rỗng hợp lệ kiểm thêm ở TC-31 |
| Badge verdict | Slot `verdict`, `verdictBadge()` | Text `AC`, `WA`, `CE`, `TLE`, `MLE`, `RE`, `SE`, và trạng thái pending `running` không bịa phần trăm |
| Tooltip | Slot `tooltip` | Vẫn là **khoảng trống được đánh dấu rõ**: phần tử có `data-gap="tooltip-component-absent"` và ghi chú chưa có component tooltip riêng (chỉ `title` gốc) |

- Sáu mẫu tương tác đã đo đủ **chuột + bàn phím + chạm (`locator.tap()` trong context `hasTouch: true`)**:
  1. Button: click chuột, Enter bàn phím và tap chạm cho **3** sự kiện `click` (mỗi đầu vào 1 lần).
  2. TextField: chuột focus, bàn phím gõ `'nháp chạm'`, tap chạm giữ nguyên giá trị `'nháp chạm'`.
  3. Dialog: Enter mở/Escape đóng (trả focus opener); chuột click mở/click `Đóng`; tap mở/tap `Hành động chính` đóng — cả ba chu kỳ đều gỡ sạch Dialog.
  4. Toast: chuột mở toast thành công (`aria-live="polite"`), phím Enter trên nút đóng gỡ toast; toast lỗi `role="alert"` bị gỡ bằng tap chạm trước hết 4.000 ms timeout mặc định.
  5. Tab (`tablist` thật của track drawer): `ArrowRight`/`ArrowLeft` đổi `aria-selected` đúng tab trước/sau; click chuột và tap chạm cũng chọn đúng tab tương ứng; `Escape` đóng modal.
  6. Verdict badge + Table: badge là nhãn tĩnh có text mã verdict, bảng dài cuộn trong `.cn-table-wrap` (`overflow-x` computed là `auto`/`scroll`).
- Độ dài nhãn: input dài giữ đủ 160 ký tự; tiêu đề dài trong tree có `text-overflow: ellipsis` và `overflow` hạn chế trong cột của nó.

Trạng thái không áp dụng (kèm lý do, không ép áp cho đủ bộ):

- Verdict badge tĩnh — `hover`/`active`/`disabled`/`selected`: nhãn phản hồi chỉ đọc, không có hành động; trạng thái tương tác thuộc về hàng/thẻ chứa nó.
- Khung Table — `disabled`: thẻ bảng không có trạng thái vô hiệu hóa native; chỉ đọc/rỗng/đang tải thể hiện bằng nội dung dòng, skeleton hoặc `aria-busy`.
- Tooltip hiện tại (`title` gốc) — `selected`/`disabled`/`error`: tooltip là mô tả tạm thởi theo hover/focus, không phải ô nhập giá trị.
- Skeleton — `hover`/`focus`/`error`/`selected`: placeholder tải không tương tác.

Lưu ý: các thẻ trạng thái trong gallery chủ yếu là slot trưng bày; ví dụ slot Tab của gallery không gắn handler chuyển tab (đã kiểm chức năng chuyển tab ở `tablist` thật của drawer), và slot `hover` phụ thuộc CSS `:hover` thật. Vì vậy không suy diễn mọi tổ hợp trạng thái từ số thẻ.

## 3. TC-29 — Khả năng tiếp cận bàn phím (PASS mục TC)

Văn bản TC: "Chỉ dùng bàn phím tạo một cạnh rồi hoàn tác, mở modal và đóng bằng Escape. Không kẹt focus hoặc phải dựa riêng vào màu."

### Chuỗi phím thuần bàn phím (0 click chuột, 0 gọi `.focus()` trong chuỗi này)

Bắt đầu từ `document.body`, dùng `page.keyboard.press` duy nhất:

| Bước | Thao tác | Số đo thật |
| --- | --- | --- |
| 1 | Tab liên tiếp từ `body` tới thẻ node `ingress` | Đạt sau **44** lần Tab (`activeElement` là `DIV.cn-sd-node[data-node-id="ingress"]`, `tabindex="0"`) |
| 2 | Phím `w` bật chế độ nối dây | `wireToolBtn` `aria-pressed="true"`, banner hướng dẫn hiện chữ: "Chế độ nối dây: nhấp vào nút nguồn rồi nhấp nút đích để tạo kết nối (Esc để thoát)." |
| 3 | Tab quay lại thẻ `ingress` rồi `Enter` | Đạt sau **1** lần Tab; banner đổi thành văn bản mô tả đích trước đặt: `Đang nối dây (Tự động) từ "ingress" — thả hoặc nhấp vào nút đích để nối, nhấn Esc để hủy.` |
| 4 | Tab tới thẻ đích `app` rồi `Enter` | Đạt sau **4** lần Tab; số cạnh từ **0 → 1**, cạnh tạo được là `{ "from": "ingress", "to": "app" }` |
| 5 | `Control+z` | Số cạnh **1 → 0** (`edges` về mảng rỗng ban đầu); nút undo `[data-action="undo"]` `disabled="true"` và `aria-label` "Hoàn tác (Ctrl+Z)" |
| 6 | Tab tới nút mở Dialog gallery rồi `Enter` | Đạt sau **34** lần Tab trên trang tích hợp; focus ngay vào nút `×` (`.cn-modal-close`) trong Dialog |
| 7 | 5 lần `Tab` liên tiếp + 1 lần `Shift+Tab` trong khi modal mở | Cả **6/6** lần `document.activeElement` đều nằm trong `[role="dialog"]` (chuỗi vòng quanh: `Hành động chính` → `Đóng` → `×` → `Hành động chính` → `Đóng` → `Shift+Tab` về `Hành động chính`); không lần nào rơi vào `BODY`; `#codenavi` vẫn `inert`, `body` vẫn `cn-modal-open` |
| 8 | `Escape` | Dialog biến mất khỏi DOM; focus quay đúng về nút mở "Mở hộp thoại" trên trang (không kẹt trong modal cũ, không rơi vào `body`), `inert` và khóa cuộn được gỡ |
| 9 | `Escape` thêm lần nữa khi modal đã đóng | Không lỗi JS; focus vẫn nằm trên nút mở, không mất |

Quan sát UX trung thực (không phải kẹt focus): sau khi gõ `w` hoặc `Enter` trên thẻ node, `renderCanvas()` trong `apps/web/src/components/system-design/canvas.mjs` dựng lại các thẻ node nên trình duyệt chuyển điểm bắt đầu điều hướng tuần tự về `BODY` (`activeTag` = `BODY` sau phím đó). NgườI dùng chỉ cần Tab tiếp (đo được **1** lần Tab tới nguồn và **4** lần Tab tới đích) là tiếp tục thao tác được mà không phải chuột. Đây là điểm có thể cải thiện giữ focus ở thẻ node khi vẽ lại, nhưng chuỗi phím vẫn hoàn tất tạo cạnh + hoàn tác mà không kẹt.

### Chỉ báo không phụ thuộc riêng màu (6 trạng thái thật đã kiểm nội dung DOM/ARIA/computed)

| Trạng thái | Kênh phi-màu đo được thật |
| --- | --- |
| Field lỗi (`email` `sai@`) | `aria-invalid="true"` và văn bản lỗi hiển thị `'Địa chỉ chưa hợp lệ'` |
| Thông báo offline | `role="alert"` và văn bản `'Mất kết nối — đang dùng dữ liệu đã tải.'` |
| Hàng tree đang chọn | `aria-selected="true"` và text `'1World 1 · Nền tảng8 màn'` (marker `1` + tiêu đề) |
| Tab đang chọn | `aria-selected="true"` và text `'Tab đang chọn'` |
| Verdict badges | Mã text rõ nét: `AC`, `WA`, `CE`, `TLE`, `MLE`, `RE`, `SE`, `running` (không chỉ khác màu nền) |
| Preflight workbench / chế độ nối dây | Tiền tố glyph thật: text `'✕ Chưa nối tới máy chủ xử lý⚠ 2 nút chưa được nối'` (`✕`/`⚠` kèm mô tả), thêm `aria-pressed` và banner hướng dẫn bằng chữ của chế độ nối dây |

### Giới hạn `NOT_RUN` của Phase 29

- Trình đọc màn hình thật: NVDA `NOT_RUN`, VoiceOver `NOT_RUN`, TalkBack `NOT_RUN`. Các kiểm chứng trên là tự động trong Chromium headless, không phải thao tác thật kèm trình đọc màn hình, và không suy từ axe.
- Thiết bị cảm ứng vật lý/thiết bị Android/iOS thật: `NOT_RUN` (chạm ở Phase 28 là `tap` giả lập của Chromium desktop).
- Ma trận tương phản toàn trang, phóng đại/zoom trên mọi màn và luồng tìm bài → sửa lỗi → nộp → quay lại đầu-cuối trên workspace thật: `NOT_RUN` trong lượt kiểm chứng này.

## 4. TC-31 — Trạng thái tải, lỗi và phục hồi (PASS mục TC)

Văn bản TC: "Cho yêu cầu A lỗi sau B thành công rồi thử 403. Không ghi đè B, không tiếp tục hiện dữ liệu đã mất quyền, 0 retry vô hạn."

### Diễn biến thởi gian thật trên `createProblemDrawer` (mở/đóng bằng `Enter`/`Escape` trên trigger thật)

| Mốc | Tình huống mô phỏng mạng | State/DOM đo được thật | Số request |
| --- | --- | --- | --- |
| A chậm | `GET /problems` trả `500` sau **380 ms**, body lỗi `{ error: { code: "INTERNAL_ERROR" } }` | Drawer mở, `loadSeq` đánh dấu lượt A | A = **1** request |
| B nhanh (phát sau khi Esc đóng A và mở lại bằng phím) | `GET /problems` trả `200` sau **25 ms** với item tiêu đề `'B-ok payload dữ liệu hợp lệ'` | B hiển thị sau khoảng **267 ms** từ lúc bắt đầu A: text `#cn-drawer-list` là `'◔Đã thử7. B-ok payload dữ liệu hợp lệ'`, `aria-busy` đã gỡ (có glyph trạng thái `'◔'` và chữ `'Đã thử'`, không chỉ màu) | B = **1** request |
| A lỗi muộn (kiểm tại mốc 720 ms, sau khi 500 của A đã trả về) | Phản hồi lỗi của A đến sau B | Text danh sách vẫn nguyên `'◔Đã thử7. B-ok payload dữ liệu hợp lệ'`; không có banner lỗi `'Không tải được danh sách bài'`, không có nút `Thử lại` của lỗi A, drawer vẫn mở (`data-open="true"`) | Không phát sinh request thêm |
| C — HTTP 403 trong lúc đang hiển thị B | `GET /problems` trả `403` body `{ error: { code: "FORBIDDEN" } }` | Nội dung thay thành `'Không tải được danh sách bài.Thử lại'`; nút duy nhất là `Thử lại`; `containsBOk = false`, `bodyTextContainsBOk = false` (kể cả toàn bộ `document.body` đều không còn chuỗi `B-ok`) | 403 = **1** request sau chờ 800 ms (**0 retry tự động**) |
| Bấm `Thử lại` 1 lần bằng bàn phím (`Enter`) | Server vẫn trả 403 | Thử lại **1 lần ứng với 1 phím Enter**, tổng số request 403 tăng đúng từ **1 → 2** và đứng yên sau 700 ms tiếp theo; dữ liệu B không quay lại | Tổng C403 = **2** (1 tự động lần mở + 1 do ngườI dùng bấm) |
| Rỗng hợp lệ (kiểm phân biệt với 403) | `GET /problems` trả `200` `{ items: [], total: 0 }` | Text là `'Không tìm thấy bài phù hợp.'`, không có thông báo lỗi `'Không tải được'` | Khác hẳn trạng thái mất quyền |

Cơ chế production thật bảo đảm kết quả: `loadProblems()` trong `apps/web/src/components/problem-drawer.mjs` gắn `const seq = ++loadSeq` (sequence token của lượt tải, đóng vai trò `requestId`) và kiểm `if (!isOpen || seq !== loadSeq) return;` trong **cả nhánh thành công lẫn nhánh lỗi**; `close()` tăng `loadSeq` hủy hiệu lực lượt đang bay. Khi bắt đầu lượt mới, hàm thay ngay nội dung bằng skeleton; khi lỗi, thay hẳn danh sách cũ bằng thông báo lỗi + nút `Thử lại` nên không giữ lại dữ liệu đã mất quyền.

### Chính sách retry và ánh xạ mã HTTP trên `api.mjs`

- Ánh xạ lỗi HTTP đo trực tiếp bằng hàm `api()` thật trong Chromium:

| Đầu vào server trả về | `error.code` từ `api()` | Số lần fetch tự gọi |
| --- | --- | --- |
| 401 không phải JSON (trang login) | `SESSION_REQUIRED` | 1 |
| 403 không phải JSON | `HTTP_403` | 1 |
| 403 JSON `{ error: { code: "FORBIDDEN" } }` | `FORBIDDEN` (bị drawer bắt và hiện trạng thái lỗi chung có nút thử lại) | 1 (tại lượt 403 tự động) |
| 409 JSON `IDEMPOTENCY_CONFLICT` | `IDEMPOTENCY_CONFLICT` | 1 |
| 429 JSON `RATE_LIMITED` (kèm `Retry-After: 5`) | `RATE_LIMITED` | 1 |
| 503 JSON `SERVICE_UNAVAILABLE` | `SERVICE_UNAVAILABLE` | 1 (và 0 request nền trong 600 ms chờ thêm) |
| Chậm quá `timeoutMs` | `TIMEOUT` (từ `AbortSignal.timeout`, map `TimeoutError`) | 1 |
| Lỗi `CSRF` lặp lại mãi mãi khi gọi `guardedApi` | Trả ném lại `CSRF`; số lần POST đúng **2** (1 lần đầu + đúng 1 lần retry sau `freshSession`; số lần GET `/session` = 2) | Dừng hữu hạn, 0 đệ quy vô hạn |

- Hợp đồng copy từ `feedback-states.mjs` thật: mẫu `verdictState({ lifecycle: 'finished', verdict: 'SE', supportCode: 'JUDGE_DOWN' })` sinh `kind = "system"`, giữ `supportCode = "JUDGE_DOWN"`, nhãn Việt `'Lỗi hệ thống chấm (SE)'` và nhãn Anh `'Judge system error (SE)'`, hướng dẫn bước tiếp theo song ngữ có chèn mã hỗ trợ.

### Phát hiện quan trọng ngoài điều kiện mục TC-31 (giữ mở mục checklist liên quan focus sau thử lại)

Sau khi focus đang nằm trên nút `Thử lại` và ngườI dùng bấm Enter để thử lại, `document.activeElement` đo được là **`BODY`**, `activeInsideDrawer = false`. Nguyên nhân gốc (root cause trong code production, không sửa vì nằm ngoài whitelist): `loadProblems()` chạy lại thực hiện `listEl.replaceChildren(skeleton('list'))`, gỡ nút `Thử lại` đang có focus khỏi DOM mà không chuyển focus vào tiêu đề/trạng thái drawer hoặc vào nút `Thử lại` mới khi render lại lỗi. (Khi bấm `Escape` sau đó, `close()` vẫn trả focus đúng về `#open-drawer` và gỡ `cn-modal-open`.)

Các phần chưa chạy (`NOT_RUN`): hành vi `UNKNOWN` đối soát sau timeout khi ghi (`D5`, không hiện nút "Nộp lại" tự động) trên luồng nộp bài thật, mở modal đăng nhập khi `401` trên màn workspace thật, và xử lý hết quota game khác rate-limit tại UI (`429` mới kiểm mức mã lỗi `api()`).

## 5. TC-32 — Khả dụng editor và vị trí lỗi (PASS mục TC)

Văn bản TC: "Dùng tiếng Việt, emoji, tab và CRLF trước dòng lỗi. Bốn mẫu mở đúng vị trí, kết quả cũ không di chuyển con trỏ bản mới."

### Dữ liệu nguồn và quy ước tọa độ thật của module

Source thử gồm 5 dòng nối bằng `\r\n` (CRLF):

1. Dòng 1: `"\t// Xin chào thế giới — độ dài tiếng Việt 🚀🧪"` (dấu tiếng Việt + tab đầu dòng + 2 emoji ngoài BMP — 2 emoji chiếm **4** UTF-16 code units).
2. Dòng 2: `"\tconst lờIChào = \"🚀🧪\"; // tiếng Việt"`.
3. Dòng 3: `"\t// dòng thứ ba có tab\tthụt và emoji 🧪"` (tab ở giữa dòng).
4. Dòng 4 (dòng lỗi): `"\t\tconst kếtQuả = missingFn();"`. Token lỗi `missingFn` bắt đầu ở **column 18** (1-indexed tính theo UTF-16 code units như JS).
5. Dòng 5: `"console.log(kếtQuả);"`.

Cần nói đúng bản chất `compile-diagnostics.mjs`: `mapDiagnostics` **không parse chuỗi stderr thô** để lấy số dòng (đây là thiết kế cố ý chống nhảy nhầm vào vị trí chưa chứng minh). Nó nhận `payload` JSON từ máy chấm với bốn nhánh dữ liệu thô (`diagnostics[]`, `compileError`, `stderr` không kèm line thì `line = null`, `message` không kèm line thì `line = null`), lấy `line`/`column` ở các trường cấu trúc và chỉ cho `jumpable = true` khi provenance là `user` và dòng nằm trong `[1, maxSourceLines]` (`lineCount` chuẩn hóa `\r\n` về `\n` khi đếm, đo được `maxSourceLines = 5`). Cột do payload báo được dùng làm cột 1-indexed theo UTF-16 khi đặt con trỏ; module không tự quy đổi byte offset UTF-8 sang UTF-16 (việc quy đổi byte của compiler phải do adapter máy chấm thực hiện trước khi gửi payload — phần adapter này là `NOT_RUN` ở đây).

### Bốn mẫu payload khác nhau đi qua `mapDiagnostics` thật và mở trên `<textarea>` thật

| # | Mẫu payload (nhánh code thật khác nhau) | Kết quả `mapDiagnostics` | Vị trí con trỏ sau mở |
| --- | --- | --- | --- |
| 1 | `{ provenance: 'user', diagnostics: [{ line: 4, column: 18, ... }] }` (token provenance ở payload + số nguyên) | `line=4`, `column=18`, `provenance=user`, `jumpable=true`, `code=COMPILE_ERROR` | CRLF offset **146**, `<textarea>` `selectionStart=143`, `Ln 4, Col 18` |
| 2 | `{ diagnostics: [{ file: 'submission.py', line: '4', col: '18', ... }] }` (chuỗi số + alias `col` + tên file học viên) | `line=4`, `column=18`, `provenance=user`, `jumpable=true`, `code=COMPILE_ERROR` | CRLF offset **146**, `<textarea>` `selectionStart=143`, `Ln 4, Col 18` |
| 3 | `{ sourceFile: 'solution.cpp', diagnostics: [{ file: 'src/solution.cpp', startLine: 4, startColumn: 18, text: ..., code: 'CXX_UNDECLARED' }] }` (khớp basename `sourceFile` + `startLine`/`startColumn` + `text` alias + `code` tùy chỉnh) | `line=4`, `column=18`, `provenance=user`, `jumpable=true`, `code=CXX_UNDECLARED` | CRLF offset **146**, `<textarea>` `selectionStart=143`, `Ln 4, Col 18` |
| 4 | `{ provenance: 'user', compileError: { col: 18, message: ... }, compileLine: 4 }` (nhánh `compileError` + fallback `compileLine` khi thiếu `line`) | `line=4`, `column=18`, `provenance=user`, `jumpable=true`, `code=COMPILE_ERROR` | CRLF offset **146**, `<textarea>` `selectionStart=143`, `Ln 4, Col 18` |

Tính chính xác vị trí đã kiểm bằng hai cách độc lập:
- Trên chuỗi CRLF gốc, `patternViolations` (dùng `provenSpanOf`) cho `span.startOffset = 146`, trùng phép tính cộng độ dài dòng độc lập `crlfLineStartOffset` (`129 + 18 - 1 = 146`), và `source.slice(146, 146 + 9)` là `'missingFn'` (không lệch vào ký tự `\r` của CRLF trước đó). `cursorPositionOf` tại offset 146 cho `line = 4`, `column = 18`.
- Khi gán chuỗi CRLF vào `<textarea>` trong Chromium, `.value` **chuẩn hóa `\r\n` thành `\n`** theo chuẩn HTML (`textareaNormalizedCrlfToLf = true` — mất 3 ký tự `\r` trước dòng 4 nên offset trên `.value` là `146 - 3 = 143`). Vì vậy digest kiểm staleness trong trình duyệt được bind theo đúng nội dung buffer của `<textarea>` (cơ chế `sourceDigest` được truyền rõ mà `mapDiagnostics` hỗ trợ). Trên `<textarea>` thật với `attachCodeEditorGutter` thật, cả 4 mẫu đều làm thanh trạng thái hiển thị đúng chuỗi `'Ln 4, Col 18'`, gutter active dòng `'4'`, `selectionStart = 143` và ký tự tại con trỏ là `'missingFn'`.

### Kết quả cũ không di chuyển con trỏ bản mới

- Bản cũ có `sourceDigest` là `fnv1a64:e36f9b9bc6593ea5`; sau khi ngườI dùng chèn thêm 2 dòng phía trên (dòng lỗi dịch từ dòng 4 xuống dòng 6) và sửa buffer, digest mới là `fnv1a64:cd04975d240986c6` (khác nhau).
- NgườI dùng đang đặt con trỏ tại `selectionStart = 98` (`Ln 4, Col 14` trên buffer mới, active gutter line `4`). Kết quả chẩn đoán của bản cũ đến muộn: `isStale(oldDiag, currentDigest)` trả **true**; áp quy tắc bảo vệ `if (stale || !diag.jumpable) return;` → `jumped = false`, **`cursorAfter = 98` bằng `cursorBefore = 98`**, active line vẫn là `'4'` (không đổi).
- Sau đó chạy chẩn đoán của bản hiện tại (`line = 6, column = 18`): `isStale` trả **false** → mở nhảy đúng tới `selectionStart = 181`, vị trí `line = 6`, `column = 18`, thanh trạng thái `'Ln 6, Col 18'`, ký tự tại con trỏ là `'missingFn'`.
- Kiểm bổ sung an toàn gõ Telex/VNI: `code-editor-gutter.mjs` bỏ qua sự kiện `keydown` khi `isComposing === true` (kiểm chứng bằng phím Tab trong lúc composing: giá trị buffer không đổi).

### Điểm nối production còn thiếu trên `HEAD` (ảnh hưởng checklist Phase 32 khác, không làm sai mục TC-32)

`git grep` trên repo cho thấy trên `HEAD` chỉ có `apps/web/src/domain/compile-diagnostics.mjs` và các file test tham chiếu `mapDiagnostics` — **`workspace-view.mjs` chưa import `compile-diagnostics.mjs`, `editor-settings.mjs`, `ide-history.mjs` hay `custom-tests.mjs`**. Điều này khớp đúng cảnh báo tích hợp F1 trong mô tả Phase 32 của kế hoạch. Ngoài ra phần quy đổi UTF-8 byte offset của C++/Python sang cột UTF-16 nằm ở adapter máy chấm, chưa kiểm ở đây (`NOT_RUN`). Vì vậy các mục checklist nói về hành vi thật trong màn workspace (mở lỗi từ kết quả chấm trong workspace, giữ focus khi đang gõ ở workspace, chọn bản đã chấm, thao tác trở lại dòng lỗi qua UI workspace) **giữ mở**.

## 6. TC-33 — Bàn giao và tách module: vòng đởi mount/dispose (PASS mục TC)

Văn bản TC: "Vào và rờI cùng màn 10 lần, nhấn Run một lần. Có 1 request, số observer và listener còn sống về mức nền sau dispose."

### Màn thật được chọn và cách đo

Chọn `renderGameLevelView` ở chế độ `system_design` từ `apps/web/src/features/game/level-view.mjs` — màn thật có nút Run `data-action="game-run"`, workbench với canvas (`window` keydown), `topbarObserver` (`ResizeObserver` quan sát thanh topbar thật), ResizeObserver của editor/canvas, media query listeners và hàm `dispose()` chính thức.

Instrumentation qua `context.addInitScript` trước mọi script:
- Bọc `EventTarget.prototype.addEventListener`/`removeEventListener`, lưu theo bộ `(target, type, listener, capture)` nên đăng ký trùng chỉ cộng 1 lần, gỡ khớp mới trừ. Tách riêng listener trên `window`, `document`, `body`/`documentElement` (các target này sống mãi qua các lần đổi màn nên rò listener ở đây là rò thật), listener trên phần tử **còn nối DOM** (`isConnected === true`) và listener trên phần tử đã tháo khỏi DOM (`isConnected === false`).
- Bọc constructor `MutationObserver`, `ResizeObserver`, `IntersectionObserver` và cả `.disconnect()` trên prototype: mỗi observer tạo mới nằm trong tập sống, chỉ rờI tập khi `.disconnect()` được gọi thật.
- Bọc `window.fetch` ghi log `{ method, url }`, đếm tổng request và đếm riêng `window.__runCalls` cho `POST /api/v1/runs`.

### Số đo qua 10 chu kỳ vào/rờI và 1 lần nhấn Run

| Chỉ số | Trước lần mount 1 | Sau dispose chu kỳ 1 (baseline warmup nền) | Sau dispose chu kỳ 10 | Chênh lệch chu kỳ 10 so với baseline chu kỳ 1 |
| --- | --- | --- | --- | --- |
| Listener trên `window` | 0 | **0** | **0** | **0** |
| Listener trên `document` | 0 | **0** | **0** | **0** |
| Listener trên `body`/`documentElement` | 0 | **0** | **0** | **0** |
| Listener trên phần tử còn nối DOM (`isConnected = true`) | 0 | **98** | **98** | **0** |
| `liveObservers` (số observer chưa `disconnect()`) | 0 | **0** | **0** | **0** |
| Tổng `ResizeObserver` đã tạo / đã `disconnect()` lũy tích | 0 / 0 | 2 / 2 | **20 / 20** | Tạo thêm 18 và disconnect đủ 18 (mỗi lần mount có đúng 2 observer: `topbarObserver` và observer của editor/canvas) |

Minh bạch hai điểm đo:
1. Khi màn đang mount (lần 11 trước khi bấm Run), đo được **3** listener trên `window` (`keydown` = 2 từ canvas/workbench và `onGoalsKeydown`, `resize` = 1 từ `syncTopOffset`) và **2** `ResizeObserver` đang sống. Ngay sau `dispose()` mọi lượt, cả `window` listeners lẫn `liveObservers` đều về **0** (đã kiểm cả sau khi chạy Run xong rồi dispose lần cuối: `window` listener = 0, `liveObservers` = 0, tổng `ResizeObserver` tạo/hủy là **22/22**).
2. `dispose()` của `level-view.mjs` dọn tài nguyên nhưng không tự xóa thẻ gốc của màn khỏi `main` (lượt mount sau tự `main.replaceChildren(...)`). Vì vậy ngay sau dispose cuối, còn 98 listener trên thẻ DOM của màn vừa dispose (vẫn `isConnected = true` nhưng đã bị `dispose()` gỡ handler cục bộ của chúng — số này không tăng theo số chu kỳ: 98 ở chu kỳ 1 và cũng 98 ở chu kỳ 10). Con số **882** listener trên các phần tử đã tháo khỏi DOM (`detachedElementListenersHeldByMap`, tương ứng 9 màn cũ × 98 listener gắn trên DOM con) chỉ tồn tại trong đếm vì bản đồ `Map` mạnh của chính bộ instrumentation giữ tham chiếu tới phần tử đã detach; chúng không phải listener trên target sống toàn cục và `window`/`document` vẫn là **0**.
3. Lưu ý kỹ thuật khi đo observer: không dùng `locator.waitFor`/`page.waitForFunction` trong lúc đo vì script tiêm vào của Playwright tự tạo `MutationObserver` tạm để polling DOM và làm bẩn bộ đếm `liveObservers`. Test dùng vòng lặp `page.evaluate` đơn giản để chờ trạng thái hoàn tất.

Nhấn **Run một lần bằng `Enter` thật** sau 10 chu kỳ vào/rờI (ở lần vào màn thứ 11):
- `window.__runCalls` tăng đúng **1** (`runCalls` trước = 0, sau = 1).
- Số lệnh `window.fetch` `POST /api/v1/runs` tăng đúng **1** (`runFetchDelta = 1`).
- Route mock phía server nhận đúng **1** request `POST /codenavi/api/v1/runs` (không bắn 10 request từ 10 handler cũ).

Chưa chạy (`NOT_RUN`): đo rò listener khi đổi tài khoản trực tiếp qua luồng session thật và so ảnh pixel-diff trước/sau khi tách CSS. (Cầu nối AntD cũ trước P07 đã được thay thế bằng `apps/web/src/components/ui-widgets.mjs` thuần vanilla với `AbortController`.)

## 7. Bảng đề xuất tick / giữ mở từng dòng checklist

Ký hiệu: **Tick** = mục có bằng chứng đo thật đủ nội dung mục; **Giữ mở** = chưa đủ bằng chứng, còn phần `NOT_RUN` hoặc còn phát hiện lỗi/thiếu tích hợp.

### Phase 28 (`phase-28-components.md`)

| Dòng | Đề xuất | Căn cứ |
| --- | --- | --- |
| L16 — Lập danh mục Button, TextField, Select, Table, Dialog, Drawer, Toast, EmptyState và badge verdict; ghi state có nghĩa | Tick | Bảng danh mục + state + cách quy chiếu Drawer qua `.cn-drawer-panel`/`problem-drawer` và state có nghĩa đã lập ở mục 2 cùng file báo cáo JSON đo từ DOM thật. |
| L17 — Dựng bằng component thật, kiểm Esc, khóa nền, trả focus, độ dài nhãn và trạng thái đang gửi; ghi rõ khoảng trống tooltip | Tick | Tất cả đều đo thật trong Chromium (Esc, `inert` + `cn-modal-open`, `focusReturns = 1`, 160 ký tự + `ellipsis`, nút Run disabled khi gửi + slot loading `aria-busy`); khoảng trống tooltip ghi rõ `tooltip-component-absent` (bản thân component tooltip riêng vẫn chưa có, đã nêu trung thực). |
| L18 — Mỗi trạng thái khai báo có thao tác tái hiện; không suy diễn tổ hợp từ số thẻ | Giữ mở | Chưa tái hiện bằng thao tác độc lập mọi trạng thái của mọi họ (một số thẻ gallery là tĩnh, slot Tab gallery không có handler chuyển tab, tooltip chưa có component). |
| L26 — Với từng loại ghi props, sự kiện, trạng thái chờ, trạng thái lỗi, cách phục hồi focus; chỉ thông báo trạng thái cuối một lần | Tick (kèm scope note) | Đã lập bảng props/sự kiện/pending/error/focusRecovery cho 12/12 loại trong `docs/archive/phases/design-tokens-components-27-28.md` + `token-contracts.mjs`/evidence JSON; production `level-view.mjs` đạt 0 mutation live region khi pending, 1 batch/1 record cho trạng thái cuối (lỗi 503 và retry thành công), focus Run tự khôi phục sau lỗi/thành công, 1 request khi double Enter. Trình đọc màn hình phần cứng (`NVDA`/`VoiceOver`/`TalkBack`) vẫn `NOT_RUN` — bằng chứng là DOM/MutationObserver. |
| L27 — TC-28 | Tick | `runCalls = 1`, `POST /runs` = 1, `focusReturns = 1`, focus về opener, Field giữ nguyên `'giá trị nháp không mất'`. |
| L28 — Bàn giao bằng chứng: 6 mẫu chuột/phím/chạm + trạng thái không áp dụng có lý do | Tick | 6 mẫu đo thật đủ 3 loại đầu vào + danh sách 4 nhóm trạng thái không áp dụng kèm lý do ở mục 2. |

### Phase 29 (`phase-29-accessibility.md`)

| Dòng | Đề xuất | Căn cứ |
| --- | --- | --- |
| L16 — Thứ tự focus, tiêu đề, liên kết bỏ qua, nhãn icon, thông báo lỗi trực tiếp; thao tác không kéo thả | Giữ mở | Đã có bằng chứng thao tác đồ thị không kéo thả (bàn phím `W`/`Tab`/`Enter`/`Ctrl+Z` và ô JSON), nhưng liên kết bỏ qua, thứ tự tiêu đề toàn trang và nhãn icon toàn cục chưa kiểm trong lượt này. |
| L17 — Thử bàn phím, đọc màn hình, phóng to, giảm chuyển động, điều hướng bảng; polling chỉ đọc thay đổi quan trọng | Giữ mở | Trình đọc màn hình `NOT_RUN`, phóng đại/giảm chuyển động/polling thông báo chưa kiểm trong lượt này. |
| L18 — Hoàn tất tìm bài, sửa lỗi, nộp và quay lại không kẹt focus, không phụ thuộc màu/con trỏ | Giữ mở | Luồng nghiệp vụ đầu-cuối tìm bài → nộp → quay lại chưa chạy (`NOT_RUN`). |
| L26 — Tạo bảng phím cho tab, modal, editor và studio; thoát editor có hướng dẫn, mô tả đích trước đặt, thông báo sau đặt | Giữ mở | Mô tả đích trước đặt/banner sau đặt của studio đồ thị đã đo được; chưa lập bảng phím tổng hợp bốn vùng và chưa kiểm hướng dẫn thoát khỏi editor trong lượt này. |
| L27 — TC-29 | Tick | Tạo cạnh 0→1 bằng bàn phím và `Control+z` hoàn tác về 0; modal mở bằng phím, 5 Tab giữ focus trong modal, Escape trả focus về trigger, không kẹt focus; 6 chỉ báo phi-màu kiểm thật. (Ghi chú quan sát phụ về `BODY` làm điểm bắt đầu Tab sau render lại node ở mục 3.) |
| L28 — Bàn giao bằng chứng: biên bản theo tổ hợp trình duyệt và trình đọc màn hình, phân biệt tự động với thao tác thật | Giữ mở | Mới có biên bản tự động trên một trình duyệt Chromium 159; chưa có tổ hợp NVDA/JAWS/VoiceOver/TalkBack thật. |

### Phase 31 (`phase-31-interaction-states.md`)

| Dòng | Đề xuất | Căn cứ |
| --- | --- | --- |
| L16 — Lập bảng chuyển trạng thái đang tải, trống, lỗi phiên, ngoại tuyến, cũ, bị giới hạn, chưa rõ kết quả theo thao tác | Giữ mở | Mới có bảng mã HTTP + state drawer; trạng thái `stale` (cũ) và `UNKNOWN` chưa rõ kết quả sau ghi chưa lập bảng chuyển đầy đủ trên từng thao tác nghiệp vụ. |
| L17 — Ghép mỗi lỗi với hành động an toàn, nút thử lại, mã hỗ trợ và nhãn song ngữ; bỏ phản hồi muộn | Giữ mở | Bỏ phản hồi muộn đã PASS; nhưng thông báo lỗi drawer chưa hiện mã hỗ trợ khi có và focus sau thử lại rơi vào `BODY` (lỗi UX thật đã xác định root cause ở mục 4). |
| L18 — Giả lập 401, 403, 409, 429, 503 và timeout sau ghi; không thông báo thành công giả hoặc tạo lượt mới | Giữ mở | Đã giả lập 401/403/409/429/503 và timeout ở tầng `api()` (đều đúng mã lỗi, không retry tự động), nhưng chưa giả lập timeout sau ghi hợp đồng `UNKNOWN` đối soát D5 trên luồng nộp thật. |
| L26 — Gắn requestId vào reducer, chỉ phản hồi của truy vấn hiện tại đổi màn; phân biệt rỗng hợp lệ với mất quyền/mất mạng | Tick | Sequence guard `loadSeq` (token lượt yêu cầu tăng đơn điệu trên lượt tải) bỏ qua lỗi muộn của A đo trên module thật; rỗng hợp lệ (`Không tìm thấy bài phù hợp.`) phân biệt rõ với mất quyền (`Không tải được danh sách bài.Thử lại`). |
| L27 — TC-31 | Tick | A lỗi sau B không ghi đè B; 403 xóa sạch `B-ok` khỏi DOM; 403 tự động gọi đúng 1 lần (0 retry tự động); CSRF retry chặn ở 2 lần POST tối đa. |
| L28 — Bàn giao bằng chứng: bảng chuyển trạng thái với nút hành động, thông báo dễ hiểu và focus sau thử lại | Giữ mở | Có nút hành động `Thử lại` và thông báo dễ hiểu, nhưng focus sau thử lại đo được rơi về `BODY` (`problem-drawer.mjs` thay `listEl` bằng skeleton làm mất focus) — chưa đạt yêu cầu focus sau thử lại. |

### Phase 32 (`phase-32-editor-usability.md`)

| Dòng | Đề xuất | Căn cứ |
| --- | --- | --- |
| L16 — Tách Chạy thử và Nộp bài bằng nhãn, phím và giải thích; vùng đề/code/dữ liệu/chẩn đoán/lịch sử theo độ rộng | Giữ mở | Chưa kiểm đầy đủ tách nhãn/phím/giải thích và chia tab vùng nội dung theo độ rộng ở màn workspace trong lượt này. |
| L17 — Mở lỗi đúng dòng nếu phiên bản khớp, giữ focus khi đang gõ; kiểm lỗi biên dịch, chấm chờ, kết quả đến sau sửa | Giữ mở | Hàm `isStale` + `mapDiagnostics` + cursor đạt trên bộ kiểm, nhưng `workspace-view.mjs` trên `HEAD` chưa import/nối `compile-diagnostics.mjs` (10 điểm nối F1 chưa gắn), nên chưa mở đúng dòng từ UI workspace thật. |
| L18 — NgườI dùng sửa lỗi, chạy lại và chọn đúng bản đã chấm; không hiển thị verdict mới cho mã cũ | Giữ mở | Luồng này cần chạy trên workspace thật có nối F1 và lịch sử bản chấm — `NOT_RUN`. |
| L26 — Lưu snapshot khi chạy, quy đổi tọa độ nguồn theo adapter, liên kết kết quả đúng bản; hiện giải thích khi đã sửa tiếp | Giữ mở | Liên kết digest nguồn (`sourceDigest`/`isStale`) đã đạt ở tầng domain, nhưng quy đổi byte UTF-8 theo adapter máy chấm và phần giải thích "đã sửa tiếp" trong UI workspace chưa kiểm/chưa nối. |
| L27 — TC-32 | Tick | 4 mẫu payload hợp lệ qua `mapDiagnostics` thật map `line=4, column=18` và mở đúng token trên nguồn có tiếng Việt, emoji, tab, CRLF; kết quả cũ `isStale = true` không di chuyển con trỏ bản mới (`98 → 98`), kết quả mới mở đúng dòng 6 cột 18. |
| L28 — Bàn giao bằng chứng: ca hồi quy editor cho từng kiểu tọa độ và thao tác trở lại dòng lỗi | Giữ mở | Mới kiểm kiểu tọa độ 1-indexed line/column dạng số/chuỗi/span và fallback `compileLine` với thao tác nhảy/đi lại trên `<textarea>`; chưa kiểm quy đổi từ byte offset UTF-8 (kiểu tọa độ C++/Python compiler thô) hay thao tác trở lại dòng lỗi trên UI workspace. |

### Phase 33 (`phase-33-design-handoff.md`)

| Dòng | Đề xuất | Căn cứ |
| --- | --- | --- |
| L16 — Vẽ vòng đởi route, listener, timer, polling, editor và widget; chốt chủ dọn tài nguyên khi rờI màn hoặc đổi tài khoản | Giữ mở | Đã chứng minh owner `dispose()` của màn game dọn listener/observer/poll/timer/editor-gutter khi rờI màn; phần chốt chủ khi **đổi tài khoản** chưa chạy kiểm thực nghiệm (`NOT_RUN`) và chưa vẽ sơ đồ vòng đởi tổng cho mọi màn. |
| L17 — Di chuyển theo lát nhỏ từ workspace tới game, studio, kho bài và contest; so ảnh cùng dữ liệu/trạng thái/font/viewport | Giữ mở | Không thực hiện di chuyển lát module hoặc chụp so ảnh trong lượt kiểm chứng này (`NOT_RUN`). |
| L18 — Không tăng listener sau nhiều lần điều hướng; mỗi thành phần có token, trạng thái, test và hướng dẫn sử dụng | Giữ mở | Vế "không tăng listener" đã PASS trên màn game đo thật; vế mỗi thành phần đều có đủ token/trạng thái/test/hướng dẫn chưa được kiểm trên toàn bộ danh mục. |
| L26 — Tách mount, render, dispose, gắn listener theo vòng đởi màn; chuyển CSS từng nhóm, so độ ưu tiên selector trước sau | Giữ mở | Chưa thực hiện chuyển CSS từng nhóm hay so độ ưu tiên selector/cascade sau di chuyển (`NOT_RUN`). |
| L27 — TC-33 | Tick | Vào/rờI 10 lần: `window`/`document`/body listener đều 0→0, `liveObservers` 0→0, chênh lệch so với baseline = 0; bấm Run 1 lần sinh đúng 1 `POST /runs`. |
| L28 — Bàn giao bằng chứng: bản đồ file U16–U17 với API công khai, phụ thuộc, ảnh hồi quy và bước hoàn nguyên từng nhóm | Giữ mở | Chưa lập bản đồ file U16–U17 hoàn chỉnh kèm bước hoàn nguyên từng nhóm (`NOT_RUN`). |

## 8. Lệnh chạy lại

```sh
node --test tests/infra/ui-interaction-tc28-29-33.test.mjs tests/infra/editor-feedback-tc31-32.test.mjs
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/ui-interaction-tc28-33.md
```

Các test ghi biên bản JSON đo thật (được tạo tự động kèm thư mục cha, không đòi hỏi cây đã có sẵn thư mục đó trước khi chạy) với tên file bắt đầu bằng tiền tố `phase-28-33-` trong thư mục `reports` của thư mục kế hoạch; file này là thư mục bị gitignore và không cần cho việc test pass. Trên cây `git archive HEAD` sạch chỉ cần chép hai file test ở `tests/infra/` và tài liệu này vào đúng vị trí rồi chạy bốn lệnh trên từ thư mục gốc của cây sạch (không cần `node_modules` ngoài junction tới thư mục phụ thuộc của repo nếu chạy trực tiếp, hoặc dùng Playwright từ biến môi trường `CODENAVI_PLAYWRIGHT_MODULE`).

<!-- layout: historical -->

# Phase 30 mở rộng — Bố cục thích ứng 320–1920 px, zoom 200%, giữ trạng thái pane và bằng chứng trước/sau

Tài liệu này mô tả phạm vi bằng chứng đo trên **Chromium thật** cho 5 mục mở của Phase 30. Module model thuần nằm tại [responsive-pane-model.mjs](../../../tests/spec-models/domain/ui-layout/responsive-pane-model.mjs), bộ audit Chromium tại [responsive-phase30-audit.mjs](../../../infra/release/responsive-phase30-audit.mjs), bộ test tại [responsive-phase30-ext.test.mjs](../../../tests/infra/responsive-phase30-ext.test.mjs). Dữ liệu máy đọc đầy đủ nằm trong [responsive-phase30-evidence-v1.json](../../../infra/release/responsive-phase30-evidence-v1.json).

## 1. Phạm vi, môi trường và ranh giới trung thực

- **Trình duyệt và kết nối:** Chromium chạy qua `playwright-core` (tái dùng `launchAuditBrowser` trong [design-layout-audit.mjs](../../../infra/release/design-layout-audit.mjs)). Trang harness phục vụ hoàn toàn qua `context.route` wildcard trên origin ảo `http://r30-audit.local`, **0 socket HTTP listen** trên máy chủ, **0 request ra ngoài** (`externalRequestCount = 0`).
- **CSS sạch tại HEAD:** harness nạp 2 facade CSS sạch `tokens.css` và `layout.css` từ `apps/web/src/styles/tokens.css` và `apps/web/src/styles/layout.css` (kéo theo `primitives.css`, `themes.css`, `catalog.css`, `workspace.css` và `design-system/responsive/layout.css` từ cây `git archive HEAD`). Cả evidence lẫn test đều sinh/chạy trên cây sạch từ `git archive HEAD` để không lẫn các tệp đang dirty trong working tree (`primitives.css`, `workspace-view.mjs`, v.v.).
- **Cùng một bài thật từ kho bài:** audit nạp bằng `fs` trong Node hai tệp dữ liệu thật và chèn thật tiêu đề, đề tiếng Việt và sample vào DOM (không dùng chuỗi giả lập):
  - Bài #1: `content/problems/algorithms/01-warehouse-totals/problem.json` — *"Tổng kiện hàng tại các kho"*, SHA-256 của `statement.vi` là `c28abc66fed89ccffa836bc8c9f9b212ac0c2614183928155b1eaa6805f8ec78`.
  - Bài #21: `content/problems/algorithms/21-trapping-rainwater/problem.json` — *"Lượng nước mưa giữ lại"*, SHA-256 của `statement.vi` là `720697698f5e42ee73611fc68fee95feab5983132db22f63c4a6e7eb17a05ca9`. Bảng trước/sau chạy đủ 5 mức chiều rộng cho **cả hai** bài; cặp SVG commit dùng bài #1 làm mẫu chung.

### Bằng chứng hình ảnh — nhãn rõ ràng và lý do mục `Ảnh` giữ `open`

Repo hiện **không track tệp PNG nhị phân nào** (`git ls-files '*.png'` rỗng). Theo đúng quy ước repo và brief:

1. Hai tệp vector được commit là [responsive-phase30-before-v1.svg](../../../infra/release/responsive-phase30-before-v1.svg) và [responsive-phase30-after-v1.svg](../../../infra/release/responsive-phase30-after-v1.svg). Đây là **DOM-geometry SVG render (không phải raster screenshot)** — được dựng lại tất định từ các hộp `getBoundingClientRect()` và computed style đã đo thật trên Chromium (tọa độ làm tròn 2 chữ số thập phân, không timestamp). Mỗi panel có khung nét đứt đánh dấu đúng biên viewport, dải vàng thể hiện vùng bàn phím giả lập và ghi rõ chỉ số đo được trên đầu thẻ.
2. Ảnh PNG raster thật chụp bằng `page.screenshot()` của Playwright **được lưu** vào thư mục scratch gitignored `plans/261226-1624-codenavi-judge-roadmap/reports/responsive-30-shots/` trên máy thực hiện audit (13 ảnh: 5 cặp trước/sau ở 320/390/768/1366/1920 px của bài #1 và 3 ca bàn phím ở phía sau). Các ảnh này **không được commit, không được test đọc và không được liên kết như tệp có trong repo**. Chúng đã được kiểm tra trực quan và hai lần chạy độc lập trên hai cây sạch cho SHA-256 PNG trùng nhau từng byte.
3. Vì trong repo commit chỉ có SVG geometry render chứ không phải ảnh PNG raster thật, hai mục checklist có chữ `Ảnh` (chỉ số 2 và chỉ số 4) được đề xuất giữ **`open` (`PENDING_HUMAN` quyết định chấp nhận hình thức SVG geometry + ảnh PNG scratch)**. Các mục thuần đo lường/hành vi (chỉ số 0, 1 và 3) đủ điều kiện đề xuất `tick` trong phạm vi headless Chromium.

### Giới hạn môi trường (`NOT_RUN` boundaries)

- **Bàn phím ảo:** đây là **viewport-resize / explicit keyboardTopPx emulation kèm đo `window.visualViewport`** trên Chromium headless — không phải bàn phím mềm OS thật trên điện thoại vật lý, không gọi IME hệ điều hành. Mục này ghi nhãn `NOT_RUN_PHYSICAL_SOFT_KEYBOARD` cho phần bàn phím vật lý/OS IME.
- Không đo TalkBack trên thiết bị vật lý, không chạy trình đọc màn hình ngoài trình duyệt, không chạy sandbox ngoài Linux (`NOT_RUN_EXTERNAL_SANDBOX`), không chạy GitHub Actions CI trên remote (`NOT_RUN_CI`) và không ký duyệt bởi con ngườ (`PENDING_HUMAN`).
- Chromium có quy tắc chuẩn HTML: `textarea.value` chuẩn hóa CRLF thành LF. Vì vậy bằng chứng tách rõ hai lớp: model logic (`draftText` giữ `\r\n` nguyên byte khi đưa vào qua reducer) và giá trị render vào `textarea` (`\n` theo HTML spec).

## 2. Điểm chuyển theo không gian nội dung (container-space, không chỉ media query)

Model thuần `decidePaneLayout({ availableWidth, paneMinWidths, actionBarMinWidth, gapPx })` quyết định `three-columns`, `two-columns` hoặc `tabs` từ tổng min-content đo thật của 3 vùng và chiều rộng tối thiểu một hàng của cụm nút hành động. Khi window vẫn giữ **1440×900 px**, audit đặt `style.width` của container cha từ 1180 xuống 360 px và đối chiếu DOM thật (`topRowColumnCount`, `visiblePaneCount`, `mobileTabsDisplay`, `gridTemplateColumns`) với quyết định model.

Min-content đo thật trong Chromium (px):

| Đại lượng | Giá trị đo (px) |
| --- | --- |
| Pane Đề bài min-content (prose 20ch / clone min-content + padding) | 188.94 |
| Pane Editor min-content (code 28ch / toolbar min-content) | 221.53 |
| Pane Kết quả min-content | 154.75 |
| Cụm nút Chạy/Nộp một hàng (`actionBarMinWidth`) | 159.23 |
| `effectiveEditorMinWidth = max(editorMin, actionBarMin)` | 221.53 |
| Ngưỡng 3 cột `threeColumnMinWidth` (tổng min + 2 gap 8px) | **581.22** |
| Ngưỡng 2 cột `twoColumnMinWidth` (Đề bài + editor + gap) | **418.47** |

| Chiều rộng container cha (window = 1440 px) | Chế độ DOM và model | Số cột trên hàng 1 | Thanh tab 3 vùng | Kết quả |
| --- | --- | --- | --- | --- |
| 1180, 1024, 860, 760, 640 px | `three-columns` | 3 | Ẩn | Khớp model, 0 tràn ngang |
| 520, 440 px | `two-columns` | 2 (Kết quả xuống hàng 2 trải rộng) | Ẩn | Khớp model, 0 tràn ngang |
| 360 px | `tabs` | 1 (chỉ pane đang chọn) | Hiện (`display: flex`) | Khớp model, 0 tràn ngang |

Cả 3 chế độ đều giữ **một đối tượng store duy nhất** (`store.session` cập nhật bất biến qua reducer, tham chiếu `store` không đổi) và **đúng 1 DOM `<textarea>`** trong harness.

## 3. Thu màn hình 1920 → 320 CSS px, xoay màn hình và zoom 200%

### Quét 10 chiều rộng (1920 xuống 320)

Ở mọi mức chiều rộng đều đạt `scrollWidth == clientWidth` (`scrollWidth <= clientWidth`), thanh bảng rộng 20 cột cuộn riêng (`overflow-x: auto`, `tableScrollWidth > tableClientWidth`), code textarea và code block `pre` cuộn ngang trong vùng riêng, nút Nộp bài nằm ngang trong viewport và **0 phần tử bị cắt ngang khỏi viewport**. Bảng đo ở chế độ tabs, chỉ số bảng và số ô bị trừ được đo lúc tab Đề bài mở (ghi nhận cờ `tableScrollMeasuredInStatementTab = true`).

| Viewport (W × H px) | Chế độ | `scrollWidth / clientWidth` | Bảng `scrollWidth / clientWidth` | Cắt (after) | Ô bảng trong vùng cuộn được trừ | Dòng wrap của đoạn mô tả (theo bề rộng đoạn) |
| --- | --- | --- | --- | --- | --- | --- |
| 1920 × 1080 | three-columns | 1920 / 1920 | 5609 / 577 | 0 | 78 | 11 (rộng 579px) |
| 1366 × 900 | three-columns | 1366 / 1366 | 5609 / 398 | 0 | 88 | 14 (rộng 400px) |
| 1280 × 860 | three-columns | 1280 / 1280 | 5609 / 371 | 0 | 88 | 14 (rộng 373px) |
| 1024 × 768 | three-columns | 1024 / 1024 | 5609 / 288 | 0 | 93 | 16 (rộng 290px) |
| 900 × 720 | three-columns | 900 / 900 | 5609 / 248 | 0 | 93 | 18 (rộng 250px) |
| 768 × 1024 | three-columns | 768 / 768 | 5609 / 205 | 0 | 98 | 20 (rộng 207px) |
| 640 × 900 | three-columns | 640 / 640 | 5449 / 164 | 0 | 98 | 24 (rộng 166px) |
| 390 × 844 | tabs | 390 / 390 | 5449 / 342 | 0 | 103 | 15 (rộng 342px) |
| 360 × 780 | tabs | 360 / 360 | 5449 / 312 | 0 | 103 | 16 (rộng 312px) |
| 320 × 640 | tabs | 320 / 320 | 5449 / 272 | 0 | 103 | 16 (rộng 272px) |

Trong 3 hàng tabs, bảng và số ô được trừ được đo lúc tab Đề bài mở rồi trả lại tab đang chọn (`tableScrollMeasuredInStatementTab = true`). Dải `excludedInsideInternalScrollCount` từ 78 đến 103 ở mọi mức chiều rộng chứng minh hai điều cùng lúc: bảng rộng thực sự vượt viewport bên trong vùng cuộn riêng, và detector không tính các phần tử đó là lỗi cắt trang.

### Ghi điểm xuống dòng theo kích thước nội dung

- Chính sách wrap theo vai trò (`resolveWrapPolicy`): văn xuôi đề bài dùng `white-space: pre-wrap` + `overflow-wrap: anywhere`; code dùng `white-space: pre` cuộn ngang cục bộ; ô bảng dùng `nowrap` trong wrapper cuộn riêng; nhãn nút hành động `nowrap` và thanh thao tác được phép `flex-wrap`.
- Model `evaluateSoftWrap` ưu tiên xuống dòng tại khoảng trắng (`breakReason = "space"`), ngắt token dài (`"anywhere"`) tại ranh giới code point (không tách đôi surrogate pair của emoji) và giữ round-trip chính xác tuyệt đối từng hard line CRLF/LF. Cùng đoạn văn bản với `breakLongTokens: false` token không ngắt dài 124 ký tự tạo `overflowLineCount > 0` ở mọi bề rộng quét; với `breakLongTokens: true` thì `allLinesWithinBudget = true` và `overflowLineCount = 0` ở mọi bề rộng.
- Đo số khung dòng thật bằng `Range.getClientRects()` trên cùng một đoạn text và font, chỉ đổi bề rộng nội dung (width curve):

| Bề rộng nội dung (px) | 800 | 640 | 480 | 360 | 280 | 220 |
| --- | --- | --- | --- | --- | --- | --- |
| Số dòng thật trong DOM (`lineBoxCount`) | 10 | 11 | 13 | 14 | 16 | 20 |

Chuỗi số dòng tăng đơn điệu khi bề rộng giảm (`10 → 11 → 13 → 14 → 16 → 20`), chứng minh điểm xuống dòng chạy theo kích thước nội dung thật của vùng chứa. Lưu ý giữa các chế độ layout khác nhau bề rộng cột Đề bài có thể đổi nhảy bậc (3 cột hẹp hơn 2 cột), nên đường cong đơn điệu ở trên giữ font cố định và chỉ biến thiên bề rộng nội dung.

### Xoay màn hình (orientation)

Đo bằng `page.setViewportSize` theo chuỗi 390×844 (dọc) → 844×390 (ngang) → 390×844 và 768×1024 (dọc) → 1024×768 (ngang) → 768×1024: cả 6 bước đều 0 tràn ngang toàn trang, 0 phần tử bị cắt và nút Nộp bài trong viewport ngang.

### Zoom 200% — phương pháp đo cụ thể

| Phương pháp | Cơ chế | Các bề rộng kiểm tra | Kết quả đo thật |
| --- | --- | --- | --- |
| `css-zoom-200` | `document.documentElement.style.zoom = "2"` — reflow bố cục vào nửa không gian CSS px (cùng cơ chế TC-30) | 1280, 768, 390, 320 px | 4/4 `scrollWidth == clientWidth`, nút Nộp ngang trong viewport, 0 phần tử cắt |
| `root-font-200` | `document.documentElement.style.fontSize = "200%"` — phóng chữ gốc 200% | 1280, 768, 390, 320 px | 4/4 `scrollWidth == clientWidth`, nút Nộp ngang trong viewport, 0 phần tử cắt |
| `cdp-page-scale-200` | CDP `Emulation.setPageScaleFactor(2)` — page/pinch zoom (`visualViewport.scale = 2`, `visualViewport.width` thu còn một nửa là cửa sổ nhìn vào trang) | 1280, 768, 320 px | `scale = 2` chính xác và `scrollWidth == clientWidth == innerWidth` ở cả 3; phạm vi kiểm tra là không tràn trang, cửa sổ visual viewport là vùng nhìn có thể pan |
| `device-scale-factor-2` | Context Chromium `viewport 960×540 CSS px` với `deviceScaleFactor: 2` — tương đương màn hình vật lý 1920×1080 ở tỉ lệ hiển thị 200% | 960×540 (DPR = 2) | Không tràn trang ngang, nút Nộp trong viewport, `devicePixelRatio === 2` |

## 4. Trước / sau trên cùng một bài thật và danh sách phần tử bị cắt

- **Trước (`baseline-fixed-3col-harness`)**: fixture baseline cố tình không thích ứng — lưới cố định 3 cột mỗi cột 320px (tổng track 984px), bảng 20 cột không đặt trong wrapper cuộn ngang, chuỗi tiêu đề/đề bài `white-space: nowrap` và thanh nút thao tác `flex-wrap: nowrap` với 4 nút cố định chiều rộng. Trong harness, khi hiển thị baseline ta mở `overflow-x: visible` trên `.cn-app` để `scrollWidth` của trang phản ánh đúng tràn ngang thay vì bị `themes.css` (`.cn-app { overflow-x: clip }`) cắt ngầm.
- **Sau (`responsive-content-driven-harness`)**: CSS sạch từ `HEAD` (`catalog.css`, `workspace.css`, `responsive/layout.css` qua facade) + bộ điều khiển bố cục theo min-content. Ngoài `scrollWidth <= clientWidth`, bố cục sau còn được kiểm tra **0 phần tử bị cắt trong danh sách DOM thật** nên `overflow-x: clip` của `.cn-app` không che giấu lỗi cắt nào.

Bảng trước/sau ở 5 chiều rộng bắt buộc cho **bài #1** (cùng nguồn `statement.vi` và sample như nhau giữa trước và sau):

| Chiều rộng | TRƯỚC: tràn ngang `scrollWidth - clientWidth` | TRƯỚC: số phần tử bị cắt (nút bị cắt) | TRƯỚC: Nút Nộp bị cắt? | SAU: chế độ | SAU: tràn ngang | SAU: số phần tử bị cắt | SAU: Nút Nộp OK? | SAU: bảng cuộn riêng (`scrollWidth / clientWidth`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 320 px | +5249 px | 117 (4 nút) | **Có** | tabs | 0 | **0** | Có, đủ hẳn (x 94.28→158.23, y 502.77→538.77) | Có (5449 / 272) |
| 390 px | +5179 px | 116 (4 nút) | **Có** | tabs | 0 | **0** | Có, đủ hẳn (x 94.28→158.23, y 474.63→510.63) | Có (5449 / 342) |
| 768 px | +4801 px | 103 (0 nút) | Không (nằm trong khung nhưng cột khác tràn) | three-columns | 0 | **0** | Có (x 339.69→403.64) | Có (5609 / 205) |
| 1366 px | +4203 px | 88 (0 nút) | Không | three-columns | 0 | **0** | Có (x 532.59→596.55) | Có (5609 / 398) |
| 1920 px | +3649 px | 78 (0 nút) | Không | three-columns | 0 | **0** | Có (x 711.31→775.27) | Có (5609 / 577) |

Trên **bài #21** (chạy đủ 5 mức 320/390/768/1366/1920 px): phía sau cũng đạt **0 lần tràn ngang toàn trang và tổng 0 phần tử bị cắt** (`problem21AfterOverflowWidthCount = 0`, `problem21AfterClippedCountTotal = 0`).

### Danh sách phần tử bị cắt (clipped-element detector)

Định nghĩa khớp brief: `rect.right > innerWidth + 0.5` hoặc `rect.left < -0.5` trên phần tử hiển thị, **trừ** các phần tử nằm trong tổ tiên cuộn ngang nội bộ (`overflow-x: auto|scroll` và `scrollWidth > clientWidth`). Toàn bộ mảng `clipped` chi tiết từng hộp nằm trong JSON:

- **Phía sau:** mảng `clipped` rỗng (`[]`) ở cả 5 mức 320, 390, 768, 1366, 1920 px (`afterByCanonicalWidth` toàn `[]`); nút Submit (`#r30-submit-btn`) xuất hiện **0 lần** trong danh sách bị cắt (`afterSubmitInClippedListCount = 0`).
- **Phía trước (baseline):** danh sách bị cắt gồm nhiều nhóm phần tử thật ngoài các ô `th`/`td`:
  - 320 px (117 phần tử): `#r30-base-card-1`, `#r30-base-title`, `#r30-base-table`, `#r30-base-card-2`, `#r30-base-editor`, `#r30-base-runbar` và các phần tử con bị tràn.
  - 390 px (116 phần tử): thêm `#r30-base-submit-btn` nằm trong danh sách bị cắt ngang.
  - 768 px (103 phần tử): `#r30-base-table`, các `tr`/`th`/`td` tràn, `#r30-base-runbar` và `#r30-base-pre` (khối code `pre` không cuộn riêng).
  - 1366 px (88) và 1920 px (78): bản thân bảng rộng `#r30-base-table` cùng các hàng/cột của nó vẫn vươn quá `innerWidth`.
- Danh sách baseline khổng lồ và danh sách sau rỗng cùng nhau đóng vai trò kiểm chứng chiều nhạy và chiều đặc hiệu của detector (dương tính trên phần tử tràn thật, âm tính trên bố cục đã thích ứng và trên vùng cuộn nội bộ).

## 5. Ca bàn phím ảo (không che hành động chính)

Cơ chế đo: mở `textarea` bằng focus thật, giả lập bàn phím che phần đáy màn hình bằng giảm chiều cao viewport hoặc xác lập biên `keyboardTopPx` phủ lên viewport, sau đó controller bảo đảm thanh hành động nằm trong vùng không bị che (tương đương `scrollIntoView` khối hành động lên trên biên bàn phím) và đo lại `getBoundingClientRect()` của nút Nộp bài cùng `window.visualViewport`.

| Ca kiểm tra | Kích thước viewport trước → khi bật phím | `keyboardTopPx` | Nút Nộp SAU (`top → bottom`, px) | `visualViewport` SAU (W × H, scale) | `scrollY` SAU | Nút Nộp còn focus editor? | Kết quả SAU | Baseline (cuộn 0) bottom nút Nộp | Baseline bị che? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Dọc điện thoại `portrait-390x844-to-390x440` | 390×844 → 390×440 | 440 | 329.19 → 365.19 | 390 × 440 (scale 1) | 0 | Có | Không bị che, 0 phần tử bị che phím | 490.38 (top 454.38) | Có (490.38 > 440) |
| Dọc gọn `compact-390x430` | 390×844 → 390×430 | 430 | 325.59 → 361.59 | 390 × 430 (scale 1) | 0 | Có | Không bị che | 490.38 | Có (490.38 > 430) |
| Ngang `landscape-844x390-overlay-keyboard` | 844×390 giữ nguyên, vùng che từ y = 210 | 210 | 161.8 → 197.8 | 844 × 390 (scale 1) | 96 (trước bật phím/reveal bottom là 293.8) | Có | Không bị che (197.8 ≤ 210) | 363.38 | Có (363.38 > 210) |

Phạm vi ghi rõ: ba ca đều là **mô phỏng viewport/visualViewport của Chromium headless**; bàn phím mềm hệ điều hành thật (`NOT_RUN_PHYSICAL_SOFT_KEYBOARD`) vẫn cần thiết bị thật nếu muốn xác nhận thêm ngoài phạm vi headless.

## 6. Bảo toàn văn bản, vị trí cuộn, trạng thái pane và mô hình soạn thảo chung

Quy trình đo một chuỗi liên tục (không khởi tạo lại trang giữa chừng):

1. Nhập thật bằng bàn phím (`page.keyboard.type` ASCII + `page.keyboard.insertText` tiếng Việt có dấu và emoji): chuỗi thêm vào chứa `Tiếng Việt có dấu Đường sắt 🚀🧪✨` và `Dòng hai nhập bằng bàn phím`. Độ dài UTF-8 của bản nháp sau nhập là **2409 byte**.
2. Đặt vị trí cuộn trong vùng của từng pane: đề bài `scrollTop = 138`, editor `scrollTop = 120`, editor `scrollLeft = 36`. Đặt `scrollLeft` của wrapper bảng rộng = 120 và xác nhận `window.scrollX = 0` (bảng cuộn độc lập, không kéo trang ngang).
3. Chuỗi chuyển tiếp: container 3 cột (rộng ngưỡng 3 cột + 60px) → container 2 cột (ngưỡng 2 cột + 24px) → viewport 390×844 (`tabs`) → xoay ngang 844×390 (chuyển thành `three-columns` theo không gian container) → xoay dọc 390×844 (`tabs`) → quay về 1440×900 (`three-columns`).
4. Chuyển sang tabs và **click thật** nút tab `Soạn code`, quay lại 1440 (`three-columns`) rồi quay lại 390 (`tabs`): tab đang chọn (`activePane = "editor"`, `aria-selected = "true"` trên nút Soạn code) được giữ nguyên qua vòng đi vòng về.

Kết quả đo cuối chuỗi:

| Chỉ số | Trước chuỗi chuyển | Sau chuỗi chuyển | Kết luận |
| --- | --- | --- | --- |
| Nội dung nháp `session.draftText` | UTF-8 2409 byte | UTF-8 2409 byte, so sánh chuỗi `===` | **Byte-identical** |
| `statement.scrollTop` | 138 | 138 | Khôi phục **chính xác tuyệt đối** |
| `editor.scrollTop` | 120 | 120 | Khôi phục **chính xác tuyệt đối** |
| `editor.scrollLeft` | 36 | 36 | Khôi phục **chính xác tuyệt đối** |
| Trạng thái pane / tab chọn | `statement` giữ qua toàn bộ biến đổi bố cục thuần; sau đó tab click `editor` giữ qua vòng 3 cột → tabs | Trùng khớp từng bước | Giữ đúng trạng thái chọn |
| Số DOM `<textarea>` và tham chiếu `store` | 1 textarea, một tham chiếu `store` | 1 textarea ở mọi bước (`editorDomCount = 1`), `store === storeBanĐầu` mọi bước | Không nhân bản mô hình soạn thảo |
| CRLF trong model thuần | Đưa chuỗi có `\r\n` qua `reducePaneSession` `input` | Mảng byte UTF-8 của `draftText` trùng tuyệt đối mảng byte đầu vào; `lastRenderedEditorText` theo HTML textarea chuẩn hóa LF | Tách bạch rõ ràng và kiểm chứng bằng `TextEncoder` |

Để `scrollTop` không bị trôi do hiệu ứng scroll anchoring của Chromium khi đổi bề rộng cột, harness đặt `overflow-anchor: none` trên các vùng cuộn nội bộ và model lưu vị trí cuộn một lần trước chuỗi chuyển rồi khôi phục sau khi áp DOM và ép reflow.

## 7. Lệnh tái lập

Trên cây sạch (đã nối `node_modules` và sao chép đủ 7 tệp mới của phạm vi này nếu đang chạy ngoài working tree commit):

```sh
node --test --test-concurrency=1 tests/infra/responsive-phase30-ext.test.mjs
node --test --test-concurrency=1 tests/infra/responsive-layout-tc30.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/responsive-phase30-ext.md
```

Bộ test tự chạy lại `runAudit()` trong Chromium thật (mất khoảng 5–7 giây cho phần live audit trên máy kiểm chứng) và so `deepStrictEqual` với JSON commit cùng so sánh chuỗi hai tệp SVG sau khi chuẩn hóa CRLF → LF, hoàn toàn không đọc thư mục plan ngoài git hay thư mục `.git`.

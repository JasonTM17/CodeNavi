# TC-27 và TC-30 — Token màu/chữ/khoảng cách và bố cục thích ứng web

Ngày đo: 2026-12-28 · Môi trường: Windows 11, Node `v24.12.0`, Chromium thật qua Playwright (Google Chrome tại `C:\Program Files\Google\Chrome\Application\chrome.exe`, `headless: true`, `--no-sandbox`).

**Trạng thái cục bộ:** TC-27 **PASS** (8/8 tổ hợp, tối thiểu chữ 5.48:1 ≥ 4.5:1, chỉ báo tương tác 3.66:1 ≥ 3.0:1, 0 token thiếu) và TC-30 **PASS** (320/768/1440 px, zoom CSS 200%, root `font-size: 200%`, CDP `pageScaleFactor: 2`, không cuộn ngang toàn trang, vùng code và bảng cuộn riêng). Phạm vi chưa chạy ghi rõ ở mục [7](#7-phạm-vi-not_run--not_run_ci).

## 1. Phạm vi, lệnh chạy và cơ chế phục vụ trang không mở socket

- Bộ điều phối đo trong `infra/release/design-layout-audit.mjs` (pure khi import — không launch trình duyệt, không mở cổng, không ghi file lúc import). CLI:
  - `node infra/release/design-layout-audit.mjs` — đo TC-27/TC-30, ghi biên bản JSON vào `plans/` nếu thư mục đã tồn tại.
  - `node infra/release/design-layout-audit.mjs --write-export` — tái tạo thêm `infra/release/android-compose-tokens-v1.json`.
- Test mặc định (không skip, không ghi vào repo):
  - `node --test tests/infra/design-tokens-tc27.test.mjs` — 6 test (tĩnh + Chromium thật + đối chiếu JSON Android).
  - `node --test tests/infra/responsive-layout-tc30.test.mjs` — 2 test (ma trận bố cục + CDP `Emulation.setPageScaleFactor`).
  - Cổng hồi quy gallery sẵn có: `node tests/e2e/design-system-page-browser.mjs` và `node --test tests/infra/contrast-tokens.test.mjs`.
- Trang gallery thật (`apps/web/design-system.html`) được phục vụ bằng `page.route('http://codenavi.local/**', ...)` đọc trực tiếp từ `apps/web` trên đĩa. Chromium không kết nối TCP tới `127.0.0.1` và bộ audit **không mở bất kỳ TCP listen socket nào** trên máy (không đụng cổng 8888).
- Theme và skin được áp bằng đúng selector thật trong `apps/web/src/styles/design-system/tokens/themes.css` và `apps/web/src/styles/design-system/tokens/skins.css`: `html[data-theme='dark']`, `.cn-app[data-theme='dark']` (và ngược lại `light`), `html[data-skin='sketch'] .cn-app` / `.cn-app[data-skin='sketch']` cùng class `cn-theme-light/dark`, `cn-skin-soft/sketch` trên `<html>` theo `theme-boot.js`; ngôn ngữ đổi `document.documentElement.lang` giữa `vi` và `en`.

## 2. Kiểm kê token và 3 lớp chủ sở hữu

Số đo bằng bộ quét CSS trong `infra/release/design-layout-audit.mjs` (loại comment `/* ... */`, quét `var(` cân bằng ngoặc nên thấy cả `var()` lồng trong fallback):

| Chỉ số | Số đo thực tế |
| --- | --- |
| File `.css` dưới `apps/web/src/styles/` đã quét | 29 |
| Số custom property CSS được định nghĩa (duy nhất) | **203** (cả 203 nằm trong thư mục `tokens/`: 4 file `base/primitives/skins/themes.css`) |
| Số lần xuất hiện `var(...)` trong CSS | 6.131 |
| Số tên token duy nhất được `var()` tham chiếu | **197** (trong đó **188** tên có ít nhất một chỗ gọi không kèm fallback) |
| Token thiếu tại chỗ gọi `var(--x)` không fallback (tĩnh) | **0** |
| Token undefined nhưng mọi chỗ gọi đều có fallback hợp lệ | 5 (`--border-width`, `--text-h2`, `--text-label`, `--text-caption`, `--text-h3` trong `apps/web/src/styles/gallery.css`) |
| Token rỗng trên `getComputedStyle(.cn-app).getPropertyValue(...)` trong từng tổ hợp của 8 tổ hợp | **0 / 203** sau sửa `--canvas-grid` (xem mục 4); token scoped kiểm thêm trên host `.cn-game` cũng 0 rỗng |
| Tham chiếu lịch sử `reports/design-system-matrix.md` (Phase 05, read-only) | Ghi nhận **130 token** duy nhất và **18 literal màu hardcode** ngoài `tokens/` tại thờI điểm Phase 05 (13 hex + 2 hex trong data-URI + 3 `rgb()`). Hiện tại số token định nghĩa đã lớn hơn (203, gồm thêm hệ `--game-*`); số lần xuất hiện màu literal (`#hex`/`rgb(`/`rgba(`) trong CSS ngoài `tokens/` đo lại được là 19 lần (đếm occurrence chuỗi, không phải số giá trị màu duy nhất như định nghĩa 18 literal của báo cáo cũ). Việc dọn màu hardcode trong TSX là việc của Phase 28, không nằm trong whitelist CSS token của lượt này. |

### 2.1 Phân lớp giá trị gốc → vai trò → biến thể thành phần (chủ sở hữu và nơi dùng)

| Lớp token | Token tiêu biểu | Chủ sở hữu định nghĩa (file) | Nơi dùng / component | Mẫu dùng đúng / sai |
| --- | --- | --- | --- | --- |
| Giá trị gốc (primitive) | `--space-1`..`--space-9`, `--radius-*`, `--text-*`, `--font-*`, `--w-*`, `--dur-*` | `apps/web/src/styles/design-system/tokens/primitives.css` | Toàn bộ component CSS | Đúng: `padding: var(--space-3)` (12px). Sai: hardcode `padding: 13px` hoặc dùng token cỡ chữ `--text-*` làm spacing |
| Vai trò ngữ nghĩa (semantic) | `--bg`, `--panel`, `--text`, `--muted`, `--line`, `--line-strong`, `--accent`, `--accent-ink`, `--on-accent`, `--soft`, `--code`, `--ok/-soft`, `--warn/-soft`, `--danger`, `--danger-ink`, `--danger-soft` | `apps/web/src/styles/design-system/tokens/themes.css` (light trên `.cn-app`, dark trên `html[data-theme='dark'] .cn-app`) | `.cn-button`, `.cn-input`, `.cn-track-tab`, `.cn-field-error`, `.cn-notice`, bảng, panel | Đúng: chữ lỗi dùng `--danger-ink` trên `--danger-soft`/nền thẻ (6.10:1 trở lên). Sai: chữ lỗi dùng `--danger` làm fill/ink tràn lan (comment đầu `themes.css` quy ước `--line` là hairline, viền control cần ≥3:1 dùng `--line-strong`) |
| Trạng thái và chủ đề nghĩa chuyên sâu | `--track-active-bg/-ink`, `--surface-hero*`, `--pillar-*`, `--syn-*`, `--game-*` | `themes.css` | Track tab `.active`, heatmap, syntax fallback, game surfaces | Đúng: tab chọn dùng `--track-active-ink` trên `--track-active-bg` (6.64:1 sáng, 8.97:1 tối) |
| Biến thể theo skin | `--game-card-edge`, `--game-border-style`, `--game-card-radius`, `--control-radius`, `--font-display`, `--node-border-style` | `apps/web/src/styles/design-system/tokens/skins.css` (Soft là default trên `.cn-app`, Sketch ghi đè đủ bộ trên `data-skin='sketch'`) | Card/thẻ màn chơi, node UML, nút điều khiển | Đúng: Sketch `--game-card-edge: var(--line-strong)` nét `dashed` (4.17:1 sáng, 3.73:1 tối trên bề mặt thẻ). Soft `--game-card-edge: transparent` có chủ đích (tint bề mặt giữ hình khối — `skins.css` mô tả rõ), nên Soft không đòi 3:1 cho nét trong suốt mà kiểm chỉ báo tương tác hiển thị khác |

### 2.2 Ánh xạ sang Ant Design và Compose

- **Ant Design (web, lịch sử trước P07)** — ánh xạ trước đây trong `theme-provider.tsx` (nay đã thay bằng CSS token trực tiếp trong `apps/web/src/components/ui-widgets.mjs`): `colorPrimary ← --accent`, `colorTextLightSolid ← --on-accent`, `colorInfo ← --accent-2`, `colorSuccess ← --ok`, `colorWarning ← --warn`, `colorError ← --danger`, `colorBgBase/colorBgLayout ← --bg`, `colorBgContainer ← --panel`, `colorBgElevated ← --surface-hero-elev`, `colorBorder/colorBorderSecondary ← --line`, `colorText ← --text`, `colorTextSecondary ← --muted`, `borderRadius* ← --radius-*`, `fontFamily ← --font-ui`.
- **Jetpack Compose (`CompositionLocal`, Phase 76)** — ánh xạ `infra/release/android-compose-tokens-v1.json` (chi tiết mục 5): mỗi token màu ngữ nghĩa là một `Color(0xAARRGGBB)` (chuỗi `#AARRGGBB` 8 ký tự hex sẵn sàng chuyển thành `Long` không dấu kèm `0x...L`), spacing → `dp`, font size → `sp`. Không có trục skin `Soft`/`Sketch` trên Android theo quyết định lock.

## 3. Kết quả tương phản TC-27 trên Chromium thật

### 3.1 Phương pháp đo

- Dùng `getComputedStyle(el).color` và các lớp `backgroundColor` thật sau khi duyệt cây DOM lên tới `<html>`; giải alpha compositing nối tiếp theo `out = fg*a + bg*(1-a)` (`compositeColor` trong `tests/spec-models/domain/ui-layout/contrast.mjs`), sau đó tính relative luminance chuẩn sRGB (`c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4`) và `(L1+0.05)/(L2+0.05)`.
- Màu `color-mix(in srgb, ...)` trong Chromium trả về chuỗi `color(srgb r g b / a)` — `parseCssColor` trong `contrast.mjs` hỗ trợ cả `color(srgb ...)`, `rgb()/rgba()`, hex 3/4/6/8 và `oklab()/oklch()`.
- Trạng thái `hover` kích hoạt bằng `page.hover()` thật trên `.cn-button` mặc định và `.cn-button.primary`; test assert `hoverProof.hoverChanged` và `primaryHoverChanged` (màu nền computed thực sự đổi so với default) để loại trừ đo nhầm lúc chưa hover. Trạng thái `focus` kích hoạt bằng phím `Tab` rồi `.focus()` và assert `el.matches(':focus-visible') === true` cùng `outlineStyle != none`. Môi trường đo bật `reducedMotion: 'reduce'` để luật giảm chuyển động có sẵn trong `base.css` tắt transition màu, tránh đo giá trị trung gian giữa theme sáng/tối.
- **Ngôn ngữ `vi`/`en`:** token màu trong `themes.css` và `skins.css` không phụ thuộc `lang`. Cả 8 tổ hợp vẫn được áp và đo đủ riêng lẻ; tỉ lệ đo được giống nhau tuyệt đối giữa cặp `vi`/`en` cùng theme/skin (`viVsEnIdenticalPerThemeSkin = true`).

### 3.2 Bảng tỉ lệ thấp nhất theo từng tổ hợp (làm tròn hiển thị 2 chữ số; assert trên số thô chưa làm tròn)

Chữ thường ngưỡng **4.5:1**, chỉ báo tương tác ngưỡng **3:1**:

| Tổ hợp | Default (min) | Hover (min) | Selected (min) | Focus (min) | Error (min) | Chỉ báo tương tác (min) | Nét Sketch `--game-card-edge` | Kết quả |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `light-soft-vi` | 5.48 | 6.36 | 6.64 | 5.48 | 6.10 | 3.66 | `transparent` (Soft by design) | PASS |
| `light-soft-en` | 5.48 | 6.36 | 6.64 | 5.48 | 6.10 | 3.66 | `transparent` (Soft by design) | PASS |
| `light-sketch-vi` | 5.48 | 6.36 | 6.64 | 5.48 | 6.10 | 3.66 | 4.17 (nét `dashed`) | PASS |
| `light-sketch-en` | 5.48 | 6.36 | 6.64 | 5.48 | 6.10 | 3.66 | 4.17 (nét `dashed`) | PASS |
| `dark-soft-vi` | 8.46 | 12.45 | 8.97 | 12.14 | 9.33 | 4.03 | `transparent` (Soft by design) | PASS |
| `dark-soft-en` | 8.46 | 12.45 | 8.97 | 12.14 | 9.33 | 4.03 | `transparent` (Soft by design) | PASS |
| `dark-sketch-vi` | 8.46 | 12.45 | 8.97 | 12.14 | 9.33 | 3.73 | 3.73 trên surface / 4.03 trên `--panel` (`dashed`) | PASS |
| `dark-sketch-en` | 8.46 | 12.45 | 8.97 | 12.14 | 9.33 | 3.73 | 3.73 trên surface / 4.03 trên `--panel` (`dashed`) | PASS |

### 3.3 Cặp nền thật đạt mức thấp nhất ở từng trạng thái (toàn ma trận)

| Trạng thái | Cặp mẫu thật đạt min toàn cục | Tỉ lệ min (sáng) | Màu chữ / nền thực | Tỉ lệ min (tối) và cặp đối chiếu tối |
| --- | --- | --- | --- | --- |
| Default | `.cn-button.primary` chữ `--on-accent` trên nền `--accent` (hover min ở dưới) | **5.48** | `rgb(255,255,255)` / `rgb(4,120,87)` | **8.46** — `.cn-ds-hero p` chữ `--muted` `rgb(163,173,186)` trên `rgb(12,15,18)` |
| Hover | Primary button `:hover` (`color-mix` thật) chữ `--on-accent` trên nền hover | **6.36** | `rgb(255,255,255)` / `rgb(6,109,79)` | **12.45** — `rgb(4,23,15)` / `rgb(125,232,190)` |
| Selected | `.cn-track-tab.active` (`--track-active-ink` / `--track-active-bg`) | **6.64** | `rgb(6,95,70)` / `rgb(223,243,233)` | **8.97** — `rgb(110,231,183)` / `rgb(20,51,42)` |
| Focus | Primary button `:focus-visible` chữ trên nền accent | **5.48** | `rgb(255,255,255)` / `rgb(4,120,87)` | **12.14** — `rgb(4,23,15)` / `rgb(110,231,183)` |
| Error | `.cn-notice.error .cn-notice-text` (`--danger-ink` / `--danger-soft`) | **6.10** | `rgb(176,23,53)` / `rgb(253,236,239)` | **9.33** — `rgb(255,180,171)` / `rgb(53,27,29)` |

Các chỉ báo tương tác đo thêm và mức tối thiểu: viền input lúc nghỉ (`--line-strong`) 4.17; viền nút lúc `:hover` so với nền nút (`--line-strong` trên `--code`) **3.66** (min toàn cục); viền tab chọn (`--accent`) so với nền tab 4.74 và so với nền dải tab 5.48; vòng focus `:focus-visible` trên nút mặc định/input 5.48 và trên nút primary (outline `--on-accent` với `outline-offset: -2px` nằm trong lòng nút nên đối chiếu với nền accent) 5.48 / 12.14; viền input lỗi (`--danger`) 4.17 / 4.03. Nét đứt `--game-card-edge` ở Sketch được kiểm riêng trên phần tử probe dùng đúng token (`border: 1px var(--game-border-style) var(--game-card-edge)` → computed `borderTopStyle = dashed`).

## 4. Sửa CSS token duy nhất: `--canvas-grid` (`primitives.css`)

- **File sửa (đã kiểm `git status --short` rỗng trước khi sửa):** `apps/web/src/styles/design-system/tokens/primitives.css`.
- **Phát hiện:** `--canvas-grid: color-mix(in srgb, var(--line) 75%, transparent)` ban đầu khai báo trên `:root`, nhưng `--line` chỉ được định nghĩa trên `.cn-app` (`themes.css`). Theo đặc tả CSS custom property, giá trị `var(--line)` được thay lúc computed-value trên chính `:root` nơi không có `--line` → custom property trở thành giá trị guaranteed-invalid (rỗng) và được kế thừa như giá trị rỗng xuống `.cn-app`.
- **Hậu quả thật trước sửa:** `getComputedStyle(document.querySelector('.cn-app')).getPropertyValue('--canvas-grid').trim()` trả về chuỗi rỗng ở cả 8 tổ hợp (8 lượt kiểm tổ hợp đều báo thiếu đúng 1 token này); hai consumer thật dùng `var(--canvas-grid)` không fallback trong `radial-gradient(...)` (`apps/web/src/styles/design-system/features/pattern-studio.css` và `apps/web/src/styles/design-system/features/system-design/`, trước tách U16.E là tệp đơn `system-design.css`) bị invalid-at-computed-value-time nên khai báo gradient mất hiệu lực.
- **Sửa:** chuyển `--canvas-grid` từ khối `:root` sang khối `.cn-app` ngay trong `primitives.css` (cùng lý do với `--focus-ring` đã nằm ở `.cn-app`), không dùng `!important`, không hạ ngưỡng test.
- **Sau sửa:** giá trị computed trên `.cn-app` không rỗng ở cả 8 tổ hợp, màu xuất ra `#BFE2E7E5` ở light (alpha 0xBF từ 75%), và phần tử probe dùng đúng khai báo `radial-gradient(circle, var(--canvas-grid) 1px, transparent 1px)` có `backgroundImage` computed chứa `radial-gradient(...)`. Sau khi sửa, cả `node tests/e2e/design-system-page-browser.mjs` (`DESIGN_SYSTEM_PAGE_PASSED ...`) lẫn `node --test tests/infra/contrast-tokens.test.mjs` (6/6 pass) đều PASS.

## 5. Xuất JSON cho Compose `CompositionLocal` (Phase 76) và quyết định `androidSkinAxis`

Đọc lại khóa đã commit tại `packages/contracts/version-lock-v1.json` (`contractLockDecisions.softSketchSkin`) và ADR [0017](./adr/0017-android-native-auth-room-skin-scope.md) cùng `docs/api-contract-lock-v1.md` (mục 7):

| Trường trong `infra/release/android-compose-tokens-v1.json` | Giá trị | Nguồn / ý nghĩa |
| --- | --- | --- |
| `androidSkinAxis` | `"none-v1"` | Khớp nguyên văn `lock.contractLockDecisions.softSketchSkin.androidSkinAxis` |
| `webCombinations` | `8` | `light/dark × soft/sketch × vi/en` (khớp `webCombinationsCount: 8`) |
| `androidCombinations` | `4` | `light/dark × vi/en` (khớp `androidCombinationsCount: 4` và ADR 0017: Android không có trục `Soft`/`Sketch` trong v1 — **không phải** 4 tổ hợp `theme × skin`) |
| `sketchWebOnly` | `true` | `Soft`/`Sketch` Web-only trong v1; trên Android JSON chỉ xuất palette ngữ nghĩa mặc định (`data-skin="soft"` làm baseline palette vì Soft không đổi bảng màu ngữ nghĩa — `skins.css` chỉ đổi alias hình khối) |
| `ownerSignOff` | `"pending"` | Chép trung thực từ lock (`status: locked-default-pending-owner-signoff`); không tuyên bố chủ sở hữu đã ký duyệt |
| Keys của `combinations` | `light-vi`, `light-en`, `dark-vi`, `dark-en` | Đúng 4 tổ hợp Android; không có key `sketch` |
| Số token màu mỗi tổ hợp | 123 màu (89 giá trị màu duy nhất ở light-vi) | Giá trị `#AARRGGBB` 8 ký tự hex hoa (opaque là `#FFRRGGBB`; `--backdrop` giữ alpha thật thành `#75141B18`) |
| Số token gốc số đi kèm | `spacingDp` 9 mục (4..48), `radiusDp` 6 mục (4..12), `fontSizeSp` 10 mục (11..30) | Đọc từ computed `:root` của `primitives.css`, bỏ giá trị `clamp()` không phải px thuần |
| Chuỗi `var(` chưa giải | 0 | Test assert toàn bộ nội dung file không chứa `var(` |

Test `design-tokens-tc27.test.mjs` xác minh hai lớp độc lập: (a) mọi giá trị trong JSON khớp `toComposeArgb` của `background-color` computed đo trực tiếp trong Chromium khi áp đúng `theme`/`lang` cho cả 123 token × 4 tổ hợp, và hàm `buildAndroidComposeTokens()` chạy lại cho kết quả giống hệt file đã commit; (b) chính bảng màu xuất ra trong JSON (sau khi đổi `#AARRGGBB` sang channel RGBA) đạt tương phản ≥ 4.5:1 cho các cặp chữ/nền cốt lõi (`--text/--bg`, `--muted/--panel`, `--accent-ink/--panel`, `--danger-ink/--danger-soft`). Nhãn đa ngôn ngữ `vi`/`en` và chuỗi mô tả accessibility theo từng ngôn ngữ cho Phase 76 chưa nằm trong file màu tĩnh này (đã ghi chú phạm vi).

## 6. Kết quả đo bố cục TC-30 trên Chromium thật

### 6.1 Bố cục nào đổi ngang/dọc ở 320, 768, 1440 px

Đo trên trang gallery thật (`apps/web/design-system.html`) cùng các khung dựng bằng **chỉ class CSS thật** (`cn-catalog cn-catalog-layout`, `cn-workspace`, `cn-statement`, `cn-editor-column`, `cn-mobile-tabs`, `cn-table-wrap cn-table`) mount trong `.cn-app` của gallery, đo bằng `getComputedStyle` và tọa độ `getBoundingClientRect()` thật (không thêm inline CSS layout cho fixture ngoài nội dung văn bản và bề rộng bắt buộc của chuỗi test):

| Bố cục đo (selector) | 1440 px | 768 px | 320 px | Ngưỡng CSS thật gây chuyển đổi |
| --- | --- | --- | --- | --- |
| Studio workspace (`.cn-workspace`): tọa độ `.cn-statement` vs `.cn-editor-column` | `display: grid`, 2 cột `497.27px 678.73px`, hai vùng cùng `y = 4025` (xếp **ngang**) | `display: grid`, 2 cột `295.67px 400.33px`, cùng `y` (**ngang**) | `display: block`, `.cn-statement` ở `y` nhỏ hơn `.cn-editor-column` và cùng `x` (**dọc** chồng lớp) | `max-width: 740px` trong `responsive/layout.css` chuyển `.cn-workspace` từ grid sang `display: block`; `max-width: 1000px` giữ 2 cột |
| Mobile tab bar của studio (`.cn-mobile-tabs`) | `display: none` | `display: none` | `display: flex` (hiện tab chuyển vùng) | `max-width: 740px` (`responsive/layout.css`) |
| Catalog layout (`.cn-catalog-layout`) | 2 cột `824px 304px` — main và side cùng `y` (**ngang**) | `grid-template-columns: minmax(0px, 1fr)` — side nằm dưới main (**dọc**) | `minmax(0px, 1fr)` (**dọc**) | `max-width: 1180px` chuyển về 1 cột (`responsive/layout.css`) |
| Lưới thẻ gallery (`.cn-ds-grid` chứa `.cn-ds-card`) | Flex wrap nhiều thẻ cùng hàng đầu (`cardsInFirstRow ≥ 2` — **nhiều cột ngang**) | Nhiều thẻ cùng hàng đầu (**nhiều cột ngang**) | Mỗi hàng 1 thẻ, `top` tăng dần (**stack dọc**) | `@media (max-width: 720px)` trong `apps/web/src/styles/gallery.css` đặt `.cn-ds-card { width: 100% }` |

Kiểm thêm mô hình thu vùng thành tab ở 320 px: khi đặt `data-panel="statement"` trên `.cn-workspace` thì `.cn-statement` hiện (`block`) còn `.cn-editor-column` ẩn (`none`); đặt `data-panel="editor"` thì ngược lại; văn bản đề bài và giá trị `textarea.cn-editor` (>200 ký tự) được giữ nguyên không mất nội dung.

### 6.2 Không cuộn ngang toàn trang ở mọi tổ hợp width × zoom/phóng chữ

`document.documentElement.scrollWidth` / `clientWidth` (px) — tất cả đều bằng nhau nên `scrollWidth <= clientWidth + 1` và `<= window.innerWidth + 1` ở mọi dòng:

| Viewport | Mặc định (normal) | CSS `zoom: 2` (cách `tests/e2e/design-system-page-browser.mjs` dùng) | Root `font-size: 200%` (phóng chữ rem tương đối) | CDP `Emulation.setPageScaleFactor({ pageScaleFactor: 2 })` |
| --- | --- | --- | --- | --- |
| 1440 px | 1440 / 1440 | 1440 / 1440 | 1440 / 1440 | PASS (`visualViewport.scale = 2`, không tràn ngang trang) |
| 768 px | 768 / 768 | 768 / 768 | 768 / 768 | PASS (`visualViewport.scale = 2`, không tràn ngang trang) |
| 320 px | 320 / 320 | 320 / 320 | 320 / 320 | PASS (`visualViewport.scale = 2`, không tràn ngang trang) |

Không hề sửa `overflow-x: hidden` mới lên `body` hay `html`. Nút hành động chính đầu tiên trong gallery (`.cn-button.primary`) nằm trọn trong bề rộng viewport theo chiều ngang ở cả 3 kích thước ở tỉ lệ normal. Các phần tử con của bảng rộng (ví dụ `td.cn-ds-nowrap`) có thể vươn xa tọa độ X vượt khung nhìn nhưng nằm **bên trong vùng cuộn riêng** `.cn-table-wrap` nên không tạo thanh cuộn ngang cho trang.

### 6.3 Vùng code và bảng có cuộn riêng thật

Selector và số đo thực tế (nội dung code là một chuỗi liên tục >200 ký tự không xuống dòng; bảng có 15 cột rộng; đo ở cả chế độ normal lẫn hai chế độ phóng 200%):

| Vùng / selector thật từ CSS | Quy tắc CSS thật | Viewport | `overflowX` computed | `scrollWidth` / `clientWidth` (normal) | `documentElement.scrollWidth` |
| --- | --- | --- | --- | --- | --- |
| Code editor thật: `textarea.cn-editor#tc30-code-editor` (trong `.cn-editor-surface`) | `apps/web/src/styles/design-system/components/workspace.css`: `white-space: pre; overflow: auto` | 320 px | `auto` | **1656 / 270** | 320 (≤ clientWidth 320 + 1) |
| Cùng code editor ở 320 px lúc `zoom: 2` / `font-size: 200%` | như trên | 320 px | `auto` | 1656 / 110 (`zoom: 2`), 1656 / 270 (`font-size: 200%`) | 320 |
| Code editor thật ở 768 px | như trên | 768 px | `auto` | **1656 / 398** (và 1656/298 lúc `zoom: 2`) | 768 |
| Wrapper bảng 15 cột: `.cn-table-wrap#tc30-table-wrap` chứa `table.cn-table` | `catalog.css` / `apps/web/src/styles/gallery.css`: `overflow-x: auto` | 320 px | `auto` | **2141 / 286** (1858/126 lúc `zoom: 2`) | 320 |
| Wrapper bảng 15 cột ở 768 px | như trên | 768 px | `auto` | **2261 / 718** (2261/334 lúc `zoom: 2`) | 768 |

Ghi chú phát hiện trung thực: `pre.cn-pre` mặc định trong `workspace.css` đặt `white-space: pre-wrap; overflow-wrap: anywhere` nên chuỗi 200 ký tự không ngắt dòng sẽ **xuống dòng** (`scrollWidth == clientWidth`, không tạo cuộn ngang nội bộ trên `pre` trần); vùng code có cuộn ngang nội bộ thật trong hệ thiết kế hiện hữu là code editor `textarea.cn-editor` (và `.cn-game-pattern-editor` cùng quy tắc `white-space: pre; overflow: auto`). Vì vậy test kiểm trên `textarea.cn-editor` thật và `.cn-table-wrap` thật.

### 6.4 Ảnh bằng chứng local (gitignored, không commit)

Đã chụp ảnh gallery kèm khung studio/cột catalog/bảng rộng ở các độ rộng 320, 390, 768, 1366 và 1920 px tại `plans/261226-1624-codenavi-judge-roadmap/assets/tc30-layout-<width>.png` (thư mục `plans/` nằm trong diện không commit của repo). Chưa chụp ảnh trước/sau trên cùng một bài thật trong route workspace sản phẩm — hạng mục đó giữ mở.

## 7. Phạm vi `NOT_RUN` / `NOT_RUN_CI`

| Hạng mục | Trạng thái | Lý do / phạm vi thay thế đã có |
| --- | --- | --- |
| GitHub CI Linux sạch (clean CI runner) | `NOT_RUN_CI` | Chưa chạy workflow GitHub Actions trên runner Linux; chỉ đã kiểm cây `git archive HEAD` cục bộ trên Windows 11 |
| Trình đọc màn hình thật (NVDA, JAWS, VoiceOver, TalkBack) | `NOT_RUN` | TC-27/TC-30 đo computed style và tọa độ hình học trong Chromium; không chạy screen reader thật |
| Thiết bị thật (điện thoại Android/iOS vật lý, bàn phím ảo hệ điều hành che nút nộp, TalkBack) | `NOT_RUN` | Chỉ resize viewport trên Chromium desktop; chưa phát sự kiện bàn phím ảo OS thật |
| Trình duyệt WebKit/Safari và Firefox | `NOT_RUN` | Lượt này chỉ chạy Chromium hệ thống (`detectBrowserExecutable()`) |
| Nghiên cứu ngườI mới dùng Design System (5 ngườI tham gia ở Phase 25), phản hồi ngườI dùng | `NOT_RUN` | Không tuyên bố từ kiểm thử máy |
| Minh họa / bảng mẫu đã được con ngườI duyệt và chữ ký chủ sở hữu sản phẩm cho `androidSkinAxis` | `NOT_RUN` (chờ duyệt) | Lock ghi rõ `ownerSignOff: "pending"`; ADR 0017 ghi `pending product owner confirmation` |
| Hợp nhất toàn bộ `@media` rồi rạc về 4 bậc và chuyển bảng catalog mobile sang card dọc (phần "Chiều sâu kỹ thuật" Phase 30) | `NOT_RUN` (chưa thực hiện) | Không nằm trong sửa đổi tối thiểu của TC-30; TC-30 vẫn PASS trên CSS breakpoint hiện hữu |

# Bằng chứng hợp đồng Token (Phase 27) và Component (Phase 28)

Tài liệu này tổng hợp bằng chứng máy đo trên cây mã nguồn sạch (`git archive HEAD`), phục vụ bàn giao Phase 27 (token) và Phase 28 (component). Không dùng CSS hay JS đang dirty trong working tree làm nguồn bằng chứng.

## 1. Phạm vi, nguồn dữ liệu và cách tái hiện

Bốn artefact code/bằng chứng (cộng tài liệu này):

- `apps/web/src/domain/ui-tokens/token-contracts.mjs` — module domain thuần (pure ESM, 0 import `node:*`, 0 DOM, không đọc đồng hồ hay số ngẫu nhiên). Mọi hàm nhận văn bản CSS/TS/Kotlin/JSON từ caller.
- `infra/release/design-tokens-phase27-audit.mjs` — đọc file từ thư mục gốc cây mã (`root`), thuần khi import; CLI `--out` xuất JSON canonical (khóa sắp xếp, LF thuần, xuống dòng cuối file, không timestamp, không số ngẫu nhiên). Hai lần chạy trên cùng cây sạch cho kết quả giống nhau từng byte và bằng file JSON đã lưu.
- `infra/release/design-tokens-phase27-evidence-v1.json` — bằng chứng JSON sinh bên trong cây sạch từ CSS `HEAD`.
- `tests/infra/design-tokens-components-tc27-28.test.mjs` — 7 test (7 pass, 0 fail, 0 skipped; wall khoảng 8,9 giây, dưới ngân sách 120 giây), chạy cả phép kiểm toán thuần lẫn Chromium thật.

Môi trường Chromium đo thật: Chrome `159.0.8154.113`. Trình duyệt chạy trên virtual origin `http://tokens2728.test` bằng cơ chế route interception của Playwright (`context.route`) phục vụ trực tiếp CSS/JS từ đĩa của cây sạch: **0 socket TCP listen**, không mở server cục bộ, không dùng port `8888`, mọi request ngoài origin đều bị abort. API cho màn chơi được mock qua route handler (POST chạy mô phỏng giữ pending bằng deferred cho tới khi test chủ động trả lỗi 503 hoặc thành công, nên cửa sổ pending đo được là deterministic).

Lệnh tái tạo bằng chứng và chạy kiểm thử:

```sh
node infra/release/design-tokens-phase27-audit.mjs --out infra/release/design-tokens-phase27-evidence-v1.json
node --test tests/infra/design-tokens-components-tc27-28.test.mjs
node --test tests/infra/contrast-tokens.test.mjs tests/infra/design-tokens-tc27.test.mjs
```

## 2. Kiểm kê token và ba lớp giá trị

Phạm vi phân giải cascade: skin `soft` (skin mặc định khi không lưu tuỳ chọn trong `theme-boot.js`), hai theme `light` và `dark` trên `<html data-theme data-skin>` và `.cn-app` bên trong. Cascade được mô phỏng theo specificity và thứ tự file `primitives.css` → `themes.css` → `skins.css` → `base.css` (đúng thứ tự `@import` của façade `tokens.css`), có lọc đúng điều kiện `data-skin` và `:not(...)` để rule dark của skin `sketch` không ghi đè lên skin mặc định. Toàn bộ giá trị `var(--x)` được giải chuỗi: **0 token còn sót `var()` chưa giải**.

Tổng cộng **203** custom property trong các file token được phân ba lớp (mỗi token thuộc đúng 1 lớp, tổng lớp = 203):

| Lớp | Số token | Phạm vi điển hình | Chủ sở hữu (owner) |
| --- | ---: | --- | --- |
| `primitive` | 55 | thang `space`, `radius`, `type-scale`, `font-family`, `font-weight`, `motion`, `heatmap-ramp`, layout primitive | Design System · nền tảng scale (`primitives.css`) |
| `semantic` | 59 | bảng màu ngữ nghĩa lõi, `status`, `syntax`, `border`, `pillar`, `dataviz`, `elevation`, alias skin | Design System · bảng màu ngữ nghĩa (`themes.css` + alias `skins.css`) |
| `component-variant` | 89 | biến thể `--game-*` (75), bề mặt/kiểm soát như `--editor-bg`, `--track-active-*` (12), hiệu ứng `--focus-ring`/`--canvas-grid` (2) | Design System + Game Studio UI · biến thể bề mặt/component |

Mỗi hàng token trong JSON đều có `layer`, `group`, `owner`, `scopes` (selector khai báo), `rawLight`/`rawDark`, `resolvedLight`/`resolvedDark` và `consumers` (các selector thuộc tính tiêu thụ `var()` của token đó trên toàn bộ stylesheet).

### 2.1 Kiểm kê trùng màu, trùng kích thước và literal hardcode

Báo cáo inventory trung thực, không tuyên bố bằng 0:

- Nhóm màu có giá trị giải ra trùng nhau (gồm cả alias và literal độc lập): **17 nhóm ở light**, **22 nhóm ở dark**; JSON phân biệt rõ token chỉ là alias `var()` với token literal độc lập (`independentLiteralTokens`).
- Nhóm kích thước (`px`/`rem` quy về px) trùng giá trị: **10 nhóm**, trong đó **9 nhóm trùng chéo layer/group**. Ví dụ `6px` gồm `--control-radius`, `--radius-sm`, `--radius-md`; `4px` gồm `--space-1` và `--radius-xs`. Việc nhiều biến cùng bằng `6px` không tự nó là lỗi, nhưng là danh mục cần biết khi gộp/tách token.
- Hex hardcode ngoài thư mục token: **4 occurrence**, trong đó **2 occurrence khớp màu palette/token** — cụ thể literal `#ffffff` trong rule `.cn-game .cn-sd-star-pin` trùng token `--panel` (dùng làm ví dụ sai kiểm chứng từ chính inventory). Hai occurrence còn lại không trùng màu token nào nên chỉ ghi vào inventory, không gắn mác "trùng palette".

### 2.2 Bốn trạng thái ngữ nghĩa (error, warning, success, pending)

Tên token được giải từ rule CSS thật và đối chiếu tồn tại trong selector tương ứng (`verifiedAgainstCss: true` cho cả 4):

| Trạng thái | Chữ (`textToken`) | Nền (`surfaceToken`) | Nhấn (`accentToken`) | Selector bằng chứng CSS | Tỉ lệ chữ/nền soft (sáng / tối) | Tỉ lệ chữ/nền panel (sáng / tối) |
| --- | --- | --- | --- | --- | --- | --- |
| `error` | `--danger-ink` | `--danger-soft` | `--danger` | `.cn-verdict.WA` (và `.cn-field-error` dùng `--danger-ink`) | 6.10 / 9.33 | 6.95 / 10.60 |
| `warning` | `--warn` | `--warn-soft` | `--warn` | `.cn-verdict.TLE` | 5.30 / 9.28 | 5.77 / 10.57 |
| `success` | `--ok` | `--ok-soft` | `--ok` | `.cn-verdict.AC` | 5.16 / 9.11 | 5.84 / 10.56 |
| `pending` | `--accent-ink` | `--soft` | `--accent` | `.cn-verdict.is-pending` | 4.87 / 9.99 | 5.48 / 11.81 |

Cả 4 cặp chữ/nền soft và chữ/panel đều đạt tương phản chữ WCAG AA `>= 4.5:1` ở cả light và dark. Trên DOM gallery thật ở Chromium, phần tử `.cn-verdict.WA` đo được 6.10 (sáng) / 9.33 (tối), `.cn-verdict.AC` 5.16 / 9.11, `.cn-verdict.is-pending` 4.87 / 9.99 và `.cn-field-error` trên nền panel hiệu dụng 6.95 / 10.60 (đi bộ ngược `parentElement` để tìm nền opaque thật).

## 3. Ánh xạ tên CSS ↔ Ant Design ↔ Compose/Android

Bảng ánh xạ gồm **39 hàng** trong `nameMappings`, mỗi hàng là một quan hệ CSS ↔ key AntD (một CSS token được AntD dùng ở nhiều key sẽ có nhiều hàng, mỗi hàng có `rowKey` duy nhất):

- **Ant Design**: lấy từ source adapter thật `apps/web/src/components/antd/theme-provider.tsx` — **25 dynamic binding** (gọi `token('...')` trực tiếp, biến cục bộ gán từ `token(...)` và tham chiếu `key: bienCucBo` bên trong `token` lẫn từng block `components`, ví dụ `components.Segmented`, `components.Tag`, `components.Progress`). Ví dụ mapping thật đã đối chiếu: `--accent` → `token.colorPrimary`, `--panel` → `token.colorBgContainer`, `--text` → `token.colorText`, `--muted` → `token.colorTextSecondary` và `components.Tag.defaultColor`, `--line` → `token.colorBorder` / `token.colorBorderSecondary`, `--danger` → `token.colorError`, `--ok` → `token.colorSuccess`, `--track-active-bg` → `components.Segmented.itemSelectedBg`. Những CSS token không được override trong adapter có `antdTokenKey: null` và `antdTokenStatus: 'not-overridden-in-adapter'`, không bịa tên key AntD. Ngoài ra adapter có giá trị tĩnh như `borderRadius` được ghi riêng trong `antdAdapter.staticValues`.
- **Compose/Android**: `composeTokenStatus` là `'existing'` cho **12 CSS token** duy nhất (toàn bộ 12 hằng `LIGHT_HEX_*` / `DARK_HEX_*` trong `apps/android/app/src/main/java/dev/codenavi/app/core/designsystem/ThemeTokens.kt` được ánh xạ: 12 hằng này tương ứng 12 token `--bg`, `--panel`, `--text`, `--muted`, `--accent`, `--on-accent`, `--accent-2`, `--soft`, `--line-strong`, `--line`, `--danger`, `--on-danger`; giá trị hex sáng và tối khớp và slot `MaterialTheme.colorScheme.*` tồn tại thật trong `LightColors`/`DarkColors`, kể cả `DARK_HEX_TEXT_MUTED` cho `--muted` và slot `onError` cho `--on-danger`). Các hàng còn lại là `composeTokenStatus: 'proposed'` (`21 hàng` proposed) với tên hằng `DesignTokens.LIGHT_HEX_*` đề xuất — không gắn nhãn existing. Cột `composeJsonKeyPresentLight`/`Dark` và `composeJsonValue*` ghi riêng việc key có mặt và giá trị trong JSON export Android.
- Chạy runtime widget AntD React hoặc Compose Android: `NOT_RUN` (bảng AntD kiểm chứng tĩnh từ source bridge, màu CSS kiểm chứng bằng Chromium DOM; Compose chỉ kiểm chứng tĩnh file Kotlin và JSON).

## 4. Kết quả tương phản WCAG 2.1 (sáng và tối)

Toán tỉ lệ dùng sRGB relative luminance (ngưỡng tuyến tính hoá `0.04045`, trên kênh 8-bit cho cùng kết quả với `0.03928`), có unit test đối chiếu bằng nhau với module tham chiếu `apps/web/src/domain/ui-layout/contrast.mjs` và regression `tests/infra/contrast-tokens.test.mjs`. Ratio trong JSON làm tròn 2 chữ số. Ngưỡng: chữ `4.5`, non-text/focus `3.0`, hairline trang trí sàn hiển thị `1.1`.

Cả **30 cặp** trong `CONTRAST_PAIR_SPECS` đều pass ở cả hai theme, được kiểm chứng hai lần: (a) từ giá trị token giải trong domain và (b) từ `getComputedStyle` thật của probe đặt `color: var(fg)` trên `background-color: var(bg)` trong Chromium (sai lệch tối đa `0.01` do làm tròn). Tập kiểm computed custom property gồm **36 token** distinct (hợp của các token foreground/background trong cặp contrast, token trong bảng mapping và token của 4 trạng thái). Trên 2 theme có **72** phép kiểm computed custom property: tất cả đều đọc được giá trị non-empty và mọi token kiểu màu khớp chính xác giá trị resolved trong evidence sau khi chuẩn hoá hex (kiểm cả trên tập mở rộng toàn bộ token màu trong script kiểm chéo còn xác nhận các giá trị game dark ở skin `soft` khớp `--game-action` `#5ad6ab` và `--game-focus-ring` `#5ad6ab`).

| Cặp màu (id) | Light | Dark | Ngưỡng | Kết quả |
| --- | ---: | ---: | ---: | --- |
| `text-text-on-bg` | 16.15 | 16.31 | 4.5 | PASS |
| `text-text-on-panel` | 17.50 | 15.28 | 4.5 | PASS |
| `text-muted-on-bg` | 6.15 | 8.46 | 4.5 | PASS |
| `text-muted-on-panel` | 6.67 | 7.92 | 4.5 | PASS |
| `text-accent-on-bg` | 5.06 | 12.61 | 4.5 | PASS |
| `text-accent-on-panel` | 5.48 | 11.81 | 4.5 | PASS |
| `text-accent-ink-on-bg` | 5.06 | 12.61 | 4.5 | PASS |
| `text-accent-ink-on-panel` | 5.48 | 11.81 | 4.5 | PASS |
| `text-on-accent-on-accent` | 5.48 | 12.14 | 4.5 | PASS |
| `text-on-danger-on-danger` | 5.66 | 10.08 | 4.5 | PASS |
| `border-line-strong-on-bg` | 3.84 | 4.30 | 3.0 | PASS |
| `border-line-strong-on-panel` | 4.17 | 4.03 | 3.0 | PASS |
| `border-line-on-panel` (hairline trang trí) | 1.25 | 1.26 | 1.1 | PASS (sàn hiển thị, không nhãn 3:1) |
| `focus-accent-on-panel` | 5.48 | 11.81 | 3.0 | PASS |
| `focus-accent-on-bg` | 5.06 | 12.61 | 3.0 | PASS |
| `focus-on-accent-on-accent` | 5.48 | 12.14 | 3.0 | PASS |
| `focus-game-focus-ring-on-game-bg` | 4.17 | 10.21 | 3.0 | PASS |
| `focus-game-focus-ring-on-game-surface` | 4.69 | 9.25 | 3.0 | PASS |
| `code-syn-kw-on-panel` | 7.10 | 8.16 | 4.5 | PASS |
| `code-syn-kw-on-editor-bg` | 7.10 | 8.83 | 4.5 | PASS |
| `code-syn-str-on-panel` | 5.48 | 10.56 | 4.5 | PASS |
| `code-syn-str-on-editor-bg` | 5.48 | 11.43 | 4.5 | PASS |
| `code-syn-num-on-panel` | 5.77 | 10.57 | 4.5 | PASS |
| `code-syn-num-on-editor-bg` | 5.77 | 11.43 | 4.5 | PASS |
| `code-syn-cmt-on-panel` | 6.58 | 5.97 | 4.5 | PASS |
| `code-syn-cmt-on-editor-bg` | 6.58 | 6.46 | 4.5 | PASS |
| `code-syn-fn-on-panel` | 6.70 | 8.08 | 4.5 | PASS |
| `code-syn-fn-on-editor-bg` | 6.70 | 8.75 | 4.5 | PASS |
| `code-syn-type-on-panel` | 5.47 | 9.94 | 4.5 | PASS |
| `code-syn-type-on-editor-bg` | 5.47 | 10.76 | 4.5 | PASS |

Lưu ý phạm vi tương phản:

- Viền nhận diện ô nhập thật là `--line-strong`: đo trên phần tử `input.cn-input` thật của gallery, tỉ lệ `borderTopColor` so với nền `backgroundColor` là **4.47** (light) và **4.32** (dark) — đạt `3.0` của SC 1.4.11. Hairline `--line` chỉ đạt 1.25/1.26 nên chỉ được ghi nhận theo sàn hiển thị 1.1 như convention của test tương phản hiện hữu, tuyệt đối không trình bày như viền control đạt 3:1.
- Ví dụ dùng sai (`wrong`) trong bảng `usageExamples` gồm cả kiểu dùng token hairline `--line` làm chữ trạng thái (tỉ lệ thực tế thấp hơn nhiều so với 4.5) — các ví dụ sai này được chứng minh sai bằng tính toán/CSS chứ không phải câu nhận xét.

### 4.1 Syntax token trên component highlight thật (`attachCodeEditorGutter`)

Test dựng `<textarea>` với code Python gồm comment, từ khoá `def`, chuỗi `"42"`, số `123`, hàm `tinh_tong` và kiểu `int`, gọi `attachCodeEditorGutter` từ module production để render `<span class="cn-hl-...">` thật, rồi lấy `getComputedStyle` foreground và nền opaque đầu tiên khi đi ngược cây DOM:

| Token màu | Nội dung span đo | Nền hiệu dụng sáng / tối | Tỉ lệ sáng | Tỉ lệ tối |
| --- | --- | --- | ---: | ---: |
| `--syn-kw` (`.cn-hl-kw`) | `def` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 7.10 | 8.83 |
| `--syn-str` (`.cn-hl-str`) | `"42"` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 5.48 | 11.43 |
| `--syn-num` (`.cn-hl-num`) | `123` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 5.77 | 11.43 |
| `--syn-cmt` (`.cn-hl-cmt`) | `# ghi chú kiểm thử` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 6.58 | 6.46 |
| `--syn-fn` (`.cn-hl-fn`) | `tinh_tong` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 6.70 | 8.75 |
| `--syn-type` (`.cn-hl-type`) | `int` | `rgb(255, 255, 255)` / `rgb(10, 13, 17)` | 5.47 | 10.76 |

Cả 6 nhãn syntax đều `>= 4.5:1` ở cả hai theme và khớp với cặp `code-*-on-editor-bg` tĩnh trong phạm vi sai số làm tròn `0.02`.

## 5. Chỉ báo focus Web thật và phát hiện focus token Android

### 5.1 Web focus bằng phím Tab thật (`:focus-visible`)

Trên `.cn-app` trong cả hai theme, test dùng bàn phím Playwright (`keyboard.press('Tab')`) di chuyển focus thật qua nút thường `.cn-button`, nút chính `.cn-button.primary` và ô nhập `.cn-input`. Cả 3 phần tử đều khớp `:focus-visible`, `outlineStyle` là `solid`, `outlineWidth` đo được `2px`. Quy tắc base `base.css` đặt `outline-offset: -2px` cho nhóm control nên vòng outline nằm sát **bên trong** fill của control (với nút primary, outline `--on-accent` nằm trên nền `--accent`, không nằm trên panel ngoài):

| Control | Theme | `outlineColor` | Contrast với fill liền kề | Ngưỡng 3:1 |
| --- | --- | --- | ---: | --- |
| `.cn-button` thường | light | `rgb(4, 120, 87)` (`--accent`) | 5.48 | PASS |
| `.cn-button.primary` | light | `rgb(255, 255, 255)` (`--on-accent`) | 5.48 (so với fill `--accent`) | PASS |
| `.cn-input` | light | `rgb(4, 120, 87)` (`--accent`) | 5.48 | PASS |
| `.cn-button` thường | dark | `rgb(110, 231, 183)` (`--accent`) | 11.81 | PASS |
| `.cn-button.primary` | dark | `rgb(4, 23, 15)` (`--on-accent`) | 12.14 (so với fill `--accent`) | PASS |
| `.cn-input` | dark | `rgb(110, 231, 183)` (`--accent`) | 11.81 | PASS |

Ghi chú kỹ thuật trung thực:

- Nếu so `outlineColor` của nút primary với panel ngoài thì tỉ lệ là 1.00 (light) và 1.03 (dark), vì do `outline-offset: -2px` vòng outline không nằm trên panel ngoài mà nằm trên fill nút accent; bề mặt liền kề thật của vòng outline là fill nút và đạt 5.48 / 12.14.
- Custom property CSS `--focus-ring` là một **chuỗi box-shadow** (`0 0 0 2px color-mix(in srgb, var(--accent) 32%, transparent)`), không phải màu phẳng và không phải vòng outline chính của `:focus-visible`. Chỉ báo bàn phím chính trên Web là `outline` màu `--accent` (hoặc `--on-accent` cho nút primary).

### 5.2 Phát hiện Android JSON: `--focus-ring` trong suốt `#00000000` (UX34-F05)

Báo cáo tách biệt với Web focus và **không** được gộp chung:

- Trong `infra/release/android-compose-tokens-v1.json`, giá trị `colors["--focus-ring"]` là **`#00000000`** ở **cả 4 tổ hợp**: `light-vi`, `light-en`, `dark-vi`, `dark-en`.
- Alpha của màu này là **0**; sau khi composite lên nền panel thì tỉ lệ tương phản so với panel light và panel dark đều là **1.00:1**, **không đạt** ngưỡng non-text `3.0:1`.
- Nguyên nhân gốc đã truy ra: bộ export đo token CSS bằng cách gán lên `background-color` của phần tử probe. Giá trị `--focus-ring` vốn là `box-shadow` chứa `color-mix(... transparent)` nên khi gán vào `background-color` trình duyệt trả `rgba(0, 0, 0, 0)`; bộ lọc của bộ export lại giữ lại giá trị `rgba(0,0,0,0)` vì chuỗi định nghĩa gốc có chứa chữ `transparent`, rồi serialize `rgba(0,0,0,0)` thành ARGB `#00000000`. Trong khi đó `apps/android/app/src/main/java/dev/codenavi/app/core/designsystem/ThemeTokens.kt` **không có hằng focus-ring** và `ColorScheme` cũng không có slot màu focus (`kotlinFocusRingConstantPresent: false`, `kotlinColorSchemeFocusSlotPresent: false`).
- Màu `--game-focus-ring` riêng của game trong cùng JSON Android là `#FF0A8460` (light, 4.17:1 trên game-bg) và `#FF5AD6AB` (dark, 10.21:1 trên game-bg) — cặp này đạt 3:1, nhưng đó là token game cụ thể, không phải token `--focus-ring` chung. Đề xuất tên hằng cho Compose được ghi ở dạng `proposed` (`DesignTokens.LIGHT_HEX_ACCENT / DARK_HEX_ACCENT` hoặc hằng focus độc lập có tương phản `>= 3:1`).
- Runtime Android/Compose, thiết bị vật lý và TalkBack: `NOT_RUN` (không chạy `adb`, không đụng emulator).

## 6. Hợp đồng component, trạng thái khai báo và tái hiện (Phase 28)

Bảng hợp đồng gồm **12 loại component** đúng với `SAMPLE_COMPONENTS` và các lời gọi `section()` trong `apps/web/src/features/design-system/sample-gallery.mjs`. Mỗi loại ghi rõ `props`, `events`, `pending`, `error`, `focusRecovery.ruleVi` và từng mục trạng thái kèm `action` descriptor (thao tác `op`, selector, tham số, `expected` marker cụ thể). Chữ ký hàm của các builder production trong `apps/web/src/core/ui/dom.mjs` (`button`, `select`, `showTable`, `toast`, `verdictBadge`, `skeleton`, `empty`) được test đối chiếu trực tiếp trên source.

- `declaredStateCount` = **39** — tính từ tổng số trạng thái trong các mảng khai báo `section(id, title, [...])` và được đối chiếu bằng nhau với tổng độ dài `section.dataset.states` đọc từ DOM đang chạy.
- `galleryCardCount` (số phần tử `.cn-ds-card` trong gallery DOM) = **41**, được lưu ở trường riêng và test có `assert.notEqual(declaredStateCount, galleryCardCount)`. Không bao giờ suy diễn độ phủ trạng thái từ số thẻ gallery.
- `liveAnnouncementPolicy` ghi quy tắc chung: trạng thái chờ chỉ hiển thị trực quan (`aria-busy`/`disabled` + text) và không ghi vào live region; chỉ trạng thái cuối được ghi đúng một lần vào live region `role="status" aria-live="polite" aria-atomic="true"`. Bản ghi `button.pending` và `button.focusRecovery` mô tả đúng hành vi production của `level-view.mjs` (xem mục 7); JSON canonical đã được sinh lại bằng CLI audit.

### 6.1 Kết quả tái hiện 39 trạng thái trên Chromium

Cả **39/39** mục trạng thái đều được thực thi action tái hiện trên Chromium và pass mọi marker DOM (`reproducedStateCount: 39`, không có key descriptor thừa trong bảng `expected` — `unusedReproductionDescriptorKeys: []`). Marker là kiểm tra DOM/computed-style sự kiện thật như `aria-selected`, `aria-pressed`, `aria-busy`, `disabled` (sau cả lần thử kích hoạt bằng JS/Enter trên control disabled và đếm `eventCount === 0`), `aria-invalid` kết hợp pseudo `:invalid`, `:focus-visible` kèm `outlineWidth >= 2`, pseudo `:active` giữ phím chuột, `:hover` kèm đổi `backgroundColor` sau khi transition ổn định, giá trị `value`/độ dài giá trị `160` ký tự, `textOverflow === 'ellipsis'`, bảng cuộn ngang thật (`scrollWidth > clientWidth`, `scrollLeftAfter > 0`), số lượng `.cn-skeleton-row` và tập nhãn verdict chính xác. Cụ thể phân theo chế độ ràng buộc:

| Chế độ ràng buộc (bindingMode) | Số trạng thái | Chi tiết |
| --- | ---: | --- |
| `production-gallery-action` | 3 | `dialog.default`: focus nút mở thật của gallery, nhấn `Enter` mở Dialog production (`openDialog`), nhấn `Escape` đóng. `toast.success` và `toast.error`: click nút trigger thật của gallery gọi `toast()` production, toast `.cn-toast.success` / `.cn-toast.error[role="alert"]` hiện ra thật và đóng bằng click `.cn-toast-close` thật |
| `real-dom-contract-renderer` | 36 | Dựng DOM bằng hàm production `dom.mjs` (`el`, `button`, `select`, `showTable`, `empty`, `skeleton`, `verdictBadge`) và đúng class CSS production; các trạng thái tương tác mà slot trong gallery là markup tĩnh được gắn handler hợp đồng tối thiểu ngay trong test (ví dụ toggle `aria-selected`/`is-current` cho tab/tree, kiểm `input.checkValidity()` cập nhật `aria-invalid`) và chạy thao tác người dùng thật của Playwright |

Giới hạn cần nói rõ về `tooltip`: `componentStatus` là `'gap-native-title-only'`. Repo hiện **không có component tooltip riêng** — gallery dùng `span.cn-ds-tooltip` với `title` native của trình duyệt và marker `data-gap="tooltip-component-absent"`. Test xác nhận điều này bằng `:hover` thật, `title` không rỗng và marker gap tồn tại, chứ không tuyên bố đã có widget tooltip.

## 7. Phục hồi focus và thông báo trạng thái cuối

### 7.1 Phục hồi focus sau thao tác — mục tiêu tài liệu so với đo lường

| Luồng | Loại DOM chạy | Mục tiêu focus theo hợp đồng/tài liệu | Mục tiêu đo được sau hoàn tất | Khớp? |
| --- | --- | --- | --- | --- |
| Dialog mở bằng `Enter` → đóng `Escape` | Production gallery (`openDialog` + helpers `overlay.mjs`) | Nút mở (`opener`) ban đầu | Đúng phần tử nút mở; `openerFocusEvents` = **1**; trong lúc mở focus ở trong dialog, `body.cn-modal-open` khoá cuộn và shell `.cn-app` bị `inert`; sau đóng khoá cuộn và `inert` được gỡ sạch | Có (`true`) |
| Lỗi nhập liệu field (không disable input) | DOM contract renderer dùng `dom.mjs` | `input.cn-input` | Focus giữ trên `input.cn-input`, `aria-invalid="true"` | Có (`true`) |
| Run mô phỏng gặp lỗi HTTP 503 | **Production `renderGameLevelView`** (`apps/web/src/features/game/level-view.mjs`) | Nút Run `button[data-action="game-run"]` | Đúng nút Run `button[data-action="game-run"]` sau khi hoàn tất (`activeIsRun: true`); trong lúc pending focus tạm ở `BODY` do native `disabled` | **Có** (`true`) |
| Retry Run thành công | **Production `renderGameLevelView`** | Nút Run `button[data-action="game-run"]` | Đúng nút Run, retry bắt đầu **không** cần test gọi `.focus()` tường minh | **Có** (`true`) |

Hành vi focus thật trên production `level-view.mjs` sau khi sửa (đo lại bằng Chromium):

1. Trước khi nhấn `Enter` lần đầu, focus nằm trên nút Run.
2. Ngay khi bắt đầu chạy, `setControlsDisabled(true)` vẫn đặt `disabled = true` native (khóa double-submit theo TC-28) và thêm `aria-busy="true"` trên nút Run/Submit; Chromium tạm đưa `document.activeElement` về `document.body` (`activeTagDuringPending` = `BODY`) trong khi text chờ hiển thị ở `.cn-game-status` (không phải live region).
3. Sau khi kết quả lỗi 503 về (`setRawStatus` đặt text `"Không thể hoàn tất thao tác."`, class `cn-game-status is-crash`) hoặc retry thành công (`"Hệ thống trụ vững."`, class `is-ok`), `finally` gọi `setControlsDisabled(false)`: nút được bật lại, `aria-busy` được gỡ, và nếu focus đang ở `body`/`documentElement` (người dùng chưa chủ động chuyển focus nơi khác) thì `level-view.mjs` gọi `focus({ preventScroll: true })` trên đúng nút Run/Submit đã kích hoạt. Đo được `activeElement` sau lỗi 503 và sau retry thành công đều là `button[data-action="game-run"]`.
4. Lượt retry trong test chạy **không** gọi `.focus()` tường minh: focus đã tự khôi phục sau lỗi nên `Enter` kích hoạt Run ngay. Nếu người dùng đã chuyển focus sang control khác trong lúc chờ, code không cướp focus.
5. Nhấn `Enter` hai lần / click lập trình thêm khi pending vẫn chỉ tạo **1** `POST /runs` (native `disabled` + chặn tái nhập `submit()` khi đã có `activeController` + khóa idempotency). Trong lúc pending, `aria-busy` đo được là `"true"`; sau hoàn tất là `null`.

### 7.2 Thông báo trạng thái qua `MutationObserver`

Observer dùng đúng cấu hình `{ characterData: true, childList: true, subtree: true }` trên node live region. Kết quả đo lưu đủ số batch (callback), số `MutationRecord` trong từng batch và số lần text cuối xuất hiện:

| Ngữ cảnh | Loại DOM | Trong pending | Chuyển `pending → error` (503) | Chuyển `pending → success` | Kết luận bằng máy |
| --- | --- | --- | --- | --- | --- |
| `level-view.mjs` production, live region `.cn-game-status-live[role="status"][aria-live="polite"][aria-atomic="true"]` (`.cn-sr-only`) tách khỏi text trực quan `.cn-game-status` (không `role`/`aria-live`) | Production component | **`0` mutation** vào live region; text `"Đang chạy mô phỏng…"` chỉ nằm ở `.cn-game-status` trực quan (visible) cùng `disabled` + `aria-busy="true"` trên nút Run | Thêm đúng **`1` batch / `1` record** (`childList`), text `"Không thể hoàn tất thao tác."` xuất hiện **1 lần** | Thêm đúng **`1` batch / `1` record** (`childList`), text `"Hệ thống trụ vững."` xuất hiện **1 lần** | Khớp hợp đồng "không ghi live region khi pending, chỉ thông báo trạng thái cuối đúng 1 lần"; trạng thái chờ vẫn đọc được trực quan và có `aria-busy`/`disabled` |
| `strictContractRenderer` | Harness-bound DOM dùng hàm và copy contract thật từ `feedback-states.mjs` (`verdictState`, `rowText`, `classifyOperationFailure`), label trực quan trạng thái chờ đặt `aria-live="off"` tách riêng khỏi live region | **`0` live mutation** trong cả pha chờ thành công lẫn pha chờ lỗi | **`1` batch / `1` record**, text khớp `classifyOperationFailure` | **`1` batch / `1` record**, text khớp `rowText(verdictState(...))` | Giữ lại làm đối chứng harness-bound độc lập với renderer production; production `level-view.mjs` nay cũng đạt cùng hợp đồng nghiêm ngặt |

Trình đọc màn hình thật chưa chạy (`NVDA`, `VoiceOver`, `TalkBack` = `NOT_RUN`), nên số batch trên là bằng chứng DOM/MutationObserver cho việc không ghi trạng thái chờ vào live region và chỉ ghi trạng thái cuối một lần, không phải bằng chứng phát giọng nói thực tế của screen reader. Việc tái hiện trên trình đọc màn hình phần cứng vẫn là phần chưa đo.

## 8. Ví dụ dùng đúng / dùng sai và bàn giao theo chủ sở hữu

- Bảng `usageExamples` có **23 ví dụ đúng/sai** bao phủ **19/19 nhóm inventory** (`usageGroupCoverage.allGroupsCovered: true`, `missingGroups: []`), trải rộng đủ 3 lớp (`primitive`, `semantic`, `component-variant`) và các nhóm `status`, `border`, `syntax`, `accent-action`, `core-semantic-palette`, `focus`, `skin-alias`, `dataviz-palette`, v.v.
- Mỗi ví dụ `right` được kiểm chứng tồn tại đúng `property: var(--token)` trong rule CSS của selector tương ứng (`right.verifiedAgainstCss === true` cho 23/23). Mỗi ví dụ `wrong` được chứng minh sai bằng một trong các tiêu chí đo được (`wrong.verifiedAsWrong === true` cho 23/23): tương phản thấp hơn sàn 4.5/3.0, literal hex trùng token sáng hoặc hardcode kích thước/phông bỏ qua token scale, gọi thẳng token `primitive` làm màu ngữ nghĩa, hardcode lặp lại chính bản ghi literal thật trong inventory, hoặc dùng màu trong suốt `#00000000` cho vòng focus.
- Test có phép thử không tầm thường (non-vacuous): thay `color: var(--danger-ink)` trong input CSS đầu vào thành token accent khác thì bộ kiểm `right` và `stateMappings` lập tức trả `verifiedAgainstCss: false` — chứng minh verifier thực sự đọc CSS chứ không hardcode kết quả `true`.
- Bàn giao bao gồm JSON canonical (`infra/release/design-tokens-phase27-evidence-v1.json`) với giá trị light/dark, scope selector, owner từng lớp/từng nhóm, nơi dùng (`consumers`) và các ca kiểm thử trình duyệt (cũng nằm trong `design-tokens-components-tc27-28.test.mjs`).

## 9. Trạng thái checklist đề xuất và các ranh giới `PENDING_HUMAN` / `NOT_RUN`

Không sửa trực tiếp file checklist Phase 27/28 trong working tree. Nội dung đề xuất thay đổi được trình bày qua cơ chế proposals JSON riêng của phiên (file gitignored do điều phối viên áp dụng), với đề xuất như sau:

| Phase | Index trong các dòng `- [ ]` (theo thứ tự) | Action đề xuất | Lý do / phạm vi |
| --- | ---: | --- | --- |
| 27 (tokens) | 0 — kiểm kê trùng lặp, 3 lớp, 4 trạng thái | `tick` | 203 token chia 55/59/89, giải chuỗi 0 sót `var()`, inventory 17/22 nhóm màu trùng và 10 nhóm kích thước trùng, 4 trạng thái khớp selector CSS và đạt 4.5 |
| 27 (tokens) | 1 — ánh xạ CSS/AntD/Compose và tương phản | `tick` (kèm scope note Android) | 25 key AntD thật từ adapter; 12 Compose existing khớp hex + slot, phần còn lại `proposed`; 30 cặp Web pass light/dark; focus Tab Web 5.48–12.14. Note nêu rõ Android JSON `--focus-ring` là `#00000000` (1.00:1, không đạt 3:1) và Compose runtime `NOT_RUN` |
| 27 (tokens) | 2 — chủ sở hữu, dùng đúng/sai, bảng cặp màu, minh họa đã duyệt | **`open`** | Phần máy đã chứng minh (owner, 23 ví dụ đúng/sai trên 19 nhóm, 30 cặp màu kiểm máy), nhưng điều kiện "minh họa đã duyệt" cần con người phê duyệt: **`PENDING_HUMAN`** và lượt duyệt của con người chưa chạy **`NOT_RUN`** |
| 27 (tokens) | 3 — bàn giao bằng chứng token | `tick` (kèm scope note) | Đã bàn giao tài liệu này, JSON canonical từ cây sạch, module domain, CLI audit và test Chromium; scope note ghi rõ phê duyệt con người cứng của index 2 vẫn `PENDING_HUMAN` |
| 28 (components) | 0 — thao tác tái hiện từng trạng thái, không suy diễn từ số thẻ | `tick` (kèm scope note) | 39 trạng thái khai báo có action và tái hiện 39/39 trên Chromium; `declaredStateCount` = 39 từ mảng khai báo, `galleryCardCount` = 41 lưu riêng và assert khác nhau. Note ghi rõ 3/36 phân loại binding và gap `tooltip` native |
| 28 (components) | 1 — ghi props/events/pending/error/focus và chỉ báo cuối 1 lần | **`tick` (kèm scope note)** | Đã ghi đủ props/events/pending/error/focusRecovery cho 12/12 loại (thêm `liveAnnouncementPolicy`, cập nhật `button.pending` + `button.focusRecovery` đúng hành vi production) và đo lại trên Chromium: production `level-view.mjs` có **0** mutation live region khi pending, **1** batch / **1** record cho mỗi trạng thái cuối (lỗi 503 và retry thành công), 1 request khi double Enter/click thêm, focus tự khôi phục về nút Run sau lỗi 503 và sau retry thành công, Dialog Escape trả focus về opener (1 lần), field lỗi giữ focus trên input. Screen reader phần cứng `NVDA`/`VoiceOver`/`TalkBack` vẫn **`NOT_RUN`**; bằng chứng là DOM/MutationObserver, không phải giọng đọc thực tế |

Danh sách đầy đủ các ranh giới chưa đo:

- **Duyệt minh họa của owner / con người cho Phase 27 index 2**: `PENDING_HUMAN`; lượt thực hiện human approval: `NOT_RUN`.
- **Trình đọc màn hình** (NVDA trên Windows, VoiceOver, TalkBack trên Android): `NOT_RUN` — chưa có bằng chứng phát thông báo giọng nói từ screen reader thật; bằng chứng hiện có chỉ là cây DOM và `MutationObserver` trên Chromium.
- **Android/Compose runtime, thiết bị vật lý, emulator và TalkBack trên thiết bị thật**: `NOT_RUN` — không chạy `adb`, không tương tác emulator.
- **Mount widget AntD React runtime**: `NOT_RUN` trong suite này — ánh xạ key AntD được kiểm tĩnh từ `theme-provider.tsx`, còn bằng chứng Chromium đo CSS và component DOM production của Web.

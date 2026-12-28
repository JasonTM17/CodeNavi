# Bàn giao thiết kế Phase 33 — vòng đởi màn, chủ dọn tài nguyên và bản đồ U16–U17

Tài liệu này tổng hợp mô hình vòng đởi, chủ dọn tài nguyên, số đo thật trên Chromium và bản đồ tệp U16–U17. Số liệu trong tài liệu được sinh trực tiếp từ `infra/release/design-handoff-33-evidence-v1.json` và `infra/release/u16-u17-file-map-v1.json` — hai tệp canonical LF JSON tất định (hai lần chạy độc lập cho kết quả byte-identical), đo trên cây sạch `git archive HEAD` tại commit `${headCommitFull}`.

## 1. Phạm vi và cách đo

- Môi trường trình duyệt: Chromium (Playwright), phiên bản 159.0.8154.113, headless.
- Origin ảo: `http://lifecycle33.test` chặn hoàn toàn qua Playwright `context.route('**/*')`; module vòng đởi được phục vụ trực tiếp từ tệp clean-blob `apps/web/src/domain/screen-lifecycle.mjs`. Số socket server listen tạo ra: **0** (không mở cổng TCP nào, tuyệt đối không dùng cổng 8888). Số request bị chặn ra ngoài origin ảo: **0**.
- Ba lớp đo song song:
  - CDP DOMDebugger.getEventListeners on window, document and mount root element.
  - addInitScript setTimeout/clearTimeout and setInterval/clearInterval active-handle Sets.
  - addInitScript ResizeObserver/MutationObserver/PerformanceObserver live-instance Sets and disconnect tracking.
- Kết quả tổng hợp các bất biến trong audit: `checksPassed = true`.
- Module vòng đởi mới: `apps/web/src/domain/screen-lifecycle.mjs` (đặt flat trong `apps/web/src/domain/` để không mở thư mục con mới và giữ nguyên layout kiểm thử). Module không import gì, tuân thủ ranh giới domain thuần ADR 0009.

## 2. Sơ đồ vòng đởi và chủ dọn tài nguyên (mục 1)

### 2.1 Sơ đồ trạng thái vòng đởi

```mermaid
flowchart LR
    U[unmounted] -->|mount| M[mounted]
    M -->|render| R[rendered]
    R -->|render lai, don renderCleanup cu| R
    M -->|attachListeners hop le trong mounted/rendered| L[gan listener, timer, polling, observer, editor, widget]
    L --> R
    M -->|dispose route-leave| D[disposed]
    R -->|dispose route-leave| D
    D -->|dispose lai| D
    M -->|switchAccount: _cleanupResources + accountSwitched hook + bump epoch| M
    R -->|switchAccount: _cleanupResources + accountSwitched hook + bump epoch| M
    X[unmounted goi attachListeners] -. LifecyclePhaseError .-> D
```

Dòng đởi bị từ chối cần chú thích rõ: gọi `attachListeners` khi đang `unmounted` hoặc `disposed` ném `LifecyclePhaseError` ngay lập tức (không lắng lẽ bỏ qua, không gắn listener mồ côi). `dispose` idempotent: lần hai trả `alreadyDisposed: true` và không gọi disposer lần nữa. Instance đã `disposed` không mount lại — màn mới dùng instance mới (`unmounted` sạch).

### 2.2 Chủ dọn tài nguyên theo loại tài nguyên

Chủ dọn tài nguyên duy nhất là ScreenLifecycleController của màn: dispose() khi rồi route, switchAccount() (cùng _cleanupResources + accountSwitched hook) khi đổi tài khoản.

| Loại tài nguyên (`kind`) | Ví dụ trong màn | Chủ tạo / đăng ký | Chủ dọn khi rồi route (`dispose`) | Chủ dọn khi đổi tài khoản (`switchAccount`) |
|---|---|---|---|---|
| route | Mount root DOM, route-scoped cleanup, tham số route của màn hiện tại | ScreenLifecycleController (route resource đăng ký đầu tiên khi mount, hủy cuối cùng theo LIFO) | dispose("route-leave") → route disposer dọn sạch children của mount root | switchAccount(next) → _cleanupResources chạy route disposer và render lại khung mới cho tài khoản mới |
| listener | window keydown, document visibilitychange, mountRoot focusin, click trên nút Run | ScreenLifecycleController (chỉ nhận đăng ký qua attachListeners/api.on ở pha active) | dispose() → gọi removeEventListener với đúng (type, handler, options) cho từng entry | switchAccount() → gỡ toàn bộ listener của account A trước khi attach listener của account B |
| timer | setTimeout autosave/tick một lần (60s trong harness) | ScreenLifecycleController (api.timer / setTimer) | dispose() → clearTimeout từng handle; timer tự gỡ khỏi registry nếu đã chạy | switchAccount() → clearTimeout mọi timer của account A, timer mới chỉ tạo sau khi render account B |
| polling | setInterval poll + fetch AbortController (1000ms trong navigation test) | ScreenLifecycleController (api.polling / startPolling) | dispose() → clearInterval + AbortController.abort() + chặn tick theo epoch; poll request delta sau dispose = 0 | switchAccount() → clearInterval + abort interval account A và bump epoch chống kết quả poll cũ |
| editor | textarea DraftEditor handle (gỡ input listener, release editor state) | ScreenLifecycleController giữ handle editor; handle editor tự dọn listener nội bộ trong dispose() | dispose() → gọi editor.dispose() đúng 1 lần (idempotent registry) | switchAccount() → gọi editor.dispose() của A trước khi tạo editor mới cho B, không flush nháp A sang B |
| widget | CounterWidget handle (gỡ click listener nội bộ trên nút) | ScreenLifecycleController giữ widget handle; widget tự hủy phần tử/listener của nó | dispose() → gọi widget.dispose() đúng 1 lần | switchAccount() → gọi widget.dispose() của A rồi mới dựng widget cho account B |
| observer | ResizeObserver trên panel, MutationObserver trên status banner | ScreenLifecycleController (createObserver / api.observer đăng ký .disconnect()) | dispose() → observer.disconnect() trước khi DOM root bị dọn nhờ thứ tự LIFO | switchAccount() → observer.disconnect() toàn bộ observer của A trước khi quan sát DOM của B |

Thứ tự hủy theo LIFO (ngược thứ tự đăng ký): observer, widget, editor, polling, timer, listener được hủy trước; route root cleanup (dọn DOM mount root) chạy sau cùng để mọi observer/editor nhận được ngữ cảnh hợp lệ khi dọn.

### 2.3 Cơ chế bảo vệ bất biến trong mã nguồn

- mount: unmounted -> mounted; tạo AbortController phiên mới và đăng ký route cleanup (LIFO hủy cuối).
- render: mounted/rendered -> rendered; gọi viewBuilder dựng DOM, dọn renderCleanup trước nếu render lại.
- attachListeners: chỉ chạy trong pha mounted/rendered; pha unmounted hoặc disposed ném LifecyclePhaseError.
- dispose: mounted/rendered/unmounted -> disposed (idempotent), abort signal, chạy cleanup LIFO 1 lần cho mỗi tài nguyên.
- switchAccount: dọn cùng engine _cleanupResources, chạy accountSwitched hooks, bump epoch và tạo AbortController mới cho tài khoản mới.
- runAsync: so khớp epoch + accountId + AbortSignal trước khi commit kết quả; bỏ phản hồi muộn của tài khoản cũ.

## 3. Số đo thật trên Chromium (mục 0, mục 2, TC-33 mở rộng)

### 3.1 Listener đo bằng CDP `DOMDebugger.getEventListeners` sau 50 lần mount → rồi màn

50 chu kỳ trải đều trên 5 tên route mô phỏng (workspace, game, studio, catalog, contest, mỗi màn **10** chu kỳ). Mỗi lần mount gắn thật: 1 listener `keydown` trên `window`, 1 listener `visibilitychange` trên `document`, 1 listener `focusin` trên mount root, 1 listener click trên nút Run (trên nút con), cộng listener click/input bên trong widget/editor handle.

| Đối tượng đo CDP | Baseline trước mount (listener) | Delta khi đang mounted (min … max trên 50 lượt) | Delta sau mỗi lần dispose (min … max trên 50 lượt) | Listener sau chu kỳ cuối + chờ thêm 2,2 giây | Delta ròng sau 50 điều hướng |
|---|---:|---:|---:|---:|---:|
| `window` | 0 | +1 … +1 | 0 … 0 | 0 (bằng baseline 0) | **0** |
| `document` | 0 | +1 … +1 | 0 … 0 | 0 (bằng baseline 0) | **0** |
| Mount root (`#mount-root`) | 0 | +1 … +1 | 0 … 0 | 0 (bằng baseline 0) | **0** |

- Số tài nguyên sống trong registry sau dispose cuối: **0** (`resourceCounts().total = 0` ở cả 50 chu kỳ; mỗi màn mount đều có đúng 11 entry thuộc 7 loại — route 1, listener 4, timer 1, polling 1, editor 1, widget 1, observer 2 — và khớp kỳ vọng: **true**).
- Dispose hai lần liên tiếp ở mỗi chu kỳ đều idempotent và không phát sinh lỗi dọn (`errors.length = 0`): **true**.

### 3.2 Timer, interval, observer và polling

| Chỉ số đo bằng wrapper `addInitScript` (Set instance sống, trừ khi `clear*` / `.disconnect()` / fire) | Giá trị đo |
|---|---:|
| `activeTimeouts` sau 50 lần dispose | 0 |
| `activeIntervals` sau 50 lần dispose | 0 |
| Số `ResizeObserver` tạo mới trong đúng 50 lần mount | 50 |
| Delta `ResizeObserver` còn sống sau 50 lần dispose so baseline | 0 |
| Số `MutationObserver` tạo mới trong đúng 50 lần mount | 50 |
| Delta `MutationObserver` còn sống sau 50 lần dispose so baseline | 0 |
| Delta `PerformanceObserver` còn sống so baseline (hook đã bọc cả constructor này) | 0 |
| Số `activeIntervals` khi polling 40 ms đang mount | 1 |
| Poll request trong cửa sổ phẳng sau dispose (sau drain 100 ms, đo trong 250 ms > 6 lần chu kỳ poll 40 ms) | **0** request mới, **0** lần cập nhật state |
| Poll request trong cửa sổ 2200 ms (> 2 lần interval poll 1000 ms của navigation test) sau drain 100 ms | **0** request mới |

Ghi chú phép đo polling: fetch có thể đã dispatch trước microsecond lệnh `dispose()` tới route handler trên Node sau khoảng vài ms do đi qua kênh CDP. Vì vậy sau dispose ta chờ drain 100 ms rồi mới đo cửa sổ phẳng dài hơn 2 lần interval; trong toàn bộ cửa sổ phẳng đó số request mới và số lần cập nhật DOM/state đều bằng **0**.

### 3.3 Chuyển tài khoản A → B với phản hồi A về muộn

Chạy trên một trang mới với `account-A` rồi đổi sang `account-B` qua `controller.switchAccount('account-B')`:

| Chỉ số đo thật | Kết quả |
|---|---|
| Epoch trước / sau `switchAccount` | 1 → 2 |
| Số resource bị dọn ngay khi switch / còn lại trong registry sau switch | 3 / 0 (sau đó mới render B) |
| AbortSignal của tác vụ async account A bị `abort()` | **true** |
| Async của account B commit thành công trước | true (banner = `B-payload`) |
| Kết quả muộn của A resolve sau khi B đã mount | commit = **false**, lý do = `stale-epoch` |
| Nội dung banner DOM sau khi A resolve muộn | **`B-payload`** (giữ nguyên của B, không bị `A-late-payload` ghi đè) |
| State `lastPayload` sau khi A resolve muộn | **`B-payload`** |
| Bộ đếm kết quả cũ bị chặn (`staleResultsIgnored`) tăng thêm | 1 |
| Delta listener `window` đo bằng CDP khi B đang mount so baseline | **+1** (không phải +2 — listener A đã được gỡ sạch trước khi B gắn) |
| Sau `dispose()` của B: resource còn lại / delta listener CDP `window` | 0 / 0 |

### 3.4 Bàn phím thật `page.keyboard.press` và click nút Run sau nhiều lần re-mount

| Phép thử trên Chromium thật | Số đo |
|---|---|
| Số chu kỳ mount → dispose trước lượt mount cuối | 10 |
| Delta listener CDP khi lượt cuối đang mount (window / document / mount root so baseline) | +1 / +1 / +1 |
| Số lần gõ phím thật `k` qua `page.keyboard.press` | 6 |
| Delta số lần handler keydown chạy ở từng lần bấm riêng lẻ | [1,1,1,1,1,1] (mỗi lần bấm đúng 1 lần gọi handler, không double-handler) |
| Số đếm hiển thị trên nút sau 6 lần bấm phím | **6** |
| Số lần gõ vào editor (`input` listener sống đúng 1 handler) | input event tăng đúng kỳ vọng: **true** |
| Số lần click nút Run (`page.click`) / số request `POST` mô phỏng tới route mock | 1 click → **1 request** |
| Số lần Run handler được gọi | **1** |
| Sau dispose cuối: resource còn lại / delta listener CDP window | 0 / 0 |

## 4. Tách mount, render, attachListeners, dispose và chuyển CSS từng nhóm (mục 3)

### 4.1 Tách ranh giới vòng đởi

- Bốn hàm và bốn phương thức công khai tách rồi: `mount` chỉ chạy ở `unmounted`, `render` chỉ chạy ở `mounted`/`rendered`, `attachListeners` chỉ chạy ở `mounted`/`rendered` (mọi tài nguyên con đều bị chặn đăng ký ngoài pha active nhờ `_assertActive`), `dispose` idempotent và dọn toàn bộ 7 loại tài nguyên.
- Các test pure Node kiểm thử trực tiếp cả trường hợp gọi `attachListeners` ở `unmounted` và `disposed` (ném `LifecyclePhaseError`), `dispose` hai lần chỉ gọi disposer một lần, instance sau `dispose` không mount lại còn instance mới mount sạch.

### 4.2 So độ ưu tiên selector và computed style trước/sau khi chia CSS thành nhóm

Phạm vi trung thực: **Harness CSS groups only; production CSS files in apps/web/src/styles are untouched.** Tức là ta mô hình hóa việc chuyển nguyên khối rule từ một stylesheet gộp (`BEFORE_CSS`) sang 4 nhóm (`layout`, `controls`, `editor`, `feedback`) đặt vào các thẻ `<style>` riêng theo đúng thứ tự group khai báo, không viết lại selector và không đảo thứ tự cascade.

- Parser CSS thuần JS (`parseCssRuleBlocks`) bóc được **14** block rule, tổng **14** selector. Danh sách `{selector, specificity, body}` sau khi trải phẳng các nhóm giữ nguyên y hệt danh sách trước khi chia: **true**.
- Bộ tính specificity thuần JS (`computeSpecificity`) theo đúng tuple `(a, b, c)` (id, class/attribute/pseudo-class, type/pseudo-element, hỗ trợ `:where` = 0, `:is`/`:not` lấy max nhánh): mismatch trước/sau = **0**, toàn bộ tuple bằng nhau: **true**.
- Đo thật `getComputedStyle` trên hai trang Chromium độc lập (một trang nạp CSS gộp, một trang nạp các nhóm `<style>`) trên 6 phần tử mẫu với các thuộc tính `color`, `fontSize`, `display`, `padding`: deep-equal toàn bộ = **true**, số phần tử lệch = **0**.

| Nhóm CSS | Selector | Specificity trước (a,b,c) | Specificity sau (a,b,c) | Bằng nhau |
|---|---|---|---|---|
| layout | `.lc-panel` | (0, 1, 0) | (0, 1, 0) | Đúng |
| layout | `.lc-panel .lc-status` | (0, 2, 0) | (0, 2, 0) | Đúng |
| layout | `.lc-stage` | (0, 1, 0) | (0, 1, 0) | Đúng |
| controls | `.lc-btn` | (0, 1, 0) | (0, 1, 0) | Đúng |
| controls | `.lc-btn:hover` | (0, 2, 0) | (0, 2, 0) | Đúng |
| controls | `.lc-btn:focus-visible` | (0, 2, 0) | (0, 2, 0) | Đúng |
| controls | `#mount-root .lc-panel .lc-btn.lc-btn-secondary` | (1, 3, 0) | (1, 3, 0) | Đúng |
| controls | `.lc-btn:disabled` | (0, 2, 0) | (0, 2, 0) | Đúng |
| editor | `.lc-editor-input` | (0, 1, 0) | (0, 1, 0) | Đúng |
| editor | `.lc-panel[data-variant="compact"] .lc-editor-input` | (0, 3, 0) | (0, 3, 0) | Đúng |
| editor | `.lc-badge::before` | (0, 1, 1) | (0, 1, 1) | Đúng |
| feedback | `.lc-panel[data-state="ready"]` | (0, 2, 0) | (0, 2, 0) | Đúng |
| feedback | `:where(#mount-root) .lc-badge` | (0, 1, 0) | (0, 1, 0) | Đúng |
| feedback | `[data-tone="ok"].lc-status` | (0, 2, 0) | (0, 2, 0) | Đúng |

Computed style tiêu biểu trước = sau trên phần tử `#probe-panel` (có rule đè `[data-state="ready"]` và cascade giữa các nhóm):

| Thuộc tính | Trước (`BEFORE_CSS` gộp) | Sau (4 nhóm `<style>` tách) |
|---|---|---|
| `color` | rgb(20, 83, 45) | rgb(20, 83, 45) |
| `display` | flex | flex |
| `fontSize` | 14px | 14px |
| `padding` | 12px 16px | 12px 16px |

## 5. Danh mục thành phần: token, trạng thái, test và hướng dẫn sử dụng (mục 2)

Audit xác minh đủ 4 trường không rỗng cho cả **8** thành phần của registry/harness (`valid = true`). Phạm vi áp dụng của danh mục này là các thành phần trong controller vòng đởi và widget harness mới; chưa phải kiểm kê token trên toàn bộ mọi component production đã có trong repo.

| Thành phần | Token | Trạng thái | Test | Hướng dẫn sử dụng |
|---|---|---|---|---|
| LifecycleScreenController | screen-lifecycle state token `data-screen`, `data-account-id`, phases unmounted/mounted/rendered/disposed | unmounted / mounted / rendered / disposed / accountSwitched | `tests/infra/design-handoff-33.test.mjs` | Tạo `new ScreenLifecycleController({ screenName, accountId, root })`, gọi tuần tự `mount()`, `render(fn)`, `attachListeners(fn)`; khi rồi màn gọi `dispose()`, khi đổi tài khoản gọi `switchAccount(nextAccountId)`. |
| LifecyclePanel | `lc-panel` / `--cn-space-*` / `data-variant` / `data-state` | default / ready (`data-state="ready"`) / compact (`data-variant="compact"`) | `tests/infra/design-handoff-33.test.mjs` | Render section `.lc-panel` trong `render()`, quan sát kích thước qua `api.observer("ResizeObserver", cb)`; observer tự `.disconnect()` khi dispose. |
| CounterWidget | `lc-btn` / `data-role="counter"` | idle (count = 0) / active (count > 0) / hover/focus CSS states | `tests/infra/design-handoff-33.test.mjs` | Nút đếm đăng ký handle qua `api.widget({ element, dispose })` và listener click qua disposer của widget; `dispose()` gỡ listener đúng một lần. |
| WindowShortcutKeydown | `keydown` key `"k"` trên `window` | attached (mounted/rendered) / removed (disposed hoặc sau switchAccount) | `tests/infra/design-handoff-33.test.mjs` | Chỉ gắn `api.on(window, "keydown", handler)` bên trong `attachListeners(fn)`; controller tự `removeEventListener` khi dọn tài nguyên. |
| DraftEditor | `lc-editor-input` / `data-role="editor"` | editing (input event) / disposed (listener gỡ bỏ) | `tests/infra/design-handoff-33.test.mjs` | Gắn `<textarea class="lc-editor-input">` trong `render()` và bọc handle có `dispose()` bằng `api.editor(...)` để gỡ `input` listener khi dọn. |
| PollLoop | `polling` resource + `AbortSignal` + interval handle | polling (mounted/rendered) / aborted/cleared (dispose hoặc switchAccount) | `tests/infra/design-handoff-33.test.mjs` | Gọi `api.polling({ intervalMs, immediate, task })` với `task(signal)` truyền `signal` vào `fetch`; `dispose()` tự `clearInterval` và `abort()`. |
| AutoSaveTimer | `timer` resource (setTimeout id) | scheduled / fired-once / cleared-on-dispose | `tests/infra/design-handoff-33.test.mjs` | Đăng ký `api.timer(cb, delayMs)` thay vì `setTimeout` trần; timer tự gỡ khỏi registry sau khi chạy hoặc bị `clearTimeout` khi dispose. |
| RunSubmitButton | `lc-btn lc-btn-secondary` / `data-role="run"` | ready / requested (đúng 1 request mỗi click) / disposed | `tests/infra/design-handoff-33.test.mjs` | Gắn click listener qua `api.on(runButton, "click", handler)` sau nhiều lần mount/dispose vẫn chỉ 1 handler sống nên 1 click phát đúng 1 request. |

## 6. Bản đồ tệp U16–U17 (mục 4)

Bản đồ đầy đủ nằm tại `infra/release/u16-u17-file-map-v1.json`, được sinh từ quét thật các tệp tracked HEAD trong cây sạch (đọc `export` và câu `import` thực tế, không đọc thư mục kế hoạch). Tóm tắt: **7** nhóm U16/U17, **49** tệp tracked HEAD duy nhất (**55** lượt gán tệp-nhóm do một số tệp thuộc nhiều nhóm, ví dụ `state.mjs` thuộc cả U16.A lẫn U17.A), **6** module mới đề xuất trong U16.B chưa tồn tại ở HEAD (đánh dấu riêng `proposed-not-in-head`, `existsInRoot = false`).

Cách bản đồ bảo chứng dữ liệu:

- `publicExports`: bóc từ câu `export` thật của từng tệp (đã đối chiếu chéo với namespace thật trả về bởi `import()` của Node trên 9 module domain thuần — lệch **0** tệp). Với CSS, `publicSelectors` liệt kê selector thật (facade chỉ chứa `@import` có `publicSelectors` rỗng và `imports` chứa đầy đủ cạnh `@import` đã resolve).
- `imports` / `internalDependencies` / `importedBy`: cạnh import tĩnh, side-effect, re-export, dynamic `import()` và `@import` CSS được resolve sang đường dẫn tệp thật tồn tại trên đĩa (bare specifier giữ ở `imports` với `resolvedPath = null` và được gom vào `externalSpecifiers` của nhóm).
- `regressionTests`: hợp của các tệp trong `tests/` tham chiếu trực tiếp tên file (`directTestReferences`) và các suite liên quan của nhóm (`curatedSuites` lấy từ yêu cầu U16.3/U17 và các test bàn giao liên quan). Mọi đường dẫn trong `regressionTests` đều được kiểm chứng `existsSync` thật trên cây (tổng cộng trong từng nhóm đều > 0).
- `workspace-view.mjs` hiện có sửa đổi chưa commit của session khác ở working tree `D:/CodeNavi` (cùng `preflight.mjs`, `rag.mjs`, `verdict.mjs`...): bản đồ và mọi con số export/import ở đây được sinh từ blob sạch của `HEAD` trong `git archive HEAD`, không phải bản dirty trong working tree.

### 6.1 Tóm tắt theo nhóm

| Nhóm | Đợt | Số tệp tracked | Số export API công khai (hợp) | Số dependency nội bộ (hợp) | Số regression test | Module đề xuất mới | Số bước rollback |
|---|---|---:|---:|---:|---:|---:|---:|
| `u16-a-router-lifecycle` | U16.A | 8 | 51 | 26 | 30 | 0 | 3 |
| `u16-b-workspace-game` | U16.B | 8 | 29 | 24 | 22 | 6 | 4 |
| `u16-c-studio-shared` | U16.C | 8 | 18 | 23 | 13 | 0 | 3 |
| `u16-d-catalog-authoring-contest` | U16.D | 6 | 7 | 18 | 12 | 0 | 3 |
| `u16-e-css-build` | U16.E | 9 | 0 | 24 | 10 | 0 | 3 |
| `u17-a-value-display` | U17.A | 9 | 124 | 21 | 26 | 0 | 2 |
| `u17-b-shared-algorithms` | U17.B | 7 | 51 | 17 | 18 | 0 | 3 |

### 6.2 Chi tiết từng nhóm: API công khai, phụ thuộc, hồi quy và hoàn nguyên

#### U16.A — Khóa hành vi hiện tại, router, core HTTP/state và vòng đởi chung (`u16-a-router-lifecycle`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Giữ tên module mà router và bản dựng đang nhập; nối mount/render/attachListeners/dispose vào phiên hiển thị router.
- Bridge Ant Design unmount đúng một lần qua handle dispose, không tạo React root lần hai trên cùng container.

Tệp tracked hiện có (8 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/main.mjs` — entrypoint phụ thuộc hiệu ứng phụ (không export symbol); 19 cạnh import trực tiếp, 19 phụ thuộc nội bộ, 0 module web import ngược lại, 9 test tham chiếu trực tiếp.
- `apps/web/src/core/http/api.mjs` — `API_TIMEOUTS`, `api`, `base`, `clientState`, `freshSession`, `guardedApi`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 15 module web import ngược lại, 6 test tham chiếu trực tiếp.
- `apps/web/src/core/http/poll.mjs` — `pollRecord`; 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/core/http/catalog-cache.mjs` — `CATALOG_TTL_MS`, `PROBLEM_TTL_MS`, `fetchAllProblems`, `fetchProblemCached`, `getCatalogVersion`, `invalidateCatalog`, `invalidateProblem`, `prefetchProblem` … (+1 nữa); 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 5 module web import ngược lại, 6 test tham chiếu trực tiếp.
- `apps/web/src/core/state/state.mjs` — `SYSDESIGN_COMPONENT_COSTS`, `TRACKS`, `applyPolledRecord`, `autoLayoutTopology`, `boundedDelay`, `cellText`, `computeTopologyCost`, `customInputDraftKey` … (+19 nữa); 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 15 module web import ngược lại, 10 test tham chiếu trực tiếp.
- `apps/web/src/core/interactions/shortcuts.mjs` — `anyModalOpen`, `isEditableTarget`, `mountShortcuts`, `openShortcutHelp`, `registerShortcut`, `setModal`; 5 cạnh import trực tiếp, 5 phụ thuộc nội bộ, 7 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/components/antd-bridge.mjs` — `mountAntdWidget`; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 4 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/components/antd/index.tsx` — `mountWidget`; 5 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (51 tên hợp nhất): `API_TIMEOUTS`, `CATALOG_TTL_MS`, `PROBLEM_TTL_MS`, `SYSDESIGN_COMPONENT_COSTS`, `TRACKS`, `anyModalOpen`, `api`, `applyPolledRecord`, `autoLayoutTopology`, `base`, `boundedDelay`, `cellText`, `clientState`, `computeTopologyCost`, `customInputDraftKey`, `customRunInput`, `draftKey`, `fetchAllProblems`, `fetchProblemCached`, `filterCatalogItems`, `freshSession`, `getCatalogVersion`, `getClientState`, `guardedApi` ….

Phụ thuộc: 26 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (2): `react`, `react-dom/client`.

Bộ kiểm hồi quy gắn với nhóm (30 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/api/app.test.ts`
- `tests/api/catalog-filter.test.ts`
- `tests/api/production-hardening.test.ts`
- `tests/api/untrusted-content.test.ts`
- `tests/contracts/build-codenavi-openapi.mjs`
- `tests/contracts/kotlin-mobile-client/generate-models.mjs`
- `tests/contracts/mobile-v1.test.mjs`
- `tests/e2e/browser-check.mjs`
- `tests/e2e/catalog-cache.test.mjs`
- `tests/e2e/compile-diagnostics.test.mjs`
- `tests/e2e/custom-tests.test.mjs`
- `tests/e2e/dashboard.test.mjs`
- `tests/e2e/i18n-terms.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/ide-settings.test.mjs`
- `tests/e2e/recommendations.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Dừng mở rộng lát mới; trả router về import điểm vào `main.mjs` và adapter cũ của đợt A trước khi ghép tính năng mới.
2. Nếu bridge Ant Design lỗi, tắt lazy widget qua cờ cấu hình hiện hữu để fallback thao tác cơ bản của trang, giữ nguyên DOM root.
3. Chạy lại bộ kiểm tra regression đã ghi trong curatedSuites trên cây sạch trước khi mở lại lát kế tiếp.

#### U16.B — Tách lát Workspace và Game theo tác vụ phiên (`u16-b-workspace-game`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Tách editor code, Pattern, sơ đồ thành adapter có đọc dữ liệu, cập nhật trạng thái và dispose.
- Giữ quota, hint và bản đồ ở Game; giữ điểm nhập tương thích cho router và bài kiểm thử cũ.

Tệp tracked hiện có (8 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/features/workspace/workspace-view.mjs` — `renderWorkspaceView`; 16 cạnh import trực tiếp, 16 phụ thuộc nội bộ, 1 module web import ngược lại, 4 test tham chiếu trực tiếp.
- `apps/web/src/features/game/game-view.mjs` — `renderGameMapView`; 5 cạnh import trực tiếp, 5 phụ thuộc nội bộ, 1 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/features/game/level-view.mjs` — `buildHintContent`, `gameCodeDraftKey`, `gameDraftKey`, `readGameDraft`, `removeGameDraft`, `renderGameLevelView`, `writeGameDraft`; 15 cạnh import trực tiếp, 15 phụ thuộc nội bộ, 1 module web import ngược lại, 7 test tham chiếu trực tiếp.
- `apps/web/src/features/game/hint-panel.mjs` — `HINT_TIERS`, `buildHintContent`, `createHintPanel`, `hintWarning`; 4 cạnh import trực tiếp, 4 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/features/game/world-diagrams.mjs` — `buildWorldBannerSvg`, `buildWorldDiagramSvg`, `gameGlyphSvg`; 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 2 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/components/code-editor-gutter.mjs` — `INDENT_UNIT`, `applyAutoPair`, `applyLineCommentToggle`, `applySmartEnter`, `applyTabIndent`, `attachCodeEditorGutter`, `commentPrefixForRuntime`, `cursorPositionOf` … (+2 nữa); 2 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 2 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/components/split-pane.mjs` — `SPLIT_STORAGE_KEY`, `createSplitPane`; 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 2 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/components/pattern-studio.mjs` — `createPatternBlueprint`, `renderPatternVerdict`; 1 cạnh import trực tiếp, 1 phụ thuộc nội bộ, 2 module web import ngược lại, 1 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (29 tên hợp nhất): `HINT_TIERS`, `INDENT_UNIT`, `SPLIT_STORAGE_KEY`, `applyAutoPair`, `applyLineCommentToggle`, `applySmartEnter`, `applyTabIndent`, `attachCodeEditorGutter`, `buildHintContent`, `buildWorldBannerSvg`, `buildWorldDiagramSvg`, `commentPrefixForRuntime`, `createHintPanel`, `createPatternBlueprint`, `createSplitPane`, `cursorPositionOf`, `gameCodeDraftKey`, `gameDraftKey`, `gameGlyphSvg`, `hintWarning`, `readGameDraft`, `removeGameDraft`, `renderGameLevelView`, `renderGameMapView` ….

Phụ thuộc: 24 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (2): `,
        `, `, `.

Bộ kiểm hồi quy gắn với nhóm (22 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/e2e/appearance.test.mjs`
- `tests/e2e/compile-diagnostics.test.mjs`
- `tests/e2e/custom-tests.test.mjs`
- `tests/e2e/dashboard.test.mjs`
- `tests/e2e/design-system.test.mjs`
- `tests/e2e/game-level-drafts.test.mjs`
- `tests/e2e/i18n-terms.test.mjs`
- `tests/e2e/ide-components.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/ide-settings.test.mjs`
- `tests/e2e/pattern-content.test.mjs`
- `tests/e2e/recommendations.test.mjs`
- `tests/e2e/view-lifecycle.test.mjs`
- `tests/infra/algorithm-debug-transfer-tc56-57.test.mjs`
- `tests/infra/algorithm-learning-tc53-55.test.mjs`
- `tests/infra/design-tokens-components-tc27-28.test.mjs`

Module đích đề xuất mới (chưa tồn tại ở HEAD, ghi dạng văn bản thường vì chưa phải đường dẫn có thật):
- apps/web/src/features/workspace/draft-session.mjs (nguồn tách: `apps/web/src/features/workspace/workspace-view.mjs`) — Khóa nháp theo chủ sở hữu, saveDraft/flushDraft/restoreDraft và custom input; đổi tài khoản không flush nháp cũ.
- apps/web/src/features/workspace/submission-session.mjs (nguồn tách: `apps/web/src/features/workspace/workspace-view.mjs`) — submit, pollSubmission, schedulePoll, resumePendingSubmission; một bộ hẹn giờ cho một lượt, hủy trên dispose.
- apps/web/src/features/workspace/result-panel.mjs (nguồn tách: `apps/web/src/features/workspace/workspace-view.mjs`) — renderStepper/renderResult thuần hiển thị dữ liệu công khai của panel kết quả.
- apps/web/src/features/workspace/layout-controller.mjs (nguồn tách: `apps/web/src/features/workspace/workspace-view.mjs`) — Tab, split pane, chiều cao console, bố cục mobile, focus và lịch sử khi kiểm thử độc lập được.
- apps/web/src/features/game/level-session.mjs (nguồn tách: `apps/web/src/features/game/level-view.mjs`) — operationKey, submit, poll và cancelPollWaits của Game; hủy chờ UI khi rồi màn không hủy bài trên server.
- apps/web/src/features/game/level-drafts.mjs (nguồn tách: `apps/web/src/features/game/level-view.mjs`) — Nháp code, Pattern và sơ đồ theo hợp đồng 06A; dữ liệu không lẫn giữa các game.

Các bước hoàn nguyên riêng cho nhóm:
1. Trả `workspace-view.mjs` hoặc `level-view.mjs` về điểm import trước lát vừa tách; chỉ quay lui riêng adapter vừa tách.
2. Giữ dữ liệu nháp người dùng và khóa lưu hiện có; tuyệt đối không xóa storage người dùng khi hoàn nguyên.
3. Nếu trùng Submit, mất nháp hoặc ghi nhầm phiên: dừng mở rộng, trả điểm nhập về module ổn định và xử lý dữ liệu theo D5/D8.
4. Chạy lại các bộ kiểm tra regression của nhóm (view-lifecycle, ide-components, ui-interaction) để xác nhận luồng cũ chạy được.

#### U16.C — Studio System Design dùng chung, Pattern Studio và RAG (`u16-c-studio-shared`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Tách lệnh thêm/sao chép/xóa nút, đổi cạnh, áp dụng JSON khỏi dựng DOM workbench; input lỗi giữ nguyên sơ đồ cuối và trả lỗi có vị trí.
- Tách hình học cạnh/nhãn thuần khỏi pointer/phím/focus trong canvas; workbench giữ trạng thái sơ đồ duy nhất.
- Tách estimateRagReadiness khỏi recommendRagActions trong rag.mjs, đối chiếu J6.3, không nhập simulator máy chủ vào bundle web.

Tệp tracked hiện có (8 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/components/system-design/workbench.mjs` — `createSysDesignWorkbench`; 15 cạnh import trực tiếp, 15 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/components/system-design/canvas.mjs` — `createSysDesignCanvas`; 6 cạnh import trực tiếp, 6 phụ thuộc nội bộ, 1 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/components/system-design/graph-editor-controller.mjs` — `GRAPH_EDITOR_PALETTE_TYPES`, `mountGraphEditor`, `positionOfNode`; 4 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/components/pattern-studio/blueprint.mjs` — `createPatternBlueprint`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 1 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/components/pattern-studio/verdict.mjs` — `renderPatternVerdict`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/components/pattern-studio/labels.mjs` — `REASON_HINTS`, `RULE_KIND_LABELS`; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/components/pattern-studio/index.mjs` — `createPatternBlueprint`, `renderPatternVerdict`; 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/domain/sysdesign/rag.mjs` — `RAG_DEFAULT_TOKENS_PER_REQ`, `RAG_FRONTIER_USD_PER_1M_TOKENS`, `RAG_MONTHLY_AI_PEAK_SECONDS`, `RAG_SEMANTIC_CACHE_HIT_RATIO`, `RAG_TIERED_TOKEN_FACTOR`, `RAG_TIERED_USD_PER_1M_TOKENS`, `estimateRagReadiness`, `recommendRagActions` … (+1 nữa); 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 5 module web import ngược lại, 4 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (18 tên hợp nhất): `GRAPH_EDITOR_PALETTE_TYPES`, `RAG_DEFAULT_TOKENS_PER_REQ`, `RAG_FRONTIER_USD_PER_1M_TOKENS`, `RAG_MONTHLY_AI_PEAK_SECONDS`, `RAG_SEMANTIC_CACHE_HIT_RATIO`, `RAG_TIERED_TOKEN_FACTOR`, `RAG_TIERED_USD_PER_1M_TOKENS`, `REASON_HINTS`, `RULE_KIND_LABELS`, `createPatternBlueprint`, `createSysDesignCanvas`, `createSysDesignWorkbench`, `estimateRagReadiness`, `mountGraphEditor`, `positionOfNode`, `recommendRagActions`, `renderPatternVerdict`, `requiredTokensPerReq`.

Phụ thuộc: 23 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (2): `, `, `: doImport(); break;
            default: break;
        }
    }

    function handleInput(evt) {
        if (disposed) return;
        if (evt.target?.dataset?.role === `.

Bộ kiểm hồi quy gắn với nhóm (13 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/e2e/ide-components.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/sysdesign-domain.test.mjs`
- `tests/e2e/sysdesign-rag.test.mjs`
- `tests/infra/lcs-shared-u17b.test.mjs`
- `tests/infra/pattern-curriculum-69-ext.test.mjs`
- `tests/infra/pattern-scenarios-tc65-68.test.mjs`
- `tests/infra/service-boundaries.test.mjs`
- `tests/infra/sql-pedagogy-tc59-62.test.mjs`
- `tests/infra/sysdesign-learning-tc70-74.test.mjs`
- `tests/infra/sysdesign-reachability-u17b.test.mjs`
- `tests/infra/topology-editor-phase71.test.mjs`
- `tests/infra/ui-interaction-tc28-29-33.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Quay lui riêng caller workbench hoặc canvas về module ổn định trước khi tách; giữ nguyên dữ liệu sơ đồ và lịch sử undo.
2. Nếu adapter JSON/canvas lỗi, hoàn nguyên thứ tự hàm xử lý lệnh về workbench gốc và chạy lại sysdesign-domain + sysdesign-rag.
3. Với thay đổi rag.mjs, khôi phục hàm gộp cũ trong file gốc và kiểm chứng bằng sysdesign-rag cùng sysdesign-reachability-u17b.

#### U16.D — Kho bài, tác giả, cuộc thi và các màn route nhỏ (`u16-d-catalog-authoring-contest`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Catalog: tách truy vấn, lọc, sắp xếp, snapshot khỏi vẽ danh sách; catalog không khởi tạo editor/canvas/bộ chấm.
- Author: tách importFile/kiểm tra dữ liệu, preview có hẹn giờ, phiên nháp và publish riêng có quyền/xác nhận.
- Contest: tách danh sách, chi tiết, bảng điểm, đồng hồ và giải đáp; chỉ view chi tiết sở hữu polling.

Tệp tracked hiện có (6 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/features/catalog/catalog-view.mjs` — `renderCatalogView`; 13 cạnh import trực tiếp, 13 phụ thuộc nội bộ, 1 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/features/authoring/author-view.mjs` — `renderAuthorView`; 6 cạnh import trực tiếp, 6 phụ thuộc nội bộ, 1 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/features/contests/contest-view.mjs` — `renderContestDetailView`, `renderContestListView`; 6 cạnh import trực tiếp, 6 phụ thuộc nội bộ, 1 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/features/auth/auth-view.mjs` — `renderAuthView`; 5 cạnh import trực tiếp, 5 phụ thuộc nội bộ, 1 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/features/history/history-view.mjs` — `renderHistoryView`; 7 cạnh import trực tiếp, 7 phụ thuộc nội bộ, 1 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/features/leaderboard/leaderboard-view.mjs` — `renderLeaderboardView`; 5 cạnh import trực tiếp, 5 phụ thuộc nội bộ, 1 module web import ngược lại, 0 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (7 tên hợp nhất): `renderAuthView`, `renderAuthorView`, `renderCatalogView`, `renderContestDetailView`, `renderContestListView`, `renderHistoryView`, `renderLeaderboardView`.

Phụ thuộc: 18 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (0): không có.

Bộ kiểm hồi quy gắn với nhóm (12 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/api/observability-openapi.test.ts`
- `tests/e2e/catalog-mobile.test.mjs`
- `tests/e2e/compile-diagnostics.test.mjs`
- `tests/e2e/custom-tests.test.mjs`
- `tests/e2e/dashboard.test.mjs`
- `tests/e2e/i18n-terms.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/ide-settings.test.mjs`
- `tests/e2e/recommendations.test.mjs`
- `tests/e2e/server-clock-wiring.test.mjs`
- `tests/infra/service-boundaries.test.mjs`
- `tests/infra/ui-interaction-tc28-29-33.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Hoàn nguyên điểm import của catalog-view/author-view/contest-view về module trước tách lát; giữ bộ lọc URL và trạng thái màn đang mở.
2. Nếu contest bị hai bộ đếm hoặc poll trùng, hủy polling của lát mới và khôi phục một vòng poll duy nhất ở view chi tiết cũ.
3. Đối chiếu lại E08/E21 (author) và E09/E18 (contest) bằng các suite regression hiện có trước khi mở lại lát.

#### U16.E — CSS Design System và thứ tự cascade/import (`u16-e-css-build`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Chia game.css theo sảnh/bản đồ/màn chơi/kết quả và system-design.css theo canvas/inspector/thanh công cụ/trạng thái dưới styles/design-system/.
- Giữ thứ tự gốc ở các facade contests.css, studios.css, layout.css và lớp responsive; cập nhật design-system.test.mjs khi đổi đồ thị import CSS.

Tệp tracked hiện có (9 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/styles/design-system/features/game/` (thời điểm đo gốc là tệp đơn `game.css` trước khi tách U16.E) — 678 selector; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/styles/design-system/features/system-design/` (thời điểm đo gốc là tệp đơn `system-design.css` trước khi tách U16.E) — 481 selector; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/styles/design-system/components/catalog.css` — 376 selector; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 4 test tham chiếu trực tiếp.
- `apps/web/src/styles/design-system/components/workspace.css` — 373 selector; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/styles/contests.css` — facade chỉ gồm câu `@import`; 6 cạnh import trực tiếp, 6 phụ thuộc nội bộ, 0 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/styles/studios.css` — facade chỉ gồm câu `@import`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 0 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/styles/layout.css` — facade chỉ gồm câu `@import`; 11 cạnh import trực tiếp, 11 phụ thuộc nội bộ, 0 module web import ngược lại, 5 test tham chiếu trực tiếp.
- `apps/web/src/styles/tokens.css` — facade chỉ gồm câu `@import`; 4 cạnh import trực tiếp, 4 phụ thuộc nội bộ, 0 module web import ngược lại, 5 test tham chiếu trực tiếp.
- `apps/web/src/styles/design-system/responsive/game/` (thời điểm đo gốc là tệp đơn `game.css` trước khi tách U16.E) — 712 selector; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (0 tên hợp nhất): (không có export JS — nhóm CSS stylesheet).

Phụ thuộc: 24 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (0): không có.

Bộ kiểm hồi quy gắn với nhóm (10 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/e2e/catalog-mobile.test.mjs`
- `tests/e2e/design-system-page.test.mjs`
- `tests/e2e/design-system.test.mjs`
- `tests/e2e/ui-targets.test.mjs`
- `tests/infra/contrast-tokens.test.mjs`
- `tests/infra/design-tokens-components-tc27-28.test.mjs`
- `tests/infra/design-tokens-tc27.test.mjs`
- `tests/infra/editor-feedback-tc31-32.test.mjs`
- `tests/infra/ui-interaction-tc28-29-33.test.mjs`
- `tests/infra/ux-protocol-tc25-34.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Lỗi riêng CSS thì khôi phục thứ tự `@import` trong facade (`contests.css`, `studios.css`, `layout.css`, `tokens.css`) về HEAD và đưa lại khối kiểu vừa chuyển về file nguồn ban đầu.
2. Chạy lại `tests/e2e/design-system.test.mjs` và `design-tokens-tc27` kiểm tra thứ tự, token, focus và phạm vi selector.
3. Không quay lui CSS bằng cách tăng specificity hoặc thêm `!important` toàn cục để đè lỗi.

#### U17.A — Gộp helper giá trị, plain/deepFreeze/fail, track và nhãn i18n (`u17-a-value-display`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- Đưa kiểm tra plain và đóng băng dữ liệu thuần vào module nhỏ thuộc domain; fail chung chỉ khi cùng hợp đồng lỗi.
- Một bảng ánh xạ modeTrack/problemTrack thuần ở domain, giữ hàm chuyển tiếp cho bên gọi cũ.
- Tách helper nhãn tx/attrTx và lý do gợi ý cạnh i18n truyền bộ đăng ký từng view, không tạo danh sách listener toàn cục.

Tệp tracked hiện có (9 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/domain/compile-diagnostics.mjs` — `COMPILE_DIAGNOSTIC_CODES`, `DIAGNOSTIC_PROVENANCES`, `MAX_DIAGNOSTICS`, `MAX_MESSAGE_CHARS`, `ceSummary`, `isStale`, `mapDiagnostics`; 1 cạnh import trực tiếp, 1 phụ thuộc nội bộ, 0 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/domain/custom-tests.mjs` — `CUSTOM_RUN_VERDICTS`, `CUSTOM_TEST_CODES`, `MAX_CUSTOM_INPUT_BYTES`, `MAX_PENDING_CUSTOM_RUNS`, `addCase`, `attachResult`, `beginRun`, `canRun` … (+12 nữa); 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/domain/editor-settings.mjs` — `DEFAULTS`, `FONT_FAMILIES`, `FONT_FAMILY_STACKS`, `FONT_SIZE_MAX`, `FONT_SIZE_MIN`, `FORBIDDEN_SETTING_FIELDS`, `MAX_LAYOUT_TABS`, `PANEL_HEIGHT_MAX` … (+13 nữa); 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/domain/ide-history.mjs` — `HISTORY_CODES`, `HISTORY_LAYERS`, `MAX_AUTOSAVE_BYTES`, `MAX_AUTOSAVE_ENTRIES`, `MAX_DIFF_LINES`, `MAX_MANUAL_ENTRIES`, `MAX_SNAPSHOT_BYTES`, `MAX_SUBMITTED_ENTRIES` … (+16 nữa); 1 cạnh import trực tiếp, 1 phụ thuộc nội bộ, 2 module web import ngược lại, 4 test tham chiếu trực tiếp.
- `apps/web/src/domain/dashboard.mjs` — `AC_RATE_WINDOW_DAYS`, `ALGORITHM_MODES`, `DAY_MS`, `LOW_DATA_ATTEMPTS`, `MAX_STARS`, `TRACK_IDS`, `acRate`, `continueWhereLeftOff` … (+10 nữa); 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 0 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/domain/recommendations.mjs` — `RECOMMENDATION_LIMIT`, `nextRecommendation`, `recommendNextProblem`, `recommendProblems`, `trackProgress`; 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 3 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/core/state/state.mjs` — `SYSDESIGN_COMPONENT_COSTS`, `TRACKS`, `applyPolledRecord`, `autoLayoutTopology`, `boundedDelay`, `cellText`, `computeTopologyCost`, `customInputDraftKey` … (+19 nữa); 2 cạnh import trực tiếp, 2 phụ thuộc nội bộ, 15 module web import ngược lại, 10 test tham chiếu trực tiếp.
- `apps/web/src/features/authoring/author-view.mjs` — `renderAuthorView`; 6 cạnh import trực tiếp, 6 phụ thuộc nội bộ, 1 module web import ngược lại, 0 test tham chiếu trực tiếp.
- `apps/web/src/features/workspace/workspace-view.mjs` — `renderWorkspaceView`; 16 cạnh import trực tiếp, 16 phụ thuộc nội bộ, 1 module web import ngược lại, 4 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (124 tên hợp nhất): `AC_RATE_WINDOW_DAYS`, `ALGORITHM_MODES`, `COMPILE_DIAGNOSTIC_CODES`, `CUSTOM_RUN_VERDICTS`, `CUSTOM_TEST_CODES`, `DAY_MS`, `DEFAULTS`, `DIAGNOSTIC_PROVENANCES`, `FONT_FAMILIES`, `FONT_FAMILY_STACKS`, `FONT_SIZE_MAX`, `FONT_SIZE_MIN`, `FORBIDDEN_SETTING_FIELDS`, `HISTORY_CODES`, `HISTORY_LAYERS`, `LOW_DATA_ATTEMPTS`, `MAX_AUTOSAVE_BYTES`, `MAX_AUTOSAVE_ENTRIES`, `MAX_CUSTOM_INPUT_BYTES`, `MAX_DIAGNOSTICS`, `MAX_DIFF_LINES`, `MAX_LAYOUT_TABS`, `MAX_MANUAL_ENTRIES`, `MAX_MESSAGE_CHARS` ….

Phụ thuộc: 21 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (0): không có.

Bộ kiểm hồi quy gắn với nhóm (26 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/api/catalog-filter.test.ts`
- `tests/e2e/browser-check.mjs`
- `tests/e2e/catalog-cache.test.mjs`
- `tests/e2e/compile-diagnostics.test.mjs`
- `tests/e2e/custom-tests.test.mjs`
- `tests/e2e/dashboard.test.mjs`
- `tests/e2e/design-system.test.mjs`
- `tests/e2e/i18n-terms.test.mjs`
- `tests/e2e/ide-components.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/ide-settings.test.mjs`
- `tests/e2e/recommendations.test.mjs`
- `tests/e2e/state.test.mjs`
- `tests/e2e/sysdesign-domain.test.mjs`
- `tests/e2e/sysdesign-rag.test.mjs`
- `tests/e2e/view-lifecycle.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Nếu kết quả lệch giữa hai caller, quay lui riêng caller về hàm nội bộ trước gộp trong khi giữ nguyên module API cũ.
2. Không xóa bản sao cũ cho tới khi cả hai caller cùng qua bộ 7 suite U17.A (compile-diagnostics, custom-tests, ide-history, ide-settings, dashboard, i18n-terms, recommendations).

#### U17.B — Thuật toán hiển thị dùng chung: LCS diff và BFS reachability (`u17-b-shared-algorithms`)

Trách nhiệm mục tiêu theo đặc tả U16/U17:
- LCS dùng chung cho diff-view và ide-history giữ DIFF_LINE_CAP 400 và DIFF_TOO_LARGE 2.000 kiểm trước cấp phát, ưu tiên xóa trước thêm.
- BFS graph-traversal dùng chung giữ chính sách chọn startIds ở caller (preflight nghiêm khi thiếu ingress, Workbench/RAG lenient).
- Đã có một phần U17.B commit tại HEAD; phạm vi còn lại G3 trình duyệt và E17 tích hợp sau tách vẫn cần chạy khi gộp tiếp.

Tệp tracked hiện có (7 tệp, chi tiết `publicExports`/`publicSelectors` đầy đủ trong JSON bản đồ):

- `apps/web/src/components/diff-view.mjs` — `DIFF_LINE_CAP`, `SAMPLE_CHIP_STATES`, `computeLineDiff`, `diffView`, `outputsMatch`, `sampleChipSpec`, `sampleChipState`, `sampleChips`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 2 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/domain/ide-history.mjs` — `HISTORY_CODES`, `HISTORY_LAYERS`, `MAX_AUTOSAVE_BYTES`, `MAX_AUTOSAVE_ENTRIES`, `MAX_DIFF_LINES`, `MAX_MANUAL_ENTRIES`, `MAX_SNAPSHOT_BYTES`, `MAX_SUBMITTED_ENTRIES` … (+16 nữa); 1 cạnh import trực tiếp, 1 phụ thuộc nội bộ, 2 module web import ngược lại, 4 test tham chiếu trực tiếp.
- `apps/web/src/domain/lcs.mjs` — `LCS_MAX_CELLS`, `LCS_TOO_LARGE`, `computeLcsOps`; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 2 module web import ngược lại, 1 test tham chiếu trực tiếp.
- `apps/web/src/components/system-design/workbench.mjs` — `createSysDesignWorkbench`; 15 cạnh import trực tiếp, 15 phụ thuộc nội bộ, 1 module web import ngược lại, 3 test tham chiếu trực tiếp.
- `apps/web/src/domain/sysdesign/preflight.mjs` — `FAULT_LABELS`, `analyzeTopologyPreflight`, `computeReachableIds`, `computeStarGap`, `extractWaveFaults`; 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 3 module web import ngược lại, 2 test tham chiếu trực tiếp.
- `apps/web/src/domain/sysdesign/rag.mjs` — `RAG_DEFAULT_TOKENS_PER_REQ`, `RAG_FRONTIER_USD_PER_1M_TOKENS`, `RAG_MONTHLY_AI_PEAK_SECONDS`, `RAG_SEMANTIC_CACHE_HIT_RATIO`, `RAG_TIERED_TOKEN_FACTOR`, `RAG_TIERED_USD_PER_1M_TOKENS`, `estimateRagReadiness`, `recommendRagActions` … (+1 nữa); 3 cạnh import trực tiếp, 3 phụ thuộc nội bộ, 5 module web import ngược lại, 4 test tham chiếu trực tiếp.
- `apps/web/src/domain/sysdesign/graph-traversal.mjs` — `traverseReachableFromStarts`; 0 cạnh import trực tiếp, 0 phụ thuộc nội bộ, 4 module web import ngược lại, 2 test tham chiếu trực tiếp.

API công khai đại diện của nhóm (51 tên hợp nhất): `DIFF_LINE_CAP`, `FAULT_LABELS`, `HISTORY_CODES`, `HISTORY_LAYERS`, `LCS_MAX_CELLS`, `LCS_TOO_LARGE`, `MAX_AUTOSAVE_BYTES`, `MAX_AUTOSAVE_ENTRIES`, `MAX_DIFF_LINES`, `MAX_MANUAL_ENTRIES`, `MAX_SNAPSHOT_BYTES`, `MAX_SUBMITTED_ENTRIES`, `RAG_DEFAULT_TOKENS_PER_REQ`, `RAG_FRONTIER_USD_PER_1M_TOKENS`, `RAG_MONTHLY_AI_PEAK_SECONDS`, `RAG_SEMANTIC_CACHE_HIT_RATIO`, `RAG_TIERED_TOKEN_FACTOR`, `RAG_TIERED_USD_PER_1M_TOKENS`, `SAMPLE_CHIP_STATES`, `analyzeTopologyPreflight`, `clearDraft`, `computeLcsOps`, `computeLineDiff`, `computeReachableIds` ….

Phụ thuộc: 17 đường dẫn nội bộ khác nhau được import nội bộ trong nhóm; bare/external specifier (0): không có.

Bộ kiểm hồi quy gắn với nhóm (18 tệp tồn tại thật, gồm tham chiếu trực tiếp và suite curated — danh sách rút gọn 16 đầu tiên):
- `tests/e2e/compile-diagnostics.test.mjs`
- `tests/e2e/custom-tests.test.mjs`
- `tests/e2e/dashboard.test.mjs`
- `tests/e2e/i18n-terms.test.mjs`
- `tests/e2e/ide-components.test.mjs`
- `tests/e2e/ide-history.test.mjs`
- `tests/e2e/ide-settings.test.mjs`
- `tests/e2e/recommendations.test.mjs`
- `tests/e2e/sysdesign-domain.test.mjs`
- `tests/e2e/sysdesign-rag.test.mjs`
- `tests/e2e/ui-components.test.mjs`
- `tests/infra/algorithm-debug-transfer-tc56-57.test.mjs`
- `tests/infra/editor-feedback-tc31-32.test.mjs`
- `tests/infra/lcs-shared-u17b.test.mjs`
- `tests/infra/service-boundaries.test.mjs`
- `tests/infra/sysdesign-learning-tc70-74.test.mjs`

Các bước hoàn nguyên riêng cho nhóm:
1. Nếu kết quả diff hoặc reachability lệch, quay lui riêng caller (`diff-view.mjs`, `ide-history.mjs` hoặc `preflight.mjs`/`rag.mjs`/`workbench.mjs`) về thân hàm trước khi nhập helper chung.
2. Giữ nguyên dữ liệu lịch sử và khóa lưu hiện có; không đổi ngưỡng 400/2000 trong lúc hoàn nguyên.
3. Chạy lại `lcs-shared-u17b`, `sysdesign-reachability-u17b`, `ide-history`, `sysdesign-domain`, `sysdesign-rag` sau khi quay lui.

## 7. Kết luận checklist và ranh giới `NOT_RUN`

| Mục mở trong phase 33 | Đề xuất | Căn cứ trong phạm vi đã đo |
|---|---|---|
| 1. Vẽ vòng đởi route, listener, timer, polling, editor và widget; chốt chủ dọn khi rồi màn hoặc đổi tài khoản | Tick | Sơ đồ mục 2.1, bảng chủ dọn 7 loại tài nguyên mục 2.2, số đo Chromium thật cho cả rồi màn (50 chu kỳ) và đổi tài khoản A→B mục 3.3. |
| 2. Di chuyển theo lát nhỏ từ workspace tới game, studio, kho bài và contest; so ảnh cùng dữ liệu/trạng thái/font/viewport | Giữ mở | Chỉ chạy prototype vòng đởi trên harness với 5 tên route mô phỏng; chưa tách lát production nào (`workspace-view.mjs` và các feature view giữ nguyên) và chưa so ảnh (`NOT_RUN_IMAGE_DIFF`, 0 ảnh baseline PNG commit trong repo, không được sửa view/CSS production). |
| 3. Không tăng listener sau nhiều lần điều hướng; mỗi thành phần có token, trạng thái, test và hướng dẫn sử dụng | Tick | CDP `getEventListeners` đo 50 chu kỳ cho delta ròng 0 trên cả window/document/mount root (mục 3.1); manifest 8 thành phần của registry có đủ 4 trường mục 5. Phạm vi "mỗi thành phần" là các thành phần trong registry vòng đởi mới. |
| 4 (dòng Tách mount/render/dispose...). Tách mount, render, dispose, gắn listener theo vòng đởi màn; chuyển CSS từng nhóm, so độ ưu tiên selector trước sau | Giữ mở | Vế tách vòng đởi và so specificity/computed-style trên nhóm CSS của harness đã PASS (14 selector, 0 lệch specificity, computed style bằng nhau tuyệt đối). Vế "Chuyển CSS từng nhóm" trên stylesheet production trong `apps/web/src/styles/` chưa thực hiện (không sửa tệp CSS production nào), nên giữ mở đúng từng chữ. |
| 5. Bàn giao bằng chứng — bản đồ file U16–U17 với API công khai, phụ thuộc, ảnh hưởng hồi quy và bước hoàn nguyên từng nhóm | Tick | JSON bản đồ + bảng mục 6 bao phủ 49 tệp tracked HEAD trong 7 nhóm, export đối chiếu `import()` thật, cạnh import thật, regression test kiểm chứng tồn tại, bước rollback từng nhóm; tính cả lưu ý `workspace-view.mjs` có edit uncommitted bên ngoài. |

Các ranh giới chưa chạy / chưa chứng nhận (giữ nguyên trạng thái `NOT_RUN` hoặc chờ người thật):

- `githubActionsCi`: NOT_RUN_CI
- `humanStudy`: NOT_RUN_HUMAN_STUDY
- `imageComparisonSameDataStateFontViewport`: NOT_RUN_IMAGE_DIFF (0 committed baseline PNGs; real screen slices not migrated)
- `linuxExternalSandbox`: NOT_RUN_EXTERNAL_SANDBOX
- `productionCssGroupMigration`: NOT_RUN on production stylesheets (only harness CSS groups split and compared)
- `productionSliceMigration`: NOT_RUN (workspace-view.mjs, game, studio, catalog, contest production modules and CSS untouched)
- `screenReader`: NOT_RUN_SCREEN_READER
- `springLive`: NOT_RUN_SPRING_LIVE
- `talkbackPhysicalDevice`: NOT_RUN_PHYSICAL_DEVICE
- `workspaceViewWorkingTreeNote`: workspace-view.mjs has foreign uncommitted edits in the working tree; map/audits run on clean HEAD blobs.
- G3 trình duyệt tích hợp và E17 sau khi tách lát production thật: chưa chạy trên màn production đã tách vì lát production chưa di chuyển. Máy chỉ đo trên Chromium/Chrome đơn lẻ nói trên, chưa đo Safari/Firefox.

## 8. Lệnh tái lập và kiểm chứng

```sh
node infra/release/design-handoff-33-audit.mjs --out infra/release/design-handoff-33-evidence-v1.json --map-out infra/release/u16-u17-file-map-v1.json
node --test --test-concurrency=1 tests/infra/design-handoff-33.test.mjs
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/design-handoff-33.md
node --test --test-concurrency=1 tests/infra/ui-interaction-tc28-29-33.test.mjs
```

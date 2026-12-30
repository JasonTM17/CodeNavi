<!-- layout: historical -->

# Phase 71 — Thao tác sơ đồ topology trong trình duyệt thật (bàn phím, sao chép/dán, xóa, undo/redo, nhập cũ, xoay tablet, camera độc lập)

Bổ sung đúng khoảng trống mà ghi chú trước của mục mở Phase 71 nêu rõ: các phần domain thuần đã pass từ commit `a403fde`, còn **UI DOM G3 trong trình duyệt (`NOT_RUN`)** chưa được kiểm chứng. Commit này **không sửa file production đang có** (`graph-document.mjs`, `workbench.mjs`, `preflight.mjs` giữ nguyên) — thêm một module domain thuần mở rộng và một bộ điều khiển DOM độc lập để kiểm chứng end-to-end trên Chromium thật.

## Sản phẩm bàn giao (toàn bộ file mới)

- **Module domain thuần**: [`apps/web/src/domain/sysdesign/graph-edit-ops.mjs`](../../../apps/web/src/domain/sysdesign/graph-edit-ops.mjs) — không DOM, không mạng, không bộ nhớ ngoài:
  - `copySelectedNodes(doc)` / `pasteClipboardNodes(doc, clipboard)`: sao chép chỉ các nút được chọn cùng **cạnh nội bộ** giữa chúng (cạnh nối ra nút ngoài vùng chọn không bị sao chép nên không tạo cạnh mồ côi khi dán); dán tạo mã nút mới không trùng cả với đồ thị hiện có lẫn giữa các lần dán lặp lại cùng clipboard; ánh xạ lại `from`/`to` của cạnh theo bảng `oldId -> newId`, giữ nguyên `kind`; toàn bộ lần dán gom thành **một bước lịch sử duy nhất** nên chỉ cần một `undo(doc)` là khôi phục nguyên văn cấu trúc trước khi dán; redo làm lại đúng. Clipboard sai định dạng bị từ chối giữ nguyên tham chiếu `doc`.
  - `replaceTopologyPreservingHistory(doc, rawJson)`: bọc `importLegacyTopology` sẵn có — nhập JSON sơ đồ cũ **hợp lệ** vẫn giữ nguyên camera (`zoom`, `panX`, `panY`, `rotationDeg`) và giữ lịch sử để **một lần undo** quay lại đồ thị trước khi nhập; nhập **không hợp lệ** (JSON hỏng, thiếu schema, trùng ID `1`/`'1'`, cạnh thiếu đầu mút, loại nút không tồn tại) trả về **đúng cùng tham chiếu `doc`** không đổi một byte nào.
  - `mapGraphKeyboardEvent(evt)`: ánh xạ phím thuần (`Ctrl/Cmd+C`, `Ctrl/Cmd+V`, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y`, `Delete`/`Backspace`, mũi tên, `+`/`-`, `r`, `Escape`, `Enter`). Bắt buộc trả `native-editing-bypass` cho mọi phím khi sự kiện đến từ `INPUT`, `TEXTAREA`, `SELECT` hoặc `contenteditable` — gõ chữ trong ô nhập không bao giờ kích hoạt xóa nút hay xoay khung.
- **Bộ điều khiển DOM có khả năng truy cập**: [`apps/web/src/components/system-design/graph-editor-controller.mjs`](../../../apps/web/src/components/system-design/graph-editor-controller.mjs) — render các nút bằng `<button>` HTML thật (`aria-label`, `aria-pressed`), thanh công cụ `role="toolbar"` với `aria-keyshortcuts`, danh sách lỗi bấm được, `<div role="status" aria-live="polite">` cho thông báo thành công, `<div role="alert">` riêng cho lỗi nhập, và `<pre>` hiển thị bản JSON topology nộp bài. Sau **mọi** lần render lại DOM, bộ điều khiển khôi phục focus tường minh về nút vừa thao tác hoặc nút kế cận hợp lệ khi nút đang focus bị xóa (không rơi focus về `document.body`). `dispose()` gỡ toàn bộ listener (`keydown`, `pointerdown`, `click`, `input` trên gốc và `resize` trên `window`), xóa sạch DOM con và đặt số listener còn lại về `0`.
- **Audit và bằng chứng tất định**: `node infra/release/graph-editor-phase71-audit.mjs` sinh [`infra/release/graph-editor-phase71-evidence-v1.json`](../../../infra/release/graph-editor-phase71-evidence-v1.json) (khóa sắp xếp, LF, 0 timestamp).
- **Test**: `node --test tests/infra/topology-editor-phase71.test.mjs` — 2 test pass 0 skip (~2,5s).

## Kết quả kiểm chứng trên Chromium thật

Test chạy trên nguồn ảo `http://grapheditor71.test` qua Playwright `context.route('**/*')` — **0 socket máy chủ lắng nghe**, không dùng cổng 8888, module ES được phục vụ trực tiếp từ cây kiểm thử (kể cả cây `git archive HEAD` sạch). Context bật `hasTouch: true` và dùng đồng thời `page.keyboard`, `page.click` và `page.tap`.

Các kịch bản đã thực thi và assert trực tiếp trên DOM (`document.activeElement`, `data-node-id`, `data-pos-x`, `style` transform, `role="alert"`, nội dung `<pre>`):

1. **Chọn bằng phím `Enter`**: focus nút `a` rồi `b` bằng `Enter` → `aria-pressed` cập nhật, `selectedIds = ['a', 'b']`, `document.activeElement` vẫn là nút đang thao tác.
2. **Sao chép và dán bằng `Ctrl+C` / `Ctrl+V`**: dán 2 nút mới (`a-copy`, `b-copy`) kèm đúng 1 cạnh nội bộ (tổng cạnh từ 2 lên 3), focus tự chuyển sang nút dán mới đầu tiên; **một lần `Ctrl+Z`** đưa chuỗi `buildSubmitPayloadJson` về **bằng nguyên byte** chuỗi ban đầu; `Ctrl+Shift+Z` dựng lại đúng bản đã dán.
3. **Phím mũi tên chỉnh vị trí nút**: `ArrowRight` trên nút `b` tăng `data-pos-x` đúng 24px, focus vẫn giữ nguyên trên nút `b`, và chuỗi `submit-json` **không đổi một ký tự**.
4. **Nối cạnh không dùng kéo thả chuột**: chọn `a` và `c` bằng `Enter` rồi nhấn `Enter` trên khung canvas → tạo **đúng 1 cạnh** mới `a→c` (tổng 3 cạnh); `Ctrl+Z` hoàn tác sạch.
5. **Xóa nút giữa chuỗi và hồi phục focus**: focus `b` và nhấn `Delete` → nút `b` biến mất, **0 cạnh mồ côi** trong SVG và JSON (`edges` còn 0 khi `b` là nút trung gian của A→B→C), focus **không rơi về `body`** mà ở lại bên trong vùng editor; `Ctrl+Z` khôi phục nút `b` và đủ 2 cạnh ban đầu.
6. **Xoay tablet và đổi hướng viewport**: nút `Xoay tablet 90 độ` xoay camera lên 90°, nhấn tiếp phím `r` lên 180° (`transform: rotate(180deg)`), focus giữ trên nút công cụ; thêm zoom-in và pan; đổi viewport thật `1180×820` ↔ `820×1180` cập nhật đúng `data-viewport-orientation` (`landscape`/`portrait`). Sau toàn bộ thao tác camera này, **`submit-json` vẫn bằng nguyên byte bản đầu**.
7. **An toàn khi gõ trong ô nhập**: nhập chuỗi `'delete r'` vào textarea bằng `page.keyboard.type` → giá trị textarea đúng `'delete r'`, đồ thị không bị xóa nút hay xoay khung.
8. **Nhập sơ đồ cũ**: nhập hợp lệ thay bằng 2 nút `n1`, `n2` và giữ camera 180° → `Ctrl+Z` khôi phục bản trước nguyên byte; nhập JSON hỏng (`{broken`) báo `INVALID_JSON` trong `role="alert"` và nhập trùng ID (`1` và `'1'`) báo `DUPLICATE_NODE_ID`, cả hai đều để `submit-json` giữ nguyên bản gốc 100%.
9. **Định vị lỗi bằng bàn phím và chạm**: nhấn `Enter` trên mục lỗi focus đúng nút mục tiêu trong DOM; `tap` trên mục lỗi và trên nút đều ghi nhận `data-last-modality = "touch"` (tách biệt với chuột) và focus đúng nút mục tiêu.
10. **Dọn tài nguyên**: `dispose()` đưa số listener hoạt động về `0` và DOM con về `0` cho cả hai editor; nhấn `Ctrl+Z` sau khi dispose không phát sinh thay đổi hay lỗi; tổng số lỗi `pageerror` không bắt được trong suốt phiên là **0**.

Kết quả kiểm chứng trên cây sạch khi commit: test mới **2 pass / 0 skip**, hồi quy `sysdesign-learning-tc70-74` và `system-curriculum-tc75` pass, cùng `folder-layout` / `api-evolution-tc22`, `boundaries` và `check-doc-links`.

## Ranh giới phạm vi (`NOT_RUN` — không suy rộng)

- **Xoay tablet vật lý**: `NOT_RUN_PHYSICAL_DEVICE`. Phần đã kiểm chứng là góc quay camera domain (`rotateTablet`), biến đổi `transform: rotate(...)` thật trong Chromium và việc đổi kích thước/hướng viewport trình duyệt (`resize` thật). Không chạy trên máy tính bảng phần cứng.
- **Chạm**: kiểm chứng bằng mô phỏng cảm ứng của Chromium (`hasTouch: true` + Playwright `tap`), không phải màn hình cảm ứng vật lý.
- **Trình đọc màn hình / TalkBack**: `NOT_RUN_SCREEN_READER` — kiểm chứng dựa trên vai trò ARIA (`toolbar`, `status`, `alert`), nhãn `aria-label`, `aria-keyshortcuts` và trạng thái focus DOM thật, không thay thế thử trên TalkBack hay NVDA/JAWS.
- **Tích hợp vào màn production**: chưa nhúng vào `workbench.mjs` hay `workspace-view.mjs` (đang dirty của phiên khác và để tránh thay đổi luồng production ngoài phạm vi chứng cứ). Đây là bộ điều khiển DOM độc lập bao bọc trực tiếp các reducer domain thật `graph-document.mjs` không sửa đổi.

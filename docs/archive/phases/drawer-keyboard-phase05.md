<!-- layout: historical -->

# Phase 5 — TC-05: Drawer bằng bàn phím, đổi chiều rộng, đóng và giữ nháp

Tài liệu ghi biên bản đo và phạm vi chứng minh cho hạng mục TC-05 của Phase 5: mở drawer bằng bàn phím, thay đổi chiều rộng rồi đóng; focus quay về nút mở đúng 1 lần; nháp giữ nguyên; không còn lớp phủ tồn dư.

## 1. Phạm vi và nhãn giới hạn

- **Phạm vi chứng minh:** `HARNESS_WITH_CLEAN_HEAD_MODULES_PLUS_PURE_MODEL` — trang harness cục bộ chạy trong Chromium thật qua `playwright-core` trên origin ảo `http://tc05-drawer.test` (chặn và trả lời bằng `context.route`, **0 socket mạng lắng nghe**), dùng mô hình thuần mới `tests/spec-models/domain/drawer-keyboard-model.mjs` và module **sạch ở HEAD** `apps/web/src/core/ui/overlay.mjs` (`createFocusTrap`, `setBackgroundInert`, `lockBackgroundScroll`, `focusableWithin`).
- **Phần nối harness (không phải code production):** DOM drawer, tay nắm đổi chiều rộng, textarea nháp, bộ đếm focus và deferred lưu nháp muộn được viết trong harness của `infra/release/drawer-keyboard-phase05-audit.mjs`. Không sửa và không tuyên bố nối vào `apps/web/src/features/workspace/workspace-view.mjs` hay `apps/web/src/components/problem-drawer.mjs`.
- **Nhãn giới hạn:** `NOT_RUN_PRODUCTION_SCREEN_INTEGRATION`, `NOT_RUN_SCREEN_READER`, `NOT_RUN_PHYSICAL_DEVICE`, `NOT_RUN_HUMAN_STUDY`, `NOT_RUN_CI`.
- **Tự động so với thực tế:** toàn bộ chuỗi phím dùng `page.keyboard`; kéo chiều rộng dùng `page.mouse` thật trên tay nắm; đây là script tự động, không phải thao tác của người dùng thật và không có giọng đọc trình đọc màn hình.

## 2. Bảng đo TC-05 trong Chromium thật

Bằng chứng chuẩn: `infra/release/drawer-keyboard-phase05-evidence-v1.json` (JSON khóa sắp xếp, LF, một newline cuối, `payloadSha256 = f237b557ef61c5dfe36f969f0061c2e5def2a2e549f5ccfe0ad6e4bbfaf349cb`, 11/11 nhóm kiểm tra `true`, `pageErrors = []`, 0 yêu cầu mạng ngoài).

| Hạng mục | Cách đo | Kết quả đo |
| --- | --- | --- |
| Mở bằng bàn phím (Enter) | Focus nút mở rồi `page.keyboard.press('Enter')` | `openClickDetail = 0` (click sinh từ bàn phím), 0 mouse click trong lúc mở, `phase = open`, `role = dialog`, `aria-modal = true`, focus nằm trong dialog tại `drawer-close`, lớp phủ hiện `display = flex`, header và main `inert = true`, body có `cn-modal-open` với `overflow = hidden`, `aria-expanded = true` |
| Mở bằng bàn phím (Space) | Vòng thứ hai, focus nút mở rồi `page.keyboard.press('Space')` | `openClickDetail = 0`, 0 mouse click trong lúc mở, focus trong dialog tại `drawer-close`, lớp phủ hiện, nền inert, body khóa cuộn, `aria-expanded = true` |
| Bẫy Tab trong dialog | 6 lần `Tab` tiến và 4 lần `Shift+Tab` lùi | 10/10 bước focus nằm trong dialog; dãy tiến `drawer-resizer → drawer-draft → drawer-save → drawer-close → drawer-resizer → drawer-draft`; dãy lùi `drawer-resizer → drawer-close → drawer-save → drawer-draft` |
| Đổi chiều rộng lần 1 (kéo chuột thật) | `page.mouse` kéo tay nắm sang trái 140 px | 420 → 560 px; `withinBounds = true`; `aria-valuenow = 560` |
| Đổi chiều rộng bằng phím | `ArrowRight`, `End`, `ArrowRight`, `Home`, `ArrowLeft` trên tay nắm (`role = separator`) | 560 → 584 → 720 (kẹp trần) → 720 (vẫn trần) → 320 (kẹp sàn) → 320 (vẫn sàn); mọi bước khớp `stateWidth`, `panelRectWidth` và `aria-valuenow`; khoảng cho phép 320–720, bước 24 |
| Hủy giữa lúc kéo (pointercancel) | Kéo thật 320 → 420 rồi phát `pointercancel` | Quay về đúng chiều rộng lúc bắt đầu kéo 320 px; `isResizing = false`; drawer vẫn mở |
| Escape giữa lúc kéo | Kéo thật 320 → 380 rồi bấm `Escape` | Hủy resize, quay về 320 px, `isResizing = false`, drawer **vẫn mở** (lớp phủ và dialog còn nguyên); `Escape` kế tiếp mới đóng |
| Chiều rộng cuối trước khi đóng | `ArrowRight` hai lần | 320 → 344 → 368 px |
| Nháp giữ nguyên khi đổi chiều rộng | Chèn chuỗi thật qua page.keyboard.insertText (sự kiện input trong textarea): tiếng Việt có dấu + emoji + 10 dòng | 491 byte UTF-8 trước và sau mọi bước resize; `textEqual = true`, `byteEqual = true`; textarea tràn (`overflowing = true`) |
| Nháp giữ nguyên khi đóng/mở lại | Đóng bằng `Escape` (đang có lưu nháp chờ), mở lại bằng `Space` | Giá trị sau mở lại trùng từng byte với chuỗi gõ vào (491 byte UTF-8); `scrollTop` trước đóng 127 = sau mở lại 127 (`scrollPreserved = true`); chiều rộng 368 px được giữ |
| Lưu nháp bất đồng bộ muộn sau đóng | Debounce gọi `scheduleDraftSave` (token 1) đang chờ khi đóng; sau khi đóng mới resolve | `applied = true`, `reason = saved-after-close`, `effects = { reopened: false, overwroteDraft: false }`, `phaseAfter = closed`, `overlayMounted = false`, `openCount = 1`, `drawerPanelCount = 0`, `overlayElementCount = 0`, nháp trong model vẫn nguyên |
| Focus về nút mở đúng 1 lần (đóng bằng Escape) | Đếm sự kiện `focus`/`focusin` trên nút mở trước đóng, ngay sau đóng, sau 500 ms và sau các sự kiện phụ | Trước đóng 1 → ngay sau đóng 2 (delta 1) → sau 500 ms vẫn 2 (delta 1); `focusin` delta 1; `document.activeElement === nút mở`; `Escape` thêm lần nữa giữ `closeCount = 1`, delta focus 0; thêm nút mới sau đóng delta focus 0; resolve lưu muộn không đổi focus |
| Focus về nút mở đúng 1 lần (đóng bằng nút đóng + Enter) | Mở lại bằng `Space`, focus nút đóng rồi `Enter` | `closeClickDetail = 0`, trước đóng 3 → sau 500 ms 4 (delta 1), `focusin` delta 1, `activeElement === nút mở`; `Escape` thêm giữ `closeCount = 2`, delta 0 |
| Không có lớp phủ tồn dư | Sau mỗi lần đóng, kiểm DOM, computed style, hit-test và click nền | 0 phần tử `.overlay`, 0 lớp phủ hiển thị, 0 dialog, 0 backdrop; body không còn `cn-modal-open`, `overflow = visible`; header/main hết inert; `document.elementFromPoint` vào nút nền trả `background-action`; click chuột vào nút nền tăng bộ đếm 1 |
| Listener và timer sau đóng | CDP `DOMDebugger.getEventListeners` trên window/document/nút mở/nút nền + bộ theo dõi `setTimeout`/`setInterval` | Baseline window 14, document 0, nút mở 3, nút nền 1; lúc mở document 2 (bẫy Tab + Escape); sau đóng lần 1 và lần 2 quay lại đúng baseline, delta window/document/nút mở/nút nền = 0/0/0/0; timer delta `activeTimeouts = 0`, `activeIntervals = 0` |

### Đối chứng lỗi (negative control)

- Biến thể `no-restore` (bỏ trả focus): đo thật trong Chromium cho `openerFocusEventsDelta = 0`, `activeId = null`; `validateFocusReturn` trả `ok = false` với `focus-not-restored` và `active-element-not-opener`.
- Biến thể `double-restore` (trả focus thêm lần nữa sau 25 ms): đo thật cho `delta = 2`, `activeId = drawer-opener`; `validateFocusReturn` trả `ok = false` với `focus-restored-multiple-times`.
- Kiểm tra model thuần: từ chối focus đếm 0 hoặc 2, từ chối lớp phủ còn lại sau đóng, từ chối delta listener khác 0, từ chối token lưu cũ, xác nhận lưu muộn không mở lại/không ghi đè nháp, xác nhận chỉ consume focus-restore một lần. Tất cả `modelNegativeChecks` đều `true`.

## 3. Quy tắc mô hình thuần

`tests/spec-models/domain/drawer-keyboard-model.mjs` có **0 import, 0 DOM global**, mọi chuyển trạng thái là hàm thuần trên object phẳng:

- `clampWidth`: kẹp chiều rộng vào `[minWidth, maxWidth]`, làm tròn, giá trị không hữu hạn rơi về sàn; đảo cận vẫn kẹp đúng.
- `openDrawer` / `closeDrawer`: idempotent; `overlayMounted` luôn bằng `phase === 'open'`; đóng đặt `focusReturnPending = true`, reset bộ đếm focus theo phiên.
- `beginResize` / `resizeDrawer` / `applyResizeDelta` / `commitResize` / `cancelResize`: chỉ khi đang mở; hủy trả về `resizeStartWidth`; đóng luôn tắt `isResizing`.
- `resolveDrawerKeyAction` / `applyDrawerKeyAction`: `Escape` khi đang resize → `cancelResize`; khi mở → `closeDrawer`; khi đóng → `none`; trên tay nắm `ArrowLeft`/`ArrowRight` đổi 1 bước 24 px, `Home`/`End` về sàn/trần.
- `setDraft` / `utf8ByteLength`: chỉ sửa nháp khi mở; đếm byte UTF-8 thuần JS, khớp `Buffer.byteLength` cho chuỗi tiếng Việt + emoji.
- `scheduleDraftSave` / `resolveDraftSave`: token tăng dần; token cũ trả `stale-token`; sửa nháp sau khi hẹn lưu trả `saved-outdated-draft`; resolve sau khi đóng trả `saved-after-close` với `reopened = false`, `overwroteDraft = false`, không đổi `phase`, `overlayMounted`, `openCount` hay `draft`.
- `consumeFocusRestore`: chỉ trả `focusOpener = true` đúng một lần cho mỗi phiên đóng; lần gọi sau trả `already-returned`.
- `evaluateDrawerInvariants`, `validateFocusReturn`, `validateDraftPreservation`, `validateOverlayCleanup`: các oracle thuần dùng chung giữa unit test Node, trang harness Chromium và script đối chứng lỗi.

## 4. Công cụ và lệnh chạy

- Model: `tests/spec-models/domain/drawer-keyboard-model.mjs`
- Audit Chromium: `infra/release/drawer-keyboard-phase05-audit.mjs` — xuất `runAudit(options)` trả object chuẩn hóa có `payloadSha256`; chạy trực tiếp ghi `infra/release/drawer-keyboard-phase05-evidence-v1.json`; luôn đóng browser/context trong `finally`.
- Test: `tests/infra/drawer-keyboard-phase05.test.mjs` — 9 test (8 test model thuần + 1 test chạy lại `runAudit()` trong Chromium thật, so `deepStrictEqual` với JSON bằng chứng và kiểm tra hash, LF, từng điều kiện TC-05). Không đọc thư mục kế hoạch hay metadata VCS.

```sh
node infra/release/drawer-keyboard-phase05-audit.mjs
node --test --test-concurrency=1 tests/infra/drawer-keyboard-phase05.test.mjs
```

Kết quả kiểm chứng trên cây `git archive HEAD` sạch (chỉ thêm 5 tệp mới trong whitelist): test mới 9/9 pass, 0 fail, 0 skipped; các cổng bố cục, hợp đồng API, biên giới module, liên kết tài liệu và hồi quy UI đều đạt.

## 5. Ranh giới `NOT_RUN` rõ ràng

- `NOT_RUN_PRODUCTION_SCREEN_INTEGRATION`: không sửa, không import và không chạy `apps/web/src/features/workspace/workspace-view.mjs`, `apps/web/src/components/problem-drawer.mjs` hay CSS production; kết quả chỉ đúng cho harness cục bộ + model thuần + helper `overlay.mjs` sạch ở HEAD.
- `NOT_RUN_SCREEN_READER`: chưa chạy NVDA, JAWS, VoiceOver hay TalkBack; không đo giọng đọc, chỉ đo DOM/ARIA/computed style/sự kiện focus.
- `NOT_RUN_PHYSICAL_DEVICE`: không chạy trên điện thoại/máy tính bảng thật, không dùng cảm ứng hay phím vật lý; kéo chuột là sự kiện con trỏ do Playwright gửi trong Chromium headless.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu với người dùng thật.
- `NOT_RUN_CI`: các số đo chạy cục bộ trên máy Windows hiện tại, chưa phải lượt chạy GitHub Actions CI.

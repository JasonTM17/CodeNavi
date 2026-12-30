# Phase 54 — Trạng thái chỉ đọc cho mảng, con trỏ, ngăn xếp, cây và hàng đợi

Tài liệu này mô tả phần bổ sung đóng mục mở số 1 của Phase 54: thiết kế trạng thái
chỉ đọc cho 5 loại cấu trúc (`array` mảng, `pointer` con trỏ, `stack` ngăn xếp,
`tree` cây, `queue` hàng đợi), ghi thao tác, chỉ số trước–sau và lý do thay đổi.

## 1. Phạm vi bằng chứng và nhãn minh họa

- Nhãn hiển thị bắt buộc trên mọi view model, bản xem trước nhánh dự đoán và trang
  DOM: `Ví dụ minh họa` (`illustrationLabel === 'Ví dụ minh họa'`).
- Mô hình này **không phải debugger của mã thật của học viên**: trường
  `scope` là `illustrative-example-not-learner-code-debugger` và
  `debuggerOfLearnerCode === false`.
- Phạm vi bằng chứng kiểm chứng trong tài liệu này là `domain + Chromium DOM keyboard`
  (kiểm model thuần và kiểm DOM + bàn phím trên trình duyệt Google Chrome thật qua
  Playwright tại nguồn ảo, chặn mọi yêu cầu bằng route của context, không mở cổng
  lắng nghe nào).
- Các ranh giới **không** được tuyên bố (trạng thái `NOT_RUN`): nghiên cứu với người
  học thật F20; gắn nhãn là debugger chạy mã thật của học viên; hook rời màn hình
  nối trực tiếp vào bundle production của màn chơi (việc dừng timer được kiểm chứng
  trên trang harness DOM tại nguồn ảo với hàm unmount/route-leave gọi `dispose()`).

## 2. Vì sao mục 1 còn mở sau commit 80b376c và cách bổ sung

Commit `80b376c` đã tạo module nền trong
`apps/web/src/domain/algorithm-learning/step-player.mjs` và test hồi quy tại
`tests/infra/algorithm-learning-tc53-55.test.mjs`. Tuy nhiên model cũ:

- chỉ xử lý các thao tác `push`, `pop`, `enqueue`, `dequeue`, `set_cell`,
  `move_pointer` — **chưa có loại `tree`** (nút với `nodeId` ổn định, liên kết con
  và tập `visitedNodeIds`/`activeNodeIds`);
- `pointer` cũ chỉ là một số nguyên `next.pointer` chứ chưa phải các biến con trỏ
  tường minh tham chiếu vị trí phần tử với trạng thái `null` và `'end'`;
- trạng thái bước mới gắn `changedFrom` và `reason`, chưa có bản ghi trace đóng băng
  thống nhất với các trường riêng `op`/`operation`, `beforeIndices`, `afterIndices`,
  `before`, `after` cho cả 5 cấu trúc, cũng chưa kiểm chứng `dispose()` với timer giả
  tiêm vào trên DOM trình duyệt thật.

Để không sửa file đang dùng chung, bổ sung một module thuần mới chạy được trên trình
duyệt tại `tests/spec-models/domain/algorithm-learning/trace-structures.mjs` (không
import module ngoài, không đụng DOM/fetch/`Date.now`/`Math.random`), tái sử dụng
nguyên tắc của model cũ và giữ nguyên regression TC-54 trên module cũ.

## 3. Quy ước `beforeIndices`, `afterIndices` và `reason` theo 5 cấu trúc

Mỗi bản ghi trace (trace entry) đều là đối tượng đã đóng băng sâu gồm: `index`,
`step`, `kind`, `op`, `operation`, `type` (đồng nhất với `op`), `beforeIndices`,
`afterIndices`, `beforeValue`/`afterValue` (giá trị ô vị trí bị tác động), `before`
và `after` (ảnh chụp trạng thái dữ liệu trước và sau thao tác, trùng với state tại
bước `i` và `i + 1`), `reason` (chuỗi tiếng Việt không rỗng giải thích **lý do** thay
đổi), `activeIndices`/`activeNodeIds`. Các thao tác chỉ đọc (`compare`, `peek`,
`dereference`, `focusNode`) vẫn ghi rõ chỉ số/vị trí bị đọc.

| Loại (`kind`) | Dạng trạng thái chính | Thao tác chính | `beforeIndices` → `afterIndices` | Ví dụ lý do thay đổi |
| --- | --- | --- | --- | --- |
| `array` (mảng) | `values[]`, `activeIndices` | `assign`, `swap`, `compare` | Số nguyên là chỉ số mảng: `assign` là `[index]` → `[index]`; `swap` là `[i, j]` → `[i, j]` (cặp vị trí trước và sau hoán đổi; nội dung đổi thể hiện qua `beforeValue`/`afterValue`); `compare` là `[i, j]` → `[i, j]` | Giải thích gán giá trị ô hay lý do hoán đổi hai phần tử, hoặc kết quả so sánh và nêu rõ giá trị ô không đổi khi chỉ so sánh |
| `pointer` (con trỏ) | `values[]`, `pointers` (tên → chỉ số, `'end'` hoặc `null`), `activePointer` | `movePointer`, `dereference` | Mảng mô tả `{ pointer: tênBiến, index: số \| 'end' \| null }` trước và sau; `movePointer` đổi `index` từ vị trí cũ sang vị trí mới (kể cả `'end'` là biên sau phần tử cuối và `null` là con trỏ rỗng); `dereference` giữ nguyên descriptor | Giải thích di chuyển con trỏ tới phần tử cụ thể, tới biên dừng duyệt `'end'` hay về `null` (NULL); `dereference` ghi rõ vị trí bị đọc và việc con trỏ giữ nguyên (dereference tại `null`/`'end'` bị từ chối bằng lỗi) |
| `stack` (ngăn xếp) | `stack[]` (chỉ số 0 là đáy), `topIndex` (`null` khi rỗng) | `push`, `pop`, `peek` | `push`: vị trí chèn `[slot]` (`slot` = độ dài cũ) → chỉ số đỉnh mới `[slot]`; `pop`: `[oldTop]` (chỉ số bị lấy ra) → `[newTop]` (hoặc `[]` khi ngăn xếp trở nên rỗng); `peek`: `[top]` → `[top]` | Nêu giá trị và chỉ số đỉnh mới theo nguyên tắc LIFO khi đẩy vào; khi lấy ra nêu phần tử bị lấy và vị trí đỉnh chuyển đến (kể cả trạng thái rỗng); pop rỗng bị từ chối |
| `tree` (cây) | `nodes` (bản đồ theo `nodeId` với `value`, `children[]` là `nodeId`, `parent`), `rootId`, `visitedNodeIds`, `activeNodeIds`, `currentNodeId` | `visit`, `insertNode`, `focusNode` | Chuỗi `nodeId` ổn định: `visit` là `[prevCurrentNodeId]` → `[visitedNodeId]`; `insertNode` là `[parentId]` → `[parentId, newNodeId]`; `focusNode` là danh sách `activeNodeIds` cũ → `[nodeId]` (chưa thêm vào `visitedNodeIds`) | Giải thích thứ tự thăm nút và lý do đánh dấu `visitedNodeIds` để tránh bỏ sót/lặp, hoặc lý do gắn nút con mới vào `children` của nút cha bằng liên kết `nodeId` |
| `queue` (hàng đợi) | `items[]` (chuỗi logic), `headIndex`, `tailIndex` với bất biến `tailIndex - headIndex === items.length` | `enqueue`, `dequeue`, `peek` | Cặp chỉ số logic `[headIndex, tailIndex]` trước → sau: `enqueue` từ `[h, t]` → `[h, t + 1]` (head giữ nguyên, tail tăng 1); `dequeue` từ `[h, t]` → `[h + 1, t]` (head tăng 1, tail giữ nguyên); `peek` giữ nguyên cặp | Giải thích thêm vào cuối hàng làm `tailIndex` tăng còn `headIndex` giữ, hoặc lấy khỏi đầu hàng làm `headIndex` tăng còn `tailIndex` giữ để bảo toàn FIFO; dequeue hàng rỗng bị từ chối |

Mọi hàm `reduceTraceStructure(state, action)` đều clone sâu trạng thái trước khi
ghi và đóng băng sâu kết quả trả về, nên `initialState` và mọi snapshot đã xem trước
đó không bao giờ bị thay đổi (đã kiểm cả bằng chuỗi thao tác ngẫu nhiên có hạt giống
xác định và chuyển qua lại nhánh dự đoán).

## 4. Checkpoint mỗi 16 bước, nhánh dự đoán và vòng đời của timer

- Player thuần `createTraceStructurePlayer({ kind, initialState, actions }, options)`
  cài đặt từ `initialState + actions[]`. Checkpoint là các snapshot đóng băng tại
  chỉ số bội số của `segmentSize` (mặc định 16) không vượt quá tổng bước; với chuỗi 38
  thao tác danh sách checkpoint là `[0, 16, 32]`.
- Mỗi lần `seekTo(k)` / `next()` / `prev()` / `back()` khôi phục snapshot checkpoint
  `cp = floor(k / segmentSize) * segmentSize` gần nhất `<= k` rồi chạy lại đúng
  `k - cp` thao tác bằng reducer tiến. Player ghi `lastRestore`
  (`fromCheckpoint`, `replayedSteps`, `replayedActionIndices`); test kiểm độc lập
  thêm cả bộ đếm lời gọi reducer tiêm ngoài để chứng minh chỉ có đúng `k - cp` lời gọi
  reducer và đúng thứ tự action.
- Tua về đầu rồi tiến lại 10 chu kỳ cho kết quả `JSON.stringify` giống hệt nhau từng
  byte so với chạy tiến trực tiếp từ `initialState + actions[]` trên cả 5 loại cấu trúc.
- `previewBranch(fromStep, speculativeActions)` tính một chuỗi trạng thái dự đoán
  đóng băng riêng (`speculative: true`), **không** thay đổi `cursor`, snapshot
  checkpoint hay timeline đã commit. Muốn quay lại nhánh chính chỉ cần đọc
  `getState()`/`getStateAt(k)` của player gốc.
- Timer chạy bằng `timer` tiêm vào (giao diện `setTimeout`/`clearTimeout`), đi kèm
  `createFakeTimer()` thuần JS có đồng hồ ảo tự kiểm soát. Player có đủ
  `play`/`pause`/`step`/`back`/`next`/`prev`/`stepForward`/`stepBack`/`dispose`.
  Khi rời màn hình, gọi `dispose()` sẽ hủy handle timer đang chờ, đặt
  `playing = false`, đánh dấu `disposed = true` và xóa toàn bộ listener. Sau đó dù
  đẩy timer giả tới hàng triệu mili giây hay gọi lại `play`/`next`/`seekToEnd` cũng
  không làm thay đổi `cursor`, trạng thái hay DOM thêm lần nào (số timer còn chờ bằng 0).

## 5. Kiểm chứng trên Chrome thật (DOM + bàn phím)

Audit tại `infra/release/algorithm-trace-54-audit.mjs` mở Chrome thật qua
`playwright-core` và phục vụ toàn bộ HTML lẫn module ESM thuần tại nguồn ảo
`http://trace54-readonly.test` bằng cơ chế chặn request của Playwright (0 socket
lắng nghe, tuyệt đối không dùng cổng 8888). Trang harness:

- dựng đủ 5 cấu trúc, mỗi cấu trúc hiển thị **đồng thời** chế độ bảng (`table-mode`)
  và chế độ trực quan (`visual-mode`), cả hai đều hiện nhãn `Ví dụ minh họa`, thao tác,
  chỉ số trước (`beforeIndices`), chỉ số sau (`afterIndices`) và lý do (`reason`)
  trong DOM thật, cùng hàng trạng thái hiện tại được đánh dấu `aria-current="step"`;
- nhận phím bàn phím thật qua `page.keyboard.press` cho `ArrowRight`, `ArrowLeft`,
  `Home`, `End` và `Space` (`Space` bật/dừng phát nhưng dùng timer giả nên không tự
  chạy theo đồng hồ thật). Sau từng phím, JSON trạng thái và chuỗi chỉ số trước/sau
  và lý do đọc từ DOM khớp 100% với state tại cùng `cursor` tính bởi reducer chạy
  độc lập phía Node;
- kiểm điều khiển dương trước khi rời màn: gọi `play()` rồi đẩy timer giả 450ms làm
  `cursor` tăng lên 2 và DOM render lại. Sau đó chuyển sang tab cấu trúc khác (click
  nút tab thật) — hành động chuyển màn gọi `dispose()` và gỡ nội dung màn cũ. Sau khi
  dọn bản ghi MutationObserver từ bước unmount, đẩy timer giả thêm 60.000ms (và thử
  gọi lại `play`/`next` trên player đã dispose) cho kết quả: số bản ghi thay đổi DOM
  bằng **0**, chênh lệch số lần render bằng **0**, số timer giả còn chờ bằng **0**,
  `cursor` và state giữ nguyên tại giá trị lúc rời.

## 6. Tệp bàn giao và lệnh tái chạy

- Module model thuần: `tests/spec-models/domain/algorithm-learning/trace-structures.mjs`
- Audit và nguồn sinh bằng chứng: `infra/release/algorithm-trace-54-audit.mjs`
- Bằng chứng JSON chuẩn (khóa sắp xếp, xuống dòng LF, có newline cuối, có `payloadSha256`,
  không chứa timestamp): `infra/release/algorithm-trace-54-evidence-v1.json`
- Test tự động: `tests/infra/algorithm-trace-readonly-54.test.mjs`

Các lệnh chạy (chạy từ gốc repo):

```sh
node infra/release/algorithm-trace-54-audit.mjs
node infra/release/algorithm-trace-54-audit.mjs --out <thư-mục-tạm>
node --test tests/infra/algorithm-trace-readonly-54.test.mjs
```

Audit chạy hai lần (hoặc với `--out` trỏ tới thư mục tạm khác nhau) sinh file JSON có
nội dung byte-giống hệt nhau nhờ loại bỏ mọi đại lượng phụ thuộc thời gian thực hay
thứ tự khóa đối tượng. Bản ghi proposal tick checklist (nếu có) nằm ngoài vùng git
tracking và không được test đọc vào.

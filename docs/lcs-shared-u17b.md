# Hợp đồng LCS dùng chung cho so sánh dòng (U17.B mục 1 và mục 3)

Tài liệu này mô tả helper LCS thuần dùng chung, hai caller hiện có, các ngưỡng giới hạn trước khi cấp phát, bộ kiểm chứng độc lập và phạm vi chưa kiểm chứng.

## 1. Helper thuần và chữ ký

File: `apps/web/src/domain/lcs.mjs` — module browser-safe thuần, **không** có `import`, không phụ thuộc Node (`node:*`), không truy cập DOM, không side-effect khi import.

Hằng số export:

- `LCS_MAX_CELLS = 8388608`: trần số ô của bảng DP mặc định (8 Mi ô, tối đa 32 MiB cho `Uint32Array`), đủ cho bảng lịch sử tối đa 2001 × 2001 ô (4.004.001 ô) với biên an toàn gấp đôi.
- `LCS_TOO_LARGE = 'LCS_TOO_LARGE'`: mã lỗi khi bảng DP vượt trần ô.

Hàm export:

`computeLcsOps(a, b, { maxCells = LCS_MAX_CELLS } = {})`

- **Đầu vào**: `a` và `b` là hai mảng **đã giới hạn** các phần tử so sánh được bằng `===` (các caller truyền mảng chuỗi dòng đã tách dòng và đã cắt/từ chối theo ngưỡng riêng). Không phải mảng thì ném `TypeError` (`code = 'INVALID_SEQUENCE'`).
- **Đầu ra**: mảng thao tác theo chỉ số, theo thứ tự từ đầu đến cuối của hai dãy, mỗi phần tử có shape cố định `{ type, aIndex, bIndex }`:
  - `{ type: 'equal', aIndex: i, bIndex: j }` với `a[i] === b[j]`; caller dùng `a[aIndex]` (hoặc `b[bIndex]`) làm nội dung dòng giữ nguyên.
  - `{ type: 'delete', aIndex: i, bIndex: null }`: xóa dòng `a[i]`.
  - `{ type: 'insert', aIndex: null, bIndex: j }`: thêm dòng `b[j]`.
- **Ưu tiên hòa (tie-break)**: khi hai nhánh LCS có cùng độ dài (`dp[i+1][j] >= dp[i][j+1]`), hàm đi nhánh **xóa trước thêm** (`delete` trước `insert`), khớp hành vi cũ của cả hai module trước khi trích xuất. Đây là chính sách chuẩn hóa chung cho mục 1; không có caller gốc nào bị đảo thứ tự so với `HEAD`.
- **Kiểm giới hạn trước cấp phát**: kiểm tra `(n + 1) * (m + 1) > maxCells` bằng phép chia nguyên an toàn tràn số (`n + 1 > Math.floor(maxCells / (m + 1))`) **trước** khi gọi `new Uint32Array`. Khi vượt trần, ném `RangeError` với `code === LCS_TOO_LARGE` và kèm `leftLength`, `rightLength`, `maxCells`.

## 2. Hai caller và chính sách giới hạn giữ nguyên

### So sánh kết quả mẫu công khai — `apps/web/src/components/diff-view.mjs`

- Export công khai không đổi: `DIFF_LINE_CAP` (mặc định 400), `computeLineDiff(expectedText, actualText, cap = DIFF_LINE_CAP)`, `diffView`, `outputsMatch`, các hàm chip mẫu.
- Tách dòng giữ nguyên: chuẩn hóa `\r\n` thành `\n` rồi `split('\n')` (xuống dòng cuối tạo phần tử chuỗi rỗng cuối; `\r` đứng một mình không bị thay).
- **Cắt trước khi chạy LCS**: mỗi phía dài hơn `cap` bị cắt xuống `cap` dòng đầu (`slice(0, cap)`) trước khi gọi `computeLcsOps`. Cờ `truncatedExpected`, `truncatedActual` và số đếm `expectedCount`, `actualCount` giữ nguyên hợp đồng cũ; `rows` vẫn có các dòng `{ type: 'same' | 'del' | 'add', text }`.
- Không import lịch sử: `apps/web/src/components/diff-view.mjs` không chứa và không kéo mã lịch sử vào. Chỉ `diff-view.mjs` import từ `../domain/lcs.mjs` (đường dẫn đầy đủ `apps/web/src/domain/lcs.mjs`).

### So sánh lịch sử phiên bản — `apps/web/src/domain/ide-history.mjs`

- Export công khai không đổi: `MAX_DIFF_LINES = 2000`, `HISTORY_CODES.DIFF_TOO_LARGE`, `diffVersions(left, right)` và toàn bộ hàm lưu/truy xuất lịch sử khác.
- Tách dòng giống hệt trên (`\r\n` → `\n`, `split('\n')`), kiểm `typeof value === 'string'` trước.
- **Từ chối trước khi cấp phát bảng LCS**: nếu số dòng của một trong hai phía vượt 2.000, hàm gọi `fail('DIFF_TOO_LARGE', { limit, leftLines, rightLines })` ngay (ném `Error` có `.code = 'DIFF_TOO_LARGE'`, không trả object `{ ok: false }`), không cấp phát bảng LCS và không cắt bớt âm thầm. Dữ liệu lịch sử, quy tắc giữ lớp và hợp đồng `freeze` sâu của kết quả (`added`, `removed`, `hunks`, `editedLines`, `identical`, số dòng 1-based) không đổi.

## 3. Bộ kiểm chứng

File test mới: `tests/infra/lcs-shared-u17b.test.mjs` (8 test, 0 skipped).

- **Không phụ thuộc `.git` hoặc thư mục kế hoạch**: 82 ca kỳ vọng tĩnh (76 ca nhỏ + 6 ca cắt `cap` lớn + 2 ca mốc 2.000 dòng; tổng ≥ 60 ca nhỏ yêu cầu) được ghi từ đúng bản `HEAD` trước khi sửa (`computeLineDiff` và `diffVersions`) dưới dạng literal nhúng trong file test. Nhờ đó test chạy độc lập trên cây `git archive HEAD` sạch.
- **Ca biên**: mảng/chuỗi rỗng, `''` tách thành 1 dòng rỗng, xuống dòng cuối tạo phần tử `''` cuối, `\r\n` chuẩn hóa và `\r` đơn giữ nguyên, dòng trùng (`a,a,a` so `a,a`), Unicode tiếng Việt (`ế`) và emoji ngoài BMP (`🚀`, `🧪`), đúng 400 dòng (không cắt) và 401 dòng (cắt còn 400 + cờ báo cắt), đúng 2.000 dòng (chấp nhận) và 2.001 dòng (`DIFF_TOO_LARGE` trên từng phía hoặc cả hai phía, kể cả trường hợp 2.000 dòng nội dung cộng xuống dòng cuối).
- **Guard trước cấp phát**: `computeLcsOps` từ chối cặp 50.000 × 50.000 dòng bằng `LCS_TOO_LARGE` trong dưới 50 ms; `computeLineDiff` nhận 50.000 dòng mỗi phía cắt xuống đúng 400 dòng và đặt cờ cắt; `diffVersions` từ chối 2.001 và 50.000 dòng mỗi phía trong dưới 50 ms.
- **Differential fuzz**: 400 cặp chuỗi dòng ngẫu nhiên với seed cố định (`0x1f2e3d4c`), đối chiếu tính bất biến bằng một bộ tính độ dài LCS độc lập viết trong test:
  - mọi thao tác `equal` trỏ đúng `a[i] === b[j]`;
  - áp chuỗi thao tác lên `a` tái tạo chính xác `b` (cả qua `rows` của `computeLineDiff` lẫn qua `hunks` với số dòng 1-based của `diffVersions`);
  - số phần tử `equal` bằng đúng độ dài LCS tối ưu;
  - mọi thao tác `insert` chỉ xuất hiện khi độ dài LCS nhánh xóa **nhỏ hơn hẳn** nhánh thêm (chứng minh trực tiếp không có hòa mà chọn thêm trước xóa).
- **Ranh giới phụ thuộc tĩnh**: kiểm tra source của hai caller và `lcs.mjs` xác nhận `diff-view.mjs` không nhắc/import mã lịch sử và `lcs.mjs` không có `import` nào.

## 4. Kết quả kiểm chứng trên cây sạch và phạm vi `NOT_RUN`

Commit gốc dùng để dựng cây sạch: `a403fde9fa92a2c52d28e8c09c8dd8e5e42c5ba2` (`HEAD` tại thởi điểm đo). Cây kiểm chứng được dựng bằng `git archive` vào thư mục tạm ngoài repo (không có thư mục kế hoạch, có junction `node_modules` trỏ về repo chính), sau đó chép đúng 2 file sửa và 3 file mới vào. Cây kiểm chứng và cây baseline để lại nguyên trạng trên đĩa tại:

- Cây sạch có thay đổi: C:\Users\Admin\AppData\Local\Temp\opencode\u17b-lcs-verify-20261228-021306\clean-tree
- Cây `HEAD` thuần chưa cần dựng vì mọi lệnh đều pass ngay trên cây sạch có thay đổi (không có lỗi phải phân biệt pre-existing).

Kết quả đo trên cây `git archive` sạch (đã xóa `NODE_TEST_CONTEXT` khi spawn Node con):

| Lệnh | Exit | Tests / Pass / Fail / Skip | Thởi gian |
| --- | --- | --- | --- |
| `node --test tests/infra/lcs-shared-u17b.test.mjs` | 0 | 8 / 8 / 0 / 0 | ~822 ms |
| `node --test tests/e2e/compile-diagnostics.test.mjs tests/e2e/custom-tests.test.mjs tests/e2e/ide-history.test.mjs tests/e2e/ide-settings.test.mjs tests/e2e/dashboard.test.mjs tests/e2e/i18n-terms.test.mjs tests/e2e/recommendations.test.mjs` (U17.A) | 0 | 67 / 67 / 0 / 0 | ~2122 ms |
| `node --test tests/e2e/ide-history.test.mjs tests/e2e/sysdesign-domain.test.mjs tests/e2e/sysdesign-rag.test.mjs` (U17.B) | 0 | 41 / 41 / 0 / 0 | ~1669 ms |
| `node --test tests/infra/lcs-shared-u17b.test.mjs tests/e2e/ide-history.test.mjs tests/e2e/sysdesign-domain.test.mjs tests/e2e/sysdesign-rag.test.mjs` (U17.B + ca đối chiếu hai bên chung) | 0 | 49 / 49 / 0 / 0 | ~1485 ms |
| `node --test tests/e2e/ui-components.test.mjs` (suite liên quan import `diff-view`) | 0 | 9 / 9 / 0 / 0 | ~258 ms |
| `node --test tests/infra/folder-layout.test.mjs` | 0 | 13 / 13 / 0 / 0 | ~303 ms |
| `node infra/scripts/gates/boundaries.mjs` | 0 | gate không tìm thấy vi phạm | ~308 ms |
| `node infra/scripts/gates/check-doc-links.mjs docs/lcs-shared-u17b.md` | 0 | gate không tìm thấy link/path hỏng | ~74 ms |

Kiểm nhanh trên working tree chính: `node --test tests/infra/lcs-shared-u17b.test.mjs` và `node --test tests/e2e/ide-history.test.mjs` đều pass (bằng chứng cuối lấy từ cây `git archive` sạch ở trên). Các ca đối chiếu hai bên dùng nằm trong `tests/infra/lcs-shared-u17b.test.mjs` vì phạm vi ghi của subagent không mở file `tests/e2e/*` hiện hữu.

### Phạm vi `NOT_RUN`

- G3 (xác nhận tương tác trong trình duyệt sau tích hợp): `NOT_RUN` — mục 3 của kế hoạch quy định G3 và E17 xác nhận tương tác sau tích hợp.
- E17 (kiểm chứng tích hợp hai luồng giao diện sau tích hợp): `NOT_RUN` — không thuộc phạm vi domain/local của mục 1 và mục 3 lần này.
- Kiểm chứng CI trên remote / triển khai máy chủ / Docker / Android emulator: `NOT_RUN` — ngoài phạm vi thay đổi domain cục bộ.

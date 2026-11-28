# Ghép danh sách công việc

Hai danh sách đơn đã sắp không giảm. Ghép thành danh sách không giảm và giữ số trùng; có thể tái sử dụng node đầu vào. Hai danh sách không chia sẻ node.

**Giới hạn:** tổng node ≤ 10000; giá trị int32.

## Hướng giải

Dùng node giả và con trỏ tail, luôn chọn node có giá trị nhỏ hơn. O(n+m), bộ nhớ phụ O(1).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

# Thứ tự học môn có thứ tự từ điển nhỏ nhất

Có count môn học đánh số 0..count−1. Mỗi cặp [u, v] trong prerequisites nghĩa là phải hoàn thành u trước khi học v. Trả thứ tự học hợp lệ có thứ tự từ điển nhỏ nhất; nếu có chu trình (hoặc tự phụ thuộc) trả mảng rỗng [].

**Giới hạn:** 0 ≤ count ≤ 5000; 0 ≤ |prerequisites| ≤ 20000. Cho phép cạnh trùng.

## Hướng giải

Dùng thuật toán Kahn với min-heap thay cho queue thường để luôn lấy môn chỉ số nhỏ nhất có indegree = 0. Nếu số môn lấy ra < count thì tồn tại chu trình. O((V+E) log V).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

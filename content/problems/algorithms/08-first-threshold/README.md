# Tìm ngưỡng đầu tiên

Trong dãy int64 không giảm, tìm chỉ số nhỏ nhất có giá trị ≥ target. Nếu không có, trả −1.

**Giới hạn:** 0 ≤ n ≤ 10000; toàn bộ miền int64. JavaScript phải giữ BigInt, không chuyển sang Number.

## Hướng giải

Tìm kiếm nhị phân trên khoảng nửa mở [l,r). Dùng so sánh trực tiếp, không trừ hai int64 vì có thể tràn. O(log n).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

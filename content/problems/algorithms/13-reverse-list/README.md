# Đảo danh sách liên kết

Đảo chiều danh sách liên kết đơn và trả về đầu mới. Node có val và next. Danh sách đầu vào không có chu trình. Trên wire, [] biểu diễn danh sách rỗng.

**Giới hạn:** ≤ 10000 node; giá trị int32.

## Hướng giải

Lưu next trước khi đổi liên kết, rồi dịch prev và current. O(n), bộ nhớ phụ O(1). Checker giới hạn số node và phát hiện chu trình đầu ra.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

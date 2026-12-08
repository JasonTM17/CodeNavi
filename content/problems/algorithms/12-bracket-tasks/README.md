# Kiểm tra ngoặc nhiệm vụ

Chuỗi chỉ gồm (), [] và {}. Trả true nếu mọi dấu mở được đóng đúng loại, đúng thứ tự; chuỗi rỗng hợp lệ.

**Giới hạn:** độ dài ≤ 20000.

## Hướng giải

Dùng stack lưu dấu đóng đang chờ. Gặp dấu đóng phải khớp đỉnh stack. O(n), bộ nhớ O(n).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

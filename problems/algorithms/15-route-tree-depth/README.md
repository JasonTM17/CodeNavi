# Chiều sâu cây tuyến

Trả số node trên đường dài nhất từ gốc xuống lá. Cây rỗng có chiều sâu 0. Wire format là level-order với null cho con thiếu; bỏ null cuối không đổi cây.

**Giới hạn:** ≤ 10000 node; cây không có chu trình.

## Hướng giải

BFS theo tầng và đếm số tầng. Tránh phụ thuộc độ sâu đệ quy. O(n), bộ nhớ O(bề rộng cây).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

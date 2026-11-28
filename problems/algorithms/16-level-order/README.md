# Duyệt cây theo tầng

Trả các giá trị của cây theo từng tầng, từ trên xuống; trong mỗi tầng từ trái sang phải. Cây rỗng trả [].

**Giới hạn:** ≤ 10000 node, giá trị int32.

## Hướng giải

Hàng đợi BFS với số phần tử đầu mỗi tầng cố định. O(n), bộ nhớ O(n) tính cả kết quả.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

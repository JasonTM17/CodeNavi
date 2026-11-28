# Đếm và đánh dấu vùng bản đồ

Lưới chữ nhật gồm 0 và 1. Hai ô đất 1 nối nhau theo bốn hướng. Trả số vùng đất, đồng thời đổi mọi ô đất đã thăm thành 0 ngay trong grid. Hệ thống chấm cả giá trị trả về và grid sau lời gọi.

**Giới hạn:** số hàng và cột ≤ 100; lưới rỗng hợp lệ.

## Hướng giải

Duyệt lưới; mỗi ô 1 chưa thăm mở một DFS/BFS và tăng bộ đếm. Dùng stack để tránh tràn ngăn xếp. O(h×w), bộ nhớ O(h×w).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

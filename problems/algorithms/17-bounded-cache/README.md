# Bộ nhớ đệm dung lượng giới hạn

Cài bộ nhớ đệm LRU với capacity mục. put cập nhật giá trị và đánh dấu vừa dùng; get trả giá trị và đánh dấu vừa dùng, hoặc null khi thiếu. Khi vượt capacity, loại khóa lâu nhất chưa dùng. capacity=0 không giữ dữ liệu.

**Giới hạn:** 0 ≤ capacity ≤ 1000; ≤ 2000 thao tác; key/value int32.

## Hướng giải

Dùng hash map cùng danh sách thứ tự truy cập. Reference C++ dùng vector để mã minh họa ngắn và phù hợp giới hạn; Python/Java/JS dùng cấu trúc giữ thứ tự. Mutant không loại khóa bị bắt bởi eviction và capacity=0.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

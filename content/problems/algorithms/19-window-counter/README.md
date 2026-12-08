# Bộ đếm theo cửa sổ thời gian

hit(time) ghi một sự kiện; count(time) trả số sự kiện có timestamp trong khoảng (time−width,time]. Nhiều sự kiện cùng timestamp đều được đếm. Timestamp của toàn bộ thao tác không giảm.

**Giới hạn:** 1 ≤ width ≤ 10000; 0 ≤ time ≤ 10⁶; ≤ 2000 thao tác.

## Hướng giải

Lưu timestamp trong deque, loại đầu có timestamp ≤ time−width khi đếm. O(q) khấu hao. Mutant dùng dấu < bị bắt tại biên trái mở.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

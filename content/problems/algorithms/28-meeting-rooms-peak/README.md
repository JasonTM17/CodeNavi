# Số phòng họp tối thiểu (Sweep Line)

Cho danh sách cuộc họp nửa mở [start, end) với start < end. Nếu một cuộc họp kết thúc tại thời điểm t và cuộc họp khác bắt đầu tại đúng t thì có thể dùng chung phòng. Tìm số phòng họp tối thiểu cần thiết.

**Giới hạn:** 0 ≤ n ≤ 50000; −10⁹ ≤ start < end ≤ 10⁹.

## Hướng giải

Sweep-line với sự kiện (start, +1) và (end, -1). Khi trùng thời điểm, xử lý -1 trước +1 để tái sử dụng phòng ngay lập tức. Độ phức tạp O(n log n), bộ nhớ O(n).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

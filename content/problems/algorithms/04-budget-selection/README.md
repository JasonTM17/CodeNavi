# Chọn lô hàng theo ngân sách

Mỗi lô i có chi phí cᵢ và giá trị vᵢ. Mỗi lô chọn tối đa một lần; tổng chi phí không quá B. Tìm tổng giá trị lớn nhất.

**Input:** n B, rồi n dòng cᵢ vᵢ. **Output:** giá trị lớn nhất.

**Giới hạn:** 0 ≤ n ≤ 100; 0 ≤ B ≤ 5000; 1 ≤ cᵢ ≤ 5000; 0 ≤ vᵢ ≤ 10000.

## Hướng giải

Quy hoạch động 0/1 theo ngân sách, duyệt ngân sách giảm dần cho mỗi lô. O(nB), bộ nhớ O(B). Ca một lô với ngân sách dư bắt lỗi vô tình tái sử dụng lô.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

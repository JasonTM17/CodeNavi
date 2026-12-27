# Số đồng xu ít nhất để đạt mục tiêu

Cho các mệnh giá đồng xu dương coins (số lượng mỗi mệnh giá vô hạn) và số tiền mục tiêu amount ≥ 0. Trả số đồng xu ít nhất để tạo đúng amount, hoặc −1 nếu không thể.

**Giới hạn:** 0 ≤ |coins| ≤ 100; 1 ≤ coins[i] ≤ 10000; 0 ≤ amount ≤ 20000.

## Hướng giải

Quy hoạch động bottom-up: dp[a] = min(dp[a], dp[a - c] + 1). Greedy thất bại ở các bộ như [1,3,4], target=6 (greedy chọn 4+1+1=3 trong khi tối ưu là 3+3=2). O(|coins| × amount).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

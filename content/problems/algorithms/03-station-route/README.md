# Đường đi trong mạng trạm

Có n trạm đánh số 0 đến n−1 và m cạnh hai chiều, mỗi cạnh đi mất một bước. Tìm số bước ít nhất từ s đến t; trả −1 nếu không tới được.

**Input:** n m s t, rồi m dòng u v. **Output:** khoảng cách.

**Giới hạn:** 1 ≤ n ≤ 10000; 0 ≤ m ≤ 30000. Cho phép cạnh trùng và khuyên.

## Hướng giải

BFS từ s, đánh dấu khoảng cách khi đưa vào hàng đợi. O(n+m). Có ca không liên thông, chu trình và s=t để loại DFS đếm sai hoặc bỏ trường hợp rỗng.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

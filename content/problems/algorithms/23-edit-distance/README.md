# Khoảng cách chỉnh sửa Levenshtein

Tính số thao tác ít nhất (chèn 1 ký tự, xóa 1 ký tự, hoặc thay 1 ký tự) để biến chuỗi source thành target. Chuỗi chỉ gồm ký tự ASCII in được, phân biệt hoa thường.

**Giới hạn:** 0 ≤ |source|, |target| ≤ 500.

## Hướng giải

Quy hoạch động dp[i][j] là chi phí biến tiền tố độ dài i của source thành j của target. Tối ưu bộ nhớ còn 1 hàng O(m), thời gian O(n×m).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

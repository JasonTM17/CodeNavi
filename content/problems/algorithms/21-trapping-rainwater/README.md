# Lượng nước mưa giữ lại

Cho dãy độ cao cột không âm có chiều rộng 1. Tính tổng lượng nước mưa có thể đọng lại giữa các cột sau khi mưa. Lưu ý tổng có thể vượt phạm vi int32.

**Giới hạn:** 0 ≤ n ≤ 100000; 0 ≤ heights[i] ≤ 10⁹.

## Hướng giải

Dùng hai con trỏ l, r cùng leftMax, rightMax. Phía có biên thấp hơn quyết định mực nước tại vị trí đó trong O(1). Độ phức tạp thời gian O(n), bộ nhớ phụ O(1). Mutant cộng âm hoặc dùng sai biên bị loại bởi các ca tăng dần, thung lũng và số lớn.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

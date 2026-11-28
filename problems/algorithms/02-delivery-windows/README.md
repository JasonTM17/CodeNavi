# Ghép lịch giao hàng

Cho n đoạn thời gian đóng [l,r]. Hợp nhất các đoạn giao nhau hoặc chạm nhau. In các đoạn kết quả theo l tăng dần.

**Input:** n rồi n dòng l r. **Output:** số đoạn k, tiếp theo k dòng l r.

**Giới hạn:** 0 ≤ n ≤ 10000; −10⁶ ≤ l ≤ r ≤ 10⁶.

## Hướng giải

Sắp xếp theo đầu trái, rồi mở rộng đoạn cuối khi l ≤ r cuối. O(n log n), bộ nhớ O(n). Các ca chạm biên và đoạn lồng nhau bắt lỗi dùng < thay cho ≤.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

# Độ trễ đường truyền ngắn nhất (Dijkstra 64-bit)

Cho đồ thị có hướng n đỉnh (0..n−1) và m cạnh (u, v, w) với trọng số không âm w (có thể tới 10¹²). Tìm tổng trọng số nhỏ nhất từ s tới t; in −1 nếu không tới được.

**Input:** n m s t; tiếp theo m dòng u v w.
**Output:** một số nguyên 64 bit.

**Giới hạn:** 1 ≤ n ≤ 50000; 0 ≤ m ≤ 100000; 0 ≤ w ≤ 10¹². Cho phép cạnh song song và khuyên.

## Hướng giải

Dijkstra với min-heap và kiểu 64-bit (BigInt trong JavaScript, long long trong C++, long trong Java). Bỏ qua bản ghi heap cũ khi d > dist[u]. Độ phức tạp O((n+m) log n). Mutant dùng BFS hoặc int32 sẽ sai.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

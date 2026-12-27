# Cụm mạng phân tán (Union-Find / DSU)

Quản lý n máy chủ (0..n−1). connect(a, b) nối hai máy nếu chưa chung cụm và trả true (false nếu đã liên thông, không giảm số cụm). connected(a, b) kiểm tra liên thông. components() trả số thành phần liên thông hiện tại.

**Giới hạn:** 0 ≤ n ≤ 100000; ≤ 100000 thao tác.

## Hướng giải

Dùng Disjoint Set Union (Union-Find) với path halving/compression và union by size. Mỗi thao tác O(α(n)) khấu hao. Mutant giảm số cụm khi cạnh dư thừa bị loại ngay.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

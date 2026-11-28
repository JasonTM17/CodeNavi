# Nhóm mã cùng thành phần

Hai mã cùng nhóm nếu có cùng số lượng từng ký tự. Mã chỉ gồm a–z, có thể rỗng. Sắp xếp từng nhóm từ điển; sau đó sắp các nhóm theo mã đầu tiên. Giữ mã trùng.

**Giới hạn:** ≤ 2000 mã; mỗi mã ≤ 50 ký tự.

## Hướng giải

Dùng chuỗi ký tự đã sắp làm khóa hash. Sắp từng nhóm rồi sắp kết quả. Tổng thời gian O(Σ |s| log |s| + n log n).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

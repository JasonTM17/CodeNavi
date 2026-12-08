# Đoạn mã không lặp dài nhất

Trả về độ dài đoạn con liên tiếp dài nhất không lặp ký tự. Chuỗi chỉ gồm ký tự ASCII in được; phân biệt hoa thường và dấu cách.

**Giới hạn:** 0 ≤ độ dài ≤ 10000.

## Hướng giải

Duy trì cửa sổ trượt và vị trí xuất hiện cuối của mỗi ký tự. Khi lặp, tăng đầu trái nhưng không cho lùi. O(n), bộ nhớ O(128).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

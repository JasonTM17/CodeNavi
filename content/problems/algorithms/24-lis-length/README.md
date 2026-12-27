# Dãy con tăng nghiêm ngặt dài nhất

Tìm độ dài dãy con (không nhất thiết liên tiếp) tăng nghiêm ngặt dài nhất trong values. Hai phần tử bằng nhau KHÔNG được tính là tăng nghiêm ngặt.

**Giới hạn:** 0 ≤ n ≤ 100000; values[i] thuộc int32.

## Hướng giải

Duy trì mảng tails[k] là giá trị kết thúc nhỏ nhất của dãy tăng độ dài k+1. Dùng lower_bound (>= x) để giữ tính tăng nghiêm ngặt. Độ phức tạp O(n log n), bộ nhớ O(n).

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.

# Cặp giá trị đạt mục tiêu

Trả về hai chỉ số khác nhau i,j sao cho values[i]+values[j]=target. Chấp nhận mọi cặp hợp lệ và cả hai thứ tự.

**Giới hạn:** 2 ≤ n ≤ 1000; |values[i]|, |target| ≤ 10⁶; đảm bảo có lời giải.

## Hướng giải

Lưu chỉ số của giá trị đã gặp trong hash map, kiểm tra phần bù trước khi thêm phần tử hiện tại. O(n). Checker kiểm tính chất thay vì ép một cặp chuẩn.

## Nguồn gốc và trạng thái

Nội dung và dữ liệu tổng hợp mới của CodeNavi, CC0-1.0. Các testcase đánh dấu hidden là dữ liệu demo công khai trong Git. Gói này là draft; phải chạy reference và mutant trên từng runtime rồi chứng nhận trước khi publish.
